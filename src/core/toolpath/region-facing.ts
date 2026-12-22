/**
 * Facing of a region (hardening DF145): the facing's rows clipped to the tool-centre region, a
 * boundary pass along the inner sides, side or ramp entry.
 * Doc: docs/modes/design.md#facing-region-hardening-df145
 *
 * The tool-centre region C is the face grown by −e (a whole facing's row end, `facingRowInset`,
 * DF176) minus the material outside the region grown by R: on a stock-edge (open) side the cut
 * reaches `overshoot` past the stock as a whole facing's; on an inner side the tool's edge stays
 * on the boundary. C is cut down to where the tool reaches the region (within `R + overshoot` of
 * it), so no row runs wholly in air.
 */
import { EPSILON, type Vec2 } from '../geometry/model'
import { chainBounds, line, regionLoops, type Loop, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { shapeOutline } from '../geometry/outline'
import { flattenRegion } from '../geometry/prism'
import { Err, Ok, type AppResult } from '../../shared/result'
import { noSteps, type Steps } from '../workers/steps'
import {
  commonIssues,
  cutLevels,
  cutTop,
  passSteps,
  rowDepths,
  toolpath,
  unboundedCutting,
} from './common'
import {
  bulgeFits,
  clipRows,
  enterRow,
  facingRowInset,
  MIN_RAMP_SPAN,
  uTurn,
  uTurnsFit,
} from './facing'
import { reaching } from './keep-out'
import type { FacingInput, Toolpath } from './model'
import { MoveBuilder, segLength, segPoint, segReverse, type Seg } from './path'
import { elementSeg } from './region-rings'

/** Links and row ends may graze C by this (mm), well under the 0.01 mm coverage tolerance. */
const SLACK = 1e-4
/** Region corners the rows' ends leave thinner than this (mm) are not reached for (DF176). */
const CORNER_SLIVER = 0.005

type Span = readonly [number, number]

const rect = (u0: number, v0: number, u1: number, v1: number): Region => {
  const p: Vec2[] = [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
  ]
  return {
    pieces: [{ outer: { elements: p.map((a, i) => line(a, p[(i + 1) % 4]!)) }, holes: [] }],
  }
}

/**
 * The face whose sides are open (face frame): the stock face, or (PF3) the part frame of a
 * framed part, past which lies the waste. Without `part` exactly the stock's `0 … length`.
 */
function openFace(input: Pick<FacingInput, 'stock' | 'part'>): {
  u0: number
  v0: number
  u1: number
  v1: number
} {
  const p = input.part
  if (p === undefined) return { u0: 0, v0: 0, u1: input.stock.length, v1: input.stock.width }
  return { u0: p.at[0], v0: p.at[1], u1: p.at[0] + p.length, v1: p.at[1] + p.width }
}

/** `steps.step()` before every level. */
export function generateRegionFacing(
  input: FacingInput,
  port: Region2dPort,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const { tool, heights, stock, operation: op, strategy: st } = input
  let cutting = input.cutting
  const issues = commonIssues(input)
  issues.positive('operation.depth', op.depth)
  issues.nonNegative('strategy.overshoot', st.overshoot)
  const R = tool.diameter / 2
  if (cutting.stepover > 0.9 * tool.diameter + EPSILON)
    issues.rule(
      'invariant',
      'cutting.stepover',
      'atMost',
      'stepover must be ≤ 0.9 × tool diameter',
      {
        stepover: cutting.stepover,
        max: 0.9 * tool.diameter,
      },
    )
  const flatRadius = R - tool.cornerRadius
  if (tool.diameter > 0 && flatRadius <= EPSILON)
    issues.rule('check', 'tool', 'noFlat', 'the tool has no flat bottom to face with', {
      cornerRadius: tool.cornerRadius,
    })
  const where = 'generateRegionFacing'
  const ok = issues.result(where, input.planOperationId)
  if (ok.isErr()) return Err(ok.unwrapErr())
  const centre = centreRegion(input, port)
  if (centre.isErr()) return Err(centre.unwrapErr())
  const c = centre.unwrap()
  if (c === undefined) {
    issues.rule('check', 'operation.region', 'noFit', 'the tool does not fit the region', {
      diameter: tool.diameter,
    })
    return Err(issues.result(where, input.planOperationId).unwrapErr())
  }
  const { region: C, own, open, forbidden } = c

  // (u, v) = (along, across) the rows, as a whole facing's
  const xy = (u: number, v: number): Vec2 => (st.axis === 'x' ? [u, v] : [v, u])
  const vAxis = st.axis === 'x' ? 1 : 0
  const ownBox = chainBounds(own.pieces.flatMap((p) => p.outer.elements))!
  // rows over the tool centres above the face: an end on a stock edge or on the rows' ends there
  // is open (the outer row puts the flat edge `overshoot` past the stock, as a whole facing's),
  // else an inner side bounds it
  // PF3: on a framed part the face is the part frame (its sides open into the waste)
  const pf = openFace(input)
  const onFace = port.intersect(C, rect(pf.u0, pf.v0, pf.u1, pf.v1))
  if (onFace.isErr()) return Err(onFace.unwrapErr())
  const box =
    chainBounds(onFace.unwrap().pieces.flatMap((p) => p.outer.elements)) ??
    chainBounds(C.pieces.flatMap((p) => p.outer.elements))!
  const lowEdge = vAxis === 1 ? pf.v0 : pf.u0
  const size = vAxis === 1 ? pf.v1 : pf.u1
  const edge = Math.max(0, -open) + EPSILON
  // DF256: the window across the rows bounds them (C is already within it)
  const wAlong = st.window?.[st.axis === 'x' ? 'u' : 'v']
  const wAcross = st.window?.[st.axis === 'x' ? 'v' : 'u']
  const rows =
    clipRows(
      box.min[vAxis] <= lowEdge + edge
        ? ownBox.min[vAxis] - st.overshoot + flatRadius
        : box.min[vAxis],
      box.max[vAxis] >= size - edge
        ? ownBox.max[vAxis] + st.overshoot - flatRadius
        : box.max[vAxis],
      Math.min(cutting.stepover, 2 * flatRadius),
      wAcross,
    ) ?? []
  const spans = rowSpans(C, rows, st.axis)
  const climbForward = st.axis === 'y'
  const forward = st.direction === 'climb' ? climbForward : !climbForward
  // a tool position whose disc clears the stock: entered by a plunge, linked at depth
  const offStock = (p: Vec2): 'u0' | 'u1' | 'v0' | 'v1' | undefined =>
    p[0] <= -R - EPSILON
      ? 'u0'
      : p[0] >= stock.length + R + EPSILON
        ? 'u1'
        : p[1] <= -R - EPSILON
          ? 'v0'
          : p[1] >= stock.width + R + EPSILON
            ? 'v1'
            : undefined
  // PF3: a tool position whose disc reaches past the part frame over the stock (into the waste);
  // never without one. DF913: the disc, not the centre: with a stepover over the radius the rows'
  // ends stop inside the frame (DF176), and a link there still sweeps the waste by its edge
  const inWaste = (p: Vec2): boolean =>
    input.part !== undefined &&
    offStock(p) === undefined &&
    (p[0] - R < pf.u0 - EPSILON ||
      p[0] + R > pf.u1 + EPSILON ||
      p[1] - R < pf.v0 - EPSILON ||
      p[1] + R > pf.v1 + EPSILON)
  // the cuts of a level in order: each row's spans in the row's direction; a span too short to
  // ramp along with both ends over the stock is left to the boundary pass, which runs over it
  const cuts: { v: number; from: number; to: number }[] = []
  let k = 0
  for (const [i, v] of rows.entries()) {
    const row = spans[i]!.filter(
      ([a, b]) =>
        b - a >= MIN_RAMP_SPAN ||
        offStock(xy(a, v)) !== undefined ||
        offStock(xy(b, v)) !== undefined,
    )
    if (row.length === 0) continue
    const fwd = st.pattern === 'oneWay' || k % 2 === 0 ? forward : !forward
    k++
    for (const [a, b] of fwd ? row : [...row].reverse())
      cuts.push({ v, from: fwd ? a : b, to: fwd ? b : a })
  }
  if (cuts.length === 0) {
    issues.rule('check', 'operation.region', 'noFit', 'the tool does not fit the region', {
      diameter: tool.diameter,
    })
    return Err(issues.result(where, input.planOperationId).unwrapErr())
  }
  // an inner side: C's boundary where the tool's edge is on the region's boundary inside the face
  const sides = regionLoops(forbidden)
  const touches = (m: Vec2): boolean => {
    const d = port.distance(sides, m)
    if (d === undefined || Math.abs(d.distance - R) > 1e-3) return false
    const [x, y] = d.point
    return x > pf.u0 + EPSILON && x < pf.u1 - EPSILON && y > pf.v0 + EPSILON && y < pf.v1 - EPSILON
  }
  const boundary = boundaryChains(C, touches, cuts, st.axis, st.direction === 'climb')
  // DF1178: every row but the first is bounded by the stepover only where all are one piece of
  // the same length, cut one way, and nothing runs along inner sides
  const bounded =
    st.pattern === 'oneWay' &&
    boundary.length === 0 &&
    cuts.length === rows.length &&
    cuts.every(
      (c, i) =>
        c.v === rows[i] &&
        Math.abs(c.from - cuts[0]!.from) <= 1e-3 &&
        Math.abs(c.to - cuts[0]!.to) <= 1e-3,
    )
  if (!bounded) cutting = unboundedCutting(cutting)

  const slack = port.offset(C, -SLACK)
  if (slack.isErr()) return Err(slack.unwrapErr())
  const inside = (a: Vec2, b: Vec2): boolean => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25))
    for (let i = 0; i <= n; i++) {
      const t = i / n
      if (!port.contains(slack.unwrap(), [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]))
        return false
    }
    return true
  }

  // DF220 A2 (AQ5): a zigzag's rows turn on a semicircle past an open (stock-edge) side where
  // the bulge fits the travel; on inner sides they step straight
  let uLo = Infinity
  let uHi = -Infinity
  for (const cut of cuts) {
    uLo = Math.min(uLo, cut.from, cut.to)
    uHi = Math.max(uHi, cut.from, cut.to)
  }
  const turns =
    rows.length > 1 &&
    uTurnsFit(uHi - uLo, Math.abs(rows[1]! - rows[0]!), input.travel?.[st.axis === 'x' ? 0 : 1]) &&
    bulgeFits(uLo, uHi, Math.abs(rows[1]! - rows[0]!), wAlong)

  const retract = heights.retractHeight
  const b = new MoveBuilder()
  const at = (p: Vec2, z: number): [number, number, number] => [p[0], p[1], z]
  const enter = (from: Vec2, along: Vec2, z: number, top: number) =>
    enterRow(b, from, along, z, top, offStock(from) !== undefined, cutting, heights)

  const zs = cutLevels(0, -op.depth, cutting.stepdown, input.material)
  const firstTop = cutTop(0, -op.depth, input.material)
  const pass = passSteps(steps, zs.length)
  for (const [lv, z] of zs.entries()) {
    const step = pass(lv)
    if (step.isErr()) return Err(step.unwrapErr())
    const top = lv === 0 ? firstTop : zs[lv - 1]!
    b.pass(st.floorPass === true ? 'floor' : 'rough')
    let last: Vec2 | undefined
    let prev: (typeof cuts)[number] | undefined
    for (const [i, cut] of cuts.entries()) {
      const from = xy(cut.from, cut.v)
      const to = xy(cut.to, cut.v)
      const offSide =
        last !== undefined && offStock(last) !== undefined && offStock(last) === offStock(from)
      const linked =
        last !== undefined && st.pattern === 'zigzag' && (offSide || inside(last, from))
      // a U-turn: off the stock on the same side, back the way the last row came, one row on
      const uTurned =
        linked &&
        turns &&
        offSide &&
        prev !== undefined &&
        Math.abs(prev.to - cut.from) <= 1e-6 &&
        Math.abs(prev.v - cut.v) > EPSILON &&
        prev.to - prev.from > 0 !== cut.to - cut.from > 0
      if (uTurned) {
        const out = xy(prev!.to > prev!.from ? 1 : -1, 0)
        b.seg({ seg: uTurn(last!, from, out), z0: z, z1: z }, cutting.feedRate, 'link')
      } else if (linked)
        // PF3: a link along the rows' ends that reaches the waste cuts it (the waste is material,
        // the band is the operation's): a cut, as the rows are
        b.line(at(from, z), cutting.feedRate, inWaste(last!) || inWaste(from) ? 'cut' : 'link')
      else {
        if (last !== undefined) b.rapid(at(last, retract), 'retract')
        let above = top
        for (const d of rowDepths(i, top, z, cutting)) {
          enter(from, to, d, above)
          above = d
          if (d <= z + EPSILON) continue
          b.line(at(to, d), cutting.feedRate, 'cut')
          b.rapid(at(to, retract), 'retract')
        }
      }
      b.line(at(to, z), cutting.feedRate, 'cut')
      last = to
      prev = cut
    }
    // the inner sides: no cusps between the rows' ends on a slanted or curved boundary
    for (const chain of boundary) {
      const start = segPoint(chain[0]!, 0)
      b.rapid(at(last!, retract), 'retract')
      b.rapid(at(start, retract), 'traverse')
      b.line(at(start, z), cutting.plungeRate, 'plunge')
      for (const s of chain) b.seg({ seg: s, z0: z, z1: z }, cutting.feedRate, 'cut')
      last = segPoint(chain.at(-1)!, 1)
    }
    b.rapid(at(last!, retract), 'retract')
  }
  const end = b.position!
  b.rapid([end[0], end[1], heights.clearanceHeight], 'retract')
  return Ok(toolpath(input, b.build()))
}

/**
 * The tool-centre region (face frame) and the region within the face; undefined when the tool
 * fits nowhere or the region misses the face.
 */
export function centreRegion(
  input: Pick<
    FacingInput,
    'tool' | 'stock' | 'operation' | 'strategy' | 'cutting' | 'part' | 'framedClosed'
  >,
  port: Region2dPort,
): AppResult<{ region: Region; own: Region; open: number; forbidden: Region } | undefined> {
  const { tool, operation: op, strategy: st } = input
  const pf = openFace(input)
  const R = tool.diameter / 2
  const flatRadius = R - tool.cornerRadius
  // how far C reaches past an open stock edge (negative: it stops inside it), DF176
  const open = -facingRowInset(
    st.overshoot,
    flatRadius,
    Math.min(input.cutting.stepover, 2 * flatRadius),
  )
  const face = rect(pf.u0, pf.v0, pf.u1, pf.v1)
  const outline = op.region === undefined ? face : regionOf(op.region)
  const own = port.intersect(outline, face)
  if (own.isErr()) return Err(own.unwrapErr())
  if (own.unwrap().pieces.length === 0) return Ok(undefined)
  const forbidden = port.difference(face, own.unwrap())
  if (forbidden.isErr()) return Err(forbidden.unwrapErr())
  const g = st.overshoot + R
  const grown =
    forbidden.unwrap().pieces.length === 0
      ? Ok(forbidden.unwrap())
      : port.offset(forbidden.unwrap(), -R)
  if (grown.isErr()) return Err(grown.unwrapErr())
  // the face grown by `open` (the rows' ends at the stock edges) and by `g` (the most C may reach)
  const free = (d: number) =>
    port
      .difference(rect(pf.u0 - d, pf.v0 - d, pf.u1 + d, pf.v1 + d), grown.unwrap())
      .andThen((f) => port.intersect(f, reach))
  const reached = port.offset(own.unwrap(), -g)
  if (reached.isErr()) return Err(reached.unwrapErr())
  const reach = reached.unwrap()
  const ce = free(open)
  if (ce.isErr()) return Err(ce.unwrapErr())
  // where an inner side meets an open one the rows' ends leave a corner of the region (DF176):
  // C reaches out there (up to `g`) as far as the tool's flat needs to cover it
  const lost = port
    .offset(ce.unwrap(), -flatRadius)
    .andThen((cov) => port.difference(own.unwrap(), cov))
    .andThen((u) => port.offset(u, CORNER_SLIVER))
    .andThen((u) => port.offset(u, -CORNER_SLIVER))
  if (lost.isErr()) return Err(lost.unwrapErr())
  let c = ce.unwrap()
  if (lost.unwrap().pieces.length > 0 && open < g) {
    const more = port
      .offset(lost.unwrap(), -flatRadius - CORNER_SLIVER)
      .andThen((m) => free(g).andThen((f) => port.intersect(m, f)))
      .andThen((m) => port.union(c, m))
    if (more.isErr()) return Err(more.unwrapErr())
    c = more.unwrap()
  }
  if (input.framedClosed === true) c = reaching(port, c, own.unwrap(), R - SLACK)
  // DF256: the tool centre within the work area's window
  const w = st.window
  if (w !== undefined && c.pieces.length > 0) {
    const FAR = 1e6
    const u = w.u ?? [-FAR, FAR]
    const v = w.v ?? [-FAR, FAR]
    const inWindow = port.intersect(c, rect(u[0], v[0], u[1], v[1]))
    if (inWindow.isErr()) return Err(inWindow.unwrapErr())
    c = inWindow.unwrap()
  }
  return Ok(
    c.pieces.length === 0
      ? undefined
      : { region: c, own: own.unwrap(), open, forbidden: forbidden.unwrap() },
  )
}

function regionOf(shape: NonNullable<FacingInput['operation']['region']>): Region {
  const o = shapeOutline(shape)
  return o.kind === 'region' ? o.region : { pieces: [] }
}

/**
 * Per row, C's spans along it (sorted, `u` of the row frame): even-odd crossings of the row with
 * C flattened inside itself (chords within `SLACK` of the arcs).
 */
function rowSpans(C: Region, rows: readonly number[], axis: 'x' | 'y'): Span[][] {
  const [a, b] = axis === 'x' ? [0, 1] : [1, 0]
  const rings = flattenRegion(C, 'shrink', SLACK).map((r) => r.points)
  const lo = rows[0]!
  const hi = rows.at(-1)!
  return rows.map((row0) => {
    // the outer rows may lie on C's edge: read just inside it
    const v = row0 === hi && hi > lo ? hi - 1e-7 : row0 === lo ? lo + 1e-7 : row0
    const us: number[] = []
    for (const pts of rings)
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const p = pts[i]!
        const q = pts[j]!
        if (p[b]! > v !== q[b]! > v)
          us.push(p[a]! + ((v - p[b]!) * (q[a]! - p[a]!)) / (q[b]! - p[b]!))
      }
    us.sort((x, y) => x - y)
    const row: Span[] = []
    for (let i = 0; i + 1 < us.length; i += 2) {
      const prev = row.at(-1)
      // spans meeting at a point (C pinched there) run on as one
      if (prev !== undefined && us[i]! - prev[1] <= SLACK)
        row[row.length - 1] = [prev[0], us[i + 1]!]
      else if (us[i + 1]! - us[i]! > EPSILON) row.push([us[i]!, us[i + 1]!])
    }
    return row
  })
}

/**
 * The inner sides of C as chains of `Seg`s: its boundary elements whose middle is where the tool
 * `touches` the region's boundary within the face (DF176: an open side of C may lie inside the
 * face, and C may reach past it at an inner side), less straight pieces along a row (the row
 * already cuts there). Climb keeps the material on
 * the right: C's loops in their own direction (outer counter-clockwise, holes clockwise).
 */
export function boundaryChains(
  C: Region,
  touches: (m: Vec2) => boolean,
  rows: readonly { v: number; from: number; to: number }[],
  axis: 'x' | 'y',
  climb: boolean,
): Seg[][] {
  const out: Seg[][] = []
  const onRow = (s: Seg): boolean => {
    if (s.kind !== 'line') return false
    const a = axis === 'x' ? 1 : 0
    const u0 = Math.min(s.from[1 - a]!, s.to[1 - a]!)
    const u1 = Math.max(s.from[1 - a]!, s.to[1 - a]!)
    return (
      Math.abs(s.from[a] - s.to[a]) <= EPSILON &&
      rows.some(
        (r) =>
          Math.abs(r.v - s.from[a]) <= 1e-6 &&
          Math.min(r.from, r.to) <= u0 + SLACK &&
          Math.max(r.from, r.to) >= u1 - SLACK,
      )
    )
  }
  const inner = (s: Seg): boolean => {
    return touches(segPoint(s, 0.5)) && !onRow(s)
  }
  for (const loop of regionLoops(C)) {
    const segs = loopSegs(loop)
    const keep = segs.map(inner)
    if (keep.every((x) => x)) {
      out.push(segs)
      continue
    }
    // start right after a dropped piece, so each chain is whole
    const first = keep.findIndex((x) => !x)
    let chain: Seg[] = []
    for (let i = 1; i <= segs.length; i++) {
      const j = (first + i) % segs.length
      if (keep[j]) chain.push(segs[j]!)
      else if (chain.length > 0) {
        out.push(chain)
        chain = []
      }
    }
    if (chain.length > 0) out.push(chain)
  }
  const kept = out.filter((ch) => ch.reduce((n, s) => n + segLength(s), 0) > 1e-3)
  return climb ? kept : kept.map((ch) => [...ch].reverse().map(segReverse))
}

function loopSegs(l: Loop): Seg[] {
  const out: Seg[] = []
  for (const e of l.elements) {
    const s = elementSeg(e)
    if (s !== undefined) out.push(s)
  }
  return out
}

// The Plan operation drawing as a pure model (v0.7 PW9): a pass's toolpath moves as flat
// segments with their role groups (arcs and helices as short chords, drill cycles as marks with
// their peck schedule), the views they are drawn in (plan: setup WCS X, Y from the top; section:
// X, Z, the moves projected), the dimensions of each pass type with their anchors found in the
// moves, measured values and edit targets, and where a dimension sits: at the rule offset, or at
// its stored offset (model mm from its anchor, `PlanOperation.drawing`). No DOM, no React.
// Doc: docs/plans/proposal-plan-workbench.md#2d-drawing-view, #implementation-pw9
import type { PassType } from '../../../../../../core/plan/passes/model'
import type { FeedField } from '../../../../../../core/plan/plan.dto'
import type { StrategyKey } from '../../../../../../core/plan/passes/fields'
import type { MoveRole, Pass, Toolpath, Vec3 } from '../../../../../../core/toolpath/model'
import { peckDepths } from '../../../../../../core/toolpath/stats'
import { segmentGroupOfRole, type RoleGroup } from '../../../../viewport/toolpath-lines'

export type Pt = readonly [number, number]

/** One straight piece of a move (arcs are cut in chords of at most `ARC_STEP`). */
export interface DrawSegment {
  readonly a: Vec3
  readonly b: Vec3
  readonly role: MoveRole
  readonly group: RoleGroup
  readonly rapid: boolean
}

/** A drill cycle: its hole, top, bottom, retract level and each peck's bottom (Z, mm). */
export interface DrillMark {
  readonly at: Pt
  readonly top: number
  readonly bottom: number
  readonly retract: number
  readonly pecks: readonly number[]
}

/** The first helix of a pass (its entry): centre and radius of the tool centre's circle. */
export interface Helix {
  readonly centre: Pt
  readonly radius: number
}

/** A pass's moves, flat. */
export interface PassMoves {
  readonly segments: readonly DrawSegment[]
  readonly drills: readonly DrillMark[]
  readonly helix: Helix | undefined
  /** Where its first entry (plunge, ramp or drill) starts, plan view. */
  readonly entry: Pt | undefined
}

export interface Box2 {
  readonly min: Pt
  readonly max: Pt
}

/** The largest angle (rad) of one chord of an arc. */
const ARC_STEP = (8 * Math.PI) / 180
const EPS = 1e-6
/** Levels and intersections closer than this (mm) are one. */
const SAME = 1e-3

/** The moves of the toolpath's passes that `keep` accepts, flat (positions carry on between passes). */
export function passMoves(toolpath: Toolpath, keep: (p: Pass) => boolean): PassMoves {
  const segments: DrawSegment[] = []
  const drills: DrillMark[] = []
  let helix: Helix | undefined
  let entry: Pt | undefined
  let pos: Vec3 | undefined
  const push = (a: Vec3, b: Vec3, role: MoveRole, rapid: boolean, kept: boolean) => {
    if (!kept) return
    if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < EPS) return
    segments.push({ a, b, role, group: segmentGroupOfRole(role), rapid })
    if (entry === undefined && (role === 'plunge' || role === 'ramp')) entry = [a[0], a[1]]
  }
  for (const pass of toolpath.passes) {
    const kept = keep(pass)
    for (const m of pass.moves) {
      if (m.kind === 'drill') {
        const pecks =
          m.cycle === 'simple' || m.peck === undefined || m.peck <= 0
            ? [m.bottom]
            : peckDepths(m.top, m.bottom, m.peck, m.decrement, m.minPeck)
        if (kept) {
          drills.push({ at: m.at, top: m.top, bottom: m.bottom, retract: m.retract, pecks })
          entry ??= [m.at[0], m.at[1]]
        }
        pos = [m.at[0], m.at[1], m.retract]
        continue
      }
      const from = pos
      pos = m.to
      if (from === undefined) continue
      if (m.kind === 'arc') {
        const c = m.center
        const r0 = Math.hypot(from[0] - c[0], from[1] - c[1])
        const a0 = Math.atan2(from[1] - c[1], from[0] - c[0])
        const a1 = Math.atan2(m.to[1] - c[1], m.to[0] - c[0])
        let sweep = m.cw ? a0 - a1 : a1 - a0
        while (sweep <= EPS) sweep += 2 * Math.PI
        if (kept && helix === undefined && m.role === 'ramp' && r0 > EPS)
          helix = { centre: [c[0], c[1]], radius: r0 }
        const n = Math.max(1, Math.ceil(sweep / ARC_STEP))
        const r1 = Math.hypot(m.to[0] - c[0], m.to[1] - c[1])
        let prev: Vec3 = from
        for (let i = 1; i <= n; i++) {
          const t = i / n
          const ang = a0 + (m.cw ? -1 : 1) * sweep * t
          const r = r0 + (r1 - r0) * t
          const p: Vec3 =
            i === n
              ? m.to
              : [
                  c[0] + r * Math.cos(ang),
                  c[1] + r * Math.sin(ang),
                  from[2] + (m.to[2] - from[2]) * t,
                ]
          push(prev, p, m.role, false, kept)
          prev = p
        }
        continue
      }
      push(from, m.to, m.role, m.kind === 'rapid', kept)
    }
  }
  return { segments, drills, helix, entry }
}

/** The moves of one plan pass (`Pass.passId`); all of them for `undefined`. */
/**
 * A `keep` for `passMoves`: the toolpath passes cut by the plan pass of `type` (a toolpath pass's
 * `passId` is the pass type, `tagPasses`; an untagged one follows the pass before it, as
 * `sectionToolpath`); `others` keeps the rest instead. Call once per `passMoves`.
 */
export function ofPassType(type: string, others = false): (p: Pass) => boolean {
  let previous = false
  return (p) => {
    const mine = p.passId === undefined ? previous : p.passId === type
    previous = mine
    return mine !== others
  }
}

/** The moves of the plan pass of `type`, or the whole toolpath (undefined). */
export const movesOfPass = (toolpath: Toolpath, type: string | undefined): PassMoves =>
  passMoves(toolpath, type === undefined ? () => true : ofPassType(type))

const isCutting = (s: DrawSegment): boolean => s.group === 'cut'
const level = (s: DrawSegment): boolean => isCutting(s) && Math.abs(s.a[2] - s.b[2]) < EPS

/** The Z levels of the pass's horizontal cutting moves, highest first (one per `SAME` band). */
export function cutLevels(moves: PassMoves): number[] {
  const zs = moves.segments.filter(level).map((s) => s.a[2])
  for (const d of moves.drills) zs.push(d.bottom)
  zs.sort((a, b) => b - a)
  const out: number[] = []
  for (const z of zs) if (out.length === 0 || out[out.length - 1]! - z > SAME) out.push(z)
  return out
}

/** The plan-view box of the moves that touch material (cutting, entry, leads; drill holes). */
export function planBox(moves: PassMoves): Box2 | undefined {
  const xs: number[] = []
  const ys: number[] = []
  for (const s of moves.segments)
    if (s.group !== 'nonCutting') {
      xs.push(s.a[0], s.b[0])
      ys.push(s.a[1], s.b[1])
    }
  for (const d of moves.drills) {
    xs.push(d.at[0])
    ys.push(d.at[1])
  }
  if (xs.length === 0) return undefined
  return { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] }
}

/** The section box (X, Z) of the same moves, with the stock top Z0 and the drills' retracts. */
export function sectionBox(moves: PassMoves): Box2 | undefined {
  const xs: number[] = []
  const zs: number[] = [0]
  for (const s of moves.segments)
    if (s.group !== 'nonCutting') {
      xs.push(s.a[0], s.b[0])
      zs.push(s.a[2], s.b[2])
    }
  for (const d of moves.drills) {
    xs.push(d.at[0])
    zs.push(d.bottom, d.retract)
  }
  if (xs.length === 0) return undefined
  return { min: [Math.min(...xs), Math.min(...zs)], max: [Math.max(...xs), Math.max(...zs)] }
}

export function unionBox(boxes: readonly (Box2 | undefined)[]): Box2 | undefined {
  const bs = boxes.filter((b): b is Box2 => b !== undefined)
  if (bs.length === 0) return undefined
  return {
    min: [Math.min(...bs.map((b) => b.min[0])), Math.min(...bs.map((b) => b.min[1]))],
    max: [Math.max(...bs.map((b) => b.max[0])), Math.max(...bs.map((b) => b.max[1]))],
  }
}

/**
 * Where the cutting moves at `z` (any Z when undefined) cross the probe line through `at` across
 * `axis` (0: a line of constant Y, crossings are X values; 1: constant X, Y values), sorted.
 */
export function crossings(
  moves: PassMoves,
  axis: 0 | 1,
  at: number,
  z: number | undefined,
): number[] {
  const o = axis === 0 ? 1 : 0
  const out: number[] = []
  for (const s of moves.segments) {
    if (!isCutting(s)) continue
    if (z !== undefined && !(Math.abs(s.a[2] - z) < SAME && Math.abs(s.b[2] - z) < SAME)) continue
    const da = s.a[o] - at
    const db = s.b[o] - at
    if (da * db > 0 || (Math.abs(da) < EPS && Math.abs(db) < EPS)) continue
    const t = Math.abs(da - db) < EPS ? 0 : da / (da - db)
    out.push(s.a[axis] + (s.b[axis] - s.a[axis]) * t)
  }
  out.sort((a, b) => a - b)
  const merged: number[] = []
  for (const v of out)
    if (merged.length === 0 || v - merged[merged.length - 1]! > SAME) merged.push(v)
  return merged
}

/** The probe line through the centre of the moves' box: across X when it crosses ≥ 2 moves, else Y. */
function probe(
  moves: PassMoves,
  z: number | undefined,
): { axis: 0 | 1; at: number; hits: number[] } | undefined {
  const box = planBox(moves)
  if (box === undefined) return undefined
  const cy = (box.min[1] + box.max[1]) / 2
  const cx = (box.min[0] + box.max[0]) / 2
  const x = crossings(moves, 0, cy, z)
  if (x.length >= 2) return { axis: 0, at: cy, hits: x }
  const y = crossings(moves, 1, cx, z)
  if (y.length >= 2) return { axis: 1, at: cx, hits: y }
  return x.length > 0
    ? { axis: 0, at: cy, hits: x }
    : y.length > 0
      ? { axis: 1, at: cx, hits: y }
      : undefined
}

const onProbe = (axis: 0 | 1, along: number, at: number): Pt =>
  axis === 0 ? [along, at] : [at, along]

// ── dimensions ──────────────────────────────────────────────────────────────────────────────

/** The dimensions a pass type may show (proposal § 2D drawing view, as built in PW9). */
export const DIM_KEYS = [
  'stepover',
  'stockRadial',
  'helixD',
  'allowance',
  'stepdown',
  'stockAxial',
  'finishStepdown',
  'depth',
  'firstPeck',
  'retract',
] as const
export type DimKey = (typeof DIM_KEYS)[number]

/** What double-clicking the value edits: a pass param, or a feeds field of the pass. */
export type EditTarget =
  | { readonly kind: 'param'; readonly key: StrategyKey }
  | { readonly kind: 'feed'; readonly field: Extract<FeedField, 'stepover' | 'stepdown'> }

export type DrawingView = 'plan' | 'section'

export interface Dimension {
  /** `<pass id>.<dimension key>`: the key of its stored offset. */
  readonly key: string
  readonly dim: DimKey
  readonly view: DrawingView
  /** The measured feature's two ends (plan: X, Y; section: X, Z; mm). */
  readonly a: Pt
  readonly b: Pt
  /** Measured length, mm. */
  readonly value: number
  /** The side its rule position is on (a unit vector across the measured direction). */
  readonly side: Pt
  /** Absent: read-only (a design value, or no field). */
  readonly edit?: EditTarget
}

/** What the dimensions are measured from. */
export interface DimensionInput {
  readonly passId: string
  readonly type: PassType
  /** The shown pass's moves (a roughing pass: its machining operation's toolpath). */
  readonly moves: PassMoves
  /** Every pass of the operation (for a finishing pass's cut wall, a floor's clearing level). */
  readonly operation: PassMoves
  /** The operation's cutting pass (its clearing or profile) alone. */
  readonly cutting: PassMoves | undefined
  /** Tool radius of the shown pass and of the operation's own tool (mm). */
  readonly radius: number
  readonly operationRadius: number
}

const LEFT: Pt = [-1, 0]
const DOWN: Pt = [0, -1]

const span = (a: Pt, b: Pt): number => Math.hypot(b[0] - a[0], b[1] - a[1])

/** The stepover on the probe line at the pass's lowest level, between its first two crossings. */
function stepoverDim(input: DimensionInput, key: string, edit: EditTarget): Dimension | undefined {
  const lv = cutLevels(input.moves)
  const p = probe(input.moves, lv[lv.length - 1])
  if (p === undefined || p.hits.length < 2) return undefined
  const a = onProbe(p.axis, p.hits[0]!, p.at)
  const b = onProbe(p.axis, p.hits[1]!, p.at)
  return {
    key,
    dim: 'stepover',
    view: 'plan',
    a,
    b,
    value: span(a, b),
    side: p.axis === 0 ? DOWN : LEFT,
    edit,
  }
}

/**
 * The stock between the cut wall of `cut` (tool radius `rc`) and the finished wall of `fin`
 * (radius `rf`) on the probe line through `fin`, on its low side: each wall is the tool centre's
 * first crossing ∓ the radius, on the side away from the cut.
 */
function wallStock(
  cut: PassMoves,
  rc: number,
  fin: PassMoves,
  rf: number,
): { a: Pt; b: Pt; axis: 0 | 1 } | undefined {
  const p = probe(fin, undefined)
  if (p === undefined) return undefined
  const c = crossings(cut, p.axis, p.at, undefined)
  if (c.length === 0) return undefined
  const xf = p.hits[0]!
  const xc = c[0]!
  if (Math.abs(xc - xf) < SAME) return undefined
  const s = Math.sign(xc - xf)
  return {
    a: onProbe(p.axis, xf - s * rf, p.at),
    b: onProbe(p.axis, xc - s * rc, p.at),
    axis: p.axis,
  }
}

/** A vertical section dimension between Z `z0` and `z1` at X `x` (left of the moves). */
function zDim(
  key: string,
  dim: DimKey,
  x: number,
  z0: number,
  z1: number,
  edit?: EditTarget,
): Dimension | undefined {
  if (!(Math.abs(z0 - z1) > SAME)) return undefined
  const a: Pt = [x, Math.max(z0, z1)]
  const b: Pt = [x, Math.min(z0, z1)]
  return {
    key,
    dim,
    view: 'section',
    a,
    b,
    value: a[1] - b[1],
    side: LEFT,
    ...(edit ? { edit } : {}),
  }
}

const PARAM = (key: StrategyKey): EditTarget => ({ kind: 'param', key })
const FEED = (field: 'stepover' | 'stepdown'): EditTarget => ({ kind: 'feed', field })

/**
 * The dimensions of the shown pass (proposal § 2D drawing view; the table in § Implementation
 * (PW9)): each only where its anchor exists in the moves.
 */
export function passDimensions(input: DimensionInput): Dimension[] {
  const { passId, type, moves } = input
  const k = (d: DimKey) => `${passId}.${d}`
  const out: (Dimension | undefined)[] = []
  const levels = cutLevels(moves)
  const sec = sectionBox(moves)
  const x = sec?.min[0] ?? 0
  const lowest = levels[levels.length - 1]
  const stepdown = (edit: EditTarget, dim: DimKey = 'stepdown') =>
    levels.length >= 2 ? zDim(k(dim), dim, x, levels[0]!, levels[1]!, edit) : undefined
  const helix = (edit: EditTarget): Dimension | undefined => {
    const h = moves.helix
    if (h === undefined) return undefined
    const a: Pt = [h.centre[0] - h.radius, h.centre[1]]
    const b: Pt = [h.centre[0] + h.radius, h.centre[1]]
    return {
      key: k('helixD'),
      dim: 'helixD',
      view: 'plan',
      a,
      b,
      value: 2 * h.radius,
      side: [0, 1],
      edit,
    }
  }
  const depth = () => (lowest === undefined ? undefined : zDim(k('depth'), 'depth', x, 0, lowest))
  switch (type) {
    case 'rough': {
      out.push(stepoverDim(input, k('stepover'), FEED('stepover')))
      // the finished wall: the operation's outermost ring (its walls pass, else its clearing)
      const w = wallStock(moves, input.radius, input.operation, input.operationRadius)
      if (w !== undefined)
        out.push({
          key: k('stockRadial'),
          dim: 'stockRadial',
          view: 'plan',
          a: w.a,
          b: w.b,
          value: span(w.a, w.b),
          side: w.axis === 0 ? [0, 1] : [1, 0],
          edit: PARAM('stockRadial'),
        })
      out.push(helix(PARAM('helixDiameter')))
      out.push(stepdown(FEED('stepdown')))
      const opLow = cutLevels(input.operation).at(-1)
      if (opLow !== undefined && lowest !== undefined)
        out.push(zDim(k('stockAxial'), 'stockAxial', x, lowest, opLow, PARAM('stockAxial')))
      break
    }
    case 'clear':
      out.push(stepoverDim(input, k('stepover'), FEED('stepover')))
      out.push(helix(PARAM('helixDiameter')))
      out.push(stepdown(FEED('stepdown')))
      out.push(depth())
      break
    case 'walls': {
      const cut = input.cutting
      const w =
        cut === undefined ? undefined : wallStock(cut, input.operationRadius, moves, input.radius)
      if (w !== undefined)
        out.push({
          key: k('allowance'),
          dim: 'allowance',
          view: 'plan',
          a: w.a,
          b: w.b,
          value: span(w.a, w.b),
          side: w.axis === 0 ? [0, 1] : [1, 0],
          edit: PARAM('finishAllowance'),
        })
      out.push(stepdown(PARAM('finishStepdown'), 'finishStepdown'))
      break
    }
    case 'floor': {
      out.push(stepoverDim(input, k('stepover'), FEED('stepover')))
      const clearLow = input.cutting === undefined ? undefined : cutLevels(input.cutting).at(-1)
      if (clearLow !== undefined && lowest !== undefined)
        out.push(zDim(k('allowance'), 'allowance', x, clearLow, lowest, PARAM('floorAllowance')))
      break
    }
    case 'profile':
      out.push(stepdown(FEED('stepdown')))
      out.push(depth())
      break
    case 'drill': {
      const d = moves.drills[0]
      if (d !== undefined) {
        const dx = d.at[0]
        if (d.pecks.length > 1)
          out.push(zDim(k('firstPeck'), 'firstPeck', dx, d.top, d.pecks[0]!, PARAM('peckDepth')))
        out.push(zDim(k('retract'), 'retract', dx, d.retract, d.top))
        out.push(zDim(k('depth'), 'depth', dx, d.top, d.bottom))
      }
      break
    }
    default:
      out.push(depth())
  }
  return out.filter((d): d is Dimension => d !== undefined)
}

// ── placement ───────────────────────────────────────────────────────────────────────────────

/** The rule gap past the view's box, px (the sheet's 8 mm at 1:1 screen scale). */
export const RULE_GAP_PX = 24
/** Each further dimension on the same side of the same view steps out by this, px. */
export const RULE_STEP_PX = 22

export interface PlacedDimension {
  readonly dimension: Dimension
  /** The offset of the dimension line's middle from the anchor's middle (mm, the view's axes). */
  readonly offset: Pt
  /** Whether `offset` is the stored one (dragged), not the rule's. */
  readonly stored: boolean
  /** The dimension line's ends (on the extension lines). */
  readonly line: readonly [Pt, Pt]
  /** Where the value sits (the line's middle moved along by the offset's along part). */
  readonly text: Pt
}

const dot = (a: Pt, b: Pt): number => a[0] * b[0] + a[1] * b[1]

/**
 * The rule offsets of `dims` in their views: outside the view's box on the dimension's side, the
 * rule gap past it, one step further out per earlier dimension on that side (no collision solver);
 * `mmPerPx` turns the px gaps into model mm at the current zoom.
 */
export function ruleOffsets(
  dims: readonly Dimension[],
  boxes: Readonly<Record<DrawingView, Box2 | undefined>>,
  mmPerPx: number,
): Map<string, Pt> {
  const count = new Map<string, number>()
  const out = new Map<string, Pt>()
  for (const d of dims) {
    const box = boxes[d.view]
    const mid: Pt = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2]
    const corners: Pt[] =
      box === undefined
        ? [mid]
        : [box.min, box.max, [box.min[0], box.max[1]], [box.max[0], box.min[1]]]
    const reach = Math.max(...corners.map((c) => dot(c, d.side))) - dot(mid, d.side)
    const sideKey = `${d.view}:${d.side[0]},${d.side[1]}`
    const n = count.get(sideKey) ?? 0
    count.set(sideKey, n + 1)
    const dist = Math.max(0, reach) + (RULE_GAP_PX + n * RULE_STEP_PX) * mmPerPx
    out.set(d.key, [d.side[0] * dist, d.side[1] * dist])
  }
  return out
}

/**
 * Where each dimension is drawn: at its stored offset when the drawing map has one for its key,
 * else at the rule's. The line runs parallel to the measured span, through the anchor's ends moved
 * by the offset's part across it; the value sits at the anchor's middle plus the whole offset.
 */
export function placeDimensions(
  dims: readonly Dimension[],
  stored: Readonly<Record<string, readonly [number, number]>> | undefined,
  rule: ReadonlyMap<string, Pt>,
): PlacedDimension[] {
  return dims.map((d) => {
    const own = stored?.[d.key]
    const offset: Pt = own ?? rule.get(d.key) ?? [0, 0]
    return { dimension: d, offset, stored: own !== undefined, ...lineOf(d, offset) }
  })
}

/** The line and text position of `d` at `offset`. */
export function lineOf(d: Dimension, offset: Pt): { line: readonly [Pt, Pt]; text: Pt } {
  const len = span(d.a, d.b) || 1
  const u: Pt = [(d.b[0] - d.a[0]) / len, (d.b[1] - d.a[1]) / len]
  const along = dot(offset, u)
  const across: Pt = [offset[0] - u[0] * along, offset[1] - u[1] * along]
  const line: [Pt, Pt] = [
    [d.a[0] + across[0], d.a[1] + across[1]],
    [d.b[0] + across[0], d.b[1] + across[1]],
  ]
  const mid: Pt = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2]
  return { line, text: [mid[0] + offset[0], mid[1] + offset[1]] }
}

/** The offset after dragging a dimension by `delta` (model mm) from `from`. */
export const draggedOffset = (from: Pt, delta: Pt): Pt => [from[0] + delta[0], from[1] + delta[1]]

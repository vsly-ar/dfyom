/**
 * Alignment phase 1 (hardening DF78), plan side: a setup's work zero (anywhere, negative X/Y
 * valid) and its alignment points – their expected positions in the setup frame and the WCS,
 * default names, the `plan.alignment` findings and the zero's words. Derived on every call
 * (memoized per loaded plan), never stored. Pure, headless.
 * Doc: docs/modes/alignment.md (Setup work zero, Alignment points, Validity, Implementation
 * (slice 1) S1–S7)
 */
import { holeCentres } from '../design/measure'
import { DIRECTION_LABEL, faceFrame, localStock, type StockSize } from '../geometry/face'
import type { Region2dPort } from '../geometry/2d/port'
import type { Loop } from '../geometry/2d/model'
import {
  applyPlacement,
  unapplyPlacement,
  type OperationGeometry,
  type PartGeometryInput,
  type Vec2,
  type Vec3,
} from '../geometry/model'
import { shapeOutline } from '../geometry/outline'
import { setupFrame, setupWcs, toWcs } from '../toolpath/wcs'
import { partFace } from '../design/workpiece'
import type { PartFrame } from '../design/operation'
import {
  STOCK_CORNERS,
  STOCK_EDGES,
  type AlignmentPointDTO,
  type AlignmentSourceDTO,
  type PartCorner,
  type SetupZeroDTO,
} from './alignment.dto'
import type { PlanWarning } from './checks'
import { planOpLabel } from './labels'
import { partGeometry } from './part-geometry'
import type { LoadedPlan } from './plan'
import { portMemo } from '../geometry/2d/traps'
import type { SetupDTO } from './plan.dto'
import { setupCorner } from './setup-header'
import { setupDirection, setupRotation } from './setups'
import { aidOf, aidPoint, isAid, milledOperations } from './aids'
import { setupOf } from './plan'
import { axisOf, TURN_SHIFT, wrongTurnShift } from './wrong-turn'

/** Within this (mm) a point is on the up face or on the stock outline. */
const ON_EPS = 1e-6

export type AlignmentKind = 'point' | 'hole' | 'edge'

/** One alignment point as the plan sees it now. */
export interface AlignmentPosition {
  readonly id: string
  readonly name: string
  readonly kind: AlignmentKind
  readonly source: AlignmentSourceDTO
  /** Expected position in the setup frame (mm; Z 0 on the up face); absent = source missing. */
  readonly frame?: Vec3
  /** Expected X, Y in the setup's WCS (mm): `frame − zero`; absent = source missing. */
  readonly wcs?: Vec2
  /** The source operation runs in this setup or a later one (rule `notYetCut`). */
  readonly notYetCut: boolean
  /** The pointer cannot sight it from above (rule `notReachable`). */
  readonly reachable: boolean
  /**
   * A witness mark on a side wall of this setup (Q108, assumed): usable as an edge point that
   * checks this axis only, along the wall (info `sideMark`).
   */
  readonly oneAxis?: 'x' | 'y'
}

/**
 * Whether a source is a spot witness mark (a line mark across an edge is an edge point by design,
 * S15: its notch is what the later setup sees).
 */
const isSpotMarkSource = (
  plan: Pick<LoadedPlan, 'setups' | 'withMarks'>,
  source: AlignmentSourceDTO,
): boolean =>
  'aid' in source &&
  setupsOf(plan).some((s) =>
    s.operations.some(
      (o) => o.id === source.aid && o.aid?.kind === 'witnessMark' && !('from' in o.aid),
    ),
  )

/** A setup's zero and points. */
export interface SetupAlignment {
  readonly setupId: string
  /** The work zero in the setup frame (mm from the front-left corner of the up face). */
  readonly zero: Vec2
  /** The point the zero is on (`{ point }`), if any. */
  readonly zeroPoint?: string
  /** PF4: the part frame's corner the zero is on (`{ part, corner }`), if any. */
  readonly zeroPart?: PartCorner
  /** PF6: the part whose corner it is (in a plan of several parts, one of them). */
  readonly zeroPartId?: string
  readonly points: readonly AlignmentPosition[]
}

/**
 * Stock and part PF4: the part frame on a setup's up face, in the setup frame (mm, the stock's
 * front-left corner of the up face at 0, 0, as the face lies on the machine): `[x0, y0, x1, y1]`.
 * A part without a frame is its stock (the whole face). Undefined for a side or tilted setup: the
 * frame spans the stock's thickness (PFQ1), so only the top and bottom show it.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf4
 */
export function setupPartRect(
  plan: Pick<LoadedPlan, 'part' | 'stock' | 'parts'>,
  setup: Pick<SetupDTO, 'direction' | 'rotation' | 'plane'>,
  /** PF6: in a plan of several parts, the part whose frame it is (absent: the first). */
  partId?: string,
): readonly [number, number, number, number] | undefined {
  const frame =
    plan.parts === undefined
      ? plan.part.frame
      : (plan.parts.find((p) => p.id === partId) ?? plan.parts[0])?.frame
  return setupFrameRect(plan, setup, frame)
}

/**
 * `setupPartRect` of any frame on the plan's stock (DF936: a part the plan leaves out too):
 * absent = the whole stock.
 */
export function setupFrameRect(
  plan: Pick<LoadedPlan, 'part' | 'stock'>,
  setup: Pick<SetupDTO, 'direction' | 'rotation' | 'plane'>,
  frame: PartFrame | undefined,
): readonly [number, number, number, number] | undefined {
  const direction = setupDirection(setup)
  if (setup.plane !== undefined || (direction !== '+z' && direction !== '-z')) return undefined
  const stock = stockSize(plan)
  const face = localStock(direction, stock)
  const r = partFace(frame, plan.stock, direction) ?? {
    at: [0, 0] as const,
    length: face.length,
    width: face.width,
  }
  const wcs = setupWcs(direction, setupRotation(setup), stock)
  const turn = (p: Vec2): Vec2 => (wcs === undefined ? p : toWcs(p, wcs))
  const [x, y] = r.at ?? [0, 0]
  const a = turn([x, y])
  const b = turn([x + r.length, y + r.width])
  const c = (v: number) => Math.round(v * 1e9) / 1e9 || 0
  return [
    c(Math.min(a[0], b[0])),
    c(Math.min(a[1], b[1])),
    c(Math.max(a[0], b[0])),
    c(Math.max(a[1], b[1])),
  ]
}

/** PF4: a part corner in words, as it lies on the machine ("front left"). */
export const PART_CORNER_WORDS: Readonly<Record<PartCorner, string>> = {
  frontLeft: 'front left',
  frontRight: 'front right',
  backLeft: 'back left',
  backRight: 'back right',
}

/**
 * The zero as a program header names it (alignment phase 1; PF4): its offset from the stock
 * corner, the point it is on, or the part frame's corner it is on.
 */
export function headerZero(
  plan: Pick<LoadedPlan, 'part' | 'parts'>,
  a: SetupAlignment,
): { zero: Vec2; zeroOn?: string; zeroPart?: { part: string; corner: string } } {
  const zeroOn = a.points.find((p) => p.id === a.zeroPoint)?.name
  // PF6: the named part of a plan of several parts
  const name = plan.parts?.find((p) => p.id === a.zeroPartId)?.name ?? plan.part.name
  return {
    zero: a.zero,
    ...(zeroOn === undefined ? {} : { zeroOn }),
    ...(a.zeroPart === undefined
      ? {}
      : { zeroPart: { part: name, corner: PART_CORNER_WORDS[a.zeroPart] } }),
  }
}

/** PF4: a corner of `setupPartRect` (setup frame, mm). */
export function partCornerAt(
  rect: readonly [number, number, number, number],
  corner: PartCorner,
): Vec2 {
  const right = corner === 'frontRight' || corner === 'backRight'
  const back = corner === 'backLeft' || corner === 'backRight'
  return [right ? rect[2] : rect[0], back ? rect[3] : rect[1]]
}

/** The plan's setups with the laser's marks, also on a plan without them (`millingPlan`). */
const setupsOf = (plan: Pick<LoadedPlan, 'setups' | 'withMarks'>) => plan.withMarks ?? plan.setups

/** What the plan's setups make in order, the laser's marks with it (`LoadedPlan.operations` has none). */
const sequence = (plan: Pick<LoadedPlan, 'setups' | 'withMarks'>) =>
  setupsOf(plan).flatMap((s) => s.operations.filter((o) => o.tileOf === undefined))

const stockSize = (plan: Pick<LoadedPlan, 'stock'>): StockSize => ({
  length: plan.stock.length.canonical,
  width: plan.stock.width.canonical,
  thickness: plan.stock.thickness.canonical,
})

/** The setup frame without the zero (the front-left corner of the up face, as v0.2). */
const cornerFrame = (setup: SetupDTO, stock: StockSize) =>
  setupFrame(setupDirection(setup), setupRotation(setup), stock)

/** A stock corner or edge's words → its part-frame coordinate per axis (`undefined` = free). */
function stockCoords(words: readonly string[], s: StockSize): (number | undefined)[] {
  const out: (number | undefined)[] = [undefined, undefined, undefined]
  for (const w of words)
    if (w === 'left') out[0] = 0
    else if (w === 'right') out[0] = s.length
    else if (w === 'front') out[1] = 0
    else if (w === 'back') out[1] = s.width
    else if (w === 'top') out[2] = 0
    else if (w === 'bottom') out[2] = -s.thickness
  return out
}

const AXIS_RANGE = (s: StockSize): readonly (readonly [number, number])[] => [
  [0, s.length],
  [0, s.width],
  [-s.thickness, 0],
]

/** Outline end points of a loop or path in order, each once (a closed loop's start not twice). */
function loopVertices(loop: Loop, closed: boolean): Vec2[] {
  const out: Vec2[] = []
  for (const e of loop.elements) out.push([e.a[0], e.a[1]])
  const last = loop.elements.at(-1)
  if (!closed && last !== undefined) out.push([last.b[0], last.b[1]])
  return out.filter(
    (p, i) =>
      out.findIndex((q) => Math.abs(q[0] - p[0]) < 1e-9 && Math.abs(q[1] - p[1]) < 1e-9) === i,
  )
}

/** The vertices of a pocket's or profile's outline in its face frame, with their face Z. */
function operationVertices(g: OperationGeometry): { at: Vec2; z: number }[] {
  if (g.kind !== 'pocket' && g.kind !== 'profile') return []
  const o = shapeOutline(g.shape)
  const z = g.kind === 'pocket' ? g.onZ : 0
  const loops: { loop: Loop; closed: boolean }[] =
    o.kind === 'path'
      ? [{ loop: o.path, closed: false }]
      : o.region.pieces.flatMap((p) =>
          [p.outer, ...p.holes].map((loop) => ({ loop, closed: true })),
        )
  return loops.flatMap(({ loop, closed }) => loopVertices(loop, closed).map((at) => ({ at, z })))
}

/** Whether a hole of `g` goes through the stock along its axis. */
function holeThrough(g: OperationGeometry, input: PartGeometryInput): boolean {
  const t = localStock(g.direction ?? '+z', input.stock).thickness
  if (g.kind === 'drilling') return g.bottom.kind === 'through'
  if (g.kind === 'profile') return g.depth === undefined
  if (g.kind === 'pocket') return g.onZ - g.depth <= -t + ON_EPS
  return false
}

interface Located {
  readonly part?: Vec3
  /** A hole's axis (part frame) when it goes through; seen from either side. */
  readonly throughAxis?: Vec3
  readonly operationIndex?: number
}

const CAP = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/** The point's default name from its source (S1): "Top front-left corner", "Hole 2 of Drilling 3". */
export function defaultPointName(
  plan: Pick<LoadedPlan, 'dto' | 'setups' | 'withMarks'>,
  source: AlignmentSourceDTO,
): string {
  if ('corner' in source) {
    const [z, y, x] = source.corner.split(' ')
    return `${CAP(z!)} ${y}-${x} corner`
  }
  if ('edge' in source) return `${CAP(source.edge)} edge`
  if ('aid' in source) {
    const aid = setupsOf(plan)
      .flatMap((s) => s.operations)
      .find((o) => o.id === source.aid)?.aid
    return aid?.name ?? 'A removed aid'
  }
  const op = setupsOf(plan)
    .flatMap((s) => s.operations)
    .find((o) => o.id === source.operation)
  const label = op === undefined ? 'a removed operation' : planOpLabel(plan.dto.design.part, op)
  return 'hole' in source
    ? `Hole ${source.hole + 1} of ${label}`
    : `Corner ${source.vertex + 1} of ${label}`
}

const kindOf = (
  plan: Pick<LoadedPlan, 'setups' | 'withMarks' | 'stock'>,
  source: AlignmentSourceDTO,
): AlignmentKind => {
  if ('aid' in source) {
    for (const s of setupsOf(plan)) {
      const op = s.operations.find((o) => o.id === source.aid)
      if (op?.aid !== undefined) return aidPoint(plan, s, op.aid).kind
    }
    return 'point'
  }
  return 'hole' in source ? 'hole' : 'edge' in source ? 'edge' : 'point'
}

/** Where the source is in the part frame, or nothing when it is missing. */
function locate(plan: LoadedPlan, source: AlignmentSourceDTO, port?: Region2dPort): Located {
  const s = stockSize(plan)
  if ('corner' in source) {
    const c = stockCoords(source.corner.split(' '), s)
    return { part: [c[0]!, c[1]!, c[2]!] }
  }
  if ('edge' in source) {
    const c = stockCoords(source.edge.split(' '), s)
    const free = c.findIndex((v) => v === undefined)
    const [lo, hi] = AXIS_RANGE(s)[free]!
    c[free] = lo + (source.t ?? 0.5) * (hi - lo)
    return { part: [c[0]!, c[1]!, c[2]!] }
  }
  if ('aid' in source) {
    // S16: an aid's mark tip, line crossing or hole centre, cut in its own setup
    const operationIndex = sequence(plan).findIndex((o) => o.id === source.aid)
    const op = sequence(plan)[operationIndex]
    const own = op === undefined ? undefined : aidOf(op)
    if (op === undefined || own === undefined) return {}
    const p = aidPoint(plan, setupOf({ setups: setupsOf(plan) }, op.id), own)
    return {
      part: p.part,
      operationIndex,
      ...(p.throughAxis === undefined ? {} : { throughAxis: p.throughAxis }),
    }
  }
  const operationIndex = sequence(plan).findIndex((o) => o.id === source.operation)
  const op = sequence(plan)[operationIndex]
  if (op === undefined) return {}
  const input = partGeometry(plan, port)
  if (input === undefined) return { operationIndex }
  const ids = new Set(op.designOperationIds)
  const own = op.designOperationIds.flatMap((id) => input.operations.filter((g) => g.id === id))
  if ('hole' in source) {
    const holes = holeCentres({ ...input, operations: own })
    const hit = holes[source.hole]
    if (hit === undefined) return { operationIndex }
    const g = own.find((o) => o.id === hit.ref)
    const through = g !== undefined && ids.has(g.id) && holeThrough(g, input)
    return {
      part: hit.at,
      operationIndex,
      ...(through ? { throughAxis: frameOf(input, g).n } : {}),
    }
  }
  const vertices = own.flatMap((g) =>
    operationVertices(g).map((v) => applyPlacement(frameOf(input, g), [v.at[0], v.at[1], v.z])),
  )
  const v = vertices[source.vertex]
  return v === undefined ? { operationIndex } : { part: v, operationIndex }
}

/** The face frame an operation's positions are read in. */
const frameOf = (input: PartGeometryInput, g: OperationGeometry) =>
  faceFrame(g.direction ?? '+z', input.stock)

type Placed = Omit<AlignmentPosition, 'wcs'>

/** Each point's position in the setup frame (before the zero) with its verdicts (S2). */
function placePoints(
  plan: LoadedPlan,
  setup: SetupDTO,
  list: readonly AlignmentPointDTO[],
  port?: Region2dPort,
): Placed[] {
  const stock = stockSize(plan)
  const frame = cornerFrame(setup, stock)
  const local = localStock(setupDirection(setup), stock)
  const turned = setupRotation(setup) % 180 !== 0
  const [L, W] = turned ? [local.width, local.length] : [local.length, local.width]
  const first = sequence(plan).findIndex((o) => setup.operations.some((x) => x.id === o.id))
  const firstIndex = first < 0 ? sequence(plan).length : first
  return list.map((p): Placed => {
    const at = locate(plan, p.source, port)
    let point = at.part === undefined ? undefined : unapplyPlacement(frame, at.part)
    // a hole seen through from the other side: its centre on the up face
    const along =
      at.throughAxis === undefined
        ? 0
        : Math.abs(
            at.throughAxis[0] * frame.n[0] +
              at.throughAxis[1] * frame.n[1] +
              at.throughAxis[2] * frame.n[2],
          )
    if (point !== undefined && along > 1 - 1e-9) point = [point[0], point[1], 0]
    const clean = (c: number) => (Math.abs(c) < 1e-9 ? 0 : c)
    if (point !== undefined) point = [clean(point[0]), clean(point[1]), clean(point[2])]
    const onTop = point !== undefined && Math.abs(point[2]) <= ON_EPS
    const onOutline =
      point !== undefined &&
      (Math.abs(point[0]) <= ON_EPS ||
        Math.abs(point[0] - L) <= ON_EPS ||
        Math.abs(point[1]) <= ON_EPS ||
        Math.abs(point[1] - W) <= ON_EPS)
    // Q108 (assumed): a spot witness mark on a face that is a side wall here checks one axis,
    // along the wall (a wall at X 0 or X L checks Y); on two walls (a vertical stock edge) no note
    let oneAxis: 'x' | 'y' | undefined
    if (point !== undefined && !onTop && onOutline && isSpotMarkSource(plan, p.source)) {
      const onX = Math.abs(point[0]) <= ON_EPS || Math.abs(point[0] - L) <= ON_EPS
      const onY = Math.abs(point[1]) <= ON_EPS || Math.abs(point[1] - W) <= ON_EPS
      if (onX !== onY) oneAxis = onX ? 'y' : 'x'
    }
    return {
      id: p.id,
      name: p.name ?? defaultPointName(plan, p.source),
      kind: oneAxis === undefined ? kindOf(plan, p.source) : 'edge',
      source: p.source,
      ...(oneAxis === undefined ? {} : { oneAxis }),
      ...(point === undefined ? {} : { frame: point }),
      notYetCut: at.operationIndex !== undefined && at.operationIndex >= firstIndex,
      reachable: point === undefined || onTop || onOutline,
    }
  })
}

// per plan, port and setup; DF631: never a value made through a 2D-library trap
const memo = portMemo<LoadedPlan, SetupAlignment>()

/**
 * The setup's zero and its points' expected positions (setup frame and WCS), with the
 * `notYetCut` and reachability verdicts. A `{ point }` zero follows the point (S4); a missing one
 * leaves the zero at the corner.
 */
export function setupAlignment(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): SetupAlignment {
  return memo(plan, port, () => alignmentOf(plan, setup, port), setup.id)
}

function alignmentOf(plan: LoadedPlan, setup: SetupDTO, port?: Region2dPort): SetupAlignment {
  const raw = placePoints(plan, setup, setup.alignment ?? [], port)
  const z: SetupZeroDTO | undefined = setup.zero
  let zero: Vec2 = [0, 0]
  let zeroPoint: string | undefined
  let zeroPart: PartCorner | undefined
  let zeroPartId: string | undefined
  if (z !== undefined && 'at' in z) zero = [z.at[0], z.at[1]]
  else if (z !== undefined && 'part' in z) {
    // PF4: the frame's corner; a setup that cannot show the frame keeps the stock corner
    const rect = setupPartRect(plan, setup, z.part)
    if (rect !== undefined) {
      zeroPart = z.corner
      if (plan.parts !== undefined) zeroPartId = z.part
      zero = partCornerAt(rect, z.corner)
    }
  } else if (z !== undefined) {
    zeroPoint = z.point
    const p = raw.find((x) => x.id === z.point)?.frame
    if (p !== undefined) zero = [p[0], p[1]]
  }
  const points: AlignmentPosition[] = raw.map((p) =>
    p.frame === undefined
      ? p
      : { ...p, wcs: [p.frame[0] - zero[0] || 0, p.frame[1] - zero[1] || 0] as Vec2 },
  )
  return {
    setupId: setup.id,
    zero,
    ...(zeroPoint === undefined ? {} : { zeroPoint }),
    ...(zeroPart === undefined ? {} : { zeroPart }),
    ...(zeroPartId === undefined ? {} : { zeroPartId }),
    points,
  }
}

/** A source the setup may use, with its default name and setup-frame X/Y (mm). */
export interface AlignmentSourceOption {
  readonly source: AlignmentSourceDTO
  readonly name: string
  readonly kind: AlignmentKind
  readonly frame: Vec2
}

/** Sources offered at most per setup (the inspector's add menu). */
export const ALIGNMENT_SOURCES_MAX = 64

/**
 * The sources a setup can use (the inspector's add menu, S1): the stock corners and edge middles
 * on the up face or the outline, then the holes and outline vertices of the plan operations cut
 * before it, each kept when it is reachable (S2); the first `ALIGNMENT_SOURCES_MAX`.
 */
export function alignmentSources(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): AlignmentSourceOption[] {
  // SM-10d: a tilted setup's points would be placed through its base face's frame: none offered
  if (setup.plane !== undefined) return []
  const candidates: AlignmentSourceDTO[] = [
    ...STOCK_CORNERS.map((corner) => ({ corner })),
    ...STOCK_EDGES.map((edge) => ({ edge })),
  ]
  const first = sequence(plan).findIndex((o) => setup.operations.some((x) => x.id === o.id))
  const input = partGeometry(plan, port)
  if (input !== undefined)
    for (const op of sequence(plan).slice(0, first < 0 ? sequence(plan).length : first)) {
      const own = op.designOperationIds.flatMap((id) => input.operations.filter((g) => g.id === id))
      const holes = holeCentres({ ...input, operations: own }).length
      const vertices = own.reduce((n, g) => n + operationVertices(g).length, 0)
      for (let hole = 0; hole < holes; hole++) candidates.push({ operation: op.id, hole })
      for (let vertex = 0; vertex < vertices; vertex++)
        candidates.push({ operation: op.id, vertex })
      if (isAid(op)) candidates.push({ aid: op.id })
    }
  const placed = placePoints(
    plan,
    setup,
    candidates.map((source, i) => ({ id: `c${i}`, source })),
    port,
  )
  const out: AlignmentSourceOption[] = []
  for (const p of placed) {
    if (out.length >= ALIGNMENT_SOURCES_MAX) break
    if (p.frame === undefined || !p.reachable || p.notYetCut) continue
    // a stock corner or edge below the up face: its top end at the same X/Y is offered instead
    if (p.frame[2] < -ON_EPS && !('operation' in p.source) && !('aid' in p.source)) continue
    out.push({ source: p.source, name: p.name, kind: p.kind, frame: [p.frame[0], p.frame[1]] })
  }
  return out
}

/** The setup's work zero in the setup frame (mm), `[0, 0]` = the front-left corner of the top. */
export const setupZero = (plan: LoadedPlan, setup: SetupDTO, port?: Region2dPort): Vec2 =>
  setup.zero === undefined ? [0, 0] : setupAlignment(plan, setup, port).zero

const fmt = (mm: number): string => String(Math.round(mm * 100) / 100 || 0)

/**
 * DF1603: whether the aids `setup` aligns on (all its points together) also match the stock
 * turned the wrong way (`wrong-turn.ts`), with the last aid for the finding's operation; undefined
 * when they tell, when it has no aid, for the tiles (the stock is pushed, never lifted) and while
 * the stock stays as the setup before had it.
 */
function fitsWrongTurn(
  plan: LoadedPlan,
  setup: SetupDTO,
  index: number,
  a: SetupAlignment,
): { planOperationId: string; shift: number } | undefined {
  const previous = plan.setups[index - 1]
  if (previous === undefined || setup.tile !== undefined) return undefined
  if (
    setupDirection(previous) === setupDirection(setup) &&
    setupRotation(previous) === setupRotation(setup)
  )
    return undefined
  const points = a.points.filter((p) => p.frame !== undefined && p.reachable && !p.notYetCut)
  const aid = points.flatMap((p) => ('aid' in p.source ? [p.source.aid] : [])).at(-1)
  if (aid === undefined) return undefined
  const stock = stockSize(plan)
  const frame = setupFrame(setupDirection(setup), setupRotation(setup), stock)
  const shift = wrongTurnShift(
    points.map((p) => applyPlacement(frame, p.frame!)),
    stock,
    axisOf(setupDirection(setup)),
    points.every((p) => p.kind === 'hole'),
  )
  return shift >= TURN_SHIFT - 0.01
    ? undefined
    : { planOperationId: aid, shift: Math.round(shift * 100) / 100 }
}

/**
 * The `plan.alignment` findings of every setup (docs/modes/alignment.md#validity-already-cut-and-reachable):
 * errors `notYetCut`, `missingSource`, `notReachable`; warning `outsideTravel` (S6); info `none`
 * (S7). Always with `params.setupId`, per point `params.alignmentPointId`.
 */
export function alignmentFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  const out: PlanWarning[] = []
  const first = plan.setups[0]!
  for (const [i, setup] of plan.setups.entries()) {
    const a = setupAlignment(plan, setup, port)
    const base = { code: 'plan.alignment' as const, field: 'alignment' }
    // SM-10d: alignment points (and a zero on one) are placed through the base face's frame, not
    // the tilted setup frame: refused until they are placed on the plane
    if (setup.plane !== undefined) {
      if (a.points.length > 0 || a.zeroPoint !== undefined)
        out.push({
          ...base,
          severity: 'error',
          rule: 'tiltedSetup',
          message: `${setup.name} is a tilted setup: alignment points are not placed on its plane yet; zero it on the stock corner (or an offset from it) and remove its points`,
          params: { setupId: setup.id },
        })
      continue
    }
    for (const p of a.points) {
      const params = { setupId: setup.id, alignmentPointId: p.id }
      if (p.frame === undefined)
        out.push({
          ...base,
          severity: 'error',
          rule: 'missingSource',
          message: `${p.name} in ${setup.name}: its source is gone (the operation was removed, or it has no such hole or corner); pick it again`,
          params,
        })
      else if (p.notYetCut)
        out.push({
          ...base,
          severity: 'error',
          rule: 'notYetCut',
          message: `${p.name} is not cut yet when ${setup.name} starts: cut it in an earlier setup or pick another point`,
          params,
        })
      else if (!p.reachable)
        out.push({
          ...base,
          severity: 'error',
          rule: 'notReachable',
          message: `${p.name} cannot be seen from above in ${setup.name}: pick a point on the up face, the stock's outline or a through hole`,
          params,
        })
      else if (p.oneAxis !== undefined)
        out.push({
          ...base,
          severity: 'info',
          rule: 'sideMark',
          message: `${p.name} is on a side of the stock in ${setup.name}: it checks ${p.oneAxis.toUpperCase()} only (along that side); lower the pointer beside the side to sight it`,
          params: { ...params, axis: p.oneAxis },
        })
    }
    const wrongTurn = fitsWrongTurn(plan, setup, i, a)
    if (wrongTurn !== undefined)
      out.push({
        ...base,
        severity: 'info',
        rule: 'fitsWrongTurn',
        message: `The alignment points of ${setup.name} also fit the stock put down the wrong way round: move one of them ${TURN_SHIFT} mm or more along its edge`,
        params: { setupId: setup.id, ...wrongTurn },
      })
    const machine = plan.machine.isSome() ? plan.machine.unwrap() : undefined
    const placed = a.points.flatMap((p) => (p.wcs === undefined ? [] : [p.wcs]))
    if (machine !== undefined && placed.length > 0) {
      const xs = [0, ...placed.map((p) => p[0])]
      const ys = [0, ...placed.map((p) => p[1])]
      const dx = Math.max(...xs) - Math.min(...xs)
      const dy = Math.max(...ys) - Math.min(...ys)
      if (dx > machine.travel.x.canonical + ON_EPS || dy > machine.travel.y.canonical + ON_EPS)
        out.push({
          ...base,
          severity: 'warning',
          rule: 'outsideTravel',
          message: `The zero and alignment points of ${setup.name} span X ${fmt(dx)} × Y ${fmt(dy)} mm, more than the machine travel`,
          params: { setupId: setup.id, spanX: dx, spanY: dy },
        })
    }
    // V-bit sequencing (AL-E, S21): marks a later setup uses are best cut last in their setup
    const used = new Set(
      plan.setups
        .slice(i + 1)
        .flatMap((later) =>
          (later.alignment ?? []).flatMap((p) => ('aid' in p.source ? [p.source.aid] : [])),
        ),
    )
    // (the laser's marks end their setup by themselves and need no tool change)
    const milled = milledOperations(setup)
    const marks = milled.filter((o) => o.aid?.kind === 'witnessMark' && used.has(o.id))
    const last = milled.at(-1)
    const lastMark = marks.at(-1)
    if (
      lastMark !== undefined &&
      last !== undefined &&
      last.id !== lastMark.id &&
      (last.tool === undefined || last.tool !== lastMark.tool)
    )
      out.push({
        ...base,
        field: 'operations',
        severity: 'info',
        rule: 'markLast',
        message: `Cut the witness marks last in ${setup.name}: the V-bit stays in for the next setup's alignment (one tool change less)`,
        params: { setupId: setup.id, planOperationId: lastMark.id, count: marks.length },
      })
    // S20: a rebuild keeps a setup left with only aids (never drops them silently): say so
    if (setup.operations.length > 0 && setup.operations.every((o) => isAid(o)))
      out.push({
        code: 'plan.aid',
        field: 'operations',
        severity: 'info',
        rule: 'onlyAids',
        message: `${setup.name} cuts only alignment aids now (the design has nothing left on this side): keep it to cut them, or remove the aids and the setup goes with the last one`,
        params: { setupId: setup.id, count: setup.operations.length },
      })
    const sameOrientation =
      setupDirection(setup) === setupDirection(first) &&
      setupRotation(setup) === setupRotation(first)
    if (i > 0 && a.points.length === 0 && !sameOrientation)
      out.push({
        ...base,
        severity: 'info',
        rule: 'none',
        message: `${setup.name} is zeroed on ${setup.zero === undefined ? 'the stock corner' : 'its work zero'} only; add alignment points to check it against what ${first.name} cut.`,
        params: { setupId: setup.id },
      })
  }
  return out
}

/** The setup's own error findings (they block its export and `run.job.start`). */
export const setupAlignmentErrors = (
  plan: LoadedPlan,
  setupId: string,
  port?: Region2dPort,
): PlanWarning[] =>
  alignmentFindings(plan, port).filter(
    (f) => f.severity === 'error' && f.params['setupId'] === setupId,
  )

/**
 * The zero in words for the inspector and prompt (alignment.md § Setup work zero, Text): the
 * corner by its part faces, or the offset from it, or the point it is on. `fmtLen` formats mm in
 * the user's units.
 */
export function zeroWords(
  plan: LoadedPlan,
  setup: SetupDTO,
  fmtLen: (mm: number) => string = (mm) => `${fmt(mm)} mm`,
  port?: Region2dPort,
): string {
  const corner = setupCorner(setup, stockSize(plan))
  const face = `${DIRECTION_LABEL[setupDirection(setup)]} face`
  const a = setupAlignment(plan, setup, port)
  if (a.zeroPoint !== undefined) {
    const p = a.points.find((x) => x.id === a.zeroPoint)
    if (p !== undefined) return `on ${p.name}`
  }
  if (a.zero[0] === 0 && a.zero[1] === 0) return `${corner} corner of the ${face}`
  return `X ${fmtLen(a.zero[0])} Y ${fmtLen(a.zero[1])} from the ${corner} corner of the ${face}`
}

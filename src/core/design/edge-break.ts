/**
 * The edge break feature kind (proposal-edge-finishes.md EB1): a named Chamfer with one set of
 * sizes and a list of target edges on one face, expanded to one ordinary owned chamfer per target
 * (`<id>_edge<n>`, n stable per target), so everything built for chamfers (tool fit, levels,
 * DF601 roughing, DFM, bottom edges) works unchanged.
 * Doc: docs/plans/proposal-edge-finishes.md#the-edge-break-feature,
 * docs/plans/proposal-edge-finishes.md#targets-and-staying-valid
 *
 * Only types come from feature.ts, which registers this kind as built in; the commands are in
 * edge-break-commands.ts, the follow (re-expansion on a target edit) in edge-break-follow.ts.
 */
import { z } from 'zod'
import type { Issue, IssuePath } from '../../shared/errors/app-error'
import { parseWith } from '../../shared/parse'
import { collect, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import { regionLoops } from '../geometry/2d/model'
import { loopChamferRegion } from '../geometry/outline'
import {
  isLoopChamfer,
  type ChamferGeometry,
  type DfmWarning,
  type LoopChamferGeometry,
} from '../geometry/model'
import { stockEdgeCutBy, stockEdgeLeft } from '../geometry/stock-edge'
import { cloneCopies, type CloneCopy } from './clones/copies'
import { quantityDto, quantityFromDTO } from '../library/item'
import { Quantity } from '../quantity/quantity'
import type {
  ExpandedOperation,
  ExpansionContext,
  FeatureBase,
  FeatureKindSpec,
  SpanGeometry,
} from './feature'
import { FeatureDtoSchema, type FeatureDTO } from './feature.dto'
import {
  chamferEdgeKind,
  chamferEdgeKindOf,
  filletEdge,
  isStockEdgeId,
  STOCK_EDGE_FACES,
  type EdgeSide,
  type Operation,
} from './operation'
import { OperationIdSchema } from './part.dto'
import { chamferFaces } from './validate'

/** EB-B: the profile of the break: a bevel (EB1) or a round-over (EB6). */
export const EDGE_BREAK_FORMS = ['chamfer', 'fillet'] as const
export type EdgeBreakForm = (typeof EDGE_BREAK_FORMS)[number]

/**
 * One target edge (EB-D): an earlier operation's edge, narrowed to loops (E4a) or, for a groove,
 * to the wall that stays (DF147); or (EB3b) a stock face's outline (`edgeOf` `stock.top`,
 * `stock.bottom`), narrowed to single sides. `n` numbers its owned chamfer (`edge<n>`), stable
 * while the target stays, so its plan record and tool lock survive edits to the others.
 */
export interface EdgeBreakTarget {
  readonly n: number
  readonly edgeOf: string
  /** Loop indices of a general edge (0 = outline, then islands); None = every loop. */
  readonly loops: Option<readonly number[]>
  /** A groove's side that stays (a Line, a profile `on`); None for any other edge. */
  readonly edgeSide: Option<EdgeSide>
  /**
   * EB3b: a stock outline's sides (0–3: front, right, back, left); None = the whole outline.
   * EB3d: of a cut loop (`loops` one loop), its elements by index from the loop's start point, in
   * the shape's own order (`wall[i]` within that loop).
   */
  readonly sides: Option<readonly number[]>
  /**
   * EB3d: a cut loop's element count when its sides were picked: a shape edit that changes it
   * makes the target stale (`dfm.edgeBreakStale`), never re-pointed. None without cut-loop sides.
   */
  readonly sideCount: Option<number>
}

export interface EdgeBreak extends FeatureBase {
  readonly kind: 'edgeBreak'
  readonly form: EdgeBreakForm
  /** The chamfer's width at the face (D45). */
  readonly width: Quantity
  /** Included angle. */
  readonly angle: Quantity
  /** E4a: lift the V-bit into sharp inside corners, on every loop target. */
  readonly cornerLift: boolean
  /**
   * EB6: the fillet's radius; required for the `fillet` form, kept (not used) by a chamfer, so a
   * switch back and forth keeps both sizes (EB-B).
   */
  readonly radius?: Quantity
  readonly targets: readonly EdgeBreakTarget[]
}

// ── record ─────────────────────────────────────────────────────────────────────────────────

/** EB6: a fillet's bounding bevel angle (its owned chamfer's `angle`: depth = width = R). */
export const ROUND_ANGLE: Quantity = Quantity.parse('90°', {
  kind: 'angle',
  defaultUnit: 'deg',
}).unwrap()

/** An operation, or (EB3b) a stock face whose outline is the edge. */
export const EdgeOfSchema = z.union([OperationIdSchema, z.enum(STOCK_EDGE_FACES)])

/**
 * EB3b: a stock outline's sides (0–3), each once; EB3d: a cut loop's elements (indices into the
 * loop, below its `sideCount`).
 */
export const SidesSchema = z.array(z.number().int().min(0).max(9999)).min(1).max(500)

/** EB3d: a cut loop's element count when its sides were picked. */
export const SideCountSchema = z.number().int().min(1).max(10000)

const TargetDtoSchema = z.object({
  n: z.number().int().min(1).max(9999),
  edgeOf: EdgeOfSchema,
  loops: z.array(z.number().int().nonnegative()).min(1).optional(),
  edgeSide: z.enum(['left', 'right']).optional(),
  sides: SidesSchema.optional(),
  sideCount: SideCountSchema.optional(),
})

const EdgeBreakDtoSchema = FeatureDtoSchema.extend({
  kind: z.literal('edgeBreak'),
  form: z.enum(EDGE_BREAK_FORMS),
  width: quantityDto('length'),
  angle: quantityDto('angle'),
  cornerLift: z.literal(true).optional(),
  radius: quantityDto('length').optional(),
  targets: z.array(TargetDtoSchema).max(500),
})

function edgeBreakFromDTO(raw: FeatureDTO): AppResult<EdgeBreak> {
  const parsed = parseWith(EdgeBreakDtoSchema, raw, 'edgeBreakFromDTO')
  if (parsed.isErr()) return parsed
  const d = parsed.unwrap()
  return collect([
    quantityFromDTO(d.width, 'width'),
    quantityFromDTO(d.angle, 'angle'),
    ...(d.radius === undefined ? [] : [quantityFromDTO(d.radius, 'radius')]),
  ]).map(([width, angle, radius]) => ({
    id: d.id,
    kind: 'edgeBreak',
    name: d.name,
    on: d.on,
    form: d.form,
    width: width!,
    angle: angle!,
    cornerLift: d.cornerLift === true,
    ...(radius === undefined ? {} : { radius }),
    targets: d.targets.map((t) => ({
      n: t.n,
      edgeOf: t.edgeOf,
      loops: t.loops === undefined ? None : Some([...t.loops]),
      edgeSide: t.edgeSide === undefined ? None : Some(t.edgeSide),
      sides: t.sides === undefined ? None : Some([...t.sides]),
      sideCount: t.sideCount === undefined ? None : Some(t.sideCount),
    })),
  }))
}

function edgeBreakToDTO(e: EdgeBreak): FeatureDTO {
  return {
    id: e.id,
    kind: 'edgeBreak',
    name: e.name,
    on: e.on,
    form: e.form,
    width: e.width.toDTO(),
    angle: e.angle.toDTO(),
    ...(e.cornerLift ? { cornerLift: true } : {}),
    ...(e.radius === undefined ? {} : { radius: e.radius.toDTO() }),
    targets: e.targets.map((t) => ({
      n: t.n,
      edgeOf: t.edgeOf,
      ...(t.loops.isSome() ? { loops: [...t.loops.unwrap()] } : {}),
      ...(t.edgeSide.isSome() ? { edgeSide: t.edgeSide.unwrap() } : {}),
      ...(t.sides.isSome() ? { sides: [...t.sides.unwrap()] } : {}),
      ...(t.sideCount.isSome() ? { sideCount: t.sideCount.unwrap() } : {}),
    })),
  }
}

// ── invariants ─────────────────────────────────────────────────────────────────────────────

/** The feature's own rules; the sizes' ranges are the owned chamfer's (validate.ts, `fieldOf`). */
function edgeBreakInvariants(e: EdgeBreak): Issue[] {
  const out: Issue[] = []
  // EB6: a fillet needs its radius
  if (e.form === 'fillet' && e.radius === undefined)
    out.push({ path: ['radius'], rule: 'required', message: 'a fillet needs a radius' })
  if (e.radius !== undefined && !(e.radius.canonical > 0))
    out.push({ path: ['radius'], rule: 'positive', message: 'must be greater than 0' })
  const ns = new Set<number>()
  e.targets.forEach((t, i) => {
    if (ns.has(t.n))
      out.push({ path: ['targets', i, 'n'], rule: 'unique', message: 'a target number twice' })
    ns.add(t.n)
    if (t.sides.isSome() && new Set(t.sides.unwrap()).size !== t.sides.unwrap().length)
      out.push({ path: ['targets', i, 'sides'], rule: 'unique', message: 'a side twice' })
  })
  return out
}

// ── targets ────────────────────────────────────────────────────────────────────────────────

/** The role of a target's owned chamfer. */
export const edgeRole = (n: number): string => `edge${n}`

/**
 * Why a target expands to nothing now (rule `edgeBreakTarget`; at add / update the same reasons
 * refuse a new target): `missing` (no such operation before the edge break: removed, or moved
 * after it), `notEdge` (an operation without a chamfer edge: a facing, a chamfer), `side` (a
 * groove needs the side that stays, other edges have none), `face` (the edge is not on the edge
 * break's face, EB-C), `round` (EB6: a fillet of a drilling's mouth or a groove's wall: not
 * yet). Undefined: the target is broken. EB3b: a stock face's outline is on that face only,
 * without a groove side; its sides only there.
 */
export type TargetProblem = 'missing' | 'notEdge' | 'side' | 'face' | 'round'

export function targetProblem(
  t: Pick<EdgeBreakTarget, 'edgeOf' | 'edgeSide'> & Partial<Pick<EdgeBreakTarget, 'sides'>>,
  on: string,
  before: readonly Operation[],
  form: EdgeBreakForm = 'chamfer',
): TargetProblem | undefined {
  const problem = edgeProblem(t, on, before)
  // EB6: a fillet rounds a pocket's, a profile's or a stock face's edge (`filletEdge`)
  if (problem === undefined && form === 'fillet' && !filletEdge(t.edgeOf, before)) return 'round'
  return problem
}

function edgeProblem(
  t: Pick<EdgeBreakTarget, 'edgeOf' | 'edgeSide'> & Partial<Pick<EdgeBreakTarget, 'sides'>>,
  on: string,
  before: readonly Operation[],
): TargetProblem | undefined {
  if (isStockEdgeId(t.edgeOf)) {
    if (t.edgeSide.isSome()) return 'side'
    return on === t.edgeOf ? undefined : 'face'
  }
  const edge = before.find((o) => o.id === t.edgeOf)
  if (edge === undefined) return t.sides?.isSome() === true ? 'side' : 'missing'
  const kind = chamferEdgeKind(edge)
  if (kind === undefined) return 'notEdge'
  // EB3d: single sides of a cut loop (a pocket's rim, a profile's outline) only
  if (t.sides?.isSome() === true && kind !== 'loop') return 'side'
  if ((kind === 'wall') !== t.edgeSide.isSome()) return 'side'
  if (!chamferFaces(edge, before).includes(on)) return 'face'
  return undefined
}

/**
 * EB5: what the owned chamfers of a copy need besides `before`: whether a copy is a mirror image
 * whose groove wall that stays turns into the other one (`clones.ts` does so for a one-sided
 * chamfer in a Clones source). Absent: no copy turns (the kind's `expand`, which the follow
 * corrects in the same command, edge-break-follow.ts).
 */
export interface CopyContext {
  readonly sideFlipped: (copy: CloneCopy) => boolean
}

/** EB5: the role of a target's chamfer on a copy: `edge1_clones1n3`, `edge1_clones2n2_clones1n3`. */
export const copyRole = (n: number, copy: Pick<CloneCopy, 'path'>): string =>
  [edgeRole(n), ...copy.path.map(([c, k]) => `${c}n${k}`)].join('_')

/** The target number of an owned chamfer's role (`edge3`, `edge3_clones1n2`); undefined else. */
export const roleTarget = (role: string): number | undefined => {
  const m = /^edge([1-9]\d*)(_|$)/.exec(role)
  return m === null ? undefined : Number(m[1])
}

/**
 * EB5: a copy's face for the edge break's face `on`: the copy of a source operation's surface
 * (`pocket2.floor` → `clones1_3_pocket2.floor`) when the copy's Clones repeats that operation
 * too, else `on` (a stock face).
 */
export function copyFace(
  on: string,
  copy: CloneCopy,
  source: string,
  before: readonly Operation[],
): string {
  const dot = on.indexOf('.')
  const owner = dot < 0 ? on : on.slice(0, dot)
  const twin = copy.op.id.slice(0, copy.op.id.length - source.length) + owner
  return before.some((o) => o.id === twin) ? twin + on.slice(owner.length) : on
}

/**
 * The expansion (EB-A): target by target in list order, the chamfer a plain Chamfer of that edge
 * makes with the feature's sizes, on the feature's face; a target with a problem gives none. The
 * loops and the corner lift only for a general edge (a target whose edge turned circular keeps
 * its loops for when it turns back). EB5 (EBQ6): a Clones source operation's target is followed
 * by one chamfer per copy (design order, `copyRole`) on the copy's edge and face, a mirrored
 * copy's groove on the other wall; a copy whose edge is not eligible there gives none. Pure:
 * reads only `before` (and `copies` for mirror images).
 */
export function expandEdgeBreak(
  e: EdgeBreak,
  before: readonly Operation[],
  copies?: CopyContext,
): readonly ExpandedOperation[] {
  const out: ExpandedOperation[] = []
  // EB6: a fillet is a chamfer with its radius over its bounding bevel (width R at 90°)
  const radius = e.form === 'fillet' ? e.radius : undefined
  for (const t of e.targets) {
    if (targetProblem(t, e.on, before, e.form) !== undefined) continue
    const kind = chamferEdgeKindOf(t.edgeOf, before)
    const chamfer = (edgeOf: string, on: string, edgeSide: Option<EdgeSide>) => ({
      kind: 'chamfer' as const,
      on,
      edgeOf,
      width: radius ?? e.width,
      angle: radius === undefined ? e.angle : ROUND_ANGLE,
      stepdown: None,
      sourceEdge: None,
      loops: kind === 'loop' || (radius !== undefined && kind === 'circle') ? t.loops : None,
      cornerLift: kind === 'loop' && e.cornerLift && radius === undefined,
      edgeSide: kind === 'wall' ? edgeSide : None,
      // EB3b: a stock outline's sides; every corner of it is convex (no corner lift). EB3d: a
      // cut loop's sides with the element count they were picked at
      sides: kind === 'stock' || kind === 'loop' ? t.sides : None,
      sideCount: kind === 'loop' ? t.sideCount : None,
      ...(radius === undefined ? {} : { radius }),
    })
    const words = targetWords(t, before)
    out.push({ role: edgeRole(t.n), operation: chamfer(t.edgeOf, e.on, t.edgeSide), words })
    if (kind === 'stock') continue
    for (const copy of cloneCopies(t.edgeOf, before)) {
      // EB3d: a mirror image numbers its loop's elements the other way round: its single sides
      // are not followed there (the source's and the other copies' are)
      if (kind === 'loop' && t.sides.isSome() && copies?.sideFlipped(copy) === true) continue
      const on = copyFace(e.on, copy, t.edgeOf, before)
      const side =
        t.edgeSide.isSome() && copies?.sideFlipped(copy) === true
          ? Some<EdgeSide>(t.edgeSide.unwrap() === 'left' ? 'right' : 'left')
          : t.edgeSide
      if (targetProblem({ edgeOf: copy.op.id, edgeSide: side }, on, before, e.form) !== undefined)
        continue
      out.push({
        role: copyRole(t.n, copy),
        operation: chamfer(copy.op.id, on, side),
        words: `${words} · copy ${copy.path.map(([, k]) => k).join(' · ')}`,
      })
    }
  }
  return out
}

const STOCK_SIDE_NAMES = ['front', 'right', 'back', 'left'] as const

/**
 * DF641 (UX audit 2026-12-12 H1): the words a target's owned chamfer adds to the edge break's
 * name, the edge as the Edges list names it, never the role (`edge1`): "Pocket 1 · rim",
 * "Profile 1 · outline · side 2", "Line 1 · groove", "Bolt hole 1 · counterbore", "Stock top ·
 * front, right"; a Clones copy's adds " · copy 3" (`expandEdgeBreak`). Its owned chamfer is then
 * "Fillet 1 · Pocket 1 · rim" in every finding, toast and plan row.
 * Doc: docs/plans/proposal-edge-finishes.md#clones (Roles and names)
 */
export function targetWords(
  t: Pick<EdgeBreakTarget, 'edgeOf' | 'sides'>,
  before: readonly Operation[],
): string {
  const sides = t.sides.isSome() ? t.sides.unwrap() : undefined
  if (isStockEdgeId(t.edgeOf))
    return `${stockFaceName(t.edgeOf)} · ${
      sides === undefined || sides.length === 4
        ? 'outline'
        : sides.map((k) => STOCK_SIDE_NAMES[k] ?? `side ${k + 1}`).join(', ')
    }`
  const edge = before.find((o) => o.id === t.edgeOf)
  if (edge === undefined) return t.edgeOf
  const kind = chamferEdgeKind(edge)
  if (kind === 'wall')
    return `${edge.name} · ${edge.kind === 'line' && edge.depth.kind === 'through' ? 'cut-off' : 'groove'}`
  if (kind !== 'loop') return edge.name
  const loop = `${edge.name} · ${
    edge.kind === 'profile' ? (edge.side === 'outside' ? 'outline' : 'opening') : 'rim'
  }`
  if (sides === undefined) return loop
  return `${loop} · ${sides.length === 1 ? `side ${sides[0]! + 1}` : `sides ${sides.map((k) => k + 1).join(', ')}`}`
}

/** "Stock top" for `stock.top` (EB3b messages); the id for anything else. */
export function stockFaceName(id: string): string {
  return id === 'stock.top' ? 'Stock top' : id === 'stock.bottom' ? 'Stock bottom' : id
}

// ── issues and findings ────────────────────────────────────────────────────────────────────

/** Owned chamfer parameter → edge break field (features.md § Validation and DFM). */
function edgeBreakFieldOf(role: string, path: IssuePath, e?: EdgeBreak): IssuePath | undefined {
  const head = String(path[0])
  // EB6: a fillet's sizes are its radius
  if (e?.form === 'fillet' && (head === 'width' || head === 'depth' || head === 'radius'))
    return ['radius']
  if (head === 'width' || head === 'angle' || head === 'cornerLift' || head === 'on') return [head]
  if (head === 'depth') return ['width']
  const n = roleTarget(role)
  const i = e?.targets.findIndex((t) => t.n === n) ?? -1
  if (i < 0) return undefined
  if (head === 'edgeOf' || head === 'loops' || head === 'edgeSide' || head === 'sides')
    return ['targets', i, head]
  return undefined
}

const WHY: Readonly<Record<TargetProblem, string>> = {
  missing: 'it is not an earlier operation',
  notEdge: 'it has no edge to chamfer',
  side: 'pick the side that stays again (a stock outline has sides, no side that stays)',
  face: 'its edge is not on this face',
  round: "a fillet rounds a pocket's, a profile's or a stock face's edge",
}

/**
 * The edge break's own findings (EBQ4, § Targets and staying valid), `operation` = the feature
 * id: `dfm.edgeBreakEmpty` (info) without targets, `dfm.edgeBreakTarget` for a target that
 * expands to nothing, `dfm.edgeBreakStale` for chosen loops its edge no longer has.
 */
function edgeBreakWarnings(
  e: EdgeBreak,
  ops: readonly Operation[],
  _stock: unknown,
  _units: unknown,
  _shapes: unknown,
  geometry: SpanGeometry,
): readonly DfmWarning[] {
  if (e.targets.length === 0)
    return [
      {
        code: 'dfm.edgeBreakEmpty',
        severity: 'info',
        message: `${e.name} has no edges: pick the edges to break`,
        operation: e.id,
        parameter: 'targets',
        params: { name: e.name },
      },
    ]
  const ownedAt = ops.findIndex((o) => o.owner.isSome() && o.owner.unwrap().featureId === e.id)
  const before = ops.slice(0, ownedAt < 0 ? ops.length : ownedAt)
  const out: DfmWarning[] = []
  e.targets.forEach((t, i) => {
    const edge = ops.find((o) => o.id === t.edgeOf)
    const edgeName = edge?.name ?? stockFaceName(t.edgeOf)
    const problem = targetProblem(t, e.on, before, e.form)
    if (problem !== undefined) {
      out.push({
        code: 'dfm.edgeBreakTarget',
        severity: 'warning',
        message: `${e.name}: ${edgeName}'s edge is not ${e.form === 'fillet' ? 'rounded' : 'chamfered'}: ${WHY[problem]}`,
        operation: e.id,
        parameter: `targets.${i}`,
        params: { name: e.name, edgeOf: t.edgeOf, edge: edgeName, reason: problem, target: i },
      })
      return
    }
    const g = geometry.operations.find((o) => o.id === `${e.id}_${edgeRole(t.n)}`)
    // EB3b: a stock outline whose chosen sides survive nowhere in the finished part (an outline
    // profile cut the part out of it: its edge is in the offcut)
    if (isStockEdgeId(t.edgeOf)) {
      if (g?.kind !== 'chamfer' || !isLoopChamfer(g as ChamferGeometry)) return
      const left = stockEdgeLeft(g as LoopChamferGeometry)
      if (left.length > 0) return
      const by = stockEdgeCutBy(g as LoopChamferGeometry)
      const cutter = by === undefined ? undefined : ops.find((o) => o.id === by)
      out.push({
        code: 'dfm.edgeBreakStale',
        severity: 'warning',
        message: `${e.name}: ${edgeName}'s outline is in the offcut${cutter === undefined ? '' : ` of ${cutter.name}`}`,
        operation: e.id,
        parameter: `targets.${i}`,
        params: {
          name: e.name,
          edgeOf: t.edgeOf,
          edge: edgeName,
          offcut: true,
          ...(cutter === undefined ? {} : { by: cutter.id, cutter: cutter.name }),
          target: i,
        },
      })
      return
    }
    if (t.loops.isNone()) return
    if (g?.kind !== 'chamfer' || !isLoopChamfer(g as ChamferGeometry)) return
    const edgeLoops = regionLoops(loopChamferRegion(g as LoopChamferGeometry))
    const count = edgeLoops.length
    const gone = t.loops.unwrap().filter((k) => k >= count)
    // EB3d: single sides of a loop whose element count changed since they were picked: never
    // re-pointed, the loop is not cut
    const k = t.loops.unwrap()[0] ?? 0
    const now = edgeLoops[k]?.elements.length
    if (
      gone.length === 0 &&
      t.sides.isSome() &&
      t.sideCount.isSome() &&
      now !== t.sideCount.unwrap()
    )
      out.push({
        code: 'dfm.edgeBreakStale',
        severity: 'warning',
        message: `${e.name}: ${edgeName}'s loop has ${now ?? 0} sides now (${t.sideCount.unwrap()} when picked): pick its sides again`,
        operation: e.id,
        parameter: `targets.${i}.sides`,
        params: {
          name: e.name,
          edgeOf: t.edgeOf,
          edge: edgeName,
          sides: [...t.sides.unwrap()],
          sideCount: t.sideCount.unwrap(),
          count: now ?? 0,
          target: i,
        },
      })
    if (gone.length > 0)
      out.push({
        code: 'dfm.edgeBreakStale',
        severity: 'warning',
        message: `${e.name}: ${edgeName} has no loop ${gone.join(', ')} any more (it has ${count})`,
        operation: e.id,
        parameter: `targets.${i}.loops`,
        params: { name: e.name, edgeOf: t.edgeOf, edge: edgeName, loops: gone, count, target: i },
      })
  })
  return out
}

/** The sizes written as expressions, re-evaluated (feature-sync.ts, F3; EB2). */
function reevaluateEdgeBreak(
  e: EdgeBreak,
  at: (q: Quantity, path: string) => AppResult<Quantity>,
): AppResult<EdgeBreak> {
  return collect([
    at(e.width, 'width'),
    at(e.angle, 'angle'),
    ...(e.radius === undefined ? [] : [at(e.radius, 'radius')]),
  ]).map(([width, angle, radius]) => ({
    ...e,
    width: width!,
    angle: angle!,
    ...(radius === undefined ? {} : { radius }),
  }))
}

// ── the kind ───────────────────────────────────────────────────────────────────────────────

export const edgeBreakSpec: FeatureKindSpec<EdgeBreak> = {
  kind: 'edgeBreak',
  idPrefix: 'edgeBreak',
  label: 'Chamfer',
  fromDTO: edgeBreakFromDTO,
  toDTO: edgeBreakToDTO,
  invariants: edgeBreakInvariants,
  expand: (e: EdgeBreak, ctx: ExpansionContext) => Ok(expandEdgeBreak(e, ctx.before)),
  reevaluate: reevaluateEdgeBreak,
  fieldOf: edgeBreakFieldOf,
  spanWarnings: edgeBreakWarnings,
  mayOwnNone: true,
  follows: true,
}

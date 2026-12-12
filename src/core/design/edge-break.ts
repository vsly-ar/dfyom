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
import { loopChamferEdgeLoops } from '../geometry/outline'
import { isLoopChamfer, type ChamferGeometry, type DfmWarning } from '../geometry/model'
import { quantityDto, quantityFromDTO } from '../library/item'
import type { Quantity } from '../quantity/quantity'
import type {
  ExpandedOperation,
  ExpansionContext,
  FeatureBase,
  FeatureKindSpec,
  SpanGeometry,
} from './feature'
import { FeatureDtoSchema, type FeatureDTO } from './feature.dto'
import { chamferEdgeKind, type EdgeSide, type Operation } from './operation'
import { OperationIdSchema } from './part.dto'
import { chamferFaces } from './validate'

/** EB-B: the profile of the break; EB1 builds the chamfer, the fillet comes with EB6. */
export const EDGE_BREAK_FORMS = ['chamfer'] as const
export type EdgeBreakForm = (typeof EDGE_BREAK_FORMS)[number]

/**
 * One target edge (EB-D): an earlier operation's edge, narrowed to loops (E4a) or, for a groove,
 * to the wall that stays (DF147). `n` numbers its owned chamfer (`edge<n>`), stable while the
 * target stays, so its plan record and tool lock survive edits to the others.
 */
export interface EdgeBreakTarget {
  readonly n: number
  readonly edgeOf: string
  /** Loop indices of a general edge (0 = outline, then islands); None = every loop. */
  readonly loops: Option<readonly number[]>
  /** A groove's side that stays (a Line, a profile `on`); None for any other edge. */
  readonly edgeSide: Option<EdgeSide>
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
  readonly targets: readonly EdgeBreakTarget[]
}

// ── record ─────────────────────────────────────────────────────────────────────────────────

const TargetDtoSchema = z.object({
  n: z.number().int().min(1).max(9999),
  edgeOf: OperationIdSchema,
  loops: z.array(z.number().int().nonnegative()).min(1).optional(),
  edgeSide: z.enum(['left', 'right']).optional(),
})

const EdgeBreakDtoSchema = FeatureDtoSchema.extend({
  kind: z.literal('edgeBreak'),
  form: z.enum(EDGE_BREAK_FORMS),
  width: quantityDto('length'),
  angle: quantityDto('angle'),
  cornerLift: z.literal(true).optional(),
  targets: z.array(TargetDtoSchema).max(500),
})

function edgeBreakFromDTO(raw: FeatureDTO): AppResult<EdgeBreak> {
  const parsed = parseWith(EdgeBreakDtoSchema, raw, 'edgeBreakFromDTO')
  if (parsed.isErr()) return parsed
  const d = parsed.unwrap()
  return collect([quantityFromDTO(d.width, 'width'), quantityFromDTO(d.angle, 'angle')]).map(
    ([width, angle]) => ({
      id: d.id,
      kind: 'edgeBreak',
      name: d.name,
      on: d.on,
      form: d.form,
      width: width!,
      angle: angle!,
      cornerLift: d.cornerLift === true,
      targets: d.targets.map((t) => ({
        n: t.n,
        edgeOf: t.edgeOf,
        loops: t.loops === undefined ? None : Some([...t.loops]),
        edgeSide: t.edgeSide === undefined ? None : Some(t.edgeSide),
      })),
    }),
  )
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
    targets: e.targets.map((t) => ({
      n: t.n,
      edgeOf: t.edgeOf,
      ...(t.loops.isSome() ? { loops: [...t.loops.unwrap()] } : {}),
      ...(t.edgeSide.isSome() ? { edgeSide: t.edgeSide.unwrap() } : {}),
    })),
  }
}

// ── invariants ─────────────────────────────────────────────────────────────────────────────

/** The feature's own rules; the sizes' ranges are the owned chamfer's (validate.ts, `fieldOf`). */
function edgeBreakInvariants(e: EdgeBreak): Issue[] {
  const out: Issue[] = []
  const ns = new Set<number>()
  e.targets.forEach((t, i) => {
    if (ns.has(t.n))
      out.push({ path: ['targets', i, 'n'], rule: 'unique', message: 'a target number twice' })
    ns.add(t.n)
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
 * break's face, EB-C). Undefined: the target is chamfered.
 */
export type TargetProblem = 'missing' | 'notEdge' | 'side' | 'face'

export function targetProblem(
  t: Pick<EdgeBreakTarget, 'edgeOf' | 'edgeSide'>,
  on: string,
  before: readonly Operation[],
): TargetProblem | undefined {
  const edge = before.find((o) => o.id === t.edgeOf)
  if (edge === undefined) return 'missing'
  const kind = chamferEdgeKind(edge)
  if (kind === undefined) return 'notEdge'
  if ((kind === 'wall') !== t.edgeSide.isSome()) return 'side'
  if (!chamferFaces(edge, before).includes(on)) return 'face'
  return undefined
}

/**
 * The expansion (EB-A): target by target in list order, the chamfer a plain Chamfer of that edge
 * makes with the feature's sizes, on the feature's face; a target with a problem gives none. The
 * loops and the corner lift only for a general edge (a target whose edge turned circular keeps
 * its loops for when it turns back). Pure: reads only `before`.
 */
export function expandEdgeBreak(
  e: EdgeBreak,
  before: readonly Operation[],
): readonly ExpandedOperation[] {
  const out: ExpandedOperation[] = []
  for (const t of e.targets) {
    if (targetProblem(t, e.on, before) !== undefined) continue
    const kind = chamferEdgeKind(before.find((o) => o.id === t.edgeOf))
    out.push({
      role: edgeRole(t.n),
      operation: {
        kind: 'chamfer',
        on: e.on,
        edgeOf: t.edgeOf,
        width: e.width,
        angle: e.angle,
        stepdown: None,
        sourceEdge: None,
        loops: kind === 'loop' ? t.loops : None,
        cornerLift: kind === 'loop' && e.cornerLift,
        edgeSide: kind === 'wall' ? t.edgeSide : None,
      },
    })
  }
  return out
}

// ── issues and findings ────────────────────────────────────────────────────────────────────

/** Owned chamfer parameter → edge break field (features.md § Validation and DFM). */
function edgeBreakFieldOf(role: string, path: IssuePath, e?: EdgeBreak): IssuePath | undefined {
  const head = String(path[0])
  if (head === 'width' || head === 'angle' || head === 'cornerLift' || head === 'on') return [head]
  if (head === 'depth') return ['width']
  const i = e?.targets.findIndex((t) => edgeRole(t.n) === role) ?? -1
  if (i < 0) return undefined
  if (head === 'edgeOf' || head === 'loops' || head === 'edgeSide') return ['targets', i, head]
  return undefined
}

const WHY: Readonly<Record<TargetProblem, string>> = {
  missing: 'it is not an earlier operation',
  notEdge: 'it has no edge to chamfer',
  side: 'pick the side that stays again',
  face: 'its edge is not on this face',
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
    const edgeName = edge?.name ?? t.edgeOf
    const problem = targetProblem(t, e.on, before)
    if (problem !== undefined) {
      out.push({
        code: 'dfm.edgeBreakTarget',
        severity: 'warning',
        message: `${e.name}: ${edgeName}'s edge is not chamfered: ${WHY[problem]}`,
        operation: e.id,
        parameter: `targets.${i}`,
        params: { name: e.name, edgeOf: t.edgeOf, edge: edgeName, reason: problem, target: i },
      })
      return
    }
    if (t.loops.isNone()) return
    const g = geometry.operations.find((o) => o.id === `${e.id}_${edgeRole(t.n)}`)
    if (g?.kind !== 'chamfer' || !isLoopChamfer(g as ChamferGeometry)) return
    const count = loopChamferEdgeLoops(g as Parameters<typeof loopChamferEdgeLoops>[0]).length
    const gone = t.loops.unwrap().filter((k) => k >= count)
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
  return collect([at(e.width, 'width'), at(e.angle, 'angle')]).map(([width, angle]) => ({
    ...e,
    width: width!,
    angle: angle!,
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

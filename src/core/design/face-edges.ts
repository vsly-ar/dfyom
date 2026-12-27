/**
 * The whole edges on a face that a new chamfer or fillet can break: "Chamfer all edges" (EBQ5 a)
 * and `design.edge.list`. An operation says which edges it may have; the edges read from the solid
 * (`StepEdges`, the ones Pick edges offers) say which of them the part has and a V-bit reaches.
 * Doc: docs/conventions/ui.md#pick-edges-eb3, docs/architecture/geometry.md#edges-of-a-step
 *
 * Pure, headless.
 */
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import { defineCommand } from '../commands/define'
import type { Direction } from '../geometry/face'
import { vBitReaches, type StepEdges } from '../geometry/step-edges'
import { cloneCopies } from './clones/copies'
import { operationOfSurface } from './disabled'
import { copyFace, EDGE_BREAK_FORMS, EdgeOfSchema, type EdgeBreakForm } from './edge-break'
import { edgeStepOperations } from './edge-step'
import { loadEnabledPart, type LoadedPart } from './load'
import { chamferEdgeKind, filletEdge, isStockEdgeId, type Operation } from './operation'
import { PartIdSchema, SurfaceIdSchema } from './part.dto'
import { SurfaceTable } from './surfaces'
import { chamferFaces, edgeBreakFaces } from './validate'

/** The included angle of a new chamfer's V-bit (`DEFAULTS.chamferAngle`). */
export const NEW_CHAMFER_ANGLE = 90

/**
 * Why an edge is left out: the part does not have it there; it is too steep for the V-bit; a
 * chamfer breaks it already.
 */
export type EdgeLeftOut = 'gone' | 'steep' | 'broken'

export interface FaceEdges {
  /** The edges, each a whole edge as an edge break's target takes it, in design order. */
  readonly edges: readonly { readonly edgeOf: string; readonly on?: string }[]
  readonly leftOut: readonly { readonly edgeOf: string; readonly reason: EdgeLeftOut }[]
}

export interface FaceEdgesQuery {
  readonly face: string
  readonly form: EdgeBreakForm
  /** The V-bit's included angle (degrees); a fillet has none. */
  readonly angle?: number
}

/**
 * The edges on `face`, the stock face's outline first. Grooves are left out: each needs its wall
 * picked. A Clones source stands for its copies (EB5); where one of them is broken already the
 * others are edges of their own. `ops` without what is switched off; without `solid` (not read
 * yet) the operations alone decide.
 */
export function faceEdges(
  ops: readonly Operation[],
  table: SurfaceTable,
  { face, form, angle = NEW_CHAMFER_ANGLE }: FaceEdgesQuery,
  solid: StepEdges | undefined,
): FaceEdges {
  // edges are read in the six directions: one on a plane of the user's is taken as it is
  const direction = table
    .get(face)
    .mapOr<Direction | undefined>(undefined, (e) =>
      e.plane === undefined ? e.direction : undefined,
    )
  const missing = (owner: string): EdgeLeftOut | undefined => {
    if (solid === undefined || direction === undefined) return undefined
    const runs = solid.runs.filter(
      (r) => r.direction === direction && operationOfSurface(r.wall) === owner,
    )
    if (runs.length === 0) return 'gone'
    return form === 'fillet' || runs.some((r) => vBitReaches(r, angle)) ? undefined : 'steep'
  }
  const broken = (edgeOf: string, on: string): boolean =>
    ops.some((c) => c.kind === 'chamfer' && c.edgeOf === edgeOf && c.on === on)

  const edges: { edgeOf: string; on?: string }[] = []
  const leftOut: { edgeOf: string; reason: EdgeLeftOut }[] = []
  const take = (edgeOf: string, reason: EdgeLeftOut | undefined, far = false): boolean => {
    if (reason === undefined) edges.push({ edgeOf, ...(far ? { on: face } : {}) })
    else leftOut.push({ edgeOf, reason })
    return reason === undefined
  }
  if (isStockEdgeId(face)) take(face, broken(face, face) ? 'broken' : missing('stock'))
  const withSource = new Set<string>()
  for (const op of ops) {
    const kind = chamferEdgeKind(op)
    if (kind === undefined || kind === 'wall' || withSource.has(op.id)) continue
    if (form === 'fillet' && !filletEdge(op.id, ops)) continue
    if (!edgeBreakFaces(op, ops).includes(face)) continue
    // DF1271: the far edge of a blind cut is there only where the solid has it
    const far = !chamferFaces(op, ops).includes(face)
    if (far && (solid === undefined || missing(op.id) === 'gone')) continue
    const copies = cloneCopies(op.id, ops)
    const taken =
      broken(op.id, face) || copies.some((c) => broken(c.op.id, copyFace(face, c, op.id, ops)))
    if (take(op.id, taken ? 'broken' : missing(op.id), far))
      for (const c of copies) withSource.add(c.op.id)
  }
  return { edges, leftOut }
}

/** `faceEdges` of a loaded part (`loadEnabledPart`). */
export const partFaceEdges = (
  { part, stock }: Pick<LoadedPart, 'part' | 'stock'>,
  query: FaceEdgesQuery,
  solid: StepEdges | undefined,
): FaceEdges =>
  faceEdges(
    part.operations,
    SurfaceTable.build(part.operations, stock, part.shapes, part.planes),
    query,
    solid,
  )

const EdgeListResult = z.object({
  edges: z
    .array(z.object({ edgeOf: EdgeOfSchema, on: SurfaceIdSchema.exactOptional() }))
    .describe('Targets of design.edgeBreak.add'),
  leftOut: z
    .array(z.object({ edgeOf: EdgeOfSchema, reason: z.enum(['gone', 'steep', 'broken']) }))
    .describe('gone: not on the part; steep: beyond the V-bit; broken: has a chamfer'),
})

/** Callable, not listed: `tools/list` has no room (llm-api.md); the primer names it. */
export const edgeList = defineCommand({
  kind: 'effect',
  name: 'design.edge.list',
  summary:
    'The edges on a face that a new chamfer or fillet can break, as targets of design.edgeBreak.add: read from the solid, as Pick edges offers them.',
  title: () => 'List edges',
  machine: false,
  readOnly: true,
  listed: false,
  args: z.object({
    partId: PartIdSchema,
    on: SurfaceIdSchema.default('stock.top'),
    form: z.enum(EDGE_BREAK_FORMS).default('chamfer'),
    angle: z
      .number()
      .min(60)
      .max(120)
      .default(NEW_CHAMFER_ANGLE)
      .describe("The V-bit's included angle (degrees)"),
  }),
  result: EdgeListResult,
  async run(doc, { partId, on, form, angle }, ctx) {
    const where = 'design.edge.list'
    const loaded = loadEnabledPart(doc, partId, where)
    if (loaded.isErr()) return loaded
    const { evaluations } = ctx.services
    if (evaluations?.partAtStep === undefined)
      return fail('internal.unexpected', 'no evaluation service configured', { where })
    const { dto, part, stock } = loaded.unwrap()
    // FT12: a face the part does not have is refused, not answered with no edges
    const table = SurfaceTable.build(part.operations, stock, part.shapes, part.planes)
    if (table.get(on).isNone()) {
      const allowed = table
        .before(part.operations.length)
        .flatMap((e) => (e.onTarget ? [e.id] : []))
      const message = `no face ${on} on this part; valid: ${allowed.join(', ')}`
      return fail('input.malformed', message, {
        where,
        issues: [{ path: ['on'], rule: 'unknownSurface', message, params: { allowed } }],
      })
    }
    // where earlier chamfers lie comes from the whole part
    const whole = await evaluations.evaluate(partId, new AbortController().signal)
    if (whole.isErr()) return whole
    const { error } = whole.unwrap()
    if (error !== undefined) return Err(error.withContext(where, { partId }))
    const step = await evaluations.partAtStep(
      { kind: 'part', id: partId },
      edgeStepOperations(dto.operations, dto.features ?? [], new Set()),
      { viewer: where, edges: true },
    )
    return step.andThen(({ stepEdges }): AppResult<z.output<typeof EdgeListResult>> => {
      const { edges, leftOut } = partFaceEdges(
        loaded.unwrap(),
        { face: on, form, angle },
        stepEdges,
      )
      return Ok({ edges: [...edges], leftOut: [...leftOut] })
    })
  },
})

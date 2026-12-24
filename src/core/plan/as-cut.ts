/**
 * The as-cut removals of recut units (hardening DF135 C4): a run-marked unit edited since the run
 * cut it is cut again for the difference only. Its operations as the run cut them (`asCut` of the
 * mark), evaluated in the plan's part in place of the unit's current ones, become hidden earlier
 * removals just before the unit's first plan operation, so the material bands, partial coverage,
 * through depths and openings (plan/through.ts) count what the run already removed.
 * Doc: docs/modes/cut-state.md#cutting-only-the-difference-c4
 */
import { asCutRuns, placedRuns, placementContext, recutUnits } from '../design/already-cut'
import { unitOfOperation } from '../design/disabled'
import { toGeometryInput } from '../design/geometry-input'
import { partFromDTO } from '../design/operation'
import type { OperationDTO, PartDTO } from '../design/part.dto'
import { Quantity } from '../quantity/quantity'
import type { Region2dPort } from '../geometry/2d/port'
import { lineChains } from '../geometry/line'
import { wallChamferDepth } from '../geometry/wall-chamfer'
import {
  chamferDepth,
  EPSILON,
  isLoopChamfer,
  isWallChamfer,
  loopChamferDepth,
  type ChamferGeometry,
  type LineCutter,
  type LineGeometry,
  type OperationGeometry,
} from '../geometry/model'
import type { MaterialBand } from '../geometry/through-depth'
import { cutterTool, isCutter } from '../toolpath/line'
import type { LoadedPlan } from './plan'
import { withPlanReliefs } from './relief-tools'
import { minOf } from '../../shared/long-arrays'

/**
 * The id suffix of a hidden as-cut removal (never a design id: ids are word characters): the
 * latest run's; an earlier run's adds its place in the mark's `earlier` (DF249: `#asCut1`, …).
 */
const SUFFIX = '#asCut'

/** One hidden removal: an as-cut operation's geometry (`id` + `#asCut`) and where it sits. */
export interface AsCutRemoval {
  readonly geometry: OperationGeometry
  /** The recut unit it belongs to. */
  readonly unit: string
  /** The machining-order index of the unit's first plan operation (the removal sits before it). */
  readonly index: number
  /** That plan operation's setup index. */
  readonly setup: number
  /**
   * DF1334: its floor is known to be flat and whole (`CutMarkDTO.flatFloors`), of a whole face's
   * facing or of another cut. Absent: not known.
   */
  readonly floor?: 'facing' | 'other'
  /** DF1318: a Line whose `cutter` is the one the run cut it with, as its mark says. */
  readonly cutterKnown?: true
}

/** The design operation of a hidden removal's id; another id as it is. */
export const designIdOf = (id: string): string => id.replace(/#asCut\d*$/, '')

/** Whether a geometry id is a hidden as-cut removal's (any run's). */
export const isAsCutId = (id: string): boolean => /#asCut\d*$/.test(id)

/**
 * The recut units' as-cut operations by unit (C4): what the input hash takes, so a recut
 * operation regenerates when it starts or stops being recut. A mark with earlier runs (DF249)
 * gives every run's, latest first; one without, the latest's alone (the hashes of C4). Empty
 * without recut units.
 */
export function recutAsCut(
  part: PartDTO,
): Readonly<Record<string, readonly OperationDTO[] | readonly (readonly OperationDTO[])[]>> {
  const out: Record<string, readonly OperationDTO[] | readonly (readonly OperationDTO[])[]> = {}
  for (const id of recutUnits(part)) {
    const runs = asCutRuns(part.alreadyCutMarks?.[id])
    out[id] = runs.length > 1 ? runs : (runs[0] ?? [])
  }
  return out
}

/**
 * The hidden as-cut removals of the plan's recut units: every run's the mark keeps (DF249, the
 * latest's and its earlier runs'), each run's operations evaluated on their own, so the removal
 * model unions what the runs cleared, each down to its own floor. A run whose as-cut operations no
 * longer evaluate in the part (a surface they stood on is gone), or would land elsewhere than the
 * run cut them (DF250: what they stand on changed, `placementContext`), adds none; a unit that no
 * plan operation machines has none: it is then cut in full again (more air, never less material).
 */
export function asCutRemovals(plan: LoadedPlan, port: Region2dPort | undefined): AsCutRemoval[] {
  const dto = plan.dto.design.part
  const units = recutUnits(dto)
  if (units.size === 0) return []
  // the machining order: each design operation's plan operation index and setup index
  const placeOf = new Map<string, { index: number; setup: number }>()
  let index = 0
  plan.setups.forEach((s, si) => {
    for (const op of s.operations) {
      for (const id of op.designOperationIds)
        if (!placeOf.has(id)) placeOf.set(id, { index, setup: si })
      index++
    }
  })
  const out: AsCutRemoval[] = []
  for (const unit of units) {
    const mark = dto.alreadyCutMarks?.[unit]
    const runs = placedRuns(mark)
    const own = dto.operations.filter((o) => unitOfOperation(dto, o.id) === unit)
    const places = own
      .map((o) => placeOf.get(o.id))
      .filter((p): p is { index: number; setup: number } => p !== undefined)
    if (runs.length === 0 || places.length === 0) continue
    const first = places.reduce((a, b) => (b.index < a.index ? b : a))
    const at = dto.operations.findIndex((o) => unitOfOperation(dto, o.id) === unit)
    runs.forEach(({ asCut, context }, run) => {
      // DF250: what the run's operations stood on changed since (a deepened pocket under them,
      // an edited shape): they would land elsewhere than the run cut, so the run adds none
      if (placementContext(dto, asCut) !== context) return
      // the run's as-cut operations in place of the unit's current ones (where its first one was);
      // an operation that left the unit since keeps no twin beside its as-cut one (DF250: a
      // Clones given another source, its old source on its own again)
      const ids = new Set(asCut.map((o) => o.id))
      const rest = (o: OperationDTO) => !own.includes(o) && !ids.has(o.id)
      const operations = [
        ...dto.operations.slice(0, at).filter(rest),
        ...asCut,
        ...dto.operations.slice(at).filter(rest),
      ]
      const variant = partFromDTO({ ...dto, operations })
      if (variant.isErr()) return
      const input = toGeometryInput(
        withPlanReliefs(plan.dto, variant.unwrap(), dto),
        plan.stock,
        port,
      )
      if (input.isErr()) return
      const suffix = run === 0 ? SUFFIX : SUFFIX + String(run)
      for (const g of input.unwrap().operations) {
        const cutter = run === 0 && g.kind === 'line' ? mark?.cutters?.[g.id] : undefined
        if (ids.has(g.id))
          out.push({
            geometry: { ...asRun(g, cutter), id: g.id + suffix },
            ...(cutter === undefined ? {} : { cutterKnown: true }),
            unit,
            index: first.index,
            setup: first.setup,
            ...(run === 0 && mark?.flatFloors?.includes(g.id) === true
              ? { floor: wholeFace(asCut.find((o) => o.id === g.id)) ? 'facing' : 'other' }
              : {}),
          })
      }
    })
  }
  return out
}

/**
 * DF970: whether a run of a recut unit cut something `removals` (`asCutRemovals`) has no place for:
 * it is gone from the stock all the same.
 */
export function asCutUnplaced(plan: LoadedPlan, removals: readonly AsCutRemoval[]): boolean {
  const part = plan.dto.design.part
  return [...recutUnits(part)].some((unit) => {
    const runs = asCutRuns(part.alreadyCutMarks?.[unit]).filter((r) => r.length > 0)
    const placed = new Set(
      removals.flatMap((r) =>
        r.unit === unit ? [r.geometry.id.slice(r.geometry.id.lastIndexOf('#'))] : [],
      ),
    )
    return placed.size < runs.length
  })
}

const wholeFace = (o: OperationDTO | undefined): boolean =>
  o?.kind === 'facing' && o.region === undefined

/** A Line with the cutter its run cut it with (DF1315), when the mark says; others unchanged. */
const asRun = (g: OperationGeometry, cutter: LineCutter | undefined): OperationGeometry =>
  g.kind === 'line' && cutter !== undefined ? { ...g, cutter } : g

/** The as-cut twin of operation `id` among hidden `removals`: the latest run's. */
export const asCutTwin = (
  removals: readonly OperationGeometry[],
  id: string,
): OperationGeometry | undefined => removals.find((g) => g.id === id + SUFFIX)

/** The fields that make two Lines run along the same centrelines, depth and cutter aside. */
const lineKey = (g: LineGeometry): string =>
  JSON.stringify([g.direction ?? '+z', g.onZ, g.paths, g.within ?? null])

/**
 * Whether `tool`, which cuts Line `op` in the plan, runs in the groove of its twin: it has the shape
 * of the tool the run cut it with (DF1318), whatever the design's tool is. Where the mark names none
 * the groove counts as cut by the design's tool, if that has not changed.
 */
const inGroove = (
  op: LineGeometry,
  twin: LineGeometry,
  known: boolean,
  tool: LineCutter | undefined,
): boolean =>
  tool !== undefined &&
  isCutter(cutterTool(tool), twin.cutter) &&
  (known || JSON.stringify(op.cutter) === JSON.stringify(twin.cutter))

/**
 * The material top (z in the face frame) of each recut Line and chamfer whose as-cut twin (its
 * hidden removal of the same id) is the same cut, less deep or less wide (C4 follow-up): the level
 * down to which the run already cut along the cut's own surface. A Line's twin has the same
 * centrelines and was cut by the tool `toolOf` gives (`plannedCutter`); the top is its shallowest depth along any line. A chamfer's twin has the
 * same edge and angle (`chamferKey`); the top is its bevel's depth. Others: none (cut in full
 * again).
 * Doc: docs/modes/cut-state.md#edge-operations-engravings-and-through-holes-c4-follow-up
 */
export function asCutTops(
  ops: readonly OperationGeometry[],
  removals: readonly AsCutRemoval[],
  toolOf: (id: string) => LineCutter | undefined,
): Map<string, MaterialBand> {
  const out = new Map<string, MaterialBand>()
  for (const r of removals) {
    const twin = r.geometry
    // the latest run's twin only (DF249: an earlier run's groove may differ)
    if (!twin.id.endsWith(SUFFIX)) continue
    const id = twin.id.slice(0, -SUFFIX.length)
    const op = ops.find((o) => o.id === id)
    if (op === undefined) continue
    if (op.kind === 'line' && twin.kind === 'line') {
      if (lineKey(op) !== lineKey(twin)) continue
      if (!inGroove(op, twin, r.cutterKnown === true, toolOf(id))) continue
      const depths = lineChains(twin).lines.flatMap((l) => l.profile.d)
      const shallowest = minOf(depths)
      if (depths.length > 0 && shallowest > EPSILON) out.set(id, { top: op.onZ - shallowest })
    } else if (op.kind === 'chamfer' && twin.kind === 'chamfer') {
      const key = chamferKey(op)
      if (key === undefined || key !== chamferKey(twin)) continue
      const depth = isWallChamfer(twin)
        ? wallChamferDepth(twin)
        : isLoopChamfer(twin)
          ? loopChamferDepth(twin)
          : chamferDepth(twin)
      if (depth > EPSILON) out.set(id, { top: op.onZ - depth })
    }
  }
  return out
}

/**
 * How wide chamfer `d` of `part` was already cut (mm), when it is cut again wider on the same edge
 * at the same angle; 0 for any other. What is left to cut is its width less this.
 */
export function bevelCutBefore(
  part: PartDTO,
  d: Extract<OperationDTO, { kind: 'chamfer' }>,
): number {
  for (const unit of recutUnits(part)) {
    const run = placedRuns(part.alreadyCutMarks?.[unit])[0]
    const twin = run?.asCut.find((o) => o.id === d.id)
    if (run === undefined || twin?.kind !== 'chamfer') continue
    const same = (x: typeof d) =>
      JSON.stringify([x.edgeOf, x.on, x.angle, x.sides, x.loops, x.radius])
    if (same(twin) !== same(d) || placementContext(part, run.asCut) !== run.context) return 0
    // DF1167: metal still stands where the edge stayed sharp
    const edges = part.alreadyCutMarks?.[unit]?.cutEdges?.[d.id]
    if (edges !== undefined && edges.whole !== true) return 0
    return Quantity.fromDTO(twin.width).mapOr(0, (q) => q.canonical)
  }
  return 0
}

/**
 * The fields that make two chamfers the same edge and bevel angle, width aside: a circular one's
 * edge, axis, edge Ø and face; a loop one's edge (shape, side, depth, cell, loops, tabs). A stepped
 * chamfer has none (cut in full again: its terraces do not line up).
 */
function chamferKey(g: ChamferGeometry): string | undefined {
  // DF1167: a fillet removes less than a chamfer of its width, and its passes are all needed
  if (isLoopChamfer(g) && g.radius !== undefined) return undefined
  const at = [g.direction ?? '+z', g.onZ, g.edgeOf, g.angle]
  if (isLoopChamfer(g)) return JSON.stringify(['loop', ...at, g.edge])
  if (isWallChamfer(g)) return JSON.stringify(['wall', ...at, g.wall])
  if (g.stepdown !== undefined) return undefined
  return JSON.stringify(['circle', ...at, g.center, g.edgeDiameter])
}

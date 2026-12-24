/**
 * A one-sided chamfer cut while its groove is still solid (DF1338): what a pass may remove there.
 * Doc: docs/architecture/feeds-speeds.md#a-chamfer-in-a-solid-slot-hardening-df1338
 */
import type { Operation } from '../design/operation'
import type { MaterialRow } from '../feeds-speeds/data'
import { slotShare, type CuttingInput } from '../feeds-speeds/suggest'
import { recessShift, type ChamferRecess } from '../geometry/chamfer-recess'
import type { Tool } from '../library/tool'
import { edgeChamferPasses, type EdgeChamferRing } from '../toolpath/edge-chamfer'
import { slotLevels, slotLoad, type SlotCone, type SlotLimit } from '../toolpath/slot-levels'
import { cutTest } from './cut'
import type { EvaluatedOperation } from './operation-cut'
import type { LoadedPlan } from './plan'
import { coneOf } from './strategy'

/** What the slot of a chamfer asks of its passes. */
export interface SolidSlot {
  /** The most a pass may remove (mm²). */
  readonly area: number
  /** The deepest level within it (mm); the whole depth: one pass is within it. */
  readonly stepdown: number
  readonly onePass: boolean
  readonly rings: readonly (readonly EdgeChamferRing[])[]
  readonly cone: SlotCone
}

/** Whether nothing before `op` in the plan cuts the groove that its chamfer `chamfer` bevels. */
function solidGroove(
  plan: LoadedPlan,
  op: Pick<EvaluatedOperation, 'id' | 'tileOf'>,
  chamfer: Extract<Operation, { kind: 'chamfer' }>,
): boolean {
  const all = plan.setups.flatMap((s) => s.operations)
  const at = all.findIndex((o) => o.id === op.id || o.id === op.tileOf)
  const isCut = cutTest(plan.dto.design.part)
  return !all.some(
    (o, i) => o.designOperationIds.includes(chamfer.edgeOf) && (isCut(o) || (at >= 0 && i < at)),
  )
}

/** The solid slot chamfer `ops` is cut in with `tool`; undefined: none, or no data to judge it by. */
export function solidSlotOf(
  plan: LoadedPlan,
  op: Pick<EvaluatedOperation, 'id' | 'tileOf'>,
  ops: readonly Operation[],
  tool: Tool,
  recesses: ReadonlyMap<string, ChamferRecess> | undefined,
  input: Pick<CuttingInput, 'machine' | 'materialClass' | 'level' | 'load'>,
  cutDepth: number,
  data?: readonly MaterialRow[],
): SolidSlot | undefined {
  const chamfer = ops[0]
  if (chamfer?.kind !== 'chamfer' || chamfer.edgeSide.isNone()) return undefined
  if (tool.type !== 'chamferMill' || !(cutDepth > 0) || !solidGroove(plan, op, chamfer))
    return undefined
  const cutting: CuttingInput = { ...input, tool, engagement: { kind: 'chamfer', depth: cutDepth } }
  const share = data === undefined ? slotShare(cutting) : slotShare(cutting, data)
  if (share.isNone()) return undefined
  const cone = { ...coneOf(tool), angle: tool.angle.mapOr(90, (q) => q.canonical) }
  const bevel = { width: chamfer.width.canonical, angle: chamfer.angle.canonical }
  const walls = recesses?.get(chamfer.id)
  const recess =
    walls === undefined || recessShift({ ...bevel, recess: walls }, cone) === undefined
      ? undefined
      : walls
  const rings = edgeChamferPasses({ ...bevel, ...(recess === undefined ? {} : { recess }) }, cone)
  if (rings.length === 0) return undefined
  const { D, factor } = share.unwrap()
  const area = factor * D * D
  const levels = slotLevels(rings, cone, { area })
  return {
    area,
    stepdown: deepestStep(levels),
    onePass: levels.flat().length === rings.flat().length,
    rings,
    cone,
  }
}

/** The most a level goes below the one before (mm). */
function deepestStep(levels: readonly (readonly EdgeChamferRing[])[]): number {
  let [at, most] = [0, 0]
  for (const { depth } of levels.flat()) {
    most = Math.max(most, depth - at)
    at = depth
  }
  return most
}

/** What the toolpath of a chamfer in `slot` is bounded by; undefined: its usual passes. */
export const slotLimitOf = (
  slot: SolidSlot | undefined,
  entered: number | undefined,
): SlotLimit | undefined =>
  slot === undefined
    ? undefined
    : entered !== undefined
      ? { stepdown: entered }
      : slot.onePass
        ? undefined
        : { area: slot.area }

/** The most a pass removes with an entered stepdown, when that is over the limit (mm²). */
export function overSlot(slot: SolidSlot, stepdown: number): number | undefined {
  const load = slotLoad(slotLevels(slot.rings, slot.cone, { stepdown }), slot.cone)
  return load > slot.area * 1.001 ? load : undefined
}

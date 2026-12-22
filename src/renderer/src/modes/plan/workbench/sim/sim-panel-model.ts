// The Simulation panel's rows (SV3, pure): at the playhead, the scope's unit cutting now, the pass
// it belongs to and the next pass (the Pass rows: a pass is the run of consecutive units of one
// machining operation and pass, its levels), the next tool change (the Tool row's Next), and a
// unit's name ("Pocket 1 · Walls": its stored operation's name and its pass type).
// Doc: docs/plans/proposal-plan-simulation.md#the-panel
import { passVariant } from '../../../../../../core/plan/labels'
import type { PassType } from '../../../../../../core/plan/passes/model'
import type { PlanDTO } from '../../../../../../core/plan/plan.dto'
import { ownerPlanOperation } from '../../../../../../core/plan/passes/roughing'
import type { PlanSimToolChange, PlanSimUnit } from '../../../../../../core/plan/sim/job'
import { planMessages } from '../../../../messages/plan'
import { allPlanOperations, planOperationName } from '../../model'

type Unit = Pick<PlanSimUnit, 'inScope' | 'start'>
type PassUnit = Pick<PlanSimUnit, 'inScope' | 'start' | 'end' | 'planOperationId' | 'passId'>

/** A pass of the scope: its units `[from, to]` (indexes) and its time span (s). */
export interface SimPass {
  readonly from: number
  readonly to: number
  readonly start: number
  readonly end: number
}

const samePass = (a: PassUnit, b: PassUnit) =>
  a.inScope && b.inScope && a.planOperationId === b.planOperationId && a.passId === b.passId

/** The pass unit `k` belongs to (the consecutive scope units of its operation and pass). */
export function passOf(units: readonly PassUnit[], k: number | undefined): SimPass | undefined {
  if (k === undefined || units[k] === undefined) return undefined
  let from = k
  while (from > 0 && samePass(units[from - 1]!, units[k]!)) from--
  let to = k
  while (to + 1 < units.length && samePass(units[to + 1]!, units[k]!)) to++
  return { from, to, start: units[from]!.start, end: units[to]!.end }
}

/** The scope's pass after `pass` (one of no time skipped). */
export function nextPass(
  units: readonly PassUnit[],
  pass: SimPass | undefined,
): SimPass | undefined {
  if (pass === undefined) return undefined
  for (let k = pass.to + 1; k < units.length; k++) {
    const u = units[k]!
    if (!u.inScope) continue
    const p = passOf(units, k)!
    if (p.end > p.start + 1e-6) return p
    k = p.to
  }
  return undefined
}

/** The index of the scope's unit at `t` (the last started by then; the first at 0). */
export function nowUnit(units: readonly Unit[], t: number): number | undefined {
  let hit: number | undefined
  for (let k = 0; k < units.length; k++) {
    const u = units[k]!
    if (!u.inScope) continue
    if (hit === undefined || u.start <= t + 1e-6) hit = k
    else break
  }
  return hit
}

/** The scope's next unit after `now` that starts later (a pass of no time is skipped). */
export function nextUnit(units: readonly Unit[], now: number | undefined): number | undefined {
  if (now === undefined) return undefined
  const at = units[now]!.start
  for (let k = now + 1; k < units.length; k++) {
    const u = units[k]!
    if (u.inScope && u.start > at + 1e-6) return k
  }
  return undefined
}

/** The first tool change after `t` (strictly later). */
export function nextChange(
  changes: readonly PlanSimToolChange[],
  t: number,
): PlanSimToolChange | undefined {
  return changes.find((c) => c.at > t + 1e-6)
}

const w = planMessages.workbench
const isPassType = (x: string | undefined): x is PassType =>
  x !== undefined && Object.hasOwn(w.passTypes, x)

/**
 * A unit's pass type: an own-tool operation's (`<op>_rough`, `<op>_texture`, …, the type after
 * the owner's id), else its stored pass's, else the machining view's pass id's (`<op>.chamfer`);
 * undefined for an untagged one.
 */
export function unitPassType(
  plan: Pick<PlanDTO, 'setups'>,
  unit: Pick<PlanSimUnit, 'planOperationId' | 'passId'>,
): PassType | undefined {
  // an own-tool operation (`<op>_rough`, `<op>_texture`, `<op>_skin`): its type after the owner
  const owner = ownerPlanOperation(unit.planOperationId)
  if (owner !== undefined) {
    const own = unit.planOperationId.slice(owner.length + 1)
    if (isPassType(own)) return own
  }
  const stored = plan.setups.flatMap((s) => s.passes).find((p) => p.id === unit.passId)
  if (stored !== undefined) return stored.type
  const tail = unit.passId?.split('.').at(-1)
  return isPassType(tail) ? tail : undefined
}

/** "Pocket 1 · Walls": the unit's stored operation's name and its pass type. */
export function unitName(
  plan: PlanDTO,
  unit: Pick<PlanSimUnit, 'planOperationId' | 'passId'>,
): string {
  const id = ownerPlanOperation(unit.planOperationId) ?? unit.planOperationId
  const op = allPlanOperations(plan).find((o) => o.id === id)
  const name = op === undefined ? id : planOperationName(plan, op)
  const type = unitPassType(plan, unit)
  if (type === undefined) return name
  // DF1198: a cut Line's pass reads "Slot"
  const slot =
    type === 'engrave' &&
    op !== undefined &&
    passVariant(plan.design.part, op.designOperationIds) === 'slot'
  return `${name} · ${slot ? w.slotPass : w.passTypes[type]}`
}

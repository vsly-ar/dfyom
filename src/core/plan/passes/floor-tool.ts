/**
 * FP1: a facing's floor pass with a tool of its own (another end mill than the one that clears).
 * Never an operation of the stored plan: `expandFloors` gives the plan's machining view, where the
 * facing loses the floor pass and `<op>_floor` cuts the floor level alone with the pass's tool, at
 * the pass's place in the order. What the facing then leaves is `floorFinishOf`
 * (floor-finish.ts). Doc: docs/modes/covering-finish.md#a-tool-of-its-own
 */
import type { PassDTO, PlanDTO, PlanOperationDTO, SetupDTO } from '../plan.dto'
import { passStickout } from '../set-stickout'
import { runZRef } from './skin'

/** The plan operation that cuts the floor level of plan operation `op` (in the machining view). */
export const floorPlanOperationId = (op: string): string => `${op}_floor`

/** The plan operation whose floor level a machining-view operation cuts; undefined for others. */
export const flooredPlanOperation = (id: string): string | undefined =>
  id.endsWith('_floor') ? id.slice(0, -'_floor'.length) : undefined

/** Whether `op` may finish its floor with a tool of its own: a facing, in a setup without tiles. */
export function takesFloorTool(
  plan: Pick<PlanDTO, 'design'>,
  setup: Pick<SetupDTO, 'tile'>,
  op: Pick<PlanOperationDTO, 'designOperationIds' | 'tileOf' | 'aid'>,
): boolean {
  const d = plan.design.part.operations.find((o) => o.id === op.designOperationIds[0])
  return (
    setup.tile === undefined &&
    op.tileOf === undefined &&
    op.aid === undefined &&
    d?.kind === 'facing' &&
    d.slope === undefined
  )
}

/** The operations and passes of floor pass `pass` with its own tool, and the pass that is left. */
export function floorOperations(
  plan: Pick<PlanDTO, 'design'>,
  setup: SetupDTO,
  pass: PassDTO,
): { readonly operations: PlanOperationDTO[]; readonly passes: PassDTO[] } {
  const operations: PlanOperationDTO[] = []
  const passes: PassDTO[] = []
  const left: PassDTO['targets'] = []
  for (const t of pass.targets) {
    const target = setup.operations.find((o) => o.id === t.op)
    if (target === undefined || !takesFloorTool(plan, setup, target)) {
      left.push(t)
      continue
    }
    const op: PlanOperationDTO = {
      id: floorPlanOperationId(target.id),
      designOperationIds: [...target.designOperationIds],
      tool: pass.tool!,
      toolSource: 'plan',
      ...passStickout(target, pass),
      ...runZRef(t),
    }
    operations.push(op)
    // the rows' axis, overshoot and direction are the facing's
    const clear = setup.passes.find(
      (p) => p.type === 'clear' && p.targets.some((x) => x.op === t.op),
    )
    passes.push(
      {
        id: `${op.id}.clear`,
        type: 'clear',
        targets: [{ op: op.id }],
        enabled: true,
        params: { ...clear?.params, ...clear?.targets.find((x) => x.op === t.op)?.overrides },
      },
      {
        id: `${op.id}.floor`,
        type: 'floor',
        targets: [{ op: op.id }],
        enabled: true,
        params: { ...pass.params, ...t.overrides },
        ...(pass.feeds === undefined ? {} : { feeds: pass.feeds }),
      },
    )
  }
  return {
    operations,
    passes: left.length === 0 ? passes : [{ ...pass, targets: left }, ...passes],
  }
}

// Typed reads of a plan's library copies (`plan.snapshots`, docs/modes/plan-v0.1.md#plans-are-snapshots):
// a snapshot's `values` are narrowed by its `kind`, so the Plan screens read tool, machine and
// stock fields without casting (PW1, docs/plans/proposal-plan-workbench.md#slices).
import type { SnapshotDTO } from '../../../../core/library/snapshot'
import type { PlanDTO } from '../../../../core/plan/plan.dto'

type Snapshots = Pick<PlanDTO, 'snapshots'>

/** The values of a snapshot of kind `K`. */
export type SnapshotValues<K extends SnapshotDTO['kind']> = Extract<
  SnapshotDTO,
  { kind: K }
>['values']

const find = (plan: Snapshots, id: string | undefined): SnapshotDTO | undefined =>
  id === undefined ? undefined : plan.snapshots.find((x) => x.id === id)

/** The values of the tool copy `id` (an operation's `tool`), if it is a tool copy. */
export function toolValues(
  plan: Snapshots,
  id: string | undefined,
): SnapshotValues<'tool'> | undefined {
  const s = find(plan, id)
  return s?.kind === 'tool' ? s.values : undefined
}

/** The values of the plan's machine copy. */
export function machineValues(
  plan: Pick<PlanDTO, 'snapshots' | 'machine'>,
): SnapshotValues<'machine'> | undefined {
  const s = find(plan, plan.machine)
  return s?.kind === 'machine' ? s.values : undefined
}

/** The values of the plan part's stock copy. */
export function stockValues(
  plan: Pick<PlanDTO, 'snapshots' | 'design'>,
): SnapshotValues<'stock'> | undefined {
  const s = find(plan, plan.design.part.stock)
  return s?.kind === 'stock' ? s.values : undefined
}

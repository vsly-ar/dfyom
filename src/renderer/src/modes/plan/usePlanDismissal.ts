// Hardening DF893 PR2 (user TG #1055): a plan's dismissed findings for a warning list
// (`WarningList`'s `dismissal`): the dismissed ones `only` keeps, as views, and the dismiss and
// restore of a row's keys, each one `plan.update { dismissed }` (one undo step, every status).
// Doc: docs/conventions/ui.md#warnings-and-dfm, docs/plans/proposal-plan-ui-revamp.md (PR2)
import type { PlanWarning } from '../../../../core/plan/checks'
import { restored } from '../../../../core/plan/finding-key'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { WarningDismissal } from '../../ui'
import { usePlanCommand, usePlanData } from './plan-store'
import { planWarningViews } from './plan-warnings'

export function usePlanDismissal(
  plan: PlanDTO | undefined,
  only: (w: PlanWarning) => boolean = () => true,
  units: UnitSystem = 'mm',
): WarningDismissal | undefined {
  const call = usePlanCommand()
  const data = usePlanData(plan?.id)
  if (plan === undefined) return undefined
  const was = plan.dismissed ?? []
  const set = (dismissed: readonly string[]) =>
    void call('plan.update', { planId: plan.id, dismissed: [...dismissed] })
  return {
    // grouped as the active list is (DF300: one cause on several operations is one card)
    items: planWarningViews((data?.dismissed ?? []).filter(only), plan, { units }),
    onDismiss: (keys) => set([...was, ...keys.filter((k) => !was.includes(k))]),
    onRestore: (keys) => set(restored(was, keys)),
  }
}

// The plan as its programs cut it (RE6, DF1166): without the chamfers and fillets the plan leaves
// out, so Run lists, counts and offers only what is in the program. What compares or changes the
// plan itself (the run's plan hash, commands) reads the stored one.
// Doc: docs/modes/edge-chamfers.md#chamfers-a-plan-does-not-cut
import { useMemo } from 'react'
import { machinedPlan } from '../../../../core/plan/left-out'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { usePlanEvaluation } from '../../shell/ShellContext'

export function useRunPlan(plan: PlanDTO | undefined): PlanDTO | undefined {
  const notCut = usePlanEvaluation(plan?.id)?.notCut
  return useMemo(
    () => (plan === undefined || notCut === undefined ? plan : machinedPlan(plan, notCut)),
    [plan, notCut],
  )
}

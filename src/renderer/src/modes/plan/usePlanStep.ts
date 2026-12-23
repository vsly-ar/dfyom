// The step Plan's 3D view draws the part at (hardening DF1125): what the selection stands for, and
// its picture (`modes/part-step.ts`). Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows
import { useMemo } from 'react'
import { neighbourSteps, planStep, type PlanStep } from '../../../../core/plan/at-step'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { usePlanEvaluation, useUi } from '../../shell/ShellContext'
import { usePartView, useStepPicture, type StepPicture } from '../part-step'
import { usePlanSim } from './workbench/sim/plan-sim-store'

/** The step drawn; undefined: the finished part (the Simulation's ghost of it too). */
export function useShownStep(plan: PlanDTO | undefined): PlanStep | undefined {
  const selected = useUi((s) => s.selection.plan)
  const inProcess = usePartView('plan')[0] === 'inProcess'
  const simView = usePlanSim((s) => s.active)
  return useMemo(
    () => (plan === undefined || !inProcess || simView ? undefined : planStep(plan, selected)),
    [plan, selected, inProcess, simView],
  )
}

/** The picture of the step drawn; undefined: the finished part. */
export function usePlanStepPicture(plan: PlanDTO | undefined): StepPicture | undefined {
  const step = useShownStep(plan)
  const selected = useUi((s) => s.selection.plan)
  const request = useMemo(
    () =>
      plan === undefined || step === undefined
        ? undefined
        : {
            operationIds: step.designOperationIds,
            warmUp: neighbourSteps(plan, selected).map((s) => s.designOperationIds),
          },
    [plan, step, selected],
  )
  return useStepPicture('plan', plan?.id, usePlanEvaluation(plan?.id), request)
}

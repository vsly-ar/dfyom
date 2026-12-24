// The step Plan's 3D view draws the part at (hardening DF1125): what the selection stands for, and
// its picture (`modes/part-step.ts`). Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows
import { useMemo } from 'react'
import { neighbourSteps, planStep, type PlanStep } from '../../../../core/plan/at-step'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { usePlanEvaluation, useUi } from '../../shell/ShellContext'
import { usePartView, useStepPicture, type StepPicture } from '../part-step'
import { usePlanState, type PlanData } from './plan-store'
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

/** The operations cut in tiles: tile 2 cuts the design operations of tile 1 further. */
const tilesIn = (plan: PlanDTO, step: PlanStep): string =>
  plan.setups
    .filter((s) => s.tile !== undefined)
    .flatMap((s) => s.operations.filter((o) => step.planOperationIds.has(o.id)).map((o) => o.id))
    .join()

const UNCUT = new Set(['regionUncut', 'regionNoCut', 'cellsUncut'])

/** What the tools leave, from the findings: another answer is another picture (DF1401). */
const uncutKey = (data: Pick<PlanData, 'warnings' | 'dismissed'>): string =>
  [...data.warnings, ...data.dismissed]
    .filter((w) => w.rule !== undefined && UNCUT.has(w.rule))
    .map((w) => `|${w.planOperationId ?? ''} ${JSON.stringify(w.params)}`)
    .sort()
    .join('')

/** The picture of the step drawn; undefined: the finished part. */
export function usePlanStepPicture(plan: PlanDTO | undefined): StepPicture | undefined {
  const step = useShownStep(plan)
  const selected = useUi((s) => s.selection.plan)
  const data = usePlanState((s) => s.data)
  const uncut = useMemo(
    () => (data === undefined || data.planId !== plan?.id ? '' : uncutKey(data)),
    [data, plan?.id],
  )
  const request = useMemo(
    () =>
      plan === undefined || step === undefined || selected === null
        ? undefined
        : {
            operationIds: step.designOperationIds,
            at: { id: selected, cut: `${tilesIn(plan, step)}${uncut}` },
            warmUp: neighbourSteps(plan, selected).map((s) => s.designOperationIds),
          },
    [plan, step, selected, uncut],
  )
  return useStepPicture('plan', plan?.id, usePlanEvaluation(plan?.id), request)
}

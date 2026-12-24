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

/**
 * What the picture depends on beside the step and the part's shapes (DF1401): where the tiles end,
 * the tools, whether their moves are known, and what the findings say stays uncut. The findings
 * alone do not tell: a region a later operation cuts has none, and is left before it all the same.
 */
function cutKey(plan: PlanDTO, step: PlanStep, data: PlanData | undefined): string {
  // the copy's values too: a tool edited in the library is copied anew
  const copies = new Map(plan.snapshots.map((s) => [s.id, s]))
  const tool = (id: string | undefined) =>
    id === undefined ? '' : [id, copies.get(id)?.values ?? null]
  const has = (id: string) => step.planOperationIds.has(id)
  const setups = plan.setups
    .filter((s) => s.operations.some((o) => has(o.id)))
    .map((s) => [
      s.tile === undefined ? '' : [s.tile, s.direction, s.rotation],
      s.operations.filter((o) => has(o.id)).map((o) => [o.id, tool(o.tool)]),
      s.passes
        .filter((p) => p.enabled && p.tool !== undefined && p.targets.some((t) => has(t.op)))
        .map((p) => [p.id, tool(p.tool)]),
    ])
  if (data === undefined || data.planId !== plan.id) return JSON.stringify(setups)
  const made = Object.entries(data.toolpaths).map(([id, t]) => [
    id,
    t.toolpath !== null && !t.stale && t.pendingApply !== true,
  ])
  const uncut = [...data.warnings, ...data.dismissed]
    .filter((w) => w.rule !== undefined && UNCUT.has(w.rule))
    .map((w) => `${w.planOperationId ?? ''} ${JSON.stringify(w.params)}`)
  return JSON.stringify([setups, made.sort(), uncut.sort()])
}

/** The picture of the step drawn; undefined: the finished part. */
export function usePlanStepPicture(plan: PlanDTO | undefined): StepPicture | undefined {
  const step = useShownStep(plan)
  const selected = useUi((s) => s.selection.plan)
  const data = usePlanState((s) => s.data)
  const cut = useMemo(
    () => (plan === undefined || step === undefined ? '' : cutKey(plan, step, data)),
    [plan, step, data],
  )
  const request = useMemo(
    () =>
      plan === undefined || step === undefined || selected === null
        ? undefined
        : {
            operationIds: step.designOperationIds,
            at: { id: selected, tiles: tilesIn(plan, step), cut },
            warmUp: neighbourSteps(plan, selected).map((s) => s.designOperationIds),
          },
    [plan, step, selected, cut],
  )
  return useStepPicture('plan', plan?.id, usePlanEvaluation(plan?.id), request)
}

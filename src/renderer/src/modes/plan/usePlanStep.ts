// The part at the selected step in Plan's 3D view (hardening DF1125): the switch's choice, the
// step the selection stands for, and its picture from main (`evaluation.planAtStep`). The last
// picture stays until the new one is there. Asked for once the plan's own evaluation is done, and
// again after each edit, so a request an edit aborted is never repeated in vain.
// Doc: docs/plans/proposal-part-at-step.md, docs/architecture/workers.md#parts-at-a-step
import { useEffect, useMemo, useState } from 'react'
import { neighbourSteps, planStep, type PlanStep } from '../../../../core/plan/at-step'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { usePlanEvaluation, useShell, useUi } from '../../shell/ShellContext'
import { useInspectorMemory, useRememberedTab } from '../../ui'
import type { PartStepView, ViewportMesh } from '../../viewport'
import { usePlanSim } from './workbench/sim/plan-sim-store'

/** The finished part, or the part at the selected step. */
export type PartView = 'finished' | 'inProcess'

const PART_VIEW_KEY = 'plan.3d.part'

/** The switch, remembered for the window (`inspectorTabs`); In process until changed (PSQ1). */
export function usePartView(): [PartView, (v: PartView) => void] {
  const memory = useInspectorMemory()
  const view = useRememberedTab(PART_VIEW_KEY) === 'finished' ? 'finished' : 'inProcess'
  return [view, (v) => memory.setTab(PART_VIEW_KEY, v)]
}

/** The step drawn; undefined: the finished part (the Simulation's ghost of it too). */
export function useShownStep(plan: PlanDTO | undefined): PlanStep | undefined {
  const selected = useUi((s) => s.selection.plan)
  const inProcess = usePartView()[0] === 'inProcess'
  const simView = usePlanSim((s) => s.active)
  return useMemo(
    () => (plan === undefined || !inProcess || simView ? undefined : planStep(plan, selected)),
    [plan, selected, inProcess, simView],
  )
}

export interface StepPicture {
  /** The last picture made; absent: none yet (the finished part is drawn). */
  readonly drawn?: { readonly mesh: ViewportMesh; readonly partStep: PartStepView }
  /** Of the step asked for: still being made, or it could not be. */
  readonly state: 'done' | 'pending' | 'failed'
}

interface Answer {
  readonly planId: string
  /** The request it answers. */
  readonly key: string
  readonly failed: boolean
  readonly drawn?: StepPicture['drawn']
}

/** The picture of `step`; undefined without one (the finished part). */
export function useStepPicture(
  plan: PlanDTO | undefined,
  step: PlanStep | undefined,
): StepPicture | undefined {
  const { bridge } = useShell()
  const selected = useUi((s) => s.selection.plan)
  const evaluation = usePlanEvaluation(plan?.id)
  const [answer, setAnswer] = useState<Answer | undefined>(undefined)
  const planId = plan?.id
  const ids = step === undefined ? undefined : JSON.stringify(step.designOperationIds)
  const warmUp = useMemo(
    () =>
      plan === undefined || step === undefined
        ? '[]'
        : JSON.stringify(neighbourSteps(plan, selected).map((s) => s.designOperationIds)),
    [plan, step, selected],
  )
  const settled = evaluation?.status === 'done'
  const key = `${evaluation?.inputHash ?? ''}|${ids ?? ''}`
  useEffect(() => {
    if (planId === undefined || ids === undefined) {
      setAnswer(undefined)
      return
    }
    if (!settled) return
    let live = true
    const operationIds = JSON.parse(ids) as string[]
    void bridge.evaluation
      .planAtStep({ planId, operationIds, warmUp: JSON.parse(warmUp) as string[][] })
      .then((r) => {
        // aborted: the plan was edited; its next finished evaluation asks again
        if (!live || r === null || (!r.ok && r.error.code === 'op.aborted')) return
        setAnswer((last) => {
          if (r.ok) {
            const partStep = { key: ids, operations: operationIds.length }
            return { planId, key, failed: false, drawn: { mesh: r.mesh, partStep } }
          }
          const drawn = last?.planId === planId ? last.drawn : undefined
          return { planId, key, failed: true, ...(drawn === undefined ? {} : { drawn }) }
        })
      })
    return () => {
      live = false
    }
  }, [bridge, planId, ids, warmUp, settled, key])
  if (step === undefined) return undefined
  const mine = answer?.planId === planId ? answer : undefined
  return {
    ...(mine?.drawn === undefined ? {} : { drawn: mine.drawn }),
    state: mine?.key !== key ? 'pending' : mine.failed ? 'failed' : 'done',
  }
}

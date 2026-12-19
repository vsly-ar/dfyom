// Hardening DF938: Run's 3D view of a plan of several parts draws each part it cuts (named) and the
// parts on its shared stock it leaves out (dashed), as Plan's 3D view does since DF919; any other
// plan keeps Design's part frame (PF4). Doc: docs/plans/proposal-stock-and-part.md#plan-draws-every-parts-frame-df919
import { useMemo } from 'react'
import type { AppMode } from '../../../../core/modes'
import { useReplica } from '../../shell/ShellContext'
import type { PartFrameView } from '../../viewport'
import { planFrameView } from '../plan/usePlanPartScene'
import { useRun } from './run-store'

/** The run's plan's part frames when it cuts several parts; undefined otherwise (Design's frame). */
export function useRunPlanFrame(mode: AppMode): PartFrameView | undefined {
  const replica = useReplica()
  const planId = useRun((s) => s.planId)
  const doc = replica.status === 'open' ? replica.doc : undefined
  const plan = mode === 'run' && planId !== undefined ? doc?.plans[planId] : undefined
  return useMemo(() => {
    if (doc === undefined || plan === undefined) return undefined
    const view = planFrameView(doc, plan)
    return view?.planned === undefined ? undefined : view
  }, [doc, plan])
}

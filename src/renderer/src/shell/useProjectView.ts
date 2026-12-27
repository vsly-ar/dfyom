// DF362: a project file opens where it was left: the mode, the plan and the plan's selection are
// remembered per file in app-state.json (`files.view` / `files.rememberView`; not in the project
// file, no schemaVersion) and restored when the window binds the file. A plan that is gone falls
// back to Design; a selection that is gone is dropped. An unsaved project is remembered once it is
// saved. Doc: docs/conventions/ui.md#remembered-window-state-and-dialog-folders
import { useEffect } from 'react'
import type { ProjectDoc } from '../../../core/project/document'
import type { ProjectView } from '../../../shared/remembered-views'
import { chosenPlan, setupOf } from '../modes/plan/model'
import { usePlanStore, type PlanStore } from '../modes/plan/plan-store'
import { activeJob } from '../modes/run/machine-state'
import { useRunStore } from '../modes/run/run-store'
import type { RunStore } from '../modes/run/run-store'
import type { UiStore } from '../state/ui-store'
import { useShell } from './ShellContext'

/** What `view` restores in `doc`: the mode, and the plan and selection that still exist. */
export function restoredView(
  doc: ProjectDoc,
  view: ProjectView,
): { mode: ProjectView['mode']; planId?: string; selection?: string } {
  if (view.planId === undefined) return { mode: view.mode }
  const plan = chosenPlan(doc, view.planId)
  if (plan?.id !== view.planId) return { mode: 'design' }
  const sel = view.selection
  const found =
    sel !== undefined && (plan.setups.some((s) => s.id === sel) || setupOf(plan, sel) !== undefined)
  return { mode: view.mode, planId: plan.id, ...(found ? { selection: sel } : {}) }
}

/** The view the window shows now. With a selection, its plan too when nobody chose it (QL4). */
function currentView(doc: ProjectDoc, ui: UiStore, plan: PlanStore): ProjectView {
  const u = ui.getState()
  const selection = u.selection.plan
  const chosen = plan.getState().planId
  const planId = selection === null ? chosen : chosenPlan(doc, chosen)?.id
  return {
    mode: u.mode,
    ...(planId === undefined ? {} : { planId }),
    ...(planId === undefined || selection === null ? {} : { selection }),
  }
}

export function useProjectView(): void {
  const { bridge, replica, ui } = useShell()
  const plan = usePlanStore()
  const run: RunStore = useRunStore()
  useEffect(() => {
    /** The binding whose view was restored (or had none); only its changes are remembered. */
    let restored: string | undefined
    /** The binding whose view is being read. */
    let reading: string | undefined
    let sent = ''
    let live = true
    const save = () => {
      const r = replica.getState()
      if (r.status !== 'open' || r.file === null || r.key !== restored) return
      const view = currentView(r.doc, ui, plan)
      const text = `${r.file}\n${JSON.stringify(view)}`
      if (text === sent) return
      sent = text
      void bridge.files.rememberView(r.file, view)
    }
    const restore = (doc: ProjectDoc, view: ProjectView) => {
      const next = restoredView(doc, view)
      if (next.planId !== undefined) {
        plan.getState().choose(next.planId)
        // run mode runs the plan shown in Plan, unless a run is going (as `useChosenPlan`)
        if (activeJob(run.getState().status) === undefined) run.getState().setPlan(next.planId)
      }
      if (next.selection !== undefined) {
        ui.getState().select('plan', next.selection)
        plan.getState().remember(next.selection)
      }
      ui.getState().setMode(next.mode)
    }
    const onReplica = () => {
      const r = replica.getState()
      if (r.status !== 'open') {
        if (r.status === 'none') restored = reading = undefined
        return
      }
      if (r.key === restored) return save()
      if (r.key === reading) return
      // a new project has no file yet: remembered from its first save on
      if (r.file === null) {
        restored = r.key
        return
      }
      reading = r.key
      const key = r.key
      void bridge.files.view(r.file).then((view) => {
        const now = replica.getState()
        if (!live || now.status !== 'open' || now.key !== key || reading !== key) return
        reading = undefined
        if (view !== null) restore(now.doc, view)
        restored = key
        save()
      })
    }
    const stops = [replica.subscribe(onReplica), ui.subscribe(save), plan.subscribe(save)]
    onReplica()
    return () => {
      live = false
      for (const stop of stops) stop()
    }
  }, [bridge, replica, ui, plan, run])
}

// Plan mode hooks over the shell: the chosen plan (the run mode follows an explicit choice), the
// plan-operation (or setup) selection, the window's setup (F6), the library items a picker
// offers, and the plan's checks per operation. Doc: docs/conventions/ui.md#plan-mode-task-37
import { useCallback, useEffect, useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import { useLibraryVersion, useShell, useUi } from '../../shell/ShellContext'
import { escapeTakenOnlyByTooltip } from '../../ui'
import { activeJob } from '../run/machine-state'
import { useRunStore } from '../run/run-store'
import { chosenPlan, currentSetup } from './model'
import { usePlanState, usePlanStore } from './plan-store'

/** The plan the window shows, and a setter for an explicit choice (also run mode's plan). */
export function useChosenPlan(doc: ProjectDoc): [PlanDTO | undefined, (planId: string) => void] {
  const planId = usePlanState((s) => s.planId)
  const store = usePlanStore()
  const run = useRunStore()
  const [, select] = usePlanSelection()
  const plan = chosenPlan(doc, planId)
  const choose = useCallback(
    (id: string) => {
      store.getState().choose(id)
      select(null)
      // run mode runs the plan chosen here, unless a run is going (run-v0.1.md)
      if (activeJob(run.getState().status) === undefined) run.getState().setPlan(id)
    },
    [store, run, select],
  )
  return [plan, choose]
}

/**
 * The plan-mode selection (a plan operation id, a setup id since F6, or null) and its setter.
 * Selecting a setup or a plan operation also makes its setup the window's setup (preview and
 * export), which stays when the selection is cleared.
 */
export function usePlanSelection(): [string | null, (id: string | null) => void] {
  const selected = useUi((s) => s.selection.plan)
  const select = useUi((s) => s.select)
  const store = usePlanStore()
  return [
    selected,
    useCallback(
      (id: string | null) => {
        select('plan', id)
        if (id !== null) store.getState().remember(id)
        // DF69: a new selection shows its own run's Z reference
        store.getState().previewZRef(undefined)
      },
      [select, store],
    ),
  ]
}

/** An open layer that owns Escape (a dialog, menu or list), as the Clones draft's Escape skips. */
const ESCAPE_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

/**
 * DF580: `Escape` clears the plan selection (operation or setup) wherever focus is, as the design
 * navigator's and the viewport's Escape do (ui.md § Selection and picking): not in a text field,
 * not while a dialog, menu or list is open, and not when another handler took the key first (a
 * drag, a pick, the measure tool, a field's adjust panel). The window's setup stays (`remember`).
 */
export function usePlanEscape(): void {
  const selected = useUi((s) => s.selection.plan)
  const [, select] = usePlanSelection()
  const store = usePlanStore()
  useEffect(() => {
    if (selected === null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || (e.defaultPrevented && !escapeTakenOnlyByTooltip(e))) return
      // a pick in the setup inspector (alignment point, bed hole) ends first, on its own listener
      const picks = store.getState()
      if (picks.pickingAlignment !== undefined || picks.bedHolePick !== undefined) return
      const t = e.target
      if (
        t instanceof HTMLInputElement ||
        t instanceof HTMLTextAreaElement ||
        t instanceof HTMLSelectElement ||
        (t instanceof HTMLElement && t.isContentEditable)
      )
        return
      if (document.querySelector(ESCAPE_LAYER) !== null) return
      e.preventDefault()
      select(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, select, store])
}

/** The setup the window previews and exports (`currentSetup`). */
export function useCurrentSetup(plan: PlanDTO): SetupDTO {
  const selected = useUi((s) => s.selection.plan)
  const last = usePlanState((s) => s.lastSelection)
  return currentSetup(plan, selected, last)
}

/** A library item as `library.<kind>.list` returns it (meta and values flat). */
export interface LibraryEntry {
  readonly id: string
  readonly name: string
  readonly [field: string]: unknown
}

/** The library's items of a kind, read when the component mounts (and when `refresh` changes). */
export function useLibraryItems(
  kind: 'tool' | 'machine',
  refresh: unknown = undefined,
): LibraryEntry[] | undefined {
  const { bridge } = useShell()
  const library = useLibraryVersion()
  const [items, setItems] = useState<LibraryEntry[] | undefined>(undefined)
  useEffect(() => {
    let live = true
    void bridge.call(`library.${kind}.list`, {}).then((r) => {
      if (live) setItems(r.ok ? (r.value as { items: LibraryEntry[] }).items : [])
    })
    return () => {
      live = false
    }
  }, [bridge, kind, refresh, library])
  return items
}

/** Checks of one plan operation (or of the plan as a whole with `null`). */
export function findingsOf(
  warnings: readonly PlanWarning[],
  planOperationId: string | null,
): PlanWarning[] {
  return warnings.filter((w) => (w.planOperationId ?? null) === planOperationId)
}

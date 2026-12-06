// The Plan operation workbench (v0.7 PW5, proposal § Layout): with a plan operation selected the
// viewport region gains the canvas control at its top left (`Drawing` · `3D`; the choice is
// remembered per window size class), the Drawing placeholder over the 3D view while Drawing is
// chosen (PW9 draws the operation there) and the Plan dock below (PlanDock.tsx); nothing, a setup
// or the summary selected: the 3D view as before, no dock. Keys while it shows, never in a text
// field or under a dialog: `W` toggles Drawing and 3D, `[`/`]` show the previous / next pass.
// Mounted by `ShellViewport` in plan mode.
// Doc: docs/plans/proposal-plan-workbench.md#what-the-centre-shows, #keyboard, #implementation-pw5
import { useEffect } from 'react'
import type { PlanDTO, PlanOperationDTO } from '../../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { isEditableTarget } from '../../../shell/shortcuts'
import { useDockSizeClass } from '../../../shell/ViewportDock'
import {
  LabelInfo,
  modalDialogOpen,
  SegmentedControl,
  StepScaleProvider,
  useInspectorMemory,
  useRememberedTab,
} from '../../../ui'
import { planStepScale } from '../machine-limits'
import { allPlanOperations, planOperationName, type PlanOperationView } from '../model'
import { usePlanData, usePlanState, usePlanStore } from '../plan-store'
import { findingsOf, useChosenPlan, usePlanSelection } from '../usePlan'
import { PlanDock } from './PlanDock'
import { passName } from './PassesTab'
import {
  CANVAS_VIEWS,
  canvasKey,
  canvasViewOf,
  otherCanvasView,
  passRows,
  shownPass,
  stepPass,
  type CanvasView,
} from './workbench-model'
import styles from './Workbench.module.css'

const w = planMessages.workbench

/** The canvas view of this window's size class and its setter (app settings, `inspectorTabs`). */
export function useCanvasView(): [CanvasView, (v: CanvasView) => void] {
  const key = canvasKey(useDockSizeClass())
  const memory = useInspectorMemory()
  const view = canvasViewOf(useRememberedTab(key))
  return [view, (v) => memory.setTab(key, v)]
}

export function PlanWorkbench({
  doc,
  insetRight = 0,
}: {
  doc: ProjectDoc
  /** Px covered by the narrow-window inspector overlay. */
  insetRight?: number
}): React.JSX.Element | null {
  const [plan] = useChosenPlan(doc)
  const [selected] = usePlanSelection()
  const data = usePlanData(plan?.id)
  const op = plan === undefined ? undefined : allPlanOperations(plan).find((o) => o.id === selected)
  if (plan === undefined || op === undefined) return null
  const view = data?.operations?.find((o) => o.id === op.id)
  return (
    <StepScaleProvider scale={planStepScale(doc, plan)}>
      <Workbench
        doc={doc}
        plan={plan}
        op={op}
        view={view}
        findings={findingsOf(data?.warnings ?? [], op.id)}
        insetRight={insetRight}
      />
    </StepScaleProvider>
  )
}

function Workbench({
  doc,
  plan,
  op,
  view,
  findings,
  insetRight,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  op: PlanOperationDTO
  view: PlanOperationView | undefined
  findings: Parameters<typeof PlanDock>[0]['findings']
  insetRight: number
}): React.JSX.Element {
  const [canvas, setCanvas] = useCanvasView()
  const store = usePlanStore()
  const chosen = usePlanState((s) => s.passChoice[op.id])
  const rows = passRows(plan, op)
  const shown = shownPass(rows, chosen)

  // W, [ and ] (proposal § Keyboard): not while typing, not under a dialog, no modifiers
  const rowsKey = rows.map((r) => r.id).join('|')
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
      if (isEditableTarget(e.target) || modalDialogOpen()) return
      if (e.target instanceof Element && e.target.closest('[role="menu"],[role="listbox"]')) return
      if (e.key === 'w' || e.key === 'W') {
        if (e.shiftKey) return
        e.preventDefault()
        setCanvas(otherCanvasView(canvas))
        return
      }
      if (e.key === '[' || e.key === ']') {
        const next = stepPass(rows, shown?.id, e.key === '[' ? -1 : 1)
        if (next === undefined) return
        e.preventDefault()
        store.getState().choosePass(op.id, next)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // the rows by their ids
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas, rowsKey, shown?.id, op.id, store])

  const setup = plan.setups.find((s) => s.operations.some((o) => o.id === (op.tileOf ?? op.id)))
  return (
    <>
      <div className={styles['canvasControl']} data-canvas={canvas}>
        <SegmentedControl<CanvasView>
          label={w.canvas}
          size="sm"
          options={CANVAS_VIEWS.map((v) => ({ value: v, label: w.views[v] }))}
          value={canvas}
          onValueChange={setCanvas}
        />
      </div>
      {canvas === 'drawing' ? (
        <DrawingPlaceholder
          insetRight={insetRight}
          operation={planOperationName(plan, op)}
          pass={shown === undefined ? undefined : passName(shown.type, view?.kind)}
          setup={setup?.name}
          tool={view?.tool?.name}
        />
      ) : null}
      <PlanDock
        plan={plan}
        op={op}
        view={view}
        units={doc.unitSystem}
        findings={findings}
        insetRight={insetRight}
      />
    </>
  )
}

/**
 * The Drawing canvas until PW9 draws the operation: a drawing sheet over the 3D view (between the
 * simulation banner's and the dock's insets) with its title block (operation, pass, setup, tool)
 * and one status label; its (i) says what comes.
 */
function DrawingPlaceholder({
  insetRight,
  operation,
  pass,
  setup,
  tool,
}: {
  insetRight: number
  operation: string
  pass: string | undefined
  setup: string | undefined
  tool: string | undefined
}): React.JSX.Element {
  const rows: [string, string | undefined][] = [
    [w.titleBlock.operation, operation],
    [w.titleBlock.pass, pass],
    [w.titleBlock.setup, setup],
    [w.titleBlock.tool, tool],
  ]
  return (
    <section
      className={styles['sheet']}
      aria-label={w.sheet}
      style={{ right: insetRight }}
      data-testid="drawing-placeholder"
    >
      <div className={styles['sheetFrame']}>
        <LabelInfo
          className={styles['sheetStatus']}
          label={planMessages.about(w.notDrawn)}
          info={w.notDrawnHint}
        >
          {w.notDrawn}
        </LabelInfo>
        <dl className={styles['titleBlock']}>
          {rows.map(([k, v]) => (
            <div key={k} className={styles['titleRow']}>
              <dt>{k}</dt>
              <dd>{v ?? '–'}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

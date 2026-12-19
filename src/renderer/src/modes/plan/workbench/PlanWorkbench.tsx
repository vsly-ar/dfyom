// The Plan operation workbench (v0.7 PW5, proposal § Layout): with a plan operation selected the
// viewport region gains the canvas control at its top left (`Drawing` · `Simulation` · `3D`, and
// `Split` in an extra wide window; Drawing by default, Split where offered; the choice is
// remembered per window size class), the operation drawing over the 3D view while Drawing is
// chosen (drawing/OperationDrawing.tsx, PW9) or beside it in the split (PW10), the simulated stock
// and its playback bar while Simulation is (sim/, PW10), SV3: with the Simulation panel on the left; since DF893 PR8 no dock below: the pass
// level is the inspector's (OperationEditor.tsx), the canvas has the viewport's full height;
// nothing, a setup or the summary selected: the 3D view as before, no dock. Keys while it shows,
// never in a text field or under a dialog: `W` to the 3D view and back, `[`/`]` show the previous
// / next pass. Mounted by `ShellViewport` in plan mode.
// Doc: docs/plans/proposal-plan-workbench.md#what-the-centre-shows, #keyboard, #implementation-pw5,
// #implementation-pw9, #implementation-pw10
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { PlanDTO, PlanOperationDTO } from '../../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { planSimMessages as simM } from '../../../messages/plan-sim'
import { isEditableTarget } from '../../../shell/shortcuts'
import { useDockSizeClass } from '../../../shell/ViewportDock'
import {
  Icon,
  IconButton,
  modalDialogOpen,
  SegmentedControl,
  StepScaleProvider,
  useInspectorMemory,
  useRememberedTab,
} from '../../../ui'
import { planStepScale } from '../machine-limits'
import {
  allPlanOperations,
  loadedPlanOf,
  planOperationName,
  type PlanOperationView,
} from '../model'
import { usePlanData, usePlanState, usePlanStore } from '../plan-store'
import { useChosenPlan, usePlanSelection } from '../usePlan'
import { OperationDrawing } from './drawing/OperationDrawing'
import type { PlanSimScope } from '../../../../../core/plan/sim/job'
import { SimulationBar, type SimScopeKind } from './sim/SimulationBar'
import { SimulationPanel, useSimStockStart } from './sim/SimulationPanel'
import { usePlanSimulation } from './sim/usePlanSimulation'
import { filletOp, passName } from './PassesTab'
import {
  canvasViewsOf,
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
  const cls = useDockSizeClass()
  const key = canvasKey(cls)
  const memory = useInspectorMemory()
  const view = canvasViewOf(useRememberedTab(key), cls)
  return [view, (v) => memory.setTab(key, v)]
}

/** PW10: the simulation's scope (remembered for the window, `inspectorTabs`). */
const SIM_SCOPE_KEY = 'plan.sim.scope'
/** SV5: the 3D view's Stock cut so far toggle, remembered for the window (`'on'`). */
const CUT_SO_FAR_KEY = 'plan.3d.cutSoFar'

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
      <Workbench doc={doc} plan={plan} op={op} view={view} insetRight={insetRight} />
    </StepScaleProvider>
  )
}

function Workbench({
  doc,
  plan,
  op,
  view,
  insetRight,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  op: PlanOperationDTO
  view: PlanOperationView | undefined
  insetRight: number
}): React.JSX.Element {
  const [canvas, setCanvas] = useCanvasView()
  const planData = usePlanData(plan.id)
  const cls = useDockSizeClass()
  const store = usePlanStore()
  const memory = useInspectorMemory()
  const chosen = usePlanState((s) => s.passChoice[op.id])
  const rows = passRows(plan, op)
  const shown = shownPass(rows, chosen)

  // PW10: the simulation of the operation or the shown pass while Simulation shows; SV2: or the
  // operation's whole setup
  const setup = plan.setups.find((s) => s.operations.some((o) => o.id === (op.tileOf ?? op.id)))
  const remembered = useRememberedTab(SIM_SCOPE_KEY)
  const scopeKind: SimScopeKind =
    remembered === 'pass' && shown !== undefined
      ? 'pass'
      : remembered === 'setup' && setup !== undefined
        ? 'setup'
        : 'operation'
  const simScope: PlanSimScope =
    scopeKind === 'pass' && shown !== undefined
      ? { kind: 'pass', passId: shown.id }
      : scopeKind === 'setup' && setup !== undefined
        ? { kind: 'setup', setupId: setup.id }
        : { kind: 'operation', planOperationId: op.id }
  // SV5: the stock as cut so far or the raw blank (the panel's Stock group); the 3D view's cut so
  // far is the same job as the Simulation's Operation scope, cut so far, held at its start
  const stockStart = useSimStockStart()
  const threeD = canvas === '3d' || canvas === 'split'
  const cutSoFar = useRememberedTab(CUT_SO_FAR_KEY) === 'on'
  const still = threeD && cutSoFar
  usePlanSimulation(
    plan,
    doc.unitSystem,
    still ? { kind: 'operation', planOperationId: op.id } : simScope,
    canvas === 'simulation' || still,
    { raw: !still && stockStart === 'raw', still },
  )

  // PW10: the split's 3D view takes the right half (AppShell's `.viewportCanvas` reads the inset)
  const controlRef = useRef<HTMLDivElement>(null)
  const split = canvas === 'split'
  useLayoutEffect(() => {
    const parent = controlRef.current?.parentElement
    if (!split || parent === null || parent === undefined) return
    parent.style.setProperty('--viewport-inset-left', '50%')
    return () => {
      parent.style.removeProperty('--viewport-inset-left')
    }
  }, [split])

  // U9: the 3D view's bottom row (the pose chip) stands above the Simulation's playback bar
  const simulation = canvas === 'simulation'
  useLayoutEffect(() => {
    const parent = controlRef.current?.parentElement
    if (!simulation || parent === null || parent === undefined) return
    parent.style.setProperty('--view-bottom-lift', 'calc(2.75rem + var(--space-2))')
    return () => {
      parent.style.removeProperty('--view-bottom-lift')
    }
  }, [simulation])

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
        setCanvas(otherCanvasView(canvas, cls))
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
  }, [canvas, cls, rowsKey, shown?.id, op.id, store])

  return (
    <>
      <div ref={controlRef} className={styles['canvasControl']} data-canvas={canvas}>
        <SegmentedControl<CanvasView>
          label={w.canvas}
          size="sm"
          options={canvasViewsOf(cls).map((v) => ({ value: v, label: w.views[v] }))}
          value={canvas}
          onValueChange={setCanvas}
        />
        {threeD ? (
          <IconButton
            label={simM.cutSoFar}
            icon={<Icon name="stock" />}
            pressed={cutSoFar}
            tooltipSide="bottom"
            onClick={() => memory.setTab(CUT_SO_FAR_KEY, cutSoFar ? 'off' : 'on')}
            data-testid="plan-cut-so-far"
          />
        ) : null}
      </div>
      {canvas === 'simulation' ? <SimulationPanel doc={doc} plan={plan} data={planData} /> : null}
      {canvas === 'simulation' ? (
        <SimulationBar
          scope={scopeKind}
          onScope={(s) => memory.setTab(SIM_SCOPE_KEY, s)}
          passDisabled={shown === undefined}
          toolLabel={(id, n) =>
            simM.toolChange(n, loadedPlanOf(doc, plan)?.tools.get(id)?.name ?? id)
          }
          insetRight={insetRight}
        />
      ) : null}
      {canvas === 'drawing' || split ? (
        <OperationDrawing
          doc={doc}
          plan={plan}
          op={op}
          view={view}
          pass={shown}
          passName={
            shown === undefined ? undefined : passName(shown.type, view?.kind, filletOp(plan, op))
          }
          operationName={planOperationName(plan, op)}
          setupName={setup?.name}
          insetRight={split ? 0 : insetRight}
          split={split}
        />
      ) : null}
    </>
  )
}

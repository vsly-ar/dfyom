// The shell's viewport region (task 3.6): the one `Viewport` canvas, kept mounted across modes (no
// WebGL context churn); the mode decides the scene (`useModeScene`). Replaces the 3.3b
// placeholder `ViewportSlot`. Shapes are edited in their own window (DF94), so the canvas keeps the
// 3D view while they change; in plan mode without a plan, the "Plan the part" card (DF29); in run
// mode the dock at the bottom (DF228 RL1; in plan mode the workbench's, v0.7 PW5, docs/modes/run-layout.md#3-the-dock-under-the-3d-view),
// the canvas shortened above it and paused while the dock is maximised, and while simulating
// the simulation banner at the top with a frame around the viewport (DF227 SM1). Toasts
// show here, bottom-centre over the view, never over the side panels (DF45). Doc: docs/conventions/ui.md#app-shell, #viewport-task-35, #shape-editor-window-df94
import type { AppMode } from '../../../core/modes'
import { CompareLegend } from '../modes/design/ReferenceCompare'
import { DesignPartView } from '../modes/design/DesignPartView'
import { PlanStartOverlay, PlanWorkbench } from '../modes/plan'
import { RunDock } from '../modes/run/RunDock'
import { SimulationBanner } from '../modes/run/Simulation'
import { useModeScene } from '../modes/ModePanels'
import { ToastAnchor } from '../ui'
import { Viewport } from '../viewport'
import styles from './AppShell.module.css'
import { useReplica, useUi } from './ShellContext'

export function ShellViewport({
  mode,
  insetRight = 0,
}: {
  mode: AppMode
  /** Px covered by the narrow-window inspector overlay (the view cube moves beside it). */
  insetRight?: number
}): React.JSX.Element {
  const scene = useModeScene(mode)
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  // the main toolbar's Measure (DF19) and the viewport share the tool's on state
  const measuring = useUi((s) => s.measuring)
  const setMeasuring = useUi((s) => s.setMeasuring)
  // hardening DF616: the coordinate tool, in every mode
  const coordinates = useUi((s) => s.coordinates)
  const setCoordinates = useUi((s) => s.setCoordinates)
  const setSeenFromBelow = useUi((s) => s.setSeenFromBelow)
  // a maximised dock covers the 3D view: its frame loop pauses (the camera is kept)
  const covered = useUi((s) => s.viewCovered)
  return (
    <>
      <Viewport
        {...scene}
        view={mode}
        measuring={measuring && mode !== 'run'}
        onMeasuringChange={setMeasuring}
        // DF619: Plan's scene measures too; Run's not (D jogs there)
        measurable={mode !== 'run'}
        coordinates={coordinates}
        onCoordinatesChange={setCoordinates}
        onSeenFromBelow={setSeenFromBelow}
        insetRight={insetRight}
        paused={covered}
        className={styles['viewportCanvas']}
      />
      {mode === 'design' ? <DesignPartView /> : null}
      {mode === 'design' ? <CompareLegend /> : null}
      {mode === 'plan' && doc !== undefined ? (
        <PlanStartOverlay doc={doc} insetRight={insetRight} />
      ) : null}
      {/* v0.7 PW5: a selected plan operation's workbench (canvas control, Plan dock) */}
      {mode === 'plan' && doc !== undefined ? (
        <PlanWorkbench doc={doc} insetRight={insetRight} />
      ) : null}
      {mode === 'run' ? <RunDock insetRight={insetRight} /> : null}
      {/* DF227 SM1: the simulation banner above the 3D view and the frame around it */}
      {mode === 'run' ? <SimulationBanner insetRight={insetRight} /> : null}
      <ToastAnchor insetRight={insetRight} />
    </>
  )
}

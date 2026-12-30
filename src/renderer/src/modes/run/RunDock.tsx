// Run mode's dock under the 3D view (hardening DF228 RL1, RL2): the tab registry the shell's
// `ViewportDock` shows. RL2 moves DF215's tool panels here from the navigator's tab strip (Probing,
// the default, Calibration, Spindle with its "on" dot, Quick cuts) and DF227 SM4's Simulation tab,
// which shows only while a simulation with a stock runs and is selected the first time it shows in
// a window; gCode is never a default tab (the user's "not default"); its strip summary is the run's
// place while the tab is hidden. The run store's `dockReveal` shows a tab on a user's action only
// (an operation row's click, Start at, a loaded file, a stop's resume, the recovery start, the
// first Simulate). DF215's remembered tab (`run.tools`) seeds a first layout's selection. RL8: the
// Machine settings group of the inspector is the last tab (configuration, not run-time state).
// DF1674 RS4: in the active run only gCode, Simulation and a laser run's Laser show (`away`: the
// others stay mounted).
// Doc: docs/modes/run-layout.md#the-active-run-df1674, #32-what-goes-into-the-dock,
// #38-auto-reveal-and-run-time-behaviour,
// docs/modes/run-layout.md#implementation-rl2, #implementation-rl8
import { useEffect } from 'react'
import { consoleMessages } from '../../messages/console'
import { runMessages } from '../../messages/run'
import { simulationMessages } from '../../messages/simulation'
import type { DockTabSpec } from '../../shell/dock-layout'
import { useReplica, useSettings } from '../../shell/ShellContext'
import { ViewportDock, type DockTab } from '../../shell/ViewportDock'
import { ConsolePanel } from './ConsolePanel'
import { GcodePanel, GcodeSummary } from './GcodePanel'
import { useLaserMachine } from './LaserFire'
import { LaserPanel } from './LaserPanel'
import { MachineSettingsTab } from './MachineSettingsGroup'
import { isConnected } from './machine-state'
import { RunInfoScope } from './RunInfoScope'
import { useRun, useRunStore, useRunUnits } from './run-store'
import { useRunPanels } from './run-view'
import { CalibrationPanel, ProbingPanel, QuickCutsTab, SpindlePanel } from './RunToolPanels'
import { isSimulating, SimDialogTag } from './Simulation'
import { SimulationPanel } from './SimulationPanel'
import styles from './Run.module.css'

const m = runMessages.navigator

/**
 * The dock's tabs in their default order, each with its least pane width (rem, measured in RL6
 * against the built app; the dock folds panes below it) and its pane in the wide and extra-wide
 * default arrangements (OQ2): wide [Simulation, Probing, Calibration, Quick cuts, Machine settings]
 * · [Spindle, gCode]; extra wide [Simulation, Probing, Calibration] · [Spindle] · [Quick cuts,
 * gCode, Machine settings] (RL8). Simulation leads while it shows; it and gCode are never a
 * default pane's selection. A remembered layout without a tab gets it in that pane (the last pane
 * when it has fewer; `normalizeLayout`).
 */
export const RUN_DOCK_TABS = [
  { id: 'simulation', minWidthRem: 18, notDefault: true },
  { id: 'probing', minWidthRem: 18 },
  { id: 'calibration', minWidthRem: 16 },
  { id: 'spindle', minWidthRem: 18, defaultPane: { wide: 1, xwide: 1 } },
  // DF1230: only with a laser head; never selected by itself. Hidden or not it counts in its pane's
  // least width, so no wider than Spindle
  { id: 'laser', minWidthRem: 18, notDefault: true, defaultPane: { wide: 1, xwide: 1 } },
  { id: 'quickCuts', minWidthRem: 24, defaultPane: { xwide: 2 } },
  { id: 'gcode', minWidthRem: 28, notDefault: true, defaultPane: { wide: 1, xwide: 2 } },
  // DF1205: beside gCode, never a default
  { id: 'console', minWidthRem: 22, notDefault: true, defaultPane: { wide: 1, xwide: 2 } },
  { id: 'machineSettings', minWidthRem: 22, defaultPane: { xwide: 2 } },
] as const satisfies readonly DockTabSpec[]

export type RunDockTab = (typeof RUN_DOCK_TABS)[number]['id']

/** The active run's tabs (Simulation shows only while simulating: it holds the speed). */
const ALWAYS: ReadonlySet<RunDockTab> = new Set(['gcode', 'simulation'])

/** DF215's remembered tool tab (app settings, `inspectorTabs`): seeds a first dock layout once. */
export const RUN_TOOLS_KEY = 'run.tools'

export function RunDock({ insetRight = 0 }: { insetRight?: number }): React.JSX.Element {
  const store = useRunStore()
  const reveal = useRun((s) => s.dockReveal)
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const units = useRunUnits(doc)
  const spindleOn = useRun((s) => s.status.spindle > 0)
  const laserMode = useRun((s) => isConnected(s.status) && s.status.laserMode === true)
  const hasLaser = useLaserMachine().present
  const simShown = useRun((s) => isSimulating(s.status) && s.status.simulation !== undefined)
  // DF1674 RS4: in the active run gCode, and what this program needs; the saved layout stays
  const running = useRunPanels().tabs === 'run'
  const seed = useSettings((s) => s.settings.inspectorTabs[RUN_TOOLS_KEY])
  // the first simulation with a stock in this window shows its tab (Simulate is the user's action)
  useEffect(() => {
    if (simShown) store.getState().revealSimulationTab()
  }, [simShown, store])

  const content: Record<RunDockTab, React.ReactNode> = {
    simulation: (
      <div className={styles['dockTab']}>
        <SimulationPanel />
      </div>
    ),
    probing: <ProbingPanel doc={doc} />,
    calibration: <CalibrationPanel doc={doc} />,
    spindle: <SpindlePanel doc={doc} />,
    laser: <LaserPanel />,
    quickCuts: <QuickCutsTab />,
    gcode: <GcodePanel />,
    console: <ConsolePanel units={units} />,
    machineSettings: <MachineSettingsTab doc={doc} />,
  }
  const label: Record<RunDockTab, string> = {
    simulation: simulationMessages.tab,
    probing: m.probing,
    calibration: m.calibrationTab,
    spindle: m.spindleTab,
    laser: runMessages.laserTab.tab,
    quickCuts: m.quickCutsTab,
    gcode: runMessages.gcode.title,
    console: consoleMessages.title,
    machineSettings: runMessages.machineSettings.title,
  }
  const tabs: DockTab[] = RUN_DOCK_TABS.map((spec) => ({
    ...spec,
    label: label[spec.id],
    // DF227 SM1: the panels' confirmations carry "Simulated" while simulating
    content: <SimDialogTag>{content[spec.id]}</SimDialogTag>,
    ...(spec.id === 'gcode' ? { summary: GcodeSummary } : {}),
    // DF215: the spindle's "on" dot, on the tab in every dock state
    ...(spec.id === 'spindle' && spindleOn ? { active: m.spindleOn } : {}),
    // DF1230: laser mode's dot, as the status bar's LASER
    ...(spec.id === 'laser' && laserMode ? { active: runMessages.laserTab.active } : {}),
    ...(spec.id === 'laser' && !hasLaser ? { hidden: true } : {}),
    ...(spec.id === 'simulation' && !simShown ? { hidden: true } : {}),
    ...(running && !(spec.id === 'laser' ? laserMode : ALWAYS.has(spec.id)) ? { away: true } : {}),
  }))
  return (
    // DF228 RL6: another plan or setup closes the open (i) views in the dock's tabs
    <RunInfoScope>
      <ViewportDock mode="run" tabs={tabs} reveal={reveal} insetRight={insetRight} seed={seed} />
    </RunInfoScope>
  )
}

// Run mode's dock under the 3D view (hardening DF228 RL1): the tab registry the shell's
// `ViewportDock` shows. RL1 registers gCode alone (marked not to be a default tab: the user asked
// for gCode "not default", so once RL2 adds Probing, Calibration, Spindle and Quick cuts, a new
// layout opens on Probing); its strip summary is the run's place while the tab is hidden, and the
// run store's `dockReveal` shows it on a user's action only (an operation row's click, Start at,
// a loaded file, a stop's resume, the recovery start).
// Doc: docs/modes/run-layout.md#32-what-goes-into-the-dock, #38-auto-reveal-and-run-time-behaviour
import { runMessages } from '../../messages/run'
import type { DockTabSpec } from '../../shell/dock-layout'
import { ViewportDock, type DockTab } from '../../shell/ViewportDock'
import { GcodePanel, GcodeSummary } from './GcodePanel'
import { useRun } from './run-store'

/**
 * The dock's tabs in their default order (`RUN_TOOL_TABS` of the navigator joins it in RL2,
 * Machine settings in RL8); each with its least pane width (rem, RL6 folds panes below it).
 */
export const RUN_DOCK_TABS = [
  { id: 'gcode', minWidthRem: 28, notDefault: true },
] as const satisfies readonly DockTabSpec[]

export function RunDock({ insetRight = 0 }: { insetRight?: number }): React.JSX.Element {
  const reveal = useRun((s) => s.dockReveal)
  const tabs: DockTab[] = RUN_DOCK_TABS.map((spec) => ({
    ...spec,
    label: runMessages.gcode.title,
    content: <GcodePanel />,
    summary: GcodeSummary,
  }))
  return <ViewportDock mode="run" tabs={tabs} reveal={reveal} insetRight={insetRight} />
}

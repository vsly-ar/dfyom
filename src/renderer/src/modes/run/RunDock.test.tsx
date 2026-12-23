// @module-tag heavy
// Hardening DF228 RL1: Run's dock with the gCode tab against the fake bridge: the tab's program
// while a run streams, the strip's summary while the tab is hidden (the count and the executing
// line's phrase, a polite status), the run never expanding the dock by itself, and the reveal
// paths (an operation row's line, a loaded file) expanding a collapsed dock. axe in each state.
// RL2: the tool tabs (Probing the default, gCode never), each tab's reason chip with its controls'
// descriptions, the spindle's dot on the collapsed strip, the Simulation tab shown only while
// simulating and selected the first time, the selected tab remembered, DF215's tab as the seed.
// RL8: Machine settings, the last tab, in the size classes' defaults.
// Doc: docs/modes/run-layout.md#38-auto-reveal-and-run-time-behaviour, #implementation-rl2
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { roleCode } from '../../../../core/post/program'
import { closedStatus, type RunProgram, type RunStatus } from '../../../../core/run/service'
import type { SimulationSummary } from '../../../../core/run/sim/stock-simulation'
import { DEFAULT_SETTINGS, type AppSettings } from '../../../../shared/settings'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { defaultLayout, type DockSizeClass } from '../../shell/dock-layout'
import { RUN_DOCK_TABS, RunDock } from './RunDock'
import { runStoreOf } from './run-store'

function program(): RunProgram {
  const lineRoles = new Uint8Array(537).fill(roleCode('cut'))
  return {
    jobId: 'run-1',
    lines: Array.from({ length: 537 }, (_, i) => `G1 X${i}`),
    sections: [
      { fromLine: 1, label: 'Start' },
      { fromLine: 10, label: 'Pocket 1 · tool 1: Flat 6' },
    ],
    operations: [],
    lineRoles,
  }
}

function streaming(executing: number): RunStatus {
  return {
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 1 },
    state: 'Run',
    homed: true,
    job: {
      jobId: 'run-1',
      phase: 'streaming',
      line: executing + 2,
      executing,
      startedAt: '2026-12-05T10:00:00Z',
      elapsedSeconds: 20,
    },
  } as RunStatus
}

function idle(over: Partial<RunStatus> = {}): RunStatus {
  return {
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 1 },
    state: 'Idle',
    homed: true,
    ...over,
  } as RunStatus
}

const SUMMARY: SimulationSummary = {
  cell: 0.25,
  removedVolume: 0,
  tool: 1,
  findings: [],
  revision: 1,
}

function renderRunDock(initial: AppSettings = DEFAULT_SETTINGS) {
  const bridge = createFakeBridge(initial)
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <main aria-label="Viewport">
        <RunDock />
      </main>
    </ShellProvider>,
  )
  const emit = (s: RunStatus) => act(() => bridge.emitRunStatus(s))
  const selected = () => screen.getByRole('tab', { selected: true })
  const lastLayout = () =>
    (bridge.settingsPatches.at(-1) as Pick<AppSettings, 'dockLayouts'> | undefined)?.dockLayouts[
      'run.narrow'
    ]
  return { ...r, bridge, emit, selected, lastLayout, store: runStoreOf(bridge) }
}

describe("Run's dock (DF228 RL1)", () => {
  it('registers the tool tabs, Simulation, gCode and (RL8) Machine settings last; Simulation and gCode are never a default', () => {
    expect(RUN_DOCK_TABS.map((t) => [t.id, 'notDefault' in t ? t.notDefault : false])).toEqual([
      ['simulation', true],
      ['probing', false],
      ['calibration', false],
      ['spindle', false],
      ['laser', true],
      ['quickCuts', false],
      ['gcode', true],
      ['console', true],
      ['machineSettings', false],
    ])
    // RL8: the wide first pane and the extra-wide third, never their selection
    const panes = (cls: DockSizeClass) =>
      defaultLayout(RUN_DOCK_TABS, cls).panes.map((p) => [p.tabs.at(-1), p.selected])
    expect(panes('narrow')).toEqual([['machineSettings', 'probing']])
    expect(panes('wide')).toEqual([
      ['machineSettings', 'probing'],
      ['console', 'spindle'],
    ])
    expect(panes('xwide')).toEqual([
      ['calibration', 'probing'],
      ['laser', 'spindle'],
      ['machineSettings', 'quickCuts'],
    ])
  })

  it('RL8: Machine settings is the last tab; without a library machine it reads "No machine"', async () => {
    const t = renderRunDock()
    const tabs = within(screen.getByRole('tablist', { name: 'Dock tabs' })).getAllByRole('tab')
    expect(tabs.at(-1)).toHaveTextContent('Machine settings')
    await t.user.click(tabs.at(-1)!)
    const panel = screen.getByRole('tabpanel', { name: 'Machine settings' })
    expect(within(panel).getByText('No machine')).toBeVisible()
    expect(
      within(panel).getByRole('button', { name: 'About No machine' }),
    ).toHaveAccessibleDescription('Choose a machine to see its settings.')
    expect(t.lastLayout()?.panes[0]?.selected).toBe('machineSettings')
    await expectNoAxeViolations()
  })

  it('RL2: opens on Probing; each tab says why its controls wait (a chip, its (i), the descriptions)', async () => {
    const t = renderRunDock()
    const list = screen.getByRole('tablist', { name: 'Dock tabs' })
    expect(
      within(list)
        .getAllByRole('tab')
        .map((x) => x.textContent),
    ).toEqual([
      'Probing',
      'Calibration',
      'Spindle',
      'Quick cuts',
      'gCode',
      'Console',
      'Machine settings',
    ])
    expect(t.selected()).toHaveTextContent('Probing')
    const probing = screen.getByRole('tabpanel', { name: 'Probing' })
    expect(within(probing).getByText('Not connected')).toBeVisible()
    expect(
      within(probing).getByRole('button', { name: 'About Status' }),
    ).toHaveAccessibleDescription('Connect to a machine first.')
    const setXy = within(probing).getByRole('button', { name: 'Set X/Y zero…' })
    expect(setXy).toBeDisabled()
    expect(setXy).toHaveAccessibleDescription('Connect to a machine first.')
    await expectNoAxeViolations()
    await t.user.click(screen.getByRole('tab', { name: 'Calibration' }))
    const cal = screen.getByRole('tabpanel', { name: 'Calibration' })
    expect(within(cal).getByRole('button', { name: 'Work area…' })).toHaveAccessibleDescription(
      'Connect to a machine first.',
    )
    // connected and idle: Ready, nothing to explain
    t.emit(idle())
    expect(within(cal).getByText('Ready')).toBeVisible()
    expect(within(cal).queryByRole('button', { name: 'About Status' })).toBeNull()
    expect(within(cal).getByRole('button', { name: 'Work area…' })).toBeEnabled()
    // the chosen tab is remembered for the mode and size class
    expect(t.lastLayout()?.panes[0]?.selected).toBe('calibration')
    await expectNoAxeViolations()
  })

  it("RL2: the Spindle tab's dot shows on the collapsed strip; a run's reason in its chip", async () => {
    const t = renderRunDock()
    t.emit(idle({ spindle: 12000 } as Partial<RunStatus>))
    await t.user.click(screen.getByRole('button', { name: 'Dock' }))
    expect(screen.getByRole('tab', { name: 'Spindle, on' })).toBeVisible()
    await t.user.click(screen.getByRole('tab', { name: 'Spindle, on' }))
    const panel = screen.getByRole('tabpanel', { name: 'Spindle, on' })
    expect(within(panel).getByText('Ready')).toBeVisible()
    t.emit({ ...streaming(27), spindle: 12000 } as RunStatus)
    expect(within(panel).getByText('Run in progress')).toBeVisible()
    expect(within(panel).getByRole('button', { name: 'Stop spindle' })).toHaveAccessibleDescription(
      /The run controls the spindle/,
    )
    await expectNoAxeViolations()
  })

  it("RL2: DF215's remembered tab seeds the first layout", () => {
    const t = renderRunDock({ ...DEFAULT_SETTINGS, inspectorTabs: { 'run.tools': 'spindle' } })
    expect(t.selected()).toHaveTextContent('Spindle')
  })

  it('RL2: Simulation shows only while simulating with a stock, selected the first time only', async () => {
    const t = renderRunDock()
    t.emit(idle())
    expect(screen.queryByRole('tab', { name: 'Simulation' })).toBeNull()
    await t.user.click(screen.getByRole('button', { name: 'Dock' }))
    // the first simulation with a stock: its tab leads the strip, selected, the dock expanded
    t.emit(idle({ simulation: SUMMARY } as Partial<RunStatus>))
    expect(screen.getAllByRole('tab')[0]).toHaveTextContent('Simulation')
    expect(t.selected()).toHaveTextContent('Simulation')
    expect(screen.getByRole('tabpanel', { name: 'Simulation' })).toBeVisible()
    await expectNoAxeViolations()
    // the user picks another tab; the simulation ends and starts again: the tab stays the user's
    await t.user.click(screen.getByRole('tab', { name: 'Spindle' }))
    t.emit(closedStatus())
    expect(screen.queryByRole('tab', { name: 'Simulation' })).toBeNull()
    t.emit(idle({ simulation: SUMMARY } as Partial<RunStatus>))
    expect(screen.getByRole('tab', { name: 'Simulation' })).toBeVisible()
    expect(t.selected()).toHaveTextContent('Spindle')
    // left on Simulation, its pane shows Probing without it and Simulation again with it
    await t.user.click(screen.getByRole('tab', { name: 'Simulation' }))
    t.emit(closedStatus())
    expect(t.selected()).toHaveTextContent('Probing')
    t.emit(idle({ simulation: SUMMARY } as Partial<RunStatus>))
    expect(t.selected()).toHaveTextContent('Simulation')
  })

  it('shows the run in the gCode tab; collapsed, the strip carries its place and the run never expands it', async () => {
    const t = renderRunDock()
    t.bridge.setRunProgram(program())
    t.emit(streaming(27))
    // RL2: gCode is never the default tab; the run does not select it either
    expect(screen.getByRole('tabpanel', { name: 'Probing' })).toBeVisible()
    await t.user.click(screen.getByRole('tab', { name: 'gCode' }))
    const panel = screen.getByRole('tabpanel', { name: 'gCode' })
    expect(await within(panel).findByText('Line 27 / 537')).toBeInTheDocument()
    await t.user.click(screen.getByRole('button', { name: 'Dock' }))
    const status = screen.getByRole('status', { name: 'gCode place' })
    expect(within(status).getByRole('button')).toHaveTextContent(
      'Line 27 / 537 · Cutting Pocket 1 · tool 1: Flat 6',
    )
    await expectNoAxeViolations()
    // the run goes on: the summary follows it, the dock stays collapsed
    t.emit(streaming(300))
    await waitFor(() => expect(within(status).getByRole('button')).toHaveTextContent(/^Line 300 /))
    expect(screen.queryByRole('tabpanel')).toBeNull()
    // its click shows the tab
    await t.user.click(within(status).getByRole('button'))
    expect(screen.getByRole('tabpanel', { name: 'gCode' })).toBeVisible()
    expect(screen.queryByRole('status', { name: 'gCode place' })).toBeNull()
  })

  it("an operation row's line and a loaded file reveal the tab on a collapsed dock", async () => {
    const t = renderRunDock()
    t.bridge.setRunProgram(program())
    t.emit(streaming(27))
    await t.user.click(screen.getByRole('button', { name: 'Dock' }))
    expect(screen.queryByRole('tabpanel')).toBeNull()
    act(() => t.store.getState().revealLine(12))
    expect(screen.getByRole('tabpanel', { name: 'gCode' })).toBeVisible()
    await t.user.click(screen.getByRole('button', { name: 'Dock' }))
    t.bridge.setRunFile('/cam/a.nc', 'G21\nG0 X1\n')
    await act(() => t.store.getState().loadFile('/cam/a.nc'))
    expect(screen.getByRole('tabpanel', { name: 'gCode' })).toBeVisible()
    await expectNoAxeViolations()
  })
})

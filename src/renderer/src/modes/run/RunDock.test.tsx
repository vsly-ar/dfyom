// Hardening DF228 RL1: Run's dock with the gCode tab against the fake bridge: the tab's program
// while a run streams, the strip's summary while the tab is hidden (the count and the executing
// line's phrase, a polite status), the run never expanding the dock by itself, and the reveal
// paths (an operation row's line, a loaded file) expanding a collapsed dock. axe in each state.
// Doc: docs/modes/run-layout.md#38-auto-reveal-and-run-time-behaviour
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { roleCode } from '../../../../core/post/program'
import { closedStatus, type RunProgram, type RunStatus } from '../../../../core/run/service'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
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

function renderRunDock() {
  const bridge = createFakeBridge()
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <main aria-label="Viewport">
        <RunDock />
      </main>
    </ShellProvider>,
  )
  const emit = (s: RunStatus) => act(() => bridge.emitRunStatus(s))
  return { ...r, bridge, emit, store: runStoreOf(bridge) }
}

describe("Run's dock (DF228 RL1)", () => {
  it('registers gCode, never a default tab once others join', () => {
    expect(RUN_DOCK_TABS.map((t) => [t.id, t.notDefault])).toEqual([['gcode', true]])
  })

  it('shows the run in the gCode tab; collapsed, the strip carries its place and the run never expands it', async () => {
    const t = renderRunDock()
    t.bridge.setRunProgram(program())
    t.emit(streaming(27))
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

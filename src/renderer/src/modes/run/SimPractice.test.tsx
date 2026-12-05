// Hardening DF227 SM8: the Simulation tab's Practice section against the fake bridge: the
// Practice errors switch (remembered as `simPractice`), Lay stock at work zero (offered with a
// known work zero), the start state (shown while laid as cut so far), none of them during a run;
// axe. Spec: docs/modes/run-simulation.md#implementation-sm8
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ColumnMap } from '../../../../core/run/sim/column-map'
import { takeTiles, type SimTilesHeader } from '../../../../core/run/sim/tiles'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { useSimStockStore } from './sim-stock-store'
import { SimulationPanel } from './SimulationPanel'

const STOCK = { length: 100, width: 60, thickness: 12 }

const status = (over: Partial<RunStatus> = {}): RunStatus =>
  ({
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 10 },
    state: 'Idle',
    homed: true,
    simulation: { cell: 0.25, removedVolume: 0, tool: 1, findings: [], revision: 1 },
    ...over,
  }) as RunStatus

function tiles(id: number, over: Partial<SimTilesHeader> = {}) {
  const map = new ColumnMap(STOCK, 0.25)
  const header: SimTilesHeader = {
    id,
    nu: map.nu,
    nv: map.nv,
    cell: 0.25,
    preset: 'balanced',
    stock: STOCK,
    pose: [1, 0, 0, -300, 0, 1, 0, -200, 0, 0, 1, -52],
    fromBelow: false,
    ...over,
  }
  return takeTiles(map, header, true, 1e9)!
}

function SimStockUser(): null {
  useSimStockStore()
  return null
}

function renderPanel() {
  const bridge = createFakeBridge()
  bridge.handle('run.simulation.stock', () => ({ ok: true, value: {}, revision: 0 }))
  const r = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <SimStockUser />
      <SimulationPanel />
    </ShellProvider>,
  )
  const emit = (s: RunStatus) => act(() => bridge.emitRunStatus(s))
  const calls = () =>
    bridge.calls.filter((c) => c.name === 'run.simulation.stock').map((c) => c.args)
  return { ...r, bridge, emit, calls }
}

describe('Run: the Simulation tab, Practice (DF227 SM8)', () => {
  it('Practice errors: a switch, remembered for the next simulation; axe', async () => {
    const t = renderPanel()
    t.emit(status())
    act(() => t.bridge.emitSimTiles(tiles(1)))
    const practice = await screen.findByRole('region', { name: 'Practice' })
    expect(
      within(practice).getByRole('button', { name: 'About practice' }),
    ).toHaveAccessibleDescription(/Practice errors: the stock lies a few millimetres off/)
    // a plan without already-cut operations: no start choice
    expect(within(practice).queryByRole('radiogroup', { name: 'Start' })).toBeNull()
    const sw = within(practice).getByRole('switch', { name: 'Practice errors' })
    expect(sw).not.toBeChecked()
    fireEvent.click(sw)
    await waitFor(() => expect(t.calls()).toEqual([{ practice: true }]))
    await waitFor(() => expect(t.bridge.settingsPatches).toEqual([{ simPractice: true }]))
    // the host lays it again under a new id, saying so
    act(() => t.bridge.emitSimTiles(tiles(2, { practice: true })))
    await waitFor(() =>
      expect(within(practice).getByRole('switch', { name: 'Practice errors' })).toBeChecked(),
    )
    await expectNoAxeViolations(t.container)
  })

  it('Lay stock at work zero: offered with a known work zero; not during a run', async () => {
    const t = renderPanel()
    t.emit(status())
    act(() => t.bridge.emitSimTiles(tiles(1)))
    await screen.findByRole('region', { name: 'Practice' })
    expect(screen.queryByRole('button', { name: 'Lay stock at work zero' })).toBeNull()
    act(() => t.bridge.emitSimTiles(tiles(2, { workZero: [-300, -200, -40] })))
    const lay = await screen.findByRole('button', { name: 'Lay stock at work zero' })
    expect(lay).toHaveAccessibleDescription(/setup’s work zero lies at the current X\/Y work zero/)
    fireEvent.click(lay)
    await waitFor(() => expect(t.calls()).toEqual([{ layAtZero: true }]))
    t.emit(status({ job: { jobId: 'j', phase: 'streaming' } } as Partial<RunStatus>))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Lay stock at work zero' })).toBeDisabled(),
    )
    expect(screen.getByRole('switch', { name: 'Practice errors' })).toBeDisabled()
  })

  it('the start state: shown while laid as cut so far; Raw goes back', async () => {
    const t = renderPanel()
    t.emit(status())
    act(() => t.bridge.emitSimTiles(tiles(1, { asCut: true })))
    const start = await screen.findByRole('radiogroup', { name: 'Start' })
    expect(within(start).getByRole('radio', { name: 'As cut so far' })).toBeChecked()
    fireEvent.click(within(start).getByRole('radio', { name: 'Raw' }))
    await waitFor(() => expect(t.calls()).toEqual([{ start: 'raw' }]))
  })
})

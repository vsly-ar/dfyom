// Hardening DF227 SM4: the Simulation tab against the fake bridge: the read-outs, Reset stock,
// the quality preset (confirmed once material was removed), the findings (a row chooses its
// marker and scrolls the gCode panel to its line), the snapshot a window asks for, the tile
// pushes applied to the window's copy, the tab only while simulating, the announcer; axe.
// Spec: docs/modes/run-simulation.md#implementation-sm4
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ColumnMap } from '../../../../core/run/sim/column-map'
import { takeTiles, type SimTilesHeader } from '../../../../core/run/sim/tiles'
import type { SimulationSummary } from '../../../../core/run/sim/stock-simulation'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runStoreOf } from './run-store'
import { useSimStockStore } from './sim-stock-store'
import { formatVolume, presetCost, SimFindingsAnnouncer, SimulationPanel } from './SimulationPanel'
import { Readiness } from './RunInspector'

const STOCK = { length: 100, width: 60, thickness: 12 }

const SUMMARY: SimulationSummary = {
  cell: 0.25,
  removedVolume: 12_345,
  tool: 1,
  findings: [
    { kind: 'rapidInMaterial', motion: 'rapid', line: 8, at: [20, 30, -1], tool: 1, depth: 1 },
    { kind: 'spindleOff', motion: 'jog', at: [5, 5, -0.5], tool: 1, depth: 0.5 },
  ],
  revision: 7,
}

function simulating(simulation: SimulationSummary | undefined = SUMMARY): RunStatus {
  return {
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 10 },
    state: 'Idle',
    homed: true,
    ...(simulation === undefined ? {} : { simulation }),
  } as RunStatus
}

function tiles(
  id = 1,
  preset: SimTilesHeader['preset'] = 'balanced',
  workZero?: [number, number, number],
) {
  const map = new ColumnMap(STOCK, 0.25)
  const header: SimTilesHeader = {
    id,
    nu: map.nu,
    nv: map.nv,
    cell: 0.25,
    preset,
    stock: STOCK,
    pose: [1, 0, 0, -300, 0, 1, 0, -200, 0, 0, 1, -52],
    fromBelow: false,
    ...(workZero === undefined ? {} : { workZero, zeroOn: 'stockCorner' as const }),
  }
  return takeTiles(map, header, true, 1e9)!
}

/** Mounts the sim store as the run scene does (it follows main while used). */
function SimStockUser(): null {
  useSimStockStore()
  return null
}

function renderPanel() {
  const bridge = createFakeBridge()
  bridge.handle('run.simulation.stock', () => ({ ok: true, value: {}, revision: 0 }))
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <SimStockUser />
      <SimulationPanel />
      <SimFindingsAnnouncer />
    </ShellProvider>,
  )
  const emit = (s: RunStatus) => act(() => bridge.emitRunStatus(s))
  return { ...r, bridge, emit, run: runStoreOf(bridge) }
}

const stockCalls = (bridge: ReturnType<typeof createFakeBridge>) =>
  bridge.calls.filter((c) => c.name === 'run.simulation.stock').map((c) => c.args)

describe('Run: the Simulation tab (DF227 SM4)', () => {
  it('shows the stock read-outs, the quality with cell and memory, and the findings; axe', async () => {
    const t = renderPanel()
    expect(screen.queryByRole('region', { name: 'Stock' })).toBeNull()
    t.emit(simulating())
    // a simulation with a stock and no copy: one snapshot asked for
    await waitFor(() => expect(t.bridge.simSnapshots.count).toBe(1))
    act(() => t.bridge.emitSimTiles(tiles()))
    const stock = await screen.findByRole('region', { name: 'Stock' })
    expect(within(stock).getByText('12.3 cm³')).toBeInTheDocument()
    expect(within(stock).getByText('0.25 mm')).toBeInTheDocument()
    expect(within(stock).getByText('T1')).toBeInTheDocument()
    // the (i): a button named for what it explains, its text as the description
    const info = within(stock).getByRole('button', { name: 'About the simulated stock' })
    expect(info).toHaveAccessibleDescription(/Not simulated: cutting forces/)
    const quality = screen.getByRole('region', { name: 'Quality' })
    expect(within(quality).getByRole('combobox', { name: 'Quality' })).toHaveTextContent('Balanced')
    // 100 × 60 mm at 0.25 mm: 400 × 240 cells, 20 B each
    expect(quality).toHaveTextContent('0.25 mm · 1.9 MB')
    const list = screen.getByRole('list', { name: 'Findings' })
    const rows = within(list).getAllByRole('button')
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
      'Rapid in material, Line 8, 1 mm',
      'Spindle off in material, Jog, 0.5 mm',
    ])
    await expectNoAxeViolations(t.container)
  })

  it('Reset stock and a preset change go to the host; a change after a cut is confirmed', async () => {
    const t = renderPanel()
    // the host answers late on purpose: the quality stays disabled until it has, so a step waits
    // for it enabled, not for the call alone (hardening DF433: "Fine" not found under load)
    t.bridge.handle(
      'run.simulation.stock',
      () => new Promise((r) => setTimeout(() => r({ ok: true, value: {}, revision: 0 }), 100)),
    )
    const openQuality = async () => {
      const quality = screen.getByRole('combobox', { name: 'Quality' })
      await waitFor(() => expect(quality).toBeEnabled())
      fireEvent.click(quality)
    }
    t.emit(simulating({ ...SUMMARY, removedVolume: 0, findings: [] }))
    act(() => t.bridge.emitSimTiles(tiles()))
    fireEvent.click(await screen.findByRole('button', { name: 'Reset stock' }))
    await waitFor(() => expect(stockCalls(t.bridge)).toEqual([{ reset: true }]))
    expect(screen.getByRole('button', { name: 'Reset stock' })).toHaveAccessibleDescription(
      /Raw stock again/,
    )
    // nothing removed yet: Fine at once
    await openQuality()
    fireEvent.click(await screen.findByRole('option', { name: /Fine/ }))
    await waitFor(() => expect(stockCalls(t.bridge)).toEqual([{ reset: true }, { preset: 'fine' }]))
    // after a cut: asked first; Cancel keeps it
    t.emit(simulating())
    await openQuality()
    fireEvent.click(await screen.findByRole('option', { name: /Fast/ }))
    const ask = await screen.findByRole('alertdialog', { name: 'Change the simulation quality?' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    expect(stockCalls(t.bridge)).toHaveLength(2)
    await openQuality()
    fireEvent.click(await screen.findByRole('option', { name: /Fast/ }))
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Change quality',
      }),
    )
    await waitFor(() => expect(stockCalls(t.bridge).at(-1)).toEqual({ preset: 'fast' }))
    // SM4b: each change is remembered for the next simulation (app setting simQuality)
    await waitFor(() =>
      expect(t.bridge.settingsPatches).toEqual([{ simQuality: 'fine' }, { simQuality: 'fast' }]),
    )
  })

  it('SM4b: Zero at stock corner sets G54 X, Y and Z on the laid stock through run.workZero.set', async () => {
    const t = renderPanel()
    t.bridge.handle('run.workZero.set', () => ({
      ok: true,
      value: { workZero: [-280, -190, -40] },
      revision: 0,
    }))
    t.emit({ ...simulating(), mpos: [-100, -50, -10], workZero: [0, 0, 0] } as RunStatus)
    // no work zero known for the laid stock: not offered
    act(() => t.bridge.emitSimTiles(tiles()))
    await screen.findByRole('button', { name: 'Reset stock' })
    expect(screen.queryByRole('button', { name: 'Zero at stock corner' })).toBeNull()
    act(() => t.bridge.emitSimTiles(tiles(2, 'balanced', [-280, -190, -40])))
    const zero = await screen.findByRole('button', { name: 'Zero at stock corner' })
    expect(zero).toHaveAccessibleDescription(/where the setup puts it/)
    fireEvent.click(zero)
    await waitFor(() =>
      expect(
        t.bridge.calls.filter((c) => c.name === 'run.workZero.set').map((c) => c.args),
      ).toEqual([{ axes: ['x', 'y', 'z'], values: [180, 140, 30] }]),
    )
    // not while the machine moves (the work-zero gate), with the reason as its description
    t.emit({ ...simulating(), state: 'Jog', mpos: [-100, -50, -10] } as RunStatus)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Zero at stock corner' })).toBeDisabled(),
    )
    // a real machine never offers it
    t.emit({
      ...simulating(),
      connection: { state: 'open', target: 'serial', timeScale: 1 },
    } as RunStatus)
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Zero at stock corner' })).toBeNull(),
    )
  })

  it('a finding row chooses its marker and reveals its line', async () => {
    const t = renderPanel()
    t.emit(simulating())
    act(() => t.bridge.emitSimTiles(tiles()))
    const rows = within(await screen.findByRole('list', { name: 'Findings' })).getAllByRole(
      'button',
    )
    fireEvent.click(rows[0]!)
    expect(rows[0]).toHaveAttribute('aria-pressed', 'true')
    expect(t.run.getState().gcodeReveal?.line).toBe(8)
    expect(t.run.getState().dockReveal?.tab).toBe('gcode')
    // a jog has no line: chosen, the gCode panel stays where it was
    const seq = t.run.getState().gcodeReveal?.seq
    fireEvent.click(rows[1]!)
    expect(rows[1]).toHaveAttribute('aria-pressed', 'true')
    expect(rows[0]).toHaveAttribute('aria-pressed', 'false')
    expect(t.run.getState().gcodeReveal?.seq).toBe(seq)
  })

  it('findings are announced politely; the panel and the copy go when the simulation ends', async () => {
    const t = renderPanel()
    t.emit(simulating({ ...SUMMARY, findings: [] }))
    act(() => t.bridge.emitSimTiles(tiles()))
    t.emit(simulating())
    await waitFor(() => expect(screen.getByText('2 simulation findings')).toBeInTheDocument(), {
      timeout: 2000,
    })
    expect(screen.getByText('2 simulation findings')).toHaveAttribute('aria-live', 'polite')
    t.emit({ ...closedStatus() })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Stock' })).toBeNull())
  })

  it('cell, memory and volume helpers', () => {
    expect(presetCost({ length: 800, width: 400, thickness: 18 }, 'balanced').cell).toBeGreaterThan(
      0.5,
    )
    expect(presetCost(STOCK, 'fast')).toEqual({ cell: 0.5, mb: (200 * 120 * 20) / 1e6 })
    expect(formatVolume(16_387.064, 'inch')).toBe('1.00 in³')
  })
})

describe('Run: the Work zero chip in a simulation (DF584)', () => {
  it('warns when G54 is off the laid stock, with Zero at stock corner beside it', async () => {
    const bridge = createFakeBridge()
    bridge.handle('run.simulation.stock', () => ({ ok: true, value: {}, revision: 0 }))
    bridge.handle('run.workZero.set', () => ({ ok: true, value: {}, revision: 0 }))
    const shell = createShell(bridge)
    const r = renderUi(
      <ShellProvider shell={shell}>
        <SimStockUser />
        <Readiness connected homed workZero />
      </ShellProvider>,
    )
    const emit = (workZero: [number, number, number]) =>
      act(() =>
        bridge.emitRunStatus({ ...simulating(), mpos: [-1, -1, -1], workZero } as RunStatus),
      )
    const chips = () => screen.getByRole('list', { name: 'Ready to run' })
    // the stock laid at x −300…−200, y −200…−140, z −52…−40; G54 at the home corner (L16)
    emit([-1, -1, -1])
    act(() => bridge.emitSimTiles(tiles(1, 'balanced', [-300, -200, -40])))
    const zero = await within(chips()).findByRole('button', { name: 'Zero at stock corner' })
    expect(within(chips()).getByText('Work zero').closest('[data-tone]')).toHaveAttribute(
      'data-tone',
      'warning',
    )
    expect(chips()).toHaveTextContent('Work zero: off the simulated stock')
    fireEvent.click(zero)
    await waitFor(() =>
      expect(bridge.calls.filter((c) => c.name === 'run.workZero.set').map((c) => c.args)).toEqual([
        { axes: ['x', 'y', 'z'], values: [299, 199, 39] },
      ]),
    )
    // on the stock (not only at its corner): ticked, no action
    emit([-250, -170, -40])
    await waitFor(() =>
      expect(within(chips()).queryByRole('button', { name: 'Zero at stock corner' })).toBeNull(),
    )
    expect(chips()).toHaveTextContent('Work zero: done')
    await expectNoAxeViolations(r.container)
  })
})

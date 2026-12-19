// Hardening DF227 SM6: the setup-change dialog's simulation note against the fake bridge: the
// stock laid for the setup when the dialog opens, Zero at stock corner on the laid setup's work
// zero, a side setup's "How did you turn the stock?" and its choices, a tilted setup laid on its
// fixture (STQ10), nothing on a real connection; axe. DF915: the action and its chip name what the
// setup's zero is on (a part corner, "as planned"), never the stock corner they do not set.
// Spec: docs/modes/run-simulation.md#implementation-sm6
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ColumnMap } from '../../../../core/run/sim/column-map'
import { takeTiles, type SimTilesHeader, type SimZeroOn } from '../../../../core/run/sim/tiles'
import type { Direction } from '../../../../core/geometry/face'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { useSimStockStore } from './sim-stock-store'
import { SimSetupNote } from './SimSetupNote'

const STOCK = { length: 100, width: 60, thickness: 12 }
const WORK_ZERO: [number, number, number] = [-300, -200, -40]

function status(
  target: 'virtual' | 'serial' = 'virtual',
  workZero: readonly [number, number, number] = [0, 0, 0],
): RunStatus {
  return {
    ...closedStatus(),
    connection: { state: 'open', target, timeScale: 10 },
    state: 'Idle',
    homed: true,
    mpos: [-250, -170, -20],
    workZero,
    ...(target === 'virtual'
      ? { simulation: { cell: 0.5, removedVolume: 10, findings: [], revision: 3 } }
      : {}),
  } as RunStatus
}

function tiles(id: number, fromBelow: boolean, zeroOn?: SimZeroOn | 'unknown') {
  const map = new ColumnMap(STOCK, 0.5)
  const header: SimTilesHeader = {
    id,
    nu: map.nu,
    nv: map.nv,
    cell: 0.5,
    preset: 'balanced',
    stock: STOCK,
    pose: [1, 0, 0, -300, 0, -1, 0, -140, 0, 0, -1, -40],
    fromBelow,
    workZero: WORK_ZERO,
    ...(zeroOn === 'unknown' ? {} : { zeroOn: zeroOn ?? 'stockCorner' }),
  }
  return takeTiles(map, header, true, 1e9)!
}

function SimStockUser(): null {
  useSimStockStore()
  return null
}

function renderNote(
  direction: Direction = '-z',
  target: 'virtual' | 'serial' = 'virtual',
  tilted = false,
  opts: { zeroedHere?: boolean; workZero?: readonly [number, number, number] } = {},
) {
  const bridge = createFakeBridge()
  bridge.handle('run.simulation.stock', () => ({ ok: true, value: {}, revision: 0 }))
  bridge.handle('run.workZero.set', () => ({ ok: true, value: {}, revision: 0 }))
  const r = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <SimStockUser />
      <SimSetupNote
        open
        planId="p1"
        setupId="s2"
        direction={direction}
        tilted={tilted}
        {...(opts.zeroedHere === undefined ? {} : { zeroedHere: opts.zeroedHere })}
      />
    </ShellProvider>,
  )
  act(() => bridge.emitRunStatus(status(target, opts.workZero)))
  return { ...r, bridge }
}

const calls = (bridge: ReturnType<typeof createFakeBridge>, name: string) =>
  bridge.calls.filter((c) => c.name === name).map((c) => c.args)

describe('Run: the setup change in a simulation (DF227 SM6)', () => {
  it('lays the stock for the setup and zeroes at its corner; axe', async () => {
    const t = renderNote()
    await waitFor(() =>
      expect(calls(t.bridge, 'run.simulation.stock')).toEqual([
        { lay: { planId: 'p1', setupId: 's2' } },
      ]),
    )
    act(() => t.bridge.emitSimTiles(tiles(2, true)))
    const note = await screen.findByRole('region', { name: 'Simulation' })
    expect(note).toHaveTextContent('turned and laid as this setup says')
    fireEvent.click(await screen.findByRole('button', { name: 'Zero at stock corner' }))
    await waitFor(() =>
      expect(calls(t.bridge, 'run.workZero.set')).toEqual([
        { axes: ['x', 'y', 'z'], values: [50, 30, 20] },
      ]),
    )
    await expectNoAxeViolations(t.container)
  })

  it("DF633: G54 on the corner from the last setup is not this setup's zero until set here", async () => {
    // UX audit 2026-12-12 H4: "The work zero is on the stock corner" beside a disabled button
    // while the setup change's card said the zero was not set
    const t = renderNote('-z', 'virtual', false, { zeroedHere: false, workZero: WORK_ZERO })
    act(() => t.bridge.emitSimTiles(tiles(2, true)))
    const button = await screen.findByRole('button', { name: 'Zero at stock corner' })
    expect(button).toBeEnabled()
    expect(screen.queryByText('Zero on the stock corner')).toBeNull()
    // the laid note is the title's (i), not a sentence on screen
    expect(screen.getByRole('button', { name: 'About Simulation' })).toHaveAccessibleDescription(
      /turned and laid as this setup says/,
    )
    await expectNoAxeViolations(t.container)
  })

  it('DF633: zeroed in the setup change and on the corner: the chip, the button done', async () => {
    const t = renderNote('-z', 'virtual', false, { zeroedHere: true, workZero: WORK_ZERO })
    act(() => t.bridge.emitSimTiles(tiles(2, true)))
    expect(await screen.findByText('Zero on the stock corner')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Zero at stock corner' })).toBeDisabled()
  })

  it('a side setup asks how the stock was turned; each choice turns, resets or keeps it', async () => {
    const t = renderNote('+x')
    const note = await screen.findByRole('region', { name: 'Simulation' })
    expect(note).toHaveTextContent('Side setups are not simulated yet')
    const group = screen.getByRole('group', { name: 'How did you turn the stock?' })
    expect(group).toBeInTheDocument()
    // a side setup is never laid as the plan says
    expect(calls(t.bridge, 'run.simulation.stock')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Turn over (left–right)' }))
    await screen.findByText('The stock was turned over left to right.')
    fireEvent.click(screen.getByRole('button', { name: 'Turn over (front–back)' }))
    await screen.findByText('The stock was turned over front to back.')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to raw' }))
    await screen.findByText('The stock is raw again.')
    fireEvent.click(screen.getByRole('button', { name: 'Keep as it is' }))
    await screen.findByText('The stock stays as it lies.')
    expect(calls(t.bridge, 'run.simulation.stock')).toEqual([
      { turn: 'leftRight' },
      { turn: 'frontBack' },
      { reset: true },
    ])
    expect(screen.getByRole('button', { name: 'Keep as it is' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expectNoAxeViolations(t.container)
  })

  it('STQ10: a tilted setup is laid on its fixture as the plan says, zeroed at its corner', async () => {
    const t = renderNote('+z', 'virtual', true)
    await waitFor(() =>
      expect(calls(t.bridge, 'run.simulation.stock')).toEqual([
        { lay: { planId: 'p1', setupId: 's2' } },
      ]),
    )
    act(() => t.bridge.emitSimTiles(tiles(3, false)))
    const note = await screen.findByRole('region', { name: 'Simulation' })
    expect(note.querySelector('[data-sim-laid="tilted"]')).toHaveTextContent(
      'laid on the fixture as this setup says',
    )
    expect(screen.queryByRole('group', { name: 'How did you turn the stock?' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Zero at stock corner' })).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
  })

  it("DF915: a Part corner zero: the action and its chip name the part's corner, never the stock's", async () => {
    // PF4: the setup's zero on the part frame's back-left corner; the laid stock's work zero is
    // that corner (the header's zeroOn comes from the same resolution as its workZero)
    const t = renderNote('-z', 'virtual', false, { zeroedHere: false })
    act(() => t.bridge.emitSimTiles(tiles(2, true, 'backLeft')))
    const button = await screen.findByRole('button', { name: 'Zero at part back-left corner' })
    expect(screen.queryByRole('button', { name: 'Zero at stock corner' })).toBeNull()
    expect(screen.getByRole('button', { name: 'About Simulation' })).toHaveAccessibleDescription(
      /or zero at the part's back-left corner\./,
    )
    fireEvent.click(button)
    await waitFor(() =>
      expect(calls(t.bridge, 'run.workZero.set')).toEqual([
        { axes: ['x', 'y', 'z'], values: [50, 30, 20] },
      ]),
    )
    await expectNoAxeViolations(t.container)
  })

  it("DF915: zeroed on the part's corner: the chip names it", async () => {
    const t = renderNote('-z', 'virtual', false, { zeroedHere: true, workZero: WORK_ZERO })
    act(() => t.bridge.emitSimTiles(tiles(2, true, 'frontRight')))
    expect(await screen.findByText("Zero on the part's front-right corner")).toBeVisible()
    expect(screen.queryByText('Zero on the stock corner')).toBeNull()
    expect(screen.getByRole('button', { name: 'Zero at part front-right corner' })).toBeDisabled()
  })

  it.each(['planned', 'unknown'] as const)(
    'DF915: a zero off the corners (%s) is "Zero as planned", no corner named',
    async (on) => {
      const t = renderNote()
      act(() => t.bridge.emitSimTiles(tiles(2, true, on)))
      expect(await screen.findByRole('button', { name: 'Zero as planned' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: /corner/ })).toBeNull()
    },
  )

  it('shows nothing on a real connection', () => {
    const t = renderNote('-z', 'serial')
    expect(screen.queryByRole('region', { name: 'Simulation' })).toBeNull()
    expect(calls(t.bridge, 'run.simulation.stock')).toEqual([])
  })
})

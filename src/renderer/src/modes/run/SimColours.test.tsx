// Hardening DF227 SM7: the Simulation tab's Colours section against the fake bridge: the mode
// switch (Material / Deviation / Tool) shared with the 3D layer through the sim store, the
// legends (deviation's three classes; each tool byte's plan tool by name, in turn), "Compare now"
// (`design.reference.compare { source: simulation }` followed with `job.get`) and its statistics,
// outdated once the stock changed; an error shown; axe.
// Spec: docs/modes/run-simulation.md#implementation-sm7
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { ColumnMap } from '../../../../core/run/sim/column-map'
import { takeTiles, type SimTilesHeader } from '../../../../core/run/sim/tiles'
import type { SimulationSummary } from '../../../../core/run/sim/stock-simulation'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { simToolLegend } from './SimColours'
import { useSimStockStore } from './sim-stock-store'
import { SimulationPanel } from './SimulationPanel'

const STOCK = { length: 100, width: 60, thickness: 12 }
const SUMMARY: SimulationSummary = { cell: 0.25, removedVolume: 0, findings: [], revision: 1 }

const simulating = (): RunStatus =>
  ({
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 10 },
    state: 'Idle',
    homed: true,
    simulation: SUMMARY,
  }) as RunStatus

function tiles(planId: string, tools: string[], revision = 0) {
  const map = new ColumnMap(STOCK, 0.25)
  const header: SimTilesHeader = {
    id: 1,
    nu: map.nu,
    nv: map.nv,
    cell: 0.25,
    preset: 'balanced',
    stock: STOCK,
    pose: [1, 0, 0, -300, 0, 1, 0, -200, 0, 0, 1, -52],
    fromBelow: false,
    planId,
    ...(tools.length === 0 ? {} : { tools }),
  }
  return { ...takeTiles(map, header, true, 1e9)!, revision }
}

function SimStockUser(): null {
  useSimStockStore()
  return null
}

const RESULT = {
  source: 'simulation',
  threshold: 0.1,
  stats: {
    mean: 0.1,
    p95: 0.42,
    p99: 0.9,
    max: 1,
    overcutMax: 0.25,
    undercutMax: 1,
    areaOver: 1234,
  },
  regions: [{}, {}],
  more: 1,
  // DF1608: one of them a tab, as planned
  planned: 1,
  unexplained: 0,
}

async function renderSection() {
  const s = await planSetup()
  const planId = await s.create()
  const plan = s.plan(planId)
  const tool = plan.setups[0]!.operations[0]!.tool!
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  let polls = 0
  bridge.handle('design.reference.compare', () => ({
    ok: true,
    value: { jobId: 'j1' },
    revision: 0,
  }))
  bridge.handle('job.get', () => {
    polls += 1
    return {
      ok: true,
      value:
        polls < 2
          ? { state: 'running', progress: { message: 'Mapping the design', fraction: 0.5 } }
          : { state: 'finished', outcome: { ok: true, value: RESULT } },
      revision: 0,
    }
  })
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <SimStockUser />
      <SimulationPanel />
    </ShellProvider>,
  )
  act(() => bridge.emitRunStatus(simulating()))
  act(() => bridge.emitSimTiles(tiles(planId, [tool])))
  return { ...r, s, bridge, planId, plan, tool }
}

describe('Run: the Simulation tab colours (DF227 SM7)', () => {
  it('switches Material / Deviation / Tool with each legend; axe', async () => {
    const t = await renderSection()
    const section = await screen.findByRole('region', { name: 'Colours' })
    expect(section).toHaveAttribute('data-sim-colours', 'material')
    expect(
      within(section).getByRole('button', { name: 'About colours' }),
    ).toHaveAccessibleDescription(/over-cut red, under-cut \(material left\) blue/)
    expect(within(section).queryByRole('list', { name: 'Legend' })).toBeNull()
    fireEvent.click(within(section).getByRole('radio', { name: 'Deviation' }))
    expect(section).toHaveAttribute('data-sim-colours', 'deviation')
    const legend = within(section).getByRole('list', { name: 'Legend' })
    expect(legend).toHaveTextContent('Over-cut')
    expect(legend).toHaveTextContent('On size± 0.1 mm')
    expect(legend).toHaveTextContent('Under-cut')
    await expectNoAxeViolations(t.container)
    fireEvent.click(within(section).getByRole('radio', { name: 'Tool' }))
    const tools = within(section).getByRole('list', { name: 'Legend' })
    const name = (
      t.plan.snapshots.find((x) => x.id === t.tool)!.values as unknown as { name: string }
    ).name
    expect(
      within(tools)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([name])
    await expectNoAxeViolations(t.container)
  })

  it('names each tool byte by its plan tool, in turn; one the plan lacks by number', () => {
    expect(simToolLegend(undefined, undefined)).toEqual([])
    expect(simToolLegend(['a', 'gone'], undefined)).toEqual([
      { index: 1, name: 'Tool 1' },
      { index: 2, name: 'Tool 2' },
    ])
  })

  it('Compare now asks for the simulation compare and shows its statistics; outdated after a cut', async () => {
    const t = await renderSection()
    const section = await screen.findByRole('region', { name: 'Colours' })
    fireEvent.click(within(section).getByRole('button', { name: 'Compare now' }))
    await waitFor(() =>
      expect(t.bridge.calls.find((c) => c.name === 'design.reference.compare')?.args).toEqual({
        partId: t.plan.design.partId,
        source: { kind: 'simulation' },
      }),
    )
    const list = await within(section).findByLabelText('Deviation', { selector: 'dl' })
    expect(list).toHaveTextContent('95 %0.42 mm')
    expect(list).toHaveTextContent('Worst over-cut0.25 mm')
    expect(list).toHaveTextContent('Worst under-cut1 mm')
    expect(list).toHaveTextContent('Area over threshold1 234 mm²')
    expect(list).toHaveTextContent('Regions2')
    expect(within(section).queryByText('Outdated')).toBeNull()
    await expectNoAxeViolations(t.container)
    // the stock changes: the numbers stay, marked outdated
    act(() => t.bridge.emitSimTiles(tiles(t.planId, [t.tool], 5)))
    await within(section).findByText('Outdated')
    expect(list).toHaveAttribute('data-outdated', 'true')
  })

  it('shows a refused compare', async () => {
    const t = await renderSection()
    t.bridge.handle('design.reference.compare', () => ({
      ok: false,
      error: {
        code: 'run.notSimulating',
        message: 'Start a simulation with a plan first.',
        issues: [],
        frames: [],
      },
      retryable: false,
    }))
    const section = await screen.findByRole('region', { name: 'Colours' })
    fireEvent.click(within(section).getByRole('button', { name: 'Compare now' }))
    // DF228 RL10: the code's title, its sentence in the (i) and the alert's text
    await within(section).findByText('No simulation')
    expect(
      within(section).getByRole('button', { name: 'About No simulation' }),
    ).toHaveAccessibleDescription('Start a simulation with a plan first.')
    expect(within(section).getByRole('button', { name: 'Compare now' })).toBeEnabled()
  })
})

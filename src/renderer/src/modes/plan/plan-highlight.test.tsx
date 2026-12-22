// @module-tag heavy
// DF1124 (PS1): what the plan's 3D view marks for each selection and hovered row, over a real
// project: a pocket (its roughing pass too), a group, one copy, an edge break of several edges, a
// setup and nothing. Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows
import fs from 'node:fs'
import { act, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { renderUi } from '../../test/render'
import type { SurfaceState } from '../../viewport/colours'
import { usePlanStore, type PlanStore } from './plan-store'
import { useModeScene } from '../ModePanels'
import { planSimStore } from './workbench/sim/plan-sim-store'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']}>{children}</div>
  ),
}))
vi.mock('../../viewport/ViewCube', () => ({ ViewCube: () => null }))
vi.mock('../../viewport/Measure3d', () => ({ Measure3d: () => null }))
const drawn = vi.hoisted(() => ({ state: undefined as unknown }))
vi.mock('../../viewport/Scene', () => ({
  Scene: (p: { surfaceState: unknown }) => {
    drawn.state = p.surfaceState
    return null
  },
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))
const surfaces = () => drawn.state as SurfaceState

/** The test part with an edge break of the stock's four corners and a hole cloned three times. */
async function project() {
  const region2d = loadRegion2dSync(
    fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
  ).unwrap()
  const s = await planSetup({ services: { region2d } })
  const { partId } = s
  await s.run('design.edgeBreak.add', {
    partId,
    width: '1',
    targets: [{ edgeOf: 'stock.top', corners: [0, 1, 2, 3] }],
  })
  await s.run('design.hole.add', { partId, center: ['8', '30'], diameter: '4' })
  await s.run('design.clones.add', {
    partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 2, du: '42', dv: '0' }],
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  bridge.handle('plan.toolpath.get', () => ({
    ok: true,
    value: { toolpath: null, stale: false },
    revision: 0,
  }))
  const shell = createShell(bridge, { region2d: Promise.resolve(Ok(region2d)) })
  shell.ui.getState().setMode('plan')
  const op = (design: string) =>
    s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds.includes(design))!
  return { s, planId, shell, op }
}

describe('the selected operation in the plan’s 3D view (DF1124)', () => {
  it('marks the surfaces of what is selected', async () => {
    const { s, planId, shell, op } = await project()
    let scene: ReturnType<typeof useModeScene> | undefined
    let store: PlanStore | undefined
    function Probe(): null {
      scene = useModeScene('plan')
      store = usePlanStore()
      return null
    }
    render(
      <ShellProvider shell={shell}>
        <Probe />
      </ShellProvider>,
    )
    await waitFor(() => expect(scene?.stock).toBeTruthy())
    const select = (id: string | null) => act(() => shell.ui.getState().select('plan', id))
    const marked = () =>
      [
        ...(scene?.selectedOperation == null ? [] : [scene.selectedOperation]),
        ...(scene?.selectedAlso ?? []),
      ].sort()
    expect(marked()).toEqual([])

    // a pocket; its roughing pass is a pass of it, shown in the inspector, so it stays marked
    const pocket = op('pocket1')
    select(pocket.id)
    expect(marked()).toEqual(['pocket1'])
    await act(() =>
      s.run('plan.operation.update', {
        planId,
        planOperationId: pocket.id,
        passes: [{ type: 'rough' }],
      }),
    )
    const rough = s.plan(planId).setups[0]!.passes.find((p) => p.type === 'rough')!
    act(() => store!.getState().choosePass(pocket.id, rough.id))
    expect(marked()).toEqual(['pocket1'])

    // an edge break: every edge
    const edges = op('edgeBreak1_edge1_frontLeft')
    expect(edges.designOperationIds.length).toBeGreaterThan(1)
    select(edges.id)
    expect(marked()).toEqual([...edges.designOperationIds].sort())

    // a group: every copy; a chosen copy: that one
    const group = op('hole1_drill')
    expect(group.designOperationIds).toHaveLength(3)
    select(group.id)
    expect(marked()).toEqual([...group.designOperationIds].sort())
    const copy = group.designOperationIds[1]!
    act(() =>
      store!.getState().chooseInstance({ planOperationId: group.id, designOperationId: copy }),
    )
    expect(marked()).toEqual([copy])

    // a setup, and nothing
    select(s.plan(planId).setups[0]!.id)
    expect(marked()).toEqual([])
    select(null)
    expect(marked()).toEqual([])

    // the Simulation's ghost of the part marks nothing
    select(pocket.id)
    expect(marked()).toEqual(['pocket1'])
    act(() => planSimStore().getState().setActive(true))
    expect(marked()).toEqual([])
    act(() => planSimStore().getState().setActive(false))
  })

  it('previews the hovered row in the hover colour', async () => {
    const { shell, op } = await project()
    const t = renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    const row = await screen.findByRole('button', { name: /^Pocket 1/ })
    expect(surfaces().hoveredOperations ?? null).toBeNull()
    await t.user.hover(row)
    await waitFor(() => expect([...surfaces().hoveredOperations!]).toEqual(['pocket1']))
    expect(surfaces().selectedOperation).toBeNull()
    await t.user.unhover(row)
    await waitFor(() => expect(surfaces().hoveredOperations).toBeNull())

    // selected: the selection colour, no hover over it
    await t.user.click(row)
    await waitFor(() => expect(surfaces().selectedOperation).toBe('pocket1'))
    expect(surfaces().hoveredOperations).toBeNull()
    // another row beside it
    const group = op('hole1_drill')
    const holes = screen.getByRole('button', { name: /× 3/ })
    await t.user.hover(holes)
    await waitFor(() =>
      expect([...surfaces().hoveredOperations!]).toEqual([...group.designOperationIds]),
    )
    expect(surfaces().selectedOperation).toBe('pocket1')

    // the list goes away under the pointer
    act(() => shell.ui.getState().setMode('design'))
    act(() => shell.ui.getState().setMode('plan'))
    await waitFor(() => expect(surfaces().hoveredOperations).toBeNull())
  })
})

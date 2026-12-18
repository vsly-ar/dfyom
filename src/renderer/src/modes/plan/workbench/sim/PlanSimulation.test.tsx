// @module-tag heavy
// The Plan simulation (v0.7 PW10) against the fake bridge bound to a real project runtime with
// generated toolpaths: the canvas's Simulation view lays the stock (the window's sweep, inline
// under jsdom), the bar plays, scrubs and switches scope, the scene's stock source is fed; a
// missing toolpath shows the state chip; the split (extra wide only) puts the drawing beside the
// 3D view; axe on each state. The 3D canvas is stubbed.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Ok } from '../../../../../../shared/result'
import { expectOk } from '../../../../../../shared/testing/result'
import { createInProcessWorkers } from '../../../../../../core/commands/jobs'
import { uiSource } from '../../../../../../core/commands/testing'
import { loadRegion2dSync } from '../../../../../../core/geometry/2d/cavalier'
import { planSetup } from '../../../../../../core/plan/plan.fixture'
import { createToolpathCache } from '../../../../../../core/toolpath/cache'
import { App } from '../../../../App'
import { createShell, ShellProvider } from '../../../../shell/ShellContext'
import { createFakeBridge } from '../../../../test/bridge'
import { setViewportWidth } from '../../../../test/media'
import { expectNoAxeViolations, renderUi } from '../../../../test/render'
import { planSimStore, resetPlanSimStore } from './plan-sim-store'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process.getBuiltinModule('node:fs')

afterEach(() => {
  resetPlanSimStore()
  setViewportWidth(0)
})

async function renderSim({
  generate = true,
  twoTools = false,
}: { generate?: boolean; twoTools?: boolean } = {}) {
  const region2d = loadRegion2dSync(
    fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
  ).expect('the vendored 2D module loads')
  const s = await planSetup({
    part: false,
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '4',
    floorRadius: '0',
  })
  // SV2: a second pocket with its own Ø 4: one tool change in the setup
  if (twoTools)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['80', '30'],
        length: '20',
        width: '20',
        cornerRadius: '3',
      },
      depth: '3',
      floorRadius: '0',
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = s.plan(planId).setups[0]!.operations[0]!
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: op.id,
    toolLibraryItemId: s.tools.flat6,
  })
  const second = s.plan(planId).setups[0]!.operations[1]
  if (twoTools && second !== undefined)
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: second.id,
      toolLibraryItemId: s.tools.flat4,
    })
  if (generate) {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  await waitFor(() => expect(rows().length).toBeGreaterThan(0))
  await r.user.click([...rows()].find((b) => (b.textContent ?? '').startsWith('Pocket 1'))!)
  const canvas = () => screen.getByRole('radiogroup', { name: 'Canvas view' })
  const bar = () => screen.getByRole('group', { name: 'Simulation' })
  return { ...r, s, planId, op, canvas, bar }
}

describe('Plan simulation (v0.7 PW10)', () => {
  it('lays the stock, plays, scrubs and scopes the shown pass; axe', async () => {
    const t = await renderSim()
    await screen.findByRole('region', { name: 'Drawing sheet' })
    expect(within(t.canvas()).queryByRole('radio', { name: 'Split' })).toBeNull()
    await t.user.click(within(t.canvas()).getByRole('radio', { name: 'Simulation' }))
    // the drawing gives way; the bar lays the stock, then is ready
    expect(screen.queryByRole('region', { name: 'Drawing sheet' })).toBeNull()
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'), {
      timeout: 10_000,
    })
    const sim = planSimStore()
    expect(sim.getState().active).toBe(true)
    expect(sim.getState().duration).toBeGreaterThan(0)
    // the scene's source holds the stock: the pocket not cut yet at 0
    const data = sim.source.get()!
    expect(data.header.cell).toBeGreaterThan(0)
    expect(sim.getState().tip).toBeDefined()
    const time = () => within(t.bar()).getByTestId('plan-sim-time').textContent
    expect(time()).toMatch(/^0:00 \/ \d+:\d\d$/)
    await expectNoAxeViolations()

    // the scrubber: to the end with End; the stock changes (tiles come in)
    const slider = within(t.bar()).getByRole('slider', { name: 'Time' })
    let changed = 0
    const off = sim.source.subscribe(() => changed++)
    fireEvent.keyDown(slider, { key: 'End' })
    await waitFor(() => expect(sim.getState().time).toBe(sim.getState().duration))
    await waitFor(() => expect(changed).toBeGreaterThan(0))
    off()
    expect(time()).not.toMatch(/^0:00 /)

    // play from the end starts over; pause stops
    await t.user.click(within(t.bar()).getByRole('button', { name: 'Play' }))
    expect(sim.getState().playing).toBe(true)
    expect(sim.getState().time).toBeLessThan(sim.getState().duration)
    await t.user.click(within(t.bar()).getByRole('button', { name: 'Pause' }))
    expect(sim.getState().playing).toBe(false)

    // the speed
    expect(sim.getState().speed).toBe(10)

    // the shown pass only: another job (its own key)
    const opKey = sim.getState().key
    await t.user.click(within(t.bar()).getByRole('radio', { name: 'Pass' }))
    await waitFor(() => expect(sim.getState().key).not.toBe(opKey))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'))
    await expectNoAxeViolations()

    // back to the Drawing: the simulation stops, the stock goes
    await t.user.click(within(t.canvas()).getByRole('radio', { name: 'Drawing' }))
    await waitFor(() => expect(sim.getState().active).toBe(false))
    expect(sim.source.get()).toBeUndefined()
  })

  it('SV2: the Setup scope marks the tool change; PageDown/PageUp jump between marks', async () => {
    const t = await renderSim({ twoTools: true })
    await t.user.click(within(t.canvas()).getByRole('radio', { name: 'Simulation' }))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'), {
      timeout: 10_000,
    })
    const sim = planSimStore()
    // one operation: no tool change
    expect(sim.getState().toolChanges).toEqual([])
    expect(t.bar().querySelectorAll('[data-slider-major]')).toHaveLength(0)
    const opKey = sim.getState().key
    await t.user.click(within(t.bar()).getByRole('radio', { name: 'Setup' }))
    await waitFor(() => expect(sim.getState().key).not.toBe(opKey))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'))
    const changes = sim.getState().toolChanges
    expect(changes).toHaveLength(1)
    expect(changes[0]!.toolNumber).toBe(2)
    const major = t.bar().querySelectorAll('[data-slider-major]')
    expect(major).toHaveLength(1)
    // its tooltip names the tool
    await t.user.hover(major[0]!)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/^T2 · /)
    await t.user.unhover(major[0]!)
    // PageDown walks the marks (pass starts, the change) to the end; PageUp back to 0
    const slider = within(t.bar()).getByRole('slider', { name: 'Time' })
    const stops = [...new Set([...sim.getState().marks, changes[0]!.at])].sort((a, b) => a - b)
    const seen: number[] = []
    for (let i = 0; i <= stops.length; i++) {
      fireEvent.keyDown(slider, { key: 'PageDown' })
      seen.push(sim.getState().time)
    }
    expect(seen).toEqual([...stops, sim.getState().duration])
    expect(seen).toContain(changes[0]!.at)
    fireEvent.keyDown(slider, { key: 'PageUp' })
    expect(sim.getState().time).toBe(stops.at(-1))
    for (let i = 0; i < stops.length; i++) fireEvent.keyDown(slider, { key: 'PageUp' })
    expect(sim.getState().time).toBe(0)
    expect(sim.getState().playing).toBe(false)
    await expectNoAxeViolations()
  })

  it('without toolpaths: the No toolpath chip with its (i), nothing to play', async () => {
    const t = await renderSim({ generate: false })
    await t.user.click(within(t.canvas()).getByRole('radio', { name: 'Simulation' }))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'waiting'))
    expect(within(t.bar()).getByText('No toolpath')).toBeInTheDocument()
    expect(within(t.bar()).getByRole('button', { name: 'Play' })).toBeDisabled()
    expect(within(t.bar()).getByRole('slider', { name: 'Time' })).toHaveAttribute('data-disabled')
    await expectNoAxeViolations()
  })

  it('extra wide: opens on the split (the drawing beside the 3D view); W to 3D and back', async () => {
    act(() => setViewportWidth(1920))
    const t = await renderSim({ generate: false })
    expect(within(t.canvas()).getByRole('radio', { name: 'Split' })).toBeChecked()
    const sheet = await screen.findByRole('region', { name: 'Drawing sheet' })
    expect(sheet).toHaveAttribute('data-split')
    expect(sheet.parentElement!.style.getPropertyValue('--viewport-inset-left')).toBe('50%')
    await expectNoAxeViolations()
    fireEvent.keyDown(document.body, { key: 'w' })
    await waitFor(() => expect(within(t.canvas()).getByRole('radio', { name: '3D' })).toBeChecked())
    expect(screen.queryByRole('region', { name: 'Drawing sheet' })).toBeNull()
    expect(sheet.parentElement?.style.getPropertyValue('--viewport-inset-left') ?? '').toBe('')
    fireEvent.keyDown(document.body, { key: 'w' })
    await waitFor(() =>
      expect(within(t.canvas()).getByRole('radio', { name: 'Split' })).toBeChecked(),
    )
  })
})

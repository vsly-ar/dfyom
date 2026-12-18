// @module-tag heavy
// The Plan simulation (v0.7 PW10) against the fake bridge bound to a real project runtime with
// generated toolpaths: the canvas's Simulation view lays the stock (the window's sweep, inline
// under jsdom), the bar plays, scrubs and switches scope, the scene's stock source is fed; a
// missing toolpath shows the state chip; the split (extra wide only) puts the drawing beside the
// 3D view; axe on each state. The 3D canvas is stubbed.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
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
import type { RunScene } from '../../../../viewport'
import { usePlanScene } from '../../usePlanScene'
import { planSimStore, resetPlanSimStore } from './plan-sim-store'
import { nextPass, nowUnit, passOf } from './sim-panel-model'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

/** The Plan scene as composed for the 3D view (SV4: what the Show switches leave). */
const probe: { scene: RunScene | null } = { scene: null }
function SceneProbe(): null {
  const scene = usePlanScene('plan')
  useEffect(() => {
    probe.scene = scene
  }, [scene])
  return null
}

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
  row = 'Pocket 1',
}: { generate?: boolean; twoTools?: boolean; row?: string } = {}) {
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
      <SceneProbe />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  await waitFor(() => expect(rows().length).toBeGreaterThan(0))
  await r.user.click([...rows()].find((b) => (b.textContent ?? '').startsWith(row))!)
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

  it('SV3: the panel names the tool and pass now and next; a click seeks; collapsible; axe', async () => {
    const t = await renderSim({ twoTools: true })
    await t.user.click(within(t.canvas()).getByRole('radio', { name: 'Simulation' }))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'), {
      timeout: 10_000,
    })
    const sim = planSimStore()
    await t.user.click(within(t.bar()).getByRole('radio', { name: 'Setup' }))
    await waitFor(() => expect(sim.getState().toolChanges).toHaveLength(1))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'))
    const panel = () => screen.getByRole('region', { name: 'Simulation panel' })
    const row = (id: string) => within(panel()).getByTestId(id)
    // at 0: the Ø 6 cuts the first pocket's first pass; the Ø 4 is next, with the time to it
    expect(row('plan-sim-tool-now')).toHaveTextContent('Flat 6')
    expect(row('plan-sim-tool-now')).toHaveTextContent('Ø 6 mm · Flat end mill')
    expect(row('plan-sim-tool-now')).toHaveTextContent(/Stickout \d+(\.\d+)? mm/)
    // a holder or the No holder tag (SVQ3): one of them
    expect(
      within(row('plan-sim-tool-now')).queryByTestId('plan-sim-no-holder') !== null ||
        /ER|Nut/.test(row('plan-sim-tool-now').textContent ?? ''),
    ).toBe(true)
    const change = sim.getState().toolChanges[0]!
    expect(row('plan-sim-tool-next')).toHaveTextContent('Flat 4')
    expect(row('plan-sim-tool-next')).toHaveTextContent(/in \d+:\d\d/)
    expect(row('plan-sim-pass-now')).toHaveTextContent(/^NowPocket 1 · \w+/)
    expect(row('plan-sim-pass-now')).toHaveTextContent(/0:00–\d+:\d\d/)
    const units = sim.job()!.units
    const second = nextPass(units, passOf(units, nowUnit(units, 0)))!
    // Next pass: a click goes to its start, which becomes Now
    await t.user.click(within(row('plan-sim-pass-next')).getByRole('button'))
    expect(sim.getState().time).toBe(second.start)
    expect(sim.getState().playing).toBe(false)
    // Next tool: a click goes to the change; the Ø 4 is now, nothing next
    await t.user.click(within(row('plan-sim-tool-next')).getByRole('button'))
    expect(sim.getState().time).toBe(change.at)
    await waitFor(() => expect(row('plan-sim-tool-now')).toHaveTextContent('Flat 4'))
    expect(row('plan-sim-tool-next')).toHaveTextContent('–')
    expect(row('plan-sim-pass-now')).toHaveTextContent(/^NowPocket 2 · /)
    // Now pass: back to its start from inside it
    act(() => sim.getState().seek(change.at + 0.5))
    await t.user.click(within(row('plan-sim-pass-now')).getByRole('button'))
    expect(sim.getState().time).toBe(change.at)
    // at the end: nothing next
    fireEvent.keyDown(within(t.bar()).getByRole('slider', { name: 'Time' }), { key: 'End' })
    await waitFor(() => expect(row('plan-sim-pass-next')).toHaveTextContent('–'))
    await expectNoAxeViolations()
    // collapsed to a strip and back
    await t.user.click(within(panel()).getByRole('button', { name: 'Collapse panel' }))
    expect(panel()).toHaveAttribute('data-collapsed')
    expect(within(panel()).queryByTestId('plan-sim-tool-now')).toBeNull()
    await t.user.click(within(panel()).getByRole('button', { name: 'Expand panel' }))
    expect(panel()).not.toHaveAttribute('data-collapsed')
    // gone with the Simulation view
    await t.user.click(within(t.canvas()).getByRole('radio', { name: '3D' }))
    expect(screen.queryByRole('region', { name: 'Simulation panel' })).toBeNull()
  })

  it('SV4: each Show switch hides its object; the toolpath split at the time; remembered', async () => {
    const t = await renderSim({ twoTools: true })
    await t.user.click(within(t.canvas()).getByRole('radio', { name: 'Simulation' }))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'), {
      timeout: 10_000,
    })
    const sim = planSimStore()
    const scene = () => probe.scene!
    const sw = (name: string) => screen.getByRole('switch', { name })
    // the defaults: tool, projection, toolpath ahead, rapids, stock, workholding
    await waitFor(() => expect(scene().simStock).toBeDefined())
    expect(scene().tool).not.toBeNull()
    expect(scene().toolShape?.nut).toBeUndefined()
    expect(scene().toolProjection).toBeUndefined()
    expect(scene().simPart).toBe('hidden')
    expect(scene().aheadShown).toBe(true)
    expect(scene().doneShown).toBe(false)
    expect(scene().hiddenGroups).toBeUndefined()
    expect(scene().fadedLines).toBeUndefined()
    for (const on of ['Tool', 'Projection', 'Toolpath ahead', 'Rapids', 'Stock', 'Workholding'])
      expect(sw(on)).toBeChecked()
    for (const off of ['Holder', 'Toolpath behind', 'Other toolpaths', 'Part'])
      expect(sw(off)).not.toBeChecked()
    // the scope's toolpath (Pocket 1's), split at the time: nothing done at 0, all at the end
    const job = sim.job()!
    const scoped = job.units.filter((u) => u.inScope).reduce((n, u) => n + u.to - u.from, 0)
    expect(scene().lines?.segments).toBe(scoped)
    expect(scene().done).toBe(0)
    act(() => sim.getState().seek(job.duration))
    await waitFor(() => expect(scene().done).toBe(scoped))
    // each switch
    await t.user.click(sw('Tool'))
    await waitFor(() => expect(scene().tool).toBeNull())
    await t.user.click(sw('Projection'))
    await waitFor(() => expect(scene().toolProjection).toBe(false))
    await t.user.click(sw('Toolpath ahead'))
    await waitFor(() => expect(scene().aheadShown).toBe(false))
    await t.user.click(sw('Toolpath behind'))
    await waitFor(() => expect(scene().doneShown).toBe(true))
    await t.user.click(sw('Rapids'))
    await waitFor(() => expect(scene().hiddenGroups).toEqual(['nonCutting']))
    await t.user.click(sw('Other toolpaths'))
    // Pocket 2's toolpath, outside the Operation scope
    await waitFor(() => expect(scene().fadedLines?.segments).toBeGreaterThan(0))
    await t.user.click(sw('Stock'))
    await waitFor(() => expect(scene().simStock).toBeUndefined())
    await t.user.click(sw('Part'))
    await waitFor(() => expect(scene().simPart).toBe('ghost'))
    await t.user.click(sw('Workholding'))
    await waitFor(() => expect(scene().workholding).toBeUndefined())
    await expectNoAxeViolations()
    // remembered for the window: back from 3D, the same switches
    await t.user.click(within(t.canvas()).getByRole('radio', { name: '3D' }))
    // the 3D view is not the Simulation's: the part and the toolpaths as before
    await waitFor(() => expect(scene().simPart).toBeUndefined())
    expect(scene().aheadShown).toBeUndefined()
    await t.user.click(within(t.canvas()).getByRole('radio', { name: 'Simulation' }))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'), {
      timeout: 10_000,
    })
    expect(sw('Tool')).not.toBeChecked()
    expect(sw('Part')).toBeChecked()
    expect(sw('Other toolpaths')).toBeChecked()
    await waitFor(() => expect(scene().simPart).toBe('ghost'))
    expect(scene().tool).toBeNull()
  })

  it('SV5: Cut so far or Raw; the 3D view’s cut so far is the Simulation’s start; axe', async () => {
    const t = await renderSim({ twoTools: true, row: 'Pocket 2' })
    await t.user.click(within(t.canvas()).getByRole('radio', { name: 'Simulation' }))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'), {
      timeout: 10_000,
    })
    const sim = planSimStore()
    const stock = () => screen.getByRole('radiogroup', { name: 'Stock at the start' })
    // cut so far (the default): Pocket 1 in the start stock
    expect(within(stock()).getByRole('radio', { name: 'Cut so far' })).toBeChecked()
    const soFar = sim.getState().key!
    expect(sim.job()!.start?.setups[0]!.toolpaths).toHaveLength(1)
    // Raw: the blank, another job
    await t.user.click(within(stock()).getByRole('radio', { name: 'Raw' }))
    await waitFor(() => expect(sim.getState().key).not.toBe(soFar))
    await waitFor(() => expect(t.bar()).toHaveAttribute('data-status', 'ready'), {
      timeout: 10_000,
    })
    expect(sim.job()!.start).toBeUndefined()
    // the bar keeps no stock chip: the Stock group has them
    expect(within(t.bar()).queryByText('Laying stock')).toBeNull()
    await expectNoAxeViolations()
    act(() => sim.getState().seek(sim.getState().duration / 2))
    // the 3D view: the C5 view until its Stock cut so far is on
    await t.user.click(within(t.canvas()).getByRole('radio', { name: '3D' }))
    const toggle = () => screen.getByRole('button', { name: 'Stock cut so far' })
    expect(toggle()).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(sim.getState().active).toBe(false))
    expect(probe.scene!.simStock).toBeUndefined()
    await t.user.click(toggle())
    expect(toggle()).toHaveAttribute('aria-pressed', 'true')
    // the same job as the Simulation's Operation scope, cut so far (not its Raw), at its start
    await waitFor(() => expect(sim.getState().key).toBe(soFar))
    await waitFor(() => expect(sim.getState().status).toBe('ready'), { timeout: 10_000 })
    expect(sim.getState().still).toBe(true)
    expect(sim.getState().time).toBe(0)
    await waitFor(() => expect(probe.scene!.simStock).toBeDefined())
    // no playhead: no tool marker; the 3D view's toolpaths, the part under the stock
    expect(probe.scene!.tool).toBeNull()
    expect(probe.scene!.simPart).toBeUndefined()
    expect(probe.scene!.aheadShown).toBeUndefined()
    act(() => sim.getState().play())
    expect(sim.getState().playing).toBe(false)
    await expectNoAxeViolations()
    // off: the C5 view again
    await t.user.click(toggle())
    await waitFor(() => expect(sim.getState().active).toBe(false))
    expect(probe.scene!.simStock).toBeUndefined()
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

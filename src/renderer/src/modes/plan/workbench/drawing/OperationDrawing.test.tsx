// @module-tag heavy
// The Plan operation drawing (v0.7 PW9) against the fake bridge bound to a real project runtime
// with generated toolpaths: a pocket's Drawing (the default) draws the clearing in plan and
// section with its dimensions; a drag writes one `drawing` offset (undoable, not pending); a
// double-click on a value edits the param through the dock's write path; the accessible list;
// axe. AC6: an adaptive pass's engagement overlay (toggle, bands, legend). The 3D canvas is
// stubbed.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw9,
// docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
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
import { expectNoAxeViolations, renderUi } from '../../../../test/render'
import { segmentsPath } from './segments-path'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

vi.mock('./segments-path', async (original) => {
  const real = await original<typeof import('./segments-path')>()
  return { ...real, segmentsPath: vi.fn(real.segmentsPath) }
})

const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process.getBuiltinModule('node:fs')

async function renderDrawing(
  o: { adaptive?: boolean; generate?: boolean; unfit?: boolean; rough?: boolean } = {},
) {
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
      // DF650: a slot no library tool fits (the narrowest end mill is 4 mm)
      length: o.unfit === true ? '20' : '40',
      width: o.unfit === true ? '3' : '30',
      cornerRadius: o.unfit === true ? '1' : '4',
    },
    depth: '4',
    floorRadius: '0',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = s.plan(planId).setups[0]!.operations[0]!
  if (o.unfit !== true)
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: op.id,
      toolLibraryItemId: s.tools.flat6,
    })
  // AC6: the clearing pass adaptive (its moves record their engagement)
  if (o.adaptive === true)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ id: `${op.id}.clear`, params: { clearing: 'adaptive' } }],
    })
  if (o.rough === true)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ type: 'rough' }],
    })
  if (o.generate !== false) {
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
  await waitFor(() =>
    expect(
      within(nav())
        .getByRole('list', { name: 'Plan operations in machining order' })
        .querySelectorAll(':scope > li > button').length,
    ).toBeGreaterThan(0),
  )
  const row = [
    ...within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button'),
  ].find((b) => (b.textContent ?? '').startsWith('Pocket 1'))!
  await r.user.click(row)
  const sheet = await screen.findByRole('region', { name: 'Drawing sheet' })
  const opNow = () => s.plan(planId).setups[0]!.operations.find((o) => o.id === op.id)!
  const updates = () => bridge.calls.filter((c) => c.name === 'plan.operation.update')
  return { ...r, s, planId, op, opNow, bridge, shell, sheet, updates }
}

describe('Plan operation drawing (v0.7 PW9)', () => {
  it('makes a path again only for other moves or another scale (alpha PF2)', async () => {
    const t = await renderDrawing()
    const texts = vi.mocked(segmentsPath)
    const cut = () => t.sheet.querySelector('[data-testid="drawing-pass"] [data-group="cut"]')!
    expect(cut().getAttribute('d')).toMatch(/^M.*L/)
    const place = cut().getAttribute('transform')
    texts.mockClear()
    // a dimension selected and dragged: the sheet renders, its paths stay
    const dim = t.sheet.querySelector('g[data-dim]')!
    fireEvent.pointerDown(dim, { button: 0, clientX: 100, clientY: 100 })
    const frame = within(t.sheet).getByRole('group', { name: 'Plan and section' })
    for (const x of [110, 120, 130]) fireEvent.pointerMove(frame, { clientX: x, clientY: 100 })
    fireEvent.keyDown(frame, { key: 'Escape' })
    expect(texts).not.toHaveBeenCalled()
    // a pan moves them
    fireEvent.pointerDown(t.sheet.querySelector('svg > rect')!, {
      button: 0,
      clientX: 100,
      clientY: 100,
    })
    fireEvent.pointerMove(frame, { clientX: 140, clientY: 120 })
    fireEvent.pointerUp(frame)
    expect(cut().getAttribute('transform')).not.toBe(place)
    expect(texts).not.toHaveBeenCalled()
    await t.user.click(within(t.sheet).getByRole('button', { name: 'Zoom in' }))
    expect(texts).toHaveBeenCalled()
  })

  it('selecting the operation again makes no path again (DF1501)', async () => {
    const t = await renderDrawing()
    const texts = vi.mocked(segmentsPath)
    const cut = () => t.sheet.querySelector('[data-testid="drawing-pass"] [data-group="cut"]')
    const before = cut()!.getAttribute('d')
    texts.mockClear()
    act(() => t.shell.ui.getState().select('plan', null))
    await waitFor(() => expect(document.contains(t.sheet) && cut() !== null).toBe(false))
    await t.user.click(
      within(screen.getByRole('navigation', { name: 'Navigator' })).getAllByRole('button', {
        name: /^Pocket 1/,
      })[0]!,
    )
    const sheet = await screen.findByRole('region', { name: 'Drawing sheet' })
    const again = await waitFor(() => {
      const path = sheet.querySelector('[data-testid="drawing-pass"] [data-group="cut"]')
      expect(path).not.toBeNull()
      return path!
    })
    expect(again.getAttribute('d')).toBe(before)
    expect(texts).not.toHaveBeenCalled()
  })

  it('DF302: without a toolpath the sheet offers Generate, and draws once it ran; axe', async () => {
    const t = await renderDrawing({ generate: false })
    const empty = within(t.sheet).getByTestId('drawing-empty')
    expect(within(empty).getByText('No toolpath')).toBeInTheDocument()
    await expectNoAxeViolations()
    await t.user.click(within(empty).getByRole('button', { name: 'Generate toolpaths' }))
    expect(t.bridge.calls.some((c) => c.name === 'plan.toolpath.generate')).toBe(true)
    await waitFor(() => expect(t.sheet.querySelectorAll('[data-dim]').length).toBeGreaterThan(0), {
      timeout: 10_000,
    })
    expect(within(t.sheet).queryByTestId('drawing-empty')).toBeNull()
  })

  it('DF1538: a roughing pass without a tool names none, not the operation’s', async () => {
    const t = await renderDrawing({ generate: false, rough: true })
    const tool = () =>
      within(t.sheet).getByText('Tool', { selector: 'dt' }).nextElementSibling?.textContent
    await waitFor(() => expect(t.sheet).toHaveAttribute('data-pass', `${t.op.id}.rough`))
    expect(tool()).toBe('–')
    // the operation's own pass still names its tool
    fireEvent.keyDown(document.body, { key: ']' })
    await waitFor(() => expect(tool()).toMatch(/Flat 6|6 mm/))
  })

  it('DF650: no tool fits: the empty sheet shows the error, not Generate toolpaths', async () => {
    // UX audit 2026-12-12 H2 (DF642's rest): Generate skips an operation with an error, so the
    // sheet names the error (its sentence under the (i)) and offers no Generate
    const t = await renderDrawing({ generate: false, unfit: true })
    const empty = within(t.sheet).getByTestId('drawing-empty')
    expect(within(empty).getByText('No toolpath')).toBeInTheDocument()
    expect(await within(empty).findByText('No library tool fits')).toBeInTheDocument()
    expect(within(empty).queryByRole('button', { name: 'Generate toolpaths' })).toBeNull()
    expect(
      within(empty).getByRole('button', { name: 'About No library tool fits' }),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('draws the clearing in plan and section with its dimensions; a drag stores one offset; axe', async () => {
    const t = await renderDrawing()
    const dims = await waitFor(() => {
      const d = t.sheet.querySelectorAll('[data-dim]')
      expect(d.length).toBeGreaterThan(0)
      return d
    })
    expect(within(t.sheet).getByTestId('drawing-plan')).toBeInTheDocument()
    expect(within(t.sheet).getByTestId('drawing-section')).toBeInTheDocument()
    const keys = [...t.sheet.querySelectorAll('g[data-dim]')].map((g) => g.getAttribute('data-dim'))
    expect(keys.some((k) => k!.endsWith('.stepover'))).toBe(true)
    expect(keys.some((k) => k!.endsWith('.depth'))).toBe(true)
    expect(within(t.sheet).getByText('Pocket 1')).toBeInTheDocument()
    expect(dims.length).toBeGreaterThan(0)
    await expectNoAxeViolations()

    // a press without movement selects, writes nothing
    const g = t.sheet.querySelector('g[data-dim$=".depth"]')!
    fireEvent.pointerDown(g, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerUp(g, { pointerId: 1, clientX: 101, clientY: 100 })
    await waitFor(() => expect(g).toHaveAttribute('data-state', 'selected'))
    expect(t.updates()).toHaveLength(0)

    // a drag: one `drawing` write; the op stores it, nothing goes pending
    const frame = g.closest('[tabindex="0"]')!
    fireEvent.pointerDown(g, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(frame, { pointerId: 1, clientX: 80, clientY: 110 })
    fireEvent.pointerMove(frame, { pointerId: 1, clientX: 60, clientY: 120 })
    fireEvent.pointerUp(frame, { pointerId: 1, clientX: 60, clientY: 120 })
    await waitFor(() => expect(t.updates()).toHaveLength(1))
    const key = g.getAttribute('data-dim')!
    expect(t.updates()[0]!.args).toEqual({
      planId: t.planId,
      planOperationId: t.op.id,
      drawing: { [key]: [expect.any(Number), expect.any(Number)] },
    })
    await waitFor(() => expect(t.opNow().drawing?.[key]).toBeDefined())
    await waitFor(() =>
      expect(t.sheet.querySelector(`g[data-dim="${key}"]`)).toHaveAttribute('data-stored'),
    )
  })

  it('a double-click on a value edits its param; Escape cancels; the list edits by keyboard', async () => {
    const t = await renderDrawing()
    const g = await waitFor(() => {
      const e = t.sheet.querySelector('g[data-dim$=".stepover"]')
      expect(e).not.toBeNull()
      return e!
    })
    expect(g).toHaveAttribute('data-editable')
    fireEvent.doubleClick(g)
    const input = await within(t.sheet).findByRole('textbox', { name: 'Stepover' })
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(within(t.sheet).queryByRole('textbox')).toBeNull())
    expect(t.updates()).toHaveLength(0)
    expect(input).not.toBeInTheDocument()

    // the accessible list: Enter on a dimension opens the same editor
    const list = within(t.sheet).getByRole('list', { name: 'Dimensions' })
    await t.user.click(within(list).getByRole('button', { name: /^Stepover / }))
    expect(await within(t.sheet).findByRole('textbox', { name: 'Stepover' })).toHaveFocus()
    // typed into the focused editor (a click would land under the stubbed layout)
    await t.user.keyboard('{Control>}a{/Control}2.5{Enter}')
    await waitFor(() => expect(t.updates()).toHaveLength(1))
    expect(t.updates()[0]!.args).toMatchObject({
      passes: [{ feeds: { overrides: { stepover: '2.5 mm' } } }],
    })
    await waitFor(() => expect(within(t.sheet).queryByRole('textbox')).toBeNull())
    await expectNoAxeViolations()
  })

  it('a dragged dimension goes back to its rule position from its context menu (one write)', async () => {
    const t = await renderDrawing()
    const g = await waitFor(() => {
      const e = t.sheet.querySelector('g[data-dim$=".depth"]')
      expect(e).not.toBeNull()
      return e!
    })
    const key = g.getAttribute('data-dim')!
    // at its rule position the reset is disabled, with its reason
    fireEvent.contextMenu(g, { clientX: 100, clientY: 100 })
    const idle = await screen.findByRole('menuitem', { name: /Reset position/ })
    expect(idle).toHaveAttribute('aria-disabled', 'true')
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    const frame = g.closest('[tabindex="0"]')!
    fireEvent.pointerDown(g, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(frame, { pointerId: 1, clientX: 60, clientY: 120 })
    fireEvent.pointerUp(frame, { pointerId: 1, clientX: 60, clientY: 120 })
    await waitFor(() => expect(t.opNow().drawing?.[key]).toBeDefined())
    await waitFor(() =>
      expect(t.sheet.querySelector(`g[data-dim="${key}"]`)).toHaveAttribute('data-stored'),
    )
    fireEvent.contextMenu(t.sheet.querySelector(`g[data-dim="${key}"]`)!, {
      clientX: 60,
      clientY: 120,
    })
    const reset = await screen.findByRole('menuitem', { name: 'Reset position' })
    expect(reset).not.toHaveAttribute('aria-disabled')
    await expectNoAxeViolations()
    await t.user.click(reset)
    await waitFor(() => expect(t.updates()).toHaveLength(2))
    expect(t.updates()[1]!.args).toEqual({
      planId: t.planId,
      planOperationId: t.op.id,
      drawing: { [key]: null },
    })
    await waitFor(() => expect(t.opNow().drawing?.[key]).toBeUndefined())
    await waitFor(() =>
      expect(t.sheet.querySelector(`g[data-dim="${key}"]`)).not.toHaveAttribute('data-stored'),
    )
    // the accessible list offers the reset only while a dimension is moved
    const list = within(t.sheet).getByRole('list', { name: 'Dimensions' })
    expect(within(list).queryByRole('button', { name: /^Reset position/ })).toBeNull()
  })

  it('AC6: an adaptive pass’s engagement overlay: toggle, bands, legend; offset has none; axe', async () => {
    const t = await renderDrawing({ adaptive: true })
    const toggle = await within(t.sheet).findByRole('button', { name: 'Engagement' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(within(t.sheet).queryByTestId('drawing-engagement')).toBeNull()
    await t.user.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    const layer = await within(t.sheet).findByTestId('drawing-engagement')
    const drawn = [...layer.querySelectorAll('path[data-band]')].filter(
      (p) => (p.getAttribute('d') ?? '') !== '',
    )
    expect(drawn.length).toBeGreaterThan(0)
    const legend = within(t.sheet).getByRole('group', { name: 'Engagement' })
    expect(within(legend).getByText(/^Engagement · limit \d+°$/)).toBeInTheDocument()
    const rows = within(legend).getAllByRole('listitem')
    expect(rows.map((r) => r.getAttribute('data-band'))).toEqual([
      'light',
      'under',
      'atLimit',
      'over',
    ])
    // the shares add up to the whole cut (each rounded)
    const pcts = rows.map((r) =>
      Number(/(\d+) % of the cut/.exec(r.getAttribute('aria-label')!)![1]),
    )
    expect(Math.abs(pcts.reduce((a, b) => a + b, 0) - 100)).toBeLessThanOrEqual(2)
    await expectNoAxeViolations()
    // off again: the layer and legend go
    await t.user.click(toggle)
    expect(within(t.sheet).queryByTestId('drawing-engagement')).toBeNull()
    expect(within(t.sheet).queryByRole('group', { name: 'Engagement' })).toBeNull()
  })

  it('PW16: Explain names the entries, arrows the feed, chains the stepovers; legend; axe', async () => {
    const t = await renderDrawing()
    const toggle = await within(t.sheet).findByRole('button', { name: 'Explain' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(within(t.sheet).queryByTestId('drawing-explain')).toBeNull()
    await t.user.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    const layer = await within(t.sheet).findByTestId('drawing-explain')
    expect(layer.querySelectorAll('[data-entry]').length).toBeGreaterThan(0)
    expect(layer.querySelectorAll('path[transform*="rotate"]').length).toBeGreaterThan(0)
    expect(within(t.sheet).getByTestId('drawing-explain-stepovers')).toBeInTheDocument()
    const legend = within(t.sheet).getByRole('group', { name: 'Explain' })
    expect(within(legend).getByText(/^\d+ stepovers?$/)).toBeInTheDocument()
    expect(
      within(legend).getAllByText(/^(Helix|Ramp|Plunge|Lead-in|Lead-out): \d+$/).length,
    ).toBeGreaterThan(0)
    await expectNoAxeViolations()
    await t.user.click(toggle)
    expect(within(t.sheet).queryByTestId('drawing-explain')).toBeNull()
    expect(within(t.sheet).queryByRole('group', { name: 'Explain' })).toBeNull()
  })

  it('PW16: turning Show why on turns Explain on', async () => {
    const t = await renderDrawing()
    const toggle = await within(t.sheet).findByRole('button', { name: 'Explain' })
    act(() =>
      t.shell.settings.setState({
        settings: { ...t.shell.settings.getState().settings, showWhy: true },
      }),
    )
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'))
    expect(within(t.sheet).getByTestId('drawing-explain')).toBeInTheDocument()
  })

  it('AC6: offset clearing offers no engagement overlay', async () => {
    const t = await renderDrawing()
    await waitFor(() => expect(t.sheet.querySelectorAll('[data-dim]').length).toBeGreaterThan(0))
    expect(within(t.sheet).queryByRole('button', { name: 'Engagement' })).toBeNull()
  })
})

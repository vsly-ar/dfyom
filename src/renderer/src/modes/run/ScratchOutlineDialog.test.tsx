// @module-tag heavy
// Scratch outline (SO4) in the app against the fake bridge (the quick cut check answered by the
// real generator): the Probing tab's button waits for the work zero; the dialog takes the plan
// setup's stock and the tool in the spindle (Q189) with its feeds (the calculator's at the
// scratch's cut, capped at the preset), checks the `outline` quick cut 0.2 s after a change and
// previews it in the 3D view, shows the summary as labels and chips (groove, start corner, Z0
// below the stock top), Scratch runs it and offers Scratch again; no tool: Scratch waits; axe.
// SO6: Trace first jogs along the scratch's loop at the trace height (the start corner, each
// corner, back); with the setup's stock map the check and the start take it (Follow the surface
// map, on for a complete map; unticked: none), the Surface row says what it followed or "No map".
// Spec: docs/plans/proposal-scratch-outline.md#the-scratch-dialog
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { flat6, planSetup } from '../../../../core/plan/plan.fixture'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { HeightMap } from '../../../../core/post/height-map'
import { quickCutProgram, type QuickCutSpecInput } from '../../../../core/run/quick-cuts'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { CallReply } from '../../../../shared/preload-api'
import { DEFAULT_SETTINGS, type SurfaceMapRecord } from '../../../../shared/settings'
import { expectOk } from '../../../../shared/testing/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { cssRule } from '../../test/css'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { NO_PLAN, runStoreOf } from './run-store'

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const envelope = { travel: [800, 600, 100] as const, homingMask: 0, pullOff: 1, softLimits: true }
type V3 = [number, number, number]

async function renderRun(opts: { zero?: boolean } = {}) {
  const s = await planSetup()
  const planId = await s.create()
  const setupId = s.plan(planId).setups[0]!.id
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  let status: RunStatus = closedStatus()
  const push = (patch: Partial<RunStatus>) => {
    status = { ...status, ...patch }
    act(() => bridge.emitRunStatus(status))
  }
  const wco: V3 = opts.zero === false ? [0, 0, 0] : [-250, -150, -80]
  const at = (mpos: V3) =>
    push({ state: 'Idle', mpos, wpos: [mpos[0] - wco[0], mpos[1] - wco[1], mpos[2] - wco[2]] })
  bridge.handle('run.status.get', () => ok(status))
  bridge.handle('run.connection.open', () => {
    queueMicrotask(() =>
      push({ connection: { state: 'open', target: 'virtual', timeScale: 1 }, state: 'Alarm' }),
    )
    return ok({})
  })
  bridge.handle('run.machine.home', () => {
    queueMicrotask(() => {
      push({ homed: true, envelope: { ...envelope, travel: [...envelope.travel] }, workZero: wco })
      // the spindle 2 mm right of and 3 mm in front of the work zero's corner, 5 above
      at([-248, -153, -75])
    })
    return ok({ jobId: 'home-1' })
  })
  // the check: the real program and its summary; the travel checked
  // SO6: jogs arrive at once (the trace's steps)
  bridge.handle('run.machine.jog', (args) => {
    at([...(args as { to: V3 }).to] as V3)
    return ok({})
  })
  bridge.handle('run.quickCut.check', (args) => {
    const a = args as { cut: QuickCutSpecInput; surfaceMap?: HeightMap & { maxRange?: number } }
    const r = quickCutProgram(a.cut, {
      generator: 'test',
      ...(a.surfaceMap === undefined ? {} : { heightMap: { map: a.surfaceMap } }),
    })
    if (r.isErr()) return { ok: false, error: r.unwrapErr().toJSON() } as CallReply
    const p = r.unwrap()
    return ok({
      lines: p.lines,
      summary: p.summary,
      warnings: p.warnings,
      findings: [],
      travelChecked: true,
    })
  })
  bridge.handle('run.quickCut.start', () => ok({ jobId: 'qc-1' }))
  bridge.handle('job.get', () => ok({ state: 'running', progress: { done: 3, total: 12 } }))
  bridge.handle('job.wait', () => ok({ state: 'finished', outcome: { ok: true, value: {} } }))
  const shell = createShell(bridge)
  shell.ui.getState().setMode('run')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const dock = () => screen.getByRole('region', { name: 'Dock' })
  await within(nav()).findByRole('button', { name: 'Connect' })
  await r.user.click(within(nav()).getByRole('radio', { name: 'Simulation' }))
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  await r.user.click(within(nav()).getByRole('button', { name: 'Connect' }))
  await screen.findByRole('group', { name: 'Machine' })
  await r.user.click(within(nav()).getByRole('button', { name: 'Home' }))
  await within(screen.getByRole('group', { name: 'Machine' })).findByText('Idle')
  /** SO6: a stock map of the setup in app settings. */
  const withMap = (record: SurfaceMapRecord) =>
    act(() =>
      bridge.emitSettings({
        ...DEFAULT_SETTINGS,
        surfaceMaps: { [`${planId}/${setupId}`]: record },
      }),
    )
  return {
    ...r,
    s,
    bridge,
    setupId,
    nav,
    dock,
    at,
    push,
    callsOf,
    withMap,
    store: () => runStoreOf(bridge),
  }
}

const dialog = () => screen.getByRole('dialog', { name: 'Scratch outline' })
type Cut = Extract<QuickCutSpecInput, { kind: 'outline' }>
const lastCut = (t: { callsOf: (n: string) => unknown[] }) =>
  (t.callsOf('run.quickCut.check').at(-1) as { cut: Cut } | undefined)?.cut

describe('Scratch outline dialog (SO4)', () => {
  it('waits for the work zero in the Probing tab', async () => {
    const t = await renderRun({ zero: false })
    const button = within(t.dock()).getByRole('button', { name: 'Scratch outline…' })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(/Set the X\/Y zero first/)
  })

  it('the stock outline with the tool in the spindle: checked, previewed, scratched, again', async () => {
    const t = await renderRun()
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    const d = dialog()
    // the tool in the spindle (the setup's first tool, Q189) is chosen; its feeds are filled
    expect(within(d).getByRole('combobox', { name: 'Tool' })).toHaveTextContent(/in the spindle/)
    await waitFor(() => expect(lastCut(t)).toBeDefined())
    const cut = lastCut(t)!
    expect(cut).toMatchObject({ kind: 'outline', depth: 0.1 })
    expect(cut).not.toHaveProperty('top')
    // the stock 100 × 60 inset by the gap and half the groove; the start at the corner nearest
    // the spindle (front left), counter-clockwise
    const r = 1 + 6 / 2
    expect(cut.paths).toHaveLength(1)
    expect(cut.paths[0]!.closed).toBe(true)
    expect(cut.paths[0]!.points).toEqual([
      [r, r],
      [100 - r, r],
      [100 - r, 60 - r],
      [r, 60 - r],
    ])
    // feeds capped at the tool's preset (SOQ9), its spindle speed and plunge
    const preset = flat6().presets[0]!
    const mm = (q: QuantityDTO) => expectOk(Quantity.fromDTO(q)).canonical
    expect(cut.feedRate).toBeGreaterThan(0)
    expect(cut.feedRate).toBeLessThanOrEqual(mm(preset.feedRate) + 1e-6)
    expect(cut.spindleSpeed).toBeCloseTo(mm(preset.spindleSpeed), 0)
    // the 3D view previews the program
    await waitFor(() => expect(t.store().getState().quickCutPreview?.length).toBeGreaterThan(5))
    // the summary: labels and chips
    expect(await within(d).findByText('Groove')).toBeVisible()
    expect(within(d).getByText(`X ${r.toFixed(3)} Y ${r.toFixed(3)} mm`)).toBeVisible()
    // DF636: sizes at their own digits, the gap with its unit; coordinates with the minus sign
    expect(within(d).getByText('Stock 100 × 60 mm · gap 1 mm')).toBeVisible()
    expect(within(d).getByText('6 mm')).toBeVisible()
    expect(within(d).getByText('Z −0.100 mm')).toBeVisible()
    expect(within(d).queryByText('Below the top')).toBeNull()
    const scratch = within(d).getByRole('button', { name: 'Scratch' })
    await waitFor(() => expect(scratch).toBeEnabled())
    await expectNoAxeViolations(t.container)
    await t.user.click(scratch)
    await waitFor(() => expect(t.callsOf('run.quickCut.start')).toHaveLength(1))
    expect((t.callsOf('run.quickCut.start')[0] as { cut: Cut }).cut).toEqual(lastCut(t))
    expect(await within(d).findByRole('button', { name: 'Scratch again' })).toBeVisible()
    expect(within(d).getByText('Done')).toBeVisible()
  })

  it('without a machine the feeds are the preset’s: the calculator is not asked (DF1497)', async () => {
    const t = await renderRun()
    await act(async () => {
      expectOk(
        await t.s.d.dispatch(
          'library.machine.remove',
          { id: t.s.machineId, confirm: true, revision: 1 },
          { kind: 'ui', id: 'test' },
        ),
      )
      t.bridge.emitLibraryChange({ kind: 'machine', id: t.s.machineId, change: 'removed' })
    })
    act(() => t.store().setState({ planId: NO_PLAN, machineId: undefined }))
    await waitFor(() => expect(t.store().getState().machineId).toBeUndefined())
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    await t.user.click(within(dialog()).getByRole('combobox', { name: 'Tool' }))
    await t.user.click((await screen.findAllByRole('option', { name: /flat/i }))[0]!)
    expect(within(dialog()).getByRole('textbox', { name: 'Feed' })).not.toHaveValue('')
    expect(t.callsOf('feedsSpeeds.suggest')).toHaveLength(0)
  })

  it('a plan without a machine: no suggestion, Scratch names the missing feeds, typed ones start it (DF1509)', async () => {
    const t = await renderRun()
    expect(t.s.plan(t.store().getState().planId!).machine).toBeUndefined()
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    const d = dialog()
    const go = within(d).getByRole('button', { name: 'Scratch' })
    const suggest = within(d).getByRole('button', { name: 'Suggest feeds' })
    expect(suggest).toBeDisabled()
    expect(suggest).toHaveAccessibleDescription(/spindle speed and feed limits/)
    expect(within(d).getByText('No machine')).toBeVisible()
    const fields = ['Spindle (rpm)', 'Feed', 'Plunge'].map((name) =>
      within(d).getByRole('textbox', { name }),
    )
    // the tool's own preset still fills them
    for (const field of fields) expect(field).not.toHaveValue('')
    for (const field of fields) await t.user.clear(field)
    expect(within(d).getByText('No feeds')).toBeVisible()
    expect(go).toBeDisabled()
    expect(go).toHaveAccessibleDescription('Enter the spindle speed, feed and plunge first.')
    for (const [i, value] of ['12000', '500', '150'].entries()) await t.user.type(fields[i]!, value)
    await waitFor(() => expect(go).toBeEnabled())
    expect(t.callsOf('feedsSpeeds.suggest')).toHaveLength(0)
  })

  it('stays inside its width: the feeds on one row, footers that wrap beside Stop (DF632)', async () => {
    // UX audit 2026-12-12 H3: the dialog grew past the window; jsdom has no layout, so the
    // structure and the rules that keep it narrow (the e2e measures it at 1280 × 800)
    const t = await renderRun()
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    const d = dialog()
    const row = within(d).getByRole('textbox', { name: 'Spindle (rpm)' }).closest('[data-cols]')
    expect(row).toHaveAttribute('data-cols', '3')
    for (const name of ['Feed', 'Plunge'])
      expect(row).toContainElement(within(d).getByRole('textbox', { name }))
    // Stop at the start edge, the actions after it, Scratch (the primary) last
    const stop = within(d).getByRole('button', { name: 'Stop' })
    const actions = within(d).getByRole('button', { name: 'Scratch' }).parentElement!
    expect(actions.lastElementChild).toBe(within(d).getByRole('button', { name: 'Scratch' }))
    expect(actions).toContainElement(within(d).getByRole('button', { name: 'Close' }))
    expect(stop.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const css = 'src/renderer/src/modes/run/Run.module.css'
    expect(cssRule(css, '.dialogFooter')).toMatchObject({ 'flex-wrap': 'wrap', 'min-width': '0' })
    expect(cssRule(css, '.dialogActions')).toMatchObject({
      flex: '1 1 12rem',
      'flex-wrap': 'wrap',
      'justify-content': 'flex-end',
    })
    expect(cssRule(css, ".quickCutsGrid[data-cols='3']")).toMatchObject({
      'grid-template-columns': 'repeat(3, minmax(0, 1fr))',
    })
  })

  it('Z0 on a lower surface: the cut counts from the stock top (Z = −s − depth), a chip says so', async () => {
    const t = await renderRun()
    t.push({ zeroLevel: -12 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    await waitFor(() => expect(lastCut(t)?.top).toBe(12))
    expect(await within(dialog()).findByText('Below the top')).toBeVisible()
    expect(within(dialog()).getByText('Z 11.900 mm')).toBeVisible()
  })

  it('no part outline: Part and Both disabled with a chip saying why (DF649)', async () => {
    // UX audit 2026-12-12 L3: the segments were disabled without a visible reason
    const t = await renderRun()
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    const d = dialog()
    const group = within(d).getByRole('radiogroup', { name: 'Outline' })
    for (const name of ['Part', 'Both']) {
      const option = within(group).getByRole('radio', { name })
      expect(option).toBeDisabled()
      expect(option).toHaveAccessibleDescription(/No through outside profile left to cut/)
    }
    expect(within(group).getByRole('radio', { name: 'Stock' })).not.toHaveAccessibleDescription()
    expect(within(d).getByText('No part outline')).toBeVisible()
  })

  it('a scratch done shows "Scratched hh:mm" in Probing until the work zero changes (DF649)', async () => {
    const t = await renderRun()
    const probing = () => within(t.dock())
    expect(probing().queryByText(/^Scratched /)).toBeNull()
    await t.user.click(probing().getByRole('button', { name: 'Scratch outline…' }))
    const d = dialog()
    const scratch = within(d).getByRole('button', { name: 'Scratch' })
    await waitFor(() => expect(scratch).toBeEnabled())
    await t.user.click(scratch)
    await within(d).findByRole('button', { name: 'Scratch again' })
    await t.user.click(within(d).getByRole('button', { name: 'Close' }))
    expect(probing().getByText(/^Scratched \d\d:\d\d$/)).toBeVisible()
    // another zero: the line no longer shows where this zero is
    t.push({ workZero: [-240, -150, -80] })
    await waitFor(() => expect(probing().queryByText(/^Scratched /)).toBeNull())
  })

  it('no tool: Other without a Ø, Scratch waits with its reason', async () => {
    const t = await renderRun()
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    const d = dialog()
    await t.user.click(within(d).getByRole('combobox', { name: 'Tool' }))
    await t.user.click(await screen.findByRole('option', { name: 'Other end mill (type its Ø)' }))
    const scratch = within(d).getByRole('button', { name: 'Scratch' })
    expect(scratch).toBeDisabled()
    expect(scratch).toHaveAccessibleDescription('Choose the tool in the spindle first.')
    await t.user.type(within(d).getByRole('textbox', { name: 'Tool Ø' }), '3')
    await waitFor(() => expect(lastCut(t)?.tool.diameter).toBe(3))
  })
})

/** A 5 × 4 map over the 100 × 60 stock, tilted 0.3 mm along X, taken at the live G54. */
const MAP: SurfaceMapRecord = {
  date: '2026-12-12T10:00:00.000Z',
  probe: 'touchPlate',
  margin: 5,
  setupId: '',
  origin: [5, 5],
  spacing: [22.5, 50 / 3],
  cols: 5,
  rows: 4,
  z: Array.from({ length: 20 }, (_, i) => 0.3 * (((i % 5) * 22.5 + 5) / 100)),
  workZero: [-250, -150],
}

describe('Scratch outline dialog: Trace first and the surface map (SO6)', () => {
  it('Trace first jogs to the start corner and around the scratch loop at the trace height', async () => {
    const t = await renderRun()
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    const d = dialog()
    await waitFor(() => expect(lastCut(t)).toBeDefined())
    const trace = within(d).getByRole('button', { name: 'Trace first' })
    await waitFor(() => expect(trace).toBeEnabled())
    await t.user.click(trace)
    expect(await within(d).findByText('Traced')).toBeVisible()
    const jogs = t.callsOf('run.machine.jog') as { to: V3 }[]
    const xy = jogs.map((j) => [j.to[0] + 250, j.to[1] + 150])
    const r = 4
    // the approach: up (X/Y unchanged), then over the start corner; around and back to it
    expect(xy.slice(-5)).toEqual([
      [r, r],
      [100 - r, r],
      [100 - r, 60 - r],
      [r, 60 - r],
      [r, r],
    ])
    const z = jogs.at(-1)!.to[2]
    // above the stock top (Z0 at machine Z −80), at least the 2 mm minimum
    expect(z).toBeGreaterThanOrEqual(-80 + 2)
    expect(jogs.slice(-5).every((j) => j.to[2] === z)).toBe(true)
    // no cut: the program was not started
    expect(t.callsOf('run.quickCut.start')).toHaveLength(0)
    await expectNoAxeViolations(t.container)
  })

  it('no stock map: the Surface row says so, nothing sent', async () => {
    const t = await renderRun()
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    expect(await within(dialog()).findByText('No map')).toBeVisible()
    expect(within(dialog()).queryByRole('checkbox', { name: 'Follow the surface map' })).toBeNull()
    expect(t.callsOf('run.quickCut.check').at(-1)).not.toHaveProperty('surfaceMap')
  })

  it('a stock map: followed by the check and the start, the Surface row with its |dz|; unticked: none', async () => {
    const t = await renderRun()
    t.withMap({ ...MAP, setupId: t.setupId })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    const d = dialog()
    const box = await within(d).findByRole('checkbox', { name: 'Follow the surface map' })
    expect(box).toBeChecked()
    await waitFor(() =>
      expect(t.callsOf('run.quickCut.check').at(-1)).toHaveProperty('surfaceMap.cols', 5),
    )
    expect(await within(d).findByText(/^Map ± 0\.2\d\d mm$/)).toBeVisible()
    const scratch = within(d).getByRole('button', { name: 'Scratch' })
    await waitFor(() => expect(scratch).toBeEnabled())
    await t.user.click(scratch)
    await waitFor(() => expect(t.callsOf('run.quickCut.start')).toHaveLength(1))
    expect(t.callsOf('run.quickCut.start')[0]).toHaveProperty('surfaceMap.workZero', [-250, -150])
    await within(d).findByRole('button', { name: 'Scratch again' })
    await t.user.click(box)
    await waitFor(() =>
      expect(t.callsOf('run.quickCut.check').at(-1)).not.toHaveProperty('surfaceMap'),
    )
    expect(await within(d).findByText('Map not followed')).toBeVisible()
  })
})

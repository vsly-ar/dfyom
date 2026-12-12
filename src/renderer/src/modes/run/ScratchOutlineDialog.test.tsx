// @module-tag heavy
// Scratch outline (SO4) in the app against the fake bridge (the quick cut check answered by the
// real generator): the Probing tab's button waits for the work zero; the dialog takes the plan
// setup's stock and the tool in the spindle (Q189) with its feeds (the calculator's at the
// scratch's cut, capped at the preset), checks the `outline` quick cut 0.2 s after a change and
// previews it in the 3D view, shows the summary as labels and chips (groove, start corner, Z0
// below the stock top), Scratch runs it and offers Scratch again; no tool: Scratch waits; axe.
// Spec: docs/plans/proposal-scratch-outline.md#the-scratch-dialog
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { flat6, planSetup } from '../../../../core/plan/plan.fixture'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { quickCutProgram, type QuickCutSpecInput } from '../../../../core/run/quick-cuts'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { CallReply } from '../../../../shared/preload-api'
import { expectOk } from '../../../../shared/testing/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runStoreOf } from './run-store'

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const envelope = { travel: [800, 600, 100] as const, homingMask: 0, pullOff: 1, softLimits: true }
type V3 = [number, number, number]

async function renderRun(opts: { zero?: boolean } = {}) {
  const s = await planSetup()
  await s.create()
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
  bridge.handle('run.quickCut.check', (args) => {
    const r = quickCutProgram((args as { cut: QuickCutSpecInput }).cut, { generator: 'test' })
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
  return { ...r, s, nav, dock, at, push, callsOf, store: () => runStoreOf(bridge) }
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
    expect(within(d).getByText(/^Stock 100\.000 × 60\.000 mm · gap/)).toBeVisible()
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

  it('Z0 on a lower surface: the cut counts from the stock top (Z = −s − depth), a chip says so', async () => {
    const t = await renderRun()
    t.push({ zeroLevel: -12 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Scratch outline…' }))
    await waitFor(() => expect(lastCut(t)?.top).toBe(12))
    expect(await within(dialog()).findByText('Below the top')).toBeVisible()
    expect(within(dialog()).getByText('Z 11.900 mm')).toBeVisible()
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

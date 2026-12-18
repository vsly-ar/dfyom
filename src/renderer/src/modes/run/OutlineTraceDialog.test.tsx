// @module-tag heavy
// Trace outline (hardening DF172 R3, OT1) in the app against the fake bridge: the pre-flight's
// Outline row and its gate, the trace dialog (shape, height, the steps, Go), the jogs it sends,
// Stop → "Stopped at", Trace again, Back to Start run? (the check runs again); axe. OT2: the
// outline published for the 3D view, the "Trace start" chip, the Probing tab's "Trace outline…".
// Spec: docs/modes/run-tool-setter-outline.md#r3--trace-outline-in-the-pre-flight, #tests-plan
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { cssRule } from '../../test/css'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runStoreOf } from './run-store'

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const envelope = {
  travel: [800, 600, 100] as [number, number, number],
  homingMask: 0,
  pullOff: 1,
  softLimits: true,
}
/** G54 (machine): the stock top is machine Z −60. */
const G54: [number, number, number] = [-300, -200, -60]
/** A triangle-ish hull and its rectangle (work mm). */
const outline = {
  hull: [
    [0, 0],
    [40, 0],
    [20, 30],
  ],
  rect: [
    [0, 0],
    [40, 0],
    [40, 30],
    [0, 30],
  ],
}

async function renderRun(opts: { outline?: typeof outline } = {}) {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  let status: RunStatus = closedStatus()
  const push = (patch: Partial<RunStatus>) => {
    status = { ...status, ...patch }
    act(() => bridge.emitRunStatus(status))
  }
  bridge.handle('run.status.get', () => ok(status))
  bridge.handle('run.connection.open', () => {
    queueMicrotask(() =>
      push({ connection: { state: 'open', target: 'virtual', timeScale: 1 }, state: 'Alarm' }),
    )
    return ok({})
  })
  let checkReply: (() => CallReply) | undefined
  bridge.handle(
    'run.job.check',
    () =>
      checkReply?.() ??
      ok({ setupId: s.plan(planId).setups[0]!.id, findings: [], outline: opts.outline ?? outline }),
  )
  bridge.handle('run.machine.jog', () => ok({}))
  bridge.handle('run.machine.jogCancel', () => ok({}))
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
  await r.user.click(within(nav()).getByRole('button', { name: 'Connect' }))
  await screen.findByRole('group', { name: 'Machine' })
  push({
    state: 'Idle',
    homed: true,
    envelope,
    workZero: G54,
    mpos: [G54[0] + 5, G54[1] + 5, -55],
    wpos: [5, 5, 5],
  })
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  return {
    ...r,
    nav,
    dock,
    push,
    callsOf,
    run: () => runStoreOf(bridge),
    /** The next `run.job.check` replies (default: the outline). */
    onCheck: (reply: (() => CallReply) | undefined) => (checkReply = reply),
  }
}

type T = Awaited<ReturnType<typeof renderRun>>

const preflight = () => screen.getByRole('dialog', { name: 'Start run?' })
const dialog = () => screen.getByRole('dialog', { name: 'Trace job outline' })
const steps = () =>
  within(within(dialog()).getByRole('list', { name: 'Steps' })).getAllByRole('listitem')
const height = () =>
  within(dialog()).getByRole('textbox', { name: 'Height above the stock top' }) as HTMLInputElement

async function openPreflight(t: T) {
  const inspector = screen.getByRole('complementary', { name: 'Inspector' })
  await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
  return preflight()
}

async function openTrace(t: T) {
  const pre = await openPreflight(t)
  const button = await within(pre).findByRole('button', { name: 'Trace job outline…' })
  await waitFor(() => expect(button).toBeEnabled())
  await t.user.click(button)
  return dialog()
}

describe('Trace outline (DF172 OT1)', () => {
  it('the pre-flight row offers the trace once the check returned the outline', async () => {
    const t = await renderRun()
    const pre = await openPreflight(t)
    expect(within(pre).getByText('Outline')).toBeVisible()
    expect(
      within(pre).getByText(
        /^Trace where the job cuts, spindle off, at Z \d+\.\d{3} mm above the stock top\.$/,
      ),
    ).toBeVisible()
    const button = within(pre).getByRole('button', { name: 'Trace job outline…' })
    await waitFor(() => expect(button).toBeEnabled())
    // DF704: the button spans both columns at the end edge, never wider than the values' column
    const action = button.closest('[data-outline-action]')!
    expect(action.tagName).toBe('DD')
    expect(action.previousElementSibling).toHaveAttribute('data-outline-row')
    expect(
      cssRule('src/renderer/src/modes/run/Run.module.css', `.${action.className}`),
    ).toMatchObject({
      'grid-column': '1 / -1',
      'justify-items': 'end',
    })
    await expectNoAxeViolations()
    // the gate: a spindle reported on disables it with the reason
    t.push({ spindle: 12000 })
    await waitFor(() => expect(button).toBeDisabled())
    expect(button).toHaveAccessibleDescription('Stop the spindle first.')
  })

  it('a program without cutting moves says so; nothing to trace', async () => {
    const t = await renderRun({ outline: { hull: [], rect: [] } })
    const pre = await openPreflight(t)
    await within(pre).findAllByText('The program has no cutting moves.')
    expect(within(pre).getByRole('button', { name: 'Trace job outline…' })).toBeDisabled()
  })

  it('closes the pre-flight; the shape, height and steps; Go sends the jogs; Back reopens the pre-flight', async () => {
    const t = await renderRun()
    await openTrace(t)
    expect(screen.queryByRole('dialog', { name: 'Start run?' })).toBeNull()
    const h = Number(height().value)
    expect(h).toBeGreaterThanOrEqual(2)
    const z = (-60 + h).toFixed(3)
    const zWork = h.toFixed(3)
    // up to the trace height, to the nearest corner (0, 0), around the hull
    expect(steps().map((li) => li.textContent)).toEqual([
      `1 · Up to Z ${zWork}`,
      '2 · To the start corner X 0.000 Y 0.000',
      '3 · Around the outline, 3 corners, 112.111 mm',
    ])
    expect(within(dialog()).getByText(/^The bit’s centre follows the outermost cut/)).toBeVisible()
    // the rectangle
    await t.user.click(within(dialog()).getByRole('radio', { name: 'Rectangle' }))
    expect(steps()[2]).toHaveTextContent('Around the outline, 4 corners, 140.000 mm')
    await t.user.click(within(dialog()).getByRole('radio', { name: 'Hull' }))
    // under 2 mm: refused
    await t.user.clear(height())
    await t.user.type(height(), '1')
    expect(within(dialog()).getAllByText('At least 2.000 mm above the stock top.')[0]).toBeVisible()
    expect(within(dialog()).getByRole('button', { name: 'Go' })).toBeDisabled()
    await t.user.clear(height())
    await t.user.type(height(), zWork)
    await expectNoAxeViolations()
    await t.user.click(within(dialog()).getByRole('button', { name: 'Go' }))
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(5))
    const tos = t.callsOf('run.machine.jog').map((a) => (a as { to: number[] }).to)
    expect(tos).toEqual([
      [-295, -195, Number(z)],
      [-300, -200, Number(z)],
      [-260, -200, Number(z)],
      [-280, -170, Number(z)],
      [-300, -200, Number(z)],
    ])
    // the machine jogs and comes back to the start corner
    t.push({ state: 'Jog', mpos: [-280, -170, Number(z)], wpos: [20, 30, h] })
    t.push({ state: 'Idle', mpos: [-300, -200, Number(z)], wpos: [0, 0, h] })
    await within(dialog()).findByText('Back at the start: the trace is done.')
    expect(within(dialog()).getByRole('button', { name: 'Trace again' })).toBeEnabled()
    const back = within(dialog()).getByRole('button', { name: 'Back to Start run?' })
    expect(back).toHaveFocus()
    const checks = t.callsOf('run.job.check').length
    await t.user.click(back)
    expect(screen.queryByRole('dialog', { name: 'Trace job outline' })).toBeNull()
    expect(preflight()).toBeVisible()
    // the checks run again (the work zero may have changed meanwhile)
    await waitFor(() => expect(t.callsOf('run.job.check').length).toBeGreaterThan(checks))
  })

  it('Stop short: "Stopped at", Go starts again from the nearest corner; Close cancels a trace', async () => {
    const t = await renderRun()
    await openTrace(t)
    await t.user.click(within(dialog()).getByRole('button', { name: 'Go' }))
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(5))
    // the footer's Stop cancels the jogs: the machine stops between corners
    t.push({ state: 'Jog', mpos: [-270, -200, -50], wpos: [30, 0, 10] })
    t.push({ state: 'Idle', mpos: [-262, -200, -50], wpos: [38, 0, 10] })
    await within(dialog()).findByText(
      'Stopped at X 38.000 Y 0.000 Z 10.000 (work). Go starts again from the nearest corner.',
    )
    // from (38, 0) the nearest corner is (40, 0): no Z step, along to it and around
    expect(steps()[0]).toHaveTextContent('1 · To the start corner X 40.000 Y 0.000')
    await t.user.click(within(dialog()).getByRole('button', { name: 'Go' }))
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(9))
    await t.user.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    expect(screen.queryByRole('dialog', { name: 'Trace job outline' })).toBeNull()
  })
})

describe('Trace outline polish (DF172 OT2)', () => {
  it('the 3D view gets the hull at the default height with the pre-flight, then the chosen shape and height', async () => {
    const t = await renderRun()
    expect(t.run().getState().outlinePreview).toBeUndefined()
    const pre = await openPreflight(t)
    const button = await within(pre).findByRole('button', { name: 'Trace job outline…' })
    await waitFor(() => expect(t.run().getState().outlinePreview?.points).toEqual(outline.hull))
    const first = t.run().getState().outlinePreview!.height
    expect(first).toBeGreaterThanOrEqual(2)
    await waitFor(() => expect(button).toBeEnabled())
    await t.user.click(button)
    // the trace dialog keeps it, then follows the shape and the height
    expect(t.run().getState().outlinePreview?.points).toEqual(outline.hull)
    await t.user.click(within(dialog()).getByRole('radio', { name: 'Rectangle' }))
    await waitFor(() => expect(t.run().getState().outlinePreview?.points).toEqual(outline.rect))
    await t.user.clear(height())
    await t.user.type(height(), '12')
    await waitFor(() => expect(t.run().getState().outlinePreview?.height).toBe(12))
    // the trace's end marker is its start corner, named so (not Go to's "Go to target")
    expect(t.run().getState().goToPreview?.label).toBe('Trace start')
    await t.user.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(t.run().getState().outlinePreview).toBeUndefined()
    expect(t.run().getState().goToPreview).toBeUndefined()
  })

  it('Probing › Trace outline… checks the program and opens the dialog without "Back to Start run?"', async () => {
    const t = await renderRun()
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    const button = probing.getByRole('button', { name: 'Trace job outline…' })
    await waitFor(() => expect(button).toBeEnabled())
    await t.user.click(button)
    await waitFor(() => expect(dialog()).toBeVisible())
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ planId: expect.any(String) })
    expect(within(dialog()).queryByRole('button', { name: 'Back to Start run?' })).toBeNull()
    expect(t.run().getState().outlinePreview?.points).toEqual(outline.hull)
    // open: pressed again does nothing
    expect(button).toBeDisabled()
    await t.user.click(within(dialog()).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(button).toBeEnabled())
    await expectNoAxeViolations()
  })

  it('Probing › Trace outline…: a program without cuts or a failed check says why under the buttons', async () => {
    const t = await renderRun({ outline: { hull: [], rect: [] } })
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    const button = probing.getByRole('button', { name: 'Trace job outline…' })
    await waitFor(() => expect(button).toBeEnabled())
    await t.user.click(button)
    await probing.findByText('The program has no cutting moves.')
    expect(button).toHaveAccessibleDescription('The program has no cutting moves.')
    expect(screen.queryByRole('dialog', { name: 'Trace job outline' })).toBeNull()
    t.onCheck(() => ({
      ok: false,
      error: { code: 'run.softLimit', message: 'X leaves the travel.', issues: [], frames: [] },
      retryable: false,
    }))
    await t.user.click(button)
    await probing.findByText('The program check failed: X leaves the travel.')
  })

  it('Probing › Trace outline… waits for the work zero', async () => {
    const t = await renderRun()
    t.push({ workZero: [0, 0, 0] })
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    const button = probing.getByRole('button', { name: 'Trace job outline…' })
    await waitFor(() => expect(button).toBeDisabled())
    expect(button).toHaveAccessibleDescription(/Set the work zero first/)
  })
})

// @module-tag heavy
// Run mode UI: without a plan, jogging, alarms, Probe Z, holds and overrides, against the fake
// bridge (run-mode.fixture.tsx: a project with a real plan and a scripted machine). One of the
// RunMode*.test.tsx files, split by topic so they run in parallel (hardening DF434). Doc:
// docs/conventions/ui.md#run-mode-safety-ui, #testing
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { CallReply } from '../../../../shared/preload-api'
import { expectNoAxeViolations } from '../../test/render'
import {
  ok,
  renderRun,
  machineGroup,
  infoText,
  connectAndHome,
  touchProbe,
} from './run-mode.fixture'
import { closedStatus } from '../../../../core/run/service'
import { runStoreOf } from './run-store'

describe('Run mode', () => {
  it('without a plan: connects with a library machine; homing, jog and zero work (DF31)', async () => {
    const t = await renderRun()
    // by keyboard: open the plan list, up to the first option (manual control), choose it
    within(t.nav()).getByRole('combobox', { name: 'Plan' }).focus()
    await t.user.keyboard('{Enter}')
    await screen.findByRole('option', { name: 'No plan (manual control)' })
    await t.user.keyboard('{ArrowUp}{Enter}')
    const machine = await screen.findByRole('combobox', { name: 'Machine' })
    await waitFor(() => expect(machine).toHaveTextContent(/.+/))
    await connectAndHome(t)
    expect(t.callsOf('run.connection.open')).toEqual([
      { target: 'virtual', machineId: expect.any(String), timeScale: 1 },
    ])
    // DF227 SM1: while simulating another plan restarts the simulation (after a confirmation)
    expect(within(t.nav()).getByRole('combobox', { name: 'Plan' })).toBeEnabled()
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    expect(t.callsOf('run.machine.jog')).toHaveLength(2)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await t.user.click(screen.getByRole('button', { name: 'Set Y zero' }))
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes: ['y'] }])
    await expectNoAxeViolations()
  })

  it('a travel refusal is worded at the end of the panel; the notice keeps its place (DF33, DF34)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const notice = within(t.nav()).getByRole('status', { name: 'Status' })
    expect(notice).toHaveTextContent('Ready')
    expect(infoText(within(t.nav()).getByTestId('reason-info'))).toBe('Ready to jog.')
    // DF88: the live G54 and its hint under the Position table
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    expect(within(inspector).getByText(/The work zero is at machine 0/)).toBeInTheDocument()
    t.bridge.handle('run.machine.jog', () => ({
      ok: false,
      retryable: false,
      error: {
        code: 'run.travel',
        message: 'X would leave the travel: max 0 mm, the jog would end at 1 mm',
        issues: [],
        frames: [{ where: 'machineHost.jog', data: { axis: 'x', target: 1, min: -800, max: 0 } }],
      },
    }))
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    // DF228 RL10: the banner's title "Past the travel", the sentence in its (i) and alert text
    const alert = await within(t.nav()).findByRole('alert', { name: '' })
    expect(alert).toHaveTextContent(
      'X would leave the travel: max 0.000 mm, the jog would end at 1.000 mm.',
    )
    expect(within(alert).getByText('Past the travel')).toBeVisible()
    // after every control: nothing above it moved
    const panelChildren = [...t.nav().querySelectorAll('section, [role="status"]')]
    for (const el of panelChildren)
      expect(el.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(t.nav()).getByRole('status', { name: 'Status' })).toBe(notice)
    await expectNoAxeViolations()
  })

  it('DF1634: a Z+ step past the top goes up to it; at the top it is sent as asked', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const envelope = { travel: [800, 800, 100], homingMask: 0, pullOff: 1, softLimits: true }
    t.machine.push({ envelope, mpos: [-400, -400, -4] } as never)
    const up = within(t.nav()).getByRole('button', { name: 'Jog Z+' })
    await t.user.click(within(t.nav()).getByRole('radio', { name: '10 mm' }))
    await t.user.click(up)
    // the next step starts at the end of the one still queued: the top
    await t.user.click(up)
    expect(t.callsOf('run.machine.jog')).toMatchObject([{ by: [0, 0, 3] }, { by: [0, 0, 10] }])
    // the other axes: as asked, for the host to refuse
    t.machine.push({ mpos: [-4, -400, -50] })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    expect(t.callsOf('run.machine.jog').at(-1)).toMatchObject({ by: [10, 0, 0] })
  })

  it('Stop is disabled with its reason when nothing moves, enabled while jogging (DF35)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const stop = within(machineGroup()!).getByRole('button', { name: 'Stop' })
    expect(stop).toHaveAttribute('aria-disabled', 'true')
    expect(stop).toHaveAccessibleDescription('Nothing to stop: the machine is not moving.')
    await t.user.click(stop)
    expect(t.callsOf('run.machine.reset')).toHaveLength(0)
    t.machine.push({ state: 'Jog' })
    await waitFor(() =>
      expect(within(machineGroup()!).getByRole('button', { name: 'Stop' })).not.toHaveAttribute(
        'aria-disabled',
      ),
    )
    await expectNoAxeViolations()
  })

  it('click = step, hold = continuous jog, cancelled on release, key up and window blur (M3, DF88)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const nav = within(t.nav())
    // no jog mode any more (DF88): the step picker stays
    expect(nav.queryByRole('radio', { name: 'Continuous' })).toBeNull()
    expect(nav.getByRole('radio', { name: '10 mm' })).toBeChecked()
    const xPlus = nav.getByRole('button', { name: 'Jog X+' })
    // a click: one step, never a continuous jog
    await t.user.click(xPlus)
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [10, 0, 0], feed: 2000 }])
    // a hold past the delay: continuous until released
    await t.user.pointer({ keys: '[MouseLeft>]', target: xPlus })
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog').at(-1)).toEqual({
        by: [1, 0, 0],
        feed: 2000,
        continuous: true,
      }),
    )
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(0)
    await t.user.pointer({ keys: '[/MouseLeft]', target: xPlus })
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1))
    expect(t.callsOf('run.machine.jog')).toHaveLength(2)
    // keyboard: Space held on a focused button, released
    const zMinus = nav.getByRole('button', { name: 'Jog Z−' })
    zMinus.focus()
    await t.user.keyboard('[Space>]')
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog').at(-1)).toEqual({
        by: [0, 0, -1],
        feed: 2000,
        continuous: true,
      }),
    )
    await t.user.keyboard('[/Space]')
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(2))
    // the window losing focus ends a hold
    await t.user.pointer({ keys: '[MouseLeft>]', target: xPlus })
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(4))
    act(() => void window.dispatchEvent(new Event('blur')))
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(3))
    await t.user.pointer({ keys: '[/MouseLeft]', target: xPlus })
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(3)
    expect(t.callsOf('run.machine.jog')).toHaveLength(4)
    await expectNoAxeViolations(t.container)
  })

  it('a jog held by a hotkey ends when the window loses the focus or hides, with no key up', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.keyboard('{d>}')
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(1))
    expect(t.callsOf('run.machine.jog')[0]).toMatchObject({ by: [1, 0, 0], continuous: true })
    act(() => void window.dispatchEvent(new Event('blur')))
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1))
    await t.user.keyboard('{/d}{d>}')
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(2))
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(2))
    visibility.mockRestore()
  })

  it('a hold renews its lease while it lasts and ends it on release; a step has none (DF1514)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.keyboard('{d>}')
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(1))
    const { jogLeases } = t.bridge
    await waitFor(() => expect(jogLeases.length).toBeGreaterThan(2), { timeout: 3000 })
    await t.user.keyboard('{/d}')
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1))
    const steps = jogLeases.map((l) => l.step)
    expect(steps[0]).toBe('start')
    expect(steps.at(-1)).toBe('end')
    expect(new Set(steps.slice(1, -1))).toEqual(new Set(['renew']))
    expect(new Set(jogLeases.map((l) => l.id)).size).toBe(1)
    // the jog names it, beside its arguments
    const sent = t.bridge.calls.find((c) => c.name === 'run.machine.jog')
    expect(sent).toMatchObject({ jogLease: jogLeases[0]!.id })
    // and so does the cancel on release: the end of a hold, not a stop (DF1731)
    const cancel = () => t.bridge.calls.filter((c) => c.name === 'run.machine.jogCancel').at(-1)
    expect(cancel()).toMatchObject({ jogLease: jogLeases[0]!.id })
    const n = jogLeases.length
    await t.user.keyboard('d')
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(2))
    expect(jogLeases).toHaveLength(n)
  })

  it('Escape during a hold is a stop: a cancel of its own beside the hold’s end (DF1731)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.keyboard('{d>}')
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(1))
    await t.user.keyboard('{Escape}{/d}')
    const cancels = t.bridge.calls.filter((c) => c.name === 'run.machine.jogCancel')
    const leased = cancels.filter((c) => c.jogLease !== undefined)
    expect(leased).toHaveLength(1)
    expect(cancels.length).toBeGreaterThan(1)
  })

  it('a hold the machine host ended is told, starts nothing by itself, and the next press jogs (DF1514)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const told = () => within(t.nav()).queryByText('Stopped: window not responding')
    await t.user.keyboard('{d>}')
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(1))
    t.bridge.setJogLease(false)
    await waitFor(() => expect(told()).toBeInTheDocument(), { timeout: 3000 })
    const n = t.bridge.jogLeases.length
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(t.bridge.jogLeases).toHaveLength(n)
    t.bridge.setJogLease(undefined)
    await t.user.keyboard('{/d}')
    expect(t.callsOf('run.machine.jog')).toHaveLength(1)
    await t.user.keyboard('d')
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(2))
    expect(told()).toBeNull()
  })

  it('a held jog that was never sent: told only when its lease was over, not after a stop (DF1514)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const told = () => within(t.nav()).queryByText('Stopped: window not responding')
    t.bridge.handle('run.machine.jog', () => ({
      ok: false,
      retryable: false,
      error: { code: 'op.aborted', message: 'stopped', issues: [], frames: [] },
    }))
    await t.user.keyboard('{d>}')
    await waitFor(() => expect(t.bridge.jogLeases.at(-1)?.step).toBe('end'))
    expect(told()).toBeNull()
    await t.user.keyboard('{/d}')
    t.bridge.setJogLease(false)
    await t.user.keyboard('{d>}')
    await waitFor(() => expect(told()).toBeInTheDocument())
    await t.user.keyboard('{/d}')
  })

  it('jog hotkeys: WASD taps step, Escape stops; not while typing (DF88)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [10, 0, 0], feed: 2000 }])
    // typing in the custom step field never jogs
    const field = within(t.nav()).getByRole('textbox', { name: 'Custom jog step (mm)' })
    // (focus, not a click: in jsdom every rect is 0 × 0, so the panel resize handle takes clicks)
    act(() => field.focus())
    await t.user.keyboard('w')
    expect(field).toHaveValue('w')
    expect(t.callsOf('run.machine.jog')).toHaveLength(1)
    act(() => field.blur())
    t.machine.push({ state: 'Jog' })
    await t.user.keyboard('{Escape}')
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
  })

  it('a hold released before the jog is accepted cancels again once it is (M3)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    let accept: (r: CallReply) => void = () => {}
    t.bridge.handle('run.machine.jog', () => new Promise<CallReply>((r) => (accept = r)))
    const nav = within(t.nav())
    const yPlus = nav.getByRole('button', { name: 'Jog Y+' })
    await t.user.pointer({ keys: '[MouseLeft>]', target: yPlus })
    // held past the delay: the continuous jog is on its way, not yet accepted
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(1))
    await t.user.pointer({ keys: '[/MouseLeft]', target: yPlus })
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1))
    await act(async () => accept(ok({})))
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(2))
  })

  it('in Alarm the panel at the end of the navigator says what happened and what to do (M3)', async () => {
    const t = await renderRun()
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    const nav = within(t.nav())
    // locked at start ($22=1), no alarm code: the badge and the Homing header say it, no panel
    // here (DF344)
    await screen.findByRole('group', { name: 'Machine' })
    expect(nav.queryByRole('region', { name: 'Needs homing' })).toBeNull()
    // a hard limit: check the switch, Reset and unlock (DF173 G2), home before the next run
    t.machine.push({
      state: 'Alarm',
      alarm: { code: 1, text: 'Hard limit triggered. Machine position is likely lost.' },
    })
    const panel = nav.getByRole('region', { name: 'Alarm' })
    expect(within(panel).getByRole('heading', { name: 'Alarm 1: hard limit' })).toBeInTheDocument()
    const steps = infoText(within(panel).getByTestId('alarm-info'))
    expect(steps).toContain('Next: Check what tripped it: a crash, chips, a loose wire.')
    expect(steps).toMatch(/Reset and unlock \(nothing moves\)/)
    expect(steps).toMatch(/Home the machine before the next run: a hard stop may lose steps\.$/)
    expect(within(panel).getByText(/Controller: Hard limit triggered/)).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    // reset and homed: the panel goes
    const next = { ...t.machine.status }
    delete next.alarm
    t.machine.status = next
    t.machine.push({ state: 'Idle', homed: true })
    expect(nav.queryByRole('region', { name: 'Alarm' })).toBeNull()
  })

  // DF134 (dogfood): a limit switch hit while cleaning after a run; Reset (immediate) has to lead
  // on to Home or Unlock, and a switch still pressed is named
  it('after Reset (immediate) from a hard limit: Home recommended or Unlock; a pressed switch is named (DF134)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const nav = within(t.nav())
    const text = 'Hard limit triggered. Machine position is likely lost.'
    t.machine.push({ state: 'Alarm', positionUnverified: true, alarm: { code: 1, text } })
    // DF173 G2: before the reset, "Reset and unlock" stands in for Unlock
    expect(nav.getByRole('button', { name: 'Reset and unlock' })).toBeEnabled()
    expect(nav.getByRole('button', { name: 'Home' })).toBeDisabled()
    // reset done, the switch still pressed: release it first
    t.machine.push({ state: 'Alarm', alarm: { code: 1, text, reset: true }, pins: 'X' })
    let panel = nav.getByRole('region', { name: 'Alarm' })
    expect(
      within(panel).getByRole('heading', { name: 'Alarm 1: reset done, still locked' }),
    ).toBeInTheDocument()
    expect(infoText(within(panel).getByTestId('alarm-info'))).toMatch(
      /Next: The X limit switch is still pressed\. Release it, then home\./,
    )
    expect(within(panel).getByText('Inputs active: X limit switch')).toBeInTheDocument()
    expect(nav.getByRole('button', { name: 'Home' })).toBeDisabled()
    expect(nav.getByText('Release the X limit switch first.')).toBeInTheDocument()
    expect(nav.getByRole('button', { name: 'Unlock' })).toBeEnabled()
    await expectNoAxeViolations(t.container)
    // released: Home (recommended, the primary) or Unlock, one line why
    const released = { ...t.machine.status }
    delete released.pins
    t.machine.status = released
    t.machine.push({ state: 'Alarm' })
    panel = nav.getByRole('region', { name: 'Alarm' })
    expect(infoText(within(panel).getByTestId('alarm-info'))).toMatch(
      /Next: Home the machine \(recommended\): a hard limit stops the motors at once/,
    )
    expect(within(panel).queryByText(/Inputs active/)).toBeNull()
    expect(nav.getByRole('button', { name: 'Home' })).toBeEnabled()
    expect(nav.getByRole('button', { name: 'Unlock' })).toBeEnabled()
    // DF173 G9: no confirmation
    await t.user.click(nav.getByRole('button', { name: 'Unlock' }))
    await waitFor(() => expect(t.callsOf('run.machine.unlock')).toHaveLength(1))
    await expectNoAxeViolations(t.container)
  })

  it('the safety door outside a run: close it, then Reset (immediate) (DF134)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const nav = within(t.nav())
    t.machine.push({ state: 'Door:1', pins: 'D' })
    let panel = nav.getByRole('region', { name: 'Safety door' })
    expect(within(panel).getByRole('heading', { name: 'Safety door open' })).toBeInTheDocument()
    expect(within(panel).getByText('Inputs active: safety door')).toBeInTheDocument()
    const closed = { ...t.machine.status }
    delete closed.pins
    t.machine.status = closed
    t.machine.push({ state: 'Door:0' })
    panel = nav.getByRole('region', { name: 'Safety door' })
    expect(within(panel).getByText(/^Reset \(immediate\) to continue/)).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    t.machine.push({ state: 'Idle' })
    expect(nav.queryByRole('region', { name: 'Safety door' })).toBeNull()
  })

  it('probes Z with the touch plate after a confirmation (M4)', async () => {
    const none = await renderRun()
    await connectAndHome(none)
    // no plate thickness on the machine: no probe control
    expect(within(none.dock()).queryByRole('button', { name: 'Probe Z' })).toBeNull()
    none.unmount()

    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    expect(within(t.dock()).getByText(/Touch plate 10(\.0+)? mm/)).toBeInTheDocument()
    // hardening DF244: Probe Z does not wait for the session probe check, and the tab has no
    // probe input group; the dialog's touch (DF168) is the check, and the tab's chip says Ready
    const button = within(t.dock()).getByRole('button', { name: 'Probe Z' })
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(within(t.dock()).queryByRole('group', { name: 'Probe input' })).toBeNull()
    expect(within(t.dock()).queryByRole('button', { name: 'Touch probe' })).toBeNull()
    const tab = t.dock().querySelector<HTMLElement>('[data-run-tab="probing"]')!
    expect(within(tab).getByText('Ready')).toBeInTheDocument()
    await expectNoAxeViolations(t.dock())
    touchProbe(t) // a touch before the dialog opened does not count for it
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    expect(within(confirm).getByText(/clip on the bit/)).toBeInTheDocument()
    // DF674: focused on itself, so Enter is Probe (Tab reaches Cancel first)
    await waitFor(() => expect(confirm).toHaveFocus())
    // DF168: Probe waits for a touch since the dialog opened (a touch before does not count)
    const probe = within(confirm).getByRole('button', { name: 'Probe' })
    const touchGroup = within(within(confirm).getByRole('group', { name: 'Probe touch' }))
    expect(probe).toBeDisabled()
    // DF674: Enter never presses the disabled Probe
    await t.user.keyboard('{Enter}')
    await new Promise((r) => setTimeout(r, 20))
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    expect(
      touchGroup.getByText('Touch the plate to the bit: Probe waits until it sees the touch.'),
    ).toBeInTheDocument()
    expect(touchGroup.getByRole('button', { name: 'Touch probe' })).toBeInTheDocument()
    await expectNoAxeViolations()
    t.machine.push({ pins: 'P' })
    expect(
      touchGroup.getByText('Touching: now let go and put the plate under the bit.'),
    ).toBeInTheDocument()
    expect(probe).toBeDisabled()
    t.machine.push({ pins: '' })
    expect(touchGroup.getByText('Touch seen: the probe works.')).toBeInTheDocument()
    expect(probe).toBeEnabled()
    // DF674: Enter probes, once
    act(() => confirm.focus())
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }]))
    await new Promise((r) => setTimeout(r, 20))
    expect(t.callsOf('run.machine.probeZ')).toHaveLength(1)
    // the next Probe Z asks for a new touch
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const again = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    expect(within(again).getByRole('button', { name: 'Probe' })).toBeDisabled()
  })

  // DF168: docs/modes/run-probing.md#a-touch-before-each-probe-z-df168
  it('an advanced user gets the Probe Z dialog too: Probe waits for the touch', async () => {
    const t = await renderRun({ plate: '10', settings: () => ({ advancedUser: true }) })
    await connectAndHome(t)
    touchProbe(t)
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    expect(within(confirm).getByRole('button', { name: 'Probe' })).toBeDisabled()
    touchProbe(t)
    await t.user.click(within(confirm).getByRole('button', { name: 'Probe' }))
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
  })

  it("the toolbar's Resume resumes this window's held Probe Z job (DF82)", async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    touchProbe(t)
    // the probe runs until the test lets job.wait answer
    let finish: () => void = () => {}
    t.bridge.handle(
      'job.wait',
      () =>
        new Promise((resolve) => {
          finish = () => resolve(ok({ state: 'finished', outcome: { ok: true, value: {} } }))
        }),
    )
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    touchProbe(t) // DF168: a touch in every Probe Z dialog
    await t.user.click(
      within(screen.getByRole('alertdialog', { name: 'Probe Z?' })).getByRole('button', {
        name: 'Probe',
      }),
    )
    const group = machineGroup()!
    // held from elsewhere (the job list, an agent): decelerating, then held
    t.machine.push({ state: 'Hold:1' })
    expect(await within(group).findByRole('button', { name: 'Resume' })).toBeDisabled()
    t.machine.push({ state: 'Hold:0' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Resume' })).not.toBeDisabled(),
    )
    await t.user.click(within(group).getByRole('button', { name: 'Resume' }))
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'probe-1' }])
    // once the probe ended, a Hold without a run offers no Resume (nothing of this window's to resume)
    finish()
    t.machine.push({ state: 'Idle' })
    await waitFor(() => expect(within(group).queryByRole('button', { name: 'Resume' })).toBeNull())
    t.machine.push({ state: 'Hold:0' })
    expect(within(group).queryByRole('button', { name: 'Resume' })).toBeNull()
  })

  // DF82: a hold DFYOM did not send (the machine's hold button, its safety door) is resumed from
  // the toolbar like the app's own (docs/modes/run.md#external-holds-df82)
  it("the machine's hold button and safety door: the badge says so; Resume resumes the run", async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    await waitFor(() => expect(start).not.toBeDisabled())
    await t.user.click(start)
    const group = machineGroup()!
    await within(group).findByText('Running', { selector: '[data-state]' })
    const held = { ...t.machine.status.job!, phase: 'held' as const }
    // the hold button: decelerating, then held by the machine
    t.machine.push({ state: 'Hold:1', holdBy: 'machine' })
    await within(group).findByText('Holding…', { selector: '[data-state]' })
    t.machine.push({ state: 'Hold:0', holdBy: 'machine', job: held })
    await within(group).findByText('Held (machine button)', { selector: '[data-state]' })
    const resume = within(group).getByRole('button', { name: 'Resume' })
    expect(resume).not.toBeDisabled()
    await t.user.click(resume)
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'run-1' }])
    // the safety door: no Resume while it is open; once closed, Resume continues
    t.machine.push({ state: 'Door:1', job: held })
    await within(group).findByText('Door open', { selector: '[data-state]' })
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    t.machine.push({ state: 'Door:0', job: held })
    await within(group).findByText('Held (door closed)', { selector: '[data-state]' })
    await t.user.click(within(group).getByRole('button', { name: 'Resume' }))
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'run-1' }, { jobId: 'run-1' }])
  })

  // hardening DF243 (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243)
  /** The host cleared `holdSpindle` (the next push sends the status without it). */
  function dropHoldSpindle(t: Awaited<ReturnType<typeof renderRun>>): void {
    const { holdSpindle: _, ...rest } = t.machine.status
    t.machine.status = rest
  }

  async function heldRun(t: Awaited<ReturnType<typeof renderRun>>) {
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    await waitFor(() => expect(start).not.toBeDisabled())
    await t.user.click(start)
    const group = machineGroup()!
    await within(group).findByText('Running', { selector: '[data-state]' })
    return { group, held: { ...t.machine.status.job!, phase: 'held' as const } }
  }

  it('DF243: Spindle off in a feed hold: a toggle, waits for Hold:0, gone in laser mode', async () => {
    const t = await renderRun()
    const { group, held } = await heldRun(t)
    const spindleOff = () => within(group).queryByRole('button', { name: 'Spindle off' })
    // not while the run moves
    t.machine.push({ state: 'Run', spindle: 12000 })
    expect(spindleOff()).toBeNull()
    // decelerating: shown, but it waits for the machine to stand still
    t.machine.push({ state: 'Hold:1', holdBy: 'app', job: held, spindle: 12000 })
    const button = await within(group).findByRole('button', { name: 'Spindle off' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Wait until the machine stands still')
    await t.user.click(button)
    expect(t.callsOf('run.machine.holdSpindle')).toEqual([])
    t.machine.push({ state: 'Hold:0', holdBy: 'app', job: held, spindle: 12000 })
    await waitFor(() => expect(spindleOff()).toHaveAttribute('aria-disabled', 'false'))
    expect(spindleOff()).toHaveAttribute('aria-pressed', 'false')
    await expectNoAxeViolations()
    await t.user.click(spindleOff()!)
    expect(t.callsOf('run.machine.holdSpindle')).toEqual([{ stop: true }])
    // stopped by the hold: pressed; a second press starts it again
    t.machine.push({ spindle: 0, holdSpindle: 'stopped' })
    await waitFor(() => expect(spindleOff()).toHaveAttribute('aria-pressed', 'true'))
    await expectNoAxeViolations()
    await t.user.click(spindleOff()!)
    expect(t.callsOf('run.machine.holdSpindle')).toEqual([{ stop: true }, { stop: false }])
    // spinning up: Resume and the toggle wait
    t.machine.push({ spindle: 12000, holdSpindle: 'starting' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled(),
    )
    expect(spindleOff()).toHaveAccessibleDescription('Spindle starting')
    // laser mode: no spindle stop
    dropHoldSpindle(t)
    t.machine.push({ laserMode: true })
    await waitFor(() => expect(spindleOff()).toBeNull())
  })

  it('DF243: "Stop spindle on feed hold" stops it once per hold, never again after a start by hand', async () => {
    const t = await renderRun({ settings: () => ({ holdSpindleStop: true }) })
    const { group, held } = await heldRun(t)
    t.machine.push({ state: 'Hold:1', holdBy: 'app', job: held, spindle: 12000 })
    await within(group).findByRole('button', { name: 'Spindle off' })
    expect(t.callsOf('run.machine.holdSpindle')).toEqual([])
    t.machine.push({ state: 'Hold:0' })
    await waitFor(() => expect(t.callsOf('run.machine.holdSpindle')).toEqual([{ stop: true }]))
    t.machine.push({ spindle: 0, holdSpindle: 'stopped' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Spindle off' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )
    // started by hand in the same hold: left alone
    dropHoldSpindle(t)
    t.machine.push({ spindle: 12000 })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Spindle off' })).toHaveAttribute(
        'aria-pressed',
        'false',
      ),
    )
    expect(t.callsOf('run.machine.holdSpindle')).toHaveLength(1)
    // the next hold stops it again
    t.machine.push({ state: 'Run', job: { ...held, phase: 'streaming' } })
    t.machine.push({ state: 'Hold:0', job: held })
    await waitFor(() => expect(t.callsOf('run.machine.holdSpindle')).toHaveLength(2))
  })

  it("the machine's hold button during this window's Probe Z: Resume resumes the probe (DF82)", async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    touchProbe(t)
    t.bridge.handle('job.wait', () => new Promise(() => {}))
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    touchProbe(t) // DF168: a touch in every Probe Z dialog
    await t.user.click(
      within(screen.getByRole('alertdialog', { name: 'Probe Z?' })).getByRole('button', {
        name: 'Probe',
      }),
    )
    const group = machineGroup()!
    // the safety door: Resume once it is closed
    t.machine.push({ state: 'Door:1' })
    await within(group).findByText('Door open', { selector: '[data-state]' })
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    t.machine.push({ state: 'Door:0' })
    await within(group).findByText('Held (door closed)', { selector: '[data-state]' })
    expect(within(group).getByRole('button', { name: 'Resume' })).not.toBeDisabled()
    // the hold button
    t.machine.push({ state: 'Hold:0', holdBy: 'machine' })
    await within(group).findByText('Held (machine button)', { selector: '[data-state]' })
    await t.user.click(within(group).getByRole('button', { name: 'Resume' }))
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'probe-1' }])
  })

  // hardening DF612: the jog keys work in the tool-change dialog (jog to change and touch off)
  it('at a tool change: jog hotkeys jog in the dialog, never in its fields or at a pause', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    // the focus is in the dialog (its first control): a tap is one step, as on its pad
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [10, 0, 0], feed: 2000 }])
    // typing in the dialog's custom step field never jogs
    const field = within(dialog).getByRole('textbox', { name: 'Custom jog step (mm)' })
    act(() => field.focus())
    await t.user.keyboard('w')
    expect(field).toHaveValue('w')
    expect(t.callsOf('run.machine.jog')).toHaveLength(1)
    act(() => field.blur())
    // Escape stops a jog at the wait too (and closes the dialog to the inspector)
    t.machine.push({
      state: 'Jog',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    await t.user.keyboard('{Escape}')
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    // a program pause holds the machine (GRBL's Hold refuses $J): no jog
    t.machine.push({ state: 'Hold:0', ...t.machine.job('programPause', { pause: 1 }) })
    await screen.findByRole('dialog', { name: 'Program pause 1' })
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toHaveLength(1)
  })

  it('at a tool change: Probe Z in the dialog; a miss shows its alarm and Unlock there (M4)', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    // DF204: the touch inline (one group, no "Probe Z?" on top); Probe Z waits for it
    const probe = within(dialog).getByRole('button', { name: 'Probe Z' })
    expect(probe).toBeDisabled()
    const touch = within(dialog).getByRole('group', { name: 'Probe touch' })
    expect(probe).toHaveAccessibleDescription(
      'Touch the plate to the bit: Probe waits until it sees the touch.',
    )
    expect(within(dialog).queryByRole('group', { name: 'Probe input' })).toBeNull()
    touchProbe(t)
    await waitFor(() => expect(probe).toBeEnabled())
    expect(within(touch).getByText('Touch seen: the probe works.')).toBeInTheDocument()
    await t.user.click(probe)
    expect(screen.queryByRole('alertdialog', { name: 'Probe Z?' })).toBeNull()
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
    // the next Probe Z waits for a new touch
    await waitFor(() => expect(probe).toBeDisabled())
    t.machine.push({
      state: 'Alarm',
      alarm: {
        code: 5,
        text: 'Probe fail. Probe did not contact the workpiece within the programmed travel.',
      },
    })
    const panel = within(dialog).getByRole('region', { name: 'Alarm' })
    expect(infoText(within(panel).getByTestId('alarm-info'))).toContain('Unlock and probe again.')
    expect(within(dialog).getByRole('button', { name: 'Probe Z' })).toBeDisabled()
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Unlock' }))
    expect(t.callsOf('run.machine.unlock')).toHaveLength(1)
  })

  // DF170: docs/modes/run-probing.md#probe-z-from-any-height-df170
  it('at the tool-change height: Probe Z from there, the dialog says it seeks down and probes again slowly', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    // DF169: the wait is at the tool-change height near the top of Z, far above the plate
    t.machine.push({
      state: 'Idle',
      mpos: [-200, -150, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    // DF204: the plate text inline in the dialog's touch group
    const touch = within(dialog).getByRole('group', { name: 'Probe touch' })
    expect(
      within(touch).getByText(
        /moves down from where it is until it touches the plate \(homed: at most to the bottom of the Z travel\), backs off and touches it again slowly/,
      ),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
    touchProbe(t)
    await t.user.click(within(dialog).getByRole('button', { name: 'Probe Z' }))
    // no distance from the UI: the host bounds the seek by the travel and the bed
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
  })

  // DF1692: docs/modes/run-operations.md#a-wait-away-from-its-spot
  it('not at a named spot: the wait says where to jog, and Probe Z asks first', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    const toolChange = { n: 2, name: 'Drill 6', surface: 'Facing 1 floor', level: -1 }
    const waitsThere = (away: object) =>
      t.machine.push({
        state: 'Idle',
        ...t.machine.job('toolChange', { toolChange: { ...toolChange, ...away } }),
      })
    waitsThere({ away: true })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const steps = within(dialog).getByRole('list', { name: 'Steps' })
    expect(steps).toHaveTextContent('Jog over Facing 1 floor · no spot is known')
    touchProbe(t)
    const probe = within(dialog).getByRole('button', { name: 'Probe Z' })
    await t.user.click(probe)
    const asks = await screen.findByRole('alertdialog', { name: 'Probe Z here?' })
    expect(asks).toHaveTextContent('Jog over Facing 1 floor first.')
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    await t.user.click(within(asks).getByRole('button', { name: 'Cancel' }))
    await t.user.click(probe)
    await t.user.click(await screen.findByRole('button', { name: 'It is over it: probe' }))
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10, overSurface: true }])
    // it has a spot, and the tool is not there
    waitsThere({ away: true, spot: 'X85 Y50', at: [85, 50] })
    expect(steps).toHaveTextContent('Jog over Facing 1 floor · at X85 Y50')
    // there, but the piece may have been cut before: it says what to look at
    waitsThere({ unsure: true, spot: 'X85 Y50', at: [85, 50] })
    expect(steps).not.toHaveTextContent('Jog over')
    touchProbe(t)
    await t.user.click(probe)
    const looks = await screen.findByRole('alertdialog', {
      name: 'Is the tool over Facing 1 floor?',
    })
    expect(looks).toHaveTextContent('It lies 1 mm below the stock top. Earlier cuts may be there.')
    await t.user.click(within(looks).getByRole('button', { name: 'It is over it: probe' }))
    expect(t.callsOf('run.machine.probeZ')).toHaveLength(2)
    // there on a new piece: nothing to ask
    waitsThere({ spot: 'X85 Y50', at: [85, 50] })
    expect(steps).not.toHaveTextContent('Jog over')
    touchProbe(t)
    await t.user.click(probe)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(t.callsOf('run.machine.probeZ').at(-1)).toEqual({ plateThickness: 10 })
  })

  describe('Probe Z asks for the wait it was opened in (DF1692)', () => {
    const TOOL = { n: 2, name: 'Drill 6', surface: 'Facing 1 floor', level: -1, unsure: true }
    const OPEN = { state: 'open', target: 'virtual', timeScale: 1 } as const
    type Where = 'tool change' | 'dock at a tool change' | 'dock' | 'setup change'

    /** Probe Z's question open in `where`; `touched`: a click or Enter would probe. */
    async function asking(where: Where, touched = true) {
      const t = await renderRun({ plate: '10' })
      await connectAndHome(t)
      if (where === 'setup change') {
        const plan = t.plan()
        act(() => runStoreOf(t.bridge).getState().openSetupChange(plan.id, plan.setups[0]!.id))
      } else if (where !== 'dock')
        t.machine.push({ state: 'Idle', ...t.machine.job('toolChange', { toolChange: TOOL }) })
      if (where === 'tool change' || where === 'setup change') {
        const dialog = await screen.findByRole('dialog', { name: /^(Tool change 2|Setup change)/ })
        touchProbe(t)
        await t.user.click(within(dialog).getByRole('button', { name: 'Probe Z' }))
      } else {
        if (where !== 'dock') {
          const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
          await t.user.click(within(dialog).getByRole('button', { name: 'Minimize' }))
          await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        }
        act(() => (document.activeElement as HTMLElement | null)?.blur())
        await t.user.keyboard('{Alt>}p{/Alt}')
      }
      const asks = await screen.findByRole('alertdialog', {
        name:
          where === 'dock'
            ? 'Probe Z?'
            : where === 'setup change'
              ? 'Probe Z here?'
              : 'Is the tool over Facing 1 floor?',
      })
      if (!touched) return t
      touchProbe(t)
      expect(within(asks).getByRole('button', { name: /^Probe$|: probe$/ })).toBeEnabled()
      return t
    }
    const closed = () => waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    it.each(['tool change', 'dock at a tool change', 'dock', 'setup change'] as const)(
      'the connection drops (%s): it closes, and stays closed once connected again',
      async (where) => {
        const t = await asking(where)
        t.machine.status = closedStatus()
        t.machine.push({})
        await closed()
        t.machine.push({ connection: OPEN, state: 'Idle', homed: true })
        await t.user.keyboard('{Enter}')
        expect(screen.queryByRole('alertdialog')).toBeNull()
        expect(t.callsOf('run.machine.probeZ')).toEqual([])
      },
    )

    it.each(['tool change', 'dock at a tool change', 'dock', 'setup change'] as const)(
      'the machine moves, holds or has its door open (%s): it stays, Probe waits',
      async (where) => {
        const t = await asking(where)
        const asks = screen.getByRole('alertdialog')
        const probe = within(asks).getByRole('button', { name: /^Probe$|: probe$/ })
        for (const state of ['Jog', 'Hold:1', 'Hold:0', 'Door:1', 'Check', 'Run']) {
          t.machine.push({ state })
          expect(asks, state).toBeVisible()
          expect(probe, state).toBeDisabled()
          await t.user.keyboard('{Enter}')
          // the last report of a move has its end, the next one Idle
          t.machine.push({ mpos: [-1, -1, -20] })
          t.machine.push({ state: 'Idle' })
          expect(probe, state).toBeEnabled()
        }
        expect(t.callsOf('run.machine.probeZ')).toEqual([])
        await t.user.click(probe)
        expect(t.callsOf('run.machine.probeZ')).toHaveLength(1)
      },
    )

    it.each(['dock at a tool change', 'dock'] as const)(
      'jogged down onto the plate and up again (%s): that is the touch',
      async (where) => {
        const t = await asking(where, false)
        const asks = screen.getByRole('alertdialog')
        const probe = within(asks).getByRole('button', { name: 'Probe' })
        expect(probe).toBeDisabled()
        t.machine.push({ state: 'Jog', mpos: [-1, -1, -30] })
        t.machine.push({ mpos: [-1, -1, -61], pins: 'P' })
        t.machine.push({ state: 'Idle' })
        expect(asks).toHaveTextContent('Touching')
        expect(probe).toBeDisabled()
        t.machine.push({ state: 'Jog', mpos: [-1, -1, -40], pins: '' })
        expect(asks).toHaveTextContent('Touch seen')
        expect(probe).toBeDisabled()
        t.machine.push({ state: 'Idle', mpos: [-1, -1, -1] })
        await t.user.click(probe)
        expect(t.callsOf('run.machine.probeZ')).toHaveLength(1)
      },
    )

    it.each(['tool change', 'dock at a tool change', 'dock'] as const)(
      'an alarm (%s): it closes, and stays closed once unlocked',
      async (where) => {
        const t = await asking(where)
        t.machine.push({ state: 'Alarm' })
        await closed()
        t.machine.push({ state: 'Idle' })
        await t.user.keyboard('{Enter}')
        expect(screen.queryByRole('alertdialog')).toBeNull()
        expect(t.callsOf('run.machine.probeZ')).toEqual([])
      },
    )

    it.each(['tool change', 'dock at a tool change'] as const)(
      'the run is stopped from elsewhere (%s): it closes',
      async (where) => {
        const t = await asking(where)
        t.machine.status = { ...closedStatus(), connection: OPEN, state: 'Idle', homed: true }
        t.machine.push({})
        await closed()
        await t.user.keyboard('{Enter}')
        expect(t.callsOf('run.machine.probeZ')).toEqual([])
      },
    )

    it.each(['tool change', 'dock at a tool change'] as const)(
      'the run waits for the next tool (%s): it closes, and the next needs a touch of its own',
      async (where) => {
        const t = await asking(where)
        const next = { ...TOOL, n: 3, name: 'Drill 8' }
        t.machine.push(t.machine.job('toolChange', { toolChange: next, line: 40 }))
        await closed()
        const dialog = await screen.findByRole('dialog', { name: 'Tool change 3' })
        expect(within(dialog).getByRole('button', { name: 'Probe Z' })).toBeDisabled()
        await t.user.keyboard('{Enter}')
        expect(t.callsOf('run.machine.probeZ')).toEqual([])
      },
    )
  })

  it('overrides in the navigator: ±10 %, reset, rapids; a changed value is explained (M6)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    const section = within(within(t.nav()).getByRole('region', { name: 'Overrides' }))
    await t.user.click(section.getByRole('button', { name: /^Overrides/ }))
    // DF228 RL8: Machine settings is a dock tab; DF1674: tools and overrides are in the navigator
    expect(inspector.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Run',
    ])
    // DF1674: Reset is in the navigator's Connection row
    expect(inspector.queryByRole('button', { name: 'Reset (immediate)' })).toBeNull()
    // DF228 RL4: how long an override lasts is the group's (i), never a line under the sliders
    expect(
      section.getByRole('button', {
        name: 'About Overrides',
        description: /until reset or the program ends/,
      }),
    ).toBeInTheDocument()
    t.machine.push({ overrides: { feed: 120, rapid: 100, spindle: 100 } })
    const feed = within(section.getByRole('group', { name: 'Feed' }))
    expect(feed.getByText('120 %')).toHaveAttribute('data-changed')
    await expectNoAxeViolations(t.container)
    await t.user.click(feed.getByRole('button', { name: 'Increase feed override by 10 %' }))
    await t.user.click(feed.getByRole('button', { name: 'Reset feed override to 100 %' }))
    const spindle = within(section.getByRole('group', { name: 'Spindle' }))
    expect(spindle.getByRole('button', { name: 'Reset spindle override to 100 %' })).toBeDisabled()
    await t.user.click(spindle.getByRole('button', { name: 'Decrease spindle override by 10 %' }))
    await t.user.click(section.getByRole('radio', { name: '25 %' }))
    expect(t.callsOf('run.override.set')).toEqual([
      { feed: '+10' },
      { feed: 'reset' },
      { spindle: '-10' },
      { rapid: 25 },
    ])
  })

  it('stop without a run cancels a jog', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Jog' })
    await within(machineGroup()!).findByText('Jogging')
    await t.user.click(within(machineGroup()!).getByRole('button', { name: 'Stop' }))
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
  })
})

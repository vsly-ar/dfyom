// Hardening DF677: the app hotkeys' guards (docs/plans/proposal-hotkeys.md#safety,
// docs/conventions/ui.md#app-hotkeys-df677): a key does what its button does and no more, Stop
// always works, Alt keys never while typing, auto-repeat never acts, Start opens the pre-flight,
// the jog overlay, and the jog key then Ctrl/Cmd abort.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { runStoreOf } from '../modes/run/run-store'
import { PRIMARY_KEY_ARM_MS } from '../ui/Dialog/primary-key'
import { connectAndHome, renderRun, selectTab, touchProbe } from '../modes/run/run-mode.fixture'

const PROBE = { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }
/** A dialog that opened by itself takes its keys after this (DF674, DF1518). */
const armed = () => act(() => new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS)))
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)))

describe('app hotkeys (DF677)', () => {
  it('Stop (Ctrl+.): in every mode, in a text field, over a modal dialog; never on auto-repeat', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Jog' })
    // in Run, from a text field
    const field = within(t.nav()).getByRole('textbox', { name: 'Custom jog step (mm)' })
    act(() => field.focus())
    await t.user.keyboard('{Control>}.{/Control}')
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    // a held key's repeats never send it again
    fireEvent.keyDown(window, { key: '.', code: 'Period', ctrlKey: true, repeat: true })
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    // in Design, over the Settings dialog
    act(() => t.shell.ui.getState().setMode('design'))
    act(() => t.shell.ui.getState().setSettingsOpen(true))
    await screen.findByRole('dialog', { name: 'Settings' })
    await t.user.keyboard('{Control>}.{/Control}')
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(2)
    // nothing to stop: it says so, sends nothing
    act(() => t.shell.ui.getState().setSettingsOpen(false))
    t.machine.push({ state: 'Idle' })
    await t.user.keyboard('{Control>}.{/Control}')
    expect(t.callsOf('run.machine.reset')).toHaveLength(0)
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(2)
  })

  it('Start (Ctrl+Enter) opens Start run? and never starts; it is Apply while changes wait', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    // (the inspector shown by its button: jsdom has no panel layout to expand it by the key)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    // (jsdom leaves the focus on a panel resize handle, which takes Enter)
    act(() => (document.activeElement as HTMLElement).blur())
    // changes wait to apply: the key is Apply's, not Start's
    const real = t.shell.pending.getState()
    const waiting = vi.spyOn(t.shell.pending, 'getState').mockReturnValue({ ...real, count: 1 })
    await t.user.keyboard('{Control>}{Enter}{/Control}')
    expect(screen.queryByRole('dialog', { name: 'Start run?' })).toBeNull()
    waiting.mockRestore()
    await t.user.keyboard('{Control>}{Enter}{/Control}')
    const preflight = await screen.findByRole('dialog', { name: 'Start run?' })
    await settle()
    expect(t.callsOf('run.job.start')).toEqual([])
    // its repeat while the key is held starts nothing either
    fireEvent.keyDown(preflight, { key: 'Enter', code: 'Enter', ctrlKey: true, repeat: true })
    await settle()
    expect(t.callsOf('run.job.start')).toEqual([])
  })

  it('Ctrl+Shift+H, Ctrl+Shift+0: Home and Go to work zero press their buttons; never while typing, on repeat, or by the old Alt keys (DF1518)', async () => {
    const t = await renderRun()
    // not connected: Go to work zero is disabled, the key says why
    await t.user.keyboard('{Control>}{Shift>}0{/Shift}{/Control}')
    expect(await screen.findByText('Go to work zero')).toBeInTheDocument()
    await connectAndHome(t)
    const homes = t.callsOf('run.machine.home').length
    // nothing in a text field
    const field = within(t.nav()).getByRole('textbox', { name: 'Custom jog step (mm)' })
    act(() => field.focus())
    await t.user.keyboard('{Control>}{Shift>}h{/Shift}{/Control}')
    expect(t.callsOf('run.machine.home')).toHaveLength(homes)
    act(() => field.blur())
    // a repeat never acts
    fireEvent.keyDown(document.body, {
      key: 'H',
      code: 'KeyH',
      ctrlKey: true,
      shiftKey: true,
      repeat: true,
    })
    expect(t.callsOf('run.machine.home')).toHaveLength(homes)
    await t.user.keyboard('{Control>}{Shift>}h{/Shift}{/Control}')
    await waitFor(() => expect(t.callsOf('run.machine.home')).toHaveLength(homes + 1))
    // other modifiers are another key
    fireEvent.keyDown(document.body, { key: 'H', code: 'KeyH', altKey: true, shiftKey: true })
    fireEvent.keyDown(document.body, { key: 'h', code: 'KeyH', altKey: true })
    fireEvent.keyDown(document.body, { key: 'h', code: 'KeyH', ctrlKey: true })
    expect(t.callsOf('run.machine.home')).toHaveLength(homes + 1)
  })

  it('Probe Z (Alt+P) opens its confirmation, as the button does', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    await t.user.keyboard('{Alt>}p{/Alt}')
    const confirm = await screen.findByRole('alertdialog', { name: 'Probe Z?' })
    expect(within(confirm).getByRole('button', { name: 'Probe' })).toBeDisabled()
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
  })

  // DF980: the dialog's own Probe Z is pressed, behind the same fresh touch (DF168) as a click
  it('Ctrl+Shift+P at a tool change: names the missing touch, then probes once per touch', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    await armed()
    const probes = () => t.callsOf('run.machine.probeZ')
    const notice = () => t.shell.ui.getState().hotkeyNotice?.text
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(notice()).toBe('Touch the plate to the bit: Probe waits until it sees the touch.')
    // still touching: not yet either
    t.machine.push({ pins: 'P' })
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(notice()).toBe('Touching: now let go and put the plate under the bit.')
    expect(probes()).toEqual([])
    t.machine.push({ pins: '' })
    const probe = within(dialog).getByRole('button', { name: 'Probe Z' })
    await waitFor(() => expect(probe).toBeEnabled())
    // a held key's repeats never probe
    fireEvent.keyDown(dialog, { ...PROBE, repeat: true })
    expect(probes()).toEqual([])
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(probes()).toEqual([{ plateThickness: 10 }])
    // the touch is used up: the repeats and a second press wait for a new one
    fireEvent.keyDown(dialog, { ...PROBE, repeat: true })
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(probes()).toHaveLength(1)
  })

  it('Ctrl+Shift+P with the tool setter’s shared touch and a 3D probe: names the touch, then the tick', async () => {
    const t = await renderRun({
      plate: '10',
      toolSetter: { x: '-700', y: '-20' },
      carriage3d: true,
    })
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      mpos: [-100, -100, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    await armed()
    const notice = () => t.shell.ui.getState().hotkeyNotice?.text
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(notice()).toBe('Touch the plate to the bit: Probe waits until it sees the touch.')
    touchProbe(t)
    await within(dialog).findByText(/may hang below the bit/)
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(notice()).toMatch(/may hang below the bit/)
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    await t.user.click(
      within(dialog).getByRole('checkbox', { name: '3D probe retracted or removed' }),
    )
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
  })

  it('Ctrl+Shift+P at a setup change: after the touch it opens its question, never answers it', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    const plan = t.plan()
    act(() => runStoreOf(t.bridge).getState().openSetupChange(plan.id, plan.setups[0]!.id))
    await screen.findByRole('dialog', { name: /^Setup change: setup 1/ })
    await armed()
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    expect(t.shell.ui.getState().hotkeyNotice?.text).toMatch(/^Touch the plate to the bit/)
    touchProbe(t)
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    // DF1692: it opens the question, which has the focus, and does not answer it
    const asks = await screen.findByRole('alertdialog', { name: 'Probe Z here?' })
    await waitFor(() => expect(asks).toHaveFocus())
    await armed()
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    expect(asks).toBeInTheDocument()
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    // nor does a key held down: the repeats of the press that opened it
    fireEvent.keyDown(asks, { ...PROBE, repeat: true })
    fireEvent.keyDown(asks, { key: 'Enter', code: 'Enter', repeat: true })
    expect(asks).toBeInTheDocument()
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    act(() => within(asks).getByRole('button', { name: 'It is over it: probe' }).focus())
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10, overSurface: true }])
  })

  it('Ctrl+J: the jog overlay over Design, jogs with its focus inside; again closes it', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    act(() => t.shell.ui.getState().setMode('design'))
    // Design keeps its letters while the overlay is closed
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toEqual([])
    await t.user.keyboard('{Control>}j{/Control}')
    const overlay = await screen.findByRole('dialog', { name: 'Jog' })
    await waitFor(() => expect(overlay).toHaveFocus())
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [10, 0, 0], feed: 2000 }])
    expect(within(overlay).getByRole('button', { name: 'Go to work zero' })).toBeInTheDocument()
    await t.user.keyboard('{Control>}j{/Control}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Jog' })).toBeNull())
  })

  it('the overlay over a modal dialog: a click in it keeps the dialog open', async () => {
    const t = await renderRun()
    act(() => t.shell.ui.getState().setSettingsOpen(true))
    const settings = await screen.findByRole('dialog', { name: 'Settings' })
    await t.user.keyboard('{Control>}j{/Control}')
    const overlay = await screen.findByRole('dialog', { name: 'Jog' })
    fireEvent.pointerDown(overlay)
    await settle()
    expect(settings).toBeInTheDocument()
    expect(overlay).toBeInTheDocument()
  })

  it('Z− held, then Ctrl (Ctrl+J): the pending jog is dropped; Shift never starts one', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.keyboard('{q>}{Control>}{/Control}{/q}')
    await t.user.keyboard('{Shift>}{Control>}J{/Control}{/Shift}')
    await settle()
    expect(t.callsOf('run.machine.jog')).toEqual([])
    // and the dock toggled
    expect(within(t.dock()).getByRole('button', { name: 'Dock' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  // DF1477: keys for a small wireless keyboard at the machine
  describe('keys that move nothing (DF1477)', () => {
    const step = (t: Awaited<ReturnType<typeof renderRun>>, name: string) =>
      within(t.nav()).getByRole('radio', { name })
    const notice = (t: Awaited<ReturnType<typeof renderRun>>) =>
      t.shell.ui.getState().hotkeyNotice?.text
    /** Every call that moves the machine, sets a zero or switches something. */
    const acts = (t: Awaited<ReturnType<typeof renderRun>>) =>
      t.bridge.calls.filter((c) => /^run\.(machine|workZero|job\.start|probe)/.test(c.name)).length

    it.each([
      ['z', 'KeyZ', 'Set work position'],
      ['x', 'KeyX', 'Set X/Y zero'],
      ['t', 'KeyT', 'Check alignment'],
    ])('Alt+%s opens its dialog and does nothing else', async (key, code, name) => {
      const t = await renderRun()
      await connectAndHome(t)
      t.machine.push({ workZeroSet: true, workZero: [-300, -200, -50] })
      const before = acts(t)
      // held: the repeats open nothing
      fireEvent.keyDown(document.body, { key, code, altKey: true, repeat: true })
      await settle()
      expect(screen.queryByRole('dialog')).toBeNull()
      await t.user.keyboard(`{Alt>}${key}{/Alt}`)
      expect(await screen.findByRole('dialog', { name: new RegExp(`^${name}`) })).toBeVisible()
      await settle()
      expect(acts(t)).toBe(before)
    })

    it('Alt+X with another dock tab in front shows Probing first', async () => {
      const t = await renderRun()
      await connectAndHome(t)
      selectTab(within(t.dock()).getByRole('tab', { name: 'Spindle' }))
      expect(within(t.dock()).queryByRole('button', { name: 'Set X/Y zero…' })).toBeNull()
      await t.user.keyboard('{Alt>}x{/Alt}')
      expect(await screen.findByRole('dialog', { name: 'Set X/Y zero' })).toBeVisible()
    })

    it('Alt+X while a program runs: the button is off, and the key says why', async () => {
      const t = await renderRun()
      await connectAndHome(t)
      t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
      await t.user.keyboard('{Alt>}x{/Alt}')
      await waitFor(() => expect(notice(t)).toBeTruthy())
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('a jog that runs keeps its length and its end', async () => {
      const t = await renderRun()
      await connectAndHome(t)
      await t.user.click(step(t, '1 mm'))
      const plus = within(t.nav()).getByRole('button', { name: 'Jog X+' })
      fireEvent.pointerDown(plus, { button: 0, pointerId: 1 })
      await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(1))
      const held = t.callsOf('run.machine.jog')
      t.machine.push({ state: 'Jog' })
      const cancels = t.callsOf('run.machine.jogCancel').length
      await t.user.keyboard('{Alt>}4{/Alt}')
      expect(step(t, '10 mm')).toBeChecked()
      await settle()
      expect(t.callsOf('run.machine.jog')).toEqual(held)
      expect(t.callsOf('run.machine.jogCancel')).toHaveLength(cancels)
      // released: it ends, as before
      fireEvent.pointerUp(plus, { button: 0, pointerId: 1 })
      await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(cancels + 1))
    })

    it('at a tool change: the step of the dialog’s own jog pad; the other keys do nothing', async () => {
      const t = await renderRun()
      await connectAndHome(t)
      t.machine.push({
        state: 'Idle',
        ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
      })
      const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
      const chosen = () =>
        within(dialog)
          .getAllByRole('radio')
          .find((r) => r.closest('[data-jog-steps]') && r.getAttribute('aria-checked') === 'true')
      const before = chosen()
      expect(before).toBeDefined()
      await t.user.keyboard('{Alt>}1{/Alt}')
      expect(chosen()).not.toBe(before)
      // the run job's progress poll goes on by itself
      const calls = () => t.bridge.calls.filter((c) => c.name !== 'job.get').length
      const sent = calls()
      await t.user.keyboard('{Alt>}zxtr{/Alt}')
      await settle()
      expect(calls()).toBe(sent)
      expect(screen.getAllByRole('dialog')).toHaveLength(1)
    })

    it('Alt+R: 10 % off the feed override per press, and no key raises it', async () => {
      const t = await renderRun()
      await connectAndHome(t)
      t.machine.push({
        state: 'Run',
        overrides: { feed: 100, rapid: 100, spindle: 100 },
        ...t.machine.job('streaming'),
      })
      const sent = () => t.callsOf('run.override.set')
      fireEvent.keyDown(document.body, { key: 'r', code: 'KeyR', altKey: true, repeat: true })
      fireEvent.keyDown(document.body, { key: 'R', code: 'KeyR', altKey: true, shiftKey: true })
      expect(sent()).toEqual([])
      await t.user.keyboard('{Alt>}r{/Alt}')
      await waitFor(() => expect(sent()).toEqual([{ feed: '-10' }]))
      const marks = [...document.querySelectorAll('[data-hotkey]')].map((b) =>
        b.getAttribute('aria-label'),
      )
      expect(marks.filter((n) => n?.startsWith('Increase'))).toEqual([])
    })
  })
})

// Hardening DF677: the app hotkeys' guards (docs/plans/proposal-hotkeys.md#safety,
// docs/conventions/ui.md#app-hotkeys-df677): a key does what its button does and no more, Stop
// always works, Alt keys never while typing, auto-repeat never acts, Start opens the pre-flight,
// the jog overlay, and the jog key then Ctrl/Cmd abort.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { runStoreOf } from '../modes/run/run-store'
import { connectAndHome, renderRun, touchProbe } from '../modes/run/run-mode.fixture'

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

  it('Alt keys: Home and Go to work zero press their buttons; never while typing or on repeat', async () => {
    const t = await renderRun()
    // not connected: Go to work zero is disabled, the key says why
    await t.user.keyboard('{Alt>}0{/Alt}')
    expect(await screen.findByText('Go to work zero')).toBeInTheDocument()
    await connectAndHome(t)
    const homes = t.callsOf('run.machine.home').length
    // a text field keeps Alt+H
    const field = within(t.nav()).getByRole('textbox', { name: 'Custom jog step (mm)' })
    act(() => field.focus())
    await t.user.keyboard('{Alt>}h{/Alt}')
    expect(t.callsOf('run.machine.home')).toHaveLength(homes)
    act(() => field.blur())
    // a repeat never acts
    fireEvent.keyDown(document.body, { key: 'h', code: 'KeyH', altKey: true, repeat: true })
    expect(t.callsOf('run.machine.home')).toHaveLength(homes)
    await t.user.keyboard('{Alt>}h{/Alt}')
    await waitFor(() => expect(t.callsOf('run.machine.home')).toHaveLength(homes + 1))
    // Shift added is another key: no machine key has Shift
    fireEvent.keyDown(document.body, { key: 'H', code: 'KeyH', altKey: true, shiftKey: true })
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
  it('Alt+P at a tool change: names the missing touch, then probes once per touch', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const probes = () => t.callsOf('run.machine.probeZ')
    const notice = () => t.shell.ui.getState().hotkeyNotice?.text
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(notice()).toBe('Touch the plate to the bit: Probe waits until it sees the touch.')
    // still touching: not yet either
    t.machine.push({ pins: 'P' })
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(notice()).toBe('Touching: now let go and put the plate under the bit.')
    expect(probes()).toEqual([])
    t.machine.push({ pins: '' })
    const probe = within(dialog).getByRole('button', { name: 'Probe Z' })
    await waitFor(() => expect(probe).toBeEnabled())
    // a held key's repeats never probe
    fireEvent.keyDown(dialog, { key: 'p', code: 'KeyP', altKey: true, repeat: true })
    expect(probes()).toEqual([])
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(probes()).toEqual([{ plateThickness: 10 }])
    // the touch is used up: the repeats and a second press wait for a new one
    fireEvent.keyDown(dialog, { key: 'p', code: 'KeyP', altKey: true, repeat: true })
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(probes()).toHaveLength(1)
  })

  it('Alt+P with the tool setter’s shared touch and a 3D probe: names the touch, then the tick', async () => {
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
    const notice = () => t.shell.ui.getState().hotkeyNotice?.text
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(notice()).toBe('Touch the plate to the bit: Probe waits until it sees the touch.')
    touchProbe(t)
    await within(dialog).findByText(/may hang below the bit/)
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(notice()).toMatch(/may hang below the bit/)
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    await t.user.click(
      within(dialog).getByRole('checkbox', { name: '3D probe retracted or removed' }),
    )
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
  })

  it('Alt+P at a setup change: presses its Probe Z after the touch', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    const plan = t.plan()
    act(() => runStoreOf(t.bridge).getState().openSetupChange(plan.id, plan.setups[0]!.id))
    await screen.findByRole('dialog', { name: /^Setup change: setup 1/ })
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    expect(t.shell.ui.getState().hotkeyNotice?.text).toMatch(/^Touch the plate to the bit/)
    touchProbe(t)
    await t.user.keyboard('{Alt>}p{/Alt}')
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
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
})

// The second round of Run's hotkeys (DF1518): the jog step, custom step and jog feed keys, the axes'
// zeros, probing, and Ctrl/Cmd+Shift+Z beside Redo. Doc: docs/conventions/ui.md#app-hotkeys-df677
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runStoreOf } from '../modes/run/run-store'
import { connectAndHome, holdClock, renderRun, touchProbe } from '../modes/run/run-mode.fixture'
import { PRIMARY_KEY_ARM_MS } from '../ui/Dialog/primary-key'
import { CUSTOM_HOLD_MS } from './app-hotkeys'

type Run = Awaited<ReturnType<typeof renderRun>>
type Mods = { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean }

const ALT = { altKey: true }
const ALT_SHIFT = { altKey: true, shiftKey: true }
const CTRL_SHIFT = { ctrlKey: true, shiftKey: true }

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)))
const armed = () => act(() => new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS)))
const at = () => document.activeElement ?? document.body
const down = (key: string, code: string, mods: Mods, target: Element = at()) =>
  fireEvent.keyDown(target, { key, code, ...mods })
const up = (key: string, code: string, mods: Mods = {}) =>
  fireEvent.keyUp(at(), { key, code, ...mods })
const press = (key: string, code: string, mods: Mods) => {
  down(key, code, mods)
  up(key, code, mods)
}
const digit = (n: number) => press(String(n), `Digit${n}`, ALT)
const probeKey = () => press('P', 'KeyP', CTRL_SHIFT)

const notice = (t: Run) => t.shell.ui.getState().hotkeyNotice?.text
const steps = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-jog-steps]')!
const checked = (el: HTMLElement) =>
  steps(el).querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('aria-label')
const customField = (el: HTMLElement) =>
  within(el).getByRole('textbox', { name: 'Custom jog step (mm)' })
const toolChange = async (t: Run) => {
  t.machine.push({
    state: 'Idle',
    ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
  })
  return screen.findByRole('dialog', { name: 'Tool change 2' })
}
const setCustom = (el: HTMLElement, value: string) => {
  fireEvent.change(customField(el), { target: { value } })
  fireEvent.keyDown(customField(el), { key: 'Enter' })
}
/** Every call that moves the machine or changes a zero. */
const acts = (t: Run) =>
  t.bridge.calls.filter((c) => /^run\.(machine|workZero|job\.start|probe)/.test(c.name)).length

afterEach(() => vi.useRealTimers())

describe('jog step keys (DF1518)', () => {
  it('Alt+1 to Alt+7: the presets by position, named; not on repeat or while typing', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const before = acts(t)
    for (const [i, name] of [
      '0.1 mm',
      '1 mm',
      '5 mm',
      '10 mm',
      '20 mm',
      '50 mm',
      '100 mm',
    ].entries()) {
      digit(i + 1)
      expect(checked(t.nav())).toBe(name)
      expect(notice(t)).toBe(name)
    }
    down('1', 'Digit1', { ...ALT, repeat: true })
    expect(checked(t.nav())).toBe('100 mm')
    act(() => customField(t.nav()).focus())
    digit(1)
    expect(checked(t.nav())).toBe('100 mm')
    expect(acts(t)).toBe(before)
  })

  it('Alt+8: 1/2 D, then 1 D, in turn; from another step the one used last', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    digit(4)
    digit(8)
    expect(checked(t.nav())).toMatch(/^1\/2 D/)
    digit(8)
    expect(checked(t.nav())).toMatch(/^1 D/)
    expect(notice(t)).toMatch(/^1 D/)
    digit(1)
    digit(8)
    expect(checked(t.nav())).toMatch(/^1 D/)
    digit(8)
    expect(checked(t.nav())).toMatch(/^1\/2 D/)
  })

  it('Alt+8 without a known tool: says so and keeps the step', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    digit(4)
    act(() => runStoreOf(t.bridge).setState({ toolOut: true } as never))
    digit(8)
    expect(checked(t.nav())).toBe('10 mm')
    expect(notice(t)).toBe('No tool known')
  })

  it('a disabled picker: says so instead of a step it did not take', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    digit(2)
    const next = document.querySelector<HTMLButtonElement>('button[data-hotkey="jogStep3"]')!
    next.disabled = true
    digit(3)
    expect(checked(t.nav())).toBe('1 mm')
    expect(notice(t)).not.toBe('5 mm')
  })

  it('Alt+- and Alt+=: the jog feed by one step, on the number pad too, to its ends', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const feed = () =>
      within(t.nav())
        .getByRole('slider', { name: /jog feed/i })
        .getAttribute('aria-valuetext')
    expect(feed()).toBe('2000 mm/min')
    press('=', 'Equal', ALT)
    expect(feed()).toBe('2100 mm/min')
    expect(notice(t)).toBe('2100 mm/min')
    down('=', 'Equal', { ...ALT, repeat: true })
    expect(feed()).toBe('2100 mm/min')
    press('-', 'Minus', ALT)
    press('-', 'NumpadSubtract', ALT)
    expect(feed()).toBe('1900 mm/min')
    press('+', 'NumpadAdd', ALT)
    expect(feed()).toBe('2000 mm/min')
    for (let i = 0; i < 25; i++) press('-', 'Minus', ALT)
    expect(feed()).toBe('100 mm/min')
    expect(notice(t)).toBe('100 mm/min, the lowest')
  })

  it('while the spindle turns: the cutting jog feed, the other one kept', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ spindle: 12000 })
    press('-', 'Minus', ALT)
    expect(notice(t)).toBe('Cutting: 500 mm/min')
    t.machine.push({ spindle: 0 })
    expect(within(t.nav()).getByRole('slider', { name: 'Jog feed' })).toHaveAttribute(
      'aria-valuetext',
      '2000 mm/min',
    )
  })

  it('at a tool change they act on the dialog’s own jog pad', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const dialog = await toolChange(t)
    digit(1)
    expect(checked(dialog)).toBe('0.1 mm')
    press('=', 'Equal', ALT)
    expect(notice(t)).toBe('2100 mm/min')
  })
})

describe('the custom step’s key (DF1518)', () => {
  it('no value yet: the press opens the field; its repeats type nothing', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    down('9', 'Digit9', ALT)
    expect(customField(t.nav())).toHaveFocus()
    // `fireEvent` returns false when the key's default (the digit) was prevented
    expect(down('9', 'Digit9', { ...ALT, repeat: true })).toBe(false)
    // the Alt let go first: still the held key's digits
    up('Alt', 'AltLeft')
    expect(down('9', 'Digit9', { repeat: true })).toBe(false)
    up('9', 'Digit9')
    // a digit typed after the release is the field's
    expect(down('9', 'Digit9', {})).toBe(true)
  })

  it('press chooses it; held 2.5 s the field opens with its text selected', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    setCustom(t.nav(), '2.5')
    digit(4)
    vi.useFakeTimers()
    down('9', 'Digit9', ALT)
    expect(steps(t.nav()).querySelector('input')).toHaveAttribute('data-state', 'on')
    expect(notice(t)).toBe('2.5 mm')
    act(() => void vi.advanceTimersByTime(CUSTOM_HOLD_MS - 100))
    expect(customField(t.nav())).not.toHaveFocus()
    act(() => void vi.advanceTimersByTime(200))
    const field = customField(t.nav()) as HTMLInputElement
    expect(field).toHaveFocus()
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 3])
    expect(down('9', 'Digit9', { ...ALT, repeat: true })).toBe(false)
    expect(field).toHaveValue('2.5')
  })

  it.each([
    ['released', () => up('9', 'Digit9', ALT)],
    ['the Alt released', () => up('Alt', 'AltLeft')],
    ['another key', () => down('1', 'Digit1', ALT)],
    ['the window left', () => fireEvent.blur(window)],
  ])('no field after a shorter hold: %s', async (_name, end) => {
    const t = await renderRun()
    await connectAndHome(t)
    setCustom(t.nav(), '2.5')
    vi.useFakeTimers()
    down('9', 'Digit9', ALT)
    act(() => void vi.advanceTimersByTime(1000))
    end()
    act(() => void vi.advanceTimersByTime(CUSTOM_HOLD_MS * 2))
    expect(customField(t.nav())).not.toHaveFocus()
  })

  it('a dialog that opens during the hold keeps its focus', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    setCustom(t.nav(), '2.5')
    down('9', 'Digit9', ALT)
    const dialog = await toolChange(t)
    await act(() => new Promise((r) => setTimeout(r, CUSTOM_HOLD_MS + 100)))
    expect(customField(dialog)).not.toHaveFocus()
  })

  it('Enter commits and leaves, and the jog keys work again; typing never jogs', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    down('9', 'Digit9', ALT)
    up('9', 'Digit9', ALT)
    const field = customField(t.nav())
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toEqual([])
    // not a number: it stays, with its reason
    await t.user.keyboard('{Enter}')
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(field, { target: { value: '2.5' } })
    await t.user.keyboard('{Enter}')
    expect(field).not.toHaveFocus()
    expect(field).toHaveValue('2.5')
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [2.5, 0, 0], feed: 2000 }])
  })

  it('Escape restores and leaves', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    setCustom(t.nav(), '2.5')
    const field = customField(t.nav())
    act(() => field.focus())
    fireEvent.change(field, { target: { value: '7' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(field).not.toHaveFocus()
    expect(field).toHaveValue('2.5')
    digit(9)
    expect(notice(t)).toBe('2.5 mm')
  })

  it('in a dialog Enter gives the dialog the focus: its jog keys work, nothing continues', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const dialog = await toolChange(t)
    await armed()
    t.machine.push({ workZero: [0, 0, -3] })
    down('9', 'Digit9', ALT)
    up('9', 'Digit9', ALT)
    const field = customField(dialog)
    expect(field).toHaveFocus()
    // (focus-guard.ts acts within the task of a focus move)
    await settle()
    fireEvent.change(field, { target: { value: '2' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(dialog).toHaveFocus()
    // Enter still held
    fireEvent.keyDown(dialog, { key: 'Enter', repeat: true })
    await settle()
    expect(t.callsOf('run.job.continue')).toEqual([])
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [2, 0, 0], feed: 2000 }])
  })
})

describe('the axes’ zeros (DF1518)', () => {
  const ready = async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    act(() => (document.activeElement as HTMLElement).blur())
    return t
  }

  it.each([
    ['X', 'KeyX', ['x']],
    ['Y', 'KeyY', ['y']],
    ['Z', 'KeyZ', ['z']],
  ])('Alt+Shift+%s sets that zero alone, once', async (key, code, axes) => {
    const t = await ready()
    down(key, code, { ...ALT_SHIFT, repeat: true })
    act(() => customField(t.nav()).focus())
    down(key, code, ALT_SHIFT)
    expect(t.callsOf('run.workZero.set')).toEqual([])
    act(() => customField(t.nav()).blur())
    press(key, code, ALT_SHIFT)
    await settle()
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes }])
    expect(runStoreOf(t.bridge).getState().goTo).toBeUndefined()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    ['X', 'KeyX', 'x'],
    ['Y', 'KeyY', 'y'],
    ['Z', 'KeyZ', 'z'],
  ])('Ctrl+Shift+%s goes to that zero, as its button', async (key, code, axis) => {
    const t = await ready()
    t.machine.push({ workZeroSet: true, workZero: [-300, -200, -50] })
    const goTo = () => runStoreOf(t.bridge).getState().goTo
    down(key, code, { ...CTRL_SHIFT, repeat: true })
    act(() => customField(t.nav()).focus())
    down(key, code, CTRL_SHIFT)
    expect(goTo()).toBeUndefined()
    act(() => customField(t.nav()).blur())
    press(key, code, CTRL_SHIFT)
    expect(goTo()).toEqual({ frame: 'work', axis, zero: true })
    expect(t.callsOf('run.workZero.set')).toEqual([])
  })

  it('refused while a program runs: the button’s reason', async () => {
    const t = await ready()
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    const before = acts(t)
    press('X', 'KeyX', ALT_SHIFT)
    expect(notice(t)).toBeTruthy()
    act(() => t.shell.ui.getState().dismissHotkeyNotice())
    press('X', 'KeyX', CTRL_SHIFT)
    expect(notice(t)).toBeTruthy()
    await settle()
    expect(acts(t)).toBe(before)
  })

  it('at a tool change: only the zero the dialog shows, and not in its first moment', async () => {
    const t = await ready()
    const clock = holdClock()
    await toolChange(t)
    press('Z', 'KeyZ', ALT_SHIFT)
    expect(notice(t)).toBe('The dialog just opened: press again')
    clock.pass(PRIMARY_KEY_ARM_MS)
    press('X', 'KeyX', ALT_SHIFT)
    press('Z', 'KeyZ', CTRL_SHIFT)
    press(')', 'Digit0', CTRL_SHIFT)
    press('H', 'KeyH', CTRL_SHIFT)
    await settle()
    expect(t.callsOf('run.workZero.set')).toEqual([])
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    press('Z', 'KeyZ', ALT_SHIFT)
    await settle()
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes: ['z'] }])
  })

  it('Ctrl+Shift+Z in Run never redoes: key, menu key, over a dialog, in a field; the item does', async () => {
    const t = await ready()
    const redos = () => t.callsOf('history.redo').length
    // a step to redo: what the shell asks first
    t.bridge.handle('history.list', () => ({
      ok: true,
      value: { undo: [], redo: [{ id: 'r1', label: 'Add pocket', mode: 'run' }] },
      revision: 0,
    }))
    t.bridge.handle('history.redo', () => ({ ok: true, value: {}, revision: 0 }))
    press('Z', 'KeyZ', CTRL_SHIFT)
    act(() => runStoreOf(t.bridge).setState({ goTo: undefined }))
    await settle()
    act(() => (document.activeElement as HTMLElement).blur())
    act(() => t.bridge.emitMenu('edit.redo', true))
    act(() => customField(t.nav()).focus())
    // the field's own redo is left to it
    expect(down('Z', 'KeyZ', CTRL_SHIFT)).toBe(true)
    act(() => customField(t.nav()).blur())
    act(() => t.shell.ui.getState().setSettingsOpen(true))
    await screen.findByRole('dialog', { name: 'Settings' })
    press('Z', 'KeyZ', CTRL_SHIFT)
    act(() => t.shell.ui.getState().setSettingsOpen(false))
    await settle()
    expect(redos()).toBe(0)
    // Ctrl+Y and the menu item still redo
    press('y', 'KeyY', { ctrlKey: true })
    await waitFor(() => expect(redos()).toBe(1))
    act(() => t.bridge.emitMenu('edit.redo'))
    await settle()
    // (within the key echo's time: once more after it)
    await act(() => new Promise((r) => setTimeout(r, 300)))
    act(() => t.bridge.emitMenu('edit.redo'))
    await waitFor(() => expect(redos()).toBe(2))
  })

  it('Ctrl+Shift+Z in Design and Plan is Redo, by the key and by the menu’s key', async () => {
    const t = await ready()
    t.bridge.handle('history.redo', () => ({ ok: true, value: {}, revision: 0 }))
    for (const [i, mode] of (['design', 'plan'] as const).entries()) {
      act(() => t.shell.ui.getState().setMode(mode))
      press('Z', 'KeyZ', CTRL_SHIFT)
      await waitFor(() => expect(t.callsOf('history.redo')).toHaveLength(2 * i + 1))
      await act(() => new Promise((r) => setTimeout(r, 320)))
      act(() => t.bridge.emitMenu('edit.redo', true))
      await waitFor(() => expect(t.callsOf('history.redo')).toHaveLength(2 * i + 2))
      await act(() => new Promise((r) => setTimeout(r, 320)))
    }
    expect(runStoreOf(t.bridge).getState().goTo).toBeUndefined()
  })
})

describe('probing (DF1518)', () => {
  const probes = (t: Run) => t.callsOf('run.machine.probeZ')

  it('Ctrl+Shift+P opens “Probe Z?”; presses in a row probe nothing; after a touch one probe', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    // a touch from before the opening
    touchProbe(t)
    probeKey()
    const confirm = await screen.findByRole('alertdialog', { name: 'Probe Z?' })
    probeKey()
    probeKey()
    expect(probes(t)).toEqual([])
    expect(notice(t)).toMatch(/^Touch the plate to the bit/)
    // touching still
    t.machine.push({ pins: 'P' })
    probeKey()
    expect(probes(t)).toEqual([])
    t.machine.push({ pins: '' })
    down('P', 'KeyP', { ...CTRL_SHIFT, repeat: true })
    expect(probes(t)).toEqual([])
    expect(within(confirm).getByRole('button', { name: 'Probe' })).toBeEnabled()
    probeKey()
    expect(probes(t)).toEqual([{ plateThickness: 10 }])
    // the dialog is gone: a further press asks anew
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    probeKey()
    await screen.findByRole('alertdialog', { name: 'Probe Z?' })
    probeKey()
    expect(probes(t)).toHaveLength(1)
  })

  it('Alt+P only opens it: again, after a touch, it still probes nothing', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    press('p', 'KeyP', ALT)
    await screen.findByRole('alertdialog', { name: 'Probe Z?' })
    touchProbe(t)
    press('p', 'KeyP', ALT)
    await settle()
    expect(probes(t)).toEqual([])
    // Enter stays the dialog's
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(probes(t)).toHaveLength(1))
  })

  it('at a tool change Alt+P goes to the inline Probe Z; Ctrl+Shift+P presses it, once armed', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    const clock = holdClock()
    const dialog = await toolChange(t)
    touchProbe(t)
    // meant for the window below
    probeKey()
    expect(probes(t)).toEqual([])
    expect(notice(t)).toBe('The dialog just opened: press again')
    clock.pass(PRIMARY_KEY_ARM_MS)
    press('p', 'KeyP', ALT)
    expect(within(dialog).getByRole('button', { name: 'Probe Z' })).toHaveFocus()
    expect(probes(t)).toEqual([])
    // a field keeps its keys
    act(() => customField(dialog).focus())
    probeKey()
    expect(probes(t)).toEqual([])
    await settle()
    act(() => dialog.focus())
    probeKey()
    probeKey()
    expect(probes(t)).toHaveLength(1)
    // each probe needs its own touch, made after the last one
    await settle()
    touchProbe(t)
    probeKey()
    expect(probes(t)).toHaveLength(2)
  })
})

// docs/modes/run-goto.md#keyboard
describe('Ctrl/Cmd+G: Go to in Run, Generate toolpaths in Plan (DF1661)', () => {
  const ctrlG = (mods: Mods = {}, target?: Element) =>
    down('g', 'KeyG', { ctrlKey: true, ...mods }, target)
  const goTo = () => screen.queryByRole('dialog', { name: 'Go to' })
  /** A key of the test before no longer counts as handled (`key-echo.ts`). */
  const echoOver = () => act(() => new Promise((r) => setTimeout(r, 320)))
  const generated = (t: Run) => t.callsOf('plan.toolpath.generate').length

  it('in Run it opens Go to and does nothing else; open, the dialog stays as it is', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const before = acts(t)
    const generatedBefore = generated(t)
    ctrlG()
    const dialog = await screen.findByRole('dialog', { name: 'Go to' })
    expect(within(dialog).getByRole('radio', { name: 'Work (G54)' })).toBeChecked()
    const x = within(dialog).getByRole('textbox', { name: 'X' })
    expect(x).toHaveFocus()
    fireEvent.change(x, { target: { value: '12' } })
    const request = runStoreOf(t.bridge).getState().goTo
    // in its field, on the dialog itself, and as the menu's key
    ctrlG()
    ctrlG({}, dialog)
    act(() => dialog.focus())
    await echoOver()
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    act(() => t.bridge.emitMenu('plan.generate', true))
    await settle()
    focused.mockRestore()
    expect(runStoreOf(t.bridge).getState().goTo).toBe(request)
    expect(x).toHaveValue('12')
    expect(acts(t)).toBe(before)
    expect(generated(t)).toBe(generatedBefore)
  })

  it('as the menu’s accelerator too; the menu item itself does nothing in Run', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const generatedBefore = generated(t)
    await echoOver()
    act(() => t.bridge.emitMenu('plan.generate'))
    await settle()
    expect(goTo()).toBeNull()
    // pressed in the Library window, which hands the menu's items on
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    act(() => t.bridge.emitMenu('plan.generate', true))
    await settle()
    expect(goTo()).toBeNull()
    focused.mockReturnValue(true)
    act(() => t.bridge.emitMenu('plan.generate', true))
    expect(await screen.findByRole('dialog', { name: 'Go to' })).toBeVisible()
    focused.mockRestore()
    expect(generated(t)).toBe(generatedBefore)
  })

  it('nothing unconnected, during a job, on repeat, while typing or behind another dialog', async () => {
    const t = await renderRun()
    ctrlG()
    expect(goTo()).toBeNull()
    await connectAndHome(t)
    ctrlG({ repeat: true })
    ctrlG({ shiftKey: true })
    act(() => customField(t.nav()).focus())
    ctrlG()
    expect(goTo()).toBeNull()
    act(() => customField(t.nav()).blur())
    act(() => t.shell.ui.getState().setShortcutsOpen(true))
    await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    ctrlG()
    expect(goTo()).toBeNull()
    act(() => t.shell.ui.getState().setShortcutsOpen(false))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    ctrlG()
    await settle()
    expect(goTo()).toBeNull()
  })

  it('at a tool change it presses the dialog’s own Go to…, once armed', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const clock = holdClock()
    const dialog = await toolChange(t)
    ctrlG({}, dialog)
    expect(goTo()).toBeNull()
    clock.pass(PRIMARY_KEY_ARM_MS)
    const button = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Go to…' })
    expect(button).toHaveAttribute('aria-keyshortcuts', 'Control+G')
    act(() => customField(dialog).focus())
    ctrlG()
    expect(goTo()).toBeNull()
    button.disabled = true
    ctrlG({}, dialog)
    expect(goTo()).toBeNull()
    button.disabled = false
    ctrlG({}, dialog)
    expect(await screen.findByRole('dialog', { name: 'Go to' })).toBeVisible()
    expect(t.callsOf('run.job.continue')).toEqual([])
  })

  it('in Plan it still generates, by the key and by the menu, and never opens Go to', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    act(() => t.shell.ui.getState().setMode('plan'))
    const button = await within(t.nav()).findByRole('button', { name: 'Generate toolpaths' })
    await waitFor(() => expect(button).toBeEnabled())
    const click = vi.spyOn(button as HTMLButtonElement, 'click').mockImplementation(() => {})
    await echoOver()
    act(() => t.bridge.emitMenu('plan.generate'))
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    act(() => t.bridge.emitMenu('plan.generate', true))
    await waitFor(() => expect(click).toHaveBeenCalledTimes(2))
    ctrlG()
    await waitFor(() => expect(click).toHaveBeenCalledTimes(3))
    // the menu's echo of the same key is skipped
    act(() => t.bridge.emitMenu('plan.generate', true))
    await settle()
    expect(click).toHaveBeenCalledTimes(3)
    expect(goTo()).toBeNull()
  })
})

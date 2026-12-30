// @module-tag heavy
// Hardening DF1674 RS4: the active run's layout: what folds, hides and comes back, what is never
// written, and that safety and gates follow the live status, not the layout and its delays.
// Doc: docs/modes/run-layout.md#the-active-run-df1674
import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunStatus } from '../../../../core/run/service'
import { ALERT_CLICK_MS } from './alert-room'
import { renderRun } from './run-mode.fixture'
import { INTO_ACTIVE_MS, OUT_OF_ACTIVE_MS } from './run-view'

type T = Awaited<ReturnType<typeof renderRun>>
type Phase = NonNullable<RunStatus['job']>['phase']
const OPEN = {
  state: 'open',
  target: 'serial',
  timeScale: 1,
  port: { path: '/dev/ttyTEST', baud: 115200 },
} as const

const nav = (t: T) => within(t.nav())
const inspector = () => within(screen.getByRole('complementary', { name: 'Inspector' }))
const toggle = (t: T, name: string) =>
  nav(t).getByRole('region', { name }).querySelector<HTMLButtonElement>('h3 button')!
const open = (t: T, name: string) => toggle(t, name).getAttribute('aria-expanded') === 'true'
const machine = () => within(screen.getAllByRole('group', { name: 'Machine' })[0]!)
const tabs = (t: T) =>
  within(t.dock())
    .queryAllByRole('tab')
    .map((x) => x.textContent)
const pass = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms)
  })
const saved = (t: T) => {
  const { inspectorGroups, dockLayouts } = t.shell.settings.getState().settings
  return JSON.stringify({ inspectorGroups, dockLayouts })
}

/** Connected to a machine, homed, idle, the inspector open; then the clock is the test's. */
async function start(): Promise<T> {
  const t = await renderRun({ bottom: true })
  await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
  t.machine.push({ connection: OPEN, state: 'Idle', homed: true, workZero: [10, 10, -5] })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  return t
}
const to = (t: T, state: string, phase?: Phase, over: object = {}) =>
  t.machine.push({
    state,
    ...(phase === undefined ? { job: undefined } : t.machine.job(phase as 'streaming')),
    ...over,
  } as Partial<RunStatus>)
const active = (t: T) => {
  to(t, 'Run', 'streaming')
  pass(INTO_ACTIVE_MS)
}

/** Reset and Stop, and Feed hold while it streams: there, enabled, under nothing folded. */
function safe(streaming: boolean): void {
  // a tool change's window hides what is under it from the accessibility tree: by the text
  const machine = document.querySelector<HTMLElement>('[role="group"][aria-label="Machine"]')!
  const button = (name: string) => within(machine).getByText(name, { selector: 'button' })
  const all = [
    document.querySelector('[data-run-connection-bar] [aria-label="Reset (immediate)"]')!,
    button('Stop'),
    ...(streaming ? [button('Feed hold')] : []),
  ]
  for (const b of all) {
    expect(b).toBeEnabled()
    expect(b).toBeVisible()
    // lifted over every window (Run.module.css .aboveOverlays, StopControl.module.css)
    expect(b).toHaveAttribute('data-safety')
    expect(b.closest('[data-run-panel], [data-dock-tab]')).toBeNull()
  }
}

afterEach(() => void vi.useRealTimers())

describe('Run: the active run (DF1674 RS4)', () => {
  it('folds and locks Homing and Jog, opens Overrides, hides zeroing and the other tabs', async () => {
    const t = await start()
    const before = saved(t)
    const all = tabs(t)
    expect([open(t, 'Homing'), open(t, 'Jog'), open(t, 'Overrides')]).toEqual([true, true, false])
    to(t, 'Run', 'streaming')
    // a program of a few lines moves nothing
    pass(INTO_ACTIVE_MS - 50)
    expect(open(t, 'Jog')).toBe(true)
    pass(50)
    expect([open(t, 'Homing'), open(t, 'Jog'), open(t, 'Overrides')]).toEqual([false, false, true])
    expect(toggle(t, 'Homing')).toBeDisabled()
    expect(toggle(t, 'Jog')).toBeDisabled()
    expect(nav(t).getByRole('region', { name: 'Jog' })).not.toHaveAttribute('data-pinned')
    expect(tabs(t)).toEqual([expect.stringMatching(/^gCode/)])
    expect(inspector().queryByRole('button', { name: /work zero to here|^Go to/ })).toBeNull()
    expect(inspector().queryByRole('region', { name: /slots/i })).toBeNull()
    // the numbers and the G54 line stay
    expect(inspector().getByRole('table', { name: 'Position' })).toBeVisible()
    expect(inspector().getByText(/^G54/)).toBeVisible()

    // the end: at once, as it was
    to(t, 'Idle')
    expect([open(t, 'Homing'), open(t, 'Jog'), open(t, 'Overrides')]).toEqual([true, true, false])
    expect(tabs(t)).toEqual(all)
    expect(saved(t)).toBe(before)
  })

  it('a fold made in a run is not written; a short hold moves nothing, a long one unlocks', async () => {
    const t = await start()
    const before = saved(t)
    active(t)
    act(() => toggle(t, 'Overrides').click())
    expect(open(t, 'Overrides')).toBe(false)
    to(t, 'Hold:0', 'held')
    pass(OUT_OF_ACTIVE_MS - 100)
    expect(toggle(t, 'Jog')).toBeDisabled()
    expect(tabs(t)).toHaveLength(1)
    pass(100)
    // GRBL cannot jog in a hold: folded, but may be opened
    expect(open(t, 'Jog')).toBe(false)
    expect(toggle(t, 'Jog')).toBeEnabled()
    expect(tabs(t).length).toBeGreaterThan(1)
    act(() => toggle(t, 'Homing').click())
    expect(open(t, 'Homing')).toBe(true)
    // the pad is back at a tool change, at once
    active(t)
    to(t, 'Idle', 'toolChange')
    expect(open(t, 'Jog')).toBe(true)
    expect(saved(t)).toBe(before)
  })

  it('gives the pass list its height: a simulation’s controls fold, the current tool goes', async () => {
    const t = await start()
    const shown = () =>
      nav(t).getByRole('button', { name: 'Connection' }).getAttribute('aria-expanded')
    const sim = { connection: { state: 'open', target: 'virtual', timeScale: 1 } } as const
    to(t, 'Idle', undefined, sim)
    expect(shown()).toBe('true')
    active(t)
    expect(shown()).toBe('false')
    expect(t.nav().querySelector('[data-current-tool]')).toBeNull()
    // a click opens them, for as long as this connection
    act(() => nav(t).getByRole('button', { name: 'Connection' }).click())
    expect(nav(t).getByRole('combobox', { name: 'Time scale' })).toBeVisible()
    to(t, 'Idle')
    expect(shown()).toBe('true')
  })

  it('a run shows the sidebar from the top; Homing in view goes back where it was', async () => {
    const t = await start()
    const panel = t.nav().querySelector<HTMLElement>('[data-run-panel]')!
    const homing = panel.querySelector<HTMLElement>('[data-run-homing]')!
    homing.scrollIntoView = () => void (panel.scrollTop = 40)
    to(t, 'Idle', undefined, { homed: false })
    expect(panel.scrollTop).toBe(40)
    // the sections changed their height: no scroll of the user's
    panel.scrollTop = 35
    to(t, 'Idle', undefined, { homed: true })
    expect(panel.scrollTop).toBe(0)
    // GRBL's lock at switch-on is no alert: with the pointer still at Connect too
    fireEvent.pointerEnter(panel)
    to(t, 'Alarm', undefined, { homed: false })
    expect(panel.scrollTop).toBe(40)
    to(t, 'Idle', undefined, { homed: true, alarm: undefined })
    expect(panel.scrollTop).toBe(0)
    // the user's own scroll stays
    to(t, 'Idle', undefined, { homed: false })
    fireEvent.wheel(panel)
    panel.scrollTop = 90
    to(t, 'Idle', undefined, { homed: true })
    expect(panel.scrollTop).toBe(90)
    // not for an alarm: the passes stay in view, its panel and Reset are above
    to(t, 'Alarm', undefined, { homed: false, alarm: { code: 1, text: 'Hard limit' } })
    expect(panel.scrollTop).toBe(90)
    to(t, 'Idle', undefined, { homed: true, alarm: undefined })
    active(t)
    expect(panel.scrollTop).toBe(0)
  })

  it('a tab that is away keeps its content mounted', async () => {
    const t = await start()
    const panel = () => t.dock().querySelector('[data-run-tab="probing"]')
    const before = panel()
    expect(before).not.toBeNull()
    active(t)
    expect(tabs(t)).toHaveLength(1)
    to(t, 'Idle')
    expect(panel()).toBe(before)
  })

  it('Stop, Feed hold and Reset are in reach in every state and all through the delays', async () => {
    const t = await start()
    const states: [string, Phase][] = [
      ['Run', 'streaming'],
      ['Hold:0', 'held'],
      ['Run', 'streaming'],
      ['Idle', 'toolChange'],
      ['Jog', 'toolChange'],
      ['Run', 'streaming'],
      ['Hold:0', 'programPause'],
      ['Run', 'streaming'],
      ['Hold:0', 'stopping'],
      ['Run', 'streaming'],
      ['Door:1', 'held'],
      ['Run', 'streaming'],
      ['Idle', 'headChange'],
    ]
    for (const [state, phase] of states) {
      to(t, state, phase)
      safe(phase === 'streaming')
      for (let ms = 0; ms < 1200; ms += 200) {
        pass(200)
        safe(phase === 'streaming')
      }
    }
    // with the layout still the active run's
    for (const [state, phase] of states) {
      active(t)
      to(t, state, phase)
      safe(phase === 'streaming')
    }
  })

  it('gates follow the status, never the layout', async () => {
    const t = await start()
    const setup = () => nav(t).getByRole('combobox', { name: 'Setup' })
    const home = () => t.nav().querySelector('button[data-hotkey="home"]')
    expect(setup()).toBeEnabled()
    expect(home()).toBeEnabled()
    // streaming, the layout not there yet: refused already
    to(t, 'Run', 'streaming')
    expect(open(t, 'Homing')).toBe(true)
    expect(home()).toBeDisabled()
    expect(setup()).toBeDisabled()
    pass(INTO_ACTIVE_MS)
    // held, the layout still the active run's: Resume at once
    to(t, 'Hold:0', 'held')
    expect(toggle(t, 'Jog')).toBeDisabled()
    expect(machine().getByRole('button', { name: 'Resume' })).toBeEnabled()
    expect(setup()).toBeDisabled()
    to(t, 'Idle')
    expect(setup()).toBeEnabled()
    expect(home()).toBeEnabled()
  })

  it('alarm, door and lost connection show at once over the active run’s layout', async () => {
    const t = await start()
    const above = () => t.nav().querySelector<HTMLElement>('[data-run-alerts]')!
    const urgent: [string, () => void, string][] = [
      [
        'alarm',
        () => to(t, 'Alarm', 'streaming', { alarm: { code: 1, text: 'Hard limit' }, homed: true }),
        '[class*="alarmPanel"]',
      ],
      ['door', () => to(t, 'Door:1'), '[class*="alarmPanel"]'],
      [
        'lost',
        () =>
          t.machine.push({
            connection: {
              state: 'closed',
              target: 'serial',
              timeScale: 1,
              lost: { target: 'serial' },
            },
            job: undefined,
          } as unknown as Partial<RunStatus>),
        '[data-lost]',
      ],
    ]
    for (const [name, happen, panel] of urgent) {
      to(t, 'Idle', undefined, { connection: OPEN, homed: true, alarm: undefined })
      active(t)
      expect(toggle(t, 'Jog'), name).toBeDisabled()
      expect(above().querySelector(panel), name).toBeNull()
      // no timer runs between
      happen()
      expect(above().querySelector(panel), name).toBeVisible()
      expect(open(t, 'Homing'), name).toBe(true)
    }
    // and in the wait after a hold
    to(t, 'Idle', undefined, { connection: OPEN, homed: true, alarm: undefined })
    active(t)
    to(t, 'Hold:0', 'held')
    pass(300)
    urgent[0]![1]()
    expect(above().querySelector('[class*="alarmPanel"]')).toBeVisible()
    expect(open(t, 'Homing')).toBe(true)
  })

  it('an alarm moves nothing under the pointer: the panel lies over, the folds wait', async () => {
    const t = await start()
    const panel = t.nav().querySelector<HTMLElement>('[data-run-panel]')!
    const alerts = t.nav().querySelector<HTMLElement>('[data-run-alerts]')!
    const room = alerts.parentElement!
    const alarm = () =>
      to(t, 'Alarm', undefined, { alarm: { code: 1, text: 'Hard limit' }, homed: false })
    const height = (px: number) =>
      Object.defineProperty(alerts, 'offsetHeight', { configurable: true, value: px })
    const shown = () => alerts.querySelector('[class*="alarmPanel"]')

    // pressing Feed − in the run as the alarm comes
    active(t)
    height(120)
    fireEvent.pointerEnter(panel)
    alarm()
    expect(shown()).toBeVisible()
    expect([open(t, 'Homing'), open(t, 'Jog'), open(t, 'Overrides')]).toEqual([false, false, true])
    expect(room.style.height).not.toBe('120px')
    // the waiting layout is no gate
    expect(toggle(t, 'Homing')).toBeEnabled()
    pass(5000)
    expect(open(t, 'Homing')).toBe(false)
    // the pointer leaves: the room and the folds follow
    fireEvent.pointerLeave(panel)
    expect(open(t, 'Homing')).toBe(true)
    expect(open(t, 'Overrides')).toBe(false)
    expect(room.style.height).toBe('120px')

    // idle, Jog open: it stays where it is, also when the connection is lost
    to(t, 'Idle', undefined, { homed: true, alarm: undefined })
    fireEvent.pointerEnter(panel)
    t.machine.push({
      connection: { state: 'closed', target: 'serial', timeScale: 1, lost: { target: 'serial' } },
    } as unknown as Partial<RunStatus>)
    expect(alerts.querySelector('[data-lost]')).toBeVisible()
    const connection = panel.querySelector('[data-run-connection]')
    expect(connection).not.toBeVisible()
    expect(nav(t).getByRole('region', { name: 'Overrides' })).toBeVisible()
    fireEvent.pointerLeave(panel)
    expect(connection).toBeVisible()
    expect(nav(t).queryByRole('region', { name: 'Overrides' })).toBeNull()

    // without the pointer there: at once
    to(t, 'Idle', undefined, { connection: OPEN, homed: true, alarm: undefined })
    active(t)
    alarm()
    expect(open(t, 'Homing')).toBe(true)
  })

  it('follows where the pointer is, also when the control under it was removed (DF1693)', async () => {
    const t = await start()
    const panel = t.nav().querySelector<HTMLElement>('[data-run-panel]')!
    const alerts = t.nav().querySelector<HTMLElement>('[data-run-alerts]')!
    const room = alerts.parentElement!
    Object.defineProperty(alerts, 'offsetHeight', { configurable: true, value: 120 })
    const section = panel.querySelector('section')!
    const outside = t.dock()
    const alarm = () => to(t, 'Alarm', undefined, { alarm: { code: 1, text: 'Hard limit' } })
    // Homing is folded in it, and an alarm opens it
    const run = () => {
      to(t, 'Idle', undefined, { homed: true, alarm: undefined })
      active(t)
      expect(open(t, 'Homing')).toBe(false)
    }

    // Chromium: the control under the pointer is removed as a window opens over it. No pointerout;
    // the window's pointerover names what the control was in
    run()
    fireEvent.pointerEnter(panel)
    alarm()
    expect(room.style.height).not.toBe('120px')
    expect(open(t, 'Homing')).toBe(false)
    fireEvent.pointerOver(outside, { relatedTarget: section })
    expect(room.style.height).toBe('120px')
    expect(open(t, 'Homing')).toBe(true)

    // the other way round: a window closed over the sidebar, and nothing may move there
    run()
    room.style.height = '0px'
    fireEvent.pointerOver(section, { relatedTarget: outside })
    alarm()
    expect(room.style.height).toBe('0px')
    expect(open(t, 'Homing')).toBe(false)

    // what a control of the sidebar opened belongs to it: it would move with its control
    fireEvent.click(within(panel).getAllByRole('button', { name: /^About / })[0]!)
    const popup = document.querySelector('[data-radix-popper-content-wrapper]')!
    expect(panel.contains(popup)).toBe(false)
    fireEvent.pointerOver(popup, { relatedTarget: section })
    expect(room.style.height).toBe('0px')
    // out of the app's window
    fireEvent.pointerOut(popup, { relatedTarget: null })
    expect(room.style.height).toBe('120px')
  })

  it('a click meant for what the alarm covered presses nothing in it; Reset takes every click', async () => {
    const t = await start()
    const panel = t.nav().querySelector<HTMLElement>('[data-run-panel]')!
    fireEvent.pointerEnter(panel)
    to(t, 'Alarm', undefined, {
      alarm: { code: 1, text: 'Hard limit', jog: [1, 0, 0] },
      homed: true,
    })
    const backOff = nav(t).getByRole('button', { name: 'Unlock and back off' })
    fireEvent.click(backOff, { detail: 1 })
    expect(t.callsOf('run.machine.backOff')).toHaveLength(0)
    fireEvent.click(nav(t).getByRole('button', { name: 'Reset (immediate)' }), { detail: 1 })
    expect(t.callsOf('run.machine.reset')).toHaveLength(1)
    const now = performance.now()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now + ALERT_CLICK_MS + 1)
    fireEvent.click(backOff, { detail: 1 })
    clock.mockRestore()
    expect(t.callsOf('run.machine.backOff')).toHaveLength(1)
  })

  it('the limits notice shows with Connection folded and in a run, over the content (DF1680)', async () => {
    const t = await start()
    const panel = t.nav().querySelector<HTMLElement>('[data-run-panel]')!
    const alerts = t.nav().querySelector<HTMLElement>('[data-run-alerts]')!
    const room = alerts.parentElement!
    Object.defineProperty(alerts, 'offsetHeight', { configurable: true, value: 90 })
    const notice = () => alerts.querySelector('[data-limits-off]')
    const limitsOff = { settings: { '20': 1, '21': 1 } } as const
    fireEvent.pointerEnter(panel)
    to(t, 'Idle', undefined, { limitsOff })
    expect(panel.querySelector('[data-run-connection]')).not.toBeVisible()
    expect(notice()).toBeVisible()
    expect(room.style.height).not.toBe('90px')
    // it holds no fold back: a run that starts folds as ever
    active(t)
    expect(open(t, 'Jog')).toBe(false)
    expect(notice()).toBeVisible()
    // in a run the settings can't be written
    expect(within(alerts).queryByRole('button', { name: 'Turn on' })).toBeNull()
    expect(within(alerts).getByRole('button', { name: 'Keep off' })).toBeEnabled()
    fireEvent.pointerLeave(panel)
    expect(room.style.height).toBe('90px')
    to(t, 'Idle')

    // a click meant for what it covered
    to(t, 'Idle', undefined, { limitsOff: undefined })
    fireEvent.pointerEnter(panel)
    to(t, 'Idle', undefined, { limitsOff })
    fireEvent.click(within(alerts).getByRole('button', { name: 'Turn on' }), { detail: 1 })
    expect(t.callsOf('run.settings.write')).toHaveLength(0)
  })
})

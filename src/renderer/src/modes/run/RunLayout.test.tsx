// @module-tag heavy
// Hardening DF1674 RS3: Run's left and right side: the order in the navigator, the folding sections
// and what is remembered, the panels that never fold, the pass's card in the inspector, the list's
// height and the pass that marks its tool.
// Doc: docs/modes/run-layout.md#left-and-right-df1674
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { RunStatus } from '../../../../core/run/service'
import { connectAndHome, renderRun } from './run-mode.fixture'
import { listRoom } from './RunOperations'

type T = Awaited<ReturnType<typeof renderRun>>
const OPEN = {
  state: 'open',
  target: 'serial',
  timeScale: 1,
  port: { path: '/dev/ttyTEST', baud: 115200 },
} as const
/** A push may take a field away. */
const gone = (patch: object) => patch as Partial<RunStatus>
const nav = (t: T) => within(t.nav())
const toggle = (t: T, name: string) =>
  nav(t).getByRole('region', { name }).querySelector<HTMLButtonElement>('h3 button')!
const groups = (t: T) => t.shell.settings.getState().settings.inspectorGroups

describe('Run: left and right (DF1674 RS3)', () => {
  it('the navigator goes from the passes to the jog pad; the overrides are in it', async () => {
    const t = await renderRun()
    t.machine.push({ connection: OPEN, state: 'Idle', homed: true })
    expect(
      nav(t)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent!.replace(/·.*/, '')),
    ).toEqual(['Connection', 'Passes', 'Tools', 'Overrides', 'Homing', 'Jog'])
    expect(t.nav().querySelector('[data-run-tools] + [data-current-tool]')).toBeVisible()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(inspector.queryByRole('region', { name: 'Overrides' })).toBeNull()
    expect(inspector.queryByRole('region', { name: 'Tools' })).toBeNull()
  })

  it('a section folds alone and is remembered; not homed, Homing is open and nothing is written', async () => {
    const t = await renderRun()
    t.machine.push({ connection: OPEN, state: 'Idle', homed: true })
    await t.user.click(toggle(t, 'Homing'))
    expect(toggle(t, 'Homing')).toHaveAttribute('aria-expanded', 'false')
    expect(toggle(t, 'Jog')).toHaveAttribute('aria-expanded', 'true')
    expect(groups(t)).toMatchObject({ 'run.homing': false })
    const written = groups(t)
    t.machine.push({ homed: false })
    expect(nav(t).getByRole('button', { name: 'Home' })).toBeVisible()
    // folded there, for as long as it lasts
    await t.user.click(toggle(t, 'Homing'))
    expect(toggle(t, 'Homing')).toHaveAttribute('aria-expanded', 'false')
    t.machine.push({ homed: true })
    expect(toggle(t, 'Homing')).toHaveAttribute('aria-expanded', 'false')
    expect(groups(t)).toEqual(written)
  })

  it('a folded Jog is not pinned; its keys and Home’s work from the fold', async () => {
    const t = await renderRun()
    t.machine.push({ connection: OPEN, state: 'Idle', homed: true })
    const jog = nav(t).getByRole('region', { name: 'Jog' })
    expect(jog).toHaveAttribute('data-pinned')
    await t.user.click(toggle(t, 'Jog'))
    expect(jog).not.toHaveAttribute('data-pinned')
    await t.user.click(toggle(t, 'Homing'))
    const home = t.nav().querySelector<HTMLButtonElement>('button[data-hotkey="home"]')!
    expect(home).not.toBeVisible()
    fireEvent.keyDown(document.body, homeKey(t))
    expect(home).toBeVisible()
    expect(t.callsOf('run.machine.home')).toHaveLength(1)
    expect(t.shell.ui.getState().jogOverlayOpen).toBe(false)
  })

  it('alarm, door and lost connection are above the scroller', async () => {
    const t = await renderRun()
    const above = () => t.nav().querySelector('[data-run-alerts]')!
    t.machine.push({
      connection: OPEN,
      state: 'Alarm',
      homed: false,
      alarm: { code: 1, text: 'Hard limit' },
    })
    expect(above().querySelector('section, [class*="alarmPanel"]')).toBeVisible()
    expect(above().closest('[data-run-panel]')).toBeNull()
    t.machine.push(gone({ state: 'Door:1', homed: true, alarm: undefined }))
    expect(within(above() as HTMLElement).getByRole('region')).toBeVisible()
    t.machine.push({
      connection: { state: 'closed', target: 'serial', timeScale: 1, lost: { target: 'serial' } },
    })
    expect(above().querySelector('[data-lost]')).toBeVisible()
  })

  it('a pass under the pointer or the focus marks its tool, a chosen one keeps it', async () => {
    const t = await renderRun()
    await t.user.click(toggle(t, 'Tools'))
    const list = nav(t).getByRole('list', { name: 'Passes' })
    const rows = within(list).getAllByRole('button')
    const marked = () =>
      [...t.nav().querySelectorAll('[data-run-tools] li[data-of-pass]')].map(
        (li) => /^T\d+/.exec(li.textContent)?.[0],
      )
    const toolOf = (row: HTMLElement) => / (T\d+)/.exec(row.getAttribute('aria-label')!)![1]
    const other = rows.find((r) => toolOf(r) !== toolOf(rows[0]!))!
    expect(marked()).toEqual([])
    await t.user.hover(rows[0]!)
    expect(marked()).toEqual([toolOf(rows[0]!)])
    await t.user.unhover(list)
    fireEvent.pointerLeave(list)
    expect(marked()).toEqual([])
    act(() => other.focus())
    expect(marked()).toEqual([toolOf(other)])
    await t.user.click(rows[0]!)
    act(() => rows[0]!.blur())
    fireEvent.pointerLeave(list)
    expect(marked()).toEqual([toolOf(rows[0]!)])
  })

  it('the pass’s card is right below the run’s progress, not in the navigator', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
      }),
    })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const run = screen.getByRole('region', { name: 'Run' })
    const card = await within(run).findByRole('region', { name: 'Current operation' })
    await waitFor(() => expect(card).toBeVisible())
    expect(nav(t).queryByRole('region', { name: 'Current operation' })).toBeNull()
    const progress = within(run).getByRole('progressbar', { name: 'Run progress' })
    expect(progress.compareDocumentPosition(card)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })
})

/** The chosen chord of Home as a key event. */
function homeKey(t: T): KeyboardEventInit {
  const mark = t.nav().querySelector('[data-hotkey="home"]')!.getAttribute('aria-keyshortcuts')!
  const parts = mark.split('+')
  const key = parts.at(-1)!
  return {
    key: key.toLowerCase(),
    code: `Key${key.toUpperCase()}`,
    ctrlKey: parts.includes('Control'),
    altKey: parts.includes('Alt'),
    shiftKey: parts.includes('Shift'),
    bubbles: true,
  }
}

describe('the height of the passes (DF1674 RS3)', () => {
  const at = (panel: number, rows = 20) => listRoom({ panel, rest: 400, button: 32, rows, row: 36 })
  it('takes what is left, at least five rows and half the panel, and all of them without the button', () => {
    expect(at(1000)).toEqual({ height: 1000 - 400 - 32, all: false })
    expect(at(350)).toEqual({ height: 180, all: false })
    // it shrinks last: half the panel, what comes after it scrolls
    expect(at(600)).toEqual({ height: 300, all: false })
    expect(at(720)).toEqual({ height: 360, all: false })
    expect(at(1120)).toEqual({ height: 720, all: true })
    // room for all but not for all and the button: no button is needed
    expect(at(620, 6)).toEqual({ height: 216, all: true })
  })
})

describe('Run: the Connection chip says what is true (DF1674)', () => {
  const chip = (t: T) =>
    t.nav().querySelector('[data-run-connection-bar]')!.textContent!.replace('Connection', '')
  it.each([
    ['usable', { state: 'Idle' }, 'OK'],
    ['running', { state: 'Run' }, 'OK'],
    ['an alarm', { state: 'Alarm', alarm: { code: 1, text: 'Hard limit' } }, 'Alarm'],
    [
      'an alarm while GRBL keeps its last state',
      { state: 'Idle', alarm: { code: 1, text: 'x' } },
      'Alarm',
    ],
    ['GRBL’s lock at switch-on', { state: 'Alarm', homed: false }, 'Locked'],
    ['an open door', { state: 'Door:1' }, 'Door'],
    ['a closed door, still held', { state: 'Door:0' }, 'Door'],
    [
      'a lost connection',
      { connection: { state: 'closed', timeScale: 1, lost: { target: 'serial' } } },
      'Lost',
    ],
  ])('%s', async (_, patch, label) => {
    const t = await renderRun()
    t.machine.push({ connection: OPEN, state: 'Idle', homed: true })
    t.machine.push(gone(patch))
    expect(chip(t)).toContain(label)
    if (label !== 'OK') expect(chip(t)).not.toContain('OK')
  })
})

// @module-tag heavy
// The Laser tab and its Test fire session (DF1230 LS1) in the app against the fake bridge: when the
// tab is there, its values and why its buttons wait, the first dialog's ticks, the switch sent once
// with that tick, the shot's power and speed, leaving while it fires, the end; axe in every state.
// The machine's side: src/core/run/host/laser-session.test.ts. Doc: docs/modes/run-laser.md#testing
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { LaserPart } from '../../../../core/run/laser-aim'
import { AppError } from '../../../../shared/errors/app-error'
import { expectNoAxeViolations } from '../../test/render'
import { PRIMARY_KEY_ARM_MS } from '../../ui/Dialog/primary-key'
import { runStoreOf } from './run-store'
import { ok, renderLaserApp, type LaserApp } from './laser-app.fixture'

const button = (box: HTMLElement, name: string) => within(box).getByRole('button', { name })
const panelOf = async (t: LaserApp) => {
  await t.tab('Laser')
  return waitFor(() => {
    const panel = t.dock.querySelector<HTMLElement>('[data-run-tab="laser"]')
    expect(panel).not.toBeNull()
    return panel!
  })
}
const fill = (box: HTMLElement, power: string, speed: string) => {
  // the dock's resize handles take a typed click in jsdom, which has no layout
  for (const [name, value] of [
    ['Power (%)', power],
    ['Speed (mm/min)', speed],
  ] as const)
    fireEvent.change(within(box).getByRole('textbox', { name }), { target: { value } })
}
const refusal = (rule: string) => ({
  ok: false as const,
  error: new AppError('run.state', 'refused', {
    issues: [{ path: [], rule, message: 'refused' }],
  }).toJSON(),
  retryable: true,
})
const HEAD = { to: 'laser', stage: 'confirm', steps: undefined }
const BACK = { n: 2, to: 'spindle', name: undefined, stage: 'power', steps: undefined }
const FIRE = { test: 'fire' }
/** `laserMode` is there only while it is on. */
const SPINDLE = { laserMode: undefined as never }

describe('the tab', () => {
  it('measured: the values, spindle mode, both buttons ready', async () => {
    const t = await renderLaserApp()
    const p = await panelOf(t)
    await waitFor(() => expect(p).toHaveTextContent('X −45 Y 2 mm'))
    expect(p).toHaveTextContent('45 mm')
    expect(p).toHaveTextContent('IR 2 W')
    expect(p).toHaveTextContent('1064 nm')
    expect(p).toHaveTextContent('Spindle mode')
    expect(p).toHaveTextContent('Ready')
    expect(p).not.toHaveTextContent('Not measured')
    expect(button(p, 'Calibrate…')).toBeEnabled()
    // opens without a power: the fields are free until the shot
    expect(button(p, 'Test fire…')).toBeEnabled()
    await expectNoAxeViolations(p)
  })

  it('not measured: chips, never 0; Test fire needs neither', async () => {
    const t = await renderLaserApp({ offset: undefined, focusBelowNose: undefined } as never)
    const p = await panelOf(t)
    await waitFor(() => expect(within(p).getAllByText('Not measured')).toHaveLength(2))
    expect(button(p, 'Test fire…')).toBeEnabled()
    await expectNoAxeViolations(p)
  })

  it('not connected: there with its values, and says why the buttons wait', async () => {
    const t = await renderLaserApp({}, { connected: false })
    const p = await panelOf(t)
    await waitFor(() => expect(p).toHaveTextContent('X −45 Y 2 mm'))
    expect(p).toHaveTextContent('Not connected')
    expect(p).not.toHaveTextContent('Spindle mode')
    for (const name of ['Calibrate…', 'Test fire…']) {
      expect(button(p, name)).toBeDisabled()
      expect(button(p, name)).toHaveAccessibleDescription(/Connect/)
    }
    await expectNoAxeViolations(p)
  })

  it('laser mode, a restore pending, the spindle on, a run: said, and nothing fires', async () => {
    const t = await renderLaserApp()
    const p = await panelOf(t)
    t.push({ laserMode: true })
    expect(within(p).getAllByText('Laser mode').length).toBeGreaterThan(0)
    expect(within(t.dock).getByRole('tab', { name: /Laser.*laser mode/ })).toBeVisible()
    expect(button(p, 'Test fire…')).toBeDisabled()
    await expectNoAxeViolations(p)
    t.push({ ...SPINDLE, pendingHeadRestore: { lines: ['$32=0'] } as never })
    expect(within(p).getAllByText('Restore pending').length).toBeGreaterThan(0)
    expect(button(p, 'Test fire…')).toBeDisabled()
    await expectNoAxeViolations(p)
    t.push({ pendingHeadRestore: undefined as never, spindle: 8000 })
    expect(p).toHaveTextContent('Spindle on')
    expect(button(p, 'Test fire…')).toBeDisabled()
    t.push({ spindle: 0 })
    expect(button(p, 'Test fire…')).toBeEnabled()
    t.push({ homed: false })
    expect(button(p, 'Test fire…')).toBeDisabled()
    t.push({ homed: true })
    t.headChange(BACK, { ...SPINDLE })
    expect(p).toHaveTextContent('Run in progress')
    expect(p).toHaveTextContent('X −45 Y 2 mm')
    // its dialog hides the rest from the accessibility tree
    for (const name of ['Calibrate…', 'Test fire…'])
      expect(within(p).getByRole('button', { name, hidden: true })).toBeDisabled()
  })

  it('is not there without a laser, and Calibration has no laser button', async () => {
    const t = await renderLaserApp(null)
    await t.tab('Calibration')
    await waitFor(() => expect(button(t.dock, 'Work area…')).toBeVisible())
    expect(within(t.dock).queryByRole('tab', { name: 'Laser' })).toBeNull()
    expect(within(t.dock).queryByRole('button', { name: 'Calibrate…' })).toBeNull()
  })

  it('a preset fills the fields; the burn time follows the feed override', async () => {
    const t = await renderLaserApp()
    const p = await panelOf(t)
    const preset = await within(p).findByRole('combobox', { name: 'Preset' })
    preset.focus()
    await t.user.keyboard('{Enter}')
    await t.user.click(await screen.findByRole('option', { name: 'Marks' }))
    expect(within(p).getByRole('textbox', { name: 'Power (%)' })).toHaveValue('60')
    expect(within(p).getByRole('textbox', { name: 'Speed (mm/min)' })).toHaveValue('300')
    const time = () => p.querySelector('[data-burn-time]')
    expect(time()).toHaveTextContent('0.8 s')
    t.push({ overrides: { feed: 10, rapid: 100, spindle: 100 } })
    expect(time()).toHaveTextContent('8.0 s')
    fill(p, '60', '100')
    expect(time()).toHaveTextContent('24 s')
    await expectNoAxeViolations(p)
  })
})

/** The first dialog, opened from the tab with 40 % and 300 mm/min entered. */
async function firstDialog() {
  const t = await renderLaserApp()
  const p = await panelOf(t)
  fill(p, '40', '300')
  await t.user.click(button(p, 'Test fire…'))
  const dialog = await screen.findByRole('dialog', { name: 'Test fire' })
  await within(dialog).findByRole('group', { name: 'Laser safety' })
  t.bridge.handle('run.job.headChange', () => ok({}))
  return { t, dialog, start: () => button(dialog, 'Start') }
}

/** … and through it to the laser's steps. */
async function session() {
  const f = await firstDialog()
  await f.t.tick(f.dialog)
  await f.t.user.click(within(f.dialog).getByRole('checkbox', { name: 'Spindle power off' }))
  await f.t.user.click(f.start())
  f.t.headChange(HEAD, { ...SPINDLE })
  await waitFor(() => expect(f.t.callsOf('run.job.headChange')).toHaveLength(1))
  f.t.stage(FIRE)
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"] [data-head-change="laser"]')).not.toBeNull(),
  )
  return { ...f, steps: screen.getByRole('dialog', { name: 'Test fire' }) }
}

describe('Test fire', () => {
  it('waits for every tick; no key starts it; one start for a double click', async () => {
    const { t, dialog, start } = await firstDialog()
    await expectNoAxeViolations(dialog)
    const ticks = within(dialog).getAllByRole('checkbox')
    expect(ticks).toHaveLength(3)
    // each one missing alone holds it back
    for (const c of ticks) await t.user.click(c)
    expect(start()).toBeEnabled()
    for (const c of ticks) {
      await t.user.click(c)
      expect(start()).toBeDisabled()
      await t.user.click(c)
    }
    await new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS))
    dialog.focus()
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('run.laserTest.start')).toEqual([])
    await t.user.dblClick(start())
    expect(t.callsOf('run.laserTest.start')).toEqual([
      { spec: { test: 'fire' }, laserSafety: true },
    ])
    expect(button(dialog, 'Switching…')).toBeDisabled()
  })

  it('switches once with the tick given, fires with the tab’s values, asks the laser’s supply', async () => {
    const { t, steps } = await session()
    expect(t.callsOf('run.job.headChange')).toEqual([
      { jobId: 'lt-1', n: 1, line: 5, powerOff: true },
    ])
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(steps).getByRole('textbox', { name: 'Power (%)' })).toHaveValue('40')
    for (const name of ['Frame', 'Focus check', 'Focus here', 'Start laser'])
      expect(within(steps).queryByRole('button', { name })).toBeNull()
    await expectNoAxeViolations(steps)
    await t.user.click(button(steps, 'Test fire'))
    expect(t.callsOf('run.job.laser')).toEqual([
      { jobId: 'lt-1', n: 1, step: 'testFire', fire: { power: 0.4, feed: 300 } },
    ])
    t.stage({ ...FIRE, running: 'testFire' }, { state: 'Run' })
    expect(button(steps, 'Firing…')).toBeDisabled()
    expect(button(steps, 'Finish')).toBeDisabled()
    t.stage(FIRE, { state: 'Idle' })
    // over the power, over the ten seconds: it waits
    fill(steps, '120', '300')
    expect(button(steps, 'Test fire')).toBeDisabled()
    fill(steps, '40', '20')
    expect(button(steps, 'Test fire')).toBeDisabled()
    fill(steps, '50', '400')
    expect(button(steps, 'Test fire')).toBeEnabled()
    await t.user.click(button(steps, 'Finish'))
    expect(t.callsOf('run.job.laser').at(-1)).toEqual({ jobId: 'lt-1', n: 1, step: 'start' })

    t.headChange(BACK, { ...SPINDLE })
    const back = await screen.findByRole('dialog', { name: 'Test fire' })
    expect(button(back, 'Done')).toBeDisabled()
    await expectNoAxeViolations(back)
    await t.user.click(within(back).getByRole('checkbox', { name: 'Laser power off' }))
    await t.user.click(button(back, 'Done'))
    expect(t.callsOf('run.job.headChange').at(-1)).toMatchObject({ n: 2, powerOff: true })
    t.end()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // over without a word, and the tab keeps what was typed
    expect(screen.queryByText(/Run complete/)).toBeNull()
    const p = await panelOf(t)
    expect(within(p).getByRole('textbox', { name: 'Power (%)' })).toHaveValue('50')
    await waitFor(() => expect(button(p, 'Test fire…')).toBeEnabled())
  })

  it.each(['Minimize', 'Escape'])('%s while it fires ends the session', async (how) => {
    const { t, steps } = await session()
    t.stage({ ...FIRE, running: 'testFire' }, { state: 'Run' })
    if (how === 'Escape') await t.user.keyboard('{Escape}')
    else await t.user.click(button(steps, how))
    await waitFor(() => expect(t.callsOf('job.abort')).toEqual([{ jobId: 'lt-1' }]))
  })

  it('a refused start stays with its reason; a refused switch asks the tick again', async () => {
    const { t, dialog, start } = await firstDialog()
    await t.tick(dialog)
    await t.user.click(within(dialog).getByRole('checkbox', { name: 'Spindle power off' }))
    t.bridge.handle('run.laserTest.start', () => refusal('spindleOn'))
    await t.user.click(start())
    expect(await within(dialog).findByText('Spindle on')).toBeVisible()
    t.bridge.handle('run.laserTest.start', () => ok({ jobId: 'lt-1' }))
    t.bridge.handle('run.job.headChange', () => refusal('workZeroChanged'))
    await t.user.click(start())
    t.headChange(HEAD, { ...SPINDLE })
    const again = await screen.findByRole('button', { name: 'Switch to laser' })
    expect(again).toBeDisabled()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(t.callsOf('run.job.headChange')).toHaveLength(1)
    expect(screen.getByRole('checkbox', { name: 'Spindle power off' })).not.toBeChecked()
  })

  it('the watch: its failure is in words, with the supply to switch off', async () => {
    const { t } = await session()
    t.end(refusal('laserWatch').error)
    const failure = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'))
    expect(failure).toHaveTextContent('The test fire stopped with an error')
    expect(failure).toHaveTextContent(/a pendant or another program/)
    expect(failure).toHaveTextContent('Switch the laser’s supply off before you go on.')
    await expectNoAxeViolations(failure)
  })

  it('a known tool at or below the work zero: a warning, not a refusal', async () => {
    const t = await renderLaserApp()
    t.push({
      workZero: [-200, -200, -50],
      wpos: [0, 0, 0],
      toolInSpindle: { tool: { key: 'k', name: 'Flat 6' } },
    })
    const p = await panelOf(t)
    await t.user.click(button(p, 'Test fire…'))
    const dialog = await screen.findByRole('dialog', { name: 'Test fire' })
    expect(within(dialog).getByText('Tool at Z0')).toBeVisible()
    t.push({ wpos: [0, 0, 5] })
    expect(within(dialog).queryByText('Tool at Z0')).toBeNull()
  })
})

describe('Over the point and Zero at beam (LS2)', () => {
  const side = (p: HTMLElement, name: string) => within(p).getByRole('radio', { name })
  const FROM = [-100, -100, -50]
  /** Up to the setup’s 10 mm over the stock top (work Z0 at −50), then the spindle by minus the offset. */
  const BEAM_AT = [-55, -102, -40]
  async function aiming(over: Parameters<typeof renderLaserApp>[0] = {}) {
    const t = await renderLaserApp(over)
    const p = await panelOf(t)
    await waitFor(() => expect(p).toHaveTextContent('X −45 Y 2 mm'))
    let at: readonly number[] | undefined = BEAM_AT
    t.bridge.handle('run.laser.move', () => {
      if (at !== undefined)
        t.push({ mpos: at as never, wpos: at.map((v, i) => v - FROM[i]!) as never })
      return ok(at === undefined ? {} : { at })
    })
    return { t, p, stopAt: (v: readonly number[] | undefined) => (at = v) }
  }
  const zeroed = (g54: readonly number[]) => ok({ workZero: g54 })

  it('Beam: up, then across by minus the offset; again: nothing; Spindle: back', async () => {
    const { t, p, stopAt } = await aiming()
    expect(side(p, 'Spindle')).toBeChecked()
    // work 0, 0 plus the offset
    expect(p.querySelector('[data-laser-beam]')).toHaveTextContent('X −45.000 Y 2.000 mm')
    expect(button(p, 'Zero at beam')).toBeDisabled()
    expect(button(p, 'Zero at beam')).toHaveAccessibleDescription(
      'Choose Beam, or make a test fire here, first.',
    )
    await t.user.click(side(p, 'Beam'))
    expect(t.callsOf('run.laser.move')).toMatchObject([
      { from: FROM, steps: [{ to: [-100, -100, -40] }, { to: BEAM_AT }] },
    ])
    await waitFor(() => expect(side(p, 'Beam')).toBeChecked())
    expect(p.querySelector('[data-laser-beam]')).toHaveTextContent('X 0.000 Y 0.000 mm')
    expect(p).toHaveTextContent('Not fired here')
    await expectNoAxeViolations(p)
    await t.user.click(side(p, 'Beam'))
    expect(t.callsOf('run.laser.move')).toHaveLength(1)
    // a jog keeps the side; the way back is from where it stands now
    t.push({ mpos: [-50, -102, -40], wpos: [50, -2, 10] })
    expect(side(p, 'Beam')).toBeChecked()
    stopAt([-95, -100, -40])
    await t.user.click(side(p, 'Spindle'))
    expect(t.callsOf('run.laser.move').at(-1)).toMatchObject({ steps: [{ to: [-95, -100, -40] }] })
    await waitFor(() => expect(side(p, 'Spindle')).toBeChecked())
    expect(p).not.toHaveTextContent('Not fired here')
    expect(t.callsOf('run.settings.write')).toEqual([])
  })

  it('a refusal keeps the side; a stop on the way claims none, and either side finishes it', async () => {
    const { t, p, stopAt } = await aiming()
    t.bridge.handle('run.laser.move', () => refusal('spindleOn'))
    await t.user.click(side(p, 'Beam'))
    await waitFor(() => expect(t.callsOf('run.laser.move')).toHaveLength(1))
    expect(side(p, 'Spindle')).toBeChecked()
    // stopped while it went up
    t.bridge.handle('run.laser.move', () => ok({ at: [-100, -100, -45] }))
    await t.user.click(side(p, 'Beam'))
    await waitFor(() => expect(side(p, 'Spindle')).toBeChecked())
    // stopped on the way; a failure after the first jog and an unknown place are the same
    const failed = new AppError('machine.error', 'x', { data: { moved: true }, where: 'x' })
    for (const reply of [
      ok({ at: [-80, -101, -40] }),
      ok({}),
      { ok: false as const, error: failed.toJSON(), retryable: true },
    ]) {
      t.bridge.handle('run.laser.move', () => reply)
      await t.user.click(side(p, 'Beam'))
      await waitFor(() => expect(p).toHaveTextContent('Stopped on the way'))
      expect(side(p, 'Beam')).not.toBeChecked()
      expect(side(p, 'Spindle')).not.toBeChecked()
      expect(button(p, 'Zero at beam')).toBeDisabled()
    }
    await expectNoAxeViolations(p)
    t.push({ mpos: [-80, -101, -40], wpos: [20, -1, 10] })
    t.bridge.handle('run.laser.move', () => ok({ at: BEAM_AT }))
    await t.user.click(side(p, 'Beam'))
    expect(t.callsOf('run.laser.move').at(-1)).toMatchObject({ steps: [{ to: BEAM_AT }] })
    await waitFor(() => expect(side(p, 'Beam')).toBeChecked())
    stopAt(undefined)
  })

  it('while it moves neither side is claimed and nothing else can be clicked', async () => {
    const { t, p } = await aiming()
    let done: (r: ReturnType<typeof ok>) => void = () => {}
    t.bridge.handle('run.laser.move', () => new Promise((r) => (done = r)) as never)
    await t.user.click(side(p, 'Beam'))
    expect(side(p, 'Beam')).not.toBeChecked()
    expect(side(p, 'Spindle')).not.toBeChecked()
    for (const name of ['Beam', 'Spindle']) expect(side(p, name)).toBeDisabled()
    expect(button(p, 'Zero at beam')).toBeDisabled()
    // a disconnect meanwhile decides; the late answer does not
    t.push({ homed: false })
    done(ok({ at: BEAM_AT }))
    t.push({ homed: true })
    await waitFor(() => expect(side(p, 'Spindle')).toBeEnabled())
    expect(side(p, 'Spindle')).toBeChecked()
  })

  it('a step outside the travel is refused before anything is sent', async () => {
    const { t, p } = await aiming()
    t.push({ mpos: [-20, -100, -50] })
    await t.user.click(side(p, 'Beam'))
    expect(t.callsOf('run.laser.move')).toEqual([])
    expect(side(p, 'Spindle')).toBeChecked()
    expect(runStoreOf(t.bridge).getState().actionError?.code).toBe('run.travel')
  })

  it('a clamp in the way: asked first, with Go anyway; Cancel leaves everything', async () => {
    const { t, p } = await aiming()
    const run = runStoreOf(t.bridge)
    t.push({ workZero: [-100, -100, -50] })
    act(() =>
      run.getState().setGuardSetup({
        key: 'p:s',
        zero: [0, 0],
        names: { c1: 'Toe clamp 1' },
        setup: {
          margin: 2,
          envelope: [{ part: 'tool', radius: 3, bottom: 0, top: 40 }],
          prisms: [
            {
              itemId: 'c1',
              footprint: {
                kind: 'polygon',
                points: [
                  [20, -20],
                  [40, -20],
                  [40, 20],
                  [20, 20],
                ],
              },
              zMin: 0,
              zMax: 60,
            },
          ],
        },
      } as never),
    )
    await t.user.click(side(p, 'Beam'))
    const dialog = await screen.findByRole('alertdialog', { name: 'Beam over the point?' })
    expect(dialog).toHaveTextContent('Toe clamp 1')
    expect(button(dialog, 'Move')).toBeDisabled()
    await expectNoAxeViolations(dialog)
    await t.user.click(button(dialog, 'Cancel'))
    expect(t.callsOf('run.laser.move')).toEqual([])
    expect(side(p, 'Spindle')).toBeChecked()
    await t.user.click(side(p, 'Beam'))
    const again = await screen.findByRole('alertdialog')
    await t.user.click(within(again).getByRole('checkbox', { name: /Go anyway/ }))
    await t.user.click(button(again, 'Move'))
    await waitFor(() => expect(t.callsOf('run.laser.move')).toHaveLength(1))
    await waitFor(() => expect(side(p, 'Beam')).toBeChecked())
    // the store asks the guard itself too
    await act(() =>
      run
        .getState()
        .moveLaser('spindle', { offset: [-45, 2], clearance: 10, feed: { xy: 1, z: 1 } }),
    )
    expect(t.callsOf('run.laser.move')).toHaveLength(1)
    expect(run.getState().guardNotice?.kind).toBe('blocked')
  })

  it.each([
    ['homing', (t: LaserApp) => (t.push({ state: 'Home' }), t.push({ state: 'Idle' }))],
    ['a lost position', (t: LaserApp) => (t.push({ homed: false }), t.push({ homed: true }))],
    [
      'an unverified position',
      (t: LaserApp) => (
        t.push({ positionUnverified: true }),
        t.push({ positionUnverified: undefined as never })
      ),
    ],
    [
      'a run',
      (t: LaserApp) => (t.stage({}, SPINDLE), t.push({ job: undefined as never, ...SPINDLE })),
    ],
    [
      'a console line that moves',
      (t: LaserApp) => (t.push({ console: true }), t.push({ console: undefined as never })),
    ],
  ])('%s sets the side to Spindle', async (_name, happen) => {
    const { t, p } = await aiming()
    await t.user.click(side(p, 'Beam'))
    await waitFor(() => expect(side(p, 'Beam')).toBeChecked())
    happen(t)
    await waitFor(() =>
      expect(within(p).getByRole('radio', { name: 'Spindle', hidden: true })).toBeChecked(),
    )
  })

  it('Go to sets the side to Spindle', async () => {
    const { t, p } = await aiming()
    await t.user.click(side(p, 'Beam'))
    await waitFor(() => expect(side(p, 'Beam')).toBeChecked())
    t.bridge.handle('run.machine.jog', () => ok({}))
    await act(() =>
      runStoreOf(t.bridge)
        .getState()
        .moveTo([{ to: [-60, -60, -40], feed: 500 }]),
    )
    expect(side(p, 'Spindle')).toBeChecked()
  })

  it('Zero at beam: X and Y by minus the offset, Z alone; the chips; Undo', async () => {
    const { t, p } = await aiming()
    await t.user.click(side(p, 'Beam'))
    await waitFor(() => expect(button(p, 'Zero at beam')).toBeEnabled())
    t.bridge.handle('run.workZero.set', () => {
      t.push({ workZero: [-100, -100, -50], wpos: [45, -2, 10] })
      return zeroed([-100, -100, -50])
    })
    await t.user.click(button(p, 'Zero at beam'))
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes: ['x', 'y'], values: [45, -2, 0] }])
    expect(await within(p).findByText('Zeroed at beam')).toBeVisible()
    expect(p.querySelector('[data-laser-beam]')).toHaveTextContent('X 0.000 Y 0.000 mm')
    await expectNoAxeViolations(p)
    // the library's offset edited while connected
    t.push({ laser: { name: 'IR 2 W', powerCheck: true, offset: [-44, 2] } })
    expect(within(p).getByText('Offset changed')).toBeVisible()
    expect(within(p).queryByText('Zeroed at beam')).toBeNull()
    t.push({ laser: { name: 'IR 2 W', powerCheck: true, offset: [-45, 2] } })
    expect(within(p).getByText('Zeroed at beam')).toBeVisible()
    // zeroed by somebody else, and back
    t.push({ workZero: [-90, -100, -50] })
    expect(within(p).queryByText('Zeroed at beam')).toBeNull()
    t.push({ workZero: [-100, -100, -50] })
    t.bridge.handle('run.workZero.set', () => {
      t.push({ workZero: [0, 0, -50] })
      return zeroed([0, 0, -50])
    })
    await t.user.click(button(p, 'Undo zero change'))
    await waitFor(() => expect(within(p).queryByText('Zeroed at beam')).toBeNull())
    expect(within(p).queryByRole('button', { name: 'Undo zero change' })).toBeNull()
  })

  it('zeroed again at the same place with the spindle: no longer the beam’s', async () => {
    const { t, p } = await aiming()
    await t.user.click(side(p, 'Beam'))
    await waitFor(() => expect(button(p, 'Zero at beam')).toBeEnabled())
    t.push({ workZero: [-100, -100, -50] })
    t.bridge.handle('run.workZero.set', () => zeroed([-100, -100, -50]))
    await t.user.click(button(p, 'Zero at beam'))
    expect(await within(p).findByText('Zeroed at beam')).toBeVisible()
    const s = runStoreOf(t.bridge).getState()
    await act(() => s.setWorkZero(['z']))
    expect(within(p).getByText('Zeroed at beam')).toBeVisible()
    await act(() => s.setWorkZero(['x']))
    expect(within(p).queryByText('Zeroed at beam')).toBeNull()
  })

  it('not fired here until the session’s cross burns at this place; the session keeps the side', async () => {
    const { t, p } = await aiming()
    await t.user.click(side(p, 'Beam'))
    await waitFor(() => expect(side(p, 'Beam')).toBeChecked())
    t.bridge.handle('run.job.headChange', () => ok({}))
    const s = runStoreOf(t.bridge)
    act(() => s.getState().setLaserSafety(true))
    let started: Promise<void> | undefined
    act(() => void (started = s.getState().startLaserSession(true)))
    t.headChange(HEAD, { ...SPINDLE })
    t.stage(FIRE)
    await act(() => started!)
    await act(() => s.getState().laserStep('testFire', { power: 0.4, feed: 300 }))
    t.end()
    await waitFor(() => expect(button(p, 'Zero at beam')).toBeEnabled())
    expect(side(p, 'Beam')).toBeChecked()
    expect(p).not.toHaveTextContent('Not fired here')
    t.push({ mpos: [-55.1, -102, -40] })
    expect(p).toHaveTextContent('Not fired here')
    t.push({ mpos: BEAM_AT as never })
    expect(p).not.toHaveTextContent('Not fired here')
  })

  it('a beam jogged by hand onto the spot: a test fire there allows Zero at beam, only there', async () => {
    const { t, p } = await aiming()
    expect(button(p, 'Zero at beam')).toBeDisabled()
    t.bridge.handle('run.job.headChange', () => ok({}))
    const s = runStoreOf(t.bridge)
    act(() => s.getState().setLaserSafety(true))
    let started: Promise<void> | undefined
    act(() => void (started = s.getState().startLaserSession(true)))
    t.headChange(HEAD, { ...SPINDLE })
    t.stage(FIRE)
    await act(() => started!)
    await act(() => s.getState().laserStep('testFire', { power: 0.4, feed: 300 }))
    t.end()
    await waitFor(() => expect(button(p, 'Zero at beam')).toBeEnabled())
    expect(side(p, 'Spindle')).toBeChecked()
    t.push({ mpos: [-99.9, -100, -50] })
    expect(button(p, 'Zero at beam')).toBeDisabled()
    t.push({ mpos: FROM as never })
    t.bridge.handle('run.workZero.set', () => {
      t.push({ workZero: [-145, -98, -50] })
      return zeroed([-145, -98, -50])
    })
    await t.user.click(button(p, 'Zero at beam'))
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes: ['x', 'y'], values: [45, -2, 0] }])
    expect(await within(p).findByText('Zeroed at beam')).toBeVisible()
  })

  it('not measured, laser mode, the spindle on, a run: nothing moves and nothing is zeroed', async () => {
    const t = await renderLaserApp({ offset: undefined } as never)
    const p = await panelOf(t)
    const waits = (why: RegExp) => {
      for (const c of [side(p, 'Beam'), button(p, 'Zero at beam')]) expect(c).toBeDisabled()
      expect(button(p, 'Zero at beam')).toHaveAccessibleDescription(why)
    }
    waits(/Measure the laser/)
    expect(p.querySelector('[data-laser-beam]')).toBeNull()
    await expectNoAxeViolations(p)
    t.push({ laser: { name: 'IR 2 W', powerCheck: true, offset: [-45, 2] } })
    expect(side(p, 'Beam')).toBeEnabled()
    t.push({ laserMode: true })
    waits(/laser mode/i)
    t.push({ ...SPINDLE, spindle: 8000 })
    waits(/spindle/i)
    t.push({ spindle: 0, homed: false })
    waits(/home/i)
  })
})

/** docs/modes/run-laser.md#frame-and-focus-check-before-a-run */
describe('Frame and Focus check (LS3)', () => {
  /** Work zero of the setup; the marks are 40 × 20 mm, the spindle's way beside them. */
  const ZERO = [-300, -300, -60] as const
  const PART: LaserPart = {
    rect: [
      [55, -2],
      [95, -2],
      [95, 18],
      [55, 18],
    ],
    first: [55, 2],
    travelZ: 25,
    focusZ: 14.5,
    zeroLevel: 0,
    tool: { name: 'Flat 6', key: 'k6' },
    tools: 1,
    out: false,
    stops: 3,
  }
  const dialog = (name: string) => screen.findByRole('dialog', { name })
  async function ready(part: Partial<LaserPart> = {}, patch: object = {}) {
    const t = await renderLaserApp({}, { marks: true })
    t.bridge.handle('run.job.check', () =>
      ok({ setupId: 's', findings: [], laserPart: { ...PART, ...part } }),
    )
    const p = await panelOf(t)
    t.push({
      workZero: [...ZERO],
      workZeroSet: true,
      wpos: [200, 200, 10],
      toolInSpindle: { tool: { key: 'k6', name: 'Flat 6' } },
      ...patch,
    })
    await waitFor(() => expect(button(p, 'Frame…')).toBeEnabled())
    return { t, p }
  }

  it('waits with the reason: no marks, no work zero, not finalized, a run', async () => {
    const none = await renderLaserApp()
    const q = await panelOf(none)
    none.push({ workZeroSet: true })
    await waitFor(() =>
      expect(button(q, 'Frame…')).toHaveAccessibleDescription(
        'The chosen setup has no laser marks.',
      ),
    )
    expect(button(q, 'Focus check…')).toBeDisabled()
    expect(q).toHaveTextContent('No laser marks')
    await expectNoAxeViolations(q)
    none.unmount()

    const { t, p } = await ready()
    t.push({ workZeroSet: undefined as never, workZero: [0, 0, 0] })
    expect(button(p, 'Frame…')).toBeDisabled()
    expect(p).toHaveTextContent('No work zero')
    t.push({
      workZeroSet: true,
      workZero: [...ZERO],
      connection: { state: 'open', target: 'serial' } as never,
    })
    expect(button(p, 'Focus check…')).toBeDisabled()
    expect(p).toHaveTextContent('Not finalized')
    t.push({ connection: { state: 'open', target: 'virtual', timeScale: 1 }, spindle: 8000 })
    expect(button(p, 'Frame…')).toHaveAccessibleDescription('Stop the spindle first.')
  })

  it('Frame: around the marks with main’s proof, done only when it arrived; the side is Spindle', async () => {
    const { t, p } = await ready()
    // the beam was over the point before
    act(() => runStoreOf(t.bridge).setState({ laserAim: { at: 'beam', offset: [-45, 2] } }))
    await t.user.click(button(p, 'Frame…'))
    const d = await dialog('Frame')
    expect(d).toHaveTextContent('Travel height')
    expect(d).toHaveTextContent('Z 25.000 mm')
    expect(d).not.toHaveTextContent('Focus height')
    expect(within(d).queryByRole('checkbox')).toBeNull()
    expect(within(d).getAllByRole('listitem')).toHaveLength(6)
    await expectNoAxeViolations(d)
    let reply: (v: ReturnType<typeof ok>) => void = () => {}
    t.bridge.handle('run.laser.move', () => new Promise((r) => (reply = r)) as never)
    await t.user.click(button(d, 'Go'))
    await waitFor(() => expect(t.callsOf('run.laser.move')).toHaveLength(1))
    const [sent] = t.callsOf('run.laser.move') as [{ steps: { to: number[] }[]; part: object }]
    expect(sent.part).toMatchObject({
      step: 'frame',
      noTool: false,
      stops: 3,
      setupId: t.made!.setupId,
    })
    expect(sent.steps.map((s) => s.to)).toEqual([
      [-100, -100, -35],
      [-245, -302, -35],
      [-205, -302, -35],
      [-205, -282, -35],
      [-245, -282, -35],
      [-245, -302, -35],
    ])
    expect(d).not.toHaveTextContent('Done')
    await act(async () => reply(ok({ at: [-245, -302, -35], arrived: true })))
    expect(d).toHaveTextContent('Done: around the marks')
    expect(runStoreOf(t.bridge).getState().laserAim).toEqual({ at: 'spindle' })
  })

  it('stopped on the way: Stopped at, never Done; the side is Spindle', async () => {
    const { t, p } = await ready()
    act(() => runStoreOf(t.bridge).setState({ laserAim: { at: 'beam', offset: [-45, 2] } }))
    await t.user.click(button(p, 'Focus check…'))
    const d = await dialog('Focus check')
    expect(d).toHaveTextContent('Z 14.500 mm')
    t.bridge.handle('run.laser.move', () => {
      t.push({ mpos: [-150, -170, -35], wpos: [150, 130, 25] })
      return ok({ at: [-150, -170, -35] })
    })
    await t.user.click(button(d, 'Go'))
    await waitFor(() => expect(d).toHaveTextContent('Stopped at X 150.000 Y 130.000 Z 25.000'))
    expect(d).not.toHaveTextContent('Done')
    expect(runStoreOf(t.bridge).getState().laserAim).toEqual({ at: 'spindle' })
  })

  it('refused before it moved: the message, and the side it had', async () => {
    const { t, p } = await ready()
    const beam = { at: 'beam', offset: [-45, 2] } as const
    act(() => runStoreOf(t.bridge).setState({ laserAim: beam }))
    await t.user.click(button(p, 'Frame…'))
    const d = await dialog('Frame')
    t.bridge.handle('run.laser.move', () => refusal('partChanged'))
    await t.user.click(button(d, 'Go'))
    await waitFor(() => expect(d).toHaveTextContent('refused'))
    expect(d).not.toHaveTextContent('Done')
    expect(runStoreOf(t.bridge).getState().laserAim).toEqual(beam)
  })

  it('Escape while it goes cancels the move', async () => {
    const { t, p } = await ready()
    t.bridge.handle('run.machine.jogCancel', () => ok({}))
    await t.user.click(button(p, 'Frame…'))
    const d = await dialog('Frame')
    t.bridge.handle('run.laser.move', () => new Promise(() => {}) as never)
    await t.user.click(button(d, 'Go'))
    expect(button(d, 'Go')).toBeDisabled()
    // Idle here: it is checked, or stands between two steps; Stop works all the same
    await t.user.click(button(d, 'Stop'))
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    await t.user.keyboard('{Escape}')
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(2)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Frame' })).toBeNull())
  })

  it('Stop while the program is checked again: the move is never sent', async () => {
    const { t, p } = await ready()
    t.bridge.handle('run.machine.jogCancel', () => ok({}))
    await t.user.click(button(p, 'Frame…'))
    const d = await dialog('Frame')
    let reply: (v: ReturnType<typeof ok>) => void = () => {}
    t.bridge.handle('run.job.check', () => new Promise((r) => (reply = r)) as never)
    await t.user.click(button(d, 'Go'))
    await t.user.click(button(d, 'Stop'))
    await act(async () => reply(ok({ setupId: 's', findings: [], laserPart: PART })))
    expect(d).toHaveTextContent('Stopped at')
    expect(t.callsOf('run.laser.move')).toEqual([])
  })

  it('the tool: another one is refused; an empty spindle is ticked and sent', async () => {
    const { t, p } = await ready({ out: true })
    await t.user.click(button(p, 'Frame…'))
    const d = await dialog('Frame')
    expect(button(d, 'Go')).toBeDisabled()
    expect(d).toHaveTextContent('Take the tool out')
    await t.user.click(within(d).getByRole('checkbox', { name: 'No tool in the spindle' }))
    expect(button(d, 'Go')).toBeEnabled()
    t.push({ toolInSpindle: { tool: { key: 'long', name: 'Drill 3' } } })
    expect(button(d, 'Go')).toBeDisabled()
    expect(d).toHaveTextContent('Flat 6 in the spindle')
    t.push({ toolInSpindle: { tool: { key: 'k6', name: 'Flat 6' } } })
    t.bridge.handle('run.laser.move', () => ok({}))
    await t.user.click(button(d, 'Go'))
    await waitFor(() =>
      expect(t.callsOf('run.laser.move')).toMatchObject([{ part: { noTool: true } }]),
    )
  })

  it('a check that refuses: why beside the buttons, no dialog', async () => {
    const { t, p } = await ready()
    t.bridge.handle('run.job.check', () => refusal('laserDiffers'))
    await t.user.click(button(p, 'Frame…'))
    await waitFor(() => expect(p).toHaveTextContent('Not possible'))
    expect(button(p, 'Frame…')).toHaveAccessibleDescription('refused')
    expect(screen.queryByRole('dialog', { name: 'Frame' })).toBeNull()
  })
})

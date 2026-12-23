// @module-tag heavy
// The Laser tab and its Test fire session (DF1230 LS1) in the app against the fake bridge: when the
// tab is there, its values and why its buttons wait, the first dialog's ticks, the switch sent once
// with that tick, the shot's power and speed, leaving while it fires, the end; axe in every state.
// The machine's side: src/core/run/host/laser-session.test.ts. Doc: docs/modes/run-laser.md#testing
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AppError } from '../../../../shared/errors/app-error'
import { expectNoAxeViolations } from '../../test/render'
import { PRIMARY_KEY_ARM_MS } from '../../ui/Dialog/primary-key'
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

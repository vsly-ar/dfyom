// @module-tag heavy
// Laser calibration (DF234 LZ5) in the app against the fake bridge, `run.laser.calibrate` on the
// real dispatcher (the library machine): Calibrate… in the Laser tab, what Start waits for, the
// Offset test's steps and readings, leaving the dialog while it fires, what is saved and in which
// sign, the focus line and the grid's square that become a focus height and a preset; axe.
// Spec: docs/modes/run-laser-calibration.md
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { LaserDTO } from '../../../../core/library/laser.dto'
import { expectNoAxeViolations } from '../../test/render'
import { PRIMARY_KEY_ARM_MS } from '../../ui/Dialog/primary-key'
import { CHECK, ok, renderLaserApp } from './laser-app.fixture'

const CELLS = [0, 1].flatMap((row) =>
  [0, 1].map((column) => ({
    column,
    row,
    power: column === 0 ? 0.2 : 1,
    speed: row === 0 ? 1000 : 5000,
    ...(row === 1 ? { reached: 3000 } : {}),
  })),
)
const LINES = Array.from({ length: 9 }, (_, index) => ({ index, focusBelowNose: 43 + index / 2 }))

/** The calibration dialog, opened from the Laser tab. */
async function renderTest(laser: Partial<LaserDTO> = {}) {
  const t = await renderLaserApp(laser)
  const dock = await t.tab('Laser')
  await t.user.click(await within(dock).findByRole('button', { name: 'Calibrate…' }))
  return { ...t, dialog: () => screen.findByRole('dialog', { name: 'Laser calibration' }) }
}
type T = Awaited<ReturnType<typeof renderTest>>

const fill = async (t: T, d: HTMLElement, name: string, text: string) => {
  const f = within(d).getByRole('textbox', { name })
  await t.user.clear(f)
  await t.user.type(f, text)
}
const pick = (t: T, d: HTMLElement, name: string) =>
  t.user.click(within(d).getByRole('radio', { name }))

describe('the Offset test', () => {
  it('starts with the safety list, measures with a real fire and saves beam minus spindle', async () => {
    const t = await renderTest({ offset: undefined, focusBelowNose: undefined } as never)
    const d = await t.dialog()
    expect(d).toHaveTextContent('Not measured')
    const start = () => within(d).getByRole('button', { name: 'Start' })
    await within(d).findByRole('group', { name: 'Laser safety' })
    expect(start()).toBeDisabled()
    await expectNoAxeViolations(d)
    await t.tick(d)
    await waitFor(() => expect(start()).toBeEnabled())
    // no key starts it
    await new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS))
    d.focus()
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('run.laserTest.start')).toEqual([])
    await t.user.click(start())
    expect(t.callsOf('run.laserTest.start')).toEqual([
      { spec: { test: 'offset', toolOut: false }, laserSafety: true },
    ])

    t.stage()
    const steps = await screen.findByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
    expect(screen.queryByRole('dialog', { name: 'Laser calibration' })).toBeNull()
    const button = (name: string) => within(steps).getByRole('button', { name })
    expect(within(steps).queryByRole('button', { name: 'Focus here' })).toBeNull()
    expect(within(steps).queryByRole('button', { name: 'Start laser' })).toBeNull()
    // no power is suggested
    expect(button('Test fire')).toBeDisabled()
    await fill(t, steps, 'Power (%)', '120')
    await fill(t, steps, 'Speed (mm/min)', '300')
    expect(button('Test fire')).toBeDisabled()
    await fill(t, steps, 'Power (%)', '40')
    await t.user.click(button('Test fire'))
    expect(t.callsOf('run.job.laser').at(-1)).toEqual({
      jobId: 'lt-1',
      n: 1,
      step: 'testFire',
      fire: { power: 0.4, feed: 300 },
    })
    const reading = { tip: [-200, -100, -50], beam: [-162, -107, -30] }
    t.bridge.handle('run.job.laser', () => ok({ reading: { ...reading, fired: false } }))
    await t.user.click(button('Beam on mark'))
    expect(await within(steps).findByText('X 38.000 Y −7.000')).toBeVisible()
    expect(steps).toHaveTextContent('Not fired here')
    t.bridge.handle('run.job.laser', () => ok({ reading: { ...reading, fired: true } }))
    await t.user.click(button('Beam on mark'))
    await waitFor(() => expect(steps).not.toHaveTextContent('Not fired here'))
    await t.user.click(button('In focus'))
    expect(await within(steps).findByText('Z 20.000')).toBeVisible()
    await expectNoAxeViolations(steps)
    await t.user.click(button('Finish'))
    expect(t.callsOf('run.job.laser').at(-1)).toMatchObject({ step: 'start' })

    t.end()
    const back = await t.dialog()
    const result = await within(back).findByRole('region', { name: 'Result' })
    expect(result).toHaveTextContent('X −38 Y 7 mm')
    expect(result).toHaveTextContent('Enter the stickout')
    await fill(t, result, 'Stickout (mm)', '30')
    expect(result).toHaveTextContent('50 mm')
    await t.user.click(within(result).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(t.saved().focusBelowNose?.source).toBe('50 mm'))
    expect(t.saved().offset).toMatchObject({ x: { source: '-38 mm' }, y: { source: '7 mm' } })
    expect(await within(result).findByText('Saved')).toBeVisible()
    // a new run asks for the safety list again
    for (const c of within(
      await within(back).findByRole('group', { name: 'Laser safety' }),
    ).getAllByRole('checkbox'))
      expect(c).not.toBeChecked()
    await expectNoAxeViolations(back)
  })

  it.each(['Minimize', 'Escape'])('%s while it fires ends the run', async (how) => {
    const t = await renderTest()
    const d = await t.dialog()
    await t.tick(d)
    await waitFor(() => expect(within(d).getByRole('button', { name: 'Start' })).toBeEnabled())
    await t.user.click(within(d).getByRole('button', { name: 'Start' }))
    t.stage()
    const steps = await screen.findByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
    t.stage({ running: 'testFire' }, { state: 'Run' })
    expect(within(steps).getByRole('button', { name: 'Firing…' })).toBeDisabled()
    if (how === 'Escape') await t.user.keyboard('{Escape}')
    else await t.user.click(within(steps).getByRole('button', { name: how }))
    await waitFor(() => expect(t.callsOf('job.abort')).toEqual([{ jobId: 'lt-1' }]))
  })
})

describe('the Focus and Grid tests', () => {
  it('Start waits for the fields, the clear place and the checks', async () => {
    const t = await renderTest()
    const d = await t.dialog()
    await pick(t, d, 'Focus')
    const start = within(d).getByRole('button', { name: 'Start' })
    expect(start).toHaveAccessibleDescription('Fill in the fields')
    t.setCheck({
      ...CHECK,
      area: { x: [0, 20], y: [0, 16] },
      keepClear: { x: [-22, 92], y: [-34, 45] },
      focusLines: LINES,
      problems: [{ rule: 'notClear', message: 'tick that no clamps are in the way' }],
      warnings: [{ rule: 'nozzleUnchecked', message: 'not checked' }],
    })
    for (const [name, text] of [
      ['Stickout (mm)', '30'],
      ['Power (%)', '60'],
      ['Speed (mm/min)', '300'],
      ['Right (mm)', '60'],
      ['Behind (mm)', '40'],
    ] as const)
      await fill(t, d, name, text)
    await waitFor(() => expect(d).toHaveTextContent('X −22 to 92, Y −34 to 45 mm from the tip'))
    await t.tick(d)
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription('Fix the problems above')
    expect(d).toHaveTextContent('Module height not checked')
    await expectNoAxeViolations(d)
    t.setCheck({ ...CHECK, area: { x: [0, 20], y: [0, 16] }, focusLines: LINES })
    await t.user.click(within(d).getByRole('checkbox', { name: 'No clamps in the way' }))
    await waitFor(() => expect(start).toBeEnabled())
    // the spindle turning holds it back
    t.push({ spindle: 8000 })
    expect(start).toHaveAccessibleDescription('Stop the spindle')
    t.push({ spindle: 0 })
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.laserTest.start')).toEqual([
      {
        spec: { test: 'focus', toolOut: false, stickout: 30, power: 0.6, speed: 300 },
        place: { on: 'scrap', size: [60, 40], clear: true },
        laserSafety: true,
      },
    ])
    t.stage({ test: 'focus', frame: true, focus: true })
    const steps = await screen.findByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
    expect(within(steps).getByRole('button', { name: 'Frame' })).toBeEnabled()
    expect(within(steps).queryByRole('button', { name: 'Focus here' })).toBeNull()
    expect(within(steps).getByRole('button', { name: 'Start laser' })).toBeEnabled()
    t.end()

    const result = await within(await t.dialog()).findByRole('region', { name: 'Result' })
    const save = within(result).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    await t.user.click(within(result).getByRole('button', { name: /^Line 1 from the front/ }))
    expect(result).toHaveTextContent('Run the test again')
    await t.user.click(
      within(result).getByRole('button', { name: 'Line 6 from the front: 45.5 mm' }),
    )
    expect(result).not.toHaveTextContent('Run the test again')
    await t.user.click(save)
    await waitFor(() => expect(t.saved().focusBelowNose?.source).toBe('45.5 mm'))
    expect(t.saved().offset?.x.source).toBe('-45')
  })

  it('the grid starts at the limits; the square picked becomes a preset', async () => {
    const t = await renderTest()
    const d = await t.dialog()
    await pick(t, d, 'Grid')
    const value = (name: string) => within(d).getByRole('textbox', { name })
    expect(value('Power (%)')).toHaveValue('20')
    expect(value('to (%)')).toHaveValue('100')
    // no spot size on this laser: the interval is asked
    expect(value('Interval (mm)')).toHaveValue('')
    t.setCheck({ ...CHECK, area: { x: [0, 15], y: [0, 15] }, cells: CELLS })
    for (const [name, text] of [
      ['Stickout (mm)', '30'],
      ['Interval (mm)', '0.03'],
      ['Passes', '2'],
      ['Right (mm)', '60'],
      ['Behind (mm)', '60'],
    ] as const)
      await fill(t, d, name, text)
    await t.user.click(within(d).getByRole('checkbox', { name: 'No clamps in the way' }))
    await t.tick(d)
    const start = within(d).getByRole('button', { name: 'Start' })
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.laserTest.start')[0]).toMatchObject({
      spec: { power: { from: 0.2, to: 1, steps: 5 }, interval: 0.03, passes: 2 },
    })
    t.stage({ test: 'grid', frame: true, focus: true })
    t.end()

    const result = await within(await t.dialog()).findByRole('region', { name: 'Result' })
    const cell = (name: string) => within(result).getByRole('button', { name })
    await t.user.click(cell('Power 100 %, 5000 mm/min'))
    expect(cell('Power 100 %, 5000 mm/min')).toHaveAttribute('aria-pressed', 'true')
    expect(result).toHaveTextContent('Reached 3000 mm/min')
    await t.user.click(cell('Power 20 %, 1000 mm/min'))
    const save = within(result).getByRole('button', { name: 'Save preset' })
    expect(save).toBeDisabled()
    // the machine has a preset of this name
    await fill(t, result, 'Preset name', 'Marks')
    expect(result).toHaveTextContent('This preset exists')
    expect(save).toBeDisabled()
    await fill(t, result, 'Preset name', 'Birch ply')
    await fill(t, result, 'Finish', 'sanded')
    await expectNoAxeViolations(await t.dialog())
    await t.user.click(save)
    await waitFor(() => expect(t.saved().presets).toHaveLength(2))
    expect(t.saved().presets!.at(-1)).toMatchObject({
      name: 'Birch ply',
      finish: 'sanded',
      power: { source: '20%' },
      speed: { source: '1000 mm/min' },
      passes: 2,
      lineInterval: { source: '0.03 mm' },
    })
  })
})

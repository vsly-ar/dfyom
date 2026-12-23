// DF234 LZ5: laser calibration in the real app on the virtual machine: a machine whose laser was
// never measured gets its offset and focus height from the Offset test (safety list, power tick,
// jog to the mark, a test fire), the height again from the Focus lines on scrap, and a preset from
// the Grid on the plan's stock; every value ends in the library, beam minus spindle. DF1230: the
// Laser tab before the connection, not measured and measured, its Test fire session, Over the point
// and Zero at beam.
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: lz5-<name>-{light,dark}.png at 1280×800.
// Doc: docs/modes/run-laser-calibration.md#testing
import type { Locator, Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, homeAndWait, selectDockTab, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']
type Root = { document: { documentElement: { setAttribute(n: string, v: string): void } } }

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function capture(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const t of ['dark', 'light']) {
    await page.evaluate(
      (v) => (globalThis as unknown as Root).document.documentElement.setAttribute('data-theme', v),
      t,
    )
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/lz5-${name}-${t}.png` })
  }
}

const MACHINE = {
  name: 'Laser router',
  controller: 'grbl',
  travel: { x: '400', y: '400', z: '100' },
  maxFeedRate: { x: '5000', y: '5000', z: '1000' },
  spindle: { control: 'gcode', maxSpeed: '24000' },
  programUnits: 'mm',
  toolChanger: 'none',
  laser: { name: 'IR 2 W', power: '2 W', wavelength: '1064', spotSize: '0.03' },
}

/** A plan on a block, on a router whose laser was never measured. */
async function laserPlan(page: Page): Promise<{ planId: string; machineId: string }> {
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Birch plywood', class: 'sheetGood' },
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: MACHINE,
  })
  await call(page, 'project.create', { name: 'Calibration', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'project.apply')
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { planId, machineId: machine.id }
}

test('DF234 LZ5: laser calibration: offset, focus lines, material grid, preset @run @library', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { planId, machineId } = await laserPlan(page)
  type Laser = {
    offset?: { x: { source: string }; y: { source: string } }
    focusBelowNose?: { source: string }
    presets?: object[]
  }
  const laser = async () =>
    (await call<{ laser: Laser }>(page, 'library.machine.get', { id: machineId })).laser
  const status = () => call<RunStatus>(page, 'run.status.get')

  await page.getByRole('radio', { name: 'Run' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  // DF1230: the tab is there before anything is connected, with what is not measured yet
  const panel = page.locator('[data-run-tab="laser"]')
  const testFire = panel.getByRole('button', { name: 'Test fire…' })
  await selectDockTab(page, 'Laser')
  await expect(panel.getByText('Not measured')).toHaveCount(2)
  await expect(panel).toContainText('Not connected')
  await expect(testFire).toBeDisabled()
  await capture(page, 'tab-not-connected')
  await call(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(page.getByRole('group', { name: 'Machine' }).getByText('Idle')).toBeVisible({
    timeout: 60_000,
  })

  // the first simulation showed its own tab
  await selectDockTab(page, 'Laser')
  await expect(testFire).toBeEnabled()
  await expect(panel).toContainText('Spindle mode')
  await capture(page, 'tab-not-measured')

  /** The head to a place in work coordinates: up first, then over, then down. */
  const goTo = async (to: readonly [number, number, number], top = 22): Promise<void> => {
    const at = (await status()).wpos
    for (const by of [
      [0, 0, Math.max(0, top - at[2])],
      [to[0] - at[0], to[1] - at[1], 0],
      [0, 0, to[2] - Math.max(top, at[2])],
    ]) {
      const before = (await status()).wpos
      if (by.every((v) => Math.abs(v) < 0.001)) continue
      await call(page, 'run.machine.jog', { by, feed: 3000 })
      await expect
        .poll(
          async () => {
            const s = await status()
            return s.state === 'Idle'
              ? Math.max(...s.wpos.map((v, i) => Math.abs(v - before[i]! - by[i]!)))
              : 9
          },
          { timeout: 60_000 },
        )
        .toBeLessThan(0.01)
    }
  }
  const dialog = page.getByRole('dialog', { name: 'Laser calibration' })
  const toLaser = page.getByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
  const toSpindle = page.getByRole('dialog', { name: 'Head change 2: spindle' })
  const start = dialog.getByRole('button', { name: 'Start' })
  const result = dialog.getByRole('region', { name: 'Result' })
  const fill = async (box: Locator, fields: Record<string, string>) => {
    for (const [name, text] of Object.entries(fields))
      await box.getByRole('textbox', { name, exact: true }).fill(text)
  }
  const open = async (kind: string) => {
    if (!(await dialog.isVisible())) {
      await selectDockTab(page, 'Laser')
      await panel.getByRole('button', { name: 'Calibrate…' }).click()
    }
    await dialog.getByRole('radio', { name: kind }).click()
  }
  /** Ticks the safety list, starts, confirms the supply and switches. */
  const begin = async () => {
    const ticks = dialog.getByRole('group', { name: 'Laser safety' }).getByRole('checkbox')
    await expect(ticks).toHaveCount(2)
    await expect(start).toBeDisabled()
    for (const t of await ticks.all()) await t.click()
    await expect(start).toBeEnabled({ timeout: 30_000 })
    await start.click()
    await toLaser.getByRole('checkbox', { name: 'Spindle power off' }).click({ timeout: 60_000 })
    await toLaser.getByRole('button', { name: 'Switch to laser' }).click()
  }
  const finish = async () => {
    await toSpindle.getByRole('checkbox', { name: 'Laser power off' }).click({ timeout: 180_000 })
    await toSpindle.getByRole('button', { name: 'Continue with spindle' }).click()
    await expect(result).toBeVisible({ timeout: 60_000 })
    expect((await status()).laserMode).not.toBe(true)
  }

  /**
   * Clicks a laser step and waits for its end. The lock of `ready` is recorded as it happens, not
   * polled for: a click takes 3 s on a slow machine, and the move is over by then (DF816).
   */
  const watched = async (name: string, ready: Locator): Promise<void> => {
    await call(page, 'run.timeScale.set', { scale: 1 })
    const lock = await ready.evaluateHandle((button) => {
      const seen = { locked: false }
      const { MutationObserver: Observer } = globalThis as unknown as {
        MutationObserver: new (changed: () => void) => {
          observe(node: unknown, options: { attributes: boolean; attributeFilter: string[] }): void
        }
      }
      new Observer(() => {
        if (button.hasAttribute('disabled')) seen.locked = true
      }).observe(button, { attributes: true, attributeFilter: ['disabled'] })
      return seen
    })
    await toLaser.getByRole('button', { name, exact: true }).click()
    await expect.poll(() => lock.evaluate((seen) => seen.locked)).toBe(true)
    await call(page, 'run.timeScale.set', { scale: 10 })
    await expect(ready).toBeEnabled({ timeout: 60_000 })
  }

  // Offset: the tip on a mark at X30 Y30; the beam stands 45 mm left of the spindle and 2 mm behind
  await goTo([30, 30, 0])
  await open('Offset')
  await expect(dialog.locator('[data-measured]')).toContainText('Not measured')
  await begin()
  const finishOffset = toLaser.getByRole('button', { name: 'Finish' })
  await expect(finishOffset).toBeEnabled({ timeout: 60_000 })
  await goTo([75, 28, 15])
  await fill(toLaser, { 'Power (%)': '40', 'Speed (mm/min)': '300' })
  await watched('Test fire', finishOffset)
  await toLaser.getByRole('button', { name: 'Beam on mark' }).click()
  await toLaser.getByRole('button', { name: 'In focus' }).click()
  await expect(toLaser.locator('[data-reading="xy"]')).toContainText('X 45.000')
  await expect(toLaser.locator('[data-reading="z"]')).toContainText('Z 15.000')
  await expect(toLaser.getByText('Not fired here')).toHaveCount(0)
  await capture(page, 'offset-steps')
  await finishOffset.click()
  await finish()
  await fill(result, { 'Stickout (mm)': '30' })
  await expect(result).toContainText('X −45 Y 2 mm')
  await capture(page, 'offset-result')
  await result.getByRole('button', { name: 'Save' }).click()
  await expect.poll(async () => (await laser()).focusBelowNose?.source).toBe('45 mm')
  expect((await laser()).offset).toMatchObject({ x: { source: '-45 mm' }, y: { source: '2 mm' } })

  // Focus: nine lines on scrap
  await dialog.getByRole('button', { name: 'Close' }).click()
  await goTo([20, 20, 0])
  await open('Focus')
  await fill(dialog, {
    'Stickout (mm)': '30',
    'Power (%)': '60',
    'Speed (mm/min)': '300',
    'Right (mm)': '60',
    'Behind (mm)': '35',
  })
  await expect(dialog.locator('[data-keep-clear]')).toBeVisible()
  await dialog.getByRole('checkbox', { name: 'No clamps in the way' }).click()
  await expect(dialog.locator('[data-problem]')).toHaveCount(0)
  await capture(page, 'focus-form')
  await begin()
  await toLaser.getByRole('button', { name: 'Start laser' }).click({ timeout: 60_000 })
  await finish()
  await result.getByRole('button', { name: 'Line 6 from the front: 45.5 mm' }).click()
  await capture(page, 'focus-result')
  await result.getByRole('button', { name: 'Save' }).click()
  await expect.poll(async () => (await laser()).focusBelowNose?.source).toBe('45.5 mm')

  // Grid: on the plan's stock, at the limits the fields start with
  await dialog.getByRole('button', { name: 'Close' }).click()
  await goTo([20, 20, 0])
  await open('Grid')
  await dialog.getByRole('radio', { name: 'Stock' }).click()
  await fill(dialog, { 'Stickout (mm)': '30' })
  await expect(dialog.getByRole('textbox', { name: 'to (mm/min)' })).toHaveValue('5000')
  await expect(dialog.getByRole('textbox', { name: 'Interval (mm)' })).toHaveValue('0.03')
  await expect(dialog.locator('[data-test-size]')).toBeVisible()
  await expect(dialog.locator('[data-problem]')).toHaveCount(0)
  await capture(page, 'grid-form')
  await begin()
  const startLaser = toLaser.getByRole('button', { name: 'Start laser' })
  await expect(startLaser).toBeEnabled({ timeout: 60_000 })
  await watched('Frame', startLaser)
  await capture(page, 'grid-steps')
  await startLaser.click()
  // 25 squares of 167 lines each
  await call(page, 'run.timeScale.set', { scale: 100 })
  await finish()
  await result.locator('[data-cell="3-2"]').click()
  await expect(result.locator('[data-chosen-cell]')).toContainText('Power 60 %, 2000 mm/min')
  await fill(result, { 'Preset name': 'Birch marks' })
  await capture(page, 'grid-result')
  await result.getByRole('button', { name: 'Save preset' }).click()
  await expect.poll(async () => (await laser()).presets?.length).toBe(1)
  expect((await laser()).presets![0]).toMatchObject({
    name: 'Birch marks',
    power: { source: '60%' },
    speed: { source: '2000 mm/min' },
    passes: 1,
  })

  // DF1230: a session from the tab: the preset, one dialog to the laser, a shot, a jog, Finish
  await dialog.getByRole('button', { name: 'Close' }).click()
  await goTo([20, 20, 15])
  await expect(panel).toContainText('X −45 Y 2 mm')
  await panel.getByRole('combobox', { name: 'Preset' }).click()
  await page.getByRole('option', { name: 'Birch marks' }).click()
  await expect(panel.getByRole('textbox', { name: 'Power (%)' })).toHaveValue('60')
  await expect(panel.locator('[data-burn-time]')).toHaveText('0.1 s')
  await panel.getByRole('textbox', { name: 'Speed (mm/min)' }).fill('300')
  await expect(testFire).toBeEnabled()
  await capture(page, 'tab-measured')

  // DF1230 LS2: the beam over the spindle's place: across by minus the offset, never down
  const side = (name: string) => panel.getByRole('radio', { name, exact: true })
  const beam = panel.locator('[data-laser-beam]')
  const near = async (to: readonly number[]) =>
    expect
      .poll(async () => Math.max(...(await status()).wpos.map((v, i) => Math.abs(v - to[i]!))))
      .toBeLessThan(0.01)
  await expect(side('Spindle')).toBeChecked()
  await expect(beam).toHaveText('X −25.000 Y 22.000 mm')
  await side('Beam').click()
  await expect(side('Beam')).toBeChecked({ timeout: 60_000 })
  await near([65, 18, 15])
  await expect(beam).toHaveText('X 20.000 Y 20.000 mm')
  await expect(panel).toContainText('Not fired here')
  await capture(page, 'tab-over-the-point')
  await testFire.click()
  const session = page.getByRole('dialog', { name: 'Test fire' })
  const go = session.getByRole('button', { name: 'Start' })
  await expect(session.getByRole('checkbox')).toHaveCount(3)
  await capture(page, 'session-start')
  for (const t of await session.getByRole('checkbox').all()) {
    await expect(go).toBeDisabled()
    await t.click()
  }
  const before = (await status()).mpos
  await go.click()
  const shot = session.getByRole('button', { name: 'Test fire', exact: true })
  const done = session.getByRole('button', { name: 'Finish' })
  await expect(shot).toBeEnabled({ timeout: 60_000 })
  expect((await status()).laserMode).toBe(true)
  expect((await status()).mpos).toEqual(before)
  // no jog step past its track
  const steps = session.getByRole('radio', { name: /^100/ })
  const inside = await steps.evaluate((cell) => {
    type Box = { getBoundingClientRect(): { right: number } }
    const at = cell as unknown as Box & {
      parentElement: Box
      scrollWidth: number
      clientWidth: number
    }
    return (
      at.getBoundingClientRect().right <= at.parentElement.getBoundingClientRect().right &&
      at.scrollWidth <= at.clientWidth
    )
  })
  expect(inside).toBe(true)
  await capture(page, 'session-laser')
  await shot.click()
  await expect
    .poll(async () => (await status()).job?.headChange?.steps?.running, { timeout: 60_000 })
    .toBeUndefined()
  await goTo([69, 18, 15])
  await expect(shot).toBeEnabled({ timeout: 60_000 })
  await session.getByRole('button', { name: 'Minimize' }).click()
  await expect(panel).toContainText('Laser mode')
  await expect(testFire).toBeDisabled()
  await capture(page, 'tab-laser-mode')
  await page.getByRole('button', { name: 'Show instructions' }).first().click()
  await done.click()
  const off = session.getByRole('checkbox', { name: 'Laser power off' })
  await expect(off).toBeVisible({ timeout: 60_000 })
  await capture(page, 'session-finish')
  await off.click()
  await session.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 })
  await expect(testFire).toBeEnabled({ timeout: 60_000 })
  expect((await status()).laserMode).not.toBe(true)

  // LS2: the session kept the side; fired 4 mm beside this place, not here
  await expect(side('Beam')).toBeChecked()
  await expect(panel).toContainText('Not fired here')
  await goTo([65, 18, 15])
  await expect(panel).not.toContainText('Not fired here')
  // the beam's place is X0 Y0, Z stays; undone, the old zero is back
  const zeroBefore = (await status()).workZero
  await panel.getByRole('button', { name: 'Zero at beam', exact: true }).click()
  await expect(panel.getByText('Zeroed at beam')).toBeVisible()
  await near([45, -2, 15])
  await expect(beam).toHaveText('X 0.000 Y 0.000 mm')
  await capture(page, 'tab-zero-at-beam')
  const { revision } = await call<{ revision: number }>(page, 'library.machine.get', {
    id: machineId,
  })
  await call(page, 'library.machine.update', {
    id: machineId,
    revision,
    values: { ...MACHINE, laser: { ...MACHINE.laser, offset: { x: '-44', y: '2' } } },
  })
  await expect(panel.getByText('Offset changed')).toBeVisible()
  await capture(page, 'tab-offset-changed')
  await panel.getByRole('button', { name: 'Undo zero change' }).click()
  await near([65, 18, 15])
  expect((await status()).workZero).toEqual(zeroBefore)
  await expect(panel.getByText('Offset changed')).toHaveCount(0)
  // back by the offset it went with, not the edited one
  await side('Spindle').click()
  await expect(side('Spindle')).toBeChecked({ timeout: 60_000 })
  await near([20, 20, 15])
  expect((await status()).laserMode).not.toBe(true)
  expect((await status()).simulation?.findings ?? []).toEqual([])
  expect(dfyom.rendererErrors).toEqual([])
})

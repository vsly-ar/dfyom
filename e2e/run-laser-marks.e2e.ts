// DF234 LZ4: laser witness marks in the real app on the virtual machine: a mark drawn by the V-bit
// becomes the laser's in Plan's inspector and takes a preset; the simulated run mills, switches to
// the laser (safety list, Frame, Focus check, Focus here, Test fire, Start laser), marks and
// switches back (DF1230: with its X0 Y0 set at the beam, Frame and Focus check from the Laser tab before it). The simulated stock loses nothing in the laser's part, and no finding is left.
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: lz4-{plan,tab,frame,focus,preflight,steps,marking,done}-
// {light,dark}.png at 1280×800. Doc: docs/modes/run-laser.md#testing
import type { Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, homeAndWait, selectDockTab, test } from './app.fixture'
import { chooseCut } from './run-start'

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
    await page.screenshot({ path: `${SHOTS}/lz4-${name}-${t}.png` })
  }
}

/** A pocket in a block, and a witness mark beside it, on a router with a measured laser. */
async function markedPlan(page: Page): Promise<{ planId: string; markId: string }> {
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
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Plywood',
          materialClass: 'sheetGood',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '400',
          stepdown: '2',
          stepover: '2.4',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Laser router',
      controller: 'grbl',
      travel: { x: '400', y: '400', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      laser: {
        name: 'IR 2 W',
        power: '2 W',
        wavelength: '1064',
        offset: { x: '-45', y: '2' },
        focusBelowNose: '45',
        presets: [{ name: 'Marks', power: '60%', speed: '300', passes: 1 }],
      },
    },
  })
  await call(page, 'project.create', { name: 'Marks', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['65', '30'],
      length: '30',
      width: '30',
      cornerRadius: '4',
    },
    depth: '2',
  })
  await call(page, 'project.apply')
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  type View = { plan: { setups: { id: string; operations: { id: string }[] }[] } }
  const setup = (await call<View>(page, 'plan.get', { planId })).plan.setups[0]!
  await call(page, 'plan.operation.update', {
    planId,
    planOperationId: setup.operations[0]!.id,
    stickout: '30',
  })
  const { planOperationIds } = await call<{ planOperationIds: string[] }>(page, 'plan.aid.set', {
    planId,
    setupId: setup.id,
    aid: { kind: 'witnessMark', at: ['15', '20'], markDiameter: '8' },
  })
  return { planId, markId: planOperationIds[0]! }
}

test('DF234 LZ4: a laser witness mark: planned, milled, switched, aimed, marked, switched back @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await markedPlan(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  // Plan: the mark is the laser's, with the machine's preset
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByText('Witness mark 1').first().click()
  await inspector.getByRole('radio', { name: 'Laser', exact: true }).click()
  await expect(inspector.getByRole('radio', { name: 'Laser', exact: true })).toBeChecked()
  const pass = page.getByRole('combobox', { name: 'Laser preset' })
  await pass.click()
  await page.getByRole('option', { name: 'Marks' }).click()
  await expect(pass).toHaveText(/Marks/)
  const warnings = () =>
    call<{ warnings: { code: string; severity: string; rule?: string }[] }>(
      page,
      'plan.warning.list',
      { planId },
    )
  await expect
    .poll(async () => (await warnings()).warnings.filter((w) => w.code === 'plan.laser'))
    .toEqual([])
  await capture(page, 'plan')
  // the strokes in the laser's colour over the part
  await page.getByRole('radio', { name: '3D', exact: true }).click()
  await page.waitForTimeout(SHOTS === undefined ? 0 : 1500)
  await capture(page, 'plan-3d')

  // Run: simulated
  await page.getByRole('radio', { name: 'Run' }).click()
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => call<RunStatus>(page, 'run.status.get')
  await call(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
  const badge = page.locator('[data-laser-badge]')
  await expect(badge).toHaveCount(0)

  // DF1230: the same X0 Y0 set again with the beam over it; the run below then has to end the same
  const zero = (await status()).workZero
  const { wpos } = await status()
  await call(page, 'run.machine.jog', { by: [-wpos[0], -wpos[1], 0], feed: 3000 })
  await expect
    .poll(async () => Math.hypot(...(await status()).wpos.slice(0, 2)), { timeout: 60_000 })
    .toBeLessThan(0.01)
  await selectDockTab(page, 'Laser')
  const laserTab = page.locator('[data-run-tab="laser"]')
  await laserTab.getByRole('radio', { name: 'Beam' }).click()
  await expect(laserTab.getByRole('radio', { name: 'Beam' })).toBeChecked({ timeout: 60_000 })
  await laserTab.getByRole('button', { name: 'Zero at beam', exact: true }).click()
  await expect(laserTab.getByText('Zeroed at beam')).toBeVisible()
  const now = (await status()).workZero
  for (const [i, v] of zero.entries()) expect(now[i]).toBeCloseTo(v, 2)

  // LS3: the marks shown before the run, in spindle mode; the run's own steps below end the same
  const show = async (name: 'Frame' | 'Focus check') => {
    await laserTab.getByRole('button', { name: `${name}…` }).click()
    const dialog = page.getByRole('dialog', { name, exact: true })
    await capture(page, name === 'Frame' ? 'frame' : 'focus')
    await dialog.getByRole('button', { name: 'Go', exact: true }).click()
    await expect(dialog.getByRole('button', { name: 'Go again' })).toBeEnabled({ timeout: 60_000 })
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()
    return (await status()).wpos
  }
  await capture(page, 'tab')
  const framed = await show('Frame')
  expect(framed[2]).toBeGreaterThan(45 - 30 + 5)
  await expect(laserTab.getByRole('radio', { name: 'Spindle' })).toBeChecked()
  const focused = await show('Focus check')
  expect(focused[2]).toBeCloseTo(45 - 30, 2)
  expect((await status()).laserMode).not.toBe(true)

  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  const ticks = preflight.getByRole('group', { name: 'Laser safety' }).getByRole('checkbox')
  // goggles and enclosure; this machine has no air assist, so it is not asked for
  await expect(ticks).toHaveCount(2)
  await expect(start).toBeDisabled()
  // the plan mills too: its cuts carry the offset's error
  await expect(preflight.getByText('At the beam', { exact: true })).toBeVisible()
  await capture(page, 'preflight')
  for (const t of await ticks.all()) await t.click()
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()

  // milling, with its tool change and manual stops, until the head change
  const toLaser = page.getByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
  const toSpindle = page.getByRole('dialog', { name: 'Head change 2: spindle' })
  const waits = page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const goOn = async (): Promise<void> => {
    if (await waits.isVisible())
      await waits
        .getByRole('button', { name: GO_ON })
        .click({ timeout: 5_000 })
        .catch(() => {})
  }
  await expect
    .poll(
      async () => {
        await goOn()
        return toLaser.isVisible()
      },
      { timeout: 180_000 },
    )
    .toBe(true)
  const milled = (await status()).simulation!
  expect(milled.removedVolume).toBeGreaterThan(30 * 30 * 2 * 0.9)
  await toLaser.getByRole('checkbox', { name: 'Spindle power off' }).click()
  await toLaser.getByRole('button', { name: 'Switch to laser' }).click()

  // laser mode, the beam off: aim
  const step = (name: string) => toLaser.getByRole('button', { name, exact: true })
  const ready = step('Start laser')
  await expect(ready).toBeEnabled({ timeout: 60_000 })
  await expect(badge).toBeVisible()
  // a step's lock is recorded as it happens: a click takes 3 s on a slow machine, and the short
  // move is over by then, even in real time (DF816)
  const watched = async (name: string): Promise<void> => {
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
    await step(name).click()
    await expect.poll(() => lock.evaluate((seen) => seen.locked)).toBe(true)
    await call(page, 'run.timeScale.set', { scale: 10 })
    await expect(ready).toBeEnabled({ timeout: 60_000 })
  }
  await watched('Frame')
  await watched('Focus check')
  // the spot of the first stroke: the spindle beside it by the laser's offset
  const at = (await status()).wpos
  expect(at[2]).toBeCloseTo(45 - 30, 2)
  for (const [i, v] of at.entries()) expect(focused[i]).toBeCloseTo(v, 2)
  await call(page, 'run.machine.jog', { by: [0, 0, 1], feed: 500 })
  await expect.poll(async () => (await status()).wpos[2]).toBeCloseTo(16, 2)
  await expect(ready).toBeEnabled()
  await step('Focus here').click()
  await expect(toLaser.locator('[data-focus-shift]')).toContainText('+1')
  await capture(page, 'steps')
  await step('Test fire').click()
  await expect(ready).toBeEnabled({ timeout: 60_000 })
  expect((await status()).job?.phase).toBe('headChange')

  // the marks, slow enough to see the spindle column say Laser
  await call(page, 'run.timeScale.set', { scale: 1 })
  await ready.click()
  await expect(toLaser).toBeHidden()
  await expect(inspector.getByText('S 600', { exact: true })).toBeVisible({ timeout: 60_000 })
  expect((await status()).wpos[2]).toBeCloseTo(16, 2)
  await capture(page, 'marking')
  await call(page, 'run.timeScale.set', { scale: 10 })

  // and back
  await expect(toSpindle).toBeVisible({ timeout: 120_000 })
  expect((await status()).laserMode).not.toBe(true)
  await toSpindle.getByRole('checkbox', { name: 'Laser power off' }).click()
  await toSpindle.getByRole('button', { name: 'Continue with spindle' }).click()
  await expect(page.getByText(/^(Run|Simulation) complete: /)).toBeVisible({ timeout: 60_000 })
  await expect(badge).toHaveCount(0)
  const done = (await status()).simulation!
  expect(done.removedVolume).toBe(milled.removedVolume)
  expect(done.findings).toEqual([])
  await capture(page, 'done')
  expect(dfyom.rendererErrors).toEqual([])
})

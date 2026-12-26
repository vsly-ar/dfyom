// DF234 LZ6: laser passes in the real app on the virtual machine: a laser line instead of a cut and
// a laser fill on a pocket's floor, added in Plan's workbench with a preset, seen in 3D and in
// Plan's simulation; the export writes the program and the laser's file; the simulated run mills,
// switches to the laser (safety list, Frame, Focus check, Test fire, Start laser), draws both and
// switches back. The stock loses nothing in the laser's part, and no finding is left.
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: lz6-<name>-{light,dark}.png at 1280×800.
// Doc: docs/modes/laser-passes.md#testing
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, homeAndWait, test } from './app.fixture'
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
    await page.screenshot({ path: `${SHOTS}/lz6-${name}-${t}.png` })
  }
}

/** A pocket and a line in a block, on a router with a measured laser. */
async function pocketAndLine(page: Page): Promise<string> {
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
        focusDistance: '25',
        spotSize: '0.1',
        presets: [{ name: 'Marks', power: '60%', speed: '300', passes: 1 }],
      },
    },
  })
  await call(page, 'project.create', { name: 'Laser', unitSystem: 'mm' })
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
  await call(page, 'design.line.add', {
    partId,
    paths: [{ segment: { start: ['10', '10'], end: ['40', '10'] } }],
    depth: '0.5',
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
  return planId
}

test('DF234 LZ6: a laser line and a laser fill: planned, exported as two files, run @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  await dfyom.app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({
        canceled: false,
        filePath: `${dir}/tray.nc`,
      })) as typeof dialog.showSaveDialog
  }, dfyom.dataDir)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await pocketAndLine(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  // Plan: the laser draws the line instead of the cut, and fills the pocket's floor after it
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  // DF893 PR8: the pass level is in the inspector (no Plan dock)
  const dock = inspector
  const choosePreset = async (pass: Locator) => {
    await pass.getByRole('combobox', { name: 'Laser preset' }).click()
    await page.getByRole('option', { name: 'Marks' }).click()
    await expect(pass.getByRole('combobox', { name: 'Laser preset' })).toHaveText(/Marks/)
  }
  const add = async (operation: string, type: string): Promise<Locator> => {
    await navigator
      .getByRole('button', { name: new RegExp(`^${operation}`) })
      .first()
      .click()
    await dock.getByRole('button', { name: 'Add pass' }).click()
    await page.getByRole('menuitem', { name: type }).click()
    await dock
      .getByRole('list', { name: 'Passes of the operation' })
      .getByRole('button', { name: new RegExp(`^${type}`) })
      .click()
    const pass = dock.getByRole('region', { name: type })
    await choosePreset(pass)
    return pass
  }
  await add('Line 1', 'Laser line')
  // a drawn line has no tool: no feeds, no presets (the dock had its Passes tab only)
  await expect(dock.getByRole('region', { name: 'Feeds and speeds' })).toHaveCount(0)
  await expect(dock.getByRole('region', { name: 'Presets' })).toHaveCount(0)
  await capture(page, 'line')
  const fill = await add('Pocket 1', 'Laser fill')
  const interval = fill.getByLabel('Line interval', { exact: true }).first()
  await interval.fill('1')
  await interval.press('Enter')
  const laserFindings = async () =>
    (
      await call<{ warnings: { code: string }[] }>(page, 'plan.warning.list', { planId })
    ).warnings.filter((w) => w.code === 'plan.laser')
  await expect.poll(laserFindings).toEqual([])
  await capture(page, 'fill')
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: '3D', exact: true }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  const exportButton = navigator.getByRole('button', { name: /^Export/ })
  await expect(exportButton).toBeEnabled({ timeout: 60_000 })
  await page.waitForTimeout(SHOTS === undefined ? 0 : 1500)
  await capture(page, '3d')
  // the drawing: the hatch on the floor beside the cut's lines
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  await expect(page.getByTestId('operation-drawing')).toContainText('IR 2 W')
  await capture(page, 'drawing')

  // Plan's simulation: nothing drawn at its start, all of it at its end
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  const time = bar.getByTestId('plan-sim-time')
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  await bar.getByRole('slider', { name: 'Time' }).press('End')
  await expect(time).toHaveText(`${total} / ${total}`)
  await page.waitForTimeout(SHOTS === undefined ? 0 : 1500)
  await capture(page, 'simulation')
  await canvas.getByRole('radio', { name: '3D', exact: true }).click()

  // two files for other senders
  await exportButton.click()
  const exported = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(exported.getByRole('region', { name: 'Laser file' })).toContainText('tray-laser.nc')
  await capture(page, 'export')
  const [milling, laser] = await Promise.all(
    ['tray.nc', 'tray-laser.nc'].map((f) => readFile(join(dfyom.dataDir, f), 'utf8')),
  )
  expect(milling).not.toMatch(/HEAD CHANGE|M4/)
  expect(laser).toMatch(/LASER FILE[\s\S]*\nM4 S0\n/)
  expect(laser).not.toMatch(/HEAD CHANGE|^M3\b/m)
  await exported.getByRole('button', { name: 'Close' }).click()
  await expect(exported).toBeHidden()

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

  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  const ticks = preflight.getByRole('group', { name: 'Laser safety' }).getByRole('checkbox')
  // goggles and enclosure; this machine has no air assist, so it is not asked for
  await expect(ticks).toHaveCount(2)
  await expect(start).toBeDisabled()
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
  // the line is not cut: the pocket's material only
  expect(milled.removedVolume).toBeLessThan(30 * 30 * 2 * 1.01)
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
  // the focus over the fill on the pocket's floor, 2 mm down: nose 45 mm up, the tip 30 mm lower
  expect((await status()).wpos[2]).toBeCloseTo(45 - 30 - 2, 2)
  await step('Test fire').click()
  await expect(ready).toBeEnabled({ timeout: 60_000 })
  expect((await status()).job?.phase).toBe('headChange')

  // the drawings, slow enough to see the spindle column say Laser
  await call(page, 'run.timeScale.set', { scale: 1 })
  await ready.click()
  await expect(toLaser).toBeHidden()
  await expect(inspector.getByText('S 600', { exact: true })).toBeVisible({ timeout: 60_000 })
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

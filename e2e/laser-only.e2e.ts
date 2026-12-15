// DF831: a setup that mills nothing in the real app on the virtual machine: a plate etched with a
// laser line instead of its cut, Z0 by the laser's leg (Plan's setup inspector: Z0 by, no module
// field), exported as the laser's file alone ("Laser only"), and run simulated with no tool
// (pre-flight: None · laser leg) through the head change and the laser to the end; the spindle
// never starts and nothing is milled.
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: df831-<name>-{light,dark}.png at 1280×800.
// Doc: docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'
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
    await page.screenshot({ path: `${SHOTS}/df831-${name}-${t}.png` })
  }
}

/** A plate with one line on top, on a router with a measured laser. */
async function plate(page: Page): Promise<string> {
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '100',
      width: '60',
      // as thick as run-laser-passes' block: the virtual machine's prepared zero leaves the
      // laser's travel height room below the top of Z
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
      spindle: { control: 'manual', maxSpeed: '24000' },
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
  await call(page, 'project.create', { name: 'Etch', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.line.add', {
    partId,
    paths: [{ segment: { start: ['20', '30'], end: ['80', '30'] } }],
    depth: '0.2',
  })
  await call(page, 'project.apply')
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('DF831: a plate etch: Z0 by the laser leg, the laser file alone, run with no tool @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  await dfyom.app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({
        canceled: false,
        filePath: `${dir}/plate.nc`,
      })) as typeof dialog.showSaveDialog
  }, dfyom.dataDir)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await plate(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const laserFindings = async () =>
    (
      await call<{ warnings: { code: string; rule: string }[] }>(page, 'plan.warning.list', {
        planId,
      })
    ).warnings
      .filter((w) => w.code === 'plan.laser')
      .map((w) => w.rule)

  // Plan: the laser draws the line instead of its cut: the setup mills nothing
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const dock = page.getByRole('region', { name: 'Dock' })
  await navigator
    .getByRole('button', { name: /^Line 1/ })
    .first()
    .click()
  await dock.getByRole('tab', { name: /^Passes/ }).click()
  await dock.getByRole('button', { name: 'Add pass' }).click()
  await page.getByRole('menuitem', { name: 'Laser line' }).click()
  await dock
    .getByRole('list', { name: 'Passes of the operation' })
    .getByRole('button', { name: /^Laser line/ })
    .click()
  const pass: Locator = dock.getByRole('region', { name: 'Laser line' })
  await pass.getByRole('combobox', { name: 'Laser preset' }).click()
  await page.getByRole('option', { name: 'Marks' }).click()
  // nothing to set: the laser leg takes Z0
  await expect.poll(laserFindings).toEqual([])

  // the setup: Z0 by the laser leg; no laser module field, no stickout
  await navigator.getByRole('button', { name: /^Top/ }).first().click()
  const links = inspector.getByRole('button', { name: /^Links and heights/ })
  if ((await links.getAttribute('aria-expanded')) === 'false') await links.click()
  const zeroBy = inspector.getByRole('combobox', { name: 'Z0 by', exact: true })
  await expect(zeroBy).toHaveText('Laser leg')
  await expect(inspector.getByRole('radiogroup', { name: 'Laser module' })).toHaveCount(0)
  await expect(inspector.getByLabel('Z0 tool stickout')).toHaveCount(0)
  // a tool is the other choice
  await zeroBy.click()
  await expect(page.getByRole('option', { name: 'Flat 6' })).toBeVisible()
  await page.keyboard.press('Escape')
  await capture(page, 'setup')

  // the export: the laser's file alone
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  const exportButton = navigator.getByRole('button', { name: /^Export/ })
  await expect(exportButton).toBeEnabled({ timeout: 60_000 })
  await exportButton.click()
  const exported = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(exported.getByRole('region', { name: 'Laser only' })).toContainText('plate-laser.nc')
  await capture(page, 'export')
  const laser = await readFile(join(dfyom.dataDir, 'plate-laser.nc'), 'utf8')
  await expect(readFile(join(dfyom.dataDir, 'plate.nc'), 'utf8')).rejects.toThrow()
  expect(laser).toContain('(LASER FILE: zero X Y, and Z with the laser leg)')
  expect(laser).toContain('(Laser leg down: touch off or probe Z there, then leg up)')
  expect(laser).not.toMatch(/HEAD CHANGE|^M3\b/m)
  await exported.getByRole('button', { name: 'Close' }).click()
  await expect(exported).toBeHidden()

  // Run: simulated, the tool to zero Z with first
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
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('[data-module-off]')).toHaveCount(0)
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.locator('[data-leg-zero]')).toHaveText('None · laser leg')
  await expect(preflight).not.toContainText('Flat 6')
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  const ticks = preflight.getByRole('group', { name: 'Laser safety' }).getByRole('checkbox')
  await expect(start).toBeDisabled()
  await capture(page, 'preflight')
  for (const t of await ticks.all()) await t.click()
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()

  // the zero: the tool goes in, Z is zeroed with it; then the head change
  const toLaser = page.getByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
  const toSpindle = page.getByRole('dialog', { name: 'Head change 2: spindle' })
  const waits = page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  // no tool change, no stop: straight to the head change
  const stops: string[] = []
  await expect
    .poll(
      async () => {
        if (await waits.isVisible()) {
          stops.push((await waits.textContent().catch(() => '')) ?? '')
          await waits
            .getByRole('button', { name: 'Continue' })
            .click({ timeout: 5_000 })
            .catch(() => {})
        }
        return toLaser.isVisible()
      },
      { timeout: 180_000 },
    )
    .toBe(true)
  expect(stops).toEqual([])
  await expect(toLaser.locator('[data-planned-stickout]')).toHaveCount(0)
  await toLaser.getByRole('checkbox', { name: 'Spindle power off' }).click()
  await toLaser.getByRole('button', { name: 'Switch to laser' }).click()

  const step = (name: string) => toLaser.getByRole('button', { name, exact: true })
  const ready = step('Start laser')
  await expect(ready).toBeEnabled({ timeout: 60_000 })
  // copied from e2e/run-laser-calibration.e2e.ts: a step's lock is recorded as it happens (DF816)
  const watched = async (name: string, button: Locator): Promise<void> => {
    await call(page, 'run.timeScale.set', { scale: 1 })
    const lock = await button.evaluateHandle((b) => {
      const seenLock = { locked: false }
      const { MutationObserver: Observer } = globalThis as unknown as {
        MutationObserver: new (changed: () => void) => {
          observe(node: unknown, options: { attributes: boolean; attributeFilter: string[] }): void
        }
      }
      new Observer(() => {
        if (b.hasAttribute('disabled')) seenLock.locked = true
      }).observe(b, { attributes: true, attributeFilter: ['disabled'] })
      return seenLock
    })
    await step(name).click()
    await expect.poll(() => lock.evaluate((s) => s.locked)).toBe(true)
    await call(page, 'run.timeScale.set', { scale: 10 })
    await expect(button).toBeEnabled({ timeout: 60_000 })
  }
  await watched('Focus check', ready)
  // the focus on the plate's top: Z0 is the focus the leg set
  expect((await status()).wpos[2]).toBeCloseTo(0, 2)
  await capture(page, 'focus')
  await ready.click()
  await expect(toLaser).toBeHidden()

  await expect(toSpindle).toBeVisible({ timeout: 120_000 })
  await toSpindle.getByRole('checkbox', { name: 'Laser power off' }).click()
  await toSpindle.getByRole('button', { name: 'Continue with spindle' }).click()
  await expect(page.getByText(/^(Run|Simulation) complete: /)).toBeVisible({ timeout: 60_000 })
  const done = (await status()).simulation!
  expect(done.removedVolume).toBe(0)
  expect(done.findings).toEqual([])
  await capture(page, 'done')
  expect(dfyom.rendererErrors).toEqual([])
})

// DF234 LZ7: a laser mark from Design to a simulated laser run in the real app: Add › Mark (its
// Laser chip) places a 20 × 10 outline on the plate's top, Fill switches it to a filled area and
// back, the inspector has no Tool field; in Plan the mark's one pass is a laser line that takes the
// machine's preset; the setup mills nothing (Z0 by the laser leg), the export is the laser's file
// alone and the simulated run goes through the head change to the end, nothing milled.
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: lz7-<name>-{light,dark}.png at 1280×800.
// Doc: docs/modes/design-mark.md
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { PartDTO } from '../src/core/design/part.dto'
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
    await page.screenshot({ path: `${SHOTS}/lz7-${name}-${t}.png` })
  }
}

/** A plate on a router with a measured laser, and an empty part. */
async function plate(page: Page): Promise<{ partId: string; machineId: string }> {
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '100',
      width: '60',
      // as thick as laser-only's plate: the virtual machine's prepared zero leaves room below Z
      thickness: '20',
      material: { name: 'Birch plywood', class: 'sheetGood' },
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
  await call(page, 'project.create', { name: 'Sign', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  return { partId, machineId: machine.id }
}

test('LZ7: Add › Mark in Design to a simulated laser run, nothing milled @design @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  await dfyom.app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({
        canceled: false,
        filePath: `${dir}/sign.nc`,
      })) as typeof dialog.showSaveDialog
  }, dfyom.dataDir)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await plate(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const mark = async () =>
    (await call<{ part: PartDTO }>(page, 'design.part.get', { partId })).part.operations[0]

  // Design: Add › Mark, its Laser chip
  await page.keyboard.press('ControlOrMeta+1')
  await expect(page.getByRole('radio', { name: 'Design' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  const item = page.getByRole('menuitem', { name: 'Mark' })
  await expect(item).toBeVisible()
  await expect(item).toContainText('Laser')
  await item.hover()
  await capture(page, 'add-menu')
  await item.click()
  await expect.poll(async () => (await mark())?.kind).toBe('mark')

  // the inspector: a Laser chip, Outline | Fill, no Tool
  await expect(inspector.getByRole('heading', { name: 'Mark 1' })).toBeVisible()
  await expect(inspector.getByText('Laser', { exact: true })).toBeVisible()
  await expect(inspector.getByText('Tool', { exact: true })).toHaveCount(0)
  const outline = inspector.getByRole('radio', { name: 'Outline' })
  await expect(outline).toBeChecked()
  // the part evaluates (in the geometry worker): a mark removes nothing
  const failed = page.getByText('Evaluation failed')
  await inspector.getByRole('radio', { name: 'Fill' }).click()
  await expect.poll(async () => (await mark()) as { fill?: boolean }).toMatchObject({ fill: true })
  await expect(failed).toHaveCount(0)
  await capture(page, 'inspector-fill')
  await outline.click()
  await expect.poll(async () => 'fill' in ((await mark()) ?? {})).toBe(false)
  await capture(page, 'inspector')
  await call(page, 'project.apply')
  await expect(failed).toHaveCount(0)
  type Listed = { warnings: { code: string }[]; evaluation: string; error?: unknown }
  const listed = () => call<Listed>(page, 'design.warning.list', { partId })
  await expect.poll(async () => (await listed()).evaluation, { timeout: 30_000 }).toBe('done')
  const findings = await listed()
  expect([findings.error, findings.warnings.map((w) => w.code)]).toEqual([undefined, []])

  // Plan: the mark's one pass is a laser line; it takes the machine's preset
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const laserFindings = async () =>
    (
      await call<{ warnings: { code: string; rule: string }[] }>(page, 'plan.warning.list', {
        planId,
      })
    ).warnings
      // the laser's own findings and a tool the mark would need (none)
      .filter(
        (w) => w.code === 'plan.laser' || w.rule === 'noFittingTool' || w.rule === 'untargeted',
      )
      .map((w) => `${w.code}:${w.rule}`)
  const dock = page.getByRole('region', { name: 'Dock' })
  await navigator
    .getByRole('button', { name: /^Mark 1/ })
    .first()
    .click()
  await dock.getByRole('tab', { name: /^Passes/ }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await expect(passes.getByRole('button')).toHaveCount(1)
  await passes.getByRole('button', { name: /^Laser line/ }).click()
  const pass: Locator = dock.getByRole('region', { name: 'Laser line' })
  await pass.getByRole('combobox', { name: 'Laser preset' }).click()
  await page.getByRole('option', { name: 'Marks' }).click()
  await expect.poll(laserFindings).toEqual([])
  await capture(page, 'plan-pass')

  // the setup: Z0 by the laser leg (it mills nothing)
  await navigator.getByRole('button', { name: /^Top/ }).first().click()
  const links = inspector.getByRole('button', { name: /^Links and heights/ })
  if ((await links.getAttribute('aria-expanded')) === 'false') await links.click()
  await expect(inspector.getByRole('combobox', { name: 'Z0 by', exact: true })).toHaveText(
    'Laser leg',
  )

  // the export: the laser's file alone, the rectangle's outline at the preset's speed
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  const exportButton = navigator.getByRole('button', { name: /^Export/ })
  await expect(exportButton).toBeEnabled({ timeout: 60_000 })
  await exportButton.click()
  const exported = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(exported.getByRole('region', { name: 'Laser only' })).toContainText('sign-laser.nc')
  const laser = await readFile(join(dfyom.dataDir, 'sign-laser.nc'), 'utf8')
  await expect(readFile(join(dfyom.dataDir, 'sign.nc'), 'utf8')).rejects.toThrow()
  expect(laser).toContain('(LASER FILE: zero X Y, and Z with the laser leg)')
  expect(laser).toMatch(/F300\b/)
  expect(laser).not.toMatch(/HEAD CHANGE|^M3\b/m)
  await exported.getByRole('button', { name: 'Close' }).click()
  await expect(exported).toBeHidden()

  // Run: simulated, through the head change to the end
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
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.locator('[data-leg-zero]')).toHaveText('None · laser leg')
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  const ticks = preflight.getByRole('group', { name: 'Laser safety' }).getByRole('checkbox')
  await expect(start).toBeDisabled()
  for (const t of await ticks.all()) await t.click()
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()

  const toLaser = page.getByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
  const toSpindle = page.getByRole('dialog', { name: 'Head change 2: spindle' })
  await expect(toLaser).toBeVisible({ timeout: 180_000 })
  await toLaser.getByRole('checkbox', { name: 'Spindle power off' }).click()
  await toLaser.getByRole('button', { name: 'Switch to laser' }).click()
  const step = (name: string) => toLaser.getByRole('button', { name, exact: true })
  const ready = step('Start laser')
  await expect(ready).toBeEnabled({ timeout: 60_000 })
  // as in e2e/laser-only.e2e.ts: a step's lock is recorded as it happens (DF816)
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
  expect((await status()).wpos[2]).toBeCloseTo(0, 2)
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

// DF832: the laser module beside the spindle while milling, in the real app: its nozzle hangs 6 mm
// above the tool's tip and the pocket is 8 mm deep, so the operation has an error that says how much
// stickout helps; "Take module off" states it for the setup, the error goes, and the pre-flight says
// it. Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: module-<name>-{light,dark}.png.
// Doc: docs/modes/module-clearance.md
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, homeAndWait, test } from './app.fixture'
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
    await page.screenshot({ path: `${SHOTS}/module-${name}-${t}.png` })
  }
}

/** A pocket 8 mm deep in a block, on a router whose laser nozzle hangs 24 mm below the nose. */
async function deepPocket(page: Page): Promise<{ planId: string; setupId: string }> {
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
      overallLength: '60',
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
        focusDistance: '21',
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
    depth: '8',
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
  // a low clamp left of the stock, where the module passes
  await call(page, 'plan.workholding.set', {
    planId,
    setupId: setup.id,
    items: [
      {
        kind: 'block',
        name: 'Left block',
        center: ['-12', '30'],
        length: '16',
        width: '16',
        top: '6',
      },
    ],
  })
  return { planId, setupId: setup.id }
}

test('DF832: the module meets the stock; taken off, the error goes and the pre-flight says it @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { planId, setupId } = await deepPocket(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  type Finding = { code: string; rule?: string; severity: string }
  const module = async () =>
    (await call<{ warnings: Finding[] }>(page, 'plan.warning.list', { planId })).warnings
      .filter((w) => w.code === 'plan.laser')
      .map((w) => `${w.rule} ${w.severity}`)
      .sort()
  // nothing is said before there are toolpaths
  expect(await module()).toEqual([])
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect.poll(module, { timeout: 60_000 }).toEqual(['moduleClamp error', 'moduleStock error'])

  // nozzle 30 - 45 + 21 = 6 mm above the tip at Z -8: Z -2; 2 mm and the 2 mm gap are missing
  const checks = inspector.getByRole('region', { name: 'Checks' })
  await expect(checks.getByText('Laser module too low')).toBeVisible()
  await expect(checks).toContainText('the nozzle is at Z -2.00 mm')
  await expect(checks).toContainText('Use at least 34.00 mm stickout')
  await expect(checks.getByText('Laser module meets workholding')).toBeVisible()
  await expect(checks).toContainText('move Left block')
  await checks.scrollIntoViewIfNeeded()
  await capture(page, 'error')

  await checks.getByRole('button', { name: 'Take module off' }).first().click()
  await expect.poll(module).toEqual([])
  await expect(checks.getByText('Laser module too low')).toBeHidden()

  // the setup's field says it, and takes it back
  await navigator
    .getByRole('button', { name: /^(Top|Setup 1)/ })
    .first()
    .click()
  const group = inspector.getByRole('button', { name: /^Links and heights/ })
  await expect(group).toContainText('Laser module off')
  await group.click()
  const field = inspector.getByRole('radiogroup', { name: 'Laser module' })
  await expect(field.getByRole('radio', { name: 'Taken off' })).toBeChecked()
  await field.scrollIntoViewIfNeeded()
  await capture(page, 'setup')
  await field.getByRole('radio', { name: 'Mounted' }).click()
  await expect.poll(module).toEqual(['moduleClamp error', 'moduleStock error'])
  await field.getByRole('radio', { name: 'Taken off' }).click()
  await expect.poll(module).toEqual([])

  // Run says it before the start
  await page.getByRole('radio', { name: 'Run' }).click()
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
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.locator('[data-module-off]')).toHaveText(/Take off before milling/)
  await preflight.locator('[data-module-off]').scrollIntoViewIfNeeded()
  await capture(page, 'preflight')
  expect(setupId).not.toBe('')
  expect(dfyom.rendererErrors).toEqual([])
})

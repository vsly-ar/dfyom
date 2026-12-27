// File › Close project (hardening DF1527) and discarding unsaved work on the start screen without
// opening it (DF1526), windows hidden: the native questions are answered by the fixture's stub.
// Closing during a simulated run asks first, stops the run, then asks about the unsaved changes.
// Doc: docs/conventions/ui.md#project-files, docs/conventions/testing.md#app-playwright-for-electron
import type { ElectronApplication, Page } from '@playwright/test'
import { ENCLOSURE_STOCK } from '../src/core/design/split/split.fixture'
import { APP_NAME } from '../src/shared/identity'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import {
  answerMessageBoxes,
  askedMessageBoxes,
  expect,
  jogToStart,
  test,
  zeroXyz,
} from './app.fixture'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Clicks File › Close project in the native menu (it goes to the project window). */
async function menuClose(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }) => {
    const file = Menu.getApplicationMenu()?.items.find((i) => i.label === 'File')
    const item = file?.submenu?.items.find((i) => i.label === 'Close project')
    if (item === undefined) throw new Error('no File › Close project')
    item.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never)
  })
}

const messages = async (app: ElectronApplication) =>
  (await askedMessageBoxes(app)).map((b) => b.message)

test('Close project asks about unsaved changes; discarding them on the start screen opens nothing @shell', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { app } = dfyom
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await bridgeCall(page, 'project.create', { name: 'Lid', unitSystem: 'mm' })
  await bridgeCall(page, 'design.part.add', { name: 'Lid', stock: ENCLOSURE_STOCK })
  await expect(page).toHaveTitle(/Lid/)

  await answerMessageBoxes(app, 'Cancel')
  await menuClose(app)
  await expect.poll(() => messages(app)).toEqual(['Close “Lid” with unsaved changes?'])
  await expect(page).toHaveTitle(/Lid/)

  await answerMessageBoxes(app, 'Close without saving')
  await menuClose(app)
  await expect(page).toHaveTitle(APP_NAME)
  const region = page.getByRole('region', { name: 'Unsaved changes from an earlier session' })
  await expect(region.getByRole('listitem')).toHaveCount(1)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/close-start-screen.png` })

  await region.getByRole('button', { name: /^Discard/ }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: /^Discard/ })
    .click()
  await expect(region).toBeHidden()
  await expect(page).toHaveTitle(APP_NAME)
  const { projects } = await bridgeCall<{ projects: unknown[] }>(page, 'project.list')
  expect(projects).toEqual([])
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/discard-start-screen.png` })
  expect(dfyom.rendererErrors).toEqual([])
})

const ALU = {
  name: 'Alu',
  materialClass: 'aluminum',
  spindleSpeed: '18000',
  feedRate: '900',
  plungeRate: '300',
  stepdown: '1',
  stepover: '2.4',
}

/** A block with one large pocket and its plan: long enough to be closed while it runs. */
async function pocketPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  for (const tool of [{ name: 'Flat 6', type: 'flatEndMill', fluteLength: '20' }])
    await call('library.tool.add', {
      values: {
        diameter: '6',
        overallLength: '50',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [ALU],
        ...tool,
      },
    })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Run marks', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '90',
      width: '50',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('project.apply', {})
  await call('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
}

test('Close project during a run asks, stops the run, then closes @run', async ({ dfyom }) => {
  test.setTimeout(180_000)
  const { app } = dfyom
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await pocketPlan(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await page.keyboard.press('ControlOrMeta+3')
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  // homing and the jog at 10×, the run itself at 1×
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
  await jogToStart(page)
  await zeroXyz(page)
  await bridgeCall(page, 'run.timeScale.set', { scale: 1 })
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  await expect(machine.getByText('Running', { exact: true })).toBeVisible({ timeout: 30_000 })

  await answerMessageBoxes(app, 'Cancel')
  await menuClose(app)
  await expect.poll(() => messages(app)).toEqual(['A run is in progress'])
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()

  // the stub presses "Stop run and close"; the second question has no such button: its Cancel
  await answerMessageBoxes(app, 'Stop run and close')
  await menuClose(app)
  await expect
    .poll(() => messages(app), { timeout: 30_000 })
    .toEqual([
      'A run is in progress',
      'A run is in progress',
      'Close “Run marks” with unsaved changes?',
    ])
  await answerMessageBoxes(app, 'Close without saving')
  await menuClose(app)
  await expect(page).toHaveTitle(APP_NAME)
  await expect(page.getByRole('radio', { name: 'Design' })).toBeChecked()
})

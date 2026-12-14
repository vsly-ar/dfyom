// DF697 in the built app (windows hidden by the fixture): a planned part gets another stock in
// the Stock dialog; the plan says it waits, Apply gives it the new size, the exported program is
// for the new block. A settled plan keeps its stock and names the change until Rebuild.
// DF702: a plan past draft says it, with both sizes, in the export's outcome and before a run.
// Docs: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697,
// docs/modes/run.md#plan-checks-before-a-run-df292
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openPartSetup, test } from './app.fixture'
import { chooseCut } from './run-start'

// with DFYOM_SHOTS=<dir>: Start run? with the changed stock
const SHOTS = process.env['DFYOM_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function plannedPart(page: Page): Promise<string> {
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      presets: [
        {
          name: 'Wood',
          materialClass: 'hardwood',
          spindleSpeed: '18000',
          feedRate: '800',
          plungeRate: '200',
          stepdown: '2',
          stepover: '3',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'project.create', { name: 'Restock', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Base',
    stock: {
      name: 'Board',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '18',
      material: { name: 'Oak', class: 'hardwood' },
    },
  })
  await call(page, 'design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '5',
  })
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

async function setThickness(page: Page, value: string): Promise<void> {
  await page.getByRole('radio', { name: 'Design' }).click()
  const dialog = await openPartSetup(page, 'Stock')
  const field = dialog.getByRole('combobox', { name: 'Thickness (Z)' })
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
  await dialog.getByRole('button', { name: 'Update stock' }).click()
  await expect(dialog).toBeHidden()
  await page.getByRole('radio', { name: 'Plan' }).click()
}

test('a plan takes the new stock on Apply; a settled one names it until Rebuild @plan @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const planId = await plannedPart(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const exported = async (): Promise<string> => {
    const target = join(dfyom.dataDir, 'restock.nc')
    await call(page, 'plan.export', { planId, target, confirm: true })
    return readFileSync(target, 'utf8')
  }
  await page.getByRole('radio', { name: 'Plan' }).click()
  await expect(page.getByText('Stock: 100 × 60 × 18 mm')).toBeVisible()
  expect(await exported()).toContain('(Stock X 100 Y 60 Z 18 mm')

  // draft: it waits, then follows
  await setThickness(page, '30')
  await expect(page.getByText('Stock: 100 × 60 × 18 mm')).toBeVisible()
  await navigator
    .getByRole('status')
    .getByRole('button', { name: /^Apply/ })
    .click()
  await expect(page.getByText('Stock: 100 × 60 × 30 mm')).toBeVisible()
  await expect(navigator.getByText('Stock changed')).toHaveCount(0)
  expect(await exported()).toContain('(Stock X 100 Y 60 Z 30 mm')

  // settled: it keeps its stock and says so
  await call(page, 'plan.status.set', { planId, status: 'settledDesign' })
  await setThickness(page, '24')
  await expect(navigator.getByText('Stock changed')).toBeVisible()
  await expect(page.getByText('Stock: 100 × 60 × 30 mm')).toBeVisible()
  await navigator.getByRole('button', { name: 'Rebuild plan' }).click()
  await expect(page.getByText('Stock: 100 × 60 × 24 mm')).toBeVisible()
  await expect(navigator.getByText('Stock changed')).toHaveCount(0)
})

test('a finalized plan for the old stock says so on export and before a run (DF702) @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const planId = await plannedPart(page)
  for (const status of ['settledDesign', 'finalized'])
    await call(page, 'plan.status.set', { planId, status })
  await page.getByRole('radio', { name: 'Plan' }).click()
  await setThickness(page, '12')
  const sentence =
    'This plan cuts 100 × 60 × 18 mm; the stock in Design is now 100 × 60 × 12 mm. Set the plan back to settled design, then rebuild it to take it.'
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await expect(navigator.getByText('Stock changed').first()).toBeVisible()

  // the export is written, its outcome says which stock it is for
  const target = join(dfyom.dataDir, 'old-stock.nc')
  await dfyom.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({ canceled: false, filePath })) as typeof dialog.showSaveDialog
  }, target)
  await navigator.getByRole('button', { name: 'Export gCode…' }).click()
  const done = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(done.getByText(sentence)).toBeVisible({ timeout: 60_000 })
  expect(readFileSync(target, 'utf8')).toContain('(Stock X 100 Y 60 Z 18 mm')
  await done.getByRole('button', { name: 'Close' }).last().click()

  // Start run?: both sizes in sight, the start stays the user's
  await page.getByRole('radio', { name: 'Run' }).click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(page.getByRole('group', { name: 'Machine' }).getByText('Idle')).toBeVisible()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const stock = preflight.getByRole('region', { name: 'Plan’s stock' })
  await expect(stock.getByText(sentence)).toBeInViewport({ timeout: 60_000 })
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/df702-start-run.png` })
  await stock.getByRole('button', { name: 'Show in Plan' }).click()
  await expect(preflight).toBeHidden()
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
})

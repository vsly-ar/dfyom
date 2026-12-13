// DF697 in the built app (windows hidden by the fixture): a planned part gets another stock in
// the Stock dialog; the plan says it waits, Apply gives it the new size, the exported program is
// for the new block. A settled plan keeps its stock and names the change until Rebuild.
// Docs: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openPartSetup, test } from './app.fixture'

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

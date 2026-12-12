// DXF import in the built app (v0.6 IM2–IM3), through roles and labels: the stubbed open dialog
// answers our R12 tray fixture; "Import drawing…" (renamed in IM9) shows the DXF options (mm, one
// shape per layer, the polyline fit), the report lists the layers with their suggested operations,
// nothing is added until "Add operations", which adds the checked rows in the import's undo step;
// one undo removes both; the navigator's Imports group shows the linked file (IM5). Windows stay
// hidden (app.fixture.ts).
// Docs: docs/modes/import.md#layer-mapping, docs/conventions/ui.md#import-report
import { resolve } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { closeDialog, expect, openPartSetup, test } from './app.fixture'

const DXF = resolve('src/core/import/dxf/__fixtures__/tray-top.dxf')

async function stubOpenDialog(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog
  }, DXF)
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

/** A new project with a 200 × 150 × 25 part. */
async function newPart(page: Page): Promise<void> {
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Tray')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', '200')
  await setField(setup, 'Width (Y)', '150')
  await setField(setup, 'Thickness (Z)', '25')
  await page
    .getByRole('dialog', { name: 'Stock' })
    .getByRole('button', { name: 'Create part' })
    .click()
}

test('IM3: import a DXF, add the suggested operations in one undo step @import @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  await stubOpenDialog(dfyom.app)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await newPart(page)

  const shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: 'Import drawing…' }).click()
  const options = page.getByRole('dialog', { name: 'Import DXF' })
  await expect(options.getByText('tray-top.dxf')).toBeVisible()
  await expect(options.getByRole('checkbox', { name: 'Fit arcs to dense polylines' })).toBeChecked()
  await options.getByRole('button', { name: 'Import' }).click()
  const report = page.getByRole('dialog', { name: 'Imported 5 shapes' })
  await expect(report).toBeVisible({ timeout: 30_000 })
  await expect(report.getByText('Polylines refitted')).toBeVisible()

  const layers = report.getByRole('region', { name: 'Operations from layers' })
  await expect(layers.getByRole('checkbox', { name: 'PROF_17_00' })).toBeChecked()
  await expect(layers.getByRole('checkbox', { name: 'CARA_SUPERIOR' })).not.toBeChecked()
  await expect(layers.getByRole('textbox', { name: 'Depth of PROF_17_00' })).toHaveValue('17')
  await layers.getByRole('button', { name: 'Add operations' }).click()
  await expect(report.getByText(/Added 4 operations/)).toBeVisible({ timeout: 30_000 })
  await report.getByRole('button', { name: 'Close' }).first().click()
  await expect(report).toHaveCount(0)
  await closeDialog(shapes)

  // the operations are in the navigator; one undo takes them and the shapes away
  await expect(navigator.getByRole('button', { name: /^Pocket 1/ })).toBeVisible()
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  // IM5: the file is linked, fingerprinted by main (stat + sha-256) and up to date
  const imports = navigator.getByRole('region', { name: 'Imports' })
  await expect(imports.getByText('tray-top.dxf')).toBeVisible()
  // DF595: Up to date is an icon named for it
  await expect(imports.getByRole('img', { name: 'Up to date' })).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('ControlOrMeta+z')
  await expect(navigator.getByRole('button', { name: /^Pocket 1/ })).toHaveCount(0)
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toHaveCount(0)
  await expect(imports).toHaveCount(0)
})

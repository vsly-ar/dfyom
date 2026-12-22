// Hardening DF890 (40_clamp, TG #1048): the clamp's Plane 1 (bottom face, hinged on the part's
// front, 45°) reads "falls toward back" and, as a sloped floor uses it, is drawn through the
// bevel's shallowest line instead of from its hinge; selecting the Slope pocket draws it through
// that pocket. With DFYOM_DF890_SHOTS=<dir> it writes the captures (1280 × 800, light and dark;
// DFYOM_DF890_FILE opens another copy of the clamp, e.g. the user's project, copied first).
// The theme is set before the project opens. Windows stay hidden (app.fixture.ts).
// Doc: docs/plans/proposal-plane-placement.md#slices
import { copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { PreloadApi } from '../src/shared/preload-api'
import { expect, test, type AppFixture } from './app.fixture'

const FIXTURE = resolve(process.env['DFYOM_DF890_FILE'] ?? 'e2e/fixtures/clamp-40.dfyom')
const SHOTS = process.env['DFYOM_DF890_SHOTS']

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The clamp opened in Design (a copy: opening writes beside it), in `theme`. */
async function open(dfyom: AppFixture, theme: 'light' | 'dark'): Promise<Page> {
  const file = join(dfyom.dataDir, '40_clamp.dfyom')
  copyFileSync(FIXTURE, file)
  await dfyom.app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
  }, file)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.evaluate(
    (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
    theme,
  )
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('button', { name: 'Open project' })
    .click()
  await expect(page).toHaveTitle(/40_clamp/)
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  return page
}

for (const theme of ['light', 'dark'] as const) {
  test(`DF890: the clamp's plane falls toward back, drawn through its slope (${theme}) @design`, async ({
    dfyom,
  }) => {
    const page = await open(dfyom, theme)
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    const row = navigator.locator('[data-plane-row="plane1"] button[aria-pressed]')
    await expect(row).toContainText('Bottom · 45° · falls toward back')
    await row.click()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    const plane = inspector.locator('[data-plane-inspector="plane1"]')
    await expect(plane.locator('[data-plane-readout]')).toHaveText(
      'Bottom · 45° · falls toward back',
    )
    await expect(plane.getByRole('combobox', { name: 'Falls toward' })).toHaveText('Back edge')
    // drawn through the bevel: the sheet's chip and fall arrow
    const viewport = page.getByRole('region', { name: '3D viewport' })
    await expect(viewport.getByTestId('plane-angle-chip')).toHaveText('45°')
    await expect(viewport).toHaveAttribute('data-plane-sheets', 'plane1@slope')
    await shoot(page, `after-plane-${theme}`)
  })

  test(`DF890: selecting the Slope pocket draws its plane through it (${theme}) @design`, async ({
    dfyom,
  }) => {
    const page = await open(dfyom, theme)
    // the bevel pocket: "Slope" in the user's project, "Pocket 1" in the fixture
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    await navigator
      .getByRole('button', { name: /^(Slope|Pocket 1)\b/ })
      .first()
      .click()
    const viewport = page.getByRole('region', { name: '3D viewport' })
    await expect(viewport).toHaveAttribute('data-plane-sheets', 'plane1@slope')
    await shoot(page, `after-slope-${theme}`)
  })

  test(`DF890: the plane seen from the right (${theme}) @design`, async ({ dfyom }) => {
    const page = await open(dfyom, theme)
    // the right view first
    await page.getByRole('region', { name: '3D viewport' }).focus()
    await page.keyboard.press('3')
    await page
      .getByRole('navigation', { name: 'Navigator' })
      .locator('[data-plane-row="plane1"] button[aria-pressed]')
      .click()
    await expect(
      page.getByRole('region', { name: '3D viewport' }).getByTestId('plane-angle-chip'),
    ).toHaveText('45°')
    await shoot(page, `after-plane-right-${theme}`)
  })

  test(`DF1189: the Planes header hides the planes and folds the list (${theme}) @design`, async ({
    dfyom,
  }) => {
    const page = await open(dfyom, theme)
    const viewport = page.getByRole('region', { name: '3D viewport' })
    const list = page.getByRole('region', { name: 'Planes' })
    await expect(viewport).toHaveAttribute('data-plane-sheets', /plane1/)
    await shoot(page, `df1189-shown-${theme}`)
    await list.getByRole('button', { name: 'Hide planes' }).click()
    await expect(viewport).not.toHaveAttribute('data-plane-sheets')
    await list.getByRole('button', { name: 'Planes', exact: true }).click()
    await expect(list.getByRole('listitem')).toHaveCount(0)
    await shoot(page, `df1189-hidden-folded-${theme}`)
  })
}

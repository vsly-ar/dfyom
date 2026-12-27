// Stock and part PF5 in the built app, hidden like every window: two parts on one sheet. A new
// project's part is shrunk to 40 × 40 at a corner; the part menu's New part on this stock… opens
// its dialog, which starts the second part beside the first (40 × 40, 5 mm right of it); the menu
// then lists both under their stock. In the Top view the other part's frame is drawn with its name;
// moved onto the first part, both parts get `partsOverlap`, shown in the warnings.
// With DFYOM_PF5_SHOTS=<dir> it writes the review captures (pf5-menu.png, pf5-dialog.png,
// pf5-menu-grouped.png, pf5-neighbours-top.png, pf5-overlap.png, pf5-neighbours-3d.png).
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf5, docs/conventions/ui.md#part-menu-split-parts-s0
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_PF5_SHOTS']
const shot = async (target: Locator, name: string): Promise<void> => {
  if (SHOTS !== undefined) await elementShot(target, { path: resolve(SHOTS, `${name}.png`) })
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

test('shared stock: a second part on the sheet beside the first, drawn as a neighbour, overlap found @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)

  await navigator.getByRole('button', { name: 'New project' }).click()
  const created = page.getByRole('dialog', { name: 'New project' })
  await created.getByRole('textbox', { name: 'Project name' }).fill('Sheet')
  await created.getByRole('button', { name: 'Create project' }).click()
  const stock = page.getByRole('dialog', { name: 'Stock' })
  await stock.getByRole('textbox', { name: 'Part name' }).fill('Bracket')
  const part = stock.getByRole('region', { name: 'Part' })
  await setField(part, 'Part length (X)', '35')
  await setField(part, 'Part width (Y)', '40')
  await part.getByRole('radio', { name: 'At corner' }).click()
  await setField(part, 'Corner X', '5')
  await setField(part, 'Corner Y', '10')
  await stock.getByRole('button', { name: 'Create part' }).click()
  await expect(stock).toBeHidden()

  // New part on this stock…: the dialog starts beside Bracket, its size, a 9 mm margin between
  const partRow = navigator.getByRole('region', { name: 'Part' })
  await partRow.getByRole('button', { name: /^Parts/ }).click()
  const menu = page.getByRole('menu', { name: /^Parts/ })
  await shot(menu, 'pf5-menu')
  await menu.getByRole('menuitem', { name: 'New part on this stock…' }).click()
  const dialog = page.getByRole('dialog', { name: 'New part on this stock' })
  await expect(dialog.getByRole('textbox', { name: 'Stock' })).toHaveValue(/^100 × 60 × 20/)
  await expect(dialog.getByLabel('Part length (X)', { exact: true })).toHaveValue('35')
  await expect(dialog.getByLabel('Corner X', { exact: true })).toHaveValue('49')
  await expect(dialog.getByLabel('Corner Y', { exact: true })).toHaveValue('10')
  await dialog.getByRole('textbox', { name: 'Part name' }).fill('Lid')
  await shot(dialog, 'pf5-dialog')
  await dialog.getByRole('button', { name: 'Create part' }).click()
  await expect(dialog).toBeHidden()
  await expect(partRow.getByRole('button', { name: 'Lid' })).toBeVisible()

  // one shared stock: the menu lists both under it
  await partRow.getByRole('button', { name: /^Parts/ }).click()
  const shared = menu.getByRole('group', { name: /^On / })
  await expect(shared.getByRole('menuitemradio')).toHaveText(['Bracket', 'Lid'])
  await shot(menu, 'pf5-menu-grouped')
  await page.keyboard.press('Escape')
  const { parts } = await call<{ parts: { id: string; name: string }[] }>('design.part.list')
  const lid = parts.find((p) => p.name === 'Lid')!.id
  const { part: got } = await call<{
    part: { workpiece?: string }
    neighbours?: { name: string }[]
  }>('design.part.get', { partId: lid })
  expect(got.workpiece).toEqual(expect.any(String))

  // the Top view: Bracket's frame drawn with its name beside Lid's
  await page.keyboard.press('Escape')
  await viewport.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menuitem', { name: 'Top' }).click()
  await expect(viewport.locator('[data-neighbour]')).toHaveText(['Bracket'])
  await page.waitForTimeout(500)
  await shot(viewport, 'pf5-neighbours-top')

  // Lid moved onto Bracket: both parts overlap, in the warnings
  const warnings = async (partId: string) =>
    (await call<{ warnings: { code: string }[] }>('design.warning.list', { partId })).warnings.map(
      (w) => w.code,
    )
  expect(await warnings(lid)).not.toContain('dfm.partsOverlap')
  await call('design.part.update', { partId: lid, frame: { size: ['40', '40'], at: ['30', '10'] } })
  await expect.poll(() => warnings(lid)).toContain('dfm.partsOverlap')
  expect(await warnings(parts.find((p) => p.name === 'Bracket')!.id)).toContain('dfm.partsOverlap')
  await expect(page.getByText('Parts overlap').first()).toBeVisible()
  // the finding names the part, not an operation
  await expect(page.getByText('Unknown operation')).toHaveCount(0)
  await page.waitForTimeout(500)
  await shot(page.locator('body'), 'pf5-overlap')

  await viewport.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menuitem', { name: /^Isometric/ }).click()
  await page.waitForTimeout(500)
  await shot(viewport, 'pf5-neighbours-3d')
})

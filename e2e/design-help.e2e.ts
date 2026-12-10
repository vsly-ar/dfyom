// Help tips in Design (DF229 HL6, docs/plans/proposal-help-tips.md#hl6-design): a pocket's Depth
// field has a compact help tip whose More › opens the Help window on its article, and a Design
// control tooltip is the name and one short line. Windows stay hidden (fixture).
// With DFYOM_HL6_SHOTS=<dir>: hl6-design-field-tip and hl6-design-control-tip, light and dark,
// 1280 × 800.
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_HL6_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Shoots the window in light and dark with whatever is open (captures only). */
async function shoot(page: Page, name: string, reopen: () => Promise<void>): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await reopen()
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

test('HL6: a Design field (i) More › opens its article; a control tooltip is name + line @design @shell', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Birch ply',
      shape: 'block',
      length: '200',
      width: '120',
      thickness: '12',
      material: { name: 'Birch plywood', class: 'softwood' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'tray', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    name: 'Tray pocket',
    shape: {
      kind: 'rectangle',
      center: ['100', '60'],
      length: '160',
      width: '80',
      cornerRadius: '6',
    },
    depth: '6',
  })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: /^Tray pocket/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Tray pocket' })).toBeVisible()

  // a control tooltip: the part row's name and one short line, no sentence
  const partRow = navigator.getByRole('button', { name: 'Tray', exact: true })
  const control = page.locator('[data-control][data-state][data-side]', { hasText: 'Tray' })
  const openControl = async () => {
    await page.mouse.move(640, 790)
    await partRow.hover()
    await expect(control).toBeVisible()
  }
  await openControl()
  await expect(control).toHaveText('TrayShows the part · Shift+F10 for its menu')
  await shoot(page, 'hl6-design-control-tip', openControl)
  await page.mouse.move(640, 790)
  await expect(control).toHaveCount(0)

  // the pocket's Depth field: a compact help tip; More › opens the Help window on its article
  const depth = inspector.getByRole('combobox', { name: 'Depth' })
  const field = depth.locator('xpath=ancestor::*[@data-help-article][1]')
  await expect(field).toHaveAttribute('data-help-article', 'pocket#depth-and-through')
  await expect(depth).toHaveAccessibleDescription(/Measured down from On to the pocket’s floor/)
  const tip = page.getByRole('tooltip')
  const openTip = async () => {
    await page.mouse.move(640, 790)
    await field.getByTestId('field-info').first().hover()
    await expect(tip).toBeVisible()
  }
  await openTip()
  await expect(tip).toContainText('Typical')
  await shoot(page, 'hl6-design-field-tip', openTip)
  const opened = dfyom.app.waitForEvent('window')
  await tip.getByRole('button', { name: 'More in Help' }).click()
  const help = await opened
  await help.waitForLoadState('domcontentloaded')
  await expect(help.getByRole('heading', { level: 1 })).toHaveText('Pocket')
})

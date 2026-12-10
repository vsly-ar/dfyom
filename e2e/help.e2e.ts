// The Help window in the built app (DF229, HL1b; hidden like every window): F1 in a window opens
// the one Help window on the contents; a crosslink opens its article; Back and Forward; search by
// `$27`; a term link elsewhere (the same `help.open` a Term, tip link or More › sends) navigates
// the open window; See also, Linked from and Sources; nothing navigates away.
// With DFYOM_HELP_SHOTS=<dir>: hl1b-help-{index,article,search}-{light,dark}.png at 1280 × 800.
// With a development build (the dev-only #gallery, `electron-vite build --mode development`) a second
// test clicks a term link in a rich help tip and, with DFYOM_HELP_SHOTS, shoots hl1b-tip-{light,dark}.png.
// Docs: docs/conventions/ui.md#help-window-df229, docs/conventions/testing.md#end-to-end
import type { ElectronApplication, Page } from '@playwright/test'
import type { PreloadApi } from '../src/shared/preload-api'
import { SKIP } from '../src/shared/testing/capabilities'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_HELP_SHOTS']
const SIZE = { width: 1280, height: 800 }

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate(
    (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
    theme,
  )
}

/** Shoots `win` in light and dark (the theme set through `main`'s bridge). */
async function shoot(main: Page, win: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(main, theme)
    await expect(win.locator('html')).toHaveAttribute('data-theme', theme)
    await win.waitForTimeout(450)
    await win.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

async function helpWindow(app: ElectronApplication, open: () => Promise<void>): Promise<Page> {
  const opened = app.waitForEvent('window')
  await open()
  const help = await opened
  await help.waitForLoadState('domcontentloaded')
  await help.setViewportSize(SIZE)
  return help
}

test('help window: F1, crosslinks, back and forward, $N search, term links @shell', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect(page.getByRole('navigation', { name: 'Navigator' })).toBeVisible()

  // F1 without a focused field: the contents
  const help = await helpWindow(dfyom.app, () => page.keyboard.press('F1'))
  await expect(help).toHaveTitle(/Help/)
  const title = help.getByRole('heading', { level: 1 })
  await expect(title).toHaveText('Contents')
  const contents = help.getByRole('navigation', { name: 'Contents' })
  await expect(contents.getByRole('button', { name: 'Pull-off', exact: true })).toBeVisible()
  await shoot(page, help, 'hl1b-help-index')

  // the contents rail, then a crosslink in the body
  await contents.getByRole('button', { name: 'Pull-off', exact: true }).click()
  await expect(title).toHaveText('Pull-off')
  const article = help.getByRole('article')
  await article.getByRole('button', { name: 'homing', exact: true }).first().click()
  await expect(title).toHaveText('Homing')

  // back and forward: buttons and keys
  await help.getByRole('button', { name: 'Back' }).click()
  await expect(title).toHaveText('Pull-off')
  await help.getByRole('button', { name: 'Forward' }).click()
  await expect(title).toHaveText('Homing')
  await help.keyboard.press(process.platform === 'darwin' ? 'Meta+BracketLeft' : 'Alt+ArrowLeft')
  await expect(title).toHaveText('Pull-off')

  // search by $N: the setting first, the term about it listed too
  const search = help.getByRole('combobox', { name: 'Search help' })
  await search.fill('$27')
  const results = help.getByRole('listbox', { name: 'Search results' })
  await expect(results.getByRole('option').first()).toContainText(
    '$27 Homing switch pull-off distance',
  )
  await expect(results.getByRole('option', { name: /^Pull-off/ })).toBeVisible()
  await shoot(page, help, 'hl1b-help-search')
  await search.press('Enter')
  await expect(title).toHaveText('$27 Homing switch pull-off distance')
  await expect(help.getByRole('region', { name: 'See also' })).toBeVisible()
  await expect(help.getByRole('region', { name: 'Linked from' })).toBeVisible()
  const sources = help.getByRole('region', { name: 'Sources' })
  await expect(sources).toContainText('GPL-3.0-or-later')
  await expect(sources.getByRole('button', { name: 'Copy source address' })).toBeVisible()
  await shoot(page, help, 'hl1b-help-article')

  // a term link in another window (Term, a tip's link, More ›): the open window navigates
  await page.evaluate(() =>
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.help.open('homing#settings'),
  )
  await expect(title).toHaveText('Homing')
  expect(dfyom.app.windows()).toHaveLength(2)

  // nothing navigates away: the Help window stays on the app's page
  const url = help.url()
  await help.evaluate(() => {
    ;(globalThis as unknown as { location: { href: string } }).location.href = 'https://example.com'
  })
  await help.waitForTimeout(300)
  expect(help.url()).toBe(url)
  expect(dfyom.rendererErrors).toEqual([])
})

test('a term link in a rich help tip opens its article (dev gallery) @shell', async ({ dfyom }) => {
  test.setTimeout(60_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    ;(globalThis as unknown as { location: { hash: string } }).location.hash = '#gallery'
  })
  const row = page.getByText('Help tip · what, why, Typical, Unset, GRBL, More ›', { exact: false })
  const shown = await row
    .first()
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  test.skip(!shown, SKIP.devBuild)
  await page.setViewportSize(SIZE)
  await row.first().scrollIntoViewIfNeeded()
  // the gallery shows a light and a dark column: the tip of each column's field
  const fields = page.getByRole('textbox', { name: /Pull-off/ })
  const tip = page
    .getByRole('tooltip', { name: /^Homing backs off/ })
    .and(page.locator(':not([data-state="closed"])'))
  for (const [i, theme] of (['light', 'dark'] as const).entries()) {
    await fields.nth(i).focus()
    await expect(tip).toContainText('Typical')
    await expect(tip.getByRole('button', { name: 'Homing' })).toBeVisible()
    if (SHOTS !== undefined) {
      await page.waitForTimeout(450)
      await page.screenshot({ path: `${SHOTS}/hl1b-tip-${theme}.png` })
    }
  }
  const help = await helpWindow(dfyom.app, () =>
    tip.getByRole('button', { name: 'Homing' }).click(),
  )
  await expect(help.getByRole('heading', { level: 1 })).toHaveText('Homing')
})

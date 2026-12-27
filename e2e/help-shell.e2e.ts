// Help tips of the rest of the app (DF229 HL7, docs/plans/proposal-help-tips.md#hl7-the-rest): a
// Settings row explains itself behind its (i), with More › to the App settings article, and a name
// cut short with "…" shows in full in the shared tooltip on hover and on its row's keyboard focus
// (TruncatedText), never in a native title. Windows stay hidden (fixture).
// DF960: Help → About DFYOM names the version, selectable (docs/conventions/ui.md#about-dfyom-df960).
// With DFYOM_HL7_SHOTS=<dir>: hl7-settings-tip, hl7-truncated-name and df960-about, light and dark, 1280 × 800.
import type { Page } from '@playwright/test'
import { version } from '../package.json'
import { APP_NAME } from '../src/shared/identity'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { builtVersion, expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_HL7_SHOTS']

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

test('HL7: a Settings row explains itself behind its (i), with More › to its article @shell', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog).toBeVisible()
  // the dialog opens on its tabs, not on an (i) (its tip would open at once)
  await expect(dialog.getByRole('tab', { name: 'General' })).toBeFocused()
  await dialog.getByRole('tab', { name: 'Design' }).click()
  // no hint lines under the controls: the explanation is the (i)'s
  await expect(dialog.locator('p')).toHaveCount(1) // the dialog's own description
  await expect(dialog.getByText(/The point of a new pocket or profile/).first()).toBeHidden()
  const info = dialog.getByRole('button', { name: 'About Default anchor' })
  const openTip = async () => {
    await info.click()
    await expect(page.getByRole('tooltip')).toContainText('The point of a new pocket or profile')
  }
  await openTip()
  await expect(info).toHaveAttribute('data-help-article', 'app-settings#default-anchor')
  await shoot(page, 'hl7-settings-tip', async () => {
    if (!(await page.getByRole('tooltip').isVisible())) await openTip()
  })
  // More › opens the Help window on the article (hidden in tests); the dialog stays
  await page.getByRole('button', { name: /More/ }).click()
  await expect
    .poll(async () => dfyom.app.windows().length, { timeout: 15_000 })
    .toBeGreaterThanOrEqual(2)
  await expect(dialog).toBeVisible()
})

test('DF976: a tip opened right after a scroll stays open, by click and by keyboard @shell', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // low, so the Run tab scrolls
  await page.setViewportSize({ width: 1280, height: 420 })
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByRole('tab', { name: 'General' })).toBeFocused()
  await dialog.getByRole('tab', { name: 'Run' }).click()
  const scroller = dialog.locator('[data-dialog-scroll]')
  const info = dialog.getByRole('button', { name: 'About Homing confirmation' })
  /** Resolves once the scroller's next scroll event was dispatched and React drew its outcome. */
  const watchScroll = () =>
    scroller.evaluate((el) => {
      const w = globalThis as unknown as {
        scrolled: Promise<void>
        requestAnimationFrame(f: () => void): void
      }
      w.scrolled = new Promise((done) => {
        el.addEventListener(
          'scroll',
          () => w.requestAnimationFrame(() => w.requestAnimationFrame(() => done())),
          { once: true },
        )
      })
    })
  const scrolled = () =>
    page.evaluate(() => (globalThis as unknown as { scrolled: Promise<void> }).scrolled)

  // scroll and click in one task: the scroll's event comes after the tip opened
  await watchScroll()
  await info.evaluate((el) => {
    const box = el.closest('[data-dialog-scroll]')
    if (box === null) throw new Error('no scroller')
    box.scrollTop += 12
    ;(el as unknown as { click(): void }).click()
  })
  await scrolled()
  await expect(info).toHaveAttribute('data-open', 'true')

  // a scroll after it opened still closes it
  await scroller.evaluate((el) => {
    el.scrollTop += 12
  })
  await expect(info).not.toHaveAttribute('data-open')

  // Shift+Tab back onto the (i) above the visible part: the focus scrolls it into view
  await info.focus()
  await page.keyboard.press('Tab')
  await expect(info).not.toBeFocused()
  await watchScroll()
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await scrolled()
  await expect(info).not.toBeInViewport()
  await watchScroll()
  await page.keyboard.press('Shift+Tab')
  await scrolled()
  await expect(info).toBeFocused()
  await expect(info).toBeInViewport()
  await expect(info).toHaveAttribute('data-open', 'true')
})

test('HL7: a name cut short shows in full in the shared tooltip, on hover and keyboard focus @shell', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const long =
    'Lid pocket for the long hinge side with a finger notch, a cable slot and room for the magnets along the front edge'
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
  await bridgeCall(page, 'project.create', { name: 'lid', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    name: long,
    shape: { kind: 'rectangle', center: ['50', '40'], length: '60', width: '30' },
    depth: '4',
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const name = navigator.locator('[data-truncated-text]', { hasText: long })
  await expect(name).toBeVisible()
  // cut short (the navigator clamps a name to two lines), and no native title
  expect(
    await name.evaluate(
      (el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
    ),
  ).toBe(true)
  await expect(name).not.toHaveAttribute('title')
  const reveal = async () => {
    await page.mouse.move(640, 790)
    await name.hover()
    await expect(page.getByRole('tooltip')).toContainText(long)
  }
  await reveal()
  await shoot(page, 'hl7-truncated-name', reveal)
  // the keyboard: focus on the row reveals the name too
  await page.mouse.move(640, 790)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  const row = navigator.getByRole('button', { name: new RegExp(`^${long}`) })
  await row.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('tooltip')).toContainText(long)
})

test('DF960: Help → About DFYOM shows the version, selectable, and the licences @shell', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible()
  await dfyom.app.evaluate(({ Menu }, label) => {
    const help = Menu.getApplicationMenu()?.items.find((i) => i.role === 'help')
    help?.submenu?.items.find((i) => i.label === label)?.click()
  }, `About ${APP_NAME}`)
  const dialog = page.getByRole('dialog', { name: `About ${APP_NAME}` })
  await expect(dialog).toBeVisible()
  const value = dialog.locator('[data-about-version]')
  await expect(value).toHaveText(builtVersion(version))
  await value.click({ clickCount: 3 })
  // a triple click selects the line, ready to copy
  expect(
    await page.evaluate(() =>
      (globalThis as unknown as { getSelection(): object }).getSelection().toString().trim(),
    ),
  ).toMatch(builtVersion(version))
  await shoot(page, 'df960-about', () => expect(dialog).toBeVisible())
  const opened = dfyom.app.waitForEvent('window')
  await dialog.getByRole('button', { name: 'Open-source licences' }).click()
  await opened
  await expect(dialog).toBeVisible()
  expect(
    await dfyom.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => ({ title: w.getTitle(), shown: w.isVisible() })),
    ),
  ).toContainEqual({ title: 'Open-source licences', shown: false })
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()
})

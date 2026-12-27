// The side panels come back as wide as they were left (hardening DF1525): resized with the handles'
// keys, the app quit at once and started again, in a wider window, and in one that opens too narrow
// for the inspector and grows. Windows hidden, throwaway data folder.
// Doc: docs/conventions/ui.md#app-shell, docs/conventions/testing.md#app-playwright-for-electron
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, launchApp, test } from './app.fixture'

const MODES = ['Design', 'Plan', 'Run'] as const

/** The main window's content width, set in the main process as a user's resize sets it. */
async function setWidth(app: ElectronApplication, page: Page, width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, w) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(w, 850)
  }, width)
  await expect
    .poll(() => page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth))
    .toBe(width)
}

async function panelWidth(page: Page, id: 'navigator' | 'inspector'): Promise<number> {
  const box = await page.locator(`[data-panel][id="${id}"]`).boundingBox()
  return Math.round(box?.width ?? 0)
}

const widths = async (page: Page) => ({
  navigator: await panelWidth(page, 'navigator'),
  inspector: await panelWidth(page, 'inspector'),
})

/** Presses `key` `times` on a resize handle. */
async function nudge(page: Page, handle: string, key: string, times: number): Promise<void> {
  await page.getByRole('separator', { name: handle }).focus()
  for (let i = 0; i < times; i++) await page.keyboard.press(key)
}

async function expectWidths(
  page: Page,
  want: { navigator: number; inspector: number },
): Promise<void> {
  for (const id of ['navigator', 'inspector'] as const)
    await expect
      .poll(async () => Math.abs((await panelWidth(page, id)) - want[id]), {
        message: `${id} is ${want[id]} px wide`,
      })
      .toBeLessThanOrEqual(2)
}

test('the side panels keep their widths over a restart, whatever the window width @shell', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await setWidth(dfyom.app, page, 1440)
  const start = await widths(page)
  await nudge(page, 'Resize navigator', 'ArrowRight', 1)
  await nudge(page, 'Resize inspector', 'ArrowLeft', 1)
  const left = await widths(page)
  expect(left.navigator).toBeGreaterThan(start.navigator + 20)
  expect(left.inspector).toBeGreaterThan(start.inspector + 20)
  for (const mode of MODES) {
    await page.getByRole('radio', { name: mode, exact: true }).click()
    await expectWidths(page, left)
  }
  // a wider window, then quit at once: nothing waits to be written
  await setWidth(dfyom.app, page, 1760)
  await expectWidths(page, left)
  await dfyom.app.close()

  const again = await launchApp(dfyom.dataDir)
  try {
    const p = await again.app.firstWindow()
    await p.waitForLoadState('domcontentloaded')
    await expectWidths(p, left)
    // too narrow for the inspector, then wide again: it comes back as it was
    await setWidth(again.app, p, 1100)
    await setWidth(again.app, p, 1500)
    await expectWidths(p, left)
    // saved while narrow, started, grown
    await setWidth(again.app, p, 1100)
  } finally {
    await again.app.close()
  }

  const third = await launchApp(dfyom.dataDir)
  try {
    const p = await third.app.firstWindow()
    await p.waitForLoadState('domcontentloaded')
    await setWidth(third.app, p, 1440)
    await expectWidths(p, left)
    expect(third.rendererErrors).toEqual([])
  } finally {
    await third.app.close()
  }
})

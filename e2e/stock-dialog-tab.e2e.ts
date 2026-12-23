// DF235 (user report, 0.5.162): Tab in the Stock dialog reaches every field. Tab from Length (X)
// lands on Width (Y), a value typed there is the part's width; Shift+Tab walks back. jsdom only
// emulates the browser's blur → microtask → focus order (src/renderer/src/test/tab-order.ts);
// this runs it in Chromium. Doc: docs/conventions/ui.md#keyboard-and-focus
import { expect, test } from './app.fixture'

test('Stock dialog: Tab from the first field reaches Width; the typed width is applied @design', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const project = page.getByRole('dialog', { name: 'New project' })
  await project.getByRole('textbox', { name: 'Project name' }).fill('Tabs')
  await project.getByRole('button', { name: 'Create project' }).click()
  const stock = page.getByRole('dialog', { name: 'Stock' })
  const partName = stock.getByRole('textbox', { name: 'Part name' })
  const length = stock.getByRole('combobox', { name: 'Length (X)', exact: true })
  const width = stock.getByRole('combobox', { name: 'Width (Y)', exact: true })
  const thickness = stock.getByRole('combobox', { name: 'Thickness (Z)' })
  await partName.focus()
  // the empty library's From library is disabled: Part name → Length → Width
  await page.keyboard.press('Tab')
  await expect(length).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(width).toBeFocused()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('45')
  await page.keyboard.press('Tab')
  await expect(thickness).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(width).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(length).toBeFocused()
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
  await expect(stock.getByRole('combobox', { name: 'Flatness' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(stock.getByRole('textbox', { name: 'Material name' })).toBeFocused()
  await stock.getByRole('button', { name: 'Create part' }).click()
  await expect(stock).toBeHidden()
  await expect(navigator.getByText(/^Stock: 100 × 45 × 20/)).toBeVisible()
})

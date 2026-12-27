// DF1192 in the built app, hidden like every window: a formula copied from one field and pasted
// into another. A click selects the value, so the paste replaces it; the unit at a pasted formula's
// end is never taken for a variable's name; and every text field has a right-click menu (Cut, Copy,
// Paste, Select all), in a dialog too. The system clipboard is a stub in the page: the test must
// not read or change the user's own. With DFYOM_UX_SHOTS=<dir> it writes review captures.
// Doc: docs/conventions/ui.md#field-menu
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, wholeStockPart } from './app.fixture'

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const shots = process.env['DFYOM_UX_SHOTS']
const shot = async (page: Page, name: string) => {
  if (shots === undefined) return
  await page.waitForTimeout(350)
  await page.screenshot({ path: `${shots}/${name}.png` })
}

test('a formula copied from one field and pasted into another (DF1192) @design', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.evaluate(() => {
    let text = ''
    Object.defineProperty((globalThis as unknown as { navigator: object }).navigator, 'clipboard', {
      value: {
        readText: () => Promise.resolve(text),
        writeText: (t: string) => ((text = t), Promise.resolve()),
      },
    })
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const menu = page.getByRole('menu', { name: 'Edit text' })
  const choose = async (field: Locator, item: string) => {
    await field.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await menu.getByRole('menuitem', { name: item }).click()
    await expect(menu).toBeHidden()
  }

  // ── the menu in a dialog ─────────────────────────────────────────────────────────────────
  await call(page, 'project.create', { name: 'Fields', unitSystem: 'mm' })
  const stock = page.getByRole('dialog', { name: 'Stock' })
  const width = stock.getByRole('combobox', { name: 'Width (Y)', exact: true })
  await stock.getByRole('combobox', { name: 'Length (X)', exact: true }).fill('100 + 20 mm')
  await stock.getByRole('combobox', { name: 'Length (X)', exact: true }).click({ button: 'right' })
  await expect(menu).toBeVisible()
  await shot(page, 'df1192-menu-dialog')
  await menu.getByRole('menuitem', { name: 'Select all' }).click()
  await choose(stock.getByRole('combobox', { name: 'Length (X)', exact: true }), 'Copy')
  // the next field lies under this one's adjust panel until the focus moves
  await width.focus()
  await page.keyboard.press('ControlOrMeta+a')
  await choose(width, 'Paste')
  await expect(width).toHaveValue('100 + 20 mm')
  await width.fill('100')
  await stock.getByRole('combobox', { name: 'Length (X)', exact: true }).fill('120')
  await wholeStockPart(stock)
  await stock.getByRole('button', { name: 'Create part' }).click()
  await expect(stock).toBeHidden()

  const partId = (await call<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!.id
  // a name that starts as the unit does: it was put in place of the pasted "mm"
  await call(page, 'project.variable.set', { name: 'mmx', value: '40 mm' })
  await call(page, 'design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '50'],
      length: '20 + 3.11 mm',
      width: '15',
      cornerRadius: '4',
    },
    depth: '8',
  })
  const source = async (key: 'depth' | 'width') => {
    const { operations } = await call<{
      operations: { depth: { source: string }; shape: { width: { source: string } } }[]
    }>(page, 'design.operation.list', { partId })
    const op = operations[0]!
    return key === 'depth' ? op.depth.source : op.shape.width.source
  }
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: /^Pocket 1/ }).click()
  const field = (name: string) => inspector.getByRole('combobox', { name: new RegExp(`^${name}`) })

  // ── a click, then a paste: the value is replaced, not extended ("810 + 3.11 mm") ─────────
  await field('Depth').click()
  await page.keyboard.insertText('10 + 3.11 mm')
  await page.keyboard.press('Enter')
  await expect.poll(() => source('depth')).toBe('10 + 3.11 mm')

  // ── the menu: Copy here, Paste there, then Enter ─────────────────────────────────────────
  await field('Length').click({ button: 'right' })
  await expect(menu).toBeVisible()
  await shot(page, 'df1192-menu')
  await menu.getByRole('menuitem', { name: 'Copy' }).click()
  await expect(menu).toBeHidden()
  // the adjust panel lies over the next field and may open only after an Escape: move the focus
  await field('Width').focus()
  await page.keyboard.press('ControlOrMeta+a')
  await choose(field('Width'), 'Paste')
  await expect(field('Width')).toHaveValue('20 + 3.11 mm')
  await expect(field('Width')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => source('width')).toBe('20 + 3.11 mm')
  await shot(page, 'df1192-pasted')
})

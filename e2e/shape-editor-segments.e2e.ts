// DF320 in the built app (windows hidden, app.fixture.ts): a new path in the Shape Editor starts
// with its Start row and no segments; Add segment appends a line, then another, one becomes an
// arc (radius, CW, Large arc); a dragged point's readout and fields follow the pointer even where
// the shape cannot take it (DF321); a row is dragged above another and one is removed; the start's
// fillet is revealed on demand; the inspector panel is resized by its handle and a double-click
// resets it. With DFYOM_SEG_SHOTS=<dir> the window is captured light and dark at each step
// (`seg-{empty,arc,narrow,wide}-{light,dark}.png`).
// Docs: docs/conventions/ui.md#shape-editor, docs/modes/design-v0.3.md#shape-definition
import type { Locator, Page } from '@playwright/test'
import { expect, openPartSetup, shapeEditorWindow, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SEG_SHOTS']

/** With DFYOM_SEG_SHOTS: the window in both themes, the theme put back after. */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((v) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document.documentElement.setAttribute('data-theme', v)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/seg-${name}-${theme}.png` })
  }
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

test('shape editor: an empty path built segment by segment; rows reorder; the inspector resizes (DF320) @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Shapes')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', '100')
  await setField(setup, 'Width (Y)', '60')
  await setField(setup, 'Thickness (Z)', '20')
  await page
    .getByRole('dialog', { name: 'Stock' })
    .getByRole('button', { name: 'Create part' })
    .click()
  const shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: 'Add shape' }).click()
  await page.getByRole('menuitem', { name: 'Path' }).click()
  const { page: win, inspector, list } = await shapeEditorWindow(dfyom.app)
  await win.setViewportSize({ width: 1180, height: 760 })
  await expect(inspector.getByRole('heading', { name: 'Shape 1' })).toBeVisible()

  // ── empty: the Start row only, no segment rows; nothing is wrong ─────────────────────────
  const start = inspector.getByRole('group', { name: 'Start point' })
  await expect(start).toBeVisible()
  await expect(input(start, 'Start X')).toHaveValue('0')
  // DF514: no Closed switch before there is a segment to close
  await expect(start.getByRole('switch', { name: 'Closed' })).toHaveCount(0)
  const rows = inspector.getByRole('list', { name: 'Segments of Path 1' }).getByRole('listitem')
  await expect(rows).toHaveCount(0)
  await expect(inspector.getByText('Does not resolve', { exact: true })).toHaveCount(0)
  await expect(list.getByRole('button', { name: /^Shape 1/ })).toContainText('Empty path')
  await shots(win, 'empty')

  // ── Add segment three times: a closed loop of lines ──────────────────────────────────────
  // DF474: Add segment is a menu of the segment types
  const add = async () => {
    await inspector.getByRole('button', { name: 'Add segment' }).click()
    await win.getByRole('menuitem', { name: /^Line/ }).click()
  }
  await add()
  await expect(rows).toHaveCount(1)
  await expect(start.getByRole('switch', { name: 'Closed' })).toBeChecked()
  await add()
  await add()
  await expect(rows).toHaveCount(3)
  await setField(inspector, 'Segment 1 End X', '40')
  await setField(inspector, 'Segment 2 End X', '40')
  await setField(inspector, 'Segment 2 End Y', '20')
  await setField(inspector, 'Segment 3 End Y', '20')
  await expect(inspector.getByText('8.00 cm²')).toBeVisible()

  // ── segment 2 becomes an arc: only an arc has radius, direction and Large arc ────────────
  await expect(input(inspector, 'Segment 2 Radius')).toHaveCount(0)
  await inspector.getByRole('combobox', { name: 'Segment 2 Type' }).click()
  await win.getByRole('option', { name: 'Arc', exact: true }).click()
  await expect(input(inspector, 'Segment 2 Radius')).toBeVisible()
  await setField(inspector, 'Segment 2 Radius', '10')
  await expect(inspector.getByRole('checkbox', { name: 'Segment 2 Large arc' })).not.toBeChecked()
  await expect(inspector.getByRole('radiogroup', { name: 'Segment 2 Direction' })).toBeVisible()
  await expect(input(inspector, 'Segment 1 Radius')).toHaveCount(0)
  await expect(inspector.getByText('Does not resolve', { exact: true })).toHaveCount(0)
  await shots(win, 'arc')

  // ── DF321: a dragged point reads out where it is, even where the shape cannot take it ───
  const { editor } = await shapeEditorWindow(dfyom.app)
  await rows
    .nth(0)
    .getByRole('button', { name: /^Segment 1:/ })
    .click()
  const point = editor.locator('[data-handle="seg.0.to"]')
  const p = (await point.boundingBox())!
  const [px, py] = [p.x + p.width / 2, p.y + p.height / 2]
  await win.mouse.move(px, py)
  await win.mouse.down()
  // far up and left: the line then crosses the closing line (no valid shape there)
  await win.mouse.move(px - 160, py - 260, { steps: 10 })
  const chip = editor.getByTestId('shape-value-chip')
  await expect(chip).toBeVisible()
  const text = (await chip.textContent()) ?? ''
  const [, cx, cy] = /X (-?[\d.]+)\s+Y (-?[\d.]+)/.exec(text) ?? []
  expect(Number(cx)).toBeLessThan(40)
  expect(Number(cy)).toBeGreaterThan(20)
  // the fields follow the drag live, with the same numbers
  await expect
    .poll(async () => Number(await input(inspector, 'Segment 1 End X').inputValue()))
    .toBeCloseTo(Number(cx), 1)
  await expect
    .poll(async () => Number(await input(inspector, 'Segment 1 End Y').inputValue()))
    .toBeCloseTo(Number(cy), 1)
  await expect(chip).toHaveAttribute('data-invalid', '')
  await win.keyboard.press('Escape')
  await win.mouse.up()
  await expect(input(inspector, 'Segment 1 End X')).toHaveValue('40')

  // ── an open path: drag row 3 above row 1, then remove it ─────────────────────────────────
  await inspector.getByRole('switch', { name: 'Closed' }).click()
  await expect(inspector.getByRole('switch', { name: 'Closed' })).not.toBeChecked()
  const grip = rows.nth(2).locator('[data-reorder-grip]')
  const g = (await grip.boundingBox())!
  const top = (await rows.nth(0).boundingBox())!
  await win.mouse.move(g.x + g.width / 2, g.y + g.height / 2)
  await win.mouse.down()
  await win.mouse.move(g.x + g.width / 2, top.y + 4, { steps: 8 })
  await win.mouse.up()
  await expect(input(inspector, 'Segment 1 End X')).toHaveValue('0')
  await expect(input(inspector, 'Segment 1 End Y')).toHaveValue('20')
  await inspector.getByRole('button', { name: 'Remove segment 1' }).click()
  await expect(rows).toHaveCount(2)
  await expect(input(inspector, 'Segment 1 End X')).toHaveValue('40')
  await inspector.getByRole('switch', { name: 'Closed' }).click()
  await expect(inspector.getByRole('switch', { name: 'Closed' })).toBeChecked()

  // ── the fillet at the start opens in a popover by its button (DF475) ──────────────────────
  await expect(input(start, 'Fillet at start')).toHaveCount(0)
  await start.getByRole('button', { name: 'Fillet at start' }).click()
  const pop = win.getByRole('dialog', { name: 'Fillet of Start point' })
  await setField(pop, 'Fillet at start', '2')
  await expect(input(pop, 'Fillet at start')).toHaveValue(/^2/)
  await win.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
  await expect(inspector.getByText('Does not resolve', { exact: true })).toHaveCount(0)

  // ── the inspector resizes by its handle; a double-click resets it ────────────────────────
  const handle = win.getByRole('separator', { name: 'Resize inspector' })
  const aside = win.getByRole('complementary', { name: 'Inspector' })
  const before = (await aside.boundingBox())!.width
  await shots(win, 'narrow')
  const h = (await handle.boundingBox())!
  await win.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await win.mouse.down()
  await win.mouse.move(h.x - 180, h.y + h.height / 2, { steps: 8 })
  await win.mouse.up()
  await expect.poll(async () => (await aside.boundingBox())!.width).toBeGreaterThan(before + 150)
  // wide: type, X and Y share the row's first line
  const row = rows.nth(0)
  const type = (await row.getByRole('combobox', { name: 'Segment 1 Type' }).boundingBox())!
  const x = (await input(row, 'Segment 1 End X').boundingBox())!
  expect(Math.abs(type.y + type.height / 2 - (x.y + x.height / 2))).toBeLessThan(6)
  await shots(win, 'wide')
  // a hairline with a wider hit area: double-click its middle
  const h2 = (await handle.boundingBox())!
  await win.mouse.dblclick(h2.x + h2.width / 2, h2.y + h2.height / 2)
  await expect
    .poll(async () => Math.abs((await aside.boundingBox())!.width - before))
    .toBeLessThan(4)
})

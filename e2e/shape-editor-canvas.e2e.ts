// Shape Editor canvas gestures in the built app (hardening DF460–DF469, UX report 2026-12-10;
// windows hidden, app.fixture.ts): hovering a point reads its coordinates; a click on a point
// selects the segment ending there; the arc's radius handle dragged across the chord turns the arc
// (CW) and the selected arc shows its centre; dragging a point keeps the sweep of its arc (never
// invalid); the Dimensions toggle shows the overall width and height; Delete in the view removes
// the selected segment (one undo step); a click on another item's outline selects it, on empty
// space clears the segment, and Delete then removes the selected item. With DFYOM_SE_SHOTS=<dir>
// the window is captured as `after-{hover-readout,arc-flip,dimensions}.png`.
// Docs: docs/conventions/ui.md#shape-editor, docs/modes/shape-curves.md#3-flexible-arc-editing
import type { Locator, Page } from '@playwright/test'
import { expect, openPartSetup, shapeEditorWindow, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SE_SHOTS']

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/after-${name}.png` })
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

/** The centre of a locator's box (px). */
async function centre(l: Locator): Promise<[number, number]> {
  const b = (await l.boundingBox())!
  return [b.x + b.width / 2, b.y + b.height / 2]
}

test('shape editor canvas: hover readout, point selects its segment, arc flip and sweep, dimensions, selection and Delete (DF460–DF469) @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Canvas')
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
  const { page: win, inspector, editor } = await shapeEditorWindow(dfyom.app)
  await win.setViewportSize({ width: 1180, height: 760 })
  await expect(inspector.getByRole('heading', { name: 'Shape 1' })).toBeVisible()

  // a 40 × 20 loop whose right side is a half circle (R 10, bulging right)
  // DF474: Add segment is a menu of the segment types
  const add = async (): Promise<void> => {
    await inspector.getByRole('button', { name: 'Add segment' }).click()
    await win
      .getByRole('menu', { name: 'Add segment' })
      .getByRole('menuitem', { name: /^Line/ })
      .click()
  }
  const rows = inspector.getByRole('list', { name: 'Segments of Path 1' }).getByRole('listitem')
  await add()
  await expect(rows).toHaveCount(1)
  await add()
  await add()
  await expect(rows).toHaveCount(3)
  await setField(inspector, 'Segment 1 End X', '40')
  await setField(inspector, 'Segment 2 End X', '40')
  await setField(inspector, 'Segment 2 End Y', '20')
  await setField(inspector, 'Segment 3 End Y', '20')
  await inspector.getByRole('combobox', { name: 'Segment 2 Type' }).click()
  await win.getByRole('option', { name: 'Arc', exact: true }).click()
  await setField(inspector, 'Segment 2 Radius', '10')
  await expect(input(inspector, 'Segment 2 Radius')).toHaveValue('10')

  // ── DF466: hovering a point reads its coordinates beside it ──────────────────────────────
  const chip = editor.getByTestId('shape-value-chip')
  const end1 = editor.locator('[data-handle="seg.0.to"]')
  const [ex, ey] = await centre(end1)
  await win.mouse.move(ex, ey)
  await expect(chip).toBeVisible()
  await expect(chip).toHaveText(/X 40\.00\s+Y 0\.00\s+R 10\.00 mm/)
  await shot(win, 'hover-readout')
  // the chip stays inside the view
  const view = (await editor.boundingBox())!
  const c = (await chip.boundingBox())!
  expect(c.x + c.width).toBeLessThanOrEqual(view.x + view.width)

  // ── DF467: a click on a point selects the segment ending there ───────────────────────────
  await win.mouse.click(...(await centre(editor.locator('[data-handle="seg.2.to"]'))))
  await expect(rows.nth(2)).toHaveAttribute('data-selected', '')

  // ── DF460, DF464: the radius handle across the chord turns the arc; its centre shows ─────
  const radius = editor.locator('[data-handle="seg.1.radius"]')
  const [rx, ry] = await centre(radius)
  const pxPerMm = (rx - ex) / 10 // the handle sits 10 mm right of the chord
  await win.mouse.move(rx, ry)
  await win.mouse.down()
  // 5 mm left of the chord: sagitta 5 on the other side, R = (25 + 100) / 10 = 12.5
  await win.mouse.move(ex - 5 * pxPerMm, ry, { steps: 12 })
  await win.mouse.up()
  await expect(rows.nth(1)).toHaveAttribute('data-selected', '')
  const direction = inspector.getByRole('radiogroup', { name: 'Segment 2 Direction' })
  await expect(direction.getByRole('radio', { name: 'CW', exact: true })).toBeChecked()
  await expect
    .poll(async () => Number(await input(inspector, 'Segment 2 Radius').inputValue()))
    .toBeCloseTo(12.5, 0)
  await expect(editor.getByTestId('shape-arc-centre')).toBeVisible()
  await expect(editor.getByText('Invalid · last valid outline shown')).toHaveCount(0)
  await shot(win, 'arc-flip')

  // ── DF461: dragging the arc's start keeps its sweep: the radius grows, never invalid ─────
  const r0 = Number(await input(inspector, 'Segment 2 Radius').inputValue())
  const [sx, sy] = await centre(end1)
  await win.mouse.move(sx, sy)
  await win.mouse.down()
  await win.mouse.move(sx + 8 * pxPerMm, sy, { steps: 12 })
  await expect(chip).not.toHaveAttribute('data-invalid', '')
  await win.mouse.up()
  await expect(rows.nth(0)).toHaveAttribute('data-selected', '')
  await expect
    .poll(async () => Number(await input(inspector, 'Segment 2 Radius').inputValue()))
    .toBeGreaterThan(r0)
  await expect(editor.getByText('Invalid · last valid outline shown')).toHaveCount(0)

  // ── DF469: the dimensions overlay ────────────────────────────────────────────────────────
  const toggle = editor.getByRole('button', { name: 'Dimensions' })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  const endX = Number(await input(inspector, 'Segment 1 End X').inputValue())
  await expect(editor.getByTestId('shape-dimension-x')).toHaveText(`${endX.toFixed(2)} mm`)
  await expect(editor.getByTestId('shape-dimension-y')).toHaveText('20.00 mm')
  await shot(win, 'dimensions')
  await toggle.click()
  await expect(editor.getByTestId('shape-dimension-x')).toHaveCount(0)

  // ── DF468: Delete in the view removes the selected segment, one undo step ────────────────
  // segment 3 (the top line): the path then closes straight from the arc's end to the start
  await win.mouse.click(...(await centre(editor.locator('[data-handle="seg.2.to"]'))))
  await expect(rows.nth(2)).toHaveAttribute('data-selected', '')
  await win.keyboard.press('Delete')
  await expect(rows).toHaveCount(2)
  await win.keyboard.press('ControlOrMeta+z')
  await expect(rows).toHaveCount(3)

  // ── DF468: a click on another item's outline selects it; empty space clears the segment ──
  await inspector.getByRole('button', { name: 'Add item' }).click()
  await win.getByRole('menuitem', { name: 'Circle' }).click()
  const items = inspector.getByRole('list', { name: 'Items in order' }).getByRole('listitem')
  await expect(items).toHaveCount(2)
  await expect(items.nth(1)).toHaveAttribute('data-selected', '')
  const svg = (await editor.getByTestId('shape-view').boundingBox())!
  /** A screen point on an item's outline: along its first element, from its path data. */
  const onOutline = async (n: number, along: number): Promise<[number, number]> => {
    const d = (await editor.locator(`[data-item="${n}"]`).getAttribute('d'))!
    const [x0, y0, x1, y1] = (d.match(/-?[\d.]+/g) ?? []).slice(0, 4).map(Number) as [
      number,
      number,
      number,
      number,
    ]
    return d[d.search(/[LA]/)] === 'L'
      ? [svg.x + x0 + (x1 - x0) * along, svg.y + y0 + (y1 - y0) * along]
      : [svg.x + x0, svg.y + y0]
  }
  // along the path's first line (its bottom edge), clear of the circle at the start
  await win.mouse.click(...(await onOutline(0, 0.6)))
  await expect(items.nth(0)).toHaveAttribute('data-selected', '')
  await win.mouse.click(...(await centre(editor.locator('[data-handle="seg.0.to"]'))))
  await expect(rows.nth(0)).toHaveAttribute('data-selected', '')
  await win.mouse.click(view.x + view.width / 2, view.y + 40)
  await expect(inspector.locator('li[data-selected][data-kind]')).toHaveCount(0)
  // the circle by a point of its outline, then Delete removes the item
  await win.mouse.click(...(await onOutline(1, 0)))
  await expect(items.nth(1)).toHaveAttribute('data-selected', '')
  await win.keyboard.press('Delete')
  await expect(items).toHaveCount(1)
})

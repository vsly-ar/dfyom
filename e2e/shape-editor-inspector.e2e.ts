// The Shape Editor's segment rows in the built app (windows hidden, app.fixture.ts), hardening
// DF470–DF477, DF484: "Add segment" is a menu of the segment types (Line, Arc, Tangent arc); a segment
// cell has its unit and the adjust panel, its error runs under the whole row; a row is entered by
// size (a line's length and angle, an arc's sweep); a row's fillet opens in a popover with its
// steps inline; a new item lands beside the path. With DFYOM_SE_SHOTS=<dir> the window is
// captured at each step (`after-inspector-*.png`).
// Docs: docs/conventions/ui.md#shape-editor
import type { Locator, Page } from '@playwright/test'
import { expect, openPartSetup, shapeEditorWindow, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SE_SHOTS']
/** DF484: the editable canvas fillet captured to this file (a .png path). */
const CANVAS_SHOT = process.env['DFYOM_SE_CANVAS_SHOT']

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/after-inspector-${name}.png` })
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

test('shape editor: add segment menu, cells with adjust panel, size entry, fillet popover (DF470–DF477) @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Inspector')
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
  const { page: win, inspector } = await shapeEditorWindow(dfyom.app)
  await win.setViewportSize({ width: 1280, height: 800 })
  await expect(inspector.getByRole('heading', { name: 'Shape 1' })).toBeVisible()
  const rows = inspector.getByRole('list', { name: 'Segments of Path 1' }).getByRole('listitem')

  // ── DF474: Add segment ▾ Line, Arc, Tangent arc (not first), Curve (DF478) ───────────────
  await inspector.getByRole('button', { name: 'Add segment' }).click()
  const menu = win.getByRole('menu', { name: 'Add segment' })
  await expect(menu.getByRole('menuitem')).toHaveText([/^Line/, /^Arc/, /^Tangent arc/, /^Curve/])
  await expect(menu.getByRole('menuitem', { name: /^Tangent arc/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await shot(win, 'add-menu')
  await menu.getByRole('menuitem', { name: /^Line/ }).click()
  await expect(rows).toHaveCount(1)
  for (const kind of [/^Line/, /^Tangent arc/]) {
    await inspector.getByRole('button', { name: 'Add segment' }).click()
    await win.getByRole('menuitem', { name: kind }).click()
  }
  await expect(rows).toHaveCount(3)
  await expect(inspector.getByRole('combobox', { name: 'Segment 3 Type' })).toHaveText(
    /Tangent arc/,
  )

  // ── DF470: a cell has its unit and the adjust panel; DF471: its error spans the row ───────
  await inspector.getByRole('combobox', { name: 'Segment 2 Type' }).click()
  await win.getByRole('option', { name: 'Arc', exact: true }).click()
  const r = input(inspector, 'Segment 2 Radius')
  await r.click()
  await expect(win.getByRole('dialog', { name: 'Adjust Segment 2 Radius' })).toBeVisible()
  await shot(win, 'adjust-panel')
  await r.fill('1')
  await r.press('Enter')
  const message = inspector.getByText('Must be at least half the chord')
  await expect(message).toBeVisible()
  await shot(win, 'error-strip')
  // across the row, not a word per line (DF471: it took 7 lines under the R box)
  const box = (await message.boundingBox())!
  expect(box.height).toBeLessThan(24)
  await r.press('Escape')
  await r.press('Escape')
  await expect(message).toHaveCount(0)

  // ── DF472: segment 1 by size: length and angle; later points keep their coordinates ───────
  await inspector.getByRole('button', { name: 'Segment 1 by size' }).click()
  await setField(inspector, 'Segment 1 Length', '12')
  await expect(input(inspector, 'Segment 1 Length')).toHaveValue('12')
  await expect(input(inspector, 'Segment 2 End X')).toHaveValue('10')
  await inspector.getByRole('button', { name: 'Segment 2 by size' }).click()
  await expect(input(inspector, 'Segment 2 Sweep')).toBeVisible()
  await shot(win, 'size-mode')

  // ── DF475: the fillet popover with its steps inline ──────────────────────────────────────
  await inspector.getByRole('button', { name: 'Fillet at the end of Segment 1' }).click()
  const pop = win.getByRole('dialog', { name: 'Fillet of Segment 1' })
  await expect(pop).toBeVisible()
  await pop.getByRole('switch', { name: 'Segment 1 Fillet' }).click()
  await expect(input(pop, 'Segment 1 Fillet')).toHaveValue(/^1\.6/)
  await expect(
    pop.getByRole('group', { name: 'Adjust Segment 1 Fillet', exact: true }),
  ).toBeVisible()
  await shot(win, 'fillet-popover')
  await win.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
  await expect(
    inspector.getByRole('button', { name: 'Fillet at the end of Segment 1' }),
  ).toHaveAttribute('aria-pressed', 'true')
  // DF476: the selected segment's fillet beside its corner in the view
  await expect(win.getByTestId('shape-pin')).toHaveText(/^R 1\.6/)
  await shot(win, 'fillet-pin')

  // ── DF484: the note edits in place; the handle on the fillet arc drags its radius ─────────
  const view = win.getByRole('region', { name: 'Shape Editor' })
  const corner = (await view.locator('[data-handle="seg.0.to"]').boundingBox())!
  const filletHandle = view.locator('[data-handle="fillet.1"]')
  const mid = (await filletHandle.boundingBox())!
  const c = [corner.x + corner.width / 2, corner.y + corner.height / 2] as const
  const m = [mid.x + mid.width / 2, mid.y + mid.height / 2] as const
  await win.mouse.move(m[0], m[1])
  await win.mouse.down()
  for (const k of [1.5, 2, 2.5])
    await win.mouse.move(c[0] + (m[0] - c[0]) * k, c[1] + (m[1] - c[1]) * k, {
      steps: 4,
    })
  await expect(win.getByTestId('shape-value-chip')).toHaveText(/^R /)
  await win.mouse.up()
  await expect(win.getByTestId('shape-pin')).not.toHaveText(/^R 1\.60/)
  await win.getByTestId('shape-pin').click()
  const note = input(win.getByTestId('shape-pin-edit'), 'Segment 1 Fillet')
  await expect(note).toBeFocused()
  await note.fill('2.4')
  await note.press('Enter')
  await expect(win.getByTestId('shape-pin')).toHaveText(/^R 2\.40/)
  await win.getByTestId('shape-pin').click()
  await expect(note).toBeFocused()
  await filletHandle.hover()
  if (CANVAS_SHOT !== undefined) {
    await win.waitForTimeout(300)
    await win.screenshot({ path: CANVAS_SHOT })
  }
  await note.press('Escape')
  await expect(win.getByTestId('shape-pin-edit')).toHaveCount(0)

  // ── DF477: a new item beside the path ────────────────────────────────────────────────────
  await inspector.getByRole('button', { name: 'Add item' }).click()
  await win.getByRole('menuitem', { name: 'Circle' }).click()
  const x = input(inspector, 'Centre X')
  await expect(x).toBeVisible()
  expect(Number(await x.inputValue())).toBeGreaterThan(30)
  await shot(win, 'new-item')
})

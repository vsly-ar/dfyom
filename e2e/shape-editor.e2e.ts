// v0.3 Shape Editor in the built app (task U1), through roles and labels: a shape added from the
// Shapes dialog (D45) opens the project's Shape Editor window (DF94) with its flat view and
// inspector, and choosing a row again focuses the same window; a dimension edited by dragging its
// handle (one undo step) and by its field (one undo step); undo restores each, from either window
// (one history); the window closes with its project. Windows stay
// hidden (app.fixture.ts). A path's segment table opens a row's actions by right-click and
// Shift+F10 (DF70), and so does a Shapes dialog row; with DFYOM_RENDERS=1 the light and dark
// renders `df70-{segment,shape}-menu-*.png`. "Offset…" on a shape row (U3) makes a new shape
// whose offset item shows in the Shape Editor list and which a pocket then uses, scaled; with
// DFYOM_RENDERS=1 the dark renders `u3-{offset-dialog,offset-item,pocket-scale}-dark.png` go to
// DFYOM_RENDERS_DIR. DF94 follow-up: an import made in the project window reopens its report in the
// Shape Editor window, and the project window's 3D view tints the operations using the edited
// shape (its summary names them) until that window closes; with DFYOM_DF94_SHOTS=<dir> the light
// captures `df94-{before,after}-light.png` of the project window (1280 × 800).
// Docs: docs/modes/design-v0.3.md#shape-definition, docs/conventions/ui.md#shape-editor,
// docs/conventions/ui.md#shape-editor-window-df94
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, openPartSetup, shapeEditorWindow, shapeEditorWindows, test } from './app.fixture'

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const rendersDir =
  process.env['DFYOM_RENDERS_DIR'] ?? resolve(__dirname, '../design/features/renders')

/** With DFYOM_RENDERS=1: a dark render of the page as it is (U3). */
async function renderDark(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
  await page.evaluate(() =>
    (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document.documentElement.setAttribute('data-theme', 'dark'),
  )
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${rendersDir}/u3-${name}-dark.png` })
}

/**
 * With DFYOM_RENDERS=1: light and dark renders without touching the page (an open menu stays
 * open); the theme attribute is set directly and put back after.
 */
async function renderOpen(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const setTheme = (t: string | null) =>
    page.evaluate((v) => {
      const root = (
        globalThis as unknown as {
          document: {
            documentElement: {
              getAttribute(n: string): string | null
              setAttribute(n: string, v: string): void
              removeAttribute(n: string): void
            }
          }
        }
      ).document.documentElement
      const before = root.getAttribute('data-theme')
      if (v === null) root.removeAttribute('data-theme')
      else root.setAttribute('data-theme', v)
      return before
    }, t)
  const before = await setTheme('light')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${rendersDir}/df70-${name}-${theme}.png` })
  }
  await setTheme(before)
}

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

/** A new project with a 100 × 60 × 20 part; the navigator and the inspector. */
async function newPart(page: Page): Promise<{ navigator: Locator; inspector: Locator }> {
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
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
  return { navigator, inspector }
}

test('shape editor: add a shape, drag a handle, edit a field, undo @design', async ({ dfyom }) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  const { inspector } = await newPart(page)

  // ── add a rectangle from the Shapes dialog (D45): the Shape Editor window opens on it ────
  let shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: 'Add shape' }).click()
  await page.getByRole('menuitem', { name: 'Rectangle' }).click()
  await expect(shapes).toBeHidden()
  const { page: win, inspector: shapeInspector, editor, list } = await shapeEditorWindow(dfyom.app)
  await expect(win).toHaveTitle('Shapes · Shapes')
  await expect(shapeInspector.getByRole('heading', { name: 'Shape 1' })).toBeVisible()
  await expect(list.getByRole('button', { name: /^Shape 1/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  // the project window keeps its 3D view and its own inspector
  await expect(page.getByRole('region', { name: 'Shape Editor' })).toHaveCount(0)
  await expect(inspector.getByRole('heading', { name: 'Shape 1' })).toHaveCount(0)
  // choosing the row again closes the dialog and focuses the same window
  shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: /^Shape 1/ }).click()
  await expect(shapes).toBeHidden()
  expect(await shapeEditorWindows(dfyom.app)).toHaveLength(1)
  await expect(editor).toBeVisible()
  await expect(editor).toBeFocused()
  await expect(editor.getByText('Shape · Shape frame')).toBeVisible()
  await expect(input(shapeInspector, 'Length')).toHaveValue('40')
  await expect(shapeInspector.getByText('40.00 × 20.00 mm')).toBeVisible()

  // ── drag the length handle: one gesture, one undo step ───────────────────────────────────
  const handle = editor.locator('[data-handle="length"]')
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await win.mouse.move(x, y)
  await win.mouse.down()
  for (let i = 1; i <= 8; i++) await win.mouse.move(x + i * 10, y)
  await expect(editor.getByTestId('shape-value-chip')).toBeVisible()
  await win.mouse.up()
  await expect(input(shapeInspector, 'Length')).not.toHaveValue('40')
  const dragged = Number(await input(shapeInspector, 'Length').inputValue())
  expect(dragged).toBeGreaterThan(40)
  await win.keyboard.press('ControlOrMeta+z')
  await expect(input(shapeInspector, 'Length')).toHaveValue('40')

  // ── edit the same dimension by its field; the project window's Undo reverts it ───────────
  await setField(shapeInspector, 'Length', '60')
  await expect(shapeInspector.getByText('60.00 × 20.00 mm')).toBeVisible()
  await page
    .getByRole('banner', { name: 'Main toolbar' })
    .getByRole('button', { name: /^Undo Change Rectangle length/ })
    .click()
  await expect(input(shapeInspector, 'Length')).toHaveValue('40')
  await expect(shapeInspector.getByText('40.00 × 20.00 mm')).toBeVisible()

  // Escape in the view only cancels: the window stays on the shape
  await editor.focus()
  await win.keyboard.press('Escape')
  await expect(editor).toBeVisible()

  // Tab leaves the view: the handles, the canvas toolbar, then the inspector (UI audit #2, no trap)
  await editor.focus()
  let reached = false
  for (let k = 0; k < 30 && !reached; k++) {
    await win.keyboard.press('Tab')
    reached = (await shapeInspector.locator(':focus').count()) > 0
  }
  expect(reached).toBe(true)

  // ── closing the project (with its window) closes its Shape Editor window ─────────────────
  const closed = win.waitForEvent('close')
  await page.evaluate(() =>
    (
      globalThis as unknown as { dfyom: { window: { close(c: boolean): Promise<unknown> } } }
    ).dfyom.window.close(true),
  )
  await closed
  expect(await shapeEditorWindows(dfyom.app)).toHaveLength(0)
})

test('shape editor: a segment row opens its actions by right-click and Shift+F10 (DF70) @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const first = await dfyom.app.firstWindow()
  await newPart(first)
  const shapes = await openPartSetup(first, 'Shapes')
  await shapes.getByRole('button', { name: 'Add shape' }).click()
  await first.getByRole('menuitem', { name: 'Path' }).click()
  // the Shape Editor window (DF94) shows the path's segment list: empty (DF320), three added
  const { page, inspector } = await shapeEditorWindow(dfyom.app)
  const list = inspector.getByRole('list', { name: /Segments of Path 1/ })
  // DF474: Add segment is a menu of the segment types
  for (let k = 0; k < 3; k++) {
    await inspector.getByRole('button', { name: 'Add segment' }).click()
    await page.getByRole('menuitem', { name: /^Line/ }).click()
  }
  // by CSS: the open menu hides the rest from the accessibility tree (modal)
  const row = (n: number) =>
    inspector.locator('ol[aria-label^="Segments of Path 1"] > li').nth(n - 1)
  await expect(list.locator(':scope > li')).toHaveCount(3)

  // right-click on row 2: its menu at the pointer, the row selected
  await row(2).click({ button: 'right', position: { x: 4, y: 4 } })
  const menu = page.getByRole('menu', { name: 'Actions for segment 2' })
  await expect(menu).toBeVisible()
  await expect(row(2)).toHaveAttribute('data-selected', '')
  await expect(menu.getByRole('menuitem')).toHaveText([
    /^Move segment 2 up/,
    /^Move segment 2 down/,
    /^Remove segment 2/,
  ])
  await renderOpen(page, 'segment-menu')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()

  // Shift+F10 on row 3's number: its menu; Escape brings the focus back to it
  const num = inspector.getByRole('button', { name: /^Segment 3:/ })
  await num.focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menu', { name: 'Actions for segment 3' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(num).toBeFocused()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Remove segment 3' }).click()
  await expect(list.locator(':scope > li')).toHaveCount(2)
})

test('shapes dialog: a shape row opens its actions by right-click and Shift+F10 (DF70) @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await newPart(page)
  let shapes = await openPartSetup(page, 'Shapes')
  for (const kind of ['Rectangle', 'Circle']) {
    await shapes.getByRole('button', { name: 'Add shape' }).click()
    await page.getByRole('menuitem', { name: kind }).click()
    await expect(shapes).toBeHidden()
    shapes = await openPartSetup(page, 'Shapes')
  }
  const row = (name: string) => shapes.getByRole('button', { name: new RegExp(`^${name}`) })
  // no action button on a row, even hovered: its actions are the row's context menu
  await row('Shape 1').hover()
  await expect(shapes.getByRole('button', { name: /^Remove / })).toHaveCount(0)

  // right-click on a row: its menu at the pointer
  await row('Shape 1').click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Actions for Shape 1' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText([/^Offset…/, /^Remove/])
  await renderOpen(page, 'shape-menu')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(shapes).toBeVisible()

  // Shift+F10 on the focused row: the same menu; its Remove keeps the dialog open
  await row('Shape 2').focus()
  await page.keyboard.press('Shift+F10')
  await page
    .getByRole('menu', { name: 'Actions for Shape 2' })
    .getByRole('menuitem', { name: /^Remove/ })
    .click()
  await expect(row('Shape 2')).toHaveCount(0)
  await expect(shapes).toBeVisible()
  await expect(row('Shape 1')).toBeVisible()
})

test('shapes dialog: "Offset…" on a row → the offset item in the Shape Editor → used by a pocket (U3) @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  const { navigator, inspector } = await newPart(page)
  let shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: 'Add shape' }).click()
  await page.getByRole('menuitem', { name: 'Rectangle' }).click()
  await expect(shapes).toBeHidden()

  // the row menu's "Offset…": distance and direction, then a new shape
  shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: /^Shape 1/ }).click({ button: 'right' })
  await page
    .getByRole('menu', { name: 'Actions for Shape 1' })
    .getByRole('menuitem', { name: /^Offset…/ })
    .click()
  const offset = page.getByRole('dialog', { name: 'Offset Shape 1' })
  await expect(offset).toBeVisible()
  // R20: the focus trap's return no longer reopens the adjust panel, so a click moves on
  const distance = input(offset, 'Distance')
  await distance.fill('3')
  await distance.press('Enter')
  await offset.getByRole('radio', { name: 'Inward' }).click()
  await expect(page.getByRole('dialog', { name: 'Adjust Distance' })).toHaveCount(0)
  await renderDark(page, 'offset-dialog')
  await offset.getByRole('button', { name: 'Create offset' }).click()
  await expect(offset).toBeHidden()
  await expect(shapes).toBeHidden()

  // the Shape Editor window shows the new shape: its one item offsets Shape 1
  const { page: win, inspector: shapeInspector, list } = await shapeEditorWindow(dfyom.app)
  await expect(shapeInspector.getByRole('heading', { name: 'Shape 1 offset' })).toBeVisible()
  await expect(list.getByRole('button', { name: /^Shape 1 offset/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  const items = shapeInspector.getByRole('list', { name: 'Items in order' })
  await expect(items.getByText('Offset 3 inward · Shape 1')).toBeVisible()
  await expect(input(shapeInspector, 'Source')).toHaveValue('Shape 1')
  // 40 × 20 inset by 3: 34 × 14
  await expect(shapeInspector.getByText('34.00 × 14.00 mm')).toBeVisible()
  await renderDark(win, 'offset-item')

  // a pocket uses it, scaled about its anchor
  await navigator.getByRole('button', { name: 'Add pocket' }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await inspector.getByRole('combobox', { name: 'Shape' }).click()
  await page
    .getByRole('listbox')
    .getByRole('option', { name: /^Shape 1 offset/ })
    .click()
  await expect(inspector.getByRole('combobox', { name: 'Shape' })).toContainText('Shape 1 offset')
  await setField(inspector, 'Scale', '1.5')
  await expect(input(inspector, 'Scale')).toHaveValue('1.5')
  await renderDark(page, 'pocket-scale')
  shapes = await openPartSetup(page, 'Shapes')
  await expect(shapes.getByRole('button', { name: /^Shape 1 offset/ })).toContainText('Used by 1')
})

/** With DFYOM_DF94_SHOTS=<dir>: the project window, light, 1280 × 800 (DF94 follow-up). */
const DF94_SHOTS = process.env['DFYOM_DF94_SHOTS']

async function shotLight(page: Page, name: string): Promise<void> {
  if (DF94_SHOTS === undefined) return
  await page.evaluate(() =>
    (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document.documentElement.setAttribute('data-theme', 'light'),
  )
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${DF94_SHOTS}/df94-${name}-light.png` })
}

test('shape editor: reopens a project-window import report; tints the shape’s operations (DF94) @design @import', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const svg = resolve('src/core/design/__fixtures__/enclosure-sections.svg')
  await dfyom.app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog
  }, svg)
  const page = await dfyom.app.firstWindow()
  if (DF94_SHOTS !== undefined) await page.setViewportSize({ width: 1280, height: 800 })
  const { navigator, inspector } = await newPart(page)

  // ── an import made in the project window ─────────────────────────────────────────────────
  const shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: 'Import drawing…' }).click()
  await page
    .getByRole('dialog', { name: 'Import SVG' })
    .getByRole('button', { name: 'Import' })
    .click()
  const report = page.getByRole('dialog', { name: 'Imported 2 shapes' })
  await expect(report).toBeVisible({ timeout: 30_000 })
  await report.getByRole('button', { name: 'Close' }).first().click()
  await expect(report).toHaveCount(0)
  // a rectangle: the Shape Editor window opens on it
  await shapes.getByRole('button', { name: 'Add shape' }).click()
  await page.getByRole('menuitem', { name: 'Rectangle' }).click()
  await expect(shapes).toBeHidden()
  const { page: win, inspector: shapeInspector, list } = await shapeEditorWindow(dfyom.app)
  await expect(shapeInspector.getByRole('heading', { name: 'Shape 3' })).toBeVisible()

  // ── the Shape Editor window reopens that import's report ─────────────────────────────────
  await expect(shapeInspector.getByRole('button', { name: 'Import report' })).toHaveCount(0)
  await list.getByRole('button', { name: /^outline/ }).click()
  await expect(shapeInspector.getByRole('heading', { name: 'outline' })).toBeVisible()
  await shapeInspector.getByRole('button', { name: 'Import report' }).click()
  const reopened = win.getByRole('dialog', { name: 'Imported 2 shapes' })
  await expect(reopened).toBeVisible()
  await expect(reopened.getByText('2 paths')).toBeVisible()
  await reopened.getByRole('button', { name: 'Close' }).first().click()
  await expect(reopened).toHaveCount(0)

  // ── a pocket on Shape 3; the selection cleared ───────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Add pocket' }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await inspector.getByRole('combobox', { name: 'Shape' }).click()
  await page
    .getByRole('listbox')
    .getByRole('option', { name: /^Shape 3/ })
    .click()
  await expect(inspector.getByRole('combobox', { name: 'Shape' })).toContainText('Shape 3')
  await setField(inspector, 'Position X', '50')
  await setField(inspector, 'Position Y', '30')
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.focus()
  await page.keyboard.press('Escape')
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toHaveCount(0)

  // ── the editor on "outline" (no user): nothing tinted; on Shape 3: Pocket 1 tinted ───────
  const users = /Shape 3 in the Shape Editor, used by Pocket 1\./
  await expect(viewport).not.toHaveAccessibleDescription(users)
  await shotLight(page, 'before')
  await list.getByRole('button', { name: /^Shape 3/ }).click()
  await expect(shapeInspector.getByRole('heading', { name: 'Shape 3' })).toBeVisible()
  await expect(viewport).toHaveAccessibleDescription(users)
  await shotLight(page, 'after')

  // ── closing the Shape Editor window ends the tint ────────────────────────────────────────
  const closed = win.waitForEvent('close')
  await win.close()
  await closed
  await expect(viewport).not.toHaveAccessibleDescription(users)
})

// The Shape Editor's pen in the built app (hardening DF498; windows hidden, app.fixture.ts): Draw
// on a new (empty) path places its start, a Line with a click and a Curve with a drag, the start
// rings as a close target and a click there closes the path and ends Draw; each point is one undo
// step; Draw again on the open path goes on from its end and closes on its start (DF500); a
// sharp corner's "add fillet" diamond rounds it (DF506). With
// DFYOM_SE_SHOTS=<dir> the window is captured as `after-pen-{band,curve,close,closed}.png`
// and `after-scale-cue.png` (DF491's scale bar).
// Doc: docs/conventions/ui.md#shape-editor (Draw (pen tool))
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

test('shape editor pen: click a Line, drag a Curve, close on the start, one undo step per point (DF498) @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Pen')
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
  const rows = inspector.getByRole('list', { name: 'Segments of Path 1' }).getByRole('listitem')
  await expect(rows).toHaveCount(0)

  // ── Draw: the toolbar toggle (its tooltip names P) ───────────────────────────────────────
  const draw = editor.getByRole('button', { name: /^Draw/ })
  await draw.click()
  await expect(draw).toHaveAttribute('aria-pressed', 'true')
  await expect(editor.getByTestId('pen-prompt')).toHaveText('Click the first point')
  const box = (await editor.boundingBox())!
  const cx = box.x + box.width / 2 - 120
  const cy = box.y + box.height / 2
  const a: [number, number] = [cx - 160, cy + 90]
  const b: [number, number] = [cx + 120, cy + 90]
  const c: [number, number] = [cx + 120, cy - 90]

  // the start, then a Line with a click
  await win.mouse.click(...a)
  const start = inspector.getByRole('group', { name: 'Start point' })
  await expect.poll(async () => Number(await input(start, 'Start X').inputValue())).not.toBe(0)
  await win.mouse.click(...b)
  await expect(rows).toHaveCount(1)
  // the Closed switch shows once there is a segment (DF514); the pen draws open
  await expect(start.getByRole('switch', { name: 'Closed' })).not.toBeChecked()
  await expect(inspector.getByRole('combobox', { name: 'Segment 1 Type' })).toHaveText(/Line/)
  // the rubber band and its length and angle from the last point
  await win.mouse.move(c[0], c[1], { steps: 4 })
  // (a vertical line's box has no width: Playwright would call it hidden)
  await expect(editor.getByTestId('pen-preview')).toHaveAttribute('data-kind', 'line')
  await expect(editor.getByTestId('shape-value-chip')).toHaveText(/L .+ mm\s+A 90\.0°/)
  await shot(win, 'pen-band')

  // a Curve with a drag: the press places the point, the drag pulls its control
  await win.mouse.down()
  await win.mouse.move(c[0] - 70, c[1] - 20, { steps: 8 })
  await expect(editor.getByTestId('pen-preview')).toHaveAttribute('data-kind', 'bezier')
  await shot(win, 'pen-curve')
  await win.mouse.up()
  await expect(rows).toHaveCount(2)
  await expect(inspector.getByRole('combobox', { name: 'Segment 2 Type' })).toHaveText(/Curve/)

  // the start rings as a close target; a click there closes the path and ends Draw
  await win.mouse.move(a[0] + 3, a[1] - 2, { steps: 6 })
  await expect(editor.getByTestId('pen-close')).toBeVisible()
  await expect(editor.getByTestId('shape-value-chip')).toHaveText('Close')
  await shot(win, 'pen-close')
  await win.mouse.click(a[0] + 3, a[1] - 2)
  // the curve's smooth point leaves along its control: the closing segment is a Curve
  await expect(rows).toHaveCount(3)
  await expect(inspector.getByRole('combobox', { name: 'Segment 3 Type' })).toHaveText(/Curve/)
  await expect(start.getByRole('switch', { name: 'Closed' })).toBeChecked()
  await expect(draw).toHaveAttribute('aria-pressed', 'false')
  await expect(inspector.getByText('Does not resolve', { exact: true })).toHaveCount(0)
  await win.mouse.move(box.x + 40, box.y + box.height - 120)
  await shot(win, 'pen-closed')

  // ── one undo step per point: the close, then the curve ───────────────────────────────────
  const toolbar = win.getByRole('banner', { name: 'Shape Editor toolbar' })
  await toolbar.getByRole('button', { name: /^Undo / }).click()
  await expect(rows).toHaveCount(2)
  await expect(start.getByRole('switch', { name: 'Closed' })).not.toBeChecked()
  await toolbar.getByRole('button', { name: /^Undo / }).click()
  await expect(rows).toHaveCount(1)

  // ── P goes on from the open path's end; Enter ends it open ───────────────────────────────
  await editor.focus()
  await win.keyboard.press('p')
  await expect(draw).toHaveAttribute('aria-pressed', 'true')
  // DF500: resumed at once: the rubber band from the path's end, before any click
  await expect(editor.getByTestId('pen-prompt')).not.toHaveText('Click the first point')
  await win.mouse.move(cx - 60, cy - 40, { steps: 4 })
  await expect(editor.getByTestId('pen-preview')).toHaveAttribute('data-kind', 'line')
  await win.mouse.click(cx - 60, cy - 40)
  await expect(rows).toHaveCount(2)
  await win.keyboard.press('Enter')
  await expect(draw).toHaveAttribute('aria-pressed', 'false')
  await expect(start.getByRole('switch', { name: 'Closed' })).not.toBeChecked()

  // ── DF500: P again on the open path: the start rings at once and a click there closes it ──
  await editor.focus()
  await win.keyboard.press('p')
  await win.mouse.move(a[0] + 3, a[1] - 2, { steps: 6 })
  await expect(editor.getByTestId('pen-close')).toBeVisible()
  await win.mouse.click(a[0] + 3, a[1] - 2)
  await expect(start.getByRole('switch', { name: 'Closed' })).toBeChecked()
  await expect(rows).toHaveCount(2)
  await expect(draw).toHaveAttribute('aria-pressed', 'false')

  // ── DF506: the selected segment's sharp corner offers a fillet on the canvas ─────────────
  await inspector.getByRole('button', { name: 'Segment 1: Line' }).click()
  const ghost = editor.getByTestId('shape-add-fillet')
  await expect(ghost).toBeVisible()
  await ghost.click()
  await expect(
    inspector.getByRole('button', { name: 'Fillet at the end of Segment 1' }),
  ).toHaveAttribute('aria-pressed', 'true')
  await expect(ghost).toHaveCount(0)
  await expect(inspector.getByText('Does not resolve', { exact: true })).toHaveCount(0)

  // DF491: the scale bar beside the axes, in the project unit
  await expect(editor.getByTestId('shape-scale-bar')).toContainText(/\d+ mm/)
  await shot(win, 'scale-cue')
})

// FR8 repeat and mirror in the Shape Editor (windows hidden, app.fixture.ts): a board with one
// subtracted notch; the notch's Repeat is set to Linear, count 10, step 12: nine thinner copies
// show, the item row names "Linear ×10", the shape's area is the hand-drawn box joint's (1800
// mm²); the repeat handle dragged further right lengthens the step; Polar shows its copies about
// the centre; Mirror draws its line; None removes the repeat. With DFYOM_SHOTS=<dir>:
// <dir>/shape-repeat-<linear|mirror>.png (DFYOM_SHOTS_ONLY=linear|mirror, default linear), one per
// run: a hidden window paints only once after a capture, so a run ends at its capture.
// Docs: docs/modes/design-v0.3.md#repeat-and-mirror-fr8, docs/conventions/ui.md#shape-editor
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openPartSetup, shapeEditorWindow, test } from './app.fixture'

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const SHOTS = process.env['DFYOM_SHOTS']
const SHOT = process.env['DFYOM_SHOTS_ONLY'] ?? 'linear'

/** With DFYOM_SHOTS and this capture chosen: the window, then the run ends (true). */
async function shot(page: Page, name: string): Promise<boolean> {
  if (SHOTS === undefined || SHOT !== name) return false
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${SHOTS}/shape-repeat-${name}.png`, animations: 'disabled' })
  return true
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

test('shape repeat: a linear box joint edge, its handle, polar, mirror and none @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '160',
      width: '60',
      thickness: '12',
      material: { name: 'Birch ply', class: 'softwood' },
    },
  })
  await call(page, 'project.create', { name: 'Box joint', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Side',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.shape.add', {
    partId,
    items: [
      { kind: 'rectangle', center: ['60', '10'], length: '120', width: '20', cornerRadius: '0' },
      {
        kind: 'rectangle',
        op: 'subtract',
        center: ['9', '15'],
        length: '6',
        width: '10',
        cornerRadius: '0',
      },
    ],
  })
  const area = async () =>
    (
      await call<{ resolved: { area: number } }>(page, 'design.shape.get', {
        partId,
        shapeId: 'shape1',
      })
    ).resolved.area

  const shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: /^Shape 1/ }).click()
  const { page: win, inspector, editor } = await shapeEditorWindow(dfyom.app)
  await win.setViewportSize({ width: 1280, height: 800 })
  const rows = inspector
    .getByRole('list', { name: 'Items in order' })
    .getByRole('button', { name: /^Rectangle \d: / })
  await rows.nth(1).click()
  await expect(inspector.getByRole('heading', { name: 'Rectangle 2' })).toBeVisible()

  // ── Linear ×10, step 12: nine copies, the row's line, the hand-drawn area ─────────────────
  const kinds = inspector.getByRole('radiogroup', { name: 'Repeat' })
  await expect(kinds.getByRole('radio', { name: 'None' })).toBeChecked()
  await kinds.getByRole('radio', { name: 'Linear' }).click()
  await expect(input(inspector, 'Count')).toHaveValue('2')
  await setField(inspector, 'Count', '10')
  await setField(inspector, 'Step X', '12')
  await expect(editor.getByTestId('shape-repeat-copy')).toHaveCount(9)
  await expect(rows.nth(1)).toHaveAccessibleName(/Linear ×10 +12, 0$/)
  await expect.poll(area).toBeCloseTo(1800, 3)
  if (await shot(win, 'linear')) return

  // ── the repeat handle on the second copy, dragged right: a longer step ──────────────────
  const handle = editor.locator('[data-handle="repeat"]')
  await expect(handle).toBeVisible()
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await win.mouse.move(x, y)
  await win.mouse.down()
  for (let i = 1; i <= 6; i++) await win.mouse.move(x + 3 * i, y)
  await win.mouse.up()
  await expect
    .poll(async () => Number(await input(inspector, 'Step X').inputValue()))
    .toBeGreaterThan(12)

  // ── Polar about the board's centre: the copies follow the count ──────────────────────────
  await kinds.getByRole('radio', { name: 'Polar' }).click()
  await expect(input(inspector, 'Count')).toHaveValue('6')
  await expect(editor.getByTestId('shape-repeat-copy')).toHaveCount(5)
  await setField(inspector, 'Count', '4')
  await expect(editor.getByTestId('shape-repeat-copy')).toHaveCount(3)

  // ── Mirror across the vertical line through the board's centre: its line drawn ─────────
  await kinds.getByRole('radio', { name: 'Mirror' }).click()
  await expect(input(inspector, 'Line angle')).toHaveValue('90')
  await expect(editor.getByTestId('shape-mirror-line')).toBeAttached()
  await expect(editor.getByTestId('shape-repeat-copy')).toHaveCount(1)
  await expect.poll(area).toBeCloseTo(2400 - 120, 3)
  if (await shot(win, 'mirror')) return

  // ── None: the repeat removed ─────────────────────────────────────────────────────────────
  await kinds.getByRole('radio', { name: 'None' }).click()
  await expect(editor.getByTestId('shape-repeat-copy')).toHaveCount(0)
  await expect.poll(area).toBeCloseTo(2400 - 60, 3)
})

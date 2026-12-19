// The Shapes dialog and the shape picker with shape previews (hardening DF450–DF454) in the built
// app: a part with seven shapes made through the bridge (primitives, a plate with holes, an open
// path, an offset, an empty path), one used by a pocket. Every row of the Shapes dialog
// and every named entry of the pocket's shape picker shows a `ShapePreview` (`data-shape-preview`,
// `data-preview="none"` for the empty path). Windows stay hidden (app.fixture.ts).
// ↓ and End move between the rows; a chosen row is selected in the Shape Editor window's list.
// With DFYOM_SE_SHOTS=<dir> it writes dialog-, picker- and editor-list-after.png (light), and the
// dialog's and list's -dark variants.
// Doc: docs/conventions/ui.md#shape-previews-df450
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, openPartSetup, shapeEditorWindow, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SE_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** With DFYOM_SE_SHOTS: `name`-after.png (light) and `name`-after-dark.png of `target`. */
async function shot(page: Page, target: Locator, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    const suffix = theme === 'light' ? 'after' : 'after-dark'
    await elementShot(target, { path: `${SHOTS}/${name}-${suffix}.png` })
  }
  await page.evaluate(() => {
    ;(
      globalThis as unknown as {
        document: { documentElement: { removeAttribute(n: string): void } }
      }
    ).document.documentElement.removeAttribute('data-theme')
  })
}

const c = ['0', '0']

test('shape previews in the Shapes dialog and the shape picker (DF450–DF454) @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Ply',
      shape: 'block',
      length: '160',
      width: '100',
      thickness: '12',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Panel', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Panel',
    stockLibraryItemId: stock.id,
  })
  const add = (name: string, items: object[]) =>
    bridgeCall<{ shapeId: string }>(page, 'design.shape.add', { partId, name, items })
  await add('Lid', [
    { kind: 'rectangle', op: 'add', center: c, length: '120', width: '70', cornerRadius: '8' },
    { kind: 'circle', op: 'subtract', center: ['-40', '0'], diameter: '14' },
    { kind: 'circle', op: 'subtract', center: ['40', '0'], diameter: '14' },
  ])
  await add('Knob', [{ kind: 'circle', op: 'add', center: c, diameter: '30' }])
  await add('Slot', [{ kind: 'obround', op: 'add', center: c, length: '60', width: '12' }])
  await add('Hex', [{ kind: 'polygon', op: 'add', center: c, sides: '6', diameter: '30' }])
  await add('Groove', [
    {
      kind: 'path',
      op: 'add',
      start: ['0', '0'],
      closed: false,
      segments: [
        { kind: 'line', to: ['40', '0'] },
        { kind: 'arc', to: ['60', '20'], radius: '20', cw: false },
        { kind: 'line', to: ['60', '50'] },
      ],
    },
  ])
  await add('Lid margin', [
    { kind: 'offset', op: 'add', shapeId: 'shape1', distance: '4', direction: 'outward' },
  ])
  // a new path (its start point only) draws nothing yet: the preview's placeholder
  await add('Sketch', [{ kind: 'path', op: 'add', start: c, segments: [], closed: true }])
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    depth: '3',
    shape: { kind: 'named', shapeId: 'shape2', center: ['80', '50'] },
  })

  const dialog = await openPartSetup(page, 'Shapes')
  const list = dialog.getByRole('list', { name: 'Shapes of the part' })
  await expect(list.getByRole('listitem')).toHaveCount(7)
  await expect(list.locator('[data-shape-preview]')).toHaveCount(7)
  await expect(list.locator('[data-shape-preview][data-preview="none"]')).toHaveCount(1)
  await page.waitForTimeout(500)
  await shot(page, dialog, 'dialog')
  // DF454: ↓ / End move between the rows
  const rows = list.getByRole('button')
  await rows.first().focus()
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
  await page.keyboard.press('End')
  await expect(rows.nth(6)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  // the pocket's shape picker
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator
    .getByRole('button', { name: /Pocket 1/ })
    .first()
    .click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const picker = inspector.getByRole('combobox', { name: 'Shape' })
  // the Select hides the page outside its list while open: measure the inspector first
  const ib = await inspector.boundingBox()
  await picker.focus()
  await page.keyboard.press('Enter')
  const listbox = page.getByRole('listbox')
  await expect(listbox).toBeVisible()
  // the two inline kinds and the seven named shapes
  await expect(listbox.locator('[data-shape-preview]')).toHaveCount(9)
  await page.waitForTimeout(400)
  if (SHOTS !== undefined) {
    // the listbox with the inspector beside it
    const box = await listbox.boundingBox()
    if (box !== null && ib !== null) {
      const x = Math.min(box.x, ib.x) - 8
      const y = Math.max(0, box.y - 60)
      await page.screenshot({
        path: `${SHOTS}/picker-after.png`,
        clip: {
          x,
          y,
          width: Math.max(box.x + box.width, ib.x + ib.width) - x + 8,
          height: box.height + 80,
        },
      })
    }
  }
  await page.keyboard.press('Escape')

  // the Shape Editor window's list: the chosen row selected (its edge and drawing amber)
  await (await openPartSetup(page, 'Shapes')).getByRole('button', { name: /^Lid\s*,/ }).click()
  const editor = await shapeEditorWindow(dfyom.app)
  await expect(editor.list.locator('[data-selected] [data-shape-preview]')).toHaveCount(1)
  await editor.page.waitForTimeout(400)
  await shot(editor.page, editor.list, 'editor-list')
})

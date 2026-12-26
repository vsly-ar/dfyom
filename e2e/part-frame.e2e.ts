// Stock and part PF2 in the built app, hidden like every window: a new part in the Stock dialog
// starts 9 mm in from each side of its stock (UXD-10); shrunk there to 60 × 40 at a corner; a hole
// drilled at (10, 10) from part zero. In the Top view, with the part itself selected, its move
// grip drags the frame across the stock: one undo step, the hole follows it in stock coordinates
// (`design.measure`), its stored centre stays (10, 10). The navigator names the part's size.
// With DFYOM_PF2_SHOTS=<dir> it writes the review captures (pf2-dialog.png, pf2-frame-top.png,
// pf2-frame-dragging.png, pf2-frame-moved.png, pf2-frame-3d.png).
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf2, docs/conventions/ui.md#part-frame-pf2
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_PF2_SHOTS']
const shot = async (target: Locator, name: string): Promise<void> => {
  if (SHOTS !== undefined) await elementShot(target, { path: resolve(SHOTS, `${name}.png`) })
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

interface Q {
  readonly source: string
}

/** The part's frame as typed: `{ size, at }` sources; undefined without one. */
async function frameOf(
  page: Page,
  partId: string,
): Promise<{ size: string[]; at?: string[] } | undefined> {
  const { part } = await bridgeCall<{ part: { frame?: { size: Q[]; at?: Q[] } } }>(
    page,
    'design.part.get',
    { partId },
  )
  if (part.frame === undefined) return undefined
  const { size, at } = part.frame
  return { size: size.map((q) => q.source), ...(at ? { at: at.map((q) => q.source) } : {}) }
}

test('part frame: shrink the part in the Stock dialog, drag it in the Top view, the hole follows @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const viewport = page.getByRole('region', { name: '3D viewport' })

  await navigator.getByRole('button', { name: 'New project' }).click()
  const created = page.getByRole('dialog', { name: 'New project' })
  await created.getByRole('textbox', { name: 'Project name' }).fill('Lid')
  await created.getByRole('button', { name: 'Create project' }).click()
  const stock = page.getByRole('dialog', { name: 'Stock' })
  const part = stock.getByRole('region', { name: 'Part' })
  // UXD-10: the stock (100 × 60 × 20) less 9 mm per side, centred
  await expect(part.getByLabel('Part length (X)', { exact: true })).toHaveValue('82')
  await expect(part.getByLabel('Part width (Y)', { exact: true })).toHaveValue('42')
  await expect(part.getByRole('radio', { name: 'Centred' })).toBeChecked()
  // shrunk, at a corner of its own
  await setField(part, 'Part length (X)', '60')
  await setField(part, 'Part width (Y)', '40')
  await part.getByRole('radio', { name: 'At corner' }).click()
  await setField(part, 'Corner X', '10')
  await shot(stock, 'pf2-dialog')
  await stock.getByRole('button', { name: 'Create part' }).click()
  await expect(stock).toBeHidden()
  const partRow = navigator.getByRole('region', { name: 'Part' })
  await expect(partRow).toContainText('Stock: 100 × 60 × 20 · Part 60 × 40')

  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { parts } = await call<{ parts: { id: string }[] }>('design.part.list')
  const partId = parts[0]!.id
  expect(await frameOf(page, partId)).toEqual({
    size: ['60', '40'],
    at: ['10', '10'],
  })
  await call('design.drilling.add', {
    partId,
    center: ['10', '10'],
    diameter: '5',
    bottom: 'flat',
    depth: '6',
  })
  const listed = await call<{ operations: { id: string }[] }>('design.operation.list', { partId })
  const hole = listed.operations[0]!.id
  const holeAt = async (): Promise<number[]> =>
    (
      await call<{ points: number[][] }>('design.measure', {
        partId,
        points: [[0, 0, 0], hole],
      })
    ).points[1]!
  // the hole in the workpiece: part zero (10, 10) + (10, 10)
  expect((await holeAt()).slice(0, 2)).toEqual([20, 20])

  // the Top view, the part itself selected (nothing else): the frame's grips
  await page.keyboard.press('Escape')
  await viewport.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menuitem', { name: 'Top' }).click()
  const move = viewport.locator('[data-frame-grip="move"]')
  await expect(move).toBeVisible()
  await expect(viewport.locator('[data-frame-grip]')).toHaveCount(9)
  await page.waitForTimeout(500)
  await shot(viewport, 'pf2-frame-top')

  // drag the frame 20 mm right and 5 mm back (the pointer wanders on the way): the chip shows it
  const box = (await move.boundingBox())!
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  // the stock's pixels per mm from its right-edge grip and its left one (60 mm apart)
  const e = (await viewport.locator('[data-frame-grip="e"]').boundingBox())!
  const w = (await viewport.locator('[data-frame-grip="w"]').boundingBox())!
  const pxPerMm = (e.x - w.x) / 60
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 10 * pxPerMm, from.y + 5 * pxPerMm, { steps: 8 })
  await page.mouse.move(from.x + 20 * pxPerMm, from.y - 5 * pxPerMm, { steps: 8 })
  await expect(viewport.locator('[data-frame-chip]')).toContainText('60 × 40')
  await shot(viewport, 'pf2-frame-dragging')
  await page.mouse.up()

  // one `design.part.update`: the frame moved; the hole's stored centre stays, it follows
  await expect.poll(async () => (await frameOf(page, partId))?.at).not.toEqual(['10', '10'])
  const moved = (await frameOf(page, partId))!
  expect(moved.size).toEqual(['60', '40'])
  const at = moved.at!.map(Number)
  // where the pointer let go, on the snap grid (no stock line within reach)
  expect(Math.abs(at[0]! - 30)).toBeLessThanOrEqual(2)
  expect(Math.abs(at[1]! - 15)).toBeLessThanOrEqual(2)
  const { operations } = await call<{ operations: { center?: Q[] }[] }>('design.operation.list', {
    partId,
  })
  expect(operations[0]!.center!.map((q) => q.source)).toEqual(['10', '10'])
  await expect.poll(async () => (await holeAt()).slice(0, 2)).toEqual([at[0]! + 10, at[1]! + 10])
  await expect(partRow).toContainText('Part 60 × 40')
  await page.waitForTimeout(500)
  await shot(viewport, 'pf2-frame-moved')

  // one undo step takes the move back
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await frameOf(page, partId))?.at).toEqual(['10', '10'])
  await expect.poll(async () => (await holeAt()).slice(0, 2)).toEqual([20, 20])

  // an angled view: no grips; the frame and the tinted waste stay
  await viewport.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menuitem', { name: /^Isometric/ }).click()
  await expect(move).toBeHidden()
  await page.waitForTimeout(500)
  await shot(viewport, 'pf2-frame-3d')
})

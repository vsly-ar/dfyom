// DF1362: a laser mark and an engraved pattern follow the shapes of an SVG, picked from their own
// inspectors in the built app. Add › Mark › Shape › Import drawing…: the mark draws the logo as one
// shape and drags in the 3D view. Add › Engraved pattern in a part without a shape: Motif › Shapes ›
// Import drawing… takes the closed and the open shape, one is removed and added again.
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: df1362-<name>-dark.png.
// Docs: docs/modes/design-mark.md#ui, docs/modes/engraved-patterns.md#ui
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { PartDTO } from '../src/core/design/part.dto'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { type AppFixture, expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']
type Root = { document: { documentElement: { setAttribute(n: string, v: string): void } } }

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.evaluate(() =>
    (globalThis as unknown as Root).document.documentElement.setAttribute('data-theme', 'dark'),
  )
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${SHOTS}/df1362-${name}-dark.png` })
}

/** A part on a 100 × 60 board, and the file dialog answering with `svg`. */
async function board(dfyom: AppFixture, svg: string) {
  const path = join(dfyom.dataDir, 'logo.svg')
  writeFileSync(path, svg)
  await dfyom.app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
  }, path)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Birch plywood', class: 'sheetGood' },
    },
  })
  await call(page, 'project.create', { name: 'Sign', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Sign',
    stockLibraryItemId: stock.id,
  })
  const part = async () => (await call<{ part: PartDTO }>(page, 'design.part.get', { partId })).part
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const add = async (item: string) => {
    await page
      .getByRole('navigation', { name: 'Navigator' })
      .getByRole('button', { name: 'Add', exact: true })
      .click()
    await page.getByRole('menu').getByRole('menuitem', { name: item, exact: true }).click()
    await expect(inspector.getByRole('heading', { name: `${item} 1` })).toBeVisible()
  }
  const choose = async (field: string, option: string | RegExp) => {
    await inspector.getByRole('combobox', { name: field, exact: true }).click()
    await page.getByRole('option', { name: option }).click()
  }
  const importIt = async (note: RegExp) => {
    const options = page.getByRole('dialog', { name: 'Import SVG' })
    await options.getByRole('button', { name: 'Import', exact: true }).click()
    const report = page.getByRole('dialog', { name: /^Imported/ })
    await expect(report.getByText(note)).toBeVisible()
    await report.getByRole('button', { name: 'Close' }).click()
    await expect(report).toBeHidden()
  }
  return { page, part, inspector, add, choose, importIt }
}

test('a mark follows an SVG imported from its shape picker @design @import', async ({ dfyom }) => {
  const { page, part, inspector, add, choose, importIt } = await board(
    dfyom,
    '<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20">' +
      '<path id="ring" d="M 0 0 H 18 V 20 H 0 Z M 5 5 V 15 H 13 V 5 Z"/>' +
      '<path id="tip" d="M 22 0 L 40 10 L 22 20 Z"/></svg>',
  )
  await add('Mark')
  await choose('Shape', 'Import drawing…')
  await importIt(/^Mark 1 now draws/)
  const shape = async () => {
    const op = (await part()).operations[0]!
    return op.kind === 'mark' ? (op.shape as { kind: string; center: { source: string }[] }) : null
  }
  expect((await part()).shapes).toHaveLength(1)
  expect(await shape()).toMatchObject({ kind: 'named', shapeId: 'shape1' })
  await expect(inspector.getByRole('combobox', { name: 'Scale' })).toBeVisible()
  await inspector.getByRole('radio', { name: 'Fill' }).click()
  await expect.poll(async () => (await part()).operations[0]).toMatchObject({ fill: true })

  // dragged by its middle in the 3D view
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  await page.waitForTimeout(600)
  await shoot(page, 'mark')
  const before = (await shape())!.center.map((c) => c.source)
  const box = (await viewport.boundingBox())!
  await page.mouse.move(box.x + 40, box.y + box.height / 2)
  await page.keyboard.down('Control')
  const grip = page.locator('[data-op-grip="move"]')
  await expect(grip).toBeVisible()
  const g = (await grip.boundingBox())!
  const at = { x: g.x + g.width / 2, y: g.y + g.height / 2 }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 30, at.y + 20, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect.poll(async () => (await shape())!.center.map((c) => c.source)).not.toEqual(before)
  expect(dfyom.rendererErrors).toEqual([])
})

test('an engraved pattern takes the shapes of an SVG in a part without shapes @design @import', async ({
  dfyom,
}) => {
  const { page, part, inspector, add, choose, importIt } = await board(
    dfyom,
    '<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="20mm" viewBox="0 0 60 20">' +
      '<rect id="square" x="5" y="5" width="10" height="10"/>' +
      '<path id="stroke" d="M 25 10 C 30 0, 40 20, 45 10" fill="none" stroke="#000"/></svg>',
  )
  const motif = async () => ((await part()).features![0] as { motif?: unknown }).motif
  await add('Engraved pattern')
  await inspector.getByRole('radio', { name: 'Shapes' }).click()
  await expect(inspector.getByRole('button', { name: 'New shape…' })).toBeVisible()
  await shoot(page, 'engraving-empty')
  await inspector.getByRole('button', { name: 'Import drawing…' }).click()
  await importIt(/now draws the 2 shapes/)
  expect(await motif()).toEqual({ shapeIds: ['shape1', 'shape2'] })
  await expect(inspector.locator('[data-engraving-readout]')).toContainText('line')
  await shoot(page, 'engraving')
  await inspector.getByRole('button', { name: 'Remove shape 1' }).click()
  await expect.poll(motif).toEqual({ shapeIds: ['shape2'] })
  await choose('Add shape', /^square/)
  await expect.poll(motif).toEqual({ shapeIds: ['shape2', 'shape1'] })
  await inspector.getByRole('combobox', { name: 'Add shape' }).click()
  await expect(page.getByRole('option', { name: 'Import drawing…' })).toBeVisible()
  await shoot(page, 'engraving-add')
  expect(dfyom.rendererErrors).toEqual([])
})

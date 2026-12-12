// File › Import… and drag and drop in the built app (v0.6 IM9), through roles and labels: the
// stubbed "Import" dialog answers a DXF (File › Import… from the native menu) and the drawing
// options open; a DXF dropped on the window (a real File from disk, so `webUtils.getPathForFile`
// gives its path) shows the drop overlay and the options; the STEP tray dropped on the window
// opens the model dialog (bodies read by the real converter), imports into the part, and
// "Recreate operations…" adds the recognised operations in one undo step. Windows stay hidden
// (app.fixture.ts).
// Docs: docs/modes/import.md#ui, docs/conventions/ui.md#import-files-v06-im9
import { resolve } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { DIALOG_TITLES } from '../src/main/dialog-titles'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const TRAY_TOP = resolve('src/core/import/dxf/__fixtures__/tray-top.dxf')
const TRAY_BOTTOM = resolve('src/core/import/dxf/__fixtures__/tray-bottom.dxf')
const TRAY_STEP = resolve('src/core/import/step/__fixtures__/tray.step')

/** The native open dialog answers File › Import… with `file` (others: cancelled). */
async function stubImportDialog(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(
    ({ dialog }, { title, file }) => {
      dialog.showOpenDialog = ((...args: unknown[]) => {
        const o = (args.at(-1) ?? {}) as { title?: string }
        return Promise.resolve(
          o.title === title
            ? { canceled: false, filePaths: [file] }
            : { canceled: true, filePaths: [] },
        )
      }) as typeof dialog.showOpenDialog
    },
    { title: DIALOG_TITLES.importAny, file },
  )
}

/** Clicks File › Import… in the native menu (it goes to the project window). */
async function menuImport(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }) => {
    const file = Menu.getApplicationMenu()?.items.find((i) => i.label === 'File')
    const item = file?.submenu?.items.find((i) => i.label === 'Import…')
    if (item === undefined) throw new Error('no File › Import…')
    item.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never)
  })
}

/** What the drop helper uses of the renderer (this tsconfig has no DOM lib, hence `globalThis`). */
interface FileInput {
  type: string
  id: string
  hidden: boolean
  readonly files: ArrayLike<unknown> | null
  remove(): void
}
interface DropWindow {
  readonly document: {
    createElement(tag: 'input'): FileInput
    getElementById(id: string): FileInput | null
    readonly body: { append(node: FileInput): void }
  }
  readonly DataTransfer: new () => { readonly items: { add(file: unknown): void } }
  readonly DragEvent: new (type: string, init: object) => unknown
  dispatchEvent(event: unknown): boolean
  e2eDrop?: () => void
}

/** A real file from disk, dragged over the window (`dragenter`); then dropped unless `hold`. */
async function dragFile(page: Page, file: string, { hold = false } = {}): Promise<void> {
  await page.evaluate(() => {
    const w = globalThis as unknown as DropWindow
    const input = w.document.createElement('input')
    input.type = 'file'
    input.id = 'e2e-drop-file'
    input.hidden = true
    w.document.body.append(input)
  })
  await page.setInputFiles('#e2e-drop-file', file)
  await page.evaluate((hold) => {
    const w = globalThis as unknown as DropWindow
    const input = w.document.getElementById('e2e-drop-file')!
    const data = new w.DataTransfer()
    data.items.add(input.files![0])
    input.remove()
    const send = (type: string) =>
      w.dispatchEvent(new w.DragEvent(type, { dataTransfer: data, cancelable: true }))
    send('dragenter')
    send('dragover')
    if (!hold) send('drop')
    else w.e2eDrop = () => send('drop')
  }, hold)
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

/** A new project with a part of the given size. */
async function newPart(page: Page, size: [string, string, string]): Promise<void> {
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Tray')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', size[0])
  await setField(setup, 'Width (Y)', size[1])
  await setField(setup, 'Thickness (Z)', size[2])
  await page
    .getByRole('dialog', { name: 'Stock' })
    .getByRole('button', { name: 'Create part' })
    .click()
}

test('IM9: File › Import… and a drop open the drawing import of a DXF @import @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await newPart(page, ['200', '150', '25'])
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  // the empty part names the ways in
  // RL10: a short label; the sentence is its (i)
  await expect(navigator.getByText(/or drop a file$/)).toBeVisible()
  await expect(
    navigator.getByRole('button', { name: 'About importing' }),
  ).toHaveAccessibleDescription(/File › Import… .* or drop an SVG, DXF, STL or STEP/)

  await stubImportDialog(dfyom.app, TRAY_TOP)
  await menuImport(dfyom.app)
  const options = page.getByRole('dialog', { name: 'Import DXF' })
  await expect(options.getByText('tray-top.dxf')).toBeVisible()
  await options.getByRole('button', { name: 'Import' }).click()
  const report = page.getByRole('dialog', { name: 'Imported 5 shapes' })
  await expect(report).toBeVisible({ timeout: 30_000 })
  await expect(report.getByRole('region', { name: 'Operations from layers' })).toBeVisible()
  await report.getByRole('button', { name: 'Close' }).first().click()
  await expect(report).toHaveCount(0)

  // a file over the window shows the overlay; the drop opens the same options step
  await dragFile(page, TRAY_BOTTOM, { hold: true })
  await expect(page.getByText('Drop SVG, DXF, STL or STEP')).toBeVisible()
  await page.evaluate(() => (globalThis as unknown as DropWindow).e2eDrop?.())
  await expect(page.getByText('Drop SVG, DXF, STL or STEP')).toHaveCount(0)
  const dropped = page.getByRole('dialog', { name: 'Import DXF' })
  await expect(dropped.getByText('tray-bottom.dxf')).toBeVisible()
  await dropped.getByRole('button', { name: 'Cancel' }).click()
  await expect(dropped).toHaveCount(0)
  // the window is still the app (a drop never navigates it to the file)
  expect(page.url()).not.toContain('tray-bottom')
  expect(dfyom.rendererErrors).toEqual([])
})

/** A command through the renderer's bridge, as the window sends it. */
async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

// UX audit 3 H1 (docs/modes/reference-model.md#stock-to-model)
test('H1: File › Import… with no project starts one from the STEP, its stock sized to the model @import @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await expect(navigator.getByRole('button', { name: 'Import model…' })).toBeVisible()

  await stubImportDialog(dfyom.app, TRAY_STEP)
  await menuImport(dfyom.app)
  const model = page.getByRole('dialog', { name: 'Import tray.step' })
  const bodies = model.getByRole('region', { name: 'Bodies' })
  await expect(bodies).toBeVisible({ timeout: 60_000 })
  // no Stock dialog: the model dialog asks once, the stock sized to the model + 10 mm a side
  await expect(page.getByRole('dialog', { name: 'Stock' })).toHaveCount(0)
  await expect(model.getByRole('combobox', { name: 'Stock' })).toHaveText(/Size to model/)
  await expect(model.getByLabel('Margin', { exact: true })).toHaveValue('10')
  await expect(model.getByRole('status')).toHaveText('Stock 120 × 80 × 20 mm')
  await model.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(model).toHaveCount(0, { timeout: 60_000 })

  // the project and its part are named after the file; the stock holds the model on its bottom
  await expect.poll(() => page.title()).toMatch(/^tray/)
  const listed = await bridgeCall<{
    parts: { id: string; name: string }[]
  }>(page, 'design.part.list', {})
  expect(listed.parts.map((p) => p.name)).toEqual(['tray'])
  const partId = listed.parts[0]!.id
  const refs = await bridgeCall<{
    references: { placed: { min: { x: number; y: number; z: number } }; warnings: unknown[] }[]
  }>(page, 'design.reference.list', { partId })
  expect(refs.references).toHaveLength(1)
  expect(refs.references[0]!.placed.min).toEqual({
    x: expect.closeTo(10, 3),
    y: expect.closeTo(10, 3),
    z: expect.closeTo(-20, 3),
  })
  expect(refs.references[0]!.warnings).toEqual([])
  expect(dfyom.rendererErrors).toEqual([])
})

test('IM9: a dropped STEP opens the model dialog; Recreate operations adds the tray’s in one undo step @import @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await newPart(page, ['100', '60', '20'])
  const navigator = page.getByRole('navigation', { name: 'Navigator' })

  await dragFile(page, TRAY_STEP)
  const model = page.getByRole('dialog', { name: 'Import tray.step' })
  const bodies = model.getByRole('region', { name: 'Bodies' })
  await expect(bodies).toBeVisible({ timeout: 60_000 })
  await expect(bodies.getByRole('checkbox')).toHaveCount(1)
  await expect(bodies.getByText(/100 × 60 × 20 mm/)).toBeVisible()
  // UX audit 3 M9: the primary imports and goes straight on to Recreate operations
  await model.getByRole('button', { name: 'Import and recreate…' }).click()

  const list = page.getByRole('dialog', { name: 'Recreate operations · tray' })
  const ops = list.getByRole('region', { name: 'Suggested operations' })
  await expect(ops).toBeVisible({ timeout: 60_000 })
  await expect(ops.getByRole('checkbox')).toHaveCount(4)
  await expect(ops.getByRole('checkbox', { name: '1 · Outline profile' })).toBeChecked()
  await expect(ops.getByRole('checkbox', { name: '2 · Holes' })).toBeChecked()
  await expect(list.getByRole('region', { name: 'Not recreated (not 2.5D)' })).toHaveCount(0)
  // DF591: the suggestions are on the part before Add, with their findings
  await expect(list.getByRole('region', { name: 'Findings' })).toBeVisible({ timeout: 60_000 })
  await list.getByRole('button', { name: 'Add 4 operations' }).click()
  // DF546 (UX audit 3 M9): a done state: the count, the new operations' findings, Done
  await expect(list.getByText('4 operations added')).toBeVisible({ timeout: 60_000 })
  await expect(list.getByRole('region', { name: 'Findings' })).toBeVisible()
  await expect(list.getByRole('region', { name: 'Suggested operations' })).toHaveCount(0)
  await list.getByRole('button', { name: 'Done' }).click()
  await expect(list).toHaveCount(0)

  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  await expect(navigator.getByRole('button', { name: /^Pocket 2/ })).toBeVisible()
  // one undo takes the recreated operations (and their shapes) away; the reference stays
  await page.keyboard.press('ControlOrMeta+z')
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toHaveCount(0)
  await expect(navigator.getByRole('button', { name: /^Pocket 1/ })).toHaveCount(0)
  expect(dfyom.rendererErrors).toEqual([])
})

test('DF591: Recreate previews the suggestions on the part; Close leaves no trace @import @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await newPart(page, ['100', '60', '20'])
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await dragFile(page, TRAY_STEP)
  const model = page.getByRole('dialog', { name: 'Import tray.step' })
  await expect(model.getByRole('region', { name: 'Bodies' })).toBeVisible({ timeout: 60_000 })
  await model.getByRole('button', { name: 'Import and recreate…' }).click()
  const list = page.getByRole('dialog', { name: 'Recreate operations · tray' })
  await expect(list.getByRole('region', { name: 'Findings' })).toBeVisible({ timeout: 60_000 })
  await list.getByRole('button', { name: 'Close' }).click()
  await expect(list).toHaveCount(0)
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toHaveCount(0)
  await expect(navigator.getByRole('button', { name: /^Pocket/ })).toHaveCount(0)
  // the cancelled preview is discarded: Redo brings nothing back
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toHaveCount(0)
  expect(dfyom.rendererErrors).toEqual([])
})

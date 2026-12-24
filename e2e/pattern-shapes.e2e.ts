// DF1365: a drawing as the cell of a normal Pattern, in the built app. Add › Pattern, Cell › Shape ›
// Import drawing…: Fit to tool says what the tool leaves, in Design and in Plan; Cut › Outline cuts
// along the drawing with an owned Line; both planned and simulated (exported: shape-cells.test.ts).
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: df1365-<name>-dark.png.
// Doc: docs/modes/patterns.md#custom-shapes-df1365
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { PartDTO } from '../src/core/design/part.dto'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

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
  await expect(page.getByText('Updating…')).toBeHidden({ timeout: 30_000 })
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${SHOTS}/df1365-${name}-dark.png` })
}

/** A leaf with a vein cut out of it and a thin stem, and a dot beside it, 26 × 18 mm. */
const LEAF =
  '<svg xmlns="http://www.w3.org/2000/svg" width="26mm" height="18mm" viewBox="0 0 26 18">' +
  '<path id="leaf" fill-rule="evenodd" d="M 2 9 C 6 0 16 0 22 9 C 16 18 6 18 2 9 Z ' +
  'M 7 8.6 L 16 8.6 L 16 9.4 L 7 9.4 Z M 21.5 8.6 L 26 8.6 L 26 9.4 L 21.5 9.4 Z"/></svg>'

test('a drawing repeated by a pattern: fitted to the tool, then as outlines @design @import @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const path = join(dfyom.dataDir, 'leaf.svg')
  writeFileSync(path, LEAF)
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
      length: '150',
      width: '100',
      thickness: '12',
      material: { name: 'Birch plywood', class: 'sheetGood' },
    },
  })
  const mill = await call<{ id: string }>(page, 'library.tool.add', {
    values: {
      name: 'Flat 3',
      type: 'flatEndMill',
      diameter: '3',
      fluteLength: '12',
      overallLength: '45',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '400', y: '400', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'project.create', { name: 'Tray', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  const part = async () => (await call<{ part: PartDTO }>(page, 'design.part.get', { partId })).part
  const cell = async () => (await part()).features![0]!['cell'] as Record<string, unknown>
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menu').getByRole('menuitem', { name: 'Pattern', exact: true }).click()
  await expect(inspector.getByRole('heading', { name: 'Pattern 1' })).toBeVisible()

  // ── the cell: a part without shapes offers a new one or a drawing ───────────────────────
  await inspector.getByRole('combobox', { name: 'Cell', exact: true }).click()
  await page.getByRole('option', { name: 'Shape', exact: true }).click()
  await expect(inspector.getByRole('button', { name: 'New shape…' })).toBeVisible()
  await shoot(page, 'cell-empty')
  await inspector.getByRole('button', { name: 'Import drawing…' }).click()
  await page
    .getByRole('dialog', { name: 'Import SVG' })
    .getByRole('button', { name: 'Import', exact: true })
    .click()
  const report = page.getByRole('dialog', { name: /^Imported/ })
  await expect(report.getByText(/^Pattern 1 now repeats leaf/)).toBeVisible()
  await report.getByRole('button', { name: 'Close' }).click()
  await expect.poll(cell).toMatchObject({ kind: 'shape', shapeId: 'shape1' })
  const set = (args: object) =>
    call(page, 'design.pattern.update', { partId, featureId: 'pattern1', ...args })
  await set({ spacing: { gap: '4' }, margin: '4', depth: '2', lattice: 'square' })
  const tool = (operationId: string) =>
    call(page, 'design.operation.tool.set', {
      partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: mill.id },
    })

  // ── Fit to tool: what stays is one finding with its size ─────────────────────────────────
  await tool('pattern1_pocket')
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  await expect(inspector.getByText('Material left uncut').first()).toBeVisible()
  await shoot(page, 'fit-design')

  await call(page, 'project.apply')
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const inPlan = async (name: string) => {
    await page.getByRole('radio', { name: 'Plan', exact: true }).click()
    await expect(page.getByRole('radio', { name: 'Plan', exact: true })).toBeChecked()
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByRole('button', { name: /^Export/ })).toBeEnabled({
      timeout: 60_000,
    })
    await navigator
      .getByRole('button', { name: /^Pattern 1/ })
      .first()
      .click()
    await shoot(page, `${name}-plan`)
    await page.getByRole('radio', { name: 'Simulation', exact: true }).click()
    const bar = page.getByRole('group', { name: 'Simulation' })
    await bar.getByRole('radio', { name: 'Setup' }).click()
    await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
    await bar.getByRole('slider', { name: 'Time' }).press('End')
    await page.waitForTimeout(1500)
    await shoot(page, `${name}-simulation`)
    const { warnings } = await call<{
      warnings: { code: string; rule?: string; severity: string; params?: object }[]
    }>(page, 'plan.warning.list', { planId })
    expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
    return warnings
  }
  const fitted = await inPlan('fit')
  const rest = fitted.filter((w) => w.code === 'plan.restMaterial')
  expect(rest).toMatchObject([{ rule: 'cellsUncut', severity: 'warning' }])
  expect((rest[0]!.params as { area: number }).area).toBeGreaterThan(1)

  // ── Outline: the owned Line in the pocket's place, one undo step ─────────────────────────
  await page.getByRole('radio', { name: 'Design', exact: true }).click()
  // the pattern is still the selection
  await expect(inspector.getByRole('heading', { name: 'Pattern 1' })).toBeVisible()
  await inspector.getByRole('radio', { name: 'Outline' }).click()
  await expect.poll(cell).toMatchObject({ outline: true })
  await expect(inspector.locator('[data-pattern-readout]')).toContainText('of outline')
  await expect(inspector.getByRole('button', { name: /^Chamfer/ })).toBeHidden()
  await tool('pattern1_line')
  await viewport.focus()
  await page.keyboard.press('1')
  await shoot(page, 'outline-design')
  await call(page, 'project.apply')
  const lined = await inPlan('outline')
  expect(lined.filter((w) => w.code === 'plan.restMaterial')).toEqual([])
  expect(dfyom.rendererErrors).toEqual([])
})

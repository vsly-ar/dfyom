// DF1362: a laser mark and an engraved pattern follow the shapes of an SVG, picked from their own
// inspectors in the built app. Add › Mark › Shape › Import drawing…: the mark draws the logo as one
// shape and drags in the 3D view. Add › Engraved pattern in a part without a shape: Motif › Shapes ›
// Import drawing… takes the closed and the open shape, one is removed and added again.
// DF1364: a line-art logo of 200 and more open strokes and a few areas is one mark, dragged and
// planned, simulated, exported and run as one, with nothing milled beside it (DF1366).
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: df1362-<name>-dark.png.
// Docs: docs/modes/design-mark.md#ui, docs/modes/engraved-patterns.md#ui
import { writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { PartDTO } from '../src/core/design/part.dto'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { type AppFixture, expect, test } from './app.fixture'
import { runLaserOnly } from './laser-run'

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

/**
 * A line-art badge as a drawing program writes it, 80 × 50 mm: a filled sun with rays, three
 * hatched peaks, trees and water in open strokes, a filled star each side.
 */
function lineArt(): string {
  const f = (v: number) => v.toFixed(2)
  const strokes: string[] = []
  const line = (...p: number[][]) =>
    strokes.push(`M ${p.map(([x, y]) => `${f(x!)} ${f(y!)}`).join(' L ')}`)
  // the sun's rays
  for (let k = 0; k <= 16; k++) {
    const a = Math.PI + (k * Math.PI) / 16
    const [c, s] = [Math.cos(a), Math.sin(a)]
    const far = k % 2 === 0 ? 13 : 11
    line([40 + 8 * c, 20 + 8 * s], [40 + far * c, 20 + far * s])
  }
  // peaks: an outline and hatching down the right flank of each
  for (const [x, top, half] of [
    [22, 16, 14],
    [58, 14, 15],
    [40, 22, 11],
  ] as const) {
    const foot = top + half * 1.2
    line([x - half, foot], [x - half / 3, top + half * 0.5], [x, top], [x + half, foot])
    for (let k = 1; k < 14; k++) {
      const y = top + (k * (foot - top)) / 14
      const edge = x + ((y - top) * half) / (foot - top)
      line([edge, y], [edge - half * 0.09 * Math.min(k, 6), y + half * 0.12])
    }
  }
  // trees: a trunk and branches
  for (let i = 0; i < 9; i++) {
    const x = 10 + i * 7.5
    const top = 32 + (i % 3)
    line([x, top], [x, 41])
    for (let k = 1; k < 6; k++)
      for (const side of [-1, 1])
        line([x, top + k * 1.3], [x + side * k * 0.45, top + k * 1.3 + 0.9])
  }
  // water: rows of short waves
  for (let row = 0; row < 4; row++)
    for (let i = 0; i < 14 - row * 2; i++) {
      const [x, y] = [12 + row * 4 + i * 4, 43 + row * 2]
      strokes.push(`M ${f(x)} ${f(y)} q 0.9 -1.2 1.7 0 t 1.7 0`)
    }
  const star = (x: number, y: number) =>
    Array.from({ length: 10 }, (_, k) => {
      const [a, r] = [(k * Math.PI) / 5 - Math.PI / 2, k % 2 === 0 ? 2.6 : 1.1]
      return `${f(x + r * Math.cos(a))},${f(y + r * Math.sin(a))}`
    }).join(' ')
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="50mm" viewBox="0 0 80 50">' +
    `<circle cx="40" cy="14" r="5"/><polygon points="${star(5, 25)}"/><polygon points="${star(75, 25)}"/>` +
    `<g fill="none" stroke="#000" stroke-width="0.3">${strokes.map((d) => `<path d="${d}"/>`).join('')}</g></svg>`
  )
}

test('a line-art logo of open strokes and areas is one mark, etched alone to the end of a simulated run (DF1364, DF1366) @design @import @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  await dfyom.app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({
        canceled: false,
        filePath: `${dir}/logo.nc`,
      })) as typeof dialog.showSaveDialog
  }, dfyom.dataDir)
  const { page, part, inspector, add, choose, importIt } = await board(dfyom, lineArt())
  await add('Mark')
  await choose('Shape', 'Import drawing…')
  await importIt(/^Mark 1 now draws \d+ shapes as one\.$/)
  type Drawn = { shapeId: string; moreShapeIds?: string[]; center: { source: string }[] }
  const mark = async () => {
    const op = (await part()).operations[0]!
    return op.kind === 'mark' ? { fill: op.fill, shape: op.shape as unknown as Drawn } : null
  }
  const all = (await part()).shapes!.length
  expect(all).toBeGreaterThan(200)
  expect((await mark())!.shape.moreShapeIds).toHaveLength(all - 1)
  await expect(inspector.getByRole('combobox', { name: 'Shape', exact: true })).toHaveText(
    `${all} shapes`,
  )
  await inspector.getByRole('radio', { name: 'Fill' }).click()
  // the sun and the stars are one shape of areas, every other one a stroke
  await expect(inspector.getByText(`${all - 1} · traced`)).toBeVisible()
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  await page.waitForTimeout(600)
  await shoot(page, 'line-art-design')

  // one stroke out of the mark and back: the others stay where they are
  const list = inspector.getByRole('listbox', { name: 'Drawn shapes' })
  await list.focus()
  await page.keyboard.press('End')
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await mark())!.shape.moreShapeIds?.length).toBe(all - 2)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await mark())!.shape.moreShapeIds?.length).toBe(all - 1)

  // dragged by its middle: all of it moves
  const before = (await mark())!.shape.center.map((c) => c.source)
  const box = (await viewport.boundingBox())!
  await viewport.focus()
  await page.mouse.move(box.x + 40, box.y + box.height / 2)
  await page.keyboard.down('Control')
  const grip = page.locator('[data-op-grip="move"]')
  await expect(grip).toBeVisible()
  const g = (await grip.boundingBox())!
  const at = { x: g.x + g.width / 2, y: g.y + g.height / 2 }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 20, at.y + 8, { steps: 6 })
  await shoot(page, 'line-art-drag')
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect
    .poll(async () => (await mark())!.shape.center.map((c) => c.source))
    .not.toEqual(before)

  // Plan: one laser fill that traces the strokes too, generated without a finding of the laser
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Laser router',
      controller: 'grbl',
      travel: { x: '400', y: '400', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      laser: {
        name: 'IR 2 W',
        power: '2 W',
        wavelength: '1064',
        offset: { x: '-45', y: '2' },
        focusBelowNose: '45',
        focusDistance: '25',
        spotSize: '0.1',
        presets: [{ name: 'Marks', power: '60%', speed: '300', passes: 1 }],
      },
    },
  })
  const partId = (await part()).id
  await call(page, 'project.apply')
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  type Plan = { plan: { setups: { operations: { id: string }[] }[] } }
  const { plan } = await call<Plan>(page, 'plan.get', { planId })
  await call(page, 'plan.operation.update', {
    planId,
    planOperationId: plan.setups[0]!.operations[0]!.id,
    passes: [{ params: { laserPreset: 'Marks' } }],
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByRole('button', { name: /^Export/ })).toBeEnabled({ timeout: 60_000 })
  const { warnings } = await call<{ warnings: { code: string }[] }>(page, 'plan.warning.list', {
    planId,
  })
  expect(warnings.filter((w) => w.code === 'plan.laser')).toEqual([])
  await navigator
    .getByRole('button', { name: /^Mark 1/ })
    .first()
    .click()
  await page.waitForTimeout(600)
  await shoot(page, 'line-art-plan')
  // the simulation at the end of the setup: every stroke burnt
  await page.getByRole('radio', { name: 'Simulation', exact: true }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await bar.getByRole('radio', { name: 'Setup' }).click()
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  await bar.getByRole('slider', { name: 'Time' }).press('End')
  await page.waitForTimeout(1500)
  await shoot(page, 'line-art-simulation')

  // only etched, nothing milled: exported and run to its end (DF1366)
  await navigator.getByRole('button', { name: /^Export/ }).click()
  const exported = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(exported.getByRole('region', { name: 'Laser only' })).toContainText('logo-laser.nc')
  const laser = await readFile(join(dfyom.dataDir, 'logo-laser.nc'), 'utf8')
  expect(laser).toContain('(LASER FILE: zero X Y, and Z with the laser leg)')
  expect(laser.split('\n').length).toBeGreaterThan(1000)
  await exported.getByRole('button', { name: 'Close' }).click()
  await expect(exported).toBeHidden()
  const done = await runLaserOnly(page, planId)
  expect([done.removedVolume, done.findings]).toEqual([0, []])
  await shoot(page, 'line-art-run')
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

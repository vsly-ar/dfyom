// DF1359: a surface finish from Design to Plan's simulation in the real app: Add › Surface finish
// finishes the whole top of a 100 × 60 aluminium plate; Area gives it a shape and back; in Plan its
// one pass, Perlée, has the facing's end mill and its defaults, is generated and plays to its end.
// DF1360: the same finish brushed: its grain in Design, Press, force, spindle and test strip in Plan.
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: df1359-<name>-dark.png and df1360-<name>-dark.png at 1280×800.
// Doc: docs/modes/surface-finish.md
import type { Page } from '@playwright/test'
import type { PartDTO } from '../src/core/design/part.dto'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, homeAndWait, test } from './app.fixture'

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

async function capture(page: Page, name: string, id = 'df1359'): Promise<void> {
  if (SHOTS === undefined) return
  await page.evaluate(() =>
    (globalThis as unknown as Root).document.documentElement.setAttribute('data-theme', 'dark'),
  )
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${SHOTS}/${id}-${name}-dark.png` })
}

test('DF1359: Add › Surface finish in Design to its spots in Plan’s simulation @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'manual', minSpeed: '6000', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '1',
      toolMaterial: 'carbide',
    },
  })
  await call(page, 'project.create', { name: 'Dial', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Dial',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.4' })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const finish = async () =>
    (await call<{ part: PartDTO }>(page, 'design.part.get', { partId })).part.operations[1]

  // Design: Add › Surface finish, the whole faced top
  await page.keyboard.press('ControlOrMeta+1')
  await expect(page.getByRole('radio', { name: 'Design' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Surface finish' }).hover()
  await capture(page, 'add-menu')
  await page.getByRole('menuitem', { name: 'Surface finish' }).click()
  await expect
    .poll(finish)
    .toMatchObject({ kind: 'surfaceFinish', on: 'facing1.floor', finish: { kind: 'perlage' } })
  await expect(inspector.getByRole('heading', { name: 'Surface finish 1' })).toBeVisible()
  // no depth, no tool; its face and its area
  await expect(inspector.getByText('Tool', { exact: true })).toHaveCount(0)
  await expect(inspector.getByText('Depth', { exact: true })).toHaveCount(0)
  await expect(inspector.getByRole('radio', { name: 'Whole face' })).toBeChecked()
  await capture(page, 'design')

  // Area › Shape: a rectangle of half the face, with a pocket's shape picker; and back
  await inspector.getByRole('radio', { name: 'Shape' }).click()
  await expect
    .poll(finish)
    .toMatchObject({ shape: { kind: 'rectangle', length: { source: '50 mm' } } })
  const picker = inspector.getByRole('combobox', { name: 'Shape', exact: true })
  await picker.click()
  await page.getByRole('option', { name: 'Circle' }).click()
  await expect.poll(finish).toMatchObject({ shape: { kind: 'circle' } })
  await expect(page.getByText('Evaluation failed')).toHaveCount(0)
  await capture(page, 'design-shape')
  await inspector.getByRole('radio', { name: 'Whole face' }).click()
  await expect.poll(async () => 'shape' in ((await finish()) ?? {})).toBe(false)
  await call(page, 'project.apply')
  type Listed = { warnings: { code: string }[]; evaluation: string }
  const listed = () => call<Listed>(page, 'design.warning.list', { partId })
  await expect.poll(async () => (await listed()).evaluation, { timeout: 60_000 }).toBe('done')
  expect((await listed()).warnings.map((w) => w.code)).toEqual([])

  // Plan: its one pass, the facing's tool, the defaults
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const row = navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Surface finish 1/ })
  await expect(row).toContainText('Flat 6')
  await row.click()
  const passes = inspector.getByRole('list', { name: 'Passes of the operation' })
  await expect(passes.getByRole('button')).toHaveCount(1)
  await expect(passes.getByRole('checkbox', { name: 'Perlée on' })).toBeDisabled()
  // the one Tool is the pass's
  await expect(inspector.getByText('Tool', { exact: true })).toHaveCount(1)
  await expect(inspector.getByText('No fitting tool')).toHaveCount(0)
  await expect(inspector.getByRole('button', { name: 'Add pass' })).toHaveCount(0)
  type Row = { id: string; strategy: Record<string, unknown>; feeds: Record<string, unknown> }
  const made = async () =>
    (await call<{ operations: Row[] }>(page, 'plan.operation.list', { planId })).operations.find(
      (o) => o.id.endsWith('_perlee'),
    )
  await expect
    .poll(async () => (await made())?.strategy)
    .toMatchObject({ spot: 12, pitch: 6, depthMax: 0.05 })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('No toolpath')).toHaveCount(0)
  await expect(inspector.locator('[data-decor-feeds="perlee"]')).toBeVisible()
  await capture(page, 'plan')
  const { toolpath } = await call<{
    toolpath: { stats: { estimatedSeconds: number } }
  }>(page, 'plan.toolpath.get', { planId, planOperationId: (await made())!.id })
  console.log(
    `DF1359 100 x 60 mm: ${(toolpath.stats.estimatedSeconds / 60).toFixed(1)} min, feeds ${JSON.stringify((await made())!.feeds)}`,
  )

  // the simulation plays the whole setup to its end, the spots on the face
  await page
    .getByRole('radiogroup', { name: 'Canvas view' })
    .getByRole('radio', { name: 'Simulation' })
    .click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  const time = bar.getByTestId('plan-sim-time')
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${total} / ${total}`)
  await page.waitForTimeout(1000)
  await capture(page, 'simulation')

  // DF1359 b: Spot › Touch: its own depth, a dwell instead of the spot's Ø; one print per spot
  const view = page.getByRole('radiogroup', { name: 'Canvas view' })
  await view.getByRole('radio', { name: 'Drawing' }).click()
  const spot = inspector.getByRole('radiogroup', { name: 'Spot', exact: true })
  await expect(spot.getByRole('radio', { name: 'Swirl' })).toBeChecked()
  await expect(inspector.getByRole('combobox', { name: 'Spot Ø' })).toBeVisible()
  await expect(inspector.getByRole('textbox', { name: 'Dwell, s' })).toHaveCount(0)
  await spot.getByRole('radio', { name: 'Touch' }).click()
  await expect
    .poll(async () => (await made())?.strategy)
    .toMatchObject({ spotMotion: 'touch', spot: 6, pitch: 3, depthMax: 0.02, dwell: 0.3 })
  await expect(inspector.getByRole('combobox', { name: 'Spot Ø' })).toHaveCount(0)
  await expect(inspector.getByText('Dwell, s', { exact: true })).toBeVisible()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  await expect(page.getByText('Updating…')).toBeHidden({ timeout: 60_000 })
  await capture(page, 'touch-plan', 'df1359b')
  await view.getByRole('radio', { name: 'Simulation' }).click()
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  const all = ((await time.textContent()) ?? '').split(' / ')[1]!
  expect(all).not.toBe(total)
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${all} / ${all}`)
  await page.waitForTimeout(1000)
  await capture(page, 'touch-simulation', 'df1359b')
  expect(dfyom.rendererErrors).toEqual([])
})

test('DF1360: a brushed finish from the brush in the library to the run’s pre-flight @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const shot = (name: string) => capture(page, name, 'df1360')
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'manual', minSpeed: '6000', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Brush 12',
      type: 'brush',
      diameter: '12',
      shankDiameter: '6',
      fluteLength: '20',
      overallLength: '60',
      wire: 'stainless',
      wireDiameter: '0.15',
      maxSpeed: '15000',
    },
  })
  await call(page, 'project.create', { name: 'Panel', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Panel',
    stockLibraryItemId: stock.id,
  })
  const { operationId } = await call<{ operationId: string }>(page, 'design.surfaceFinish.add', {
    partId,
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const finish = async () =>
    (await call<{ part: PartDTO }>(page, 'design.part.get', { partId })).part.operations.find(
      (o) => o.id === operationId,
    )

  // Design: Brushed instead of Perlage, and the direction of its grain
  await page.keyboard.press('ControlOrMeta+1')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: /^Surface finish 1/ }).click()
  await expect(inspector.getByRole('radio', { name: 'Perlage' })).toBeChecked()
  await expect(inspector.getByRole('combobox', { name: 'Angle' })).toHaveCount(0)
  await inspector.getByRole('radio', { name: 'Brushed' }).click()
  await expect.poll(finish).toMatchObject({ finish: { kind: 'brushed', angle: { source: '0°' } } })
  const angle = inspector.getByRole('combobox', { name: 'Angle' })
  await angle.fill('90')
  await angle.press('Enter')
  await expect.poll(finish).toMatchObject({ finish: { angle: { source: '90' } } })
  await shot('design')
  await angle.fill('0')
  await angle.press('Enter')
  await expect.poll(finish).toMatchObject({ finish: { angle: { source: '0' } } })
  await call(page, 'project.apply')

  // Plan: the brush, its defaults, the force; the spindle off
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  await page.getByRole('radio', { name: 'Plan', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const row = navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Surface finish 1/ })
  await expect(row).toContainText('Brush 12')
  await row.click()
  type Row = { id: string; strategy: Record<string, unknown>; feeds: Record<string, unknown> }
  const made = async () =>
    (await call<{ operations: Row[] }>(page, 'plan.operation.list', { planId })).operations.find(
      (o) => o.id.endsWith('_brush'),
    )
  await expect
    .poll(async () => (await made())?.strategy)
    .toMatchObject({ press: 2, spacing: 6, pattern: 'oneWay', testStrip: 'off' })
  await expect(inspector.getByRole('combobox', { name: 'Press' })).toBeVisible()
  await expect(inspector.getByRole('combobox', { name: 'Spacing' })).toBeVisible()
  await expect(inspector.locator('[data-brush-force]')).toHaveText(/^≈ \d+–\d+ N$/)
  const spindle = inspector.getByRole('radiogroup', { name: 'Spindle', exact: true })
  await expect(spindle.getByRole('radio', { name: 'Off' })).toBeChecked()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  await expect(page.getByRole('region', { name: 'Drawing sheet' })).toBeVisible()
  await expect(inspector.getByText('Spindle speed out of range')).toHaveCount(0)
  await expect(page.locator('image[href]').first()).toBeAttached()
  await shot('plan')
  const seconds = async () =>
    (
      await call<{ toolpath: { stats: { estimatedSeconds: number } } }>(page, 'plan.toolpath.get', {
        planId,
        planOperationId: (await made())!.id,
      })
    ).toolpath.stats.estimatedSeconds
  console.log(`DF1360 100 x 60 mm, one way: ${((await seconds()) / 60).toFixed(2)} min`)
  await spindle.scrollIntoViewIfNeeded()
  await shot('plan-feeds')

  // the spindle on: half the brush's max speed, and off again
  await spindle.getByRole('radio', { name: 'On' }).click()
  await expect.poll(async () => JSON.stringify((await made())?.feeds)).toContain('7500')
  await shot('plan-spindle-on')
  await spindle.getByRole('radio', { name: 'Off' }).click()
  await expect.poll(async () => JSON.stringify((await made())?.feeds)).not.toContain('7500')

  // the test strip, and zigzag
  const strip = inspector.getByRole('radiogroup', { name: 'Test strip' })
  await strip.getByRole('radio', { name: 'On' }).click()
  await expect.poll(async () => (await made())?.strategy['testStrip']).toBe('on')
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  await expect(inspector.locator('[data-brush-presses]')).toHaveText('1 · 2 · 3 · 5 mm')
  await expect(inspector.getByRole('combobox', { name: 'Press' })).toHaveCount(0)
  await shot('plan-strip')
  await strip.getByRole('radio', { name: 'Off' }).click()
  const id = (await made())!.id.replace(/_brush$/, '')
  const pattern = async (v: string) => {
    await call(page, 'plan.operation.update', {
      planId,
      planOperationId: id,
      passes: [{ type: 'brush', params: { pattern: v } }],
    })
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  }
  await pattern('zigzag')
  console.log(`DF1360 100 x 60 mm, zigzag: ${((await seconds()) / 60).toFixed(2)} min`)
  await pattern('oneWay')

  // the simulation: the grain on the face, nothing cut
  await page
    .getByRole('radiogroup', { name: 'Canvas view' })
    .getByRole('radio', { name: 'Simulation' })
    .click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await page.waitForTimeout(1000)
  await shot('simulation')

  // Library: the brush's own fields, no flutes
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  await lib.setViewportSize({ width: 1100, height: 760 })
  await lib
    .getByRole('grid', { name: 'Tools' })
    .getByRole('row', { name: /Brush 12/ })
    .click()
  const editor = lib.getByRole('region', { name: 'Item editor' })
  await expect(editor.getByText('Bristle length', { exact: true }).first()).toBeVisible()
  await expect(editor.getByText('Flute count', { exact: true })).toHaveCount(0)
  await capture(lib, 'library', 'df1360')
  await lib.close()

  // Run: the pre-flight asks for eye protection
  await page.getByRole('radio', { name: 'Run', exact: true }).click()
  await call(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 20,
    prepare: true,
  })
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await inspector.getByRole('button', { name: 'Start run' }).click()
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.locator('[data-brush-eyes]')).toBeVisible()
  await preflight.locator('[data-brush-eyes]').scrollIntoViewIfNeeded()
  await shot('preflight')

  // and the simulated machine runs it to its end with the spindle standing still
  const go = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(go).toBeEnabled({ timeout: 30_000 })
  await go.click()
  const waits = page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const status = () =>
    call<{ spindle: number; lastRun?: { outcome: string } }>(page, 'run.status.get')
  await expect
    .poll(
      async () => {
        const s = await status()
        expect(s.spindle).toBe(0)
        if (await waits.isVisible()) {
          await shot('stop-spindle')
          await waits.getByRole('button', { name: GO_ON }).click()
        }
        return s.lastRun?.outcome
      },
      { timeout: 120_000 },
    )
    .toBe('done')
  await shot('run')
  expect(dfyom.rendererErrors).toEqual([])
})

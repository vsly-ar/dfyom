// FP1 (DF1356) in the built app: a facing's finish pattern is Crosshatch, chosen by its picture in
// the facing's own parameters; the toolpath is generated and shown, and the simulated stock comes
// out. Then its floor pass gets an end mill of its own. Windows stay hidden (app.fixture.ts).
// With DFYOM_SHOTS=<dir> it writes dark review shots there.
// Doc: docs/modes/covering-finish.md
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const endMill = (name: string, diameter: string) => ({
  values: {
    name,
    type: 'flatEndMill',
    diameter,
    fluteLength: '15',
    overallLength: '50',
    fluteCount: '1',
    toolMaterial: 'carbide',
  },
})

/** A 100 × 60 plate in 6061 faced 0.4 mm, or with a 3 mm tray round an island. */
async function facedPlan(page: Page, pocketed = false): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  await call('library.tool.add', endMill('Flat 6', '6'))
  await call('library.tool.add', endMill('Flat 4', '4'))
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '2000', y: '2000', z: '600' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Crosshatch', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  if (pocketed) {
    const { shapeId } = await call<{ shapeId: string }>('design.shape.add', {
      partId,
      name: 'Tray',
      items: [
        {
          kind: 'rectangle',
          op: 'add',
          center: ['0', '0'],
          length: '76',
          width: '44',
          cornerRadius: '5',
        },
        { kind: 'circle', op: 'subtract', center: ['-12', '0'], diameter: '14' },
      ],
    })
    await call('design.pocket.add', {
      partId,
      shape: { kind: 'named', shapeId, center: ['50', '30'] },
      depth: '3',
    })
  } else await call('design.facing.add', { partId, depth: '0.4' })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

async function shot(page: Page, name: string, of?: Locator): Promise<void> {
  if (SHOTS === undefined) return
  await page.mouse.move(2, 400)
  await page.waitForTimeout(600)
  await (of ?? page).screenshot({ path: `${SHOTS}/${name}.png` })
}

test('FP1: a facing finished in Crosshatch, then with a floor tool of its own @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1400, height: 1000 })
  await page.evaluate(() =>
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: 'dark' }),
  )
  const planId = await facedPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await dock.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Facing 1/ })
    .click()

  // ── the pattern by its picture, in the facing's own parameters ─────────────────────────────
  const facing = dock.getByRole('region', { name: 'Facing', exact: true })
  const patterns = facing.getByRole('radiogroup', { name: 'Finish pattern' })
  await expect(patterns.getByRole('radio', { name: 'Lines' })).toBeChecked()
  await patterns.scrollIntoViewIfNeeded()
  await shot(page, 'fp1-pattern-choice')
  await patterns.getByRole('radio', { name: 'Crosshatch' }).click()
  await expect(patterns.getByRole('radio', { name: 'Crosshatch' })).toBeChecked()
  const floor = dock.getByRole('region', { name: 'Floor', exact: true })
  const angle = floor.getByLabel('Angle', { exact: true }).and(floor.locator('input'))
  await expect(angle).toHaveValue('45°')
  await angle.scrollIntoViewIfNeeded()
  await shot(page, 'fp1-fields')

  // ── generated without a finding, drawn, and cut to the end in the simulation ───────────────
  const generate = async () => {
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  }
  await generate()
  const { warnings } = await bridgeCall<{ warnings: { severity: string; message: string }[] }>(
    page,
    'plan.warning.list',
    { planId },
  )
  expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: '3D' }).click()
  await shot(page, 'fp1-3d')
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  await expect(page.getByRole('region', { name: 'Drawing sheet' })).toBeVisible()
  await shot(page, 'fp1-drawing')
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await shot(page, 'fp1-simulation')

  // ── the floor pass's own tool: one tool run more ───────────────────────────────────────────
  await dock
    .getByRole('list', { name: 'Passes of the operation' })
    .getByRole('button', { name: /^Floor/ })
    .click()
  const tool = floor.getByRole('combobox', { name: 'Floor tool' })
  await expect(tool).toHaveText('Operation’s tool')
  const own = dock.getByRole('button', { name: /^Floor, (Flat \d)/ })
  const used = (await own.getAttribute('aria-label')) ?? ''
  const other = used.includes('Flat 6') ? 'Flat 4' : 'Flat 6'
  await tool.click()
  await page.getByRole('option', { name: other }).click()
  await expect(tool).toHaveText(other)
  await expect(
    floor.getByLabel('Stickout', { exact: true }).and(floor.locator('input')),
  ).toBeVisible()
  await generate()
  const { operations } = await bridgeCall<{ operations: { id: string }[] }>(
    page,
    'plan.operation.list',
    { planId },
  )
  expect(operations.some((o) => o.id.endsWith('_floor'))).toBe(true)
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  await shot(page, 'fp1-own-tool')
  expect(dfyom.rendererErrors).toEqual([])
})

test('FP2, FP3: the same facing finished in Rings, then in Outline rings @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1400, height: 1000 })
  await page.evaluate(() =>
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: 'dark' }),
  )
  const planId = await facedPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await dock.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Facing 1/ })
    .click()
  const patterns = dock
    .getByRole('region', { name: 'Facing', exact: true })
    .getByRole('radiogroup', { name: 'Finish pattern' })
  const floor = dock.getByRole('region', { name: 'Floor', exact: true })
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })

  for (const [pattern, field, shown] of [
    ['Rings', 'Centre X', 'fp2'],
    ['Outline rings', 'Morph', 'fp3'],
  ] as const) {
    await canvas.getByRole('radio', { name: '3D' }).click()
    await patterns.getByRole('radio', { name: pattern, exact: true }).click()
    await expect(patterns.getByRole('radio', { name: pattern, exact: true })).toBeChecked()
    const own = floor.getByLabel(field, { exact: true }).and(floor.locator('input'))
    await expect(own).toBeVisible()
    await patterns.scrollIntoViewIfNeeded()
    await shot(page, `${shown}-choice`)
    await own.scrollIntoViewIfNeeded()
    await shot(page, `${shown}-fields`, floor)
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
    const { warnings } = await bridgeCall<{ warnings: { severity: string }[] }>(
      page,
      'plan.warning.list',
      { planId },
    )
    expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
    await shot(page, `${shown}-3d`)
    await canvas.getByRole('radio', { name: 'Simulation' }).click()
    const bar = page.getByRole('group', { name: 'Simulation' })
    await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
    await bar.getByRole('slider', { name: 'Time' }).focus()
    await page.keyboard.press('End')
    await shot(page, `${shown}-simulation`)
  }
  expect(dfyom.rendererErrors).toEqual([])
})

test('FP6: a pattern stops at a clamp, a contour goes round it @plan', async ({ dfyom }) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1400, height: 1000 })
  await page.evaluate(() =>
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: 'dark' }),
  )
  const planId = await facedPlan(page)
  const { plan } = await bridgeCall<{ plan: { setups: { id: string }[] } }>(page, 'plan.get', {
    planId,
  })
  await bridgeCall(page, 'plan.workholding.set', {
    planId,
    setupId: plan.setups[0]!.id,
    items: [
      {
        kind: 'toeClamp',
        edge: 'uMin',
        at: '12',
        width: '14',
        grip: '10',
        reach: '15',
        top: '3',
      },
    ],
  })
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await dock.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Facing 1/ })
    .click()
  const patterns = dock
    .getByRole('region', { name: 'Facing', exact: true })
    .getByRole('radiogroup', { name: 'Finish pattern' })
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  for (const [pattern, shown] of [
    ['Crosshatch', 'fp6-crosshatch'],
    ['Outline rings', 'fp6-outline'],
  ] as const) {
    await canvas.getByRole('radio', { name: '3D' }).click()
    await patterns.getByRole('radio', { name: pattern, exact: true }).click()
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
    const { warnings } = await bridgeCall<{ warnings: { severity: string; code: string }[] }>(
      page,
      'plan.warning.list',
      { planId },
    )
    expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
    // what stays under the clamp is said
    expect(warnings.map((w) => w.code)).toContain('plan.workholding.unmachined')
    await shot(page, `${shown}-3d`)
    await canvas.getByRole('radio', { name: 'Simulation' }).click()
    const bar = page.getByRole('group', { name: 'Simulation' })
    await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
    await bar.getByRole('slider', { name: 'Time' }).focus()
    await page.keyboard.press('End')
    await shot(page, `${shown}-simulation`)
  }
  expect(dfyom.rendererErrors).toEqual([])
})

test('FP6: the floor of a pocket with an island in a pattern @plan', async ({ dfyom }) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1400, height: 1000 })
  await page.evaluate(() =>
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: 'dark' }),
  )
  const planId = await facedPlan(page, true)
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await dock.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Pocket 1/ })
    .click()
  const patterns = dock
    .getByRole('region', { name: 'Clearing', exact: true })
    .getByRole('radiogroup', { name: 'Finish pattern' })
  await expect(patterns.getByRole('radio', { name: 'Offset', exact: true })).toBeChecked()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  for (const [pattern, shown] of [
    ['Crosshatch', 'pocket-crosshatch'],
    ['Rings', 'pocket-rings'],
    ['Outline rings', 'pocket-outline'],
  ] as const) {
    await canvas.getByRole('radio', { name: '3D' }).click()
    await patterns.getByRole('radio', { name: pattern, exact: true }).click()
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
    const { warnings } = await bridgeCall<{ warnings: { severity: string }[] }>(
      page,
      'plan.warning.list',
      { planId },
    )
    expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
    await shot(page, `${shown}-3d`)
    await canvas.getByRole('radio', { name: 'Simulation' }).click()
    const bar = page.getByRole('group', { name: 'Simulation' })
    await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
    await bar.getByRole('slider', { name: 'Time' }).focus()
    await page.keyboard.press('End')
    await shot(page, `${shown}-simulation`)
  }
  expect(dfyom.rendererErrors).toEqual([])
})

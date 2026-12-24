// DF1374: the panels of a later tile, in the real app window. A sheet tiled in three with a roughed
// pocket, a roughed chamfer, hex recesses and a decorative finish: tile 2 selected (its lowered links
// once blanked the window), its copy of the pocket with the passes, the drawing and the simulation
// of that tile, and an edit there that is tile 1's too.
// Windows stay hidden (fixture). Selectors are roles and accessible names.
// Docs: docs/modes/tiling.md#ui, docs/conventions/testing.md#end-to-end
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

interface Plan {
  setups: { id: string; operations: { id: string; designOperationIds: string[] }[] }[]
}

/** A sheet over three tiles: a pocket (roughing, raster) with a chamfer (roughing), hex recesses. */
async function tiledPlan(page: Page) {
  const tool = async (values: object) =>
    (await call<{ id: string }>(page, 'library.tool.add', { values })).id
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '200',
      width: '120',
      thickness: '12',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const preset = (o: object) => ({
    name: 'Alu',
    materialClass: 'aluminum',
    spindleSpeed: '18000',
    feedRate: '1200',
    plungeRate: '300',
    stepdown: '1.5',
    stepover: '3',
    ...o,
  })
  const mill = {
    type: 'flatEndMill',
    overallLength: '60',
    fluteCount: '2',
    toolMaterial: 'carbide',
  }
  await tool({ ...mill, name: 'Flat 6', diameter: '6', fluteLength: '20', presets: [preset({})] })
  await tool({
    ...mill,
    name: 'Flat 2',
    diameter: '2',
    fluteLength: '8',
    presets: [preset({ stepdown: '0.5', stepover: '0.8' })],
  })
  const big = await tool({
    ...mill,
    name: 'Flat 12',
    diameter: '12',
    fluteLength: '25',
    presets: [preset({ stepover: '6' })],
  })
  await tool({
    name: 'Drill 5.5',
    type: 'drill',
    diameter: '5.5',
    pointAngle: '118',
    fluteLength: '40',
    overallLength: '80',
    fluteCount: '2',
    toolMaterial: 'carbide',
    presets: [
      {
        name: 'Alu',
        materialClass: 'aluminum',
        spindleSpeed: '6000',
        plungeRate: '200',
        feedRate: '200',
      },
    ],
  })
  await tool({
    name: 'V-bit 90',
    type: 'chamferMill',
    diameter: '12',
    angle: '90',
    fluteLength: '8',
    overallLength: '50',
    fluteCount: '2',
    toolMaterial: 'carbide',
    presets: [preset({ stepdown: undefined, stepover: undefined })],
  })
  await tool({
    name: 'Ball 6',
    type: 'ballEndMill',
    diameter: '6',
    fluteLength: '20',
    overallLength: '60',
    fluteCount: '2',
    toolMaterial: 'carbide',
    presets: [preset({ stepdown: '1', stepover: '0.6' })],
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Small router',
      controller: 'grbl',
      travel: { x: '120', y: '300', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'project.create', { name: 'Tray', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['100', '45'],
      length: '160',
      width: '40',
      cornerRadius: '6.5',
    },
    depth: '4',
  })
  await call(page, 'design.chamfer.add', { partId, edgeOf: 'pocket1', width: '3' })
  for (const x of ['20', '100', '180'])
    await call(page, 'design.hole.add', {
      partId,
      center: [x, '95'],
      fastener: 'M5',
      type: 'hexRecess',
    })
  await call(page, 'project.apply')
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const plan = async () => (await call<{ plan: Plan }>(page, 'plan.get', { planId })).plan
  const first = (await plan()).setups[0]!
  await call(page, 'plan.setup.update', { planId, setupId: first.id, tiling: { overlap: '50' } })
  const of = async (d: string) =>
    (await plan()).setups[0]!.operations.find((o) => o.designOperationIds.includes(d))!.id
  await call(page, 'plan.operation.update', {
    planId,
    planOperationId: await of('pocket1'),
    passes: [{ type: 'rough', tool: big }, { type: 'raster' }],
  })
  await call(page, 'plan.operation.update', {
    planId,
    planOperationId: await of('chamfer1'),
    passes: [{ type: 'rough', tool: big }],
  })
  return planId
}

test('DF1374: a later tile: selected, shown, simulated and edited @plan', async ({ dfyom }) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await tiledPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // tile 2 selected: the window is still there
  await navigator
    .getByRole('list', { name: 'Setups in machining order' })
    .getByRole('button', { name: /^2\. Top, tile 2/ })
    .click({ position: { x: 64, y: 12 } })
  await expect(inspector).toContainText('Follows tile 1')
  await expect(page.getByRole('region', { name: '3D viewport' })).toBeVisible()
  expect(errors).toEqual([])

  // its copy of the pocket, with tile 1's passes
  const rows = (name: RegExp) =>
    navigator
      .getByRole('list', { name })
      .getByRole('button', { name: /^Pocket 1/ })
      .first()
  await rows(/^Plan operations of .*tile 2/).click()
  await expect(inspector.getByText('Follows tile 1')).toBeVisible()
  const passes = inspector.getByRole('list', { name: 'Passes of the operation' })
  await passes.getByRole('button', { name: /^Roughing/ }).click()

  // the drawing is this tile's, with the roughing's toolpath
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  await expect(page.getByText('Top, tile 2', { exact: true }).last()).toBeVisible()
  await expect(page.getByText('No toolpath')).toHaveCount(0)
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/tile-panel.png` })

  // the simulation of the pass: this tile's time, as its stats say, not tile 1's
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await bar.getByRole('radio', { name: 'Pass' }).click()
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
  await expect(page.getByTestId('plan-sim-pass-now')).toContainText('Pocket 1 · Roughing')
  const time = page.getByTestId('plan-sim-time')
  const second = await time.innerText()

  // an edit here is an edit in tile 1
  const leave = inspector.getByLabel('Stock to leave, walls', { exact: true })
  await leave.fill('0.4 mm')
  await leave.press('Enter')
  await rows(/^Plan operations of Top(?!, tile)/).click()
  await passes.getByRole('button', { name: /^Roughing/ }).click()
  await expect(leave).toHaveValue('0.4 mm')
  await expect(inspector.getByText('Follows tile 1')).toHaveCount(0)
  await expect(time).not.toHaveText(second)
  expect(errors).toEqual([])
})

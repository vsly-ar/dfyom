// DF614: the Simulation view's tool marker is the playhead operation's tool in the built app, hidden
// like every window: a faced block with a round pocket (Flat 6), a chamfer on its edge (V-bit 90°)
// and an engraved arc (Ball 6); each scope played half way, the view zoomed in on the tool. With
// DFYOM_TOOL3D_SHOTS=<dir> it writes the review captures (tool3d-flat, tool3d-vbit, tool3d-ball).
// Doc: docs/conventions/ui.md#tool-shape-df614-df615
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_TOOL3D_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const PRESETS = [
  {
    name: 'Walnut',
    materialClass: 'hardwood',
    spindleSpeed: '18000',
    feedRate: '1500',
    plungeRate: '400',
    stepdown: '2',
    stepover: '2',
  },
]

/** The block, the three tools, the design and its plan. */
async function toolPlan(page: Page): Promise<{ planId: string; ball: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  const tool = (values: object) =>
    call<{ id: string }>('library.tool.add', {
      values: { fluteCount: '2', toolMaterial: 'carbide', presets: PRESETS, ...values },
    })
  await tool({
    name: 'Flat 6',
    type: 'flatEndMill',
    diameter: '6',
    fluteLength: '20',
    overallLength: '60',
    maxStickout: '28',
  })
  const ball = await tool({
    name: 'Ball 6',
    type: 'ballEndMill',
    diameter: '6',
    fluteLength: '18',
    overallLength: '60',
    maxStickout: '26',
  })
  await tool({
    name: 'V-bit 90 × 10',
    type: 'chamferMill',
    diameter: '10',
    angle: '90',
    fluteLength: '5',
    overallLength: '45',
    shankDiameter: '6',
    maxStickout: '20',
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      holder: { preset: 'er11' },
    },
  })
  await call('project.create', { name: 'Tool shapes', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Cup',
    stockLibraryItemId: stock.id,
  })
  await call('design.facing.add', { partId, depth: '0.5' })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'circle', center: ['30', '30'], diameter: '24' },
    depth: '6',
  })
  await call('design.chamfer.add', { partId, edgeOf: 'pocket1', width: '1.5', angle: '90' })
  // an engraved arc: cut with the ball end mill (a line takes ball end mills)
  await call('design.line.add', {
    partId,
    paths: [{ arc: { start: ['60', '20'], through: ['75', '42'], end: ['90', '20'] } }],
    depth: '1.5',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { planId, ball: ball.id }
}

const rowsOf = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('list', { name: 'Plan operations in machining order' })
    .locator(':scope > li > button')

async function generate(page: Page): Promise<void> {
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
}

/** The row's operation simulated, the playhead at `at` of the scope, zoomed in; a capture. */
async function playTo(page: Page, row: RegExp, at: number, name: string): Promise<void> {
  await rowsOf(page).filter({ hasText: row }).first().click()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
  const slider = bar.getByRole('slider', { name: 'Time' })
  // to the end, then back by Page Down; again while a new scope's job still lays (it starts at 0)
  await expect(async () => {
    await expect(bar).toHaveAttribute('data-status', 'ready')
    await slider.focus()
    await page.keyboard.press('End')
    // the bar's step: 0.1 % of the time, at least 0.01 s (SimulationBar); Shift+← is ten (SV2:
    // Page Down jumps to the next mark)
    const max = Number(await slider.getAttribute('aria-valuemax'))
    const page10 = 10 * Math.max(max / 1000, 0.01)
    for (let i = 0; i < Math.round(((1 - at) * max) / page10); i++)
      await page.keyboard.press('Shift+ArrowLeft')
    await expect(bar.getByTestId('plan-sim-time')).not.toHaveText(/^0:00 \//, { timeout: 1000 })
  }).toPass({ timeout: 30_000 })
  // the view zoomed towards the stock (the tool stands over its middle)
  const view = page.getByRole('region', { name: '3D viewport' })
  await view.getByRole('button', { name: 'Zoom in' }).click()
  await page.mouse.move(1, 1)
  await page.waitForTimeout(800)
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/tool3d-${name}.png` })
  await view.getByRole('button', { name: 'Fit' }).click()
}

test('DF614: the simulated tool is the operation’s – flat end mill, V-bit, ball end mill @plan', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { planId, ball } = await toolPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  // the engraved arc on the ball end mill
  const { plan } = await bridgeCall<{
    plan: { setups: { operations: { id: string; designOperationIds: string[] }[] }[] }
  }>(page, 'plan.get', { planId })
  const arc = plan.setups
    .flatMap((s) => s.operations)
    .find((o) => o.designOperationIds[0] === 'line1')!
  await bridgeCall(page, 'plan.tool.assign', {
    planId,
    planOperationId: arc.id,
    toolLibraryItemId: ball,
  })
  await generate(page)

  await playTo(page, /^Pocket 1/, 0.5, 'flat')
  await playTo(page, /^Chamfer 1/, 0.4, 'vbit')

  await playTo(page, /^Line 1/, 0.5, 'ball')
  expect(errors).toEqual([])
})

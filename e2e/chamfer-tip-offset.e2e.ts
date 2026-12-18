// The V-bit chamfer's Tip offset (hardening DF886) in the built app, hidden like every window: a
// pocket's rim chamfered 1 × 45° on a 2 mm deep pocket shows Tip offset 0.5 mm (the default) in
// the chamfer pass; a 1.2 mm deep pocket leaves 0.2 mm of air under the bevel, so the field shows
// 0.2 mm. With DFYOM_DF886_SHOTS=<dir> it writes one capture of the field (1280 × 800).
// Doc: docs/modes/edge-chamfers.md#tip-offset-df886
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_DF886_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A pine board with a `depth` deep pocket whose rim is chamfered 1 × 45°, a V-bit, the plan. */
async function chamferPlan(page: Page, depth: string): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Pine board',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '12',
      material: { name: 'Pine', class: 'softwood' },
    },
  })
  for (const values of [
    {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '22',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
    {
      name: 'V-bit 90° × 6',
      type: 'chamferMill',
      diameter: '6',
      angle: '90',
      fluteLength: '8',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  ])
    await call('library.tool.add', { values })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router 3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '800' },
      rigidity: 'hobby',
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Tip offset', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['60', '40'],
      length: '60',
      width: '40',
      cornerRadius: '4',
    },
    depth,
  })
  await call('design.chamfer.add', { partId, edgeOf: 'pocket1', width: '1' })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

/** Plan mode, Chamfer 1 selected, its chamfer pass open in the dock. */
async function chamferPass(page: Page): Promise<Locator> {
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Chamfer 1/ }).click()
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: /^Passes/ }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await passes.getByRole('button', { name: /^Chamfer/ }).click()
  return dock.getByRole('region', { name: 'Chamfer' })
}

test('DF886: the chamfer pass shows Tip offset, 0.5 mm by default @plan', async ({ dfyom }) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await chamferPlan(page, '2')
  const pass = await chamferPass(page)
  const field = pass.getByLabel('Tip offset', { exact: true })
  await expect(field).toBeVisible()
  await expect(field).toHaveValue(/^0\.5\b/)
  if (SHOTS !== undefined) {
    await page.mouse.move(1, 1)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/df886-tip-offset-light.png` })
  }
})

test('DF886: a pocket floor 0.2 mm under the bevel makes it 0.2 mm @plan', async ({ dfyom }) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await chamferPlan(page, '1.2')
  const pass = await chamferPass(page)
  await expect(pass.getByLabel('Tip offset', { exact: true })).toHaveValue(/^0\.2\b/)
})

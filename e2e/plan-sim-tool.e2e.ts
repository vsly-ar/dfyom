// DF887, DF888 (slice SV1 of the Simulation proposal) in the built app, hidden like every window:
// the user's case, a pocket roughed by its own Ø 8 flat end mill and finished by a Ø 3. The
// pocket's Simulation view draws one tool (no holder ghost beside the marker) of the playhead
// unit's own shape: the Ø 8 flat end mill (SV4: with the machine's ER11 nut by Show › Holder)
// while it roughs, the Ø 3 at the end, never the generic cone. With DFYOM_SV1_SHOTS=<dir> it writes one capture of the
// roughing (1280 × 800).
// Doc: docs/plans/proposal-plan-simulation.md#the-two-display-bugs
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SV1_SHOTS']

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
    feedRate: '1200',
    plungeRate: '300',
    stepdown: '2',
    stepover: '1.2',
  },
]

/** The lid: a 60 × 40 pocket (R 1.5 corners, 8 deep), roughed by its own end mill. */
async function lidPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Lid',
      shape: 'block',
      length: '80',
      width: '50',
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  const tool = (values: object) =>
    call<{ id: string }>('library.tool.add', {
      values: {
        type: 'flatEndMill',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: PRESETS,
        ...values,
      },
    })
  await tool({ name: 'Flat 3', diameter: '3', fluteLength: '12', overallLength: '38' })
  await tool({ name: 'Flat 8', diameter: '8', fluteLength: '22', overallLength: '60' })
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
  await call('project.create', { name: 'Roughed lid', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '60',
      width: '40',
      cornerRadius: '1.5',
    },
    depth: '8',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { plan } = await call<{ plan: { setups: { operations: { id: string }[] }[] } }>(
    'plan.get',
    { planId },
  )
  // the pocket's rough pass, its tool the auto choice (the Flat 8)
  await call('plan.operation.update', {
    planId,
    planOperationId: plan.setups[0]!.operations[0]!.id,
    passes: [{ type: 'rough' }],
  })
}

test('SV1: one tool in the Simulation, the roughing’s own flat end mill, then the finishing’s @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await lidPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .locator(':scope > li > button')
    .filter({ hasText: /^Pocket 1/ })
    .first()
    .click()

  const view = page.getByRole('region', { name: '3D viewport' })
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
  // DF887: the marker is the one tool
  await expect(view).toHaveAttribute('data-tool-shape', /.+/)
  await expect(view).not.toHaveAttribute('data-holder-ghost-shown')
  // DF888: at 0 the roughing's Ø 8 flat end mill, not the cone; SV4: with Show › Holder the
  // machine's ER11 nut on it and the spindle body's stub above (a ghost without a chip)
  await expect(view).toHaveAttribute('data-tool-shape', /^\["flatEndMill",8,/)
  await page.getByRole('switch', { name: 'Holder' }).click()
  await expect(view).toHaveAttribute('data-tool-shape', /^\["flatEndMill",8,.*,19,\d+(\.\d+)?\]$/)
  await expect(view).toHaveAttribute('data-holder-ghost-shown', '')
  await page.getByRole('switch', { name: 'Holder' }).click()

  const slider = bar.getByRole('slider', { name: 'Time' })
  await slider.focus()
  await page.keyboard.press('End')
  // at the end the pocket's Ø 3
  await expect(view).toHaveAttribute('data-tool-shape', /^\["flatEndMill",3,/)
  await expect(view).not.toHaveAttribute('data-holder-ghost-shown')

  // a tenth of the way in: the roughing, zoomed in for the capture (the bar's step is 0.1 % of
  // the time, at least 0.01 s; Page Up is ten)
  await page.keyboard.press('Home')
  const max = Number(await slider.getAttribute('aria-valuemax'))
  const page10 = 10 * Math.max(max / 1000, 0.01)
  for (let i = 0; i < Math.round((0.1 * max) / page10); i++)
    await page.keyboard.press('Shift+ArrowRight')
  await expect(view).toHaveAttribute('data-tool-shape', /^\["flatEndMill",8,/)
  await view.getByRole('button', { name: 'Zoom in' }).click()
  await page.mouse.move(1, 1)
  await page.waitForTimeout(800)
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/sv1-roughing-tool.png` })
  expect(errors).toEqual([])
})

// The Simulation view's panel and scrubber (slices SV2–SV5 of the Simulation proposal) in the
// built app, hidden like every window: the user's lid, a pocket roughed by its own Ø 8 flat end
// mill and finished by a Ø 3. SV2: the tool change marked on the scrubber, PageDown/PageUp jump
// between the marks, the Setup scope. SV3: the panel's Tool and Pass rows, a click seeks. SV4: a
// Show switch hides the stock. SV5: Raw; the 3D view's Stock cut so far. With
// DFYOM_REVIEW_DIR=<dir> each capture test writes one capture (1280 × 800; hidden windows take
// one screenshot per launch); without it they are skipped.
// Doc: docs/plans/proposal-plan-simulation.md#implementation
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { can } from '../src/shared/testing/capabilities'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_REVIEW_DIR']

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

/** The lid planned and generated, Pocket 1 selected in the Simulation view, ready. */
async function openSimulation(page: Page, theme?: 'light' | 'dark'): Promise<void> {
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  if (theme !== undefined) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  }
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
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  await expect(page.getByRole('group', { name: 'Simulation' })).toHaveAttribute(
    'data-status',
    'ready',
    { timeout: 30_000 },
  )
}

test('SV2: the tool change on the scrubber; PageDown/PageUp jump between marks; Setup scope @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openSimulation(page)
  const view = page.getByRole('region', { name: '3D viewport' })
  const bar = page.getByRole('group', { name: 'Simulation' })
  // the roughing's Ø 8, then the Ø 3: one tool-change mark
  const major = bar.locator('[data-slider-major]')
  await expect(major).toHaveCount(1)
  await major.hover()
  await expect(page.getByRole('tooltip')).toHaveText(/^T2 · Flat 3/)
  await page.mouse.move(1, 1)
  const slider = bar.getByRole('slider', { name: 'Time' })
  await slider.focus()
  await page.keyboard.press('Home')
  await expect(view).toHaveAttribute('data-tool-shape', /^\["flatEndMill",8,/)
  // PageDown until the tool is the Ø 3: the jump lands on the change, never past a mark
  const times: number[] = []
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('PageDown')
    times.push(Number(await slider.getAttribute('aria-valuenow')))
    if (/^\["flatEndMill",3,/.test((await view.getAttribute('data-tool-shape')) ?? '')) break
  }
  await expect(view).toHaveAttribute('data-tool-shape', /^\["flatEndMill",3,/)
  expect(times.length).toBeGreaterThan(0)
  for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThan(times[i - 1]!)
  // PageUp: the previous mark, the Ø 8 again
  await page.keyboard.press('PageUp')
  await expect(view).toHaveAttribute('data-tool-shape', /^\["flatEndMill",8,/)
  // the Setup scope: the same one operation, the same change
  await bar.getByRole('radio', { name: 'Setup' }).click()
  await expect(bar.getByRole('radio', { name: 'Setup' })).toBeChecked()
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
  await expect(major).toHaveCount(1)
  expect(errors).toEqual([])
})

test('SV3: the panel’s Tool and Pass rows, now and next; a click seeks @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openSimulation(page)
  const view = page.getByRole('region', { name: '3D viewport' })
  const panel = page.getByRole('region', { name: 'Simulation panel' })
  await expect(panel).toBeVisible()
  // the roughing's Ø 8 with the machine's ER11, the Ø 3 next
  const toolNow = panel.getByTestId('plan-sim-tool-now')
  await expect(toolNow).toContainText('Flat 8')
  await expect(toolNow).toContainText('Ø 8 mm · Flat end mill')
  await expect(toolNow).toContainText(/Stickout \d/)
  await expect(toolNow).toContainText('ER11')
  await expect(panel.getByTestId('plan-sim-tool-next')).toContainText(/Flat 3.*in \d+:\d\d/)
  await expect(panel.getByTestId('plan-sim-pass-now')).toContainText('Pocket 1 · Roughing')
  // Next tool: to the change, the Ø 3 now
  await panel.getByTestId('plan-sim-seek-tool').click()
  await expect(toolNow).toContainText('Flat 3')
  await expect(view).toHaveAttribute('data-tool-shape', /^\["flatEndMill",3,/)
  await expect(panel.getByTestId('plan-sim-tool-next')).toContainText('–')
  await expect(panel.getByTestId('plan-sim-pass-now')).not.toContainText('Roughing')
  expect(errors).toEqual([])
})

test('SV4, SV5: a Show switch hides the stock; Raw; the 3D view’s Stock cut so far @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openSimulation(page)
  const view = page.getByRole('region', { name: '3D viewport' })
  const bar = page.getByRole('group', { name: 'Simulation' })
  const panel = page.getByRole('region', { name: 'Simulation panel' })
  await expect(view).toContainText('Simulated stock shown as cut')
  // SV4: Stock off, then on again
  await panel.getByRole('switch', { name: 'Stock' }).click()
  await expect(view).not.toContainText('Simulated stock shown as cut')
  await panel.getByRole('switch', { name: 'Stock' }).click()
  await expect(view).toContainText('Simulated stock shown as cut')
  // SV5: from the raw blank, laid again
  const stock = panel.getByRole('radiogroup', { name: 'Stock at the start' })
  await stock.getByRole('radio', { name: 'Raw' }).click()
  await expect(stock.getByRole('radio', { name: 'Raw' })).toBeChecked()
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
  // the 3D view: its toggle lays the operation's stock as cut so far, no tool marker
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: '3D' }).click()
  await expect(view).not.toContainText('Simulated stock shown as cut')
  const toggle = page.getByRole('button', { name: 'Stock cut so far' })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(view).toContainText('Simulated stock shown as cut', { timeout: 30_000 })
  await expect(view).not.toHaveAttribute('data-tool-shape')
  await toggle.click()
  await expect(view).not.toContainText('Simulated stock shown as cut')
  expect(errors).toEqual([])
})

for (const theme of ['light', 'dark'] as const)
  test(`SV5 capture: the 3D view with its Stock cut so far (${theme}) @plan`, async ({ dfyom }) => {
    test.skip(!can.reviewDir.available, can.reviewDir.reason)
    test.setTimeout(240_000)
    const page = await dfyom.app.firstWindow()
    await openSimulation(page, theme)
    await page
      .getByRole('radiogroup', { name: 'Canvas view' })
      .getByRole('radio', { name: '3D' })
      .click()
    await page.getByRole('button', { name: 'Stock cut so far' }).click()
    const view = page.getByRole('region', { name: '3D viewport' })
    await expect(view).toContainText('Simulated stock shown as cut', { timeout: 30_000 })
    await page.mouse.move(1, 1)
    await page.waitForTimeout(1000)
    if (SHOTS !== undefined)
      await page.screenshot({ path: `${SHOTS}/after-3d-cut-so-far-${theme}.png` })
  })

for (const theme of ['light', 'dark'] as const)
  test(`SV3–SV5 capture: the Simulation view with its panel (${theme}) @plan`, async ({
    dfyom,
  }) => {
    test.skip(!can.reviewDir.available, can.reviewDir.reason)
    test.setTimeout(240_000)
    const page = await dfyom.app.firstWindow()
    await openSimulation(page, theme)
    const bar = page.getByRole('group', { name: 'Simulation' })
    const slider = bar.getByRole('slider', { name: 'Time' })
    await slider.focus()
    const max = Number(await slider.getAttribute('aria-valuemax'))
    const page10 = 10 * Math.max(max / 1000, 0.01)
    for (let i = 0; i < Math.round((0.4 * max) / page10); i++)
      await page.keyboard.press('Shift+ArrowRight')
    await expect(page.getByRole('region', { name: 'Simulation panel' })).toBeVisible()
    await page.mouse.move(1, 1)
    await page.waitForTimeout(1000)
    await page.screenshot({ path: `${SHOTS}/after-simulation-${theme}.png` })
  })

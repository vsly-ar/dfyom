// Adaptive clearing AC6 in the built app, hidden like every window: an aluminium block with the
// user's pocket (40 × 30, r4); in Plan the Presets tab applies the built-in "Adaptive clearing ·
// Aluminium · flat" (the pass turns adaptive), the Feeds tab shows the optimal load line and its
// (i) opens the optimal load sketch and the chip thinning chart, the toolpaths generate and the
// drawing's Engagement toggle colours the pass by its recorded engagement with the legend.
// With DFYOM_AC6_SHOTS=<dir> it writes the captures at 1280 × 800 and 1680 × 1050, light and dark.
// Doc: docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_AC6_SHOTS']
const SIZES = [
  { width: 1280, height: 800 },
  { width: 1680, height: 1050 },
] as const
const PRESET = 'Adaptive clearing · Aluminium · flat'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A 6061 block with the 40 × 30 r4 pocket, 2 deep; a Ø6 3F carbide flat; a 3020. */
async function pocketPlan(page: Page): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '60',
      width: '50',
      thickness: '12',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '60',
      fluteCount: '3',
      toolMaterial: 'carbide',
      presets: [],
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
  await call('project.create', { name: 'Adaptive learning', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    on: 'stock.top',
    shape: {
      kind: 'rectangle',
      center: ['30', '25'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '2',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const size of SIZES) {
    await page.setViewportSize(size)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
        theme,
      )
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.waitForTimeout(450)
      await page.screenshot({ path: `${SHOTS}/ac6-${name}-${size.width}-${theme}.png` })
    }
  }
  await page.setViewportSize(SIZES[0])
}

test('AC6: an adaptive built-in preset, the optimal load views and the engagement overlay @plan', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize(SIZES[0])
  const planId = await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Pocket 1/ })
    .click()
  const dock = page.getByRole('region', { name: 'Dock' })

  // ── Presets: the adaptive built-in turns the clearing pass adaptive ───────────────────────
  await dock.getByRole('tab', { name: /^Presets/ }).click()
  const presets = dock.locator('[data-plan-tab="presets"]')
  await expect(presets.getByRole('list', { name: 'Clearing presets' })).toBeVisible()
  await presets
    .getByRole('listitem')
    .filter({ hasText: PRESET })
    .getByRole('button', { name: `Apply ${PRESET}` })
    .click()
  await expect(presets.getByRole('group', { name: `Applied preset ${PRESET}` })).toBeVisible()
  type Listed = { operations: { kind: string; strategy: Record<string, string | number> }[] }
  await expect
    .poll(
      async () =>
        (await bridgeCall<Listed>(page, 'plan.operation.list', { planId })).operations.find(
          (o) => o.kind === 'pocket',
        )?.strategy['clearing'],
    )
    .toBe('adaptive')
  await shoot(page, 'preset')

  // ── Feeds: the optimal load line; its (i): the sketch, then the chip thinning chart ───────
  await dock.getByRole('tab', { name: /^Feeds\b/ }).click()
  const line = dock.getByTestId('optimal-load')
  await expect(line).toHaveText(/Optimal load [\d.]+ mm · φ \d+° · × [\d.]+/)
  const info = line.getByRole('button', { name: 'About optimal load' })
  await info.click()
  const sketch = dock.getByRole('group', { name: 'Optimal load' })
  await expect(sketch.getByRole('img')).toHaveAttribute('aria-label', /% of the diameter/)
  await sketch.scrollIntoViewIfNeeded()
  await shoot(page, 'optimal-load')
  await info.click({ button: 'right' })
  await page.getByRole('menuitemradio', { name: 'Chip thinning' }).click()
  const chart = dock.getByTestId('chip-thinning-chart')
  await expect(chart.getByRole('img')).toHaveAttribute('aria-label', /the feed is raised/)
  await chart.scrollIntoViewIfNeeded()
  await shoot(page, 'chip-thinning')

  // ── generated; the drawing's engagement overlay ───────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toBeVisible()
  const toggle = page.getByTestId('drawing-engagement-toggle')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(sheet.getByTestId('drawing-engagement').locator('path[data-band]')).not.toHaveCount(
    0,
  )
  const legend = sheet.getByRole('group', { name: 'Engagement' })
  await expect(legend).toContainText(/Engagement · limit \d+°/)
  await shoot(page, 'engagement')
  expect(dfyom.rendererErrors).toEqual([])
})

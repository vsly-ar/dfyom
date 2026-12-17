// Adaptive clearing AC1 in the built app, hidden like every window: an aluminium block with the
// user's pocket (40 × 30, r4); in Plan the pocket's Clearing pass takes Strategy › Adaptive in
// the Passes tab, the toolpaths generate, the drawing shows them and the simulation plays them to
// the end. AC3: the cut load slider (50 % first in 6061), set to 100 %, regenerated: the time
// changes. With DFYOM_AC3_SHOTS=<dir> it writes the Feeds tab captures (1280 × 800, light, dark).
// Doc: docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes, #ac3-implementation-notes
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, planDockTab } from './app.fixture'

const SHOTS = process.env['DFYOM_AC3_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A 6061 block with the 40 × 30 r4 pocket, 2 deep; a Ø6 flat with a preset at 0.1 D; a machine. */
async function adaptivePlan(page: Page): Promise<string> {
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
      presets: [
        {
          name: '6061',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '900',
          plungeRate: '200',
          stepdown: '1',
          stepover: '0.6',
        },
      ],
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
  await call('project.create', { name: 'Adaptive', unitSystem: 'mm' })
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

test('AC1: Strategy › Adaptive on the pocket’s clearing pass; generated, drawn and simulated @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await adaptivePlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Pocket 1/ })
    .click()

  // ── the Clearing pass's Strategy: Offset by default, Adaptive chosen ──────────────────────
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  await dock
    .getByRole('list', { name: 'Passes of the operation' })
    .getByRole('button', { name: /^Clearing/ })
    .click()
  const strategy = dock.getByRole('region', { name: 'Clearing' }).getByRole('combobox', {
    name: 'Strategy',
  })
  await expect(strategy).toHaveText('Offset')
  await strategy.click()
  await page.getByRole('option', { name: 'Adaptive' }).click()
  await expect(strategy).toHaveText('Adaptive')
  type Listed = { operations: { kind: string; strategy: Record<string, string | number> }[] }
  await expect
    .poll(
      async () =>
        (await bridgeCall<Listed>(page, 'plan.operation.list', { planId })).operations.find(
          (o) => o.kind === 'pocket',
        )?.strategy['clearing'],
    )
    .toBe('adaptive')

  // ── generated; the drawing shows the toolpath ─────────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  await expect(page.getByRole('region', { name: 'Drawing sheet' })).toBeVisible()

  // ── the simulation plays it to the end ────────────────────────────────────────────────────
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  const time = bar.getByTestId('plan-sim-time')
  await expect(time).toHaveText(/^0:00 \/ \d+:\d\d$/)
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  const slider = bar.getByRole('slider', { name: 'Time' })
  await slider.focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${total} / ${total}`)

  // ── AC3: adaptive in 6061 starts at a 50 % cut load; Page Up (ten 5 % steps) to 100 %,
  // regenerated: the time changes ──────────────────────────────────────────────────────────
  // the tab may carry ", has warnings": the preset's 900 mm/min at 18 000 rpm rubs (feeds.rubbing),
  // a finding plan.warning.list reports since AC4 (before, it threw on the fit's km-radius arcs)
  await dock.getByRole('tab', { name: /^Feeds\b/ }).click()
  const load = dock.getByRole('slider', { name: 'Cut load' })
  await expect(load).toHaveAttribute('aria-valuetext', '50 % · Custom')
  await expect(dock.getByTestId('cut-load-value')).toHaveText('50 %')
  await load.focus()
  await page.keyboard.press('PageUp')
  await expect(load).toHaveAttribute('aria-valuetext', '100 % · Normal')
  type Feeds = { operations: { kind: string; level: { load?: number } | null }[] }
  await expect
    .poll(
      async () =>
        (await bridgeCall<Feeds>(page, 'plan.operation.list', { planId })).operations.find(
          (o) => o.kind === 'pocket',
        )?.level?.load,
    )
    .toBe(100)
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  await expect(time).not.toHaveText(new RegExp(` / ${total}$`), { timeout: 60_000 })
  if (SHOTS !== undefined) {
    // back to the 50 % start (Custom), regenerated; Why open: the adaptive reasons
    await load.focus()
    await page.keyboard.press('PageDown')
    await expect(load).toHaveAttribute('aria-valuetext', '50 % · Custom')
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
    await dock.getByRole('button', { name: 'Why' }).click()
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
        theme,
      )
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.waitForTimeout(450)
      await page.screenshot({ path: `${SHOTS}/ac3-feeds-load-${theme}.png` })
    }
  }
  expect(dfyom.rendererErrors).toEqual([])
})

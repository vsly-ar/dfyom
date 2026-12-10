// The Plan simulation (v0.7 PW10) in the built app, hidden like every window: a faced block with a
// pocket; the pocket's Simulation view lays the stock with the facing already cut (the sweep in
// its Web Worker), the scrubber goes to the end and back, Play runs and Pause stops it, the Pass
// scope plays the shown pass alone; the Drawing comes back. Extra wide (≥ 1680 px) the workbench
// opens on the split, the drawing beside the 3D view; W goes to 3D and back. With
// DFYOM_PW10_SHOTS=<dir> it writes the review captures (1280 × 800 light and dark; the split at
// 1800 × 1000).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_PW10_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures of the window as it is (the pointer parked in a corner). */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const theme = (t: string | null) =>
    page.evaluate((v) => {
      const el = (
        globalThis as unknown as {
          document: {
            documentElement: {
              setAttribute(n: string, v: string): void
              removeAttribute(n: string): void
            }
          }
        }
      ).document.documentElement
      if (v === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', v)
    }, t)
  await page.mouse.move(1, 1)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/pw10-${name}-${t}.png` })
  }
  await theme(null)
}

/** A walnut block faced 0.5 with a pocket (40 × 30, r4, 6 deep), a flat end mill, a machine. */
async function simPlan(page: Page): Promise<string> {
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
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Walnut',
          materialClass: 'hardwood',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '400',
          stepdown: '2',
          stepover: '2.4',
        },
      ],
    },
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
    },
  })
  await call('project.create', { name: 'Simulation', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call('design.facing.add', { partId, depth: '0.5' })
  await call('design.pocket.add', {
    partId,
    on: 'facing1.floor',
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '6',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

/** Plan mode, the inspector open, toolpaths generated. */
async function openPlan(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
}

const rowsOf = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('list', { name: 'Plan operations in machining order' })
    .locator(':scope > li > button')

test('PW10: the pocket simulated on the faced stock – scrub, play, pass scope; the split extra wide @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await simPlan(page)
  await openPlan(page)
  await rowsOf(page)
    .filter({ hasText: /^Pocket 1/ })
    .click()

  // ── the Simulation view: the stock laid (the facing cut), ready ───────────────────────────
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await expect(canvas.getByRole('radio', { name: 'Split' })).toHaveCount(0)
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  await expect(page.getByRole('region', { name: 'Drawing sheet' })).toHaveCount(0)
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
  const time = bar.getByTestId('plan-sim-time')
  await expect(time).toHaveText(/^0:00 \/ \d+:\d\d$/)
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  await expect(bar.getByTestId('plan-sim-outdated')).toHaveCount(0)
  await shoot(page, 'simulation-start')

  // ── the scrubber: to the end (the pocket cut), half way back ──────────────────────────────
  const slider = bar.getByRole('slider', { name: 'Time' })
  await slider.focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${total} / ${total}`)
  await page.waitForTimeout(800)
  await shoot(page, 'simulation-end')
  await page.keyboard.press('Home')
  await expect(time).toHaveText(new RegExp(`^0:00 / ${total}$`))

  // ── play runs the time; pause holds it ────────────────────────────────────────────────────
  await bar.getByRole('button', { name: 'Play' }).click()
  await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible()
  await expect(time).not.toHaveText(new RegExp(`^0:00 / `), { timeout: 10_000 })
  await page.waitForTimeout(1200)
  await bar.getByRole('button', { name: 'Pause' }).click()
  // paused once Play is back, not at the click's return (a frame can still move the time: DF432)
  await expect(bar.getByRole('button', { name: 'Play' })).toBeVisible()
  const held = await time.textContent()
  await page.waitForTimeout(600)
  await expect(time).toHaveText(held!)
  await shoot(page, 'simulation-paused')

  // ── the shown pass alone: the walls, on the cleared pocket ────────────────────────────────
  await page.mouse.move(1, 1)
  await page.locator('body').press(']')
  await bar.getByRole('radio', { name: 'Pass' }).click()
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
  await expect(time).toHaveText(/^0:00 \/ \d+:\d\d$/)
  await slider.focus()
  await page.keyboard.press('End')
  await page.waitForTimeout(800)
  await shoot(page, 'simulation-pass')

  // ── back to the Drawing ───────────────────────────────────────────────────────────────────
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  await expect(bar).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Drawing sheet' })).toBeVisible()

  // ── extra wide: the split by default; W to 3D and back ────────────────────────────────────
  await page.setViewportSize({ width: 1800, height: 1000 })
  await expect(canvas.getByRole('radio', { name: 'Split' })).toBeChecked()
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toHaveAttribute('data-split', '')
  const box = (await sheet.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(901)
  await shoot(page, 'split')
  await page.mouse.move(1, 1)
  await page.locator('body').press('w')
  await expect(canvas.getByRole('radio', { name: '3D' })).toBeChecked()
  await expect(sheet).toHaveCount(0)
  await page.locator('body').press('w')
  await expect(canvas.getByRole('radio', { name: 'Split' })).toBeChecked()
  expect(errors).toEqual([])
})

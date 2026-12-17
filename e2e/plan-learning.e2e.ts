// The Plan learning layer (v0.7 PW16) in the built app, hidden like every window: a block with a
// pocket (40 × 30, r4, 4 deep), toolpaths generated; the drawing's Explain names the entries,
// arrows the feed and chains the stepovers; the Clearing pass's (i) plays its motion and draws its
// levels; the stepover's (i) draws the scallop; the walls pass's lead radius draws its leads;
// with Show why on, the drawing opens with Explain and the Feeds tab with its Why. With
// DFYOM_PW16_SHOTS=<dir> it writes the captures (1280 × 800, light and dark).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw16
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, planDockTab } from './app.fixture'

const SHOTS = process.env['DFYOM_PW16_SHOTS']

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
  await page.mouse.move(1, 1)
  for (const t of ['light', 'dark'] as const) {
    await page.evaluate(
      (v) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: v }),
      t,
    )
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/pw16-${name}-${t}.png` })
  }
}

/** A block with the pocket, a flat end mill, a machine, the plan. */
async function pocketPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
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
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '600',
          plungeRate: '150',
          stepdown: '1',
          stepover: '2.4',
        },
      ],
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Drill 5',
      type: 'drill',
      diameter: '5',
      fluteLength: '30',
      pointAngle: '118',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '600',
          plungeRate: '150',
          stepdown: '1',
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
  await call('project.create', { name: 'Learning', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Bracket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '4',
  })
  await call('design.hole.add', { partId, center: ['80', '30'], diameter: '5' })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

const rowsOf = (page: Page): Locator =>
  page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('list', { name: 'Plan operations in machining order' })
    .locator(':scope > li > button')

test('PW16: explain overlay, pass views, field sketches, Show why @plan', async ({ dfyom }) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  const pocket = rowsOf(page).filter({ hasText: /^Pocket 1/ })
  await pocket.click()

  // ── the drawing's Explain overlay ──────────────────────────────────────────────────────
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet.getByTestId('drawing-plan')).toBeAttached()
  const explain = sheet.getByTestId('drawing-explain-toggle')
  await expect(explain).toHaveAttribute('aria-pressed', 'false')
  await explain.click()
  await expect(explain).toHaveAttribute('aria-pressed', 'true')
  const layer = sheet.getByTestId('drawing-explain')
  await expect(layer).toBeAttached()
  await expect(layer.locator('[data-entry]').first()).toBeAttached()
  await expect(sheet.getByTestId('drawing-explain-stepovers')).toBeAttached()
  const legend = sheet.getByRole('group', { name: 'Explain' })
  await expect(legend).toContainText(/Helix: \d+/)
  await expect(legend).toContainText(/\d+ stepovers/)
  await shoot(page, 'explain')

  // ── the Clearing pass's (i): its motion, then its levels ──────────────────────────────
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const about = dock.getByRole('button', { name: 'About the Clearing pass' })
  await about.click()
  const motion = dock.getByRole('group', { name: 'Pass motion' })
  await expect(motion).toBeVisible()
  await expect(motion.getByRole('img').first()).toHaveAttribute(
    'aria-label',
    /mm of cut over \d+ levels/,
  )
  await expect(motion.getByTestId('pass-motion-tool')).toBeAttached()
  await shoot(page, 'pass-motion')
  // the other views: the (i)'s menu (Shift+F10), the view folded open above the rows
  await about.focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitemradio', { name: 'Pass levels' }).click()
  const levels = dock.getByRole('group', { name: 'Pass levels' })
  await expect(levels).toBeVisible()
  await expect(levels.getByRole('img').first()).toHaveAttribute(
    'aria-label',
    /4 levels down to 4 mm/,
  )
  await shoot(page, 'pass-levels')
  await about.focus()
  await page.keyboard.press('Enter')
  await expect(levels).toHaveCount(0)

  // ── the stepover's sketch ──────────────────────────────────────────────────────────────
  await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
  await dock.getByRole('button', { name: 'About Stepover' }).click()
  const scallop = dock.getByRole('group', { name: 'Scallop' })
  await expect(scallop).toBeVisible()
  await expect(scallop.getByRole('img').first()).toHaveAttribute('aria-label', /Flat 6/)
  await shoot(page, 'stepover')
  await dock.getByRole('button', { name: 'About Stepover' }).click()

  // ── the walls pass's leads ─────────────────────────────────────────────────────────────
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  await dock
    .getByRole('list', { name: 'Passes of the operation' })
    .getByRole('button', { name: /^Walls\b/ })
    .click()
  const walls = dock.getByRole('region', { name: 'Walls' })
  const more = walls.getByRole('button', { name: /More/ })
  if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click()
  await walls.getByRole('button', { name: 'About Lead radius' }).click()
  const leads = walls.getByRole('group', { name: 'Leads' })
  await expect(leads).toBeVisible()
  await expect(leads.getByRole('img').first()).toHaveAttribute('aria-label', /quarter arcs of R/)
  await shoot(page, 'leads')

  // ── Show why: the drawing opens with Explain, the Feeds tab with its Why ──────────────
  await page.evaluate(() =>
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ showWhy: true }),
  )
  // the setting applies at once, and to an operation opened afterwards
  await expect(sheet.getByTestId('drawing-explain-toggle')).toHaveAttribute('aria-pressed', 'true')
  await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
  await expect(dock.getByRole('button', { name: 'Why', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await rowsOf(page)
    .filter({ hasText: /^Bolt hole/ })
    .first()
    .click()
  await pocket.click()
  await expect(sheet.getByTestId('drawing-explain-toggle')).toHaveAttribute('aria-pressed', 'true')
  await shoot(page, 'show-why')
})

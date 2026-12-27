// Feeds levels in the Plan dock (v0.7 PW11, docs/plans/proposal-plan-workbench.md#feeds-levels-and-recommendation-engine)
// in the built app, hidden like every window: the Feeds tab's Level (the machine's default, then
// the pass's own) changes the cutting pass's stepdown and stepover, its gauge and time read out
// beside it, the level's (i) opens the chart of the four levels and Why lists the factors; and the
// dock's narrow panes keep every field label on one line (HL5's known issue: the source tag moved
// into the input's box). With DFYOM_PW11_SHOTS=<dir> it writes the review captures (1280 × 800,
// light and dark).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw11
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_PW11_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures of the window as it is; `reopen` shows the subject again. */
async function shoot(page: Page, name: string, reopen?: () => Promise<void>): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    if (reopen !== undefined) await reopen()
    else await page.mouse.move(1, 1)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

/**
 * A block of hardwood with a pocket, a flat end mill without presets (auto mode: the
 * calculator), a machine and the plan; with `preset`, the tool has a hardwood preset instead.
 */
async function pocketPlan(page: Page, preset = false): Promise<{ planId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Walnut block',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '20',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '22',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      ...(preset
        ? {
            presets: [
              {
                name: 'Walnut',
                materialClass: 'hardwood',
                spindleSpeed: '18000',
                feedRate: '1200',
                plungeRate: '400',
                stepdown: '1.5',
                stepover: '2.4',
              },
            ],
          }
        : {}),
    },
  })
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
  await call('project.create', { name: 'Levels', unitSystem: 'mm' })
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
    depth: '8',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { planId }
}

/** Plan mode with Pocket 1 selected; the dock. */
async function selectPocket(page: Page): Promise<Locator> {
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  return page.getByRole('complementary', { name: 'Inspector' })
}

/**
 * The field labels in `scope` that do not show whole on one line: wrapped (taller than one
 * line of their text) or clipped (their text wider than its box).
 */
async function wrappedLabels(scope: Locator): Promise<string[]> {
  return scope.locator('label:has([data-label-text])').evaluateAll((labels) =>
    labels.flatMap((l) => {
      interface Box {
        textContent: string | null
        scrollWidth: number
        clientWidth: number
        getBoundingClientRect(): { height: number; width: number }
        querySelector(s: string): Box | null
        closest(s: string): Box | null
      }
      const label = l as unknown as Box
      const text = label.querySelector('[data-label-text]')!
      if (label.getBoundingClientRect().width === 0) return []
      // a full-width field's label is visually hidden (DF181; the Tool picker, DF896)
      if (label.closest('[data-layout="full"]') !== null) return []
      const name = (label.textContent ?? '').trim()
      const inner = text.querySelector('span') ?? text
      // one line: the text's box is one line high; whole: nothing clipped
      if (text.getBoundingClientRect().height > 18 * 1.6) return [`${name} (wrapped)`]
      if (inner.scrollWidth > inner.clientWidth + 0.5) return [`${name} (clipped)`]
      return []
    }),
  )
}

test('PW11: the dock keeps field labels on one line (Feeds and Walls) @plan', async ({ dfyom }) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await pocketPlan(page, true)
  const dock = await selectPocket(page)

  const feeds = dock
  await expect(feeds.getByLabel('Spindle speed', { exact: true }).first()).toBeVisible()
  await shoot(page, 'pw11-dock-feeds-labels')
  // polled: the label column takes its width over a few frames (useFieldLabelWidth)
  await expect.poll(() => wrappedLabels(feeds)).toEqual([])

  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await passes.getByRole('button', { name: /^Walls/ }).click()
  const walls = dock.getByRole('region', { name: 'Walls' })
  await expect(walls.getByLabel('Finishing allowance', { exact: true })).toBeVisible()
  await shoot(page, 'pw11-dock-walls-labels')
  await expect.poll(() => wrappedLabels(walls)).toEqual([])
  // the source tag still names where a value comes from, in the input's box
  await expect(walls.locator('[data-field-tag="Default"]').first()).toBeVisible()
})

test('PW11: the Feeds tab’s level changes the cut; gauge, time, the levels chart and Why @plan', async ({
  dfyom,
}) => {
  test.setTimeout(200_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await pocketPlan(page)
  const dock = await selectPocket(page)
  // the toolpath gives the pass's time
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  const feeds = dock
  const level = feeds.getByRole('combobox', { name: 'Level' })
  await expect(level).toHaveText('Normal')
  await expect(level.locator('[data-field-tag="Machine"]')).toBeVisible()
  await expect(feeds.getByRole('meter', { name: 'Load' })).toBeVisible()
  await expect(feeds.locator('[data-level-time]')).toContainText('≈')
  // DF403: the factors the generated toolpath uses, on one line
  const engagement = feeds.getByTestId('feed-by-engagement')
  await expect(engagement).toContainText(/× 0\.\d+–1(?!\d)/)
  expect((await engagement.boundingBox())!.height).toBeLessThan(40)
  const stepdown = feeds.getByLabel('Stepdown', { exact: true }).first()
  const stepover = feeds.getByLabel('Stepover', { exact: true }).first()
  const num = async (l: Locator) => parseFloat((await l.inputValue()).replace(',', '.'))
  const time = feeds.locator('[data-level-time]')
  const before = { sd: await num(stepdown), so: await num(stepover), time: await time.innerText() }
  await shoot(page, 'pw11-feeds-levels')

  // Conservative: shallower and narrower, the pass's own level
  await level.click()
  await page.getByRole('option', { name: 'Conservative', exact: true }).click()
  await expect(level).toHaveText('Conservative')
  await expect.poll(() => num(stepdown)).toBeLessThan(before.sd)
  expect(await num(stepover)).toBeCloseTo(before.so * 0.75, 1)
  // the outdated toolpath was cut at Normal: the time is estimated for Conservative (longer)
  await expect(time).not.toHaveText(before.time)
  await expect(engagement).toContainText('up to × 1.5')

  // the level's (i): the chart of the four levels
  await feeds.getByRole('button', { name: 'About levels' }).click()
  const chart = feeds.getByTestId('feeds-level-chart')
  await expect(chart).toBeVisible()
  await expect(chart.getByRole('img')).toHaveAttribute(
    'aria-label',
    /Conservative.*Semi-conservative.*Normal.*Slightly aggressive/,
  )
  await shoot(page, 'pw11-feeds-levels-chart')

  // Why: the level first
  await feeds.getByRole('button', { name: 'About levels' }).click()
  await feeds.getByRole('button', { name: 'Why' }).click()
  await expect(feeds.locator('dl dt').first()).toHaveText(/^Level conservative/)
  await shoot(page, 'pw11-feeds-levels-why')
  await expect.poll(() => wrappedLabels(feeds)).toEqual([])
})

test('OP6: Optimize under the time: progress, the gain, one undo step @plan', async ({ dfyom }) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await pocketPlan(page)
  const dock = await selectPocket(page)
  const row = dock.getByTestId('optimize')
  await row.scrollIntoViewIfNeeded()
  await expect(row.getByRole('button', { name: 'Optimize', exact: true })).toBeEnabled()
  await shoot(page, 'op6-idle')
  const stepover = () => dock.getByLabel('Stepover', { exact: true }).first().inputValue()
  const before = await stepover()

  await row.getByRole('button', { name: 'Optimize', exact: true }).click()
  await expect(row.getByRole('progressbar')).toBeVisible()
  await expect(page.getByText('plan.operation.optimize')).toHaveCount(0)
  await expect(row.getByText(/^Best so far/)).toBeVisible({ timeout: 60_000 })
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/op6-running.png` })
  const apply = row.getByRole('button', { name: 'Apply' })
  await expect(apply).toBeVisible({ timeout: 180_000 })
  await expect(row.getByRole('status')).toContainText('→')
  expect(await stepover()).toBe(before)
  await shoot(page, 'op6-result')
  await row.getByTestId('optimize-info').hover()
  await expect(
    page
      .getByText(/^Apply sets/)
      .filter({ visible: true })
      .first(),
  ).toBeVisible()
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/op6-info.png` })
  await page.mouse.move(1, 1)

  await apply.click()
  await expect(apply).toBeHidden()
  await expect.poll(stepover).not.toBe(before)
  await shoot(page, 'op6-applied')
  await bridgeCall(page, 'history.undo')
  await expect.poll(stepover).toBe(before)
})

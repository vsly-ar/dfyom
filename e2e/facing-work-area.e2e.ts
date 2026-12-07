// The user's "Facing 302x100" case (hardening DF255–DF258) in the built app, hidden like every
// window: a 302.3 × 102 mm plate faced with a Ø6.33 flat on a 300 × 200 mm machine, its overshoot
// 999 mm. Plan shows the travel error on the Overshoot field (a main field now), the export is
// refused; the field's fix clips X, then Y, to the work area: the export goes through and the
// plate's X strip past the work area is named on Clip to work area. The pass's toolpath numbers
// show under its params, and the Feeds tab's stepover takes "40%". With DFYOM_DF256_SHOTS=<dir> it
// writes the review captures (1280 × 800, light and dark).
// Docs: docs/modes/stock-placement.md#toolpaths-against-the-travel-df255,
// docs/modes/plan-v0.1.md#overshoot-clipped-to-the-work-area-df256,
// docs/plans/proposal-plan-workbench.md#pass-stats-df257,
// docs/architecture/quantities.md#percent-of-the-tool-diameter-df258
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_DF256_SHOTS']

async function rawCall(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await rawCall(page, name, args)
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures, the dock at its tallest and `subject` scrolled into it. */
async function shoot(page: Page, name: string, subject?: Locator): Promise<void> {
  if (SHOTS === undefined) return
  const resize = page.getByRole('separator', { name: 'Resize the dock' })
  await resize.focus()
  await resize.press('End')
  await page.waitForTimeout(300)
  await subject?.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.mouse.move(1, 1)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
  await resize.dispatchEvent('dblclick')
}

/** The user's plate (or a longer one), tool and machine; a facing over the whole top. */
async function facingPlan(page: Page, length = '302.3'): Promise<{ planId: string }> {
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length,
      width: '102',
      thickness: '10.1',
      material: { name: 'Pine', class: 'softwood' },
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6.33',
      type: 'flatEndMill',
      diameter: '6.33',
      fluteLength: '22',
      overallLength: '60',
      fluteCount: '3',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: '3020 Nova',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '500' },
      rigidity: 'hobby',
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'project.create', { name: 'Facing 302x100', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.5' })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { planId }
}

/** Plan mode with Facing 1 selected; the dock's Passes tab. */
async function selectFacing(page: Page): Promise<Locator> {
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Facing 1/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Facing 1' })).toBeVisible()
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: /^Passes/ }).click()
  return dock
}

test('DF255–DF258: 999 mm overshoot refused, clipped to the work area, stats, 40% stepover', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await facingPlan(page)
  const dock = await selectFacing(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const generate = async () => {
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  }

  // DF256: Overshoot is a main field (no More row); Clip to work area beside it
  const facing = dock.getByRole('region', { name: 'Facing' })
  const overshoot = facing.getByLabel('Overshoot', { exact: true }).and(facing.locator('input'))
  await expect(overshoot).toBeVisible()
  await expect(facing.getByRole('button', { name: /^More/ })).toHaveCount(0)
  const clip = facing.getByRole('radiogroup', { name: 'Clip to work area' })
  await expect(clip.getByRole('radio', { name: 'Off' })).toBeChecked()
  await overshoot.fill('999')
  await overshoot.press('Enter')
  await overshoot.blur()
  await expect(overshoot).toHaveValue(/^999/)

  // DF255: generated, the toolpath past the travel is an error on the Overshoot field
  await generate()
  const travelX = facing.getByText('Past the X travel')
  await expect(travelX).toBeVisible()
  await expect(facing.getByText('Past the Y travel')).toBeVisible()
  const list = await call<{ warnings: { severity: string; rule: string; field?: string }[] }>(
    page,
    'plan.warning.list',
    { planId },
  )
  expect(
    list.warnings
      .filter((w) => w.rule === 'travel' && w.field === 'strategy.overshoot')
      .map((w) => w.severity),
  ).toEqual(['error', 'error'])
  // the export refuses it
  const refused = await rawCall(page, 'plan.export', {
    planId,
    target: join(dfyom.dataDir, 'refused.nc'),
    confirm: true,
  })
  expect(refused.ok).toBe(false)
  expect((refused as Extract<CallReply, { ok: false }>).error.code).toBe('plan.check')
  await shoot(
    page,
    'df255-overshoot-error',
    facing.getByRole('button', { name: 'Clip X to work area' }),
  )

  // the field's fix clips X, then Y
  await facing.getByRole('button', { name: 'Clip X to work area' }).click()
  await expect(clip.getByRole('radio', { name: 'X', exact: true })).toBeChecked()
  // the toolpath's findings wait for the next Generate (as every toolpath check)
  await generate()
  await expect(facing.getByText('Past the X travel')).toHaveCount(0)
  await expect(facing.getByText('Past the Y travel')).toBeVisible()
  await facing.getByRole('button', { name: 'Clip Y to work area' }).click()
  await expect(clip.getByRole('radio', { name: 'X Y' })).toBeChecked()

  // generated again: no travel error; X 302.3 mm on 300: the strip out of reach is named (b),
  // Y 102 mm on 200: only the overshoot clipped (a)
  await generate()
  await expect(facing.getByText('Past the X travel')).toHaveCount(0)
  // (a) both axes: 302.3 mm on X (the tool's edge reaches past the 299 mm its centre may span)
  // and 102 mm on Y: only the overshoot is clipped, the whole top is faced
  await expect(facing.getByText(/^Stock past the [XY] work area/)).toHaveCount(0)
  await call(page, 'plan.export', {
    planId,
    target: join(dfyom.dataDir, 'clipped.nc'),
    confirm: true,
  })

  // DF257: the pass's toolpath numbers under its params, X within the travel less the margins
  const stats = dock.getByRole('table', { name: 'toolpath numbers' })
  await expect(stats).toBeVisible()
  await expect(stats.getByRole('rowheader', { name: 'Levels' })).toBeVisible()
  const range = await stats.locator('tr[data-stat="X"] td').first().innerText()
  const [lo, hi] = range
    .replace(/ mm$/, '')
    .split(' … ')
    .map((v) => Number(v.replace('−', '-')))
  expect(hi! - lo!).toBeLessThanOrEqual(299 + 1e-6)
  await shoot(page, 'df256-clip-and-stats', stats)

  // DF258: the stepover takes 40 % of the tool diameter
  await dock.getByRole('tab', { name: /^Feeds/ }).click()
  const feeds = dock.locator('[data-plan-tab="feeds"]')
  const stepover = feeds.getByLabel('Stepover', { exact: true }).and(feeds.locator('input'))
  await stepover.fill('40%')
  await expect(feeds.getByText('= 2.532 mm (40 % of Ø 6.33 mm)')).toBeVisible()
  await shoot(page, 'df258-stepover-percent', stepover)
  await stepover.press('Enter')
  await expect(stepover).toHaveValue('2.532 mm')
  await stepover.blur()
  expect(dfyom.rendererErrors).toEqual([])
})

test('DF256 (b): a plate wider than the work area, clipped on X: the strip out of reach is named', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await facingPlan(page, '320')
  const dock = await selectFacing(page)
  const facing = dock.getByRole('region', { name: 'Facing' })
  const clip = facing.getByRole('radiogroup', { name: 'Clip to work area' })
  await clip.getByRole('radio', { name: 'X', exact: true }).click()
  await expect(clip.getByRole('radio', { name: 'X', exact: true })).toBeChecked()
  // named before any Generate (from the stock and the work area, not the toolpath)
  await expect(facing.getByText('Stock past the X work area')).toBeVisible()
  const list = await call<{ warnings: { rule: string; params: Record<string, unknown> }[] }>(
    page,
    'plan.warning.list',
    { planId },
  )
  const w = list.warnings.find((x) => x.rule === 'workAreaClip')!
  expect(w.params['axis']).toBe('x')
  expect(w.params['lo']).toBe(w.params['hi'])
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await call(page, 'plan.export', { planId, target: join(dfyom.dataDir, 'b.nc'), confirm: true })
  await shoot(page, 'df256-stock-past-work-area', facing.getByText('Stock past the X work area'))
  expect(dfyom.rendererErrors).toEqual([])
})

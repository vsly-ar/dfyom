// The plans of a split part's pieces, in the real app (trial run of 2026-12-28). DF1640: a piece's
// tabs stand off its joint; a cut through a tab is said in Plan too. DF1637: with a piece open in
// Design, the whole part's plan says so and goes to the piece's plan. DF1638: a stock longer than
// the travel leads to the split and to the tiles, and a refused export says so. DF1639: a hole the
// joint runs through is said in Design. Windows stay hidden (fixture).
// DFYOM_SPLIT_SHOTS=<dir> writes the review captures.
// Doc: docs/modes/split-parts.md#tabs-off-the-joints-df1640, #plan-export-and-run-per-piece
import type { Page } from '@playwright/test'
import { PANEL_LINE, PANEL_STOCK, panelCommands } from '../src/core/design/split/split.fixture'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SPLIT_SHOTS']

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A 600 × 400 shelf on a machine of 400 × 400 mm travel. */
async function shelf(page: Page) {
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  const { id: machine } = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router 400',
      controller: 'grbl',
      travel: { x: '400', y: '420', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Shelf', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Shelf',
    stock: PANEL_STOCK,
  })
  for (const [name, args] of panelCommands(partId)) await call(name, args)
  return { call, partId, machine }
}

const split = (partId: string) => ({ partId, split: { lines: [PANEL_LINE], joint: 'puzzle' } })
const mode = (page: Page, name: string) => page.getByRole('radio', { name })

test('a piece’s tabs keep off the joint; a cut through a tab is said in Plan @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  const { call, partId, machine } = await shelf(page)
  const { pieces } = await call<{ pieces: { partId: string }[] }>('design.split.set', split(partId))
  await call('plan.create', { partId: pieces[0]!.partId, machineLibraryItemId: machine })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await mode(page, 'Plan').click()
  await expect(inspector.getByText('Plan checks')).toBeVisible()
  await expect(inspector.getByText('Tabs cut away')).toHaveCount(0)
  await shoot(page, 'df1640-tabs')

  // the whole shelf, with a deep pocket over its front edge and the tab there
  await call('design.split.set', { partId, split: null, confirm: true })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['305', '8'],
      length: '400',
      width: '24',
      cornerRadius: '4',
    },
    depth: '17',
  })
  await call('plan.create', { partId, machineLibraryItemId: machine })
  const cut = inspector.getByText('Tabs cut away')
  await expect(cut).toBeVisible()
  await inspector.getByRole('button', { name: 'About Tabs cut away' }).click()
  await expect(page.getByText(/Pocket 2 cuts into \d of 6 tabs/).last()).toBeVisible()
  await shoot(page, 'df1640-cut-away')
})

test('the plan says which part it is for and goes to the piece’s own @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  const { call, partId, machine } = await shelf(page)
  await call('plan.create', { partId, machineLibraryItemId: machine })
  await call('design.split.set', split(partId))
  const nav = page.getByRole('navigation', { name: 'Navigator' })
  await nav.getByRole('button', { name: /^Parts/ }).click()
  await page
    .getByRole('menu', { name: /^Parts/ })
    .getByText('Shelf · 1')
    .click()
  await mode(page, 'Plan').click()
  const picker = nav.getByRole('combobox', { name: 'Plan', exact: true })
  await expect(picker).toHaveText(/Plan 1 · Shelf \(whole\)/)
  await expect(nav.getByText('In Design: Shelf · 1')).toBeVisible()
  await shoot(page, 'df1637-in-design')
  await nav.getByRole('button', { name: 'Plan it' }).click()
  await expect(picker).toHaveText(/Plan 2 · Shelf · 1/)
  await expect(nav.getByText(/^In Design/)).toHaveCount(0)
})

test('past the travel: the ways to the split and the tiles, and the export’s reason @plan @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  const { call, partId, machine } = await shelf(page)
  await call('plan.create', { partId, machineLibraryItemId: machine })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await mode(page, 'Plan').click()
  await expect(inspector.getByText('Past the X travel')).toBeVisible()
  await shoot(page, 'df1638-ways')

  await inspector.getByRole('button', { name: 'Tile the setup' }).click()
  await expect(inspector.getByText('X 610 mm, travel 400 mm')).toBeVisible()
  await expect(inspector.getByText('X 610 mm, travel 400 mm')).toBeInViewport()
  await shoot(page, 'df1638-tiling')

  await page.keyboard.press('Escape')
  await inspector.getByRole('button', { name: 'Split in Design' }).click()
  await expect(mode(page, 'Design')).toBeChecked()
  await expect(inspector.getByRole('button', { name: 'Split part…' })).toBeVisible()
  await shoot(page, 'df1638-split')

  await mode(page, 'Plan').click()
  await dfyom.app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({ canceled: false, filePath: f })) as typeof dialog.showSaveDialog
  }, `${dfyom.dataDir}/shelf.nc`)
  await page.getByRole('button', { name: 'Export gCode…' }).click()
  const refused = page.getByRole('dialog')
  await expect(
    refused.getByText(/more than the 400 mm travel\. Split the part in Design/),
  ).toBeVisible({
    timeout: 60_000,
  })
  await expect(refused.getByText(/A check of the plan failed/)).toHaveCount(0)
  await shoot(page, 'df1638-export')
})

test('a hole across the joint is said in Design @design', async ({ dfyom }) => {
  const page = await dfyom.app.firstWindow()
  const { call, partId } = await shelf(page)
  await call('design.pocket.add', {
    partId,
    name: 'Cable hole',
    shape: { kind: 'circle', center: ['300', '205'], diameter: '60' },
    depth: '17',
  })
  await call('design.split.set', split(partId))
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const card = inspector.getByText('Feature across the joint').first()
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await inspector.getByRole('button', { name: 'About Feature across the joint' }).first().click()
  await expect(page.getByText(/The joint runs through Cable hole/).last()).toBeVisible()
  await shoot(page, 'df1639-across')
})

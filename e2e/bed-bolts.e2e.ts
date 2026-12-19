// Bed bolts in Plan in the real app (hardening DF198 BH4): a 3020 (300 × 200 travel) with the
// bed-hole-pattern doc's worked example (BQ1 open: a fixture, not the user's bed), the board placed
// at X 22.8, Y 17. The setup inspector's Workholding: Add › Bolt in a bed hole puts a screw in B2
// (the free hole nearest the stock corner); the Hole field moves it to C3; the [⌖] pick then sets
// D4 from the viewport's hole targets. Each change is one `plan.workholding.set` with `hole`, which
// `plan.get` shows. Windows stay hidden (fixture).
// With DFYOM_BH4_SHOTS=<dir>: bh4-pick (the hole targets) and bh4-bolt (the bolt drawn in its
// hole), light and dark, 1280 wide.
// BH5, bed bolts in Run: a board with a small pocket from each face (two setups), both bolted in B2
// and O2. The virtual machine lays the stock at the placement and zeroes on its corner; G54 set
// 6 mm right of it: the drift notice names the bolt in O2, and a 10 mm X+ step toward the bolt in
// B2 stops 2 mm from it where it is (WCS X −2), not where the plan's placement puts it (X 4).
// Back on the corner, setup 1 runs; the setup change lists the bolts by hole ("B2, O2"). With
// DFYOM_BH5_SHOTS=<dir>: bh5-guard and bh5-setup-change, light and dark, 1280 wide.
// BH6, tiling on the bed: a 288 × 400 board placed at X 22.8 Y 17, bolted in B2 and O10, tiled in
// the Tiling section with a 45 mm overlap: the push is rounded down to 140 mm (7 holes of 20 mm,
// overlap 50), the section says "Push 7 holes × 20 mm"; tile 2's bolts sit at the same stock spot
// (O10 → O3, B2 off the bed in front, "Off the bed"). With DFYOM_BH6_SHOTS=<dir>: bh6-tiling and
// bh6-copy, light and dark, 1280 wide.
// Doc: docs/modes/bed-hole-pattern.md#4-bolts-on-the-holes-as-obstacles, #implementation-notes-bh5
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openInspectorGroup, test } from './app.fixture'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_BH4_SHOTS']
const BH5_SHOTS = process.env['DFYOM_BH5_SHOTS']
const BH6_SHOTS = process.env['DFYOM_BH6_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** With DFYOM_BH4_SHOTS: `name`-light.png and -dark.png (the theme set as Settings does). */
async function shots(page: Page, name: string, show?: Locator, dir = SHOTS): Promise<void> {
  if (dir === undefined) return
  await show?.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${dir}/${name}-${theme}.png` })
  }
}

/** The board, a flat 6 mm and the 3020 with the doc's worked example (BQ1 open: a fixture). */
async function library(page: Page): Promise<{ stock: { id: string }; machine: { id: string } }> {
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '288',
      width: '160',
      thickness: '12',
      material: { name: 'Birch ply', class: 'softwood' },
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      maxStickout: '30',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
      bed: {
        grids: [{ at: ['16.8', '10'], pitch: ['20', '20'], count: [15, 10] }],
        holeDiameter: '6.5',
        thread: 'M6',
        bolt: { headDiameter: '10', headHeight: '8' },
      },
    },
  })
  return { stock, machine }
}

interface PlanView {
  plan: { setups: { id: string; name: string; workholding?: { kind: string; hole?: string }[] }[] }
}

test('bed bolts (DF198 BH4): a bolt in a bed hole, by the Hole field and by the viewport pick @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const { stock, machine } = await library(page)
  await call(page, 'project.create', { name: 'Jewellery box', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Box layer',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.5' })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const get = () => call<PlanView>(page, 'plan.get', { planId })
  const setupId = (await get()).plan.setups[0]!.id
  await call(page, 'plan.setup.update', { planId, setupId, placement: { x: '22.8', y: '17' } })
  const holes = async () =>
    ((await get()).plan.setups[0]!.workholding ?? []).map((i) => `${i.kind} ${i.hole ?? ''}`)

  // ── Plan: the setup's Workholding ─────────────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const section = inspector.getByRole('region', { name: /^Workholding/ })
  await expect(section).toBeVisible()

  // ── Add › Bolt in a bed hole: B2, the free hole nearest the stock corner ──────────────────
  await section.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('menuitem', { name: 'Bolt in a bed hole' }).click()
  await expect.poll(holes).toEqual(['screw B2'])
  const fields = section.getByRole('group', { name: 'Item Screw 1' })
  await expect(fields.locator('[data-bed-bolt-at="stock"]')).toHaveText(/X 14 mm · Y 13 mm/)

  // ── 1. By the Hole field: C3 ──────────────────────────────────────────────────────────────
  await fields.getByRole('combobox', { name: 'Hole' }).click()
  await page.getByRole('option', { name: /^C3 · / }).click()
  await expect.poll(holes).toEqual(['screw C3'])
  await expect(fields.locator('[data-bed-bolt-at="stock"]')).toHaveText(/X 34 mm · Y 33 mm/)

  // ── 2. By the viewport pick: D4 ───────────────────────────────────────────────────────────
  await fields.getByRole('button', { name: 'Pick the hole in the view' }).click()
  const viewport = page.getByRole('region', { name: '3D viewport' })
  const targets = viewport.locator('[data-pick="bedHole"]')
  await expect(targets).toHaveCount(150)
  await expect(viewport.locator('[data-pick-key="C3"]')).toHaveAttribute('aria-pressed', 'true')
  await shots(page, 'bh4-pick', section)
  await viewport.locator('[data-pick-key="D4"]').click()
  await expect.poll(holes).toEqual(['screw D4'])
  await expect(targets).toHaveCount(0)
  await expect(fields.locator('[data-bed-bolt-at="stock"]')).toHaveText(/X 54 mm · Y 53 mm/)
  await expect(fields.getByRole('combobox', { name: 'Hole' })).toHaveText(/D4/)
  await shots(page, 'bh4-bolt', section)
})

interface StatusView {
  state: string
  mpos: number[]
  wpos: number[]
  workZero: number[]
  job?: { phase: string }
}

test('bed bolts in Run (DF198 BH5): at the hole when the stock sits off the plan, the setup change by hole @run @plan', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const { stock, machine } = await library(page)
  await call(page, 'project.create', { name: 'Bolted board', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Board',
    stockLibraryItemId: stock.id,
  })
  // a small pocket from each face in the middle of the board: two setups, far from the bolts
  const pocket = { kind: 'rectangle', center: ['144', '80'], length: '12', width: '12' }
  await call(page, 'design.pocket.add', { partId, shape: pocket, depth: '2' })
  await call(page, 'design.pocket.add', { partId, on: 'stock.bottom', shape: pocket, depth: '2' })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const plan = await call<PlanView>(page, 'plan.get', { planId })
  expect(plan.plan.setups).toHaveLength(2)
  // both setups bolted through the board's holes into B2 and O2 (stock (14, 13) and (274, 13))
  for (const setup of plan.plan.setups) {
    await call(page, 'plan.setup.update', {
      planId,
      setupId: setup.id,
      placement: { x: '22.8', y: '17' },
    })
    await call(page, 'plan.workholding.set', {
      planId,
      setupId: setup.id,
      items: [
        { kind: 'screw', hole: 'O2' },
        { kind: 'screw', hole: 'B2' },
      ],
    })
  }
  // the top first, so the scene shows the board as it lies (a bottom setup is drawn in the part frame)
  const top = plan.plan.setups.find((x) => x.name === 'Top')!
  await call(page, 'plan.setup.move', { planId, setupId: top.id, toIndex: 0 })
  const status = () => call<StatusView>(page, 'run.status.get')

  // ── Run: the virtual machine lays the stock at the placement and zeroes on its corner ──────
  await page.getByRole('radio', { name: 'Run' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector', includeHidden: true })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machineGroup = page.getByRole('group', { name: 'Machine', includeHidden: true })
  await call(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 'max',
    prepare: true,
  })
  await expect(machineGroup.getByText('Idle')).toBeVisible({ timeout: 60_000 })
  const corner = (await status()).workZero
  // the stock corner at the placement: MPos (−300 + 22.8, −200 + 17)
  expect(corner[0]).toBeCloseTo(-277.2, 3)
  expect(corner[1]).toBeCloseTo(-183, 3)
  const line = inspector.locator('[data-workholding-trust]')
  await expect(line).toHaveAttribute('data-workholding-trust', 'trusted')
  await expect(inspector.locator('[data-stock-corner-drift]')).toHaveCount(0)

  // ── G54 set 6 mm right of the stock: the drift names the bolt it brings closer to the cut ──
  const shift = async (by: number) => {
    const s = await status()
    await call(page, 'run.workZero.set', { axes: ['x'], values: [s.wpos[0]! - by, 0, 0] })
    await expect.poll(async () => (await status()).workZero[0]).toBeCloseTo(s.workZero[0]! + by, 3)
  }
  await shift(6)
  const drift = inspector.locator('[data-stock-corner-drift="x"]')
  await expect(drift).toContainText('X off by 6.000 mm')
  await expect(drift.locator('[data-stock-corner-bolts]')).toHaveText('Bolt O2')
  await expect(drift).toContainText('The bolt in O2 is 6.000 mm closer to the cut than in the plan')

  // ── The guard: the bolt in B2 where it is (WCS X 8), not where the plan puts it (X 14) ──────
  // the tool left of the stock at the bolt's Y, 4 mm above the stock top: across at the top, down
  const g54 = (await status()).workZero
  const start = [-20 + g54[0]!, 13 + g54[1]!, 4 + g54[2]!]
  const moveTo = async (to: number[]) => {
    await call(page, 'run.machine.jog', { to, feed: 5000 })
    await expect
      .poll(async () => {
        const s = await status()
        return s.state === 'Idle' && Math.hypot(...s.mpos.map((v, i) => v - to[i]!)) < 1e-3
      })
      .toBe(true)
  }
  await moveTo([start[0]!, start[1]!, (await status()).mpos[2]!])
  await moveTo(start)
  await navigator.getByRole('radio', { name: '10 mm', exact: true }).click()
  const xPlus = navigator.getByRole('button', { name: 'Jog X+' })
  await xPlus.scrollIntoViewIfNeeded()
  // X −20 → −10: clear of both
  await xPlus.click()
  await expect.poll(async () => (await status()).wpos[0]).toBeCloseTo(-10, 3)
  await expect(machineGroup.getByText('Idle')).toBeVisible()
  // → 0 would pass the planned bolt's stop (X 4); the bolt where it is stops it at X −2
  await xPlus.click()
  const notice = navigator.locator('[data-guard-notice] [role="status"]')
  await expect(notice).toHaveText(/^Stopped 2(\.0)? mm from Screw 2 \(tool\)$/)
  await expect(machineGroup.getByText('Idle')).toBeVisible()
  const x = (await status()).wpos[0]!
  expect(x).toBeLessThanOrEqual(-2)
  expect(x).toBeGreaterThan(-2.05)
  await page.getByRole('button', { name: 'Fit' }).click()
  await shots(page, 'bh5-guard', undefined, BH5_SHOTS)
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menuitem', { name: 'Top' }).click()
  await shots(page, 'bh5-guard-top', undefined, BH5_SHOTS)

  // ── Back on the stock corner, setup 1 runs; the setup change lists the bolts by hole ───────
  await shift(-6)
  await moveTo([start[0]!, start[1]!, -2])
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const go = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(go).toBeEnabled({ timeout: 30_000 })
  await go.click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const change = page.getByRole('dialog', { name: /^Setup change: setup 2\b/ })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible())
          await waits().getByRole('button', { name: 'Continue' }).click()
        return change.isVisible()
      },
      { timeout: 180_000 },
    )
    .toBe(true)
  const bolts = change.locator('[data-bed-bolts]')
  await expect(bolts).toHaveText('B2, O2')
  await bolts.scrollIntoViewIfNeeded()
  await shots(page, 'bh5-setup-change', undefined, BH5_SHOTS)
  expect(dfyom.rendererErrors).toEqual([])
})

interface TiledView {
  plan: {
    setups: {
      id: string
      name: string
      tile?: { index: number; count: number; window: number; overlap: number; asked?: number }
      workholding?: { kind: string; hole?: string }[]
    }[]
  }
}

test('tiling on the bed (DF198 BH6): the push in whole hole pitches, the copies’ bolts shifted @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const { machine } = await library(page)
  // the DF184 layer: 400 mm along Y on the 200 mm Y travel, placed at X 22.8 Y 17
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Long board',
      shape: 'block',
      length: '288',
      width: '400',
      thickness: '18',
      material: { name: 'Birch ply', class: 'softwood' },
    },
  })
  await call(page, 'project.create', { name: 'Tiled layer', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Layer',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.5' })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const get = () => call<TiledView>(page, 'plan.get', { planId })
  const setupId = (await get()).plan.setups[0]!.id
  await call(page, 'plan.setup.update', { planId, setupId, placement: { x: '22.8', y: '17' } })
  // bolted through the board's holes into B2 (front) and O10 (back)
  await call(page, 'plan.workholding.set', {
    planId,
    setupId,
    items: [
      { kind: 'screw', hole: 'B2' },
      { kind: 'screw', hole: 'O10' },
    ],
  })

  // ── Plan: the setup's Tiling section, overlap 45 mm ───────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const tiling = await openInspectorGroup(inspector, 'Tiling')
  await expect(tiling).toBeVisible()
  const overlap = tiling.getByLabel('Overlap', { exact: true })
  await overlap.fill('45')
  await overlap.press('Enter')
  await tiling.getByRole('button', { name: 'Tile this setup' }).click()

  // ── the push rounded down to 7 holes of 20 mm: 145 → 140, overlap 50 ──────────────────────
  await expect.poll(async () => (await get()).plan.setups.length).toBe(3)
  const tiled = (await get()).plan.setups
  expect(tiled.map((s) => [s.tile?.window, s.tile?.overlap, s.tile?.asked])).toEqual([
    [190, 50, 45],
    [190, 50, 45],
    [190, 50, 45],
  ])
  const holesOf = (n: number) => tiled[n]!.workholding!.map((i) => i.hole)
  expect(holesOf(0)).toEqual(['B2', 'O10'])
  // the same spot on the stock: O10 → O3; B2 falls in front of the bed (row −5)
  expect(holesOf(1)).toEqual(['B-5', 'O3'])
  const line = inspector.locator('[data-tile-pitch]')
  await expect(line).toHaveText('Push 7 holes × 20 mm · overlap 50 mm (45 mm entered)')
  await expect(tiling.getByLabel('Overlap', { exact: true })).toHaveValue(/^45/)
  const warnings = await call<{ warnings: { rule?: string; message: string }[] }>(
    page,
    'plan.warning.list',
    { planId },
  )
  expect(warnings.warnings.find((w) => w.rule === 'stepToPitch')?.message).toMatch(
    /push 140 mm \(7 holes of 20 mm\) instead of 145 mm/,
  )
  await shots(page, 'bh6-tiling', line, BH6_SHOTS)

  // ── tile 2: Screw 2 in O3 at the same stock spot, Screw 1 off the bed ─────────────────────
  await setups
    .getByRole('button', { name: /^2\. Top, tile 2/ })
    .click({ position: { x: 64, y: 12 } })
  const section = inspector.getByRole('region', { name: /^Workholding/ })
  await expect(section).toBeVisible()
  const item = (name: string) => section.getByRole('group', { name: `Item ${name}` })
  const open = async (name: string) => {
    if ((await item(name).count()) === 0)
      await section.getByRole('button', { name: new RegExp(`^${name}\\b`) }).click()
    await expect(item(name)).toBeVisible()
  }
  await open('Screw 1')
  await expect(item('Screw 1').locator('[data-bed-bolt-at="stock"]')).toHaveText(/Off the bed/)
  await open('Screw 2')
  await expect(item('Screw 2').locator('[data-bed-bolt-at="stock"]')).toHaveText(
    /X 274 mm · Y 173 mm/,
  )
  await expect(item('Screw 2').getByRole('combobox', { name: 'Hole' })).toHaveText(/O3/)
  await page.getByRole('button', { name: 'Fit' }).click()
  await shots(page, 'bh6-copy', item('Screw 2'), BH6_SHOTS)
  expect(dfyom.rendererErrors).toEqual([])
})

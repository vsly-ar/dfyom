// The Plan operation workbench shell (v0.7 PW5) in the built app, hidden like every window: a
// selected plan operation opens the Plan dock (Passes · Feeds · Presets) under the 3D view and the
// canvas control at its top left; the inspector keeps the operation level (no Cut / Feeds / Design
// tabs); the pass list shows the pocket's Clearing and Walls passes, `[`/`]` step them and Walls
// shows its own params; `W` toggles the Drawing (the default, PW9) and the 3D view; Ctrl/Cmd+Shift+J collapses
// the dock; a setup selected hides it; a click on a toolpath in the 3D view selects its operation,
// whose toolpath then stands out. With DFYOM_PW5_SHOTS=<dir> it writes the review captures
// (1280 × 800 light and dark: nothing selected, a setup, an operation on each dock tab, the
// Drawing; 1024 × 700 narrow).
// Doc: docs/plans/proposal-plan-workbench.md#layout, #implementation-pw5
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, revealField, test, planDockTab } from './app.fixture'

const SHOTS = process.env['DFYOM_PW5_SHOTS']
/** PW6: the separate finishing and drilling passes' captures (1280 × 800, light). */
const SHOTS6 = process.env['DFYOM_PW6_SHOTS']
/** PW13: the advanced strategies' captures (as PW6's). */
const SHOTS13 = process.env['DFYOM_PW13_SHOTS']
/** PW14: the decorative finishes' captures (as PW6's). */
const SHOTS14 = process.env['DFYOM_PW14_SHOTS']
/** PW15: spiral, radial, perlée and fluting: a drawing and a simulation close-up of each. */
const SHOTS15 = process.env['DFYOM_PW15_SHOTS']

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
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/pw5-${name}-${theme}.png` })
  }
  await page.evaluate(() =>
    (
      globalThis as unknown as {
        document: { documentElement: { removeAttribute(n: string): void } }
      }
    ).document.documentElement.removeAttribute('data-theme'),
  )
}

/**
 * PW6's review captures: light and dark at 1280 × 800, then light at 1024 × 700 (the narrow
 * arrangement, where the params pane is narrowest), back to 1280 × 800. `before` re-reveals what
 * the capture is about after the resize.
 */
async function shoot6(page: Page, name: string, before?: () => Promise<void>): Promise<void> {
  await shootTo(SHOTS6, 'pw6', page, name, before)
}

/** `shoot6`'s captures into `dir` with file names `<prefix>-<name>-…` (PW13: `pw13`). */
async function shootTo(
  dir: string | undefined,
  prefix: string,
  page: Page,
  name: string,
  before?: () => Promise<void>,
): Promise<void> {
  if (dir === undefined) return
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
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${dir}/${prefix}-${name}-${t}.png` })
  }
  await theme('light')
  await page.setViewportSize({ width: 1024, height: 700 })
  await page.waitForTimeout(300)
  await before?.()
  await page.mouse.move(1, 1)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/${prefix}-${name}-1024-light.png` })
  await theme(null)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.waitForTimeout(300)
}

/**
 * A block with a pocket and a hole, a flat end mill and a drill, a machine, the plan; `drilling`
 * (PW6) adds a 12 mm deep drilled hole.
 */
async function workbenchPlan(page: Page, drilling = false): Promise<string> {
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
  const alu = {
    name: 'Alu',
    materialClass: 'aluminum',
    spindleSpeed: '18000',
    feedRate: '600',
    plungeRate: '150',
    stepdown: '0.5',
    stepover: '2.4',
  }
  for (const tool of [
    { name: 'Flat 6', type: 'flatEndMill', diameter: '6', fluteLength: '20' },
    { name: 'Drill 5', type: 'drill', diameter: '5', fluteLength: '30', pointAngle: '118' },
  ])
    await call('library.tool.add', {
      values: {
        overallLength: '60',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [alu],
        ...tool,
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
  await call('project.create', { name: 'Workbench', unitSystem: 'mm' })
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
  if (drilling)
    await call('design.drilling.add', {
      partId,
      center: ['80', '10'],
      diameter: '5',
      bottom: 'drillPoint',
      depth: '12',
    })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

const dockOf = (page: Page): Locator => page.getByRole('region', { name: 'Dock' })

/** Every button in `region` ends inside the region's right edge (nothing clipped by the pane). */
async function expectFits(region: Locator): Promise<void> {
  // runs in the renderer; this tsconfig has no DOM lib, hence the structural type
  type Box = { getBoundingClientRect(): { right: number; width: number }; textContent: string }
  const edge = await region.evaluate((el) => (el as unknown as Box).getBoundingClientRect().right)
  const rights = await region
    .getByRole('button')
    .evaluateAll((els) =>
      (els as unknown as Box[])
        .filter((e) => e.getBoundingClientRect().width > 0)
        .map((e) => [e.textContent, e.getBoundingClientRect().right] as const),
    )
  for (const [label, right] of rights)
    expect(right, `"${label}" ends inside the params pane`).toBeLessThanOrEqual(edge + 0.5)
}

test('PW6: a floor pass with its own feeds, a walls pass speed, a drilling peck schedule @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await workbenchPlan(page, true)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const dock = dockOf(page)
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()

  // ── Add pass → Floor: Clearing, Walls, Floor; its allowance ────────────────────────────────
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await dock.getByRole('button', { name: 'Add pass' }).click()
  await page.getByRole('menuitem', { name: 'Floor' }).click()
  await expect(passes.getByRole('button')).toHaveText([/Clearing/, /Walls/, /Floor/])
  await passes.getByRole('button', { name: /^Floor/ }).click()
  const floorParams = dock.getByRole('region', { name: 'Floor' })
  await expect(floorParams.getByLabel('Floor allowance', { exact: true })).toHaveValue('0.2 mm')
  await shoot6(page, 'floor-pass')

  // ── the Feeds tab: the walls and floor passes' own feeds, entered per pass ─────────────────
  await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
  const walls = dock.getByRole('region', { name: 'Walls feeds' })
  const floor = dock.getByRole('region', { name: 'Floor feeds' })
  await expect(walls.getByLabel('Spindle speed', { exact: true })).toBeVisible()
  await expect(floor.getByLabel('Stepover', { exact: true })).toBeVisible()
  const rpm = walls.getByLabel('Spindle speed', { exact: true })
  await rpm.fill('20000')
  await rpm.press('Enter')
  const feed = floor.getByLabel('Feed rate', { exact: true })
  await feed.fill('400')
  await feed.press('Enter')
  await page.mouse.click(1, 400)
  // entered values read in their unit, as the preset's do
  await expect(walls.getByLabel('Spindle speed', { exact: true })).toHaveValue('20000 rpm')
  await expect(floor.getByLabel('Feed rate', { exact: true })).toHaveValue('400 mm/min')
  const row = (
    await bridgeCall<{
      operations: {
        kind: string
        finishFeeds: Record<string, Record<string, { value: number; source: string } | null>>
      }[]
    }>(page, 'plan.operation.list', { planId })
  ).operations.find((o) => o.kind === 'pocket')!
  expect(row.finishFeeds['walls']!['spindleSpeed']).toMatchObject({
    value: 20000,
    source: 'override',
  })
  expect(row.finishFeeds['floor']!['feedRate']).toMatchObject({ value: 400, source: 'override' })
  await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
  // an entered walls feed rate too, its note and way back in view
  const wallsFeed = walls.getByLabel('Feed rate', { exact: true })
  await wallsFeed.fill('900')
  await wallsFeed.press('Enter')
  await page.mouse.click(1, 400)
  await expect(wallsFeed).toHaveValue('900 mm/min')
  await wallsFeed.scrollIntoViewIfNeeded()
  await shoot6(page, 'finish-feeds', async () => {
    await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
    await wallsFeed.scrollIntoViewIfNeeded()
  })

  // ── the drilling: a decreasing peck schedule ───────────────────────────────────────────────
  const drillingRow = list.getByRole('button', { name: /^Drilling 1/ }).first()
  await drillingRow.click()
  await expect(inspector.getByRole('heading', { name: 'Drilling 1' })).toBeVisible()
  const listed = (
    await bridgeCall<{ operations: { id: string; kind: string; designOperationIds: string[] }[] }>(
      page,
      'plan.operation.list',
      { planId },
    )
  ).operations
  // the drilled hole (the bolt hole is a feature's operation)
  const drilling = listed.filter((o) => o.kind === 'drilling').at(-1)
  expect(drilling, JSON.stringify(listed)).toBeDefined()
  const drillingId = drilling!.id
  await bridgeCall(page, 'plan.operation.update', {
    planId,
    planOperationId: drillingId,
    passes: [{ params: { cycle: 'peck', peckDepth: '3', peckDecrement: '0.5', minPeck: '1' } }],
  })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const drillParams = dock.getByRole('region', { name: 'Drilling' })
  await revealField(drillParams, 'Peck decrement')
  await expect(drillParams.getByLabel('Peck decrement', { exact: true })).toHaveValue('0.5')
  await expect(drillParams.getByLabel('Minimum peck', { exact: true })).toHaveValue('1')
  await drillParams.getByLabel('Peck decrement', { exact: true }).scrollIntoViewIfNeeded()
  // nothing in the params pane is cut off on the right: the entered note's way back fits
  await expectFits(drillParams)
  await shoot6(page, 'drill-pass', async () => {
    await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
    await drillParams.getByLabel('Peck decrement', { exact: true }).scrollIntoViewIfNeeded()
    await expectFits(drillParams)
  })

  // ── every toolpath generates ───────────────────────────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
})

test('PW13: the walls pass’s direction and leads, the clearing’s order and helix angle behind More @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await workbenchPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const dock = dockOf(page)
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  const strategy = async () =>
    (
      await bridgeCall<{ operations: { kind: string; strategy: Record<string, unknown> }[] }>(
        page,
        'plan.operation.list',
        { planId },
      )
    ).operations.find((o) => o.kind === 'pocket')!.strategy

  // ── Walls: More › Cut direction Conventional, Lead-in/out Line ─────────────────────────────
  await passes.getByRole('button', { name: /^Walls/ }).click()
  const walls = dock.getByRole('region', { name: 'Walls', exact: true })
  const wallsMore = walls.getByRole('button', { name: /More/ })
  await expect(wallsMore).toContainText('Lead-in/out')
  if ((await wallsMore.getAttribute('aria-expanded')) !== 'true') await wallsMore.click()
  const direction = walls.getByRole('radiogroup', { name: 'Cut direction' })
  await expect(direction.getByRole('radio', { name: 'Climb' })).toBeChecked()
  await expect(walls.getByLabel('Lead radius', { exact: true })).toHaveValue('3 mm')
  await direction.getByRole('radio', { name: 'Conventional' }).click()
  await expect(direction.getByRole('radio', { name: 'Conventional' })).toBeChecked()
  await walls
    .getByRole('radiogroup', { name: 'Lead-in/out' })
    .getByRole('radio', { name: 'Line' })
    .click()
  // straight leads have no radius
  await expect(walls.getByLabel('Lead radius', { exact: true })).toHaveCount(0)
  await expect.poll(async () => (await strategy())['finishDirection']).toBe('conventional')
  expect((await strategy())['lead']).toBe('line')
  await expectFits(walls)
  await shootTo(SHOTS13, 'pw13', page, 'walls-more', async () => {
    await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
    await passes.getByRole('button', { name: /^Walls/ }).click()
    await expectFits(walls)
  })

  // ── Clearing: More › Order By region, Helix angle ──────────────────────────────────────────
  await passes.getByRole('button', { name: /^Clearing/ }).click()
  const clearing = dock.getByRole('region', { name: 'Clearing', exact: true })
  await revealField(clearing, 'Helix angle')
  // the helix angle follows the ramp angle until entered
  await expect(clearing.getByLabel('Helix angle', { exact: true })).toHaveValue('3°')
  await clearing
    .getByRole('radiogroup', { name: 'Order' })
    .getByRole('radio', { name: 'By region' })
    .click()
  const helix = clearing.getByLabel('Helix angle', { exact: true })
  await helix.fill('2')
  await helix.press('Enter')
  await page.mouse.click(1, 400)
  await expect.poll(async () => (await strategy())['helixAngle']).toBe(2)
  expect((await strategy())['order']).toBe('region')
  await helix.scrollIntoViewIfNeeded()
  await expectFits(clearing)
  await shootTo(SHOTS13, 'pw13', page, 'clearing-more', async () => {
    await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
    await passes.getByRole('button', { name: /^Clearing/ }).click()
    await clearing.getByLabel('Helix angle', { exact: true }).scrollIntoViewIfNeeded()
  })

  // ── the toolpath generates with them ───────────────────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
})

test('PW14: a texture pass on the pocket floor with its own ball, drawn and simulated @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await workbenchPlan(page)
  await bridgeCall(page, 'library.tool.add', {
    values: {
      name: 'Ball 6',
      type: 'ballEndMill',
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
          feedRate: '800',
          plungeRate: '200',
          stepdown: '0.5',
          stepover: '1',
        },
      ],
    },
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const dock = dockOf(page)
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })

  // ── Add pass › Texture: its own tool, the auto ball ──────────────────────────────────────────
  await dock.getByRole('button', { name: 'Add pass' }).click()
  await page.getByRole('menuitem', { name: 'Texture' }).click()
  const row = passes.getByRole('button', { name: /^Texture/ })
  await expect(row).toContainText('Ball 6')
  await row.click()
  const texture = dock.getByRole('region', { name: 'Texture', exact: true })
  // its tool Select sits above the params group
  await expect(dock.getByRole('combobox', { name: 'Tool' })).toBeVisible()
  // the defaults resolved for the ball: 0.5 mm deep
  await expect(texture.getByLabel('Max depth', { exact: true })).toHaveValue('0.5 mm')
  const depth = texture.getByLabel('Max depth', { exact: true })
  await depth.fill('0.6')
  await depth.press('Enter')
  await page.mouse.click(1, 400)
  const decor = async () =>
    (
      await bridgeCall<{ operations: { id: string; strategy: Record<string, unknown> }[] }>(
        page,
        'plan.operation.list',
        { planId },
      )
    ).operations.find((o) => o.id.endsWith('_texture'))
  await expect.poll(async () => (await decor())?.strategy['depthMax']).toBe(0.6)
  await expectFits(texture)

  // ── generated, drawn (pitch is not a texture's; its max depth is) and simulated ──────────────
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('No toolpath')).toHaveCount(0)
  await shootTo(SHOTS14, 'pw14', page, 'texture-drawing', async () => {
    await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
    await passes.getByRole('button', { name: /^Texture/ }).click()
  })
  // PW14b: the drawing shades the pattern (its relief) under the toolpath
  await expect(sheet.getByTestId('drawing-relief')).toHaveCount(1)
  // PW14b: with the texture shown, the Feeds tab is the texture's own (its ball's preset)
  await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
  const own = dock.locator('[data-decor-feeds="texture"]')
  await expect(own).toBeVisible()
  const feed = own.getByLabel('Feed rate', { exact: true })
  await expect(feed).toHaveValue(/^800 mm\/min/)
  await feed.fill('900')
  await feed.press('Enter')
  await page.mouse.click(1, 400)
  const decorFeeds = async () =>
    (
      await bridgeCall<{
        operations: { id: string; feeds: Record<string, { value: number } | null> }[]
      }>(page, 'plan.operation.list', { planId })
    ).operations.find((o) => o.id.endsWith('_texture'))?.feeds['feedRate']?.value
  await expect.poll(decorFeeds).toBe(900)
  await shootTo(SHOTS14, 'pw14', page, 'texture-feeds')
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  // the simulation plays the texture pass to its end
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  const time = bar.getByTestId('plan-sim-time')
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${total} / ${total}`)
  await shootTo(SHOTS14, 'pw14', page, 'texture-simulation')
  // PW14b: close up on the pocket's floor
  if (SHOTS14 !== undefined) {
    await bar.getByRole('slider', { name: 'Time' }).focus()
    await page.keyboard.press('End')
    await expect(time).toHaveText(`${total} / ${total}`)
    await page.mouse.move(565, 330)
    for (let k = 0; k < 1; k++) {
      await page.mouse.wheel(0, -60)
      await page.waitForTimeout(150)
    }
    await page.waitForTimeout(800)
    await shootTo(SHOTS14, 'pw14', page, 'texture-simulation-close')
  }
  // PW14b: the 3D view lays the relief on the pocket's floor too
  await canvas.getByRole('radio', { name: '3D' }).click()
  await shootTo(SHOTS14, 'pw14', page, 'texture-3d')
})

test('PW15: spiral, radial, perlée and fluting on the pocket floor, each drawn and simulated @plan', async ({
  dfyom,
}) => {
  test.setTimeout(600_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await workbenchPlan(page)
  const ball = await bridgeCall<{ id: string }>(page, 'library.tool.add', {
    values: {
      name: 'Ball 6',
      type: 'ballEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const dock = dockOf(page)
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })

  // ── Add pass › each pattern: its own tool (perlée the flat end mill, the others the ball) ────
  const patterns = [
    { name: 'Spiral', id: 'spiral', tool: 'Ball 6' },
    { name: 'Radial', id: 'radial', tool: 'Ball 6' },
    { name: 'Perlée', id: 'perlee', tool: 'Flat 6' },
    { name: 'Fluting', id: 'flute', tool: 'Ball 6' },
  ] as const
  for (const p of patterns) {
    await dock.getByRole('button', { name: 'Add pass' }).click()
    await page.getByRole('menuitem', { name: p.name, exact: true }).click()
    // its row names its tool (shown when it is not the operation's)
    await expect(
      passes.getByRole('button', { name: new RegExp(`^${p.name}`) }),
    ).toHaveAccessibleName(`${p.name}, ${p.tool}`)
  }
  const ops = async () =>
    (
      await bridgeCall<{ operations: { id: string; strategy: Record<string, unknown> }[] }>(
        page,
        'plan.operation.list',
        { planId },
      )
    ).operations
  // perlée's defaults follow its tool: 12 mm spots, 6 mm apart, 0.1 mm deep
  await expect
    .poll(async () => (await ops()).find((o) => o.id.endsWith('_perlee'))?.strategy)
    .toMatchObject({ spot: 12, pitch: 6, depthMax: 0.1 })
  // the spiral's params: waves per turn and the centre, under its own group
  await passes.getByRole('button', { name: /^Spiral/ }).click()
  const spiral = dock.getByRole('region', { name: 'Spiral', exact: true })
  const waves = spiral.getByLabel('Waves per turn', { exact: true })
  await revealField(spiral, 'Waves per turn')
  await waves.fill('12')
  await waves.press('Enter')
  await page.mouse.click(1, 400)
  await expect
    .poll(async () => (await ops()).find((o) => o.id.endsWith('_spiral'))?.strategy['waves'])
    .toBe(12)
  await expectFits(spiral)

  // ── one pattern at a time: the others off, generated, drawn (its relief) and simulated ───────
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  const bar = page.getByRole('group', { name: 'Simulation' })
  for (const p of patterns) {
    await canvas.getByRole('radio', { name: 'Drawing' }).click()
    await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
    for (const q of patterns) {
      const on = passes.getByRole('checkbox', { name: `${q.name} on`, exact: true })
      if ((await on.isChecked()) !== (q === p)) await on.click()
    }
    await passes.getByRole('button', { name: new RegExp(`^${p.name}`) }).click()
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('No toolpath')).toHaveCount(0)
    // PW15b: the relief arrives from the window's relief worker
    const relief = sheet.getByTestId('drawing-relief')
    await expect(relief).toHaveCount(1)
    console.log(
      `PW15b relief ${p.id}: ${await relief.getAttribute('data-relief-ms')} ms in the worker`,
    )
    // PW15b: the decorative pass's rpm clamp to the machine's max is no finding
    await expect(page.getByText('Spindle speed above the max')).toHaveCount(0)
    await shootTo(SHOTS15, 'pw15', page, `${p.id}-drawing`, async () => {
      await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
      await passes.getByRole('button', { name: new RegExp(`^${p.name}`) }).click()
    })
    // its own feeds
    await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
    await expect(dock.locator(`[data-decor-feeds="${p.id}"]`)).toBeVisible()
    // the simulation plays it to its end; close up on the floor
    await canvas.getByRole('radio', { name: 'Simulation' }).click()
    await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
    const time = bar.getByTestId('plan-sim-time')
    const total = ((await time.textContent()) ?? '').split(' / ')[1]!
    await bar.getByRole('slider', { name: 'Time' }).focus()
    await page.keyboard.press('End')
    await expect(time).toHaveText(`${total} / ${total}`)
    if (SHOTS15 !== undefined) {
      // in on the floor and back out after, so each pattern gets the same close-up
      const zoom = async (dy: number) => {
        await page.mouse.move(565, 330)
        for (let k = 0; k < 2; k++) {
          await page.mouse.wheel(0, dy)
          await page.waitForTimeout(150)
        }
        await page.waitForTimeout(950)
      }
      await zoom(-60)
      await page.mouse.move(1, 1)
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${SHOTS15}/pw15-${p.id}-simulation-close-light.png` })
      await zoom(60)
    }
  }

  // ── PW15b: perlée with the ball: its own defaults (a dimple and a ring per spot) ─────────────
  if (SHOTS15 !== undefined) {
    const pocketId = (await ops()).find((o) => o.id.endsWith('_flute'))!.id.replace(/_flute$/, '')
    const passId = (
      await bridgeCall<{ plan: { setups: { passes: { id: string; type: string }[] }[] } }>(
        page,
        'plan.get',
        { planId },
      )
    ).plan.setups[0]!.passes.find((x) => x.type === 'perlee')!.id
    await bridgeCall(page, 'plan.operation.update', {
      planId,
      planOperationId: pocketId,
      passes: [{ id: passId, tool: ball.id }],
    })
    await canvas.getByRole('radio', { name: 'Drawing' }).click()
    await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
    for (const q of patterns) {
      const on = passes.getByRole('checkbox', { name: `${q.name} on`, exact: true })
      if ((await on.isChecked()) !== (q.id === 'perlee')) await on.click()
    }
    await passes.getByRole('button', { name: /^Perlée/ }).click()
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
    const relief = sheet.getByTestId('drawing-relief')
    await expect(relief).toHaveCount(1)
    console.log(
      `PW15b relief perlee-ball: ${await relief.getAttribute('data-relief-ms')} ms in the worker`,
    )
    await shootTo(SHOTS15, 'pw15', page, 'perlee-ball-drawing', async () => {
      await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
      await passes.getByRole('button', { name: /^Perlée/ }).click()
    })
    await canvas.getByRole('radio', { name: 'Simulation' }).click()
    await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
    const time = bar.getByTestId('plan-sim-time')
    const total = ((await time.textContent()) ?? '').split(' / ')[1]!
    await bar.getByRole('slider', { name: 'Time' }).focus()
    await page.keyboard.press('End')
    await expect(time).toHaveText(`${total} / ${total}`)
    await page.mouse.move(565, 330)
    for (let k = 0; k < 2; k++) {
      await page.mouse.wheel(0, -60)
      await page.waitForTimeout(150)
    }
    await page.waitForTimeout(950)
    await page.mouse.move(1, 1)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${SHOTS15}/pw15-perlee-ball-simulation-close-light.png` })
  }
})

test('PW5: the operation workbench – dock, canvas control, keys, inspector, 3D focus @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await workbenchPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const view = page.getByRole('region', { name: '3D viewport' })
  const dock = dockOf(page)
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  const pocketRow = list.getByRole('button', { name: /^Pocket 1/ })
  await expect(pocketRow).toBeVisible()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await expect(view).toHaveAttribute('data-toolpath-segments', /^[1-9]/)

  // ── nothing selected: the 3D view as before, no dock, no canvas control ─────────────────────
  await expect(dock).toHaveCount(0)
  await expect(page.getByRole('radiogroup', { name: 'Canvas view' })).toHaveCount(0)
  await shoot(page, 'nothing')

  // ── a setup selected: no dock either ────────────────────────────────────────────────────────
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top/ }).first().click()
  await expect(inspector.getByRole('heading', { name: 'Setup', exact: true })).toBeVisible()
  await expect(dock).toHaveCount(0)
  await shoot(page, 'setup')

  // ── a click on a toolpath in the 3D view selects its operation ─────────────────────────────
  const box = (await view.boundingBox())!
  const hover = page.getByTestId('toolpath-hover')
  let hit = false
  for (let y = 0.25; y <= 0.75 && !hit; y += 0.025)
    for (let x = 0.25; x <= 0.75 && !hit; x += 0.025) {
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y)
      await page.waitForTimeout(40)
      hit = await hover.isVisible()
    }
  expect(hit, 'a toolpath move under the pointer somewhere in the view').toBe(true)
  await page.mouse.down()
  await page.mouse.up()
  await expect(dock).toBeVisible()
  await expect(view).toHaveAttribute('data-toolpath-focused', /^\d+$/)

  // ── Pocket 1 selected: the workbench ────────────────────────────────────────────────────────
  // (the click above may have selected it already: a second click on its row would deselect)
  if (!(await inspector.getByRole('heading', { name: 'Pocket 1' }).isVisible()))
    await pocketRow.click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await expect(dock).toBeVisible()
  await expect(view).toHaveAttribute('data-toolpath-focused', /^\d+$/)
  // the inspector keeps the operation level: Tool, Tool setup, Part (plan copy); no tabs
  await expect(inspector.getByRole('tablist')).toHaveCount(0)
  await expect(inspector.getByRole('region', { name: 'Tool', exact: true })).toBeVisible()
  await expect(inspector.getByRole('combobox', { name: 'Tool preset' })).toHaveCount(0)
  // the dock: Passes, Feeds, Presets; the pass list in machining order
  for (const name of ['Passes', 'Feeds', 'Presets'])
    await expect(dock.getByRole('tab', { name, exact: true })).toBeVisible()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  await expect(passes.getByRole('button')).toHaveText([/Clearing/, /Walls/])
  await expect(passes.getByRole('button', { name: /Clearing/ })).toHaveAttribute(
    'aria-current',
    'true',
  )
  await expect(dock.getByRole('region', { name: 'Clearing' })).toBeVisible()
  // the cutting pass keeps its box ticked; Walls may be switched off
  await expect(passes.getByRole('checkbox', { name: 'Clearing on' })).toBeDisabled()
  await expect(passes.getByRole('checkbox', { name: 'Walls on' })).toBeEnabled()
  await shoot(page, 'op-passes')
  // ] and [ step the shown pass
  await page.mouse.move(1, 1)
  await page.locator('body').press(']')
  await expect(passes.getByRole('button', { name: /Walls/ })).toHaveAttribute(
    'aria-current',
    'true',
  )
  await expect(dock.getByRole('region', { name: 'Walls', exact: true })).toBeVisible()
  await expect(dock.getByLabel('Finishing allowance', { exact: true })).toBeVisible()
  await shoot(page, 'op-passes-walls')
  await page.locator('body').press('[')
  await expect(passes.getByRole('button', { name: /Clearing/ })).toHaveAttribute(
    'aria-current',
    'true',
  )
  // Feeds and Presets
  await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
  await expect(
    dock.getByRole('region', { name: 'Feeds and speeds' }).getByLabel('Feed rate', { exact: true }),
  ).toBeVisible()
  await shoot(page, 'op-feeds')
  await dock.getByRole('tab', { name: planDockTab('Presets') }).click()
  await expect(dock.getByRole('combobox', { name: 'Tool preset' })).toBeVisible()
  await shoot(page, 'op-presets')

  // ── the Drawing (the default since PW9); W: 3D and back ──────────────────────────────────────
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await expect(canvas.getByRole('radio', { name: 'Drawing' })).toBeChecked()
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Pocket 1', { exact: true })).toBeVisible()
  await shoot(page, 'op-drawing')
  await page.locator('body').press('w')
  await expect(canvas.getByRole('radio', { name: '3D' })).toBeChecked()
  await expect(sheet).toHaveCount(0)
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  await expect(sheet).toBeVisible()
  await canvas.getByRole('radio', { name: '3D' }).click()
  await expect(sheet).toHaveCount(0)

  // ── Ctrl/Cmd+Shift+J (DF677) collapses and expands the Plan dock ───────────────────────────
  await expect(dock).toHaveAttribute('data-state', 'expanded')
  await page.keyboard.press('ControlOrMeta+Shift+J')
  await expect(dock).toHaveAttribute('data-state', 'collapsed')
  await page.keyboard.press('ControlOrMeta+Shift+J')
  await expect(dock).toHaveAttribute('data-state', 'expanded')

  // ── narrow: the inspector overlays, the dock ends beside it ────────────────────────────────
  await page.setViewportSize({ width: 1024, height: 700 })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  await expect(passes).toBeVisible()
  await shoot(page, 'narrow')
  await page.setViewportSize({ width: 1280, height: 800 })

  // ── the hole: its own passes; deselecting hides the dock ─────────────────────────────
  await list
    .getByRole('button', { name: /^Bolt hole 1/ })
    .first()
    .click()
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  await expect(passes.getByRole('button').first()).toBeVisible()
  // a second click on its row deselects it
  await list
    .getByRole('button', { name: /^Bolt hole 1/ })
    .first()
    .click()
  await expect(dock).toHaveCount(0)
})

/** PW8: the shared pass's captures (1280 × 800, light and dark). */
const SHOTS8 = process.env['DFYOM_PW8_SHOTS']

test('PW8: two drillings share a pass; one keeps its own breakthrough; Separate and Share with @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await workbenchPlan(page, true)
  type Plan = { setups: { passes: { id: string; type: string; targets: { op: string }[] }[] }[] }
  const shared = async () =>
    (await bridgeCall<{ plan: Plan }>(page, 'plan.get', { planId })).plan.setups
      .flatMap((s) => s.passes)
      .filter((p) => p.targets.length > 1)
  // the hole's drilling and the drilled hole: the same drill, one after the other
  await expect.poll(async () => (await shared()).map((p) => p.type)).toEqual(['drill'])
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  const rows = list.locator(':scope > li > button')
  await rows
    .filter({ hasText: /Drilling|Hole/ })
    .last()
    .click()
  const dock = dockOf(page)
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const bar = dock.getByRole('group', { name: 'Shared by 2 operations' })
  await expect(bar.getByRole('listitem')).toHaveCount(2)
  // an overridable value of this operation only (its own breakthrough, as an agent sets it)
  const [pass] = await shared()
  await bridgeCall(page, 'plan.operation.update', {
    planId,
    planOperationId: pass!.targets[1]!.op,
    passes: [{ id: pass!.id, override: { breakthrough: '1' } }],
  })
  await expect(bar.getByRole('button', { name: '1 own ↺' })).toBeVisible()
  if (SHOTS8 !== undefined) {
    await page.mouse.move(1, 1)
    for (const t of ['light', 'dark'] as const) {
      await page.evaluate((v) => {
        const doc = (
          globalThis as unknown as {
            document: { documentElement: { setAttribute(n: string, v: string): void } }
          }
        ).document
        doc.documentElement.setAttribute('data-theme', v)
      }, t)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${SHOTS8}/pw8-shared-override-${t}.png` })
    }
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          document: { documentElement: { removeAttribute(n: string): void } }
        }
      ).document.documentElement.removeAttribute('data-theme'),
    )
  }
  // Separate: its own pass; Share with joins the other again, its breakthrough kept as its own
  await bar.getByRole('button', { name: 'Separate' }).click()
  await expect.poll(async () => (await shared()).length).toBe(0)
  await dock.getByRole('button', { name: 'Share with ▾' }).click()
  await page.getByRole('menuitem').first().click()
  await expect.poll(async () => (await shared()).length).toBe(1)
  await expect(dock.getByRole('button', { name: '1 own ↺' })).toBeVisible()
})

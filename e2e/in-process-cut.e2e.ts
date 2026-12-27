// What Plan says is cut, with generated toolpaths, in the built app, hidden like every window:
// "In process" leaves out other tiles and a region the tool does not fit, on tiles pushed along Y
// and on a setup turned 90° (DF1401); a clearing its roughing leaves nothing says so in its Stats
// (DF1402). With DFYOM_IN_PROCESS_SHOTS=<dir> it writes light and dark captures.
// Docs: docs/plans/proposal-part-at-step.md#what-the-tools-do-not-cut-df1401,
// docs/modes/plan-v0.3.md#a-pass-with-nothing-to-cut-df1402
import type { Page } from '@playwright/test'
import type { PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'
import { bridgeCall } from './bracket.fixture'

const SHOTS = process.env['DFYOM_IN_PROCESS_SHOTS']

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.mouse.move(720, 890)
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(900)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

interface Row {
  readonly id: string
  readonly designOperationIds: readonly string[]
}
interface Setup {
  readonly id: string
  readonly name: string
  readonly tile?: { readonly axis: string; readonly index: number }
  readonly operations: readonly Row[]
}
const setupsOf = async (page: Page, planId: string): Promise<readonly Setup[]> =>
  (await bridgeCall<{ plan: { setups: Setup[] } }>(page, 'plan.get', { planId })).plan.setups

/**
 * A plate of `size` (mm) planned on a 300 × 130 mm travel: a wide pocket, and one of three round
 * regions, the middle one narrower than its 6 mm tool. Its operations have cutting values.
 */
async function platePlan(page: Page, size: readonly [number, number]): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const [length, width] = size
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: String(length),
      width: String(width),
      thickness: '12',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const mill = { overallLength: '60', fluteCount: '2', toolMaterial: 'carbide' }
  const presets = [
    {
      name: 'Alu',
      materialClass: 'aluminum',
      spindleSpeed: '18000',
      feedRate: '900',
      plungeRate: '200',
      stepdown: '1.5',
      stepover: '1',
    },
  ]
  const tools: string[] = []
  for (const values of [
    { ...mill, name: 'Flat 6', type: 'flatEndMill', diameter: '6', fluteLength: '25', presets },
    { ...mill, name: 'Flat 3', type: 'flatEndMill', diameter: '3', fluteLength: '12', presets },
    {
      ...mill,
      name: 'V-bit 90° × 6',
      type: 'chamferMill',
      diameter: '6',
      angle: '90',
      fluteLength: '8',
      presets: [],
    },
  ])
    tools.push((await call<{ id: string }>('library.tool.add', { values })).id)
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '130', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '800' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Plate', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  // along the longer side `u`, across it `v`
  const at = (u: number, v: number) =>
    length >= width ? [String(u), String(v)] : [String(v), String(u)]
  const [long, short] = [Math.max(length, width), Math.min(length, width)]
  const [l, w] = at(long - 40, 70)
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: at(long / 2, 55),
      length: l,
      width: w,
      cornerRadius: '6',
    },
    depth: '4',
  })
  const circle = (u: number, diameter: string) => ({
    kind: 'circle',
    center: at(u, short - 25),
    diameter,
  })
  const { shapeId } = await call<{ shapeId: string }>('design.shape.add', {
    partId,
    items: [circle(40, '20'), circle(70, '4'), circle(long - 40, '20')],
  })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'named', shapeId, center: at(long / 2, short - 25) },
    depth: '3',
  })
  for (const operationId of ['pocket1', 'pocket2'])
    await call('design.operation.tool.set', {
      partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: tools[0] },
    })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

async function generate(page: Page, planId: string): Promise<void> {
  const { jobId } = await bridgeCall<{ jobId: string }>(page, 'plan.toolpath.generate', { planId })
  await bridgeCall(page, 'job.wait', { jobId })
  const nav = page.getByRole('navigation', { name: 'Navigator' })
  await expect(nav.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
}

/** Boxes in X and Y of the floors a row's picture has, one per region (mm, rounded). */
async function floors(page: Page, planId: string, at: Row, operation: string): Promise<number[][]> {
  return page.evaluate(
    async ([id, row, ids, surface]) => {
      const { evaluation } = (globalThis as unknown as { dfyom: PreloadApi }).dfyom
      const r = await evaluation.partAtStep({
        subject: { kind: 'plan', id },
        operationIds: ids,
        warmUp: [],
        at: row,
        asker: 'inspector',
      })
      if (r?.ok !== true) throw new Error(JSON.stringify(r))
      const { positions: p, indices: ix, triangleSurface, surfaces } = r.mesh
      const own = surfaces.indexOf(surface)
      const boxes: number[][] = []
      for (let t = 0; t < triangleSurface.length; t++) {
        if (triangleSurface[t] !== own) continue
        const c = [0, 1, 2].map((k) => 3 * ix[3 * t + k]!)
        const [xs, ys] = [c.map((i) => p[i]!), c.map((i) => p[i + 1]!)]
        let box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
        // joined with every box it touches
        for (let i = boxes.length - 1; i >= 0; i--) {
          const b = boxes[i]!
          if (b[0]! > box[2]! || b[2]! < box[0]! || b[1]! > box[3]! || b[3]! < box[1]!) continue
          box = [
            Math.min(b[0]!, box[0]!),
            Math.min(b[1]!, box[1]!),
            Math.max(b[2]!, box[2]!),
            Math.max(b[3]!, box[3]!),
          ]
          boxes.splice(i, 1)
        }
        boxes.push(box)
      }
      return boxes
        .map((b) => b.map((v) => Math.round(v * 10) / 10))
        .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!)
    },
    [planId, at.id, at.designOperationIds, `${operation}.floor`] as const,
  )
}

for (const turned of [false, true])
  test(`DF1401: In process leaves other tiles and a region the tool does not fit${turned ? ', turned 90°' : ''} @plan`, async ({
    dfyom,
  }) => {
    test.setTimeout(180_000)
    const page = await dfyom.app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1440, height: 900 })
    // the 200 mm side is pushed along the machine's Y; turned, it is the part's X
    const planId = await platePlan(page, turned ? [200, 130] : [130, 200])
    const setupId = (await setupsOf(page, planId))[0]!.id
    if (turned) await bridgeCall(page, 'plan.setup.update', { planId, setupId, rotation: 90 })
    await bridgeCall(page, 'plan.setup.update', { planId, setupId, tiling: { overlap: '30' } })
    const setups = await setupsOf(page, planId)
    expect(setups.map((s) => s.tile?.axis)).toEqual(['y', 'y'])
    // the V-bit of the tile marks has no presets
    for (const o of setups.flatMap((s) => s.operations))
      if (o.designOperationIds.length === 0)
        await bridgeCall(page, 'plan.operation.update', {
          planId,
          planOperationId: o.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '9000', feedRate: '300', plungeRate: '150' } } },
          ],
        })
    await page.keyboard.press('ControlOrMeta+2')
    await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
    await generate(page, planId)

    const nav = page.getByRole('navigation', { name: 'Navigator' })
    const view = page.getByRole('region', { name: '3D viewport' })
    const row = (name: RegExp, tile: number) => nav.getByRole('button', { name }).nth(tile)
    const of = (tile: number, id: string) =>
      setups[tile]!.operations.find((o) => o.designOperationIds.includes(id))!
    /** Along the pushed side. */
    const spans = async (tile: number, id: string) =>
      (await floors(page, planId, of(tile, id), id))
        .map((b) => (turned ? [b[0]!, b[2]!] : [b[1]!, b[3]!]))
        .sort((a, b) => a[0]! - b[0]!)

    for (const [n, name] of [/^Pocket 1/, /^Pocket 2/].entries())
      for (const tile of [0, 1]) {
        await row(name, tile).click()
        if (n + tile === 0) await page.getByRole('radio', { name: '3D', exact: true }).click()
        await expect(view).toHaveAttribute('data-part-step', /\d/)
        await shoot(page, `${turned ? 'turned' : 'along-y'}-pocket${n + 1}-tile${tile + 1}`)
      }
    // the last tile's picture has both tiles; the 4 mm region at 70 in none
    expect(await spans(0, 'pocket1')).toEqual([[20, 105]])
    expect(await spans(1, 'pocket1')).toEqual([[20, 180]])
    expect(await spans(0, 'pocket2')).toEqual([[30, 50]])
    expect(await spans(1, 'pocket2')).toEqual([
      [30, 50],
      [150, 170],
    ])

    // a tool that fits it: cut in its tile
    const { items } = await bridgeCall<{ items: { id: string; name: string }[] }>(
      page,
      'library.tool.list',
    )
    await row(/^Pocket 2/, 0).click()
    await bridgeCall(page, 'plan.tool.assign', {
      planId,
      planOperationId: of(0, 'pocket2').id,
      toolLibraryItemId: items.find((t) => t.name === 'Flat 3')!.id,
    })
    await generate(page, planId)
    expect(await spans(0, 'pocket2')).toEqual([
      [30, 50],
      [68, 72],
    ])
    await shoot(page, `${turned ? 'turned' : 'along-y'}-pocket2-tile1-flat3`)
  })

test('DF1402: a clearing its roughing leaves nothing says Nothing to cut @plan', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const planId = await platePlan(page, [120, 100])
  const op = (await setupsOf(page, planId))[0]!.operations.find((o) =>
    o.designOperationIds.includes('pocket1'),
  )!
  // the pocket's own size, named: Auto takes only a larger tool (UXP9), and the library has none
  const tools = await bridgeCall<{ items: { id: string; name: string }[] }>(
    page,
    'library.tool.list',
  )
  const tool = tools.items.find((t) => t.name === 'Flat 6')!.id
  await bridgeCall(page, 'plan.operation.update', {
    planId,
    planOperationId: op.id,
    passes: [{ type: 'rough', tool, params: { stockRadial: '0.2', stockAxial: '0' } }],
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  await generate(page, planId)
  const nav = page.getByRole('navigation', { name: 'Navigator' })
  await nav
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const pass = (name: string) =>
    inspector.getByRole('button', { name: new RegExp(`^${name}`) }).first()
  const stats = inspector.getByRole('button', { name: /^Stats/ })
  await pass('Roughing').click()
  await expect(stats).toContainText(/\d+ (min|s)/)
  await pass('Walls').click()
  await expect(stats).toContainText(/\d+ (min|s)/)
  await pass('Clearing').click()
  await expect(stats).toContainText('Nothing to cut')
  await stats.scrollIntoViewIfNeeded()
  await shoot(page, 'nothing-to-cut-closed')
  await stats.click()
  const table = inspector.getByRole('table', { name: /toolpath/i })
  await expect(table).toBeVisible()
  await expect(table.getByRole('row', { name: /^Time – \d/ })).toBeVisible()
  await expect(inspector.getByText('Nothing to cut', { exact: true })).toBeVisible()
  await table.scrollIntoViewIfNeeded()
  await shoot(page, 'nothing-to-cut-open')
})

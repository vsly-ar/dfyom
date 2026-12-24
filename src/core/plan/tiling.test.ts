// Spec: docs/modes/tiling.md (DF184): layout, tiling a setup, copies follow tile 1, findings,
// the tiles' clipped toolpaths and programs.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, feed, len, libraryInput, machineValues, num, rpm } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import type { PlanDTO } from './plan.dto'
import { planSetup, type PlanSetup } from './plan.fixture'
import { clearedAt } from './aids'
import { loadPlanDTO } from './plan'
import {
  bothAxesFinding,
  syncTiles,
  tileBoundary,
  tileClipOf,
  tileLayout,
  tilingFindings,
  tileWindow,
} from './tiling'
import type { TileDTO } from './tiling.dto'
import { buildMirrorLayer, BOX_STOCK } from './tiling-box.testing'
import { addMachine } from './tiling-oracle.testing'
import { flatOperation } from './passes/persisted'

describe('tile layout', () => {
  it('500 mm on a 300 mm travel: window 290, step 240, 2 tiles', () => {
    expect(tileLayout(500, 300, 50, 5)).toEqual({ window: 290, step: 240, count: 2 })
  })
  it("the jewellery box layer: ≈ 320 mm on the 3020's 200 mm Y travel, one push", () => {
    expect(tileLayout(320, 200, 50, 5)).toEqual({ window: 190, step: 140, count: 2 })
  })
  it('refuses what fits, a bad overlap and too many tiles', () => {
    expect(tileLayout(250, 300, 50, 5)).toBe('fits')
    expect(tileLayout(500, 300, 5, 5)).toBe('range')
    expect(tileLayout(500, 300, 200, 5)).toBe('range')
    expect(tileLayout(5000, 100, 40, 5)).toBe('tooMany')
  })
  it('windows overlap, boundaries in the middle, clips in the WCS', () => {
    const t: TileDTO = {
      group: 'setup-1',
      index: 1,
      count: 3,
      axis: 'y',
      window: 190,
      start: 10,
      overlap: 50,
      margin: 5,
      seam: 0.5,
    }
    expect(tileWindow(t, 0)).toEqual([10, 200])
    expect(tileWindow(t)).toEqual([150, 340])
    expect(tileBoundary(t, 0)).toBe(175)
    expect(tileClipOf(t, [3, 100])).toEqual({
      axis: 1,
      from: 75,
      to: 215,
      reachFrom: 45,
      reachTo: 245,
      seam: 0.5,
      lead: 10,
    })
  })
})

/**
 * The test part (100 × 60 stock, outline 84 × 44) on a machine with 70 mm of X travel by default;
 * the V-bit has `vbitPresets` (none by default).
 */
async function tiled(
  travel = { x: '70', y: '800' },
  vbitPresets: object[] = [],
): Promise<{ s: PlanSetup; planId: string }> {
  const s = await planSetup()
  await s.run('library.tool.add', {
    values: libraryInput({
      name: 'V-bit 90',
      type: 'chamferMill' as const,
      diameter: len('6'),
      angle: deg('90'),
      fluteLength: len('8'),
      overallLength: len('50'),
      fluteCount: num('2'),
      toolMaterial: 'carbide' as const,
      presets: vbitPresets,
    }),
  })
  const values = libraryInput({
    ...machineValues(),
    travel: { x: len(travel.x), y: len(travel.y), z: len('100') },
  })
  const { kind: _k, ...m } = values as { kind?: string }
  const machine = ((await s.run('library.machine.add', { values: m })) as { id: string }).id
  const planId = await s.create({ machineLibraryItemId: machine })
  const ops = s.plan(planId).setups[0]!.operations
  for (const op of ops.filter((o) => o.tool === ops[1]!.tool))
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
  return { s, planId }
}

const warnings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

describe('plan.setup.update tiling', () => {
  it('tiles a setup: copies follow tile 1, marks for tile 2, the travel warning gone', async () => {
    const { s, planId } = await tiled()
    const travel = (w: PlanWarning) => w.code === 'plan.machine' && w.rule === 'travel'
    expect(warnings(s, planId).some(travel)).toBe(true)
    const leader = s.plan(planId).setups[0]!
    const r = (await s.run('plan.setup.update', {
      planId,
      setupId: leader.id,
      tiling: { axis: 'x', overlap: '20' },
    })) as { setupIds: string[] }
    expect(r.setupIds).toHaveLength(2)
    const [t1, t2] = s.plan(planId).setups
    expect(t1!.tile).toMatchObject({ index: 0, count: 2, axis: 'x', window: 60, overlap: 20 })
    expect(t2!.tile).toMatchObject({ index: 1, group: t1!.id })
    const work1 = t1!.operations.filter((o) => o.source !== 'aid')
    const work2 = t2!.operations.filter((o) => o.source !== 'aid')
    expect(work2.map((o) => o.tileOf)).toEqual(work1.map((o) => o.id))
    // two tile marks cut by tile 1, tile 2 zeroed on the first
    const marks = t1!.operations.filter((o) => o.aid?.name.startsWith('Tile mark'))
    expect(marks).toHaveLength(2)
    expect(t2!.alignment?.map((p) => p.source)).toEqual(marks.map((m) => ({ aid: m.id })))
    expect(t2!.zero).toEqual({ point: t2!.alignment![0]!.id })
    // the workholding is tile 1's (none here), the stock fit per tile
    expect(warnings(s, planId).some(travel)).toBe(false)
    // DF224: only the info that tile 1 leaves the rest past its boundary to tile 2
    expect(
      warnings(s, planId)
        .filter((w) => w.code === 'plan.tiling')
        .map((w) => [w.rule, w.severity, w.params['setupId']]),
    ).toEqual([['leadDeferred', 'info', t1!.id]])
  })

  it("the tile marks' feeds come from the calculator, not the V-bit's preset (DF192)", async () => {
    // a chamfering preset: at 1 flute its chip is past the data maximum on a 1 mm spot
    const { s, planId } = await tiled(undefined, [
      {
        name: 'Alu chamfer',
        materialClass: 'aluminum' as const,
        spindleSpeed: rpm('18000'),
        feedRate: feed('3000'),
        plungeRate: feed('300'),
      },
    ])
    const leader = s.plan(planId).setups[0]!
    await s.run('plan.setup.update', { planId, setupId: leader.id, tiling: { overlap: '20' } })
    const marks = s.plan(planId).setups[0]!.operations.filter((o) => o.source === 'aid')
    expect(marks).toHaveLength(2)
    expect(marks.map((m) => flatOperation(s.plan(planId), m).auto)).toEqual([true, true])
    const onMarks = warnings(s, planId).filter((w) => marks.some((m) => m.id === w.planOperationId))
    // DF351, DF571: the spindle at its max with the chip load kept is no finding (the Why shows
    // the clamp), so no feeds warning
    expect(onMarks.filter((w) => w.code.startsWith('feeds.') && w.severity === 'warning')).toEqual(
      [],
    )
    expect(onMarks.some((w) => w.code === 'feeds.chipLoadHigh')).toBe(false)
    // the same mark on the preset (auto off) warns: the test's preset is the thick one
    await s.run('plan.operation.update', {
      planId,
      planOperationId: marks[0]!.id,
      passes: [{ feeds: { presetName: 'Alu chamfer' } }],
    })
    expect(
      warnings(s, planId).some(
        (w) => w.planOperationId === marks[0]!.id && w.code === 'feeds.chipLoadHigh',
      ),
    ).toBe(true)
  })

  it('copies follow an edit of tile 1 and of a copy; merge and split are refused', async () => {
    const { s, planId } = await tiled()
    const leader = s.plan(planId).setups[0]!
    await s.run('plan.setup.update', { planId, setupId: leader.id, tiling: { overlap: '20' } })
    const op1 = s.plan(planId).setups[0]!.operations[0]!
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op1.id,
      passes: [{ feeds: { overrides: { feedRate: '321' } } }],
    })
    const copyOf = (p: PlanDTO, id: string) => p.setups[1]!.operations.find((o) => o.tileOf === id)!
    const flat = (o: PlanDTO['setups'][number]['operations'][number]) =>
      flatOperation(s.plan(planId), o)
    expect(flat(copyOf(s.plan(planId), op1.id)).overrides).toEqual(
      flat(s.plan(planId).setups[0]!.operations[0]!).overrides,
    )
    const c = copyOf(s.plan(planId), op1.id)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: c.id,
      passes: [{ feeds: { overrides: { feedRate: '222' } } }],
    })
    expect(JSON.stringify(flat(s.plan(planId).setups[0]!.operations[0]!).overrides)).toContain(
      '222',
    )
    // the copy keeps its id
    expect(copyOf(s.plan(planId), op1.id).id).toBe(c.id)
    const [t1, t2] = s.plan(planId).setups
    await s.failWith('plan.setup.merge', { planId, setupIds: [t1!.id, t2!.id] }, 'plan.tiling')
    await s.failWith(
      'plan.setup.split',
      { planId, setupId: t2!.id, planOperationIds: [c.id] },
      'plan.tiling',
    )
    // a rebuild keeps the tiles
    await s.run('plan.rebuild', { planId, discardPlanEdits: true })
    expect(s.plan(planId).setups.map((x) => x.tile?.index)).toEqual([0, 1])
    const after = s.plan(planId)
    expect(
      after.setups[1]!.operations.filter((o) => o.source !== 'aid').map((o) => o.tileOf),
    ).toEqual(after.setups[0]!.operations.filter((o) => o.source !== 'aid').map((o) => o.id))
    // untiling removes the copies and the tile marks
    await s.run('plan.setup.update', { planId, setupId: t2!.id, tiling: null })
    const one = s.plan(planId)
    expect(one.setups).toHaveLength(1)
    expect(one.setups[0]!.tile).toBeUndefined()
    expect(one.setups[0]!.operations.some((o) => o.aid?.name.startsWith('Tile'))).toBe(false)
  })

  it('past both travels: turn 90° then tile, or split (DF191)', async () => {
    const { s, planId } = await tiled({ x: '70', y: '50' })
    const both = () => warnings(s, planId).filter((w) => w.rule === 'bothAxes')
    expect(both()).toEqual([
      expect.objectContaining({
        code: 'plan.tiling',
        severity: 'warning',
        params: expect.objectContaining({ fix: 'turnAndTile', rotation: 90 }),
      }),
    ])
    expect(both()[0]!.message).toContain('then tile it along Y')
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.setup.update', { planId, setupId, rotation: 90 })
    expect(both()).toEqual([])
    const travel = warnings(s, planId).filter((w) => w.rule === 'travel')
    expect(travel.map((w) => w.params['axis'])).toEqual(['y'])
    const at = { id: 's', name: 'Top' }
    expect(bothAxesFinding(at, { x: 310, y: 219 }, { x: 300, y: 200 })?.params).toEqual({
      setupId: 's',
      fix: 'turnAndTile',
      rotation: 90,
    })
    expect(bothAxesFinding(at, { x: 210, y: 220 }, { x: 300, y: 200 })).toBeUndefined()
    expect(
      bothAxesFinding({ ...at, rotation: 270 }, { x: 210, y: 205 }, { x: 208, y: 200 })?.params,
    ).toEqual({ setupId: 's', fix: 'turnAndTile', rotation: 0 })
    expect(bothAxesFinding(at, { x: 400, y: 350 }, { x: 300, y: 200 })?.params).toEqual({
      setupId: 's',
      fix: 'split',
    })
  })

  it('refuses a setup that fits and a plan without a machine', async () => {
    const s = await planSetup()
    const bare = await s.create()
    const setupId = s.plan(bare).setups[0]!.id
    await s.failWith('plan.setup.update', { planId: bare, setupId, tiling: {} }, 'plan.tiling')
    const fits = await s.create({ machineLibraryItemId: s.machineId })
    await s.failWith(
      'plan.setup.update',
      { planId: fits, setupId: s.plan(fits).setups[0]!.id, tiling: {} },
      'plan.tiling',
    )
  })

  // two exports of the whole part, each cut on its stock: 3.6 s alone
  it(
    'exports each tile within its reach, the push in the header',
    { tags: ['heavy'] },
    async () => {
      const { s, planId } = await tiled()
      const leader = s.plan(planId).setups[0]!
      await s.run('plan.setup.update', { planId, setupId: leader.id, tiling: { overlap: '20' } })
      for (const m of s.plan(planId).setups[0]!.operations.filter((o) => o.source === 'aid'))
        await s.run('plan.operation.update', {
          planId,
          planOperationId: m.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '12000', feedRate: '300', plungeRate: '100' } } },
          ],
        })
      const services = { workers: createInProcessWorkers(), toolpaths: createToolpathCache() }
      const [t1, t2] = s.plan(planId).setups
      const one = expectOk(await exportPlan(s.d.doc, planId, services, { setupId: t1!.id }))
      const two = expectOk(await exportPlan(s.d.doc, planId, services, { setupId: t2!.id }))
      expect(one.text).toContain('(Tile 1 of 2)')
      expect(two.text).toContain(
        '(Tile 2 of 2: push the stock 40 mm to the left, -X, after tile 1)',
      )
      expect(two.text).toContain('(Work zero on Tile mark 1)')
      // every X of each program lies within the travel span (the reach: window + 2 × margin)
      for (const e of [one, two]) {
        const xs = [...e.text.matchAll(/^G[0-3][^(\n]*X(-?[\d.]+)/gm)].map((m) => Number(m[1]))
        expect(xs.length).toBeGreaterThan(0)
        expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(70 + 1e-6)
      }
    },
  )
})

describe('syncTiles', () => {
  const op = (id: string, extra = {}) => ({
    id,
    designOperationIds: [id],
    overrides: {},
    strategy: {},
    ...extra,
  })
  const tile = (index: number) => ({
    group: 's1',
    index,
    count: 2,
    axis: 'x' as const,
    window: 60,
    start: 0,
    overlap: 20,
    margin: 5,
    seam: 0.5,
  })
  const setup = (id: string, index: number | undefined, ops: object[]) => ({
    id,
    name: id,
    workOffset: 'G54',
    operations: ops,
    ...(index === undefined ? {} : { tile: tile(index) }),
  })
  const plan = (setups: object[]) => ({ setups }) as unknown as PlanDTO
  let n = 0
  const next = () => `n${++n}`

  it('a new operation in tile 1 is copied; a removed one goes', () => {
    const before = plan([setup('s1', 0, [op('a')]), setup('s2', 1, [op('a2', { tileOf: 'a' })])])
    const after = plan([setup('s1', 0, [op('b')]), setup('s2', 1, [op('a2', { tileOf: 'a' })])])
    const r = syncTiles(after, before, next)
    expect(r.setups[1]!.operations.map((o) => o.tileOf)).toEqual(['b'])
    expect(Ok(r).isOk()).toBe(true)
  })

  it('a broken group is dissolved, its operations stay', () => {
    const p = plan([setup('s2', 1, [op('a2', { tileOf: 'a' })])])
    const r = syncTiles(p, undefined, next)
    expect(r.setups[0]!.tile).toBeUndefined()
    expect(r.setups[0]!.operations[0]!.tileOf).toBeUndefined()
  })
})

describe('tiling findings', () => {
  const region2d = nodeRegion2d()
  // DF224's leadDeferred info is tested on its own (tiling-ledge.test.ts)
  const tiling = (w: PlanWarning[]) =>
    w.filter((x) => x.code === 'plan.tiling' && x.rule !== 'leadDeferred')

  async function machine70(s: PlanSetup): Promise<string> {
    const values = libraryInput({
      ...machineValues(),
      travel: { x: len('70'), y: len('800'), z: len('100') },
    })
    const { kind: _k, ...m } = values as { kind?: string }
    return ((await s.run('library.machine.add', { values: m })) as { id: string }).id
  }

  it('unreached (info: waste), tabOnBoundary, travelChanged', async () => {
    const s = await planSetup({ services: { region2d } })
    const planId = await s.create({ machineLibraryItemId: await machine70(s) })
    const leader = s.plan(planId).setups[0]!
    // margin 0: window 70, overlap 30: step 40, boundary at 3 + 40 + 15 = 58 (tabs at X 50,
    // front and back: 4 mm off, under lead 6 + tool radius 3)
    await s.run('plan.setup.update', {
      planId,
      setupId: leader.id,
      tiling: { overlap: '30', margin: '0' },
    })
    const found = tiling(warnings(s, planId))
    expect(found.map((w) => [w.rule, w.severity])).toEqual([
      ['unreached', 'info'],
      ['tabOnBoundary', 'warning'],
      ['tabOnBoundary', 'warning'],
    ])
    expect(found[1]!.message).toContain('has a tab 4 mm from the boundary of tile 1 and tile 2')
    expect(found[0]!.message).toBe(
      "Top: nothing is cut along X below 3 mm: waste beyond the tiles' reach",
    )
    expect(found[1]!.params).toMatchObject({ setupId: leader.id, boundary: 0 })
    // the plan's travel shorter than the tiles' reach; the part past it
    const dto = s.plan(planId)
    const shrunk = {
      ...dto,
      setups: dto.setups.map((x) => ({ ...x, tile: { ...x.tile!, window: 80, start: 20 } })),
    }
    const loaded = expectOk(loadPlanDTO(shrunk, 'mm', 'test'))
    const group = tilingFindings(loaded).filter(
      (w) => w.params['setupId'] === leader.id && w.rule !== 'leadDeferred',
    )
    // tile 1's corner zero (X 0) now lies before its reach (X 20–100): TG #559
    expect(group.map((w) => [w.rule, w.severity])).toEqual([
      ['zeroOutsideReach', 'warning'],
      ['unreached', 'warning'],
      ['travelChanged', 'warning'],
    ])
  })

  it('cutoutBeforeSetup on the tile that closes a through profile, not on one that cuts part of it', async () => {
    // TG #546: the part's outline crosses the boundary (X 58): tile 1 cuts only its half, so no
    // warning; a through hole wholly in tile 1 is freed there before the push: warned
    const s = await planSetup({ part: false, services: { region2d } })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '90', width: '50' },
      tabs: { count: '4', width: '6', thickness: '2' },
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['20', '30'], diameter: '16' },
      side: 'inside',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: await machine70(s) })
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '30', margin: '0' } })
    const names = new Map(s.d.doc.parts[s.partId]!.operations.map((o) => [o.id, o.name]))
    const found = warnings(s, planId).filter((w) => w.code === 'plan.cutoutBeforeSetup')
    expect(
      found.map((w) => [names.get(w.params['profile'] as string), w.params['setupId']]),
    ).toEqual([['Profile 2', setupId]])
  })

  it('marks go on an island the next tile faces off; markOnPart without islands', async () => {
    // no outline: the stock is the part, so the marks cannot go into the waste; a 1 mm facing
    // clears them in tile 2 (TG #246)
    const s = await planSetup({ part: false, services: { region2d } })
    await s.run('design.facing.add', { partId: s.partId, depth: '1' })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: await machine70(s) })
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '20' } })
    const marks = () =>
      s.plan(planId).setups[0]!.operations.filter((o) => o.aid?.name.startsWith('Tile mark'))
    const aidFindings = () =>
      warnings(s, planId).filter((x) => x.code === 'plan.tiling' || x.rule === 'inPart')
    expect(marks()).toHaveLength(2)
    expect(aidFindings()).toEqual([])
    await s.run('plan.setup.update', { planId, setupId, tiling: { islands: false } })
    expect(s.plan(planId).setups[0]!.tile!.islands).toBe(false)
    const found = aidFindings()
    expect(found.map((w) => w.rule)).toEqual(['markOnPart', 'markOnPart'])
    expect(found[0]!.message).toContain('or turn on islands')
    expect(found.map((w) => w.planOperationId)).toEqual(marks().map((m) => m.id))
  })

  it('a pocket deeper than the mark is an island, off its edge', async () => {
    const s = await planSetup({ services: { region2d } })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = expectOk(loadPlanDTO(s.plan(planId), 'mm', 'test'))
    const setup = plan.setups[0]!
    // Pocket 1: 40 × 25 at (50, 30), 8 deep; the facing is 0.5 mm, shallower than a mark
    const at = (x: number, y: number) => clearedAt(plan, setup, [x, y], 0.5, 0.87, region2d)
    expect(at(50, 30)).toBe(true)
    expect(at(30.2, 30)).toBe(false)
    expect(at(50, 10)).toBe(false)
  })
})

describe('tile marks within the reach across the axis (DF197)', () => {
  const region2d = nodeRegion2d()

  /**
   * The box-shaped tray (310 × 219 oval in a 400 × 288 board) turned 90° and tiled along Y on
   * 270 mm of X travel: the cut extent across is X 29.5–258.5 (the tray's 219 mm and 5 mm), so
   * from tile 1's zero (X 0) the machine reaches X −11.5–270; the back mark's old spot (X 280)
   * is past it.
   */
  async function narrowX(x: string): Promise<{
    s: PlanSetup
    planId: string
    marks: () => PlanDTO['setups'][number]['operations']
  }> {
    const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
    await buildMirrorLayer(s)
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: await addMachine(s, { x, y: '200' }) })
    for (const setup of s.plan(planId).setups)
      await s.run('plan.setup.update', { planId, setupId: setup.id, rotation: 90 })
    const first = s.plan(planId).setups[0]!.id
    await s.run('plan.setup.update', { planId, setupId: first, tiling: {} })
    const marks = () =>
      s.plan(planId).setups[0]!.operations.filter((o) => o.aid?.name.startsWith('Tile mark'))
    return { s, planId, marks }
  }

  const reachFindings = (s: PlanSetup, planId: string) =>
    warnings(s, planId).filter((w) => w.rule === 'markOutsideReach')

  it('places the far mark inside the reach, not 8 mm from the stock edge', async () => {
    const wide = await narrowX('300')
    expect(wide.marks().map((o) => (o.aid as { at: number[] }).at[0])).toEqual([8, 280])
    const { s, planId, marks } = await narrowX('270')
    // the far mark: its centre and 3.5 mm around it within X 270, in the waste beside the tray
    expect(marks().map((o) => (o.aid as { at: number[] }).at[0])).toEqual([8, 266])
    expect(reachFindings(s, planId)).toEqual([])
  })

  it('a mark moved past the reach: markOutsideReach on the mark', async () => {
    const { s, planId, marks } = await narrowX('270')
    const far = marks()[1]!
    const y = (far.aid as { at: number[] }).at[1]!
    await s.run('plan.aid.set', {
      planId,
      planOperationId: far.id,
      aid: { at: ['280', String(y)] },
    })
    const found = reachFindings(s, planId)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      code: 'plan.tiling',
      severity: 'warning',
      planOperationId: far.id,
    })
    // (the plan's findings name the aid with its id)
    expect(found[0]!.message).toMatch(
      /^Tile mark 2 .*at X 280 lies outside the X reach of Bottom \(X -11\.5–270 mm on 270 mm of travel, with 3\.5 mm around it\): move it nearer the part$/,
    )
  })
})

describe('stock placement on a tiled setup (DF198 SP2)', () => {
  const region2d = nodeRegion2d()

  /**
   * The DF198 case: the Mirror board (288 wide, turned 90°) on the 3020's 300 × 200 travel,
   * tiled along Y; `placement` (if any) on the bottom setup before it is tiled.
   */
  async function board(placement?: { x?: string; y?: string }) {
    const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d } })
    await buildMirrorLayer(s)
    await s.run('project.apply', {})
    const planId = await s.create({
      machineLibraryItemId: await addMachine(s, { x: '300', y: '200' }),
    })
    for (const setup of s.plan(planId).setups)
      await s.run('plan.setup.update', { planId, setupId: setup.id, rotation: 90 })
    const first = s.plan(planId).setups[0]!.id
    if (placement !== undefined)
      await s.run('plan.setup.update', { planId, setupId: first, placement })
    await s.run('plan.setup.update', { planId, setupId: first, tiling: {} })
    const marks = () =>
      s.plan(planId).setups[0]!.operations.filter((o) => o.aid?.name.startsWith('Tile mark'))
    const markX = () => marks().map((o) => (o.aid as { at: number[] }).at[0]!)
    return { s, planId, first, marks, markX }
  }

  const rules = (s: PlanSetup, planId: string, rule: string) =>
    warnings(s, planId).filter((w) => w.rule === rule)

  it('places Tile mark 2 within the placed X reach (≤ X 274.2), copies take the placement', async () => {
    const { s, planId, markX } = await board({ x: '22.8' })
    const [near, far] = markX()
    expect(near).toBe(8)
    // reach X −22.8–277.2, the mark's 3.5 mm ring inside it
    expect(far).toBeLessThanOrEqual(274.2)
    expect(far).toBe(273)
    expect(rules(s, planId, 'markOutsideReach')).toEqual([])
    const [t1, t2] = s.plan(planId).setups
    expect(t2!.tile?.index).toBe(1)
    expect(t2!.placement).toEqual(t1!.placement)
    // tile 1 reports the across findings once: the stock's right 10.8 mm
    const past = rules(s, planId, 'stockPastReach')
    expect(past.map((w) => [w.params['setupId'], w.params['side']])).toEqual([[t1!.id, 'right']])
  })

  it('a placement set after tiling: markOutsideReach on the old far mark; copies follow', async () => {
    const { s, planId, first, marks, markX } = await board()
    // the Mirror fixture unplaced keeps its marks (DF197)
    expect(markX()).toEqual([8, 280])
    await s.run('plan.setup.update', { planId, setupId: first, placement: { x: '22.8' } })
    const found = rules(s, planId, 'markOutsideReach')
    expect(found.map((w) => w.planOperationId)).toEqual([marks()[1]!.id])
    expect(found[0]!.message).toMatch(
      /at X 280 lies outside the X reach of Bottom \(X -22\.8–277\.2 mm on 300 mm of travel, the stock placed at X 22\.8, with 3\.5 mm around it\)/,
    )
    const [, t2] = s.plan(planId).setups
    expect(t2!.placement).toEqual({ x: 22.8 })
    // a copy's placement follows tile 1: refused there
    await s.failWith(
      'plan.setup.update',
      { planId, setupId: t2!.id, placement: { x: '10' } },
      'plan.tiling',
    )
    // re-tiling places the mark in the reach
    await s.run('plan.setup.update', { planId, setupId: first, tiling: {} })
    expect(markX()[1]).toBeLessThanOrEqual(274.2)
    expect(rules(s, planId, 'markOutsideReach')).toEqual([])
  })

  it("along the axis: tile 1's window checked, the copies' placement derived", async () => {
    const { s, planId, first } = await board()
    await s.run('plan.setup.update', { planId, setupId: first, placement: { y: '0' } })
    const [t1, t2] = s.plan(planId).setups
    const tile = t1!.tile!
    const step = tile.window - tile.overlap
    const [, w1] = tileWindow(tile)
    // placed at Y 0 the reach is Y 0–200: tile 1's window ends past it
    expect(w1).toBeGreaterThan(200)
    const alongY = () =>
      warnings(s, planId).filter((w) => w.code === 'plan.machine' && w.field === 'placement.y')
    expect(alongY().map((w) => [w.rule, w.params['setupId']])).toEqual([['outsideReach', t1!.id]])
    const fixAt = alongY()[0]!.params['fixAt'] as number
    expect(fixAt).toBeCloseTo(200 - w1, 2)
    expect(t2!.placement?.y).toBeCloseTo(-step, 3)
    await s.run('plan.setup.update', { planId, setupId: first, placement: { y: String(fixAt) } })
    expect(alongY()).toEqual([])
    expect(s.plan(planId).setups[1]!.placement?.y).toBeCloseTo(fixAt - step, 3)
  })
})

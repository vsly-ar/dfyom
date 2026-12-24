// @module-tag heavy
// Stock model SM-8 (adaptive seeding, adaptive clearing AC5) through the plan: a 60 × 40 pocket
// 8 mm deep on the 80 × 50 lid (as pocket-roughing.test.ts), roughed with the Ø 8 and its rest
// cleared adaptively with the Ø 3. The rest reads the truth (the Ø 8's cut swept by the stock
// model) as its seed: the engagement oracle, started from the Ø 8's cut, reads its passes within
// the generator's own envelope and its boundary loop within AC1's exception; the cut leaves
// nothing the Ø 3 reaches and gouges nothing; its air feed (`airFeed`) falls against P3's offset
// rings from the assumed rest (the flag off). The early cutoff: an edit of a pocket outside the
// rest's region of interest keeps its cache hit, one inside it regenerates it.
// Spec: docs/architecture/stock-model.md#adaptive-seeding-sm-8
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { rect } from '../geometry/2d/testing/fixtures'
import { len, libraryInput } from '../library/library.fixture'
import { airFeed, cuttingAir, type AirFeed } from '../stock/air-feed'
import { createToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import type { GeneratorRequest } from '../toolpath/request'
import { LOOP_MAX_DEG } from '../toolpath/region-adaptive'
import { CutGrid } from '../toolpath/simulate'
import { proveAdaptive } from '../toolpath/testing/adaptive-proof'
import { measureEngagement, rasterMaterial } from '../toolpath/testing/engagement'
import { endMill } from '../toolpath/testing/fixtures'
import { regionCoverage } from '../toolpath/testing/region-coverage'
import { toolProfile } from '../toolpath/tool-profile'
import { truthSeedFlag } from './flags'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { flat6, opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

const lidOf = (length: string) => ({
  name: 'Lid',
  shape: 'block' as const,
  length,
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
})

const POCKET = {
  shape: {
    kind: 'rectangle',
    center: ['40', '25'],
    length: '60',
    width: '40',
    cornerRadius: '1.5',
  },
  depth: '8',
}
/** A pocket well outside the big one's region of interest (its region grown by the Ø 3's R). */
const FAR = {
  shape: {
    kind: 'rectangle',
    center: ['100', '25'],
    length: '12',
    width: '12',
    cornerRadius: '1.5',
  },
  depth: '2',
}

/**
 * The lid's pocket, Ø 8 roughing then the Ø 3 rest cleared adaptively (`far`: on a longer lid
 * after a small pocket far from it); `rough: false`, the Ø 3 alone.
 */
async function lid(o: { far?: boolean; rough?: boolean } = {}) {
  // the toolpath tasks run, as `task:planOperationId`
  const runs: string[] = []
  const inner = createInProcessWorkers({ region2d: () => Ok(region2d) })
  const workers: WorkerPort = {
    run(task, input, ctl) {
      const request =
        task.name === 'toolpath.seed'
          ? (input as { request: GeneratorRequest }).request
          : task.name === 'toolpath.generate'
            ? (input as GeneratorRequest)
            : undefined
      const first = request?.kind === 'group' ? request.parts[0] : request
      if (first !== undefined) runs.push(`${task.name}:${first.inputs[0]!.planOperationId}`)
      return inner.run(task, input, ctl)
    },
  }
  const svc = { region2d, toolpaths: createToolpathCache(), workers }
  const s = await planSetup({
    part: false,
    services: svc,
    stock: lidOf(o.far === true ? '120' : '80'),
  })
  const add = (values: object) => s.run('library.tool.add', { values: libraryInput(values) })
  await add({ ...flat6(), name: 'Flat 3', diameter: len('3'), fluteLength: len('12'), presets: [] })
  await add({ ...flat6(), name: 'Flat 8', diameter: len('8') })
  if (o.far === true) await s.run('design.pocket.add', { partId: s.partId, ...FAR })
  await s.run('design.pocket.add', { partId: s.partId, ...POCKET })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const big = o.far === true ? 'pocket2' : 'pocket1'
  const pocket = opsOf(s.plan(planId)).find((x) => x.designOperationIds.includes(big))!
  if (o.rough !== false)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ type: 'rough' }],
    })
  await s.run('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ id: `${pocket.id}.clear`, params: { clearing: 'adaptive' } }],
  })
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    return (
      expectOk(await s.d.job(jobId).unwrap().result) as {
        operations: { planOperationId: string; status: string }[]
      }
    ).operations
  }
  const toolpath = (id: string) =>
    (s.query('plan.toolpath.get', { planId, planOperationId: id }) as { toolpath: Toolpath })
      .toolpath
  /** The rest's optimal load and wall allowance, as the generator gets them. */
  const cutting = () => {
    const input = expectOk(planOperationInputs(s.d.doc, planId, [pocket.id], region2d))[0]!
    const req = expectOk(toGeneratorInputs(input, region2d))
    if (req.kind !== 'regionPocket') throw new Error('not a region pocket')
    const { cutting: c, strategy } = req.inputs[0]!
    return { stepover: c.stepover, allowance: strategy.finishAllowance }
  }
  return { s, planId, pocket: pocket.id, generate, toolpath, cutting, runs }
}

const SIZE = { length: 80, width: 50 }
const BOUNDS = {
  min: [0, 0] as [number, number],
  max: [SIZE.length, SIZE.width] as [number, number],
}
/** The oracle's raster and sampling (the perf file's: 0.05 mm steps at 1°). */
const CELL = 0.02
const SAMPLING = { step: 0.05, angleStep: 1 }

/** `tp`'s air feed after `before` on T2's grid at 0.05 mm (stock-consistency's `airOf`). */
function airOf(
  before: readonly { tool: ToolpathTool; tp: Toolpath }[],
  tool: ToolpathTool,
  tp: Toolpath,
): AirFeed {
  const grid = new CutGrid(SIZE.length, SIZE.width, 0.05)
  for (const b of before)
    grid.cut(
      toolProfile(b.tool),
      undefined,
      b.tp.passes.flatMap((p) => p.moves),
    )
  return airFeed(
    grid,
    toolProfile(tool),
    undefined,
    tp.passes.flatMap((p) => p.moves),
  )
}

describe('SM-8 adaptive seeding through the plan', () => {
  // the flag is on by default (2026-12-07); these tests switch it on whatever the run sets
  let flag = false
  beforeEach(() => {
    flag = truthSeedFlag.adaptive
    truthSeedFlag.adaptive = true
  })
  afterEach(() => {
    truthSeedFlag.adaptive = flag
  })
  it('AC5: the Ø 3 adaptive rest after the Ø 8 roughing: engagement, coverage, air feed', async () => {
    const run = async (seed: boolean) => {
      const was = truthSeedFlag.adaptive
      truthSeedFlag.adaptive = seed
      try {
        const l = await lid()
        const ops = await l.generate()
        expect(ops.every((x) => x.status === 'generated')).toBe(true)
        const ids = loadPlan(l.s.d.doc, l.planId, 'test')
          .unwrap()
          .operations.map((x) => x.id)
        return { rough: l.toolpath(ids[0]!), rest: l.toolpath(ids[1]!), ...l.cutting() }
      } finally {
        truthSeedFlag.adaptive = was
      }
    }
    const after = await run(true)
    const before = await run(false)
    // the roughing is not a pass that reads the truth: byte for byte
    expect(after.rough).toEqual(before.rough)
    expect(after.rest).not.toEqual(before.rest)
    expect(after.rest.adaptiveFallbacks).toBeUndefined()
    // the oracle: the Ø 8's cut first (its heights), then the rest
    const rough = rasterMaterial({ radius: 4, bounds: BOUNDS, cell: CELL })
    measureEngagement(after.rough, rough, SAMPLING)
    const initial = rough.heights()
    const region = region2d.normalise([rect(10, 5, 60, 40, 1.5)]).unwrap()
    const prove = (tp: Toolpath, from?: Float32Array) =>
      proveAdaptive(tp, {
        radius: 1.5,
        optimalLoad: after.stepover,
        centre: region2d.offset(region, 1.5 + after.allowance).unwrap(),
        bounds: BOUNDS,
        cell: CELL,
        ...(from === undefined ? {} : { initial: from }),
        sampling: SAMPLING,
      })
    const p = prove(after.rest, initial)
    // measured 2026-12-07 (limit 45.6°): the seeded passes p99 46°, max 47° (AC1's bounds; before
    // SM-8b's inset per step the Ø 3 read 4° high, seeded or not); the loop 25° (67° before AC5's
    // seated starts and pivots cleared the corners' fronts); no helix (the seed's air holds the
    // entries). P3's offset rings read 97°.
    expect(p.passes.p99).toBeLessThanOrEqual(p.limit + 1)
    expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + 4)
    expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
    expect(p.bore.samples).toBe(0)
    expect(p.rapidsInMaterial).toBe(0)
    const q = prove(before.rest, initial)
    expect(q.all.max).toBeGreaterThan(p.all.max)
    // nothing the Ø 3 reaches is left above the floor, no gouge
    const roughs = [{ tool: endMill(8), tp: after.rough }]
    const cov = regionCoverage(
      region,
      region2d.offset(region, 1.5).unwrap(),
      after.rest,
      endMill(3),
      SIZE,
      -8,
      0.1,
      0.01,
      undefined,
      roughs,
    )
    expect(cov.gouge).toBe(0)
    expect(cov.belowFloor).toBe(0)
    expect(cov.leftover).toBeLessThan(0.05)
    // the air feed (measured: 660 of 1,130 mm fed against P3's 1,115 of 1,648 mm, the same
    // 886 mm³ removed; at cutting feed 30 mm against P3's 29, the rest stay-down links: DF261's
    // trimming made the loop's 214 mm along the Ø 8's walls links; 244 mm before it) and the time
    // (24.8 s against 62 s; 26 s before DF261, 28.5 s before AC5; M11: 42.0 s against 65.2 s
    // since a machine without acceleration is timed at ASSUMED_ACCELERATION, where the seeded
    // rest's short moves cost more than the offset rings')
    const air = airOf(roughs, endMill(3), after.rest)
    const p3 = airOf(roughs, endMill(3), before.rest)
    const show = (a: AirFeed, tp: Toolpath) =>
      `${a.air.toFixed(1)} of ${a.feed.toFixed(1)} mm (at cutting feed ` +
      `${cuttingAir(a).toFixed(1)}), ${tp.stats.estimatedSeconds.toFixed(1)} s`
    console.log(
      `SM-8 lid rest air feed: seeded ${show(air, after.rest)}; P3 ${show(p3, before.rest)}`,
    )
    expect(air.removed).toBeCloseTo(p3.removed, 0)
    expect(air.air).toBeLessThan(0.65 * p3.air)
    expect(cuttingAir(air)).toBeLessThan(1.25 * cuttingAir(p3))
    expect(after.rest.stats.estimatedSeconds).toBeLessThan(0.7 * before.rest.stats.estimatedSeconds)
  }, 300_000) // two plans, an oracle on a 10 M cell raster

  it('early cutoff: an edit outside the rest’s region of interest keeps its toolpath', async () => {
    const l = await lid({ far: true })
    const order = loadPlan(l.s.d.doc, l.planId, 'test')
      .unwrap()
      .operations.map((x) => x.id)
    // the far pocket first: it is upstream of the rest (in its chain hash)
    const far = opsOf(l.s.plan(l.planId)).find((x) => x.designOperationIds.includes('pocket1'))!
    expect(order.indexOf(far.id)).toBeLessThan(order.indexOf(l.pocket))
    const first = await l.generate()
    expect(first.every((x) => x.status === 'generated')).toBe(true)
    const rest = l.toolpath(l.pocket)
    // the plan follows the design (`plan.rebuild` applies first, Apply regenerates the plan kept
    // current); then Generate: what ran since the edit
    const edit = async (f: () => Promise<unknown>) => {
      const from = l.runs.length
      await f()
      await l.s.run('plan.rebuild', { planId: l.planId })
      await l.generate()
      return l.runs.slice(from)
    }
    // a deeper far pocket: every chain hash after it changes, the rest's seed does not
    const second = await edit(() =>
      l.s.run('design.pocket.update', { partId: l.s.partId, operationId: 'pocket1', depth: '3' }),
    )
    expect(second).toEqual(
      expect.arrayContaining([`toolpath.generate:${far.id}`, `toolpath.seed:${l.pocket}`]),
    )
    // nor does the roughing's own request (DF1351)
    expect(second).not.toContain(`toolpath.generate:${l.pocket}_rough`)
    expect(second).not.toContain(`toolpath.generate:${l.pocket}`)
    expect(l.toolpath(l.pocket)).toEqual(rest)
    // a thicker roughing wall: inside the region of interest, the rest is generated again
    const third = await edit(() =>
      l.s.run('plan.operation.update', {
        planId: l.planId,
        planOperationId: l.pocket,
        passes: [{ type: 'rough', params: { stockRadial: '0.8' } }],
      }),
    )
    expect(third).toContain(`toolpath.generate:${l.pocket}`)
    expect(l.toolpath(l.pocket)).not.toEqual(rest)
  }, 300_000)
})

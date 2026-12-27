// @module-tag heavy
// DF1161: an adaptive pocket that an earlier pocket cut part of is cleared adaptively from what
// the truth holds cleared (its strip, down to the earlier floor), not by offset rings: the
// engagement oracle started from the earlier cut, no rapid in material, nothing left, no gouge.
// `plan.adaptiveUnused` says when a pocket set to adaptive is cut by
// rings throughout, and why.
// Spec: docs/plans/proposal-adaptive-clearing.md#partly-cleared-pockets-df1161
import { afterEach, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { rect } from '../geometry/2d/testing/fixtures'
import { libraryInput } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { LOOP_MAX_DEG } from '../toolpath/region-adaptive'
import { proveAdaptive } from '../toolpath/testing/adaptive-proof'
import { measureEngagement, rasterMaterial } from '../toolpath/testing/engagement'
import { endMill } from '../toolpath/testing/fixtures'
import { regionCoverage } from '../toolpath/testing/region-coverage'
import type { PlanWarning } from './checks'
import { truthSeedFlag } from './flags'
import { planOperationInputs } from './inputs'
import { flat6, opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()
const SIZE = { length: 80, width: 50 }

const rectangle = (x: number, y: number, l: number, w: number, r: number, depth: string) => ({
  shape: {
    kind: 'rectangle',
    center: [`${x}`, `${y}`],
    length: `${l}`,
    width: `${w}`,
    cornerRadius: `${r}`,
  },
  depth,
})
/** 6 mm deep, X 6–26: it opens the left 4 mm of `SECOND`. */
const FIRST = rectangle(16, 25, 20, 40, 4, '6')

/** `earlier`, then `second` cleared adaptively, generated. */
async function made(second: object, earlier: object = FIRST, size = SIZE) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({
    part: false,
    services: svc,
    stock: {
      name: 'Lid',
      shape: 'block',
      length: `${size.length}`,
      width: `${size.width}`,
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await s.run('library.tool.add', { values: libraryInput({ ...flat6(), presets: [] }) })
  await s.run('design.pocket.add', { partId: s.partId, ...earlier })
  await s.run('design.pocket.add', { partId: s.partId, ...second })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const id = (op: string) =>
    opsOf(s.plan(planId)).find((x) => x.designOperationIds.includes(op))!.id
  const [first, mine] = [id('pocket1'), id('pocket2')]
  await s.run('plan.operation.update', {
    planId,
    planOperationId: mine,
    passes: [{ id: `${mine}.clear`, params: { clearing: 'adaptive' } }],
  })
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const toolpath = (planOperationId: string) =>
    (s.query('plan.toolpath.get', { planId, planOperationId }) as { toolpath: Toolpath }).toolpath
  const { warnings } = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  const notes = warnings.filter((w) => w.code === 'plan.adaptiveUnused')
  const errors = warnings.filter((w) => w.severity === 'error')
  const input = expectOk(planOperationInputs(s.d.doc, planId, [mine], region2d))[0]!
  const request = expectOk(toGeneratorInputs(input, region2d))
  if (request.kind !== 'regionPocket') throw new Error('not a region pocket')
  return {
    first: toolpath(first),
    mine: toolpath(mine),
    notes,
    errors,
    inputs: request.inputs,
    id: mine,
  }
}

describe('DF1161 adaptive clearing of a partly cleared pocket', () => {
  const was = truthSeedFlag.adaptive
  afterEach(() => {
    truthSeedFlag.adaptive = was
  })

  it('starts from what the earlier pocket cleared, within the load limit', async () => {
    const second = rectangle(29, 25, 14, 15, 3.5, '9')
    truthSeedFlag.adaptive = true
    const got = await made(second)
    truthSeedFlag.adaptive = false
    const rings = await made(second)

    expect(got.inputs).toHaveLength(1)
    expect(got.inputs[0]!.operation.partly?.floorDepth).toBeCloseTo(6, 6)
    expect(got.mine.adaptiveFallbacks).toBeUndefined()
    expect(got.notes).toEqual([])

    const region = region2d.normalise([rect(22, 17.5, 14, 15, 3.5)]).unwrap()
    const { cutting, strategy } = got.inputs[0]!
    const bounds = { min: [0, 0] as [number, number], max: [80, 50] as [number, number] }
    const sampling = { step: 0.05, angleStep: 1 }
    const before = rasterMaterial({ radius: 3, bounds, cell: 0.02 })
    measureEngagement(got.first, before, sampling)
    const p = proveAdaptive(got.mine, {
      radius: 3,
      optimalLoad: cutting.stepover,
      centre: region2d.offset(region, 3 + strategy.finishAllowance).unwrap(),
      bounds,
      cell: 0.02,
      initial: before.heights(),
      sampling,
    })
    expect(p.passes.samples).toBeGreaterThan(0)
    expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + 4)
    expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
    expect(p.rapidsInMaterial).toBe(0)

    // the first pocket's own cut lies outside the region: it counts for what is left, not as a gouge
    const coverage = (roughs: { tool: ReturnType<typeof endMill>; tp: Toolpath }[]) =>
      regionCoverage(
        region,
        region2d.offset(region, 3).unwrap(),
        got.mine,
        endMill(6),
        SIZE,
        -9,
        0.1,
        0.01,
        undefined,
        roughs,
      )
    const alone = coverage([])
    expect(alone.gouge).toBe(0)
    expect(alone.belowFloor).toBe(0)
    expect(coverage([{ tool: endMill(6), tp: got.first }]).leftover).toBeLessThan(0.05)

    // without the truth, rings, and Plan says so
    expect(rings.notes).toMatchObject([
      { planOperationId: rings.id, rule: 'cleared', severity: 'info' },
    ])
  }, 300_000)

  it('a pocket too narrow for it is cut by rings, partly cleared or not, and Plan says why', async () => {
    const apart = await made(rectangle(50, 25, 14, 9, 3.5, '6'))
    expect(apart.mine.adaptiveUnused).toBe(true)
    expect(apart.notes).toMatchObject([{ rule: 'narrow', planOperationId: apart.id }])
    const beside = await made(rectangle(29, 25, 14, 9, 3.5, '9'))
    expect(beside.inputs.every((i) => i.operation.partly === undefined)).toBe(true)
    expect(beside.notes).toMatchObject([{ rule: 'narrow', planOperationId: beside.id }])
  }, 300_000)

  // DF1434: the seed's arcs, rounded to 1 µm, were refused by the offset ("one circle")
  it.each(['8', '4'])(
    'a larger pocket over an earlier, smaller one, %s mm deep',
    async (depth) => {
      const got = await made(
        rectangle(60, 30, 50, 36, 4, depth),
        rectangle(35, 30, 40, 30, 4, '8'),
        {
          length: 120,
          width: 60,
        },
      )
      expect(got.mine.stats.cutLength).toBeGreaterThan(100)
      expect(got.errors).toEqual([])
    },
    300_000,
  )
})

// @module-tag heavy
// A cut has taken a wall around a chamfer only when the plan machines it before the chamfer
// (hardening DF709): the default order, the cut moved behind the chamfer, the cut not in the plan.
// Spec: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import {
  circle,
  cut,
  intoWalls,
  m4,
  pocket,
  rect,
  round,
  vbit,
  wall,
  type Run,
} from './chamfer-walls.fixture'
import { evaluateOperation } from './evaluate'
import { loadPlan } from './plan'
import { planOperationInputs } from './inputs'
import { planRecesses } from './through'
import type { PlanSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const CHAMFER = 'hole1_countersink'
/** An M4 in a round recess Ø10.36 × 2 whose wall a second pocket takes. */
const design = async (run: Run, p: string) => {
  await pocket(run, p, round([50, 30], '10.36'), '2')
  await pocket(run, p, rect([50, 30], '30', '30', { cornerRadius: '3' }), '2')
  await m4(run, p, 'pocket1.floor')
}
const recessWall = wall(circle([50, 30], 5.18), -2, 0)
const operations = (s: PlanSetup, planId: string) =>
  s.plan(planId).setups.flatMap((x) => x.operations)
const machining = (s: PlanSetup, planId: string, designId: string) =>
  operations(s, planId).find((o) => o.designOperationIds.includes(designId))!
const moveBehind = async (s: PlanSetup, planId: string) => {
  const n = operations(s, planId).length
  await s.run('plan.operation.move', {
    planId,
    planOperationId: machining(s, planId, 'pocket2').id,
    toIndex: n - 1,
  })
}

describe("a wall's cut in the plan's machining order (DF709)", () => {
  it('the default order: the wall is gone, the wide V-bit is accepted', async () => {
    const r = await cut(CHAMFER, vbit('12'), design)
    expect(r.errors).toEqual([])
    expect(r.toolpath).toBeDefined()
  })

  // 0.82 mm into the wall that still stood, without a finding
  it('the cut moved behind the chamfer: the wall stands, the V-bit is refused', async () => {
    const r = await cut(CHAMFER, vbit('12'), design, {}, moveBehind)
    expect(r.errors).toContain('recess')
    expect(r.toolpath).toBeUndefined()
    const fits = await cut(CHAMFER, vbit('8'), design, {}, moveBehind)
    expect(fits.errors).toEqual([])
    expect(intoWalls(fits.toolpath!, fits.mill, recessWall)).toBeLessThanOrEqual(0.011)
  })

  it('a move makes the toolpath outdated, also where the tool still fits', async () => {
    const r = await cut(CHAMFER, vbit('8'), design)
    const s = r.setup!
    const hash = () =>
      expectOk(planOperationInputs(s.d.doc, r.planId!, [r.planOperationId!], region2d))[0]!
        .inputHash
    const before = hash()
    await moveBehind(s, r.planId!)
    expect(hash()).not.toBe(before)
  })

  // DF691: a generator that cannot count on an earlier cut gets the wall it would have taken
  it('the cut not known to be made: the generator keeps off the wall', async () => {
    const r = await cut(CHAMFER, vbit('8'), design)
    const s = r.setup!
    const recess = (absent?: ReadonlySet<string>) =>
      expectOk(
        planOperationInputs(s.d.doc, r.planId!, [r.planOperationId!], region2d, absent),
      )[0]!.recesses?.get(CHAMFER)
    expect(recess()?.clearance ?? Infinity).toBeGreaterThan(5)
    expect(recess(new Set([machining(s, r.planId!, 'pocket2').id]))?.clearance).toBeCloseTo(2.93, 6)
  })

  it('the cut not in the plan: the wall stands', async () => {
    const r = await cut(CHAMFER, vbit('8'), design)
    const s = r.setup!
    const clearance = (doc: typeof s.d.doc) =>
      planRecesses(expectOk(loadPlan(doc, r.planId!, 'test')), region2d).get(CHAMFER)?.clearance
    expect(clearance(s.d.doc) ?? Infinity).toBeGreaterThan(5)
    const doc = structuredClone(s.d.doc)
    for (const setup of doc.plans[r.planId!]!.setups)
      setup.operations = setup.operations.filter((o) => !o.designOperationIds.includes('pocket2'))
    // from the hole's edge (Ø4.5) to the recess wall (Ø10.36)
    expect(clearance(doc)).toBeCloseTo(2.93, 6)
  })
})

// DF1128: the outline 0.5 mm inside the part frame, so the faced region ends 0.5 mm beyond it; its
// own slot takes the strip of stock that stands there
describe("the outline's own slot in the plan's machining order (DF1128)", () => {
  const EDGE = 'edgeBreak1_edge1'
  const outline = async (run: Run, p: string) => {
    await run('design.part.update', { partId: p, frame: { size: ['90', '50'], at: ['5', '5'] } })
    await run('design.facing.add', { partId: p, depth: '0.5' })
    await run('design.profile.add', {
      partId: p,
      side: 'outside',
      slotWidth: '6.3',
      shape: rect([45, 25], '89', '49'),
    })
    await run('design.edgeBreak.add', {
      partId: p,
      width: '0.5',
      targets: [{ edgeOf: 'profile1' }],
    })
  }
  /** The strip beyond the frame, 0.5 mm from the outline (the front one, stock coordinates). */
  const strip = wall(
    Array.from({ length: 80 }, (_, i) => [10 + i, 5] as const),
    -0.5,
    0,
  )
  /** The same outline round a pocket whose rim, 1 mm inside it, is broken: 1.5 mm to the strip. */
  const rim = async (run: Run, p: string) => {
    await run('design.part.update', { partId: p, frame: { size: ['90', '50'], at: ['5', '5'] } })
    await run('design.facing.add', { partId: p, depth: '1.5' })
    await pocket(run, p, rect([45, 25], '87', '47', { cornerRadius: '4' }), '3', {
      on: 'facing1.floor',
    })
    await run('design.profile.add', {
      partId: p,
      side: 'outside',
      slotWidth: '6.3',
      shape: rect([45, 25], '89', '49'),
    })
    await run('design.edgeBreak.add', { partId: p, width: '0.5', targets: [{ edgeOf: 'pocket1' }] })
  }
  /** Moves the outline to the place of the chamfer, or the chamfer to the outline's. */
  const reorder =
    (first: 'profile1' | typeof EDGE, then: 'profile1' | typeof EDGE) =>
    async (s: PlanSetup, planId: string) => {
      const at = (id: string) =>
        operations(s, planId).findIndex((o) => o.designOperationIds.includes(id))
      if (at(first) > at(then))
        await s.run('plan.operation.move', {
          planId,
          planOperationId: machining(s, planId, first).id,
          toIndex: at(then),
        })
      expect(at(first)).toBeLessThan(at(then))
    }

  it('cut before the chamfer: the strip is gone, the V-bit is accepted', async () => {
    const r = await cut(EDGE, vbit('6.35'), outline)
    expect(r.errors).toEqual([])
    expect(r.toolpath).toBeDefined()
    // the strip really was in this tool's way: only the slot makes the cut safe
    expect(intoWalls(r.toolpath!, r.mill, strip)).toBeGreaterThan(0.5)
    const found = planRecesses(expectOk(loadPlan(r.setup!.d.doc, r.planId!, 'test')), region2d).get(
      EDGE,
    )
    // what stands is the offcut on the far side of the slot
    expect(found).toMatchObject({ clearance: expect.closeTo(6.3, 6) as number, across: true })
  })

  it("another edge beside the slot: over the strip after the outline's cut, clear of it before", async () => {
    const after = await cut(EDGE, vbit('6.35'), rim, {}, reorder('profile1', EDGE))
    expect(after.errors).toEqual([])
    expect(after.toolpath).toBeDefined()
    expect(intoWalls(after.toolpath!, after.mill, strip)).toBeGreaterThan(0.4)
    const before = await cut(EDGE, vbit('6.35'), rim, {}, reorder(EDGE, 'profile1'))
    // here the tool has room to move into the pocket, off the strip
    expect(before.errors).toEqual([])
    expect(intoWalls(before.toolpath!, before.mill, strip)).toBeLessThanOrEqual(0.011)
  })

  it('not in the plan, not known to be made, or its slot unknown: the strip stands', async () => {
    const r = await cut(EDGE, vbit('6.35'), outline)
    const s = r.setup!
    const profile = machining(s, r.planId!, 'profile1').id
    const absent = expectOk(
      planOperationInputs(s.d.doc, r.planId!, [r.planOperationId!], region2d, new Set([profile])),
    )[0]!.recesses?.get(EDGE)
    expect(absent?.clearance).toBeCloseTo(0.5, 6)
    // no 2D layer: the slot is not known
    const plan = expectOk(loadPlan(s.d.doc, r.planId!, 'test'))
    expect(planRecesses(plan).get(EDGE)?.clearance).toBeCloseTo(0.5, 6)
    const doc = structuredClone(s.d.doc)
    for (const setup of doc.plans[r.planId!]!.setups)
      setup.operations = setup.operations.filter((o) => o.id !== profile)
    expect(
      planRecesses(expectOk(loadPlan(doc, r.planId!, 'test')), region2d).get(EDGE)?.clearance,
    ).toBeCloseTo(0.5, 6)
  })
})

// a part with a general shape needs the 2D port to know its walls
it('locking a feed pins the feed of the levels that are cut beside the wall', async () => {
  const r = await cut(
    CHAMFER,
    vbit('1/4"'),
    async (run, p) => {
      const box = (length: string) => ({
        kind: 'rectangle',
        center: ['15', '15'],
        length,
        width: length,
        cornerRadius: '0',
      })
      const { shapeId } = (await run('design.shape.add', {
        partId: p,
        items: [box('16'), { op: 'subtract', ...box('6') }],
      })) as { shapeId: string }
      await pocket(run, p, { kind: 'named', shapeId, center: ['15', '15'] }, '3')
      await run('design.hole.add', {
        partId: p,
        type: 'recessedCountersink',
        fastener: 'M6',
        fit: 'close',
        center: ['60', '30'],
      })
    },
    {},
    async (s, planId) => {
      // a spindle so weak that its power decides the feed: there the levels' depth counts
      const { id } = (await s.run('library.machine.add', {
        values: {
          name: 'Weak',
          controller: 'grbl',
          travel: { x: '800', y: '800', z: '100' },
          maxFeedRate: { x: '5000', y: '5000', z: '1000' },
          spindle: { control: 'manual', maxSpeed: '30000', power: '30' },
          programUnits: 'mm',
          toolChanger: 'none',
        },
      })) as { id: string }
      await s.run('plan.machine.set', { planId, machineLibraryItemId: id })
      await s.run('plan.operation.update', {
        planId,
        planOperationId: machining(s, planId, CHAMFER).id,
        passes: [
          { feeds: { overrides: { spindleSpeed: null, feedRate: null, plungeRate: null } } },
        ],
      })
    },
  )
  const s = r.setup!
  const feedRate = (port?: typeof region2d) => {
    const plan = expectOk(loadPlan(s.d.doc, r.planId!, 'test'))
    const op = plan.operations.find((o) => o.id === r.planOperationId)!
    return evaluateOperation(plan, op, undefined, undefined, undefined, port)
      .feeds.unwrap()
      .fields.feedRate.unwrap().value
  }
  const shown = feedRate(region2d)
  expect(Math.abs(shown - feedRate())).toBeGreaterThan(1)
  await s.run('plan.operation.update', {
    planId: r.planId,
    planOperationId: r.planOperationId,
    passes: [{ feeds: { locks: { feedRate: true } } }],
  })
  expect(feedRate(region2d)).toBeCloseTo(shown, 0)
})

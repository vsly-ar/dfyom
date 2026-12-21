// @module-tag heavy
// Hardening DF995 (docs/modes/plan-v0.3.md#across-an-earlier-cut-df995): a slot whose middle an
// earlier hole cleared (the user's real cut, TG #1131). Its halves are cut across the hole at depth
// where the stock at that point of the program leaves room for the tool, else one after the other.
// The program is walked over its own grid of the standing stock: no fast move enters material and
// no cutting move meets more than a level of it.
import { describe, expect, it } from 'vitest'
import { noSteps } from '../workers/steps'
import { expectOk } from '../../shared/testing/result'
import { block, built, rectangle, region2d, stockOf, type Built } from '../plan/feed-oracle.testing'
import { opsOf } from '../plan/plan.fixture'
import { setupsOf } from '../plan/truth-before'
import { seedRequest } from '../stock/adaptive-seed'
import { simulateStock } from '../stock/simulate-stock'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Move, Toolpath } from '../toolpath/model'
import { generateRegionPocket, type RegionPocketInput } from '../toolpath/region-pocket'
import { deepCuts } from '../toolpath/testing/region-coverage'
import { exportPlan, type PlanExportOptions } from './plan-export'
import { Stock } from './standing-stock.testing'

const DEPTH = 6

/** A Ø 16 hole `hole` deep in the middle of a 36 × 7 slot 6 deep, cut before it, both Ø 6. */
const slotted = (hole = '6', after?: Parameters<typeof built>[2]) =>
  built(
    block(),
    async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        shape: { kind: 'circle', center: ['50', '30'], diameter: '16' },
        depth: hole,
      })
      await run('design.pocket.add', {
        partId,
        shape: rectangle('50', '30', '36', '7', '3.5'),
        depth: String(DEPTH),
      })
    },
    after,
  )

const slotOf = (b: Built) =>
  b.inputs().find((i) => i.operations.some((o) => String(o.id) === 'pocket2'))!

const rough = (tp: Toolpath): Move[] =>
  tp.passes.filter((p) => p.kind === 'rough').flatMap((p) => p.moves)
/** Rapids across on the retract plane in the clearing (its starts come at the clearance height). */
const lifts = (tp: Toolpath) =>
  rough(tp).filter((m) => m.kind === 'rapid' && m.role === 'traverse' && m.to[2] < 9).length

/** Fed moves below `z` that pass the hole's middle (x 50). */
function crossings(tp: Toolpath, z = 0): (Move & { kind: 'line' })[] {
  const out: (Move & { kind: 'line' })[] = []
  let x: number | undefined
  for (const m of rough(tp)) {
    if (m.kind === 'drill') continue
    if (m.kind === 'line' && x !== undefined && m.to[2] < z && (x - 50) * (m.to[0] - 50) < 0)
      out.push(m)
    x = m.to[0]
  }
  return out
}

const stepdownOf = (b: Built) => {
  const r = expectOk(toGeneratorInputs(slotOf(b), region2d))
  if (r.kind !== 'regionPocket' && r.kind !== 'pocket') throw new Error('not a pocket')
  return r.inputs[0]!.cutting.stepdown
}

/** The program walked over the standing stock: clean, no cut deeper than a level. */
async function walked(b: Built, opts: PlanExportOptions = {}, stock = new Stock()) {
  const e = expectOk(await exportPlan(b.s.d.doc, b.planId, b.services as never, opts))
  expect(stock.run(e.lines, 3)).toEqual([])
  expect(stock.deepest).toBeLessThanOrEqual(stepdownOf(b) + 0.05)
  return e
}

/** The slot reaches its floor along its whole middle line. */
function cutThrough(stock: Stock) {
  for (let x = 33; x < 68; x++)
    expect(stock.top[30 * 4 * stock.nx + x * 4], `x ${x}`).toBeCloseTo(-DEPTH, 3)
}

describe('a slot across an earlier hole (DF995)', () => {
  it('crosses the hole at depth at every level, fed at the cutting feed or as proven air', async () => {
    const b = await slotted()
    await b.generate()
    const tp = b.toolpath(slotOf(b))!
    const levels = Math.ceil(DEPTH / stepdownOf(b) - 1e-9)
    expect(levels).toBeGreaterThan(1)
    expect(lifts(tp)).toBe(0)
    expect(crossings(tp).length).toBeGreaterThanOrEqual(levels)
    const stock = new Stock()
    await walked(b, {}, stock)
    cutThrough(stock)
    expect(b.tasks).toContain('toolpath.seed')
  })

  it('a hole shallower than the slot is crossed only down to its floor', async () => {
    const b = await slotted('3')
    await b.generate()
    const request = expectOk(toGeneratorInputs(slotOf(b), region2d))
    if (request.kind !== 'regionPocket') throw new Error('not a region pocket')
    // the halves end at the hole's floor; below it the slot is whole
    expect(lifts(b.toolpath(slotOf(b))!)).toBe(0)
    expect(
      request.inputs.map((i) => [i.operation.depth, i.operation.across !== undefined]),
    ).toEqual([
      [3, true],
      [DEPTH, false],
    ])
    const stock = new Stock()
    await walked(b, {}, stock)
    cutThrough(stock)
  })

  it('a hole cut after the slot, or switched off, changes nothing: the slot is cut whole', async () => {
    const later = await slotted('6', async (s, planId) => {
      const hole = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('pocket1'))!
      await s.run('plan.operation.move', { planId, planOperationId: hole.id, toIndex: 1 })
    })
    const off = await slotted('6', async (s, planId) => {
      await s.run('plan.update', { planId, disabled: ['pocket1'] })
    })
    const passes = []
    // only the later hole reads the stock before it: it is entered from the slot (SE-e)
    for (const [b, seeds] of [
      [later, true],
      [off, false],
    ] as const) {
      await b.generate()
      expect(b.tasks.includes('toolpath.seed')).toBe(seeds)
      passes.push(b.toolpath(slotOf(b))!.passes)
      await walked(b)
    }
    expect(passes[0]).toEqual(passes[1])
  })

  it('a hole not known to be cut is not crossed; a proven one is', async () => {
    const b = await slotted()
    await b.generate()
    const [hole, slot] = b.inputs().map((i) => i.planOperationId)
    // the hole still stands (skipped, or stopped): the slot cut whole
    const unknown = await walked(b, { resumeFrom: slot!, earlier: { proven: new Set() } })
    expect(unknown.apart).toContain(slot)
    const proven = expectOk(
      await exportPlan(b.s.d.doc, b.planId, b.services as never, {
        resumeFrom: slot!,
        earlier: { proven: new Set([hole!]) },
      }),
    )
    expect(proven.apart).toEqual([])
    // the check itself: that program over a hole that still stands cuts too deep
    const standing = new Stock()
    standing.run(proven.lines, 3)
    expect(standing.deepest).toBeGreaterThan(stepdownOf(b) + 0.5)
  })

  it('a hole an earlier run cut: crossed only with the rework margin below, else one side first', async () => {
    for (const [hole, most] of [
      ['7', 0],
      ['6', 1],
    ] as const) {
      const b = await slotted(hole)
      await b.generate()
      await b.s.run('design.part.update', { partId: b.s.partId, alreadyCut: ['pocket1'] })
      await b.s.run('project.apply', {})
      await b.generate()
      const stock = new Stock([100, 60], (x, y) =>
        Math.hypot(x - 50, y - 30) < 8 ? -Number(hole) : 0,
      )
      expect(lifts(b.toolpath(slotOf(b))!), hole).toBeLessThanOrEqual(most)
      await walked(b, {}, stock)
    }
  })

  it('a hole cut only half as deep as planned: never into its standing half', async () => {
    const b = await slotted()
    await b.generate()
    const [hole, slot] = b.inputs()
    const whole = b.toolpath(hole!)!
    // the hole's program as it would have stopped at half depth
    const half: Toolpath = {
      ...whole,
      passes: whole.passes.map((p) => ({
        ...p,
        moves: p.moves.map((m): Move =>
          m.kind === 'drill' ? m : { ...m, to: [m.to[0], m.to[1], Math.max(m.to[2], -3)] },
        ),
      })),
    }
    const stock = stockOf(slot!)
    const request = expectOk(toGeneratorInputs(slot!, region2d))
    const seeded = (hole_: Toolpath): RegionPocketInput => {
      const setups = setupsOf([{ input: hole!, toolpath: hole_ }])
      const plan = expectOk(simulateStock({ stock, cell: 0.1, setups })).model
      const got = expectOk(
        seedRequest(request, {
          port: region2d,
          truth: { plan },
          stock,
          direction: slot!.setup.direction,
        }),
      )
      if (got.kind !== 'regionPocket') throw new Error('not a region pocket')
      return got.inputs[0]!
    }
    const generate = (i: RegionPocketInput) => expectOk(generateRegionPocket(i, region2d, noSteps))
    // as deep as planned: the whole claim; half as deep: nothing, so one side after the other
    const full = seeded(whole)
    expect(full.operation.across?.cleared).toEqual(full.operation.across?.claim)
    expect(lifts(generate(full))).toBe(0)
    const short = seeded(half)
    expect(short.operation.across?.cleared?.pieces).toEqual([])
    const tp = generate(short)
    expect(lifts(tp)).toBe(1)
    expect(crossings(tp)).toEqual([])
    const size = { length: stock.length, width: stock.width }
    const limits = { stepdown: short.cutting.stepdown, finishRadial: 1 }
    const meets = (t: Toolpath) =>
      deepCuts(t, short.tool, size, limits, { before: [{ tool: short.tool, tp: half }], cell: 0.2 })
    // neither a plunge nor a sideways move meets more than a level of the standing half
    expect(meets({ ...tp, passes: tp.passes.filter((p) => p.kind === 'rough') })).toEqual([])
  }, 60_000)
})

// SM-11: a plan's optimisation metrics through `plan.get` (docs/architecture/stock-model.md#optimisation-metrics-sm-11).
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { Services } from '../commands/context'
import { uiSource } from '../commands/testing'
import { stockMetrics } from '../stock/plan-metrics'
import { createToolpathCache } from '../toolpath/cache'
import {
  createPlanMetricsService,
  LEFTOVER_TOLERANCE,
  leftoverOf,
  planMetricsWait,
  type PlanMetrics,
} from './metrics'
import { planSetup } from './plan.fixture'

const ui = uiSource()

/** A facing and a 40 × 25 r4 pocket 5 mm deep on the test stock, planned. */
async function pocketPlan(services: Partial<Services>) {
  const s = await planSetup({ part: false, services })
  await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '25',
      cornerRadius: '4',
    },
    depth: '5',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId, svc: services as Services }
}

describe('plan metrics (SM-11)', () => {
  it('plan.get answers the path metrics at once, the truth pending, then ready', async () => {
    let sweeps = 0
    const metrics = createPlanMetricsService((input) => {
      sweeps++
      return Promise.resolve(stockMetrics(input))
    })
    const { s, planId, svc } = await pocketPlan({ toolpaths: createToolpathCache(), metrics })
    const get = () =>
      (expectOk(s.d.query('plan.get', { planId }, ui)).value as { metrics?: PlanMetrics }).metrics

    // nothing generated: waiting, no operation measured
    expect(get()!.truth).toBe('waiting')
    expect(get()!.operations).toEqual([])

    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)

    const first = get()!
    expect(first.truth).toBe('pending')
    expect(first.operations.length).toBeGreaterThan(0)
    for (const o of first.operations) {
      expect(o.air).toBeNull()
      expect(o.turns).toBeGreaterThanOrEqual(0)
    }

    const waited = expectOk(await planMetricsWait(s.d.doc, planId, svc))!
    expect(waited.truth).toBe('ready')
    const ready = get()!
    expect(ready).toEqual(waited)
    // the sweep ran once: the cache answers both
    expect(sweeps).toBe(1)
    expect(ready.cell).toBe(0.1)
    expect(ready.outdated).toBe(false)
    // every operation of the program removes material; the plan's sums add them up
    const program = ready.operations.filter((o) => o.alreadyCut !== true)
    for (const o of program) {
      expect(o.air, o.planOperationId).not.toBeNull()
      expect(o.removed!, o.planOperationId).toBeGreaterThan(0)
      expect(o.air!.air).toBeLessThanOrEqual(o.air!.feed)
    }
    const feed = program.reduce((n, o) => n + o.air!.feed, 0)
    expect(ready.plan.air!.feed).toBeCloseTo(feed, 0)
    expect(ready.plan.removed).toBeGreaterThan(0)
    expect(ready.plan.retracts).toBe(program.reduce((n, o) => n + o.retracts, 0))
    // no part evaluation here: no leftover
    expect(ready.plan.leftover).toBeNull()
  })

  it('the leftover is the truth less the plan part', async () => {
    const metrics = createPlanMetricsService((input) => Promise.resolve(stockMetrics(input)))
    const volume = { v: 0 }
    const { s, planId, svc } = await pocketPlan({
      toolpaths: createToolpathCache(),
      metrics,
      evaluations: {
        state: () => ({ status: 'pending' }),
        evaluate: () => Promise.resolve(Ok({ status: 'pending' as const })),
        planState: () => ({ status: 'done', evaluation: { volume: volume.v } as never }),
      },
    })
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
    const before = expectOk(await planMetricsWait(s.d.doc, planId, svc))!
    const truthVolume = before.plan.leftover!.volume + volume.v
    volume.v = truthVolume - 100
    const after = expectOk(await planMetricsWait(s.d.doc, planId, svc))!
    expect(after.plan.leftover!.volume).toBe(100)
    expect(after.plan.leftover!.share).toBeGreaterThan(0)
    // the grid's noise (a few mm³ either way, under 0.1 % of what the design removes) reads 0
    volume.v = truthVolume + 2
    const noise = expectOk(await planMetricsWait(s.d.doc, planId, svc))!
    expect(noise.plan.leftover).toEqual({ volume: 0, share: 0 })
    expect(Object.is(noise.plan.leftover!.volume, -0)).toBe(false)
    // an overcut beyond it stays negative
    volume.v = truthVolume + 100
    const over = expectOk(await planMetricsWait(s.d.doc, planId, svc))!
    expect(over.plan.leftover!.volume).toBe(-100)
    expect(over.plan.leftover!.share).toBeLessThan(0)
  })

  it('leftoverOf: within the tolerance 0, never negative; beyond it signed', () => {
    expect(leftoverOf(-2, 6000)).toEqual({ volume: 0, share: 0 })
    expect(leftoverOf(5.9, 6000)).toEqual({ volume: 0, share: 0 })
    expect(leftoverOf(-7, 6000)).toEqual({ volume: -7, share: -0.001 })
    expect(leftoverOf(600, 6000)).toEqual({ volume: 600, share: 0.1 })
    expect(leftoverOf(0.4, undefined)).toEqual({ volume: 0, share: 0 })
    expect(LEFTOVER_TOLERANCE).toBe(0.001)
  })
})

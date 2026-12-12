// @module-tag heavy
// Hardening DF620: the stock placement follows the X/Y zero set in Run
// (`plan.setup.placeFromZero`): only the zeroed axes, the corner as the placement checks measure
// it (Top, Bottom, a side, a quarter turn, a tilted setup: DF560's poses), mm in an inch project,
// one undoable entry, statuses as plan.setup.update, nothing when it already sits there.
// Doc: docs/modes/stock-placement.md#the-stock-follows-the-zero-df620
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { setupZero } from '../plan/alignment'
import { loadPlan } from '../plan/plan'
import { planSetup } from '../plan/plan.fixture'
import { tiltedPlan } from '../plan/tilted.fixture'
import { placementZero } from '../plan/tiling'
import { PLACE_FROM_ZERO } from './place-from-zero'

/** The 3020's travel ends in the default frame (−travel … 0). */
const TRAVEL_MIN: [number, number] = [-300, -200]
/** G54 X/Y on the DF198 board: the corner 22.8 mm from the left end, 50 mm from the front. */
const G54: [number, number] = [-277.2, -150]

describe('plan.setup.placeFromZero (DF620)', () => {
  it('stores only the zeroed axes, one undoable entry, nothing when already there', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setupId = s.plan(planId).setups[0]!.id
    const place = (axes: string[], workZero = G54) =>
      s.run(PLACE_FROM_ZERO, { planId, setupId, axes, workZero, travelMin: TRAVEL_MIN })
    expect(await place(['x'])).toEqual({ moved: true, before: null, placement: { x: 22.8 } })
    expect(s.plan(planId).setups[0]!.placement).toEqual({ x: 22.8 })
    const entry = s.d.history.undoable.at(-1)!
    expect(entry.title).toBe('Move stock to the new zero')
    // Y zeroed later: X kept
    expect(await place(['y'])).toMatchObject({ moved: true, placement: { x: 22.8, y: 50 } })
    // the same zero again: no change, no entry
    const n = s.d.history.undoable.length
    expect(await place(['x', 'y'])).toMatchObject({ moved: false })
    expect(s.d.history.undoable.length).toBe(n)
    // a zero 40 mm further right moves X only
    expect(await place(['x'], [-237.2, -100])).toMatchObject({ placement: { x: 62.8, y: 50 } })
    await s.undo()
    expect(s.plan(planId).setups[0]!.placement).toEqual({ x: 22.8, y: 50 })
  })

  it('takes the setup zero off: the corner lies at G54 − zero (Top, Bottom, a quarter turn)', async () => {
    const s = await planSetup()
    // a bottom facing: setups Bottom, Top
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setups = s.plan(planId).setups
    expect(setups.length).toBe(2)
    const turned = setups[1]!.id
    await s.run('plan.setup.update', { planId, setupId: turned, rotation: 90 })
    for (const setup of s.plan(planId).setups) {
      await s.run('plan.setup.update', {
        planId,
        setupId: setup.id,
        zero: { at: ['10 mm', '5 mm'] },
      })
      const loaded = expectOk(loadPlan(s.d.doc, planId, 'test'))
      const zero = setupZero(
        loaded,
        loaded.setups.find((x) => x.id === setup.id)!,
      )
      expect(zero).toEqual([10, 5])
      await s.run(PLACE_FROM_ZERO, {
        planId,
        setupId: setup.id,
        axes: ['x', 'y'],
        workZero: G54,
        travelMin: TRAVEL_MIN,
      })
      expect(s.plan(planId).setups.find((x) => x.id === setup.id)!.placement).toEqual({
        x: 12.8,
        y: 45,
      })
    }
  })

  it('a tilted setup measures as the placement checks do (placementZero); a side setup as an axis one', async () => {
    const t = await tiltedPlan({ side: true })
    const plan = () => expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    const tilted = plan().setups.find((x) => x.plane !== undefined)!
    const side = plan().setups.find((x) => x.plane === undefined && x.direction !== undefined)!
    expect(side).toBeDefined()
    for (const setup of [tilted, side]) {
      await t.run(PLACE_FROM_ZERO, {
        planId: t.planId,
        setupId: setup.id,
        axes: ['x', 'y'],
        workZero: G54,
        travelMin: TRAVEL_MIN,
      })
      const p = plan()
      const s = p.setups.find((x) => x.id === setup.id)!
      const z = placementZero(p, s, setupZero(p, s))
      expect(s.placement!.x).toBeCloseTo(22.8 - z[0], 3)
      expect(s.placement!.y).toBeCloseTo(50 - z[1], 3)
    }
  }, 120_000)

  it('stores mm in an inch project', async () => {
    const s = await planSetup({ units: 'inch', part: false })
    await s.run('design.facing.add', { partId: s.partId, depth: '0.02' })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setupId = s.plan(planId).setups[0]!.id
    await s.run(PLACE_FROM_ZERO, {
      planId,
      setupId,
      axes: ['x', 'y'],
      workZero: G54,
      travelMin: TRAVEL_MIN,
    })
    expect(s.plan(planId).setups[0]!.placement).toEqual({ x: 22.8, y: 50 })
  })

  it('follows plan.setup.update’s statuses: a finalized plan is refused', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setupId = s.plan(planId).setups[0]!.id
    await s.toStatus(planId, 'finalized')
    await s.failWith(
      PLACE_FROM_ZERO,
      { planId, setupId, axes: ['x'], workZero: G54, travelMin: TRAVEL_MIN },
      'plan.status',
    )
    expect(s.plan(planId).setups[0]!.placement).toBeUndefined()
  })
})

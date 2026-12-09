// @module-tag heavy
// Stock model SM-10d (docs/architecture/stock-model.md#sm-10d-implemented): SM-10c's known limits
// closed. The machine checks read the posed stock (a tilted setup's box on its fixture, `setupPosedSize`):
// the travel, the fixture's height in the Z stack and its unknown warning; alignment points on a
// tilted setup are refused; Run lays a tilted setup on its fixture, not on the column map (STQ10).
import { describe, expect, it } from 'vitest'
import { Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { len } from '../library/library.fixture'
import { testMachine } from '../post/post.fixture'
import { simulationLayoutOf, tiltedLayoutOf } from '../run/sim/plan-setup'
import { alignmentFindings, alignmentSources } from './alignment'
import { planFindings } from './evaluate'
import { loadPlan } from './plan'
import { setupPosedSize } from './posed-size'
import { setupStockSize } from './setups'
import { TILTED_STOCK, tiltedPlan } from './tilted.fixture'
import { cutExtent, placementZero } from './tiling'

const DEG = Math.PI / 180

describe('tilted setups in the machine checks (SM-10d)', () => {
  it('the travel, placement and headroom read the tilted box on its fixture', async () => {
    const t = await tiltedPlan()
    const plan = () => expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    const [axis, tilted] = plan().setups
    // an axis setup keeps its turned stock box
    expect(setupPosedSize(plan(), axis!)).toEqual(setupStockSize(plan().stock, axis!))
    // the tilted one: the footprint along the hinge and across it, the stack from its lowest point
    const { length: L, width: W, thickness: T } = TILTED_STOCK
    const s = setupPosedSize(plan(), tilted!)
    expect(s.x[1]).toBeCloseTo(L, 9)
    expect(s.y[1]).toBeCloseTo(W * Math.cos(15 * DEG) + T * Math.sin(15 * DEG), 9)
    expect(s.z[1]).toBeCloseTo(W * Math.sin(15 * DEG) + T * Math.cos(15 * DEG), 9)
    expect(s.tilted).toEqual({ belowZ0: expect.any(Number), fixtureKnown: false })
    expect(s.tilted!.belowZ0).toBeCloseTo(s.z[1] - W * Math.sin(15 * DEG), 9)

    // the fixture's height: on the tilted setup only
    const refused = await t.d.dispatch(
      'plan.setup.update',
      { planId: t.planId, setupId: axis!.id, fixtureHeight: '20' },
      t.ui,
    )
    expect(refused.isErr() && refused.unwrapErr().issues.map((i) => i.rule)).toEqual([
      'fixtureNeedsPlane',
    ])
    const travel = (p: ReturnType<typeof plan>) =>
      planFindings(p).filter((f) => f.rule === 'travel' && f.params['setupId'] === tilted!.id)
    expect(travel(plan())).toEqual([])
    // 80 mm of sine vise under it: the stack and the clearance pass the 100 mm Z travel
    await t.run('plan.setup.update', { planId: t.planId, setupId: tilted!.id, fixtureHeight: '80' })
    const high = setupPosedSize(plan(), plan().setups[1]!)
    expect(high.z[1]).toBeCloseTo(s.z[1] + 80, 9)
    expect(high.tilted).toMatchObject({ fixtureKnown: true })
    expect(travel(plan())).toMatchObject([
      { code: 'plan.machine', params: { axis: 'z', setupId: tilted!.id } },
    ])
    // null: unknown again
    await t.run('plan.setup.update', {
      planId: t.planId,
      setupId: tilted!.id,
      fixtureHeight: null,
    })
    expect(setupPosedSize(plan(), plan().setups[1]!).tilted).toMatchObject({ fixtureKnown: false })

    // with the nose-to-table distance known, an unknown fixture height is said
    const withNose = {
      ...plan(),
      machine: Some(testMachine({ noseToTable: len('150'), spoilboardThickness: len('10') })),
    }
    const unknown = planFindings(withNose).filter((f) => f.rule === 'fixtureHeightUnknown')
    expect(unknown).toMatchObject([
      { code: 'plan.machine', severity: 'warning', params: { setupId: tilted!.id } },
    ])
  }, 120_000)

  it('alignment points on a tilted setup are refused; Run lays no tilted setup live', async () => {
    const t = await tiltedPlan()
    const p = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    const tilted = p.setups[1]!
    expect(alignmentSources(p, tilted)).toEqual([])
    const refused = await t.d.dispatch(
      'plan.alignment.set',
      { planId: t.planId, setupId: tilted.id, points: [{ source: { corner: 'top front left' } }] },
      t.ui,
    )
    expect(refused.isErr() && refused.unwrapErr().issues.map((i) => i.rule)).toEqual([
      'tiltedSetup',
    ])
    // a record with points (written by hand) is an error that blocks its export
    const forced = {
      ...p,
      setups: p.setups.map((s, k) =>
        k === 1
          ? { ...s, alignment: [{ id: 'ap1', source: { corner: 'top front left' as const } }] }
          : s,
      ),
    }
    expect(
      alignmentFindings(forced).filter((f) => f.params['setupId'] === tilted.id),
    ).toMatchObject([{ severity: 'error', rule: 'tiltedSetup' }])
    // STQ10: a tilted setup is not laid on the column map but on its fixture (the truth)
    expect(simulationLayoutOf(p, p.machine.unwrap(), tilted)).toBeUndefined()
    expect(tiltedLayoutOf(p, p.machine.unwrap(), tilted)).toBeDefined()
    expect(tiltedLayoutOf(p, p.machine.unwrap(), p.setups[0]!)).toBeUndefined()
    expect(simulationLayoutOf(p, p.machine.unwrap(), p.setups[0]!)).toBeDefined()
  }, 120_000)

  it('the cut extent and the zero of a tilted setup read its resolved frame, not the face', async () => {
    const DEG15 = 15 * DEG
    const { width: W, thickness: T } = TILTED_STOCK
    // without an outline: the whole posed stock (the face frame read 100 × 60)
    const bare = await tiltedPlan()
    const p0 = expectOk(loadPlan(bare.d.doc, bare.planId, 'test'))
    const t0 = p0.setups[1]!
    const posed = setupPosedSize(p0, t0)
    expect(cutExtent(p0, t0, 'x')).toEqual([0, posed.x[1]])
    const [y0, y1] = cutExtent(p0, t0, 'y')
    expect(y0).toBe(0)
    expect(y1).toBeCloseTo(W * Math.cos(DEG15) + T * Math.sin(DEG15), 9)
    expect(y1).toBeGreaterThan(W + 5)
    // the corner zero lies on the plane's front edge: as far from the posed box's front as the
    // stock's front face reaches before the plane (its thickness turned by the tilt)
    const z = placementZero(p0, t0, [0, 0])
    expect(z[0]).toBeCloseTo(0, 9)
    expect(z[1]).toBeGreaterThanOrEqual(0)
    expect(placementZero(p0, p0.setups[0]!, [3, 4])).toEqual([3, 4])

    // an 84 × 44 through outline about the centre: along the hinge as on the face; across it the
    // outline's prism (44 across the face, 30 through) seen in the tilted frame, + 5 mm a side
    const t = await tiltedPlan({ profile: true })
    const p = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    const tilted = p.setups.find((s) => s.plane !== undefined)!
    const axis = p.setups.find((s) => s.plane === undefined)!
    expect(cutExtent(p, axis, 'y')).toEqual([3, 57])
    const [x0, x1] = cutExtent(p, tilted, 'x')
    expect(x0).toBeCloseTo(3, 9)
    expect(x1).toBeCloseTo(97, 9)
    const [c0, c1] = cutExtent(p, tilted, 'y')
    expect(c1 - c0).toBeCloseTo(44 * Math.cos(DEG15) + T * Math.sin(DEG15) + 10, 6)
    expect(c0).toBeGreaterThan(0)
    expect(c1).toBeLessThan(setupPosedSize(p, tilted).y[1])
  }, 120_000)
})

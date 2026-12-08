// Stock model SM-10d (docs/architecture/stock-model.md#sm-10d-implemented): SM-10c's known limits
// closed. The machine checks read the posed stock (a tilted setup's box on its fixture, `setupPosedSize`):
// the travel, the fixture's height in the Z stack and its unknown warning; alignment points on a
// tilted setup are refused; Run's live column map lays no tilted setup (STQ10).
import { describe, expect, it } from 'vitest'
import { Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { len } from '../library/library.fixture'
import { testMachine } from '../post/post.fixture'
import { simulationLayoutOf } from '../run/sim/plan-setup'
import { alignmentFindings, alignmentSources } from './alignment'
import { planFindings } from './evaluate'
import { loadPlan } from './plan'
import { setupPosedSize } from './posed-size'
import { setupStockSize } from './setups'
import { TILTED_STOCK, tiltedPlan } from './tilted.fixture'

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
    // STQ10: no column map for a tilted setup
    expect(simulationLayoutOf(p, p.machine.unwrap(), tilted)).toBeUndefined()
    expect(simulationLayoutOf(p, p.machine.unwrap(), p.setups[0]!)).toBeDefined()
  }, 120_000)
})

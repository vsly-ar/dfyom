// @module-tag heavy
// As-cut placement frozen at mark time (hardening DF250): a run mark records what the machine
// removed, so its as-cut geometry must land where the run cut it, whatever was edited since.
// Clones: copies added, spacing changed, the source moved, copies skipped and back, another
// source – the as-cut copies keep their positions (instances are stored as values), new or moved
// copies are not cut. What a unit stands on outside itself: as-cut-placement.context.test.ts.
// One file of the as-cut-placement*.test.ts family (split by topic so they spread over the
// workers, proposal-test-tiers TT3); the builds, the recut and the oracle:
// as-cut-placement.fixture.ts.
// Doc: docs/modes/cut-state.md#as-cut-placement-frozen-df250
import { describe, expect, it } from 'vitest'
import { type PlanSetup } from './plan.fixture'
import {
  rect,
  type Build,
  clonesX2,
  recut,
  oracle,
  firstLevelNear,
  plungeTopNear,
  checkClean,
  clean,
  clonesRows,
  deepen,
  MARGIN_TOP,
} from './as-cut-placement.fixture'

describe('as-cut Clones placements stay where the run cut them (DF250)', () => {
  it('a copy added after the run (x2 → x3) is cut from the top; the run’s copies are not', async () => {
    const { s, planId, before, after, ref } = await recut(
      clonesX2,
      ['clones1'],
      clonesRows(2, '25'),
    )
    expect(firstLevelNear(after, 62.5)).toBeGreaterThan(-1)
    expect(firstLevelNear(after, 12.5)).toBeLessThanOrEqual(MARGIN_TOP + 1e-6)
    expect(firstLevelNear(after, 37.5)).toBeLessThanOrEqual(MARGIN_TOP + 1e-6)
    // DF271: the run's copies are entered over their old air by the walls too (a rapid to just
    // above the walls level, before: a 7 mm plunge at the plunge feed from the retract plane);
    // the new copy's roughing still enters from the retract plane (DF272: its walls rapid down
    // over its own roughing too)
    for (const u of [12.5, 37.5])
      expect(plungeTopNear(after, u), `u ${u}`).toBeLessThanOrEqual(MARGIN_TOP + 0.5 + 1e-6)
    expect(plungeTopNear(after, 62.5)).toBeGreaterThan(0)
    checkClean(s, planId)
    clean(oracle(before, after, ref))
  }, 180_000)

  it.each<[string, Build, number[]]>([
    ['the spacing changed (the copy moves 5 mm)', clonesRows(1, '20'), [32.5]],
    ['x3 and the spacing changed', clonesRows(2, '18'), [30.5, 48.5]],
    [
      'copies added and the pocket deepened',
      async (s) => {
        await clonesRows(2, '25')(s)
        await deepen(s)
      },
      [62.5],
    ],
  ])(
    '%s: moved and new copies are cut from the top',
    async (_, edit, fresh) => {
      const { before, after, ref } = await recut(clonesX2, ['clones1'], edit)
      for (const u of fresh) expect(firstLevelNear(after, u), `u ${u}`).toBeGreaterThan(-2)
      clean(oracle(before, after, ref))
    },
    180_000,
  )

  it('the source moved: every copy moves with it and is cut against the old pockets', async () => {
    const move = async (s: PlanSetup) => {
      await s.run('design.pocket.update', {
        partId: s.partId,
        operationId: 'pocket1',
        shape: rect('15', '12.5', '16', '9.82'),
      })
    }
    const { before, after, ref } = await recut(clonesX2, ['clones1'], move)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('a copy skipped and back, then deepened: the run’s copy still counts where it was cut', async () => {
    const edit = async (s: PlanSetup) => {
      await clonesRows(1, '25', [0])(s)
      await s.run('project.apply', {})
      await clonesRows(1, '25')(s)
      await deepen(s)
    }
    const { before, after, ref } = await recut(clonesX2, ['clones1'], edit)
    expect(firstLevelNear(after, 37.5)).toBeLessThanOrEqual(MARGIN_TOP + 1e-6)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('the Clones given another source: the new copies are cut, the old ones count as cut', async () => {
    const build: Build = async (s) => {
      await clonesX2(s)
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'stock.top',
        shape: rect('20', '12.5', '12', '9', '3.5'),
        depth: '4',
      })
    }
    const edit = async (s: PlanSetup) => {
      await s.run('design.clones.update', {
        partId: s.partId,
        featureId: 'clones1',
        source: { operationIds: ['pocket2'] },
      })
    }
    const { before, after, ref } = await recut(build, ['clones1'], edit)
    clean(oracle(before, after, ref))
  }, 180_000)
})

// @module-tag heavy
// As-cut placement frozen at mark time (hardening DF250), what a unit stands on outside itself
// (a deepened pocket under a cut pocket, an edited named shape): it moved the as-cut geometry
// with it before DF250, and a stacked recut rapided 1 mm into material. The mark keeps the
// context.
// One file of the as-cut-placement*.test.ts family (split by topic so they spread over the
// workers, proposal-test-tiers TT3); the builds, the recut and the oracle:
// as-cut-placement.fixture.ts.
// Doc: docs/modes/cut-state.md#as-cut-placement-frozen-df250
import { describe, expect, it } from 'vitest'
import { cutChangedUnits, placementContext, recutUnits } from '../design/already-cut'
import type { PartDTO } from '../design/part.dto'
import { type PlanSetup } from './plan.fixture'
import {
  rect,
  type Build,
  clonesX2,
  stacked,
  named,
  setup,
  partOf,
  recut,
  oracle,
  clean,
} from './as-cut-placement.fixture'

describe('what a cut unit stands on (DF250)', () => {
  it('a stacked pocket recut after the pocket under it was deepened: no rapid into its material', async () => {
    // before DF250 the as-cut Pocket 2 was placed on the deepened floor (2 mm lower than the run
    // cut it), its margin rapid went to Z −6 over a floor at −5
    const edit = async (s: PlanSetup) => {
      await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '5' })
      await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket2', depth: '3' })
    }
    const { s, before, after, ref } = await recut(stacked, ['pocket1', 'pocket2'], edit)
    expect([...recutUnits(partOf(s))].sort()).toEqual(['pocket1', 'pocket2'])
    expect(after).not.toMatch(/^Z-6$/m)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('a stacked pocket left as it was, the pocket under it deepened: changed, cut again', async () => {
    // before DF250 Pocket 2 stayed cut on the deepened floor without a warning (2 mm left), and
    // new work on its floor trusted the missing material
    const edit = async (s: PlanSetup) => {
      await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '6' })
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'pocket2.floor',
        shape: rect('40', '12.5', '8', '6.5', '3'),
        depth: '1',
      })
    }
    const { s, before, after, ref } = await recut(stacked, ['pocket1', 'pocket2'], edit)
    expect(cutChangedUnits(partOf(s)).has('pocket2')).toBe(true)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('a named shape edited after the run: the pocket is changed and cut in full', async () => {
    const edit = async (s: PlanSetup) => {
      await s.run('design.shape.update', {
        partId: s.partId,
        shapeId: 'shape1',
        items: [{ ...rect('0', '0', '20', '12', '3'), op: 'add' }],
      })
    }
    const { s, before, after, ref } = await recut(named, ['pocket1'], edit)
    expect(cutChangedUnits(partOf(s)).has('pocket1')).toBe(true)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('the mark keeps the context; units on stock faces have none (their marks unchanged)', async () => {
    const mark = async (build: Build, cut: string[]) => {
      const { s } = await setup(build)
      const planId = await s.create({ machineLibraryItemId: s.machineId })
      await s.run('design.part.update', { partId: s.partId, alreadyCut: cut, cutByRun: planId })
      return partOf(s)
    }
    expect((await mark(clonesX2, ['clones1'])).alreadyCutMarks!['clones1']!.context).toBeUndefined()
    const part = await mark(stacked, ['pocket1', 'pocket2'])
    const marks = part.alreadyCutMarks!
    expect(marks['pocket1']!.context).toBeUndefined()
    expect(marks['pocket2']!.context).toBe(placementContext(part, [part.operations[1]!]))
    expect(cutChangedUnits(part).size).toBe(0)
    // a mark written before DF250 cannot tell what Pocket 2 stood on: changed (the safe side)
    const { context: _, ...old } = marks['pocket2']!
    const before = { ...part, alreadyCutMarks: { ...marks, pocket2: old } }
    expect([...cutChangedUnits(before)]).toEqual(['pocket2'])
    // a rename or a tool change of the pocket under it leaves Pocket 2 as cut
    const renamed = {
      ...part,
      operations: part.operations.map((o) =>
        o.id === 'pocket1' ? { ...o, name: 'Base', tool: undefined } : o,
      ),
    } as PartDTO
    expect(cutChangedUnits(renamed).has('pocket2')).toBe(false)
  })
})

// Spec: docs/modes/roughing.md (hardening DF861, superseding PW7): a roughing operation cuts no
// finishing ring, so its evaluation has no walls pass, no walls feed and no finishing-feed
// findings (`feeds.rubbing` rule `finishRubbing`), whatever its stock to leave.
import { describe, expect, it } from 'vitest'
import { len, libraryInput } from '../library/library.fixture'
import { evaluateOperation } from './evaluate'
import { loadPlan } from './plan'
import { addRoughPass, flat6, opsOf, planSetup } from './plan.fixture'

const LID = {
  name: 'Lid',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
}

async function wallsAllowances(roughing: { wall?: string; floor?: string }) {
  const s = await planSetup({ part: false, stock: LID })
  await s.run('library.tool.add', {
    values: libraryInput({ ...flat6(), name: 'Flat 8', diameter: len('8') }),
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '60',
      width: '40',
      cornerRadius: '1.5',
    },
    depth: '8',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  // PW8: the pocket's rough pass, its stock to leave as the margins
  await addRoughPass(s, planId, [opsOf(s.plan(planId))[0]!.id], roughing)
  const plan = loadPlan(s.d.doc, planId, 'test').unwrap()
  return Object.fromEntries(
    plan.operations.map((op) => {
      const e = evaluateOperation(plan, op)
      const walls = e.passFeeds.find((p) => p.pass === 'walls')
      const rubbing = e.feeds.mapOr([], (f) => f.warnings).filter((w) => w.rule === 'finishRubbing')
      return [
        op.designOperationIds.join('+'),
        { walls: walls?.finish.mapOr(null, (f) => f.allowance), rubbing: rubbing.length },
      ]
    }),
  )
}

describe('a roughing operation’s walls pass (DF861)', () => {
  it('is none: no walls feed, no finishing-feed finding, at any margin', async () => {
    for (const margins of [{ wall: '0.1', floor: '1' }, { wall: '0.02' }, {}]) {
      const r = await wallsAllowances(margins)
      expect(r, JSON.stringify(margins)).toMatchObject({
        pocket1_roughing: { walls: null, rubbing: 0 },
      })
    }
  })
})

// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw7 (the PW3 known issue): a roughing
// pocket's walls pass is fed for the roughing wall margin it cuts (`roughingLeave`), not for the
// default finishing allowance (PW8: the rough pass's stock to leave).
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
      const walls = evaluateOperation(plan, op).passFeeds.find((p) => p.pass === 'walls')
      return [op.designOperationIds.join('+'), walls?.finish.mapOr(null, (f) => f.allowance)]
    }),
  )
}

describe('a roughing operation’s walls feed (PW7, the PW3 known issue)', () => {
  it('is computed at its wall margin', async () => {
    expect(await wallsAllowances({ wall: '0.1', floor: '1' })).toMatchObject({
      pocket1_roughing: 0.1,
    })
  })

  it('without a margin of its own: at its owner’s allowance', async () => {
    expect(await wallsAllowances({})).toMatchObject({ pocket1_roughing: 0.5 })
  })
})

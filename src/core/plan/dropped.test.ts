// What a rebuild dropped (DF1545). Spec: docs/modes/plan-v0.1.md#settings-a-rebuild-drops
import { describe, expect, it } from 'vitest'
import { cutPassArgs, opsOf, planSetup, type PlanSetup } from './plan.fixture'

const pocketOp = (s: PlanSetup, planId: string) =>
  opsOf(s.plan(planId)).find((o) => o.designOperationIds[0] === 'pocket1')!
const removePocket = (s: PlanSetup) =>
  s.run('design.operation.remove', { partId: s.partId, operationId: 'pocket1' })
const setPocket = async (s: PlanSetup, planId: string) => {
  const op = pocketOp(s, planId)
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: op.id,
    toolLibraryItemId: s.tools.flat4,
  })
  await s.run('plan.operation.update', {
    planId,
    planOperationId: op.id,
    stickout: '25',
    ...cutPassArgs({ strategy: { direction: 'conventional' }, overrides: { feedRate: '500' } }),
  })
  const entry = {
    planOperationId: op.id,
    designOperationIds: ['pocket1'],
    operation: s.part().operations.find((o) => o.id === 'pocket1')!.name,
    settings: ['tool', 'stickout', 'clear.direction', 'clear.feeds.feedRate'],
  }
  return entry
}

describe('settings a rebuild drops (DF1545)', () => {
  it('Apply, plan.rebuild and back to draft name them', async () => {
    const s = await planSetup()
    const draft = await s.create()
    const settled = await s.create()
    const back = await s.create()
    const inDraft = await setPocket(s, draft)
    const inSettled = await setPocket(s, settled)
    const inBack = await setPocket(s, back)
    await s.toStatus(settled, 'settledDesign')
    await s.toStatus(back, 'settledDesign')
    await removePocket(s)
    const applied = (await s.run('project.apply', {})) as { plans: unknown[] }
    expect(applied.plans).toEqual([{ planId: draft, status: 'rebuilt', dropped: [inDraft] }])
    expect(await s.run('plan.rebuild', { planId: settled })).toEqual({ dropped: [inSettled] })
    expect(await s.run('plan.status.set', { planId: back, status: 'draft' })).toEqual({
      dropped: [inBack],
    })
    expect(await s.run('plan.rebuild', { planId: settled })).toEqual({})
  })

  it('nothing of what the plan chose itself is named', async () => {
    const s = await planSetup()
    const planId = await s.create()
    await s.toStatus(planId, 'settledDesign')
    for (const o of [...s.part().operations].reverse())
      if (s.part().operations.some((x) => x.id === o.id))
        await s.d.dispatch(
          'design.operation.remove',
          { partId: s.partId, operationId: o.id },
          { kind: 'ui', id: 'main' },
        )
    expect(s.part().operations).toEqual([])
    expect(await s.run('plan.rebuild', { planId })).toEqual({})
  })

  it('an operation that is only off keeps its settings; they are named when it is removed', async () => {
    const s = await planSetup()
    const planId = await s.create()
    const entry = await setPocket(s, planId)
    await s.run('design.part.update', { partId: s.partId, disabled: ['pocket1'] })
    expect(((await s.run('project.apply', {})) as { plans: unknown[] }).plans).toEqual([
      { planId, status: 'rebuilt' },
    ])
    await removePocket(s)
    // the plan had left it out already: it follows with the next change
    await s.run('design.drilling.add', { partId: s.partId, center: ['50', '50'], diameter: '6' })
    const out = (await s.run('project.apply', {})) as { plans: unknown[] }
    expect(out.plans).toEqual([
      { planId, status: 'rebuilt', dropped: [{ ...entry, operation: null }] },
    ])
  })
})

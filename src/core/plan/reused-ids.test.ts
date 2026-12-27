// A redrawn operation never takes over a deleted one's plan settings (alpha DIR2).
// Doc: docs/modes/design.md#ids-are-never-used-twice
import { describe, expect, it } from 'vitest'
import { nextIdNumber } from '../design/last-ids'
import { planSetup, type PlanSetup } from './plan.fixture'

const pocket = (s: PlanSetup) =>
  s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: ['20', '30'], diameter: '14' },
    depth: '3',
  }) as Promise<{ operationId: string }>

describe('ids of deleted operations in plans', () => {
  it('a pocket redrawn after a delete gets its own settings, not the old tool', async () => {
    const s = await planSetup()
    const { operationId: first } = await pocket(s)
    await s.run('project.apply', {})
    const planId = await s.create()
    const planned = (id: string) =>
      s
        .plan(planId)
        .setups.flatMap((x) => x.operations)
        .find((o) => o.designOperationIds.includes(id))
    const toolItem = (id: string) =>
      s.plan(planId).snapshots.find((x) => x.id === planned(id)!.tool)!.libraryItemId
    const auto = toolItem(first)
    const other = auto === s.tools.flat4 ? s.tools.flat6 : s.tools.flat4
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: planned(first)!.id,
      toolLibraryItemId: other,
    })
    expect(toolItem(first)).toBe(other)
    // both before one Apply: the plan sees only the result
    await s.run('design.operation.remove', { partId: s.partId, operationId: first })
    const { operationId: second } = await pocket(s)
    expect(second).not.toBe(first)
    await s.run('project.apply', {})
    expect(planned(first)).toBeUndefined()
    expect(toolItem(second)).toBe(auto)
  })

  it('an id that only a plan still names is taken: files from before the record', async () => {
    const s = await planSetup()
    const { operationId } = await pocket(s)
    await s.run('project.apply', {})
    const planId = await s.create()
    await s.toStatus(planId, 'settledDesign')
    await s.run('design.operation.remove', { partId: s.partId, operationId })
    const { lastIds, ...old } = s.d.doc
    expect(lastIds).toEqual({ [s.partId]: { pocket: 2 } })
    expect(nextIdNumber(old, s.partId, 'pocket')).toBe(3)
    expect(nextIdNumber({ ...old, plans: {} }, s.partId, 'pocket')).toBe(2)
  })
})

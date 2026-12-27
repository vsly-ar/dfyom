// Hardening DF691 (docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691):
// the key of an operation's cut stays in a duplicate, and changes with the operation, with one
// before it and with its Z reference.
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { cutKeys } from './cut-keys'
import { drillingsWithoutFeeds, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

describe('cutKeys (DF691)', () => {
  it('names the operations an edit leaves as the same cut', async () => {
    const s = await planSetup()
    const planId = await s.create()
    await drillingsWithoutFeeds(s, planId)
    const keys = (id: string) => cutKeys(s.d.doc, id, region2d)
    const all = s.plan(planId).setups.flatMap((x) => x.operations)
    const feeds = { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } }
    // the drillings have no speeds: an error of theirs, not of the others
    expect(keys(planId).size).toBeGreaterThan(0)
    expect(keys(planId).size).toBeLessThan(all.length)
    const some = keys(planId)
    for (const { id: planOperationId } of all.filter((x) => !some.has(x.id))) {
      const toolLibraryItemId = s.tools.drill6
      await s.run('plan.tool.assign', { planId, planOperationId, toolLibraryItemId })
      await s.run('plan.operation.update', { planId, planOperationId, passes: [{ feeds }] })
    }
    const ids = all.map((o) => o.id)
    expect([...keys(planId).keys()]).toEqual(ids)
    const { planId: copy } = (await s.run('plan.duplicate', { planId })) as { planId: string }
    expect(keys(copy)).toEqual(keys(planId))
    /** The operations that kept their key after `change` of one in the duplicate. */
    const kept = async (planOperationId: string, change: object) => {
      const before = keys(copy)
      await s.run('plan.operation.update', { planId: copy, planOperationId, ...change })
      const after = keys(copy)
      return ids.filter((id) => after.get(id) === before.get(id))
    }
    const feed = { passes: [{ feeds: { overrides: { feedRate: '123' } } }] }
    expect(await kept(ids[1]!, feed)).toEqual([ids[0]])
    expect(await kept(ids[0]!, feed)).toEqual([])
    expect(await kept(ids[1]!, { zRef: { at: ['30', '20'] } })).not.toContain(ids[1])
    expect(cutKeys(s.d.doc, 'no-plan', region2d).size).toBe(0)
  })
})

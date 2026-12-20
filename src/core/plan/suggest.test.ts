// Spec: docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field (Ranking)
import { describe, expect, it } from 'vitest'
import { libraryInput } from '../library/library.fixture'
import { flat4, flat6, planSetup } from './plan.fixture'

describe('tool ranking by flute length (DF977)', () => {
  it('a hole deeper than an end mill’s flutes takes the drill that reaches it', async () => {
    const s = await planSetup()
    // 25 mm flutes and a preset for the stock; the drill (30 mm flutes) has none
    const mill = (await s.run('library.tool.add', {
      values: libraryInput({ ...flat4(), name: 'Flat 4 alu', presets: flat6().presets }),
    })) as { id: string }
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const r = (await s.run('plan.aid.set', {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      aid: { kind: 'registrationHole', center: ['8', '8'], diameter: '6', spoilboardDepth: '0.5' },
    })) as { planOperationIds: string[] }
    const planOperationId = r.planOperationIds[0]!
    /** The fitting tools in order, with the hole `spoilboardDepth` mm into the spoilboard. */
    const ranked = async (spoilboardDepth: string) => {
      await s.run('plan.aid.set', { planId, planOperationId, aid: { spoilboardDepth } })
      const { tools } = s.query('plan.tool.suggest', { planId, planOperationId }) as {
        tools: { toolLibraryItemId: string }[]
      }
      return tools.map((t) => t.toolLibraryItemId)
    }
    const before = (ids: string[], a: string, b: string) => {
      expect(ids).toContain(a)
      expect(ids).toContain(b)
      return ids.indexOf(a) < ids.indexOf(b)
    }
    const { drill6 } = s.tools
    // within its flutes the end mill with a preset comes first; deeper it still fits, but last
    expect(before(await ranked('0.5'), mill.id, drill6)).toBe(true)
    expect(before(await ranked('7'), drill6, mill.id)).toBe(true)
  })
})

// DF1373: what a later tile's machining view misses of tile 1's, by name; the export's refusal with
// such a view: tile-gaps-export.test.ts. Doc: docs/modes/tiling.md#model
import { describe, expect, it } from 'vitest'
import { machiningDTO } from './passes/roughing'
import type { PlanDTO } from './plan.dto'
import { rect, skinSheet } from './skin.fixture'
import { tileGaps } from './tile-gaps'
import { addMachine, addVBit } from './tiling-oracle.testing'

const without = (view: PlanDTO, of: RegExp): PlanDTO => ({
  ...view,
  setups: view.setups.map((s) => ({
    ...s,
    operations: s.operations.filter((o) => o.tileOf === undefined || !of.test(o.tileOf)),
  })),
})

describe('a pass missing in a later tile (DF1373)', () => {
  it('none with the copies; without them the pass or the operation, by name', async () => {
    const s = await skinSheet()
    await addVBit(s)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...rect([100, 60], 160, 40), cornerRadius: '6 mm' },
      depth: '1 mm',
    })
    await s.planIt({ machineLibraryItemId: await addMachine(s, { x: '120', y: '300' }) })
    const setup = s.plan(s.planId).setups[0]!
    const { planId } = s
    const tiling = { overlap: '50 mm' }
    await s.run('plan.setup.update', { planId, setupId: setup.id, tiling })
    const planOperationId = setup.operations[0]!.id
    await s.run('plan.operation.update', { planId, planOperationId, passes: [{ type: 'rough' }] })
    const view = machiningDTO(s.plan(planId))
    const gaps = (v: PlanDTO) => v.setups.map((x) => tileGaps(v, x.id).map((g) => g.label))
    expect(gaps(view)).toEqual([[], [], []])
    const rough = ['Pocket 1 · Roughing']
    expect(gaps(without(view, /_rough$/))).toEqual([[], rough, rough])
    const all = [...rough, 'Pocket 1']
    expect(gaps(without(view, /^/))).toEqual([[], all, all])
  })
})

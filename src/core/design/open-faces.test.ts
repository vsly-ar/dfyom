// Spec: docs/plans/proposal-stock-and-part.md#plans-roughing-tool-at-the-frame-df941
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { loadPlan, planGeometryInput } from '../plan/plan'
import { planSetup } from '../plan/plan.fixture'
import { pocketSides } from './open-faces'

const region2d = nodeRegion2d()

describe('pocketSides', () => {
  it('for one pocket gives what it gives for all, and judges no other (DF1505)', async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '40'], at: ['20', '10'] },
    })
    // at the left edge, inside, and at the lower edge of the frame
    for (const center of [
      ['5', '20'],
      ['30', '20'],
      ['45', '5'],
    ])
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'rectangle', center, length: '14', width: '12', cornerRadius: '3' },
        depth: '3',
      })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const { part, stock } = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const input = expectOk(planGeometryInput(s.d.doc, planId, region2d))
    const all = pocketSides(part, stock, input, [], region2d)
    const ids = input.operations.map((o) => o.id)
    // (one inside the frame is judged too: its sides open nowhere it cuts)
    expect([...all.keys()]).toEqual(ids)
    expect(ids).toHaveLength(3)
    for (const id of ids) {
      const one = pocketSides(part, stock, input, [], region2d, id)
      expect([...one]).toEqual([...all].filter(([k]) => k === id))
    }
  })
})

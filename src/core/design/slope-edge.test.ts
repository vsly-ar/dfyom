/**
 * DF890 (PP3): a new slope's plane falls toward the stock edge nearest the operation's region
 * (`nearestEdge`): the 40_clamp's bevel pocket on the bottom face lies at the back, so its plane
 * falls toward the back (hinged on the front, as the user had to set it by hand); a centred
 * region and a whole-face facing keep the default hinge.
 * Doc: docs/plans/proposal-plane-placement.md#a-new-slopes-plane-falls-toward-its-edge
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { oppositeEdge } from '../geometry/plane'
import { designSetup, type DesignSetup } from './design.fixture'
import { loadPart } from './load'
import { nearestEdge } from './slope-depth'
import { SurfaceTable } from './surfaces'

function edgeOf(s: DesignSetup, opId: string) {
  const loaded = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  const table = SurfaceTable.build(
    loaded.part.operations,
    loaded.stock,
    undefined,
    loaded.part.planes,
  )
  const op = loaded.part.operations.find((o) => o.id === opId)!
  if (op.kind !== 'pocket' && op.kind !== 'facing') throw new Error('not sloping')
  return nearestEdge(op, table, loaded.stock)
}

describe('nearestEdge (DF890 PP3)', () => {
  it("the clamp's bevel pocket on the bottom: the back edge, so the hinge on the front", async () => {
    const s = await designSetup({
      stock: {
        name: 'Alu',
        shape: 'block',
        length: '100',
        width: '40',
        thickness: '10.1',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    })
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.4' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'facing1.floor',
      depth: '1',
      shape: { kind: 'rectangle', center: ['37.5', '1'], length: '70', width: '13' },
    })
    const toward = edgeOf(s, 'pocket1')
    // the bottom face's v runs to the part's front: v = 0 is the back
    expect(toward).toBe('vMin')
    expect(oppositeEdge(toward!)).toBe('vMax')
    // the plane the UI then adds: falls toward the back, hinged where the user put it
    await s.run('design.plane.set', { partId: s.partId, face: '-z', toward, angle: '45°' })
    expect(s.part().planes?.[0]).toMatchObject({ face: '-z', hinge: 'vMax' })
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      depth: '0',
      slope: 'plane1',
    })
    expect(s.op('pocket1')).toHaveProperty('slope', 'plane1')
  })

  it('a region near the right edge on the top: uMax', async () => {
    const s = await designSetup({ thickness: '30' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: '2',
      shape: { kind: 'rectangle', center: ['85', '30'], length: '20', width: '20' },
    })
    expect(edgeOf(s, 'pocket1')).toBe('uMax')
  })

  it('a centred region and a whole-face facing keep the default', async () => {
    const s = await designSetup({ thickness: '30' })
    // 100 × 60 stock: 20 from left and right, 20 from front and back
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: '2',
      shape: { kind: 'rectangle', center: ['50', '30'], length: '60', width: '20' },
    })
    expect(edgeOf(s, 'pocket1')).toBeUndefined()
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
    expect(edgeOf(s, 'facing1')).toBeUndefined()
  })
})

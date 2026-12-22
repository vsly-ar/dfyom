// DF1191: the nearest free place for a new item on a face, a pocket's floor included, and with an
// outline that cannot be placed yet (no 2D geometry). `besideOffset` is tested in duplicate.test.ts.
// Doc: docs/modes/design.md#where-a-new-item-goes-df1191
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { expectOk } from '../../shared/testing/result'
import { loadPart } from './load'
import { freeCentre, placeOn, type AddPlace, type FaceCut } from './beside'
import { designSetup } from './design.fixture'

const face = (...cuts: FaceCut[]): AddPlace => ({ area: { min: [0, 0], max: [100, 60] }, cuts })
const cut = (min: [number, number], max: [number, number], covers = false): FaceCut => ({
  id: 'c',
  kind: covers ? 'facing' : 'pocket',
  covers,
  box: { min, max },
})

describe('freeCentre', () => {
  it('keeps a free place, and one under a cut that covers the face', () => {
    expect(freeCentre(face(), [25, 20], [6, 6], 5)).toEqual([25, 20])
    expect(freeCentre(face(cut([0, 0], [100, 60], true)), [25, 20], [6, 6], 5)).toEqual([25, 20])
  })

  it('goes to the nearest place inside the face, the gap clear of the cut', () => {
    const at = freeCentre(face(cut([22, 17], [28, 23])), [25, 20], [6, 6], 5)!
    // 6 mm holes, 5 mm between them: 11 mm along one axis is the least; the lattice step is 5
    expect(Math.max(Math.abs(at[0] - 25), Math.abs(at[1] - 20))).toBe(15)
    expect(at[0]).toBeGreaterThanOrEqual(3)
    expect(at[1]).toBeGreaterThanOrEqual(3)
  })

  it('a face without room has no place', () => {
    expect(freeCentre(face(cut([20, 10], [80, 50])), [50, 30], [50, 30], 5)).toBeUndefined()
  })
})

describe('placeOn', () => {
  it('a named shape counts with its box, and without 2D geometry with its centre', async () => {
    const s = await designSetup({ services: { region2d: nodeRegion2d() } })
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [{ kind: 'rectangle', center: ['0', '0'], length: '20', width: '10' }],
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['70', '30'] },
      depth: '3',
    })
    const { part, stock } = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    expect(placeOn(part, stock, 'stock.top', [100, 60], nodeRegion2d()).cuts[0]?.box).toMatchObject(
      {
        min: [60, 25],
        max: [80, 35],
      },
    )
    expect(placeOn(part, stock, 'stock.top', [100, 60]).cuts[0]?.box).toEqual({
      min: [70, 30],
      max: [70, 30],
    })
    // the other face is empty
    expect(placeOn(part, stock, 'stock.bottom', [100, 60]).cuts).toEqual([])
  })
})

// The volume and area of a mesh above a depth (DF1377). Doc: docs/modes/import.md#accounting
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { meshSlabs } from './mesh-slabs'
import { boxSoup } from './stl.testing'

/** Top of the 20 × 10 × 6 box at depth 1. */
const AT_1 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -7, 1]

describe('meshSlabs', () => {
  const box = Float32Array.from(boxSoup(20, 10, 6))
  const slabs = (p: Float32Array, depths: number[]) => expectOk(meshSlabs(p, AT_1, depths))

  it('a box: nothing above it, its share within it, all of it below', () => {
    const r = slabs(box, [0.5, 2, 4, 9])
    expect(r.map((x) => Math.round(x.volume * 1e3) / 1e3)).toEqual([0, 200, 600, 1200])
    expect(r[1]!.area).toBeCloseTo(200, 6)
    expect(r[3]!.area).toBeCloseTo(0, 6)
  })

  it('an inside-out mesh reads the same', () => {
    const inside = box.slice()
    for (let t = 0; t < inside.length; t += 9)
      for (let k = 0; k < 3; k++)
        [inside[t + 3 + k], inside[t + 6 + k]] = [inside[t + 6 + k]!, inside[t + 3 + k]!]
    expect(slabs(inside, [2, 9])).toEqual(slabs(box, [2, 9]))
  })

  it('a wedge: the slope’s true volume and area', () => {
    // a right prism over the triangle (0,0) (6,0) (0,6) in x–z, 10 wide in y, top edge at z = 6
    const A = [0, 0, 0]
    const B = [6, 0, 0]
    const C = [0, 0, 6]
    const D = [0, 10, 0]
    const E = [6, 10, 0]
    const F = [0, 10, 6]
    const wedge = Float32Array.from(
      [A, B, C, D, F, E, A, D, E, A, E, B, A, C, F, A, F, D, B, E, F, B, F, C].flat(),
    )
    const [top, all] = slabs(wedge, [4, 7])
    expect(top!.area).toBeCloseTo(3 * 10, 5)
    expect(top!.volume).toBeCloseTo((3 * 3 * 10) / 2, 5)
    expect(all!.volume).toBeCloseTo((6 * 6 * 10) / 2, 5)
  })
})

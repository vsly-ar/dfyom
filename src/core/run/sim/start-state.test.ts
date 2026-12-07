import { describe, expect, it } from 'vitest'
import type { CutMap } from '../../toolpath/simulate'
import { cutMapsStock } from '../../stock/z-dexel'
import { columnsOf } from './start-state'

/** The maps read through the stock model (SM-4) of a 3 × 2 × 10 stock at 1 mm. */
const q = (maps: CutMap[]) =>
  cutMapsStock(maps, { length: 3, width: 2, thickness: 10 }, { cell: 1 })

/** A 3 × 2 cut map of `direction` with heights `h` (face frame rows). */
const map = (direction: CutMap['direction'], h: number[], nu = 3, nv = 2): CutMap => ({
  direction,
  cell: 1,
  nu,
  nv,
  h: Float32Array.from(h),
  by: new Uint16Array(nu * nv),
})

describe('columnsOf (DF227 SM8, run-simulation.md#implementation-sm8)', () => {
  it('the top from the +z map, raw without maps', () => {
    expect(columnsOf(q([]), 3, 2, 10)).toEqual({
      top: new Float32Array(6).fill(10),
      under: new Float32Array(6),
    })
    const s = columnsOf(q([map('+z', [0, -2, 0, 0, -10, 0])]), 3, 2, 10)!
    expect([...s.top]).toEqual([10, 8, 10, 10, 0, 10])
    expect([...s.under]).toEqual([0, 0, 0, 0, 0, 0])
  })

  it("the bottom from the −z map, its rows reversed (the bottom face's frame)", () => {
    // the −z face frame's row 0 is the stock frame's last row
    const s = columnsOf(q([map('-z', [-3, 0, 0, 0, 0, -10])]), 3, 2, 10)!
    expect([...s.under]).toEqual([0, 0, -10, -3, 0, 0])
    expect([...s.top]).toEqual([10, 10, 10, 10, 10, 10])
  })

  it('side maps are left out; another grid is refused', () => {
    expect(columnsOf(q([map('+x', [0, 0, 0, 0, 0, 0])]), 3, 2, 10)!.top[0]).toBe(10)
    expect(columnsOf(q([map('+z', [0, 0, 0, 0], 2, 2)]), 3, 2, 10)).toBeUndefined()
  })
})

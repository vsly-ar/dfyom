import { describe, expect, it } from 'vitest'
import { ZDexel, type ZSide } from '../../stock/z-dexel'
import { columnsOf } from './start-state'

/**
 * The stock model (SM-5) of a `length` × 2 × 10 stock at 1 mm with the sides' surfaces laid by
 * hand (face frame rows, as the cut maps).
 */
function q(maps: readonly { side: ZSide; h: number[] }[], length = 3) {
  const m = new ZDexel({ length, width: 2, thickness: 10 }, 1)
  for (const { side, h } of maps) {
    m.use(side)
    m.grid(side).h.set(h)
  }
  return m
}

describe('columnsOf (DF227 SM8, run-simulation.md#implementation-sm8)', () => {
  it('the top from the +z field, raw without a cut', () => {
    expect(columnsOf(q([]), 3, 2, 10)).toEqual({
      top: new Float32Array(6).fill(10),
      under: new Float32Array(6),
    })
    const s = columnsOf(q([{ side: '+z', h: [0, -2, 0, 0, -10, 0] }]), 3, 2, 10)!
    expect([...s.top]).toEqual([10, 8, 10, 10, 0, 10])
    expect([...s.under]).toEqual([0, 0, 0, 0, 0, 0])
  })

  it("the bottom from the −z field, its rows reversed (the bottom face's frame)", () => {
    // the −z face frame's row 0 is the stock frame's last row
    const s = columnsOf(q([{ side: '-z', h: [-3, 0, 0, 0, 0, -10] }]), 3, 2, 10)!
    expect([...s.under]).toEqual([0, 0, -10, -3, 0, 0])
    expect([...s.top]).toEqual([10, 10, 10, 10, 10, 10])
  })

  it('another grid is refused', () => {
    expect(columnsOf(q([{ side: '+z', h: [0, 0, 0, 0] }], 2), 3, 2, 10)).toBeUndefined()
  })
})

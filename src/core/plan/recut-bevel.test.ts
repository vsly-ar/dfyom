// DF1314: a bevel an earlier run cut, as heights per cell of the material check's field.
// Spec: docs/modes/safe-links.md#material-check-df224 (Recut units)
import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../geometry/model'
import type { HeightClaim } from '../toolpath/material-check'
import { STOCK_CELL } from '../toolpath/stock-heights'
import type { SetupWcs } from '../toolpath/wcs'
import { bevelClaims } from './recut-bevel'

const BEVEL = { width: 2, slope: 1 }
const FRONT = { wcs: { rotation: 0, size: [100, 60] } as SetupWcs, z0: 0 }
const claims = (runs: Vec3[][], frame = FRONT) =>
  bevelClaims([{ cut: { runs }, bevel: BEVEL }], frame)
/** The height over the cell at (x, y). */
const at = (c: HeightClaim, x: number, y: number) => {
  const [i, j] = [Math.floor(x / STOCK_CELL), Math.floor(y / STOCK_CELL)]
  for (let n = 0; n < c.heights.length; n++)
    if (c.cells[2 * n] === i && c.cells[2 * n + 1] === j) return c.heights[n]
  return undefined
}
/** An edge along X at y = 30, its air (left) at higher y. */
const EDGE: Vec3[] = [
  [20, 30, 0],
  [60, 30, 0],
]

describe('the bevel of a run before (DF1314)', () => {
  it('surely gone: the part’s side only, never below the bevel, clear of open ends', () => {
    const { sure } = claims([EDGE])
    // the cell from 0.5 to 1 mm in: the bevel is 1 mm down at its far side
    const inside = at(sure, 40.25, 29.25)!
    expect(inside).toBeGreaterThanOrEqual(-1)
    expect(inside).toBeLessThan(-0.8)
    expect(at(sure, 40.25, 31.25)).toBeUndefined()
    expect(at(sure, 20.1, 29.25)).toBeUndefined()
    expect(at(sure, 19.25, 29.75)).toBeUndefined()
    // where it runs out at the top nothing is claimed
    expect(at(sure, 40.25, 27.75)).toBeUndefined()
  })

  it('perhaps gone: no higher than that anywhere, on both sides and round the ends', () => {
    const { sure, perhaps } = claims([EDGE])
    for (let n = 0; n < sure.heights.length; n++) {
      const [x, y] = [0, 1].map((k) => (sure.cells[2 * n + k]! + 0.5) * STOCK_CELL)
      expect(at(perhaps, x!, y!)).toBeLessThanOrEqual(sure.heights[n]!)
    }
    expect(at(perhaps, 40.25, 31.25)).toBeLessThan(-0.7)
    expect(at(perhaps, 19.25, 29.75)).toBeLessThan(-0.7)
  })

  it('stretches that go on from one another have no end between them', () => {
    const [a, b] = [EDGE[0]!, EDGE[1]!]
    const { sure } = claims([
      [a, [40, 30, 0]],
      [[40, 30, 0], b],
    ])
    expect(at(sure, 40.1, 29.25)).toBeDefined()
  })

  it('in the frame of its setup: turned, and by the height of its edge and zero', () => {
    const low = EDGE.map(([x, y]): Vec3 => [x, y, -5])
    const { sure } = claims([low], {
      wcs: { rotation: 180, size: [100, 60], zero: [0, 0] } as SetupWcs,
      z0: -1,
    })
    // turned by 180° the part’s side lies at higher y
    expect(at(sure, 60.25, 30.75)).toBeCloseTo(at(claims([EDGE]).sure, 40.25, 29.25)! - 4, 6)
    expect(at(sure, 60.25, 28.75)).toBeUndefined()
  })
})

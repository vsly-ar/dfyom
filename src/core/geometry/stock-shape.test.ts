// DF1532: a round bar's solid, surface and volume against the formulas.
// Doc: docs/architecture/library.md#shape-df1532
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart, type PartEvaluation } from './evaluate'
import { DIRECTIONS } from './face'
import { loadManifold } from './manifold'
import type { OperationGeometry } from './model'
import { barDrop, barMesh, seedRawSurface, stockVolume } from './stock-shape'

const BAR = { length: 100, width: 50, thickness: 50, shape: 'roundBar' as const }
const BLOCK = { length: 100, width: 50, thickness: 50 }
const R = 25

/** The area of a circle's segment `h` deep. */
const segment = (h: number) =>
  R * R * Math.acos((R - h) / R) - (R - h) * Math.sqrt(2 * R * h - h * h)
const facing = (id: string, depth: number, direction: '+z' | '-z'): OperationGeometry => ({
  kind: 'facing',
  id,
  depth,
  direction,
})
const evaluate = async (operations: OperationGeometry[], stock = BAR): Promise<PartEvaluation> => {
  const kernel = expectOk(await loadManifold())
  return expectOk(kernel.withSolids((s) => evaluatePart({ stock, operations }, s)))
}

describe('a round bar', () => {
  it('its surface drops from the box by R − √(R² − y²)', () => {
    expect(barDrop(R, 0)).toBe(0)
    expect(barDrop(R, 15)).toBeCloseTo(5, 12)
    expect(barDrop(R, -15)).toBeCloseTo(5, 12)
    expect(barDrop(R, 25)).toBe(R)
    expect(barDrop(R, 40)).toBe(R)
  })

  it('as a part: πR²L, inside the bar by less than the chord tolerance, exact extents', async () => {
    const e = await evaluate([])
    expect(stockVolume(BAR)).toBeCloseTo(Math.PI * R * R * 100, 9)
    expect(e.volume).toBeLessThanOrEqual(stockVolume(BAR))
    expect(e.volume / stockVolume(BAR)).toBeGreaterThan(0.999)
    expect(e.pieces).toBe(1)
    const { positions } = barMesh(BAR, () => 0)
    const at = (axis: number) => positions.filter((_, k) => k % 3 === axis)
    const span = (axis: number) => [Math.min(...at(axis)), Math.max(...at(axis))]
    expect([span(0), span(1), span(2)]).toEqual([
      [0, 100],
      [0, 50],
      [-50, 0],
    ])
  })

  it('a cut of the crown takes the segment; faced to the axis half is left', async () => {
    const raw = (await evaluate([])).volume
    const cut = (await evaluate([facing('facing1', 5, '+z')])).volume
    expect((raw - cut) / (segment(5) * 100)).toBeCloseTo(1, 2)
    expect((await evaluate([facing('facing1', R, '+z')])).volume / raw).toBeCloseTo(0.5, 6)
    const both = (await evaluate([facing('facing1', 5, '+z'), facing('facing2', 5, '-z')])).volume
    expect((raw - both) / (2 * segment(5) * 100)).toBeCloseTo(1, 2)
  })

  it('the surface under a cell: the drop on the long faces, nothing beside the end circles', () => {
    const grid = { nu: 50, nv: 50, cell: 1, ou: 0, ov: 0 }
    for (const d of DIRECTIONS) {
      const h = new Float64Array(2500)
      seedRawSurface(d, BAR, grid, h)
      const at = (i: number, j: number) => h[j * 50 + i]!
      const end = d === '+x' || d === '-x'
      expect(at(25, 0)).toBeCloseTo(end ? 0 : -barDrop(R, 24.5), 9)
      expect(at(25, 25)).toBeCloseTo(end ? 0 : -barDrop(R, 0.5), 9)
      // a corner of the end's square: no bar there
      if (end) expect(at(0, 0)).toBe(-100)
      const block = new Float64Array(2500)
      seedRawSurface(d, BLOCK, grid, block)
      expect(block.every((v) => v === 0)).toBe(true)
    }
  })
})

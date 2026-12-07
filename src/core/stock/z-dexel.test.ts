// Stock model SM-4 (docs/architecture/stock-model.md#the-read-interface-stockquery): the two
// adapters of today's Z-dexels answer the same `StockQuery` for the same cut, and hand out the
// maps' own numbers (no behaviour change for the display and "As cut so far").
import { describe, expect, it } from 'vitest'
import { ColumnMap } from '../run/sim/column-map'
import { columnsOf } from '../run/sim/columns'
import { CutGrid } from '../toolpath/simulate'
import { bullNose, endMill } from '../toolpath/testing/fixtures'
import { toolProfile } from '../toolpath/tool-profile'
import type { Vec3 } from '../geometry/model'
import { faceSetupFrame, type StockQuery } from './query'
import { columnsStock, cutMapsStock, type FaceMap } from './z-dexel'

const STOCK = { length: 30, width: 20, thickness: 10 }
const CELL = 0.5
const T = STOCK.thickness
const W = STOCK.width

/** A slot from above (stock frame) and a pocket from below, each a few straight moves. */
const FROM_ABOVE: readonly (readonly [Vec3, Vec3])[] = [
  [
    [5, 5, T - 2],
    [25, 5, T - 2],
  ],
  [
    [25, 5, T - 2],
    [25, 15, T - 3.5],
  ],
]
const FROM_BELOW: readonly (readonly [Vec3, Vec3])[] = [
  [
    [8, 12, 1.5],
    [20, 12, 1.5],
  ],
]
const flat = toolProfile(endMill(4))
const bull = toolProfile(bullNose(6, 1))

/** The cut as the offline maps hold it: each side's moves in its face frame (`CutGrid`). */
function faceMaps(): FaceMap[] {
  const top = new CutGrid(STOCK.length, STOCK.width, CELL)
  for (const [a, b] of FROM_ABOVE) top.segment(flat, [a[0], a[1], a[2] - T], [b[0], b[1], b[2] - T])
  // the bottom face frame: u = x, v = W − y, w = −z
  const bottom = new CutGrid(STOCK.length, STOCK.width, CELL)
  for (const [a, b] of FROM_BELOW)
    bottom.segment(bull, [a[0], W - a[1], -a[2]], [b[0], W - b[1], -b[2]])
  return [
    { direction: '+z', cell: CELL, nu: top.nu, nv: top.nv, h: top.h },
    { direction: '-z', cell: CELL, nu: bottom.nu, nv: bottom.nv, h: bottom.h },
  ]
}

/** The same cut as Run's column map sweeps it (stock frame). */
function columnMap(): ColumnMap {
  const map = new ColumnMap(STOCK, CELL)
  for (const [a, b] of FROM_ABOVE) map.sweep(a, b, false, flat, 1, 0)
  for (const [a, b] of FROM_BELOW) map.sweep(a, b, true, bull, 2, 0)
  return map
}

const sample = { mode: 'sample' } as const

function expectSameStock(a: StockQuery, b: StockQuery, tol: number): void {
  expect(a.families).toEqual(b.families)
  const { nu, nv } = a.families[0]!
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const p = a.intervals('z', i, j)
      const q = b.intervals('z', i, j)
      expect(q.length, `ray ${i},${j}`).toBe(p.length)
      p.forEach((s, k) => {
        expect(Math.abs(s[0] - q[k]![0]), `ray ${i},${j} enter`).toBeLessThan(tol)
        expect(Math.abs(s[1] - q[k]![1]), `ray ${i},${j} exit`).toBeLessThan(tol)
      })
    }
  expect(Math.abs(a.volume() - b.volume())).toBeLessThan(tol * STOCK.length * STOCK.width)
}

describe('cutMapsStock (the offline cut maps, T2)', () => {
  it('raw without maps: whole rays, raw fields, the box volume', () => {
    const q = cutMapsStock([], STOCK, { cell: CELL })
    expect(q.families).toEqual([{ axis: 'z', cell: CELL, nu: 60, nv: 40 }])
    expect(q.intervals('z', 0, 0)).toEqual([[0, T]])
    expect(q.heightField(faceSetupFrame('+z', STOCK), sample)!.raw).toBe(true)
    expect(q.heightField(faceSetupFrame('-z', STOCK), sample)!.raw).toBe(true)
    expect(q.volume()).toBeCloseTo(30 * 20 * 10, 9)
  })

  it("the ±z face fields are the maps' own arrays; rays read the top and the mirrored bottom", () => {
    const maps = faceMaps()
    const q = cutMapsStock(maps, STOCK)
    expect(q.heightField(faceSetupFrame('+z', STOCK), sample)!.h).toBe(maps[0]!.h)
    expect(q.heightField(faceSetupFrame('-z', STOCK), sample)!.h).toBe(maps[1]!.h)
    // the slot from above at (10, 5): 2 mm deep; the pocket from below at (10, 12): 1.5 mm up
    const at = (x: number, y: number) => q.materialAlong([x, y, 0], [0, 0, 1])!
    expect(at(10.1, 5.1)).toEqual([[0, T - 2]])
    expect(at(10.1, 12.1)).toEqual([[1.5, T]])
    expect(at(2.1, 2.1)).toEqual([[0, T]])
    expect(at(-1, 2)).toEqual([])
    expect(q.materialAlong([10, 5, 0], [0, 0, -1])).toEqual(at(10.1, 5.1))
  })

  it('an emptied ray has no interval; its fields keep the surfaces', () => {
    const h = new Float32Array(60 * 40)
    h[0] = -T
    const q = cutMapsStock([{ direction: '+z', cell: CELL, nu: 60, nv: 40, h }], STOCK)
    expect(q.intervals('z', 0, 0)).toEqual([])
    expect(q.heightField(faceSetupFrame('+z', STOCK), sample)!.h[0]).toBe(-T)
    expect(q.volume()).toBeCloseTo(30 * 20 * 10 - CELL * CELL * T, 9)
  })

  it('only the Z family and the ±z face frames in SM-4', () => {
    const q = cutMapsStock(faceMaps(), STOCK)
    expect(q.materialAlong([1, 1, 1], [1, 0, 0])).toBeUndefined()
    expect(q.intervals('x', 0, 0)).toEqual([])
    expect(q.heightField(faceSetupFrame('+x', STOCK), sample)).toBeUndefined()
    expect(q.heightField(faceSetupFrame('+z', STOCK), { mode: 'upper' })).toBeUndefined()
    expect(q.key).toBeUndefined()
  })
})

describe("columnsStock (Run's column map)", () => {
  it('answers as the offline maps of the same cut (float32 heights)', () => {
    expectSameStock(cutMapsStock(faceMaps(), STOCK), columnsStock(columnMap()), 1e-4)
  })

  it("its fields are columnsOf's inverse: laid from the maps, read back the same", () => {
    const maps = cutMapsStock(faceMaps(), STOCK)
    const start = columnsOf(maps, 60, 40, T)!
    const laid = columnsStock({ stock: STOCK, cell: CELL, nu: 60, nv: 40, ...start })
    expectSameStock(maps, laid, 1e-5)
    for (const side of ['+z', '-z'] as const) {
      const a = maps.heightField(faceSetupFrame(side, STOCK), sample)!
      const b = laid.heightField(faceSetupFrame(side, STOCK), sample)!
      expect(b.raw).toBe(false)
      for (let k = 0; k < a.h.length; k++) expect(Math.abs(a.h[k]! - b.h[k]!)).toBeLessThan(1e-5)
    }
  })

  it('a raw column map: raw fields, whole rays', () => {
    const q = columnsStock(new ColumnMap(STOCK, CELL))
    expect(q.heightField(faceSetupFrame('+z', STOCK), sample)!.raw).toBe(true)
    expect(q.heightField(faceSetupFrame('-z', STOCK), sample)!.raw).toBe(true)
    expect(q.intervals('z', 59, 39)).toEqual([[0, T]])
    expect(q.volume()).toBeCloseTo(30 * 20 * 10, 6)
  })
})

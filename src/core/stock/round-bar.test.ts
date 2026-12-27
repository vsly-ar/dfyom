// DF1532: the simulated stock starts as the round bar, in every family of rays and in Run's columns.
// Doc: docs/architecture/library.md#shape-df1532
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Direction } from '../geometry/face'
import { barDrop, stockVolume } from '../geometry/stock-shape'
import { ColumnMap } from '../run/sim/column-map'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import type { SimulateInput } from '../toolpath/simulate'
import { NO_CLASS_STATS } from '../toolpath/stats'
import { endMill } from '../toolpath/testing/fixtures'
import { stockMetrics } from './plan-metrics'
import { simulateStock } from './simulate-stock'

const BAR = { length: 40, width: 30, thickness: 30, shape: 'roundBar' as const }
const BOX = { length: 40, width: 30, thickness: 30 }
const R = 15
const CELL = 0.25
const segment = (h: number) =>
  R * R * Math.acos((R - h) / R) - (R - h) * Math.sqrt(2 * R * h - h * h)

const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
/** Rows over the whole face at depth z. */
const facing = (z: number, id: string) => {
  const moves: Move[] = [rapid([-5, -5, 2]), line([-5, -5, z])]
  for (let v = -5, k = 0; v <= 45; v += 4, k++) {
    moves.push(line([k % 2 ? -5 : 45, v, z]))
    moves.push(line([k % 2 ? -5 : 45, v + 4, z]))
  }
  const toolpath: Toolpath = {
    planOperationId: id,
    tool: 't',
    spindleSpeed: 0,
    passes: [{ kind: 'rough', moves }],
    stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
  }
  return { tool: endMill(6), toolpath }
}
const plan = (stock: SimulateInput['stock'], ...cuts: [Direction, number][]): SimulateInput => ({
  stock,
  cell: CELL,
  setups: cuts.map(([direction, z], i) => ({
    direction,
    rotation: 0 as const,
    toolpaths: [facing(z, `f${i}`)],
  })),
})
const bar = (families: 'z' | 'xyz', ...cuts: [Direction, number][]) =>
  expectOk(simulateStock(plan(BAR, ...cuts), { families })).model

describe('the simulated round bar', () => {
  it('untouched it holds πR²L in all three families', () => {
    const m = bar('xyz')
    for (const v of [m.z.volume(), m.x!.volume(), m.y!.volume(), m.volume()])
      expect(v / stockVolume(BAR)).toBeCloseTo(1, 2)
  })

  it('a cut of the crown takes the segment of the circle, from every long face', () => {
    for (const d of ['+z', '-z', '+y', '-y'] as const) {
      const m = bar('xyz', [d, -4])
      const left = stockVolume(BAR) - segment(4) * 40
      for (const v of [m.z.volume(), m.x!.volume(), m.y!.volume()])
        expect([d, v / left]).toEqual([d, expect.closeTo(1, 2)])
    }
    // faced to the axis: half
    expect(bar('z', ['+z', -R]).volume() / stockVolume(BAR)).toBeCloseTo(0.5, 2)
    // turned over, both crowns
    const both = stockVolume(BAR) - 2 * segment(4) * 40
    expect(bar('z', ['+z', -4], ['-z', -4]).volume() / both).toBeCloseTo(1, 2)
  })

  it("Run's columns start round, and again after a reset", () => {
    const map = new ColumnMap(BAR, CELL)
    const check = () => {
      for (const y of [0.125, 7.625, 15.125, 29.875]) {
        const k = Math.floor(y / CELL) * map.nu + 20
        const drop = barDrop(R, y - R)
        expect(map.top[k]).toBeCloseTo(30 - drop, 4)
        // from below: how far down the column reaches, as −z
        expect(map.under[k]).toBeCloseTo(-drop, 4)
      }
    }
    check()
    map.top.fill(0)
    map.reset()
    check()
  })

  it('the metrics count what the bar holds, not its box', () => {
    const metrics = (stock: SimulateInput['stock']) => {
      const i = plan(stock, ['+z', -4], ['-z', -4])
      return expectOk(stockMetrics({ simulate: i, stamps: [], measure: ['f0', 'f1'] }))
    }
    expect(metrics(BAR).volume / (stockVolume(BAR) - 2 * segment(4) * 40)).toBeCloseTo(1, 2)
    expect(metrics(BOX).volume / (40 * 30 * 22)).toBeCloseTo(1, 2)
  })
})

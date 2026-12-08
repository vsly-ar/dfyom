// SM-11: the truth metrics (docs/architecture/stock-model.md#optimisation-metrics-sm-11).
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Move, Toolpath, ToolpathTool } from '../toolpath/model'
import { metricsCell, metricsToolpathKey, stockMetrics } from './plan-metrics'

const FLAT6: ToolpathTool = {
  id: 't6',
  type: 'flatEndMill',
  diameter: 6,
  cornerRadius: 0,
  fluteLength: 20,
}

const STATS: Toolpath['stats'] = {
  cutLength: 0,
  rapidLength: 0,
  estimatedSeconds: 0,
  byClass: {
    cutting: { length: 0, seconds: 0 },
    entry: { length: 0, seconds: 0 },
    nonCutting: { length: 0, seconds: 0 },
  },
}

const toolpath = (id: string, moves: Move[]): Toolpath => ({
  planOperationId: id,
  tool: FLAT6.id,
  spindleSpeed: 10000,
  passes: [{ kind: 'rough', moves }],
  stats: STATS,
})

/** A 6 mm slot 2 mm deep along x at y = 15, from x = 5 to 35 (feed 600, plunge 200). */
const slot = (id: string, feed = 600): Toolpath =>
  toolpath(id, [
    { kind: 'rapid', to: [5, 15, 1], role: 'approach' },
    { kind: 'line', to: [5, 15, -2], feed: 200, role: 'plunge' },
    { kind: 'line', to: [35, 15, -2], feed, role: 'cut' },
    { kind: 'rapid', to: [35, 15, 5], role: 'retract' },
  ])

const STOCK = { length: 40, width: 30, thickness: 10 }

describe('truth metrics (SM-11)', () => {
  it('the metric cell: 0.1 mm on small stock, coarser to stay within 1.5 M cells', () => {
    expect(metricsCell(STOCK)).toBe(0.1)
    expect(metricsCell({ length: 300, width: 200, thickness: 50 })).toBe(0.2)
    expect(metricsCell({ length: 1000, width: 600, thickness: 20 })).toBe(0.65)
  })

  it('a slot removes its volume at a constant load; the same slot again is all air', () => {
    const r = expectOk(
      stockMetrics({
        simulate: {
          stock: STOCK,
          cell: 0.1,
          setups: [
            {
              direction: '+z',
              rotation: 0,
              toolpaths: [
                { tool: FLAT6, toolpath: slot('a') },
                { tool: FLAT6, toolpath: slot('b') },
              ],
            },
          ],
        },
        measure: ['a', 'b'],
        stamps: [],
      }),
    )
    expect(r.cell).toBe(0.1)
    const [a, b] = r.operations
    const disc = Math.PI * 9 * 2
    const slotVolume = 30 * 6 * 2 + disc
    expect(a!.planOperationId).toBe('a')
    expect(a!.removed).toBeGreaterThan(slotVolume * 0.98)
    expect(a!.removed).toBeLessThan(slotVolume * 1.02)
    expect(a!.air.air).toBe(0)
    expect(a!.air.feed).toBeCloseTo(33)
    // one cutting move: the rate is its removal over its time, no variation
    expect(a!.load!.mean).toBeGreaterThan((360 / (30 / 600)) * 0.98)
    expect(a!.load!.mean).toBeLessThan((360 / (30 / 600)) * 1.02)
    expect(a!.load!.cv).toBeCloseTo(0)
    // the second slot cuts nothing: every fed mm is air, timed at its feeds (3 at 200, 30 at 600)
    expect(b!.air.air).toBeCloseTo(33)
    expect(b!.air.cuttingAir).toBeCloseTo(33)
    expect(b!.air.seconds).toBeCloseTo((3 / 200 + 30 / 600) * 60)
    expect(b!.removed).toBe(0)
    expect(b!.load).toBeNull()
    // the truth after both
    const left = STOCK.length * STOCK.width * STOCK.thickness - slotVolume
    expect(r.volume).toBeGreaterThan(left - slotVolume * 0.02)
    expect(r.volume).toBeLessThan(left + slotVolume * 0.02)
  })

  it('an already-cut operation is material before, not measured; the load varies with depth', () => {
    const deeper = toolpath('c', [
      { kind: 'rapid', to: [5, 5, 1], role: 'approach' },
      { kind: 'line', to: [5, 5, -1], feed: 200, role: 'plunge' },
      { kind: 'line', to: [20, 5, -1], feed: 600, role: 'cut' },
      { kind: 'line', to: [20, 5, -3], feed: 200, role: 'plunge' },
      { kind: 'line', to: [35, 5, -3], feed: 600, role: 'cut' },
    ])
    const r = expectOk(
      stockMetrics({
        simulate: {
          stock: STOCK,
          cell: 0.1,
          setups: [
            {
              direction: '+z',
              rotation: 0,
              toolpaths: [
                { tool: FLAT6, toolpath: slot('a') },
                { tool: FLAT6, toolpath: slot('b') },
                { tool: FLAT6, toolpath: deeper },
              ],
            },
          ],
        },
        measure: [null, 'b', 'c'],
        stamps: [],
      }),
    )
    expect(r.operations.map((o) => o.planOperationId)).toEqual(['b', 'c'])
    // b after the cut a: all air
    expect(r.operations[0]!.air.air).toBeCloseTo(33)
    // c: 1 mm then 3 mm deep at one feed: rates 1 : 3, equal times, CV = 0.5
    expect(r.operations[1]!.load!.cv).toBeGreaterThan(0.45)
    expect(r.operations[1]!.load!.cv).toBeLessThan(0.55)
  })

  it('the key reads the feeds', () => {
    expect(metricsToolpathKey(FLAT6, slot('a'))).toBe(metricsToolpathKey(FLAT6, slot('a')))
    expect(metricsToolpathKey(FLAT6, slot('a'))).not.toBe(metricsToolpathKey(FLAT6, slot('a', 700)))
  })
})

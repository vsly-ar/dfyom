// DF1360: the figures of a brush (press, reach, force) and the grain drawn for it; its moves are
// tested off the program (plan/brushed-finish.test.ts). Doc: docs/modes/surface-finish.md#press
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import {
  bristleReach,
  brushForce,
  generateBrush,
  pressDefault,
  pressMost,
  stripPresses,
} from './brush'
import { decorRelief } from './decor-relief'
import type { DecorInput } from './decorative'
import { facingRegion } from './keep-out'
import { brush } from './testing/fixtures'

describe('a brush’s figures', () => {
  it('presses a tenth of the bristles, 1 mm at least and a quarter of them at most', () => {
    expect([40, 20, 6, 3].map(pressDefault)).toEqual([4, 2, 1, 0.75])
    expect(pressMost(20)).toBe(5)
    expect(stripPresses(20)).toEqual([1, 2, 3, 5])
    // short bristles: no press twice
    expect(new Set(stripPresses(4)).size).toBe(stripPresses(4).length)
  })

  it('reaches out as the proposal works out: 8.2 mm for 2 mm on 20 mm bristles', () => {
    expect(bristleReach(2, 20)).toBeCloseTo(8.2, 1)
  })

  it('pushes with about 50 to 450 N in 0.15 mm wire, under half of it in 0.1 mm', () => {
    const thick = brushForce({ diameter: 12, length: 20, wireDiameter: 0.15 })
    expect(thick.from).toBeGreaterThan(45)
    expect(thick.from).toBeLessThan(65)
    expect(thick.to).toBeGreaterThan(400)
    expect(thick.to).toBeLessThan(500)
    const thin = brushForce({ diameter: 12, length: 20, wireDiameter: 0.1 })
    expect(thin.to).toBeLessThan(thick.to / 2)
  })
})

describe('the grain drawn for a brush', () => {
  const tool = brush(12)
  const input = {
    planOperationId: 'op',
    tool,
    cutting: { spindleSpeed: 0, feedRate: 2000, plungeRate: 600 },
    heights: { clearanceHeight: 10, retractHeight: 5 },
    operation: {
      id: 'finish1',
      surface: -1,
      area: facingRegion(40, 30, 0),
      brush: { stock: [40, 30] },
    },
    strategy: { pattern: 'brush', depthMax: 2, depthMin: 1, pitch: 6, angle: 0, seed: 0 },
  } as unknown as DecorInput

  it('lies on the face, over the face, along the rows and very shallow', () => {
    // as the drawing's worker gets the moves: a rapid without its role
    const passes = expectOk(generateBrush(input)).passes.map((p) => ({
      ...p,
      moves: p.moves.map((m) => (m.kind === 'rapid' ? { ...m, role: 'traverse' as const } : m)),
    }))
    const r = decorRelief({ passes }, tool)!
    expect(r.surface).toBeCloseTo(-1, 6)
    expect(r.x0).toBeCloseTo(0, 1)
    expect(r.nu * r.cell).toBeCloseTo(40, 0)
    expect(r.nv * r.cell).toBeCloseTo(30, 0)
    expect(r.deepest).toBeLessThan(0.05)
    expect([...r.depth].filter((d) => d > 0).length / r.depth.length).toBeGreaterThan(0.99)
    // it changes far more across the rows than along them
    let along = 0
    let across = 0
    for (let j = 0; j < r.nv - 1; j++)
      for (let i = 0; i < r.nu - 1; i++) {
        const d = r.depth[j * r.nu + i]!
        along += Math.abs(r.depth[j * r.nu + i + 1]! - d)
        across += Math.abs(r.depth[(j + 1) * r.nu + i]! - d)
      }
    expect(across).toBeGreaterThan(10 * along)
  })
})

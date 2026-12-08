// Spec: docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes (AC6): an adaptive
// pass's cutting moves carry the engagement the generator measured (the drawing's overlay), and
// the pass its summary (limit, max, p95 by length); offset clearing and non-cutting moves none.
import { describe, expect, it } from 'vitest'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Move, PocketStrategy, Toolpath } from './model'
import { MoveBuilder, passEngagement } from './path'
import { loadAngle } from './region-adaptive'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { placeLoops } from './testing/region-coverage'

const port = nodeRegion2d()
const T = endMill(6.35, 22)
const D = T.diameter

function input(adaptive: boolean): RegionPocketInput {
  const p = placeLoops([rect(0, 0, 40, 30, 4)])
  const region = port.normalise(p.loops).unwrap()
  const strategy: PocketStrategy = {
    entry: 'helix',
    helixDiameter: 0.8 * D,
    rampAngle: 3,
    finishAllowance: 0.2,
    finishStepdown: 4,
    direction: 'climb',
    ...(adaptive ? { clearing: 'adaptive' as const } : {}),
  }
  return {
    planOperationId: 'op-ac6',
    tool: T,
    cutting: cutting(T, { stepover: 0.12 * D, stepdown: 2, feedRate: 2000, plungeRate: 400 }),
    heights: HEIGHTS,
    stock: { length: p.size.length, width: p.size.width, thickness: 20 },
    operation: { region, onZ: 0, depth: 4 },
    strategy,
    maxFeedRate: RATES,
  }
}

const measured = (ms: readonly Move[]) =>
  ms.flatMap((m) =>
    (m.kind === 'line' || m.kind === 'arc') && m.engagement !== undefined ? [m] : [],
  )

describe('recorded engagement (AC6)', () => {
  it('an adaptive pass: its cut moves carry the measured angle, the pass its summary', () => {
    const tp: Toolpath = generateRegionPocket(input(true), port).unwrap()
    const rough = tp.passes.filter((p) => p.kind === 'rough')
    expect(rough.length).toBe(2)
    const limit = loadAngle(0.12 * D, D / 2)
    for (const p of rough) {
      const e = p.engagement!
      expect(e).toBeDefined()
      // the probe's limit sits near the straight-cut angle of the optimal load
      expect(Math.abs(e.limit - limit)).toBeLessThan(3)
      expect(e.max).toBeGreaterThanOrEqual(e.p95)
      expect(e.p95).toBeLessThanOrEqual(e.limit + 1)
      const ms = measured(p.moves)
      expect(ms.length).toBeGreaterThan(10)
      for (const m of ms) {
        expect(m.role).toBe('cut')
        expect(m.engagement).toBeGreaterThanOrEqual(0)
        expect(m.engagement).toBeLessThanOrEqual(e.max)
      }
      // entries and links record none
      for (const m of p.moves)
        if (m.kind !== 'rapid' && m.kind !== 'drill' && m.role !== 'cut')
          expect(m.engagement).toBeUndefined()
      expect(Math.max(...ms.map((m) => m.engagement!))).toBe(e.max)
    }
  })

  it('offset clearing records none', () => {
    const tp = generateRegionPocket(input(false), port).unwrap()
    for (const p of tp.passes) {
      expect(p.engagement).toBeUndefined()
      expect(measured(p.moves)).toEqual([])
    }
  })

  it('passEngagement weighs by length; the builder rounds to 0.1° and keeps it on arc pieces', () => {
    const b = new MoveBuilder()
    b.pass('rough')
    b.rapid([0, 0, 0], 'approach')
    b.seg(
      { seg: { kind: 'line', from: [0, 0], to: [90, 0] }, z0: 0, z1: 0 },
      1000,
      'cut',
      undefined,
      20.04,
    )
    b.seg(
      { seg: { kind: 'line', from: [90, 0], to: [100, 0] }, z0: 0, z1: 0 },
      1000,
      'cut',
      undefined,
      50,
    )
    b.seg(
      {
        seg: { kind: 'arc', center: [100, 5], radius: 5, start: -Math.PI / 2, sweep: 2 * Math.PI },
        z0: 0,
        z1: 0,
      },
      1000,
      'cut',
      undefined,
      30,
    )
    b.engagementLimit(40)
    const [p] = b.build()
    const arcs = p!.moves.filter((m) => m.kind === 'arc')
    expect(arcs.length).toBe(2)
    for (const a of arcs) expect(a).toMatchObject({ engagement: 30 })
    expect(p!.moves[1]).toMatchObject({ engagement: 20 })
    // 90 mm at 20°, 31.4 mm at 30°, 10 mm at 50°: p95 by length is 50° (the last 7.6 %)
    expect(p!.engagement).toEqual({ limit: 40, max: 50, p95: 50 })
    expect(passEngagement(p!.moves.slice(0, 3), 40)).toEqual({ limit: 40, max: 50, p95: 50 })
    expect(passEngagement(p!.moves.slice(0, 2), 40)).toEqual({ limit: 40, max: 20, p95: 20 })
    expect(passEngagement([], 40)).toBeUndefined()
  })
})

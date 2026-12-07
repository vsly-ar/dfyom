// The engagement oracle (adaptive clearing AC0) on analytic cases: a slot is 180°, a straight cut
// at a_e = 0.25 D is 60°, an inside corner at a constant allowance spikes above its straight
// value; the raster and the polygon model agree within the raster's error bound.
// Doc: docs/research/2026-12-07-adaptive-ac0-baseline.md#the-oracle
import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../../geometry/model'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import type { Move, Toolpath } from '../model'
import { toolpathStats } from '../stats'
import {
  engagementAngle,
  measureEngagement,
  polygonMaterial,
  radialEngagement,
  rasterMaterial,
  summarise,
  type Bounds,
  type EngagementResult,
  type MaterialModel,
} from './engagement'

const port = nodeRegion2d()
const D = 6
const R = D / 2
const Z = -1
const CELL = 0.02

const toolpath = (moves: Move[]): Toolpath => {
  const passes = [{ kind: 'rough' as const, moves }]
  return {
    planOperationId: 'op',
    tool: 't',
    spindleSpeed: 10000,
    passes,
    stats: toolpathStats(passes),
  }
}
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const cut = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
const plunge = (to: Vec3): Move => ({ kind: 'line', to, feed: 300, role: 'plunge' })

const models = (bounds: Bounds): [string, () => MaterialModel][] => [
  ['raster', () => rasterMaterial({ radius: R, bounds, cell: CELL })],
  ['polygon', () => polygonMaterial({ radius: R, bounds, port, inset: CELL / Math.SQRT2 })],
]

/** φ over the samples of `cut` moves whose tool centre satisfies `where`. */
function within(r: EngagementResult, where: (x: number, y: number) => boolean) {
  const { x, y } = r.samples
  return summarise(r, (m, i) => m.role === 'cut' && where(x[i]!, y[i]!))
}

describe('engagement formulas', () => {
  it('maps a_e to φ and back', () => {
    expect(engagementAngle(D, D)).toBeCloseTo(180)
    expect(engagementAngle(D / 2, D)).toBeCloseTo(90)
    expect(engagementAngle(0.25 * D, D)).toBeCloseTo(60)
    expect(engagementAngle(0.1 * D, D)).toBeCloseTo(36.87, 2)
    expect(radialEngagement(60, D)).toBeCloseTo(0.25 * D)
  })
})

describe.each(models({ min: [0, 0], max: [30, 30] }))('a slot (%s)', (_name, make) => {
  it('measures 180° along a straight slot entered from air', () => {
    const r = measureEngagement(
      toolpath([rapid([-5, 15, 5]), plunge([-5, 15, Z]), cut([25, 15, Z])]),
      make(),
    )
    const mid = within(r, (x) => x > 5 && x < 20)
    expect(mid.p50).toBeGreaterThanOrEqual(178)
    expect(mid.max).toBeLessThanOrEqual(182)
    // in air before the stock edge
    expect(within(r, (x) => x < -R - 0.1).max).toBe(0)
    expect(r.rapidsInMaterial).toBe(0)
  })
})

// material only on the tool's −y side, a strip a_e wide: the stock ends at y = c − R + a_e
describe.each([0.25, 0.1, 0.5])('a straight side cut at a_e = %s D', (k) => {
  const c = 15
  const ae = k * D
  const expected = engagementAngle(ae, D)
  it.each(models({ min: [0, 0], max: [30, c - R + ae] }))(
    '%s gives acos(1 − 2 a_e/D)',
    (_n, make) => {
      const r = measureEngagement(
        toolpath([rapid([-5, c, 5]), plunge([-5, c, Z]), cut([25, c, Z])]),
        make(),
      )
      const mid = within(r, (x) => x > 5 && x < 20)
      // raster error ≈ 1.4·cell/R rad + the 1° probe step
      expect(mid.p50).toBeGreaterThan(expected - 1.5)
      expect(mid.max).toBeLessThan(expected + 1.5)
    },
  )
})

/** Zigzag rows clearing the square [lo, hi]² of tool-centre positions at Z, then a ring at `ring`. */
function cornerCase(lo: number, hi: number, ring: number, ringHi: number): Move[] {
  const moves: Move[] = [rapid([lo, lo, 5]), plunge([lo, lo, Z])]
  const pitch = 0.5 * R
  let y = lo
  let fwd = true
  while (y <= hi + 1e-9) {
    moves.push(cut([fwd ? hi : lo, y, Z]))
    fwd = !fwd
    const next = Math.min(hi, y + pitch)
    if (next === y) break
    moves.push(cut([fwd ? lo : hi, next, Z]))
    y = next
  }
  moves.push(cut([ring, ring, Z]))
  // climb ring of the walls pass (counter-clockwise inside a pocket is conventional; direction
  // does not change the angle): around the square [ring, ringHi]²
  moves.push(
    cut([ringHi, ring, Z]),
    cut([ringHi, ringHi, Z]),
    cut([ring, ringHi, Z]),
    cut([ring, ring, Z]),
  )
  return moves
}

describe('an inside corner of a walls ring at a_e = 0.25 D', () => {
  // walls of a 20 mm square at 10..30; tool centre ring at 10 + R; roughing left a_e = 1.5 mm
  const ae = 0.25 * D
  const ring = 10 + R
  const ringHi = 30 - R
  const moves = cornerCase(ring + ae, ringHi - ae, ring, ringHi)
  const bounds: Bounds = { min: [0, 0], max: [40, 40] }
  const run = (make: () => MaterialModel) => measureEngagement(toolpath(moves), make())
  const ringOnly = (r: EngagementResult, where: (x: number, y: number) => boolean) => {
    const first = r.moves.length - 4
    const { x, y } = r.samples
    return summarise(r, (m, i) => r.moves.indexOf(m) >= first && where(x[i]!, y[i]!))
  }
  const results = models(bounds).map(([name, make]) => [name, run(make)] as const)

  it.each(results)('%s: 60° on the straight walls, a spike at the corners', (_n, r) => {
    const straight = ringOnly(
      r,
      (x, y) => Math.abs(y - ring) < 0.01 && x > ring + 5 && x < ringHi - 5,
    )
    expect(straight.p50).toBeGreaterThan(58.5)
    expect(straight.max).toBeLessThan(61.5)
    const corner = ringOnly(r, (x, y) => Math.hypot(x - ringHi, y - ringHi) < 2 * R)
    // the tool wraps the corner: well above the straight 60° (≈ 90°+ for a sharp corner)
    expect(corner.max).toBeGreaterThan(85)
  })

  // The models differ only where the probe circle grazes an older cut's edge (here the tool
  // leaving the corner of the cleared square): there a fraction of a cell decides a few degrees.
  it('raster and polygon agree within 2° at 99 % of the samples, 12° where a cut grazes', () => {
    const [ra, po] = results.map(([, r]) => r)
    expect(ra!.samples.count).toBe(po!.samples.count)
    let worst = 0
    let off = 0
    for (let i = 0; i < ra!.samples.count; i++) {
      const d = Math.abs(ra!.samples.deg[i]! - po!.samples.deg[i]!)
      if (d > 2) off++
      worst = Math.max(worst, d)
    }
    expect(off / ra!.samples.count).toBeLessThan(0.01)
    expect(worst).toBeLessThanOrEqual(12)
  })
})

describe('raster crescent stamping', () => {
  it('leaves the same map as stamping every disc in full', () => {
    const bounds: Bounds = { min: [0, 0], max: [20, 20] }
    const a = rasterMaterial({ radius: R, bounds, cell: 0.05, lag: 0 })
    const path: Vec3[] = []
    for (let k = 0; k <= 200; k++) path.push([4 + 0.06 * k, 5 + 3 * Math.sin(k / 20), Z])
    for (const p of path) a.cut(0, p)
    // a fresh model per disc forces full stamps; compare by probing every cell centre
    const b = rasterMaterial({ radius: R, bounds, cell: 0.05, lag: 0 })
    for (const p of path) {
      b.cut(0, [p[0], p[1], Z])
      b.cut(0, [p[0], p[1], Z + 1]) // a different Z resets the crescent: next stamp is full
    }
    // stamp what the lag still holds: a sample far off above the stock
    a.cut(0, [100, 100, 5])
    b.cut(0, [100, 100, 5])
    for (let j = 0; j < 400; j++)
      for (let i = 0; i < 400; i++) {
        const p: [number, number] = [(i + 0.5) * 0.05, (j + 0.5) * 0.05]
        expect(a.material(p, Z)).toBe(b.material(p, Z))
      }
  })
})

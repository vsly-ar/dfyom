// Holder and shank against the stock (stock model SM-9): the capsule reader against a brute force
// over every cell, the plane rule as the special case of an uncut stock, a pose's clearance read
// through the truth, and the checked sweep (the nut follows its own cut down into a cavity).
// Spec: docs/architecture/stock-model.md#holder-and-shank-vs-stock-sm-9
import { describe, expect, it } from 'vitest'
import type { Move } from '../toolpath/model'
import { CutGrid } from '../toolpath/simulate'
import { toolProfile } from '../toolpath/tool-profile'
import { endMill } from '../toolpath/testing/fixtures'
import { stockEnvelope } from '../plan/workholding/envelope'
import {
  capsuleTop,
  clearance,
  HOLDER_STOCK_MARGIN,
  moveHit,
  pathHit,
  sweepChecked,
  type ClearanceSegment,
} from './clearance'
import { faceSetupFrame } from './query'
import { ZDexel } from './z-dexel'

/** A seeded random in [0, 1). */
function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

const ER11 = { nutDiameter: 19, nutLength: 12, bodyDiameter: 52 }
const tool6 = { diameter: 6, fluteLength: 25 }
/** The ER11 nut and body over a Ø6 at 20 mm stickout. */
const NUT: ClearanceSegment[] = stockEnvelope(tool6, 20, ER11)

const line = (to: [number, number, number]): Move => ({ kind: 'line', to, feed: 500, role: 'cut' })

describe('capsuleTop', () => {
  it('reads exactly the cells whose centre lies within r of the segment (brute force)', () => {
    const r = random(7)
    const grid = new CutGrid(40, 30, 0.5)
    for (let k = 0; k < grid.h.length; k++) grid.h[k] = -r() * 10
    for (let t = 0; t < 200; t++) {
      const a = [r() * 50 - 5, r() * 40 - 5] as const
      const b = t % 5 === 0 ? a : ([r() * 50 - 5, r() * 40 - 5] as const)
      const rad = 0.2 + r() * 8
      let brute = Number.NEGATIVE_INFINITY
      for (let j = 0; j < grid.nv; j++)
        for (let i = 0; i < grid.nu; i++) {
          const x = (i + 0.5) * 0.5
          const y = (j + 0.5) * 0.5
          const dx = b[0] - a[0]
          const dy = b[1] - a[1]
          const L2 = dx * dx + dy * dy
          const s =
            L2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2))
          const d = Math.hypot(x - a[0] - s * dx, y - a[1] - s * dy)
          if (d <= rad) brute = Math.max(brute, grid.h[j * grid.nu + i]!)
        }
      expect(capsuleTop(grid, a[0], a[1], b[0], b[1], rad, -10)).toBe(brute)
    }
  })

  it('skips emptied columns (at the floor, or at the opposite surface)', () => {
    const grid = new CutGrid(10, 10, 1)
    grid.h.fill(-12)
    expect(capsuleTop(grid, 5, 5, 5, 5, 3, -12)).toBe(Number.NEGATIVE_INFINITY)
    const opposite = new Float32Array(grid.h.length).fill(4)
    grid.h.fill(-3)
    expect(capsuleTop({ ...grid, h: grid.h, opposite }, 5, 5, 5, 5, 3, -12)).toBe(-3)
    opposite.fill(3)
    expect(capsuleTop({ ...grid, h: grid.h, opposite }, 5, 5, 5, 5, 3, -12)).toBe(
      Number.NEGATIVE_INFINITY,
    )
  })
})

describe('the envelope checked against the stock (stockEnvelope)', () => {
  it('the nut and body above the stickout; a wider shank above the flutes', () => {
    expect(NUT).toEqual([
      { part: 'nut', radius: 9.5, zFrom: 20, zTo: 32 },
      { part: 'body', radius: 26, zFrom: 32 },
    ])
    expect(stockEnvelope({ diameter: 3, shankDiameter: 6, fluteLength: 12 }, 20, ER11)[0]).toEqual({
      part: 'shank',
      radius: 3,
      zFrom: 12,
      zTo: 20,
    })
    // no holder: only a wider shank, up to the collet
    expect(
      stockEnvelope({ diameter: 3, shankDiameter: 6, fluteLength: 12 }, 20, undefined),
    ).toEqual([{ part: 'shank', radius: 3, zFrom: 12 }])
    expect(stockEnvelope(tool6, 20, undefined)).toEqual([])
  })
})

describe('pathHit: the plane rule is the uncut stock', () => {
  const ctx = (g: CutGrid) => ({ surface: g, face: 0, floor: -40, margin: HOLDER_STOCK_MARGIN })

  it('an uncut stock: clear while the nut stays above the face, hit by the depth past the stickout', () => {
    const g = new CutGrid(100, 100, 0.5)
    expect(pathHit(ctx(g), [50, 50], -20, NUT)).toBeUndefined()
    expect(pathHit(ctx(g), [50, 50], -19.995, NUT)).toBeUndefined()
    const hit = pathHit(ctx(g), [50, 50], -23, NUT)!
    expect(hit).toMatchObject({ part: 'nut', material: 0, partZ: -3, tipZ: -23 })
    expect(hit.depth).toBeCloseTo(3, 9)
  })

  it('a cavity wider than the nut + margin: clear; within the margin of its wall: hit', () => {
    const g = new CutGrid(100, 100, 0.5)
    // a 40 × 40 cavity 15 deep in the middle (x, y 30–70)
    for (let j = 0; j < g.nv; j++)
      for (let i = 0; i < g.nu; i++) {
        const x = (i + 0.5) * 0.5
        const y = (j + 0.5) * 0.5
        if (x > 30 && x < 70 && y > 30 && y < 70) g.h[j * g.nu + i] = -15
      }
    // the nut at Z−5 over the cavity's middle
    expect(pathHit(ctx(g), [50, 50], -25, NUT)).toBeUndefined()
    // 10 mm from the wall: within 9.5 + 1
    const hit = pathHit(ctx(g), [40, 50], -25, NUT)!
    expect(hit).toMatchObject({ part: 'nut', material: 0, partZ: -5 })
    // 11 mm from it: clear
    expect(pathHit(ctx(g), [41.25, 50], -25, NUT)).toBeUndefined()
    // a move along the middle is clear, one reaching to the wall hits
    expect(pathHit(ctx(g), [45, 50, 55, 50], -25, NUT)).toBeUndefined()
    expect(pathHit(ctx(g), [45, 50, 62, 50], -25, NUT)?.part).toBe('nut')
  })

  it('an arc is read along its chords', () => {
    const g = new CutGrid(100, 100, 0.5)
    for (let j = 0; j < g.nv; j++)
      for (let i = 0; i < g.nu; i++) {
        const x = (i + 0.5) * 0.5 - 50
        const y = (j + 0.5) * 0.5 - 50
        if (Math.hypot(x, y) < 25) g.h[j * g.nu + i] = -15
      }
    const arc = (r: number): Move => ({
      kind: 'arc',
      to: [50 - r, 50, -25],
      center: [50, 50],
      cw: false,
      feed: 500,
      role: 'cut',
    })
    // a half circle of radius 10 round the cavity's centre: the nut reaches 20.5 < 25
    expect(moveHit(ctx(g), [60, 50, -25], arc(10), NUT)).toBeUndefined()
    // of radius 16: it reaches 26.5
    expect(moveHit(ctx(g), [66, 50, -25], arc(16), NUT)?.part).toBe('nut')
  })
})

describe('clearance through the truth (the proposal’s StockQuery.clearance)', () => {
  it('reads the face frame’s height field: room under the nut, negative in material', () => {
    const stock = { length: 100, width: 100, thickness: 40 }
    const truth = new ZDexel(stock, 0.5)
    const frame = faceSetupFrame('+z', stock)
    // a Ø40 cavity 15 deep round (50, 50)
    const p = toolProfile(endMill(6))
    const moves: Move[] = []
    for (let r = 2; r <= 17; r += 2.5)
      moves.push(
        { kind: 'arc', to: [50 - r, 50, -15], center: [50, 50], cw: false, feed: 1, role: 'cut' },
        { kind: 'arc', to: [50 + r, 50, -15], center: [50, 50], cw: false, feed: 1, role: 'cut' },
        line([50 + r + 2.5, 50, -15]),
      )
    expect(truth.sweep(frame, p, [52, 50, -15], moves).isOk()).toBe(true)
    // the nut at Z−3 over the middle: 12 mm above the floor; the body (Z9) 9 mm over the walls
    expect(clearance(truth, frame, [50, 50, -23], [NUT[0]!])).toBeCloseTo(12, 5)
    expect(clearance(truth, frame, [50, 50, -23], NUT)).toBeCloseTo(9, 5)
    // near the wall: the wall's top (Z0) is 3 mm above the nut
    expect(clearance(truth, frame, [62, 50, -23], NUT, HOLDER_STOCK_MARGIN)).toBeCloseTo(-3, 5)
    expect(clearance(truth, faceSetupFrame('+x', stock), [0, 0, 0], NUT)).toBeUndefined()
  })
})

describe('sweepChecked: the nut follows the cut down', () => {
  it('a cavity cleared by the same moves is no hit; the wall at the end is', () => {
    const g = new CutGrid(100, 100, 0.5)
    const p = toolProfile(endMill(6))
    const ctx = { face: 0, floor: -40, margin: HOLDER_STOCK_MARGIN }
    // a 40 mm square cleared level by level to Z−25 (stepover 5): the nut dips from Z−22.5 on
    const moves: Move[] = []
    for (let z = -2.5; z >= -25; z -= 2.5) {
      moves.push(line([33, 33, z]))
      for (let y = 33; y <= 67; y += 5) moves.push(line([33, y, z]), line([67, y, z]))
    }
    const all = sweepChecked(g, p, [33, 33, 0], moves, NUT, ctx)
    // the levels below the stickout run along the walls (3 mm from them): hits
    expect(all.hits.length).toBeGreaterThan(0)
    expect(all.hits.every((h) => h.hit.part === 'nut')).toBe(true)
    // the same cavity, then a 10 × 10 plunge zone in the middle: no hit
    const h2 = new CutGrid(100, 100, 0.5)
    const wide: Move[] = []
    for (let z = -2.5; z >= -15; z -= 2.5) {
      wide.push(line([33, 33, z]))
      for (let y = 33; y <= 67; y += 5) wide.push(line([33, y, z]), line([67, y, z]))
    }
    for (let z = -17.5; z >= -25; z -= 2.5)
      wide.push(
        line([47, 47, z]),
        line([53, 47, z]),
        line([53, 53, z]),
        line([47, 53, z]),
        line([47, 47, z]),
      )
    const clear = sweepChecked(h2, p, [33, 33, 0], wide, NUT, ctx)
    expect(clear.hits).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { line, regionArea, regionLoops, type Loop, type Region } from '../geometry/2d/model'
import { bulgeLoop, circle, hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Vec2 } from '../geometry/model'
import {
  cornerCap,
  defaultCornerRadius,
  MIN_CORNER_RADIUS,
  ringCornerRadius,
  roundCorners,
  type RoundLimit,
} from './corner-rounding'
import { triangle } from './testing/region-fixtures'
import { roughCorners } from './pocket'

const port = nodeRegion2d()
const region = (loops: Loop[]): Region => port.normalise(loops).unwrap()
const dist = (r: Region, p: Vec2) => port.distance(regionLoops(r), p)!.distance
const free: RoundLimit = { kind: 'free' }
const arcs = (r: Region) =>
  regionLoops(r).reduce((n, l) => n + l.elements.filter((e) => e.kind === 'arc').length, 0)

describe('cornerCap (proposal-arcs.md § Corner rounding)', () => {
  it('coverage: (2·reach·sin(θ/2) − s) / (1 − sin(θ/2))', () => {
    const c = { kind: 'coverage', step: 1, reach: 1 } as const
    expect(cornerCap(Math.PI / 2, c)).toBeCloseTo((Math.SQRT2 - 1) / (1 - Math.SQRT1_2), 9)
    expect(cornerCap((2 * Math.PI) / 3, c)).toBeCloseTo(5.46, 2) // a hexagon's 120°: 5.5 R
    expect(cornerCap(Math.PI / 3, c)).toBeCloseTo(0, 9) // 60° at s = R: none
    expect(cornerCap(Math.PI / 6, c)).toBeLessThan(0) // 30°: sharp
  })
  it('leftover (AQ3): a·sin(θ/2) / (1 − sin(θ/2)), 2.41 a at 90°', () => {
    expect(cornerCap(Math.PI / 2, { kind: 'leftover', allowance: 0.2 })).toBeCloseTo(0.4828, 4)
    expect(cornerCap(Math.PI / 2, free)).toBe(Infinity)
  })
  it('defaults to half the tool radius; 0 is off', () => {
    expect(defaultCornerRadius(6)).toBe(1.5)
    expect(ringCornerRadius(undefined, 6)).toBe(1.5)
    expect(ringCornerRadius(0, 6)).toBe(0)
  })
})

describe('roundCorners', () => {
  it('rounds every convex corner of a rectangle by the radius, inside its region', () => {
    const r0 = region([rect(0, 0, 40, 20)])
    const { region: r, radius } = roundCorners(port, r0, 2, free).unwrap()
    expect(radius).toBeCloseTo(2, 9)
    expect(arcs(r)).toBe(4)
    // the area lost: 4 corners of r²(1 − π/4)
    expect(regionArea(r0) - regionArea(r)).toBeCloseTo(4 * 4 * (1 - Math.PI / 4), 3)
    // the apex moved in by r(√2 − 1); straight walls unchanged
    expect(dist(r, [0, 0])).toBeCloseTo(2 * (Math.SQRT2 - 1), 3)
    expect(dist(r, [20, 0])).toBeLessThan(1e-6)
    expect(port.difference(r, r0).unwrap().pieces).toEqual([])
  })
  it('an L-shaped ring: only the convex corners; the concave one stays sharp', () => {
    const L = bulgeLoop([
      [0, 0, 0],
      [30, 0, 0],
      [30, 10, 0],
      [10, 10, 0],
      [10, 30, 0],
      [0, 30, 0],
    ])
    const { region: r, radius } = roundCorners(port, region([L]), 1, free).unwrap()
    expect(radius).toBeCloseTo(1, 9)
    expect(arcs(r)).toBe(5)
    expect(dist(r, [10, 10])).toBeLessThan(1e-6)
  })
  it('caps the radius by the coverage of the ring outside it; too sharp keeps the corners', () => {
    const c = { kind: 'coverage', step: 3, reach: 3 } as const
    const sq = roundCorners(port, region([rect(0, 0, 40, 40)]), 10, c).unwrap()
    expect(sq.radius).toBeCloseTo(cornerCap(Math.PI / 2, c), 9)
    const tri = roundCorners(port, region([triangle(30, 20)]), 1, c).unwrap()
    expect(tri.radius).toBe(0)
    expect(arcs(tri.region)).toBe(0)
  })
  it('AQ3: the last ring before finishing moves at most the allowance into a corner', () => {
    const lim = { kind: 'leftover', allowance: 0.2 } as const
    const { region: r, radius } = roundCorners(port, region([rect(0, 0, 40, 20)]), 3, lim).unwrap()
    expect(radius).toBeCloseTo(cornerCap(Math.PI / 2, lim), 9)
    expect(dist(r, [0, 0])).toBeLessThanOrEqual(0.2 + 1e-3)
  })
  it('a short edge between two corners: smaller radii, never a merged corner', () => {
    // a 1 mm wide tongue: two 90° corners 1 mm apart
    const T = bulgeLoop([
      [0, 0, 0],
      [20, 0, 0],
      [20, 10, 0],
      [11, 10, 0],
      [11, 20, 0],
      [10, 20, 0],
      [10, 10, 0],
      [0, 10, 0],
    ])
    const { region: r, radius } = roundCorners(port, region([T]), 2, free).unwrap()
    expect(radius).toBeLessThanOrEqual(0.5)
    expect(r.pieces).toHaveLength(1)
    // the tongue's tip kept: its end is still within its corners' move
    expect(dist(r, [10.5, 20])).toBeLessThan(1e-6)
  })
  it('islands: the hole loops round their concave corners (convex for the region)', () => {
    const r0 = region([rect(0, 0, 60, 40), hole(rect(20, 10, 20, 20))])
    const { region: r, radius } = roundCorners(port, r0, 1, free).unwrap()
    expect(radius).toBeCloseTo(1, 9)
    expect(r.pieces[0]!.holes).toHaveLength(1)
    expect(arcs(r)).toBe(4) // the outer's four; the island's corners are concave for the region
  })
  it('grow: a closing rounds the concave corners (an outside pass, away from the part)', () => {
    const L = bulgeLoop([
      [0, 0, 0],
      [30, 0, 0],
      [30, 10, 0],
      [10, 10, 0],
      [10, 30, 0],
      [0, 30, 0],
    ])
    const r0 = region([L])
    const { region: r, radius } = roundCorners(port, r0, 1, free, true).unwrap()
    expect(radius).toBeCloseTo(1, 9)
    expect(arcs(r)).toBe(1)
    expect(regionArea(r)).toBeGreaterThan(regionArea(r0))
    expect(dist(r, [30, 0])).toBeLessThan(1e-6)
  })
  it('keeps the region below the minimum radius, without corners, or empty', () => {
    const r0 = region([rect(0, 0, 10, 10)])
    expect(roundCorners(port, r0, MIN_CORNER_RADIUS / 2, free).unwrap().radius).toBe(0)
    expect(roundCorners(port, region([circle(0, 0, 5)]), 1, free).unwrap().radius).toBe(0)
    expect(roundCorners(port, { pieces: [] }, 1, free).unwrap().radius).toBe(0)
    const tri = { elements: [line([0, 0], [10, 0]), line([10, 0], [0, 10]), line([0, 10], [0, 0])] }
    expect(roundCorners(port, region([tri]), 0, free).unwrap().radius).toBe(0)
  })
})

describe('roughCorners (v0.1 rectangle pockets)', () => {
  const shape = { kind: 'rectangle', length: 40, width: 20, cornerRadius: 0 } as const
  it('inner rings by the coverage cap, the last by the allowance, the wall never', () => {
    // offsets innermost first, outermost 3.2 (R 3 + allowance 0.2)
    const m = roughCorners(shape, [9.2, 6.2, 3.2], 3.2, 0.2, 1.5, 3)
    expect(m.get(3.2)).toBeCloseTo(cornerCap(Math.PI / 2, { kind: 'leftover', allowance: 0.2 }), 9)
    expect(m.get(6.2)).toBe(1.5)
    expect(m.get(9.2)).toBeCloseTo(0.8, 9) // at most half the ring's width (1.6)
    // no finishing ring: the outermost ring is the wall
    expect(roughCorners(shape, [9, 6, 3], 3, undefined, 1.5, 3).has(3)).toBe(false)
  })
  it('keeps the shape’s own larger fillets; circles have none', () => {
    const round = { ...shape, cornerRadius: 8 }
    const m = roughCorners(round, [6.2, 3.2], 3.2, 0.2, 1.5, 3)
    expect(m.has(3.2)).toBe(false) // its own fillet is 4.8
    expect(m.has(6.2)).toBe(false) // 1.8
    expect(roughCorners({ kind: 'circle', radius: 10 }, [6, 3], 3, 0.2, 1.5, 3).size).toBe(0)
  })
})

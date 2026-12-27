// FP3 (DF1358): rings that morph into the outline: their gaps, that they never cross, their steps
// and their number of moves, over many outlines. FP2's clipping of rings is under them.
// Doc: docs/modes/covering-finish.md#outline-rings
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { arc, line, type Element, type Loop, type Region } from '../geometry/2d/model'
import type { Vec2, Vec3 } from '../geometry/model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { generateCover, strokeEnd, strokeStart, type CoverStroke } from './cover'
import { flattenRegion, insideLoops } from './decor-geometry'
import { facingRegion } from './keep-out'
import type { FacingCover } from './model'
import { outlineRingSet, ringsFollow, seeingCentre } from './outline-rings'
import { segLength, segPoint } from './path'
import { closest, dist, ringSet } from './rings'
import { feedLength } from './stats'
import { cutting, endMill, facingInput } from './testing/fixtures'

const STEPOVER = 2.4

const poly = (...p: Vec2[]): Loop => ({
  elements: p.map((a, i) => line(a, p[(i + 1) % p.length]!)),
})
const circle = (c: Vec2, r: number): Loop => ({
  elements: [arc([c[0] + r, c[1]], [c[0] + r, c[1]], c, true)],
})
/** A rectangle with round corners. */
const rounded = (l: number, w: number, r: number): Loop => {
  const e: Element[] = []
  const at: [Vec2, number][] = [
    [[l - r, r], -90],
    [[l - r, w - r], 0],
    [[r, w - r], 90],
    [[r, r], 180],
  ]
  const p = (c: Vec2, deg: number): Vec2 => [
    c[0] + r * Math.cos((deg * Math.PI) / 180),
    c[1] + r * Math.sin((deg * Math.PI) / 180),
  ]
  at.forEach(([c, a], i) => {
    const [next, b] = at[(i + 1) % 4]!
    e.push(arc(p(c, a), p(c, a + 90), c, true), line(p(c, a + 90), p(next, b)))
  })
  return { elements: e }
}

/** A star-shaped polygon from a seeded sequence. */
const random = (seed: number): Loop => {
  let s = seed
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
  const n = 3 + Math.floor(rnd() * 8)
  return poly(
    ...Array.from({ length: n }, (_, i): Vec2 => {
      const a = ((i + 0.6 * rnd()) / n) * 2 * Math.PI
      const r = 15 + 35 * rnd()
      return [50 + r * Math.cos(a), 50 + r * Math.sin(a)]
    }),
  )
}

const FOLLOWED: [string, Loop][] = [
  ['a rectangle', poly([0, 0], [100, 0], [100, 60], [0, 60])],
  ['a rectangle, clockwise', poly([0, 60], [100, 60], [100, 0], [0, 0])],
  ['a long thin rectangle', poly([0, 0], [200, 0], [200, 12], [0, 12])],
  ['a rectangle narrower than the tool', poly([0, 0], [40, 0], [40, 2], [0, 2])],
  ['a triangle', poly([0, 0], [100, 0], [0, 60])],
  ['an L', poly([0, 0], [100, 0], [100, 25], [45, 25], [45, 60], [0, 60])],
  [
    'a plus',
    poly(
      [30, 0],
      [60, 0],
      [60, 30],
      [90, 30],
      [90, 60],
      [60, 60],
      [60, 90],
      [30, 90],
      [30, 60],
      [0, 60],
      [0, 30],
      [30, 30],
    ),
  ],
  ['a T', poly([35, 0], [65, 0], [65, 50], [100, 50], [100, 80], [0, 80], [0, 50], [35, 50])],
  ['a rounded rectangle', rounded(100, 60, 12)],
  ['a slot', rounded(80, 20, 10)],
  ['a circle', circle([40, 40], 35)],
  ...[3, 11, 29, 47, 83, 101].map((n): [string, Loop] => [`random ${n}`, random(n)]),
]
const HULLED: [string, Loop][] = [
  ['a U', poly([0, 0], [90, 0], [90, 70], [65, 70], [65, 25], [25, 25], [25, 70], [0, 70])],
  [
    'a C',
    {
      elements: [
        arc([80, 40], [40, 80], [40, 40], false),
        line([40, 80], [40, 60]),
        arc([40, 60], [60, 40], [40, 40], true),
        line([60, 40], [80, 40]),
      ].map((e) => e),
    },
  ],
]
const region = (outer: Loop): Region => ({ pieces: [{ outer, holes: [] }] })
const port = nodeRegion2d()
const grown = (r: Region) => port.offset(r, -(STEPOVER / 2 + 0.02)).unwrap()

function rings(r: Region, morph = 1, pitch = STEPOVER, cw = false): CoverStroke[] {
  return outlineRingSet(r, flattenRegion(grown(r)), pitch, morph, cw)
}
/** Points along a stroke, at most `step` mm apart. */
const points = (s: CoverStroke, step = 0.1): Vec2[] =>
  s.segs.flatMap((seg) => {
    const n = Math.max(1, Math.ceil(segLength(seg) / step))
    return Array.from({ length: n }, (_, k) => segPoint(seg, k / n))
  })
/** The rays from the centre, in half degrees from 0.05° on. */
const RAYS = 720
/** The radii at which each ray from `c` meets the closed line through `pts` (one walk round it). */
function radii(pts: readonly Vec2[], c: Vec2): number[][] {
  const out = Array.from({ length: RAYS }, (): number[] => [])
  /** The place of `p` among the rays: ray k is at k. */
  const place = (p: Vec2) => (Math.atan2(p[1] - c[1], p[0] - c[0]) * 360) / Math.PI - 0.1
  for (const [i, a] of pts.entries()) {
    const b = pts[(i + 1) % pts.length]!
    const from = place(a)
    // the short way round, as the segment goes
    const turn = ((((place(b) - from + RAYS / 2) % RAYS) + RAYS) % RAYS) - RAYS / 2
    const [low, high] = turn > 0 ? [from, from + turn] : [from + turn, from]
    for (let k = Math.floor(low) + 1; k <= high; k++) {
      const at = ((k + 0.1) * Math.PI) / 360
      const u: Vec2 = [Math.cos(at), Math.sin(at)]
      const off = (p: Vec2) => u[0] * (p[1] - c[1]) - u[1] * (p[0] - c[0])
      const along = (p: Vec2) => u[0] * (p[0] - c[0]) + u[1] * (p[1] - c[1])
      const [s, t] = [off(a), off(b)]
      const share = s === t ? 0 : s / (s - t)
      out[((k % RAYS) + RAYS) % RAYS]!.push(along(a) + (along(b) - along(a)) * share)
    }
  }
  return out
}

describe.each(FOLLOWED)('outline rings of %s', (_, outer) => {
  const r = region(outer)
  const flat = flattenRegion(r)[0]!
  const ccw = flat.reduce((s, a, i) => {
    const b = flat[(i + 1) % flat.length]!
    return s + a[0] * b[1] - a[1] * b[0]
  }, 0)
  const centre = seeingCentre(ccw > 0 ? flat : [...flat].reverse(), 0.5)!

  it.each([0.5, 1, 3, 4])('morph %d: gaps of one stepover at most, never crossing', (morph) => {
    const set = rings(r, morph).map((s) => radii(points(s), centre))
    const edge = radii(flat, centre)
    let widest = 0
    for (let ray = 0; ray < RAYS; ray++) {
      const at = set.map((ring) => ring[ray]!)
      // every ray meets every ring once
      expect(at.every((x) => x.length === 1)).toBe(true)
      const radius = at.map((x) => x[0]!)
      expect(radius[0]!).toBeLessThanOrEqual(STEPOVER / 2 + 1e-6)
      const gaps = radius.slice(1).map((x, i) => x - radius[i]!)
      expect(Math.min(...gaps)).toBeGreaterThan(0)
      widest = Math.max(widest, ...gaps)
      // the last ring is the outline
      expect(Math.abs(radius.at(-1)! - edge[ray]![0]!)).toBeLessThan(0.05)
    }
    expect(widest).toBeLessThanOrEqual(STEPOVER)
  })
})

describe('outline rings', () => {
  /** The farthest a point of the face is from the strokes (mm), over a grid. */
  const uncovered = (r: Region, set: readonly CoverStroke[]): number => {
    const loops = flattenRegion(r)
    const pts = set.flatMap((s) => points(s, 0.3))
    const at = new Map<string, Vec2[]>()
    const key = (p: Vec2, i = 0, j = 0) => `${Math.floor(p[0] / 2) + i},${Math.floor(p[1] / 2) + j}`
    for (const p of pts) at.set(key(p), [...(at.get(key(p)) ?? []), p])
    let far = 0
    for (let x = 0.25; x < 200; x += 0.7)
      for (let y = 0.25; y < 100; y += 0.7) {
        if (!insideLoops(loops, [x, y])) continue
        let d = Infinity
        for (const i of [-1, 0, 1])
          for (const j of [-1, 0, 1])
            for (const p of at.get(key([x, y], i, j)) ?? []) d = Math.min(d, dist([x, y], p))
        far = Math.max(far, d)
      }
    return far
  }

  it.each([...FOLLOWED, ...HULLED])('%s: no point is over half a stepover away', (_, outer) => {
    const r = region(outer)
    // the points along the strokes are 0.3 mm apart
    expect(uncovered(r, rings(r))).toBeLessThanOrEqual(Math.hypot(STEPOVER / 2, 0.15) + 0.01)
  })

  it.each(HULLED)('%s: the rings of the hull inside the face, then the outline', (_, outer) => {
    const r = region(outer)
    expect(ringsFollow(r, STEPOVER)).toBe(false)
    const set = rings(r)
    const loops = flattenRegion(grown(r))
    expect(set.some((s) => s.closed !== true)).toBe(true)
    for (const s of set) for (const p of points(s, 0.5)) expect(insideLoops(loops, p)).toBe(true)
    const edge = flattenRegion(r)[0]!
    for (const p of points(set.at(-1)!, 0.5))
      expect(
        Math.min(...edge.map((a, i) => dist(p, closest(p, a, edge[(i + 1) % edge.length]!)))),
      ).toBeLessThan(0.02)
  })

  it('round at the centre, the outline at the edge; a circle’s are circles', () => {
    const c: Vec2 = [50, 30]
    const spread = (s: CoverStroke) => {
      const d = points(s).map((p) => dist(p, c))
      return Math.max(...d) / Math.min(...d)
    }
    const set = rings(facingRegion(100, 60, 0))
    expect(set).toHaveLength(25)
    expect(spread(set[0]!)).toBeLessThan(1.04)
    expect(spread(set.at(-1)!)).toBeCloseTo(Math.hypot(50, 30) / 30, 2)
    // a higher morph is round for longer
    expect(spread(rings(facingRegion(100, 60, 0), 3)[8]!)).toBeLessThan(spread(set[8]!))
    const round = rings(region(circle([40, 40], 35)))
    for (const s of round)
      for (const seg of s.segs) {
        expect(seg.kind).toBe('arc')
        if (seg.kind === 'arc') expect(dist(seg.center, [40, 40])).toBeLessThan(0.02)
      }
  })

  it('two pieces: each has its own; a hole: the rings stop at it', () => {
    const two = {
      pieces: [
        ...facingRegion(30, 30, 0).pieces,
        { outer: poly([50, 0], [80, 0], [80, 30], [50, 30]), holes: [] },
      ],
    }
    expect(uncovered(two, rings(two))).toBeLessThanOrEqual(1.22)
    const holed: Region = {
      pieces: [{ outer: poly([0, 0], [100, 0], [100, 60], [0, 60]), holes: [circle([30, 30], 8)] }],
    }
    const set = rings(holed)
    for (const s of set)
      for (const p of points(s, 0.5)) expect(dist(p, [30, 30])).toBeGreaterThan(8 - 1.25)
    expect(uncovered(holed, set)).toBeLessThanOrEqual(1.22)
  })
})

describe('the steps from ring to ring, and the moves (FP2, FP3)', () => {
  const area = grown(facingRegion(100, 60, 0))
  const loops = flattenRegion(area)
  const c: Vec2 = [50, 30]
  const sets = (cw: boolean): [string, CoverStroke[]][] => [
    ['rings', ringSet(loops, c, STEPOVER, cw)],
    ['outline rings', outlineRingSet(facingRegion(100, 60, 0), loops, STEPOVER, 1, cw)],
    ['outline rings, morph 3', outlineRingSet(facingRegion(100, 60, 0), loops, STEPOVER, 3, cw)],
  ]
  const angle = (p: Vec2) => (Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI

  it.each([...sets(false), ...sets(true).map(([n, s]) => [`${n}, clockwise`, s] as const)])(
    '%s: every step goes on round, none stands across the rings',
    (name, set) => {
      const whole = set.filter((s) => s.closed === true)
      expect(whole.length).toBeGreaterThan(10)
      const way = name.endsWith('clockwise') ? -1 : 1
      for (const [k, s] of whole.entries()) {
        expect(dist(strokeStart(s), strokeEnd(s))).toBeLessThan(1e-6)
        if (k === 0) continue
        const [a, b] = [strokeEnd(whole[k - 1]!), strokeStart(s)]
        const on = (((way * (angle(b) - angle(a))) % 360) + 360) % 360
        expect(on).toBeGreaterThan(5)
        expect(on).toBeLessThan(120)
        // it runs along the rings more than across them
        const out = dist(b, c) - dist(a, c)
        expect(Math.abs(out) / dist(a, b)).toBeLessThan(0.9)
      }
    },
  )

  it.each([
    ['rings', { pattern: 'rings', area, centre: c }],
    ['outline rings', { pattern: 'outlineRings', area, face: facingRegion(100, 60, 0), morph: 1 }],
    [
      'outline rings, morph 3',
      { pattern: 'outlineRings', area, face: facingRegion(100, 60, 0), morph: 3 },
    ],
  ] satisfies [string, FacingCover][])(
    '%s: goes in on 3° and gives a light controller time for every move',
    (_, cover) => {
      const tool = endMill(6)
      const input = facingInput({ length: 100, width: 60, thickness: 10 }, tool, {
        cutting: cutting(tool, { stepover: STEPOVER, feedRate: 900 }),
        operation: { kind: 'facing', id: 'facing1', depth: 0.4 },
        material: { top: -0.35 },
      })
      const moves = generateCover(input, cover, () => Ok(port))
        .unwrap()
        .passes.flatMap((p) => p.moves)
      let at: Vec3 | undefined
      const fed: number[] = []
      for (const m of moves) {
        if (m.kind === 'drill') throw new Error('no drill move here')
        if (at !== undefined && m.kind !== 'rapid' && m.kind !== 'dwell') {
          const l = feedLength(at, m)
          if (m.role === 'ramp')
            expect((at[2] - m.to[2]) / l).toBeLessThan(1.001 * Math.tan((3 * Math.PI) / 180))
          fed.push(l)
        }
        at = m.to
      }
      // what GRBL's planner holds (15 moves) lasts over half a second at 900 mm/min, everywhere
      const held = fed.slice(14).map((_, i) => fed.slice(i, i + 15).reduce((a, b) => a + b, 0))
      expect(Math.min(...held) / (900 / 60)).toBeGreaterThan(0.5)
      expect(Math.min(...fed)).toBeGreaterThan(0.09)
      expect(moves.length).toBeLessThan(600)
    },
  )
})

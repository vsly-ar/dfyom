// DF1461: booleans of loops whose edges lie 1 nm to 20 µm apart. CavalierContours merges points
// within 1e-5 mm, some of a pair's intersections and not others, and returned whole pieces missing
// or extra without an error. Doc: docs/architecture/shapes.md#booleans-of-loops-that-nearly-touch-df1461
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../../model'
import { arc, line, regionArea, reverseLoop, type Loop, type Region } from '../model'
import { overlapArea } from '../overlap-area'
import { circle, rect } from '../testing/fixtures'
import { nodeRegion2d } from '../testing/node-wasm'

const port = nodeRegion2d()
const region = (outer: Loop): Region => ({ pieces: [{ outer, holes: [] }] })
const polygon = (p: readonly Vec2[]): Loop => ({
  elements: p.map((a, i) => line(a, p[(i + 1) % p.length]!)),
})
const box = (x: number, y: number, X: number, Y: number): Vec2[] => [
  [x, y],
  [X, y],
  [X, Y],
  [x, Y],
]
const C: Vec2[] = [
  [80, 10],
  [30, 10],
  [30, 40],
  [80, 40],
  [80, 50],
  [0, 50],
  [0, 0],
  [80, 0],
]
const T: Vec2[] = [
  [20, 0],
  [40, 0],
  [40, 30],
  [60, 30],
  [60, 50],
  [0, 50],
  [0, 30],
  [20, 30],
]
const L: Vec2[] = [
  [0, 0],
  [60, 0],
  [60, 20],
  [20, 20],
  [20, 50],
  [0, 50],
]

/** A seeded generator (mulberry32). */
function random(seed: number) {
  let s = seed
  const next = (): number => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return <X>(xs: readonly X[]): X => xs[Math.floor(next() * xs.length)]!
}

const holds = (q: readonly Vec2[], x: number, y: number): boolean => {
  let c = false
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const [a, b] = [q[i]!, q[j]!]
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c
  }
  return c
}

/** The area of a boolean of two rectilinear outlines, cell by cell. */
function byCells(a: readonly Vec2[], b: readonly Vec2[], is: (a: boolean, b: boolean) => boolean) {
  const cuts = (k: 0 | 1) => [...new Set([...a, ...b].map((p) => p[k]))].sort((p, q) => p - q)
  const [xs, ys] = [cuts(0), cuts(1)]
  let sum = 0
  for (let i = 0; i + 1 < xs.length; i++)
    for (let j = 0; j + 1 < ys.length; j++) {
      const [x, y] = [(xs[i]! + xs[i + 1]!) / 2, (ys[j]! + ys[j + 1]!) / 2]
      if (is(holds(a, x, y), holds(b, x, y))) sum += (xs[i + 1]! - xs[i]!) * (ys[j + 1]! - ys[j]!)
    }
  return sum
}
const OPS = {
  union: (a: boolean, b: boolean) => a || b,
  difference: (a: boolean, b: boolean) => a && !b,
  intersect: (a: boolean, b: boolean) => a && b,
}
const NAMES = ['union', 'difference', 'intersect'] as const

describe('booleans of outlines that nearly touch (DF1461)', () => {
  it.each([0, 1e-9, 1e-7, 1e-6, 5.7e-6, 1e-5, 2e-5])(
    'a half-plane %d mm off the back of a C',
    (e) => {
      for (const F of [200, 1e4]) {
        const half = region(polygon(box(30 + e, -F, F, F)))
        expect(regionArea(port.difference(region(polygon(C)), half).unwrap())).toBeCloseTo(1500, 1)
        expect(regionArea(port.intersect(region(polygon(C)), half).unwrap())).toBeCloseTo(1000, 1)
      }
    },
  )

  it('rectilinear outlines, turned and shifted by 1 nm to 20 µm: the area of their cells', () => {
    const pick = random(1)
    const wrong: string[] = []
    for (let n = 0; n < 4000; n++) {
      const a = pick([C, L, T, box(0, 0, 60, 50)])
      const [x, y] = [pick([0, 10, 20, 30, 40]), pick([0, 10, 20, 30, 40])]
      const b = pick([C, L, T, box(x, y, x + pick([10, 20, 25]), y + pick([10, 20, 25]))])
      const e = pick([1e-9, 1e-8, 1e-7, 1e-6, 5e-6, 9e-6, 1.1e-5, 2e-5])
      const [dx, dy] = [e * pick([-1, 0, 1]), e * pick([-1, 0, 1])]
      const t = pick([0, 0.3, 1.1, Math.PI / 4])
      const turn = ([u, v]: Vec2): Vec2 => [
        u * Math.cos(t) - v * Math.sin(t),
        u * Math.sin(t) + v * Math.cos(t),
      ]
      const op = pick(NAMES)
      const got = port[op](
        region(polygon(a.map(turn))),
        region(polygon(b.map(([u, v]) => turn([u + dx, v + dy])))),
      )
      const want = byCells(a, b, OPS[op])
      const area = got.isOk() ? regionArea(got.unwrap()) : NaN
      if (!(Math.abs(area - want) < 0.05)) wrong.push(`${n} ${op}: ${area}, not ${want}`)
    }
    expect(wrong).toEqual([])
  })

  it('slots and circles: the areas add up and match the same pair 3 µm clear', () => {
    const slot = (x: number, y: number): Loop => ({
      elements: [
        line([x + 10, y], [x + 30, y]),
        arc([x + 30, y], [x + 30, y + 20], [x + 30, y + 10], true),
        line([x + 30, y + 20], [x + 10, y + 20]),
        arc([x + 10, y + 20], [x + 10, y], [x + 10, y + 10], true),
      ],
    })
    const shapes = [
      slot,
      (x: number, y: number) => circle(x + 10, y + 10, 10),
      (x: number, y: number) => rect(x, y, 40, 20),
    ]
    const pick = random(7)
    const wrong: string[] = []
    for (let n = 0; n < 3000; n++) {
      const [a, make] = [pick(shapes)(0, 0), pick(shapes)]
      const [x, y] = [pick([-40, -20, -10, 0, 10, 20, 30]), pick([-20, -10, 0, 0, 10, 20])]
      const e = pick([0, 1e-9, 1e-7, 1e-6, 5e-6, 1e-5, 2e-5])
      const op = pick(NAMES)
      const at = (dx: number, dy: number) => port[op](region(a), region(make(x + dx, y + dy)))
      const area = regionArea(at(e * pick([-1, 0, 1]), e * pick([-1, 0, 1])).unwrap())
      const clear = regionArea(at(3e-3, 1.3e-3).unwrap())
      if (Math.abs(area - clear) > 0.5) wrong.push(`${n} ${op}: ${area}, not ${clear}`)
    }
    expect(wrong).toEqual([])
  })
})

describe('the overlap measured without the library', () => {
  it('lines and arcs, either direction', () => {
    const square = rect(0, 0, 40, 20)
    expect(overlapArea(square, rect(30, 10, 40, 20))).toBeCloseTo(100, 9)
    expect(overlapArea(square, reverseLoop(circle(40, 20, 10)))).toBeCloseTo(25 * Math.PI, 9)
    // tangent to three sides of the square, and wholly inside it
    expect(overlapArea(square, circle(10, 10, 10))).toBeCloseTo(100 * Math.PI, 9)
    expect(overlapArea(circle(10, 10, 10), circle(10, 10, 4))).toBeCloseTo(16 * Math.PI, 9)
    // two circles through each other's centre
    expect(overlapArea(circle(0, 0, 10), circle(10, 0, 10))).toBeCloseTo(
      100 * ((2 * Math.PI) / 3 - Math.sqrt(3) / 2),
      9,
    )
    expect(overlapArea(square, rect(40, 0, 10, 10))).toBe(0)
  })
})

// `chainSampler` against `chainPointAt` (hardening P5: the tab hold test samples a loop every
// 0.25 mm through it). Doc: docs/architecture/shapes.md#design-commands-p5
import { describe, expect, it } from 'vitest'
import {
  chainLength,
  chainPointAt,
  chainSampler,
  closestOnChains,
  elementClosest,
  onLoop,
  windingNumber,
} from './measure'
import { arcRadius, arcSweep, line, type Element, type Loop } from './model'
import type { Vec2 } from '../model'
import { rect, star } from './testing/fixtures'

const loops: [string, Loop][] = [
  ['rounded rectangle', rect(0, 0, 40, 30, 5)],
  ['sharp rectangle', rect(10, 10, 40, 30)],
  ['filleted star', star(12)[0]!],
]

describe('chainSampler', () => {
  it.each(loops)('finds the points chainPointAt finds (%s), on both turns', (_, loop) => {
    const total = chainLength(loop)
    const at = chainSampler(loop, true)
    // every 0.25 mm over two turns (element ends included), plus negative distances
    for (let s = -total; s <= 2 * total; s += 0.25) {
      const want = chainPointAt(loop, s, true).unwrap()
      const got = at(s).unwrap()
      expect(got.point[0]).toBeCloseTo(want.point[0], 9)
      expect(got.point[1]).toBeCloseTo(want.point[1], 9)
      // at an element end the two may take either neighbour (the same point, another tangent)
      if (got.element === want.element) {
        expect(got.tangent[0]).toBeCloseTo(want.tangent[0], 9)
        expect(got.tangent[1]).toBeCloseTo(want.tangent[1], 9)
      } else expect(Math.abs(got.element - want.element) % (loop.elements.length - 1)).toBe(1)
    }
  })

  it('takes the same element as chainPointAt away from element ends, to the last bits', () => {
    const loop = rect(0, 0, 40, 30, 5)
    const at = chainSampler(loop, true)
    for (let s = 0.1; s < chainLength(loop); s += 0.37) {
      const got = at(s).unwrap()
      const want = chainPointAt(loop, s, true).unwrap()
      expect(got.element).toBe(want.element)
      expect(Math.hypot(got.point[0] - want.point[0], got.point[1] - want.point[1])).toBeLessThan(
        1e-12,
      )
    }
  })

  it('refuses what chainPointAt refuses: empty chains, non-finite and out-of-range distances', () => {
    const path: Loop = { elements: [line([0, 0], [10, 0])] }
    const rule = (r: ReturnType<ReturnType<typeof chainSampler>>) =>
      r.isErr() ? r.unwrapErr().issues[0]?.rule : undefined
    expect(rule(chainSampler({ elements: [] }, true)(1))).toBe('empty')
    expect(rule(chainSampler(path, false)(Number.NaN))).toBe('notFinite')
    expect(rule(chainSampler(path, false)(11))).toBe('outOfRange')
    expect(chainSampler(path, false)(10).unwrap()).toEqual(chainPointAt(path, 10, false).unwrap())
  })
})

/** How far the direction from `p` turns along `e`, in steps too small to be ambiguous. */
function turned(e: Element, p: Vec2): number {
  const steps = 400
  const at = (k: number): Vec2 => {
    const t = k / steps
    if (e.kind === 'line') return [e.a[0] + (e.b[0] - e.a[0]) * t, e.a[1] + (e.b[1] - e.a[1]) * t]
    const from = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]) + arcSweep(e) * t
    const r = arcRadius(e)
    return [e.centre[0] + r * Math.cos(from), e.centre[1] + r * Math.sin(from)]
  }
  let sum = 0
  for (let k = 0; k < steps; k++) {
    const [a, b] = [at(k), at(k + 1)].map((q) => [q[0] - p[0], q[1] - p[1]] as const)
    sum += Math.atan2(a![0] * b![1] - a![1] * b![0], a![0] * b![0] + a![1] * b![1])
  }
  return sum
}

// DF1260: elements whose box is out of reach are skipped
describe('point tests that skip elements by their boxes', () => {
  const arc = (a: Vec2, b: Vec2, centre: Vec2, ccw: boolean): Element => ({
    kind: 'arc',
    a,
    b,
    centre,
    ccw,
  })
  const shapes: [string, Loop][] = [
    ...loops,
    ['full circle', { elements: [arc([5, 0], [5, 0], [0, 0], true)] }],
    ['clockwise circle', { elements: [arc([5, 0], [5, 0], [0, 0], false)] }],
    // an arc of 270°: its chord is far from it
    ['open mouth', { elements: [arc([5, 0], [0, -5], [0, 0], true), line([0, -5], [5, 0])] }],
    ['bite', { elements: [arc([5, 0], [0, -5], [0, 0], false), line([0, -5], [5, 0])] }],
  ]
  it.each(shapes)('answer as without skipping: %s', (_, loop) => {
    const ends = loop.elements.flatMap((e) => [e.a, e.b])
    const xs = ends.map((q) => q[0])
    const ys = ends.map((q) => q[1])
    const [x0, x1] = [Math.min(...xs) - 12, Math.max(...xs) + 12]
    const [y0, y1] = [Math.min(...ys) - 12, Math.max(...ys) + 12]
    const points: Vec2[] = []
    for (let i = 0; i <= 14; i++)
      for (let j = 0; j <= 14; j++)
        points.push([x0 + ((x1 - x0) * i) / 14, y0 + ((y1 - y0) * j) / 14])
    // level with the ends and the extremes of the arcs: on the sides of the boxes
    for (const x of new Set([...xs, -5, 5])) points.push([x, y0], [x, 0.3], [x, y1])
    for (const p of points) {
      const all = loop.elements.map((e) => {
        const q = elementClosest(e, p)
        return Math.hypot(p[0] - q[0], p[1] - q[1])
      })
      const least = Math.min(...all)
      const got = closestOnChains([loop], p)!
      expect(got.distance).toBe(least)
      expect(got.element).toBe(all.indexOf(least))
      expect(onLoop(loop, p)).toBe(least <= 1e-4)
      if (least < 1e-3) continue
      const turns = loop.elements.reduce((sum, e) => sum + turned(e, p), 0) / (2 * Math.PI)
      expect(windingNumber(loop, p) + 0).toBe(Math.round(turns) + 0)
    }
    // on it and just off it
    for (const { point } of [0.1, 0.37, 0.5, 0.93].map((t) =>
      chainPointAt(loop, t * chainLength(loop), true).unwrap(),
    )) {
      expect(onLoop(loop, point)).toBe(true)
      expect(onLoop(loop, [point[0] + 0.01, point[1] + 0.02], 0.03)).toBe(true)
    }
  })
})

// DF234 LZ6: the lines of a laser fill. Doc: docs/modes/laser-passes.md#the-hatch
import { describe, expect, it } from 'vitest'
import { hatch, hatchRows, type Segment } from './hatch'
import type { Vec2 } from './model'

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]
const o = (interval: number, angle = 0, bothWays = true) => ({ interval, angle, bothWays })
const r = (v: number) => Math.round(v * 1e4) / 1e4 || 0
const tidy = (s: readonly Segment[]) => s.map((l) => l.map((p) => p.map(r)))
const length = (s: readonly Segment[]) =>
  s.reduce((n, [a, b]) => n + Math.hypot(b[0] - a[0], b[1] - a[1]), 0)
/** Even-odd, without the code under test. */
const inside = (p: Vec2, rings: readonly (readonly Vec2[])[]) =>
  rings.reduce((n, ring) => {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!
      if (a[1] > p[1] !== b[1] > p[1])
        n += p[0] < a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]) ? 1 : 0
    })
    return n
  }, 0) %
    2 ===
  1

describe('hatch (DF234 LZ6)', () => {
  it('a rectangle: rows centred on it, back and forth', () => {
    expect(tidy(hatch([rect(0, 0, 10, 5)], o(2)))).toEqual([
      [
        [0, 0.5],
        [10, 0.5],
      ],
      [
        [10, 2.5],
        [0, 2.5],
      ],
      [
        [0, 4.5],
        [10, 4.5],
      ],
    ])
  })

  it('one way: every line runs the same way', () => {
    const lines = hatch([rect(0, 0, 10, 5)], o(2, 0, false))
    expect(lines.every(([a, b]) => a[0] < b[0])).toBe(true)
  })

  it('an area that the interval divides has its first and last line on the edge', () => {
    const lines = hatch([rect(0, 0, 10, 4)], o(2))
    expect(tidy(lines).map((l) => l[0]![1])).toEqual([0, 2, 4])
  })

  it('an interval larger than the area: one line through its middle', () => {
    expect(hatchRows([rect(0, 0, 10, 5)], o(50))).toBe(1)
    expect(tidy(hatch([rect(0, 0, 10, 5)], o(50)))).toEqual([
      [
        [0, 2.5],
        [10, 2.5],
      ],
    ])
  })

  it('a hole stays free', () => {
    const rings = [rect(0, 0, 30, 30), rect(10, 10, 20, 20)]
    const lines = hatch(rings, o(1))
    for (const [a, b] of lines)
      for (let t = 0.01; t < 1; t += 0.049)
        expect(inside([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], rings)).toBe(true)
    // the area over the interval, but for the rows on the edges
    expect(Math.abs(length(lines) - 800)).toBeLessThanOrEqual(30)
  })

  it('a narrow neck between two rooms is drawn, and each room in one go', () => {
    // two 10 x 10 rooms, joined by a neck 0.4 mm high
    const dumbbell: Vec2[] = [
      [0, 0],
      [10, 0],
      [10, 4.8],
      [20, 4.8],
      [20, 0],
      [30, 0],
      [30, 10],
      [20, 10],
      [20, 5.2],
      [10, 5.2],
      [10, 10],
      [0, 10],
    ]
    const lines = hatch([dumbbell], o(0.5))
    const through = lines.filter(([a, b]) => Math.abs(a[0] - b[0]) > 29)
    expect(through).toHaveLength(1)
    // 408 mm2 at 0.5 mm, and one row more: both edges have one
    expect(Math.abs(length(lines) / 2 - 204)).toBeLessThanOrEqual(11)
    // the dark ways between the lines: not across the gap for every row
    const across = lines.filter((l, i) => i > 0 && Math.abs(l[0][0] - lines[i - 1]![1][0]) > 5)
    expect(across.length).toBeLessThanOrEqual(3)
  })

  it.each([30, 45, 90, 135, -20, 180])('at %s degrees: the lines run that way', (angle) => {
    const ring = rect(5, 5, 45, 25)
    const lines = hatch([ring], o(1, angle))
    expect(Math.abs(length(lines) - 800)).toBeLessThan(45)
    for (const [a, b] of lines) {
      const at = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
      const off = (((at - angle) % 180) + 180) % 180
      expect(Math.min(off, 180 - off)).toBeLessThan(1e-3)
      for (const p of [a, b]) {
        expect(p[0]).toBeGreaterThan(5 - 1e-4)
        expect(p[0]).toBeLessThan(45 + 1e-4)
        expect(p[1]).toBeGreaterThan(5 - 1e-4)
        expect(p[1]).toBeLessThan(25 + 1e-4)
      }
    }
  })

  it('nothing to draw on: no area, a line as an area', () => {
    expect(hatch([], o(1))).toEqual([])
    expect(
      hatch(
        [
          [
            [0, 0],
            [10, 0],
            [5, 0],
          ],
        ],
        o(1),
      ),
    ).toEqual([])
  })
})

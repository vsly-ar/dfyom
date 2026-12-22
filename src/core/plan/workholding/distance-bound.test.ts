// Spec: hardening DF1212: the bound that skips far moves never exceeds the exact distance, so a
// check that skips by it finds what the exact one finds.
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../../geometry/model'
import { distanceBound, segmentDistance, type Footprint } from './obstacles'

describe('distanceBound', () => {
  it('is at most the exact distance, and near it beside a flat side', () => {
    let seed = 7
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const at = (): Vec2 => [rnd() * 200 - 100, rnd() * 200 - 100]
    const turned = (cx: number, cy: number, a: number): Footprint => ({
      kind: 'polygon',
      points: [
        [-20, -8],
        [20, -8],
        [20, 8],
        [-20, 8],
      ].map(([x, y]): Vec2 => [
        cx + x! * Math.cos(a) - y! * Math.sin(a),
        cy + x! * Math.sin(a) + y! * Math.cos(a),
      ]),
    })
    for (let i = 0; i < 5000; i++) {
      const c = at()
      const f: Footprint =
        i % 2 === 0
          ? { kind: 'circle', center: c, radius: 1 + rnd() * 20 }
          : turned(c[0], c[1], rnd() * 7)
      const a = at()
      const b = i % 5 === 0 ? a : at()
      expect(distanceBound(f)(a, b)).toBeLessThanOrEqual(segmentDistance(f, a, b).distance)
    }
    expect(distanceBound(turned(0, 0, 0))([50, -5], [60, 5])).toBeCloseTo(30, 5)
  })
})

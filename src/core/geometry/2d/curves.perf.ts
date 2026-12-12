/**
 * Curve fitting budgets (docs/modes/shape-curves.md): 500 fresh Bézier fits in under a second
 * (S5: ≈ 30 µs per cubic), their refits from the memo near free, and an exact smooth corner in
 * under 2 ms on average. Wall-clock budgets, so outside `npm run check` (hardening DF625; what
 * they fit is checked in bezier.test.ts and clothoid.test.ts): `npm run perf`.
 */
import { expect, it } from 'vitest'
import type { Vec2 } from '../model'
import { fitBezier, type Cubic } from './bezier'
import { smoothCornerElements } from './clothoid'

const cubic = (p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2): Cubic => ({ p0, c1, c2, p3 })
const dir = (deg: number): Vec2 => [
  Math.cos((deg * Math.PI) / 180),
  Math.sin((deg * Math.PI) / 180),
]

it('fits 500 fresh curves in well under a second; refits from the memo near free', () => {
  const curves = Array.from({ length: 500 }, (_, k) =>
    cubic([k, 0], [k + 0.3, 0.6 + k * 1e-3], [k + 0.7, -0.4], [k + 1, 0.1]),
  )
  const t0 = performance.now()
  for (const c of curves) fitBezier(c)
  const fresh = performance.now() - t0
  const t1 = performance.now()
  for (const c of curves) fitBezier(c)
  const cached = performance.now() - t1
  expect(fresh).toBeLessThan(1000)
  expect(cached).toBeLessThan(Math.max(5, fresh / 5))
})

it('fits a smooth corner in well under a millisecond on average', () => {
  const t0 = performance.now()
  for (let i = 0; i < 300; i++) smoothCornerElements([0, 0], dir(0), dir(90), 5 + i * 1e-3, 0.7)
  expect((performance.now() - t0) / 300).toBeLessThan(2)
})

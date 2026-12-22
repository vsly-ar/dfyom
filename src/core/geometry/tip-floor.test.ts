// The tip floor against a brute-force search over points of the triangles.
// Spec: docs/modes/edge-chamfers.md#the-tip-floor
import { describe, expect, it } from 'vitest'
import { TipFloor, type TipProfile } from './tip-floor'

const V90: TipProfile = { tip: 0, radius: 3, rise: 1 }
const tri = (...p: number[]) => Float32Array.from(p)

/** The floor by looking at points all over each triangle. */
function searched(part: Float32Array, tool: TipProfile, p: readonly [number, number]): number {
  let best = -Infinity
  const n = 240
  for (let k = 0; k < part.length; k += 9)
    for (let i = 0; i <= n; i++)
      for (let j = 0; i + j <= n; j++) {
        const [s, t] = [i / n, j / n]
        const at = (o: number) =>
          part[k + o]! * (1 - s - t) + part[k + 3 + o]! * s + part[k + 6 + o]! * t
        const d = Math.hypot(at(0) - p[0], at(1) - p[1])
        if (d < tool.radius) best = Math.max(best, at(2) - Math.max(0, d - tool.tip) * tool.rise)
      }
  return best
}

describe('the tip floor', () => {
  it('stands on a flat face, off a wall by the cone', () => {
    const flat = tri(-9, -9, 0, 9, -9, 0, 0, 9, 0)
    expect(new TipFloor(flat, V90).at([0, 0])).toBeCloseTo(0, 6)
    // the top of a wall 2 mm away and 5 mm high
    const wall = tri(2, -9, 5, 2, 9, 5, 2, 0, -5)
    expect(new TipFloor(wall, V90).at([0, 0])).toBeCloseTo(3, 6)
    expect(new TipFloor(wall, V90).at([-1.5, 0])).toBe(-Infinity)
  })

  it('is what a search over the triangles finds', () => {
    let seed = 7
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const tools: TipProfile[] = [
      V90,
      { tip: 0.5, radius: 3, rise: 1 },
      { tip: 0.1, radius: 2, rise: Math.sqrt(3) },
      { tip: 1.5, radius: 1.5, rise: 1 },
    ]
    for (let i = 0; i < 120; i++) {
      const part = tri(...Array.from({ length: 18 }, () => next() * 8 - 4))
      const tool = tools[i % tools.length]!
      const [is, was] = [new TipFloor(part, tool).at([0, 0]), searched(part, tool, [0, 0])]
      if (was === -Infinity) continue
      expect(is, `case ${i}`).toBeGreaterThanOrEqual(was - 1e-5)
      // the search misses at most a step of a triangle, steep ones by more
      expect(is, `case ${i}`).toBeLessThan(was + 0.45)
    }
  })
})

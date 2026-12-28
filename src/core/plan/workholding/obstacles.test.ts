// The distance of a point to a workholding footprint (DF1624): the direct way gives what the
// segment distance of the point with itself gives, on every side of a turned rectangle, a circle
// and a triangle. Spec: docs/modes/workholding.md
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../../geometry/model'
import { type Footprint, pointDistance, segmentDistance } from './obstacles'

const turned = (deg: number): Vec2[] => {
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]
  return (
    [
      [-20, -8],
      [20, -8],
      [20, 8],
      [-20, 8],
    ] as const
  ).map(([x, y]): Vec2 => [30 + c * x - s * y, 10 + s * x + c * y])
}
const shapes: Record<string, Footprint> = {
  circle: { kind: 'circle', center: [30, 10], radius: 9 },
  rectangle: { kind: 'polygon', points: turned(0) },
  'turned rectangle': { kind: 'polygon', points: turned(33) },
  triangle: {
    kind: 'polygon',
    points: [
      [10, 0],
      [55, 5],
      [25, 30],
    ],
  },
}

describe('pointDistance', () => {
  it.each(Object.keys(shapes))('%s: the segment distance of the point with itself', (name) => {
    const f = shapes[name]!
    let inside = 0
    for (let x = -10; x <= 70; x += 2.5)
      for (let y = -30; y <= 50; y += 2.5) {
        const d = pointDistance(f, [x, y])
        expect(d).toBeCloseTo(segmentDistance(f, [x, y], [x, y]).distance, 9)
        if (d === 0) inside++
      }
    expect(inside).toBeGreaterThan(20)
  })
})

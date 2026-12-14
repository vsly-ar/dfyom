import { describe, expect, it } from 'vitest'
import { random as seeded } from '../../toolpath/testing/region-fixtures'
import { BoxGrid } from './box-grid'
import type { Bounds2 } from './model'

const meets = (a: Bounds2, b: Bounds2) =>
  a.min[0] <= b.max[0] && a.max[0] >= b.min[0] && a.min[1] <= b.max[1] && a.max[1] >= b.min[1]

describe('BoxGrid', () => {
  it('finds what a search of every box finds, in order: small, wide and touching boxes', () => {
    const random = seeded(7)
    const box = (size: number): Bounds2 => {
      const x = Math.round(random() * 200 - 100)
      const y = Math.round(random() * 200 - 100)
      return {
        min: [x, y],
        max: [x + Math.round(random() * size), y + Math.round(random() * size)],
      }
    }
    const boxes = Array.from({ length: 400 }, (_, i) => box(i % 20 === 0 ? 180 : 12))
    const grid = new BoxGrid<number>(7)
    boxes.forEach((b, i) => grid.add(b, i))
    for (let k = 0; k < 300; k++) {
      const q = box(k % 10 === 0 ? 200 : 15)
      expect(grid.near(q)).toEqual(boxes.flatMap((b, i) => (meets(b, q) ? [i] : [])))
    }
  })
})

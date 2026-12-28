import { describe, expect, it, vi } from 'vitest'
import { random as seeded } from '../../toolpath/testing/region-fixtures'
import { BoxGrid, nearIn } from './box-grid'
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

describe('nearIn (DF1625)', () => {
  const cell = (i: number) => ({
    i,
    box: {
      min: [(i % 20) * 4, Math.floor(i / 20) * 4] as const,
      max: [(i % 20) * 4 + 3, Math.floor(i / 20) * 4 + 3] as const,
    },
  })
  const at: Bounds2 = { min: [9, 9], max: [9, 9] }

  it('a long list asked again comes back as what is near, in its order; a short one whole', () => {
    const list = Array.from({ length: 400 }, (_, i) => cell(i))
    const boxOf = vi.fn((c: (typeof list)[number]) => c.box as Bounds2)
    expect(nearIn(list, boxOf, at)).toBe(list)
    expect(nearIn(list, boxOf, at)).toBe(list)
    expect(nearIn(list, boxOf, at).map((c) => c.i)).toEqual([42])
    const built = boxOf.mock.calls.length
    expect(nearIn(list, boxOf, { min: [3, 3], max: [4, 4] }).map((c) => c.i)).toEqual([
      0, 1, 20, 21,
    ])
    expect(boxOf).toHaveBeenCalledTimes(built)
    const few = list.slice(0, 5)
    for (let k = 0; k < 5; k++) expect(nearIn(few, boxOf, at)).toBe(few)
  })

  it('a list still being filled is looked at anew', () => {
    const list = Array.from({ length: 42 }, (_, i) => cell(i))
    for (let k = 0; k < 4; k++) nearIn(list, (c) => c.box as Bounds2, at)
    expect(nearIn(list, (c) => c.box as Bounds2, at)).toEqual([])
    list.push(cell(42))
    for (let k = 0; k < 3; k++) nearIn(list, (c) => c.box as Bounds2, at)
    expect(nearIn(list, (c) => c.box as Bounds2, at).map((c) => c.i)).toEqual([42])
  })
})

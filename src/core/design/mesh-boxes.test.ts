// The volume of a mesh within boxes (DF1409): exact by formula, without booleans.
// Doc: docs/modes/reference-tools.md#one-region-per-deviation-df1398
import { describe, expect, it } from 'vitest'
import { volumesInBoxes, type AxisBox } from './mesh-boxes'
import { boxSoup } from './stl.testing'

const all = (soup: ArrayLike<number>) => Array.from({ length: soup.length / 9 }, (_, t) => t)
const each = (soup: ArrayLike<number>) => Array.from({ length: soup.length / 3 }, (_, i) => i)
const within = (soup: number[], ...groups: AxisBox[][]) =>
  volumesInBoxes(soup, each(soup), all(soup), groups)
const reversed = (soup: number[]): number[] =>
  all(soup).flatMap((t) => [
    ...soup.slice(9 * t, 9 * t + 3),
    ...soup.slice(9 * t + 6, 9 * t + 9),
    ...soup.slice(9 * t + 3, 9 * t + 6),
  ])
const moved = (soup: number[], by: readonly number[]) => soup.map((x, i) => x + by[i % 3]!)

describe('volumesInBoxes', () => {
  const block = [...boxSoup(20, 10, 5)]

  it('a box of a block, also with shared planes and beyond it', () => {
    expect(within(block, [[[2, 3, 1], [4, 6, 2]]])[0]).toBeCloseTo(6, 9) // prettier-ignore
    expect(within(block, [[[0, 0, 0], [20, 10, 5]]])[0]).toBeCloseTo(1000, 9) // prettier-ignore
    expect(within(block, [[[-5, -5, 4], [1, 50, 9]]])[0]).toBeCloseTo(10, 9) // prettier-ignore
    expect(within(block, [[[20, 0, 0], [30, 10, 5]]])[0]).toBeCloseTo(0, 9) // prettier-ignore
  })

  it('counts no place twice, in one group or in two', () => {
    const a: AxisBox = [[0, 0, 0], [4, 4, 4]] // prettier-ignore
    const b: AxisBox = [[2, 2, 2], [6, 6, 4]] // prettier-ignore
    const [both] = within(block, [a, b, a])
    expect(both).toBeCloseTo(64 + 32 - 8, 9)
    const [first, second] = within(block, [a], [b])
    expect(first).toBeCloseTo(64, 9)
    expect(second).toBeCloseTo(24, 9)
  })

  it('a void in the block does not count', () => {
    const hollow = [...block, ...reversed(moved([...boxSoup(10, 4, 2)], [5, 3, 1]))]
    expect(within(hollow, [[[-1, -1, -1], [21, 11, 6]]])[0]).toBeCloseTo(1000 - 80, 9) // prettier-ignore
    expect(within(hollow, [[[5, 3, 0], [7, 7, 5]]])[0]).toBeCloseTo(40 - 16, 9) // prettier-ignore
  })

  it('a slanted solid: a grid of boxes over it adds up to its volume, slice by slice', () => {
    // the tetrahedron on the axes at 6, 9 and 12
    const [o, x, y, z] = [[0, 0, 0], [6, 0, 0], [0, 9, 0], [0, 0, 12]] // prettier-ignore
    const soup = [o, y, x, o, x, z, o, z, y, x, y, z].flatMap((c) => c!)
    const cells: AxisBox[][] = []
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        for (let k = 0; k < 3; k++)
          cells.push([[[2 * i, 3 * j, 4 * k], [2 * i + 2, 3 * j + 3, 4 * k + 4]]]) // prettier-ignore
    const v = within(soup, ...cells)
    expect(v.reduce((a, b) => a + b)).toBeCloseTo(108, 9)
    // above a third of its height: (2/3)³ of it
    const top = v.filter((_, i) => i % 3 > 0).reduce((a, b) => a + b)
    expect(top).toBeCloseTo((108 * 8) / 27, 9)
  })

  it('dozens of boxes in shared planes: every place goes to the first box that holds it', () => {
    let seed = 11
    const next = (n: number): number => Math.floor(((seed = (seed * 16807) % 2147483647) / 2147483647) * n) // prettier-ignore
    // corners on whole numbers, so the cells between them say what each group holds
    const [nx, ny, nz] = [12, 8, 6]
    const tetra = [[-1, -2, -1], [14, 1, 0], [2, 11, 1], [3, 2, 9]] as const // prettier-ignore
    const [o, x, y, z] = tetra
    const soup = [o, y, x, o, x, z, o, z, y, x, y, z].flatMap((c) => [...c])
    const groups = Array.from({ length: 5 }, () =>
      Array.from({ length: 15 }, (): AxisBox => {
        const lo = [next(nx), next(ny), next(nz)] as const
        return [lo, [lo[0] + 1 + next(5), lo[1] + 1 + next(4), lo[2] + 1 + next(3)]]
      }),
    )
    const want = groups.map(() => 0)
    for (let i = 0; i < nx + 5; i++)
      for (let j = 0; j < ny + 4; j++)
        for (let k = 0; k < nz + 3; k++) {
          const g = groups.findIndex((boxes) =>
            boxes.some(
              ([lo, hi]) =>
                lo[0] <= i && i < hi[0] && lo[1] <= j && j < hi[1] && lo[2] <= k && k < hi[2],
            ),
          )
          if (g >= 0) want[g]! += within(soup, [[[i, j, k], [i + 1, j + 1, k + 1]]])[0]! // prettier-ignore
        }
    const got = within(soup, ...groups)
    expect(want.filter((v) => v > 1).length).toBeGreaterThan(2)
    got.forEach((v, g) => expect(v).toBeCloseTo(want[g]!, 9))
  })
})

// DF1167: the stretches of chamfer edges a run cut, as lengths and as polylines.
// Spec: docs/modes/cut-state.md#which-edges-a-run-cut-df1167
import { describe, expect, it } from 'vitest'
import { cutStretches, overlap, uncovered, wholeStretches, type Along } from './cut-stretches'
import type { Vec3 } from './model'

const LINE: Vec3[] = [
  [0, 0, 0],
  [10, 0, 0],
  [10, 10, 0],
]
const near = (got: readonly (readonly Along[])[], want: Along[][]) => {
  expect(got.map((r) => r.length)).toEqual(want.map((r) => r.length))
  got.flat().forEach(([a, b], i) => {
    const [from, to] = want.flat()[i]!
    // never less than what stands; more by a sample at most
    expect(a).toBeLessThanOrEqual(from + 0.05)
    expect(a).toBeGreaterThan(from - 0.3)
    expect(b).toBeGreaterThanOrEqual(to - 0.05)
    expect(b).toBeLessThan(to + 0.3)
  })
}

describe('the stretches a run cut (DF1167)', () => {
  it('as polylines, round corners; whole only when nothing is left out', () => {
    expect(cutStretches([LINE], [[[5, 12]]])).toEqual({
      runs: [
        [
          [5, 0, 0],
          [10, 0, 0],
          [10, 2, 0],
        ],
      ],
    })
    expect(wholeStretches([LINE])).toEqual({ runs: [LINE], whole: true })
    expect(cutStretches([LINE], [])).toEqual({ runs: [] })
  })

  it('leaves uncovered what no stretch proves', () => {
    near(uncovered([LINE], cutStretches([LINE], [[[5, 12]]])), [
      [
        [0, 5],
        [12, 20],
      ],
    ])
    near(uncovered([LINE], undefined), [[[0, 20]]])
    near(uncovered([LINE], wholeStretches([LINE])), [[]])
    // drawn the other way round and cut elsewhere: the same places
    const other: Vec3[] = [
      [10, 10, 0],
      [10, 3, 0],
      [10, 0, 0],
      [0, 0, 0],
    ]
    near(uncovered([other], wholeStretches([LINE])), [[]])
  })

  it('an edge that moved sideways or in height is not covered', () => {
    const moved = (by: Vec3) => LINE.map(([x, y, z]): Vec3 => [x + by[0], y + by[1], z + by[2]])
    near(uncovered([moved([0, 0, -0.1])], wholeStretches([LINE])), [[[0, 20]]])
    near(uncovered([moved([-0.1, 0.1, 0])], wholeStretches([LINE])), [[[0, 20]]])
  })

  it('a gap shorter than the samples between two stretches still counts', () => {
    const [gap] = uncovered([LINE], cutStretches([LINE], [[[0, 5.05], [5.15, 20]]])) // prettier-ignore
    expect(gap!.reduce((n, [a, b]) => n + b - a, 0)).toBeGreaterThan(0.1)
  })

  it('overlap', () => {
    expect(overlap([[0, 5], [8, 10]], [[4, 9]])).toEqual([[4, 5], [8, 9]]) // prettier-ignore
  })
})

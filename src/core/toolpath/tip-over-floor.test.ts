// DF1683: a tip over level floors, by hand: what counts as near, whose floor it is, what is skipped.
// Spec: docs/modes/edge-chamfers.md#the-warning-point-on-a-finished-floor
import { describe, expect, it } from 'vitest'
import type { Placement } from '../geometry/model'
import type { LabelledPart } from '../geometry/part-edges'
import type { Move, Toolpath, Vec3 } from './model'
import { finishedFloors, tipOverFloor, type TipOverFloor } from './tip-over-floor'

const WCS: Placement = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] }
type Face = readonly [surface: string, corners: readonly [Vec3, Vec3, Vec3, Vec3]]
const flat = (surface: string, x0: number, x1: number, z: number): Face => [
  surface,
  [
    [x0, 0, z],
    [x1, 0, z],
    [x1, 10, z],
    [x0, 10, z],
  ],
]
/** The mesh of four-cornered faces, counter-clockwise from outside. */
function mesh(faces: readonly Face[]): LabelledPart {
  return {
    positions: Float32Array.from(faces.flatMap(([, c]) => c.flat())),
    indices: Uint32Array.from(faces.flatMap((_, i) => [0, 1, 2, 0, 2, 3].map((k) => 4 * i + k))),
    triangleSurface: Uint32Array.from(faces.flatMap((_, i) => [i, i])),
    surfaces: faces.map(([s]) => s),
  }
}
const path = (...points: Vec3[]): Pick<Toolpath, 'passes'> =>
  ({
    passes: [
      {
        moves: points.map((to, i): Move =>
          i === 0
            ? { kind: 'rapid', to, role: 'approach' }
            : { kind: 'line', to, feed: 1, role: 'cut' },
        ),
      },
    ],
  }) as unknown as Pick<Toolpath, 'passes'>
const ask = (
  faces: readonly Face[],
  p: Pick<Toolpath, 'passes'>,
  more: Partial<TipOverFloor> = {},
) =>
  tipOverFloor({
    floors: finishedFloors(mesh(faces), WCS),
    toolpath: p,
    radius: 1,
    own: new Set(['cut']),
    skip: new Set(),
    line: false,
    waste: () => false,
    ...more,
  })
const pocket = flat('pocket.floor', 0, 10, -5)
const over = (z: number) => path([-5, 5, z], [15, 5, z])

describe('tipOverFloor (DF1683)', () => {
  it.each([
    [0, true],
    [0.04, true],
    [0.049, true],
    [0.05, false],
    [-0.04, true],
    [-0.06, false],
  ])('%s mm above the floor: %s', (gap, near) => {
    const hit = ask([pocket], over(-5 + gap))
    expect(hit !== undefined).toBe(near)
    if (hit !== undefined) {
      expect(hit.gap).toBeCloseTo(gap, 6)
      expect(hit.floor).toBe('pocket')
    }
  })
  it('the lowest place of a falling move; none past the floor’s edge or down through it', () => {
    expect(ask([pocket], path([0, 5, 0], [10, 5, -4.98]))?.at[0]).toBeCloseTo(10, 6)
    expect(ask([pocket], path([11, 5, 0], [11, 5, -5]))).toBeUndefined()
  })
  it('along its very border', () => {
    expect(ask([pocket], path([10, 1, -5], [10, 9, -5]))).toBeDefined()
    expect(ask([pocket], path([10.01, 1, -5], [10.01, 9, -5]))).toBeUndefined()
  })
  it('an arc over it, and a rapid', () => {
    const arc = {
      passes: [
        {
          moves: [
            { kind: 'rapid', to: [12, 5, -5], role: 'approach' },
            { kind: 'arc', to: [8, 5, -5], center: [10, 5], cw: false, feed: 1, role: 'cut' },
          ],
        },
      ],
    } as unknown as Pick<Toolpath, 'passes'>
    expect(ask([pocket], arc)).toBeDefined()
    const rapid = {
      passes: [
        {
          moves: [
            { kind: 'rapid', to: [-5, 5, -5], role: 'traverse' },
            { kind: 'rapid', to: [15, 5, -5], role: 'traverse' },
          ],
        },
      ],
    } as unknown as Pick<Toolpath, 'passes'>
    expect(ask([pocket], rapid)).toBeDefined()
  })
  it('not over: its own floor, one to skip, the raw stock, a tab, a face looking down, waste', () => {
    expect(ask([flat('cut.floor', 0, 10, -5)], over(-5))).toBeUndefined()
    expect(ask([pocket], over(-5), { skip: new Set(['pocket']) })).toBeUndefined()
    expect(ask([flat('stock.top', 0, 10, -5)], over(-5))).toBeUndefined()
    expect(ask([flat('profile.tab[0].top', 0, 10, -5)], over(-5))).toBeUndefined()
    const [name, [a, b, c, d]] = pocket
    expect(ask([[name, [d, c, b, a]]], over(-5))).toBeUndefined()
    expect(ask([pocket], over(-5), { waste: () => true })).toBeUndefined()
    expect(ask([pocket], over(-5), { waste: ([x]) => x < 5 })?.at[0]).toBeGreaterThanOrEqual(5)
  })

  // a wall of the cut that ends on the floor along x = 3, and one that goes down from it
  const side = (z0: number, z1: number): Face => [
    'cut.bevel',
    [
      [3, 0, z0],
      [3, 10, z0],
      [2, 10, z1],
      [2, 0, z1],
    ],
  ]
  it('where the drawn cut meets the floor: only further off than the tool’s radius', () => {
    const near = path([2.5, 5, -5], [3.5, 5, -5])
    expect(ask([pocket, side(-5, -4)], near)).toBeUndefined()
    expect(ask([pocket, side(-5, -4)], over(-5))?.at[0]).not.toBeCloseTo(3, 0)
    // it ends higher: not on this floor
    expect(ask([pocket, side(-4.5, -4)], near)).toBeDefined()
  })
  it('a Line: its own is the face it is cut into, not a floor it ends on', () => {
    const near = path([2.5, 5, -5], [3.5, 5, -5])
    expect(ask([pocket, side(-5, -4)], near, { line: true })).toBeDefined()
    expect(ask([pocket, side(-5, -6)], near, { line: true })).toBeUndefined()
  })
  it('says how far the tip runs below the drawn cut', () => {
    expect(ask([pocket, side(-4, -3)], path([2.5, 5, -5], [3.5, 5, -5]))?.below).toBeCloseTo(1, 6)
  })
})

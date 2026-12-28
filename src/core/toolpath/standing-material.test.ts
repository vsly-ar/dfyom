// Standing material (hardening DF1115): the stock after a pass against the designed floor, on an
// 80 × 40 block with one region, the field cut by hand (no generator involved).
// Spec: docs/modes/safe-links.md#standing-material-df1115
import { describe, expect, it } from 'vitest'
import { nearEdge, standingMaterial, type FloorTarget } from './standing-material'
import { StockHeights } from './stock-heights'
import type { Vec2 } from './model'
import { toolProfile } from './tool-profile'
import { endMill, taperedBall } from './testing/fixtures'

const D6 = endMill(6)

/** The block's top at `top(x, y)` (Z0 absent). */
function field(top: (x: number, y: number) => number): StockHeights {
  const f = new StockHeights([80, 40], { minX: -5, minY: -5, maxX: 85, maxY: 45 })
  for (let j = 0; j < f.ny; j++)
    for (let i = 0; i < f.nx; i++) {
      const k = j * f.nx + i
      if (f.top[k] === -Infinity) continue
      f.top[k] = top((f.i0 + i + 0.5) * f.cell, (f.j0 + j + 0.5) * f.cell)
    }
  return f
}

const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]
const inside = (x: number, y: number) => x > 20 && x < 60 && y > 10 && y < 30

/** A clearing of the pocket 20–60 × 10–30, 6 mm deep, in 2 mm steps. */
const target = (more: Partial<FloorTarget> = {}): FloorTarget => ({
  rings: [box(20, 10, 60, 30)],
  plane: [-6, 0, 0],
  lowest: -Infinity,
  leave: 0,
  wall: 0,
  step: 2,
  scallop: 0,
  smear: 0,
  later: false,
  last: true,
  within: () => true,
  ...more,
})

describe('standing material (DF1115)', () => {
  it('a cleared pocket leaves nothing', () => {
    const f = field((x, y) => (inside(x, y) ? -6 : 0))
    expect(standingMaterial(f, D6, target(), true)).toBeUndefined()
  })

  // (the cells at the walls are left out: 95 of the 100 mm²)
  it('a hump over one stepdown is a clearing’s fault: how high, how large and where', () => {
    const f = field((x, y) => (!inside(x, y) ? 0 : x > 40 && x < 45 ? -1 : -6))
    const s = standingMaterial(f, D6, target({ last: false, later: true }), true)!
    expect(s).toMatchObject({ kind: 'clearing', blocks: true, height: 5, area: 95 })
    expect(s.excess).toBeCloseTo(3, 6)
    expect(s.box).toEqual([
      [40, 10.5],
      [45, 29.5],
    ])
    expect(s.at[2]).toBe(-1)
  })

  it('names every large patch, not only the largest (DF1407)', () => {
    const f = (more: boolean) =>
      field((x, y) =>
        !inside(x, y) ? 0 : (x > 40 && x < 45) || (more && x > 52 && x < 55) ? -4.5 : -6,
      )
    const [one, two] = [false, true].map((more) => standingMaterial(f(more), D6, target(), true)!)
    expect(one!.patches).toEqual([one!.box])
    expect(two!.box).toEqual(one!.box)
    expect(two!.patches).toEqual([
      one!.box,
      [
        [52, 10.5],
        [55, 29.5],
      ],
    ])
  })

  it('one stepdown and the stock to leave may stand before a finish', () => {
    const f = field((x, y) => (!inside(x, y) ? 0 : x > 40 ? -3.7 : -5.7))
    const pass = { leave: 0.3, last: false, later: true }
    expect(standingMaterial(f, D6, target(pass), true)).toBeUndefined()
    // the last pass on the floor leaves none
    const left = field((x, y) => (!inside(x, y) ? 0 : x > 40 ? -4.5 : -6))
    expect(standingMaterial(left, D6, target(), true)).toMatchObject({
      kind: 'floor',
      blocks: false,
      height: 1.5,
    })
  })

  it('what the tool’s radius leaves in corners and a neck too narrow for it is no finding', () => {
    // square corners: only the disc's reach is cleared
    const cx = (x: number) => Math.min(Math.max(x, 23), 57)
    const cy = (y: number) => Math.min(Math.max(y, 13), 27)
    const f = field((x, y) => (inside(x, y) && Math.hypot(x - cx(x), y - cy(y)) <= 2.6 ? -6 : 0))
    expect(standingMaterial(f, D6, target({ later: true }), true)).toBeUndefined()
    // a 5 mm slot the 6 mm tool cannot enter, uncut
    const slot = target({ rings: [box(20, 10, 60, 15)] })
    expect(
      standingMaterial(
        field(() => 0),
        D6,
        slot,
        true,
      ),
    ).toBeUndefined()
  })

  it('a slope is read on its plane; a finish may leave its scallop', () => {
    const plane = [-1, -0.5, 0] as const
    const at = (x: number) => -1 - 0.5 * x
    const cut = (over: number) => field((x, y) => (inside(x, y) ? at(x) + 0.125 + over : 0))
    const finish = target({ plane, step: 0, scallop: 0.05, smear: 0.25 })
    expect(standingMaterial(cut(0.05), D6, finish, true)).toBeUndefined()
    expect(standingMaterial(cut(1.5), D6, finish, true)).toMatchObject({ kind: 'floor' })
  })

  it('a pass that cuts nothing is named; it blocks when more than a stepdown stands', () => {
    const uncut = field(() => 0)
    expect(standingMaterial(uncut, D6, target(), false)).toMatchObject({
      kind: 'noCut',
      blocks: true,
      height: 6,
    })
    const thin = field((x, y) => (inside(x, y) ? -5 : 0))
    expect(standingMaterial(thin, D6, target(), false)).toMatchObject({
      kind: 'noCut',
      blocks: false,
      height: 1,
    })
    const done = field((x, y) => (inside(x, y) ? -6 : 0))
    expect(standingMaterial(done, D6, target(), false)).toBeUndefined()
  })

  it('what workholding covers and another tile’s part are left out', () => {
    const uncut = field(() => 0)
    expect(standingMaterial(uncut, D6, target({ blocked: () => true }), true)).toBeUndefined()
    expect(standingMaterial(uncut, D6, target({ within: () => false }), true)).toBeUndefined()
  })
})

describe('a slope finish beside a wall lower than its ball’s radius', () => {
  const B6 = { ...endMill(6), type: 'ballEndMill' as const, cornerRadius: 3 }
  const finish = target({ plane: [-1.5, 0, 0], step: 0, scallop: 0.02, offWalls: true })
  /** The round a ball leaves at the walls x = 20 and x = 60, under a clearing's step of 1.2 mm. */
  const round = (x: number) => {
    const q = Math.min(x - 20, 60 - x)
    return q >= 3 ? 0 : Math.min(1.2, 3 - Math.sqrt(9 - (3 - q) ** 2))
  }

  it('its round at the foot of the wall is a note with its size (DF1636)', () => {
    const f = field((x, y) => (inside(x, y) ? -1.5 + round(x) : 0))
    const foot = standingMaterial(f, B6, finish, true)
    expect(foot).toMatchObject({ kind: 'foot', blocks: false })
    // the cells at the wall itself are not read
    expect(foot!.height).toBeCloseTo(1.02, 2)
    // the ball’s round is over 0.2 mm up to 1.9 mm from the wall
    expect(foot!.width).toBe(2)
    // a pass that may stand over the rim could cut it
    const { offWalls: _, ...over } = finish
    expect(standingMaterial(f, B6, over, true)).toMatchObject({ kind: 'floor' })
  })

  it('so is a tapered ball’s, whose cone rises steeply', () => {
    const taper = taperedBall(6, 1, 5, 30)
    const { surface, radius } = toolProfile(taper)
    // 8 mm deep, cleared in steps of 5 mm; the field holds a cell at its highest
    const left = (x: number) => {
      const q = Math.max(0, Math.min(x - 20, 60 - x) - 0.25)
      return q >= 3 ? 0 : Math.min(5, surface(Math.min(radius, 3 - q)))
    }
    const f = field((x, y) => (inside(x, y) ? -8 + left(x) : 0))
    const deep = { ...finish, plane: [-8, 0, 0] as const }
    expect(standingMaterial(f, taper, deep, true)).toMatchObject({ kind: 'foot', blocks: false })
  })

  it('beside another floor the wall is the step up to it, not what stands over it', () => {
    const f = field((x, y) => (inside(x, y) ? -1.5 + round(x) : 0))
    const around = (z: number) => ({ rings: [box(0, 0, 80, 40)], plane: [z, 0, 0] as const })
    // cut into a floor at 0: its edge is a wall; between two floors as deep a fin stands
    expect(standingMaterial(f, B6, { ...finish, others: [around(0)] }, true)).toMatchObject({
      kind: 'foot',
    })
    expect(standingMaterial(f, B6, { ...finish, others: [around(-1.5)] }, true)).toMatchObject({
      kind: 'floor',
    })
  })

  it('what stands off the wall, or at an edge without one, is', () => {
    const hump = field((x, y) => (!inside(x, y) ? 0 : x > 24 && x < 28 ? -0.5 : -1.5))
    expect(standingMaterial(hump, B6, finish, true)).toMatchObject({ kind: 'floor' })
    const open = field((x, y) => (x < 20 ? -1.5 : inside(x, y) ? -1.5 + round(x) : 0))
    expect(standingMaterial(open, B6, finish, true)).toMatchObject({ kind: 'floor' })
  })
})

describe('near an edge (PF1)', () => {
  it('says the same as the distance to every edge', () => {
    // a long slanted triangle, a small square, a sliver and an edge of no length
    const rings: Vec2[][] = [
      [
        [-20.3, 4.1],
        [61.7, 33.2],
        [12.4, 58.9],
      ],
      [
        [20, 20],
        [23, 20],
        [23, 23],
        [20, 23],
      ],
      [
        [40, 0],
        [40, 0],
        [40.0000000001, 9],
      ],
    ]
    const distance = (x: number, y: number) =>
      Math.min(
        ...rings.flatMap((r) =>
          r.map((a, k) => {
            const b = r[(k + 1) % r.length]!
            const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
            const l2 = dx * dx + dy * dy
            const u =
              l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / l2))
            return Math.hypot(x - a[0] - u * dx, y - a[1] - u * dy)
          }),
        ),
      )
    for (const limit of [0.18, 0.9, 3.4]) {
      const near = nearEdge(rings, limit)
      let hits = 0
      for (let x = -26; x < 68; x += 0.37)
        for (let y = -5; y < 64; y += 0.41) {
          const want = distance(x, y) < limit
          if (want) hits++
          if (near(x, y) !== want) expect.fail(`(${x}, ${y}) within ${limit}: ${!want}`)
        }
      expect(hits).toBeGreaterThan(100)
    }
  })
})

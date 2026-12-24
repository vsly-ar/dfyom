// @module-tag heavy
// The walls around a chamfer where its run is not one level closed loop (hardening DF709): a rim
// across a step, the end of a stock edge at a step, overlapping pockets, a groove on a pocket floor,
// the run-out past a convex corner and the ramp past a rounded one. The oracle walks every move,
// entries and rapids too, past points of the walls written here by hand.
// Spec: docs/modes/hole-slots-and-round-corners.md#edges-that-change-height-grooves-and-open-ends-df709
import { describe, expect, it } from 'vitest'
import {
  cut,
  intoWalls,
  pocket,
  rect,
  segment,
  vbit,
  wall,
  type Run,
  type WallPoints,
} from './chamfer-walls.fixture'

type Build = (run: Run, partId: string) => Promise<unknown>
const r3 = { cornerRadius: '3' }
const sharp = { cornerRadius: '0' }
const EDGE = 'edgeBreak1_edge1'
const breakEdges = (run: Run, partId: string, targets: object[], width = '1') =>
  run('design.edgeBreak.add', { partId, width, targets })
/** The right 40 mm of the top faced 4 mm down: a step at x = 60. */
const step = (run: Run, partId: string) =>
  run('design.facing.add', {
    partId,
    depth: '4',
    region: { band: { edge: 'right', width: '40' } },
  })
/** The two walls across X at ±`x` from the part's middle. */
const across = (x: number) =>
  [50 - x, 50 + x].flatMap((u) => wall(segment([u, 13], [u, 47]), -4, 0))

/** A pocket 4 deep, in its floor a 24 × 20 pocket with corners `radius`: one side broken. */
const rimSide =
  (length: string, radius: string): Build =>
  async (run, p) => {
    await pocket(run, p, rect([50, 30], length, '40', r3), '4')
    await pocket(run, p, rect([50, 30], '24', '20', { cornerRadius: radius }), '4', {
      on: 'pocket1.floor',
    })
    await breakEdges(run, p, [{ edgeOf: 'pocket2', sides: [0] }])
  }
/** A Line in the floor of a pocket 4 deep (walls at y = 40 and x = 80), one side bevelled. */
const groove =
  (start: [string, string], end: [string, string], edgeSide: 'left' | 'right'): Build =>
  async (run, p) => {
    await pocket(run, p, rect([50, 30], '60', '20', r3), '4')
    await run('design.line.add', {
      partId: p,
      on: 'pocket1.floor',
      paths: [{ segment: { start, end } }],
      depth: '3',
    })
    await run('design.chamfer.add', {
      partId: p,
      edgeOf: 'line1',
      width: '0.5',
      angle: '90',
      edgeSide,
    })
  }
const grooveWalls = [
  ...wall(segment([23, 40], [77, 40]), -4, 0),
  ...wall(segment([80, 23], [80, 37]), -4, 0),
]
/** An L-shaped pocket with legs 6 wide, its side `side` broken (2, 3: the inner corner's). */
const ell =
  (side: number): Build =>
  async (run, p) => {
    const box = (center: string[], length: string, width: string) => ({
      kind: 'rectangle',
      center,
      length,
      width,
      ...sharp,
    })
    const { shapeId } = (await run('design.shape.add', {
      partId: p,
      items: [box(['50', '30'], '40', '30'), { op: 'subtract', ...box(['54', '34'], '36', '26') }],
    })) as { shapeId: string }
    await pocket(run, p, { kind: 'named', shapeId, center: ['50', '30'] }, '3')
    await breakEdges(run, p, [{ edgeOf: 'pocket1', sides: [side] }])
  }

/** Tools a wall is in the way of, tools that clear it, the design and its walls. */
const CASES: {
  readonly name: string
  readonly op?: string
  readonly refused: readonly string[]
  readonly fits: readonly string[]
  readonly build: Build
  readonly walls: readonly WallPoints[]
  /** The walls are of the offcut: the cutting edge may enter them. */
  readonly waste?: boolean
  /** Less than this stays sharp (mm). */
  readonly sharpest?: number
}[] = [
  {
    name: "a pocket's rim across a step: both levels are cut",
    refused: ['4', '16'],
    fits: [],
    build: async (run, p) => {
      await step(run, p)
      await pocket(run, p, rect([60, 30], '20', '20', sharp), '8')
      await breakEdges(run, p, [{ edgeOf: 'pocket1' }])
    },
    walls: [],
  },
  {
    name: "a groove's kept side toward a pocket's wall",
    op: 'chamfer1',
    refused: ['4', '16'],
    fits: [],
    // 0.8 mm of floor beside a 20 mm groove: too near all along
    sharpest: 21,
    build: groove(['40', '36'], ['60', '36'], 'left'),
    walls: grooveWalls,
  },
  {
    name: "a groove whose kept side lies within a pocket's wall",
    op: 'chamfer1',
    refused: ['4', '16'],
    fits: [],
    sharpest: Infinity,
    build: groove(['40', '39'], ['60', '39'], 'left'),
    walls: grooveWalls,
  },
  {
    name: "a groove's end before a pocket's wall",
    op: 'chamfer1',
    refused: ['6', '16'],
    fits: ['4'],
    build: groove(['40', '30'], ['78', '30'], 'left'),
    walls: grooveWalls,
  },
  {
    name: 'a run-out past a convex corner to a recess wall',
    refused: ['4', '16'],
    fits: [],
    build: async (run, p) => {
      await pocket(run, p, rect([50, 30], '60', '40', r3), '4')
      await run('design.profile.add', {
        partId: p,
        shape: rect([50, 30], '50', '20', sharp),
        side: 'outside',
        tabs: { count: '0' },
      })
      await breakEdges(run, p, [{ edgeOf: 'profile1', sides: [0] }])
    },
    walls: across(30),
    waste: true,
  },
  {
    name: "a run-out across the pocket's own opposite rim",
    refused: ['16'],
    fits: ['4'],
    build: ell(2),
    walls: [{ z: 0, at: segment([29.999, 15], [29.999, 45]) }],
  },
  {
    name: 'a ramp past a rounded corner beside a recess wall',
    refused: ['8', '16'],
    fits: ['4'],
    build: rimSide('30', '2'),
    walls: across(15),
  },
  {
    name: 'the end at a concave corner before a recess wall',
    refused: ['8'],
    fits: ['4'],
    build: rimSide('30', '0'),
    walls: across(15),
  },
]

describe('the walls at heights, grooves and open ends (DF709)', () => {
  it.each(CASES)(
    '$name',
    async ({ op = EDGE, refused, fits, build, walls, waste, sharpest = 12 }) => {
      for (const d of refused) {
        const no = await cut(op, vbit(d), build)
        // RE7, DF1299: the stretch beside the wall stays sharp, the rest is cut
        expect(no.errors, `Ø${d}`).toEqual([])
        // no edge is left where the groove runs under the wall: the plan leaves it out
        if (no.toolpath === undefined) {
          expect(sharpest).toBe(Infinity)
          continue
        }
        const into = intoWalls(no.toolpath!, no.mill, walls)
        // of an 80 mm rim across the step, a little beside it
        expect(no.sharp, `Ø${d}`).toBeLessThan(sharpest)
        if (!waste) expect(into, `Ø${d}`).toBeLessThanOrEqual(0.02)
      }
      for (const d of fits) {
        const yes = await cut(op, vbit(d), build)
        expect(yes.errors, `Ø${d}`).toEqual([])
        expect(intoWalls(yes.toolpath!, yes.mill, walls), `Ø${d}`).toBeLessThanOrEqual(0.011)
      }
    },
  )

  // the tool dived beside the step: z −5, up to 3.8 mm into it
  it.each([['one side', { sides: [0] }] as const, ['the whole outline', {}] as const])(
    'a stock edge that ends at a step, %s: cut up to the step, every tool stays at its height',
    async (_name, sides) => {
      for (const d of ['4', '16']) {
        const r = await cut(EDGE, vbit(d), async (run, p) => {
          await step(run, p)
          await breakEdges(run, p, [{ edgeOf: 'stock.top', ...sides }])
        })
        expect(r.errors).toEqual([])
        const walls = wall(segment([60, 1.2], [60, 58.8]), -4, 0)
        expect(intoWalls(r.toolpath!, r.mill, walls)).toBeLessThanOrEqual(0.011)
        // the bevel is cut: the front edge's corner at mid length
        expect(intoWalls(r.toolpath!, r.mill, [{ z: 0, at: [[30, 0.5]] }])).toBeGreaterThan(0.4)
      }
    },
  )

  // the tool dived to the second pocket's floor where the rim runs through it
  it.each([
    ['deeper', '3', '6'],
    ['as deep', '4', '4'],
  ])('a rim through a pocket that is %s: no dive where no edge is left', async (_name, a, b) => {
    for (const d of ['4', '16']) {
      const r = await cut(EDGE, vbit(d), async (run, p) => {
        await pocket(run, p, rect([40, 30], '30', '30', r3), a)
        await pocket(run, p, rect([60, 30], '30', '20', r3), b)
        await breakEdges(run, p, [{ edgeOf: 'pocket1' }], '0.5')
      })
      expect(r.errors).toEqual([])
      const walls = [20, 40].flatMap((y) => wall(segment([55.6, y], [70, y]), -Number(b), -0.5))
      expect(intoWalls(r.toolpath!, r.mill, walls)).toBeLessThanOrEqual(0.011)
    }
  })

  it.each<[string, string, Build]>([
    [
      'the sides beside a step',
      EDGE,
      async (run, p) => {
        await step(run, p)
        await breakEdges(run, p, [{ edgeOf: 'stock.top', sides: [3] }])
      },
    ],
    [
      "a pocket's rim on a step's floor, 10 mm from the step",
      EDGE,
      async (run, p) => {
        await step(run, p)
        await pocket(run, p, rect([80, 30], '20', '20', sharp), '4', { on: 'facing1.floor' })
        await breakEdges(run, p, [{ edgeOf: 'pocket1' }])
      },
    ],
    ['one side of a rim far from its recess wall', EDGE, rimSide('60', '2')],
    ['a groove in the middle of a pocket', 'chamfer1', groove(['40', '30'], ['60', '30'], 'left')],
    [
      'an outline that follows a slope',
      EDGE,
      async (run, p) => {
        await run('design.plane.set', { partId: p, hinge: 'vMin', angle: '5°' })
        await run('design.facing.add', { partId: p, depth: '1', slope: 'plane1' })
        await pocket(run, p, rect([50, 30], '40', '20', r3), '8', { on: 'stock.top' })
        await breakEdges(run, p, [{ edgeOf: 'pocket1' }])
      },
    ],
    [
      'a rim on a sloped band, 25 mm from its wall',
      EDGE,
      async (run, p) => {
        await run('design.plane.set', { partId: p, hinge: 'vMin', angle: '15°' })
        await run('design.facing.add', {
          partId: p,
          depth: '1',
          slope: 'plane1',
          region: { band: { edge: 'right', width: '60' } },
        })
        await pocket(run, p, rect([75, 20], '20', '20', r3), '18', { on: 'stock.top' })
        await breakEdges(run, p, [{ edgeOf: 'pocket1' }], '0.5')
      },
    ],
  ])('ordinary work is still accepted: %s', async (name, op, build) => {
    for (const d of ['4', '12']) {
      const r = await cut(op, vbit(d), build)
      expect(r.errors, `Ø${d}`).toEqual([])
      expect(r.toolpath?.passes.length, `Ø${d}`).toBeGreaterThan(0)
    }
  })
})

// @module-tag heavy
// A sweep over designs, distances, slopes and tools (hardening DF709, DF714): whatever is accepted
// cuts no wall and nothing of the finished part, and what is refused would have, but for a little.
// A cut of the sweeps that found the cases the hand-written tests had missed: each design with a few
// tools and distances on both sides of where they stop to fit. What a refused tool would have cut is
// generated with the rule taken away.
// Spec: docs/modes/hole-slots-and-round-corners.md#edges-that-change-height-grooves-and-open-ends-df709,
// docs/modes/edge-chamfers.md#a-fillet-on-a-slope-df714
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as walls from '../geometry/chamfer-walls'
import * as rays from '../geometry/fillet-rays'
import type { ToolpathTool } from '../toolpath/model'
import {
  ball,
  cut,
  halfWidth,
  intoWalls,
  pocket,
  rect,
  roundingMill,
  segment,
  surfaceOver,
  vbit,
  wall,
  type Point,
  type Run,
  type WallPoints,
} from './chamfer-walls.fixture'

/** A tool with the edge it makes: a fillet of its radius, or a bevel. */
interface Cutter {
  readonly name: string
  readonly tool: object
  readonly edge: object
  readonly radius: number
}
const bevel = (d: string): Cutter => ({
  name: `V${d}`,
  tool: vbit(d),
  edge: { width: '1' },
  radius: 1,
})
const round = (name: string, radius: number, tool: object): Cutter => ({
  name: `${name} R${radius}`,
  tool,
  edge: { form: 'fillet', radius: String(radius) },
  radius,
})
const mill = (d: number, radius: number, tip: number) =>
  round(`mill ${d}/${tip}`, radius, roundingMill(d, radius, tip))
const balls = (d: number, radius: number) => round(`ball ${d}`, radius, ball(String(d)))

const EDGE = 'edgeBreak1_edge1'
const breakEdge = (run: Run, partId: string, cutter: Cutter, target: object) =>
  run('design.edgeBreak.add', { partId, ...cutter.edge, targets: [target] })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('beside walls (DF679, DF709)', () => {
  interface Scene {
    readonly walls: readonly WallPoints[]
    /** The broken side: along X at `y` from `from` to `to`. */
    readonly side: { readonly y: number; readonly from: number; readonly to: number }
    /** The walls are of the offcut: a V-bit's cutting edge may enter them. */
    readonly waste?: boolean
    readonly build: (run: Run, partId: string) => Promise<unknown>
  }
  const left = (x: number) => wall(segment([x, 13], [x, 47]), -4, 0)
  const r3 = { cornerRadius: '3' }
  /** The front side of a pocket's rim, `gap` from the walls at its ends. */
  const rim =
    (cornerRadius: string) =>
    (gap: number, cutter: Cutter): Scene => ({
      side: { y: 20, from: 38 + Number(cornerRadius), to: 62 - Number(cornerRadius) },
      walls: [
        ...left(38 - gap),
        ...left(62 + gap),
        ...[10, 50].flatMap((y) => wall(segment([42 - gap, y], [58 + gap, y]), -4, 0)),
      ],
      build: async (run, p) => {
        await pocket(run, p, rect([50, 30], String(24 + 2 * gap), '40', r3), '4')
        const inner = rect([50, 30], '24', '20', { cornerRadius })
        await pocket(run, p, inner, '4', { on: 'pocket1.floor' })
        await breakEdge(run, p, cutter, { edgeOf: 'pocket2', sides: [0] })
      },
    })
  /** The front side of an outline in a pocket, `gap` from the walls at its ends. */
  const outline =
    (cornerRadius: string) =>
    (gap: number, cutter: Cutter): Scene => ({
      side: { y: 20, from: 30 + Number(cornerRadius), to: 70 - Number(cornerRadius) },
      waste: true,
      walls: [
        ...left(30 - gap),
        ...left(70 + gap),
        ...wall(segment([33 - gap, 12], [67 + gap, 12]), -4, 0),
      ],
      build: async (run, p) => {
        await pocket(run, p, rect([50, 30], String(40 + 2 * gap), '36', r3), '4')
        await run('design.profile.add', {
          partId: p,
          shape: rect([50, 30], '40', '20', { cornerRadius }),
          side: 'outside',
          tabs: { count: '0' },
        })
        await breakEdge(run, p, cutter, { edgeOf: 'profile1', sides: [0] })
      },
    })

  // [design, gap, tools]
  const cases: [string, (gap: number, cutter: Cutter) => Scene, number, Cutter[]][] = [
    ['a rim with sharp corners', rim('0'), 2.5, [mill(8, 1, 6), balls(6, 3)]],
    ['a rim with sharp corners', rim('0'), 5.5, [mill(10, 2, 4), balls(6, 1)]],
    ['a rim with R 2 corners', rim('2'), 1.8, [mill(8, 1, 6), balls(3, 1)]],
    ['a rim with R 5 corners', rim('5'), 3.2, [mill(10, 2, 4), balls(10, 2)]],
    ['an outline with sharp corners', outline('0'), 9, [mill(6, 1, 2), balls(6, 1)]],
    ['an outline with R 4 corners', outline('4'), 5.5, [mill(8, 1, 6), balls(6, 3)]],
  ]
  /** How much room a tool that is refused may have had (mm): the slack of the rule at open ends. */
  const SLACK = 0.65

  /** How much of a side a V-bit's point cannot follow on the bevel's bottom, 1 mm down. */
  const outOfReach = ({ walls, side }: Scene, mill: ToolpathTool): number => {
    const step = 0.05
    let out = 0
    for (let x = side.from + step / 2; x < side.to; x += step)
      if (
        walls.some((w) => {
          const r = halfWidth(mill, w.z + 5)
          return w.at.some((q) => Math.hypot(q[0] - x, q[1] - side.y) < r)
        })
      )
        out += step
    return out
  }

  // RE7: no wall refuses a V-bit; what it does not reach stays sharp, and not much more. A test per
  // design: all 54 cuts in one took a slow CI machine over the time limit.
  describe('a V-bit: off every wall, and no more sharp than the wall asks for', () => {
    let partly = 0
    it.each(cases)('%s, %#', async (design, make, gap) => {
      const said: string[] = []
      for (const g of [gap / 2, gap, gap + 1])
        for (const d of ['4', '8', '12']) {
          const cutter = bevel(d)
          const scene = make(g, cutter)
          const name = `${design}, ${g} mm, ${cutter.name}`
          const own = await cut(EDGE, cutter.tool, scene.build)
          if (own.toolpath === undefined) {
            said.push(`${name}: ${own.errors.join()} no toolpath`)
            continue
          }
          const into = intoWalls(own.toolpath, own.mill, scene.walls)
          if (scene.waste !== true && into > 0.02) said.push(`${name}: ${into.toFixed(2)} mm in`)
          const least = scene.waste === true ? 0 : outOfReach(scene, own.mill)
          if (own.sharp > least + 0.6)
            said.push(`${name}: ${own.sharp.toFixed(2)} sharp of ${least.toFixed(2)}`)
          if (own.sharp > 0) partly++
        }
      expect(said).toEqual([])
    })
    // counts the tests above: the sweep does reach walls that keep a V-bit off
    it('some sides stay partly sharp', () => {
      expect(partly).toBeGreaterThanOrEqual(3)
    })
  })

  it('a fillet, accepted: off every wall; refused: no more than a little room', async () => {
    const said: string[] = []
    const answers = { accepted: 0, refused: 0 }
    for (const [design, make, gap, cutters] of cases)
      for (const cutter of cutters) {
        const scene = make(gap, cutter)
        const name = `${design}, ${gap} mm, ${cutter.name}`
        const own = await cut(EDGE, cutter.tool, scene.build)
        if (own.toolpath !== undefined) {
          answers.accepted++
          const into = intoWalls(own.toolpath, own.mill, scene.walls)
          if (into > 0.02) said.push(`${name}: ${into.toFixed(2)} mm into a wall`)
          continue
        }
        answers.refused++
        if (!own.errors.includes('recess')) said.push(`${name}: ${own.errors.join()}`)
        const none = vi.spyOn(walls, 'chamferWalls').mockReturnValue({ edge: [], mitre: [] })
        const free = await cut(EDGE, cutter.tool, scene.build)
        none.mockRestore()
        const into = intoWalls(free.toolpath!, free.mill, scene.walls)
        if (into < -SLACK) said.push(`${name}: refused ${(-into).toFixed(2)} mm off the walls`)
      }
    expect(said).toEqual([])
    // both answers are tried
    expect(Math.min(answers.accepted, answers.refused)).toBeGreaterThanOrEqual(2)
  })
})

describe('a fillet on a slope (DF714)', () => {
  const slope = (deg: number) => Math.tan((deg * Math.PI) / 180)
  /** The face falls away from the front edge, 1 mm deep there. */
  const sloped = async (run: Run, partId: string, deg: number) => {
    await run('design.plane.set', { partId, hinge: 'vMin', angle: `${deg}°` })
    await run('design.facing.add', { partId, depth: '1', slope: 'plane1' })
  }
  interface Design {
    readonly name: string
    readonly build: (run: Run, partId: string) => Promise<unknown>
    readonly target: object
    /** How far into the material a place is, and the box it is looked at in. */
    readonly inside: (x: number, y: number) => number
    readonly box: readonly [number, number, number, number]
  }
  /** How far outside a rectangle (negative: inside). */
  const outside =
    ([cx, cy]: readonly [number, number], l: number, w: number, r: number) =>
    (x: number, y: number) => {
      const [a, b] = [Math.abs(x - cx) - l / 2 + r, Math.abs(y - cy) - w / 2 + r]
      return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r
    }
  const hole =
    (cornerRadius: string, target: object = {}) =>
    (name: string): Design => ({
      name,
      build: (run, p) =>
        pocket(run, p, rect([50, 25], '30', '20', { cornerRadius }), '18', { on: 'stock.top' }),
      target: { edgeOf: 'pocket1', ...target },
      inside: outside([50, 25], 30, 20, Number(cornerRadius)),
      box: [26, 6, 74, 44],
    })
  const part = (name: string): Design => ({
    name,
    build: (run, partId) =>
      run('design.profile.add', {
        partId,
        shape: rect([50, 28], '50', '30', { cornerRadius: '4' }),
        side: 'outside',
        tabs: { count: '0' },
      }),
    target: { edgeOf: 'profile1' },
    inside: (x, y) => -outside([50, 28], 50, 30, 4)(x, y),
    box: [25, 13, 75, 43],
  })
  const blank = (name: string): Design => ({
    name,
    build: () => Promise.resolve(),
    target: { edgeOf: 'stock.top' },
    inside: (x, y) => Math.min(x, y, 100 - x, 60 - y),
    box: [0, 0, 100, 60],
  })
  // [design, the slope (°), tools]
  const cases: [Design, number, Cutter[]][] = [
    [hole('3')('a rim'), 1, [mill(10, 2, 4)]],
    [hole('3')('a rim'), 2, [mill(8, 2, 4), mill(10, 2, 4)]],
    [hole('3')('a rim'), 15, [balls(3, 1), balls(6, 3)]],
    [hole('0', { sides: [1] })("a rim's side up the slope"), 15, [balls(6, 2)]],
    [hole('0', { sides: [2] })("a rim's low side"), 2, [mill(10, 2, 4)]],
    [hole('3', { sides: [0] })("a rim's high side"), 1, [mill(10, 2, 4)]],
    [part('an outline'), 4, [mill(8, 2, 4), balls(6, 1)]],
    [blank("the blank's outline"), 1, [mill(6, 1, 2)]],
  ]

  it('accepted: the face stays whole; refused: it would not have', async () => {
    const said: string[] = []
    const answers = { accepted: 0, refused: 0 }
    for (const [design, deg, cutters] of cases)
      for (const cutter of cutters) {
        const name = `${design.name}, ${deg}°, ${cutter.name}`
        const build = async (run: Run, p: string) => {
          await sloped(run, p, deg)
          await design.build(run, p)
          await breakEdge(run, p, cutter, design.target)
        }
        // the face beside the round, as far as a tool reaches; not the round itself
        const face: Point[] = []
        const [x0, y0, x1, y1] = design.box
        for (let x = x0; x <= x1; x += 0.5)
          for (let y = y0; y <= y1; y += 0.5) {
            const d = design.inside(x, y)
            if (d >= cutter.radius + 0.1 && d < 7) face.push([x, y, -1 - slope(deg) * y])
          }
        const own = await cut(EDGE, cutter.tool, build)
        if (own.toolpath !== undefined) {
          answers.accepted++
          const { below } = surfaceOver(own.toolpath, own.mill, face)
          if (below > 0.03) said.push(`${name}: ${below.toFixed(2)} mm into the face`)
          continue
        }
        answers.refused++
        if (!own.errors.includes('recess')) said.push(`${name}: ${own.errors.join()}`)
        const none = vi.spyOn(rays, 'filletRays').mockReturnValue(undefined)
        const free = await cut(EDGE, cutter.tool, build)
        none.mockRestore()
        // a mill without a shoulder cuts too much of the round, not of the face
        if (cutter.name === 'mill 8/4 R2') continue
        const { below } = surfaceOver(free.toolpath!, free.mill, face)
        if (below < 0.08) said.push(`${name}: refused for ${below.toFixed(2)} mm`)
      }
    expect(said).toEqual([])
    expect(Math.min(answers.accepted, answers.refused)).toBeGreaterThanOrEqual(3)
  })
})

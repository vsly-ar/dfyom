// @module-tag heavy
// A fillet along the part's real edges (hardening DF1168): beside a wall, over a step, on a slope
// and over a floor the tool cuts what it reaches, the rest stays sharp with a finding. What the moves
// leave is measured against the evaluated part (`overPart`) and against walls written by hand.
// Spec: docs/modes/edge-chamfers.md#a-fillets-tools
import { describe, expect, it } from 'vitest'
import {
  ball,
  cut,
  intoWalls,
  overPart,
  pocket,
  rect,
  roundingMill,
  segment,
  wall,
  type Run,
  type WallPoints,
} from './chamfer-walls.fixture'

type Build = (run: Run, partId: string) => Promise<unknown>
const EDGE = 'edgeBreak1_edge1'
const r3 = { cornerRadius: '3' }
const fillet = (run: Run, partId: string, target: object, radius = '1') =>
  run('design.edgeBreak.add', { partId, form: 'fillet', radius, targets: [target] })
/** The right 40 mm of the top faced `depth` down: a step at x = 60. */
const step = (run: Run, partId: string, depth = '4') =>
  run('design.facing.add', { partId, depth, region: { band: { edge: 'right', width: '40' } } })
const sloped = async (run: Run, partId: string, deg: number) => {
  await run('design.plane.set', { partId, hinge: 'vMin', angle: `${deg}°` })
  await run('design.facing.add', { partId, depth: '1', slope: 'plane1' })
}

const CASES: {
  readonly name: string
  readonly build: Build
  readonly walls: readonly WallPoints[]
  /** The most that stays sharp (mm), and the least. */
  readonly sharp: readonly [least: number, most: number]
  readonly tools: readonly object[]
}[] = [
  {
    name: 'one side of a rim beside the wall of its recess',
    build: async (run, p) => {
      await pocket(run, p, rect([50, 30], '40', '30', r3), '4')
      await pocket(run, p, rect([50, 33.7], '20', '20', r3), '8', { on: 'pocket1.floor' })
      await fillet(run, p, { edgeOf: 'pocket2' })
    },
    walls: wall(segment([35, 45], [65, 45]), -4, 0),
    sharp: [14, 26],
    tools: [ball('6'), roundingMill(8, 1, 4)],
  },
  {
    name: "a pocket's rim over a step",
    build: async (run, p) => {
      await step(run, p)
      await pocket(run, p, rect([60, 30], '30', '20', r3), '8')
      await fillet(run, p, { edgeOf: 'pocket1' })
    },
    walls: [20, 40].flatMap((y) =>
      wall(segment([60, y < 30 ? 1 : 41], [60, y < 30 ? 19 : 59]), -4, -0.03),
    ),
    sharp: [1, 12],
    tools: [ball('6'), roundingMill(6, 1, 2)],
  },
  {
    name: 'an outline over a step',
    build: async (run, p) => {
      await step(run, p)
      await run('design.profile.add', {
        partId: p,
        shape: rect([50, 30], '60', '36', r3),
        side: 'outside',
        slotWidth: '10',
        tabs: { count: '0' },
      })
      await fillet(run, p, { edgeOf: 'profile1' })
    },
    walls: wall(segment([60, 13], [60, 47]), -4, -0.03),
    sharp: [1, 12],
    tools: [ball('6'), roundingMill(6, 1, 2)],
  },
]

describe('a fillet along the real edges (DF1168)', () => {
  for (const c of CASES)
    it.each(c.tools)(`${c.name}: $name`, async (tool) => {
      const r = await cut(EDGE, tool, c.build)
      expect(r.errors).toEqual([])
      expect(r.sharp).toBeGreaterThan(c.sharp[0])
      expect(r.sharp).toBeLessThan(c.sharp[1])
      expect(intoWalls(r.toolpath!, r.mill, c.walls)).toBeLessThanOrEqual(0.03)
      expect(overPart(r, EDGE, 1).below).toBeLessThan(0.03)
      const said = r.setup!.query('plan.warning.list', { planId: r.planId! }) as {
        warnings: { code: string; rule: string }[]
      }
      expect(said.warnings).toContainEqual(
        expect.objectContaining({ code: 'plan.chamferPartly', rule: 'wall' }),
      )
    })

  it.each([ball('3'), roundingMill(6, 1, 2)])(
    'a rim far from every wall, its step out of reach of nothing else: $name leaves the round',
    async (tool) => {
      const r = await cut(EDGE, tool, async (run, p) => {
        await step(run, p)
        await pocket(run, p, rect([60, 30], '30', '20', r3), '8')
        await fillet(run, p, { edgeOf: 'pocket1' })
      })
      expect(r.errors).toEqual([])
      const { below, left } = overPart(r, EDGE, 1, 4)
      expect(below).toBeLessThan(0.03)
      // the scallop, measured straight up; steeper at the wall
      expect(left).toBeLessThan(0.25)
    },
  )

  it('a wall beside a slope: the ball end mill is lifted off the slope, not over the wall', async () => {
    const r = await cut(EDGE, ball('6'), async (run, p) => {
      await sloped(run, p, 10)
      // on the high side a deeper pocket ends in a wall 3 mm from the rim
      await pocket(run, p, rect([50, 25], '60', '26', r3), '9', { on: 'stock.top' })
      await pocket(run, p, rect([50, 27], '30', '16', r3), '18', { on: 'stock.top' })
      await fillet(run, p, { edgeOf: 'pocket2' })
    })
    expect(r.errors).toEqual([])
    expect(overPart(r, EDGE, 1).below).toBeLessThan(0.03)
  })

  it('a corner rounding end mill leaves the sides that slope too much, and says why', async () => {
    const r = await cut(EDGE, roundingMill(10, 2, 4), async (run, p) => {
      await sloped(run, p, 5)
      await pocket(run, p, rect([50, 25], '30', '20', r3), '18', { on: 'stock.top' })
      await fillet(run, p, { edgeOf: 'pocket1' }, '2')
    })
    expect(r.errors).toEqual([])
    expect(r.sharp).toBeGreaterThan(20)
    expect(overPart(r, EDGE, 2).below).toBeLessThan(0.03)
    const { warnings } = r.setup!.query('plan.warning.list', { planId: r.planId! }) as {
      warnings: { rule: string; message: string }[]
    }
    expect(warnings.find((w) => w.rule === 'steep')?.message).toMatch(/ball end mill follows/)
  })
})

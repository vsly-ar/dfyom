// @module-tag heavy
// A chamfer or fillet on the rim of a round pocket or hole that is not one level circle (hardening
// DF1168): on a slope, over a step, or with a wall in the tool's way. It is cut along the part's real
// edges. What the moves leave is measured against the evaluated part (`overPart`) and against walls
// written by hand.
// Spec: docs/modes/edge-chamfers.md#round-mouths-along-their-edges
import { describe, expect, it } from 'vitest'
import {
  cut,
  intoWalls,
  overPart,
  pocket,
  rect,
  segment,
  vbit,
  wall,
  type Run,
} from './chamfer-walls.fixture'

const EDGE = 'edgeBreak1_edge1'
const round = (at: readonly [number, number], diameter: string) => ({
  kind: 'circle',
  center: at.map(String),
  diameter,
})
const hole = (run: Run, partId: string, at: readonly [number, number], on = 'stock.top') =>
  run('design.drilling.add', { partId, on, center: at.map(String), diameter: '10' })
const bevel = (run: Run, partId: string, edgeOf: string, width = '1') =>
  run('design.edgeBreak.add', { partId, width, targets: [{ edgeOf }] })
const step = (run: Run, partId: string, depth = '1') =>
  run('design.facing.add', { partId, depth, region: { band: { edge: 'right', width: '40' } } })
const sloped = async (run: Run, partId: string, deg: number) => {
  await run('design.plane.set', { partId, hinge: 'vMin', angle: `${deg}°` })
  await run('design.facing.add', { partId, depth: '1', slope: 'plane1' })
  // a flat floor to touch off on
  await pocket(run, partId, rect([85, 45], '12', '12'), '14', { on: 'stock.top' })
}

const mouth: readonly (readonly [
  string,
  (run: Run, p: string, at: readonly [number, number]) => Promise<unknown>,
  string,
])[] = [
  [
    'a round pocket',
    (run, p, at) => pocket(run, p, round(at, '16'), '14', { on: 'stock.top' }),
    'pocket1',
  ],
  ['a hole', (run, p, at) => hole(run, p, at), 'drill1'],
]

describe('a round mouth that is not level (DF1168)', () => {
  it.each(mouth)('%s on a 5° slope: the whole rim', async (_n, make, of) => {
    const r = await cut(EDGE, vbit('8'), async (run, p) => {
      await sloped(run, p, 5)
      await make(run, p, [50, 25])
      await bevel(run, p, of === 'pocket1' ? 'pocket2' : of)
    })
    expect(r.errors).toEqual([])
    expect(r.toolpath).toBeDefined()
    expect(r.sharp ?? 0).toBe(0)
    const { below, left } = overPart(r, EDGE, 1, 4)
    expect(below).toBeLessThan(0.03)
    // the design's bevel has a dent of 0.05 mm where its sweep closes (DF1300)
    expect(left).toBeLessThan(0.055)
  })

  it.each(mouth)('%s over a step: sharp only beside it', async (_n, make, of) => {
    const r = await cut(EDGE, vbit('6'), async (run, p) => {
      await step(run, p)
      await make(run, p, [60, 30])
      await bevel(run, p, of, '0.5')
    })
    expect(r.errors).toEqual([])
    expect(r.sharp).toBeGreaterThan(0.1)
    expect(r.sharp).toBeLessThan(8)
    expect(overPart(r, EDGE, 0.5).below).toBeLessThan(0.03)
    const radius = of === 'pocket1' ? 8 : 5
    const beside = [
      ...wall(segment([60, 1], [60, 30 - radius - 0.6]), -1, -0.03),
      ...wall(segment([60, 30 + radius + 0.6], [60, 59]), -1, -0.03),
    ]
    expect(intoWalls(r.toolpath!, r.mill, beside)).toBeLessThanOrEqual(0.03)
  })
})

it.each(mouth)(
  '%s beside a wall: only the stretch at the wall stays sharp',
  async (_n, _make, of) => {
    const r = await cut(EDGE, vbit('12.7'), async (run, p) => {
      if (of === 'pocket1') {
        await pocket(run, p, rect([50, 30], '50', '30', { cornerRadius: '3' }), '4')
        await pocket(run, p, round([50, 36], '16'), '3', { on: 'pocket1.floor' })
        await bevel(run, p, 'pocket2')
      } else {
        await pocket(run, p, rect([50, 30], '50', '30', { cornerRadius: '3' }), '4')
        await hole(run, p, [50, 39], 'pocket1.floor')
        await bevel(run, p, 'drill1')
      }
    })
    expect(r.errors).toEqual([])
    expect(r.sharp).toBeGreaterThan(1)
    expect(r.sharp).toBeLessThan(of === 'pocket1' ? 30 : 24)
    expect(
      intoWalls(r.toolpath!, r.mill, wall(segment([30, 45], [70, 45]), -4, 0)),
    ).toBeLessThanOrEqual(0.03)
    expect(overPart(r, EDGE, 1).below).toBeLessThan(0.03)
  },
)

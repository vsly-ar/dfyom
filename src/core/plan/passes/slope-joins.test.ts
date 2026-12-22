// @module-tag heavy
// DF1162: the levels of a slope cleared by offset rings are joined, between and within them, where
// the tool has been at that level: fewer lifts, the same cuts, and nothing met on the way.
// Spec: docs/plans/proposal-side-entry.md#offset-rings-df1162
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import type { Vec3 } from '../../geometry/model'
import { LevelJoins } from '../../toolpath/level-joins'
import type { Move, Toolpath } from '../../toolpath/model'
import type { RegionPocketInput } from '../../toolpath/region-pocket'
import { generateRequest } from '../../toolpath/request'
import { Field, port, sloped } from './slope.fixture'

const movesOf = (tp: Toolpath) =>
  tp.passes.flatMap((p) => p.moves).filter((m) => m.kind !== 'drill')
/** Retracts out of the material. */
const lifts = (tp: Toolpath) => {
  const all = movesOf(tp)
  return all.filter((m, i) => m.role === 'retract' && all[i - 1]?.kind !== 'rapid').length
}
const cuts = (tp: Toolpath) => movesOf(tp).filter((m) => m.role === 'cut')

describe('offset levels of a slope stay down (DF1162)', () => {
  it.each([
    { name: 'open along the stock', center: ['40', '25'], length: '90', width: '14' },
    { name: 'closed all round', center: ['40', '25'], length: '40', width: '16' },
  ] as const)(
    '$name: the same cuts, fewer lifts, the links meet nothing',
    async ({ center, length, width }) => {
      const x = await sloped([
        { center: [center[0], center[1]], length, width, depth: '1', angle: '30°' },
      ])
      const { tp, request, cutter } = x.chain(true)[0]!
      expect(request).toMatchObject({ kind: 'regionPocket', levels: true })
      const { levels: _, ...apart } = request as typeof request & { levels: true }
      const before = expectOk(generateRequest(apart as never, undefined, () => Ok(port)))
      expect(cuts(tp)).toEqual(cuts(before))
      // one out at the end; any other from a level's end to ground not cut that deep
      expect(lifts(tp)).toBe(1)
      expect(lifts(before)).toBeGreaterThan(2)
      expect(tp.stats.estimatedSeconds).toBeLessThan(before.stats.estimatedSeconds)

      const links = new Set(movesOf(tp).filter((m) => m.role === 'link'))
      const old = new Set(movesOf(before).map((m) => JSON.stringify(m)))
      let met = 0
      const f = new Field(0.1, [80, 50])
      const worst = f.sweep(tp, cutter, (_at, m, _pass, deep) => {
        if (links.has(m as never) && !old.has(JSON.stringify(m))) met = Math.max(met, deep)
      })
      expect(worst, 'a rapid in material').toBeLessThanOrEqual(1e-6)
      expect(met, 'a link in material').toBeLessThanOrEqual(1e-3)
      const g = new Field(0.1, [80, 50])
      g.sweep(before, cutter)
      expect(f.z.every((z, i) => Math.abs(z - g.z[i]!) < 1e-6)).toBe(true)
    },
    180_000,
  )

  const input = {
    tool: { diameter: 6 },
    stock: { length: 80, width: 50, thickness: 20 },
    heights: { clearanceHeight: 20, retractHeight: 2 },
    cutting: { feedRate: 600, plungeRate: 100 },
    operation: {},
  } as unknown as RegionPocketInput
  const path = (...moves: Move[]) => ({ passes: [{ kind: 'rough', moves }] }) as unknown as Toolpath
  const rapid = (...to: [number, number, number]): Move => ({ kind: 'rapid', to, role: 'approach' })
  const up = (...to: [number, number, number]): Move => ({ kind: 'rapid', to, role: 'retract' })
  const cut = (...to: [number, number, number]): Move => ({
    kind: 'line',
    to: to as Vec3,
    feed: 600,
    role: 'cut',
  })
  const next = (x: number, y: number) =>
    path(rapid(x, y, 20), rapid(x, y, 1), cut(x, y, -2), cut(x + 1, y, -2), up(x + 1, y, 20))

  it('goes on at the level over ground it cut, up a hair and down from there', () => {
    const joins = expectOk(LevelJoins.of(port, input))
    const first = path(rapid(20, 20, 20), cut(20, 20, -1), cut(40, 20, -1), up(40, 20, 20))
    expect(expectOk(joins.next(first, input))).toEqual({ tp: first, on: false })
    const { tp, on } = expectOk(joins.next(next(25, 20), input))
    expect(on).toBe(true)
    expect(movesOf(tp).slice(0, 3)).toMatchObject([
      { kind: 'line', to: [40, 20, -0.8], role: 'link' },
      { kind: 'line', to: [25, 20, -0.8], role: 'link' },
      { kind: 'line', to: [25, 20, -2] },
    ])
  })

  it('what it only went over at rapid, or never cut, is no way', () => {
    const joins = expectOk(LevelJoins.of(port, input))
    // two cuts at one level, a rapid down to the second at the level itself: the ground between
    // them was never cut
    const first = path(
      rapid(20, 10, 20),
      cut(20, 10, -1),
      cut(40, 10, -1),
      up(40, 10, 20),
      rapid(40, 40, 20),
      rapid(40, 40, -1),
      cut(60, 40, -1),
      up(60, 40, 20),
    )
    expect(expectOk(joins.next(first, input)).tp).toEqual(first)
    const between = next(40, 25)
    expect(expectOk(joins.next(between, input))).toEqual({ tp: between, on: false })
  })
})

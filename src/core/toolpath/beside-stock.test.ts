// DF987: a rapid descent beside standing stock. A tool coming down past the stock's edge at rapid
// keeps 1 mm clear of its side (a stock a little oversize or askew is hit otherwise), or goes down
// at the plunge feed: the material check reports 0.3 mm, not 1 mm, and `besideStock` is the
// generators' side of the same rule.
// Doc: docs/modes/safe-links.md#beside-the-stock-df987
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { besideStock, freeDescents, type Box } from './beside-stock'
import { materialCheck, materialField } from './material-check'
import type { FeedRole, Move, Pass, Toolpath, Vec3 } from './model'
import { moveEnd, NO_CLASS_STATS } from './stats'
import { chamferMill, endMill } from './testing/fixtures'

const D6 = endMill(6)
const rapid = (to: Vec3, role: 'approach' | 'retract' | 'traverse' = 'traverse'): Move => ({
  kind: 'rapid',
  to,
  role,
})
const line = (to: Vec3, role: FeedRole = 'cut'): Move => ({ kind: 'line', to, feed: 1000, role })
const toolpath = (moves: Move[]): Toolpath => ({
  planOperationId: 'op',
  tool: D6.id,
  spindleSpeed: 18000,
  passes: [{ kind: 'rough', moves }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})

/** The hits of `programs` over a 100 × 60 stock, its top at Z0. */
function hits(...programs: Move[][]) {
  const tps = programs.map(toolpath)
  const field = materialField([100, 60], [0, 0], tps, 3)
  return expectOk(
    materialCheck(
      field,
      tps.map((tp) => ({ tool: D6, toolpath: tp })),
    ),
  ).hits
}
/** Down at rapid over (x, y) to `z`. */
const down = (x: number, y: number, z: number): Move[] => [
  rapid([x, y, 10]),
  rapid([x, y, z], 'approach'),
]

describe('the material check beside the stock (DF987)', () => {
  it.each([
    ['left', -3.3, 30],
    ['right', 103.3, 30],
    ['front', 50, -3.3],
    ['back', 50, 63.3],
  ])('a rapid down 0.3 mm beside the %s side is reported', (_, x, y) => {
    expect(hits(down(x, y, -3.3))).toMatchObject([
      {
        kind: 'travel',
        role: 'approach',
        rapid: true,
        beside: true,
        at: [x, y, -3.3],
        material: 0,
      },
    ])
  })

  it('1 mm clear is not, 0.9 mm is, nor a descent that ends over the top', () => {
    expect(hits(down(-4, 30, -3.3))).toEqual([])
    expect(hits(down(-3.9, 30, -3.3))).toHaveLength(1)
    expect(hits(down(-3.3, 30, 0.5))).toEqual([])
  })

  it('round a corner the distance is to the corner', () => {
    const at = (gap: number) => -(3 + gap) * Math.SQRT1_2
    expect(hits(down(at(0.8), at(0.8), -2))).toHaveLength(1)
    expect(hits(down(at(1.05), at(1.05), -2))).toEqual([])
  })

  it('at the plunge feed it is none, nor at rapid where a feed has gone down before', () => {
    const fed = [rapid([-3.3, 30, 10]), line([-3.3, 30, -2], 'plunge')]
    expect(hits(fed)).toEqual([])
    const again = [...fed, rapid([-3.3, 30, 10], 'retract'), rapid([-3.3, 30, -1.5], 'approach')]
    expect(hits(again)).toEqual([])
    // deeper than it went, it is
    expect(hits([...again, rapid([-3.3, 30, -4], 'approach')])).toHaveLength(1)
    // by an operation before it too
    expect(hits([...fed, rapid([-3.3, 30, 10], 'retract')], down(-3.3, 30, -1.5))).toEqual([])
  })

  it('a side already cut away does not stand', () => {
    // along the left edge at Z-5, the tool's centre on the edge
    const open = [...down(0, -5, -5), line([0, 65, -5]), rapid([0, 65, 10], 'retract')]
    expect(hits([...open, ...down(-3.3, 30, -4)])).toEqual([])
    expect(hits([...open, ...down(50, -3.3, -4)])).toHaveLength(1)
  })

  it('a V-bit is read by its cone: its edge is high, its tip far from the side', () => {
    const vee = chamferMill(6)
    const tp = toolpath(down(-3.3, 30, -2))
    const field = materialField([100, 60], [0, 0], [tp], 3)
    expect(expectOk(materialCheck(field, [{ tool: vee, toolpath: tp }])).hits).toEqual([])
  })
})

describe('the generators’ rule (DF987)', () => {
  const stock = { rect: { x0: 0, y0: 0, x1: 100, y1: 60 }, top: 0 }
  const pass = (moves: Move[]): Pass[] => [{ kind: 'rough', moves }]
  const fix = (moves: Move[]) => besideStock(pass(moves), D6, stock, 120)

  it('beside the stock: at rapid to just over its top, then at the plunge feed', () => {
    const got = fix([...down(-3.3, 30, -3.3), line([-3.3, 30, -5], 'plunge')])
    expect(got[0]!.moves).toEqual([
      rapid([-3.3, 30, 10]),
      rapid([-3.3, 30, 0.5], 'approach'),
      { kind: 'line', to: [-3.3, 30, -3.3], feed: 120, role: 'approach' },
      line([-3.3, 30, -5], 'plunge'),
    ])
    expect(hits([...got[0]!.moves])).toEqual([])
  })

  it('1 mm clear, over the stock, or where a feed has gone: the same passes', () => {
    for (const moves of [
      down(-4, 30, -3.3),
      down(50, 30, -3.3),
      [
        rapid([-3.3, 30, 10]),
        line([-3.3, 30, -4], 'plunge'),
        rapid([-3.3, 30, 10], 'retract'),
        rapid([-3.3, 30, -3.5], 'approach'),
      ],
    ]) {
      const p = pass(moves)
      expect(besideStock(p, D6, stock, 120)).toBe(p)
    }
  })

  it('a setup zeroed off the stock’s top keeps the rule at that height', () => {
    const got = besideStock(pass(down(-3.3, 30, 4)), D6, { ...stock, top: 5 }, 120)
    expect(got[0]!.moves.slice(1)).toEqual([
      rapid([-3.3, 30, 5.5], 'approach'),
      { kind: 'line', to: [-3.3, 30, 4], feed: 120, role: 'approach' },
    ])
  })
})

describe('fed descents outside the stock in a trusted setup (DF1157)', () => {
  const stock = { rect: { x0: 0, y0: 0, x1: 100, y1: 60 }, top: 0, bottom: -10 }
  const plunge = (x: number, z: number) =>
    freeDescents(
      toolpath([rapid([x, 30, 2], 'approach'), line([x, 30, z], 'plunge')]).passes,
      D6,
      stock,
    )[0]!.moves.slice(1)

  it('go at rapid 1 mm clear of the stock, nearer they stay fed', () => {
    expect(plunge(-4, -3)).toEqual([rapid([-4, 30, -3], 'approach')])
    expect(plunge(-3.9, -3)).toEqual([line([-3.9, 30, -3], 'plunge')])
    expect(plunge(50, -3)).toEqual([line([50, 30, -3], 'plunge')])
  })

  it('and are fed from 0.5 mm over the bottom', () => {
    expect(plunge(-4, -11)).toEqual([
      rapid([-4, 30, -9.5], 'approach'),
      line([-4, 30, -11], 'plunge'),
    ])
  })

  describe('nearer to the side (DF1158)', () => {
    const near = (
      from: Vec3,
      to: Vec3,
      blocked: readonly Box[] = [],
      feed = 100,
    ): readonly Move[] => {
      const down: Move = { kind: 'line', to, feed, role: 'plunge' }
      return freeDescents(toolpath([rapid(from, 'approach'), down]).passes, D6, stock, {
        feed: 1500,
        blocked,
      })[0]!.moves.slice(1)
    }
    const stays = (moves: readonly Move[]) => expect(moves).toHaveLength(1)

    it('down at rapid 1 mm clear, in at the link feed; what is below the stock fed', () => {
      expect(near([-3.1, 30, 2], [-3.1, 30, -3])).toEqual([
        rapid([-4.05, 30, 2]),
        rapid([-4.05, 30, -3], 'approach'),
        { kind: 'line', to: [-3.1, 30, -3], feed: 1500, role: 'approach' },
      ])
      expect(near([-3.1, 30, 2], [-3.1, 30, -11]).slice(-2)).toEqual([
        { kind: 'line', to: [-3.1, 30, -9.5], feed: 1500, role: 'approach' },
        { kind: 'line', to: [-3.1, 30, -11], feed: 100, role: 'plunge' },
      ])
    })

    it('round a corner straight out from it, and the material check finds nothing', () => {
      const a = -3.1 * Math.SQRT1_2
      const moves = near([a, a, 2], [a, a, -3])
      expect(moves).toHaveLength(3)
      const [x, y] = moveEnd(moves[1]!)
      expect(Math.hypot(x, y)).toBeCloseTo(4.05)
      expect(hits([rapid([a, a, 2]), ...moves])).toEqual([])
    })

    it('not over the stock, from below its top, near workholding, nor where it is no quicker', () => {
      stays(near([-2.9, 30, 2], [-2.9, 30, -3]))
      stays(near([-3.1, 30, -1], [-3.1, 30, -3]))
      stays(
        near(
          [-3.1, 30, 2],
          [-3.1, 30, -3],
          [
            [
              [-20, 0],
              [-4, 60],
            ],
          ],
        ),
      )
      stays(near([-3.1, 30, 2], [-3.1, 30, -3], [], 1500))
      expect(
        near(
          [-3.1, 30, 2],
          [-3.1, 30, -3],
          [
            [
              [-20, 0],
              [-5, 60],
            ],
          ],
        ),
      ).toHaveLength(3)
    })
  })
})

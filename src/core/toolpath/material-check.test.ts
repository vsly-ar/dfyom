// The material check by move role (hardening DF225 T1): TV-1 over every rapid and every fed
// non-cutting move, TV-2 for fed links, leads and approaches.
// Doc: docs/modes/safe-links.md#material-check-df224
import { NO_CLASS_STATS } from './stats'
import { describe, expect, it } from 'vitest'
import {
  APPROACH_MARGIN,
  ENGAGEMENT_VOLUME,
  materialCheck,
  materialField,
  TRAVEL_MARGIN,
  travelMove,
  type MaterialOperation,
} from './material-check'
import type { FeedRole, Move, Toolpath, Vec3 } from './model'
import { expectOk } from '../../shared/testing/result'
import { endMill } from './testing/fixtures'

const D6 = endMill(6)
const rapid = (to: Vec3, role: 'approach' | 'retract' | 'traverse' = 'traverse'): Move => ({
  kind: 'rapid',
  to,
  role,
})
const line = (to: Vec3, role: FeedRole = 'cut'): Move => ({ kind: 'line', to, feed: 1000, role })

function toolpath(moves: Move[]): Toolpath {
  return {
    planOperationId: 'op',
    tool: D6.id,
    spindleSpeed: 18000,
    passes: [{ kind: 'rough', moves }],
    stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
  }
}

/** A 100 × 60 stock, its top at Z0, one operation of `moves` with a 6 mm end mill. */
function check(moves: Move[]) {
  const tp = toolpath(moves)
  const field = materialField([100, 60], [0, 0], [tp], 3)
  const ops: MaterialOperation[] = [{ tool: D6, toolpath: tp }]
  return expectOk(materialCheck(field, ops))
}

/** From the clearance height straight down to `z` over (x, y), then the rest. */
const from = (x: number, y: number, z: number, rest: Move[] = []): Move[] => [
  rapid([x, y, 10]),
  rapid([x, y, z], 'approach'),
  ...rest,
]

describe('material check by role (DF225 T1)', () => {
  it('the margins are the shared constants', () => {
    expect(TRAVEL_MARGIN).toBe(1)
    expect(APPROACH_MARGIN).toBe(0.5)
    expect(ENGAGEMENT_VOLUME).toBe(0.5)
  })

  it('every rapid is travel whatever its role, and fed moves of class nonCutting', () => {
    expect(travelMove(rapid([0, 0, 0], 'approach'))).toBe(true)
    expect(travelMove({ kind: 'rapid', to: [0, 0, 0], role: 'drill' })).toBe(true)
    expect(travelMove(line([0, 0, 0], 'approach'))).toBe(true)
    expect(travelMove(line([0, 0, 0], 'retract'))).toBe(true)
    expect(travelMove(line([0, 0, 0], 'link'))).toBe(false)
    expect(travelMove(line([0, 0, 0], 'cut'))).toBe(false)
  })

  it('a traverse less than 1 mm over the stock is a travel hit (TV-1)', () => {
    const hits = check(from(20, 30, 0.8, [rapid([60, 30, 0.8])])).hits
    expect(hits.map((h) => [h.kind, h.role, h.rapid])).toEqual([['travel', 'traverse', true]])
    expect(hits[0]!.limit).toBeCloseTo(0.8 - TRAVEL_MARGIN, 9)
    expect(check(from(20, 30, 1.2, [rapid([60, 30, 1.2])])).hits).toEqual([])
  })

  it('a G0 with a wrong role is still travel: an "approach" sideways', () => {
    const hits = check(from(20, 30, 2, [rapid([60, 30, 0.5], 'approach')])).hits
    expect(hits.map((h) => [h.kind, h.role])).toEqual([['travel', 'approach']])
  })

  it('a rapid approach straight down may end 0.5 mm over the material (MQ3)', () => {
    expect(check(from(20, 30, 0.6, [line([20, 30, -1], 'plunge')])).hits).toEqual([])
    const hits = check(from(20, 30, 0.3, [line([20, 30, -1], 'plunge')])).hits
    expect(hits.map((h) => [h.kind, h.role])).toEqual([['travel', 'approach']])
    expect(hits[0]!.limit).toBeCloseTo(0.3 - APPROACH_MARGIN, 9)
  })

  it("an operation's first rapid (entered from where is unknown) keeps 0.5 mm at its end (DF252)", () => {
    // the link into a recut pocket's air: its only move down is its first
    const hits = check([rapid([20, 30, -1], 'approach'), line([20, 30, -2], 'plunge')]).hits
    expect(hits.map((h) => [h.kind, h.role, h.at])).toEqual([['travel', 'approach', [20, 30, -1]]])
    expect(hits[0]!.limit).toBeCloseTo(-1 - APPROACH_MARGIN, 9)
    expect(check([rapid([20, 30, 0.6], 'approach'), line([20, 30, -1], 'plunge')]).hits).toEqual([])
  })

  it('a fed approach straight down onto the material is not a travel hit', () => {
    const moves = from(20, 30, 2, [line([20, 30, 0], 'approach'), line([20, 30, -1], 'plunge')])
    expect(check(moves).hits).toEqual([])
  })

  it('a fed non-cutting move sideways through the material is a travel hit', () => {
    const hits = check(from(20, 30, 2, [line([60, 30, 0.2], 'approach')])).hits
    expect(hits.map((h) => [h.kind, h.role, h.rapid])).toEqual([['travel', 'approach', false]])
  })

  it('a move straight up out of the cut is not checked', () => {
    const moves = from(20, 30, 0.6, [line([20, 30, -3], 'plunge'), rapid([20, 30, 10], 'retract')])
    expect(check(moves).hits).toEqual([])
  })

  it('a fed link through material its operation never cuts is an engagement (TV-2)', () => {
    // two slots at Y 10 and Y 50, linked at depth straight across the uncut middle
    const moves = from(10, 10, 0.6, [
      line([10, 10, -2], 'plunge'),
      line([90, 10, -2]),
      line([90, 50, -2], 'link'),
      line([10, 50, -2]),
      rapid([10, 50, 10], 'retract'),
    ])
    const r = check(moves)
    expect(r.hits).toEqual([])
    expect(r.engagements).toHaveLength(1)
    const e = r.engagements[0]!
    expect([e.index, e.role, e.moves]).toEqual([0, 'link', 1])
    expect(e.at).toEqual([90, 50, -2])
    // ≈ 34 mm of a 6 mm wide groove, 2 mm deep, outside the slots (the field is conservative)
    expect(e.volume).toBeGreaterThan(200)
    expect(e.volume).toBeLessThan(40 * 6 * 2)
  })

  it('a link between rings the operation cuts anyway is no engagement', () => {
    // a ring of slots 4 mm apart, linked across: the next ring cuts what the link cuts
    const moves = from(30, 20, 0.6, [
      line([30, 20, -2], 'plunge'),
      line([70, 20, -2]),
      line([70, 24, -2], 'link'),
      line([30, 24, -2]),
      line([30, 28, -2], 'link'),
      line([70, 28, -2]),
      rapid([70, 28, 10], 'retract'),
    ])
    expect(check(moves)).toEqual({ hits: [], engagements: [], standing: [] })
  })

  it('a lead-in from cleared material removes nothing present', () => {
    // a slot, then a lead back along it at its depth onto its end
    const moves = from(20, 30, 0.6, [
      line([20, 30, -2], 'plunge'),
      line([60, 30, -2]),
      line([40, 30, -2], 'leadIn'),
      rapid([40, 30, 10], 'retract'),
    ])
    expect(check(moves).engagements).toEqual([])
  })
})

describe('the air an opposite-face setup left below (DF227 SM6)', () => {
  /** A 20 × 20 square cut `depth` deep from the opposite face, under X 40–60, Y 20–40. */
  const below = (depth: number) => ({
    thickness: 20,
    cuts: [
      {
        tool: D6,
        toolpath: toolpath([
          rapid([43, 23, 5]),
          line([43, 23, -depth], 'plunge'),
          ...[23, 26, 29, 32, 35, 37].flatMap((y): Move[] => [
            line([43, y, -depth]),
            line([57, y, -depth]),
          ]),
        ]),
      },
    ],
  })
  /** Down to Z −9 over the square, then a rapid down to `z` in its middle. */
  const program = (z: number) =>
    toolpath([
      ...from(50, 30, 1),
      line([50, 30, -9], 'plunge'),
      line([46, 30, -9]),
      line([54, 30, -9]),
      line([50, 30, -9]),
      rapid([50, 30, z], 'approach'),
    ])
  const checkOver = (depth: number, z: number) => {
    const tp = program(z)
    const field = materialField([100, 60], [0, 0], [tp], 3, undefined, below(depth))
    return expectOk(materialCheck(field, [{ tool: D6, toolpath: tp }]))
  }

  it('a column cut down to the air below holds no material: a rapid into it passes', () => {
    // 11 deep from below: air from Z −20 up to −9, where this setup's cut reached
    expect(checkOver(11, -10.5).hits).toEqual([])
  })

  it('short of the air, the material between stays: the rapid is a hit', () => {
    // 9 deep from below: material from −11 up to −9 is still there
    const hits = checkOver(9, -10.5).hits
    expect(hits.map((h) => [h.kind, h.role])).toEqual([['travel', 'approach']])
    expect(hits[0]!.material).toBeCloseTo(-9, 6)
  })

  it('a cut from below through the stock leaves no material in its columns', () => {
    const tp = toolpath(from(50, 30, -15))
    const field = materialField([100, 60], [0, 0], [tp], 3, undefined, below(20.5))
    expect(expectOk(materialCheck(field, [{ tool: D6, toolpath: tp }])).hits).toEqual([])
  })
})

describe('how deep a drilling cycle cuts (DF696)', () => {
  const drill = (
    cycle: 'simple' | 'peck' | 'chipBreak',
    {
      top = 0,
      bottom = -10,
      at = [20, 30],
    }: { top?: number; bottom?: number; at?: [number, number] } = {},
  ): Move => ({
    kind: 'drill',
    at,
    top,
    bottom,
    cycle,
    ...(cycle === 'simple' ? {} : { peck: 2 }),
    ...(cycle === 'chipBreak' ? { back: 0.5 } : {}),
    retract: top + 2,
    feed: 150,
  })
  const deepest = (moves: Move[]) => {
    const tp = toolpath(moves)
    const field = materialField([100, 60], [0, 0], [tp], 3)
    const ops = [{ tool: D6, toolpath: tp, measure: true }]
    return expectOk(materialCheck(field, ops)).deepest!.get(0)!.max
  }

  it('a simple cycle takes the hole in one feed, a peck cycle a peck at a time', () => {
    expect(deepest([drill('simple')])).toBeCloseTo(10, 9)
    expect(deepest([drill('peck')])).toBeCloseTo(2, 9)
    expect(deepest([drill('chipBreak')])).toBeCloseTo(2, 9)
  })

  it('the first feed also takes the material that stands over where the cycle starts', () => {
    expect(deepest([drill('simple', { top: -1.5 })])).toBeCloseTo(10, 9)
    expect(deepest([drill('peck', { top: -1.5 })])).toBeCloseTo(3.5, 9)
    expect(deepest([drill('chipBreak', { top: -1.5 })])).toBeCloseTo(3.5, 9)
  })

  it('a hole drilled again, or beside the stock, takes nothing', () => {
    expect(deepest([drill('peck', { at: [-20, 30] })])).toBe(0)
    const again = deepest([drill('peck'), rapid([20, 30, 10], 'retract'), drill('simple')])
    expect(again).toBeCloseTo(2, 9)
  })
})

describe('a cut an earlier run took part of (DF1314)', () => {
  /** A 4 × 4 mm patch round (20, 30) gone to `z`, if the material is down to `on` there. */
  const gone = (z: number, on = 0) => {
    const cells: number[] = []
    for (let j = 52; j < 68; j++) for (let i = 32; i < 48; i++) cells.push(i, j)
    const n = cells.length / 2
    return {
      cells: Int32Array.from(cells),
      heights: new Float64Array(n).fill(z),
      on: new Float64Array(n).fill(on),
    }
  }
  const hits = (z: number, more: Partial<MaterialOperation>) => {
    const tp = toolpath(from(20, 30, z))
    const field = materialField([100, 60], [0, 0], [tp], 3)
    return expectOk(materialCheck(field, [{ tool: D6, toolpath: tp, ...more }])).hits
  }

  it('is gone when the operation starts, only where what it was cut into is there', () => {
    expect(hits(-3, {})).toHaveLength(1)
    expect(hits(-3, { before: gone(-4) })).toEqual([])
    expect(hits(-3, { before: gone(-4, -2) })).toHaveLength(1)
  })

  it('`touch`: only contact counts', () => {
    expect(hits(-3, { before: gone(-3.2) })).toHaveLength(1)
    expect(hits(-3, { before: gone(-3.2), touch: true })).toEqual([])
    expect(hits(-3, { before: gone(-2.5), touch: true })).toHaveLength(1)
  })
})

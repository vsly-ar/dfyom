// @module-tag heavy
/**
 * DF1213: a through profile's walls are finished while a floor joins the part to its stock all
 * round, and the cut goes through last. The toolpath is replayed move by move on a height map: at
 * the last wall lap the floor is whole under the slot; after the cut through nothing passes along
 * the part's wall at depth but the pass that freed it; and the stock left is the one the former
 * order left (rough to the bottom, then the walls).
 * Doc: docs/modes/plan-v0.1.md#walls-before-the-cut-through-df1213
 */
import { describe, expect, it } from 'vitest'
import { HOLD_FLOOR, holdLevels } from './common'
import type { Vec2 } from '../geometry/model'
import { chainPointAt } from '../geometry/2d/measure'
import type { Loop } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { ProfileInput, Toolpath } from './model'
import { generateProfile } from './profile'
import { SLOT_CLEARANCE } from './region-pocket'
import { generateRegionProfile, type RegionProfileInput } from './region-profile'
import { cutting, endMill, HEIGHTS, profileInput, RATES } from './testing/fixtures'
import { Heightmap, samples, steps } from './testing/oracles'
import { deepCuts, placeLoops, rapidClearance } from './testing/region-coverage'
import { bracket } from './testing/region-fixtures'
import { cuttingLevels } from './testing/rules'

const port = nodeRegion2d()
const tool = endMill(6)
const R = 3
const T = 6
const BOTTOM = -6.5
const CELL = 0.1

interface Case {
  readonly side: 'outside' | 'inside' | 'on'
  readonly slotWidth: number
  readonly entry: 'ramp' | 'plunge'
  readonly tabs: boolean
  readonly stepdown: number
}

const CASES: Case[] = (['outside', 'inside', 'on'] as const).flatMap((side) =>
  [6.4, 11].flatMap((slotWidth) =>
    [false, true].flatMap((tabs, i) => [
      { side, slotWidth, tabs, entry: 'ramp' as const, stepdown: i === 0 ? 2 : 1.2 },
      { side, slotWidth, tabs, entry: 'plunge' as const, stepdown: i === 0 ? 7 : 2.5 },
    ]),
  ),
)
const name = (c: Case) =>
  `${c.side}, slot ${c.slotWidth}, ${c.entry}, ${c.tabs ? 'tabs' : 'no tabs'}, ${c.stepdown} mm steps`

/** The former order: with no material left between the part's bottom and the cut's, nothing holds. */
const former = (inp: RegionProfileInput): Toolpath =>
  generateRegionProfile(
    { ...inp, operation: { ...inp.operation, tabs: { ...inp.operation.tabs, lift: T } } },
    port,
  ).unwrap()

function regionCase(c: Case, chain: Loop) {
  const placed = placeLoops([chain], 20)
  const inp: RegionProfileInput = {
    planOperationId: 'op-profile',
    tool,
    cutting: cutting(tool, { stepdown: c.stepdown }),
    heights: HEIGHTS,
    stock: { ...placed.size, thickness: T },
    operation: {
      chain: placed.loops[0]!,
      closed: true,
      side: c.side,
      slotWidth: c.slotWidth,
      onZ: 0,
      depth: T,
      through: true,
      tabs: { positions: c.tabs ? [15, 60, 100] : [], width: 5, thickness: 2 },
    },
    strategy: {
      entry: c.entry,
      rampAngle: 3,
      breakthrough: 0.5,
      finishAllowance: 0.2,
      direction: 'climb',
      leadRadius: 2,
    },
    maxFeedRate: RATES,
  }
  return { inp, size: placed.size, chain: placed.loops[0]! }
}

/** The lowest cell (mm) the toolpath has cut when its last pass of `kind` ends. */
function lowestAfter(tp: Toolpath, size: { length: number; width: number }, kind: string): number {
  const last = tp.passes.findLastIndex((p) => p.kind === kind)
  const hm = new Heightmap(size.length, size.width, CELL)
  hm.sweep(tool, { ...tp, passes: tp.passes.slice(0, last + 1) }, CELL)
  return hm.z.reduce((m, z) => Math.min(m, z), 0)
}

/** Every rule of the new order; `wall`: a tool centre's distance to the part's wall. */
function check(
  tp: Toolpath,
  c: Case,
  size: { length: number; width: number },
  wall: (p: Vec2) => number,
  reference: Toolpath | undefined,
  nearTab: (p: Vec2) => boolean = () => false,
) {
  // the order: roughing, walls, through; nothing after
  const kinds = tp.passes.map((p) => p.kind).filter((k, i, all) => k !== all[i - 1])
  expect(kinds).toEqual(['rough', 'finish', 'through'])

  // while the walls are finished the floor is whole: the part is joined all round
  const floor = Math.min(...cuttingLevels(tp, 'finish'))
  expect(lowestAfter(tp, size, 'finish')).toBeCloseTo(floor, 9)
  expect(floor).toBeGreaterThanOrEqual(-T + HOLD_FLOOR - 1e-9)

  // the levels: no deeper than the stepdown, at most one more than before
  const levels = [...cuttingLevels(tp, 'rough'), ...cuttingLevels(tp, 'through')].sort(
    (a, b) => b - a,
  )
  const steep = levels.map((z, i) => (levels[i - 1] ?? 0) - z)
  expect(Math.max(...steep)).toBeLessThanOrEqual(c.stepdown + 1e-9)
  expect(levels.at(-1)).toBeCloseTo(BOTTOM, 9)

  // an outside profile: once the pass along the part has gone round, no pass comes near it again
  if (c.side === 'outside') {
    const last = tp.passes.at(-1)!
    let away = false
    for (const s of steps(tp)) {
      if (tp.passes[s.pass] !== last || s.move.kind === 'rapid') continue
      if (s.move.role !== 'cut') continue
      for (const p of samples(s, 0.5)) {
        const d = wall([p[0], p[1]])
        if (d > R + 1) away = true
        else if (away) expect.unreachable(`back at the part: ${d.toFixed(3)}`)
      }
    }
    expect(away).toBe(c.slotWidth > 8)
  }

  // no rapid near material, no level deeper than a stepdown
  expect(
    rapidClearance(
      tp,
      tool,
      size,
      {
        retractZ: HEIGHTS.retractHeight,
        vertical: SLOT_CLEARANCE,
        horizontal: HEIGHTS.retractHeight,
        radial: 0,
      },
      { cell: CELL },
    ),
  ).toEqual([])
  // (the laps meet the rounded corners' stock, and slivers stand beside a tab, as before)
  if (!c.tabs)
    expect(
      deepCuts(tp, tool, size, { stepdown: c.stepdown, finishRadial: 0 }, { cell: CELL }).filter(
        (x) => !x.startsWith('finish'),
      ),
    ).toEqual([])

  // the walls and the bottom are what the former order left (`tabs`: the tool centres' paths beside
  // a tab differ with the rings, and so do the rounded shoulders it leaves there)
  if (reference === undefined) return
  const ha = new Heightmap(size.length, size.width, CELL)
  const hb = new Heightmap(size.length, size.width, CELL)
  ha.sweep(tool, tp, CELL)
  hb.sweep(tool, reference, CELL)
  let differ = 0
  let shoulders = 0
  for (let k = 0; k < ha.z.length; k++) {
    if (Math.abs(ha.z[k]! - hb.z[k]!) <= 0.02) continue
    const p = ha.center(k % ha.nx, Math.floor(k / ha.nx))
    if (nearTab(p)) shoulders++
    else differ++
  }
  expect(differ * CELL * CELL).toBeLessThan(0.3)
  expect(shoulders * CELL * CELL).toBeLessThan(10)
}

describe('walls before the cut through (DF1213)', () => {
  describe('general loops', () => {
    it.each(CASES.map((c) => [name(c), c] as const))('%s', { timeout: 60_000 }, (_, c) => {
      const { inp, size, chain } = regionCase(c, bracket())
      check(
        generateRegionProfile(inp, port).unwrap(),
        c,
        size,
        (p) => port.distance([chain], p)!.distance,
        former(inp),
        // the shoulders reach the tool's radius past the tab, across the slot
        (p) =>
          inp.operation.tabs.positions.some((at) => {
            const q = chainPointAt(chain, at, true).unwrap().point
            return Math.hypot(p[0] - q[0], p[1] - q[1]) < c.slotWidth + R
          }),
      )
    })
  })

  describe('rectangles and circles', () => {
    const LOOP = rect(0, 0, 50, 40, 5)
    it.each(CASES.filter((c) => c.side !== 'on').map((c) => [name(c), c] as const))(
      '%s',
      { timeout: 60_000 },
      (_, c) => {
        const { size, chain } = regionCase({ ...c, tabs: false }, LOOP)
        const make = (lift: object): ProfileInput => {
          const base = profileInput(
            { ...size, thickness: T },
            {
              kind: 'profile',
              id: 'profile1',
              shape: {
                center: [size.length / 2, size.width / 2],
                contour: { kind: 'rectangle', length: 50, width: 40, cornerRadius: 5 },
              },
              side: c.side,
              slotWidth: c.slotWidth,
              tabs: { count: c.tabs ? 3 : 0, width: 5, thickness: 2, ...lift },
            } as never,
            tool,
          )
          return {
            ...base,
            cutting: { ...base.cutting, stepdown: c.stepdown },
            strategy: { ...base.strategy, entry: c.entry, finishAllowance: 0.2 },
          }
        }
        const tp = generateProfile(make({})).unwrap()
        // the former order: nothing left to hold; the lift would raise tabs (profile.test.ts has them)
        const reference = c.tabs ? undefined : generateProfile(make({ lift: T })).unwrap()
        check(tp, c, size, (p) => port.distance([chain], p)!.distance, reference)
      },
    )
  })

  it('a part whose bottom another setup cut up: the floor counts from there', () => {
    const c: Case = { side: 'outside', slotWidth: 6.4, entry: 'ramp', tabs: true, stepdown: 3 }
    const { inp } = regionCase(c, bracket())
    const lifted = {
      ...inp,
      operation: { ...inp.operation, tabs: { ...inp.operation.tabs, lift: 1.5 } },
    }
    const tp = generateRegionProfile(lifted, port).unwrap()
    expect(Math.min(...cuttingLevels(tp, 'finish'))).toBeCloseTo(-T + 1.5 + HOLD_FLOOR, 9)
  })

  it('cuts as before without walls, blind, or where the slot covers the opening', () => {
    const c: Case = { side: 'outside', slotWidth: 6.4, entry: 'ramp', tabs: false, stepdown: 2 }
    const kinds = (inp: RegionProfileInput) =>
      new Set(
        generateRegionProfile(inp, port)
          .unwrap()
          .passes.map((p) => p.kind),
      )
    const { inp } = regionCase(c, bracket())
    expect(kinds({ ...inp, strategy: { ...inp.strategy, finishAllowance: 0 } })).toEqual(
      new Set(['rough']),
    )
    expect(kinds({ ...inp, operation: { ...inp.operation, through: false, depth: 4 } })).toEqual(
      new Set(['rough', 'finish']),
    )
    const covering = regionCase({ ...c, side: 'inside', slotWidth: 14 }, rect(0, 0, 24, 20, 5))
    expect(kinds(covering.inp)).toEqual(new Set(['rough', 'finish']))
  })
})

describe('holdLevels', () => {
  const at = (stepdown: number, o: { top?: number; cleared?: boolean; lift?: number } = {}) =>
    holdLevels(o.top ?? 0, BOTTOM, stepdown, -T + (o.lift ?? 0), undefined, o.cleared)

  it('takes as many levels as before, the last one thin', () => {
    expect(at(2)).toEqual({ floor: -5.492, rough: expect.anything(), through: [BOTTOM] })
    expect(at(2)!.rough).toHaveLength(3)
    // 3 × 1.7 = 5.1: the full stepdown, the rest below
    expect(at(1.7)!.floor).toBeCloseTo(-5.1, 9)
    expect(at(1.7)!.rough).toHaveLength(3)
    expect(at(1.7)!.through).toEqual([BOTTOM])
  })

  it('one level gets a second, unless what is above it was cleared', () => {
    expect(at(7)).toEqual({ floor: -5.492, rough: [-5.492], through: [BOTTOM] })
    expect(at(7, { top: -4, cleared: true })).toEqual({ floor: -4, rough: [], through: [BOTTOM] })
  })

  it('a slightly thinner floor where that saves a level, never under 0.3 mm', () => {
    // 6.5 mm in levels of 0.95: 7; 0.508 + 0.5 would take 2 of them below the floor
    expect(at(0.95)!.floor).toBeCloseTo(-5.55, 9)
    expect(at(0.95)!.rough).toHaveLength(6)
    expect(at(0.95)!.through).toHaveLength(1)
    // 0.7: the floor would be 0.2
    expect(at(0.7)!.floor).toBeCloseTo(-5.492, 9)
    expect(at(0.7)!.through).toHaveLength(2)
  })

  it('thin material keeps half of it; none left keeps nothing', () => {
    expect(at(2, { top: -5.6 })!.floor).toBeCloseTo(-5.8, 9)
    expect(at(2, { top: -6 })).toBeUndefined()
    expect(at(2, { top: -4, lift: 2 })).toBeUndefined()
  })
})

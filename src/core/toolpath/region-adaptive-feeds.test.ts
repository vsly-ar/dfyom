// Spec: docs/plans/proposal-adaptive-clearing.md#ac3-implementation-notes (AC3): the feed per
// move from the measured engagement (raised in light cuts up to ×1.5 and the machine, lowered at
// loop corners over the limit), the entry at the slot feed, and offset rings in place of an
// adaptive pass (fallback, open sides, rest, the v0.1 generator) at the slot values.
import { describe, expect, it } from 'vitest'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { CuttingParams, Move, PocketStrategy, Toolpath } from './model'
import {
  engagementFeedFactor,
  FEED_FACTOR_STEP,
  FEED_RAISE_MAX,
  MOVE_GUARD_DEG,
  passSegDegrees,
} from './region-adaptive'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { placeLoops } from './testing/region-coverage'
import { offsetCutting } from './common'

const port = nodeRegion2d()
const T = endMill(6.35, 22)
const D = T.diameter
const FEED = 2000
const SLOT = { slotFeedRate: 1300, slotPlungeRate: 300, slotStepdown: 0.5, slotStepover: 0.4 * D }

function input(
  o: { adaptive?: boolean; rated?: boolean; maxFeed?: number; restAfter?: boolean } = {},
): RegionPocketInput {
  const p = placeLoops([rect(0, 0, 40, 30, 4)])
  const region = port.normalise(p.loops).unwrap()
  const strategy: PocketStrategy = {
    entry: 'helix',
    helixDiameter: 0.8 * D,
    rampAngle: 3,
    finishAllowance: 0.2,
    finishStepdown: 4,
    direction: 'climb',
    ...(o.adaptive === false ? {} : { clearing: 'adaptive' as const }),
  }
  const base = cutting(T, { stepover: 0.12 * D, stepdown: 2, feedRate: FEED, plungeRate: 400 })
  const c: CuttingParams =
    o.rated === false
      ? base
      : {
          ...base,
          adaptive: { ...SLOT, ...(o.maxFeed === undefined ? {} : { maxFeed: o.maxFeed }) },
        }
  return {
    planOperationId: 'op-ac3',
    tool: T,
    cutting: c,
    heights: HEIGHTS,
    stock: { length: p.size.length, width: p.size.width, thickness: 20 },
    operation: {
      region,
      onZ: 0,
      depth: 4,
      ...(o.restAfter === true
        ? { restAfter: { radius: 6, cornerRadius: 0, wall: 0.2, floorDepth: 4 } }
        : {}),
    },
    strategy,
    maxFeedRate: RATES,
  }
}

const rough = (tp: Toolpath): Move[] =>
  tp.passes.filter((p) => p.kind === 'rough').flatMap((p) => p.moves)
const feeds = (ms: readonly Move[], role: string) =>
  ms
    .filter((m) => m.kind !== 'rapid' && m.kind !== 'drill' && m.role === role)
    .map((m) => (m as { feed: number }).feed)
const levels = (tp: Toolpath) =>
  new Set(
    rough(tp)
      .flatMap((m) =>
        m.kind !== 'drill' && m.kind !== 'rapid' && m.role === 'cut' ? [m.to[2]] : [],
      )
      .map((z) => z.toFixed(4)),
  ).size

describe('the feed per move (AC3)', () => {
  it('engagementFeedFactor holds the chip at the limit: raised in light cuts, lowered over it', () => {
    expect(engagementFeedFactor(40, 40)).toBe(1)
    expect(engagementFeedFactor(40 - MOVE_GUARD_DEG + 0.1, 40)).toBe(1)
    expect(engagementFeedFactor(0, 40)).toBe(FEED_RAISE_MAX)
    const mid = engagementFeedFactor(20, 40)
    expect(mid).toBeGreaterThan(1)
    expect(mid).toBeLessThanOrEqual(
      Math.sin((40 * Math.PI) / 180) / Math.sin(((20 + MOVE_GUARD_DEG) * Math.PI) / 180),
    )
    const over = engagementFeedFactor(65, 40)
    expect(over).toBeLessThan(1)
    expect(over).toBeLessThanOrEqual(
      Math.sin((40 * Math.PI) / 180) / Math.sin((65 * Math.PI) / 180),
    )
    for (const d of [0, 7, 19, 33, 52, 80, 120]) {
      const k = engagementFeedFactor(d, 40)
      expect(Math.abs(k / FEED_FACTOR_STEP - Math.round(k / FEED_FACTOR_STEP))).toBeLessThan(1e-9)
    }
  })

  it('passSegDegrees takes the largest reading along each fitted stretch', () => {
    const pts: [number, number][] = [0, 1, 2, 3, 4, 5, 6].map((x) => [x, 0])
    const deg = [0, 5, 10, 40, 10, 5, 0]
    const segs = [
      { kind: 'line' as const, from: [0, 0] as [number, number], to: [2, 0] as [number, number] },
      { kind: 'line' as const, from: [2, 0] as [number, number], to: [6, 0] as [number, number] },
    ]
    const out = passSegDegrees(pts, deg, segs)
    expect(out).toEqual([40, 40])
    const far = passSegDegrees(
      [0, 1, 2, 3, 4, 5, 6, 7, 8].map((x) => [x, 0] as [number, number]),
      [0, 0, 0, 0, 0, 0, 0, 30, 30],
      [
        { kind: 'line', from: [0, 0], to: [3, 0] },
        { kind: 'line', from: [3, 0], to: [8, 0] },
      ],
    )
    expect(far).toEqual([0, 30])
  })

  it('an adaptive pass: cut feeds within ×0.05–×1.5 and the machine; some raised; the helix at the slot feed', () => {
    const tp = generateRegionPocket(input({ maxFeed: 2600 }), port).unwrap()
    const cut = feeds(rough(tp), 'cut')
    expect(cut.length).toBeGreaterThan(0)
    for (const f of cut) {
      expect(f).toBeLessThanOrEqual(2600 + 1e-9)
      expect(f).toBeGreaterThanOrEqual(FEED * FEED_FACTOR_STEP - 1e-9)
    }
    expect(cut.some((f) => f > FEED)).toBe(true)
    expect(cut.filter((f) => f === FEED).length).toBeGreaterThan(0)
    // the helix bore (ramp moves) is a slot: at most the slot feed
    const ramps = feeds(rough(tp), 'ramp')
    expect(ramps.length).toBeGreaterThan(0)
    for (const f of ramps) expect(f).toBeLessThanOrEqual(SLOT.slotFeedRate + 1e-9)
    // at the adaptive depth: 2 levels in 4 mm
    expect(levels(tp)).toBe(2)
  })

  // AC4 (proposal § AC4 implementation notes): the measured engagement already holds the chip on
  // a pass's concave arcs, so DF220 A3 does not slow them again; unrated passes keep A3
  it('concave pass arcs keep the engagement feed when rated, A3 slows them when not (AC4)', () => {
    /** Cut arcs turning away from the material (climb: counter-clockwise) tighter than D. */
    const concave = (tp: Toolpath) => {
      const out: { feed: number }[] = []
      let at: readonly number[] = [0, 0, 0]
      for (const m of rough(tp)) {
        if (m.kind === 'arc' && m.role === 'cut' && !m.cw) {
          const r = Math.hypot(at[0]! - m.center[0], at[1]! - m.center[1])
          if (r < D) out.push({ feed: m.feed })
        }
        at = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
      }
      return out
    }
    const rated = concave(generateRegionPocket(input(), port).unwrap())
    expect(rated.filter((a) => a.feed >= FEED).length).toBeGreaterThan(0)
    const unrated = concave(generateRegionPocket(input({ rated: false }), port).unwrap())
    expect(unrated.length).toBeGreaterThan(0)
    for (const a of unrated) expect(a.feed).toBeLessThan(FEED)
  })

  it('not rated as adaptive (AC1/AC2 inputs): never above the feed, as before', () => {
    const tp = generateRegionPocket(input({ rated: false }), port).unwrap()
    expect(Math.max(...feeds(rough(tp), 'cut'))).toBe(FEED)
  })

  it('offset rings in place of an adaptive pass run at the slot values', () => {
    for (const tp of [
      generateRegionPocket(input({ adaptive: false }), port).unwrap(),
      generateRegionPocket(input({ restAfter: true }), port).unwrap(),
    ]) {
      for (const f of feeds(rough(tp), 'cut'))
        expect(f).toBeLessThanOrEqual(SLOT.slotFeedRate + 1e-9)
      // at the slot stepdown: 8 levels in 4 mm
      expect(levels(tp)).toBeGreaterThanOrEqual(8)
    }
    const c = offsetCutting(input().cutting)
    expect(c).toMatchObject({
      feedRate: 1300,
      stepdown: 0.5,
      stepover: SLOT.slotStepover,
      plungeRate: 300,
    })
    expect(c.adaptive).toBeUndefined()
  })
})

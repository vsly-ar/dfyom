/**
 * DF165: feed by engagement. The factor's bounds, and representative geometry: a slot into a
 * pocket, stepover clearing, a profile's finishing walls with light engagement and their
 * corners, the machine cap and the minimum piece length.
 * Doc: docs/architecture/feeds-speeds.md#feed-by-engagement-hardening-df165
 */
import { describe, expect, it } from 'vitest'
import type { AnalyticContour as Contour } from '../geometry/model'
import {
  engagementDeg,
  engagementFactor,
  engagementFeedApplies,
  engagementFeeds,
  FEED_RAISE_MAX,
  MOVE_GUARD_DEG,
} from './engagement-feed'
import { FEED_RAISE_MAX as AC3_RAISE_MAX, MOVE_GUARD_DEG as AC3_GUARD } from './region-adaptive'
import type {
  ArcMove,
  LineMove,
  Move,
  Pass,
  PocketOperation,
  ProfileOperation,
  Toolpath,
  Vec3,
} from './model'
import { generateRequest } from './request'
import { cutting, endMill, pocketInput, profileInput } from './testing/fixtures'
import { feedLength } from './stats'

const D = 6
const tool = endMill(D)
const F = 1200

/** A fed line pass at z from `pts` (the first point reached by a rapid). */
function linePass(pts: readonly [number, number][], z: number, feed = F): Pass {
  const moves: Move[] = [{ kind: 'rapid', to: [pts[0]![0], pts[0]![1], z], role: 'approach' }]
  for (const p of pts.slice(1)) moves.push({ kind: 'line', to: [p[0], p[1], z], feed, role: 'cut' })
  return { kind: 'rough', moves }
}

/** The cutting moves with their start and length. */
function cuts(passes: readonly Pass[]): { from: Vec3; m: LineMove | ArcMove; len: number }[] {
  const out: { from: Vec3; m: LineMove | ArcMove; len: number }[] = []
  let at: Vec3 | undefined
  for (const p of passes)
    for (const m of p.moves) {
      const from = at
      at = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
      if (from === undefined || (m.kind !== 'line' && m.kind !== 'arc') || m.role !== 'cut')
        continue
      out.push({ from, m, len: feedLength(from, m) })
    }
  return out
}

describe('the factor', () => {
  it('shares its raise cap and guard with AC3', () => {
    expect(FEED_RAISE_MAX).toBe(AC3_RAISE_MAX)
    expect(MOVE_GUARD_DEG).toBe(AC3_GUARD)
  })

  it('a slot keeps its feed; lighter engagement raises it up to ×1.5; never on a light rating', () => {
    expect(engagementFactor(90, 90, 90)).toBe(1)
    expect(engagementFactor(80, 78, 90)).toBe(1)
    // φ 30° (+4° guard): 1/sin 34° = 1.79 → 1.5
    expect(engagementFactor(30, 30, 90)).toBe(1.5)
    // φ 50° + 4°: 1/sin 54° = 1.236 → 1.2
    expect(engagementFactor(50, 50, 90)).toBe(1.2)
    // air: the cap
    expect(engagementFactor(0, 0, 90)).toBe(1.5)
    // a finishing rating (21°) is only ever slowed
    expect(engagementFactor(5, 5, 21)).toBe(1)
  })

  it('slows a stretch engaged beyond its rating, with a dead band', () => {
    const r = engagementDeg(0.2, D) // ≈ 21°
    expect(engagementFactor(60, 60, r)).toBe(0.4) // sin 21/sin 60 = 0.41
    expect(engagementFactor(22, 22, r)).toBe(1) // 0.96: dead band
  })

  it('applies to offset facing, pockets and profiles with a calculated or preset feed', () => {
    const base = {
      kind: 'pocket',
      toolType: 'flatEndMill',
      feedSource: 'calculator',
      locked: false,
    }
    expect(engagementFeedApplies(base)).toBe(true)
    expect(engagementFeedApplies({ ...base, clearing: 'adaptive' })).toBe(false)
    expect(engagementFeedApplies({ ...base, feedSource: 'override' })).toBe(false)
    expect(engagementFeedApplies({ ...base, feedSource: 'strategy' })).toBe(false)
    expect(engagementFeedApplies({ ...base, locked: true })).toBe(false)
    expect(engagementFeedApplies({ ...base, toolType: 'ballEndMill' })).toBe(false)
    expect(engagementFeedApplies({ ...base, kind: 'line' })).toBe(false)
    expect(engagementFeedApplies({ ...base, kind: 'facing', feedSource: 'preset' })).toBe(true)
  })
})

describe('measured engagement on straight cuts', () => {
  const stock = { length: 100, width: 100, thickness: 10 }
  it('a full-width slot never feeds faster', () => {
    const out = engagementFeeds(
      [
        linePass(
          [
            [10, 50],
            [90, 50],
          ],
          -2,
        ),
      ],
      [{ rated: 90 }],
      {
        tool,
        stock,
      },
    )
    for (const c of cuts(out)) expect(c.m.feed).toBe(F)
  })

  it.each([0.1, 0.2, 0.3, 0.45])(
    'a pass beside a slot at stepover %s D: raised by the analytic factor at most',
    (k) => {
      const ae = k * D
      const slot = linePass(
        [
          [10, 50],
          [90, 50],
        ],
        -2,
      )
      const side = linePass(
        [
          [10, 50 + ae],
          [90, 50 + ae],
        ],
        -2,
      )
      const out = engagementFeeds([slot, side], [{ rated: 90 }, { rated: 90 }], { tool, stock })
      const phi = engagementDeg(ae, D)
      // the raise never exceeds the analytic one at the true engagement (+ the guard)
      const most = Math.min(1.5, 1 / Math.sin(((phi + 4) * Math.PI) / 180))
      const side2 = cuts([out[1]!])
      for (const c of side2) expect(c.m.feed).toBeLessThanOrEqual(F * most + 1e-6)
      // raised where the grid's bounds and the guard leave room (φ 37° and 53°; not 66° and 84°)
      if (k <= 0.2) expect(Math.max(...side2.map((c) => c.m.feed))).toBeGreaterThan(F)
      else expect(Math.max(...side2.map((c) => c.m.feed))).toBe(F)
      // the pass's end meets the uncut stock ahead: its last piece keeps F
      expect(side2.at(-1)!.m.feed).toBe(F)
      // the slot itself unchanged
      for (const c of cuts([out[0]!])) expect(c.m.feed).toBe(F)
    },
  )

  it('caps the raised feed at the machine X/Y max feed', () => {
    const slot = linePass(
      [
        [10, 50],
        [90, 50],
      ],
      -2,
    )
    const side = linePass(
      [
        [10, 50.6],
        [90, 50.6],
      ],
      -2,
    )
    const out = engagementFeeds([slot, side], [{ rated: 90 }, { rated: 90 }], {
      tool,
      stock,
      maxFeed: 1300,
    })
    const feeds = cuts([out[1]!]).map((c) => c.m.feed)
    expect(Math.max(...feeds)).toBe(1300)
  })

  it('keeps pieces at least max(1 mm, R) long, one F per piece, the geometry unchanged', () => {
    const slot = linePass(
      [
        [10, 50],
        [90, 50],
      ],
      -2,
    )
    const side = linePass(
      [
        [10, 51.2],
        [90, 51.2],
      ],
      -2,
    )
    const out = engagementFeeds([slot, side], [{ rated: 90 }, { rated: 90 }], { tool, stock })
    const pieces = cuts([out[1]!])
    expect(pieces.length).toBeGreaterThan(1)
    for (const p of pieces.slice(0, -1)) expect(p.len).toBeGreaterThanOrEqual(3 - 1e-6)
    expect(pieces.reduce((a, p) => a + p.len, 0)).toBeCloseTo(80, 6)
    for (let i = 1; i < pieces.length; i++)
      expect(pieces[i]!.m.feed).not.toBe(pieces[i - 1]!.m.feed)
    expect(pieces.at(-1)!.m.to).toEqual([90, 51.2, -2])
  })

  it('a pass without a rating only cuts the material, and the ball end mill is left alone', () => {
    const slot = linePass(
      [
        [10, 50],
        [90, 50],
      ],
      -2,
    )
    const side = linePass(
      [
        [10, 51.2],
        [90, 51.2],
      ],
      -2,
    )
    const out = engagementFeeds([slot, side], [undefined, undefined], { tool, stock })
    expect(out).toEqual([slot, side])
    const ball = { ...endMill(D), type: 'ballEndMill' as const, cornerRadius: 3 }
    const out2 = engagementFeeds([slot, side], [{ rated: 90 }, { rated: 90 }], { tool: ball })
    expect(out2).toEqual([slot, side])
  })

  it('outside the stock footprint there is no material: a row past the edge is air', () => {
    const row = linePass(
      [
        [-20, 50],
        [-5, 50],
      ],
      -1,
    )
    const out = engagementFeeds([row], [{ rated: 90 }], { tool, stock })
    expect(cuts(out).every((c) => c.m.feed === F * 1.5)).toBe(true)
    // without the stock: material everywhere, a slot
    const all = engagementFeeds([row], [{ rated: 90 }], { tool })
    expect(cuts(all).every((c) => c.m.feed === F)).toBe(true)
  })
})

/** The request's toolpath with and without the rating. */
function both(make: (rated: boolean) => Parameters<typeof generateRequest>[0]): {
  on: Toolpath
  off: Toolpath
} {
  return {
    on: generateRequest(make(true)).unwrap(),
    off: generateRequest(make(false)).unwrap(),
  }
}

/** Pairs each cutting move of `on` with the `off` move whose path contains it (feeds compared). */
function feedRatio(on: Toolpath, off: Toolpath): { ratio: number; from: Vec3; len: number }[] {
  const a = cuts(on.passes)
  const b = cuts(off.passes)
  // pieces split from one move end where the move ends: walk both
  const out: { ratio: number; from: Vec3; len: number }[] = []
  let j = 0
  let rest = b[0]?.len ?? 0
  for (const c of a) {
    const base = b[j]!
    out.push({ ratio: c.m.feed / base.m.feed, from: c.from, len: c.len })
    rest -= c.len
    if (rest <= 1e-6) {
      j++
      rest = b[j]?.len ?? 0
    }
  }
  return out
}

describe('generated passes', () => {
  const stock = { length: 60, width: 40, thickness: 20 }
  const rect = (length: number, width: number, cornerRadius: number): Contour => ({
    kind: 'rectangle',
    length,
    width,
    cornerRadius,
  })

  it('a slot into a pocket: the slot keeps its feed, the wider pocket rings are raised only where light', () => {
    // a 40 × 6.4 slot-like pocket (AD3: the slot, once a level) and a 40 × 20 pocket at 0.25 D
    // stepover
    for (const w of [6.4, 20]) {
      const op: PocketOperation = {
        kind: 'pocket',
        id: 'p1',
        onZ: 0,
        shape: { center: [30, 20], contour: rect(40, w, 0) },
        depth: 3,
        floorRadius: 0,
      }
      const { on, off } = both((rated) => ({
        kind: 'pocket',
        inputs: [
          pocketInput(stock, op, tool, {
            cutting: cutting(tool, {
              feedRate: F,
              stepover: 0.25 * D,
              ...(rated ? { engagementFeed: { rated: 90 } } : {}),
            }),
          }),
        ],
      }))
      const r = feedRatio(on, off)
      for (const x of r) expect(x.ratio).toBeLessThanOrEqual(1.5 + 1e-9)
      // never below the old feed on a slot-rated pass
      for (const x of r) expect(x.ratio).toBeGreaterThanOrEqual(1 - 1e-9)
      expect(r.some((x) => x.ratio > 1)).toBe(w > 7)
      // the slot: the first cutting move of each level (after the ramp) keeps its feed
      const levels = new Map<number, number>()
      for (const x of r) if (!levels.has(x.from[2])) levels.set(x.from[2], x.ratio)
      if (w < 7) for (const v of levels.values()) expect(v).toBe(1)
      // the geometry is the same: total cutting length
      const len = (t: Toolpath) => cuts(t.passes).reduce((a, c) => a + c.len, 0)
      expect(len(on)).toBeCloseTo(len(off), 6)
      if (w > 7) expect(on.stats.estimatedSeconds).toBeLessThan(off.stats.estimatedSeconds)
      else expect(on.stats.estimatedSeconds).toBeCloseTo(off.stats.estimatedSeconds, 6)
    }
  })

  it('the first lap of a pocket (a slot round its entry) is never raised; the corners of the rings run slower than their straights', () => {
    const op: PocketOperation = {
      kind: 'pocket',
      id: 'p1',
      onZ: 0,
      shape: { center: [30, 20], contour: rect(40, 24, 0) },
      depth: 2,
      floorRadius: 0,
    }
    const { on, off } = both((rated) => ({
      kind: 'pocket',
      inputs: [
        pocketInput(stock, op, tool, {
          cutting: cutting(tool, {
            feedRate: F,
            stepover: 0.2 * D,
            stepdown: 2,
            ...(rated ? { engagementFeed: { rated: 90 } } : {}),
          }),
        }),
      ],
    }))
    const r = feedRatio(on, off)
    expect(r[0]!.ratio).toBe(1)
    // raised somewhere (0.2 D stepover: φ 53°)
    expect(Math.max(...r.map((x) => x.ratio))).toBeGreaterThan(1.05)
  })

  it('a profile finishing pass with light engagement keeps its feed on the walls, slows in concave corners', () => {
    const op: ProfileOperation = {
      kind: 'profile',
      id: 'pr1',
      shape: { center: [30, 20], contour: rect(30, 20, 0) },
      side: 'inside',
      slotWidth: 8,
      tabs: { count: 0, width: 4, thickness: 2 },
    }
    const finish = 600
    const finishRated = engagementDeg(0.2, D)
    const { on, off } = both((rated) => ({
      kind: 'profile',
      inputs: [
        profileInput({ length: 60, width: 40, thickness: 4 }, op, tool, {
          cutting: cutting(tool, {
            feedRate: F,
            finishFeedRate: finish,
            stepdown: 2,
            ...(rated ? { engagementFeed: { rated: 90, finishRated } } : {}),
          }),
        }),
      ],
    }))
    const fin = (t: Toolpath) => t.passes.filter((p) => p.kind === 'finish')
    expect(fin(on).length).toBeGreaterThan(0)
    const r = feedRatio({ ...on, passes: fin(on) }, { ...off, passes: fin(off) })
    // never raised
    for (const x of r) expect(x.ratio).toBeLessThanOrEqual(1 + 1e-9)
    // the straight walls (most of the length) keep their feed
    const total = r.reduce((a, x) => a + x.len, 0)
    const kept = r.filter((x) => x.ratio === 1).reduce((a, x) => a + x.len, 0)
    expect(kept / total).toBeGreaterThan(0.6)
    // the sharp inside corners are slowed
    expect(Math.min(...r.map((x) => x.ratio))).toBeLessThan(0.95)
    // the roughing (slot) passes: never above their feed
    const rough = (t: Toolpath) => t.passes.filter((p) => p.kind === 'rough')
    for (const x of feedRatio({ ...on, passes: rough(on) }, { ...off, passes: rough(off) }))
      expect(x.ratio).toBeGreaterThanOrEqual(1 - 1e-9)
  })
})

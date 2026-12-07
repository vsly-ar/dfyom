/**
 * DF220 A3 (AQ4): the concave-arc feed. Every arc with the material outside it (its centre on
 * the cleared side) and a tool-centre radius r < 2R feeds at `feed · r/(r + R)` (F13), at least
 * the plunge rate; every other arc and every line keeps its pass's feed.
 * Doc: docs/architecture/feeds-speeds.md#concave-arcs-hardening-df220-a3
 */
import { describe, expect, it } from 'vitest'
import type { AnalyticContour as Contour, Vec2 } from '../geometry/model'
import { regionContains } from '../geometry/2d/measure'
import type { Loop } from '../geometry/2d/model'
import { bulgeLoop, circle, hole, rect as rect2d } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { CuttingParams, Move, Toolpath } from './model'
import { concaveArcFeed, type Seg } from './path'
import { generatePocket } from './pocket'
import { generateProfile } from './profile'
import { generateRegionPocket } from './region-pocket'
import { generateRegionProfile } from './region-profile'
import { ENGAGEMENT_FACTOR_STEP } from './wall-engagement'
import { cutting, endMill, HEIGHTS, pocketInput, profileInput, RATES } from './testing/fixtures'

const D6 = endMill(6)
const R = 3
/** Rough 1200, finish 900, plunge 100: the floor binds only on tiny arcs. */
const CUT: CuttingParams = { ...cutting(D6), plungeRate: 100, finishFeedRate: 900 }
const port = nodeRegion2d()

type Arc = Extract<Move, { kind: 'arc' }>
const radius = (m: Arc) => Math.hypot(m.to[0] - m.center[0], m.to[1] - m.center[1])
const SLOWED = new Set(['cut', 'leadIn', 'leadOut', 'ramp'])

/**
 * Independent oracle: `concave(centre)` says whether an arc's centre lies on the cleared side
 * (inside the pocket, outside the part). Arcs fed on a pass (`cut`, leads, ramps) feed the
 * pass's feed × r/(r + R), floored at the plunge rate, when concave and r < D; all others the
 * pass's feed. Links keep it. Returns the counts of slowed and kept arcs.
 */
function expectConcaveFeeds(
  tp: Toolpath,
  concave: (c: Vec2) => boolean,
): { slowed: number; kept: number } {
  let slowed = 0
  let kept = 0
  for (const pass of tp.passes) {
    const base = pass.kind === 'finish' ? CUT.finishFeedRate! : CUT.feedRate
    for (const m of pass.moves) {
      if (m.kind !== 'arc' || !SLOWED.has(m.role)) continue
      const r = radius(m)
      // DF241: a finishing ring's piece may run at a factor k of its feed where the engagement
      // rises (a multiple of ENGAGEMENT_FACTOR_STEP; the A3 rule and its floor scaled by k)
      const k = (expected: number) => {
        if (pass.kind !== 'finish' || m.role !== 'cut') return 1
        const f = m.feed / expected
        expect(f).toBeLessThanOrEqual(1 + 1e-9)
        const q = Math.round(f / ENGAGEMENT_FACTOR_STEP) * ENGAGEMENT_FACTOR_STEP
        return Math.abs(f - q) < 1e-6 ? q : 1
      }
      if (concave(m.center) && r < D6.diameter - 1e-9) {
        const expected = Math.max((base * r) / (r + R), CUT.plungeRate)
        expect(m.feed, `arc r ${r} at ${m.center.join(', ')}`).toBeCloseTo(
          expected * k(expected),
          6,
        )
        slowed++
      } else if (m.feed === base) kept++
      else if (pass.kind === 'finish' && m.role === 'cut') expect(k(base)).toBeLessThan(1)
      // the entry helix of a pocket keeps its own F13 feed (DF166), the same rule
      else expect(m.feed).toBeCloseTo(Math.max((base * r) / (r + R), CUT.plungeRate), 6)
    }
  }
  return { slowed, kept }
}

describe('concaveArcFeed (DF220 A3)', () => {
  const arcs = { diameter: 6, floor: 100 }
  const ccw = (r: number): Seg => ({ kind: 'arc', center: [0, 0], radius: r, start: 0, sweep: 1 })
  const cwArc = (r: number): Seg => ({ ...ccw(r), sweep: -1 }) as Seg
  it('slows an arc turning away from the material by r/(r + R)', () => {
    // material on the right, a counter-clockwise arc: its centre on the left (the cleared side)
    expect(concaveArcFeed(ccw(1.5), false, 1200, arcs)).toBeCloseTo((1200 * 1.5) / 4.5, 9)
    // conventional: material on the left, a clockwise arc
    expect(concaveArcFeed(cwArc(1.5), true, 1200, arcs)).toBeCloseTo(400, 9)
  })
  it('keeps the feed with the material inside the arc, for r ≥ 2R and on lines', () => {
    expect(concaveArcFeed(cwArc(1.5), false, 1200, arcs)).toBe(1200)
    expect(concaveArcFeed(ccw(1.5), true, 1200, arcs)).toBe(1200)
    expect(concaveArcFeed(ccw(6), false, 1200, arcs)).toBe(1200)
    expect(concaveArcFeed({ kind: 'line', from: [0, 0], to: [1, 0] }, false, 1200, arcs)).toBe(1200)
  })
  it('floors at the plunge rate and never exceeds the feed', () => {
    expect(concaveArcFeed(ccw(0.1), false, 1200, arcs)).toBe(100)
    expect(concaveArcFeed(ccw(0.1), false, 80, arcs)).toBe(80)
  })
})

describe('v0.1 generators (DF220 A3)', () => {
  const stock = { length: 60, width: 40, thickness: 6 }
  const rect = (length: number, width: number, cornerRadius: number): Contour => ({
    kind: 'rectangle',
    length,
    width,
    cornerRadius,
  })
  /** Inside the l × w rectangle round (30, 20), grown by `eps` (a sharp corner is the part's). */
  const inRect = (c: Vec2, l: number, w: number, eps = 0) =>
    Math.abs(c[0] - 30) < l / 2 + eps && Math.abs(c[1] - 20) < w / 2 + eps

  it('a rounded-rectangle pocket with a tool just under its fillet: corners at the floor', () => {
    const op = {
      kind: 'pocket' as const,
      id: 'pocket1',
      onZ: 0,
      shape: { center: [30, 20] as Vec2, contour: rect(30, 20, 3.2) },
      depth: 2,
      floorRadius: 0,
    }
    for (const direction of ['climb', 'conventional'] as const) {
      const inp = pocketInput(stock, op, D6, { cutting: CUT })
      const tp = generatePocket({ ...inp, strategy: { ...inp.strategy, direction } }).unwrap()
      const { slowed } = expectConcaveFeeds(tp, (c) => inRect(c, 30, 20))
      expect(slowed).toBeGreaterThan(0)
      // the finishing ring's corners: tool-centre radius 0.2, 900 · 0.2/3.2 = 56 → the plunge rate,
      // with DF241's engagement factor on top (the corner engages far more than the wall)
      const finish = tp.passes.find((p) => p.kind === 'finish')!
      const corners = finish.moves.filter(
        (m): m is Arc => m.kind === 'arc' && m.role === 'cut' && Math.abs(radius(m) - 0.2) < 1e-6,
      )
      expect(corners).toHaveLength(4)
      for (const m of corners) expect(m.feed).toBeLessThan(100)
      // the leads (quarter arcs of R): half the finishing feed
      for (const m of finish.moves)
        if (m.kind === 'arc' && (m.role === 'leadIn' || m.role === 'leadOut'))
          expect(m.feed).toBeCloseTo(450, 6)
      // lines keep the pass feed, except where they lead into a corner (DF241: at most it)
      const lines = finish.moves.filter(
        (m): m is Extract<Move, { kind: 'line' }> => m.kind === 'line' && m.role === 'cut',
      )
      for (const m of lines) expect(m.feed).toBeLessThanOrEqual(900)
      expect(lines.some((m) => m.feed === 900)).toBe(true)
    }
  })

  it('an outside profile keeps its convex corners; an inside one slows its concave corners', () => {
    const shape = rect(30, 20, 3.2)
    const out = generateProfile(
      profileInput(
        stock,
        {
          kind: 'profile',
          id: 'p',
          shape: { center: [30, 20], contour: rect(30, 20, 0) },
          side: 'outside',
          slotWidth: 12,
          tabs: { count: 0, width: 4, thickness: 2 },
        },
        D6,
        { cutting: CUT },
      ),
    ).unwrap()
    const o = expectConcaveFeeds(out, (c) => !inRect(c, 30, 20, 1e-6))
    // the corners round the sharp part (tool-centre radius R, < D): the part inside them
    expect(o.kept).toBeGreaterThan(0)
    expect(o.slowed).toBeGreaterThan(0) // the leads
    const inside = generateProfile(
      profileInput(
        stock,
        {
          kind: 'profile',
          id: 'p',
          shape: { center: [30, 20], contour: shape },
          side: 'inside',
          slotWidth: 6,
          tabs: { count: 0, width: 4, thickness: 2 },
        },
        D6,
        { cutting: CUT },
      ),
    ).unwrap()
    const i = expectConcaveFeeds(inside, (c) => inRect(c, 30, 20))
    expect(i.slowed).toBeGreaterThan(4)
  })
})

describe('region generators (DF220 A3)', () => {
  it('a pocket with islands: slowed in its corners, not round the islands', () => {
    const loops: Loop[] = [
      rect2d(0, 0, 120, 80, 4),
      hole(circle(35, 40, 2)),
      hole(rect2d(70, 25, 30, 30, 4)),
    ]
    const region = port.normalise(loops).unwrap()
    const tp = generateRegionPocket(
      {
        planOperationId: 'op-pocket',
        tool: D6,
        cutting: CUT,
        heights: HEIGHTS,
        stock: { length: 300, width: 300, thickness: 20 },
        operation: { region, onZ: 0, depth: 2 },
        strategy: {
          entry: 'helix',
          helixDiameter: 4.8,
          rampAngle: 3,
          finishAllowance: 0.2,
          finishStepdown: 2,
          direction: 'climb',
        },
        maxFeedRate: RATES,
      },
      port,
    ).unwrap()
    const { slowed, kept } = expectConcaveFeeds(tp, (c) => regionContains(region, c))
    expect(slowed).toBeGreaterThan(0)
    // the rings round the Ø4 island (tool-centre radius 5 and 5.2, < D) keep their feed: the
    // material is inside them
    expect(kept).toBeGreaterThan(0)
  })

  it('a bracket profile: the notch slows outside, the corner slows inside', () => {
    const Q = Math.tan(Math.PI / 8)
    // r 4 corner arc round (50, 4) (convex) and a r 4 notch arc round (36, 40) (concave)
    const chain = bulgeLoop([
      [0, 0, 0],
      [50, 0, Q],
      [54, 4, 0],
      [54, 40, 0],
      [40, 40, -Q],
      [36, 36, 0],
      [0, 36, 0],
    ])
    const part = port.normalise([chain]).unwrap()
    for (const side of ['outside', 'inside'] as const) {
      const tp = generateRegionProfile(
        {
          planOperationId: 'op-profile',
          tool: D6,
          cutting: { ...CUT, stepdown: 2 },
          heights: HEIGHTS,
          stock: { length: 300, width: 300, thickness: 6 },
          operation: {
            chain,
            closed: true,
            side,
            slotWidth: 6,
            onZ: 0,
            depth: 6,
            through: true,
            tabs: { positions: [], width: 6, thickness: 2 },
          },
          strategy: {
            entry: 'ramp',
            rampAngle: 3,
            breakthrough: 0.5,
            finishAllowance: 0.2,
            direction: 'climb',
            leadRadius: 3,
          },
          maxFeedRate: RATES,
        },
        port,
      ).unwrap()
      // the part: inside the chain for an outside profile, outside it for an inside one
      const { slowed } = expectConcaveFeeds(
        tp,
        (c) => regionContains(part, c) === (side === 'inside'),
      )
      expect(slowed).toBeGreaterThan(0)
    }
  })
})

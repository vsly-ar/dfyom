/**
 * DF241: the walls pass's engagement-based feed. The engagement model against a brute-force
 * oracle (the arc of the tool circle in the material left by the roughing and not yet cut by the
 * finishing tool), the feed factor, and the user's aluminium pocket (Telegram 2026-12-07: "it
 * rushes into corners too fast"): a 40 × 30 R4 pocket 8 mm deep, Ø6 2F flat, 0.2 mm allowance,
 * the walls pass at 462.1 mm/min, 16 170 rpm on a 3020-class router.
 * Doc: docs/architecture/feeds-speeds.md#wall-corner-engagement-hardening-df241
 */
import { describe, expect, it } from 'vitest'
import { contourDistance } from '../geometry/contour'
import type { AnalyticContour as Contour, Vec2 } from '../geometry/model'
import type { Move } from './model'
import { segPoint, type Seg } from './path'
import { generatePocket } from './pocket'
import { segClosest } from './region-rings'
import { cutting, endMill, pocketInput } from './testing/fixtures'
import {
  engagedPieces,
  engagementAngle,
  engagementFactor,
  ENGAGEMENT_FACTOR_STEP,
} from './wall-engagement'

const deg = (r: number) => (r * 180) / Math.PI
const R = 3

/** The wall ring of a rounded rectangle pocket round the origin, climb (counter-clockwise). */
function wallRing(l: number, w: number, r: number): Seg[] {
  const hx = l / 2 - R
  const hy = w / 2 - R
  const rc = r - R
  const q = Math.PI / 2
  return [
    { kind: 'line', from: [-hx + rc, -hy], to: [hx - rc, -hy] },
    { kind: 'arc', center: [hx - rc, -hy + rc], radius: rc, start: -q, sweep: q },
    { kind: 'line', from: [hx, -hy + rc], to: [hx, hy - rc] },
    { kind: 'arc', center: [hx - rc, hy - rc], radius: rc, start: 0, sweep: q },
    { kind: 'line', from: [hx - rc, hy], to: [-hx + rc, hy] },
    { kind: 'arc', center: [-hx + rc, hy - rc], radius: rc, start: q, sweep: q },
    { kind: 'line', from: [-hx, hy - rc], to: [-hx, -hy + rc] },
    { kind: 'arc', center: [-hx + rc, -hy + rc], radius: rc, start: 2 * q, sweep: q },
  ]
}

const rect = (length: number, width: number, cornerRadius: number): Contour => ({
  kind: 'rectangle',
  length,
  width,
  cornerRadius,
})

/**
 * Oracle: walk the ring in 0.05 mm steps; at each position count the tool circle's points (0.5°)
 * that lie in the pocket, outside the roughing's sweep (its last ring grown by R) and outside the
 * finishing tool's discs over the last 2R of travel. Returns the largest arc (rad) per position.
 */
function oracle(
  ring: readonly Seg[],
  pocket: Contour,
  roughRing: Contour,
): { p: Vec2; phi: number }[] {
  const pts: Vec2[] = []
  for (const s of ring) {
    const len =
      s.kind === 'line'
        ? Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
        : s.radius * Math.abs(s.sweep)
    const n = Math.max(1, Math.ceil(len / 0.05))
    for (let i = 0; i < n; i++) pts.push(segPoint(s, i / n))
  }
  const material = (q: Vec2) => contourDistance(pocket, q) < 0 && contourDistance(roughRing, q) > R
  const out: { p: Vec2; phi: number }[] = []
  const back = Math.round((2 * R) / 0.05)
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!
    let n = 0
    for (let j = 0; j < 720; j++) {
      const t = (j * Math.PI) / 360
      const q: Vec2 = [p[0] + R * Math.cos(t), p[1] + R * Math.sin(t)]
      if (!material(q)) continue
      let cut = false
      for (let k = 1; k <= back && !cut; k += 2) {
        const b = pts[(i - k + pts.length) % pts.length]!
        cut = Math.hypot(q[0] - b[0], q[1] - b[1]) < R - 1e-9
      }
      if (!cut) n++
    }
    out.push({ p, phi: (n * Math.PI) / 360 })
  }
  return out
}

describe('engagementAngle and engagementFactor (DF241)', () => {
  it('a straight wall: acos(1 − a/R); 0.2 mm on Ø6 is 21.0°', () => {
    expect(deg(engagementAngle(0.2, R))).toBeCloseTo(21.04, 2)
    expect(deg(engagementAngle(3, R))).toBeCloseTo(90, 9)
    expect(engagementAngle(0, R)).toBe(0)
  })
  it('a concave arc engages more than a straight wall at the same gap', () => {
    // r = 1 (an R4 corner with Ø6): ρ = 3.8, cos θ = (3.8² − 1 − 9)/6
    expect(deg(engagementAngle(0.2, R, 1))).toBeCloseTo(deg(Math.acos((3.8 ** 2 - 10) / 6)), 9)
    expect(engagementAngle(0.2, R, 1)).toBeGreaterThan(engagementAngle(0.2, R))
    // a large arc tends to the straight wall
    expect(engagementAngle(0.2, R, 1e4)).toBeCloseTo(engagementAngle(0.2, R), 3)
  })
  it('keeps the chip: sin φw / sin φ, in steps, 1 up to a step thicker than the wall', () => {
    const w = engagementAngle(0.2, R)
    expect(engagementFactor(w, w)).toBe(1)
    expect(engagementFactor(w * 1.02, w)).toBe(1)
    expect(engagementFactor(Math.PI / 2, w)).toBeCloseTo(0.35, 9)
    expect(engagementFactor(Math.PI, w)).toBeCloseTo(0.35, 9)
    const k = engagementFactor((60 * Math.PI) / 180, w)
    expect(k * Math.sin(Math.PI / 3)).toBeLessThanOrEqual(Math.sin(w))
    expect(Math.round(k / ENGAGEMENT_FACTOR_STEP) * ENGAGEMENT_FACTOR_STEP).toBeCloseTo(k, 9)
  })
})

describe("the user's aluminium pocket corners (DF241)", () => {
  const pocket = rect(40, 30, 4)
  // the last roughing ring at R + 0.2, its corners rounded to 1.283 (DF220 A1's leftover cap)
  const rough = rect(40 - 6.4, 30 - 6.4, 1.283)
  const ring = wallRing(40, 30, 4)
  const pieces = engagedPieces(ring, {
    radius: R,
    allowance: 0.2,
    gap: (p) => contourDistance(rough, p),
    materialLeft: false,
  })

  it('the model covers the oracle: walls 21°, corners up to ≈ 62°', () => {
    const truth = oracle(ring, pocket, rough)
    const maxTrue = Math.max(...truth.map((x) => x.phi))
    const maxModel = Math.max(...pieces.map((x) => x.angle))
    expect(deg(maxTrue)).toBeGreaterThan(55)
    expect(deg(maxTrue)).toBeLessThan(65)
    expect(Math.abs(deg(maxModel) - deg(maxTrue))).toBeLessThan(4)
    // straight walls far from the corners: the wall's 21°
    const mid = truth.find((x) => Math.abs(x.p[0]) < 1e-9 && x.p[1] < 0)!
    expect(deg(mid.phi)).toBeCloseTo(21, 0)
    // every oracle position is covered by a piece at least as slow as its engagement asks
    const wall = engagementAngle(0.2, R)
    for (const x of truth) {
      const k = engagementFactor(x.phi, wall)
      if (k === 1) continue
      const near = pieces.filter((pc) => {
        const q = segPoint(pc.seg, segClosest(pc.seg, x.p))
        return Math.hypot(q[0] - x.p[0], q[1] - x.p[1]) < 1e-6
      })
      expect(Math.min(...near.map((pc) => pc.factor))).toBeLessThanOrEqual(k + 0.05 + 1e-9)
    }
  })

  it('the walls pass slows into each corner: corner chip = the wall chip, not 2.5 ×', () => {
    const tool = endMill(6)
    const op = {
      kind: 'pocket' as const,
      id: 'pocket1',
      onZ: 0,
      shape: { center: [50, 30] as Vec2, contour: pocket },
      depth: 8,
      floorRadius: 0,
    }
    const cut = cutting(tool, {
      spindleSpeed: 16170,
      feedRate: 410.7,
      plungeRate: 102.7,
      stepdown: 0.3,
      stepover: 2.4,
      finishFeedRate: 462.1,
    })
    const inp = pocketInput({ length: 100, width: 60, thickness: 12 }, op, tool, { cutting: cut })
    const tp = generatePocket({ ...inp, strategy: { ...inp.strategy, cornerRadius: 1.5 } }).unwrap()
    const finish = tp.passes.find((p) => p.kind === 'finish')!
    const cuts = finish.moves.filter(
      (m): m is Extract<Move, { kind: 'line' | 'arc' }> =>
        (m.kind === 'line' || m.kind === 'arc') && m.role === 'cut',
    )
    // the corner arcs (r 1): before DF241 at 462.1 · 1/4 = 115.5 (the edge at 462.1, chip 0.0127
    // mm at 62°); now × 0.4: 46.2 (the edge at 184.8, chip 0.0051 mm, the wall's)
    const arcs = cuts.filter((m) => m.kind === 'arc')
    expect(arcs).toHaveLength(4)
    for (const m of arcs) expect(m.feed).toBeCloseTo(46.2, 1)
    const n = 16170
    const z = 2
    const wallChip = (462.1 / (n * z)) * Math.sin(engagementAngle(0.2, R))
    const cornerChip = ((46.2 * 4) / (n * z)) * Math.sin((62.5 * Math.PI) / 180)
    expect(wallChip).toBeCloseTo(0.00513, 5)
    expect(cornerChip).toBeLessThanOrEqual(wallChip * 1.01)
    // the straight walls away from the corners keep the finishing feed
    expect(cuts.filter((m) => m.feed === 462.1).length).toBeGreaterThanOrEqual(4)
  })
})

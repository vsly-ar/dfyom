/**
 * Leads, links and U-turns (hardening DF220 A2): tangent quarter-arc leads inside the free
 * region, arc–line–arc ring links inside their corridor, facing U-turns within the travel.
 * Doc: docs/modes/plan-v0.1.md#leads-links-and-u-turns-df220-a2
 */
import { describe, expect, it } from 'vitest'
import { contourDistance, offsetContour } from '../geometry/contour'
import type { AnalyticContour as Contour, Vec2 } from '../geometry/model'
import { circle, hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Region } from '../geometry/2d/model'
import { generateFacing, uTurn, uTurnsFit } from './facing'
import { arcLeads, blendLink, blendPaths, tangentAt, tangentEnd, type Pose } from './leads'
import type { Move, PocketOperation, ProfileOperation, Toolpath } from './model'
import { segPoint, segsLength, ringSegs, type Seg } from './path'
import { generatePocket, inBand } from './pocket'
import { generateProfile } from './profile'
import { loopRing, pathInside } from './region-rings'
import { endMill, facingInput, pocketInput, profileInput } from './testing/fixtures'
import { steps } from './testing/oracles'

const port = nodeRegion2d()
const near = (a: Vec2, b: Vec2, tol = 1e-9) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1]
const end = (segs: readonly Seg[]) => segPoint(segs.at(-1)!, 1)
const start = (segs: readonly Seg[]) => segPoint(segs[0]!, 0)

/** Consecutive pieces meet and turn smoothly (tangent continuity). */
function expectSmooth(segs: readonly Seg[]) {
  for (let i = 1; i < segs.length; i++) {
    expect(near(end(segs.slice(0, i)), start(segs.slice(i)), 1e-7)).toBe(true)
    expect(dot(tangentEnd(segs[i - 1]!), tangentAt(segs[i]!))).toBeGreaterThan(1 - 1e-9)
  }
}

/** Points along every piece (n per piece, ends included). */
const along = (segs: readonly Seg[], n = 200): Vec2[] =>
  segs.flatMap((s) => Array.from({ length: n + 1 }, (_, k) => segPoint(s, k / n)))

const rectangle = (length: number, width: number, cornerRadius: number): Contour => ({
  kind: 'rectangle',
  length,
  width,
  cornerRadius,
})

describe('arcLeads', () => {
  // a 40 × 30 pocket's wall ring for a Ø6 tool (offset 3), counter-clockwise from wall[0]'s middle
  const shape = rectangle(40, 30, 4)
  const wall = offsetContour(shape, 3).unwrap()
  const rough = offsetContour(shape, 3.2).unwrap()
  const ring = ringSegs(shape, wall, [0, 0], 16, false)
  const free = inBand([0, 0], wall, undefined)
  const roughed = inBand([0, 0], rough, undefined)

  it('leads are quarter arcs of R, tangent to the ring, inside the free region, ends roughed', () => {
    const lead = arcLeads(ring, true, 3, free, 0.2, roughed)
    expect(lead.leadIn).toHaveLength(1)
    expect(lead.leadOut).toHaveLength(1)
    const [li, lo] = [lead.leadIn[0]!, lead.leadOut[0]!]
    expect(li.kind === 'arc' && li.radius === 3 && Math.abs(li.sweep) === Math.PI / 2).toBe(true)
    // the lead-in ends on the ring's start heading along it; the lead-out leaves it the same way
    expect(near(end(lead.leadIn), start(ring))).toBe(true)
    expect(dot(tangentEnd(li), tangentAt(ring[0]!))).toBeGreaterThan(1 - 1e-12)
    expect(near(start(lead.leadOut), end(ring))).toBe(true)
    expect(dot(tangentEnd(ring.at(-1)!), tangentAt(lo))).toBeGreaterThan(1 - 1e-12)
    for (const p of along([li, lo])) expect(free(p)).toBe(true)
    expect(roughed(lead.start)).toBe(true)
    expect(roughed(end(lead.leadOut))).toBe(true)
    expect(near(lead.start, start(lead.leadIn))).toBe(true)
  })

  it('shrinks the arc where R does not fit, else leads straight, else none', () => {
    // free region only 2 mm deep along the wall: R/2 = 1.5 fits
    const band = inBand([0, 0], wall, offsetContour(shape, 5).unwrap())
    const half = arcLeads(ring, true, 3, band, 0.2, roughed)
    expect(half.leadIn[0]!.kind === 'arc' && half.leadIn[0]!.radius === 1.5).toBe(true)
    // nothing roughed far enough in: straight leads of the allowance
    const straight = arcLeads(ring, true, 3, free, 0.2, () => false)
    expect(straight.leadIn).toEqual([{ kind: 'line', from: straight.start, to: start(ring) }])
    // wall[0]'s middle on the wall ring is (0, −12); the allowance in from it
    expect(near(straight.start, [0, -11.8], 1e-9)).toBe(true)
    expect(arcLeads(ring, true, 3, undefined, 0.2)).toEqual({
      start: start(ring),
      leadIn: [],
      ring,
      leadOut: [],
    })
  })
})

describe('blendLink', () => {
  // from a circle of radius 5 to one of 7 (counter-clockwise), both around the origin
  const inner = ringSegs(
    { kind: 'circle', radius: 10 },
    { kind: 'circle', radius: 5 },
    [0, 0],
    0,
    false,
  )
  const outer = ringSegs(
    { kind: 'circle', radius: 10 },
    { kind: 'circle', radius: 7 },
    [0, 0],
    0,
    false,
  )
  const from: Pose = { at: end(inner), t: tangentEnd(inner.at(-1)!) }
  const band = inBand([0, 0], { kind: 'circle', radius: 7 }, { kind: 'circle', radius: 5 })
  const inside = (segs: readonly Seg[]) => along(segs, 32).every(band)

  it('leaves tangent, arrives tangent on the next ring, stays in the band, keeps a whole lap', () => {
    const b = blendLink(from, outer, inside)!
    expect(b).toBeDefined()
    expect(near(start(b.link), from.at)).toBe(true)
    expect(dot(tangentAt(b.link[0]!), from.t)).toBeGreaterThan(1 - 1e-9)
    expectSmooth([...b.link, ...b.ring])
    expect(near(end(b.link), start(b.ring), 1e-7)).toBe(true)
    for (const p of along(b.link)) expect(band(p)).toBe(true)
    expect(segsLength(b.ring)).toBeCloseTo(segsLength(outer), 9)
    expect(near(end(b.ring), start(b.ring), 1e-9)).toBe(true)
    // no longer than the straight link plus the ring's advance (2ρ = 2 mm)
    expect(segsLength(b.link)).toBeLessThanOrEqual(2 + 2 + 1e-9)
  })

  it('keeps the straight link when no blend fits its corridor or the link is too short', () => {
    expect(blendLink(from, outer, () => false)).toBeUndefined()
    const close = ringSegs(
      { kind: 'circle', radius: 10 },
      { kind: 'circle', radius: 5.05 },
      [0, 0],
      0,
      false,
    )
    expect(blendLink(from, close, inside)).toBeUndefined()
  })

  it('every arc–line–arc path joins its poses tangentially, arcs at most 180°', () => {
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed / 2 ** 31)
    for (let i = 0; i < 200; i++) {
      const pose = (): Pose => {
        const a = rnd() * 2 * Math.PI
        return { at: [rnd() * 20 - 10, rnd() * 20 - 10], t: [Math.cos(a), Math.sin(a)] }
      }
      const a = pose()
      const b = pose()
      const r = 0.2 + rnd() * 3
      for (const segs of blendPaths(a, b, r)) {
        expect(near(start(segs), a.at, 1e-7)).toBe(true)
        expect(near(end(segs), b.at, 1e-7)).toBe(true)
        expect(dot(tangentAt(segs[0]!), a.t)).toBeGreaterThan(1 - 1e-7)
        expect(dot(tangentEnd(segs.at(-1)!), b.t)).toBeGreaterThan(1 - 1e-7)
        expectSmooth(segs)
        for (const s of segs)
          if (s.kind === 'arc') expect(Math.abs(s.sweep)).toBeLessThanOrEqual(Math.PI + 1e-9)
      }
    }
  })
})

describe('pathInside', () => {
  // a 40 × 30 region with a round island of radius 4 at (20, 15)
  const region: Region = {
    pieces: [{ outer: rect(0, 0, 40, 30), holes: [hole(circle(20, 15, 4))] }],
  }
  const rings = [loopRing(rect(0, 0, 40, 30)), loopRing(hole(circle(20, 15, 4)))]
  const arc = (center: Vec2, radius: number, start: number, sweep: number): Seg => ({
    kind: 'arc',
    center,
    radius,
    start,
    sweep,
  })

  it('accepts arcs and lines in the region, also along its boundary', () => {
    expect(pathInside(port, region, rings, [arc([20, 15], 6, 0, Math.PI)])).toBe(true)
    // along the island's boundary and touching the outer wall
    expect(pathInside(port, region, rings, [arc([20, 15], 4, 0, Math.PI)])).toBe(true)
    expect(pathInside(port, region, rings, [arc([5, 5], 5, Math.PI, Math.PI / 2)])).toBe(true)
  })

  it('refuses an arc through the island or out of the region, even between samples', () => {
    expect(pathInside(port, region, rings, [arc([20, 9], 3, 0, Math.PI)])).toBe(false)
    expect(pathInside(port, region, rings, [arc([20, 2], 3, Math.PI, Math.PI)])).toBe(false)
    // a shallow arc whose bulge pokes 0.01 mm into the island
    const r = 100
    const c: Vec2 = [20, 15 - 4 + 0.01 - r]
    const half = Math.asin(1 / r)
    expect(pathInside(port, region, rings, [arc(c, r, Math.PI / 2 - half, 2 * half)])).toBe(false)
  })
})

describe('facing U-turns (AQ5)', () => {
  it('a semicircle tangent to both rows, bulging the way the row ran', () => {
    const s = uTurn([50, 0], [50, 4], [1, 0])
    expect(s.kind === 'arc' && Math.abs(s.sweep) === Math.PI && s.radius === 2).toBe(true)
    expect(near(segPoint(s, 0), [50, 0], 1e-12)).toBe(true)
    expect(near(segPoint(s, 1), [50, 4], 1e-12)).toBe(true)
    expect(near(segPoint(s, 0.5), [52, 2], 1e-12)).toBe(true)
    expect(dot(tangentAt(s), [1, 0])).toBeGreaterThan(1 - 1e-12)
    expect(dot(tangentEnd(s), [-1, 0])).toBeGreaterThan(1 - 1e-12)
    const back = uTurn([0, 0], [0, 4], [-1, 0])
    expect(near(segPoint(back, 0.5), [-2, 2], 1e-12)).toBe(true)
  })

  it('only while the span plus one step fits the usable travel', () => {
    expect(uTurnsFit(290, 4, undefined)).toBe(true)
    expect(uTurnsFit(290, 4, 294)).toBe(true)
    expect(uTurnsFit(290, 4, 293.9)).toBe(false)
  })

  const linkArcs = (tp: Toolpath) =>
    tp.passes.flatMap((p) => p.moves).filter((m) => m.kind === 'arc' && m.role === 'link')
  const stock = { length: 60, width: 40, thickness: 10 }
  const tool = endMill(6)

  it('a zigzag facing turns on semicircles past the stock, else steps straight', () => {
    const input = facingInput(stock, tool)
    const tp = generateFacing(input).unwrap()
    const arcs = linkArcs(tp)
    expect(arcs.length).toBeGreaterThan(0)
    // every U-turn joins two row ends at the same X, one row step across
    for (const s of steps(tp).filter((x) => x.move.kind === 'arc')) {
      const m = s.move as Extract<Move, { kind: 'arc' }>
      expect(m.role).toBe('link')
      expect(Math.abs(m.center[0] - s.from[0])).toBeLessThan(1e-9)
      expect(Math.abs(m.to[0] - s.from[0])).toBeLessThan(1e-9)
      expect(Math.abs(s.from[1] - m.to[1])).toBeGreaterThan(1)
    }
    // a travel the bulge would leave: straight steps, as before
    const hi = Math.max(
      ...tp.passes.flatMap((p) => p.moves).map((m) => (m.kind === 'drill' ? 0 : m.to[0])),
    )
    const lo = Math.min(
      ...tp.passes.flatMap((p) => p.moves).map((m) => (m.kind === 'drill' ? 0 : m.to[0])),
    )
    const tight = generateFacing({ ...input, travel: [hi - lo + 0.1, 500] }).unwrap()
    expect(linkArcs(tight)).toEqual([])
    const roomy = generateFacing({ ...input, travel: [hi - lo + 10, 500] }).unwrap()
    expect(linkArcs(roomy).length).toBe(arcs.length)
    const oneWay = generateFacing(
      facingInput(stock, tool, { strategy: { ...input.strategy, pattern: 'oneWay' } }),
    ).unwrap()
    expect(linkArcs(oneWay)).toEqual([])
  })
})

describe('v0.1 pocket and profile', () => {
  const stock = { length: 60, width: 40, thickness: 20 }
  const tool = endMill(6)
  const moves = (tp: Toolpath) => tp.passes.flatMap((p) => p.moves)

  it('a pocket finishes with tangent arc leads and blends its ring links between the rings', () => {
    const op: PocketOperation = {
      kind: 'pocket',
      id: 'p',
      onZ: 0,
      shape: { center: [30, 20], contour: rectangle(40, 30, 4) },
      depth: 4,
      floorRadius: 0,
    }
    const input = pocketInput(stock, op, tool, {
      cutting: { spindleSpeed: 18000, feedRate: 1200, plungeRate: 300, stepdown: 2, stepover: 2.4 },
    })
    const tp = generatePocket(input).unwrap()
    const finish = tp.passes.find((p) => p.kind === 'finish')!.moves
    const leads = finish.filter(
      (m) => m.kind !== 'drill' && (m.role === 'leadIn' || m.role === 'leadOut'),
    )
    expect(leads.length).toBeGreaterThan(0)
    expect(leads.every((m) => m.kind === 'arc')).toBe(true)
    const links = moves(tp).filter((m) => m.kind === 'arc' && m.role === 'link')
    expect(links.length).toBeGreaterThan(0)
    // every link stays between the wall's tool centres and the pocket's centre (never outside)
    const wall = offsetContour(op.shape.contour, 3).unwrap()
    for (const s of steps(tp))
      if (s.move.kind !== 'rapid' && s.move.role === 'link')
        expect(contourDistance(wall, [s.move.to[0] - 30, s.move.to[1] - 20])).toBeLessThanOrEqual(
          1e-6,
        )
  })

  it('a profile blends its pass links and leads onto the part with arcs', () => {
    const op: ProfileOperation = {
      kind: 'profile',
      id: 'q',
      side: 'outside',
      slotWidth: 12,
      shape: { center: [30, 20], contour: rectangle(30, 20, 2) },
      tabs: { count: 0, width: 4, thickness: 1 },
    }
    const input = profileInput(stock, op, tool)
    const tp = generateProfile(input).unwrap()
    const finish = tp.passes.find((p) => p.kind === 'finish')!.moves
    expect(
      finish
        .filter((m) => m.kind !== 'drill' && m.role === 'leadIn')
        .every((m) => m.kind === 'arc'),
    ).toBe(true)
    expect(moves(tp).some((m) => m.kind === 'arc' && m.role === 'link')).toBe(true)
  })
})

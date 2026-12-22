// Stock model SM-13 (docs/architecture/stock-model.md#air-cut-trimming-sm-13): `trimAir` on a
// synthetic truth – a 100 × 60 stock whose middle 40 mm (x 30–70) an earlier cut lowered to
// −10 – and straight clearing rows at Z −2.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { simulateStock } from './simulate-stock'
import type { Move, Pass, Toolpath, Vec3 } from '../toolpath/model'
import { toolpathStats } from '../toolpath/stats'
import { segmentDistance } from '../plan/workholding/obstacles'
import {
  AIR_MARGIN_OTHER,
  AIR_MARGIN_XY,
  removalTouches,
  trimAir,
  trimRegion,
  undersideFrame,
  type AirTrimOptions,
} from './air-trim'
import { faceSetupFrame, type HeightField } from './query'

const STOCK = { length: 100, width: 60, thickness: 20 }
const CELL = 0.5
const FRAME = {
  origin: [0, 0, 20] as Vec3,
  u: [1, 0, 0] as Vec3,
  v: [0, 1, 0] as Vec3,
  n: [0, 0, 1] as Vec3,
}

/** The truth: 0 everywhere, `low` over x in [x0, x1]. */
const fieldOf = (x0?: number, x1?: number, low?: number) => field(x0, x1, low)
function field(x0 = 30, x1 = 70, low = -10): HeightField {
  const nu = STOCK.length / CELL
  const nv = STOCK.width / CELL
  const h = new Float32Array(nu * nv)
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const x = (i + 0.5) * CELL
      h[j * nu + i] = x > x0 && x < x1 ? low : 0
    }
  return { frame: FRAME, cell: CELL, nu, nv, origin: [0, 0], h, raw: false }
}

const MAX: Vec3 = [3000, 3000, 1000]

/** Rows along x at Z −2 from x 5 to 95, 6 mm apart, with fed links between them (a plunge from Z 1: less than R of it is air). */
function rows(kind: Pass['kind'] = 'rough', feed = 600): Toolpath {
  const moves: Move[] = [
    { kind: 'rapid', to: [5, 10, 1], role: 'traverse' },
    { kind: 'line', to: [5, 10, -2], feed: 200, role: 'plunge' },
  ]
  for (let k = 0; k < 4; k++) {
    const y = 10 + 6 * k
    const [a, b] = k % 2 === 0 ? [5, 95] : [95, 5]
    if (k > 0) moves.push({ kind: 'line', to: [a, y, -2], feed, role: 'link' })
    moves.push({ kind: 'line', to: [b, y, -2], feed, role: 'cut' })
  }
  moves.push({ kind: 'rapid', to: [5, 28, 5], role: 'retract' })
  const passes: Pass[] = [{ kind, moves }]
  return {
    planOperationId: 'op',
    tool: 't',
    spindleSpeed: 18000,
    passes,
    stats: toolpathStats(passes, MAX),
  }
}

const opts = (over: Partial<AirTrimOptions> = {}): AirTrimOptions => ({
  field: field(),
  stock: STOCK,
  tool: { diameter: 6, type: 'flatEndMill' },
  maxFeed: 3000,
  maxFeedRate: MAX,
  ...over,
})

const fed = (tp: Toolpath) =>
  tp.passes
    .flatMap((p) => p.moves)
    .filter(
      (m): m is Exclude<Move, { kind: 'rapid' | 'drill' }> => m.kind === 'line' || m.kind === 'arc',
    )

describe('trimAir (SM-13)', () => {
  it('each row stretch over the opening becomes one link at the machine feed', () => {
    const tp = rows()
    const t = trimAir(tp, opts())
    expect(t.trimmed).toBeDefined()
    expect(t.trimmed!.spans).toBe(4)
    expect(t.stats.estimatedSeconds).toBeLessThan(tp.stats.estimatedSeconds)
    expect(t.trimmed!.seconds).toBeCloseTo(tp.stats.estimatedSeconds - t.stats.estimatedSeconds, 9)
    // the air: x 30–70 less R + 1 mm + a cell each side
    const m = 3 + AIR_MARGIN_XY + CELL
    const links = fed(t).filter((x) => x.role === 'link' && x.feed === 3000)
    expect(links).toHaveLength(4)
    for (const l of links)
      expect([30 + m, 70 - m].some((x) => Math.abs(l.to[0] - x) <= 1)).toBe(true)
    expect(t.trimmed!.length).toBeGreaterThan(4 * (40 - 2 * m - 2))
    // the cuts left on the material stay at their feed and Z
    expect(
      fed(t)
        .filter((x) => x.role === 'cut')
        .every((x) => x.feed === 600 && x.to[2] === -2),
    ).toBe(true)
    // no Z change: nothing retracts
    expect(t.passes[0]!.moves.filter((x) => x.kind === 'rapid')).toHaveLength(2)
  })

  it('keeps the toolpath when nothing is air, or the opening is shallower than the margin', () => {
    const tp = rows()
    expect(trimAir(tp, opts({ field: field(30, 70, 0) }))).toBe(tp)
    // −2.4: within 0.5 mm below the tip
    expect(trimAir(tp, opts({ field: field(30, 70, -2.4) }))).toBe(tp)
    expect(trimAir(tp, opts({ field: field(30, 70, -2.6) })).trimmed).toBeDefined()
  })

  it('another setup: the larger margin, unless this setup alone proves the air (DF1179)', () => {
    const tp = rows()
    const own = trimAir(tp, opts())
    const other = trimAir(tp, opts({ margin: AIR_MARGIN_OTHER }))
    expect(other.trimmed!.length).toBeLessThanOrEqual(own.trimmed!.length - 4 * 2)
    // 0.6 mm below the tip is enough in this setup, not from another
    const shallow = field(30, 70, -2.6)
    expect(trimAir(tp, opts({ field: shallow, margin: AIR_MARGIN_OTHER }))).toBe(tp)
    const both = opts({ field: shallow, margin: AIR_MARGIN_OTHER, ownField: shallow })
    expect(trimAir(tp, both).trimmed).toEqual(trimAir(tp, opts({ field: shallow })).trimmed)
  })

  it('a part that may be loose: no link once the path may be cut through (DF1179)', () => {
    const tp = rows()
    // seen from below, z is reversed: the stock's underside at `z` reads as −z
    const below = (z: number): HeightField => {
      const f = field(30, 70, 0)
      return {
        ...f,
        frame: undersideFrame(FRAME),
        origin: [0, -STOCK.width],
        h: new Float32Array(f.nu * f.nv).fill(-z),
      }
    }
    expect(trimAir(tp, opts({ underside: below(-20) })).trimmed).toBeDefined()
    // a back faced to −2.4: the rows at −2 are within 0.5 mm and a cell of it
    expect(trimAir(tp, opts({ underside: below(-2.4) }))).toBe(tp)
    expect(trimAir(tp, opts({ underside: below(-3.1) })).trimmed).toBeDefined()
  })

  it('the truth from below reads the underside of the stock in that frame (DF1179)', () => {
    const stock = { length: 20, width: 12, thickness: 20 }
    const sim = expectOk(simulateStock({ stock, cell: 0.5, setups: [] }))
    const below = sim.model.heightField(undersideFrame(FRAME), { mode: 'upper' })!
    expect(below.origin[1]).toBeCloseTo(-12, 6)
    // at most a cell too deep, which `trimAir` takes off again
    for (const h of below.h) {
      expect(h).toBeGreaterThanOrEqual(20)
      expect(h).toBeLessThanOrEqual(20.5 + 1e-6)
    }
  })

  it('keeps a straight descent through air at its plunge rate when asked (DF1179)', () => {
    // down from Z 8 over the opening, then a row in it
    const moves: Move[] = [
      { kind: 'rapid', to: [50, 10, 8], role: 'traverse' },
      { kind: 'line', to: [50, 10, -2], feed: 200, role: 'plunge' },
      { kind: 'line', to: [50, 50, -2], feed: 600, role: 'cut' },
    ]
    const passes: Pass[] = [{ kind: 'rough', moves }]
    const tp = { ...rows(), passes, stats: toolpathStats(passes, MAX) }
    const down = (t: Toolpath) => fed(t).filter((m) => m.to[1] === 10)
    // without it, the descent joins the span's straight link
    expect(down(trimAir(tp, opts()))).toEqual([])
    const kept = trimAir(tp, opts({ keepDescents: true }))
    expect(kept.trimmed).toBeDefined()
    expect(down(kept)).toEqual([moves[1]])
  })

  it('trims only offset clearing with a flat or bull-nose end mill', () => {
    const fin = rows('finish')
    expect(trimAir(fin, opts())).toBe(fin)
    const tp = rows()
    expect(trimAir(tp, opts({ tool: { diameter: 6, type: 'ballEndMill' } }))).toBe(tp)
    const adaptive: Toolpath = { ...tp, passes: [{ ...tp.passes[0]!, engagement: [] as never }] }
    expect(trimAir(adaptive, opts())).toBe(adaptive)
  })

  it('a span shorter than the radius stays cut; off the stock is never air', () => {
    const tp = rows()
    // an opening of 2 R + 2 margins + 2 cells + 2 mm: under R of air
    const m = 3 + AIR_MARGIN_XY + CELL
    expect(trimAir(tp, opts({ field: field(50 - m - 1, 50 + m + 1) }))).toBe(tp)
    // the rows run past the stock (x −10 to 110) over a truth all air: the stretches beyond it
    // keep their feed
    const past: Toolpath = {
      ...tp,
      passes: [
        {
          kind: 'rough',
          moves: [
            { kind: 'rapid', to: [-10, 10, 1], role: 'traverse' },
            { kind: 'line', to: [-10, 10, -2], feed: 200, role: 'plunge' },
            { kind: 'line', to: [110, 10, -2], feed: 600, role: 'cut' },
          ],
        },
      ],
    }
    const withStats = { ...past, stats: toolpathStats(past.passes, MAX) }
    const t = trimAir(withStats, opts({ field: field(-1, 101) }))
    const cuts = fed(t).filter((x) => x.role === 'cut')
    expect(cuts.map((c) => Math.round(c.to[0]))).toEqual([0, 110])
  })

  it('is deterministic', () => {
    expect(JSON.stringify(trimAir(rows(), opts()))).toBe(JSON.stringify(trimAir(rows(), opts())))
  })

  it('never crosses workholding: a clamp on the cleared step keeps its margin', () => {
    // an earlier setup lowered x 20–80 to −10; a clamp sits on that step at x 45–55, y 25–35;
    // the ring at Z −2 goes round it (code review 2026-12-09)
    const moves: Move[] = [
      { kind: 'rapid', to: [40, 30, 1], role: 'traverse' },
      { kind: 'line', to: [40, 30, -2], feed: 200, role: 'plunge' },
      { kind: 'line', to: [40, 20, -2], feed: 600, role: 'cut' },
      { kind: 'line', to: [60, 20, -2], feed: 600, role: 'cut' },
      { kind: 'line', to: [60, 30, -2], feed: 600, role: 'cut' },
      { kind: 'line', to: [95, 30, -2], feed: 600, role: 'cut' },
      { kind: 'rapid', to: [95, 30, 5], role: 'retract' },
    ]
    const passes: Pass[] = [{ kind: 'rough', moves }]
    const tp: Toolpath = { ...rows(), passes, stats: toolpathStats(passes, MAX) }
    const clamp = {
      footprint: {
        kind: 'polygon' as const,
        points: [
          [45, 25],
          [55, 25],
          [55, 35],
          [45, 35],
        ] as [number, number][],
      },
      zMax: 5,
    }
    const workholding = { zones: [clamp], margin: 2, radius: 3 }
    const field = fieldOf(20, 80, -10)
    // without the clamp the ring's corner becomes one straight link through it
    const blind = trimAir(tp, opts({ field }))
    expect(crossesClamp(blind)).toBe(true)
    const t = trimAir(tp, opts({ field, workholding }))
    expect(crossesClamp(t)).toBe(false)
    // every fed move keeps R + the margin from the clamp, as the workholding check wants
    let pos: Vec3 = [40, 30, 1]
    for (const m of t.passes[0]!.moves) {
      if (m.kind === 'line' && m.to[2] < 0 && m.role === 'link') {
        const d = segmentDistance(clamp.footprint, [pos[0], pos[1]], [m.to[0], m.to[1]]).distance
        expect(d - 3).toBeGreaterThanOrEqual(2)
      }
      if (m.kind !== 'drill') pos = m.to
    }
  })
})

/** Whether a fed move below the clamp's top crosses x 42–58, y 22–38 (the clamp grown by R). */
function crossesClamp(tp: Toolpath): boolean {
  let pos: Vec3 = [0, 0, 0]
  for (const m of tp.passes[0]!.moves) {
    if (m.kind === 'line' && m.to[2] < 0)
      for (let t = 0; t <= 1; t += 0.01) {
        const x = pos[0] + (m.to[0] - pos[0]) * t
        const y = pos[1] + (m.to[1] - pos[1]) * t
        if (x > 42 && x < 58 && y > 22 && y < 38) return true
      }
    if (m.kind !== 'drill') pos = m.to
  }
  return false
}

describe('the early-out (trimRegion, removalTouches)', () => {
  const STOCK = { length: 100, width: 60, thickness: 20 }
  const cut = (z: number, x0 = 10, x1 = 90): Toolpath => {
    const moves: Move[] = [
      { kind: 'rapid', to: [x0, 30, 5], role: 'traverse' },
      { kind: 'line', to: [x0, 30, z], feed: 200, role: 'plunge' },
      { kind: 'line', to: [x1, 30, z], feed: 600, role: 'cut' },
      { kind: 'rapid', to: [x1, 30, 5], role: 'retract' },
    ]
    const passes: Pass[] = [{ kind: 'rough', moves }]
    return { ...rows(), passes, stats: toolpathStats(passes, MAX) }
  }
  const top = faceSetupFrame('+z', STOCK)
  const bottom = faceSetupFrame('-z', STOCK)

  it('an earlier cut over the region reaches it; one on the other face, or beside it, does not', () => {
    const region = trimRegion(cut(-2), 3 + AIR_MARGIN_XY + 1)!
    expect(region.lo[2]).toBeLessThan(-2)
    // the same face: a facing over the pocket
    expect(removalTouches(cut(-1), 3, top, top, STOCK, region)).toBe(true)
    // the bottom face 5 deep: its body runs out of the stock below, never up to Z −2
    expect(removalTouches(cut(-5), 3, bottom, top, STOCK, region)).toBe(false)
    // the bottom face through (−19): its tip reaches the top's Z −1, within the region
    expect(removalTouches(cut(-19), 3, bottom, top, STOCK, region)).toBe(true)
    // the same face, beside the region: no
    const beside = trimRegion(cut(-2, 10, 30), 3 + AIR_MARGIN_XY + 1)!
    expect(removalTouches(cut(-1, 60, 90), 3, top, top, STOCK, beside)).toBe(false)
    // rapids alone remove nothing
    const rapids: Toolpath = {
      ...rows(),
      passes: [{ kind: 'rough', moves: [{ kind: 'rapid', to: [50, 30, -1], role: 'traverse' }] }],
    }
    expect(removalTouches(rapids, 3, top, top, STOCK, region)).toBe(false)
  })
})

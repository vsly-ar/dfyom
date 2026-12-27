// Stock model SM-13 (docs/architecture/stock-model.md#air-cut-trimming-sm-13): `trimAir` on a
// synthetic truth – a 100 × 60 stock whose middle 40 mm (x 30–70) an earlier cut lowered to
// −10 – and straight clearing rows at Z −2.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { simulateStock } from './simulate-stock'
import type { Move, Pass, Toolpath, Vec3 } from '../toolpath/model'
import { toolpathStats } from '../toolpath/stats'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import type { SetupFrame } from './query'
import { endMill } from '../toolpath/testing/fixtures'
import { random as rng } from '../toolpath/testing/region-fixtures'
import { segmentDistance } from '../plan/workholding/obstacles'
import {
  AIR_MARGIN,
  AIR_MARGIN_OTHER,
  AIR_MARGIN_XY,
  mayHoldAir,
  reachOf,
  removalTouches,
  trimAir,
  trimRegion,
  undersideFrame,
  type AirMargin,
  type AirTrimOptions,
  type EarlierReach,
} from './air-trim'
import { faceSetupFrame, type HeightField } from './query'
import { mayHoldAirPlain } from './testing/air-question-oracle'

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
      (m): m is Exclude<Move, { kind: 'rapid' | 'drill' | 'dwell' }> =>
        m.kind === 'line' || m.kind === 'arc',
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

  it('keeps a straight descent through air at its plunge rate (DF1179, DF1218)', () => {
    // down from Z 8 over the opening, then a row in it
    const down = (role: 'plunge' | 'ramp' | 'cut', x = 50): Move => ({
      kind: 'line',
      to: [x, 10, -2],
      feed: 200,
      role,
    })
    for (const first of [down('plunge'), down('ramp'), down('cut'), down('ramp', 55)]) {
      const moves: Move[] = [
        { kind: 'rapid', to: [50, 10, 8], role: 'traverse' },
        first,
        { kind: 'line', to: [50, 50, -2], feed: 600, role: 'cut' },
      ]
      const passes: Pass[] = [{ kind: 'rough', moves }]
      const kept = trimAir({ ...rows(), passes, stats: toolpathStats(passes, MAX) }, opts())
      expect(kept.trimmed).toBeDefined()
      expect(fed(kept)[0]).toEqual(first)
    }
  })

  it('a helix through air becomes no straight descent (DF1218)', () => {
    // two turns of radius 4 from Z 0 to −2 over the opening, then on in it
    const turn = (z: number): Move => ({
      kind: 'arc',
      to: [54, 30, z],
      center: [50, 30],
      cw: false,
      feed: 300,
      role: 'ramp',
    })
    const moves: Move[] = [
      { kind: 'rapid', to: [54, 30, 0], role: 'traverse' },
      turn(-1),
      turn(-2),
      { kind: 'line', to: [54, 31, -2], feed: 600, role: 'cut' },
    ]
    const passes: Pass[] = [{ kind: 'rough', moves }]
    const t = trimAir({ ...rows(), passes, stats: toolpathStats(passes, MAX) }, opts())
    // the chord would fall 2 mm over 1 mm: the turns stay, at the link feed
    expect(fed(t).map((m) => [m.kind, m.role, m.feed])).toEqual([
      ['arc', 'link', 3000],
      ['arc', 'link', 3000],
      ['line', 'link', 3000],
    ])
    // a steep helix is a straight descent itself: only what follows it is linked
    const steep: Move = { ...turn(-2), to: [54, 30, -30] } as Move
    const deep: Pass[] = [
      { kind: 'rough', moves: [moves[0]!, steep, { ...moves[3]!, to: [54, 40, -30] } as Move] },
    ]
    const s = trimAir(
      { ...rows(), passes: deep, stats: toolpathStats(deep, MAX) },
      opts({ field: field(30, 70, -40) }),
    )
    expect(fed(s).map((m) => [m.role, m.feed])).toEqual([
      ['ramp', 300],
      ['link', 3000],
    ])
    // level turns are still cut short by one straight link
    const level: Pass[] = [
      {
        kind: 'rough',
        moves: moves.map((m) => (m.kind === 'drill' ? m : { ...m, to: [m.to[0], m.to[1], -2] })),
      },
    ]
    const flat = trimAir({ ...rows(), passes: level, stats: toolpathStats(level, MAX) }, opts())
    expect(fed(flat)).toEqual([{ kind: 'line', to: [54, 31, -2], feed: 3000, role: 'link' }])
  })

  it('a dwell stays, and the run it is in is not joined over it (DF1359)', () => {
    const tp = rows()
    const at = tp.passes[0]!.moves.findIndex((m) => m.kind === 'line' && m.role === 'cut') + 1
    const end = tp.passes[0]!.moves[at - 1]! as Extract<Move, { kind: 'line' }>
    const wait: Move = { kind: 'dwell', to: end.to, seconds: 0.3, role: 'plunge' }
    const passes: Pass[] = [{ kind: 'rough', moves: tp.passes[0]!.moves.toSpliced(at, 0, wait) }]
    const t = trimAir({ ...tp, passes, stats: toolpathStats(passes, MAX) }, opts())
    expect(t.trimmed).toBeDefined()
    const moves = t.passes[0]!.moves
    const k = moves.findIndex((m) => m.kind === 'dwell')
    expect(moves[k]).toEqual(wait)
    expect(moves[k - 1]).toMatchObject({ to: end.to })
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

describe('the second early-out (mayHoldAir)', () => {
  // random plans: cuts from above, below and the side before a clearing pass on the top
  const stock = { length: 60, width: 40, thickness: 20 }
  const setup = (direction: '+z' | '-z' | '+x', moves: Move[], id: string) => {
    const passes: Pass[] = [{ kind: 'rough', moves }]
    const toolpath: Toolpath = {
      planOperationId: id,
      tool: 't',
      spindleSpeed: 18000,
      passes,
      stats: toolpathStats(passes, MAX),
    }
    const tool = endMill(6)
    return { direction, rotation: 0 as const, toolpaths: [{ tool, toolpath }] }
  }
  const row = (rnd: () => number, w: number, h: number, depth: number): Move[] => {
    const [x0, y0] = [rnd() * w * 0.5, rnd() * h * 0.5]
    const [x1, y1] = [x0 + rnd() * w * 0.5, y0 + rnd() * h * 0.5]
    const moves: Move[] = [
      { kind: 'rapid', to: [x0, y0, 1], role: 'traverse' },
      { kind: 'line', to: [x0, y0, -depth], feed: 200, role: 'plunge' },
    ]
    for (let y = y0, k = 0; y <= y1; y += 4, k++) {
      const [a, b] = k % 2 === 0 ? [x0, x1] : [x1, x0]
      moves.push({ kind: 'line', to: [a, y, -depth], feed: 600, role: 'link' })
      moves.push({ kind: 'line', to: [b, y, -depth], feed: 600, role: 'cut' })
    }
    return moves
  }

  // a seeded property loop, 200 plans: 3 s alone
  it('says no only where the sweep finds nothing to trim', { tags: ['heavy'] }, () => {
    const rnd = rng(1179)
    let no = 0
    let trimmed = 0
    for (let n = 0; n < 200; n++) {
      const sides = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => {
        const d = (['+z', '+z', '-z', '+x'] as const)[Math.floor(rnd() * 4)]!
        const [w, h, t] = d === '+x' ? [40, 20, 60] : [60, 40, 20]
        return setup(d, row(rnd, w, h, rnd() * t * 0.9), `e${n}`)
      })
      const tp = setup('+z', row(rnd, 60, 40, rnd() * 15), 'op').toolpaths[0]!.toolpath
      // a third on a tilted plane, where the stock's own top slants
      const a = n % 3 === 0 ? 0.05 + rnd() * 0.6 : 0
      const flat = resolveSetupFrame({ direction: '+z', rotation: 0 }, stock).wcs
      const to: SetupFrame =
        a === 0
          ? flat
          : {
              origin: [0, 0, 20 - rnd() * 8],
              u: [Math.cos(a), 0, Math.sin(a)],
              v: [0, 1, 0],
              n: [-Math.sin(a), 0, Math.cos(a)],
            }
      // half with the +z cuts read apart at the smaller margin (DF1179)
      const near = sides.filter((s) => s.direction === '+z')
      const both = near.length > 0 && rnd() < 0.5
      const reading = (of: typeof sides, m: AirMargin) => ({
        cuts: of.map((s) => ({
          toolpath: s.toolpaths[0]!.toolpath,
          radius: 3,
          frame: resolveSetupFrame(s, stock).wcs,
        })),
        margin: m,
      })
      const margin = rnd() < 0.5 ? AIR_MARGIN : AIR_MARGIN_OTHER
      const model = expectOk(simulateStock({ stock, cell: 0.25, setups: sides })).model
      const field = model.heightField(to, { mode: 'upper' })!
      const nearModel = both
        ? expectOk(simulateStock({ stock, cell: 0.25, setups: near })).model
        : undefined
      const ownField = nearModel?.heightField(to, { mode: 'upper' })
      const got = trimAir(
        tp,
        opts({ field, stock, margin, ...(ownField === undefined ? {} : { ownField }) }),
      )
      const may = mayHoldAir(
        tp,
        3,
        both ? [reading(sides, margin), reading(near, AIR_MARGIN)] : [reading(sides, margin)],
        to,
        stock,
        trimRegion(tp, 3 + AIR_MARGIN_OTHER.xy + 1)!,
      )
      if (got.trimmed !== undefined) trimmed++
      if (!may) {
        no++
        expect(got, `plan ${n}`).toBe(tp)
      }
    }
    // both answers are common, so the property is not empty
    expect(no).toBeGreaterThan(50)
    expect(trimmed).toBeGreaterThan(10)
  })

  // DF1503: repeated paths are marked once. Helices, rows and drills on many levels in both orders,
  // tools of several sizes, copies, every side, tilted setups, turned WCS, one and two readings
  it('answers as the plain question that marks every move (DF1503)', { tags: ['heavy'] }, () => {
    const rnd = rng(1503)
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
    const box = { length: 60, width: 40, thickness: 20 }
    const some = (w: number, h: number, t: number): Move[] => {
      // a few far below the stock, where not even the tool's body reaches its top
      const down = rnd() < 0.05 ? 60 + rnd() * 60 : rnd() * t * 1.15
      const levels = 1 + Math.floor(rnd() * 8)
      // mostly level after level; at times from below up, uneven, above the stock, or crossing in Z
      const zs = Array.from({ length: levels }, (_, k) => 2 - ((down + 2) * (k + 1)) / levels)
      if (rnd() < 0.2) zs.reverse()
      if (rnd() < 0.2) zs.sort(() => rnd() - 0.5)
      const [x, y, r] = [rnd() * w, rnd() * h, 0.5 + rnd() * 8]
      const kind = pick(['helix', 'rows', 'drill', 'ramp'] as const)
      const moves: Move[] = [{ kind: 'rapid', to: [x + r, y, 2], role: 'traverse' }]
      const cw = rnd() < 0.5
      zs.forEach((z, k) => {
        if (kind === 'drill') {
          moves.push({
            kind: 'drill',
            at: [x, y],
            top: 1,
            bottom: z,
            retract: 2,
            cycle: 'simple',
            feed: 100,
          })
          return
        }
        if (kind === 'helix') {
          const before = k === 0 ? 2 : zs[k - 1]!
          const half = { kind: 'arc', center: [x, y], cw, feed: 300, role: 'cut' } as const
          moves.push({ ...half, to: [x - r, y, (before + z) / 2] })
          moves.push({ ...half, to: [x + r, y, z] })
          return
        }
        const other = kind === 'ramp' ? z - rnd() * 3 : z
        moves.push({ kind: 'line', to: [x + r, y, z], feed: 200, role: 'plunge' })
        moves.push({ kind: 'line', to: [x - r, y + r, other], feed: 600, role: 'cut' })
        moves.push({ kind: 'line', to: [x + r, y, z], feed: 600, role: 'link' })
      })
      return moves
    }
    const toolpathOf = (moves: Move[]): Toolpath => ({
      ...rows(),
      passes: [{ kind: 'rough', moves }],
    })
    const tilted = (): SetupFrame => {
      const a = 0.05 + rnd() * 0.6
      return {
        origin: [rnd() * 10, 0, 20 - rnd() * 8],
        u: [Math.cos(a), 0, Math.sin(a)],
        v: [0, 1, 0],
        n: [-Math.sin(a), 0, Math.cos(a)],
      }
    }
    const frame = (): SetupFrame =>
      rnd() < 0.15
        ? tilted()
        : resolveSetupFrame(
            {
              direction: pick(['+z', '+z', '+z', '-z', '-z', '+x', '-y'] as const),
              rotation: pick([0, 0, 90, 180, 270] as const),
            },
            box,
          ).wcs
    const count = { yes: 0, no: 0, marked: 0 }
    for (let n = 0; n < 1500; n++) {
      const cuts = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({
        toolpath: toolpathOf(some(60, 40, 20)),
        radius: pick([0.5, 1.5, 3, 6]),
        frame: frame(),
      }))
      // the same operation again, with the same or another tool
      if (rnd() < 0.4) cuts.push({ ...cuts[0]!, radius: pick([cuts[0]!.radius, 1.5]) })
      const to = rnd() < 0.6 ? cuts[0]!.frame : frame()
      const near = cuts.filter((c) => c.frame === to)
      const readings =
        near.length > 0 && rnd() < 0.5
          ? [
              { cuts: near, margin: AIR_MARGIN },
              { cuts, margin: AIR_MARGIN_OTHER },
            ]
          : [{ cuts, margin: pick([AIR_MARGIN, AIR_MARGIN_OTHER]) }]
      const tp = toolpathOf(row(rnd, 60, 40, rnd() * 15))
      const radius = pick([1, 3, 8])
      const region = trimRegion(tp, radius + AIR_MARGIN_OTHER.xy + 1)!
      const plain: EarlierReach[] = []
      for (const point of [false, true]) {
        plain.length = 0
        const want = mayHoldAirPlain(tp, radius, readings, to, box, region, { point }, (r) =>
          plain.push(r),
        )
        const got = mayHoldAir(tp, radius, readings, to, box, region, { point })
        expect(got, `plan ${n}`).toBe(want)
        if (want) count.yes++
        else count.no++
      }
      // not the answer alone: every cell
      readings.forEach((r, k) => {
        const got = reachOf(r.cuts, to, box, region)
        expect(got, `plan ${n}`).toEqual(plain[k])
        if (got?.up.some((z) => z !== got.up[0]) === true) count.marked++
      })
    }
    expect(count.yes).toBeGreaterThan(300)
    expect(count.no).toBeGreaterThan(300)
    expect(count.marked).toBeGreaterThan(50)
  })

  it('a run may join pieces proven by different readings', () => {
    // this setup cut x 4–38 to −2.6, an earlier one x 8–46 to −10; the row at −2 with R 12 is air
    // for less than R by the first (margin 1 / 0.5) and by the second (2.5 / 1), for more in all
    const floor = (x0: number, x1: number, z: number): Move[] => [
      { kind: 'rapid', to: [x0 + 3, 0, 1], role: 'traverse' },
      { kind: 'line', to: [x0 + 3, 0, z], feed: 200, role: 'plunge' },
      ...Array.from({ length: 41 }, (_, k) => k).flatMap((y, k): Move[] => {
        const [a, b] = k % 2 === 0 ? [x0 + 3, x1 - 3] : [x1 - 3, x0 + 3]
        return [
          { kind: 'line', to: [a, y, z], feed: 600, role: 'link' },
          { kind: 'line', to: [b, y, z], feed: 600, role: 'cut' },
        ]
      }),
    ]
    const near = setup('+z', floor(4, 38, -2.6), 'near')
    const other = setup('+z', floor(8, 46, -10), 'other')
    const tp = setup(
      '+z',
      [
        { kind: 'rapid', to: [1, 20, 1], role: 'traverse' },
        { kind: 'line', to: [1, 20, -2], feed: 200, role: 'plunge' },
        { kind: 'line', to: [55, 20, -2], feed: 600, role: 'cut' },
      ],
      'op',
    ).toolpaths[0]!.toolpath
    const to = resolveSetupFrame({ direction: '+z', rotation: 0 }, stock).wcs
    const truth = (setups: (typeof near)[]) =>
      expectOk(simulateStock({ stock, cell: 0.25, setups })).model.heightField(to, {
        mode: 'upper',
      })!
    const own = truth([near])
    const all = truth([near, other])
    const trim = (over: Partial<AirTrimOptions>) =>
      trimAir(tp, opts({ stock, tool: endMill(24), ...over })).trimmed?.spans
    expect(trim({ field: own, margin: AIR_MARGIN })).toBeUndefined()
    expect(trim({ field: all, margin: AIR_MARGIN_OTHER })).toBeUndefined()
    expect(trim({ field: all, margin: AIR_MARGIN_OTHER, ownField: own })).toBe(1)
    const reading = (of: (typeof near)[], margin: AirMargin) => ({
      cuts: of.map((s) => ({ toolpath: s.toolpaths[0]!.toolpath, radius: 3, frame: to })),
      margin,
    })
    const a = reading([near], AIR_MARGIN)
    const b = reading([near, other], AIR_MARGIN_OTHER)
    const may = (readings: (typeof a)[]) =>
      mayHoldAir(tp, 12, readings, to, stock, trimRegion(tp, 12 + AIR_MARGIN_OTHER.xy + 1)!)
    expect([may([a]), may([b]), may([a, b])]).toEqual([false, false, true])
  })
})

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

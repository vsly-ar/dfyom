// PW14 decorative finishes: the scallop formula, determinism from the seed, depth within min/max
// and never below the surface less the max depth (on the generator's moves and on the swept
// heightmap: the truth of what the toolpath removes), strokes inside the area, SM-11 metrics.
// PW15: spiral, radial, perlée and fluting: deterministic, the depth band, the truth, their
// layouts (constant pitch, rays never closer than half the pitch, spots covering, ramped flutes).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14, #implementation-pw15
import { describe, expect, it } from 'vitest'
import { line, type Region } from '../geometry/2d/model'
import {
  clipLine,
  contactRadius,
  flattenRegion,
  generateDecor,
  insideLoops,
  scallopHeight,
  scoopProfile,
  seedOf,
  stepoverForScallop,
  toolScallop,
  type DecorInput,
  type DecorStrategy,
} from './decorative'
import type { ToolpathTool, Vec2 } from './model'
import { pathMetrics } from './metrics'
import { perleeSpot, TEXTURE_LENGTH, TEXTURE_PITCH } from '../plan/passes/decor'
import { decorRelief, RELIEF_BUDGET, reliefPixels, shallowBoost } from './decor-relief'
import { simulateHeightmap } from './simulate'
import { bullNose, chamferMill, endMill } from './testing/fixtures'
import { decorPatternStrokes, radialRays, swirlSpot } from './decor-patterns'
import { polylineLength } from './decor-geometry'

const ball = (d: number): ToolpathTool => ({ ...bullNose(d, d / 2), type: 'ballEndMill' })

const rect = (x0: number, y0: number, x1: number, y1: number): Region => ({
  pieces: [
    {
      outer: {
        elements: [
          line([x0, y0], [x1, y0]),
          line([x1, y0], [x1, y1]),
          line([x1, y1], [x0, y1]),
          line([x0, y1], [x0, y0]),
        ],
      },
      holes: [],
    },
  ],
})

const STOCK = { length: 60, width: 50, thickness: 12 }
const SURFACE = -3

function input(s: Partial<DecorStrategy> & Pick<DecorStrategy, 'pattern'>, tool = ball(6)) {
  const strategy: DecorStrategy = {
    depthMax: 0.6,
    depthMin: 0.5,
    pitch: 2,
    angle: 0,
    seed: 42,
    strokeLength: 12,
    strokeMin: 0.6,
    overlap: 0.2,
    variation: 0.3,
    ...s,
  }
  const i: DecorInput = {
    planOperationId: 'pocket1_texture',
    tool,
    cutting: { spindleSpeed: 18000, feedRate: 1200, plungeRate: 300 },
    heights: { clearanceHeight: 10, retractHeight: 3 },
    stock: { length: STOCK.length, width: STOCK.width, thickness: STOCK.thickness },
    operation: { id: 'pocket1', surface: SURFACE, area: rect(13, 13, 47, 37) },
    strategy,
  } as DecorInput
  return i
}

const cuts = (i: DecorInput) =>
  generateDecor(i)
    .unwrap()
    .passes.flatMap((p) => p.moves)
    .filter((m) => m.kind === 'line' && (m.role === 'cut' || m.role === 'plunge'))

describe('scallop', () => {
  it('h = R − √(R² − (s/2)²) and its inverse', () => {
    expect(scallopHeight(3, 2)).toBeCloseTo(3 - Math.sqrt(8), 12)
    expect(stepoverForScallop(3, scallopHeight(3, 2))).toBeCloseTo(2, 9)
    expect(scallopHeight(3, 7)).toBe(3)
    // the generic tool profile agrees with the formula for a ball
    expect(toolScallop(ball(6), 2)).toBeCloseTo(scallopHeight(3, 2), 9)
  })
  it('contact radius of a ball and a V-bit', () => {
    expect(contactRadius(ball(6), 3)).toBeCloseTo(3, 6)
    expect(contactRadius(ball(6), 0.5)).toBeCloseTo(Math.sqrt(9 - 2.5 * 2.5), 6)
    const v = chamferMill(6, 90)
    expect(contactRadius(v, 1)).toBeCloseTo((v.tipDiameter ?? 0) / 2 + 1, 6)
  })
  it('seedOf is stable and bounded', () => {
    expect(seedOf('pocket1.texture')).toBe(seedOf('pocket1.texture'))
    expect(seedOf('pocket1.texture')).not.toBe(seedOf('pocket2.texture'))
    expect(seedOf('x')).toBeLessThan(1_000_000)
  })
})

describe('clipping', () => {
  it('clips a line to a region with a hole (even-odd)', () => {
    const r: Region = {
      pieces: [
        { outer: rect(0, 0, 10, 10).pieces[0]!.outer, holes: [rect(4, 4, 6, 6).pieces[0]!.outer] },
      ],
    }
    const loops = flattenRegion(r)
    const spans = clipLine(loops, [-1, 5], [1, 0])
    expect(spans.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)])).toEqual([
      [1, 5],
      [7, 11],
    ])
    expect(insideLoops(loops, [5, 5])).toBe(false)
    expect(insideLoops(loops, [2, 2])).toBe(true)
  })
})

describe.each(['texture', 'raster', 'crosshatch'] as const)('%s', (pattern) => {
  it('is reproducible: the same seed gives the same toolpath, another seed another one', () => {
    const a = JSON.stringify(generateDecor(input({ pattern })).unwrap())
    const b = JSON.stringify(generateDecor(input({ pattern })).unwrap())
    expect(a).toBe(b)
    const c = JSON.stringify(generateDecor(input({ pattern, seed: 7 })).unwrap())
    // a raster at 100 % min depth has no randomness: only jitter or texture depend on the seed
    expect(c === a).toBe(false)
  })

  it('cuts within min/max depth, never below the surface less the max depth, inside the area', () => {
    const i = input({ pattern })
    const loops = flattenRegion(i.operation.area)
    const moves = cuts(i)
    expect(moves.length).toBeGreaterThan(10)
    const deepest = Math.min(...moves.map((m) => (m.kind === 'line' ? m.to[2] : 0)))
    expect(deepest).toBeGreaterThanOrEqual(SURFACE - 0.6 - 1e-9)
    for (const m of moves) {
      if (m.kind !== 'line') continue
      expect(m.to[2]).toBeLessThanOrEqual(SURFACE + 1e-9)
      const q: Vec2 = [m.to[0], m.to[1]]
      // on the boundary or inside
      expect(insideLoops(loops, q) || clipLine(loops, [q[0] - 1e-6, q[1]], [1, 0]).length > 0).toBe(
        true,
      )
    }
    if (pattern !== 'texture') {
      // every raster row reaches at least its min depth
      const rows = moves.filter((m) => m.kind === 'line' && m.role === 'plunge')
      for (const m of rows)
        if (m.kind === 'line') expect(m.to[2]).toBeLessThanOrEqual(SURFACE - 0.3 + 1e-9)
    }
  })

  it('the truth: the swept stock is never below the surface less the max depth, nothing cut outside', () => {
    const i = input({ pattern })
    const tp = generateDecor(i).unwrap()
    // the pocket already cleared to the surface over the region grown by the tool radius
    const map = simulateHeightmap({
      stock: STOCK,
      cell: 0.25,
      setups: [{ direction: '+z', rotation: 0, toolpaths: [{ tool: i.tool, toolpath: tp }] }],
    }).unwrap()[0]!
    let lowest = 0
    let outside = 0
    for (let j = 0; j < map.nv; j++)
      for (let k = 0; k < map.nu; k++) {
        const h = map.h[j * map.nu + k]!
        lowest = Math.min(lowest, h)
        const x = (k + 0.5) * map.cell
        const y = (j + 0.5) * map.cell
        // the tool's reach around the area (13–47 × 13–37) grown by R = 3
        const inReach = x > 10 - 0.25 && x < 50 + 0.25 && y > 10 - 0.25 && y < 40 + 0.25
        if (!inReach && h < 0) outside++
      }
    expect(lowest).toBeGreaterThanOrEqual(SURFACE - 0.6 - 0.011)
    expect(lowest).toBeLessThan(SURFACE - 0.2)
    expect(outside).toBe(0)
  })

  it('SM-11 metrics: a sharp turn only where a stroke is entered, most links stay down low', () => {
    const tp = generateDecor(input({ pattern })).unwrap()
    const m = pathMetrics(tp)
    const moves = tp.passes.flatMap((p) => p.moves)
    const strokes = moves.filter((x) => x.kind === 'rapid' && x.role === 'traverse').length
    expect(m.smoothness.turns).toBeLessThanOrEqual(strokes)
    expect(m.feed).toBeGreaterThan(0)
    // links at the lift height (inside the area) outnumber the full retracts
    const low = moves.filter((x) => x.kind === 'rapid' && x.role === 'retract' && x.to[2] < 0)
    expect(low.length).toBeGreaterThan(m.continuity.retracts / 2)
  })
})

describe('raster', () => {
  it('without jitter (min 100 %) every row is one cut at the max depth', () => {
    const moves = cuts(input({ pattern: 'raster', depthMin: 1 }))
    for (const m of moves) if (m.kind === 'line') expect(m.to[2]).toBeCloseTo(SURFACE - 0.6, 9)
  })
  it('rows are the pitch apart (across X at angle 0)', () => {
    const ys = [
      ...new Set(
        cuts(input({ pattern: 'raster', depthMin: 1 }))
          .filter((m) => m.kind === 'line' && m.role === 'plunge')
          .map((m) => (m.kind === 'line' ? +m.to[1].toFixed(6) : 0)),
      ),
    ].sort((a, b) => a - b)
    for (let k = 1; k < ys.length; k++) expect(ys[k]! - ys[k - 1]!).toBeCloseTo(2, 6)
  })
})

describe('texture look (PW14b)', () => {
  const tool = ball(6)
  const rho = contactRadius(tool, 0.5)
  // the defaults `resolveDecor` gives a texture with this tool
  const textured = (s: Partial<DecorStrategy> = {}) =>
    input(
      {
        pattern: 'texture',
        depthMax: 0.5,
        depthMin: 0.6,
        pitch: TEXTURE_PITCH * rho,
        strokeLength: TEXTURE_LENGTH * rho,
        strokeMin: 0.7,
        overlap: 0.4,
        variation: 0.3,
        ...s,
      },
      tool,
    )
  it('the scoop bites in at a third of its length and sweeps out tangentially', () => {
    expect(scoopProfile(0)).toBe(0)
    expect(scoopProfile(1)).toBe(0)
    expect(scoopProfile(1 / 3)).toBeCloseTo(1, 12)
    for (let t = 0; t <= 1; t += 0.01) expect(scoopProfile(t)).toBeLessThanOrEqual(1 + 1e-12)
  })
  it('the default scoops cover the floor: no flat spot left inside the area', () => {
    const tp = generateDecor(textured()).unwrap()
    const map = simulateHeightmap({
      stock: STOCK,
      cell: 0.1,
      setups: [{ direction: '+z', rotation: 0, toolpaths: [{ tool, toolpath: tp }] }],
    }).unwrap()[0]!
    let inside = 0
    let cut = 0
    for (let j = 0; j < map.nv; j++)
      for (let k = 0; k < map.nu; k++) {
        const x = (k + 0.5) * map.cell
        const y = (j + 0.5) * map.cell
        if (x <= 13 || x >= 47 || y <= 13 || y >= 37) continue
        inside++
        if (map.h[j * map.nu + k]! < SURFACE - 0.02) cut++
      }
    expect(cut / inside).toBeGreaterThan(0.99)
  })
  it('every scoop is cut the same way (+X at angle 0), the odd rows half a step along', () => {
    const L = TEXTURE_LENGTH * rho
    const tp = generateDecor(textured({ variation: 0, depthMin: 1, strokeMin: 1 })).unwrap()
    const moves = tp.passes.flatMap((p) => p.moves)
    moves.forEach((m, k) => {
      const prev = moves[k - 1]
      if (m.kind === 'line' && m.role === 'cut' && prev?.kind === 'line')
        expect(m.to[0]).toBeGreaterThan(prev.to[0])
    })
    // each whole scoop's deepest point (a third along it), per row
    const rows = new Map<number, number[]>()
    for (const m of moves)
      if (m.kind === 'line' && m.role === 'cut' && m.to[2] < SURFACE - 0.5 + 1e-9) {
        const y = +m.to[1].toFixed(6)
        rows.set(y, [...(rows.get(y) ?? []), m.to[0]])
      }
    const ys = [...rows.keys()].sort((a, b) => a - b)
    expect(ys.length).toBeGreaterThan(4)
    const step = L * 0.6
    const phase = (y: number) => (((Math.min(...rows.get(y)!) % step) + step) % step) / step
    const shift = (((phase(ys[1]!) - phase(ys[0]!)) % 1) + 1) % 1
    expect(shift).toBeCloseTo(0.5, 6)
  })
})

describe('relief (PW14b)', () => {
  it.each(['texture', 'raster', 'crosshatch'] as const)(
    '%s: a fine grid over the strokes only, depths within the max depth, shaded',
    (pattern) => {
      const i = input({ pattern })
      const r = decorRelief(generateDecor(i).unwrap(), i.tool)!
      expect(r.surface).toBeCloseTo(SURFACE, 9)
      expect(r.cell).toBeLessThan(0.1)
      expect(r.nu * r.nv).toBeLessThanOrEqual(RELIEF_BUDGET)
      // the area 13–47 × 13–37 grown by the tool radius
      expect(r.x0).toBeGreaterThan(10 - 1e-6)
      expect(r.x0 + r.nu * r.cell).toBeLessThan(50 + 2 * r.cell)
      expect(r.deepest).toBeLessThanOrEqual(0.6 + 0.011)
      expect(r.deepest).toBeGreaterThan(0.25)
      const px = reliefPixels(r)
      expect(px.length).toBe(r.nu * r.nv * 4)
      const lit = new Set<number>()
      for (let k = 0; k < px.length; k += 4) if (px[k + 3] === 255) lit.add(px[k]!)
      // a pattern, not a flat tint: many greys
      expect(lit.size).toBeGreaterThan(50)
    },
  )
  it('PW15b: a shallow relief is shaded up to 3 × stronger', () => {
    expect(shallowBoost({ deepest: 0.5 })).toBe(1)
    expect(shallowBoost({ deepest: 0.3 })).toBeCloseTo(1, 12)
    expect(shallowBoost({ deepest: 0.15 })).toBeCloseTo(2, 12)
    expect(shallowBoost({ deepest: 0.05 })).toBe(3)
  })

  it('no cut, no relief', () => {
    const i = input({ pattern: 'texture' })
    const empty = { ...generateDecor(i).unwrap(), passes: [] }
    expect(decorRelief(empty, i.tool)).toBeUndefined()
  })
})

// ── PW15: spiral, radial, perlée, fluting ─────────────────────────────────────────────────────

const PW15: Readonly<Record<'spiral' | 'radial' | 'perlee' | 'flute', Partial<DecorStrategy>>> = {
  spiral: { depthMax: 0.5, depthMin: 0.5, pitch: 2 },
  radial: { depthMax: 0.6, depthMin: 0.6, pitch: 3, hub: 0 },
  perlee: { depthMax: 0.1, depthMin: 1, pitch: 6, spot: 12 },
  flute: { depthMax: 1.5, depthMin: 1, pitch: 8, ramp: 10 },
}
const pw15Tool = (pattern: keyof typeof PW15) => (pattern === 'perlee' ? endMill(6) : ball(6))
const pw15 = (pattern: keyof typeof PW15, s: Partial<DecorStrategy> = {}) =>
  input({ pattern, ...PW15[pattern], ...s }, pw15Tool(pattern))

describe.each(['spiral', 'radial', 'perlee', 'flute'] as const)('%s (PW15)', (pattern) => {
  it('is deterministic: the same input gives the same toolpath', () => {
    const a = JSON.stringify(generateDecor(pw15(pattern)).unwrap())
    expect(JSON.stringify(generateDecor(pw15(pattern)).unwrap())).toBe(a)
  })

  it('cuts within the depth band, inside the area', () => {
    const i = pw15(pattern)
    const max = i.strategy.depthMax
    const moves = cuts(i)
    expect(moves.length).toBeGreaterThan(10)
    for (const m of moves) {
      if (m.kind !== 'line') continue
      expect(m.to[2]).toBeGreaterThanOrEqual(SURFACE - max - 1e-9)
      expect(m.to[2]).toBeLessThanOrEqual(SURFACE + 1e-9)
      // inside the area (13–47 × 13–37) or on its boundary
      expect(m.to[0]).toBeGreaterThanOrEqual(13 - 1e-6)
      expect(m.to[0]).toBeLessThanOrEqual(47 + 1e-6)
      expect(m.to[1]).toBeGreaterThanOrEqual(13 - 1e-6)
      expect(m.to[1]).toBeLessThanOrEqual(37 + 1e-6)
    }
    // the max depth is reached
    expect(Math.min(...moves.map((m) => (m.kind === 'line' ? m.to[2] : 0)))).toBeLessThan(
      SURFACE - max * 0.9,
    )
  })

  it('the truth: the swept stock is never below the max depth, nothing cut outside', () => {
    const i = pw15(pattern)
    const tp = generateDecor(i).unwrap()
    const map = simulateHeightmap({
      stock: STOCK,
      cell: 0.25,
      setups: [{ direction: '+z', rotation: 0, toolpaths: [{ tool: i.tool, toolpath: tp }] }],
    }).unwrap()[0]!
    let lowest = 0
    let outside = 0
    for (let j = 0; j < map.nv; j++)
      for (let k = 0; k < map.nu; k++) {
        const h = map.h[j * map.nu + k]!
        lowest = Math.min(lowest, h)
        const x = (k + 0.5) * map.cell
        const y = (j + 0.5) * map.cell
        const inReach = x > 10 - 0.25 && x < 50 + 0.25 && y > 10 - 0.25 && y < 40 + 0.25
        if (!inReach && h < 0) outside++
      }
    expect(lowest).toBeGreaterThanOrEqual(SURFACE - i.strategy.depthMax - 0.011)
    expect(outside).toBe(0)
  })

  it('has a relief with its tool marks’ sheen', () => {
    const i = pw15(pattern)
    const r = decorRelief(generateDecor(i).unwrap(), i.tool)!
    expect(r.deepest).toBeLessThanOrEqual(i.strategy.depthMax + 1e-6)
    expect(r.sheen.length).toBe(r.nu * r.nv)
    const greys = new Set<number>()
    const px = reliefPixels(r)
    for (let o = 0; o < px.length; o += 4) if (px[o + 3] === 255) greys.add(px[o]!)
    expect(greys.size).toBeGreaterThan(30)
  })
})

describe('spiral (PW15)', () => {
  it('turns a constant pitch apart: one continuous cut out from the centre', () => {
    const i = pw15('spiral', { depthMin: 1 })
    const moves = cuts(i)
    // the area's centre is (30, 25); the first cut point there
    const first = moves[0]!
    if (first.kind === 'line')
      expect(Math.hypot(first.to[0] - 30, first.to[1] - 25)).toBeLessThan(0.6)
    // every point on r = pitch · θ / 2π (θ unwrapped by whole turns)
    for (const m of moves) {
      if (m.kind !== 'line') continue
      const r = Math.hypot(m.to[0] - 30, m.to[1] - 25)
      const theta = (Math.atan2(m.to[1] - 25, m.to[0] - 30) + 2 * Math.PI) % (2 * Math.PI)
      const turns = r / 2 - theta / (2 * Math.PI)
      // (the clipped ends lie on chords: within 0.01 mm)
      expect(Math.abs(turns - Math.round(turns))).toBeLessThan(0.005)
    }
  })
  it('the seed moves its jitter; waves are a rosette, the same for any seed', () => {
    const a = JSON.stringify(generateDecor(pw15('spiral')).unwrap())
    expect(JSON.stringify(generateDecor(pw15('spiral', { seed: 7 })).unwrap())).not.toBe(a)
    const w = (seed: number) =>
      JSON.stringify(generateDecor(pw15('spiral', { waves: 12, seed })).unwrap())
    expect(w(1)).toBe(w(2))
  })
})

describe('spiral edge (PW15b)', () => {
  it('clipped turns fade to the surface at the boundary; no scraps left in the corners', () => {
    const i = pw15('spiral', { waves: 12, depthMin: 0.5 })
    const loops = flattenRegion(i.operation.area)
    const strokes = decorPatternStrokes(loops, i.strategy, i.tool, SURFACE, () => 0.5)
    const ramp = 2 * contactRadius(i.tool, i.strategy.depthMax)
    expect(strokes.length).toBeGreaterThan(5)
    for (const [k, st] of strokes.entries()) {
      expect(polylineLength(st)).toBeGreaterThanOrEqual(3 * ramp - 1e-9)
      // the end where the boundary cut it is at the surface (the first piece starts at the centre)
      expect(st.at(-1)![2]).toBeCloseTo(SURFACE, 9)
      if (k > 0) expect(st[0]![2]).toBeCloseTo(SURFACE, 9)
      for (const q of st) expect(q[2]).toBeGreaterThanOrEqual(SURFACE - i.strategy.depthMax - 1e-9)
    }
    // the first piece starts at the centre at depth (the rosette's lobe there)
    expect(strokes[0]![0]![2]).toBeLessThan(SURFACE - 0.4)
  })
})

describe('radial (PW15)', () => {
  it('rays at most the pitch apart at the rim, never closer than half that inward', () => {
    const reach = 25
    const rays = radialRays(reach, { pitch: 3, angle: 0, hub: 0 })
    const n = rays.length
    const rim = (2 * Math.PI * reach) / n
    expect(rim).toBeLessThanOrEqual(3 + 1e-9)
    expect(rim).toBeGreaterThan(2)
    // the longest rays (the hub's) are 6 to 11
    const main = rays.filter((r) => r.start === 0).length
    expect(main).toBeGreaterThanOrEqual(6)
    expect(main).toBeLessThanOrEqual(11)
    for (let r = reach / 2 ** 6; r <= reach; r += 0.25) {
      const live = rays.filter((x) => x.start <= r + 1e-9).length
      if (live > main) expect((2 * Math.PI * r) / live).toBeGreaterThanOrEqual(rim / 2 - 1e-9)
    }
  })
  it('the seed moves the rays’ depths', () => {
    const a = JSON.stringify(generateDecor(pw15('radial')).unwrap())
    expect(JSON.stringify(generateDecor(pw15('radial', { seed: 7 })).unwrap())).not.toBe(a)
  })
  it('each ray ramps in from the surface at its start', () => {
    const tp = generateDecor(pw15('radial', { depthMin: 1 })).unwrap()
    const moves = tp.passes.flatMap((p) => p.moves)
    // most strokes are entered at the surface; only a ray cut short by the boundary plunges
    const plunges = moves.filter((m) => m.kind === 'line' && m.role === 'plunge')
    const entries = moves.filter((m) => m.kind === 'rapid' && m.role === 'traverse')
    expect(plunges.length).toBeLessThan(entries.length)
  })
})

describe('perlée (PW15)', () => {
  it('overlapping spots in staggered rows cover the floor', () => {
    const i = pw15('perlee')
    const tp = generateDecor(i).unwrap()
    const map = simulateHeightmap({
      stock: STOCK,
      cell: 0.2,
      setups: [{ direction: '+z', rotation: 0, toolpaths: [{ tool: i.tool, toolpath: tp }] }],
    }).unwrap()[0]!
    let inside = 0
    let cut = 0
    for (let j = 0; j < map.nv; j++)
      for (let k = 0; k < map.nu; k++) {
        const x = (k + 0.5) * map.cell
        const y = (j + 0.5) * map.cell
        if (x <= 13 || x >= 47 || y <= 13 || y >= 37) continue
        inside++
        if (map.h[j * map.nu + k]! < SURFACE - 0.05) cut++
      }
    expect(cut / inside).toBeGreaterThan(0.99)
  })
  it('each spot ends with a full circle round its centre, the spot’s rim', () => {
    // the circle alone clears the spot (orbit within the cutting radius): straight out, round
    const pts = swirlSpot([0, 0], 3, 3, 3, 0.1, -3)
    const ring = pts.slice(1)
    for (const q of ring) expect(Math.hypot(q[0], q[1])).toBeCloseTo(3, 9)
    expect(Math.abs(ring.at(-1)![0] - 3)).toBeLessThan(1e-9)
    for (const q of pts) expect(q[2]).toBeCloseTo(-3.1, 12)
    // a larger spot: a swirl out to the orbit first
    const big = swirlSpot([0, 0], 6, 3, 3, 0.1, -3)
    expect(big.length).toBeGreaterThan(pts.length)
  })
})

describe('perlée with a ball (PW15b)', () => {
  it('the default spot is a dimple and its ring: down at the centre, out, one circle', () => {
    const tool = ball(6)
    const spot = perleeSpot(tool, 0.1)
    const rho = contactRadius(tool, 0.1)
    expect(spot).toBeCloseTo(4 * rho, 9)
    const i = input({ pattern: 'perlee', depthMax: 0.1, pitch: spot / 2, spot }, tool)
    const strokes = decorPatternStrokes(
      flattenRegion(i.operation.area),
      i.strategy,
      tool,
      SURFACE,
      () => 0.5,
    )
    expect(strokes.length).toBeGreaterThan(100)
    // a spot wholly inside: its centre, then every point on the orbit ρ (no swirl turns)
    const whole = strokes.filter((st) => st.length > 12)
    expect(whole.length).toBeGreaterThan(50)
    for (const st of whole) {
      const c = st[0]!
      for (const q of st.slice(1)) expect(Math.hypot(q[0] - c[0], q[1] - c[1])).toBeCloseTo(rho, 6)
    }
    // the spots still cover the floor
    const tp = generateDecor(i).unwrap()
    const map = simulateHeightmap({
      stock: STOCK,
      cell: 0.2,
      setups: [{ direction: '+z', rotation: 0, toolpaths: [{ tool, toolpath: tp }] }],
    }).unwrap()[0]!
    let inside = 0
    let cut = 0
    for (let j = 0; j < map.nv; j++)
      for (let k = 0; k < map.nu; k++) {
        const x = (k + 0.5) * map.cell
        const y = (j + 0.5) * map.cell
        if (x <= 14 || x >= 46 || y <= 14 || y >= 36) continue
        inside++
        if (map.h[j * map.nu + k]! < SURFACE - 0.03) cut++
      }
    expect(cut / inside).toBeGreaterThan(0.99)
  })
})

describe('fluting (PW15)', () => {
  it('flutes the pitch apart, ramped in and out from the surface', () => {
    const tp = generateDecor(pw15('flute', { ramp: 10 })).unwrap()
    const moves = tp.passes.flatMap((p) => p.moves)
    // no plunge: each flute is entered at the surface and ramps down
    expect(moves.filter((m) => m.kind === 'line' && m.role === 'plunge')).toEqual([])
    const ys = [
      ...new Set(
        moves
          .filter((m) => m.kind === 'line' && m.role === 'cut' && m.to[2] < SURFACE - 1.5 + 1e-9)
          .map((m) => (m.kind === 'line' ? +m.to[1].toFixed(6) : 0)),
      ),
    ].sort((a, b) => a - b)
    expect(ys.length).toBeGreaterThan(1)
    for (let k = 1; k < ys.length; k++) expect(ys[k]! - ys[k - 1]!).toBeCloseTo(8, 6)
    // half way along the ramp, half the depth
    const flute = moves.filter(
      (m) => m.kind === 'line' && m.role === 'cut' && Math.abs(m.to[1] - ys[0]!) < 1e-6,
    )
    // the first row runs +X from the area's edge (13, its ends pulled in by a micron)
    const x0 = 13.001
    const mid = flute.find((m) => m.kind === 'line' && Math.abs(m.to[0] - (x0 + 5)) < 1e-6)
    expect(mid).toBeDefined()
    if (mid?.kind === 'line') expect(mid.to[2]).toBeCloseTo(SURFACE - 0.75, 6)
  })
})

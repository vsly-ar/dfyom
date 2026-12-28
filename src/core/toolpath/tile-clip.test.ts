// Tiling T3: toolpath clipping per tile (docs/modes/tiling.md#ownership-and-clipping).
import { describe, expect, it } from 'vitest'
import type { Move, Toolpath, Vec3 } from './model'
import { clipModeOf, clipRange, clipToolpath, ownsCentre, type TileClip } from './tile-clip'
import { toolpathStats } from './stats'

const tp = (moves: Move[], kind: 'rough' | 'drill' = 'rough'): Toolpath => {
  const passes = [{ kind, moves }]
  return {
    planOperationId: 'p1',
    tool: 't',
    spindleSpeed: 1000,
    passes,
    stats: toolpathStats(passes),
  }
}

/** Every position the tool reaches, with whether it cuts there (a feed move's end). */
function positions(t: Toolpath): { at: Vec3; cut: boolean }[] {
  return t.passes.flatMap((p) =>
    p.moves.map((m) =>
      m.kind === 'drill'
        ? { at: [m.at[0], m.at[1], m.bottom] as Vec3, cut: true }
        : { at: m.to, cut: m.kind !== 'rapid' },
    ),
  )
}

const endY = (m: Move) => (m.kind === 'drill' ? m.at[1] : m.to[1])
const endZ = (m: Move) => (m.kind === 'drill' ? m.retract : m.to[2])

const clip = (from: number | undefined, to: number | undefined, over = {}): TileClip => ({
  axis: 0,
  ...(from === undefined ? {} : { from }),
  ...(to === undefined ? {} : { to }),
  reachFrom: -1000,
  reachTo: 1000,
  seam: 0.5,
  lead: 10,
  ...over,
})

// a two-level slot along X from 0 to 100 (a "pocket" row)
const slot: Move[] = [
  { kind: 'rapid', to: [0, 0, 10], role: 'traverse' },
  { kind: 'rapid', to: [0, 0, 1], role: 'approach' },
  { kind: 'line', to: [0, 0, -2], feed: 100, role: 'plunge' },
  { kind: 'line', to: [100, 0, -2], feed: 1000, role: 'cut' },
  { kind: 'line', to: [100, 0, -4], feed: 100, role: 'plunge' },
  { kind: 'line', to: [0, 0, -4], feed: 1000, role: 'cut' },
  { kind: 'rapid', to: [0, 0, 10], role: 'retract' },
]

describe('tile clip', () => {
  it('maps generator kinds to clip modes', () => {
    expect(clipModeOf('pocket')).toBe('clear')
    expect(clipModeOf('facing')).toBe('clear')
    expect(clipModeOf('profile')).toBe('path')
    expect(clipModeOf('line')).toBe('path')
    expect(clipModeOf('drilling')).toBe('point')
  })

  it('grows the owned range by the seam (clear) or the lead (path), capped by the reach', () => {
    expect(clipRange(clip(40, 60), 'clear')).toEqual([39.5, 60.5])
    expect(clipRange(clip(40, 60), 'path')).toEqual([30, 70])
    expect(clipRange(clip(undefined, 60, { reachFrom: -5 }), 'clear')).toEqual([-5, 60.5])
    expect(ownsCentre(clip(40, 60), 40)).toBe(true)
    expect(ownsCentre(clip(40, 60), 60)).toBe(false)
  })

  it('cuts clearing only up to the boundary plus the seam, and stays within the range', () => {
    const a = clipToolpath(tp(slot), clip(undefined, 50), 'clear')
    const b = clipToolpath(tp(slot), clip(50, undefined), 'clear')
    for (const p of positions(a).filter((x) => x.cut))
      expect(p.at[0]).toBeLessThanOrEqual(50.5 + 1e-9)
    for (const p of positions(b).filter((x) => x.cut))
      expect(p.at[0]).toBeGreaterThanOrEqual(49.5 - 1e-9)
    // both levels reach the seam on each side
    expect(positions(a).some((p) => p.cut && p.at[0] === 50.5 && p.at[2] === -4)).toBe(true)
    expect(positions(b).some((p) => p.cut && p.at[0] === 49.5 && p.at[2] === -2)).toBe(true)
    // every rapid is in the range too (travel)
    for (const p of positions(b)) expect(p.at[0]).toBeGreaterThanOrEqual(49.5 - 1e-9)
    // ends at clearance
    expect(positions(a).at(-1)!.at[2]).toBe(10)
    expect(positions(b).at(-1)!.at[2]).toBe(10)
  })

  it('re-enters by a ramp and a retrace, never a plunge at depth', () => {
    const b = clipToolpath(tp(slot), clip(50, undefined), 'clear')
    const moves = b.passes.flatMap((p) => p.moves)
    // the second level re-enters at the boundary: ramp down along the row, then back at depth
    expect(moves.some((m) => m.kind === 'line' && m.to[0] === 49.5 && m.to[2] === -4)).toBe(true)
    let prev: Vec3 = [0, 0, 10]
    for (const m of moves) {
      if (m.kind === 'line') {
        const dz = prev[2] - m.to[2]
        const dxy = Math.hypot(m.to[0] - prev[0], m.to[1] - prev[1])
        // at the boundary a feed move going down travels along the path (no vertical plunge)
        if (dz > 1e-9 && Math.abs(prev[0] - 49.5) < 1e-6) expect(dxy).toBeGreaterThan(0)
      }
      if (m.kind !== 'drill') prev = m.to
    }
  })

  it('a re-entry stays above what the levels before left past the seam (DF1380)', () => {
    // level 1 crosses the seam at y 0, level 2 at y 5 (beside level 1's slot): the fringe past the
    // seam stands at Z 0 there, and level 3 starts where level 2 stopped short of it
    const row = (y: number, z: number): Move[] => [
      { kind: 'rapid', to: [100, y, 10], role: 'traverse' },
      { kind: 'rapid', to: [100, y, z + 2], role: 'approach' },
      { kind: 'line', to: [100, y, z], feed: 100, role: 'plunge' },
      { kind: 'line', to: [0, y, z], feed: 1000, role: 'cut' },
      { kind: 'rapid', to: [0, y, 10], role: 'retract' },
    ]
    const whole = tp([...row(0, -1), ...row(5, -2), ...row(0, -2), ...row(5, -3)])
    const heights = (radius: number) =>
      clipToolpath(whole, clip(undefined, 50), 'clear', undefined, radius)
        .passes.flatMap((p) => p.moves)
        .filter((m) => m.kind === 'rapid' && m.role === 'approach')
        .map((m) => [endY(m), endZ(m)])
    // the second row's re-entry at −2 + 1 + 0.5 was 0.5 mm into the fringe at Z 0
    expect(heights(3)).toEqual([
      [0, 0.5],
      [5, 0.5],
      [0, -0.5],
      [5, -1.5],
    ])
    // without the tool's size: by the level step alone
    expect(heights(0)[1]).toEqual([5, -0.5])
  })

  // a row at y 0 from x 0 to 100, then one a level deeper at y `y` that starts at its end `from`
  const rows = (y: number, from: 0 | 100): Toolpath =>
    tp([
      { kind: 'rapid', to: [100, 0, 10], role: 'traverse' },
      { kind: 'line', to: [100, 0, -2], feed: 100, role: 'plunge' },
      { kind: 'line', to: [0, 0, -2], feed: 1000, role: 'cut' },
      { kind: 'rapid', to: [0, 0, 10], role: 'retract' },
      { kind: 'rapid', to: [from, y, 10], role: 'traverse' },
      { kind: 'rapid', to: [from, y, -1.5], role: 'approach' },
      { kind: 'line', to: [from, y, -4], feed: 100, role: 'plunge' },
      { kind: 'line', to: [100 - from, y, -4], feed: 1000, role: 'cut' },
      { kind: 'rapid', to: [100 - from, y, 10], role: 'retract' },
    ])
  const approaches = (t: Toolpath, y: number) =>
    t.passes
      .flatMap((p) => p.moves)
      .filter((m) => m.kind !== 'drill' && m.role === 'approach' && endY(m) === y)
      .map((m) => [m.kind, endZ(m)])

  it('a sliver at the rim is in the way, a wall at the radius is not (DF1346)', () => {
    const at = (y: number) =>
      approaches(
        clipToolpath(rows(y, 100), clip(undefined, 50), 'clear', undefined, 3, undefined, 700),
        y,
      )
    // the level above cut 3 mm either side of y 0: beside it, 0.1 mm of the tool stands over stock
    // (the first one is the level's own, from the stock's top)
    expect(at(0)).toEqual([
      ['rapid', 0.5],
      ['rapid', -1.5],
    ])
    expect(at(0.1)).toEqual([['rapid', 0.5]])
  })

  it('the first tile’s own end of reach stands uncut too, a seam before a tile does not', () => {
    const first = (over: object, from?: number) =>
      approaches(clipToolpath(rows(1, 0), clip(from, undefined, over), 'clear', undefined, 3), 1)
    expect(first({ reachFrom: 20 })).toEqual([['rapid', 0.5]])
    expect(first({}, 20)).toEqual([['rapid', -1.5]])
  })

  it('a path’s own rapid down beside the seam ends above the stock, the rest is fed', () => {
    // it comes down at x 49, inside the range, where the level above went past the seam only
    const whole = tp([
      { kind: 'rapid', to: [100, 0, 10], role: 'traverse' },
      { kind: 'line', to: [100, 0, -2], feed: 100, role: 'plunge' },
      { kind: 'line', to: [51, 0, -2], feed: 1000, role: 'cut' },
      { kind: 'rapid', to: [51, 0, 10], role: 'retract' },
      { kind: 'rapid', to: [49, 0, 10], role: 'traverse' },
      { kind: 'rapid', to: [49, 0, -1.5], role: 'approach' },
      { kind: 'line', to: [0, 0, -4], feed: 1000, role: 'cut' },
      { kind: 'rapid', to: [0, 0, 10], role: 'retract' },
    ])
    const out = clipToolpath(whole, clip(undefined, 50), 'clear', undefined, 3)
    expect(approaches(out, 0)).toEqual([
      ['rapid', 0.5],
      ['line', -1.5],
    ])
  })

  it('re-enters no faster than the unraised feed (DF692)', () => {
    const feeds = (entry?: number) =>
      clipToolpath(tp(slot), clip(50, undefined), 'clear', undefined, 0, undefined, entry)
        .passes.flatMap((p) => p.moves)
        .flatMap((m) => (m.kind === 'line' && m.role !== 'plunge' ? [[m.role, m.feed]] : []))
    // the row at depth keeps its own feed; its ramp and its retrace take the cap
    expect(feeds().every(([, f]) => f === 1000)).toBe(true)
    const capped = feeds(700)
    expect(capped.filter(([r]) => r === 'ramp').every(([, f]) => f === 700)).toBe(true)
    expect(capped.filter(([r, f]) => r === 'cut' && f === 700).length).toBeGreaterThan(0)
    expect(capped.filter(([r, f]) => r === 'cut' && f === 1000)).toHaveLength(2)
  })

  it('ramps back and forth along a short piece, never steeper than 10° (IM10)', () => {
    // a 6 mm range: the second level's 2.5 mm re-entry needs 14 mm of ramp at 10°
    const b = clipToolpath(tp(slot), clip(45, 50), 'clear')
    const moves = b.passes.flatMap((p) => p.moves)
    let prev: Vec3 = [0, 0, 10]
    let legs = 0
    for (const m of moves) {
      if (m.kind === 'line' && m.feed === 1000 && m.to[2] < prev[2] - 1e-9) {
        const dxy = Math.hypot(m.to[0] - prev[0], m.to[1] - prev[1])
        expect((prev[2] - m.to[2]) / dxy).toBeLessThanOrEqual(Math.tan(Math.PI / 18) + 1e-9)
        legs++
      }
      if (m.kind !== 'drill') prev = m.to
    }
    expect(legs).toBeGreaterThan(2)
    // the level is still cut: the tool reaches -4 at both ends of the range
    expect(
      positions(b).some((p) => p.cut && Math.abs(p.at[0] - 44.5) < 1e-9 && p.at[2] === -4),
    ).toBe(true)
    expect(positions(b).some((p) => p.cut && p.at[0] === 50.5 && p.at[2] === -4)).toBe(true)
  })

  it('splits arcs at the range edges, keeping their centre', () => {
    const half: Move[] = [
      { kind: 'rapid', to: [-10, 0, 10], role: 'traverse' },
      { kind: 'rapid', to: [-10, 0, 1], role: 'approach' },
      { kind: 'line', to: [-10, 0, -1], feed: 100, role: 'plunge' },
      { kind: 'arc', to: [10, 0, -1], center: [0, 0], cw: true, feed: 500, role: 'cut' },
      { kind: 'rapid', to: [10, 0, 10], role: 'retract' },
    ]
    const a = clipToolpath(tp(half), clip(undefined, 0, { seam: 0 }), 'clear')
    const arcs = a.passes.flatMap((p) => p.moves).filter((m) => m.kind === 'arc')
    expect(arcs.length).toBeGreaterThan(0)
    for (const m of arcs) {
      expect(m.kind === 'arc' && m.center).toEqual([0, 0])
      expect(m.to[0]).toBeLessThanOrEqual(1e-9)
    }
    // the arc ends at the top of the circle, on the boundary
    expect(arcs[0]!.to[0]).toBeCloseTo(0, 9)
    expect(arcs[0]!.to[1]).toBeCloseTo(10, 9)
  })

  it('gives each hole whole to the tile holding its centre', () => {
    const holes: Move[] = [
      { kind: 'rapid', to: [20, 5, 10], role: 'traverse' },
      { kind: 'drill', at: [20, 5], top: 0, bottom: -5, cycle: 'simple', retract: 2, feed: 100 },
      { kind: 'rapid', to: [50, 5, 10], role: 'traverse' },
      { kind: 'drill', at: [50, 5], top: 0, bottom: -5, cycle: 'simple', retract: 2, feed: 100 },
      { kind: 'rapid', to: [80, 5, 10], role: 'traverse' },
    ]
    const a = clipToolpath(tp(holes, 'drill'), clip(undefined, 50), 'point')
    const b = clipToolpath(tp(holes, 'drill'), clip(50, undefined), 'point')
    const at = (t: Toolpath) =>
      t.passes.flatMap((p) => p.moves).flatMap((m) => (m.kind === 'drill' ? [m.at[0]] : []))
    expect(at(a)).toEqual([20])
    expect(at(b)).toEqual([50])
  })

  it('goes to its own rings only, never by way of another tile’s (DF1586)', () => {
    // bored holes at X 10, 50, 90 and 95: each pass starts with the way over from the one before
    const ring = (x: number, over: number): Move[] => [
      { kind: 'rapid', to: [x, 0, over], role: 'traverse' },
      { kind: 'rapid', to: [x, 0, 1], role: 'approach' },
      { kind: 'line', to: [x + 1, 0, -2], feed: 100, role: 'ramp' },
      { kind: 'arc', to: [x + 1, 0, -2], center: [x, 0], cw: false, feed: 100, role: 'cut' },
      { kind: 'rapid', to: [x + 1, 0, 2], role: 'retract' },
    ]
    const passes = [ring(10, 10), ring(50, 2), ring(90, 2), ring(95, 2)].map((moves) => ({
      kind: 'rough' as const,
      moves,
    }))
    const bored: Toolpath = { ...tp([]), passes, stats: toolpathStats(passes) }
    const xs = (t: Toolpath) => positions(t).map((p) => p.at[0])
    const last = clipToolpath(bored, clip(80, undefined), 'point', undefined, 1.5)
    expect(last.passes).toHaveLength(2)
    expect(Math.min(...xs(last))).toBe(90)
    // over the material it does not know at the clearance, then as planned between its own
    expect(last.passes[0]!.moves[0]).toMatchObject({ to: [90, 0, 10] })
    expect(last.passes[1]!.moves[0]).toMatchObject({ to: [95, 0, 2] })
    const first = clipToolpath(bored, clip(undefined, 40), 'point', undefined, 1.5)
    expect(Math.max(...xs(first))).toBe(11)
  })

  it('touch spots (DF1359): each is made once, whole, with its dwell, by one tile', () => {
    const spot = (x: number, y: number): Move[] => [
      { kind: 'rapid', to: [x, y, 0.5], role: 'traverse' },
      { kind: 'line', to: [x, y, -0.02], feed: 100, role: 'plunge' },
      { kind: 'dwell', to: [x, y, -0.02], seconds: 0.3, role: 'plunge' },
      { kind: 'rapid', to: [x, y, 0.5], role: 'retract' },
    ]
    const xs = Array.from({ length: 34 }, (_, k) => 2 + k * 3)
    const all = tp([0, 3, 6].flatMap((y) => xs.flatMap((x) => spot(x, y))))
    expect(clipModeOf('facing')).not.toBe('spots')
    const tiles = [clip(undefined, 50), clip(50, undefined)].map((c) =>
      clipToolpath(all, c, 'spots'),
    )
    const made = tiles.map((t) => {
      const moves = t.passes.flatMap((p) => p.moves)
      return moves.flatMap((m, k) => {
        if (m.kind !== 'dwell') return []
        const down = moves[k - 1]!
        expect(down).toMatchObject({ kind: 'line', to: m.to })
        // straight down onto it, up again before anything else
        expect(endZ(moves[k - 2]!)).toBeGreaterThan(0)
        const next = moves[k + 1]
        if (next !== undefined) expect(endZ(next)).toBeGreaterThan(0)
        return [`${m.to[0]} ${m.to[1]}`]
      })
    })
    expect(made[0]!.length).toBeGreaterThan(0)
    expect(made[1]!.length).toBeGreaterThan(0)
    const both = made.flat()
    expect(new Set(both).size).toBe(both.length)
    expect(both.length).toBe(3 * xs.length)
    // no rapid across lower than the lift
    for (const t of tiles)
      for (const p of t.passes)
        for (const m of p.moves) if (m.kind === 'rapid') expect(endZ(m)).toBeGreaterThanOrEqual(0.5)
  })

  it('leaves no passes when nothing lies in the tile', () => {
    const a = clipToolpath(tp(slot), clip(200, undefined), 'clear')
    expect(a.passes).toEqual([])
    expect(a.stats.cutLength).toBe(0)
  })
})

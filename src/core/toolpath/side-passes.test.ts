/**
 * Side passes (docs/plans/proposal-side-entry.md#se-b-implementation-notes) on a height field:
 * the engagement stays within the load but for corners, the tool comes in from the open side, no
 * rapid meets or passes beside standing stock, nothing that stands is cut, and all the tool can
 * reach is.
 */
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { regionArea, regionLoops, type Loop, type Region } from '../geometry/2d/model'
import { hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { faceRectangle } from '../geometry/open-sides'
import type { Vec2 } from '../geometry/model'
import { TRAVEL_MARGIN } from './material-check'
import type { Move, Toolpath, Vec3 } from './model'
import { flattenLoop, LINK_LIFT, loadAngle, MIN_CUTTING_RADIUS } from './region-adaptive'
import { PAD_SHARE } from './region-open-entry'
import {
  generateSidePasses,
  HOLDER_REACH,
  linkMost,
  SIDE_CORNER_DEG,
  type SidePasses,
  type SidePassInput,
  type SideTrack,
} from './side-passes'
import { rapidsBesideStock } from './testing/beside-stock-oracle'
import { CLAMP_TOP, clampInput, clampRest } from './testing/clamp-slope'
import { meanForce, measureEngagement, rasterMaterial } from './testing/engagement'
import { steps } from './testing/oracles'
import { random } from './testing/region-fixtures'

const port = nodeRegion2d()
const CELL = 0.05
const region = (outer: Loop, ...holes: Loop[]): Region => ({ pieces: [{ outer, holes }] })

/** Even-odd; the edges' crossings are kept per row, since a height field is asked row by row. */
function inside(r: Region): (p: Vec2) => boolean {
  const polys = regionLoops(r).map((l) => flattenLoop(l, 0.001))
  let row = NaN
  let xs: number[] = []
  return ([x, y]) => {
    if (y !== row) {
      row = y
      xs = polys.flatMap((pts) =>
        pts.flatMap((a, i) => {
          const b = pts[(i + 1) % pts.length]!
          return a[1] > y !== b[1] > y ? [a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])] : []
        }),
      )
    }
    let odd = false
    for (const at of xs) if (x < at) odd = !odd
    return odd
  }
}

/**
 * Where fed moves had the tool's centre, every 0.05 mm, with their depth: an oracle of the ground
 * low returns cross, independent of the generator's own.
 */
class SweptPoints {
  private readonly cells = new Map<number, Vec3[]>()
  private static key = (i: number, j: number) => i * 100_000 + j
  add(from: Vec3, m: Exclude<Move, { kind: 'drill' }>): void {
    const pts: Vec3[] = []
    if (m.kind === 'arc') {
      const [cx, cy] = m.center
      const r = Math.hypot(from[0] - cx, from[1] - cy)
      const a0 = Math.atan2(from[1] - cy, from[0] - cx)
      let sweep = Math.atan2(m.to[1] - cy, m.to[0] - cx) - a0
      if (m.cw && sweep > 0) sweep -= 2 * Math.PI
      if (!m.cw && sweep < 0) sweep += 2 * Math.PI
      const n = Math.max(1, Math.ceil((Math.abs(sweep) * r) / 0.05))
      for (let k = 0; k <= n; k++) {
        const a = a0 + (sweep * k) / n
        pts.push([
          cx + r * Math.cos(a),
          cy + r * Math.sin(a),
          from[2] + ((m.to[2] - from[2]) * k) / n,
        ])
      }
    } else {
      const n = Math.max(1, Math.ceil(Math.hypot(m.to[0] - from[0], m.to[1] - from[1]) / 0.05))
      for (let k = 0; k <= n; k++)
        pts.push([
          from[0] + ((m.to[0] - from[0]) * k) / n,
          from[1] + ((m.to[1] - from[1]) * k) / n,
          from[2] + ((m.to[2] - from[2]) * k) / n,
        ])
    }
    // each point counted at the shallower end of its move
    for (const p of pts) {
      const z: Vec3 = [p[0], p[1], Math.max(from[2], m.to[2])]
      const k = SweptPoints.key(Math.floor(p[0] / 0.5), Math.floor(p[1] / 0.5))
      const at = this.cells.get(k)
      if (at === undefined) this.cells.set(k, [z])
      else at.push(z)
    }
  }
  /**
   * Whether the tool's disc along a→b (less 0.1 mm) lay within a fed move's: at `zc` or deeper
   * over the stock, at any depth outside it, but for what is `free` there.
   */
  covers(
    a: Vec3,
    b: Vec3,
    R: number,
    zc: number,
    onStock: (p: Vec2) => boolean,
    free: (p: Vec2) => boolean = () => false,
  ): boolean {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1])
    const r = R - 0.1
    for (let t = -r; t <= L + r + 1e-9; t += 0.1)
      for (let w = -r; w <= r + 1e-9; w += 0.1) {
        const off = t - Math.max(0, Math.min(L, t))
        if (off * off + w * w > r * r) continue
        const x = a[0] + ((b[0] - a[0]) * t - (b[1] - a[1]) * w) / L
        const y = a[1] + ((b[1] - a[1]) * t + (b[0] - a[0]) * w) / L
        const stock = onStock([x, y])
        if (!stock && free([x, y])) continue
        if (!this.near(x, y, R + 0.05, stock ? zc : Infinity)) return false
      }
    return true
  }
  private hit: Vec3 | undefined
  private near(x: number, y: number, r: number, zc: number): boolean {
    const ok = (p: Vec3) => p[2] <= zc + 1e-6 && (p[0] - x) ** 2 + (p[1] - y) ** 2 <= r * r
    if (this.hit !== undefined && ok(this.hit)) return true
    const n = Math.ceil(r / 0.5)
    const i0 = Math.floor(x / 0.5)
    const j0 = Math.floor(y / 0.5)
    for (let i = i0 - n; i <= i0 + n; i++)
      for (let j = j0 - n; j <= j0 + n; j++)
        for (const p of this.cells.get(SweptPoints.key(i, j)) ?? [])
          if (ok(p)) {
            this.hit = p
            return true
          }
    return false
  }
}

/** Generates, cuts the height field and checks what must always hold. */
function prove(input: SidePassInput) {
  const { stock, operation, strategy, cutting } = input
  const R = input.tool.diameter / 2
  const out = expectOk(generateSidePasses(input, port))
  const tp = out.toolpath
  const top = operation.levels[0]!.top
  // the stock round what is cut, and a little air
  const box = regionLoops(operation.levels[0]!.region).map((l) => flattenLoop(l, 0.01))
  const ends = (k: 0 | 1) => box.flatMap((l) => l.map((p) => p[k]))
  const bounds = {
    min: [Math.max(0, Math.min(...ends(0))) - 0.5, Math.max(0, Math.min(...ends(1))) - 0.5] as Vec2,
    max: [
      Math.min(stock.length, Math.max(...ends(0))) + 0.5,
      Math.min(stock.width, Math.max(...ends(1))) + 0.5,
    ] as Vec2,
  }
  const nu = Math.ceil((bounds.max[0] - bounds.min[0]) / CELL)
  const at = (i: number): Vec2 => [
    bounds.min[0] + ((i % nu) + 0.5) * CELL,
    bounds.min[1] + (Math.floor(i / nu) + 0.5) * CELL,
  ]
  const initial = rasterMaterial({ radius: R, bounds, cell: CELL, top }).heights()
  const onStock = ([x, y]: Vec2) => x > 0 && y > 0 && x < stock.length && y < stock.width
  initial.forEach((_, i) => {
    if (!onStock(at(i))) initial[i] = -1000
  })
  const model = rasterMaterial({ radius: R, bounds, cell: CELL, top, initial })
  const e = measureEngagement(tp, model)

  // no rapid through or beside standing stock
  expect(e.rapidsInMaterial).toBe(0)
  expect(rapidsBesideStock(tp, R, [stock.length, stock.width])).toEqual([])
  // past the edge the room is not known to be free: below the retract height no rapid but straight
  // up, straight down where a fed move has had the tool, that deep, or level across where fed
  // moves had the tool's disc, TRAVEL_MARGIN deeper (DF1030). Every way down is in the air, no
  // nearer the edge than the other entries from there
  // DF1157: in a trusted setup it is free, but near workholding; no rapid nears the bottom
  const trusted = input.trustSetup === true
  const items = regionLoops(operation.blocked ?? { pieces: [] }).map((l) => flattenLoop(l, 0.01))
  const near = inside(operation.blocked ?? { pieces: [] })
  const freeAir = (p: Vec2) =>
    trusted &&
    !near(p) &&
    items.every((l) =>
      l.every((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) >= HOLDER_REACH - R - 0.5),
    )
  const moves = tp.passes.flatMap((p) => p.moves)
  const fed: Vec3[] = []
  const swept = new SweptPoints()
  let returns = 0
  let overs = 0
  let lows = 0
  let stays = 0
  let level = Infinity
  moves.forEach((m, i) => {
    if (m.kind === 'drill') return
    const before = moves[i - 1]
    const from = before === undefined || before.kind === 'drill' ? undefined : before.to
    // DF1151: a fed way that stays down goes LINK_LIFT over ground cut before it
    const over = moves[i - 2]
    const entered = over !== undefined && over.kind !== 'drill' && over.to[2] > (from?.[2] ?? 0)
    if (m.kind === 'line' && m.role === 'link' && from !== undefined && !entered) {
      const across = Math.hypot(m.to[0] - from[0], m.to[1] - from[1]) > 1e-6
      // (a pass's own way along the edge over a gap is at its level)
      if (across && Math.max(from[2], m.to[2]) > level + 1e-6) {
        // no lower than the level just cut, and no higher over it than the lift
        expect(Math.min(from[2], m.to[2])).toBeGreaterThanOrEqual(level - 1e-9)
        expect(Math.max(from[2], m.to[2])).toBeLessThanOrEqual(level + LINK_LIFT + 1e-9)
        expect(swept.covers(from, m.to, R, level + 1e-6, onStock, freeAir)).toBe(true)
        stays++
      }
    }
    if (m.kind !== 'rapid') {
      if (m.role === 'cut') level = m.to[2]
      fed.push(m.to)
      if (from !== undefined) swept.add(from, m)
    }
    if (from === undefined) return
    const still = Math.hypot(m.to[0] - from[0], m.to[1] - from[1]) < 1e-6
    // from a way down to the start: short, all of it the plunge's own room but a sliver
    const prev = moves[i - 2]
    const down = prev !== undefined && prev.kind !== 'drill' && prev.to[2] > from[2] + 1e-6
    if (m.kind === 'line' && m.role === 'link' && down && m.to[2] === from[2] && !still) {
      expect(Math.hypot(m.to[0] - from[0], m.to[1] - from[1])).toBeLessThanOrEqual(
        (trusted ? Math.max(linkMost(R), 1.05) : linkMost(R)) + 1e-6,
      )
      overs++
    }
    if (m.kind === 'rapid' && Math.min(m.to[2], from[2]) < input.heights.retractHeight - 1e-6) {
      if (!still) {
        expect(m.to[2]).toBe(from[2])
        expect(swept.covers(from, m.to, R, m.to[2] - TRAVEL_MARGIN, onStock, freeAir)).toBe(true)
        lows++
      } else if (m.to[2] < from[2]) {
        returns++
        if (trusted) {
          expect(m.to[2]).toBeGreaterThanOrEqual(0.5 - stock.thickness - 1e-9)
        } else {
          const been = fed.some(
            (p) => Math.hypot(p[0] - m.to[0], p[1] - m.to[1]) < 1e-6 && p[2] < m.to[2] + 1e-6,
          )
          expect(been).toBe(true)
        }
      }
    }
    if (m.to[2] >= from[2] - 1e-9) return
    const [x, y] = m.to
    const past = Math.hypot(Math.max(-x, x - stock.length, 0), Math.max(-y, y - stock.width, 0))
    expect(past).toBeGreaterThanOrEqual(
      R + PAD_SHARE * input.tool.diameter + strategy.allowance - 1e-6,
    )
  })
  // the engagement: the load's, in corners up to the named allowance; links and leads in the air
  const cuts = e.moves.filter((m) => m.role === 'cut')
  const worst = Math.max(0, ...cuts.map((m) => m.maxDeg))
  // steady (DF1065): adaptive's own proof, the load's angle + 4° everywhere
  const steady = strategy.steady === true
  expect(worst).toBeLessThanOrEqual(
    steady ? loadAngle(cutting.stepover, R) + 4 : SIDE_CORNER_DEG + 3,
  )
  for (const m of e.moves) if (m.role !== 'cut') expect(m.maxDeg).toBeLessThanOrEqual(12)
  // DF1090: the mean force of the load at its feed, in corners too (4° for the oracle's reading)
  const list = steps(tp)
  const force = cuts.map((m) => {
    const { move } = list[m.step]!
    const feed = move.kind === 'line' || move.kind === 'arc' ? move.feed : Infinity
    return meanForce(m.maxDeg - 4, feed, loadAngle(cutting.stepover, R), cutting.feedRate)
  })
  expect(Math.max(0, ...force)).toBeLessThanOrEqual(1.02)

  // what stands is untouched, what the tool can reach is cut
  const h = model.heights()
  const face = faceRectangle(stock)
  const wall = R + strategy.allowance
  const round = MIN_CUTTING_RADIUS * input.tool.diameter
  const big = region(rect(-40, -40, stock.length + 80, stock.width + 80))
  let uncut = 0
  let gouged = 0
  for (const [k, l] of operation.levels.entries()) {
    const stand = expectOk(
      port
        .difference(face, l.region)
        .andThen((g) => port.union(g, operation.blocked ?? { pieces: [] })),
    )
    const kept = inside(expectOk(port.offset(stand, -(strategy.allowance - 2 * CELL))))
    const reach =
      stand.pieces.length === 0
        ? big
        : expectOk(
            port
              .offset(stand, -(wall + round))
              .andThen((g) => port.offset(g, round))
              .andThen((g) => port.difference(big, g))
              .andThen((c) => port.offset(c, -(R - 2 * CELL))),
          )
    const must = inside(reach)
    const { held, swept } = out.levels.find((x) => x.z === l.z)!
    // steady: all it says it swept is cut; the rest is the caller's
    const cut = steady ? inside(expectOk(port.offset(swept!, 2 * CELL))) : undefined
    const set =
      cut !== undefined
        ? (p: Vec2) => !cut(p)
        : held.pieces.length === 0
          ? () => false
          : inside(held)
    h.forEach((z, i) => {
      const p = at(i)
      if (!onStock(p)) return
      if (kept(p)) {
        if (z < (k === 0 ? l.top : l.z) - 1e-6 && z < l.top - 1e-6) gouged++
      } else if (must(p) && !set(p) && z > l.z + 1e-6) uncut++
    })
  }
  expect(gouged).toBe(0)
  expect(uncut * CELL * CELL).toBeLessThan(0.05)
  return { out, e, h, at, cuts, returns, overs, lows, stays, limit: loadAngle(cutting.stepover, R) }
}

const strip = (over: {
  size: Vec2
  region: Region
  climb?: boolean
  load?: number
  R?: number
  allowance?: number
  blocked?: Region
}): SidePassInput => ({
  ...clampInput,
  tool: { ...clampInput.tool, diameter: 2 * (over.R ?? 3) },
  stock: { length: over.size[0], width: over.size[1], thickness: 10 },
  cutting: { ...clampInput.cutting, stepdown: 1.5, stepover: over.load ?? 0.6 },
  operation: {
    levels: [{ z: -1.5, top: 0, region: over.region }],
    ...(over.blocked === undefined ? {} : { blocked: over.blocked }),
  },
  strategy: {
    allowance: over.allowance ?? 0.2,
    direction: over.climb === false ? 'conventional' : 'climb',
  },
})

const nothingHeld = (r: ReturnType<typeof prove>) =>
  r.out.levels.forEach((l) => expect(l.held.pieces).toEqual([]))

describe('side passes', () => {
  it('the clamp’s sloped pocket: from the open low side, within the bite, above the rest', () => {
    const r = prove(clampInput)
    nothingHeld(r)
    expect(r.out.levels.map((l) => l.z)).toEqual([-2.1, -3.8, -5.5, -7.2])
    // nothing below the slope plus what its finish is left
    let below = 0
    r.h.forEach((z, i) => {
      const [x, y] = r.at(i)
      if (x > 0 && y > 0 && z < Math.min(CLAMP_TOP, clampRest(y - CELL)) - 1e-4) below++
    })
    expect(below).toBe(0)
    // every plunge in front of the part's open side; the returns between run low over what the
    // passes cut, or lift. Fed down from the retract height on the first level alone: deeper ones
    // come down where it has been
    const moves = r.out.toolpath.passes.flatMap((p) => p.moves)
    const down = moves.flatMap((m, i) => {
      const from = moves[i - 1]
      return m.kind === 'drill' ||
        from === undefined ||
        from.kind === 'drill' ||
        m.role !== 'plunge'
        ? []
        : [{ to: m.to, from: from.to[2] }]
    })
    for (const m of down) expect(m.to[1]).toBeLessThanOrEqual(-3.43)
    const fresh = down.filter((m) => m.from >= clampInput.heights.retractHeight - 1e-6)
    expect(fresh.length).toBeGreaterThan(0)
    for (const m of fresh) expect(m.to[2]).toBe(-2.1)
    // DF1151: most stay down over what the passes cut; the rest run low over it or lift (DF1030)
    expect(r.stays).toBeGreaterThan(200)
    expect(r.returns).toBeLessThan(20)
    expect(r.overs).toBeGreaterThan(20)
    // over the load in corners alone: a small share of the cut
    const { deg, move, count } = r.e.samples
    let over = 0
    let all = 0
    for (let i = 0; i < count; i++) {
      if (r.e.moves[move[i]!]!.role !== 'cut') continue
      all++
      if (deg[i]! > r.limit + 5) over++
    }
    expect(over / all).toBeLessThan(0.15)
    // and slower there
    const feeds = r.cuts.map((m) => m.maxDeg)
    expect(Math.max(...feeds)).toBeGreaterThan(r.limit)
  }, 60_000)

  it('the first pass of a level takes 60 % of the load', () => {
    const input = strip({ size: [60, 30], region: region(rect(-9, -9, 78, 14)) })
    const r = prove(input)
    const first = r.cuts[0]!
    expect(first.maxDeg).toBeLessThanOrEqual(loadAngle(0.36, 3) + 3)
    expect(first.maxDeg).toBeGreaterThan(loadAngle(0.36, 3) - 5)
    expect(Math.max(...r.cuts.map((m) => m.maxDeg))).toBeGreaterThan(r.limit - 5)
  })

  it.each([true, false])('an open strip, climb %s: what stands is on the right side', (climb) => {
    const r = prove(strip({ size: [60, 30], region: region(rect(-9, -9, 78, 14)), climb }))
    nothingHeld(r)
    // the strip is in front (y 0 to 5) of the part: climb runs towards −x
    const moves = r.out.toolpath.passes.flatMap((p) => p.moves)
    moves.forEach((m, i) => {
      const a = moves[i - 1]
      if (m.kind === 'drill' || m.role !== 'cut' || a === undefined || a.kind === 'drill') return
      expect(Math.sign(m.to[0] - a.to[0])).toBe(climb ? -1 : 1)
    })
  })

  it('a strip with closed ends', () => {
    nothingHeld(prove(strip({ size: [60, 30], region: region(rect(8, -9, 40, 14, 3.5)) })))
  }, 60_000)

  it('an L round a corner of the stock', () => {
    const l: Loop = rect(-9, -9, 78, 14)
    const both = expectOk(port.union(region(l), region(rect(-9, -9, 13, 48))))
    nothingHeld(prove(strip({ size: [60, 30], region: both })))
  }, 60_000)

  it('an island at the edge stands', () => {
    const r = prove(
      strip({ size: [60, 30], region: region(rect(-9, -9, 78, 15), hole(rect(25, -2, 6, 5, 1))) }),
    )
    expect(r.out.levels[0]!.passes).toBeGreaterThan(0)
  }, 60_000)

  // a seeded corpus, 26 strips
  it('seeded random strips', { timeout: 240_000, tags: ['heavy'] }, () => {
    // 25, 35 and 58 were held without need: their rings never reach the air by themselves
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 25, 35, 58]) {
      const rnd = random(seed * 7919)
      const R = 1.5 + 2 * rnd()
      const deep = 1 + rnd() * 1.6 * R
      const a = rnd() < 0.5 ? -9 : 4 + 4 * rnd()
      const b = rnd() < 0.5 ? 59 : 46 - 4 * rnd()
      // every third strip with an island standing in it, at the edge or behind it
      const isle = seed % 3 === 0 ? [hole(rect(20 + 8 * rnd(), 2 * rnd() - 1, 3, 2, 0.5))] : []
      const input = strip({
        size: [50, 20],
        region: region(rect(a, -9, b - a, 9 + deep, rnd() < 0.5 ? 0 : 1 + 2 * rnd()), ...isle),
        R,
        load: R * (0.1 + 0.2 * rnd()),
        allowance: 0.1 + 0.3 * rnd(),
        climb: rnd() < 0.7,
      })
      const r = prove(input)
      expect(r.out.levels[0]!.held.pieces, `seed ${seed}`).toEqual([])
      expect(r.out.levels[0]!.passes, `seed ${seed}`).toBeGreaterThan(0)
      // DF1157: the same cuts in a trusted setup
      const cuts = (x: typeof r) =>
        x.out.toolpath.passes.flatMap((p) => p.moves).filter((m) => 'role' in m && m.role === 'cut')
      expect(cuts(prove({ ...input, trustSetup: true })), `seed ${seed}`).toEqual(cuts(r))
    }
  })

  it('a pocket with no open side is held, and nothing moves', () => {
    const out = expectOk(
      generateSidePasses(strip({ size: [60, 30], region: region(rect(10, 10, 30, 8)) }), port),
    )
    expect(out.toolpath.passes.flatMap((p) => p.moves)).toEqual([])
    expect(out.levels[0]!.held.pieces).toHaveLength(1)
  })

  it('a mouth the tool would slot is held, and stands for the levels below', () => {
    const slot = region(rect(20, -9, 8, 24))
    const base = strip({ size: [60, 30], region: slot })
    const input = {
      ...base,
      operation: {
        levels: [
          { z: -1.5, top: 0, region: slot },
          { z: -3, top: -1.5, region: slot },
        ],
      },
    }
    const r = prove(input)
    const [upper, lower] = r.out.levels
    expect(upper!.held.pieces.length).toBeGreaterThan(0)
    // no cut below the upper level where it was held
    const set = inside(upper!.held)
    r.h.forEach((z, i) => {
      if (set(r.at(i)) && z > -900) expect(z).toBeGreaterThanOrEqual(-1.5 - 1e-6)
    })
    expect(lower?.passes ?? 0).toBeLessThanOrEqual(upper!.passes)
  }, 60_000)

  it('keeps out of what is blocked in front of the part, at any height', () => {
    const clamp = region(rect(25, -30, 10, 33))
    const r = prove(strip({ size: [60, 30], region: region(rect(-9, -9, 78, 14)), blocked: clamp }))
    let at: Vec2 | undefined
    for (const m of r.out.toolpath.passes.flatMap((p) => p.moves)) {
      if (m.kind === 'drill') continue
      if (at !== undefined && m.to[2] < 2 - 1e-6)
        for (let k = 0; k <= 50; k++) {
          const x = at[0] + ((m.to[0] - at[0]) * k) / 50
          const y = at[1] + ((m.to[1] - at[1]) * k) / 50
          const d = Math.hypot(Math.max(25 - x, x - 35, 0), Math.max(y - 3, 0))
          expect(d).toBeGreaterThan(3 - 0.01)
        }
      at = [m.to[0], m.to[1]]
    }
  }, 60_000)

  it('DF1140: over a high clamp the lift is high, the feed down still starts at the retract height', () => {
    const base = strip({
      size: [60, 30],
      region: region(rect(-9, -9, 78, 14)),
      blocked: region(rect(25, -30, 10, 33)),
    })
    const input = { ...base, heights: { ...base.heights, clearanceHeight: 20 } }
    const moves = prove(input).out.toolpath.passes.flatMap((p) => p.moves)
    let z = Infinity
    let lifted = 0
    for (const m of moves) {
      if (m.kind === 'drill') continue
      if (m.kind === 'rapid' && m.to[2] === 20) lifted++
      else if (m.kind !== 'rapid' && m.to[2] < z)
        expect(z).toBeLessThanOrEqual(input.heights.retractHeight + 1e-6)
      z = m.to[2]
    }
    expect(lifted).toBeGreaterThan(1)
  }, 60_000)

  describe('DF1142: the steps of a slope open at both ends, a high clamp beside them', () => {
    // the slope falls to the stock's left edge: every level is narrower
    const pocket = (clampAt: number): SidePassInput => {
      const base = strip({ size: [160, 26], region: region(rect(-9, -9, 15, 44)), R: 3.11 })
      return {
        ...base,
        heights: { retractHeight: 1, clearanceHeight: 20 },
        operation: {
          levels: [0, 1, 2].map((i) => ({
            z: -1.4 * (i + 1),
            top: -1.4 * i,
            region: region(rect(-9, -9, 15 - 1.4 * i, 44)),
          })),
          blocked: region(rect(clampAt, 5, 30, 16)),
        },
      }
    }
    /** The returns by the height they cross at, and the time (min) at the user's rapid rates. */
    const links = (input: SidePassInput) => {
      const r = prove(input)
      const moves = r.out.toolpath.passes.flatMap((p) => p.moves)
      const across = new Map<number, number>()
      let [lifts, minutes] = [0, 0]
      let at: Vec3 | undefined
      for (const m of moves) {
        if (m.kind === 'drill') continue
        if (at !== undefined) {
          const xy = Math.hypot(m.to[0] - at[0], m.to[1] - at[1])
          const dz = Math.abs(m.to[2] - at[2])
          if (m.kind === 'rapid') {
            minutes += Math.max(xy / 3000, dz / 800)
            if (m.to[2] === 20 && at[2] < 20) lifts++
            if (xy > 1e-6) across.set(at[2], (across.get(at[2]) ?? 0) + 1)
          } else if (m.kind !== 'dwell') minutes += Math.max(xy, dz) / m.feed
        }
        at = m.to
      }
      return { lifts, minutes, across, lows: r.lows, passes: r.out.levels.map((l) => l.passes) }
    }

    it('far away: no return crosses above the retract height, most stay in the lane just cut', () => {
      const r = links(pocket(100))
      // only the way out at the end
      expect(r.lifts).toBe(1)
      expect(Math.max(...r.across.keys())).toBe(1)
      const total = r.passes.reduce((a, b) => a + b, 0)
      expect(r.across.get(1) ?? 0).toBeLessThanOrEqual(total / 2)
      expect(r.lows).toBeGreaterThan(total / 2)
    }, 60_000)

    it('DF1151: levels cut one call after the other go on as if cut in one', () => {
      const levels = (out: SidePasses) => out.toolpath.passes.flatMap((p) => p.moves)
      for (const trust of [{}, { trustSetup: true as const }]) {
        const input = { ...pocket(100), ...trust }
        const whole = expectOk(generateSidePasses(input, port))
        const moves: Toolpath['passes'][number]['moves'][number][] = []
        let from: SideTrack | undefined
        for (const l of input.operation.levels) {
          const one = { ...input, operation: { ...input.operation, levels: [l] } }
          const out = expectOk(generateSidePasses(one, port, undefined, from))
          expect(out.joined === true).toBe(from !== undefined)
          if (from !== undefined) moves.pop()
          moves.push(...levels(out))
          from = out.track
        }
        expect(moves).toEqual(levels(whole))
        // other workholding: from the clearance height, as a first call
        const other = pocket(120)
        const anew = expectOk(generateSidePasses({ ...other, ...trust }, port, undefined, from))
        expect(anew.joined).toBeUndefined()
        expect(levels(anew)).toEqual(
          levels(expectOk(generateSidePasses({ ...other, ...trust }, port))),
        )
      }
    }, 60_000)

    // heavy: three strips swept, 3–4 s alone
    it(
      'DF1157: a trusted setup comes down at rapid, but never near the bottom',
      { tags: ['heavy'] },
      () => {
        const off = links(pocket(100))
        const input = { ...pocket(100), trustSetup: true as const }
        const on = links(input)
        expect(on.lifts).toBe(1)
        expect(on.passes).toEqual(off.passes)
        expect(on.minutes).toBeLessThan(off.minutes)
        expect(on.across.get(1) ?? 0).toBeLessThanOrEqual(off.across.get(1) ?? 0)
        const plunges = (x: SidePassInput) =>
          expectOk(generateSidePasses(x, port))
            .toolpath.passes.flatMap((p) => p.moves)
            .filter((m) => m.kind === 'line' && m.role === 'plunge').length
        expect(plunges(input)).toBe(0)
        // a stock hardly thicker than the cut: the last half millimetre to its bottom is fed
        const thin = { ...input, stock: { ...input.stock, thickness: 4.3 } }
        prove(thin)
        // DF1151: once per level, the way to the next pass of the same level stays down
        expect(plunges(thin)).toBe(1)
      },
    )

    it('DF1157: near workholding a trusted setup lifts over it as before', () => {
      const near = { ...pocket(HOLDER_REACH - 10), trustSetup: true as const }
      const r = links(near)
      expect(r.lifts).toBeGreaterThan(1)
      expect(r.across.has(1)).toBe(false)
    }, 60_000)

    it('near: a return not proven clear still lifts over it', () => {
      const r = links(pocket(HOLDER_REACH - 10))
      expect(r.lifts).toBeGreaterThan(1)
      expect(r.across.has(1)).toBe(false)
    }, 60_000)
  })

  // heavy: two pockets swept with the engagement measured, 4 s alone
  it(
    'steady (DF1065): never over the load, the corners left; a level like the one above the same',
    { tags: ['heavy'] },
    () => {
      const pocket = region(rect(10, -9, 26, 19))
      const base = strip({ size: [46, 20], region: pocket })
      const input = {
        ...base,
        operation: {
          levels: [
            { z: -1.5, top: 0, region: pocket },
            { z: -3, top: -1.5, region: pocket },
          ],
        },
      }
      const whole = prove(input)
      const r = prove({ ...input, strategy: { ...base.strategy, steady: true } })
      nothingHeld(r)
      const [upper, lower] = r.out.levels
      expect(lower!.passes).toBe(upper!.passes)
      expect(regionArea(lower!.swept!)).toBeCloseTo(regionArea(upper!.swept!), 3)
      // one pass per distance, the corners' passes left out; without it they read up to 90°
      expect(upper!.passes).toBeLessThan(whole.out.levels[0]!.passes)
      expect(whole.out.levels[0]!.maxDeg).toBeGreaterThan(upper!.maxDeg + 20)
      expect(regionArea(upper!.swept!)).toBeLessThan(regionArea(whole.out.levels[0]!.swept!))
    },
  )

  it('refuses a level deeper than its feed is rated for', () => {
    const base = strip({ size: [60, 30], region: region(rect(-9, -9, 78, 14)) })
    const e = expectErrCode(
      generateSidePasses(
        {
          ...base,
          operation: { levels: [{ z: -2, top: 0, region: base.operation.levels[0]!.region }] },
        },
        port,
      ),
      'plan.check',
    )
    expect(e.issues.map((i) => i.rule)).toContain('atMost')
  })
})

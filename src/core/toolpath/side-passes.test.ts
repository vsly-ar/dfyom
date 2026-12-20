/**
 * Side passes (docs/plans/proposal-side-entry.md#se-b-implementation-notes) on a height field:
 * the engagement stays within the load but for corners, the tool comes in from the open side, no
 * rapid meets or passes beside standing stock, nothing that stands is cut, and all the tool can
 * reach is.
 */
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { regionLoops, type Loop, type Region } from '../geometry/2d/model'
import { hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { faceRectangle } from '../geometry/open-sides'
import type { Vec2 } from '../geometry/model'
import type { Vec3 } from './model'
import { flattenLoop, loadAngle, MIN_CUTTING_RADIUS } from './region-adaptive'
import { PAD_SHARE } from './region-open-entry'
import { generateSidePasses, linkMost, SIDE_CORNER_DEG, type SidePassInput } from './side-passes'
import { rapidsBesideStock } from './testing/beside-stock-oracle'
import { CLAMP_TOP, clampInput, clampRest } from './testing/clamp-slope'
import { measureEngagement, rasterMaterial } from './testing/engagement'
import { random } from './testing/region-fixtures'

const port = nodeRegion2d()
const CELL = 0.05
const region = (outer: Loop, ...holes: Loop[]): Region => ({ pieces: [{ outer, holes }] })

function inside(r: Region): (p: Vec2) => boolean {
  const polys = regionLoops(r).map((l) => flattenLoop(l, 0.001))
  return ([x, y]) => {
    let odd = false
    for (const pts of polys)
      pts.forEach((a, i) => {
        const b = pts[(i + 1) % pts.length]!
        if (a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]))
          odd = !odd
      })
    return odd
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
  // up, or straight down where a fed move has had the tool, that deep. Every way down is in the
  // air, no nearer the edge than the other entries from there
  const moves = tp.passes.flatMap((p) => p.moves)
  const fed: Vec3[] = []
  let returns = 0
  let overs = 0
  moves.forEach((m, i) => {
    if (m.kind === 'drill') return
    const before = moves[i - 1]
    const from = before === undefined || before.kind === 'drill' ? undefined : before.to
    if (m.kind !== 'rapid') fed.push(m.to)
    if (from === undefined) return
    const still = Math.hypot(m.to[0] - from[0], m.to[1] - from[1]) < 1e-6
    // from a way down to the start: short, all of it the plunge's own room but a sliver
    const prev = moves[i - 2]
    const down = prev !== undefined && prev.kind !== 'drill' && prev.to[2] > from[2] + 1e-6
    if (m.kind === 'line' && m.role === 'link' && down && m.to[2] === from[2] && !still) {
      expect(Math.hypot(m.to[0] - from[0], m.to[1] - from[1])).toBeLessThanOrEqual(
        linkMost(R) + 1e-6,
      )
      overs++
    }
    if (m.kind === 'rapid' && Math.min(m.to[2], from[2]) < input.heights.retractHeight - 1e-6) {
      expect(still).toBe(true)
      if (m.to[2] < from[2]) {
        returns++
        const been = fed.some(
          (p) => Math.hypot(p[0] - m.to[0], p[1] - m.to[1]) < 1e-6 && p[2] < m.to[2] + 1e-6,
        )
        expect(been).toBe(true)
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
  expect(worst).toBeLessThanOrEqual(SIDE_CORNER_DEG + 3)
  for (const m of e.moves) if (m.role !== 'cut') expect(m.maxDeg).toBeLessThanOrEqual(12)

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
    const held = out.levels.find((x) => x.z === l.z)!.held
    const set = held.pieces.length === 0 ? () => false : inside(held)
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
  return { out, e, h, at, cuts, returns, overs, limit: loadAngle(cutting.stepover, R) }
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
    // every plunge in front of the part's open side; the returns between lift. Fed down from the
    // retract height on the first level alone: deeper ones come down where it has been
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
    expect(r.returns).toBeGreaterThan(20)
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

  it('seeded random strips', () => {
    // 25, 35 and 58 were held without need: their rings never reach the air by themselves
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 25, 35, 58]) {
      const rnd = random(seed * 7919)
      const R = 1.5 + 2 * rnd()
      const deep = 1 + rnd() * 1.6 * R
      const a = rnd() < 0.5 ? -9 : 4 + 4 * rnd()
      const b = rnd() < 0.5 ? 59 : 46 - 4 * rnd()
      // every third strip with an island standing in it, at the edge or behind it
      const isle = seed % 3 === 0 ? [hole(rect(20 + 8 * rnd(), 2 * rnd() - 1, 3, 2, 0.5))] : []
      const r = prove(
        strip({
          size: [50, 20],
          region: region(rect(a, -9, b - a, 9 + deep, rnd() < 0.5 ? 0 : 1 + 2 * rnd()), ...isle),
          R,
          load: R * (0.1 + 0.2 * rnd()),
          allowance: 0.1 + 0.3 * rnd(),
          climb: rnd() < 0.7,
        }),
      )
      expect(r.out.levels[0]!.held.pieces, `seed ${seed}`).toEqual([])
      expect(r.out.levels[0]!.passes, `seed ${seed}`).toBeGreaterThan(0)
    }
  }, 120_000)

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

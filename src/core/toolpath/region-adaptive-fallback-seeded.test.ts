// @module-tag heavy
// Hardening DF1075: a seeded rest (SM-8), a partly cleared pocket (DF1161) and an open pocket
// (PF7, DF931) with a piece adaptive cannot cut keep the other pieces adaptive: that piece is cut
// first by an offset run at the slot values, as plain passes do (DF1070, DF1071). Proved with the
// engagement oracle (the adaptive part, from the material the offset part left) and the stock
// oracle (no rapid in material, nothing left, no gouge).
// Spec: docs/plans/proposal-adaptive-clearing.md#per-piece-fallback-df1070-df1071
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../geometry/model'
import type { Region } from '../geometry/2d/model'
import { circle, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { CuttingParams, Toolpath } from './model'
import { generateRegionPocket, regionPocketLevels, type RegionPocketInput } from './region-pocket'
import { proveAdaptive } from './testing/adaptive-proof'
import { measureEngagement, rasterMaterial } from './testing/engagement'
import { endMill, HEIGHTS } from './testing/fixtures'

const port = nodeRegion2d()
// region-adaptive-fallback.test.ts's tool, values and machine
const D = 6.22
const R = D / 2
const T = endMill(D, 20)
const SLOT = {
  slotFeedRate: 435.8,
  slotPlungeRate: 106.1,
  slotStepdown: 0.3732,
  slotStepover: 2.488,
  maxFeed: 3000,
}
const CUT: CuttingParams = {
  spindleSpeed: 15598,
  feedRate: 876.8,
  plungeRate: 106.1,
  stepdown: 2.13,
  stepover: 0.389,
  finishFeedRate: 410,
  adaptive: SLOT,
}
const DEPTH = 6
const ALLOWANCE = 0.2
const TOL = 4

type Operation = RegionPocketInput['operation']
interface Case {
  readonly size: Vec2
  readonly region: Region
  readonly over: Partial<Operation>
  /** Cleared to the floor before the operation. */
  readonly seed?: Region
}

const norm = (...l: Parameters<typeof port.normalise>[0]) => port.normalise(l).unwrap()
const join = (a: Region, b: Region) => port.union(a, b).unwrap()

function input(c: Case): RegionPocketInput {
  const base: RegionPocketInput = {
    planOperationId: 'op-df1075',
    tool: T,
    cutting: CUT,
    heights: HEIGHTS,
    stock: { length: c.size[0], width: c.size[1], thickness: 10 },
    operation: { region: c.region, onZ: 0, depth: DEPTH, ...c.over },
    strategy: {
      entry: 'helix',
      helixDiameter: 0.8 * D,
      rampAngle: 3,
      finishAllowance: ALLOWANCE,
      finishStepdown: DEPTH,
      direction: 'climb',
      clearing: 'adaptive',
    },
    maxFeedRate: [3000, 3000, 1000],
    planner: {
      acceleration: [150, 150, 100],
      junctionDeviation: 0.01,
      arcTolerance: 0.002,
      blocks: 35,
    },
  }
  if (c.seed === undefined) return base
  const levels = regionPocketLevels(base).map((z) => ({ z, cleared: c.seed! }))
  return { ...base, operation: { ...base.operation, seed: { levels } } }
}

/** A dogbone relief through a corner of a rectangle (`sx`, `sy`: into it). */
const relief = (cx: number, cy: number, sx: number, sy: number, r = R + 0.01): Region => {
  return norm(circle(cx + (sx * r) / Math.SQRT2, cy + (sy * r) / Math.SQRT2, r))
}

const slab = (size: Vec2) => ({ length: size[0], width: size[1] })

const CASES: Record<string, Case> = {
  // a Ø12 roughing left the walls' corners and the 9 mm slot beside the pocket
  'rest: a pocket and a slot the roughing did not fit': {
    size: [70, 55],
    region: norm(rect(5, 5, 40, 30, 4), rect(5, 40, 60, 9, 4.5)),
    over: {},
    seed: norm(rect(5.3, 5.3, 25, 29.4, 6)),
  },
  'rest: a dogbone pocket, half of it cleared': {
    size: [50, 40],
    region: [
      relief(5, 5, 1, 1),
      relief(45, 5, -1, 1),
      relief(45, 35, -1, -1),
      relief(5, 35, 1, -1),
    ].reduce(join, norm(rect(5, 5, 40, 30, 4))),
    over: {},
    seed: norm(rect(5.3, 5.3, 20, 29.4, 6)),
  },
  'open: a pocket at the edge and a slot beside it': {
    size: [70, 60],
    region: norm(rect(-6, 5, 36, 30, 4), rect(5, 42, 55, 9, 4.5)),
    over: { entryFrom: { frame: slab([70, 60]), stock: slab([70, 60]) } },
  },
  // the frame 8 mm inside the stock's edge: a ramp in the waste
  'open: a framed pocket and a slot beside it': {
    size: [80, 60],
    region: norm(rect(7, 5, 33, 30, 4), rect(15, 42, 55, 9, 4.5)),
    over: {
      entryFrom: { frame: { length: 70, width: 60, at: [10, 0] }, stock: slab([80, 60]) },
      fromEdge: true,
    },
  },
  'open: a pocket at the edge with relieved corners': {
    size: [60, 50],
    region: join(
      join(norm(rect(-6, 10, 36, 28, 4)), relief(30, 10, -1, 1)),
      relief(30, 38, -1, -1),
    ),
    over: { entryFrom: { frame: slab([60, 50]), stock: slab([60, 50]) } },
  },
}
// DF1322: reliefs larger than the tool
CASES['rest: a dogbone pocket of 1.2 R, half of it cleared'] = {
  ...CASES['rest: a dogbone pocket, half of it cleared']!,
  region: [
    relief(5, 5, 1, 1, 1.2 * R),
    relief(45, 5, -1, 1, 1.2 * R),
    relief(45, 35, -1, -1, 1.2 * R),
    relief(5, 35, 1, -1, 1.2 * R),
  ].reduce(join, norm(rect(5, 5, 40, 30, 4))),
}
CASES['open: a pocket at the edge with corners relieved by 1.2 R'] = {
  ...CASES['open: a pocket at the edge with relieved corners']!,
  region: join(
    join(norm(rect(-6, 10, 36, 28, 4)), relief(30, 10, -1, 1, 1.2 * R)),
    relief(30, 38, -1, -1, 1.2 * R),
  ),
}
CASES['partly: a pocket and a slot, part of the pocket cleared'] = {
  ...CASES['rest: a pocket and a slot the roughing did not fit']!,
}

const prepared = (name: string): RegionPocketInput => {
  const c = CASES[name]!
  if (c.seed === undefined) return input(c)
  const over = name.startsWith('partly')
    ? { partly: { claim: c.seed, floorDepth: DEPTH } }
    : { restAfter: { cleared: c.seed, floorDepth: DEPTH } }
  return input({ ...c, over: over as Partial<Operation> })
}

const CELL = 0.05
const SAMPLING = { step: 0.1, angleStep: 2 }
/** The oracles' grid reaches past the stock (air there). */
const MARGIN = 10

function grid(c: Case) {
  const bounds = {
    min: [-MARGIN, -MARGIN] as Vec2,
    max: [c.size[0] + MARGIN, c.size[1] + MARGIN] as Vec2,
  }
  const nu = Math.ceil((bounds.max[0] - bounds.min[0]) / CELL)
  const at = (i: number, j: number): Vec2 => [
    bounds.min[0] + (i + 0.5) * CELL,
    bounds.min[1] + (j + 0.5) * CELL,
  ]
  const inStock = ([x, y]: Vec2) => x > 0 && x < c.size[0] && y > 0 && y < c.size[1]
  const h = new Float32Array(nu * Math.ceil((bounds.max[1] - bounds.min[1]) / CELL))
  for (const k of h.keys()) {
    const p = at(k % nu, Math.floor(k / nu))
    if (!inStock(p) || (c.seed !== undefined && port.contains(c.seed, p))) h[k] = -DEPTH
  }
  return { bounds, h, nu, at, inStock }
}

/** The offset part (before the first measured pass) and the adaptive part, both proved. */
function proved(c: Case, inp: RegionPocketInput, tp: Toolpath) {
  const k = tp.passes.findIndex((p) => p.engagement !== undefined)
  expect(k).toBeGreaterThan(0)
  const offset = { ...tp, passes: tp.passes.slice(0, k) }
  const adaptive = { ...tp, passes: tp.passes.slice(k) }
  const { bounds, h, nu, at, inStock } = grid(c)
  // no lag: a sliver's ring is shorter than it, its retract would read material just cut
  const model = rasterMaterial({ radius: R, bounds, cell: CELL, initial: h, lag: 0 })
  expect(measureEngagement(offset, model, SAMPLING).rapidsInMaterial).toBe(0)
  const from = c.over.entryFrom
  const pr = proveAdaptive(adaptive, {
    radius: R,
    optimalLoad: CUT.stepover,
    centre: port.offset(inp.operation.region, R + ALLOWANCE).unwrap(),
    bounds,
    cell: CELL,
    initial: model.heights(),
    sampling: SAMPLING,
    entries:
      from === undefined || !('at' in from.frame)
        ? []
        : adaptive.passes.flatMap((p) =>
            p.moves.flatMap((m, i): (readonly [Vec2, Vec2])[] => {
              const was = p.moves[i - 1]
              if (m.kind !== 'line' || m.role !== 'ramp' || was === undefined) return []
              if (!('to' in was)) return []
              return [
                [
                  [was.to[0], was.to[1]],
                  [m.to[0], m.to[1]],
                ],
              ]
            }),
          ),
  })
  expect(pr.rapidsInMaterial).toBe(0)
  expect(pr.passes.max, pr.explain(pr.passes)).toBeLessThanOrEqual(pr.limit + TOL)
  // the whole toolpath: what the tool reaches of the region is cut to the floor, nothing outside
  // it (a frame's waste aside: the pad lies there)
  measureEngagement(adaptive, model, SAMPLING)
  const end = model.heights()
  const reach = port.offset(port.offset(inp.operation.region, R).unwrap(), -R + 0.1).unwrap()
  const outer = port.offset(inp.operation.region, -0.1).unwrap()
  let left = 0
  let gouged = 0
  for (let key = 0; key < end.length; key += 3) {
    const p = at(key % nu, Math.floor(key / nu))
    if (!inStock(p)) continue
    if (end[key]! > -DEPTH + 0.01 && port.contains(reach, p)) left++
    if (end[key]! >= h[key]! - 1e-6 || port.contains(outer, p)) continue
    if (from !== undefined && 'at' in from.frame && p[0] < 10) continue
    gouged++
  }
  expect({ left, gouged }).toEqual({ left: 0, gouged: 0 })
  return { offset, adaptive }
}

const cutsOf = (tp: Toolpath) =>
  tp.passes.flatMap((p) =>
    p.moves.flatMap((m) =>
      (m.kind === 'line' || m.kind === 'arc') && m.role === 'cut' ? [m] : [],
    ),
  )

/** The offset part's cuts: at most the slot feed, at the slot stepdown's levels. */
function offsetRated(offset: Toolpath) {
  const c = cutsOf(offset)
  expect(c.length).toBeGreaterThan(0)
  for (const m of c) expect(m.feed).toBeLessThanOrEqual(SLOT.slotFeedRate + 1e-6)
  expect(new Set(c.map((m) => m.to[2].toFixed(4))).size).toBe(
    Math.ceil(DEPTH / SLOT.slotStepdown - 1e-9),
  )
}

describe('DF1075: per piece, seeded and open passes', () => {
  it.each(Object.keys(CASES))('%s', { timeout: 120_000 }, (name) => {
    const c = CASES[name]!
    const inp = prepared(name)
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveUnused).toBeUndefined()
    expect(tp.adaptiveFallbacks).toContain(name.includes('slot') ? 'narrow' : 'boundary')
    const { offset } = proved(c, inp, tp)
    offsetRated(offset)
  })

  it('every piece narrow: the offset rest whole, as before', () => {
    const c: Case = {
      size: [70, 20],
      region: norm(rect(5, 5, 60, 9, 4.5)),
      over: {},
      seed: norm(rect(5.3, 5.3, 20, 8.4, 4)),
    }
    const inp = input({
      ...c,
      over: { restAfter: { cleared: c.seed!, floorDepth: DEPTH } },
    })
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toEqual(['narrow'])
    expect(tp.adaptiveUnused).toBe(true)
    expect(tp.passes.every((p) => p.engagement === undefined)).toBe(true)
  })

  it('H1 slots of an open pocket are cut at the slot values, not adaptive’s', () => {
    const c = CASES['open: a pocket at the edge and a slot beside it']!
    const slot = { a: [10, 50] as Vec2, b: [40, 50] as Vec2, openA: false, openB: false }
    const tp = generateRegionPocket(
      input({
        ...c,
        region: norm(rect(-6, 5, 36, 30, 4)),
        over: { ...c.over, slots: [slot] },
      }),
      port,
    ).unwrap()
    expect(tp.adaptiveFallbacks).toBeUndefined()
    const along = cutsOf(tp).filter((m) => Math.abs(m.to[1] - 50) < 1e-6)
    expect(along.length).toBeGreaterThan(0)
    for (const m of along) expect(m.feed).toBeLessThanOrEqual(SLOT.slotFeedRate + 1e-6)
  })
})

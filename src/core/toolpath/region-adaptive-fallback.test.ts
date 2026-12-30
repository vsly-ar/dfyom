// @module-tag heavy
// Hardening DF1070, DF1071: an adaptive pass's pieces it cannot cut (a narrow slot, a corner
// relief's lobe, H1's slots) are cut first as an offset roughing at the slot values (the offset
// pocket's rating), level by level at its stepdown; the other pieces stay adaptive. Proved with
// the engagement oracle (the adaptive part, from the material the offset part left) and the stock
// oracle (the whole toolpath: no rapid in material, nothing left, no gouge).
// Spec: docs/plans/proposal-adaptive-clearing.md#per-piece-fallback-df1070-df1071
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../geometry/model'
import type { Loop, Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { relieveShape } from '../geometry/relief'
import { Ok } from '../../shared/result'
import { circle, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { CuttingParams, Move, Toolpath } from './model'
import type { PlannerSettings } from './motion-time'
import { EARLY_CORNER_DEG, loadAngle, MIN_CUTTING_RADIUS, sharpestCorner } from './region-adaptive'
import { generateRegionPocket, openedPiece, type RegionPocketInput } from './region-pocket'
import { ringTree } from './region-rings'
import { proveAdaptive } from './testing/adaptive-proof'
import { meanForce, measureEngagement, rasterMaterial } from './testing/engagement'
import { endMill, HEIGHTS } from './testing/fixtures'
import { Heightmap, steps } from './testing/oracles'
import { regionCoverage } from './testing/region-coverage'
import { replay } from './testing/stock-oracle'

const port = nodeRegion2d()
// the user's wexme 1/4" 1F in 6063 on the 3020 (planner: $120–$122, 35 blocks)
const D = 6.22
const R = D / 2
const T = endMill(D, 20)
const RATES = [3000, 3000, 1000] as const
const PLANNER: PlannerSettings = {
  acceleration: [150, 150, 100],
  junctionDeviation: 0.01,
  arcTolerance: 0.002,
  blocks: 35,
}
/** Adaptive at the 50 % start, its slot values the offset pocket's (DF1070). */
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
/** A 1/8" at half that load. */
const SMALL: CuttingParams = {
  ...CUT,
  stepdown: 1,
  stepover: 0.19,
  adaptive: { ...SLOT, slotStepdown: 0.25, slotStepover: 1.24 },
}
const DEPTH = 6
const ALLOWANCE = 0.2
/** The engagement oracle's sampling over the limit (degrees, as region-adaptive.test.ts). */
const TOL = 4

function input(region: Region, size: Vec2, over: Partial<RegionPocketInput['operation']> = {}) {
  const inp: RegionPocketInput = {
    planOperationId: 'op-df1070',
    tool: T,
    cutting: CUT,
    heights: HEIGHTS,
    stock: { length: size[0], width: size[1], thickness: 10 },
    operation: { region, onZ: 0, depth: DEPTH, ...over },
    strategy: {
      entry: 'helix',
      helixDiameter: 0.8 * D,
      rampAngle: 3,
      finishAllowance: ALLOWANCE,
      finishStepdown: DEPTH,
      direction: 'climb',
      clearing: 'adaptive',
    },
    maxFeedRate: RATES,
    planner: PLANNER,
  }
  return inp
}

/** The offset part (the passes before the first one the adaptive generator measured) and the rest. */
function parts(tp: Toolpath): { offset: Toolpath; adaptive: Toolpath } {
  const k = tp.passes.findIndex((p) => p.engagement !== undefined)
  expect(k).toBeGreaterThan(0)
  return {
    offset: { ...tp, passes: tp.passes.slice(0, k) },
    adaptive: { ...tp, passes: tp.passes.slice(k) },
  }
}

const cuts = (tp: Toolpath): Extract<Move, { kind: 'line' | 'arc' }>[] =>
  tp.passes.flatMap((p) =>
    p.moves.flatMap((m) =>
      (m.kind === 'line' || m.kind === 'arc') && m.role === 'cut' ? [m] : [],
    ),
  )

/** The adaptive part proved from the material the offset part left; the whole by the stock oracle. */
function proved(inp: RegionPocketInput, tp: Toolpath, size: Vec2, cell = 0.025) {
  const { offset, adaptive } = parts(tp)
  const T = inp.tool
  const R = T.diameter / 2
  const cut = inp.cutting
  const bounds = { min: [0, 0] as Vec2, max: size }
  const model = rasterMaterial({ radius: R, bounds, cell })
  measureEngagement(offset, model, { step: 0.1, angleStep: 2 })
  const pr = proveAdaptive(adaptive, {
    radius: R,
    optimalLoad: cut.stepover,
    centre: port.offset(inp.operation.region, R + inp.strategy.finishAllowance).unwrap(),
    bounds,
    cell,
    initial: model.heights(),
    sampling: { step: 0.1, angleStep: 2 },
  })
  expect(pr.rapidsInMaterial).toBe(0)
  expect(pr.passes.max, pr.explain(pr.passes)).toBeLessThanOrEqual(pr.limit + TOL)
  // DF1090: the mean force of the load at each cut's feed, in the loop's corners too
  const list = steps(adaptive)
  for (const m of pr.result.moves) {
    const { feed, engagement } = list[m.step]!.move as { feed: number; engagement?: number }
    if (m.role !== 'cut' || engagement === undefined) continue
    const force = meanForce(m.maxDeg - 4, feed, loadAngle(cut.stepover, R), cut.feedRate)
    expect(force).toBeLessThanOrEqual(1.02)
  }
  const stock = replay(new Heightmap(size[0], size[1], 0.05), [{ tool: T, tp }], {
    size: { length: size[0], width: size[1] },
  })
  expect(stock.rapidsInMaterial).toBe(0)
  const cov = regionCoverage(
    inp.operation.region,
    port.offset(inp.operation.region, R).unwrap(),
    tp,
    T,
    { length: size[0], width: size[1] },
    -DEPTH,
    0.1,
  )
  expect(cov.leftover).toBeLessThan(0.5)
  expect(cov.gouge).toBe(0)
  return { offset, adaptive }
}

/** The offset part's cuts: at most the slot feed, at the slot stepdown's levels. */
function offsetRated(offset: Toolpath) {
  const c = cuts(offset)
  expect(c.length).toBeGreaterThan(0)
  for (const m of c) expect(m.feed).toBeLessThanOrEqual(SLOT.slotFeedRate + 1e-6)
  const levels = new Set(c.map((m) => m.to[2].toFixed(4)))
  expect(levels.size).toBe(Math.ceil(DEPTH / SLOT.slotStepdown - 1e-9))
}

/** The whole pass as the offset pocket at the slot values. */
function whole(inp: RegionPocketInput): Toolpath {
  const { clearing: _, ...strategy } = inp.strategy
  const cutting: CuttingParams = {
    spindleSpeed: CUT.spindleSpeed,
    feedRate: SLOT.slotFeedRate,
    plungeRate: SLOT.slotPlungeRate,
    stepdown: SLOT.slotStepdown,
    stepover: SLOT.slotStepover,
    finishFeedRate: 410,
  }
  return generateRegionPocket({ ...inp, cutting, strategy }, port).unwrap()
}

/** A rectangle with a dogbone relief (radius r, through the corner) at each corner. */
function dogbone(x: number, y: number, w: number, h: number, r: number): Region {
  let reg = port.normalise([rect(x, y, w, h)]).unwrap()
  const a = r / Math.SQRT2
  for (const [cx, cy, sx, sy] of [
    [x, y, 1, 1],
    [x + w, y, -1, 1],
    [x + w, y + h, -1, -1],
    [x, y + h, 1, -1],
  ] as const)
    reg = port.union(reg, port.normalise([circle(cx + sx * a, cy + sy * a, r)]).unwrap()).unwrap()
  return reg
}

describe('DF1070: per piece, the narrow pieces at the offset rating', () => {
  it('a pocket and a narrow slot in one pass: the slot offset first, the pocket adaptive', () => {
    const size: Vec2 = [70, 55]
    const region = port.normalise([rect(5, 5, 40, 30, 4), rect(5, 40, 60, 9, 4.5)]).unwrap()
    const inp = input(region, size)
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toEqual(['narrow'])
    const { offset, adaptive } = proved(inp, tp, size)
    offsetRated(offset)
    // the offset part cuts the slot only, the adaptive roughing the pocket only
    for (const m of cuts(offset)) expect(m.to[1]).toBeGreaterThan(40)
    const rough = { ...adaptive, passes: adaptive.passes.filter((p) => p.kind === 'rough') }
    for (const m of cuts(rough)) expect(m.to[1]).toBeLessThan(35)
    // faster than the whole pass as that offset pocket (the faster of the two is cut)
    expect(tp.stats.estimatedSeconds).toBeLessThan(whole(inp).stats.estimatedSeconds)
  }, 180_000)

  it('every piece narrow: the whole pass is the offset pocket at the slot values', () => {
    const size: Vec2 = [50, 20]
    const inp = input(port.normalise([rect(5, 5, 40, 9, 4.5)]).unwrap(), size)
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toEqual(['narrow'])
    expect(tp.adaptiveUnused).toBe(true)
    const { adaptiveFallbacks: _, adaptiveUnused: _unused, ...rest } = tp
    expect(rest).toEqual(whole(inp))
  })

  it('H1 slots of an adaptive pass are cut at the slot values, not adaptive’s', () => {
    const size: Vec2 = [50, 50]
    const region = port.normalise([rect(5, 5, 30, 20, 4)]).unwrap()
    const slot = { a: [10, 40] as Vec2, b: [40, 40] as Vec2, openA: false, openB: false }
    const inp = input(region, size, { slots: [slot] })
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toBeUndefined()
    const { offset } = parts(tp)
    const along = cuts(tp).filter((m) => Math.abs(m.to[1] - 40) < 1e-6)
    expect(along.length).toBeGreaterThan(0)
    for (const m of along) expect(m.feed).toBeLessThanOrEqual(SLOT.slotFeedRate + 1e-6)
    offsetRated(offset)
  })
})

describe('DF1071: corner reliefs', () => {
  it('a relieved root splits into its opening (no sharp corner) and the lobes’ slivers', () => {
    const region = dogbone(0, 0, 40, 30, R + 0.01)
    const centre = port.offset(region, R).unwrap()
    const [root] = ringTree(port, centre, R, 1).unwrap()
    expect(sharpestCorner(root!.piece, 2 * MIN_CUTTING_RADIUS * R)).toBeLessThan(EARLY_CORNER_DEG)
    const o = openedPiece(port, root!, MIN_CUTTING_RADIUS * D).unwrap()!
    expect(o.main).toHaveLength(1)
    expect(sharpestCorner(o.main[0]!.piece, 2 * MIN_CUTTING_RADIUS * R)).toBeGreaterThanOrEqual(
      EARLY_CORNER_DEG,
    )
    // a sliver at each corner, within the relief's reach of it
    expect(o.rest.length).toBeGreaterThanOrEqual(4)
    const corners: Vec2[] = [
      [0, 0],
      [40, 0],
      [40, 30],
      [0, 30],
    ]
    for (const p of o.rest) {
      const q = p.outer.elements[0]!.a
      expect(Math.min(...corners.map((c) => Math.hypot(c[0] - q[0], c[1] - q[1])))).toBeLessThan(
        2 * D,
      )
    }
    // a root without a sharp corner is left whole
    const round = port.offset(port.normalise([rect(0, 0, 40, 30, 4)]).unwrap(), R).unwrap()
    expect(openedPiece(port, ringTree(port, round, R, 1).unwrap()[0]!, 0.1 * D).unwrap()).toBe(
      undefined,
    )
  })

  it('an opening off by the library’s rounding leaves no film along the edges in the rest', () => {
    const centre = port.offset(dogbone(0, 0, 40, 30, R + 0.01), R).unwrap()
    const [root] = ringTree(port, centre, R, 1).unwrap()
    // the opening comes back 0.04 µm off, as it did in a real pocket: the film between the two
    // tied the corners into ribbons 100 mm long whose ring offsets failed ("an open loop")
    const off = (p: Vec2): Vec2 => [p[0] + 4e-5, p[1] + 4e-5]
    const moved = (l: Loop): Loop => ({
      elements: l.elements.map((e) =>
        e.kind === 'arc'
          ? { ...e, a: off(e.a), b: off(e.b), centre: off(e.centre) }
          : { ...e, a: off(e.a), b: off(e.b) },
      ),
    })
    const rough: Region2dPort = {
      ...port,
      intersect: (a, b) =>
        port.intersect(a, b).map((r) => ({
          pieces: r.pieces.map((x) => ({ outer: moved(x.outer), holes: x.holes.map(moved) })),
        })),
    }
    const o = openedPiece(rough, root!, MIN_CUTTING_RADIUS * D).unwrap()!
    expect(o.rest.length).toBeGreaterThanOrEqual(4)
    for (const p of o.rest) {
      const us = p.outer.elements.map((e) => e.a[0])
      const vs = p.outer.elements.map((e) => e.a[1])
      expect(Math.max(...us) - Math.min(...us)).toBeLessThan(D)
      expect(Math.max(...vs) - Math.min(...vs)).toBeLessThan(D)
      expect(port.offset({ pieces: [p] }, 1.116).isOk()).toBe(true)
    }
  })

  it('a 40 × 30 dogbone pocket stays adaptive; the lobes are cut at the offset rating', () => {
    const size: Vec2 = [50, 40]
    const inp = input(dogbone(5, 5, 40, 30, R + 0.01), size)
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toContain('boundary')
    const { offset } = proved(inp, tp, size)
    offsetRated(offset)
    // the offset part stays at the corners
    const corners: Vec2[] = [
      [5, 5],
      [45, 5],
      [45, 35],
      [5, 35],
    ]
    for (const m of cuts(offset))
      expect(
        Math.min(...corners.map((c) => Math.hypot(c[0] - m.to[0], c[1] - m.to[1]))),
      ).toBeLessThan(2 * D)
  }, 180_000)

  // DF1322: the smallest opening left the loop over its limit or cut nothing off
  it.each([
    ['1/4" 1F, reliefs of 1.1 R', 1.1, T, CUT, 0.2],
    ['1/4" 1F, reliefs of 1.2 R', 1.2, T, CUT, 0.2],
    ['1/4" 1F, reliefs of 1.3 R', 1.3, T, CUT, 0.2],
    ['1/4" 1F, reliefs of 1.2 R, no allowance', 1.2, T, CUT, 0],
    ['1/8" at half the load, reliefs of 1.3 R', 1.3, endMill(D / 2, 20), SMALL, 0.1],
  ] as const)(
    'a dogbone pocket stays adaptive: %s',
    (_name, k, tool, cutting, allowance) => {
      const size: Vec2 = [36, 31]
      const base = input(dogbone(5, 5, 26, 21, (k * tool.diameter) / 2), size)
      const strategy = {
        ...base.strategy,
        helixDiameter: 0.8 * tool.diameter,
        finishAllowance: allowance,
      }
      const inp = { ...base, tool, cutting, strategy }
      const tp = generateRegionPocket(inp, port).unwrap()
      expect(tp.adaptiveUnused).toBeUndefined()
      expect(tp.adaptiveFallbacks).toContain('boundary')
      proved(inp, tp, size)
    },
    180_000,
  )

  // DF1324
  it.each([0.05, 0.3, 0.9])(
    'a T-bone pocket stays adaptive: reliefs %d mm over the tool',
    (clearance) => {
      const size: Vec2 = [36, 31]
      const contour = {
        kind: 'region' as const,
        region: port.normalise([rect(5, 5, 26, 21)]).unwrap(),
      }
      const { shape, relief } = relieveShape(
        { center: [0, 0], contour },
        'pocket',
        1,
        { kind: 'tbone', wall: 'longer', clearance, toolRadius: R },
        () => Ok(port),
      ).unwrap()
      expect(relief.corners).toHaveLength(4)
      if (shape.contour.kind !== 'region') throw new Error('a relieved shape is a region')
      const inp = input(shape.contour.region, size)
      const tp = generateRegionPocket(inp, port).unwrap()
      expect(tp.adaptiveUnused).toBeUndefined()
      proved(inp, tp, size)
    },
    180_000,
  )

  it('a relief moved by a hair does not change what is adaptive', () => {
    for (const dx of [0, 0.001, 0.003, 0.0033, 0.01]) {
      const inp = input(dogbone(5 + dx, 5, 26, 21, 1.1 * R), [36, 31])
      expect(generateRegionPocket(inp, port).unwrap().adaptiveUnused).toBeUndefined()
    }
  }, 60_000)
})

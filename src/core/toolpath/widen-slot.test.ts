// @module-tag heavy
// Adaptive clearing AC7b (ACQ13, docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes):
// an adaptive through outside roughing profile's slot widened into the offcut. The band: the slot's
// own band always, out to 2.2 D + the wall, clipped to the stock's reach, kept out of the
// workholding (grown by its margin), the part's other operations and the aids, naming what
// narrowed it. The clearing of a widened band, proved as AC1/AC7: the engagement oracle, no rapid
// in material, nothing left in the band, nothing cut outside it (the part, a keep-out), the tool's
// disc inside the band; a keep-out that leaves too little room falls back to the slot's offset
// passes; the offset passes ignore the band.
import { describe, expect, it } from 'vitest'
import { regionArea, type Loop, type Region } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { OperationGeometry } from '../geometry/model'
import type { CuttingParams, Toolpath } from './model'
import { LOOP_MAX_DEG } from './region-adaptive'
import {
  generateRegionProfile,
  slotBand,
  type RegionProfileInput,
  type RegionProfileOperation,
} from './region-profile'
import type { KeepOut } from './keep-out'
import { proveAdaptive } from './testing/adaptive-proof'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { regionCoverage } from './testing/region-coverage'
import { violations } from './testing/rules'
import { widenedSlot, WIDEN_SHARE, type WidenArgs } from './widen-slot'

const port = nodeRegion2d()
const D6 = endMill(6)
const R = 3
const WALL = 0.2
const TOL = 4
/** AC7's part: 24 × 18 r4, 20 mm from the stock's edges. */
const PART = rect(20, 20, 24, 18, 4)
const SIZE = { length: 64, width: 58 }
const L = port.normalise([PART]).unwrap()
const DEPTH = 3

/** The roughing profile as its request cuts it: the slot Ø + wall, above its skin. */
function roughing(chain: Loop = PART, slotWidth = 6 + WALL): RegionProfileOperation {
  return {
    chain,
    closed: true,
    side: 'outside',
    slotWidth,
    onZ: 0,
    depth: DEPTH,
    through: false,
    tabs: { positions: [], width: 6, thickness: 1.5 },
    roughing: true,
  }
}

const args = (o: Partial<WidenArgs> = {}): WidenArgs => ({
  operation: roughing(),
  diameter: 6,
  wall: WALL,
  stock: SIZE,
  others: [],
  ...o,
})

const area = (r: Region) => regionArea(r)
const minus = (a: Region, b: Region) => port.difference(a, b).unwrap()
const grown = (r: Region, d: number) => port.offset(r, -d).unwrap()

/**
 * A toe clamp on the front edge (vMin), its grip over the stock at u 24–54, 5 mm deep: with its
 * 2 mm margin it reaches 0.6 mm into the widened band (13.6 mm from the part, which is 20 mm in).
 */
const CLAMP: KeepOut = {
  zones: [
    {
      itemId: 'wh1',
      footprint: {
        kind: 'polygon',
        points: [
          [24, 0],
          [54, 0],
          [54, 5],
          [24, 5],
        ],
      },
      zMax: 25,
    },
  ],
  margin: 2,
}

function input(op: RegionProfileOperation, cut: Partial<CuttingParams> = {}): RegionProfileInput {
  return {
    planOperationId: 'op-widen',
    tool: D6,
    cutting: cutting(D6, { stepover: 0.6, stepdown: 1.5, ...cut }),
    heights: HEIGHTS,
    stock: { ...SIZE, thickness: DEPTH + 0.5 },
    operation: op,
    strategy: {
      entry: 'ramp',
      rampAngle: 3,
      breakthrough: 0.5,
      finishAllowance: WALL,
      direction: 'climb',
      leadRadius: 3,
      clearing: 'adaptive',
    },
    maxFeedRate: RATES,
  }
}

/** The proofs of a widened clearing over `band`: engagement, rapids, coverage, rules. */
function prove(inp: RegionProfileInput, tp: Toolpath, band: Region) {
  const centre = port.offset(band, R + WALL).unwrap()
  const p = proveAdaptive(tp, {
    radius: R,
    optimalLoad: inp.cutting.stepover,
    centre,
    bounds: { min: [0, 0], max: [SIZE.length, SIZE.width] },
    sampling: { step: 0.1, angleStep: 2 },
  })
  // nothing left in the band less its wall, nothing cut outside it
  const cov = regionCoverage(
    port.offset(band, WALL).unwrap(),
    port.offset(band, R + WALL - 1e-3).unwrap(),
    tp,
    D6,
    SIZE,
    -DEPTH,
    0.1,
    0.01,
  )
  // the tool's disc in the band (its centre in the band shrunk by R) below the stock top
  const discs = port.offset(band, R - 1e-3).unwrap()
  const rules = violations(tp, {
    feedRate: Math.max(inp.cutting.feedRate, inp.cutting.adaptive?.slotFeedRate ?? 0) * 1.5,
    linkFeedRate: RATES[0],
    plungeRate: inp.cutting.plungeRate,
    rampAngle: inp.strategy.rampAngle,
    retractZ: inp.heights.retractHeight,
    lowRapids: true,
    clearanceZ: inp.heights.clearanceHeight,
    targetZ: -DEPTH,
    contains: (q) => q[2] > 1e-9 || (q[2] >= -DEPTH - 1e-9 && port.contains(discs, [q[0], q[1]])),
  })
  return { p, cov, rules }
}

describe('AC7b: the widened band', () => {
  it('holds the slot, reaches 2.2 D + the wall, no further, and names nothing it kept', () => {
    const w = widenedSlot(port, args()).unwrap()!
    expect(w.kept).toEqual([])
    const own = slotBand(port, roughing(), L, WALL).unwrap()
    expect(area(minus(own, w.region))).toBeLessThan(1e-6)
    const far = WIDEN_SHARE * 6 + WALL + WALL
    expect(area(minus(w.region, minus(grown(L, far + 1e-3), L)))).toBeLessThan(1e-6)
    // it reaches out there: the band from 2 D to 2.2 D + 2 wall is in it
    expect(area(w.region)).toBeGreaterThan(area(own) * 2)
    expect(area(minus(minus(grown(L, far - 1e-3), L), w.region))).toBeLessThan(1e-3)
  })

  it('applies to an outside roughing loop only, and not to a slot already that wide', () => {
    expect(widenedSlot(port, args({ operation: { ...roughing(), side: 'inside' } })).unwrap()).toBe(
      undefined,
    )
    const { roughing: _r, ...owner } = roughing()
    expect(widenedSlot(port, args({ operation: owner })).unwrap()).toBe(undefined)
    expect(widenedSlot(port, args({ operation: roughing(PART, 14) })).unwrap()).toBe(undefined)
  })

  it('stops at the stock’s reach: past the edge the slot opens to air', () => {
    // 8 mm of offcut: the band (13.6 mm) runs past the stock's edges
    const near = rect(8, 8, 24, 18, 4)
    const size = { length: 40, width: 34 }
    const w = widenedSlot(port, args({ operation: roughing(near), stock: size })).unwrap()!
    const g = R + WALL
    const reach = port
      .normalise([rect(-g, -g, size.length + 2 * g, size.width + 2 * g, 0)])
      .unwrap()
    expect(area(minus(w.region, reach))).toBeLessThan(1e-6)
    expect(w.kept).toEqual([])
  })

  it('keeps out of a clamp (grown by its margin), another operation and an aid, naming each', () => {
    const hole: OperationGeometry = {
      kind: 'drilling',
      id: 'drill1',
      onZ: 0,
      center: [55, 30],
      diameter: 4,
      bottom: { kind: 'through' },
    }
    // a hole inside the part keeps nothing out of the band
    const inPart: OperationGeometry = { ...hole, id: 'drill2', center: [32, 29] }
    const w = widenedSlot(
      port,
      args({
        keepOut: CLAMP,
        others: [hole, inPart],
        aids: [{ id: 'aid1', a: [30, 47], b: [30, 47], r: 2.5 }],
      }),
    ).unwrap()!
    expect(w.kept).toEqual([
      { kind: 'item', id: 'wh1' },
      { kind: 'operation', id: 'drill1' },
      { kind: 'aid', id: 'aid1' },
    ])
    const clampZone = grown(port.normalise([rect(24, 0, 30, 5, 0)]).unwrap(), 2 - 1e-3)
    expect(area(port.intersect(w.region, clampZone).unwrap())).toBeLessThan(1e-6)
    const disc = port.normalise([rect(53, 28, 4, 4, 2)]).unwrap()
    expect(area(port.intersect(w.region, disc).unwrap())).toBeLessThan(1e-6)
    // the slot's own band stays whole
    const own = slotBand(port, roughing(), L, WALL).unwrap()
    expect(area(minus(own, w.region))).toBeLessThan(1e-6)
  })

  it('keeps out of another part: its loop and its slot', () => {
    const other: OperationGeometry = {
      kind: 'profile',
      id: 'profile2',
      shape: {
        center: [61, 29],
        contour: { kind: 'rectangle', length: 10, width: 18, cornerRadius: 2 },
      },
      side: 'outside',
      slotWidth: 3,
      tabs: { count: 0, width: 4, thickness: 1 },
    }
    const w = widenedSlot(port, args({ others: [other] })).unwrap()!
    expect(w.kept).toEqual([{ kind: 'operation', id: 'profile2' }])
    const zone = grown(port.normalise([rect(56, 20, 10, 18, 2)]).unwrap(), 3 - 1e-3)
    expect(area(port.intersect(w.region, zone).unwrap())).toBeLessThan(1e-6)
  })
})

describe('AC7b: a widened slot cleared adaptively', () => {
  it(
    'held at the optimal load, nothing left in the band, nothing cut outside it',
    { timeout: 120_000 },
    () => {
      const w = widenedSlot(port, args()).unwrap()!
      const inp = input({ ...roughing(), widened: w.region })
      const tp = generateRegionProfile(inp, port).unwrap()
      expect(tp.adaptiveFallbacks).toBeUndefined()
      expect(tp.passes.every((p) => p.kind === 'rough')).toBe(true)
      const { p, cov, rules } = prove(inp, tp, w.region)
      expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + TOL)
      expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
      expect(p.rapidsInMaterial).toBe(0)
      expect(cov.gouge).toBe(0)
      expect(cov.belowFloor).toBe(0)
      expect(cov.leftover).toBeLessThan(0.05)
      expect(rules).toEqual([])
    },
  )

  it(
    'round a clamp: the band narrowed there, still adaptive, the clamp never entered',
    { timeout: 120_000 },
    () => {
      const w = widenedSlot(port, args({ keepOut: CLAMP })).unwrap()!
      expect(w.kept).toEqual([{ kind: 'item', id: 'wh1' }])
      const inp = input({ ...roughing(), widened: w.region })
      const tp = generateRegionProfile(inp, port).unwrap()
      expect(tp.adaptiveFallbacks).toBeUndefined()
      const { p, cov, rules } = prove(inp, tp, w.region)
      expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + TOL)
      expect(p.rapidsInMaterial).toBe(0)
      expect(cov.gouge).toBe(0)
      expect(cov.leftover).toBeLessThan(0.05)
      expect(rules).toEqual([])
      // no move below the top brings the tool's disc into the clamp's zone (grip + margin)
      const zone = grown(port.normalise([rect(24, 0, 30, 5, 0)]).unwrap(), 2 - 1e-3)
      const discs = grown(zone, R)
      for (const m of tp.passes.flatMap((x) => x.moves))
        if (m.kind !== 'drill' && m.to[2] < 0)
          expect(port.contains(discs, [m.to[0], m.to[1]])).toBe(false)
    },
  )

  it('a keep-out leaving too little room: the slot’s offset passes (the fallback named)', () => {
    // a clamp grip reaching to 5 mm from the part all along its front side: the band there is
    // the slot's own, too narrow to turn in (the boundary loop and the piece read `narrow`)
    const tight: KeepOut = {
      zones: [
        {
          itemId: 'wh2',
          footprint: {
            kind: 'polygon',
            points: [
              [0, 0],
              [64, 0],
              [64, 13],
              [0, 13],
            ],
          },
          zMax: 25,
        },
      ],
      margin: 2,
    }
    const w = widenedSlot(port, args({ keepOut: tight })).unwrap()!
    expect(w.kept).toEqual([{ kind: 'item', id: 'wh2' }])
    const inp = input({ ...roughing(), widened: w.region })
    const tp = generateRegionProfile(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toBeDefined()
    const { widened: _w, ...plain } = inp.operation
    expect(tp.passes).toEqual(
      generateRegionProfile({ ...inp, operation: plain }, port).unwrap().passes,
    )
  })

  it('the offset passes ignore the band', () => {
    const w = widenedSlot(port, args()).unwrap()!
    const { clearing: _c, ...st } = input(roughing()).strategy
    const plain = { ...input(roughing()), strategy: st }
    const withBand = { ...plain, operation: { ...plain.operation, widened: w.region } }
    expect(generateRegionProfile(withBand, port).unwrap()).toEqual(
      generateRegionProfile(plain, port).unwrap(),
    )
  })
})

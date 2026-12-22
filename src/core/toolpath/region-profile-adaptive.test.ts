// @module-tag heavy
// Adaptive clearing AC7 (docs/plans/proposal-adaptive-clearing.md#ac7-implementation-notes): a
// profile's slot (a slot wider than the tool, a roughing profile's band) cleared adaptively, proved
// as AC1's pockets: the engagement oracle on every rough move (passes at the optimal load, the
// helix bore and the boundary loop's corners the documented exceptions), no rapid in material,
// the coverage oracle (nothing left in the slot, no gouge, tabs kept) and the generic rules. A
// slot the tool cannot turn in, rest machining and an offset profile are the offset passes.
import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../geometry/model'
import type { Loop, Region } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { regionContains } from '../geometry/2d/measure'
import { diskHitsGeneralBands, generalTabBands } from '../geometry/tab-bands'
import { offsetCutting } from './common'
import type { CuttingParams, Toolpath } from './model'
import { LOOP_MAX_DEG } from './region-adaptive'
import {
  generateRegionProfile,
  slotBand,
  type RegionProfileInput,
  type RegionProfileOperation,
  type RegionProfileStrategy,
} from './region-profile'
import { proveAdaptive } from './testing/adaptive-proof'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { regionCoverage } from './testing/region-coverage'
import { violations } from './testing/rules'

const port = nodeRegion2d()
const D6 = endMill(6)
const R = 3
const A = 0.2
/** Over the limit a pass may read in the oracle at its 2° probes (as region-adaptive.test.ts). */
const TOL = 4
/** The part: a 24 × 18 rectangle with r 4 corners, 20 mm from the stock's edges. */
const PART = rect(20, 20, 24, 18, 4)
const SIZE = { length: 64, width: 58 }

function input(
  chain: Loop,
  o: Partial<Omit<RegionProfileOperation, 'chain'>> & {
    strategy?: Partial<RegionProfileStrategy>
    cutting?: Partial<CuttingParams>
    adaptive?: boolean
  } = {},
): RegionProfileInput {
  return {
    planOperationId: 'op-profile-adaptive',
    tool: D6,
    // the optimal load 0.1 D as the stepover (AC1)
    cutting: cutting(D6, { stepover: 0.6, stepdown: 1.5, ...o.cutting }),
    heights: HEIGHTS,
    stock: { length: SIZE.length, width: SIZE.width, thickness: 3 },
    operation: {
      chain,
      closed: o.closed ?? true,
      side: o.side ?? 'outside',
      slotWidth: o.slotWidth ?? 14,
      onZ: 0,
      depth: o.depth ?? 3,
      through: o.through ?? false,
      tabs: o.tabs ?? { positions: [], width: 6, thickness: 1.5 },
      ...(o.roughing === true ? { roughing: true as const } : {}),
      ...(o.restAfter === undefined ? {} : { restAfter: o.restAfter }),
    },
    strategy: {
      entry: 'ramp',
      rampAngle: 3,
      breakthrough: 0.5,
      finishAllowance: A,
      direction: 'climb',
      leadRadius: 3,
      ...(o.adaptive === false ? {} : { clearing: 'adaptive' as const }),
      ...o.strategy,
    },
    maxFeedRate: RATES,
  }
}

const bottomOf = (inp: RegionProfileInput) =>
  inp.operation.onZ - inp.operation.depth - (inp.operation.through ? inp.strategy.breakthrough : 0)

const loopOf = (inp: RegionProfileInput): Region => port.normalise([inp.operation.chain]).unwrap()

/**
 * The slot (exactly its width) and the tool centres allowed in it: every position whose disc lies
 * in the slot (adaptive passes go anywhere there, not only at the offset passes' distances).
 */
function slotRegions(inp: RegionProfileInput): { slot: Region; centres: Region } {
  const { side, slotWidth: sw } = inp.operation
  const L = loopOf(inp)
  const off = (d: number) => port.offset(L, d).unwrap()
  const minus = (a: Region, b: Region) =>
    b.pieces.length === 0 ? a : port.difference(a, b).unwrap()
  const slot =
    side === 'outside'
      ? minus(off(-sw), L)
      : side === 'inside'
        ? minus(L, off(sw))
        : minus(off(-sw / 2), off(sw / 2))
  return { slot, centres: port.offset(slot, R - 1e-3).unwrap() }
}

/** The generic rules: feeds (links at the machine's maximum), planes, depth, tool centres. */
function rules(inp: RegionProfileInput, tp: Toolpath): string[] {
  const { centres } = slotRegions(inp)
  const bottom = bottomOf(inp)
  return violations(tp, {
    feedRate: Math.max(inp.cutting.feedRate, inp.cutting.adaptive?.slotFeedRate ?? 0),
    linkFeedRate: RATES[0],
    plungeRate: inp.cutting.plungeRate,
    rampAngle: inp.strategy.rampAngle,
    retractZ: inp.operation.onZ + inp.heights.retractHeight,
    lowRapids: true,
    clearanceZ: inp.heights.clearanceHeight,
    targetZ: bottom,
    contains: (p: Vec3) =>
      p[2] > inp.operation.onZ + 1e-9 ||
      (p[2] >= bottom - 1e-9 && port.contains(centres, [p[0], p[1]])),
  })
}

function prove(inp: RegionProfileInput, tp: Toolpath) {
  const band = slotBand(port, inp.operation, loopOf(inp), A).unwrap()
  return proveAdaptive(tp, {
    radius: R,
    optimalLoad: inp.cutting.stepover,
    centre: port.offset(band, R + A).unwrap(),
    bounds: { min: [0, 0], max: [SIZE.length, SIZE.width] },
    sampling: { step: 0.1, angleStep: 2 },
  })
}

function cover(inp: RegionProfileInput, tp: Toolpath, positions: readonly number[] = []) {
  const { slot, centres } = slotRegions(inp)
  const { side, slotWidth: sw, chain, tabs } = inp.operation
  const [lo, hi] = side === 'on' ? [-sw / 2, sw / 2] : side === 'outside' ? [-sw, 0] : [0, sw]
  const bands = positions.length === 0 ? [] : generalTabBands(chain, positions, tabs.width, lo, hi)
  return regionCoverage(
    slot,
    centres,
    tp,
    inp.tool,
    SIZE,
    bottomOf(inp),
    0.1,
    0.01,
    bands.length === 0
      ? undefined
      : {
          inBand: (p) =>
            bands.some((b) =>
              b.some((pc) => regionContains({ pieces: [{ outer: pc.loop, holes: [] }] }, p)),
            ),
          nearBand: (p) => diskHitsGeneralBands(p, 2 * R + 0.1, bands),
          top: inp.operation.onZ - inp.operation.depth + tabs.thickness,
        },
  )
}

const kinds = (tp: Toolpath) => tp.passes.map((p) => p.kind)
const zsOf = (tp: Toolpath, kind: 'rough' | 'finish' | 'through') =>
  tp.passes
    .filter((p) => p.kind === kind)
    .flatMap((p) =>
      p.moves.flatMap((m) => (m.kind === 'drill' || m.role !== 'cut' ? [] : [m.to[2]])),
    )

describe('AC7: a wide slot cleared adaptively', () => {
  it(
    'outside, 14 mm slot (Ø6): held at the optimal load, nothing left, the wall finished',
    { timeout: 120_000 },
    () => {
      const inp = input(PART)
      const tp = generateRegionProfile(inp, port).unwrap()
      expect(tp.adaptiveFallbacks).toBeUndefined()
      expect(kinds(tp)[0]).toBe('rough')
      expect(kinds(tp).at(-1)).toBe('finish')
      // the clearing records its engagement (AC6's overlay reads it)
      expect(tp.passes[0]!.engagement).toBeDefined()
      const p = prove(inp, tp)
      expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + TOL)
      expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
      expect(p.rapidsInMaterial).toBe(0)
      const cov = cover(inp, tp)
      expect(cov.gouge).toBe(0)
      expect(cov.belowFloor).toBe(0)
      expect(cov.leftover).toBeLessThan(0.05)
      expect(rules(inp, tp)).toEqual([])
    },
  )

  it(
    'an inside slot that covers the opening clears it as a pocket; an `on` groove both walls',
    { timeout: 120_000 },
    () => {
      for (const [side, sw] of [
        ['inside', 16],
        ['on', 16],
      ] as const) {
        const inp = input(PART, { side, slotWidth: sw })
        const tp = generateRegionProfile(inp, port).unwrap()
        expect(tp.adaptiveFallbacks, side).toBeUndefined()
        const p = prove(inp, tp)
        expect(p.passes.max, `${side}: ${p.explain(p.passes)}`).toBeLessThanOrEqual(p.limit + TOL)
        expect(p.rapidsInMaterial, side).toBe(0)
        const cov = cover(inp, tp)
        expect(cov.gouge, side).toBe(0)
        expect(cov.leftover, side).toBeLessThan(0.05)
        expect(rules(inp, tp), side).toEqual([])
      }
      // the groove's finishing rings run along both walls
      const on = generateRegionProfile(input(PART, { side: 'on', slotWidth: 16 }), port).unwrap()
      const ends = on.passes
        .filter((x) => x.kind === 'finish')
        .flatMap((x) =>
          x.moves.flatMap((m) => (m.kind === 'drill' || m.role !== 'cut' ? [] : [m.to])),
        )
      const L = port.normalise([PART]).unwrap()
      expect(ends.some((q) => port.contains(L, [q[0], q[1]]))).toBe(true)
      expect(ends.some((q) => !port.contains(L, [q[0], q[1]]))).toBe(true)
    },
  )

  it(
    'with tabs: adaptive down to the tabs’ top, the offset passes below lift over them',
    { timeout: 120_000 },
    () => {
      const positions = [10, 50]
      const inp = input(PART, {
        through: true,
        depth: 3,
        tabs: { positions, width: 6, thickness: 1.5 },
      })
      const tp = generateRegionProfile(inp, port).unwrap()
      expect(tp.adaptiveFallbacks).toBeUndefined()
      const tabTop = -3 + 1.5
      // the first rough pass is the clearing, down to the tabs' top
      expect(Math.min(...zsOf({ ...tp, passes: [tp.passes[0]!] }, 'rough'))).toBeCloseTo(tabTop, 9)
      // the walls stop on the floor at the tabs' top or lower, then the cut goes through (DF1213)
      expect(Math.min(...zsOf(tp, 'finish'))).toBeGreaterThan(-3 + 0.5)
      expect(Math.min(...zsOf(tp, 'through'))).toBeCloseTo(bottomOf(inp), 9)
      const cov = cover(inp, tp, positions)
      expect(cov.gouge).toBe(0)
      expect(cov.tabCut).toBe(0)
      expect(cov.tabKept).toBeGreaterThan(0)
      expect(cov.leftover).toBeLessThan(0.05)
      expect(rules(inp, tp)).toEqual([])
    },
  )

  it('a roughing profile: the clearing only, no finishing pass', { timeout: 120_000 }, () => {
    const inp = input(PART, { roughing: true })
    const tp = generateRegionProfile(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toBeUndefined()
    expect(kinds(tp)).not.toContain('finish')
    const p = prove(inp, tp)
    expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + TOL)
    expect(p.rapidsInMaterial).toBe(0)
  })
})

describe('AC7: the offset passes where adaptive does not apply', () => {
  const plain = (inp: RegionProfileInput): RegionProfileInput => {
    const { clearing: _c, ...st } = inp.strategy
    return { ...inp, cutting: offsetCutting(inp.cutting), strategy: st }
  }

  it('a slot the tool cannot turn in (narrower than ≈ 2 D): the offset passes, `narrow`', () => {
    for (const sw of [6, 10]) {
      const inp = input(PART, { slotWidth: sw })
      const tp = generateRegionProfile(inp, port).unwrap()
      expect(tp.adaptiveFallbacks).toEqual(['narrow'])
      const off = generateRegionProfile(plain(inp), port).unwrap()
      expect(tp.passes).toEqual(off.passes)
    }
  })

  it('rated as adaptive (slot values) but cut by offset passes: at the slot values', () => {
    const adaptive = {
      slotFeedRate: 900,
      slotPlungeRate: 250,
      slotStepdown: 1.5,
      slotStepover: 2.4,
    }
    const inp = input(PART, { adaptive: false, cutting: { feedRate: 1800, adaptive } })
    const tp = generateRegionProfile(inp, port).unwrap()
    const slot = generateRegionProfile(
      {
        ...inp,
        cutting: cutting(D6, { feedRate: 900, plungeRate: 250, stepdown: 1.5, stepover: 2.4 }),
      },
      port,
    ).unwrap()
    expect(tp.passes).toEqual(slot.passes)
  })

  it('rest machining after a roughing profile keeps its clipped offset passes', () => {
    const restAfter = { radius: 4, cornerRadius: 0, wall: 0.3, floorDepth: 3, slotWidth: 14 }
    const inp = input(PART, { restAfter })
    const tp = generateRegionProfile(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toBeUndefined()
    expect(tp.passes).toEqual(generateRegionProfile(plain(inp), port).unwrap().passes)
  })
})

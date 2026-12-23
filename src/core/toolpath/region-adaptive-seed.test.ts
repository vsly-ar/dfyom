// @module-tag heavy
// Stock model SM-8 (adaptive seeding, adaptive clearing AC5) in the generator: an adaptive rest
// whose levels start from a seed (the area the truth found cleared). The seed's air needs no
// helix: the passes start where it meets material; a seed over the whole piece leaves nothing to
// cut; the engagement oracle, started from the seed, reads the passes at the optimal load. Without
// a seed a rest stays the offset rest (AC3's fallback), byte for byte.
// Spec: docs/architecture/stock-model.md#adaptive-seeding-sm-8
import { describe, expect, it } from 'vitest'
import type { Region } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { noSteps } from '../workers/steps'
import type { Vec3 } from '../geometry/model'
import { addAirFeed, airFeed, cuttingAir, NO_AIR_FEED, type AirFeed } from '../stock/air-feed'
import type { Toolpath } from './model'
import {
  generateRegionPocket,
  regionPocketLevels,
  seededAdaptive,
  type RegionPocketInput,
} from './region-pocket'
import { levelStalled, STALL_AREA, STALL_LEFT } from './region-adaptive'
import { proveAdaptive } from './testing/adaptive-proof'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { regionCoverage } from './testing/region-coverage'
import { CutGrid } from './simulate'
import { toolProfile } from './tool-profile'

const port = nodeRegion2d()
const tool = endMill(6)
const SIZE = { length: 80, width: 50 }
/** A 50 × 40 R 3 pocket 6 deep round a 40 × 30 R 3 one cut before (C4's enlarged pocket). */
const REGION = port.normalise([rect(15, 5, 50, 40, 3)]).unwrap()
const OLD = port.normalise([rect(20, 10, 40, 30, 3)]).unwrap()
const ALLOWANCE = 0.2

function input(seed?: Region, stepover = 0.6): RegionPocketInput {
  const base: RegionPocketInput = {
    planOperationId: 'op-seed',
    tool,
    cutting: cutting(tool, { stepover, stepdown: 3 }),
    heights: HEIGHTS,
    stock: { length: SIZE.length, width: SIZE.width, thickness: 12 },
    operation: { region: REGION, onZ: 0, depth: 6, restAfter: { cleared: OLD, floorDepth: 6 } },
    strategy: {
      entry: 'helix',
      helixDiameter: 4.8,
      rampAngle: 3,
      finishAllowance: ALLOWANCE,
      finishStepdown: 6,
      direction: 'climb',
      clearing: 'adaptive',
    },
    maxFeedRate: RATES,
  }
  if (seed === undefined) return base
  const levels = regionPocketLevels(base).map((z) => ({ z, cleared: seed }))
  return { ...base, operation: { ...base.operation, seed: { levels } } }
}

const generate = (inp: RegionPocketInput): Toolpath =>
  generateRegionPocket(inp, port, noSteps).unwrap()

/** The oracle's start: the seed's cells (centres inside it) cleared to the pocket's floor. */
function seedHeights(seed: Region, cell: number): Float32Array {
  const nu = Math.ceil(SIZE.length / cell)
  const nv = Math.ceil(SIZE.width / cell)
  const h = new Float32Array(nu * nv)
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++)
      if (port.contains(seed, [(i + 0.5) * cell, (j + 0.5) * cell])) h[j * nu + i] = -6
  return h
}

describe('SM-8: adaptive levels from a seed', () => {
  it('the levels a seed is read at', () => {
    expect(regionPocketLevels(input())).toEqual([-3, -6])
    expect(seededAdaptive(input())).toBe(false)
    expect(seededAdaptive(input(OLD))).toBe(true)
  })

  it('without a seed a rest is the offset rest (AC3), byte for byte', () => {
    const plain = input()
    const { clearing: _c, ...offset } = plain.strategy
    expect(generate(plain)).toEqual(generate({ ...plain, strategy: offset }))
  })

  it('a seed over the whole piece leaves only the finishing pass', () => {
    const all = port.offset(REGION, -5).unwrap()
    const tp = generate(input(all))
    expect(tp.adaptiveFallbacks).toBeUndefined()
    expect(tp.passes.filter((p) => p.kind === 'rough')).toEqual([])
    expect(tp.passes.some((p) => p.kind === 'finish')).toBe(true)
  })

  it('SM-8b: the guard: a level that left material over STALL_AREA never ships', () => {
    expect(levelStalled({ stalledArea: 0, uncutArea: 0 })).toBe(false)
    expect(levelStalled({ stalledArea: STALL_LEFT, uncutArea: STALL_AREA })).toBe(false)
    expect(levelStalled({ stalledArea: 214, uncutArea: 0 })).toBe(true)
    expect(levelStalled({ stalledArea: 0, uncutArea: 0.1 })).toBe(true)
  })

  // AC5: 0.1–0.45 D; at 0.4 D the frontier's starts stalled before AC5 (214 mm² left, `stalled`)
  it.each([0.6, 1.5, 2.4, 2.7])(
    'the band round a cut pocket at %s mm stepover: no helix, passes at the load, nothing left, no gouge',
    (stepover) => {
      const tp = generate(input(OLD, stepover))
      expect(tp.adaptiveFallbacks).toBeUndefined()
      const roles = tp.passes
        .filter((p) => p.kind === 'rough')
        .flatMap((p) => p.moves.map((m) => (m.kind === 'drill' ? undefined : m.role)))
      expect(roles).not.toContain('ramp')
      expect(roles).toContain('plunge')
      const cell = 0.02
      const p = proveAdaptive(tp, {
        radius: 3,
        optimalLoad: stepover,
        centre: port.offset(REGION, 3 + ALLOWANCE).unwrap(),
        bounds: { min: [0, 0], max: [SIZE.length, SIZE.width] },
        cell,
        initial: seedHeights(OLD, cell),
        sampling: { step: 0.1, angleStep: 2 },
      })
      // the entries plunge in the seed's air (an oracle reading of 0 there)
      expect(p.bore.samples).toBe(0)
      expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + 4)
      // measured: p99 38° at a limit of 36.9° (the oracle's whole-degree bins: 0.13° over AC1's
      // limit + 1°)
      expect(p.passes.p99).toBeLessThanOrEqual(p.limit + 2)
      expect(p.rapidsInMaterial).toBe(0)
      const cov = regionCoverage(
        REGION,
        port.offset(REGION, 3).unwrap(),
        tp,
        tool,
        SIZE,
        -6,
        0.1,
        0.01,
      )
      expect(cov.gouge).toBe(0)
      expect(cov.belowFloor).toBe(0)
      // the seed's area is what an earlier cut took: it counts as cut (nothing left outside it)
      expect(cov.leftover).toBeLessThan(0.05 + 40 * 30)
    },
    120_000,
  )
})

describe('AC5: corner peeling', () => {
  // C4's enlarged pocket as a roughing: T keeps its sharp corners (the region's r3 under R + the
  // allowance); before AC5 its loop read 99–101° at every stepover and the level fell back
  // (boundary). A loop into the sharp corner reads ≈ 110° however much is peeled first (the
  // corner wraps the tool), so the loop rounds it at the last peel's radius: a cusp ≤ 0.42 r
  // deep is left in front of the allowance (measured 2.06, 0.62, 0.40 mm² over the 4 corners)
  it.each([0.6, 1.5, 2.7])(
    'a roughing band at %s mm stepover: the corners peeled at the load, the loop under it',
    (stepover) => {
      const base = input(OLD, stepover)
      const tp = generate({ ...base, operation: { ...base.operation, roughing: true } })
      expect(tp.adaptiveFallbacks).toBeUndefined()
      const cell = 0.02
      const centre = port.offset(REGION, 3 + ALLOWANCE).unwrap()
      const p = proveAdaptive(tp, {
        radius: 3,
        optimalLoad: stepover,
        centre,
        bounds: { min: [0, 0], max: [SIZE.length, SIZE.width] },
        cell,
        initial: seedHeights(OLD, cell),
        sampling: { step: 0.1, angleStep: 2 },
      })
      // measured: passes max 38/62/86°, p99 38/60/86° at limits 36.9/60/84.3°; loop max 30/50/52°
      expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + 4)
      expect(p.passes.p99).toBeLessThanOrEqual(p.limit + 2)
      expect(p.loop.max).toBeLessThanOrEqual(p.limit + 4)
      expect(p.rapidsInMaterial).toBe(0)
      // the allowance kept (no cut past the roughing's wall)
      const rough = port.offset(REGION, ALLOWANCE).unwrap()
      expect(regionCoverage(rough, centre, tp, tool, SIZE, -6, 0.1, 0.01).gouge).toBe(0)
      // the band outside the earlier pocket: only the corner cusps left within reach
      const band = port.difference(rough, OLD).unwrap()
      const cov = regionCoverage(band, centre, tp, tool, SIZE, -6, 0.1, 0.01)
      expect(cov.leftover).toBeLessThan(2.5)
      expect(cov.belowFloor).toBe(0)
    },
    120_000,
  )
})

// DF261 (docs/plans/proposal-adaptive-clearing.md#air-cut-trimming-df261): the generator runs at
// cutting feed only where its field says a move clears something; the rest is linked over
describe('DF261: air-cut trimming', () => {
  /** The rough passes' air on a grid holding the seed cut to the floor (`airFeed`, 0.05 mm). */
  function airOf(tp: Toolpath, seed: Region): { all: AirFeed; longest: number } {
    const cell = 0.05
    const grid = new CutGrid(SIZE.length, SIZE.width, cell, { h: seedHeights(seed, cell) })
    const profile = toolProfile(tool)
    let all = NO_AIR_FEED
    let longest = 0
    let at: Vec3 | undefined
    for (const p of tp.passes.filter((x) => x.kind === 'rough'))
      for (const m of p.moves) {
        if (m.kind === 'drill') continue
        const a = airFeed(grid, profile, at, [m])
        at = m.to
        all = addAirFeed(all, a)
        if (m.kind !== 'rapid' && m.role === 'cut') longest = Math.max(longest, a.air)
      }
    return { all, longest }
  }

  it('the roughing band: the peels run only where they cut', () => {
    const base = input(OLD, 1.5)
    const tp = generate({ ...base, operation: { ...base.operation, roughing: true } })
    expect(tp.adaptiveFallbacks).toBeUndefined()
    const a = airOf(tp, OLD)
    // measured: 19.6 mm of air at cutting feed, no cut move over 0.26 mm of it (before DF261:
    // 79.7 mm, the peels' 1.5 mm ends along T's edges); 2,438 mm fed (2,578 before). DF1091: 18.1
    // and 1.2 mm (a pass's curved way in from the end of the material's edge), 103.3 s → 102.8 s
    expect(cuttingAir(a.all)).toBeLessThan(30)
    expect(a.longest).toBeLessThan(1.3)
  }, 120_000)

  it('a seed that cleared one wall: the loop links over it', () => {
    // the band's left side cleared to the wall (the earlier pocket reached it there)
    const seed = port.union(OLD, port.normalise([rect(15, 5, 12, 40)]).unwrap()).unwrap()
    const tp = generate(input(seed, 1.5))
    expect(tp.adaptiveFallbacks).toBeUndefined()
    const a = airOf(tp, seed)
    // measured: 20.9 mm of air at cutting feed, no cut move over 0.23 mm of it (before DF261:
    // 134.8 mm, the loop's 32.6 mm along the cleared wall); 1,908 mm fed (2,020 before);
    // DF1091: 2.8 and 0.37 mm, 87.5 s → 79.3 s
    expect(cuttingAir(a.all)).toBeLessThan(30)
    expect(a.longest).toBeLessThan(0.5)
    // the links over the air cut nothing, nothing is left, nothing gouged (the oracle)
    const cell = 0.02
    const p = proveAdaptive(tp, {
      radius: 3,
      optimalLoad: 1.5,
      centre: port.offset(REGION, 3 + ALLOWANCE).unwrap(),
      bounds: { min: [0, 0], max: [SIZE.length, SIZE.width] },
      cell,
      initial: seedHeights(seed, cell),
      sampling: { step: 0.1, angleStep: 2 },
    })
    // measured: links read 0° (the loop's stretches start and end where the disc is clear)
    expect(p.links.max).toBeLessThanOrEqual(2)
    expect(p.rapidsInMaterial).toBe(0)
    expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + 4)
    const centre = port.offset(REGION, 3).unwrap()
    const cov = regionCoverage(REGION, centre, tp, tool, SIZE, -6, 0.1, 0.01)
    expect(cov.gouge).toBe(0)
    expect(cov.belowFloor).toBe(0)
    // outside the seed nothing is left
    const band = port.difference(REGION, seed).unwrap()
    expect(regionCoverage(band, centre, tp, tool, SIZE, -6, 0.1, 0.01).leftover).toBeLessThan(0.05)
  }, 120_000)
})

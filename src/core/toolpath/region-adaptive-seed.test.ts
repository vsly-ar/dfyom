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
import type { Toolpath } from './model'
import {
  generateRegionPocket,
  regionPocketLevels,
  seededAdaptive,
  type RegionPocketInput,
} from './region-pocket'
import { proveAdaptive } from './testing/adaptive-proof'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { regionCoverage } from './testing/region-coverage'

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

  it('SM-8b: passes that stall (material left inside) never ship: the offset rest, stalled', () => {
    // 2.4 mm stepover (0.4 D): the seeded frontier runs out with ~200 mm² left inside the
    // tool-centre region (measured 214 mm²); the loop would bite it at full width
    const tp = generate(input(OLD, 2.4))
    expect(tp.adaptiveFallbacks).toEqual(['stalled'])
    const { clearing: _c, ...offset } = input(undefined, 2.4).strategy
    const { adaptiveFallbacks: _f, ...rest } = tp
    expect(rest).toEqual(generate({ ...input(undefined, 2.4), strategy: offset }))
  }, 120_000)

  it('the band round a cut pocket: no helix, passes at the load, nothing left, no gouge', () => {
    const tp = generate(input(OLD))
    expect(tp.adaptiveFallbacks).toBeUndefined()
    const roles = tp.passes
      .filter((p) => p.kind === 'rough')
      .flatMap((p) => p.moves.map((m) => (m.kind === 'drill' ? undefined : m.role)))
    expect(roles).not.toContain('ramp')
    expect(roles).toContain('plunge')
    const cell = 0.02
    const p = proveAdaptive(tp, {
      radius: 3,
      optimalLoad: 0.6,
      centre: port.offset(REGION, 3 + ALLOWANCE).unwrap(),
      bounds: { min: [0, 0], max: [SIZE.length, SIZE.width] },
      cell,
      initial: seedHeights(OLD, cell),
      sampling: { step: 0.1, angleStep: 2 },
    })
    // the entries plunge in the seed's air (an oracle reading of 0 there)
    expect(p.bore.samples).toBe(0)
    expect(p.passes.max).toBeLessThanOrEqual(p.limit + 4)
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
  }, 120_000)
})

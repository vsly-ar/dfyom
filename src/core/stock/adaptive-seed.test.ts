// Stock model SM-8: the seed an adaptive rest reads from the truth (`seedRequest`). A Ø 8
// roughing of a 60 × 40 pocket swept by the stock model: the Ø 3 rest's seed is the roughing's
// claim (confirmed by the truth) at every level down to its floor, quantised to 1 µm; without the
// cut the truth refutes the claim (no seed); a cut outside the region of interest changes nothing
// (the early cutoff's premise); requests that do not opt in are left alone.
// Spec: docs/architecture/stock-model.md#adaptive-seeding-sm-8
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { regionArea, type Region } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { noSteps } from '../workers/steps'
import type { Toolpath } from '../toolpath/model'
import {
  generateRegionPocket,
  roughCleared,
  type RegionPocketInput,
} from '../toolpath/region-pocket'
import type { GeneratorRequest } from '../toolpath/request'
import { cutting, endMill, HEIGHTS, RATES } from '../toolpath/testing/fixtures'
import { truthSeedFlag } from '../plan/flags'
import { opts, quantise, seedRequest } from './adaptive-seed'
import { simulateStock } from './simulate-stock'

const port = nodeRegion2d()
const STOCK = { length: 80, width: 50, thickness: 12 }
const REGION = port.normalise([rect(10, 5, 60, 40, 1.5)]).unwrap()
const REST = { radius: 4, cornerRadius: 0, wall: 0.5, floorDepth: 8 }

function pocket(
  diameter: number,
  o: { roughing?: boolean; adaptive?: boolean },
): RegionPocketInput {
  const tool = endMill(diameter)
  return {
    planOperationId: `op-${diameter}`,
    tool,
    cutting: cutting(tool, { stepover: 0.4 * diameter, stepdown: 4 }),
    heights: HEIGHTS,
    stock: STOCK,
    operation: {
      region: REGION,
      onZ: 0,
      depth: 8,
      ...(o.roughing === true ? { roughing: true as const } : { restAfter: REST }),
    },
    strategy: {
      entry: 'helix',
      helixDiameter: 0.8 * diameter,
      rampAngle: 3,
      finishAllowance: o.roughing === true ? 0.5 : 0.2,
      finishStepdown: 8,
      direction: 'climb',
      ...(o.adaptive === true ? { clearing: 'adaptive' as const } : {}),
    },
    maxFeedRate: RATES,
  }
}

const rough = generateRegionPocket(pocket(8, { roughing: true }), port, noSteps).unwrap()
const rest = pocket(3, { adaptive: true })
const request = (input: RegionPocketInput): GeneratorRequest => ({
  kind: 'regionPocket',
  inputs: [input],
})

/** The truth after `toolpaths` (+z face, the face frame is the WCS). */
function truth(...toolpaths: { diameter: number; tp: Toolpath }[]) {
  const sim = simulateStock({
    stock: STOCK,
    cell: 0.1,
    setups: [
      {
        direction: '+z',
        rotation: 0,
        toolpaths: toolpaths.map((t) => ({ tool: endMill(t.diameter), toolpath: t.tp })),
      },
    ],
  })
  return { plan: expectOk(sim).model }
}

function seedOf(
  t: ReturnType<typeof truth> | Record<string, never>,
): { z: number; cleared: Region }[] {
  const got = expectOk(
    seedRequest(request(rest), { port, truth: t, stock: STOCK, direction: '+z' }),
  )
  if (got.kind !== 'regionPocket') throw new Error('not a region pocket')
  return [...got.inputs[0]!.operation.seed!.levels]
}

describe('SM-8 seeding from the truth', () => {
  // the flag is on by default (2026-12-07); on here whatever the run sets
  let flag = false
  beforeEach(() => {
    flag = truthSeedFlag.adaptive
    truthSeedFlag.adaptive = true
  })
  afterEach(() => {
    truthSeedFlag.adaptive = flag
  })

  it('the flag off: nothing reads the truth', () => {
    truthSeedFlag.adaptive = false
    expect(opts(rest)).toBe(false)
  })

  it('opts in adaptive rests only; the others are left alone', () => {
    expect(opts(rest)).toBe(true)
    expect(opts(pocket(3, {}))).toBe(false)
    expect(opts(pocket(8, { roughing: true, adaptive: true }))).toBe(false)
    const plain = request(pocket(3, {}))
    const t = truth({ diameter: 8, tp: rough })
    expect(expectOk(seedRequest(plain, { port, truth: t, stock: STOCK, direction: '+z' }))).toBe(
      plain,
    )
  })

  it('the roughing’s claim, confirmed by its cut, at every level', () => {
    const levels = seedOf(truth({ diameter: 8, tp: rough }))
    expect(levels.map((l) => l.z)).toEqual([-4, -8])
    const claim = expectOk(roughCleared(port, REGION, REST))
    for (const l of levels) {
      // the claim, and the truth's own contours inside it (nothing more: the roughing cut no more)
      const more = expectOk(port.difference(l.cleared, claim))
      const less = expectOk(port.difference(claim, l.cleared))
      expect(regionArea(more)).toBeLessThan(0.05)
      expect(regionArea(less)).toBeLessThan(0.05)
      // 1 µm coordinates
      for (const p of l.cleared.pieces)
        for (const e of p.outer.elements)
          for (const v of [...e.a, ...e.b]) expect(Math.round(v * 1000) / 1000).toBe(v)
    }
  })

  it('no cut: the truth refutes the claim, no seed', () => {
    for (const l of seedOf({})) expect(l.cleared.pieces).toEqual([])
  })

  it('a cut outside the region of interest changes no seed', () => {
    // a Ø 3 line along the stock's right end, x = 76, outside the ROI (x ≤ 71.5)
    const far: Toolpath = {
      ...rough,
      passes: [
        {
          kind: 'rough',
          moves: [
            { kind: 'rapid', to: [76, 5, 5], role: 'retract' },
            { kind: 'line', to: [76, 5, -3], feed: 300, role: 'plunge' },
            { kind: 'line', to: [76, 45, -3], feed: 600, role: 'cut' },
          ],
        },
      ],
    }
    const before = seedOf(truth({ diameter: 8, tp: rough }))
    const after = seedOf(truth({ diameter: 8, tp: rough }, { diameter: 3, tp: far }))
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
  })

  it('quantise rounds to 1 µm and drops what vanishes', () => {
    const r: Region = {
      pieces: [
        {
          outer: {
            elements: [
              { kind: 'line', a: [0.00049, 0], b: [1.0004, 0] },
              { kind: 'line', a: [1.0004, 0], b: [1.0001, 0.0002] },
              { kind: 'line', a: [1.0001, 0.0002], b: [0.5, 1] },
              { kind: 'line', a: [0.5, 1], b: [0.00049, 0] },
            ],
          },
          holes: [],
        },
      ],
    }
    expect(quantise(r).pieces[0]!.outer.elements).toEqual([
      { kind: 'line', a: [0, 0], b: [1, 0] },
      { kind: 'line', a: [1, 0], b: [0.5, 1] },
      { kind: 'line', a: [0.5, 1], b: [0, 0] },
    ])
  })
})

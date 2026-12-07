// Adaptive clearing AC1 (docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes): the
// level generator's own numbers, and every generated toolpath proved with the engagement oracle
// (passes at the optimal load; the helix bore and the boundary loop's corners the documented
// exceptions), the coverage oracle and the generic rules. The corpus run with times is
// `region-adaptive.perf.ts`.
import { describe, expect, it } from 'vitest'
import type { Vec2, Vec3 } from '../geometry/model'
import type { Loop } from '../geometry/2d/model'
import { circle, hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { aborted, noSteps } from '../workers/steps'
import { Ok } from '../../shared/result'
import type { PocketStrategy, Toolpath, ToolpathTool } from './model'
import {
  adaptivePiece,
  fitPass,
  loadAngle,
  LOOP_MAX_DEG,
  probeLimit,
  type AdaptivePlan,
} from './region-adaptive'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import { proveAdaptive } from './testing/adaptive-proof'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { placeLoops, pocketDeepCuts, pocketRapids, regionCoverage } from './testing/region-coverage'
import { violations } from './testing/rules'
import { segPoint, type Seg } from './path'

const port = nodeRegion2d()
const ALLOWANCE = 0.2
/**
 * Over the limit a pass may read in the oracle (degrees): its samples between the generator's
 * steps (≈ 1–3°) and the 2° probe spacing used here.
 */
const TOL = 4

function input(
  loops: Loop[],
  o: { tool: ToolpathTool; depth: number; so: number; adaptive?: boolean; stepdown?: number },
): RegionPocketInput & { size: { length: number; width: number } } {
  const p = placeLoops(loops)
  const region = port.normalise(p.loops).unwrap()
  const D = o.tool.diameter
  const strategy: PocketStrategy = {
    entry: 'helix',
    helixDiameter: 0.8 * D,
    rampAngle: 3,
    finishAllowance: ALLOWANCE,
    finishStepdown: o.depth,
    direction: 'climb',
    ...(o.adaptive === false ? {} : { clearing: 'adaptive' as const }),
  }
  return {
    planOperationId: 'op-adaptive',
    tool: o.tool,
    cutting: cutting(o.tool, { stepover: o.so * D, stepdown: o.stepdown ?? 1 }),
    heights: HEIGHTS,
    stock: { length: p.size.length, width: p.size.width, thickness: 20 },
    operation: { region, onZ: 0, depth: o.depth },
    strategy,
    maxFeedRate: RATES,
    size: p.size,
  }
}

/** The region pocket tests' rules: feeds, plunge rate, ramps, planes, depth, walls, rapids, DF144. */
function rules(inp: RegionPocketInput, tp: Toolpath): string[] {
  const { region, onZ, depth } = inp.operation
  const wall = port.offset(region, inp.tool.diameter / 2 - 1e-4).unwrap()
  const contains = (p: Vec3) =>
    p[2] > onZ + 1e-9 || (p[2] >= onZ - depth - 1e-9 && port.contains(wall, [p[0], p[1]]))
  return [
    ...pocketRapids(tp, inp, 0.2),
    ...pocketDeepCuts(tp, inp, { cell: 0.2 }),
    ...violations(tp, {
      feedRate: inp.cutting.feedRate,
      plungeRate: inp.cutting.plungeRate,
      rampAngle: inp.strategy.rampAngle,
      retractZ: onZ + inp.heights.retractHeight,
      lowRapids: true,
      clearanceZ: inp.heights.clearanceHeight,
      targetZ: onZ - depth,
      contains,
    }),
  ]
}

function prove(inp: ReturnType<typeof input>, tp: Toolpath) {
  const R = inp.tool.diameter / 2
  return proveAdaptive(tp, {
    radius: R,
    optimalLoad: inp.cutting.stepover,
    centre: port.offset(inp.operation.region, R + ALLOWANCE).unwrap(),
    bounds: { min: [0, 0], max: [inp.size.length, inp.size.width] },
    // 0.1 mm steps at 2°: ≈ 4 × faster than the perf file's 0.05 mm at 1°
    sampling: { step: 0.1, angleStep: 2 },
  })
}

const coverage = (inp: ReturnType<typeof input>, tp: Toolpath) =>
  regionCoverage(
    inp.operation.region,
    port.offset(inp.operation.region, inp.tool.diameter / 2).unwrap(),
    tp,
    inp.tool,
    inp.size,
    -inp.operation.depth,
    0.1,
  )

describe('engagement limit', () => {
  it('is the straight-cut angle at the optimal load, smaller on an inset probe circle', () => {
    expect(loadAngle(0.1 * 6, 3)).toBeCloseTo(36.87, 2)
    expect(loadAngle(3, 3)).toBeCloseTo(90, 9)
    expect(loadAngle(6, 3)).toBeCloseTo(180, 9)
    expect(probeLimit(0.6, 3, 2.99)).toBeLessThan(loadAngle(0.6, 3))
  })
})

describe('adaptivePiece (one level)', () => {
  const D = 6.35
  const R = D / 2
  const region = port.normalise([rect(5, 5, 40, 30, 4)]).unwrap()
  const T = port.offset(region, R + ALLOWANCE).unwrap()
  let plan: AdaptivePlan | undefined
  const run = () =>
    (plan ??= adaptivePiece(port, {
      piece: T.pieces[0]!,
      radius: R,
      optimalLoad: 0.1 * D,
      climb: true,
      helix: { center: [25, 20], radius: 0.4 * D },
    }).unwrap())

  it('holds the limit on every pass and leaves nothing within reach after the loop', () => {
    const p = run()
    expect(p.limitDeg).toBeCloseTo(loadAngle(0.1 * D, R), 9)
    expect(p.passMaxDeg).toBeLessThanOrEqual(p.probeLimitDeg + 1e-9)
    expect(p.loopMaxDeg).toBeLessThanOrEqual(LOOP_MAX_DEG)
    expect(p.leftArea).toBeLessThan(0.05)
    expect(p.cuts.filter((c) => c.kind === 'loop')).toHaveLength(1)
    expect(p.cuts[0]!.kind).toBe('pass')
  })

  it('keeps every tool centre inside the tool-centre region (the allowance kept)', () => {
    const p = run()
    const grown = port.offset(T, -0.01).unwrap()
    for (const c of p.cuts) {
      if (c.kind !== 'pass') continue
      for (const q of c.points) expect(port.contains(grown, q)).toBe(true)
    }
  })

  it('fits each pass to lines and arcs within its tolerance', () => {
    const pass = run().cuts.find((c) => c.kind === 'pass' && c.points.length > 50)
    if (pass?.kind !== 'pass') throw new Error('no pass')
    const segs = fitPass(pass.points)
    expect(segs.length).toBeLessThan(pass.points.length / 2)
    expect(segs.some((s) => s.kind === 'arc')).toBe(true)
    // every polyline point within the tolerance of the fit
    const dist = (q: Vec2, sg: Seg): number => {
      if (sg.kind === 'line') {
        const dx = sg.to[0] - sg.from[0]
        const dy = sg.to[1] - sg.from[1]
        const l2 = dx * dx + dy * dy
        const t =
          l2 === 0
            ? 0
            : Math.max(0, Math.min(1, ((q[0] - sg.from[0]) * dx + (q[1] - sg.from[1]) * dy) / l2))
        return Math.hypot(q[0] - sg.from[0] - t * dx, q[1] - sg.from[1] - t * dy)
      }
      const a = Math.atan2(q[1] - sg.center[1], q[0] - sg.center[0])
      const turn = 2 * Math.PI
      let rel = ((a - sg.start) * Math.sign(sg.sweep)) % turn
      if (rel < 0) rel += turn
      if (rel <= Math.abs(sg.sweep))
        return Math.abs(Math.hypot(q[0] - sg.center[0], q[1] - sg.center[1]) - sg.radius)
      const e0 = segPoint(sg, 0)
      const e1 = segPoint(sg, 1)
      return Math.min(
        Math.hypot(q[0] - e0[0], q[1] - e0[1]),
        Math.hypot(q[0] - e1[0], q[1] - e1[1]),
      )
    }
    let worst = 0
    for (const q of pass.points) worst = Math.max(worst, Math.min(...segs.map((sg) => dist(q, sg))))
    // the fit's tolerance, and a sliver merge's small excess (fit-polyline.ts step 6)
    expect(worst).toBeLessThan(0.02)
  })

  it('reports progress and stops when aborted', () => {
    let calls = 0
    const r = adaptivePiece(
      port,
      {
        piece: T.pieces[0]!,
        radius: R,
        optimalLoad: 0.1 * D,
        climb: true,
        helix: { center: [25, 20], radius: 0.4 * D },
      },
      { step: () => (++calls > 3 ? aborted() : Ok(undefined)) },
    )
    expect(r.isErr() && r.unwrapErr().code).toBe('op.aborted')
    expect(calls).toBe(4)
  })
})

describe('adaptive region pockets, proved with the oracles', () => {
  // the user's pocket (40 × 30, r 4, in 6061) with the Ø6 flat, two levels; the 8 mm deep run
  // with Ø6 and Ø6.35 is in the perf file (every level is the same plan)
  it(
    "the user's 40 × 30 r4 pocket with Ø6: passes at the limit, nothing left, no gouge, rules hold",
    { timeout: 120_000 },
    () => {
      const inp = input([rect(0, 0, 40, 30, 4)], { tool: endMill(6), depth: 2, so: 0.1 })
      const tp = generateRegionPocket(inp, port).unwrap()
      expect(tp.adaptiveFallbacks).toBeUndefined()
      const p = prove(inp, tp)
      expect(p.rapidsInMaterial).toBe(0)
      expect(p.passes.max).toBeLessThanOrEqual(p.limit + TOL)
      expect(p.passes.p99).toBeLessThanOrEqual(p.limit + 1)
      expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
      expect(p.links.max).toBeLessThanOrEqual(p.limit)
      // offset clearing's slot share against adaptive's: only the bore
      expect(p.passes.slotShare).toBe(0)
      const cov = coverage(inp, tp)
      expect(cov.leftover).toBeLessThan(0.5)
      expect(cov.gouge).toBe(0)
      expect(cov.belowFloor).toBe(0)
      expect(rules(inp, tp)).toEqual([])
    },
  )

  it('a pocket with an island: the loop round the island too', { timeout: 120_000 }, () => {
    const inp = input([rect(0, 0, 50, 40, 4), hole(circle(25, 20, 6))], {
      tool: endMill(6),
      depth: 1,
      so: 0.1,
    })
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toBeUndefined()
    const p = prove(inp, tp)
    expect(p.rapidsInMaterial).toBe(0)
    expect(p.passes.max).toBeLessThanOrEqual(p.limit + TOL)
    expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
    const cov = coverage(inp, tp)
    expect(cov.leftover).toBeLessThan(0.5)
    expect(cov.gouge).toBe(0)
    expect(rules(inp, tp)).toEqual([])
  })

  it('a slot under 2 D wide keeps the offset rings, with the reason recorded', () => {
    const loops = [rect(0, 0, 60, 10, 1)]
    const o = { tool: endMill(6.35, 22), depth: 1, so: 0.1 }
    const adaptive = generateRegionPocket(input(loops, o), port).unwrap()
    const offset = generateRegionPocket(input(loops, { ...o, adaptive: false }), port).unwrap()
    expect(adaptive.adaptiveFallbacks).toEqual(['narrow'])
    const { adaptiveFallbacks: _, ...rest } = adaptive
    expect(rest).toEqual(offset)
  })

  it('aborts between steps of the level generator', () => {
    const inp = input([rect(0, 0, 40, 30, 4)], { tool: endMill(6), depth: 1, so: 0.1 })
    let calls = 0
    const r = generateRegionPocket(inp, port, {
      ...noSteps,
      step: () => (++calls > 5 ? aborted() : Ok(undefined)),
    })
    expect(r.isErr() && r.unwrapErr().code).toBe('op.aborted')
  })
})

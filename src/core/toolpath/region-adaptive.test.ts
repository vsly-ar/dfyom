// @module-tag heavy
// Adaptive clearing AC1 (docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes): the
// level generator's own numbers, and every generated toolpath proved with the engagement oracle
// (passes at the optimal load; the helix bore and the boundary loop's corners the documented
// exceptions), the coverage oracle and the generic rules. AC2 (#ac2-implementation-notes):
// stay-down links measure no engagement but where the next cut starts, no plunge and no lift
// inside the roughing, the early exit at sharp corners. The corpus run with times is
// `region-adaptive.perf.ts`.
import { describe, expect, it } from 'vitest'
import type { Vec2, Vec3 } from '../geometry/model'
import type { Loop } from '../geometry/2d/model'
import { circle, dumbbell, hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { aborted, noSteps } from '../workers/steps'
import { Ok, type AppResult } from '../../shared/result'
import type { PocketStrategy, Toolpath, ToolpathTool } from './model'
import {
  adaptivePiece,
  adaptivePlans,
  EARLY_CORNER_DEG,
  FIT_TOLERANCE,
  fitPass,
  LINK_LIFT,
  loadAngle,
  LOOP_MAX_DEG,
  probeLimit,
  sharpestCorner,
  sliceSegs,
  type AdaptivePlan,
} from './region-adaptive'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import { proveAdaptive } from './testing/adaptive-proof'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { placeLoops, pocketDeepCuts, pocketRapids, regionCoverage } from './testing/region-coverage'
import { violations } from './testing/rules'
import { segLength, segPoint, type Seg } from './path'
import { render, steps as pathSteps } from './testing/oracles'
import { triangle } from './testing/region-fixtures'

const port = nodeRegion2d()
const ALLOWANCE = 0.2
/**
 * Over the limit a pass may read in the oracle (degrees): its samples between the generator's
 * steps (≈ 1–3°) and the 2° probe spacing used here.
 */
const TOL = 4
/**
 * More a single sample may read at a turn at the minimum cutting radius: the fit's 0.01 mm
 * (`FIT_TOLERANCE`) either side of the pass's polyline moves the reading by up to 2° there (DF260).
 */
const FIT_DEG = 2

function input(
  loops: Loop[],
  o: {
    tool: ToolpathTool
    depth: number
    so: number
    adaptive?: boolean
    stepdown?: number
    bothWays?: boolean
  },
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
    ...(o.bothWays === true ? { bothWays: true as const } : {}),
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
      linkFeedRate: RATES[0],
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

/**
 * AC2's link proof: no link sample over one of the oracle's 2° probes (a graze of the probe's
 * 0.01 mm inset) but where the link ends (the next cut starts touching material there), every link at most `LINK_LIFT` over the floor it leaves, no plunge and no rapid
 * inside the roughing after its first entry (stay-down within and between levels).
 */
function linkFaults(tp: Toolpath, p: ReturnType<typeof prove>): string[] {
  const out: string[] = []
  const list = pathSteps(tp)
  for (const m of p.result.moves) {
    if (m.role !== 'link' || m.maxDeg <= 2) continue
    const to = list[m.step]!.move.to
    const d = Math.hypot(m.at[0] - to[0], m.at[1] - to[1])
    if (d > 0.15)
      out.push(`link reads ${m.maxDeg}° at ${m.at.join(',')}, ${d.toFixed(2)} mm before its end`)
  }
  const rough = tp.passes.filter((x) => x.kind === 'rough').flatMap((x) => x.moves)
  const firstFeed = rough.findIndex((m) => m.kind !== 'rapid')
  for (const [i, m] of rough.entries()) {
    if (m.kind === 'drill') continue
    if (m.role === 'plunge') out.push(`plunge to ${m.to.join(',')}`)
    if (m.kind === 'rapid' && i > firstFeed) out.push(`rapid (${m.role}) to ${m.to.join(',')}`)
  }
  // the floors: the Z of the cuts; a link runs from one up to LINK_LIFT over it
  const floors = [
    ...new Set(rough.flatMap((m) => (m.kind !== 'drill' && m.role === 'cut' ? [m.to[2]] : []))),
  ]
  for (const m of rough)
    if (
      m.kind !== 'drill' &&
      m.role === 'link' &&
      !floors.some((z) => m.to[2] >= z - 1e-9 && m.to[2] <= z + LINK_LIFT + 1e-9)
    )
      out.push(`link off its floor at ${m.to.join(',')}`)
  return out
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

describe('sharpestCorner (AC2 early exit)', () => {
  const R = 3
  const T = (loops: Loop[]) => port.offset(port.normalise(loops).unwrap(), R + ALLOWANCE).unwrap()
  it('reads a sharp rectangle as 90°, a filleted one wider than the minimum radius as none', () => {
    expect(sharpestCorner(T([rect(0, 0, 40, 30, 0)]).pieces[0]!, 0.6)).toBeCloseTo(90, 6)
    expect(sharpestCorner(T([rect(0, 0, 40, 30, 4)]).pieces[0]!, 0.6)).toBe(180)
  })
  it('reads a triangle by its sharpest corner; an island rounds its corners away', () => {
    expect(sharpestCorner(T([triangle(30, 40)]).pieces[0]!, 0.6)).toBeCloseTo(30, 3)
    const withIsland = T([rect(0, 0, 60, 50, 4), hole(rect(25, 20, 10, 10, 0))])
    expect(sharpestCorner(withIsland.pieces[0]!, 0.6)).toBe(180)
  })
  it('takes the early exit before any pass (no progress steps)', () => {
    const region = port.normalise([triangle(30, 40)]).unwrap()
    const tree = port.offset(region, R + ALLOWANCE).unwrap()
    expect(sharpestCorner(tree.pieces[0]!, 0.6)).toBeLessThan(EARLY_CORNER_DEG)
    let calls = 0
    const got = adaptivePlans(
      port,
      [{ piece: tree.pieces[0]!, region: tree, children: [], offset: 0 }],
      {
        radius: R,
        optimalLoad: 0.6,
        climb: true,
        helixRadius: 2.4,
        steps: { ...noSteps, step: () => (++calls, Ok(undefined)) },
      },
    ).unwrap()
    expect(got.fallbacks.map((f) => f.reason)).toEqual(['boundary'])
    expect(calls).toBe(0)
  })
  it('stops between the passes it fits, not only between its cuts (DF1349)', () => {
    const tree = port
      .offset(port.normalise([rect(0, 0, 40, 30, 4)]).unwrap(), R + ALLOWANCE)
      .unwrap()
    const plans = (step: () => AppResult<void>) =>
      adaptivePlans(port, [{ piece: tree.pieces[0]!, region: tree, children: [], offset: 0 }], {
        radius: R,
        optimalLoad: 0.6,
        climb: true,
        helixRadius: 2.4,
        steps: { step },
      })
    let calls = 0
    const [made] = [
      ...plans(() => (calls++, Ok(undefined)))
        .unwrap()
        .plans.values(),
    ]
    const passes = made!.passes.length
    expect(passes).toBeGreaterThan(5)
    // the abort comes when only the last pass is still to fit
    const all = calls
    calls = 0
    const r = plans(() => (++calls === all ? aborted() : Ok(undefined)))
    expect(r.isErr() && r.unwrapErr().code).toBe('op.aborted')
    let cutting = 0
    adaptivePiece(
      port,
      {
        piece: tree.pieces[0]!,
        radius: R,
        optimalLoad: 0.6,
        climb: true,
        helix: { center: [20, 15], radius: 2.4 },
      },
      { step: () => (cutting++, Ok(undefined)) },
    ).unwrap()
    expect(all).toBe(cutting + passes)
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
    expect(worst).toBeLessThanOrEqual(FIT_TOLERANCE + 1e-9)
  })

  it('keeps every fitted segment within the tolerance of every pass polyline (DF260)', () => {
    // both ways: a segment sampled every 5 µm against the polyline's chords between the vertices
    // it starts and ends at (it bulged up to 0.02 mm off them here, 0.07 mm where a straight chord
    // meets a tight turn)
    const toChords = (q: Vec2, pts: readonly Vec2[], from: number, to: number): number => {
      let best = Infinity
      for (let i = Math.max(0, from - 1); i < Math.min(pts.length - 1, to + 1); i++) {
        const a = pts[i]!
        const b = pts[i + 1]!
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        const l2 = dx * dx + dy * dy
        const t =
          l2 === 0 ? 0 : Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2))
        best = Math.min(best, Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy))
      }
      return best
    }
    let worst = 0
    let checked = 0
    for (const c of run().cuts) {
      if (c.kind !== 'pass') continue
      let from = 0
      let held: Seg[] = []
      for (const sg of fitPass(c.points)) {
        // a line or a biarc's two arcs end at a vertex of the pass after the one they start at
        held.push(sg)
        const end = segPoint(sg, 1)
        let to = from + 1
        while (
          to < c.points.length &&
          Math.hypot(c.points[to]![0] - end[0], c.points[to]![1] - end[1]) > 1e-6
        )
          to++
        if (to === c.points.length) continue
        for (const h of held) {
          const n = Math.max(2, Math.ceil(segLength(h) / 0.005))
          for (let k = 0; k <= n; k++)
            worst = Math.max(worst, toChords(segPoint(h, k / n), c.points, from, to))
          checked++
        }
        from = to
        held = []
      }
      expect(held).toEqual([])
      expect(from).toBe(c.points.length - 1)
    }
    expect(checked).toBeGreaterThan(100)
    expect(worst).toBeLessThanOrEqual(FIT_TOLERANCE + 1e-6)
  })

  it('fits a nearly straight stretch as lines, not as an arc of kilometres (AC4)', () => {
    // points on a circle of 5 km radius: the fit's arc would centre 5 km away
    const pts: Vec2[] = Array.from({ length: 60 }, (_, k) => {
      const a = -Math.PI / 2 + (k * 0.2) / 5000
      return [5000 * Math.cos(a), 5000 + 5000 * Math.sin(a)]
    })
    const segs = fitPass(pts)
    expect(segs.length).toBeGreaterThan(0)
    expect(segs.every((s) => s.kind === 'line')).toBe(true)
    // and the passes of a real plan keep no arc flatter than half the tolerance
    for (const c of run().cuts)
      if (c.kind === 'pass')
        for (const s of fitPass(c.points))
          if (s.kind === 'arc')
            expect(s.radius * (1 - Math.cos(s.sweep / 2))).toBeGreaterThan(FIT_TOLERANCE / 2)
  })

  it('DF261: slices an open path by arc length (a peel or a loop trimmed to what it cuts)', () => {
    const path: Seg[] = [
      { kind: 'line', from: [0, 0], to: [10, 0] },
      { kind: 'arc', center: [10, 5], radius: 5, start: -Math.PI / 2, sweep: Math.PI / 2 },
      { kind: 'line', from: [15, 5], to: [15, 15] },
    ]
    const quarter = (5 * Math.PI) / 2
    const cut = sliceSegs(path, 4, 10 + quarter + 3)
    expect(cut.map((x) => x.kind)).toEqual(['line', 'arc', 'line'])
    expect(segPoint(cut[0]!, 0)[0]).toBeCloseTo(4, 9)
    const end = segPoint(cut[2]!, 1)
    expect(end[0]).toBeCloseTo(15, 9)
    expect(end[1]).toBeCloseTo(8, 9)
    expect(cut.reduce((a, x) => a + segLength(x), 0)).toBeCloseTo(6 + quarter + 3, 9)
    // whole segments are kept as they are; nothing outside the path
    expect(sliceSegs(path, 0, 10 + quarter)).toEqual(path.slice(0, 2))
    expect(sliceSegs(path, 30, 40)).toEqual([])
  })

  it('reaches every cut by a stay-down link and ends with the way to the next level (AC2)', () => {
    const p = run()
    expect(p.cuts.every((c) => c.link.kind === 'stay')).toBe(true)
    for (const c of p.cuts) {
      if (c.link.kind !== 'stay') continue
      const start = c.kind === 'pass' ? c.points[0]! : segPoint(c.ring[0]!, 0)
      expect(
        Math.hypot(c.link.path.at(-1)![0] - start[0], c.link.path.at(-1)![1] - start[1]),
      ).toBeLessThan(1e-9)
    }
    // every link's way starts where the cut before it ended
    for (let k = 1; k < p.cuts.length; k++) {
      const before = p.cuts[k - 1]!
      const link = p.cuts[k]!.link
      if (link.kind !== 'stay') continue
      const end = before.kind === 'pass' ? before.points.at(-1)! : segPoint(before.ring[0]!, 0)
      expect(Math.hypot(link.path[0]![0] - end[0], link.path[0]![1] - end[1])).toBeLessThan(1e-6)
    }
    expect(p.toNextLevel).toBeDefined()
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

/**
 * DF436: V8's Math.sin/cos/atan2 (and exp, log, pow, …) differ in the last bit between arm64
 * and x64, so a cut's end differs there by ~1e-13 mm. `otherMachine` runs `fn` with the given functions
 * one bit off on about half their inputs (by an input bit: deterministic), as another machine.
 */
function otherMachine<T>(names: readonly ('sin' | 'cos' | 'atan2')[], fn: () => T): T {
  const buf = new Float64Array(1)
  const bits = new BigUint64Array(buf.buffer)
  const M = Math as unknown as Record<string, (...a: number[]) => number>
  const saved = names.map((n) => [n, M[n]!] as const)
  for (const [n, orig] of saved)
    M[n] = (...a: number[]) => {
      const r = orig(...a)
      buf[0] = a[0]!
      if ((bits[0]! & 2n) === 0n || r === 0 || !Number.isFinite(r)) return r
      buf[0] = r
      bits[0]! ^= 1n
      return buf[0]
    }
  try {
    return fn()
  } finally {
    for (const [n, orig] of saved) M[n] = orig
  }
}

describe('the same plan on every machine (DF436)', () => {
  // the neck pocket's golden (region-golden.test.ts) took another stay-down way on Linux x64 CI:
  // equally long ways on the link grid were told apart by the ends' last bits
  it(
    'the stay-down links do not follow the last bits of the trig functions',
    { timeout: 60_000 },
    () => {
      const inp = input([dumbbell(5)], { tool: endMill(6), depth: 2, so: 0.1, stepdown: 2 })
      const here = render(generateRegionPocket(inp, port).unwrap())
      for (const names of [['sin', 'cos'], ['atan2']] as const)
        expect(otherMachine(names, () => render(generateRegionPocket(inp, port).unwrap()))).toBe(
          here,
        )
    },
  )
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
      expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + TOL)
      expect(p.passes.p99).toBeLessThanOrEqual(p.limit + 1)
      expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
      expect(p.links.max).toBeLessThanOrEqual(p.limit)
      // offset clearing's slot share against adaptive's: only the bore
      expect(p.passes.slotShare).toBe(0)
      // AC2: stay-down links (in the cleared area, between the levels too)
      expect(p.links.p99).toBeLessThanOrEqual(1)
      expect(linkFaults(tp, p)).toEqual([])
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
    expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + TOL)
    expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
    expect(linkFaults(tp, p)).toEqual([])
    const cov = coverage(inp, tp)
    expect(cov.leftover).toBeLessThan(0.5)
    expect(cov.gouge).toBe(0)
    expect(rules(inp, tp)).toEqual([])
  })

  it(
    'both ways (AC4b): returns at half the load, the oracle proves them, fewer and shorter links',
    { timeout: 120_000 },
    () => {
      const loops = [rect(0, 0, 50, 40, 4), hole(circle(25, 20, 6))]
      const one = input(loops, { tool: endMill(6), depth: 1, so: 0.1 })
      const inp = input(loops, { tool: endMill(6), depth: 1, so: 0.1, bothWays: true })
      const tp = generateRegionPocket(inp, port).unwrap()
      expect(tp.adaptiveFallbacks).toBeUndefined()
      const p = prove(inp, tp)
      expect(p.rapidsInMaterial).toBe(0)
      // the oracle reads either side: a return reads its own (half) load, under the limit
      expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + TOL)
      expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
      expect(linkFaults(tp, p)).toEqual([])
      const cov = coverage(inp, tp)
      expect(cov.leftover).toBeLessThan(0.5)
      expect(cov.gouge).toBe(0)
      expect(rules(inp, tp)).toEqual([])
      // the returns replace links back: less link length than one way
      const linkLength = (t: Toolpath): number =>
        pathSteps(t)
          .filter((x) => x.move.role === 'link')
          .reduce((a, x) => a + Math.hypot(x.move.to[0] - x.from[0], x.move.to[1] - x.from[1]), 0)
      const oneWay = generateRegionPocket(one, port).unwrap()
      expect(linkLength(tp)).toBeLessThan(0.7 * linkLength(oneWay))
    },
  )

  it('a piece with a corner sharper than the early exit keeps the rings without its passes', () => {
    const inp = input([triangle(30, 40)], { tool: endMill(6), depth: 1, so: 0.1 })
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toEqual(['boundary'])
    const { adaptiveFallbacks: _, ...rest } = tp
    expect(rest).toEqual(
      generateRegionPocket(
        input([triangle(30, 40)], { tool: endMill(6), depth: 1, so: 0.1, adaptive: false }),
        port,
      ).unwrap(),
    )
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

// AC5: before it, wide stepovers stalled (the frontier ran out of starts with material left)
// and the level fell back to offset rings, from scratch too: the user's pocket at 0.3 D left
// 654 mm², the island 0.3–0.45 D
describe('AC5: no stall across stepovers (0.1–0.45 D), proved with the oracles', () => {
  const cases: [string, number, Loop[]][] = [
    ["the user's 40 × 30 r4", 0.2, [rect(0, 0, 40, 30, 4)]],
    ["the user's 40 × 30 r4", 0.3, [rect(0, 0, 40, 30, 4)]],
    ["the user's 40 × 30 r4", 0.45, [rect(0, 0, 40, 30, 4)]],
    ['50 × 40 r4 with an island', 0.3, [rect(0, 0, 50, 40, 4), hole(circle(25, 20, 6))]],
    ['50 × 40 r4 with an island', 0.45, [rect(0, 0, 50, 40, 4), hole(circle(25, 20, 6))]],
  ]
  it.each(cases)('%s at %s D', { timeout: 120_000 }, (_name, so, loops) => {
    const inp = input(loops, { tool: endMill(6), depth: 1, so })
    const tp = generateRegionPocket(inp, port).unwrap()
    expect(tp.adaptiveFallbacks).toBeUndefined()
    const p = prove(inp, tp)
    expect(p.rapidsInMaterial).toBe(0)
    // + FIT_DEG: the island at 0.3 D turns at the minimum radius beside the island, where 0.01 mm
    // reads ± 2°: its pass polyline reads 70°, the fit held to the polyline both ways (DF260) 72°,
    // the looser fit before 68°
    expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + TOL + FIT_DEG)
    // measured: max 54/70/86/72/86°, p99 52/66/84/66/84° at limits 53.1/66.4/84.3°
    expect(p.passes.p99).toBeLessThanOrEqual(p.limit + 1)
    expect(p.loop.max).toBeLessThanOrEqual(LOOP_MAX_DEG)
    const cov = coverage(inp, tp)
    expect(cov.leftover).toBeLessThan(0.5)
    expect(cov.gouge).toBe(0)
    expect(rules(inp, tp)).toEqual([])
  })
})

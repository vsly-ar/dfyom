/**
 * Adaptive clearing AC1/AC2: adaptive against offset clearing on the user's aluminium pockets, a
 * large and an island pocket and spike S4's corpus, measured with the engagement oracle
 * (`testing/adaptive-proof.ts`), the coverage oracle, generation times and the machining estimate.
 * AC2: generation in CPU seconds of the test's thread (`gen cpu s`, steady on a loaded machine;
 * `gen s` is the wall clock), the time in links, the link engagement and the lifts (rapids inside
 * the roughing after its first entry). Outside `npm run check` (minutes of CPU, timings). Run:
 * `npx vitest run --config vitest.perf.config.mts src/core/toolpath/region-adaptive.perf.ts`
 * Results: docs/plans/proposal-adaptive-clearing.md#ac2-implementation-notes
 */
import { afterAll, expect, it } from 'vitest'
import type { Loop } from '../geometry/2d/model'
import { circle, hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Toolpath, ToolpathTool } from './model'
import { generateRegionPocket } from './region-pocket'
import { proveAdaptive } from './testing/adaptive-proof'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { placeLoops, regionCoverage } from './testing/region-coverage'
import { pocketCorpus } from './testing/region-fixtures'

const port = nodeRegion2d()
const ALLOWANCE = 0.2
/** DF131 stepdown in 6061 on the 3020: 0.08 D (AC1 keeps the slot-equivalent feeds and depth). */
const stepdownOf = (d: number) => 0.08 * d

interface Case {
  readonly name: string
  readonly loops: Loop[]
  readonly tool: ToolpathTool
  readonly depth: number
  /** Stepover as a share of D (the optimal load in AC1). */
  readonly so: number
}

const T635 = endMill(6.35, 22)
const T6 = endMill(6, 22)
const CASES: Case[] = [
  {
    name: '40×30×8 r4, Ø6.35, so 0.1 D',
    loops: [rect(0, 0, 40, 30, 4)],
    tool: T635,
    depth: 8,
    so: 0.1,
  },
  { name: '40×30×8 r4, Ø6, so 0.1 D', loops: [rect(0, 0, 40, 30, 4)], tool: T6, depth: 8, so: 0.1 },
  {
    name: '40×30×8 r4, Ø6.35, so 0.4 D',
    loops: [rect(0, 0, 40, 30, 4)],
    tool: T635,
    depth: 8,
    so: 0.4,
  },
  // two levels: every level of a straight-walled pocket is the same
  {
    name: '100×60 r4, Ø6.35, so 0.1 D (2 levels)',
    loops: [rect(0, 0, 100, 60, 4)],
    tool: T635,
    depth: 2 * stepdownOf(6.35),
    so: 0.1,
  },
  {
    name: '80×60 r4 + Ø20 island, Ø6.35, so 0.1 D (2 levels)',
    loops: [rect(0, 0, 80, 60, 4), hole(circle(40, 30, 10))],
    tool: T635,
    depth: 2 * stepdownOf(6.35),
    so: 0.1,
  },
  {
    name: 'slot 10 × 60, Ø6.35 (narrow: offset)',
    loops: [rect(0, 0, 60, 10, 1)],
    tool: T635,
    depth: 2 * stepdownOf(6.35),
    so: 0.1,
  },
  // S4's corpus, one level, Ø6
  ...pocketCorpus().map((c) => ({
    name: `S4 ${c.name}, Ø6, so 0.1 D (1 level)`,
    loops: c.loops,
    tool: T6,
    depth: stepdownOf(6),
    so: 0.1,
  })),
]

function generate(c: Case, adaptive: boolean) {
  const p = placeLoops(c.loops)
  const region = port.normalise(p.loops).unwrap()
  const D = c.tool.diameter
  const proc = (globalThis as unknown as { process: { cpuUsage(): { user: number } } }).process
  const c0 = proc.cpuUsage().user
  const t0 = performance.now()
  const tp = generateRegionPocket(
    {
      planOperationId: c.name,
      tool: c.tool,
      cutting: cutting(c.tool, { stepover: c.so * D, stepdown: stepdownOf(D) }),
      heights: HEIGHTS,
      stock: { length: p.size.length, width: p.size.width, thickness: 20 },
      operation: { region, onZ: 0, depth: c.depth },
      strategy: {
        entry: 'helix',
        helixDiameter: 0.8 * D,
        rampAngle: 3,
        finishAllowance: ALLOWANCE,
        finishStepdown: c.depth,
        direction: 'climb',
        ...(adaptive ? { clearing: 'adaptive' as const } : {}),
      },
      maxFeedRate: RATES,
    },
    port,
  ).unwrap()
  const ms = performance.now() - t0
  return { tp, ms, cpu: (proc.cpuUsage().user - c0) / 1000, region, size: p.size }
}

const rough = (tp: Toolpath) => tp.passes.filter((p) => p.kind === 'rough').flatMap((p) => p.moves)
const plunges = (tp: Toolpath) =>
  rough(tp).filter((m) => m.kind !== 'drill' && m.role === 'plunge').length
/** Rapids inside the roughing after its first feed move: a lift and a way back down each. */
const lifts = (tp: Toolpath) => {
  const r = rough(tp)
  const first = r.findIndex((m) => m.kind !== 'rapid')
  return r.filter((m, i) => i > first && m.kind === 'rapid' && m.role === 'retract').length
}
/** Time in fed links (s, from the same estimate as the total: by role, without acceleration). */
const linkSeconds = (tp: Toolpath) => {
  let s = 0
  let pos: readonly number[] | undefined
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (m.kind === 'drill') continue
    if (pos !== undefined && m.kind === 'line' && m.role === 'link')
      s += (Math.hypot(m.to[0] - pos[0]!, m.to[1] - pos[1]!, m.to[2] - pos[2]!) / m.feed) * 60
    pos = m.to
  }
  return s
}

const lines = [
  '| Case | clearing | gen s | gen cpu s | machining s | links s | passes p99 / max ° | loop max ° | links p99 / max ° | plunges | lifts | rapids in material | leftover mm² | gouge mm² | fallbacks |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
]
// the table once all cases ran (written to stdout: the reporter drops console output of hooks)
afterAll(() => {
  const proc = (globalThis as unknown as { process: { stdout: { write(s: string): void } } })
    .process
  proc.stdout.write(`${lines.join('\n')}\n`)
})

for (const c of CASES)
  it(`compares adaptive with offset clearing: ${c.name}`, () => {
    const R = c.tool.diameter / 2
    let limit = 0
    for (const adaptive of [false, true]) {
      const { tp, ms, cpu, region, size } = generate(c, adaptive)
      const centre = port.offset(region, R + ALLOWANCE).unwrap()
      const pr = proveAdaptive(tp, {
        radius: R,
        optimalLoad: Math.min(c.so * c.tool.diameter, R),
        centre,
        bounds: { min: [0, 0], max: [size.length, size.width] },
      })
      limit = pr.limit
      const c0 = port.offset(region, R).unwrap()
      const cov = regionCoverage(region, c0, tp, c.tool, size, -c.depth, 0.1)
      expect(pr.rapidsInMaterial).toBe(0)
      lines.push(
        `| ${c.name} | ${adaptive ? 'adaptive' : 'offset'} | ${(ms / 1000).toFixed(2)} | ${(cpu / 1000).toFixed(2)} | ${tp.stats.estimatedSeconds.toFixed(0)} | ${linkSeconds(tp).toFixed(0)} | ${adaptive ? `${pr.passes.p99.toFixed(0)} / ${pr.passes.max.toFixed(0)}` : '–'} | ${adaptive ? pr.loop.max.toFixed(0) : '–'} | ${pr.links.p99.toFixed(0)} / ${pr.links.max.toFixed(0)} | ${plunges(tp)} | ${lifts(tp)} | ${pr.rapidsInMaterial} | ${cov.leftover.toFixed(2)} | ${cov.gouge.toFixed(2)} | ${[...new Set(tp.adaptiveFallbacks ?? [])].join(', ') || '–'} |`,
      )
    }
    lines.push(`| (limit at the optimal load: ${limit.toFixed(1)}°) | | | | | | | | | | | | | | |`)
  })

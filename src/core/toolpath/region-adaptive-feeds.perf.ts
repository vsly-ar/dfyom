/**
 * Adaptive clearing AC3: machining time of adaptive against offset clearing with the feeds each
 * is rated at (`resolveFeeds`: offset at its stepover, adaptive with the F3 credit, the F14
 * stepdown and the feed per move), at the same load, for the user's case (Ø6.33 3F carbide flat,
 * 20 mm flutes, 6061, fixedGantry, 800 W, 3000 / 1000 mm/min): the 40×30×8 pocket, a large and an
 * island pocket and spike S4's corpus at 50 % and 100 %; then the AC3t test-cut pockets
 * (30×20×6) at 40/60/80 %. Each row also proves the engagement, coverage and rapids.
 * Outside `npm run check` (minutes of CPU). Run:
 * `npx vitest run --config vitest.perf.config.mts src/core/toolpath/region-adaptive-feeds.perf.ts`
 * Results: docs/plans/proposal-adaptive-clearing.md#ac3-implementation-notes (AC4: planner time,
 * blocks and path lengths, before / after in #ac4-implementation-notes)
 */
import { afterAll, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { MachineLimits } from '../feeds-speeds/suggest'
import type { Loop } from '../geometry/2d/model'
import { circle, hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { flatEndMillValues, len, num } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import { resolveFeeds, type ResolvedFeeds } from '../plan/feeds'
import type { Vec3 } from '../geometry/model'
import type { CuttingParams, Toolpath } from './model'
import type { PlannerSettings } from './motion-time'
import { feedLength, moveEnd, toolpathStats } from './stats'
import { generateRegionPocket } from './region-pocket'
import { proveAdaptive } from './testing/adaptive-proof'
import { endMill, HEIGHTS } from './testing/fixtures'
import { placeLoops, regionCoverage } from './testing/region-coverage'
import { pocketCorpus } from './testing/region-fixtures'

const port = nodeRegion2d()
const ALLOWANCE = 0.2
const D = 6.33
const TOOL = endMill(D, 20)
const RATES = [3000, 3000, 1000] as const
const MACHINE: MachineLimits = {
  minSpeed: 6200,
  maxSpeed: 29_300,
  maxFeedXY: 3000,
  maxFeedZ: 1000,
  power: Some(800),
  rigidity: 'fixedGantry',
}
const LIBRARY_TOOL = expectOk(
  parseWith(
    ToolValuesDtoSchema,
    {
      ...flatEndMillValues(),
      toolMaterial: 'carbide',
      presets: [],
      diameter: len('6.33'),
      fluteCount: num('3'),
      fluteLength: len('20'),
    },
    'perf',
  ).andThen((d) => Tool.fromDTO(d)),
)

const feedsAt = (load: number, adaptive: boolean): ResolvedFeeds =>
  resolveFeeds({
    kind: 'pocket',
    tool: LIBRARY_TOOL,
    preset: None,
    overrides: {},
    materialClass: 'aluminum',
    machine: Some(MACHINE),
    auto: true,
    load,
    levelSource: 'pass',
    ...(adaptive ? { clearing: 'adaptive' as const } : {}),
  })

function cuttingOf(r: ResolvedFeeds, finishFeedRate: number): CuttingParams {
  const v = (f: keyof ResolvedFeeds['fields']) => r.fields[f].unwrap().value
  const a = r.adaptive
  return {
    spindleSpeed: v('spindleSpeed'),
    feedRate: v('feedRate'),
    plungeRate: v('plungeRate'),
    stepdown: v('stepdown'),
    stepover: v('stepover'),
    finishFeedRate,
    ...(a === undefined
      ? {}
      : {
          adaptive: {
            slotFeedRate: a.slotFeedRate,
            slotPlungeRate: a.slotPlungeRate,
            slotStepdown: a.slotStepdown,
            slotStepover: a.slotStepover,
            ...(a.maxFeed === undefined ? {} : { maxFeed: a.maxFeed }),
          },
        }),
  }
}

interface Case {
  readonly name: string
  readonly loops: Loop[]
  readonly depth: number
  readonly loads: readonly number[]
}

const BOTH = [50, 100]
const CASES: Case[] = [
  { name: '40×30×8 r4 (the user’s)', loops: [rect(0, 0, 40, 30, 4)], depth: 8, loads: BOTH },
  { name: '100×60×6 r4', loops: [rect(0, 0, 100, 60, 4)], depth: 6, loads: BOTH },
  {
    name: '80×60×6 r4 + Ø20 island',
    loops: [rect(0, 0, 80, 60, 4), hole(circle(40, 30, 10))],
    depth: 6,
    loads: BOTH,
  },
  ...pocketCorpus().map((c) => ({
    name: `S4 ${c.name} ×4`,
    loops: c.loops,
    depth: 4,
    loads: BOTH,
  })),
  // AC3t: the stepped test cut (proposal § Test cut)
  { name: 'AC3t 30×20×6 r4', loops: [rect(0, 0, 30, 20, 4)], depth: 6, loads: [40, 60, 80] },
]

/** AC4b: offset rings, adaptive one way, or adaptive both ways (`bothWays`). */
type Variant = 'offset' | 'adaptive' | 'both ways'

function generate(c: Case, cut: CuttingParams, variant: Variant) {
  const adaptive = variant !== 'offset'
  const p = placeLoops(c.loops)
  const region = port.normalise(p.loops).unwrap()
  const t0 = performance.now()
  const tp = generateRegionPocket(
    {
      planOperationId: c.name,
      tool: TOOL,
      cutting: cut,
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
        ...(variant === 'both ways' ? { bothWays: true as const } : {}),
      },
      maxFeedRate: RATES,
    },
    port,
  ).unwrap()
  return { tp, ms: performance.now() - t0, region, size: p.size }
}

const rough = (tp: Toolpath) => tp.passes.filter((p) => p.kind === 'rough').flatMap((p) => p.moves)
/** Feed moves' feeds in the roughing (mm/min): min / max. */
const feedRange = (tp: Toolpath) => {
  const f = rough(tp)
    .filter((m) => m.kind !== 'rapid' && m.kind !== 'drill' && m.role === 'cut')
    .map((m) => (m as { feed: number }).feed)
  return f.length === 0 ? '–' : `${Math.min(...f).toFixed(0)}–${Math.max(...f).toFixed(0)}`
}

/** AC4: the roughing's fed length (m) of one role: cutting (`cut`) or links (`link`). */
const roughLength = (tp: Toolpath, role: 'cut' | 'link'): number => {
  let at: Vec3 = [0, 0, HEIGHTS.clearanceHeight]
  let L = 0
  for (const pass of tp.passes)
    for (const m of pass.moves) {
      if (pass.kind === 'rough' && (m.kind === 'line' || m.kind === 'arc') && m.role === role)
        L += feedLength(at, m)
      at = moveEnd(m)
    }
  return L / 1000
}

/**
 * AC4b: the roughing's fed blocks shorter than the feed covers in 10 ms (the proposal's block-rate
 * rule, § Performance), an arc one block.
 */
const shortBlocks = (tp: Toolpath): number => {
  let at: Vec3 = [0, 0, HEIGHTS.clearanceHeight]
  let n = 0
  for (const pass of tp.passes)
    for (const m of pass.moves) {
      if (pass.kind === 'rough' && (m.kind === 'line' || m.kind === 'arc'))
        if (feedLength(at, m) < m.feed / 6000) n++
      at = moveEnd(m)
    }
  return n
}

/**
 * AC4: GRBL's planner on a light router for the planner-time column (200 mm/s² in XY, 100 in Z,
 * GRBL's default `$11` and `$12`): an assumption, not the user's machine record.
 */
const PLANNER: PlannerSettings = {
  acceleration: [200, 200, 100],
  junctionDeviation: 0.01,
  arcTolerance: 0.002,
}

const lines = [
  '| Case | load % | clearing | a_e mm | a_p mm | feed mm/min | cut feeds | levels | machining s | adaptive ÷ offset | planner s | planner ÷ machining | blocks | blocks < 10 ms | rough cut m | rough links m | gen s | passes p99 / max ° | links max ° | leftover mm² | gouge mm² | fallbacks |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
]
afterAll(() => {
  const proc = (globalThis as unknown as { process: { stdout: { write(s: string): void } } })
    .process
  proc.stdout.write(`${lines.join('\n')}\n`)
})

for (const c of CASES)
  for (const load of c.loads)
    it(`adaptive vs offset at ${load} %: ${c.name}`, () => {
      const R = D / 2
      const offsetFeeds = feedsAt(load, false)
      const finish = offsetFeeds.fields.feedRate.unwrap().value
      let offsetSeconds = 0
      for (const variant of ['offset', 'adaptive', 'both ways'] as const) {
        const adaptive = variant !== 'offset'
        const r = adaptive ? feedsAt(load, true) : offsetFeeds
        const cut = cuttingOf(r, finish)
        const { tp, region, size, ms } = generate(c, cut, variant)
        const centre = port.offset(region, R + ALLOWANCE).unwrap()
        const pr = proveAdaptive(tp, {
          radius: R,
          optimalLoad: Math.min(cut.stepover, R),
          centre,
          bounds: { min: [0, 0], max: [size.length, size.width] },
        })
        const cov = regionCoverage(
          region,
          port.offset(region, R).unwrap(),
          tp,
          TOOL,
          size,
          -c.depth,
          0.1,
        )
        expect(pr.rapidsInMaterial).toBe(0)
        const s = tp.stats.estimatedSeconds
        if (!adaptive) offsetSeconds = s
        const levels = Math.ceil(c.depth / cut.stepdown - 1e-9)
        const planner = toolpathStats(
          tp.passes,
          [RATES[0], RATES[1], RATES[2]],
          PLANNER,
        ).estimatedSeconds
        lines.push(
          `| ${c.name} | ${load} | ${variant} | ${cut.stepover.toFixed(2)} | ${cut.stepdown.toFixed(2)} | ${cut.feedRate.toFixed(0)} | ${feedRange(tp)} | ${levels} | ${s.toFixed(0)} | ${adaptive ? (s / offsetSeconds).toFixed(2) : '–'} | ${planner.toFixed(0)} | ${(planner / s).toFixed(2)} | ${rough(tp).length} | ${shortBlocks(tp)} | ${roughLength(tp, 'cut').toFixed(1)} | ${roughLength(tp, 'link').toFixed(1)} | ${(ms / 1000).toFixed(2)} | ${adaptive ? `${pr.passes.p99.toFixed(0)} / ${pr.passes.max.toFixed(0)}` : '–'} | ${adaptive ? pr.links.max.toFixed(0) : '–'} | ${cov.leftover.toFixed(2)} | ${cov.gouge.toFixed(2)} | ${[...new Set(tp.adaptiveFallbacks ?? [])].join(', ') || '–'} |`,
        )
      }
    })

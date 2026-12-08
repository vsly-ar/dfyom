/**
 * Adaptive clearing AC7b (ACQ13): machining time of a through outside roughing profile's slot
 * cleared by its offset passes (the roughing slot: the tool's Ø + the wall, at the slot feeds)
 * against adaptive clearing of the slot widened into the offcut (`widenedSlot`, 2.2 D + the wall,
 * at AC3's feeds: the F3 credit, the F14 stepdown, the feed per move), each at the feeds it is
 * rated at, for the user's case (Ø6.33 3F carbide flat, 20 mm flutes, 6061, fixedGantry, 800 W,
 * 3000 / 1000 mm/min) and for walnut. Without widening an adaptive roughing slot falls back to the
 * offset passes (`narrow`), so "adaptive, narrow" is offset's program. Each adaptive row proves
 * the engagement, the rapids and the slot's coverage. Outside `npm run check` (minutes of CPU). Run:
 * `npx vitest run --config vitest.perf.config.mts src/core/toolpath/region-profile-widen.perf.ts`
 * Results: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
 */
import { afterAll, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { MachineLimits } from '../feeds-speeds/suggest'
import type { Loop, Region } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { flatEndMillValues, len, num } from '../library/library.fixture'
import type { MaterialClass } from '../library/item'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import { resolveFeeds, type ResolvedFeeds } from '../plan/feeds'
import type { CuttingParams } from './model'
import { generateRegionProfile, slotBand, type RegionProfileInput } from './region-profile'
import { proveAdaptive } from './testing/adaptive-proof'
import { endMill, HEIGHTS } from './testing/fixtures'
import { regionCoverage } from './testing/region-coverage'
import { widenedSlot } from './widen-slot'

const port = nodeRegion2d()
const D = 6.33
const R = D / 2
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

const feedsAt = (material: MaterialClass, load: number, adaptive: boolean): ResolvedFeeds =>
  resolveFeeds({
    kind: 'profile',
    tool: LIBRARY_TOOL,
    preset: None,
    overrides: {},
    materialClass: material,
    machine: Some(MACHINE),
    auto: true,
    load,
    levelSource: 'pass',
    ...(adaptive ? { clearing: 'adaptive' as const } : {}),
  })

function cuttingOf(r: ResolvedFeeds): CuttingParams {
  const v = (f: keyof ResolvedFeeds['fields']) => r.fields[f].unwrap().value
  const a = r.adaptive
  return {
    spindleSpeed: v('spindleSpeed'),
    feedRate: v('feedRate'),
    plungeRate: v('plungeRate'),
    stepdown: v('stepdown'),
    stepover: v('stepover'),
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
  readonly loop: Loop
  readonly size: { readonly length: number; readonly width: number }
  /** The roughing's depth (the stock less its skin). */
  readonly depth: number
}

/** The lid's plus outline (R4's golden), 56 × 20 and 20 × 36 centred on 80 × 50. */
function plus(): Loop {
  const u = port
    .union(
      port.normalise([rect(12, 15, 56, 20, 0)]).unwrap(),
      port.normalise([rect(30, 7, 20, 36, 0)]).unwrap(),
    )
    .unwrap()
  return u.pieces[0]!.outer
}

const CASES: Case[] = [
  // AC7's part, 20 mm of offcut round it, 6 mm stock (skin 0.5)
  {
    name: '24×18 r4, 20 mm offcut',
    loop: rect(20, 20, 24, 18, 4),
    size: { length: 64, width: 58 },
    depth: 5.5,
  },
  // the same with 8 mm of offcut: the widened slot opens to air
  {
    name: '24×18 r4, 8 mm offcut',
    loop: rect(8, 8, 24, 18, 4),
    size: { length: 40, width: 34 },
    depth: 5.5,
  },
  // R4's lid outline in 12 mm walnut / aluminium (skin 0.5)
  { name: 'lid plus 56×36, 80×50', loop: plus(), size: { length: 80, width: 50 }, depth: 11.5 },
]

const lines = [
  '| Case | material | load % | clearing | slot / band mm | a_e mm | a_p mm | feed mm/min | machining s | ÷ offset | gen s | passes p99 / max ° | rapids in material | leftover mm² | gouge mm² | fallbacks |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
]
afterAll(() => {
  const proc = (globalThis as unknown as { process: { stdout: { write(s: string): void } } })
    .process
  proc.stdout.write(`${lines.join('\n')}\n`)
})

for (const c of CASES)
  for (const material of ['aluminum', 'hardwood'] as const)
    for (const load of [50, 100])
      it(`${c.name}, ${material}, ${load} %`, () => {
        const wall = material === 'hardwood' ? 0.5 : 0.2
        const slot = D + wall
        const offsetCut = cuttingOf(feedsAt(material, load, false))
        const adaptiveCut = cuttingOf(feedsAt(material, load, true))
        const input = (
          cut: CuttingParams,
          adaptive: boolean,
          widened?: Region,
        ): RegionProfileInput => ({
          planOperationId: c.name,
          tool: TOOL,
          cutting: cut,
          heights: HEIGHTS,
          stock: { ...c.size, thickness: c.depth + 0.5 },
          operation: {
            chain: c.loop,
            closed: true,
            side: 'outside',
            slotWidth: slot,
            onZ: 0,
            depth: c.depth,
            through: false,
            tabs: { positions: [], width: 6, thickness: 1.5 },
            roughing: true,
            ...(widened === undefined ? {} : { widened }),
          },
          strategy: {
            entry: 'ramp',
            rampAngle: 3,
            breakthrough: 0.5,
            finishAllowance: wall,
            direction: 'climb',
            leadRadius: R,
            ...(adaptive ? { clearing: 'adaptive' as const } : {}),
          },
          maxFeedRate: RATES,
        })
        const base = input(offsetCut, false)
        const L = port.normalise([c.loop]).unwrap()
        const wide = widenedSlot(port, {
          operation: base.operation,
          diameter: D,
          wall,
          stock: c.size,
          others: [],
        }).unwrap()!
        let offsetSeconds = 0
        for (const variant of ['offset', 'adaptive, narrow', 'adaptive, widened'] as const) {
          const adaptive = variant !== 'offset'
          const inp = adaptive
            ? input(adaptiveCut, true, variant === 'adaptive, widened' ? wide.region : undefined)
            : base
          const t0 = performance.now()
          const tp = generateRegionProfile(inp, port).unwrap()
          const ms = performance.now() - t0
          const s = tp.stats.estimatedSeconds
          if (!adaptive) offsetSeconds = s
          const widened = variant === 'adaptive, widened' && tp.adaptiveFallbacks === undefined
          const band = widened ? wide.region : slotBand(port, inp.operation, L, wall).unwrap()
          // the band less the wall it leaves: nothing left in it (the roughing tool's reach),
          // nothing cut outside it (the part grown by the wall, the offcut past the band)
          const cov = regionCoverage(
            port.offset(band, wall).unwrap(),
            port.offset(band, R + wall - 1e-3).unwrap(),
            tp,
            TOOL,
            c.size,
            -c.depth,
            0.1,
            0.01,
          )
          const pr = widened
            ? proveAdaptive(tp, {
                radius: R,
                optimalLoad: Math.min(inp.cutting.stepover, R),
                centre: port.offset(band, R + wall).unwrap(),
                bounds: { min: [0, 0], max: [c.size.length, c.size.width] },
                sampling: { step: 0.1, angleStep: 2 },
              })
            : undefined
          if (pr !== undefined) expect(pr.rapidsInMaterial).toBe(0)
          const cut =
            adaptive && widened
              ? adaptiveCut
              : inp.cutting.adaptive === undefined
                ? offsetCut
                : adaptiveCut
          lines.push(
            `| ${c.name} | ${material} | ${load} | ${variant} | ${(widened ? 2.2 * D + wall : slot).toFixed(2)} | ${(widened ? cut.stepover : offsetCut.stepover).toFixed(2)} | ${(widened ? cut.stepdown : (cut.adaptive?.slotStepdown ?? cut.stepdown)).toFixed(2)} | ${(widened ? cut.feedRate : (cut.adaptive?.slotFeedRate ?? cut.feedRate)).toFixed(0)} | ${s.toFixed(0)} | ${adaptive ? (s / offsetSeconds).toFixed(2) : '–'} | ${(ms / 1000).toFixed(2)} | ${pr === undefined ? '–' : `${pr.passes.p99.toFixed(0)} / ${pr.passes.max.toFixed(0)}`} | ${pr === undefined ? '–' : pr.rapidsInMaterial} | ${cov.leftover.toFixed(2)} | ${cov.gouge.toFixed(2)} | ${[...new Set(tp.adaptiveFallbacks ?? [])].join(', ') || '–'} |`,
          )
        }
      })

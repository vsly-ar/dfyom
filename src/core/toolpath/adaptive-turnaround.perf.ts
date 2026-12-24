/**
 * Hardening DF1042 (toolpath review F6): what a looped turnaround could save in adaptive clearing,
 * measured before building it. GRBL's planner at the user's machine (`$120–$122` 150/150/100
 * mm/s², `$110–$112` 3000/3000/1000 mm/min, `$11` 0.01, `$12` 0.002, 35 planner blocks) times each
 * roughing as generated and with its junctions changed:
 * - **excess**: planner less machining seconds per role and per arc radius: where the time goes;
 * - **reversals / sharp / kinks / all free**: the junction speed limit lifted (a planner hack, no
 *   program) at every flat reversal (deflection > 150°: Both ways' turnarounds), every flat sharp
 *   junction (60–150°), every flat kink (0–60°), every junction between fed moves (the links' rise
 *   and fall too), then every block's: upper bounds of anything that keeps the tool moving there;
 * - **Ω loop**: each reversal replaced by a real looped turnaround (G2/G3: right r, left 300°,
 *   right r, back where it started at the reversed heading), r swept, the best kept; clearance,
 *   engagement and what the loop would cut are ignored, so it is an upper bound of the build;
 * - **fillet**: each sharp junction rounded by a tangent arc of radius r (the best of the sweep),
 *   ignoring clearance and the corner it leaves: the bound for smoothing the link/cut junctions.
 * Cases: the AC4b perf table's (as `region-adaptive-feeds.perf.ts`), one way and both ways, and the
 * AC3t program as exported (docs/guides/assets/ac3t-test-cut.nc), per pocket.
 * Outside `npm run check`. Run:
 * `npx vitest run --config vitest.perf.config.mts src/core/toolpath/adaptive-turnaround.perf.ts`
 * Results: docs/plans/proposal-adaptive-clearing.md#looped-turnaround-df1042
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
import type { CuttingParams, Move, Vec3 } from './model'
import { PlannerTimer, type PlannerSettings } from './motion-time'
import { feedLength } from './stats'
import { generateRegionPocket } from './region-pocket'
import { endMill, HEIGHTS } from './testing/fixtures'
import { parseGcode } from './testing/gcode'
import { placeLoops } from './testing/region-coverage'
import { pocketCorpus } from './testing/region-fixtures'

const port = nodeRegion2d()
const D = 6.33
const TOOL = endMill(D, 20)
const RATES: Vec3 = [3000, 3000, 1000]
/** The user's controller: `$$` and `[OPT:VMZHL,35,254]` (research 2026-12-20-time-model-vs-real-run). */
const USER: PlannerSettings = {
  acceleration: [150, 150, 100],
  junctionDeviation: 0.01,
  arcTolerance: 0.002,
  blocks: 35,
  rxBytes: 254,
}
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

/** The roughing's moves of an adaptive pocket (one way or both ways) at `load`. */
function roughing(loops: Loop[], depth: number, load: number, bothWays: boolean): Move[] {
  const finish = feedsAt(load, false).fields.feedRate.unwrap().value
  const cut = cuttingOf(feedsAt(load, true), finish)
  const p = placeLoops(loops)
  const region = port.normalise(p.loops).unwrap()
  const tp = generateRegionPocket(
    {
      planOperationId: 'turnaround',
      tool: TOOL,
      cutting: cut,
      heights: HEIGHTS,
      stock: { length: p.size.length, width: p.size.width, thickness: 20 },
      operation: { region, onZ: 0, depth },
      strategy: {
        entry: 'helix',
        helixDiameter: 0.8 * D,
        rampAngle: 3,
        finishAllowance: 0.2,
        finishStepdown: depth,
        direction: 'climb',
        clearing: 'adaptive',
        ...(bothWays ? { bothWays: true as const } : {}),
      },
      maxFeedRate: RATES,
    },
    port,
  ).unwrap()
  return tp.passes.filter((q) => q.kind === 'rough').flatMap((q) => q.moves)
}

// ── Timing with changed junctions ────────────────────────────────────────────────────────────

/** A move with its start, as the timer takes it; `free`: no junction limit entering it. */
interface Op {
  readonly from: Vec3
  readonly m: Move
  readonly free?: boolean
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const unit2 = (x: number, y: number): [number, number] => {
  const n = Math.hypot(x, y)
  return [x / n, y / n]
}

/** XY tangent (unit) of a flat fed move at its start (`end` false) or end; none for others. */
function tangent(o: Op, end: boolean): [number, number] | undefined {
  const { m, from } = o
  if (m.kind === 'rapid' || m.kind === 'drill' || m.kind === 'dwell') return undefined
  if (Math.abs(m.to[2] - from[2]) > 1e-6) return undefined
  if (m.kind === 'line') {
    const d = sub(m.to, from)
    return Math.hypot(d[0], d[1]) < 1e-9 ? undefined : unit2(d[0], d[1])
  }
  const p = end ? m.to : from
  const rx = p[0] - m.center[0]
  const ry = p[1] - m.center[1]
  return m.cw ? unit2(ry, -rx) : unit2(-ry, rx)
}

/** Deflection (°) between two consecutive ops, undefined unless both are flat fed moves. */
function deflection(a: Op, b: Op): number | undefined {
  const u = tangent(a, true)
  const v = tangent(b, false)
  if (u === undefined || v === undefined) return undefined
  const c = Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1]))
  return (Math.acos(c) * 180) / Math.PI
}

function opsOf(moves: readonly Move[]): Op[] {
  const ops: Op[] = []
  let at: Vec3 | undefined
  for (const m of moves) {
    if (m.kind === 'drill') continue
    if (at !== undefined) ops.push({ from: at, m })
    at = m.to
  }
  return ops
}

const REVERSAL = 150
const SHARP = 60

/** Timer tag of a move: a fed cut, a fed link, a rapid, any other fed move (entries, lifts). */
const tagOf = (m: Move): number =>
  m.kind === 'rapid' ? 2 : m.kind === 'drill' ? 3 : m.role === 'cut' ? 0 : m.role === 'link' ? 1 : 3

/**
 * Planner seconds of `ops` with the user's settings, per tag (`tagOf`) and in total; `free` ops
 * enter without a junction limit.
 */
function plannerTimes(
  ops: readonly Op[],
  allFree = false,
  tags: (o: Op) => number = (o) => tagOf(o.m),
  n = 4,
): { total: number; tags: number[] } {
  const timer = new PlannerTimer(RATES, USER, n)
  const t = timer as unknown as { junctionSq(x: number, y: number, z: number): number }
  const limit = t.junctionSq.bind(timer)
  let free = false
  // only a move's first block meets the move before: the flag is spent there
  t.junctionSq = (x, y, z) => {
    if (allFree) return 1e38
    if (!free) return limit(x, y, z)
    free = false
    return 1e38
  }
  for (const o of ops) {
    free = o.free === true
    const { m, from } = o
    const tag = tags(o)
    if (m.kind === 'arc') timer.arc(from, m.to, m.center, m.cw, m.feed, tag)
    else if (m.kind === 'line') timer.line(from, m.to, m.feed, tag)
    else if (m.kind === 'rapid') timer.line(from, m.to, undefined, tag)
  }
  timer.stop()
  return { total: timer.total, tags: [...timer.seconds] }
}

const plannerSeconds = (ops: readonly Op[], allFree = false): number =>
  plannerTimes(ops, allFree).total

/** Constant-feed seconds (the machining estimate's model) per tag; rapids at the axis rates. */
function machiningTimes(
  ops: readonly Op[],
  tags: (o: Op) => number = (o) => tagOf(o.m),
  n = 4,
): number[] {
  const s = new Array<number>(n).fill(0)
  for (const o of ops) {
    const { from, m } = o
    if (m.kind === 'line' || m.kind === 'arc') s[tags(o)]! += (feedLength(from, m) / m.feed) * 60
    else if (m.kind === 'rapid')
      s[tags(o)]! +=
        Math.max(...[0, 1, 2].map((k) => Math.abs(m.to[k]! - from[k]!) / RATES[k]!)) * 60
  }
  return s
}

/** Arc radius classes (mm) the excess is split by: arcs under each bound, then lines and rapids. */
const RADIUS_CLASSES = [0.3, 0.7, 1.5, Infinity]
const radiusTag = (o: Op): number => {
  const m = o.m
  if (m.kind !== 'arc') return RADIUS_CLASSES.length
  const r = Math.hypot(o.from[0] - m.center[0], o.from[1] - m.center[1])
  return RADIUS_CLASSES.findIndex((b) => r < b)
}

const fed = (o: Op): boolean => o.m.kind === 'line' || o.m.kind === 'arc'

/** The ops with the junctions whose deflection lies in (lo, hi] freed. */
function freed(ops: readonly Op[], lo: number, hi: number): Op[] {
  return ops.map((o, i) => {
    const d = i === 0 ? undefined : deflection(ops[i - 1]!, o)
    return d !== undefined && d > lo && d <= hi ? { ...o, free: true } : o
  })
}

/**
 * The ops with each reversal replaced by an Ω loop of radius r at the reversal point: cw around
 * P − r·n to the tangent point, ccw 300° around P + √3·r·u, cw around P + r·n back to P, heading
 * −u (u the heading in, n its left normal); the next move starts there.
 */
function looped(ops: readonly Op[], r: number): Op[] {
  const out: Op[] = []
  for (const [i, o] of ops.entries()) {
    const d = i === 0 ? undefined : deflection(ops[i - 1]!, o)
    if (d !== undefined && d > REVERSAL) {
      const u = tangent(ops[i - 1]!, true)!
      const n: [number, number] = [-u[1], u[0]]
      const P = o.from
      const z = P[2]
      const feed = (o.m as { feed: number }).feed
      const at = (a: number, b: number): Vec3 => [
        P[0] + a * u[0] + b * n[0],
        P[1] + a * u[1] + b * n[1],
        z,
      ]
      const c1 = at(0, -r)
      const c2 = at(Math.sqrt(3) * r, 0)
      const c3 = at(0, r)
      const t1 = at((Math.sqrt(3) / 2) * r, -r / 2)
      const t2 = at((Math.sqrt(3) / 2) * r, r / 2)
      const arc = (from: Vec3, to: Vec3, c: Vec3, cw: boolean): Op => ({
        from,
        m: { kind: 'arc', to, center: [c[0], c[1]], cw, feed, role: 'link' },
      })
      out.push(arc(P, t1, c1, true), arc(t1, t2, c2, false), arc(t2, P, c3, true))
    }
    out.push(o)
  }
  return out
}

/**
 * The ops with each sharp junction between two lines rounded by a tangent arc of radius ≤ r (as
 * much as both lines' halves allow).
 */
function filleted(ops: readonly Op[], r: number): Op[] {
  const out: Op[] = ops.map((o) => ({ ...o }))
  const res: Op[] = []
  for (let i = 0; i < out.length; i++) {
    const o = out[i]!
    const prev = res[res.length - 1]
    const d = prev === undefined ? undefined : deflection(prev, o)
    if (
      prev !== undefined &&
      d !== undefined &&
      d > SHARP &&
      d <= REVERSAL &&
      prev.m.kind === 'line' &&
      o.m.kind === 'line'
    ) {
      const half = (d * Math.PI) / 360
      const la = Math.hypot(prev.m.to[0] - prev.from[0], prev.m.to[1] - prev.from[1])
      const lb = Math.hypot(o.m.to[0] - o.from[0], o.m.to[1] - o.from[1])
      const rr = Math.min(r, Math.min(la, lb) / 2 / Math.tan(half))
      const t = rr * Math.tan(half)
      const u = tangent(prev, true)!
      const v = tangent(o, false)!
      const P = o.from
      const a: Vec3 = [P[0] - t * u[0], P[1] - t * u[1], P[2]]
      const b: Vec3 = [P[0] + t * v[0], P[1] + t * v[1], P[2]]
      const left = u[0] * v[1] - u[1] * v[0] > 0
      const nx = left ? -u[1] : u[1]
      const ny = left ? u[0] : -u[0]
      const c: [number, number] = [a[0] + rr * nx, a[1] + rr * ny]
      res[res.length - 1] = { from: prev.from, m: { ...prev.m, to: a } }
      res.push({
        from: a,
        m: { kind: 'arc', to: b, center: c, cw: !left, feed: o.m.feed, role: 'link' },
      })
      res.push({ from: b, m: o.m })
    } else res.push(o)
  }
  return res
}

const RADII = [0.01, 0.02, 0.05, 0.1, 0.2, 0.4, 0.8, 1.6]

interface Row {
  readonly name: string
  readonly machining: number
  readonly planner: number
  /** The planner's excess over machining per tag (s): cut, link, rapid, other. */
  readonly excess: number[]
  /** The excess per `RADIUS_CLASSES` (arcs), then lines and rapids. */
  readonly excessByRadius: number[]
  readonly reversals: number
  readonly sharp: number
  readonly revFree: number
  readonly sharpFree: number
  readonly kinksFree: number
  /**
   * Every junction between two fed moves free (those that rise or fall too: stay-down links lift
   * `LINK_LIFT`); then every block's (arc chords too).
   */
  readonly allFree: number
  readonly chordsFree: number
  readonly loop: { s: number; r: number }
  /** The Ω loop at r 0.4 mm. */
  readonly loop4: number
  readonly fillet: { s: number; r: number }
}

function measure(name: string, moves: readonly Move[]): Row {
  const ops = opsOf(moves)
  let reversals = 0
  let sharp = 0
  for (let i = 1; i < ops.length; i++) {
    const d = deflection(ops[i - 1]!, ops[i]!)
    if (d === undefined) continue
    if (d > REVERSAL) reversals++
    else if (d > SHARP) sharp++
  }
  const best = (f: (r: number) => Op[]) =>
    RADII.map((r) => ({ s: plannerSeconds(f(r)), r })).reduce((a, b) => (b.s < a.s ? b : a))
  const machining = machiningTimes(ops)
  const planner = plannerTimes(ops)
  return {
    name,
    machining: machining.reduce((a, b) => a + b),
    planner: planner.total,
    excess: planner.tags.map((t, k) => t - machining[k]!),
    excessByRadius: ((m, p) => p.map((t, k) => t - m[k]!))(
      machiningTimes(ops, radiusTag, RADIUS_CLASSES.length + 1),
      plannerTimes(ops, false, radiusTag, RADIUS_CLASSES.length + 1).tags,
    ),
    reversals,
    sharp,
    revFree: plannerSeconds(freed(ops, REVERSAL, 180)),
    sharpFree: plannerSeconds(freed(ops, SHARP, REVERSAL)),
    kinksFree: plannerSeconds(freed(ops, 0, SHARP)),
    allFree: plannerSeconds(
      ops.map((o, i) => (i > 0 && fed(ops[i - 1]!) && fed(o) ? { ...o, free: true } : o)),
    ),
    chordsFree: plannerSeconds(ops, true),
    loop: reversals === 0 ? { s: Number.NaN, r: 0 } : best((r) => looped(ops, r)),
    loop4: reversals === 0 ? Number.NaN : plannerSeconds(looped(ops, 0.4)),
    fillet: best((r) => filleted(ops, r)),
  }
}

const pct = (base: number, s: number) =>
  Number.isNaN(s) ? '–' : `${(((s - base) / base) * 100).toFixed(1)} %`

const lines = [
  '| Case | machining s | planner s | ÷ machining | excess s cut / link / rapid / other | excess s arcs r < 0.3 / 0.7 / 1.5 / larger, lines | reversals | sharp junctions | reversals free | sharp free | kinks free | all free | chords free too | Ω loop (best r mm) | Ω loop r 0.4 | fillet (best r mm) |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
]
const push = (r: Row) =>
  lines.push(
    `| ${r.name} | ${r.machining.toFixed(0)} | ${r.planner.toFixed(0)} | ${(r.planner / r.machining).toFixed(2)} | ${r.excess.map((e) => e.toFixed(0)).join(' / ')} | ${r.excessByRadius.map((e) => e.toFixed(0)).join(' / ')} | ${r.reversals} | ${r.sharp} | ${pct(r.planner, r.revFree)} | ${pct(r.planner, r.sharpFree)} | ${pct(r.planner, r.kinksFree)} | ${pct(r.planner, r.allFree)} | ${pct(r.planner, r.chordsFree)} | ${pct(r.planner, r.loop.s)}${r.reversals === 0 ? '' : ` (${r.loop.r})`} | ${pct(r.planner, r.loop4)} | ${pct(r.planner, r.fillet.s)} (${r.fillet.r}) |`,
  )
afterAll(() => {
  const proc = (globalThis as unknown as { process: { stdout: { write(s: string): void } } })
    .process
  proc.stdout.write(`${lines.join('\n')}\n`)
})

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
  ...pocketCorpus()
    .filter((c) => /islands$|neck|heart|letter-d/.test(c.name))
    .map((c) => ({ name: `S4 ${c.name} ×4`, loops: c.loops, depth: 4, loads: BOTH })),
  { name: 'AC3t 30×20×6 r4', loops: [rect(0, 0, 30, 20, 4)], depth: 6, loads: [40, 60, 80] },
]

for (const c of CASES)
  for (const load of c.loads)
    it(`turnaround bounds at ${load} %: ${c.name}`, () => {
      for (const both of [false, true]) {
        const row = measure(
          `${c.name} ${load} % ${both ? 'both ways' : 'one way'}`,
          roughing(c.loops, c.depth, load, both),
        )
        expect(row.planner).toBeGreaterThan(0)
        push(row)
      }
    })

it('turnaround bounds: the AC3t program as exported', () => {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
    }
  ).process
  const text = new TextDecoder().decode(
    proc
      .getBuiltinModule('node:fs')
      .readFileSync(new URL('../../../docs/guides/assets/ac3t-test-cut.nc', import.meta.url)),
  )
  const head = text.slice(0, text.indexOf('(Pocket'))
  const change = /\(DFYOM TOOL CHANGE 1:[^\n]*\n/.exec(text)![0]
  const chunks = text.split(/\n(?=\(Pocket )/).slice(1)
  for (const chunk of chunks) {
    const name = /^\((Pocket[^)]*)\)/.exec(chunk)![1]!
    const tps = parseGcode(head + change + chunk)
    const moves = tps[tps.length - 1]!.toolpath.passes[0]!.moves
    push(measure(`AC3t program: ${name}`, moves))
  }
})

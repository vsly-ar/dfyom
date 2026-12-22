/**
 * A plan's optimisation metrics (stock model SM-11, proposal-stock-model.md § 5): per operation of
 * the machining view its path metrics (`toolpath/metrics.ts`, read from its toolpath when asked,
 * memoised per toolpath) and its truth metrics (`stock/plan-metrics.ts`, swept in the compute
 * worker and kept by the host's `PlanMetricsService` under the input's key); per plan their sums
 * over the program (every operation not already cut) and the leftover (the truth's volume minus
 * the plan's part's). `plan.get` reads them without sweeping (`planMetrics`): a miss starts the
 * sweep and says `pending`; Plan's window waits for them (`planMetricsWait`).
 * Doc: docs/architecture/stock-model.md#optimisation-metrics-sm-11
 *
 * Headless.
 */
import { z } from 'zod'
import type { AppError } from '../../shared/errors/app-error'
import { Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import { guardRegion2dTraps } from '../geometry/2d/traps'
import type { Services } from '../commands/context'
import type { StockSize } from '../geometry/face'
import type { Vec2 } from '../geometry/model'
import type { ProjectDoc } from '../project/document'
import { ContentHash } from '../stock/keys'
import {
  metricsCell,
  metricsToolpathKey,
  type OperationTruth,
  type StockMetrics,
  type StockMetricsInput,
} from '../stock/plan-metrics'
import { toolpathTool } from '../toolpath/inputs'
import { pathMetrics, passesMetrics, sumPathMetrics, type PathMetrics } from '../toolpath/metrics'
import type { Pass, Toolpath } from '../toolpath/model'
import { frameNumbers, resolveSetupFrame } from '../toolpath/setup-frame'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'
import { setupAlignment } from './alignment'
import { cutTest } from './cut'
import { asCutStamps, type CutToolpathEntry } from './in-process-stock'
import { planOperationInputs, setupTilt } from './inputs'
import { machiningSections, sectionToolpath } from './passes/sections'
import { machinedDoc } from './left-out'
import { loadPlan, type LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { setupDirection, setupRotation } from './setups'

// ── the truth's input ───────────────────────────────────────────────────────────────────────

export type MetricsTruthInput =
  /** Some operation has no toolpath yet. */
  | { readonly kind: 'waiting'; readonly missing: readonly string[] }
  | {
      readonly kind: 'ready'
      readonly input: StockMetricsInput
      /** Equal keys give equal truth metrics. */
      readonly key: string
      /** Some toolpath is not current (measured as last generated). */
      readonly outdated: boolean
    }

/**
 * The truth metrics' input of `plan` (the machining view): every setup's sections in machining
 * order (`machiningSections`, as the export cuts them), each section's part of its operation's
 * toolpath (`sectionToolpath`), measured unless the operation is already cut; at the metric cell.
 */
export function metricsTruthInput(
  plan: LoadedPlan,
  toolpathOf: (planOperationId: string) => CutToolpathEntry | undefined,
  opts: {
    readonly zeroOf?: (setup: SetupDTO) => Vec2
    readonly stamps?: StockMetricsInput['stamps']
  } = {},
): MetricsTruthInput {
  const stock: StockSize = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const machine = plan.machine.isSome() ? plan.machine.unwrap() : undefined
  const isCut = cutTest(plan.dto.design.part)
  const cell = metricsCell(stock)
  const setups: SimulateSetup[] = []
  const measure: (string | null)[] = []
  const missing: string[] = []
  const h = new ContentHash().string('sm11').number(cell)
  h.number(stock.length).number(stock.width).number(stock.thickness)
  let outdated = false
  for (const setup of plan.setups) {
    const ops = new Map(setup.operations.map((o) => [o.id, o]))
    const toolpaths: SimulateSetup['toolpaths'][number][] = []
    for (const section of machiningSections(setup)) {
      const op = ops.get(section.planOperationId)
      if (op === undefined) continue
      const entry = toolpathOf(op.id)
      const tp = entry?.toolpath ?? null
      const toolId = op.tool ?? tp?.tool
      const t = toolId === undefined ? undefined : plan.tools.get(toolId)
      if (tp === null || t === undefined || toolId === undefined) {
        if (!missing.includes(op.id)) missing.push(op.id)
        continue
      }
      if (entry?.stale === true) outdated = true
      const tool = toolpathTool(t, toolId)
      const cut = sectionToolpath(tp, section, machine)
      if (cut.passes.length === 0) continue
      toolpaths.push({ tool, toolpath: cut })
      const id = isCut(op) ? null : op.id
      measure.push(id)
      // the operation's whole toolpath (memoised) and which of its passes this section cuts
      h.string(id ?? '-').string(metricsToolpathKey(tool, tp))
      for (const p of section.passes) h.string(p.type)
      h.number(section.whole ? 1 : 0)
    }
    const tilt = setupTilt(setup, plan)
    const s: SimulateSetup = {
      direction: setupDirection(setup),
      rotation: setupRotation(setup),
      zero: opts.zeroOf?.(setup) ?? setupAlignment(plan, setup).zero,
      ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
      toolpaths,
    }
    setups.push(s)
    h.string('setup')
    for (const v of frameNumbers(resolveSetupFrame(s, stock).wcs)) h.number(v)
  }
  if (missing.length > 0) return { kind: 'waiting', missing }
  const stamps = opts.stamps ?? []
  for (const st of stamps)
    if (!setups.some((s) => s.direction === st.direction))
      setups.push({ direction: st.direction, rotation: 0, zero: [0, 0], toolpaths: [] })
  if (stamps.length > 0) h.string(JSON.stringify(stamps))
  return {
    kind: 'ready',
    input: { simulate: { stock, cell, setups }, measure, stamps },
    key: h.digest(),
    outdated,
  }
}

// ── the host's cache ────────────────────────────────────────────────────────────────────────

/** The truth metrics of one input: ready, being swept, or failed. */
export type TruthState =
  | { readonly state: 'ready'; readonly value: StockMetrics }
  | { readonly state: 'pending' }
  | { readonly state: 'failed'; readonly error: AppError }

/**
 * The host's truth metrics (`Services.metrics`): the last results by input key; `peek` never
 * sweeps (a miss starts the sweep), `wait` resolves when it is done.
 */
export interface PlanMetricsService {
  peek(key: string, input: StockMetricsInput): TruthState
  wait(key: string, input: StockMetricsInput): AsyncAppResult<StockMetrics>
}

/** Results kept (a few plans' worth). */
export const PLAN_METRICS_KEPT = 8

/** The service over `run` (the compute worker's `plan.metrics`). */
export function createPlanMetricsService(
  run: (input: StockMetricsInput) => AsyncAppResult<StockMetrics>,
  kept = PLAN_METRICS_KEPT,
): PlanMetricsService {
  const done = new Map<string, AppResult<StockMetrics>>()
  const running = new Map<string, Promise<AppResult<StockMetrics>>>()
  const start = (key: string, input: StockMetricsInput) => {
    const known = running.get(key)
    if (known !== undefined) return known
    const p = run(input).then((r) => {
      running.delete(key)
      // an aborted or crashed sweep is not kept: the next read starts it again
      if (r.isOk() || r.unwrapErr().code !== 'op.aborted') {
        done.delete(key)
        done.set(key, r)
        while (done.size > kept) done.delete(done.keys().next().value!)
      }
      return r
    })
    running.set(key, p)
    return p
  }
  return {
    peek(key, input) {
      const r = done.get(key)
      if (r === undefined) {
        void start(key, input)
        return { state: 'pending' }
      }
      return r.isOk()
        ? { state: 'ready', value: r.unwrap() }
        : { state: 'failed', error: r.unwrapErr() }
    },
    async wait(key, input) {
      return done.get(key) ?? (await start(key, input))
    },
  }
}

// ── the result ──────────────────────────────────────────────────────────────────────────────

const r1 = (x: number) => Math.round(x * 10) / 10 || 0
const r3 = (x: number) => Math.round(x * 1000) / 1000 || 0
const r0 = (x: number) => Math.round(x) || 0

/**
 * Below this share of the material the design removes, the leftover is the grid's noise (the
 * metric cell's walls: −2 mm³ on a plain pocket) and reads 0, never negative; it is the share's
 * own resolution in `plan_get`.
 */
export const LEFTOVER_TOLERANCE = 0.001

/** The leftover (truth − design, mm³) and its share of what the design removes, noise as 0. */
export function leftoverOf(
  volume: number,
  designRemoves: number | undefined,
): { volume: number; share: number } {
  const removes = designRemoves !== undefined && designRemoves > 1e-6 ? designRemoves : undefined
  const tolerance = removes === undefined ? 0.5 : LEFTOVER_TOLERANCE * removes
  if (Math.abs(volume) <= tolerance) return { volume: 0, share: 0 }
  return { volume: r0(volume), share: removes === undefined ? 0 : r3(volume / removes) }
}

const AirSchema = z
  .object({
    feed: z.number().describe('mm'),
    air: z.number().describe('mm of feed removing < 0.01 mm³/mm'),
    share: z.number().describe('air / feed'),
    cuttingAir: z.number().describe('mm: air but stay-down links'),
    seconds: z.number().describe("air's time at the feeds"),
  })
  .nullable()

const EngagementSchema = z
  .object({
    limit: z.number(),
    mean: z.number(),
    p95: z.number(),
    max: z.number(),
    over: z.number().describe('share of measured length over its limit'),
  })
  .nullable()
  .describe('Adaptive engagement, degrees; null: none measured')

const PathShape = {
  turns: z.number().describe('Joints of fed moves turning > 30°'),
  turnsPerMetre: z.number(),
  arcShare: z.number().describe('Arc/helix share of the feed'),
  retracts: z.number(),
  rapids: z.number(),
  stayDown: z.number().nullable().describe('Stay-down links / (links + traverses)'),
  engagement: EngagementSchema,
}

export const OperationMetricsSchema = z.object({
  planOperationId: z.string(),
  alreadyCut: z.boolean().exactOptional(),
  air: AirSchema.describe('null: no truth yet'),
  removed: z.number().nullable().describe('mm³'),
  load: z
    .object({ mean: z.number().describe('mm³/min'), cv: z.number().describe('std ÷ mean') })
    .nullable()
    .describe('Removal rate on cutting moves'),
  ...PathShape,
})

export const PlanMetricsSchema = z
  .object({
    truth: z
      .enum(['ready', 'pending', 'waiting', 'failed'])
      .describe('pending: being swept, plan_get again; waiting: toolpaths missing'),
    outdated: z.boolean().describe('Measured on a toolpath not current'),
    cell: z.number().exactOptional().describe('Metric grid cell, mm'),
    operations: z.array(OperationMetricsSchema),
    plan: z.object({
      air: AirSchema,
      removed: z.number().nullable(),
      leftover: z
        .object({
          volume: z.number().describe('mm³: truth − design part'),
          share: z.number().describe('of the material the design removes'),
        })
        .nullable(),
      ...PathShape,
    }),
  })
  .describe('SM-11 optimisation metrics (docs/architecture/stock-model.md)')

export type OperationMetrics = z.infer<typeof OperationMetricsSchema>
export type PlanMetrics = z.infer<typeof PlanMetricsSchema>

const pathOut = (m: PathMetrics) => ({
  turns: m.smoothness.turns,
  turnsPerMetre: r1(m.smoothness.perMetre),
  arcShare: r3(m.smoothness.arcShare),
  retracts: m.continuity.retracts,
  rapids: m.continuity.rapids,
  stayDown: m.continuity.stayDown === null ? null : r3(m.continuity.stayDown),
  engagement:
    m.engagement === null
      ? null
      : {
          limit: r1(m.engagement.limit),
          mean: r1(m.engagement.mean),
          p95: r1(m.engagement.p95),
          max: r1(m.engagement.max),
          over: r3(m.engagement.over),
        },
})

const airOut = (a: OperationTruth['air']) => ({
  feed: r1(a.feed),
  air: r1(a.air),
  share: a.feed > 0 ? r3(a.air / a.feed) : 0,
  cuttingAir: r1(a.cuttingAir),
  seconds: r1(a.seconds),
})

/** What the metrics read besides the doc. */
export interface MetricsSources {
  readonly toolpathOf: (planOperationId: string) => CutToolpathEntry | undefined
  /** The plan's part volume (mm³), when its evaluation is done. */
  readonly partVolume?: number | undefined
  readonly stamps?: StockMetricsInput['stamps']
}

/** The metrics of `plan` from its toolpaths and, when known, the truth's. */
export function assembleMetrics(
  plan: LoadedPlan,
  sources: MetricsSources,
  truth: TruthState | { readonly state: 'waiting' },
  outdated: boolean,
): PlanMetrics {
  const isCut = cutTest(plan.dto.design.part)
  const stock = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const ready = truth.state === 'ready' ? truth.value : undefined
  const truthOf = new Map((ready?.operations ?? []).map((o) => [o.planOperationId, o]))
  const operations: OperationMetrics[] = []
  const program: PathMetrics[] = []
  let air = { feed: 0, air: 0, cuttingAir: 0, seconds: 0 }
  let removed = 0
  for (const setup of plan.setups)
    for (const op of setup.operations) {
      const tp: Toolpath | null | undefined = sources.toolpathOf(op.id)?.toolpath
      if (tp === null || tp === undefined) continue
      const path = pathMetrics(tp)
      const cut = isCut(op)
      const t = truthOf.get(op.id)
      if (!cut) {
        program.push(path)
        if (t !== undefined) {
          air = {
            feed: air.feed + t.air.feed,
            air: air.air + t.air.air,
            cuttingAir: air.cuttingAir + t.air.cuttingAir,
            seconds: air.seconds + t.air.seconds,
          }
          removed += t.removed
        }
      }
      operations.push({
        planOperationId: op.id,
        ...(cut ? { alreadyCut: true } : {}),
        air: t === undefined ? null : airOut(t.air),
        removed: t === undefined ? null : r0(t.removed),
        load: t?.load == null ? null : { mean: r0(t.load.mean), cv: r3(t.load.cv) },
        ...pathOut(path),
      })
    }
  const sum = program.length > 0 ? sumPathMetrics(program) : passesMetrics([] as Pass[])
  const designRemoves =
    sources.partVolume === undefined
      ? undefined
      : stock.length * stock.width * stock.thickness - sources.partVolume
  const leftover =
    ready === undefined || sources.partVolume === undefined
      ? null
      : leftoverOf(ready.volume - sources.partVolume, designRemoves)
  return {
    truth: truth.state,
    outdated,
    ...(ready === undefined ? {} : { cell: ready.cell }),
    operations,
    plan: {
      air: ready === undefined ? null : airOut(air),
      removed: ready === undefined ? null : r0(removed),
      leftover,
      ...pathOut(sum),
    },
  }
}

// ── entry points ────────────────────────────────────────────────────────────────────────────

/**
 * A plan's toolpaths as `plan.toolpath.get` reads them: the current one (its inputs' hash in the
 * toolpath cache), else the last generated one (stale); undefined without the cache.
 */
export function planToolpaths(
  doc: ProjectDoc,
  planId: string,
  services: Pick<Services, 'toolpaths' | 'region2d'>,
): ((planOperationId: string) => CutToolpathEntry | undefined) | undefined {
  const cache = services.toolpaths
  if (cache === undefined) return undefined
  const inputs = planOperationInputs(doc, planId, undefined, services.region2d)
  const hashes = new Map<string, string | undefined>(
    inputs.isOk() ? inputs.unwrap().map((i) => [i.planOperationId, i.inputHash]) : [],
  )
  // an operation with error findings fails them all: then one by one (as `plan.toolpath.get`)
  const hashOf = (id: string) => {
    if (inputs.isOk() || hashes.has(id)) return hashes.get(id)
    const one = planOperationInputs(doc, planId, [id], services.region2d)
    const hash = one.isOk() ? one.unwrap()[0]?.inputHash : undefined
    hashes.set(id, hash)
    return hash
  }
  return (id) => {
    const hash = hashOf(id)
    const current = hash === undefined ? undefined : cache.get(hash)
    if (current !== undefined) return { toolpath: current, stale: false }
    const last = cache.last(planId, id)
    return last === undefined ? undefined : { toolpath: last.toolpath, stale: true }
  }
}

interface Prepared {
  readonly plan: LoadedPlan
  readonly sources: MetricsSources
  readonly truth: MetricsTruthInput
}

/**
 * DF630 (D-df630): the plan's inputs, toolpaths and stamps read on the dispatcher's port; read
 * through a 2D-library trap, they fail with it (the metrics are then absent, not different).
 */
function prepare(doc: ProjectDoc, planId: string, services: Services): AppResult<Prepared | null> {
  return guardRegion2dTraps(
    services.region2d,
    () => prepareUnguarded(doc, planId, services),
    'plan metrics',
  )
}

function prepareUnguarded(
  doc: ProjectDoc,
  planId: string,
  services: Services,
): AppResult<Prepared | null> {
  const where = 'plan metrics'
  // RE4: without the chamfers that are not cut
  const machined = machinedDoc(doc, planId, services)
  const loaded = loadPlan(machined, planId, where)
  if (loaded.isErr()) return loaded
  const toolpathOf = planToolpaths(machined, planId, services)
  if (toolpathOf === undefined) return Ok(null)
  const plan = loaded.unwrap()
  const stamps = asCutStamps(plan, services.region2d)
  const part = services.evaluations?.planState?.(doc, planId)
  const partVolume =
    part?.status === 'done' && part.evaluation !== undefined ? part.evaluation.volume : undefined
  const sources: MetricsSources = { toolpathOf, partVolume, stamps }
  return Ok({ plan, sources, truth: metricsTruthInput(plan, toolpathOf, { stamps }) })
}

/**
 * The plan's metrics for `plan.get`: never sweeps (a miss starts the sweep: `truth: pending`);
 * null without a toolpath cache or a plan that does not load (the metrics are then absent).
 */
export function planMetrics(
  doc: ProjectDoc,
  planId: string,
  services: Services,
): PlanMetrics | null {
  const p = prepare(doc, planId, services)
  if (p.isErr() || p.unwrap() === null) return null
  const { plan, sources, truth } = p.unwrap()!
  if (truth.kind === 'waiting') return assembleMetrics(plan, sources, { state: 'waiting' }, false)
  const state: TruthState =
    services.metrics === undefined
      ? { state: 'pending' }
      : services.metrics.peek(truth.key, truth.input)
  return assembleMetrics(plan, sources, state, truth.outdated)
}

/** As `planMetrics`, waiting for the truth's sweep (Plan's window). */
export async function planMetricsWait(
  doc: ProjectDoc,
  planId: string,
  services: Services,
): AsyncAppResult<PlanMetrics | null> {
  const p = prepare(doc, planId, services)
  if (p.isErr()) return p
  if (p.unwrap() === null) return Ok(null)
  const { plan, sources, truth } = p.unwrap()!
  if (truth.kind === 'waiting')
    return Ok(assembleMetrics(plan, sources, { state: 'waiting' }, false))
  if (services.metrics === undefined)
    return Ok(assembleMetrics(plan, sources, { state: 'pending' }, truth.outdated))
  const r = await services.metrics.wait(truth.key, truth.input)
  const state: TruthState = r.isOk()
    ? { state: 'ready', value: r.unwrap() }
    : { state: 'failed', error: r.unwrapErr() }
  return Ok(assembleMetrics(plan, sources, state, truth.outdated))
}

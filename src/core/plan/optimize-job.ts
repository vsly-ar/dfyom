/**
 * OP6 (DF1155): `plan.operation.optimize`, the longer search over generated toolpaths for one
 * pocket: its clearing, entry, stepover and, on a slope, stepdown, each trial timed with its slope
 * finish. A trial is a copy of the plan changed by `plan.operation.update` itself, so what is
 * offered is what Apply gives; one that would become the best also passes the plan's checks (links,
 * material, holder, workholding, what stays uncut) without a finding the values in use do not have,
 * and its programs are exported: none may be refused that is not refused now.
 * Changes no document: the result carries the update to run.
 * Doc: docs/plans/proposal-optimal-paths.md#optimize-op6
 */
import { produce } from 'immer'
import { z } from 'zod'
import { Err, fail, Ok, tryAsync, type AppResult } from '../../shared/result'
import type { JobContext } from '../commands/context'
import { defineCommand } from '../commands/define'
import type { WorkerControl } from '../commands/jobs'
import type { ProjectDoc } from '../project/document'
import { exportPlan } from '../post/plan-export'
import { asideCache, type ToolpathCache } from '../toolpath/cache'
import { cacheOf, ensureToolpath, planUpstream } from '../toolpath/generate'
import type { PlanWarning } from './checks'
import { operationUpdate, warningList } from './commands'
import { cutIds } from './cut'
import { searchCut, type CutChoice, type CutMeasure, type CutSpace } from './cut-search'
import { evaluateOperation } from './evaluate'
import { findingCause } from './finding-key'
import { planOperationInputs } from './inputs'
import { checkOnLane } from './lane-check'
import { awaitMachinedDoc } from './left-out'
import { targetOf } from './passes/persisted'
import { decorPlanOperationId, machiningDTO } from './passes/roughing'
import { loadPlan } from './plan'
import { PlanIdSchema, PlanRecordIdSchema, type PassDTO, type PlanDTO } from './plan.dto'

/** Trials without a number asked for, and at most. */
export const OPTIMIZE_TRIALS = 24
export const OPTIMIZE_TRIALS_MAX = 60
/** A gain under this share of the time in use is none. */
const LEAST_GAIN = 0.01

/** What an update of `plan.operation.update` changes on the clearing pass. */
const ApplySchema = z.object({
  planId: PlanIdSchema,
  planOperationId: PlanRecordIdSchema,
  passes: z.array(
    z.object({
      id: z.string(),
      params: z.record(z.string(), z.string()).optional().describe('clearing, entry'),
      feeds: z
        .object({
          overrides: z.record(z.string(), z.string()).describe('stepover, stepdown (mm)'),
        })
        .optional(),
    }),
  ),
})
type Apply = z.output<typeof ApplySchema>

const ResultSchema = z.object({
  planOperationId: z.string(),
  before: z
    .number()
    .describe('s, as generated with the values in use, its roughing and slope finish included'),
  seconds: z.number().describe('s, at the best values found; before when none is quicker'),
  trials: z.number().int().describe('Toolpaths generated and timed'),
  refused: z
    .number()
    .int()
    .describe('Quicker ones left out: a check found something the values in use do not have'),
  state: z
    .enum(['running', 'done', 'stopped', 'edited'])
    .describe(
      'stopped: aborted, the best so far counts; edited: the plan changed meanwhile, no apply',
    ),
  apply: ApplySchema.nullable().describe(
    'Arguments for plan.operation.update (one undo step); null when nothing is 1 % quicker',
  ),
})
type Result = z.output<typeof ResultSchema>

const refusal = (rule: string, message: string) =>
  fail('input.malformed', `plan.operation.optimize: ${message}`, {
    issues: [{ path: ['planOperationId'], rule, message }],
    where: 'plan.operation.optimize',
  })

/** What the search may move on the operation, or why it cannot. */
function spaceOf(
  doc: ProjectDoc,
  planId: string,
  opId: string,
): AppResult<{ readonly space: CutSpace; readonly pass: PassDTO }> {
  const loaded = loadPlan(doc, planId, 'plan.operation.optimize')
  if (loaded.isErr()) return loaded
  const plan = loaded.unwrap()
  const op = plan.operations.find((o) => o.id === opId)
  if (op === undefined)
    return refusal('unknownPlanOperation', 'no such plan operation; plan_operation_list lists them')
  const e = evaluateOperation(plan, op)
  const s = e.strategy
  if (s.kind !== 'pocket' || !e.ops.every((o) => o.kind === 'pocket'))
    return refusal('optimizeKind', 'only a pocket can be optimized')
  if (cutIds(machiningDTO(plan.dto)).has(opId))
    return refusal('optimizeCut', 'the operation is marked as already cut')
  const passes = plan.dto.setups
    .flatMap((x) => x.passes)
    .filter((p) => p.type === 'clear' && p.enabled && targetOf(p, opId) !== undefined)
  const pass = passes[0]
  if (pass === undefined || passes.length > 1)
    return refusal('optimizePass', 'the pocket has no clearing pass of its own')
  if (pass.targets.length > 1)
    return refusal(
      'optimizeShared',
      'its clearing pass cuts other operations too: separate it first',
    )
  if (e.tool.isNone() || e.feeds.isNone()) return refusal('optimizeTool', 'choose a tool first')
  const entered = pass.feeds?.overrides ?? {}
  const params = { ...pass.params, ...targetOf(pass, opId)?.overrides }
  // a preset's pair is its own (OQ1): only the entry is left to try
  const free = e.feeds.unwrap().auto === 'on' && entered.feedRate === undefined
  return Ok({
    pass,
    space: {
      diameter: e.tool.unwrap().diameter.canonical,
      clearing: s.clearing ?? 'offset',
      otherClearing:
        free &&
        params.clearing === undefined &&
        entered.stepover === undefined &&
        entered.stepdown === undefined,
      entry: params.entry === undefined,
      stepover: free && entered.stepover === undefined,
      stepdown:
        free &&
        entered.stepdown === undefined &&
        e.ops.some((o) => 'slope' in o && o.slope !== undefined),
    },
  })
}

/** The update that sets `c` on the operation's clearing pass. */
const applyOf = (planId: string, planOperationId: string, passId: string, c: CutChoice): Apply => {
  const params = {
    ...(c.clearing === undefined ? {} : { clearing: c.clearing }),
    ...(c.entry === undefined ? {} : { entry: c.entry }),
  }
  const overrides = {
    ...(c.stepover === undefined ? {} : { stepover: `${c.stepover} mm` }),
    ...(c.stepdown === undefined ? {} : { stepdown: `${c.stepdown} mm` }),
  }
  return {
    planId,
    planOperationId,
    passes: [
      {
        id: passId,
        ...(Object.keys(params).length === 0 ? {} : { params }),
        ...(Object.keys(overrides).length === 0 ? {} : { feeds: { overrides } }),
      },
    ],
  }
}

/** Findings a trial must not add: errors, warnings, and what stays uncut. */
const counts = (w: Pick<PlanWarning, 'severity' | 'code'>): boolean =>
  w.severity !== 'info' || w.code === 'plan.restMaterial'

/** The trial copies of one plan: made, generated, timed and checked. */
class Trials {
  readonly id: string
  constructor(
    private readonly doc: ProjectDoc,
    planId: string,
    private readonly op: string,
    private readonly passId: string,
    private readonly cache: ToolpathCache,
    private readonly ctx: JobContext,
    private readonly signal: AbortSignal,
  ) {
    // never a stored plan's id: they have no `~`
    this.id = `${planId}~optimize~${op}`
    const copy = JSON.parse(JSON.stringify(doc.plans[planId])) as PlanDTO
    this.doc = { ...doc, plans: { ...doc.plans, [this.id]: { ...copy, id: this.id } } }
  }

  private readonly quiet = (): WorkerControl => ({
    signal: this.signal,
    progress: () => undefined,
    background: true,
  })

  /** The document with `c` applied to the copy, as the command does it. */
  private at(c: CutChoice): AppResult<ProjectDoc> {
    if (Object.keys(c).length === 0) return Ok(this.doc)
    let failed: AppResult<unknown> = Ok(undefined)
    const next = produce(this.doc, (draft) => {
      failed = operationUpdate.run(
        draft,
        applyOf(this.id, this.op, this.passId, c),
        this.ctx,
        undefined as never, // no prepared input
      )
    })
    return failed.map(() => next)
  }

  /** The operation's toolpaths at `c`, timed. */
  async measure(c: CutChoice): Promise<AppResult<CutMeasure & { readonly doc: ProjectDoc }>> {
    const made = this.at(c)
    if (made.isErr()) return made
    const doc = made.unwrap()
    const port = this.ctx.services.region2d
    const inputs = planOperationInputs(doc, this.id, undefined, port)
    if (inputs.isErr()) return inputs
    const upstream = planUpstream(doc, this.id, port)
    const { workers } = this.ctx.services
    // its roughing with another tool, the clearing, and the slope finish it leaves
    const parts = [`${this.op}_rough`, this.op, decorPlanOperationId(this.op, 'slope')]
    let seconds = 0
    for (const i of inputs.unwrap()) {
      if (!parts.includes(i.planOperationId)) continue
      const tp = await ensureToolpath(this.cache, workers, i, this.quiet(), port, upstream)
      if (tp.isErr()) return tp
      seconds += tp.unwrap().toolpath.stats.estimatedSeconds
    }
    const own = inputs.unwrap().find((i) => i.planOperationId === this.op)
    if (own === undefined)
      return fail('internal.unexpected', 'the trial has no toolpath', { where: 'optimize' })
    const value = (f: 'stepover' | 'stepdown') => own.feeds.fields[f].mapOr(0, (v) => v.value)
    return Ok({ seconds, stepover: value('stepover'), stepdown: value('stepdown'), doc })
  }

  /** How often each finding that counts is there; undefined: aborted. */
  async findings(doc: ProjectDoc): Promise<Map<string, number> | undefined> {
    const { region2d, workers } = this.ctx.services
    const inputs = planOperationInputs(doc, this.id, undefined, region2d)
    const upstream = planUpstream(doc, this.id, region2d)
    const out = new Map<string, number>()
    const add = (k: string) => out.set(k, (out.get(k) ?? 0) + 1)
    // the checks go over a setup whose toolpaths are all there: one that fails leaves them silent
    for (const i of inputs.unwrapOr([])) {
      const tp = await ensureToolpath(this.cache, workers, i, this.quiet(), region2d, upstream)
      if (this.signal.aborted) return undefined
      if (tp.isErr()) add(`failed|${i.planOperationId}|${tp.unwrapErr().code}`)
    }
    // (the copy is as machined already, and no part of the project's evaluations)
    // (nor the kept programs: its trials would push the plan's own out)
    const { evaluations: _, programs: _programs, ...services } = this.ctx.services
    const ctx = { ...this.ctx, services, signal: this.signal }
    const checked = await checkOnLane(doc, this.id, this.cache, ctx, () => undefined)
    if (checked === 'aborted') return undefined
    const said = warningList.run(
      doc,
      { planId: this.id },
      {
        ...ctx,
        services: { ...services, toolpaths: this.cache },
      },
    )
    // a plan whose findings cannot be read is not better than one whose can
    if (said.isErr()) return out.set('unread', 1)
    const { warnings, dismissed } = said.unwrap()
    for (const w of [...warnings, ...dismissed].filter(counts)) {
      add(`${w.severity}|${findingCause(w as PlanWarning)}`)
    }
    return out
  }

  /**
   * What the export refuses in the operation's setup and those after it, which cut what it leaves:
   * the program as a whole (its travel, a slanted entry, the laser module) is judged only there.
   * undefined: aborted.
   */
  async refusals(doc: ProjectDoc): Promise<ReadonlySet<string> | undefined> {
    // (nor the kept programs: its trials would push the plan's own out)
    const { evaluations: _, programs: _programs, ...services } = this.ctx.services
    const { setups } = doc.plans[this.id]!
    const own = setups.findIndex((s) => s.operations.some((o) => o.id === this.op))
    const out = new Set<string>()
    for (const { id: setupId } of setups.slice(Math.max(0, own))) {
      const r = await exportPlan(
        doc,
        this.id,
        { ...services, toolpaths: this.cache },
        { setupId, signal: this.signal },
      )
      if (this.signal.aborted) return undefined
      if (r.isOk()) continue
      const { code, issues = [] } = r.unwrapErr()
      if (issues.length === 0) out.add(`${setupId}|${code}`)
      for (const i of issues) out.add(`${setupId}|${code}|${i.rule}|${String(i.path[0])}`)
    }
    return out
  }
}

export const operationOptimize = defineCommand({
  kind: 'job',
  name: 'plan.operation.optimize',
  summary:
    "Search quicker values for a pocket's clearing (strategy, entry, stepover, a slope's stepdown) by generating and checking toolpaths; changes nothing, returns the plan.operation.update to run.",
  title: () => 'Optimize',
  machine: false,
  // callable, named by the primer: `tools/list` is full (llm-api.md#schemas)
  listed: false,
  args: z.object({
    planId: PlanIdSchema,
    planOperationId: PlanRecordIdSchema,
    trials: z
      .number()
      .int()
      .min(1)
      .max(OPTIMIZE_TRIALS_MAX)
      .optional()
      .describe(`Toolpaths to try at most; default ${OPTIMIZE_TRIALS}`),
  }),
  result: ResultSchema,
  async run(stored, args, ctx) {
    const where = 'plan.operation.optimize'
    const { planId, planOperationId } = args
    if (!Object.hasOwn(stored.plans, planId))
      return fail('input.malformed', `plan ${planId} does not exist`, {
        issues: [
          { path: ['planId'], rule: 'unknownPlan', message: 'no such plan; plan_list lists them' },
        ],
        where,
      })
    const cache = cacheOf(ctx.services, where)
    if (cache.isErr()) return cache
    // an abort or an edit of the plan ends the search; the best so far counts after an abort only
    // (listening before the first wait: an edit during it counts too)
    const own = new AbortController()
    let edited = false
    if (ctx.signal.aborted) own.abort()
    else ctx.signal.addEventListener('abort', () => own.abort(), { once: true })
    ctx.onDocument((now) => {
      if (now.plans[planId] === stored.plans[planId]) return
      edited = true
      own.abort()
    })
    const machined = await awaitMachinedDoc(stored, planId, ctx.services, ctx.signal)
    if (machined.isErr()) return Err(machined.unwrapErr().withContext(where))
    const found = spaceOf(machined.unwrap(), planId, planOperationId)
    if (found.isErr()) return found
    const { space, pass } = found.unwrap()

    const trials = new Trials(
      machined.unwrap(),
      planId,
      planOperationId,
      pass.id,
      asideCache(cache.unwrap()),
      ctx,
      own.signal,
    )
    const total = args.trials ?? OPTIMIZE_TRIALS
    ctx.progress({ done: 0, total, label: 'Values in use' })
    const first = await trials.measure({})
    if (first.isErr()) return Err(first.unwrapErr().withContext(where, { planOperationId }))
    const now = first.unwrap()
    const before = await trials.findings(now.doc)
    const refusedNow = before === undefined ? undefined : await trials.refusals(now.doc)

    let used = 0
    let refused = 0
    const result = (state: Result['state'], seconds: number, choice: CutChoice): Result => {
      const gains = state !== 'edited' && seconds < now.seconds * (1 - LEAST_GAIN)
      return {
        planOperationId,
        before: now.seconds,
        seconds: gains ? seconds : now.seconds,
        trials: used,
        refused,
        state,
        apply: gains ? applyOf(planId, planOperationId, pass.id, choice) : null,
      }
    }
    if (before === undefined || refusedNow === undefined)
      return edited
        ? Ok(result('edited', now.seconds, {}))
        : fail('op.aborted', `${where} was aborted`, { where })
    // from here an abort ends it with the best so far (commands.md#ready-before-finished)
    ctx.ready(result('running', now.seconds, {}))
    const { best } = await searchCut(
      space,
      now,
      total,
      async (choice, so) => {
        ctx.progress({
          done: used,
          total,
          label: `Best so far ${Math.round(so.measure.seconds)} s of ${Math.round(now.seconds)} s`,
        })
        // a paused job parks here
        const cp = await tryAsync(() => ctx.checkpoint(), 'op.aborted', 'checkpoint')
        if (cp.isErr()) return undefined
        const m = await trials.measure(choice)
        if (own.signal.aborted) return undefined
        used++
        if (m.isErr()) return undefined
        const { doc, ...measure } = m.unwrap()
        if (measure.seconds >= so.measure.seconds) return measure
        const after = await trials.findings(doc)
        if (after === undefined) return undefined
        if ([...after].some(([k, n]) => n > (before.get(k) ?? 0))) {
          refused++
          return undefined
        }
        const denied = await trials.refusals(doc)
        if (denied === undefined) return undefined
        if ([...denied].some((k) => !refusedNow.has(k))) {
          refused++
          return undefined
        }
        return measure
      },
      () => own.signal.aborted,
    )
    return Ok(
      result(
        edited ? 'edited' : own.signal.aborted ? 'stopped' : 'done',
        best.measure.seconds,
        best.choice,
      ),
    )
  },
})

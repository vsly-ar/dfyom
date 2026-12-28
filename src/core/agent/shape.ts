/**
 * Result shaping for agents at the MCP and `dfyom batch` boundary: summaries of the large reads
 * (`plan.get`, `plan.operation.list`, `plan.toolpath.get`, `plan.warning.list`,
 * `design.operation.list`, `design.clones.preview`), DFM warnings as changes, tools by name,
 * compact quantities and numbers. One-shot CLI calls shape the reads that take `detail`
 * (`DETAIL_DEFAULT`) and keep every other result full, as the command layer and the GUI's IPC do.
 * Doc: docs/architecture/llm-api.md#result-size,
 * #amendment-hardening-df38-df39-df41-x2-agent-friction
 */
import type { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import { Warnings } from '../design/commands'
import { isLaserMark } from '../plan/aids'
import type { AidDTO } from '../plan/alignment.dto'
import type { PlanWarning } from '../plan/checks'
import { cutIds } from '../plan/cut'
import { scopedParams } from '../plan/finding-key'
import { planOperationLabel, withoutOperationName } from '../plan/labels'
import type { PassDTO, PlanDTO, PlanOperationDTO } from '../plan/plan.dto'
import { tileStep } from '../plan/tiling'
import { drawnOperations } from '../plan/passes/laser'
import { DECOR_TYPES } from '../plan/passes/model'
import {
  decorPlanOperationId,
  machinedOperation,
  machiningDTO,
  ownerPlanOperation,
} from '../plan/passes/roughing'
import type { TileDTO } from '../plan/tiling.dto'
import type { ClassStats } from '../toolpath/model'
import { addClassStats, NO_CLASS_STATS } from '../toolpath/stats'
import {
  runClassStats,
  runLinkSavings,
  runRaisedSeconds,
  runStickoutNeeded,
  type RunLinkRows,
  setupToolChanges,
  shownStickout,
  toolRuns,
} from '../plan/tool-runs'
import { decimalText } from '../quantity/reply'
import { QUANTITY_KINDS, UNITS, type QuantityKind } from '../quantity/units'
import type { CommandOutcome } from '../commands/dispatcher'
import type { UnitSystem } from '../project/document'
import type { SessionCallResult } from './session'

/** Reserved arg of the summarized reads: `"summary"` (default) or `"full"`. */
export const DETAIL_KEY = 'detail'
/** Reserved args of `plan.toolpath.get` with `detail: "full"`: a range of its moves. */
export const FROM_KEY = 'from'
export const COUNT_KEY = 'count'
export const DEFAULT_MOVE_COUNT = 500
export const MAX_MOVE_COUNT = 5000

/** Tools that take the reserved `detail` arg, with their default. */
export const DETAIL_DEFAULT: ReadonlyMap<string, 'summary' | 'full'> = new Map([
  ['plan.get', 'summary'],
  ['plan.operation.list', 'summary'],
  ['plan.toolpath.get', 'summary'],
  ['design.shape.get', 'full'],
  ['plan.warning.list', 'summary'],
  ['design.operation.list', 'summary'],
  ['design.clones.preview', 'summary'],
])
/** Tools whose result is summarized unless `detail: "full"`. */
export const SUMMARIZED = new Set(
  [...DETAIL_DEFAULT].filter(([, d]) => d === 'summary').map(([name]) => name),
)

export interface View {
  readonly detail: 'summary' | 'full'
  readonly from: number
  readonly count: number
}

const FULL_HINT = 'summary; pass detail: "full" for the whole record'
const TOOLPATH_HINT =
  'summary; detail: "full" returns the moves (from, count: a range, default 500), plan_export the gCode'

/** What the shaper reads from the session (the bound project's queries, result schemas). */
export interface ShaperSession {
  readonly boundKey: string | undefined
  /** A query of the bound project, without an action digest. */
  peek(name: string, args: object): AppResult<unknown>
  /** The registry result schema of a tool, if it is a command or query. */
  resultSchema(name: string): z.ZodType | undefined
  /** A library snapshot of the bound project (`ProjectDoc.snapshots`), to name tools. */
  snapshot?(id: string): unknown
  /** The bound project's unit system (default mm). */
  unitSystem?(): UnitSystem | undefined
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Removes the reserved `detail`/`from`/`count` of a summarized read before dispatch. */
export function splitDetail(
  name: string,
  rawArgs: unknown,
): AppResult<{ args: unknown; view: View }> {
  const dflt = DETAIL_DEFAULT.get(name)
  const view: View = { detail: dflt ?? 'full', from: 0, count: DEFAULT_MOVE_COUNT }
  if (dflt === undefined || !isObj(rawArgs)) return Ok({ args: rawArgs, view })
  const keys = name === 'plan.toolpath.get' ? [DETAIL_KEY, FROM_KEY, COUNT_KEY] : [DETAIL_KEY]
  const args: Obj = {}
  const reserved: Obj = {}
  for (const [k, v] of Object.entries(rawArgs)) (keys.includes(k) ? reserved : args)[k] = v
  const issue = (path: string, rule: string, message: string) =>
    fail('input.malformed', `${name}: ${message}`, {
      where: 'AgentSession',
      issues: [{ path: [path], rule, message }],
    })
  const detail = reserved[DETAIL_KEY] ?? dflt
  if (detail !== 'summary' && detail !== 'full')
    return issue(DETAIL_KEY, 'enum', 'detail must be "summary" or "full"')
  const int = (k: string, dflt: number, max: number): AppResult<number> => {
    const v = reserved[k] ?? dflt
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max)
      return issue(k, 'integer', `${k} must be an integer from 0 to ${max}`)
    return Ok(v)
  }
  const from = int(FROM_KEY, 0, Number.MAX_SAFE_INTEGER)
  if (from.isErr()) return Err(from.unwrapErr())
  const count = int(COUNT_KEY, DEFAULT_MOVE_COUNT, MAX_MOVE_COUNT)
  if (count.isErr()) return Err(count.unwrapErr())
  return Ok({ args, view: { detail, from: from.unwrap(), count: count.unwrap() } })
}

/**
 * One shaper per agent session (MCP session, batch run): it remembers the DFM warnings it last
 * sent per part, so an edit's result lists only what changed.
 */
export class ResultShaper {
  private key: string | undefined
  private seen = new Map<string, Map<string, string>>()
  /** Parts whose `dfm.notCutFree` note a script has had (DF1591). */
  private readonly noted = new Set<string>()
  /** Running `design.part.evaluate` jobs → their part, to shape the outcome's warnings. */
  private evaluations = new Map<string, string>()

  /**
   * `fullWarnings`: DFM warnings stay complete lists, never changes (code-mode scripts, where they
   * cost no tokens: llm-api.md#scripts), but for `notedOnce`.
   */
  constructor(
    private readonly session: ShaperSession,
    private readonly opts: { readonly fullWarnings?: boolean } = {},
  ) {}

  /** The bound project is in inches. */
  private get inch(): boolean {
    return this.session.unitSystem?.() === 'inch'
  }

  /** Each script has the notes given once again (`notedOnce`). */
  startScript(): void {
    this.noted.clear()
  }

  /** The call with its value shaped for an agent; errors pass unchanged. */
  shape(call: SessionCallResult, args: unknown, view: View): SessionCallResult {
    if (call.result.isErr()) return call
    if (this.session.boundKey !== this.key) {
      this.key = this.session.boundKey
      this.seen.clear()
      this.noted.clear()
      this.evaluations.clear()
    }
    const outcome = call.result.unwrap()
    let value = outcome.value
    const summary = view.detail === 'summary'
    if (call.name === 'plan.get')
      value = summary ? this.planSummary(value) : placementsSentBack(value, this.inch)
    if (summary && call.name === 'plan.operation.list') value = planOperationSummary(value)
    if (call.name === 'plan.toolpath.get')
      value = withoutRestPatch(summary ? toolpathSummary(value) : toolpathRange(value, view))
    if (summary && call.name === 'design.shape.get') value = shapeSummary(value)
    if (call.name === 'plan.warning.list') {
      value = withScopes(value)
      value = summary ? findingGroups(value) : withFindingNext(value)
    }
    if (summary && call.name === 'design.operation.list') value = operationSummary(value)
    if (call.name === 'plan.operation.update') value = this.updatedOperation(args) ?? value
    if (summary && call.name === 'design.clones.preview') value = previewSummary(value)
    const partId = isObj(args) && typeof args['partId'] === 'string' ? args['partId'] : undefined
    if (call.name === 'design.warning.list' && partId !== undefined && isObj(value))
      this.remember(partId, value['warnings'])
    else if (partId !== undefined && isObj(value) && this.carriesDfmWarnings(call.name))
      value = {
        ...value,
        warnings:
          this.opts.fullWarnings === true
            ? this.notedOnce(partId, value['warnings'])
            : this.delta(partId, value['warnings']),
      }
    if (call.name === 'design.part.evaluate' && partId !== undefined && isObj(value))
      if (typeof value['jobId'] === 'string') this.evaluations.set(value['jobId'], partId)
    if ((call.name === 'job.wait' || call.name === 'job.get') && this.opts.fullWarnings !== true)
      value = this.evaluationOutcome(value)
    value = this.namedTools(value)
    const applied = this.namedTools(outcome.applied) as Obj | undefined
    const shapedApplied =
      applied !== undefined && Array.isArray(applied['warnings'])
        ? {
            ...applied,
            warnings: (applied['warnings'] as unknown[]).map((w) =>
              isObj(w) && typeof w['partId'] === 'string'
                ? { partId: w['partId'], ...this.delta(w['partId'], w['warnings']) }
                : w,
            ),
          }
        : applied
    const units = this.session.unitSystem?.() ?? 'mm'
    const shaped: CommandOutcome = { value: compact(value, units), revision: outcome.revision }
    if (shapedApplied !== undefined)
      (shaped as { applied?: unknown }).applied = compact(shapedApplied, units)
    return { ...call, result: Ok(shaped) }
  }

  /**
   * `plan.operation.update` (hardening DF138 F7): the updated operation instead of `{}`: its
   * stickout and minimum stickout, its findings now (with `next`) and the plan's counts by
   * severity, so a stickout or feeds edit says whether it cleared what it was meant to.
   */
  private updatedOperation(args: unknown): Obj | undefined {
    if (!isObj(args) || typeof args['planId'] !== 'string') return undefined
    const { planId, planOperationId: id } = args
    if (typeof id !== 'string') return undefined
    const list = this.session.peek('plan.operation.list', { planId })
    const warnings = this.session.peek('plan.warning.list', { planId })
    if (list.isErr() || warnings.isErr()) return undefined
    const ops = isObj(list.unwrap()) ? (list.unwrap() as Obj)['operations'] : undefined
    const row = Array.isArray(ops)
      ? (ops as unknown[]).find((o): o is Obj => isObj(o) && o['id'] === id)
      : undefined
    const all = isObj(warnings.unwrap()) ? (warnings.unwrap() as Obj)['warnings'] : undefined
    const findings: Obj[] = []
    const counts: Record<string, number> = {}
    for (const f of Array.isArray(all) ? (all as unknown[]) : []) {
      if (!isObj(f)) continue
      const severity = String(f['severity'])
      counts[severity] = (counts[severity] ?? 0) + 1
      if (f['planOperationId'] !== id) continue
      const { planOperationId: _id, params: _params, ...rest } = f
      const next = findingNext(f)
      findings.push(next === undefined ? rest : { ...rest, next })
    }
    return {
      planOperationId: id,
      ...(row === undefined
        ? {}
        : {
            stickout: row['stickout'],
            stickoutSource: row['stickoutSource'],
            stickoutNeeded: row['stickoutNeeded'],
          }),
      findings,
      counts,
    }
  }

  /**
   * A finished `design.part.evaluate` job (`job.wait`, `job.get`): its outcome's warnings as
   * changes, like an edit's (llm-api.md, DF41 F8).
   */
  private evaluationOutcome(value: unknown): unknown {
    if (!isObj(value) || typeof value['jobId'] !== 'string') return value
    const partId = this.evaluations.get(value['jobId'])
    const outcome = value['outcome']
    if (partId === undefined || !isObj(outcome)) return value
    this.evaluations.delete(value['jobId'])
    const result = outcome['value']
    if (outcome['ok'] !== true || !isObj(result) || !Array.isArray(result['warnings'])) return value
    return {
      ...value,
      outcome: {
        ...outcome,
        value: { ...result, warnings: this.delta(partId, result['warnings']) },
      },
    }
  }

  /**
   * Specific tool references `{ kind: "specific", snapshotId }` with the snapshot's `name` and
   * `diameter`, at any depth (llm-api.md, DF41 F5).
   */
  private namedTools(v: unknown): unknown {
    const session = this.session
    if (session.snapshot === undefined) return v
    const walk = (x: unknown): unknown => {
      if (Array.isArray(x)) return x.map(walk)
      if (!isObj(x)) return x
      if (x['kind'] === 'specific' && typeof x['snapshotId'] === 'string') {
        const snap = session.snapshot?.(x['snapshotId'])
        const values = isObj(snap) ? snap['values'] : undefined
        if (!isObj(values)) return x
        return {
          ...x,
          ...(typeof values['name'] === 'string' ? { name: values['name'] } : {}),
          ...(values['diameter'] === undefined ? {} : { diameter: values['diameter'] }),
        }
      }
      const out: Obj = {}
      for (const [k, y] of Object.entries(x)) out[k] = walk(y)
      return out
    }
    return walk(v)
  }

  private carriesDfmWarnings(name: string): boolean {
    const schema = this.session.resultSchema(name) as { shape?: Obj } | undefined
    return schema?.shape?.['warnings'] === Warnings
  }

  /**
   * A script's complete warnings, but the note that nothing cuts the part free once per part
   * until it is cut free: true of every part until its outline is added (DF1591).
   */
  private notedOnce(partId: string, warnings: unknown): unknown {
    if (!Array.isArray(warnings)) return warnings
    const isNote = (w: unknown) => isObj(w) && w['code'] === 'dfm.notCutFree'
    if (!warnings.some(isNote)) this.noted.delete(partId)
    else if (this.noted.has(partId)) return warnings.filter((w) => !isNote(w))
    else this.noted.add(partId)
    return warnings
  }

  private remember(partId: string, warnings: unknown): void {
    if (Array.isArray(warnings)) this.seen.set(partId, keyed(warnings))
  }

  /**
   * The part's warnings as changes against the ones this session last received for it (all
   * `added` the first time): `count` after the change, `added`/`changed` in full, `removed` by
   * code, operation and parameter. Empty lists are left out.
   */
  private delta(partId: string, warnings: unknown): Obj {
    if (!Array.isArray(warnings)) return { count: 0 }
    const before = this.seen.get(partId) ?? new Map<string, string>()
    const after = keyed(warnings)
    this.seen.set(partId, after)
    const added: unknown[] = []
    const changed: unknown[] = []
    for (const [k, json] of after) {
      const old = before.get(k)
      if (old === undefined) added.push(JSON.parse(json))
      else if (old !== json) changed.push(JSON.parse(json))
    }
    const removed = [...before.entries()]
      .filter(([k]) => !after.has(k))
      .map(([, json]) => {
        const w = JSON.parse(json) as Obj
        return {
          code: w['code'],
          operation: w['operation'],
          ...(w['parameter'] === undefined ? {} : { parameter: w['parameter'] }),
        }
      })
    return {
      count: warnings.length,
      ...(added.length > 0 ? { added } : {}),
      ...(changed.length > 0 ? { changed } : {}),
      ...(removed.length > 0 ? { removed } : {}),
    }
  }

  /**
   * `plan.get` summary: setups and operations with tool, feeds, times and finding counts; per
   * setup its tool runs and tool changes (DF66).
   */
  private planSummary(value: unknown): unknown {
    const plan = isObj(value) ? value['plan'] : undefined
    if (!isObj(plan)) return value
    const planId = plan['id'] as string
    const peek = (name: string, args: object): Obj | undefined => {
      const r = this.session.peek(name, args)
      return r.isOk() && isObj(r.unwrap()) ? (r.unwrap() as Obj) : undefined
    }
    const ops = new Map<string, Obj>()
    for (const o of (peek('plan.operation.list', { planId })?.['operations'] as Obj[]) ?? [])
      ops.set(o['id'] as string, o)
    const warningList = peek('plan.warning.list', { planId })
    const findings = (warningList?.['warnings'] as Obj[]) ?? []
    // DF69: the Z reference per tool run, by its first operation
    const zRefOf = new Map<string, Obj | null>()
    // DF195: every surface the run may touch off on, by id (a region facing's floor included)
    const zRefCandidatesOf = new Map<string, string[]>()
    for (const r of (warningList?.['zRefs'] as Obj[] | undefined) ?? []) {
      zRefOf.set(r['planOperationId'] as string, (r['zRef'] as Obj | null) ?? null)
      zRefCandidatesOf.set(
        r['planOperationId'] as string,
        ((r['candidates'] as Obj[] | undefined) ?? []).map((c) => c['surface'] as string),
      )
    }
    // DF64: the links summary per setup (null until its toolpaths are current)
    const linksOf = new Map<string, Obj | null>()
    // DF64 L3: the lowered links' moves are for the scenes; their savings time the tool runs,
    // as the travel pass's raised runs add to them (DF225 U2)
    const rowsOf = new Map<string, RunLinkRows>()
    for (const r of (warningList?.['links'] as Obj[] | undefined) ?? []) {
      const l = isObj(r['links']) ? r['links'] : null
      linksOf.set(r['setupId'] as string, l === null ? null : withoutLowered(l))
      if (l !== null && Array.isArray(l['lowered']))
        rowsOf.set(r['setupId'] as string, {
          lowered: l['lowered'] as RunLinkRows['lowered'],
          raisedRuns: Array.isArray(l['raisedRuns'])
            ? (l['raisedRuns'] as RunLinkRows['raisedRuns'])
            : [],
        })
    }
    // DF225 U2: time (s, 0.1) and length (project units) per role class
    const classesOut = (c: ClassStats | null) =>
      c === null
        ? null
        : Object.fromEntries(
            (['cutting', 'entry', 'nonCutting'] as const).map((k) => [
              k,
              { seconds: Math.round(c[k].seconds * 10) / 10, length: length(c[k].length) },
            ]),
          )
    // DF78: the work zero and alignment points of each setup that has either
    const alignmentOf = new Map<string, Obj>()
    for (const a of (warningList?.['alignment'] as Obj[] | undefined) ?? [])
      alignmentOf.set(a['setupId'] as string, a)
    const countBy = (list: Obj[]) => {
      const c: Record<string, number> = {}
      for (const f of list) c[f['severity'] as string] = (c[f['severity'] as string] ?? 0) + 1
      return c
    }
    const snapshots = (plan['snapshots'] as Obj[]) ?? []
    const nameOf = (id: unknown) => {
      const s = snapshots.find((x) => x['id'] === id)
      const values = s === undefined ? undefined : s['values']
      return isObj(values) && typeof values['name'] === 'string' ? values['name'] : null
    }
    const design = plan['design'] as Obj
    const taken = isObj(design['taken']) ? design['taken'] : {}
    let planSeconds: number | null = 0
    const { inch } = this
    // DF69: a length (mm) in the project's units
    const length = (v: number) =>
      inch ? Math.round((v / 25.4) * 1e4) / 1e4 : Math.round(v * 1e3) / 1e3
    // DF135: operations whose design operations are already cut are not in the program
    // DF979: the plan as machined, so a pass with its own tool is in the tool runs as in the program
    const view =
      isObj(design['part']) &&
      ((plan['setups'] as Obj[]) ?? []).every((s) => Array.isArray(s['passes']))
        ? (machiningDTO(plan as unknown as PlanDTO) as unknown as Obj)
        : plan
    const cut: ReadonlySet<string> = isObj(design['part'])
      ? cutIds(view as unknown as PlanDTO)
      : new Set()
    const rawSetups = ((view['setups'] as Obj[]) ?? []).map((s) => ({
      operations: ((s['operations'] as Obj[]) ?? []).map((o) => ({
        id: o['id'] as string,
        tool: typeof o['tool'] === 'string' ? o['tool'] : undefined,
        // a laser mark is no tool run (tool-runs.ts)
        ...(isObj(o['aid']) ? { source: 'aid' as const, aid: o['aid'] as unknown as AidDTO } : {}),
      })),
      // PW7: the pass order is the machining order (the tool changes count its sections)
      ...(Array.isArray(s['passes']) ? { passes: s['passes'] as unknown as PassDTO[] } : {}),
    }))
    // LZ6: what the laser draws instead of cutting it is in no tool run either
    const drawn = drawnOperations((plan['setups'] as { passes?: PassDTO[] }[] | undefined) ?? [])
    const isCut = (o: { id: string }) => cut.has(o.id) || drawn.has(o.id)
    // DF90: the programmed clearance per setup (plan.get), when it differs from the setting
    const effective = Array.isArray(isObj(value) ? value['effectiveClearance'] : undefined)
      ? ((value as Obj)['effectiveClearance'] as Obj[])
      : []
    const effectiveOf = (setupId: unknown) => {
      const e = effective.find((x) => x['setupId'] === setupId)
      if (e === undefined || e['reason'] !== 'workholding') return {}
      return {
        effectiveClearance: {
          value: length(e['clearanceHeight'] as number),
          reason: `${String(e['item'])} + ${String(length(e['margin'] as number))}`,
        },
      }
    }
    // DF198: a placed setup's placement and reach, in the project's units (stock-placement.md)
    const reachList = Array.isArray(isObj(value) ? value['reach'] : undefined)
      ? ((value as Obj)['reach'] as Obj[])
      : []
    const placementOf = (s: Obj) => {
      const p = s['placement']
      if (!isObj(p)) return {}
      const r = reachList.find((x) => x['setupId'] === s['id'])
      const axes = (o: Obj, f: (v: unknown) => unknown) =>
        Object.fromEntries(
          (['x', 'y'] as const).flatMap((a) => (o[a] === undefined ? [] : [[a, f(o[a])]])),
        )
      const pair = (v: unknown) => (v as number[]).map((n) => length(n))
      return {
        placement: placementReply(p, inch),
        ...(r === undefined ? {} : { reach: axes(r, pair) }),
        // BH3: the bed holes the placement matches (bed-hole-pattern.md#agent-api)
        ...(typeof r?.['bedMatch'] === 'string' ? { bedMatch: r['bedMatch'] } : {}),
      }
    }
    // SM-11: the optimisation metrics (mm, mm³), per operation by id (stock-model.md)
    const metrics = isObj(value) && isObj(value['metrics']) ? value['metrics'] : undefined
    const metricsOf = new Map<string, Obj>()
    for (const o of (metrics?.['operations'] as Obj[] | undefined) ?? []) {
      const { planOperationId, ...rest } = o
      metricsOf.set(planOperationId as string, rest)
    }
    const setups = ((plan['setups'] as Obj[]) ?? []).map((s, si) => {
      let setupSeconds: number | null = 0
      // DF225 U2: each current toolpath's class totals, by operation
      const classesOfOp = new Map<string, ClassStats>()
      // DF59: the per-side maximum of the current toolpaths' reach past the stock (mm)
      const madeBy = new Map<string, string>()
      let reach: Record<Side, number> | null = { xMin: 0, xMax: 0, yMin: 0, yMax: 0 }
      // AI3: what an operation's passes with a tool of their own take, by pass (null: not known)
      const passSeconds = new Map<string, Record<string, number | null>>()
      const addPass = (op: string, pass: string, t: number | null) =>
        passSeconds.set(op, { ...passSeconds.get(op), [pass]: t })
      const rows = ((s['operations'] as Obj[]) ?? []).map((o) => {
        const id = o['id'] as string
        // DF1359: a surface finish is made by its one pass's operation (`<op>_perlee`)
        const made = machinedOperation(
          { passes: (s['passes'] as PassDTO[] | undefined) ?? [] },
          o as unknown as PlanOperationDTO,
        )
        if (made.id !== id) madeBy.set(id, made.id)
        const listed = ops.get(made.id)
        const tp = peek('plan.toolpath.get', { planId, planOperationId: made.id })
        const path = tp?.['toolpath'] as {
          stats?: { estimatedSeconds?: number; byClass?: ClassStats }
        } | null
        const seconds = path?.stats?.estimatedSeconds ?? null
        if (tp?.['stale'] !== true && path?.stats?.byClass !== undefined)
          classesOfOp.set(made.id, path.stats.byClass)
        if (cut.has(id)) {
          // not in the program, nor in its time
        } else if (seconds === null || tp?.['stale'] === true) setupSeconds = null
        else if (setupSeconds !== null) setupSeconds += seconds
        // LZ6: a fill on the floor the cut leaves is an operation of the laser's own
        if (typeof listed?.['laserFill'] === 'string' && setupSeconds !== null) {
          const fill = peek('plan.toolpath.get', {
            planId,
            planOperationId: listed['laserFill'],
          })?.['toolpath'] as { stats?: { estimatedSeconds?: number } } | null | undefined
          const more = fill?.stats?.estimatedSeconds
          setupSeconds = more === undefined ? null : setupSeconds + more
          addPass(id, 'laserFill', more ?? null)
        }
        const reachOf = isObj(tp?.['overreach']) ? (tp['overreach'] as Record<Side, number>) : null
        if (reachOf === null || tp?.['stale'] === true) reach = null
        else if (reach !== null)
          for (const k of SIDES) reach[k] = Math.max(reach[k], reachOf[k] ?? 0)
        const feeds = isObj(listed?.['feeds'])
          ? Object.fromEntries(
              Object.entries(listed['feeds'] as Obj).map(([k, f]) => [
                k,
                isObj(f) ? f['value'] : null,
              ]),
            )
          : null
        // DF139: recommended preset values lowered to the plan machine, { field: { from, reason } }
        const adapted = isObj(listed?.['feeds'])
          ? Object.fromEntries(
              Object.entries(listed['feeds'] as Obj).flatMap(([k, f]) =>
                isObj(f) && isObj(f['adapted']) ? [[k, f['adapted']]] : [],
              ),
            )
          : {}
        const own = findings.filter((f) => f['planOperationId'] === id)
        return {
          id,
          kind: listed?.['kind'] ?? null,
          designOperationIds: o['designOperationIds'],
          // DF146: a group's label names its source and count ("Bolt hole 1 · drill × 4")
          ...(isObj(design['part']) &&
          Array.isArray(o['designOperationIds']) &&
          o['designOperationIds'].length > 1
            ? {
                label: planOperationLabel(
                  design['part'] as unknown as PlanDTO['design']['part'],
                  o['designOperationIds'] as string[],
                ),
              }
            : {}),
          // an alignment aid (alignment.md S13): its kind, name and setup-frame position
          ...(isObj(o['aid']) ? { aid: o['aid'] } : {}),
          // a tile copy: the tile 1 operation it follows (tiling.md#agent-api)
          ...(typeof o['tileOf'] === 'string' ? { tileOf: o['tileOf'] } : {}),
          ...(cut.has(id) ? { alreadyCut: true } : {}),
          tool: nameOf(made.tool),
          // PW4: the passes that cut it (the setup's `passes`)
          ...(Array.isArray(listed?.['passes']) ? { passes: listed['passes'] } : {}),
          feeds,
          ...(Object.keys(adapted).length > 0 ? { adapted } : {}),
          seconds,
          ...(metricsOf.has(id) ? { metrics: metricsOf.get(id) } : {}),
          // PW8: its roughing pass's operation (`<op>_rough`)
          ...(metricsOf.has(`${id}_rough`) ? { roughMetrics: metricsOf.get(`${id}_rough`) } : {}),
          // onion skin: its skin pass's operation (`<op>_skin`)
          ...(metricsOf.has(`${id}_skin`) ? { skinMetrics: metricsOf.get(`${id}_skin`) } : {}),
          // PW14: its decorative passes' operations (`<op>_<type>`), by pass type
          ...decorMetricsOf(id, metricsOf),
          toolpath:
            path === null || path === undefined
              ? 'none'
              : tp?.['stale'] === true
                ? 'stale'
                : 'current',
          ...(own.length > 0 ? { findings: countBy(own) } : {}),
        }
      })
      // DF979: the passes with a tool of their own, machined as operations of theirs
      const secondsOf = new Map(rows.map((o) => [madeBy.get(o.id) ?? o.id, o.seconds]))
      const machined = rawSetups[si]?.operations ?? []
      for (const o of machined) {
        if (secondsOf.has(o.id) || isCut(o) || isLaserMark(o)) continue
        const tp = peek('plan.toolpath.get', { planId, planOperationId: o.id })
        const stats = (
          tp?.['toolpath'] as
            { stats?: { estimatedSeconds?: number; byClass?: ClassStats } } | null | undefined
        )?.stats
        const current = tp?.['stale'] !== true
        const seconds = stats?.estimatedSeconds ?? null
        secondsOf.set(o.id, seconds)
        const owner = ownerPlanOperation(o.id)
        if (owner !== undefined)
          addPass(owner, o.id.slice(owner.length + 1), current ? seconds : null)
        if (current && stats?.byClass !== undefined) classesOfOp.set(o.id, stats.byClass)
        if (seconds === null || !current) setupSeconds = null
        else if (setupSeconds !== null) setupSeconds += seconds
        const reachOf = isObj(tp?.['overreach']) ? (tp['overreach'] as Record<Side, number>) : null
        if (reachOf === null || !current) reach = null
        else if (reach !== null)
          for (const k of SIDES) reach[k] = Math.max(reach[k], reachOf[k] ?? 0)
      }
      // AI3: an operation's time is all of its passes'
      const operations = rows.map((o) => {
        const own = passSeconds.get(o.id)
        if (own === undefined) return o
        const all = [o.seconds, ...Object.values(own)]
        return {
          ...o,
          seconds: all.reduce((a, b) => (a === null || b === null ? null : a + b), 0),
          passSeconds: own,
        }
      })
      // DF64: the setup's time is the linked program's (the toolpaths' own stats are at clearance)
      const saved = linksOf.get(s['id'] as string)?.['savedSeconds']
      if (setupSeconds !== null && typeof saved === 'number')
        setupSeconds = Math.max(0, setupSeconds - saved)
      // DF225 U2: plus what the travel pass's raised runs add (safe-links.md#travel-pass-df225-t2)
      const raisedSeconds = linksOf.get(s['id'] as string)?.['raisedSeconds']
      if (setupSeconds !== null && typeof raisedSeconds === 'number') setupSeconds += raisedSeconds
      if (setupSeconds === null) planSeconds = null
      else if (planSeconds !== null) planSeconds += setupSeconds
      // DF66: the tool runs and the tool changes the operator makes (setup start included)
      const linkRows = rowsOf.get(s['id'] as string)
      const lowered = linkRows?.lowered ?? []
      let setupClasses: ClassStats | null = NO_CLASS_STATS
      const toolRunList = toolRuns(machined, isCut).map((r) => {
        let seconds: number | null = 0
        for (const o of r.operations) {
          const t = secondsOf.get(o.id) ?? null
          seconds = t === null || seconds === null ? null : seconds + t
        }
        // DF64: as the setup's time, minus what its links save (safe-links.md#where-it-runs),
        // plus what its raised runs add (DF225 U2)
        const ids = r.operations.map((o) => o.id)
        if (seconds !== null)
          seconds =
            Math.max(0, seconds - runLinkSavings(lowered, ids)) +
            runRaisedSeconds(linkRows?.raisedRuns ?? [], ids)
        // DF225 U2: the same per role class (null while a toolpath is missing or outdated)
        const own = r.operations.map((o) => classesOfOp.get(o.id))
        const classes = own.every((c) => c !== undefined) ? runClassStats(own, linkRows, ids) : null
        setupClasses =
          classes === null || setupClasses === null ? null : addClassStats(setupClasses, classes)
        const z = zRefOf.get(r.operations[0]!.id)
        const at = z?.['at'] as [number, number] | undefined
        // DF130: the run's minimum stickout (plan-v0.1.md#minimum-stickout-hardening-df130)
        const neededOf = (id: string) =>
          ops.get(id)?.['stickoutNeeded'] as number | null | undefined
        const needed = runStickoutNeeded(r.operations.map((o) => neededOf(o.id)))
        // DF945: the tool's one stickout in the plan and what decides it, the same on all its rows
        const row = ops.get(r.operations[0]!.id)
        const stickout = row?.['stickout']
        const reason = stickoutReasonOf(row?.['stickoutReason'], length)
        return {
          tool: nameOf(r.tool),
          operations: r.operations.map((o) => o.id),
          seconds,
          byClass: classesOut(classes),
          stickout: typeof stickout === 'number' ? length(stickout) : null,
          stickoutSource: row?.['stickoutSource'] ?? null,
          stickoutNeeded: needed === undefined ? null : shownStickout(needed, inch),
          ...(reason === undefined ? {} : { stickoutReason: reason }),
          ...(z === undefined
            ? {}
            : {
                zRef:
                  z === null
                    ? null
                    : {
                        surface: z['surface'],
                        label: z['label'],
                        level: length(z['level'] as number),
                        at: at === undefined ? null : [length(at[0]), length(at[1])],
                        chosen: z['chosen'],
                        // DF670: a surface the user confirmed against the rules
                        ...(z['manual'] === true ? { manual: true } : {}),
                        candidates: zRefCandidatesOf.get(r.operations[0]!.id) ?? [],
                      },
              }),
        }
      })
      const al = alignmentOf.get(s['id'] as string)
      const xy = (v: unknown) =>
        Array.isArray(v) ? [length(v[0] as number), length(v[1] as number)] : null
      // PW4: the setup's passes in machining order, each with its targets (plan_operation_list
      // has their resolved values per operation)
      const passes = ((s['passes'] as Obj[] | undefined) ?? []).map((p) => ({
        id: p['id'],
        type: p['type'],
        targets: ((p['targets'] as Obj[] | undefined) ?? []).map((t) => t['op']),
        ...(p['enabled'] === false ? { enabled: false } : {}),
      }))
      return {
        id: s['id'],
        name: s['name'],
        direction: s['direction'] ?? '+z',
        rotation: s['rotation'] ?? 0,
        passes,
        // DF184: a tile of a tiled setup (tiling.md#agent-api), lengths in the project's units
        ...(isObj(s['tile']) ? { tile: tileRow(s['tile'] as unknown as TileDTO, length) } : {}),
        ...(al === undefined
          ? {}
          : {
              zero: xy(al['zero']),
              ...(al['zeroPoint'] === undefined ? {} : { zeroPoint: al['zeroPoint'] }),
              alignment: ((al['points'] as Obj[]) ?? []).map((p) => ({
                id: p['id'],
                name: p['name'],
                wcs: xy(p['wcs']),
              })),
            }),
        ...placementOf(s),
        clearanceHeight: s['clearanceHeight'],
        // DF90: the height the program uses when the workholding raised it
        ...effectiveOf(s['id']),
        retractHeight: s['retractHeight'],
        retraction: s['retraction'] ?? 'minimum',
        clampHeight: s['clampHeight'] ?? null,
        // DF832: the laser module is off while this setup is milled
        ...(s['moduleOff'] === true ? { moduleOff: true } : {}),
        links: linksOf.get(s['id'] as string) ?? null,
        overreach: reach === null ? null : overreachIn(reach, inch),
        operations,
        seconds: setupSeconds,
        byClass: classesOut(setupSeconds === null ? null : setupClasses),
        toolChanges: setupToolChanges(rawSetups, si, isCut),
        toolRuns: toolRunList,
      }
    })
    return {
      plan: {
        id: planId,
        name: plan['name'],
        status: plan['status'],
        ...(plan['notes'] === undefined ? {} : { notes: plan['notes'] }),
        design: {
          partId: design['partId'],
          takenAt: design['takenAt'],
          hash: design['hash'],
          operations: Array.isArray(taken['operations']) ? taken['operations'].length : 0,
          planEdits: JSON.stringify(design['taken']) !== JSON.stringify(design['part']),
        },
        machine: nameOf(plan['machine']),
        stock: nameOf(taken['stock']),
        setups,
        seconds: planSeconds,
        ...(metrics === undefined
          ? {}
          : {
              metrics: {
                truth: metrics['truth'],
                outdated: metrics['outdated'],
                ...(metrics['cell'] === undefined ? {} : { cell: metrics['cell'] }),
                ...(isObj(metrics['plan']) ? metrics['plan'] : {}),
              },
            }),
        findings: countBy(findings),
      },
      detail: FULL_HINT,
    }
  }
}

/**
 * `plan.operation.list` summary (AI14, G7): what is cut by which passes with which tool, preset,
 * feeds and strategy. Left to `detail: "full"`: where each value comes from, locks, recommended
 * values, the other feeds levels and why. Type: `PlanOperationListSummarySchema`.
 */
function planOperationSummary(value: unknown): unknown {
  const list = isObj(value) ? value['operations'] : undefined
  if (!Array.isArray(list)) return value
  const operations = list.map((o: unknown) => {
    if (!isObj(o)) return o
    const feeds = isObj(o['feeds']) ? (o['feeds'] as Record<string, unknown>) : {}
    const fields = Object.entries(feeds).map(([k, f]) => [k, isObj(f) ? f : undefined] as const)
    const entered = fields.flatMap(([k, f]) => (f?.['source'] === 'override' ? [k] : []))
    return {
      id: o['id'],
      kind: o['kind'],
      designOperationIds: o['designOperationIds'],
      passes: o['passes'],
      tool: isObj(o['tool']) ? o['tool']['name'] : null,
      presetName: o['presetName'],
      auto: o['auto'],
      stickout: o['stickout'],
      stickoutSource: o['stickoutSource'],
      feeds: Object.fromEntries(fields.map(([k, f]) => [k, f?.['value'] ?? null])),
      ...(entered.length > 0 ? { entered } : {}),
      strategy: o['strategy'],
      ...(typeof o['throughDepth'] === 'number' ? { throughDepth: o['throughDepth'] } : {}),
      ...(typeof o['rework'] === 'number' ? { rework: o['rework'] } : {}),
      ...(o['laserFill'] === undefined ? {} : { laserFill: o['laserFill'] }),
    }
  })
  return { operations, detail: FULL_HINT }
}

type Side = 'xMin' | 'xMax' | 'yMin' | 'yMax'
const SIDES: readonly Side[] = ['xMin', 'xMax', 'yMin', 'yMax']

/**
 * A tile's row in the `plan.get` summary (DF184, tiling.md#agent-api): `index` from 0 (tile 1),
 * `step` the push between tiles, `window` the tile's span on the axis (setup frame).
 */
function tileRow(t: TileDTO, length: (v: number) => number) {
  const a = t.start + t.index * tileStep(t)
  return {
    index: t.index,
    count: t.count,
    axis: t.axis,
    step: length(tileStep(t)),
    window: [length(a), length(a + t.window)],
    overlap: length(t.overlap),
  }
}

/**
 * A setup's reach past the stock (mm) in the project's units, rounded up to 0.1 mm or 0.01 in
 * (DF59, llm-api.md#result-size).
 */
/**
 * A tool run's `stickoutReason` (DF945, docs/modes/tool-holder.md#agent-api) from the one of
 * `plan.operation.list`: kind, the operation with the tool's largest need, and the item and part
 * with the point (display units) when a clamp decides. Omitted when the deepest cut decides and
 * nothing is checked (no holder or no items): nothing to explain.
 */
function stickoutReasonOf(r: unknown, length: (v: number) => number): Obj | undefined {
  if (!isObj(r)) return undefined
  if (r['kind'] === 'cut' && r['clamps'] !== 'checked') return undefined
  const num = (k: string) => (typeof r[k] === 'number' ? length(r[k] as number) : undefined)
  const x = num('x')
  const y = num('y')
  return {
    kind: r['kind'],
    operationId: r['planOperationId'],
    ...(r['itemId'] === undefined ? {} : { itemId: r['itemId'], item: r['itemName'] }),
    ...(r['part'] === undefined ? {} : { part: r['part'] }),
    ...(x === undefined || y === undefined ? {} : { at: [x, y] }),
  }
}

function overreachIn(mm: Record<Side, number>, inch: boolean): Record<Side, number> {
  const [per, step] = inch ? [1 / 25.4, 100] : [1, 10]
  const up = (v: number) => Math.ceil(v * per * step - 1e-9) / step || 0
  return { xMin: up(mm.xMin), xMax: up(mm.xMax), yMin: up(mm.yMin), yMax: up(mm.yMax) }
}

/** Identity of a DFM warning: code, operation, parameter, and its index among equal ones. */
function keyed(warnings: readonly unknown[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const w of warnings) {
    if (!isObj(w)) continue
    const base = `${String(w['code'])}|${String(w['operation'])}|${String(w['parameter'] ?? '')}`
    let k = base
    for (let i = 1; out.has(k); i++) k = `${base}|${i}`
    const { pendingApply: _p, ...rest } = w
    out.set(k, JSON.stringify(rest))
  }
  return out
}

interface MoveLike {
  kind: string
  to?: readonly number[]
  at?: readonly number[]
  top?: number
  bottom?: number
}

/** Bounds of the move end points (drills: top and bottom), `null` without moves. */
function bounds(passes: readonly { moves: readonly MoveLike[] }[]) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  const add = (x: number, y: number, z: number) => {
    const p = [x, y, z]
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, p[i]!)
      max[i] = Math.max(max[i]!, p[i]!)
    }
  }
  for (const pass of passes)
    for (const m of pass.moves) {
      if (m.to !== undefined) add(m.to[0]!, m.to[1]!, m.to[2]!)
      else if (m.at !== undefined) {
        add(m.at[0]!, m.at[1]!, m.top ?? 0)
        add(m.at[0]!, m.at[1]!, m.bottom ?? 0)
      }
    }
  return min[0] === Infinity ? null : { min, max }
}

/**
 * `plan.toolpath.get`'s rest region without its viewport outline (DF122,
 * docs/modes/roughing.md#plan-viewport-rest-shading): the level and area stay.
 */
function withoutRestPatch(value: unknown): unknown {
  if (!isObj(value) || !isObj(value['rest'])) return value
  const { patch: _, ...rest } = value['rest']
  return { ...value, rest }
}

/** `plan.toolpath.get` summary: moves per pass, bounds, lengths and time. */
function toolpathSummary(value: unknown): unknown {
  if (!isObj(value) || !isObj(value['toolpath'])) return value
  const tp = value['toolpath']
  const passes = tp['passes'] as { kind: string; moves: MoveLike[] }[]
  return {
    ...value,
    toolpath: {
      planOperationId: tp['planOperationId'],
      tool: tp['tool'],
      spindleSpeed: tp['spindleSpeed'],
      stats: tp['stats'],
      moves: passes.reduce((n, p) => n + p.moves.length, 0),
      passes: passes.map((p) => ({ kind: p.kind, moves: p.moves.length })),
      bounds: bounds(passes),
    },
    detail: TOOLPATH_HINT,
  }
}

/**
 * `design.shape.get` with `detail: "summary"`: the items' kinds and scalar fields (lists as
 * their lengths), the resolved shape's numbers without its loops.
 */
function shapeSummary(value: unknown): unknown {
  if (!isObj(value) || !isObj(value['shape'])) return value
  const shape = value['shape']
  const items = Array.isArray(shape['items'])
    ? shape['items'].map((item) =>
        isObj(item)
          ? Object.fromEntries(
              Object.entries(item).map(([k, x]) => [k, Array.isArray(x) ? x.length : x]),
            )
          : item,
      )
    : shape['items']
  const r = value['resolved']
  const resolved = isObj(r)
    ? (() => {
        const { pieces, path: _path, ...rest } = r
        return {
          ...rest,
          ...(Array.isArray(pieces)
            ? {
                pieces: pieces.length,
                holes: pieces.reduce(
                  (n: number, p) =>
                    n + (isObj(p) && Array.isArray(p['holes']) ? p['holes'].length : 0),
                  0,
                ),
              }
            : {}),
        }
      })()
    : r
  return {
    ...value,
    shape: { ...shape, items },
    ...(resolved === undefined ? {} : { resolved }),
    detail: 'summary; detail: "full" (the default) returns the items and resolved loops',
  }
}

/** `plan.toolpath.get` with `detail: "full"`: the moves `from`…`from + count` across passes. */
function toolpathRange(value: unknown, view: View): unknown {
  if (!isObj(value) || !isObj(value['toolpath'])) return value
  const tp = value['toolpath']
  const passes = tp['passes'] as { kind: string; moves: MoveLike[] }[]
  const total = passes.reduce((n, p) => n + p.moves.length, 0)
  const end = Math.min(total, view.from + view.count)
  const out: { kind: string; first: number; moves: MoveLike[] }[] = []
  let first = 0
  for (const p of passes) {
    const lo = Math.max(view.from, first)
    const hi = Math.min(end, first + p.moves.length)
    if (lo < hi) out.push({ kind: p.kind, first: lo, moves: p.moves.slice(lo - first, hi - first) })
    first += p.moves.length
  }
  return {
    ...value,
    toolpath: { ...tp, passes: out },
    moves: {
      from: view.from,
      count: Math.max(0, end - view.from),
      total,
      next: end < total ? end : null,
    },
  }
}

// ── plan findings, design operations, Clones previews (DF38, DF39, F11) ──────────────────

/** At most this many groups, and this many plan operation ids per group, in a findings summary. */
export const MAX_FINDING_GROUPS = 40
export const MAX_GROUP_OPERATIONS = 20

/** The next step of an unresolved feed (DF39): the library preset first, it fixes every operation. */
export const FEEDS_NEXT =
  "add a feeds preset for the stock's material class to the library tool (library_tool_update; draft plans follow the library) or enter the values per plan operation (plan_operation_update)"

function findingNext(f: Obj): string | undefined {
  return (f['code'] === 'plan.check' && f['rule'] === 'unresolved') || f['code'] === 'feeds.noData'
    ? FEEDS_NEXT
    : undefined
}

/**
 * `plan.warning.list` with `detail: "full"`: every finding, with `next` where there is one; the
 * Z references without their viewport outline (DF69, docs/modes/z-reference.md#implementation-notes-df69),
 * without the inspector's alignment sources (DF78).
 */
/**
 * A setup's links summary without the lowered links' moves (DF64 L3: for the scenes) and the
 * raised runs (DF225 U2: for the class totals).
 */
function withoutLowered(links: Obj): Obj {
  const { lowered: _lowered, raisedRuns: _raised, ...rest } = links
  return rest
}

/**
 * SF3: each finding with the `params.scope` of its dismissal key, also where the key has the
 * finding's values: an agent builds the key from what it reads (ui.md#warnings-and-dfm).
 */
function withScopes(value: unknown): unknown {
  if (!isObj(value)) return value
  const scoped = (list: unknown) =>
    Array.isArray(list)
      ? list.map((f: unknown) =>
          isObj(f) && isObj(f['params'])
            ? { ...f, params: scopedParams(f as unknown as PlanWarning) }
            : f,
        )
      : list
  return {
    ...value,
    ...(value['warnings'] === undefined ? {} : { warnings: scoped(value['warnings']) }),
    ...(value['dismissed'] === undefined ? {} : { dismissed: scoped(value['dismissed']) }),
  }
}

function withFindingNext(value: unknown): unknown {
  if (!isObj(value) || !Array.isArray(value['warnings'])) return value
  const { alignmentSources: _sources, ...rest } = value
  return {
    ...rest,
    ...(Array.isArray(value['links'])
      ? {
          links: value['links'].map((r: unknown) =>
            isObj(r) && isObj(r['links']) ? { ...r, links: withoutLowered(r['links']) } : r,
          ),
        }
      : {}),
    ...(Array.isArray(value['zRefs'])
      ? {
          zRefs: value['zRefs'].map((r: unknown) => {
            if (!isObj(r)) return r
            const { outline: _, ...rest } = r
            // DF670: the pickable surfaces without their viewport patch
            return Array.isArray(rest['pickable'])
              ? {
                  ...rest,
                  pickable: rest['pickable'].map((p: unknown) => {
                    if (!isObj(p)) return p
                    const { patch: _patch, ...kept } = p
                    return kept
                  }),
                }
              : rest
          }),
        }
      : {}),
    warnings: value['warnings'].map((f: unknown) => {
      if (!isObj(f)) return f
      const next = findingNext(f)
      return next === undefined ? f : { ...f, next }
    }),
  }
}

/** JSON with sorted keys: equal values give equal strings whatever their key order. */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    isObj(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  )
}

/**
 * `plan.warning.list` summary: findings grouped by everything but their plan operation, with a
 * count, the first ids and `next`; counts by severity of all findings (llm-api.md, DF38).
 */
function findingGroups(value: unknown): unknown {
  if (!isObj(value) || !Array.isArray(value['warnings'])) return value
  const groups = new Map<string, { finding: Obj; bare: Obj; count: number; ids: string[] }>()
  const counts: Record<string, number> = {}
  for (const f of value['warnings'] as unknown[]) {
    if (!isObj(f)) continue
    const { planOperationId, ...finding } = f
    const severity = String(finding['severity'])
    counts[severity] = (counts[severity] ?? 0) + 1
    // D4 names the operation in each message: group on the text without that head, show the
    // named text only when the group holds one finding
    const bare =
      typeof finding['message'] === 'string' && typeof planOperationId === 'string'
        ? { ...finding, message: withoutOperationName(finding['message'], planOperationId) }
        : finding
    const key = stableJson(bare)
    const g = groups.get(key) ?? { finding, bare, count: 0, ids: [] }
    groups.set(key, g)
    g.count++
    if (typeof planOperationId === 'string') g.ids.push(planOperationId)
  }
  const all = [...groups.values()]
  const shown = all.slice(0, MAX_FINDING_GROUPS).map(({ finding: one, bare, count, ids }) => {
    const finding = count === 1 ? one : bare
    const { code, severity, rule, field, message, params, ...rest } = finding
    const next = findingNext(finding)
    return {
      code,
      severity,
      rule,
      ...(field === undefined ? {} : { field }),
      message,
      ...(isObj(params) && Object.keys(params).length > 0 ? { params } : {}),
      ...rest,
      ...(next === undefined ? {} : { next }),
      count,
      ...(ids.length > 0 ? { planOperationIds: ids.slice(0, MAX_GROUP_OPERATIONS) } : {}),
      ...(ids.length > MAX_GROUP_OPERATIONS ? { more: ids.length - MAX_GROUP_OPERATIONS } : {}),
    }
  })
  const cut = all.slice(MAX_FINDING_GROUPS)
  return {
    counts,
    groups: shown,
    ...(cut.length > 0
      ? { moreGroups: { groups: cut.length, findings: cut.reduce((n, g) => n + g.count, 0) } }
      : {}),
    ...(value['pendingApply'] === undefined ? {} : { pendingApply: value['pendingApply'] }),
    detail: 'summary: findings grouped across plan operations; detail: "full" lists each finding',
  }
}

/** A quantity DTO or number as mm; undefined otherwise. */
const mm = (q: unknown): number | undefined =>
  typeof q === 'number' ? q : isObj(q) ? rational(q['exact']) : undefined

/** An operation's position: `center`, or its shape's `center`. */
function positionOf(op: Obj): [number, number] | undefined {
  const shape = op['shape']
  const c: unknown = Array.isArray(op['center'])
    ? op['center']
    : isObj(shape) && Array.isArray(shape['center'])
      ? shape['center']
      : undefined
  if (!Array.isArray(c)) return undefined
  const u = mm(c[0])
  const v = mm(c[1])
  return u === undefined || v === undefined ? undefined : [u, v]
}

/** An operation without what a Clones instance changes: ids, name, references and position. */
function unmoved(op: Obj): string {
  const {
    id: _id,
    name: _n,
    featureId: _f,
    featureRole: _r,
    on: _on,
    edgeOf: _e,
    center: _c,
    ...rest
  } = op
  const shape = rest['shape']
  if (isObj(shape)) {
    const { center: _sc, ...unplaced } = shape
    rest['shape'] = unplaced
  }
  return stableJson(rest)
}

const mmRound = (x: number): number => Math.round(x * 1000) / 1000

/** A Clones instance operation's feature, number and source operation id (from its id), or undefined. */
function instanceOf(op: Obj): { featureId: string; n: number; sourceId: string } | undefined {
  const featureId = op['featureId']
  const role = typeof op['featureRole'] === 'string' ? /^(\d+)_(.+)$/.exec(op['featureRole']) : null
  if (typeof featureId !== 'string' || role === null) return undefined
  if (op['id'] !== `${featureId}_${role[1]}_${role[2]}`) return undefined
  return { featureId, n: Number(role[1]), sourceId: role[2]! }
}

/**
 * `design.operation.list` summary: Clones instance operations that only move are listed per
 * Clones feature as `{ n, offset }` (id `<featureId>_<n>_<sourceOperationId>`); the others in
 * full (llm-api.md, DF38). Clones v2 (DF40): an outer Clones lists its own source operations;
 * the inner Clones whose instances it repeats are named in `nestedClonesIds` (those instances are
 * summarised under their own Clones), not listed among its sources.
 */
function operationSummary(value: unknown): unknown {
  if (!isObj(value) || !Array.isArray(value['operations'])) return value
  const ops = (value['operations'] as unknown[]).filter(isObj)
  const byId = new Map(ops.map((o) => [o['id'], o]))
  const clones = new Map<
    string,
    { sources: string[]; nested: string[]; instances: Map<number, [number, number] | null> }
  >()
  const operations: Obj[] = []
  for (const op of ops) {
    const instance = instanceOf(op)
    const source = instance === undefined ? undefined : byId.get(instance.sourceId)
    if (instance === undefined || source === undefined || unmoved(op) !== unmoved(source)) {
      operations.push(op)
      continue
    }
    const { featureId, n, sourceId } = instance
    const entry = clones.get(featureId) ?? {
      sources: [] as string[],
      nested: [] as string[],
      instances: new Map(),
    }
    clones.set(featureId, entry)
    // DF40: a source that is itself an instance of a nested Clones names that Clones
    const inner = instanceOf(source)?.featureId
    if (inner !== undefined) {
      if (!entry.nested.includes(inner)) entry.nested.push(inner)
    } else if (!entry.sources.includes(sourceId)) entry.sources.push(sourceId)
    const at = positionOf(op)
    const from = positionOf(source)
    const offset: [number, number] | null =
      at === undefined || from === undefined
        ? null
        : [mmRound(at[0] - from[0]), mmRound(at[1] - from[1])]
    if ((entry.instances.get(n) ?? null) === null) entry.instances.set(n, offset)
  }
  if (clones.size === 0) return value
  return {
    ...value,
    operations,
    clones: [...clones].map(([featureId, e]) => ({
      featureId,
      sourceOperationIds: e.sources,
      ...(e.nested.length === 0 ? {} : { nestedClonesIds: e.nested }),
      instances: [...e.instances]
        .sort(([a], [b]) => a - b)
        .map(([n, offset]) => ({ n, ...(offset === null ? {} : { offset }) })),
    })),
    detail:
      'summary: Clones instances that only move are under clones as { n, offset } (id <featureId>_<n>_<sourceOperationId>; with nestedClonesIds also <featureId>_<n>_<an instance id of that Clones>); detail: "full" lists every operation',
  }
}

/** `design.clones.preview` summary: rows without their drawn `path` (llm-api.md, F11). */
function previewSummary(value: unknown): unknown {
  if (!isObj(value) || !Array.isArray(value['rows'])) return value
  return {
    ...value,
    rows: (value['rows'] as unknown[]).map((r) => {
      if (!isObj(r)) return r
      const { path: _path, ...rest } = r
      return rest
    }),
    detail: 'summary: rows without path; detail: "full" keeps it',
  }
}

// ── compact values ─────────────────────────────────────────────────────────────────────────

const KINDS = new Set<string>(QUANTITY_KINDS)
/** Spellings of each kind's canonical unit (factor 1): a literal in them is the plain number. */
const CANONICAL: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  QUANTITY_KINDS.map((k: QuantityKind) => [
    k,
    Object.values(UNITS)
      .filter((u) => u.kind === k && u.factor.toString() === '1')
      .flatMap((u) => u.spellings),
  ]),
)
const DECIMAL = /^[-+]?(\d+\.?\d*|\.\d+)$/

/** 10 significant digits: drops float noise (2.4000000000000004 → 2.4); integers unchanged. */
export function round(n: number): number {
  return Number.isInteger(n) || !Number.isFinite(n) ? n : Number(n.toPrecision(10))
}

const rational = (r: unknown): number | undefined =>
  isObj(r) && typeof r['num'] === 'string' && typeof r['den'] === 'string'
    ? Number(r['num']) / Number(r['den'])
    : undefined

/**
 * A quantity DTO as an agent needs it: the plain number (canonical unit: mm, deg, mm/min, rpm,
 * W) when its source is that literal, else `{ source, value }` (+ `tolerance: { upper, lower }`).
 * What it returns is accepted as an arg of the same field (core/quantity/reply.ts).
 */
function compactQuantity(q: Obj, inch: boolean): unknown {
  const value = rational(q['exact'])!
  const source = String(q['source'])
  const tol = q['tolerance']
  // in an inch project a bare 6 could be mm or in: those say their source (#values-sent-back)
  const ambiguous = inch && (q['kind'] === 'length' || q['kind'] === 'feedRate')
  if (!isObj(tol) && !ambiguous) {
    let s = source.trim()
    for (const sp of CANONICAL[q['kind'] as string] ?? [])
      if (s.toLowerCase().endsWith(sp)) {
        s = s.slice(0, s.length - sp.length).trim()
        break
      }
    if (DECIMAL.test(s) && Number(s) === value && round(value) === value) return value
  }
  return {
    source,
    value: round(value),
    ...(isObj(tol)
      ? {
          tolerance: {
            upper: round(rational(tol['upper'])!),
            lower: round(rational(tol['lower'])!),
          },
        }
      : {}),
  }
}

function isQuantity(v: Obj): boolean {
  return (
    typeof v['kind'] === 'string' &&
    KINDS.has(v['kind']) &&
    typeof v['source'] === 'string' &&
    typeof v['defaultUnit'] === 'string' &&
    rational(v['exact']) !== undefined &&
    Object.keys(v).every((k) => ['kind', 'source', 'defaultUnit', 'exact', 'tolerance'].includes(k))
  )
}

/**
 * Quantities compacted, floats rounded and string `stack` keys dropped (an error kept as data
 * inside a result; llm-api.md#a1-compact-results), recursively (a copy; the input is not changed).
 * `units`: the bound project's.
 */
export function compact(v: unknown, units: UnitSystem = 'mm'): unknown {
  if (typeof v === 'number') return round(v)
  if (Array.isArray(v)) return v.map((x) => compact(x, units))
  if (!isObj(v)) return v
  if (isQuantity(v)) return compactQuantity(v, units === 'inch')
  const out: Obj = {}
  for (const [k, x] of Object.entries(v))
    if (k !== 'stack' || typeof x !== 'string') out[k] = compact(x, units)
  return out
}

/**
 * DF1581: a setup's placement (stored in mm) as `plan.setup.update` takes it back: numbers in an mm
 * project, `{ source, value }` in an inch one, where a bare number says no unit. The source is in
 * inches when that is exactly the value, else in mm.
 * Doc: docs/architecture/llm-api.md#values-sent-back
 */
function placementReply(p: Obj, inch: boolean): Obj {
  const reply = (mm: number) => {
    if (!inch) return mm
    const inches = Math.round((mm / 25.4) * 1e4) / 1e4
    const exact = round(inches * 25.4) === round(mm)
    return {
      source: exact ? `${decimalText(inches)} in` : `${decimalText(round(mm))} mm`,
      value: mm,
    }
  }
  return Object.fromEntries(
    Object.entries(p).map(([axis, v]) => [axis, typeof v === 'number' ? reply(v) : v]),
  )
}

/** `plan.get` in full with the placements of its setups as `placementReply` gives them. */
function placementsSentBack(value: unknown, inch: boolean): unknown {
  const plan = isObj(value) ? value['plan'] : undefined
  if (!inch || !isObj(value) || !isObj(plan) || !Array.isArray(plan['setups'])) return value
  const setups = (plan['setups'] as Obj[]).map((s) =>
    isObj(s['placement']) ? { ...s, placement: placementReply(s['placement'], inch) } : s,
  )
  return { ...value, plan: { ...plan, setups } }
}

/** PW14: an operation's decorative passes' metrics (`<op>_<type>`), as `decorMetrics`; none: {}. */
function decorMetricsOf(id: string, metricsOf: ReadonlyMap<string, unknown>): object {
  const out: Record<string, unknown> = {}
  for (const t of DECOR_TYPES) {
    const m = metricsOf.get(decorPlanOperationId(id, t))
    if (m !== undefined) out[t] = m
  }
  return Object.keys(out).length === 0 ? {} : { decorMetrics: out }
}

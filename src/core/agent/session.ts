/**
 * The shared session core of MCP, the CLI and the GUI's IPC: one source, at most one bound
 * project, routing of a tool call to the app-scope or the bound project's dispatcher, the
 * session tools and the action digest.
 * Doc: docs/architecture/llm-api.md#sessions-and-sources
 *
 * Adapters never serialize calls: each call goes straight to `dispatch`/`query`, so ordering is
 * the project queue's (urgent commands skip it).
 */
import { z } from 'zod'
import { atBoundary, type ErrorReporter } from '../../shared/boundary'
import { Err, fail, None, Ok, type AppResult, type Option } from '../../shared/result'
import { parseArgs } from '../commands/args'
import { withAdvice, withJobAdvice } from './advice'
import type { ActionEvent } from '../commands/action-log'
import {
  sameSource,
  sourceKey,
  systemTimers,
  type JobProgress,
  type Source,
  type Timers,
} from '../commands/context'
import type { ApplyOutcome } from '../commands/apply'
import type { AppliedResult, CommandOutcome, Dispatcher } from '../commands/dispatcher'
import { JobInfoSchema } from '../commands/jobs'
import type { Registry } from '../commands/registry'
import type { UnitSystem } from '../project/document'
import { APPLY_KEY, EXPECTED_REVISION, type SessionToolDef } from './tools'

/** What a session needs from the app host. Implemented by src/main/host. */
export interface SessionHost {
  /** The instance's app-scope dispatcher (library, feeds and speeds, project lifecycle). */
  readonly app: Dispatcher
  readonly registries: { readonly app: Registry; readonly project: Registry }
  /** The dispatcher of an open project. */
  project(key: string): Option<Dispatcher>
  /**
   * The instance's machine-scope dispatcher and its registry (hardening DF80): manual machine
   * control for sessions without a bound project (docs/architecture/llm-api.md#machine-scope-df80).
   * Absent: such calls answer `noProject` as before.
   */
  readonly machineScope?: { readonly dispatcher: Dispatcher; readonly registry: Registry }
  /** A session started, changed its binding (`key`) or ended (`ended`): project.list, indicator. */
  sessionChanged(info: SessionInfo, ended?: boolean): void
}

export interface SessionInfo {
  readonly source: Source
  /** MCP `clientInfo.name`, if known. */
  readonly client?: string
  /** The bound project. */
  readonly key?: string
  /** A code-mode script is running (llm-api.md#progress-cancellation-the-gui): its calls so far. */
  readonly script?: { readonly calls: number }
}

/** The indicator's script call count is refreshed at most this often. */
export const SCRIPT_INFO_INTERVAL_MS = 1000

export type CallKind = 'command' | 'job' | 'query' | 'session'

/** The action digest of one tool result (docs: #action-log-and-user-actions). */
export interface Digest {
  readonly line: string
  readonly meta: {
    readonly fromSeq: number
    readonly toSeq: number
    readonly count: number
    readonly bySource: Readonly<Record<string, readonly string[]>>
    readonly revision: { readonly from: number; readonly to: number }
    readonly gap: boolean
  }
}

export interface SessionCallResult {
  /** Registry or session tool name (dotted). */
  readonly name: string
  readonly kind: CallKind
  readonly result: AppResult<CommandOutcome>
  readonly digest?: Digest
}

export interface CallOptions {
  /** Cancels a `job.wait` (never the job). */
  readonly signal?: AbortSignal
  /** Progress of the job a `job.wait` waits for (dispatcher-throttled ticks). */
  readonly onProgress?: (p: JobProgress) => void
  /**
   * A step of a live-edit gesture (UI adapter only; docs/architecture/commands.md#gestures-live-edits):
   * passed to a project-scope command's dispatch.
   */
  readonly gesture?: string
  /** The lease of a window's held jog (UI adapter only; `DispatchOptions.jogLease`, DF1514). */
  readonly jogLease?: string
}

export interface SessionOptions {
  readonly source: Source
  readonly client?: string
  /** Boundary reporter (logs each error once); default: none. */
  readonly report?: ErrorReporter
  readonly timers?: Timers
}

// ---------------------------------------------------------------------------
// Session tools (docs: #session-tools)

const KeyArg = z
  .string()
  .min(1)
  .describe('Project key from project.list, project.open or project.create')

const LogArgs = z.object({
  afterSeq: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe('Only events after this seq (0 = all retained)'),
  sources: z
    .array(z.string())
    .optional()
    .describe('Only these sources, as kind:id (e.g. ui:win-1, agent:http-2)'),
  names: z
    .array(z.string())
    .optional()
    .describe('Only these command names (undo/redo: history.undo/history.redo)'),
  limit: z.number().int().min(1).max(1000).default(100),
})

export const MAX_WAIT_SECONDS = 300

export const SESSION_TOOLS: readonly SessionToolDef[] = [
  {
    name: 'project.bind',
    summary:
      'Bind this session to an open project. project.open, .create and .recovery.resolve bind automatically.',
    args: z.object({ key: KeyArg }),
    result: z.object({ key: z.string(), revision: z.number().int() }),
    // changes which project the session's tools act on: not read-only
    annotations: { destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'project.log.list',
    summary:
      "List the bound project's action log (what the user and other agents did); gap = events dropped, re-query.",
    args: LogArgs,
    result: z.object({
      events: z.array(z.record(z.string(), z.unknown())),
      lastSeq: z.number().int(),
      gap: z.boolean(),
      more: z.boolean().describe('More events after the last one returned'),
    }),
  },
  {
    name: 'job.wait',
    summary:
      'Wait until a job finishes, a run waits for the operator (waiting) or timeout passes; returns job.get (timedOut: true if running). Cancelling it never stops the job.',
    args: z.object({
      // No description: ids come from results (primer; llm-api.md#schemas).
      jobId: z.string(),
      timeoutSeconds: z
        .number()
        .min(0)
        .max(MAX_WAIT_SECONDS)
        // no description: the default and the maximum are in the schema
        .default(30),
    }),
    result: JobInfoSchema.extend({
      timedOut: z.boolean(),
      waiting: z
        .object({
          kind: z.enum(['toolChange', 'programPause', 'headChange', 'setupChange']),
          toolChange: z.object({ n: z.number().int(), name: z.string() }).optional(),
          pause: z.number().int().optional(),
          headChange: z
            .object({ n: z.number().int(), to: z.enum(['spindle', 'laser']) })
            .optional(),
          setup: z.record(z.string(), z.unknown()).optional().describe('The next setup'),
          next: z
            .object({ name: z.string(), args: z.record(z.string(), z.unknown()) })
            .describe('The call that goes on after the operator step'),
        })
        .optional()
        .describe('A run waits for the operator: tool change, program pause or setup change'),
    }),
  },
]

/** The run job: `job.wait` also returns at its operator waits. */
const RUN_JOB = 'run.job.start'
/** How often `job.wait` reads the machine status while it waits on a run. */
export const WAIT_POLL_MS = 250

interface OperatorWait {
  readonly kind: 'toolChange' | 'programPause' | 'headChange' | 'setupChange'
  readonly toolChange?: { readonly n: number; readonly name: string }
  readonly pause?: number
  readonly headChange?: { readonly n: number; readonly to: 'spindle' | 'laser' }
  readonly setup?: Record<string, unknown>
  readonly next: { readonly name: string; readonly args: Record<string, unknown> }
}

/**
 * The tool change or program pause run `jobId` waits at, unless a logged `run.job.continue`
 * already ended it at the same line (the machine status may still show it for a moment).
 */
function operatorWait(d: Dispatcher, source: Source, jobId: string): OperatorWait | undefined {
  const status = d.query('run.status.get', {}, source)
  if (status.isErr()) return undefined
  const job = (status.unwrap().value as { job?: Record<string, unknown> } | null)?.job
  if (job?.['jobId'] !== jobId) return undefined
  // DF234 LZ3: a virtual machine's head change (a real one is confirmed in the window)
  const head = job['headChange'] as
    { n: number; to: 'spindle' | 'laser'; stage: string } | undefined
  if (job['phase'] === 'headChange' && head !== undefined)
    return head.stage === 'switching'
      ? undefined
      : {
          kind: 'headChange',
          headChange: { n: head.n, to: head.to },
          next: { name: 'run.job.continue', args: { jobId, line: job['line'] } },
        }
  const tc = job['toolChange'] as { n: number; name: string } | undefined
  const which =
    job['phase'] === 'toolChange' && tc !== undefined
      ? { toolChange: tc.n }
      : job['phase'] === 'programPause' && typeof job['pause'] === 'number'
        ? { pause: job['pause'] }
        : undefined
  if (which === undefined) return undefined
  const ended = d.log.since(0, { withPatches: false, names: ['run.job.continue'] }).some((e) => {
    if (e.type !== 'command' || !e.outcome.ok) return false
    const v = e.outcome.value as Record<string, unknown> | null
    return (
      v?.['jobId'] === jobId &&
      ('toolChange' in which ? v['toolChange'] === which.toolChange : v['pause'] === which.pause) &&
      // the same tool comes back later in the program (T2, T3, T2): that wait is a new one
      (v['line'] === undefined || v['line'] === job['line'])
    )
  })
  if (ended) return undefined
  // DF149: naming the line keeps a late retry from ending the next wait at the same tool
  const lineArg = typeof job['line'] === 'number' ? { line: job['line'] } : {}
  return 'toolChange' in which
    ? {
        kind: 'toolChange',
        toolChange: { n: tc!.n, name: tc!.name },
        next: {
          name: 'run.job.continue',
          args: { jobId, toolChange: which.toolChange, ...lineArg },
        },
      }
    : {
        kind: 'programPause',
        pause: which.pause,
        next: { name: 'run.job.continue', args: { jobId, pause: which.pause, ...lineArg } },
      }
}

/**
 * Hardening DF226 RO2: the operation run `jobId` is in or comes to next (`run.status.get` →
 * `job.operation`), while it is the machine's job; `job.wait` returns it beside the job
 * (docs/modes/run-operations.md#agent-api).
 */
function runOperation(d: Dispatcher, source: Source, jobId: string): unknown {
  const status = d.query('run.status.get', {}, source)
  if (status.isErr()) return undefined
  const job = (status.unwrap().value as { job?: Record<string, unknown> } | null)?.job
  return job?.['jobId'] === jobId ? job['operation'] : undefined
}

/** A finished run whose plan has another setup: the setup change, then `run.job.start`. */
function setupChange(info: unknown): OperatorWait | undefined {
  const outcome = (info as { outcome?: { ok: boolean; value?: unknown } } | null)?.outcome
  if (outcome?.ok !== true) return undefined
  const v = outcome.value as { planId?: unknown; next?: Record<string, unknown> } | null
  const next = v?.next
  if (next === undefined || typeof v?.planId !== 'string') return undefined
  return {
    kind: 'setupChange',
    setup: next,
    next: { name: RUN_JOB, args: { planId: v.planId, setupId: next['setupId'] } },
  }
}

const SESSION_TOOL_NAMES = new Set(SESSION_TOOLS.map((t) => t.name))

/** Job built-ins a bound session sends to the machine scope for its jobs (DF80, `machineScopeJob`). */
const MACHINE_JOB_BUILTINS = new Set(['job.get', 'job.pause', 'job.resume', 'job.abort'])

/** Machine-scope commands that need a project when given a `planId` (DF80, DF93). */
const PLAN_ARGS: ReadonlySet<string> = new Set([
  'run.connection.open',
  'run.job.start',
  'run.job.check',
])

function noProject(
  name: string,
  message = 'no project is bound to this session',
): AppResult<never> {
  return fail('input.malformed', `${name}: ${message}`, {
    where: 'AgentSession',
    issues: [
      {
        path: [],
        rule: 'noProject',
        message:
          'open or create a project first (project_open, project_create), or bind one (project_bind)',
      },
    ],
  })
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function parseSourceKey(s: string): Source | undefined {
  const i = s.indexOf(':')
  if (i <= 0) return undefined
  const kind = s.slice(0, i)
  if (!['ui', 'agent', 'cli', 'automation', 'system'].includes(kind)) return undefined
  return { kind: kind as Source['kind'], id: s.slice(i + 1) }
}

function eventName(e: ActionEvent): string {
  return 'name' in e ? e.name : `history.${e.type}`
}

const JOB_READS: ReadonlySet<string> = new Set(['job.wait', 'job.get'])

/** What an agent reads of a refusal or of a failed job: with the next step (advice.ts). */
const advised = (name: string, result: AppResult<CommandOutcome>): AppResult<CommandOutcome> =>
  result
    .mapErr((e) => withAdvice(name, e))
    .map((o) => (JOB_READS.has(name) ? { ...o, value: withJobAdvice(o.value) } : o))

/** One agent, CLI run or window. */
export class AgentSession {
  readonly source: Source
  private clientName: string | undefined
  private key: string | undefined
  /** The runtime the session is bound to (identity: a reopened project is another one). */
  private dispatcher: Dispatcher | undefined
  /** Key of a bound project whose runtime ended, for the `noProject` message. */
  private lostKey: string | undefined
  private readonly waits = new Set<AbortController>()
  private cursor = 0
  private cursorRevision = 0
  private readonly report: ErrorReporter
  private readonly timers: Timers
  private ended = false
  /** The running script (code mode): its call count and how to stop it. */
  private script: { calls: number; shownAt: number; stop?: () => void } | undefined

  constructor(
    private readonly host: SessionHost,
    opts: SessionOptions,
  ) {
    this.source = opts.source
    this.clientName = opts.client
    this.report = opts.report ?? (() => {})
    this.timers = opts.timers ?? systemTimers
    this.host.sessionChanged(this.info())
  }

  /** MCP `clientInfo.name` (logged with the source, shown by the GUI indicator). */
  get client(): string | undefined {
    return this.clientName
  }

  setClient(name: string): void {
    this.clientName = name
    if (!this.ended) this.host.sessionChanged(this.info())
  }

  /** The bound project's key (undefined when none, or when its runtime ended meanwhile). */
  get boundKey(): string | undefined {
    return this.bound().isSome() ? this.key : undefined
  }

  /**
   * The bound project's dispatcher. The binding is to one runtime, not to a key: a project that
   * was closed (and maybe reopened under the same key) unbinds the session, whose digest cursor
   * and stale-write baseline belonged to the old runtime.
   */
  bound(): Option<Dispatcher> {
    if (this.key === undefined) return None
    const d = this.host.project(this.key)
    if (d.isSome() && d.unwrap() === this.dispatcher) return d
    this.lostKey = this.key
    this.unbind()
    return None
  }

  info(): SessionInfo {
    return {
      source: this.source,
      ...(this.client === undefined ? {} : { client: this.client }),
      ...(this.key === undefined ? {} : { key: this.key }),
      ...(this.script === undefined ? {} : { script: { calls: this.script.calls } }),
    }
  }

  // --- code mode (docs/architecture/llm-api.md#scripts) ------------------------------------

  /** A script starts; false when one already runs (`script.busy`). */
  beginScript(): boolean {
    if (this.script !== undefined) return false
    this.script = { calls: 0, shownAt: Date.now() }
    if (!this.ended) this.host.sessionChanged(this.info())
    return true
  }

  /** How the running script is stopped (the indicator's Stop). */
  onStopScript(stop: () => void): void {
    if (this.script !== undefined) this.script.stop = stop
  }

  /** The running script's call count (the indicator, refreshed at most once a second). */
  scriptCalls(calls: number): void {
    const s = this.script
    if (s === undefined) return
    s.calls = calls
    const now = Date.now()
    if (now - s.shownAt < SCRIPT_INFO_INTERVAL_MS || this.ended) return
    s.shownAt = now
    this.host.sessionChanged(this.info())
  }

  endScript(): void {
    if (this.script === undefined) return
    this.script = undefined
    if (!this.ended) this.host.sessionChanged(this.info())
  }

  /** Stops the running script (the indicator's Stop); false when none runs. */
  stopScript(): boolean {
    const stop = this.script?.stop
    if (stop === undefined) return false
    stop()
    return true
  }

  /** The bound project's revision, or undefined (a script's result). */
  boundRevision(): number | undefined {
    const d = this.bound()
    return d.isSome() ? d.unwrap().revision : undefined
  }

  /** Session end (MCP session closed, CLI exit, window closed): unbinds; projects stay open. */
  end(): void {
    if (this.ended) return
    this.ended = true
    this.host.sessionChanged(this.info(), true)
  }

  /**
   * Binds to an open project; the digest starts at its current log position. Not a read: an
   * edit needs a query or `expectedRevision` first (docs/architecture/llm-api.md#undo-and-history).
   */
  bind(key: string): AppResult<CommandOutcome> {
    const d = this.host.project(key)
    if (d.isNone())
      return fail('input.malformed', `no open project ${key}`, {
        where: 'project.bind',
        issues: [
          {
            path: ['key'],
            rule: 'unknownProject',
            message: 'no such open project; project_list lists them',
          },
        ],
      })
    const dispatcher = d.unwrap()
    this.key = key
    this.dispatcher = dispatcher
    this.lostKey = undefined
    this.cursor = dispatcher.log.lastSeq
    this.cursorRevision = dispatcher.revision
    this.host.sessionChanged(this.info())
    return Ok({ value: { key, revision: dispatcher.revision }, revision: dispatcher.revision })
  }

  private unbind(): void {
    this.key = undefined
    this.dispatcher = undefined
    this.host.sessionChanged(this.info())
  }

  /**
   * Ends every pending `job.wait` of this session now (`op.aborted`; the jobs keep running):
   * shutting down must not wait for their timeouts.
   */
  abortWaits(): void {
    for (const c of this.waits) c.abort()
  }

  private lostMessage(): string | undefined {
    return this.lostKey === undefined
      ? undefined
      : `the project bound to this session (${this.lostKey}) was closed; open or bind it again`
  }

  /** Kind of a tool by name, for result framing (`job` → "wait with job_wait"). */
  kindOf(name: string): CallKind | undefined {
    if (SESSION_TOOL_NAMES.has(name)) return 'session'
    for (const reg of [this.host.registries.app, this.host.registries.project]) {
      const c = reg.command(name)
      if (c.isSome()) return c.unwrap().kind === 'job' ? 'job' : 'command'
      if (reg.query(name).isSome()) return 'query'
    }
    return undefined
  }

  /** The registry result schema of a command or query (result shaping, shape.ts). */
  resultSchema(name: string): z.ZodType | undefined {
    for (const reg of [this.host.registries.app, this.host.registries.project]) {
      const c = reg.command(name)
      if (c.isSome()) return c.unwrap().result as z.ZodType
      const q = reg.query(name)
      if (q.isSome()) return q.unwrap().result as z.ZodType
    }
    return undefined
  }

  /**
   * A query of the bound project as this session, outside the call flow: no boundary report and
   * no digest (the result shaper's summaries, shape.ts).
   */
  peek(name: string, args: object): AppResult<unknown> {
    const bound = this.bound()
    if (bound.isNone()) return noProject(name)
    return bound
      .unwrap()
      .query(name, args, this.source)
      .map((o) => o.value)
  }

  /** The bound project's unit system, for lengths in results (shape.ts). */
  unitSystem(): UnitSystem | undefined {
    const bound = this.bound()
    return bound.isNone() ? undefined : bound.unwrap().doc.unitSystem
  }

  /** A library snapshot of the bound project, to name tools in results (shape.ts). */
  snapshot(id: string): unknown {
    const bound = this.bound()
    if (bound.isNone()) return undefined
    const snapshots = bound.unwrap().doc.snapshots
    return Object.hasOwn(snapshots, id) ? snapshots[id] : undefined
  }

  /** One tool call, inside `atBoundary` (entry kind = the source's kind). Never rejects. */
  async call(name: string, rawArgs: unknown, opts: CallOptions = {}): Promise<SessionCallResult> {
    const kind = this.kindOf(name) ?? 'command'
    const result = await atBoundary(
      { kind: this.source.kind, name, args: rawArgs },
      () => this.route(name, rawArgs ?? {}, opts),
      this.report,
    )
    const digest = this.digest()
    return {
      name,
      kind,
      result: this.source.kind === 'ui' ? result : advised(name, result),
      ...(digest === undefined ? {} : { digest }),
    }
  }

  private async route(
    name: string,
    rawArgs: unknown,
    opts: CallOptions,
  ): Promise<AppResult<CommandOutcome>> {
    const { app, project } = this.host.registries
    if (SESSION_TOOL_NAMES.has(name)) return this.sessionTool(name, rawArgs, opts)
    const takesApply = project
      .command(name)
      .map((c) => c.kind === 'document')
      .unwrapOr(false)
    if (!takesApply && isPlainObject(rawArgs) && APPLY_KEY in rawArgs) return misplacedApply(name)
    // project.close without a key closes the bound project (llm-api.md#a5-unknown-arguments-and-projectclose)
    const boundKey = this.boundKey
    if (
      name === 'project.close' &&
      isPlainObject(rawArgs) &&
      rawArgs['key'] === undefined &&
      boundKey !== undefined
    )
      rawArgs = { ...rawArgs, key: boundKey }
    if (app.command(name).isSome()) {
      const r = await this.host.app.dispatch(name, rawArgs, this.source)
      const def = app.command(name).unwrap()
      const write = !(def.kind === 'effect' && def.readOnly === true)
      if (name.startsWith('library.') && write) return this.afterLibraryWrite(r)
      return this.afterLifecycle(name, rawArgs, r)
    }
    if (app.query(name).isSome()) return this.host.app.queryAsync(name, rawArgs, this.source)
    const isCommand = project.command(name).isSome()
    if (!isCommand && project.query(name).isNone())
      return fail('command.unknown', `unknown tool ${name}`, { where: 'AgentSession' })
    const bound = this.bound()
    if (bound.isNone())
      return this.machineScoped(name, rawArgs, opts) ?? noProject(name, this.lostMessage())
    const d = bound.unwrap()
    const machineJob = this.machineScopeJob(d, name, rawArgs)
    if (machineJob !== undefined) return machineJob
    if (!isCommand) return d.queryAsync(name, rawArgs, this.source)
    const split = splitExpectedRevision(rawArgs)
    if (split.isErr()) return split
    const isDocument = project.command(name).unwrap().kind === 'document'
    const reserved: AppResult<{ args: unknown; apply?: boolean }> = isDocument
      ? splitApply(split.unwrap().args)
      : Ok({ args: split.unwrap().args })
    if (reserved.isErr()) return reserved
    const { args, apply } = reserved.unwrap()
    const { expectedRevision } = split.unwrap()
    return d.dispatch(name, args, this.source, {
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
      ...(opts.gesture === undefined ? {} : { gesture: opts.gesture }),
      ...(opts.jogLease === undefined ? {} : { jogLease: opts.jogLease }),
      ...(isDocument && this.autoApplies && apply !== false ? { apply: true } : {}),
    })
  }

  /**
   * Without a bound project: a manual-control command or query on the machine-scope dispatcher
   * (DF80, docs/architecture/llm-api.md#machine-scope-df80); undefined when `name` needs a project
   * (`run.connection.open`, `run.job.start` and `run.job.check` with a `planId` too). `expectedRevision` has nothing to check there.
   */
  private machineScoped(
    name: string,
    rawArgs: unknown,
    opts: CallOptions,
  ): Promise<AppResult<CommandOutcome>> | undefined {
    const scope = this.host.machineScope
    if (scope === undefined) return undefined
    // a plan's connection or run needs its project (a file run, DF93, does not)
    if (PLAN_ARGS.has(name) && isPlainObject(rawArgs) && rawArgs['planId'] !== undefined)
      return undefined
    const { dispatcher, registry } = scope
    if (registry.query(name).isSome()) return dispatcher.queryAsync(name, rawArgs, this.source)
    if (registry.command(name).isNone()) return undefined
    const split = splitExpectedRevision(rawArgs)
    if (split.isErr()) return Promise.resolve(Err(split.unwrapErr()))
    return dispatcher.dispatch(name, split.unwrap().args, this.source, {
      ...(opts.gesture === undefined ? {} : { gesture: opts.gesture }),
      ...(opts.jogLease === undefined ? {} : { jogLease: opts.jogLease }),
    })
  }

  /**
   * A bound session's job built-in (`job.get` / `pause` / `resume` / `abort`) on a job its project
   * does not know but the machine scope does (a homing or probing job started without a project,
   * DF80): run there, so every stop path reaches it from any scope
   * (docs/architecture/llm-api.md#machine-scope-df80). Undefined otherwise.
   */
  private machineScopeJob(
    d: Dispatcher,
    name: string,
    rawArgs: unknown,
  ): Promise<AppResult<CommandOutcome>> | undefined {
    if (!MACHINE_JOB_BUILTINS.has(name)) return undefined
    const scope = this.host.machineScope
    const jobId = isPlainObject(rawArgs) ? rawArgs['jobId'] : undefined
    if (scope === undefined || typeof jobId !== 'string') return undefined
    if (d.job(jobId).isSome() || scope.dispatcher.job(jobId).isNone()) return undefined
    return this.machineScoped(name, rawArgs, {})
  }

  /**
   * Agents, the CLI and automation auto-apply per call; windows apply on Enter or the button
   * (docs/architecture/apply.md#agents-mcp-and-cli).
   */
  private get autoApplies(): boolean {
    return (
      this.source.kind === 'agent' ||
      this.source.kind === 'cli' ||
      this.source.kind === 'automation'
    )
  }

  /**
   * A successful library write of an auto-applying session applies its bound project (a library
   * change is pending in projects whose draft plans copy it); the result gains `applied`.
   */
  private async afterLibraryWrite(
    r: AppResult<CommandOutcome>,
  ): Promise<AppResult<CommandOutcome>> {
    if (r.isErr() || !this.autoApplies) return r
    const bound = this.bound()
    if (bound.isNone()) return r
    const applied = await bound.unwrap().dispatch('project.apply', {}, this.source)
    if (applied.isErr()) {
      return Ok({ ...r.unwrap(), applied: { error: applied.unwrapErr().toWireData() } })
    }
    return Ok({ ...r.unwrap(), applied: applied.unwrap().value as ApplyOutcome })
  }

  /**
   * After an auto-applying session opened a project: `project.apply` when a tool re-choice is
   * pending (key field `tool`, design-v0.2.md § Library changes and opening), as `applied` and the
   * revision after it; nothing of that pending, undefined (no Apply).
   */
  private async applyRechoice(): Promise<{ applied: AppliedResult; revision: number } | undefined> {
    const d = this.dispatcher
    if (d === undefined || !this.autoApplies) return undefined
    const rechoice = d.applyState.pending().some((c) => c.kind === 'design' && c.field === 'tool')
    if (!rechoice) return undefined
    const applied = await d.dispatch('project.apply', {}, this.source)
    if (applied.isErr())
      return { applied: { error: applied.unwrapErr().toWireData() }, revision: d.revision }
    d.markRead(this.source, d.revision)
    return { applied: applied.unwrap().value as ApplyOutcome, revision: d.revision }
  }

  /**
   * open/create/restore bind the session; closing the bound project unbinds it. An auto-applying
   * session's `project.open` that started the runtime applies it when a tool re-choice is pending
   * (X2 F6: library tools that arrived since it was saved; docs/architecture/apply.md#agents-mcp-and-cli).
   */
  private async afterLifecycle(
    name: string,
    rawArgs: unknown,
    r: AppResult<CommandOutcome>,
  ): Promise<AppResult<CommandOutcome>> {
    if (r.isErr()) return r
    const value = r.unwrap().value as {
      key?: unknown
      revision?: unknown
      alreadyOpen?: unknown
    } | null
    const key = value?.key
    if (
      (name === 'project.open' ||
        name === 'project.create' ||
        name === 'project.recovery.resolve') &&
      typeof key === 'string'
    ) {
      const bound = this.bind(key)
      if (bound.isErr()) return Err(bound.unwrapErr())
      // This call started the runtime and its result showed the document at `revision`: a read.
      // A project that was already open (someone else's) is not: query before editing.
      if (value?.alreadyOpen !== true && typeof value?.revision === 'number') {
        this.dispatcher?.markRead(this.source, value.revision)
        if (name === 'project.open') {
          const applied = await this.applyRechoice()
          if (applied !== undefined) return Ok({ ...r.unwrap(), ...applied })
        }
      }
    }
    if (
      name === 'project.close' &&
      isPlainObject(rawArgs) &&
      rawArgs['key'] === this.key &&
      this.key !== undefined
    )
      this.unbind()
    return r
  }

  private async sessionTool(
    name: string,
    rawArgs: unknown,
    opts: CallOptions,
  ): Promise<AppResult<CommandOutcome>> {
    const def = SESSION_TOOLS.find((t) => t.name === name)
    if (def === undefined) return fail('command.unknown', `unknown tool ${name}`)
    const parsed = parseArgs(def.args, rawArgs, name)
    if (parsed.isErr()) return Err(parsed.unwrapErr())
    const args = parsed.unwrap() as Record<string, unknown>
    if (name === 'project.bind') return this.bind(args['key'] as string)
    const bound = this.bound()
    // job.wait without a project: the machine scope's homing and probing jobs (DF80)
    const scope = this.host.machineScope
    if (bound.isNone() && name !== 'project.log.list' && scope !== undefined)
      return this.waitJob(
        scope.dispatcher,
        args as unknown as { jobId: string; timeoutSeconds: number },
        opts,
      )
    if (bound.isNone()) return noProject(name, this.lostMessage())
    const d = bound.unwrap()
    if (name === 'project.log.list')
      return Ok({ value: logList(d, args as unknown as LogQuery), revision: d.revision })
    const wait = args as unknown as { jobId: string; timeoutSeconds: number }
    // a machine-scope job (DF80) the bound project does not know: waited for there
    if (
      scope !== undefined &&
      d.job(wait.jobId).isNone() &&
      scope.dispatcher.job(wait.jobId).isSome()
    )
      return this.waitJob(scope.dispatcher, wait, opts)
    return this.waitJob(d, wait, opts)
  }

  private async waitJob(
    d: Dispatcher,
    args: { jobId: string; timeoutSeconds: number },
    opts: CallOptions,
  ): Promise<AppResult<CommandOutcome>> {
    const job = d.job(args.jobId)
    if (job.isNone())
      return fail('input.malformed', `no job ${args.jobId}`, {
        issues: [
          { path: ['jobId'], rule: 'unknownJob', message: 'no such job; job_list lists them' },
        ],
        where: 'job.wait',
      })
    const handle = job.unwrap()
    // The latest progress first (the job may be past its last tick, or finished), then the ticks.
    if (handle.progress !== undefined) opts.onProgress?.(handle.progress)
    const offProgress =
      opts.onProgress === undefined ? undefined : handle.onProgress(opts.onProgress)
    let timer: unknown
    const own = new AbortController()
    this.waits.add(own)
    const onAbort = () => own.abort()
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    // A run also returns at an operator wait (llm-api.md#a2-jobwait-at-operator-waits).
    const isRun = handle.name === RUN_JOB
    let operator: OperatorWait | undefined
    let poll: unknown
    let offWaitTicks: (() => void) | undefined
    const waited = await new Promise<'done' | 'timeout' | 'cancelled' | 'waiting'>((resolve) => {
      if (opts.signal?.aborted === true) return resolve('cancelled')
      timer = this.timers.set(() => resolve('timeout'), args.timeoutSeconds * 1000)
      own.signal.addEventListener('abort', () => resolve('cancelled'), { once: true })
      void handle.result.then(() => resolve('done'))
      if (!isRun) return
      const check = () => {
        if (handle.state === 'finished') return
        operator = operatorWait(d, this.source, args.jobId)
        if (operator !== undefined) resolve('waiting')
      }
      const tick = () => {
        check()
        poll = this.timers.set(tick, WAIT_POLL_MS)
      }
      offWaitTicks = handle.onProgress(check)
      tick()
    })
    this.timers.clear(timer)
    this.timers.clear(poll)
    offWaitTicks?.()
    this.waits.delete(own)
    opts.signal?.removeEventListener('abort', onAbort)
    offProgress?.()
    if (waited === 'cancelled')
      return fail('op.aborted', 'the wait was cancelled; the job keeps running', {
        where: 'job.wait',
        data: { jobId: args.jobId },
      })
    const info = d.query('job.get', { jobId: args.jobId }, this.source)
    const operation = isRun ? runOperation(d, this.source, args.jobId) : undefined
    return info.map((o) => {
      const waiting = waited === 'waiting' ? operator : isRun ? setupChange(o.value) : undefined
      return {
        value: {
          ...(o.value as object),
          timedOut: waited === 'timeout',
          ...(waiting === undefined ? {} : { waiting }),
          ...(operation === undefined ? {} : { operation }),
        },
        revision: o.revision,
      }
    })
  }

  /**
   * Events by other sources (and this session's finished jobs) since the last call, as one
   * line; advances the cursor. None when nothing happened.
   */
  private digest(): Digest | undefined {
    const bound = this.bound()
    if (bound.isNone()) return undefined
    const d = bound.unwrap()
    const all = d.log.since(this.cursor)
    const fromSeq = this.cursor
    const gap = all.length > 0 ? (all[0]?.seq ?? 0) > fromSeq + 1 : d.log.lastSeq > fromSeq
    const from = this.cursorRevision
    this.cursor = d.log.lastSeq
    this.cursorRevision = d.revision
    const relevant = all.filter((e) => {
      const own = sameSource(e.source, this.source)
      if (e.type === 'job') return e.state === 'finished'
      if (own) return false
      return e.type !== 'command' || e.outcome.ok
    })
    if (relevant.length === 0 && !gap) return undefined
    const bySource = new Map<string, string[]>()
    for (const e of relevant) {
      const who = sameSource(e.source, this.source) ? 'you' : sourceKey(e.source)
      const label =
        e.type === 'job'
          ? `${e.name} ${e.outcome?.ok === false ? 'failed' : 'finished'}`
          : eventName(e)
      bySource.set(who, [...(bySource.get(who) ?? []), label])
    }
    const parts = [...bySource.entries()].map(([who, names]) => {
      const counts = new Map<string, number>()
      for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1)
      const list = [...counts.entries()].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(', ')
      return `${names.length} action${names.length === 1 ? '' : 's'} by ${who} (${list})`
    })
    const line =
      `Since your last call: ${parts.length > 0 ? parts.join('; ') : 'events'}, revision ${from} → ${d.revision}.` +
      (gap ? ' Some events were dropped; re-query what you need.' : '')
    return {
      line,
      meta: {
        fromSeq,
        toSeq: this.cursor,
        count: relevant.length,
        bySource: Object.fromEntries(bySource),
        revision: { from, to: d.revision },
        gap,
      },
    }
  }
}

interface LogQuery {
  afterSeq: number
  sources?: string[]
  names?: string[]
  limit: number
}

/** `project.log.list`: retained events after `afterSeq`, patches never included. */
function logList(d: Dispatcher, q: LogQuery) {
  const all = d.log.since(q.afterSeq)
  const gap = all.length > 0 ? (all[0]?.seq ?? 0) > q.afterSeq + 1 : d.log.lastSeq > q.afterSeq
  const sources = q.sources?.map(parseSourceKey).filter((s): s is Source => s !== undefined)
  const matching = d.log.since(q.afterSeq, {
    withPatches: false,
    ...(sources === undefined ? {} : { sources }),
    ...(q.names === undefined ? {} : { names: q.names }),
  })
  return {
    events: matching.slice(0, q.limit) as unknown as Record<string, unknown>[],
    lastSeq: d.log.lastSeq,
    gap,
    more: matching.length > q.limit,
  }
}

/**
 * Removes the reserved `apply` (default true) of a project-scope document command before
 * dispatch; `apply: false` leaves the change pending (docs/architecture/apply.md#agents-mcp-and-cli).
 */
export function splitApply(rawArgs: unknown): AppResult<{ args: unknown; apply?: boolean }> {
  if (!isPlainObject(rawArgs) || !(APPLY_KEY in rawArgs)) return Ok({ args: rawArgs })
  const { [APPLY_KEY]: apply, ...args } = rawArgs
  if (apply === undefined) return Ok({ args })
  if (typeof apply !== 'boolean')
    return fail('input.malformed', 'apply must be a boolean', {
      where: 'AgentSession',
      issues: [{ path: [APPLY_KEY], rule: 'boolean', message: 'expected true or false' }],
    })
  return Ok({ args, apply })
}

/**
 * `apply` on a tool that does not take it. The key is not in the tool schemas (size budget), so
 * the message names the tools that take it (docs/architecture/apply.md#agents-mcp-and-cli).
 */
function misplacedApply(name: string): AppResult<never> {
  return fail(
    'input.malformed',
    `${name} does not take apply: only project edit tools described as "Undoable." do (apply: false leaves the edit pending for project_apply)`,
    {
      where: 'AgentSession',
      issues: [
        { path: [APPLY_KEY], rule: 'unrecognized_keys', message: 'unknown argument "apply"' },
      ],
    },
  )
}

/** Removes the reserved `expectedRevision` (decision 12) before dispatch. */
export function splitExpectedRevision(
  rawArgs: unknown,
): AppResult<{ args: unknown; expectedRevision?: number }> {
  if (!isPlainObject(rawArgs) || !(EXPECTED_REVISION in rawArgs)) return Ok({ args: rawArgs })
  const { [EXPECTED_REVISION]: rev, ...args } = rawArgs
  if (rev === undefined) return Ok({ args })
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0)
    return fail('input.malformed', 'expectedRevision must be a non-negative integer', {
      where: 'AgentSession',
      issues: [
        { path: [EXPECTED_REVISION], rule: 'integer', message: 'expected a revision number' },
      ],
    })
  return Ok({ args, expectedRevision: rev })
}

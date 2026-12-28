/**
 * Code mode's script runner: runs one `execute` / `execute_read` script of an agent session in a
 * sandbox (`SandboxPort`, src/main/script), every API call a `AgentSession.call` of that session.
 * The host side of the bridge: refusals, limits (calls, bytes, output, logs, time), the undo
 * group, progress, cancellation and the script's result.
 * Doc: docs/architecture/llm-api.md#scripts
 *
 * Model-written code is untrusted: only JSON strings cross the bridge, and every rule here is
 * checked on the host, so nothing the script does inside the sandbox can avoid it.
 */
import type { AppErrorData } from '../../shared/errors/app-error'
import { AppError } from '../../shared/errors/app-error'
import { ERROR_CODES } from '../../shared/errors/codes'
import { APP_ID } from '../../shared/identity'
import type { Logger } from '../../shared/logging'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import { systemTimers, type JobProgress, type Timers } from '../commands/context'
import type { Registry } from '../commands/registry'
import type { AgentSession, CallKind, Digest } from './session'
import { nearestFunctions, unknownName } from './nearest'
import { ResultShaper, splitDetail, type ShaperSession } from './shape'
import { toMcpName } from './tools'

// ---------------------------------------------------------------------------
// The sandbox port (implemented by src/main/script/node.ts)

export interface SandboxLimits {
  /** Wall time; the interpreter is interrupted after it. */
  readonly timeoutMs: number
  readonly memoryBytes: number
  readonly stackBytes: number
}

/** A call's answer into the sandbox: JSON strings only. */
export type BridgeReply =
  | { readonly ok: true; readonly json: string }
  | { readonly ok: false; readonly error: ScriptCallError }

/** What a `DfyomError` in the script carries. */
export interface ScriptCallError {
  readonly code: string
  readonly message: string
  readonly issues: AppErrorData['issues']
  readonly retryable: boolean
  /** The API function. */
  readonly call: string
  /** Index of the call in the script (0-based): an uncaught one names it. */
  readonly index: number
}

/** The host side of the bridge, as the sandbox sees it. */
export interface SandboxBridge {
  call(name: string, argsJson: string): Promise<BridgeReply>
  log(level: LogLevel, text: string): void
  progress(done: number, total: number | undefined, label: string | undefined): void
}

export type LogLevel = 'log' | 'info' | 'warn' | 'error'

/** How the sandbox ended. */
export type SandboxOutcome =
  /** `json`: `{"v": <returned value>}` or `{"dfyom": <index>, "line": n}` (an uncaught failed call). */
  | { readonly kind: 'done'; readonly json: string }
  | {
      readonly kind: 'thrown'
      readonly name: string
      readonly message: string
      readonly line?: number
      /** The last name the script read from `dfyom` that is none (`design.pocket.create`). */
      readonly unknown?: string
    }
  | { readonly kind: 'syntax'; readonly message: string; readonly line?: number }
  | { readonly kind: 'memory' }
  | { readonly kind: 'timeout' }
  /** `stop()`: the worker was terminated. */
  | { readonly kind: 'stopped' }
  /** The worker died (not the script's doing). */
  | { readonly kind: 'crashed'; readonly message: string }

export interface SandboxRun {
  readonly done: Promise<SandboxOutcome>
  /** Terminates the sandbox at once (`done` then resolves `stopped`). */
  stop(): void
}

export interface SandboxPort {
  /** Starts a fresh sandbox for one script; `names` are the API functions (the `dfyom` tree). */
  start(
    code: string,
    names: readonly string[],
    limits: SandboxLimits,
    bridge: SandboxBridge,
  ): SandboxRun
}

// ---------------------------------------------------------------------------
// Limits and slots

export interface ScriptLimits extends Omit<SandboxLimits, 'timeoutMs'> {
  readonly maxCalls: number
  /** Result bytes into the sandbox per script. */
  readonly maxBytes: number
  /** The return value's JSON. */
  readonly maxOutputChars: number
  readonly maxLogLines: number
  readonly maxLogChars: number
  /** After the sandbox's own interrupt: the host terminates it. */
  readonly killGraceMs: number
  /** Progress notifications at most this often. */
  readonly progressIntervalMs: number
}

/** llm-api.md#script-results-and-errors */
export const SCRIPT_LIMITS: ScriptLimits = {
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
  maxCalls: 2000,
  maxBytes: 64 * 1024 * 1024,
  maxOutputChars: 1024 * 1024,
  maxLogLines: 200,
  maxLogChars: 1000,
  killGraceMs: 500,
  progressIntervalMs: 100,
}

export const DEFAULT_SCRIPT_SECONDS = 60
export const MAX_SCRIPT_SECONDS = 300
/** Scripts running at once in one instance (one per session). */
export const MAX_INSTANCE_SCRIPTS = 4
/**
 * Scripts waiting on one session behind the running one (FIFO; one more is `script.busy`). Each
 * waits at most its own `timeoutSeconds` for its turn (llm-api.md#scripts, C7 M3).
 */
export const MAX_QUEUED_SCRIPTS = 4

/** The instance's script slots (`script.busy` beyond `MAX_INSTANCE_SCRIPTS`). */
export class ScriptSlots {
  private used = 0
  constructor(readonly max = MAX_INSTANCE_SCRIPTS) {}
  take(): boolean {
    if (this.used >= this.max) return false
    this.used += 1
    return true
  }
  give(): void {
    this.used = Math.max(0, this.used - 1)
  }
}

/** What the app host gives code mode: the sandbox and the instance's slots. */
export interface ScriptHost {
  readonly sandbox: SandboxPort
  readonly slots: ScriptSlots
}

// ---------------------------------------------------------------------------
// Refusals (llm-api.md#refusals-in-scripts)

/** `run.*` reads a script may call. */
const RUN_READS: ReadonlySet<string> = new Set([
  'run.status.get',
  'run.job.check',
  'run.settings.check',
  'run.console.check',
  'run.ports.scan',
  // SO7 (proposal-scratch-outline.md#agent-api)
  'run.scratchOutline.check',
  // the window's own read; run.job.check says the same to an agent
  'run.operations.changed',
])
/** Reads beside queries and read-only effects (`execute_read`). */
const READ_TOOLS: ReadonlySet<string> = new Set([
  'job.wait',
  'job.get',
  'job.list',
  'project.log.list',
])

export interface ScriptRegistries {
  readonly app: Registry
  readonly project: Registry
}

/** Whether `name` only reads: a query, a read-only effect or a read tool. */
export function isRead(registries: ScriptRegistries, name: string): boolean {
  if (READ_TOOLS.has(name)) return true
  for (const reg of [registries.app, registries.project]) {
    if (reg.query(name).isSome()) return true
    const c = reg.command(name)
    if (c.isSome()) {
      const def = c.unwrap()
      return def.kind === 'effect' && def.readOnly === true
    }
  }
  return false
}

/** The refusal of a call from a script, or undefined (checked before the session). */
export function scriptRefusal(
  registries: ScriptRegistries,
  name: string,
  args: unknown,
  readOnly: boolean,
): AppError | undefined {
  const refuse = (rule: string, message: string) =>
    new AppError('permission.denied', `${name}: ${message}`, {
      where: 'execute',
      issues: [{ path: [], rule, message }],
      data: { call: name },
    })
  const def = [registries.app, registries.project]
    .map((r) => r.command(name))
    .find((c) => c.isSome())
    ?.unwrap()
  if (
    def?.machine === true ||
    name === 'job.resume' ||
    (name.startsWith('run.') && !RUN_READS.has(name))
  )
    return refuse(
      'fromScript',
      `a script may not call machine and run commands; call the tool ${toMcpName(name)} itself`,
    )
  if (isObj(args) && args['confirm'] === true)
    return refuse(
      'confirmInScript',
      `a script may not pass confirm: true. Ask the user; then make this one call with the confirm tool { name: "${name}", args } (CLI: ${APP_ID} ${name} … --confirm)`,
    )
  // docs/architecture/stock-model.md#continue-anyway
  if (isObj(args) && args['acceptOvercut'] === true)
    return refuse(
      'confirmInScript',
      `a script may not pass acceptOvercut: true. Show the user where the program cuts into the part; only if they agree, call the tool ${toMcpName(name)} itself`,
    )
  if (readOnly && !isRead(registries, name))
    return refuse('readOnlyScript', 'execute_read only reads; use execute to change anything')
  return undefined
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// ---------------------------------------------------------------------------
// The runner

export interface ScriptRequest {
  readonly code: string
  /** `execute_read`. */
  readonly readOnly: boolean
  readonly timeoutSeconds?: number
  /** The MCP request's cancellation. */
  readonly signal?: AbortSignal
  readonly onProgress?: (p: JobProgress) => void
}

/** The structured result of `execute` (llm-api.md#script-results-and-errors). */
export interface ScriptSummary {
  readonly logs: readonly string[]
  readonly calls: number
  readonly committed: readonly string[]
  readonly jobIds: readonly string[]
}

export interface ScriptResult {
  readonly result: AppResult<{ readonly value: unknown; readonly revision?: number }>
  readonly summary: ScriptSummary
  /** An uncaught failed call. */
  readonly failed?: { readonly name: string; readonly index: number }
  /** Digest lines of the inner calls (others' actions while the script ran), deduplicated. */
  readonly digests: readonly string[]
}

/** What the runner needs of its agent session. */
export type ScriptSession = ShaperSession &
  Pick<
    AgentSession,
    | 'source'
    | 'call'
    | 'beginScript'
    | 'endScript'
    | 'scriptCalls'
    | 'onStopScript'
    | 'boundRevision'
  >

export interface ScriptRunnerOptions {
  readonly session: ScriptSession
  readonly registries: ScriptRegistries
  /** API function names (every agent tool). */
  readonly names: readonly string[]
  readonly host: ScriptHost
  readonly limits?: Partial<ScriptLimits>
  readonly timers?: Timers
  readonly clock?: () => number
  readonly log?: Logger
}

let scriptCounter = 0

/** A script waiting for its session's turn. */
interface Waiter {
  /** Its turn came (it runs now). */
  readonly start: () => void
  /** It leaves the queue with this error (timeout, cancel, Stop). */
  readonly fail: (e: AppError) => void
}

/**
 * One per agent session (MCP session): one script at a time, the next ones queued in arrival
 * order (at most `MAX_QUEUED_SCRIPTS`).
 */
export class ScriptRunner {
  private readonly limits: ScriptLimits
  private readonly names: ReadonlySet<string>
  private readonly shaper: ResultShaper
  private readonly timers: Timers
  private readonly clock: () => number
  private active = false
  private readonly waiting: Waiter[] = []

  constructor(private readonly o: ScriptRunnerOptions) {
    this.limits = { ...SCRIPT_LIMITS, ...o.limits }
    this.names = new Set(o.names)
    this.shaper = new ResultShaper(o.session, { fullWarnings: true })
    this.timers = o.timers ?? systemTimers
    this.clock = o.clock ?? (() => Date.now())
  }

  /** Runs one script once the session's earlier ones ended; never rejects. */
  async run(req: ScriptRequest): Promise<ScriptResult> {
    const seconds = Math.min(req.timeoutSeconds ?? DEFAULT_SCRIPT_SECONDS, MAX_SCRIPT_SECONDS)
    const refused = await this.turn(req.signal, seconds)
    if (refused !== undefined)
      return {
        result: errResult(refused),
        summary: { logs: [], calls: 0, committed: [], jobIds: [] },
        digests: [],
      }
    try {
      this.shaper.startScript()
      return await this.runNow(req, seconds)
    } finally {
      this.next()
    }
  }

  /** Waits for this session's turn: undefined when it is ours, else why the script never ran. */
  private turn(signal: AbortSignal | undefined, seconds: number): Promise<AppError | undefined> {
    if (signal?.aborted === true)
      return Promise.resolve(
        new AppError('op.aborted', 'the script was cancelled', { where: 'execute' }),
      )
    if (!this.active) {
      this.active = true
      return Promise.resolve(undefined)
    }
    if (this.waiting.length >= MAX_QUEUED_SCRIPTS)
      return Promise.resolve(
        new AppError(
          'script.busy',
          `this session already runs a script and ${MAX_QUEUED_SCRIPTS} wait; wait for them`,
          { where: 'execute' },
        ),
      )
    return new Promise((resolve) => {
      let done = false
      const leave = (e: AppError | undefined) => {
        if (done) return
        done = true
        this.timers.clear(timer)
        signal?.removeEventListener('abort', onCancel)
        const i = this.waiting.indexOf(waiter)
        if (i >= 0) this.waiting.splice(i, 1)
        resolve(e)
      }
      const onCancel = () =>
        leave(new AppError('op.aborted', 'the script was cancelled', { where: 'execute' }))
      const waiter: Waiter = { start: () => leave(undefined), fail: leave }
      const timer = this.timers.set(
        () =>
          leave(
            new AppError(
              'script.busy',
              `waited ${seconds} s for this session's earlier script; try again`,
              { where: 'execute', data: { timeoutSeconds: seconds } },
            ),
          ),
        seconds * 1000,
      )
      signal?.addEventListener('abort', onCancel, { once: true })
      this.waiting.push(waiter)
    })
  }

  /** The running script ended: the first waiting one runs (it keeps the turn), else none. */
  private next(): void {
    const w = this.waiting[0]
    if (w === undefined) this.active = false
    else w.start()
  }

  private async runNow(req: ScriptRequest, seconds: number): Promise<ScriptResult> {
    const session = this.o.session
    const logs: string[] = []
    let dropped = 0
    const committed: string[] = []
    const jobIds: string[] = []
    const digests = new Set<string>()
    const errors = new Map<number, { name: string; error: AppError }>()
    let calls = 0
    let bytes = 0
    const summary = (): ScriptSummary => ({
      logs: dropped > 0 ? [...logs, `(${dropped} more log lines not kept)`] : [...logs],
      calls,
      committed: [...committed],
      jobIds: [...jobIds],
    })
    const finish = (r: Omit<ScriptResult, 'summary' | 'digests'>): ScriptResult => ({
      ...r,
      summary: summary(),
      digests: [...digests],
    })
    const busy = (message: string) =>
      finish({ result: fail('script.busy', message, { where: 'execute' }) })
    if (!session.beginScript()) return busy('this session already runs a script; wait for it')
    if (!this.o.host.slots.take()) {
      session.endScript()
      return busy(`this instance already runs ${this.o.host.slots.max} scripts; wait for one`)
    }
    const id = `script:${++scriptCounter}`
    this.o.log?.debug({ source: session.source, script: id, code: req.code }, 'script started')
    const abort = new AbortController()
    let stopped: AppError | undefined
    let run: SandboxRun | undefined
    const stop = (e: AppError) => {
      stopped ??= e
      abort.abort()
      run?.stop()
    }
    const inFlight = new Set<Promise<unknown>>()
    let lastProgress = -Infinity
    const progress = (p: JobProgress) => {
      const now = this.clock()
      if (now - lastProgress < this.limits.progressIntervalMs && p.done !== p.total) return
      lastProgress = now
      req.onProgress?.(p)
    }
    const bridge: SandboxBridge = {
      call: (name, argsJson) => {
        const index = calls++
        session.scriptCalls(calls)
        const p = this.call(name, argsJson, index, req.readOnly, id, abort.signal, progress)
        const tracked = p.then((c) => {
          if (c.digest !== undefined) digests.add(c.digest.line)
          if (c.reply.ok) {
            bytes += c.reply.json.length
            if (c.committed) committed.push(name)
            if (c.jobId !== undefined) jobIds.push(c.jobId)
          } else errors.set(index, { name, error: c.error! })
          if (bytes > this.limits.maxBytes)
            stop(limitError('bytes', `more than ${this.limits.maxBytes} bytes of results`))
          return c.reply
        })
        inFlight.add(tracked)
        void tracked.finally(() => inFlight.delete(tracked))
        if (calls > this.limits.maxCalls) {
          stop(limitError('calls', `more than ${this.limits.maxCalls} API calls`))
          return new Promise<BridgeReply>(() => undefined) // the sandbox is gone
        }
        return tracked
      },
      log: (level, text) => {
        if (logs.length >= this.limits.maxLogLines) dropped += 1
        else {
          const line = `${level === 'log' ? '' : `${level}: `}${text}`
          logs.push(
            line.length > this.limits.maxLogChars
              ? `${line.slice(0, this.limits.maxLogChars)}…`
              : line,
          )
        }
      },
      progress: (done, total, label) =>
        progress({
          done,
          ...(total === undefined ? {} : { total }),
          ...(label === undefined ? {} : { label }),
        }),
    }
    const onCancel = () =>
      stop(new AppError('op.aborted', 'the script was cancelled', { where: 'execute' }))
    req.signal?.addEventListener('abort', onCancel, { once: true })
    session.onStopScript(() => {
      const e = new AppError('op.aborted', 'the script was stopped in DFYOM', { where: 'execute' })
      // Stop ends the session's scripting: the queued scripts never run
      for (const w of [...this.waiting]) w.fail(e)
      stop(e)
    })
    const timer = this.timers.set(
      () =>
        stop(
          new AppError('op.timeout', `the script ran longer than ${seconds} s`, {
            where: 'execute',
            data: { timeoutSeconds: seconds },
          }),
        ),
      seconds * 1000 + this.limits.killGraceMs,
    )
    let outcome: SandboxOutcome
    try {
      if (req.signal?.aborted === true) onCancel()
      run = this.o.host.sandbox.start(
        req.code,
        [...this.names],
        {
          timeoutMs: seconds * 1000,
          memoryBytes: this.limits.memoryBytes,
          stackBytes: this.limits.stackBytes,
        },
        bridge,
      )
      if (stopped !== undefined) run.stop()
      outcome = await run.done
      // calls already in the dispatcher finish (commands are atomic) and count as committed
      while (inFlight.size > 0 && stopped !== undefined) await Promise.allSettled([...inFlight])
    } finally {
      this.timers.clear(timer)
      req.signal?.removeEventListener('abort', onCancel)
      session.endScript()
      this.o.host.slots.give()
    }
    const revision = session.boundRevision()
    const withRevision = revision === undefined ? {} : { revision }
    this.o.log?.debug(
      { source: session.source, script: id, calls, outcome: outcome.kind },
      'script ended',
    )
    if (stopped !== undefined) return finish({ result: errResult(stopped) })
    switch (outcome.kind) {
      case 'done': {
        if (outcome.json.length > this.limits.maxOutputChars)
          return finish({
            result: errResult(
              limitError('output', `the return value is over ${this.limits.maxOutputChars} chars`),
            ),
          })
        const parsed = JSON.parse(outcome.json) as {
          v?: unknown
          dfyom?: number
          line?: number
        }
        if (typeof parsed.dfyom === 'number') {
          const failed = errors.get(parsed.dfyom)
          if (failed !== undefined)
            return finish({
              result: errResult(
                failed.error.withContext('execute', {
                  call: failed.name,
                  index: parsed.dfyom,
                  ...(parsed.line === undefined ? {} : { line: parsed.line }),
                }),
              ),
              failed: { name: failed.name, index: parsed.dfyom },
            })
          return finish({
            result: errResult(
              new AppError('script.runtime', 'DfyomError: thrown by the script', {
                where: 'execute',
              }),
            ),
          })
        }
        return finish({ result: okResult({ value: parsed.v ?? null, ...withRevision }) })
      }
      case 'thrown':
        return finish({
          result: errResult(
            new AppError('script.runtime', this.thrownMessage(outcome), {
              where: 'execute',
              ...(outcome.line === undefined ? {} : { data: { line: outcome.line } }),
            }),
          ),
        })
      case 'syntax':
        return finish({
          result: errResult(
            new AppError('script.syntax', outcome.message, {
              where: 'execute',
              ...(outcome.line === undefined ? {} : { data: { line: outcome.line } }),
            }),
          ),
        })
      case 'memory':
        return finish({
          result: errResult(
            limitError('memory', `the script used more than ${this.limits.memoryBytes} bytes`),
          ),
        })
      case 'timeout':
        return finish({
          result: errResult(
            new AppError('op.timeout', `the script ran longer than ${seconds} s`, {
              where: 'execute',
              data: { timeoutSeconds: seconds },
            }),
          ),
        })
      case 'stopped':
        return finish({
          result: errResult(
            new AppError('op.aborted', 'the script was stopped', { where: 'execute' }),
          ),
        })
      case 'crashed':
        return finish({
          result: errResult(
            new AppError('internal.unexpected', `the script sandbox failed: ${outcome.message}`, {
              where: 'execute',
            }),
          ),
        })
    }
  }

  /** `TypeError: not a function` names the function when the script asked for one that is none. */
  private thrownMessage(o: Extract<SandboxOutcome, { kind: 'thrown' }>): string {
    const missing =
      o.unknown !== undefined &&
      o.name === 'TypeError' &&
      /not a function|of undefined/.test(o.message)
    return `${o.name}: ${o.message}${missing ? `: dfyom.${this.unknown(o.unknown)}` : ''}`
  }

  private unknown(name: string): string {
    return unknownName(name, nearestFunctions(name, this.o.names))
  }

  /** One API call from the sandbox: name, args, refusals, then the session; never rejects. */
  private async call(
    name: string,
    argsJson: string,
    index: number,
    readOnly: boolean,
    gesture: string,
    signal: AbortSignal,
    onProgress: (p: JobProgress) => void,
  ): Promise<{
    reply: BridgeReply
    error?: AppError
    committed?: boolean
    jobId?: string
    digest?: Digest
  }> {
    const failed = (error: AppError) => ({
      reply: { ok: false as const, error: callError(error, name, index) },
      error,
    })
    if (!this.names.has(name))
      return failed(new AppError('command.unknown', this.unknown(name), { where: 'execute' }))
    let args: unknown
    try {
      args = JSON.parse(argsJson)
    } catch {
      return failed(new AppError('input.malformed', `${name}: args are not JSON`))
    }
    const refused = scriptRefusal(this.o.registries, name, args, readOnly)
    if (refused !== undefined) return failed(refused)
    const split = splitDetail(name, args)
    if (split.isErr()) return failed(split.unwrapErr())
    const { args: callArgs, view } = split.unwrap()
    const call = await this.o.session.call(name, callArgs, { signal, onProgress, gesture })
    const shaped = this.shaper.shape(call, callArgs, view)
    const digest = call.digest
    if (shaped.result.isErr())
      return { ...failed(shaped.result.unwrapErr()), ...(digest === undefined ? {} : { digest }) }
    const value = shaped.result.unwrap().value
    const json = JSON.stringify(value ?? null)
    const jobId =
      call.kind === 'job' && isObj(value) && typeof value['jobId'] === 'string'
        ? value['jobId']
        : undefined
    return {
      reply: { ok: true, json },
      committed: !isRead(this.o.registries, name) && kindWrites(call.kind),
      ...(jobId === undefined ? {} : { jobId }),
      ...(digest === undefined ? {} : { digest }),
    }
  }
}

function kindWrites(kind: CallKind): boolean {
  return kind === 'command' || kind === 'job'
}

function callError(e: AppError, name: string, index: number): ScriptCallError {
  return {
    code: e.code,
    message: e.message,
    issues: e.issues,
    retryable: ERROR_CODES[e.code].retryable,
    call: name,
    index,
  }
}

function limitError(limit: string, message: string): AppError {
  return new AppError('script.limit', message, { where: 'execute', data: { limit } })
}

const okResult = <T>(v: T): AppResult<T> => Ok(v)
const errResult = (e: AppError): AppResult<never> => Err(e)

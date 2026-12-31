/**
 * What a handler may use besides its args: source, ids, clock and injected service ports.
 * Doc: docs/architecture/commands.md#command-definition
 *
 * Ports keep src/core headless: each process injects its own implementations.
 */
import type { ProjectDoc } from '../project/document'
import type { EntryPoint } from '../../shared/boundary'
import type { Library } from '../library/library'
import type { ProjectSession } from '../project/storage'
import type { EvaluationService } from '../design/evaluation'
import type { ToolpathCache } from '../toolpath/cache'
import type { PlanMetricsService } from '../plan/metrics'
import type { ModelMatchService } from '../design/model-match'
import type { OvercutService } from '../plan/overcut-service'
import type { KeptPrograms } from '../post/kept-programs'
import type { ExportFiles } from '../post/plan-export'
import type { JobHandle, WorkerPort } from './jobs'
import type { HistoryEntry } from './history'
import type { ApplyView } from './apply'
import type { HostPort } from '../project/lifecycle'
import type { Region2dPort } from '../geometry/2d/port'
import type { MachineService } from '../run/service'
import type { GcodeFiles } from '../run/gcode-file'
import type { SourceFiles } from '../design/import-source'
import type { Logger } from '../../shared/logging'
import type { AsyncAppResult, Option } from '../../shared/result'

/**
 * A per-session identity: one window, MCP session, CLI invocation or script run.
 * Doc: docs/architecture/commands.md#stale-writes
 */
export interface Source {
  readonly kind: EntryPoint['kind']
  readonly id: string
}

/** Stable map key of a source. */
export function sourceKey(s: Source): string {
  return `${s.kind}:${s.id}`
}

export function sameSource(a: Source, b: Source): boolean {
  return a.kind === b.kind && a.id === b.id
}

/** Generates ids for new records; deterministic in tests (`fakeIds` in testing.ts). */
export interface IdGenerator {
  next(prefix: string): string
}

/**
 * A new id of `ids` that `taken` does not hold: a record is never written over an existing one
 * under a repeated id (a deterministic generator restarted over a loaded document repeats ids; a
 * tool snapshot once replaced a part's stock snapshot that way, plans/archive/hardening-plan.md, plane-pocket row).
 */
export function freshId(ids: IdGenerator, prefix: string, taken: (id: string) => boolean): string {
  for (;;) {
    const id = ids.next(prefix)
    if (!taken(id)) return id
  }
}

/** Wall clock in epoch milliseconds; fake in tests. */
export interface Clock {
  now(): number
}

/** One-shot timers (debounce, timeouts); fake in tests. Doc: docs/architecture/workers.md */
export interface Timers {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

/**
 * Injected service ports.
 */
export interface Services {
  readonly workers: WorkerPort
  /** For what a command works around and so cannot return (docs/conventions/logging.md); absent = not logged. */
  readonly log?: Logger
  /**
   * Automatic part evaluation (docs/architecture/workers.md#automatic-evaluation-after-design-edits);
   * absent = no geometry warnings (`evaluation: 'pending'`) and `design.part.evaluate` fails.
   */
  readonly evaluations?: EvaluationService
  /** Toolpath cache of the project (docs/architecture/workers.md#toolpath-cache); absent = toolpath commands fail. */
  readonly toolpaths?: ToolpathCache
  /**
   * The truth's optimisation metrics (stock model SM-11, docs/architecture/stock-model.md#optimisation-metrics-sm-11);
   * absent = `plan.get` answers `truth: pending` and never sweeps.
   */
  readonly metrics?: PlanMetricsService
  /**
   * The overcut check's answers (docs/architecture/stock-model.md#overcut-check); absent (core
   * tests) = programs are not compared with the design.
   */
  readonly overcut?: OvercutService
  /**
   * The match of a part with its reference model
   * (docs/modes/reference-model.md#match-with-the-model); absent (core tests) = not compared.
   */
  readonly modelMatch?: ModelMatchService
  /**
   * The programs exported last, by exactly their inputs (alpha PF3,
   * docs/architecture/grbl.md#a-program-is-made-once-alpha-pf3); absent = every export makes its own.
   */
  readonly programs?: KeptPrograms
  /**
   * The Experimental setting (docs/conventions/ui.md#experimental): whether commands may make what
   * is not finished; absent = off. Only the user sets it.
   */
  readonly experimental?: () => boolean
  /** The shared library (docs/architecture/library.md#storage); absent = library commands fail. */
  readonly library?: Library
  /** Persistence of the open project (docs/architecture/persistence.md); absent in tests. */
  readonly project?: ProjectSession
  /**
   * The machine connection of the app instance (docs/modes/run-v0.1.md#commands-and-queries);
   * absent = run commands fail with `run.notConnected`.
   */
  readonly machine?: MachineService
  /**
   * Answers once the window this source is has handled what was pressed in it so far (DF1731,
   * docs/modes/run.md#stopped-before-its-first-line-df1731); undefined: it is no window.
   */
  readonly inputHeard?: (source: Source) => Promise<void> | undefined
  /**
   * Reads external gCode files for a run (DF93, docs/modes/run.md#run-an-external-g-code-file-df93);
   * absent = `run.job.start { file }` fails.
   */
  readonly gcodeFiles?: GcodeFiles
  /** Writes exported gCode files (docs/architecture/grbl.md#plan-export-command); absent = `plan.export` fails. */
  readonly exportFiles?: ExportFiles
  /**
   * Fingerprints the files imports link to (IM5, docs/modes/import.md#change-detection-and-update);
   * absent = imports record no fingerprint and every source's state is `unknown`.
   */
  readonly sourceFiles?: SourceFiles
  /** Installed fonts for text (docs/modes/text.md); absent = built-in and project fonts only. */
  readonly fonts?: FontCatalog
  /**
   * The app host, for the app-scope `project.*` lifecycle commands
   * (docs/architecture/llm-api.md#app-scope-and-project-scope); absent = they fail.
   */
  readonly host?: HostPort
  /**
   * The 2D port (offsets and booleans of shapes), loaded synchronously at host start
   * (docs/architecture/shapes.md#where-the-2d-layer-runs); absent = shape commands fail (K2).
   */
  readonly region2d?: Region2dPort
  /**
   * The app's version (`APP_VERSION`, src/shared/app-version.ts), for the gCode header's `Generator:` line
   * (docs/architecture/grbl.md#plan-export-command); absent (core tests) = `DFYOM` alone.
   */
  readonly appVersion?: string
}

/** An installed outline font (docs/modes/text.md#fonts-and-licences). */
export interface InstalledFont {
  /** `installed:<family>/<style>`. */
  readonly id: string
  /** "Arial Bold". */
  readonly name: string
}

/**
 * The fonts installed on this computer. Only listed fonts have a file: an id is looked up, never
 * taken as a path. Doc: docs/modes/text.md#reading-font-files
 */
export interface FontCatalog {
  list(): AsyncAppResult<readonly InstalledFont[]>
  /** The file and face of a listed font's id; undefined when it is not listed. */
  find(id: string): AsyncAppResult<{ readonly path: string; readonly face: number } | undefined>
}

export interface CommandContext {
  readonly source: Source
  readonly ids: IdGenerator
  readonly clock: Clock
  readonly services: Services
  /** `DispatchOptions.jogLease` (DF1514): the lease a window's held jog goes under. */
  readonly jogLease?: string
  /** `MachineService.startStops` when the command was asked for, before it waited (DF1731). */
  readonly startStops?: number
}

/** Progress of a job; `total` unknown for indeterminate work. */
export interface JobProgress {
  readonly done: number
  readonly total?: number
  readonly label?: string
}

/** Whether a job is paused, observable (workers park at their next step while it is). */
export interface PauseState {
  readonly paused: boolean
  /** Called on every pause and resume; returns the unsubscribe. */
  onChange(listener: (paused: boolean) => void): () => void
}

export interface JobContext extends CommandContext {
  /** The dispatcher's id of this job (what `{ jobId }` returned). */
  readonly jobId: string
  readonly signal: AbortSignal
  readonly progress: (p: JobProgress) => void
  /** Resolves when the job is not paused; rejects with an `AbortError` once aborted. */
  readonly checkpoint: () => Promise<void>
  /** Pass to `workers.run` so a pause also parks the worker mid-task. */
  readonly pause: PauseState
  /**
   * For jobs with the `handled` pause policy: how `job.pause`/`job.resume` act while the work can
   * be held (e.g. a feed hold during a probe cycle); returns the unregister. While none is
   * registered, `job.pause` fails `job.notPausable`. Doc: docs/architecture/commands.md#pausing-a-job
   */
  readonly onPause: (handler: PauseHandler) => () => void
  /**
   * For `handled` jobs: the work was held or released without `job.pause`/`job.resume` (a hold
   * the machine reports that DFYOM did not send: its hold button or safety door, DF82). The job's
   * state follows (`paused`/`running`, with the lifecycle event), so `job.resume` resumes it as
   * usual. A no-op for other policies or a finished job. Doc: docs/architecture/commands.md#pausing-a-job
   */
  readonly adoptPause: (paused: boolean) => void
  /**
   * `value` is the result as far as it matters: what is still done after it improves nothing the
   * caller waits for. The job runs on (`state: 'running'`, `job.get` carries `ready`), and an abort
   * from now on ends it with the handler's own `Ok`. Once per job.
   * Doc: docs/architecture/commands.md#ready-before-finished
   */
  readonly ready: (value: unknown) => void
  /**
   * Called with the document after every commit (undo and redo too), inside it: keep it short.
   * Returns the unsubscribe; the job's end unsubscribes too.
   */
  readonly onDocument: (listener: (doc: ProjectDoc) => void) => () => void
}

/** Holds and resumes a job's work (`JobContext.onPause`). */
export interface PauseHandler {
  /** Resolves once the work stands still; an `Err` leaves the job running. */
  hold(): AsyncAppResult<void>
  /** Resolves once the work continues. */
  resume(): AsyncAppResult<void>
}

/** The dispatcher's jobs, for `job.get` / `job.list`: running and the retained finished ones. */
export interface JobDirectory {
  get(jobId: string): Option<JobHandle>
  list(): readonly JobHandle[]
}

export interface QueryContext {
  readonly source: Source
  readonly services: Services
  /** Set by the dispatcher; absent when a query runs without one (tests). */
  readonly jobs?: JobDirectory
  /** The dispatcher's undo/redo stacks (`history.list`); absent without a dispatcher. */
  readonly history?: HistoryView
  /** The dispatcher's pending changes and apply jobs (`project.pending.get`); absent without one. */
  readonly apply?: ApplyView
}

/** Read-only view of a dispatcher's linear history (docs/architecture/commands.md#undo--redo). */
export interface HistoryView {
  /** Oldest first; the last entry is undone next. */
  readonly undoable: readonly HistoryEntry[]
  /** Oldest first; the last entry is redone next. */
  readonly redoable: readonly HistoryEntry[]
}

export const systemIds: IdGenerator = { next: (prefix) => `${prefix}-${crypto.randomUUID()}` }
export const systemClock: Clock = { now: () => Date.now() }
export const systemTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

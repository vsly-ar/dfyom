/**
 * The app host: what every mode (GUI, headless MCP, CLI) runs – project storage, the library,
 * the app-scope dispatcher, one runtime per open project (dispatcher, `EvaluationScheduler`,
 * `ToolpathCache`, `ExportFiles`, geometry prewarm) and the agent/window sessions.
 * Doc: docs/architecture/llm-api.md#processes-and-hosting
 *
 * No Electron import: the GUI adds windows and IPC, MCP and the CLI their framing.
 */
import { hostname } from 'node:os'
import { basename, join, resolve } from 'node:path'
import {
  AgentSession,
  SESSION_TOOLS,
  type SessionHost,
  type SessionInfo,
} from '../../core/agent/session'
import { ScriptSlots, type SandboxPort, type ScriptHost } from '../../core/agent/script'
import { buildAgentTools, type AgentTool } from '../../core/agent/tools'
import {
  sourceKey,
  type Clock,
  type FontCatalog,
  type IdGenerator,
  type Services,
  type Source,
  type Timers,
} from '../../core/commands/context'
import { createDispatcher, type Dispatcher } from '../../core/commands/dispatcher'
import type { WorkerPort } from '../../core/commands/jobs'
import type { StepOptions } from '../../core/design/part-at-step'
import { planStepCuts } from '../../core/plan/step-limits'
import type { Region2dPort } from '../../core/geometry/2d/port'
import type { PermissionPolicy } from '../../core/commands/permission'
import {
  createAppScopeRegistry,
  createMachineScopeRegistry,
  createProjectRegistry,
  type Registry,
} from '../../core/commands/registry'
import {
  createEvaluationScheduler,
  type EvaluationScheduler,
  type EvaluationSubject,
  type PartEvaluationState,
  type StepResult,
} from '../../core/design/evaluation'
import { Library } from '../../core/library/library'
import type { ExportFiles } from '../../core/post/plan-export'
import type { GcodeFiles } from '../../core/run/gcode-file'
import type { SourceFiles } from '../../core/design/import-source'
import { newProjectDoc, type UnitSystem } from '../../core/project/document'
import { INCOMPATIBLE_PROJECT, isIncompatibleProject } from '../../core/project/layout'
import type { HostPort, OpenedResult, OpenProjectInfo } from '../../core/project/lifecycle'
import {
  attachSession,
  resolveRecovery,
  type OpenedProject,
  type ProjectSession,
  type ProjectStorage,
} from '../../core/project/storage'
import { checkNoRunJob } from '../../core/run/commands'
import { followLibrary } from '../../core/run/live-machine'
import { followPlans } from '../../core/run/z-confirmed'
import type { MachineService } from '../../core/run/service'
import { createKeptPrograms } from '../../core/post/kept-programs'
import { createToolpathCache } from '../../core/toolpath/cache'
import {
  referenceCompareView,
  referenceSection,
  stlMesh,
  stockInProcessTask,
  planMetricsTask,
  planOvercutTask,
  referenceCompare,
  type CompareViewOutput,
  type SectionOutput,
  type StlMesh,
} from '../../core/workers/tasks'
import { fitOptions, storedPlacement } from '../../core/design/reference-find'
import type { Vec2 } from '../../core/geometry/model'
import { machinedDoc } from '../../core/plan/left-out'
import {
  InProcessStockCache,
  planInProcessStock,
  type InProcessStockView,
} from '../../core/plan/in-process-stock-view'
import type { CutToolpathEntry } from '../../core/plan/in-process-stock'
import {
  createPlanMetricsService,
  planMetricsWait,
  type PlanMetrics,
} from '../../core/plan/metrics'
import { createModelMatchService } from '../../core/design/model-match'
import { createOvercutService } from '../../core/plan/overcut-service'
import { ghostMatrix } from '../../core/design/reference'
import type { ReferenceDTO } from '../../core/design/reference.dto'
import { APP_ID } from '../../shared/identity'
import type { ErrorReporter } from '../../shared/boundary'
import type { AppError } from '../../shared/errors/app-error'
import type { Logger } from '../../shared/logging'
import {
  Err,
  fail,
  None,
  Ok,
  Some,
  type AppResult,
  type AsyncAppResult,
  type Option,
} from '../../shared/result'
import { createFsLibraryStorage } from '../library/fs-storage'
import { canonicalPath, nodeFs, samePath } from '../persistence/fs'
import { createProjectStorage } from '../persistence/storage'
import { listInstances } from './discovery'

export interface AppHostOptions {
  /** `<appData>`: Electron's `userData`, or `--data-dir` headless. */
  readonly appData: string
  readonly appVersion: string
  /** This instance (log `instance`, lock owner, discovery file name). */
  readonly instanceId: string
  readonly log: Logger
  /** Boundary reporter of every session call (logs each error once). */
  readonly report: ErrorReporter
  /** The app-wide compute pool (`prewarm` hides the geometry worker's cold start). */
  readonly workers: WorkerPort & { prewarm?(lane: 'geometry' | 'toolpath'): void }
  /** The instance's machine connection (`services.machine` of every project). */
  readonly machine?: MachineService
  readonly exportFiles?: ExportFiles
  /** Reads external gCode files for a run (DF93); absent = `run.job.start { file }` fails. */
  readonly gcodeFiles?: GcodeFiles
  /** Fingerprints linked import sources (IM5); absent = their state is unknown. */
  readonly sourceFiles?: SourceFiles
  /** The installed fonts of every project's texts. */
  readonly fonts?: FontCatalog
  /** The 2D port of the instance (`services.region2d` of every project). */
  readonly region2d?: Region2dPort
  /**
   * DF1157: setups are trusted, what is not in one is air (the app setting, read at every call);
   * absent: not. Doc: docs/modes/safe-links.md#nothing-but-the-setup-df1157
   */
  readonly trustSetup?: () => boolean
  /** A window's sign of life (`Services.inputHeard`); absent: no windows. */
  readonly inputHeard?: NonNullable<Services['inputHeard']>
  /** The Experimental setting, read at every call (`Services.experimental`); absent: off. */
  readonly experimental?: () => boolean
  /** Defaults: storage under `appData`, library under `<appData>/library`. */
  readonly storage?: ProjectStorage
  readonly library?: Library
  readonly policy?: PermissionPolicy
  readonly ids?: IdGenerator
  readonly clock?: Clock
  readonly timers?: Timers
  /** Evaluation debounce (tests). */
  readonly evaluationDebounceMs?: number
  /**
   * `host.tools` is made when first read, not at the start: it takes about a second, and most CLI
   * commands never read it (docs/architecture/llm-api.md#cli-start).
   */
  readonly toolsOnDemand?: boolean
  /** Code mode's script sandbox (llm-api.md#scripts); absent: `execute` is unavailable. */
  readonly sandbox?: SandboxPort
}

/** The source of the host's own dispatches (aborting jobs on close, following the library). */
export const HOST_SOURCE: Source = { kind: 'system', id: 'host' }

interface ProjectRuntime {
  readonly key: string
  readonly session: ProjectSession
  readonly dispatcher: Dispatcher
  readonly scheduler: EvaluationScheduler
  readonly detach: () => void
  /** The in-process stock solids last made for its windows (C5, SM-5). */
  readonly inProcessStocks: InProcessStockCache
  /** The dispatcher's services (SM-11's metrics read the toolpath cache and the truth's). */
  readonly services: Services
  /** Revision of the last save (or of the open, if it had no unsaved changes); -1 = none. */
  clean: number
}

/**
 * Unsaved changes: the storage's flag lags behind by the working-folder debounce, so a revision
 * after the last save counts too.
 */
function isDirty(rt: ProjectRuntime): boolean {
  return rt.session.dirty || rt.dispatcher.revision !== rt.clean
}

/** A window's request for a part at a step (`PartStepRequest`). */
export interface StepAsk extends Omit<StepOptions, 'warmUp' | 'limits'> {
  readonly warmUp?: readonly (readonly string[])[]
  /** The plan's row whose step it is (DF1401). */
  readonly at?: string
}

export interface AppHost extends SessionHost, HostPort {
  readonly instanceId: string
  readonly appData: string
  readonly library: Library
  /** Every agent tool (both registries and the session tools). */
  readonly tools: readonly AgentTool[]
  /** Manual machine control without a project (DF80, llm-api.md#machine-scope-df80). */
  readonly machineScope: { readonly dispatcher: Dispatcher; readonly registry: Registry }
  /** A new session for an MCP connection, CLI run or window. */
  openSession(source: Source, client?: string): AgentSession
  /** A unique source id for a transport: `stdio-1`, `http-2`, … */
  nextSourceId(prefix: string): string
  /** Sessions currently attached (all kinds). */
  sessions(): readonly SessionInfo[]
  /** Code mode: the sandbox and the instance's script slots; undefined without a sandbox. */
  readonly scripts: ScriptHost | undefined
  /** Stops the running script of a session (the indicator's Stop); false when none runs. */
  stopScript(source: Source): boolean
  /** Called whenever a session starts, ends or changes its binding. Returns the unsubscribe. */
  onSessions(listener: (sessions: readonly SessionInfo[]) => void): () => void
  /** Called after a project was opened, created or restored, with the source that did it. */
  onProjectOpened(listener: (key: string, source: Source) => void): () => void
  /**
   * The key of `file` if it is already open in this instance, else undefined (the GUI's window
   * choice for Open: docs/conventions/ui.md#project-files).
   */
  openKey(file: string): Promise<string | undefined>
  /** Called after a project runtime started or stopped (windows re-follow their project). */
  onProjectsChanged(listener: () => void): () => void
  /**
   * Called with a project's file after it was opened or restored from a file, or saved (Save as
   * included), by any source: the recent projects (DF114, docs/conventions/ui.md#project-files).
   */
  onProjectFile(listener: (file: string) => void): () => void
  /**
   * A part's evaluation in the project's current document, for the window mesh push (renderer
   * only, not an agent capability: docs/architecture/overview.md#ipc). Undefined without the project.
   */
  evaluation(key: string, partId: string): PartEvaluationState | undefined
  /** The project's part evaluations may have changed (`evaluation` reads them). Returns the unsubscribe. */
  onEvaluation(key: string, listener: (partId: string) => void): () => void
  /**
   * The evaluation of a plan's part (its design snapshot with plan-only edits: the snapshot scene,
   * docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene), with the part's id, for the
   * window push. Undefined without the project or the plan.
   */
  planEvaluation(
    key: string,
    planId: string,
  ): { readonly partId: string; readonly state: PartEvaluationState } | undefined
  /**
   * A part or a plan's part with only `operationIds` cut (docs/architecture/workers.md#parts-at-a-step);
   * undefined: no such project.
   */
  partAtStep(
    key: string,
    subject: EvaluationSubject,
    operationIds: readonly string[],
    opts: StepAsk,
  ): AsyncAppResult<StepResult> | undefined
  /** A plan's part evaluation may have changed (`planEvaluation` reads it). Returns the unsubscribe. */
  onPlanEvaluation(key: string, listener: (planId: string) => void): () => void
  /**
   * The triangles of a reference's stored asset for the window's ghost (task R3: window plumbing
   * like the mesh push, not an agent capability), read by the worker
   * (docs/modes/reference-model.md#ghost-mesh-task-r3). `input.malformed` (rule
   * `unknownReference`) without the project or the reference.
   */
  referenceMesh(key: string, referenceId: string): AsyncAppResult<StlMesh>
  /**
   * A reference's section by `w = level` after `matrix` (source → face frame), in the worker (U3);
   * with `fit` also its fitted loops (DF60).
   */
  referenceSection(
    key: string,
    referenceId: string,
    matrix: readonly number[],
    level: number,
    fit?: boolean,
  ): AsyncAppResult<SectionOutput>
  /**
   * The compare overlay's signed distances for the part mesh `positions` and the missing pieces
   * of the worker's last compare of that mesh at `threshold` (DF60 P5, window plumbing).
   */
  referenceCompareView(
    key: string,
    referenceId: string,
    positions: Float32Array,
    threshold: number,
  ): AsyncAppResult<CompareViewOutput>
  /**
   * A plan's in-process stock for the window's scene (cut-state C5, stock model SM-5: swept and
   * meshed by the compute worker, the last few solids kept per project); null when there is
   * nothing to draw. `zeros`: the setups' work zeros as the window knows them; `through`: the
   * stock after that plan operation (SM-10e).
   */
  inProcessStock(
    key: string,
    planId: string,
    zeros?: Readonly<Record<string, Vec2>>,
    through?: string,
  ): AsyncAppResult<InProcessStockView | null>
  /**
   * A plan's optimisation metrics (stock model SM-11): `plan.get`'s `metrics`, waiting for the
   * truth's sweep (`plan.metrics` in the compute worker, kept by the project's metrics service).
   */
  planMetrics(key: string, planId: string): AsyncAppResult<PlanMetrics | null>
  /**
   * Stdin end, app quit: abort jobs and close every project (unsaved changes stay recoverable).
   * Returns the projects that had unsaved changes.
   */
  shutdown(): Promise<readonly OpenProjectInfo[]>
}

/** Opens the library (`<appData>/library`) unless given, and builds the host. */
export async function createAppHost(o: AppHostOptions): AsyncAppResult<AppHost> {
  let library = o.library
  if (library === undefined) {
    const storage = await createFsLibraryStorage(join(o.appData, 'library'))
    if (storage.isErr()) return Err(storage.unwrapErr().withContext('createAppHost'))
    const opened = await Library.open(storage.unwrap())
    if (opened.isErr()) return Err(opened.unwrapErr().withContext('createAppHost'))
    library = opened.unwrap()
  }
  const app = createAppScopeRegistry()
  const project = createProjectRegistry()
  const machine = createMachineScopeRegistry()
  if (app.isErr()) return app
  if (project.isErr()) return project
  if (machine.isErr()) return machine
  const registries = { app: app.unwrap(), project: project.unwrap() }
  const host = new Host(o, library, registries, machine.unwrap())
  if (o.toolsOnDemand !== true) {
    const tools = host.makeTools()
    if (tools.isErr()) return Err(tools.unwrapErr())
  }
  return Ok(host)
}

class Host implements AppHost {
  readonly instanceId: string
  readonly appData: string
  readonly app: Dispatcher
  readonly machineScope: { readonly dispatcher: Dispatcher; readonly registry: Registry }
  private readonly storage: ProjectStorage
  private readonly runtimes = new Map<string, ProjectRuntime>()
  private readonly attached = new Map<string, SessionInfo>()
  /** Live sessions by source key (the indicator's Stop reaches their script). */
  private readonly live = new Map<string, AgentSession>()
  readonly scripts: ScriptHost | undefined
  private readonly sessionListeners = new Set<(s: readonly SessionInfo[]) => void>()
  private readonly openListeners = new Set<(key: string, source: Source) => void>()
  private readonly counters = new Map<string, number>()
  private readonly log: Logger
  private prewarmed = false
  private closing: Promise<readonly OpenProjectInfo[]> | undefined
  private readonly changeListeners = new Set<() => void>()
  private readonly fileListeners = new Set<(file: string) => void>()

  constructor(
    private readonly o: AppHostOptions,
    readonly library: Library,
    readonly registries: { readonly app: Registry; readonly project: Registry },
    machineRegistry: Registry,
  ) {
    this.instanceId = o.instanceId
    this.appData = o.appData
    this.scripts =
      o.sandbox === undefined ? undefined : { sandbox: o.sandbox, slots: new ScriptSlots() }
    this.log = o.log.child({ scope: 'host' })
    this.storage =
      o.storage ??
      createProjectStorage({
        appData: o.appData,
        appVersion: o.appVersion,
        owner: { instanceId: o.instanceId, pid: process.pid, host: hostname() },
        log: o.log,
      })
    this.app = createDispatcher({
      registry: registries.app,
      doc: newProjectDoc({ name: 'app', unitSystem: 'mm' }),
      services: {
        workers: o.workers,
        library,
        host: this,
        ...(o.experimental === undefined ? {} : { experimental: o.experimental }),
      },
      ...this.common(),
    })
    // Manual machine control without a project (hardening DF80): the instance's one connection
    // on its own dispatcher (docs/architecture/llm-api.md#machine-scope-df80)
    this.machineScope = {
      registry: machineRegistry,
      dispatcher: createDispatcher({
        registry: machineRegistry,
        doc: newProjectDoc({ name: 'machine', unitSystem: 'mm' }),
        services: {
          workers: o.workers,
          library,
          ...(o.machine === undefined ? {} : { machine: o.machine }),
          ...(o.inputHeard === undefined ? {} : { inputHeard: o.inputHeard }),
          ...(o.gcodeFiles === undefined ? {} : { gcodeFiles: o.gcodeFiles }),
        },
        ...this.common(),
      }),
    }
    // DF1229: the connection follows edits of its library machine
    if (o.machine !== undefined) followLibrary(library, o.machine)
    // Draft plans follow library changes on the next Apply of each project: a changed library
    // item a draft plan copies is pending there (docs/architecture/apply.md#apply-hooks).
  }

  private madeTools: readonly AgentTool[] | undefined

  makeTools(): AppResult<readonly AgentTool[]> {
    if (this.madeTools !== undefined) return Ok(this.madeTools)
    return buildAgentTools(this.registries, SESSION_TOOLS).map((t) => (this.madeTools = t))
  }

  get tools(): readonly AgentTool[] {
    const tools = this.makeTools()
    // a schema that is no JSON schema: a bug, found by the test that makes every tool
    if (tools.isErr()) throw tools.unwrapErr()
    return tools.unwrap()
  }

  private common() {
    return {
      ...(this.o.ids === undefined ? {} : { ids: this.o.ids }),
      ...(this.o.clock === undefined ? {} : { clock: this.o.clock }),
      ...(this.o.policy === undefined ? {} : { policy: this.o.policy }),
      onListenerError: (e: AppError) =>
        this.o.report(e, { kind: 'system', name: 'actionLog.listener' }),
    }
  }

  // --- SessionHost -------------------------------------------------------------------------

  project(key: string): Option<Dispatcher> {
    const rt = this.runtimes.get(key)
    return rt === undefined ? None : Some(rt.dispatcher)
  }

  sessionChanged(info: SessionInfo, ended = false): void {
    const k = sourceKey(info.source)
    if (ended) {
      this.attached.delete(k)
      this.live.delete(k)
    } else this.attached.set(k, info)
    this.notifySessions()
  }

  private notifySessions(): void {
    const all = this.sessions()
    for (const l of [...this.sessionListeners]) l(all)
  }

  openSession(source: Source, client?: string): AgentSession {
    const session = new AgentSession(this, {
      source,
      ...(client === undefined ? {} : { client }),
      report: this.o.report,
      ...(this.o.timers === undefined ? {} : { timers: this.o.timers }),
    })
    this.live.set(sourceKey(source), session)
    return session
  }

  stopScript(source: Source): boolean {
    return this.live.get(sourceKey(source))?.stopScript() ?? false
  }

  nextSourceId(prefix: string): string {
    const n = (this.counters.get(prefix) ?? 0) + 1
    this.counters.set(prefix, n)
    return `${prefix}-${n}`
  }

  sessions(): readonly SessionInfo[] {
    return [...this.attached.values()]
  }

  onSessions(listener: (s: readonly SessionInfo[]) => void): () => void {
    this.sessionListeners.add(listener)
    return () => void this.sessionListeners.delete(listener)
  }

  onProjectOpened(listener: (key: string, source: Source) => void): () => void {
    this.openListeners.add(listener)
    return () => void this.openListeners.delete(listener)
  }

  // --- HostPort ----------------------------------------------------------------------------

  async create(
    init: Parameters<HostPort['create']>[0],
    source: Source,
  ): AsyncAppResult<OpenedResult> {
    const created = await this.storage.create(newProjectDoc(init))
    if (created.isErr()) return Err(created.unwrapErr())
    return Ok(this.start(created.unwrap(), source))
  }

  async open(
    file: string,
    source: Source,
    reset = false,
  ): AsyncAppResult<OpenedResult & { alreadyOpen: boolean }> {
    const where = 'host.open'
    const already = await this.findOpen(file)
    if (already !== undefined)
      return Ok({ key: already.key, revision: already.dispatcher.revision, alreadyOpen: true })
    // PW4: with `reset`, plans of an earlier version are reset (the rest of the file loads)
    const opened = await this.storage.open(file, reset ? { resetPlans: true } : {})
    if (opened.isErr()) {
      const e = opened.unwrapErr()
      if (reset && isIncompatibleProject(e)) return this.resetFile(file, e, source)
      return Err(await this.withConnectHint(e))
    }
    const outcome = opened.unwrap()
    if (outcome.kind === 'recoverable') {
      const r = outcome.recoverable
      return fail(
        'persist.recovery',
        'the project has unsaved changes from an earlier session; restore or discard them with project.recovery.resolve',
        {
          where,
          data: { key: r.key, file: r.filePath, workingRevision: r.workingRevision },
        },
      )
    }
    const project = outcome.project
    if (project.resetPlans !== undefined && project.resetPlans.length > 0) {
      // the reset plans are written at once (the file before them stays in the save history)
      const saved = await project.session.save(project.doc, { target: file, confirm: true })
      if (saved.isErr()) {
        await this.storage.close(project.session.key)
        return Err(saved.unwrapErr().withContext('host.resetPlans', { file }))
      }
      this.o.log.warn(
        { file, key: project.session.key, plans: project.resetPlans },
        'incompatible plans reset',
      )
    }
    const dropped = project.roughingDropped ?? []
    if (dropped.length > 0)
      this.o.log.warn(
        { file, key: project.session.key, parts: dropped },
        'design roughing dropped (roughing is a Plan pass now)',
      )
    return Ok({
      ...this.start(project, source),
      alreadyOpen: false,
      ...(dropped.length > 0 ? { roughingDropped: dropped } : {}),
    })
  }

  /**
   * Pre-alpha reset (hardening B6): replaces a file whose data no longer loads with a new, empty
   * project of the same name and unit system (Save As over it, confirmed by the caller), then
   * opens it. docs/architecture/persistence.md#open
   */
  private async resetFile(
    file: string,
    failed: AppError,
    source: Source,
  ): AsyncAppResult<OpenedResult & { alreadyOpen: boolean }> {
    const old = failed.frames.find((f) => f.where === INCOMPATIBLE_PROJECT)?.data ?? {}
    const oldName = typeof old['name'] === 'string' ? old['name'].trim().slice(0, 200) : ''
    const name = oldName === '' ? basename(file).replace(/\.dfyom$/i, '') || 'Untitled' : oldName
    const unitSystem: UnitSystem = old['unitSystem'] === 'inch' ? 'inch' : 'mm'
    const created = await this.storage.create(newProjectDoc({ name, unitSystem }))
    if (created.isErr()) return Err(created.unwrapErr().withContext('host.reset', { file }))
    const project = created.unwrap()
    const saved = await project.session.save(project.doc, { target: file, confirm: true })
    if (saved.isErr()) {
      await this.storage.close(project.session.key)
      return Err(saved.unwrapErr().withContext('host.reset', { file }))
    }
    this.o.log.warn(
      { file, key: project.session.key, err: failed.toJSON() },
      'incompatible project file reset',
    )
    return Ok({ ...this.start(project, source), alreadyOpen: false })
  }

  async openKey(file: string): Promise<string | undefined> {
    return (await this.findOpen(file))?.key
  }

  /** A file already open in this instance (the storage would answer `persist.locked`). */
  private async findOpen(file: string): Promise<ProjectRuntime | undefined> {
    let canonical: string
    try {
      canonical = await canonicalPath(nodeFs, resolve(file))
    } catch {
      return undefined // the storage reports the real error
    }
    for (const rt of this.runtimes.values())
      if (rt.session.filePath !== null && samePath(rt.session.filePath, canonical)) return rt
    return undefined
  }

  /** `persist.locked`: the holder's id and, if it serves HTTP, how to attach to it (decision 5). */
  private async withConnectHint(e: AppError) {
    if (e.code !== 'persist.locked') return e
    const holder = e.frames.map((f) => f.data?.['holder']).find((h) => typeof h === 'string') as
      string | undefined
    if (holder === undefined) return e
    const live = await listInstances(this.appData).catch(() => [])
    const serves = live.some((r) => r.instanceId === holder)
    return e.withContext('project.open', {
      holder,
      ...(serves ? { connect: `${APP_ID} mcp --connect ${holder}` } : {}),
    })
  }

  async close(key: string, confirm: boolean): AsyncAppResult<void> {
    const where = 'project.close'
    const rt = this.runtimes.get(key)
    if (rt === undefined)
      return fail('input.malformed', `no open project ${key}`, {
        where,
        issues: [{ path: ['key'], rule: 'unknownProject', message: 'see project.list' }],
      })
    const refused = this.refuseClose(rt, confirm)
    if (refused !== undefined) return refused
    // Refuse new dispatches and drain the queue, then check again: an edit queued meanwhile
    // must not slip past the unsaved-changes confirmation.
    await rt.dispatcher.suspend()
    const late = this.refuseClose(rt, confirm)
    if (late !== undefined) {
      rt.dispatcher.resume()
      return late
    }
    return this.stop(rt)
  }

  private refuseClose(rt: ProjectRuntime, confirm: boolean) {
    const busy = checkNoRunJob(rt.dispatcher.jobs)
    if (busy.isErr()) return busy
    if (isDirty(rt) && !confirm)
      return fail('input.malformed', 'the project has unsaved changes', {
        where: 'project.close',
        issues: [
          {
            path: ['confirm'],
            rule: 'unsavedChanges',
            message: 'save first, or set confirm: true to close (the changes stay recoverable)',
          },
        ],
      })
    return undefined
  }

  list(): readonly OpenProjectInfo[] {
    return [...this.runtimes.values()].map((rt) => ({
      key: rt.key,
      projectId: rt.session.projectId,
      file: rt.session.filePath,
      name: rt.dispatcher.doc.name,
      dirty: isDirty(rt),
      revision: rt.dispatcher.revision,
      sources: [...this.attached.values()]
        .filter((s) => s.key === rt.key)
        .map((s) => ({
          source: sourceKey(s.source),
          ...(s.client === undefined ? {} : { client: s.client }),
        })),
    }))
  }

  listRecovery() {
    return this.storage.listRecoverable()
  }

  async resolveRecovery(
    args: Parameters<HostPort['resolveRecovery']>[0],
    source: Source,
  ): AsyncAppResult<OpenedResult | undefined> {
    const r = await resolveRecovery(this.storage, args)
    if (r.isErr()) return Err(r.unwrapErr())
    const opened = r.unwrap()
    return Ok(opened === undefined ? undefined : this.start(opened, source))
  }

  // --- runtimes ----------------------------------------------------------------------------

  /** Wires an opened project: dispatcher with every service, working folder, evaluations. */
  private start(opened: OpenedProject, source: Source): OpenedResult {
    const { session } = opened
    const scheduler = createEvaluationScheduler({
      workers: this.o.workers,
      log: this.o.log,
      ...(this.o.region2d === undefined ? {} : { region2d: this.o.region2d }),
      ...(this.o.timers === undefined ? {} : { timers: this.o.timers }),
      ...(this.o.clock === undefined ? {} : { clock: this.o.clock }),
      ...(this.o.evaluationDebounceMs === undefined
        ? {}
        : { debounceMs: this.o.evaluationDebounceMs }),
    })
    const services: Services = {
      workers: this.o.workers,
      log: this.o.log,
      evaluations: scheduler,
      toolpaths: createToolpathCache(undefined, this.o.trustSetup),
      programs: createKeptPrograms(),
      // SM-11: the truth's metrics, swept in the compute worker, kept by input key
      metrics: createPlanMetricsService((input) =>
        this.o.workers.run(planMetricsTask, input, {
          signal: new AbortController().signal,
          progress: () => undefined,
        }),
      ),
      overcut: createOvercutService((input, signal) =>
        this.o.workers.run(planOvercutTask, input, { signal, progress: () => undefined }),
      ),
      modelMatch: createModelMatchService((input, signal) =>
        this.o.workers.run(referenceCompare, input, { signal, progress: () => undefined }),
      ),
      library: this.library,
      ...(this.o.experimental === undefined ? {} : { experimental: this.o.experimental }),
      project: session,
      ...(this.o.machine === undefined ? {} : { machine: this.o.machine }),
      ...(this.o.inputHeard === undefined ? {} : { inputHeard: this.o.inputHeard }),
      ...(this.o.exportFiles === undefined ? {} : { exportFiles: this.o.exportFiles }),
      ...(this.o.gcodeFiles === undefined ? {} : { gcodeFiles: this.o.gcodeFiles }),
      ...(this.o.sourceFiles === undefined ? {} : { sourceFiles: this.o.sourceFiles }),
      ...(this.o.fonts === undefined ? {} : { fonts: this.o.fonts }),
      ...(this.o.region2d === undefined ? {} : { region2d: this.o.region2d }),
      appVersion: this.o.appVersion,
    }
    const dispatcher = createDispatcher({
      registry: this.registries.project,
      doc: opened.doc,
      revision: opened.revision,
      services,
      ...this.common(),
    })
    const detachSession = attachSession(dispatcher, session)
    const rt: ProjectRuntime = {
      key: session.key,
      session,
      dispatcher,
      scheduler,
      detach: () => {
        detachSession()
        stopSaves()
        unfollow?.()
      },
      inProcessStocks: new InProcessStockCache(),
      services,
      clean: session.dirty ? -1 : dispatcher.revision,
    }
    // DF1675: a confirmed Z0 is of the plan as it was
    const unfollow =
      this.o.machine === undefined ? undefined : followPlans(dispatcher, this.o.machine)
    const stopSaves = dispatcher.log.subscribe({ names: ['project.save'] }, (e) => {
      if (e.type !== 'command' || !e.outcome.ok) return
      rt.clean = e.revision
      this.fileChanged(session.filePath)
    })
    scheduler.attach(dispatcher)
    if (!this.prewarmed) {
      this.prewarmed = true
      this.o.workers.prewarm?.('geometry')
    }
    this.runtimes.set(session.key, rt)
    this.log.info(
      { key: session.key, project: session.projectId, source },
      'project runtime started',
    )
    for (const l of [...this.openListeners]) l(session.key, source)
    for (const l of [...this.changeListeners]) l()
    this.fileChanged(session.filePath)
    return { key: session.key, revision: dispatcher.revision }
  }

  /** Aborts the project's jobs, stops evaluations, releases storage (unsaved stays recoverable). */
  private async stop(rt: ProjectRuntime): AsyncAppResult<void> {
    await rt.dispatcher.suspend() // queued commands finish (and are flushed) first
    this.runtimes.delete(rt.key)
    const running = rt.dispatcher.jobs.list().filter((j) => j.state !== 'finished')
    for (const j of running) await rt.dispatcher.dispatch('job.abort', { jobId: j.id }, HOST_SOURCE)
    await Promise.all(running.map((j) => j.result))
    rt.scheduler.close()
    const closed = await this.storage.close(rt.key)
    rt.detach()
    // Bound sessions notice on their next call (`AgentSession.boundKey`); the list is current now.
    for (const [k, s] of this.attached)
      if (s.key === rt.key)
        this.attached.set(k, {
          source: s.source,
          ...(s.client === undefined ? {} : { client: s.client }),
        })
    this.notifySessions()
    for (const l of [...this.changeListeners]) l()
    this.log.info({ key: rt.key }, 'project runtime stopped')
    return closed
  }

  async shutdown(): Promise<readonly OpenProjectInfo[]> {
    if (this.closing !== undefined) return this.closing
    this.closing = (async () => {
      const unsaved = this.list().filter((p) => p.dirty)
      for (const rt of [...this.runtimes.values()]) {
        const r = await this.stop(rt)
        if (r.isErr()) this.o.report(r.unwrapErr(), { kind: 'system', name: 'host.shutdown' })
      }
      return unsaved
    })()
    return this.closing
  }

  evaluation(key: string, partId: string): PartEvaluationState | undefined {
    const rt = this.runtimes.get(key)
    if (rt === undefined || !Object.hasOwn(rt.dispatcher.doc.parts, partId)) return undefined
    return rt.scheduler.state(rt.dispatcher.doc, partId)
  }

  onEvaluation(key: string, listener: (partId: string) => void): () => void {
    const rt = this.runtimes.get(key)
    return rt === undefined ? () => {} : rt.scheduler.onChange(listener)
  }

  planEvaluation(
    key: string,
    planId: string,
  ): { readonly partId: string; readonly state: PartEvaluationState } | undefined {
    const rt = this.runtimes.get(key)
    const doc = rt?.dispatcher.doc
    if (rt === undefined || doc === undefined || !Object.hasOwn(doc.plans, planId)) return undefined
    return { partId: doc.plans[planId]!.design.partId, state: rt.scheduler.planState(doc, planId) }
  }

  partAtStep(
    key: string,
    subject: EvaluationSubject,
    operationIds: readonly string[],
    { warmUp = [], at, ...opts }: StepAsk,
  ): AsyncAppResult<StepResult> | undefined {
    const rt = this.runtimes.get(key)
    if (rt === undefined) return undefined
    // DF1401: a row of a plan is cut as far as its tiles and tools go
    const cuts =
      at === undefined || subject.kind !== 'plan'
        ? undefined
        : planStepCuts(rt.dispatcher.doc, subject.id, at, rt.services)
    if (cuts === undefined)
      return rt.scheduler.partAtStep(subject, operationIds, {
        ...opts,
        warmUp: warmUp.map((ids) => ({ operationIds: ids })),
      })
    const [{ operationIds: ids, limits = [] }, ...next] = cuts
    return rt.scheduler.partAtStep(subject, ids, { ...opts, limits, warmUp: next })
  }

  onPlanEvaluation(key: string, listener: (planId: string) => void): () => void {
    const rt = this.runtimes.get(key)
    return rt === undefined ? () => {} : rt.scheduler.onPlanChange(listener)
  }

  async referenceMesh(key: string, referenceId: string): AsyncAppResult<StlMesh> {
    const where = 'reference.mesh'
    const found = this.referenceFile(key, referenceId, where)
    if (found.isErr()) return Err(found.unwrapErr())
    const { file, triangles } = found.unwrap()
    const r = await this.o.workers.run(
      stlMesh,
      { path: file, triangles },
      { signal: new AbortController().signal, progress: () => undefined },
    )
    return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId })) : r
  }

  async referenceSection(
    key: string,
    referenceId: string,
    matrix: readonly number[],
    level: number,
    fit = false,
  ): AsyncAppResult<SectionOutput> {
    const where = 'reference.section'
    const found = this.referenceFile(key, referenceId, where)
    if (found.isErr()) return Err(found.unwrapErr())
    const { file, triangles } = found.unwrap()
    const r = await this.o.workers.run(
      referenceSection,
      {
        path: file,
        triangles,
        matrix: [...matrix],
        level,
        ...(fit ? { fit: fitOptions({}) } : {}),
      },
      { signal: new AbortController().signal, progress: () => undefined },
    )
    return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId })) : r
  }

  /**
   * The compare overlay's view of the part mesh `positions` (DF60 P5): signed distances to the
   * reference placed as its record says, and the missing pieces of the worker's last compare of
   * this mesh at `threshold` (docs/modes/reference-tools.md#overlay-ui).
   */
  async referenceCompareView(
    key: string,
    referenceId: string,
    positions: Float32Array,
    threshold: number,
  ): AsyncAppResult<CompareViewOutput> {
    const where = 'reference.compareView'
    const found = this.referenceFile(key, referenceId, where)
    if (found.isErr()) return Err(found.unwrapErr())
    const { file, triangles, ref } = found.unwrap()
    const placement = storedPlacement(ref, where)
    if (placement.isErr()) return Err(placement.unwrapErr())
    const r = await this.o.workers.run(
      referenceCompareView,
      {
        path: file,
        triangles,
        matrix: ghostMatrix(ref.asset.bounds, placement.unwrap()),
        positions,
        threshold,
      },
      { signal: new AbortController().signal, progress: () => undefined },
    )
    return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId })) : r
  }

  async inProcessStock(
    key: string,
    planId: string,
    zeros?: Readonly<Record<string, Vec2>>,
    through?: string,
  ): AsyncAppResult<InProcessStockView | null> {
    const where = 'stock.inProcess'
    const rt = this.runtimes.get(key)
    if (rt === undefined) return fail('input.malformed', 'the project is not open', { where })
    const d = rt.dispatcher
    const r = await planInProcessStock({
      doc: machinedDoc(d.doc, planId, rt.services),
      planId,
      zeros,
      through,
      region2d: this.o.region2d,
      toolpathOf: (planOperationId) => {
        const got = d.query('plan.toolpath.get', { planId, planOperationId }, HOST_SOURCE)
        return got.isOk() ? (got.unwrap().value as CutToolpathEntry) : undefined
      },
      run: (input) =>
        this.o.workers.run(stockInProcessTask, input, {
          signal: new AbortController().signal,
          progress: () => undefined,
        }),
      cache: rt.inProcessStocks,
    })
    return r.isErr() ? Err(r.unwrapErr().withContext(where, { planId })) : r
  }

  async planMetrics(key: string, planId: string): AsyncAppResult<PlanMetrics | null> {
    const where = 'plan.metrics'
    const rt = this.runtimes.get(key)
    if (rt === undefined) return fail('input.malformed', 'the project is not open', { where })
    const r = await planMetricsWait(rt.dispatcher.doc, planId, rt.services)
    return r.isErr() ? Err(r.unwrapErr().withContext(where, { planId })) : r
  }

  /** The stored STL of a reference of the project `key`, and its triangle count. */
  private referenceFile(
    key: string,
    referenceId: string,
    where: string,
  ): AppResult<{ file: string; triangles: number; ref: ReferenceDTO }> {
    const rt = this.runtimes.get(key)
    const refs = rt?.dispatcher.doc.references
    const ref =
      refs !== undefined && Object.hasOwn(refs, referenceId) ? refs[referenceId] : undefined
    if (rt === undefined || ref === undefined)
      return fail('input.malformed', `reference ${referenceId} is not in this project`, {
        issues: [{ path: ['referenceId'], rule: 'unknownReference', message: 'no such reference' }],
        where,
      })
    const file = rt.session.assetFile(ref.asset.path)
    if (file.isErr()) return Err(file.unwrapErr().withContext(where))
    return Ok({ file: file.unwrap(), triangles: ref.asset.triangles, ref })
  }

  onProjectsChanged(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => void this.changeListeners.delete(listener)
  }

  onProjectFile(listener: (file: string) => void): () => void {
    this.fileListeners.add(listener)
    return () => void this.fileListeners.delete(listener)
  }

  private fileChanged(file: string | null): void {
    if (file !== null) for (const l of [...this.fileListeners]) l(file)
  }
}

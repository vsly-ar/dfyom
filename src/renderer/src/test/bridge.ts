// A fake `window.dfyom` for renderer tests: records calls and lets a test push main's events. With
// a real core dispatcher bound (`bind`), calls, the snapshot and the patch stream come from it,
// so the replica and the shell run against the real command layer. Doc: docs/conventions/ui.md#testing
import type { ActionEvent } from '../../../core/commands/action-log'
import { FIXTURE_DOCUMENT_COMMANDS } from '../../../core/commands/commands.fixture'
import type { Services, Source } from '../../../core/commands/context'
import { createDispatcher, type Dispatcher } from '../../../core/commands/dispatcher'
import { inProcessWorkers } from '../../../core/commands/jobs'
import { createAppRegistry, createRegistry } from '../../../core/commands/registry'
import { Library } from '../../../core/library/library'
import { createMemoryLibraryStorage } from '../../../core/library/memory-storage'
import { fakeIds } from '../../../core/commands/testing'
import { newProjectDoc, type UnitSystem } from '../../../core/project/document'
import type { RunProgram, RunStatus } from '../../../core/run/service'
import type { JogHoldBy, JogLeaseState, JogLeaseStep } from '../../../core/run/host/jog-leases'
import type { SimTiles } from '../../../core/run/sim/tiles'
import type { AppLine } from '../../../core/run/host/protocol'
import { agentError } from '../../../core/agent/results'
import { splitExpectedRevision } from '../../../core/agent/session'
import { inProcessStock, type CutToolpathEntry } from '../../../core/plan/in-process-stock'
import { planInProcessStock } from '../../../core/plan/in-process-stock-view'
import { cutIds } from '../../../core/plan/cut'
import { loadPlan } from '../../../core/plan/plan'
import type { AppErrorData } from '../../../shared/errors/app-error'
import type { ProjectView, RememberedPort } from '../../../shared/remembered-views'
import type {
  AgentSessionInfo,
  CallReply,
  ConnectInfo,
  LocalHttpState,
  MenuAction,
  PartEvaluationView,
  PartStepRequest,
  PreloadApi,
  DamageNotice,
  ProjectSnapshot,
  RecentProjectView,
  ReferenceCompareViewReply,
  ReferenceCompareViewRequest,
  ReferenceMeshReply,
  PlanMetricsReply,
  ReferenceSectionReply,
  ReferenceSectionRequest,
  WindowCloseRequest,
  LibraryCloseRequest,
  LibraryContext,
  LibraryTarget,
  LibraryWindowState,
  ShapeEditorShown,
  ShapeEditorTarget,
  HelpTarget,
  SharedImport,
  WindowKind,
  RunRecoveryAction,
} from '../../../shared/preload-api'
import type { LibraryChange } from '../../../core/library/library'
import type { AsyncAppResult } from '../../../shared/result'
import { DEFAULT_SETTINGS, type AppSettings } from '../../../shared/settings'
import { setupExportPaths } from '../../../shared/export-paths'

/**
 * A project runtime on the core fixture commands (`project.name.update`,
 * `project.unitSystem.update`, …) with the built-ins (history, jobs).
 */
export function fixtureDispatcher(name = 'Bracket'): Dispatcher {
  const registry = createRegistry({ commands: [...FIXTURE_DOCUMENT_COMMANDS] })
  if (registry.isErr()) throw registry.unwrapErr()
  return createDispatcher({
    registry: registry.unwrap(),
    doc: newProjectDoc({ name, unitSystem: 'mm' }),
    ids: fakeIds(),
  })
}

/**
 * A project runtime with the real project registry (design, library, plan …) and an in-memory
 * library, without an evaluation service: evaluations are pushed by the test (`emitEvaluation`).
 * `services` adds or replaces some (e.g. a project session and file-reading workers for
 * `design.reference.import`).
 */
export async function designDispatcher(
  name = 'Bracket',
  unitSystem: UnitSystem = 'mm',
  services: Partial<Services> = {},
): Promise<Dispatcher> {
  const library = await Library.open(createMemoryLibraryStorage())
  const registry = createAppRegistry()
  if (library.isErr()) throw library.unwrapErr()
  if (registry.isErr()) throw registry.unwrapErr()
  return createDispatcher({
    registry: registry.unwrap(),
    doc: newProjectDoc({ name, unitSystem }),
    ids: fakeIds(),
    services: { workers: inProcessWorkers, library: library.unwrap(), ...services },
  })
}

export const WINDOW_SOURCE: Source = { kind: 'ui', id: 'win-1' }

type Handler = (args: unknown) => CallReply | Promise<CallReply>

export interface FakeBridge extends PreloadApi {
  readonly calls: {
    readonly name: string
    readonly args: unknown
    readonly gesture?: string
    readonly jogLease?: string
  }[]
  /** `agents.stopScript` calls (the indicator's Stop), their sources in order. */
  readonly stoppedScripts: readonly string[]
  readonly settingsPatches: unknown[]
  readonly closeCalls: boolean[]
  /** `window.closeProject` calls: each unbinds the project, as main does once the user agreed. */
  readonly closeProjectCalls: { count: number }
  /** Replace the reply of one call name. */
  handle(name: string, handler: Handler): void
  /** Bind the window to a project runtime (or none) and push `project.bound`. */
  bind(dispatcher: Dispatcher | null, key?: string, opts?: { file?: string; dirty?: boolean }): void
  emitSessions(sessions: readonly AgentSessionInfo[]): void
  emitSettings(settings: AppSettings): void
  /** Files of the app data that could not be read (EX5, EX12). */
  emitDamage(notices: readonly DamageNotice[]): void
  emitCloseRequest(request: WindowCloseRequest): void
  /** Push a machine status, as main does on every change (run mode). */
  emitRunStatus(status: RunStatus): void
  /** The program main keeps for a run job (`run.program`, DF84); `undefined` forgets it. */
  setRunProgram(program: RunProgram | undefined): void
  /**
   * DF93: a gCode file `run.readFile` answers (null: unreadable, `persist.io`); `run.openFile`
   * without a path answers `choice` (the dialog; null = cancelled).
   */
  setRunFile(path: string, text: string | null): void
  setRunFileChoice(choice: string | null): void
  /** `run.openFile` calls (their path, undefined = the dialog), in order. */
  readonly runFileOpens: (string | undefined)[]
  /** DF129 RC4: `run.reconnect` actions, in order. */
  readonly reconnects: ('cancel' | 'simulate')[]
  /** DF129 RC5: the recovery panel's actions, in order. */
  readonly recoveries: RunRecoveryAction[]
  /** Main hands the window a gCode file to show in Run mode (DF93). */
  emitShowRunFile(path: string): void
  /** DF129 RC6: main asks the first window at launch to show the recovery panel. */
  emitShowRecovery(): void
  /** DF227 SM4: main pushes the simulated stock's tiles. */
  emitSimTiles(tiles: SimTiles): void
  /** Push a line the app sent itself (DF1205). */
  emitRunLine(line: AppLine): void
  /** DF227 SM4: how many full snapshots the window asked for (`run.simSnapshot`). */
  readonly simSnapshots: { count: number }
  /** DF1514: the steps of the window's held jogs' leases, in order. */
  readonly jogLeases: {
    readonly id: string
    readonly step: JogLeaseStep
    readonly by?: JogHoldBy
  }[]
  /** What the machine host answers the next ones (default: the lease lives until `end`). */
  setJogLease(answer: JogLeaseState | null | undefined): void
  setLocalHttp(state: LocalHttpState): void
  /** Push a part evaluation (main's mesh push); `get` / `getPlan` answer the last one per subject. */
  emitEvaluation(view: PartEvaluationView): void
  /** `evaluation.partAtStep` requests, in order; `setPartAtStep` answers them (default: null). */
  readonly stepRequests: readonly PartStepRequest[]
  setPartAtStep(answer: PreloadApi['evaluation']['partAtStep']): void
  emitMenu(action: MenuAction, byKey?: boolean): void
  /** Main hands the window a file to open (Finder, a launch argument; hardening U5). */
  emitOpenFile(file: string): void
  /** Answers `agents.connectInfo` (Help → Connect an agent…). */
  setConnectInfo(info: ConnectInfo): void
  /** Answers of the native file dialogs (null = cancelled, the default). */
  setFileChoice(choice: {
    open?: string | null
    save?: string | null
    export?: string | null
    reference?: string | null
    font?: string | null
    svg?: string | null
    /** File › Import… (IM9). */
    import?: string | null
    /** DF303: the files "Export all setups" finds already there. */
    existing?: readonly string[]
  }): void
  /** DF114: the recent projects `files.recent` answers. */
  setRecentProjects(projects: readonly RecentProjectView[]): void
  /** Paths passed to `files.forgetRecent` (DF114); they also leave the list. */
  readonly forgottenRecent: string[]
  /** DF362: where each project file was left (`files.view` / `files.rememberView`). */
  readonly projectViews: Map<string, ProjectView>
  /** DF363: each library machine's last serial port (`run.lastPort` / `run.rememberPort`). */
  readonly machinePorts: Map<string, RememberedPort>
  readonly saveDialogNames: string[]
  readonly exportDialogNames: string[]
  /** Paths passed to `files.showInFolder` (DF48). */
  readonly shownInFolder: string[]
  /** Answers `stock.metrics` (SM-11; default: no metrics). */
  setPlanMetrics(handler: (planId: string) => PlanMetricsReply | Promise<PlanMetricsReply>): void
  /** The reference ids whose ghost mesh was asked for (`reference.mesh`), in order. */
  readonly referenceMeshCalls: string[]
  /** Answers `reference.mesh` (default: one triangle). */
  setReferenceMesh(
    handler: (referenceId: string) => ReferenceMeshReply | Promise<ReferenceMeshReply>,
  ): void
  /** The section requests (`reference.section`, U3), in order. */
  readonly referenceSectionCalls: ReferenceSectionRequest[]
  /** Answers `reference.section` (default: no segments). */
  setReferenceSection(
    handler: (
      request: ReferenceSectionRequest,
    ) => ReferenceSectionReply | Promise<ReferenceSectionReply>,
  ): void
  /** The compare overlay's requests (`reference.compareView`, DF60 P5), in order. */
  readonly referenceCompareViewCalls: ReferenceCompareViewRequest[]
  /** Answers `reference.compareView` (default: every distance 0, no missing pieces). */
  setReferenceCompareView(
    handler: (
      request: ReferenceCompareViewRequest,
    ) => ReferenceCompareViewReply | Promise<ReferenceCompareViewReply>,
  ): void
  /**
   * The app-scope dispatcher calls go to while no project is bound (the Library window's
   * `library.*` commands); its library's writes are pushed as `library.onChanged`.
   */
  appScope(dispatcher: Dispatcher, library?: Library): void
  /** `library.open` requests, in order. */
  readonly libraryOpens: LibraryTarget[]
  /** `library.report` states, in order. */
  readonly libraryReports: LibraryWindowState[]
  /** `library.close` calls (their `quit`), in order. */
  readonly libraryCloses: boolean[]
  /** Sets (and pushes) the Library window's context. */
  emitLibraryContext(context: LibraryContext): void
  emitLibraryChange(change: LibraryChange): void
  emitLibraryCloseRequest(request: LibraryCloseRequest): void
  /** `help.open` requests (their target; null: the contents), in order (DF229). */
  readonly helpOpens: (string | null)[]
  /** How often the Open-source licences window was asked for (DF960). */
  readonly licencesOpens: { count: number }
  /** Sets (and pushes) the Help window's target; `seq` grows by itself. */
  emitHelpTarget(target: string | null): void
  /** `shapeEditor.open` requests of a project window, in order (DF94). */
  readonly shapeEditorOpens: { partId: string; shapeId: string | null }[]
  /** Sets (and pushes) the Shape Editor window's target; `seq` grows by itself. */
  emitShapeEditorTarget(target: { partId: string; shapeId: string | null }): void
  /** What a Shape Editor window reported showing, in order (DF94). */
  readonly shapeEditorShown: ShapeEditorShown[]
  /** Pushes what the project's Shape Editor window shows (null: it closed) to a project window. */
  emitShapeEditorShown(shown: ShapeEditorShown | null): void
  /** Imports this window shared, in order (DF94). */
  readonly sharedImports: SharedImport[]
  /** Sets the project's last import (`lastImport()`) and pushes it as from the other window. */
  emitSharedImport(last: SharedImport): void
}

export function errorReply(error: AppErrorData, retryable = false): CallReply {
  return { ok: false, error, retryable }
}

const NO_PROJECT_ERROR: AppErrorData = {
  code: 'input.malformed',
  message: 'no project is bound to this session',
  issues: [{ path: [], rule: 'noProject', message: 'open or create a project first' }],
  frames: [],
}
const NO_PROJECT: CallReply = errorReply(NO_PROJECT_ERROR)

function channel<T>() {
  const listeners = new Set<(v: T) => void>()
  return {
    on(l: (v: T) => void): () => void {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    emit(v: T): void {
      for (const l of [...listeners]) l(v)
    },
  }
}

async function toReply(
  r: AsyncAppResult<{ value: unknown; revision: number }>,
): Promise<CallReply> {
  const out = await r
  return out.isOk() ? { ok: true, ...out.unwrap() } : { ok: false, ...agentError(out.unwrapErr()) }
}

export function createFakeBridge(
  initial: AppSettings = DEFAULT_SETTINGS,
  windowKind: WindowKind = 'project',
): FakeBridge {
  const libraryChanges = channel<LibraryChange>()
  const libraryContexts = channel<LibraryContext>()
  const libraryCloseRequests = channel<LibraryCloseRequest>()
  let libraryContext: LibraryContext = { project: null, target: null, tab: 'tool' }
  let app: { d: Dispatcher; off: () => void } | undefined
  const libraryOpens: LibraryTarget[] = []
  const libraryReports: LibraryWindowState[] = []
  const libraryCloses: boolean[] = []
  const shapeEditorOpens: { partId: string; shapeId: string | null }[] = []
  const helpOpens: (string | null)[] = []
  const licencesOpens = { count: 0 }
  const helpTargets = channel<HelpTarget>()
  let helpTarget: HelpTarget | null = null
  const shapeEditorTargets = channel<ShapeEditorTarget>()
  let shapeEditorTarget: ShapeEditorTarget | null = null
  const shapeEditorShown: ShapeEditorShown[] = []
  const shownChannel = channel<ShapeEditorShown | null>()
  const sharedImports: SharedImport[] = []
  const importChannel = channel<SharedImport>()
  let lastImport: SharedImport | null = null
  const events = channel<ActionEvent>()
  const bound = channel<string | null>()
  const sessions = channel<readonly AgentSessionInfo[]>()
  const settings = channel<AppSettings>()
  const damagePush = channel<readonly DamageNotice[]>()
  let damage: readonly DamageNotice[] = []
  const closeRequests = channel<WindowCloseRequest>()
  const runStatus = channel<RunStatus>()
  let runProgram: RunProgram | undefined
  const runFiles = new Map<string, string | null>()
  const runFileOpens: (string | undefined)[] = []
  const reconnects: ('cancel' | 'simulate')[] = []
  const recoveries: RunRecoveryAction[] = []
  const runFileShows = channel<string>()
  const recoveryShows = channel<undefined>()
  const simTiles = channel<SimTiles>()
  const runLines = channel<AppLine>()
  const simSnapshots = { count: 0 }
  const jogLeases: { id: string; step: JogLeaseStep; by?: JogHoldBy }[] = []
  let jogLeaseAnswer: JogLeaseState | null | undefined
  let runFileChoice: string | null = null
  let recentRunFiles: string[] = []
  let recentProjects: readonly RecentProjectView[] = []
  const forgottenRecent: string[] = []
  const projectViews = new Map<string, ProjectView>()
  const machinePorts = new Map<string, RememberedPort>()
  const evaluationPush = channel<PartEvaluationView>()
  const menu = channel<{ readonly action: MenuAction; readonly byKey: boolean }>()
  const openFiles = channel<string>()
  let connectInfo: ConnectInfo = {
    connect:
      'claude mcp add --scope user dfyom -- /Applications/DFYOM.app/Contents/Resources/bin/dfyom mcp --connect',
    headless:
      'claude mcp add --scope user dfyom -- /Applications/DFYOM.app/Contents/Resources/bin/dfyom mcp',
    cli: '/Applications/DFYOM.app/Contents/Resources/bin/dfyom',
    development: false,
    localAgents: true,
  }
  const evaluations = new Map<string, PartEvaluationView>()
  const stepRequests: PartStepRequest[] = []
  let partAtStep: PreloadApi['evaluation']['partAtStep'] = () => Promise.resolve(null)
  const saveDialogNames: string[] = []
  const exportDialogNames: string[] = []
  const shownInFolder: string[] = []
  let fileChoice: {
    open: string | null
    save: string | null
    export: string | null
    reference: string | null
    font: string | null
    svg: string | null
    import: string | null
    existing: readonly string[]
  } = {
    open: null,
    save: null,
    export: null,
    reference: null,
    font: null,
    svg: null,
    import: null,
    existing: [],
  }
  let planMetrics = (_planId: string): PlanMetricsReply | Promise<PlanMetricsReply> => ({
    ok: true,
    metrics: null,
  })
  const referenceMeshCalls: string[] = []
  let referenceMesh = (_id: string): ReferenceMeshReply | Promise<ReferenceMeshReply> => ({
    ok: true,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    edges: new Float32Array([0, 0, 0, 1, 0, 0]),
  })
  const referenceSectionCalls: ReferenceSectionRequest[] = []
  let referenceSection = (
    _r: ReferenceSectionRequest,
  ): ReferenceSectionReply | Promise<ReferenceSectionReply> => ({
    ok: true,
    segments: new Float32Array(0),
  })
  const referenceCompareViewCalls: ReferenceCompareViewRequest[] = []
  let referenceCompareView = (
    r: ReferenceCompareViewRequest,
  ): ReferenceCompareViewReply | Promise<ReferenceCompareViewReply> => ({
    ok: true,
    distances: new Float32Array(r.positions.length / 3),
  })
  // no serial hardware in tests: Run lists the ports when it opens (DF101); a test scripts ports
  // with handle('run.ports.scan', …)
  const handlers = new Map<string, Handler>([
    ['run.ports.scan', () => ({ ok: true, value: { ports: [] }, revision: 0 })],
  ])
  const calls: { name: string; args: unknown; gesture?: string; jogLease?: string }[] = []
  const settingsPatches: unknown[] = []
  const closeCalls: boolean[] = []
  const closeProjectCalls = { count: 0 }
  let project:
    { d: Dispatcher; key: string; file: string | null; dirty: boolean; off: () => void } | undefined
  let agents: readonly AgentSessionInfo[] = []
  const stoppedScripts: string[] = []
  let localHttp: LocalHttpState = { enabled: true, port: 41234 }
  let current = initial

  const bridge: FakeBridge = {
    calls,
    stoppedScripts,
    settingsPatches,
    closeCalls,
    closeProjectCalls,
    windowKind,
    versions: { app: '1.2.3', electron: 'test', chrome: 'test', node: 'test' },
    log: { level: 'info', send: () => {} },
    run: {
      onStatus: runStatus.on,
      program: (jobId) => Promise.resolve(runProgram?.jobId === jobId ? runProgram : null),
      openFile(path) {
        runFileOpens.push(path)
        const file = path ?? runFileChoice
        if (file === null) return Promise.resolve(null)
        const window = project === undefined ? 'this' : 'new'
        if (window === 'this') runFileShows.emit(file)
        return Promise.resolve({ path: file, window })
      },
      onShowFile: runFileShows.on,
      readFile(path) {
        const text = runFiles.get(path)
        if (text === undefined || text === null)
          return Promise.resolve({
            ok: false,
            error: {
              code: 'persist.io',
              message: 'the file does not exist',
              issues: [],
              frames: [],
            },
          })
        recentRunFiles = [path, ...recentRunFiles.filter((p) => p !== path)].slice(0, 8)
        return Promise.resolve({ ok: true, text })
      },
      recentFiles: () => Promise.resolve(recentRunFiles),
      lastPort: (machineId) => Promise.resolve(machinePorts.get(machineId) ?? null),
      rememberPort: (machineId, port) => {
        machinePorts.set(machineId, port)
        return Promise.resolve()
      },
      reconnect(action) {
        reconnects.push(action)
        return Promise.resolve(null)
      },
      record: () => Promise.resolve(null),
      recovery(action) {
        recoveries.push(action)
        return Promise.resolve(null)
      },
      simulateInput: () => Promise.resolve(null),
      onShowRecovery: (listener) => recoveryShows.on(() => listener()),
      onSimTiles: simTiles.on,
      onLine: runLines.on,
      jogLease(id, step, by) {
        jogLeases.push({ id, step, ...(by === undefined ? {} : { by }) })
        return Promise.resolve(jogLeaseAnswer === undefined ? step !== 'end' : jogLeaseAnswer)
      },
      simSnapshot() {
        simSnapshots.count++
        return Promise.resolve()
      },
    },
    simSnapshots,
    jogLeases,
    setJogLease: (answer) => (jogLeaseAnswer = answer),
    emitRunLine: (line) => runLines.emit(line),
    emitSimTiles(tiles) {
      simTiles.emit(tiles)
    },
    runFileOpens,
    reconnects,
    recoveries,
    setRunFile(path, text) {
      runFiles.set(path, text)
    },
    setRunFileChoice(choice) {
      runFileChoice = choice
    },
    emitShowRunFile(path) {
      runFileShows.emit(path)
    },
    emitShowRecovery() {
      recoveryShows.emit(undefined)
    },
    async call(name, args, opts) {
      const gesture = opts?.gesture
      const jogLease = opts?.jogLease
      calls.push({
        name,
        args,
        ...(gesture === undefined ? {} : { gesture }),
        ...(jogLease === undefined ? {} : { jogLease }),
      })
      const h = handlers.get(name)
      if (h) return h(args ?? {})
      const d = project?.d ?? app?.d
      if (d === undefined) return NO_PROJECT
      // queries first (as the session routes them); an unknown query is a command
      const q = await d.queryAsync(name, args ?? {}, WINDOW_SOURCE)
      if (q.isOk() || q.unwrapErr().code !== 'command.unknown') return toReply(Promise.resolve(q))
      const split = splitExpectedRevision(args ?? {})
      if (split.isErr()) return toReply(Promise.resolve(split))
      const { args: own, expectedRevision } = split.unwrap()
      return toReply(
        d.dispatch(name, own, WINDOW_SOURCE, {
          ...(gesture === undefined ? {} : { gesture }),
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        }),
      )
    },
    project: {
      onEvent: events.on,
      onBound: bound.on,
      snapshot: () =>
        Promise.resolve<ProjectSnapshot | null>(
          project === undefined
            ? null
            : {
                key: project.key,
                doc: project.d.doc,
                revision: project.d.revision,
                seq: project.d.log.lastSeq,
                file: project.file,
                dirty: project.dirty,
              },
        ),
    },
    agents: {
      list: () => Promise.resolve(agents),
      onSessions: sessions.on,
      stopScript: (source) => {
        stoppedScripts.push(source)
        return Promise.resolve(true)
      },
      localHttp: () => Promise.resolve(localHttp),
      connectInfo: () => Promise.resolve(connectInfo),
    },
    settings: {
      initial,
      update(patch) {
        settingsPatches.push(patch)
        current = {
          ...current,
          ...patch,
          panelSizes: {
            ...current.panelSizes,
            ...Object.fromEntries(
              Object.entries(patch.panelSizes ?? {}).map(([group, sizes]) => [
                group,
                { ...current.panelSizes[group], ...sizes },
              ]),
            ),
          },
          // merged by key, as main does (mergeSettings)
          inspectorGroups: { ...current.inspectorGroups, ...(patch.inspectorGroups ?? {}) },
          inspectorTabs: { ...current.inspectorTabs, ...(patch.inspectorTabs ?? {}) },
          libraryGroups: { ...current.libraryGroups, ...(patch.libraryGroups ?? {}) },
          jogFeed: { ...current.jogFeed, ...(patch.jogFeed ?? {}) },
          jogStep: { ...current.jogStep, ...(patch.jogStep ?? {}) },
          quickSlots: { ...current.quickSlots, ...(patch.quickSlots ?? {}) },
          dockLayouts: { ...current.dockLayouts, ...(patch.dockLayouts ?? {}) },
          surfaceMaps: Object.fromEntries(
            Object.entries({ ...current.surfaceMaps, ...(patch.surfaceMaps ?? {}) }).filter(
              ([, v]) => v !== null,
            ),
          ),
          bedMaps: Object.fromEntries(
            Object.entries({ ...current.bedMaps, ...(patch.bedMaps ?? {}) }).filter(
              ([, v]) => v !== null,
            ),
          ),
        } as AppSettings
        settings.emit(current)
        return Promise.resolve({ ok: true, value: current, revision: 0 })
      },
      onChange: settings.on,
    },
    damage: {
      list: () => Promise.resolve(damage),
      dismiss() {
        damage = []
        damagePush.emit(damage)
        return Promise.resolve()
      },
      show: () => Promise.resolve(),
      onChange: damagePush.on,
    },
    evaluation: {
      get: (partId) => Promise.resolve(evaluations.get(partId) ?? null),
      getPlan: (planId) => Promise.resolve(evaluations.get(`plan:${planId}`) ?? null),
      partAtStep: (request) => {
        stepRequests.push(request)
        return partAtStep(request)
      },
      onChange: evaluationPush.on,
    },
    files: {
      chooseOpen: () => Promise.resolve(fileChoice.open),
      chooseSave: (name) => {
        saveDialogNames.push(name)
        return Promise.resolve(fileChoice.save)
      },
      chooseExport: (name) => {
        exportDialogNames.push(name)
        return Promise.resolve(fileChoice.export)
      },
      chooseExportAll: (name, count) => {
        exportDialogNames.push(name)
        const chosen = fileChoice.export
        if (chosen === null) return Promise.resolve(null)
        const targets = setupExportPaths(chosen, count)
        return Promise.resolve({
          targets,
          existing: targets.filter((t) => fileChoice.existing.includes(t)),
        })
      },
      existingExports: (paths) =>
        Promise.resolve(paths.filter((p) => fileChoice.existing.includes(p))),
      chooseFont: () => Promise.resolve(fileChoice.font),
      chooseReference: () => Promise.resolve(fileChoice.reference),
      chooseSvg: () => Promise.resolve(fileChoice.svg),
      chooseImport: () => Promise.resolve(fileChoice.import),
      // a test's dropped File carries its path as its name (jsdom has no webUtils)
      pathOf: (file) => file.name,
      showInFolder: (path) => {
        shownInFolder.push(path)
        return Promise.resolve(true)
      },
      recent: () => Promise.resolve(recentProjects),
      forgetRecent: (path) => {
        forgottenRecent.push(path)
        recentProjects = recentProjects.filter((p) => p.path !== path)
        return Promise.resolve()
      },
      view: (path) => Promise.resolve(projectViews.get(path) ?? null),
      rememberView: (path, view) => {
        projectViews.set(path, view)
        return Promise.resolve()
      },
    },
    // C5 / SM-5: main's in-process stock, made in process from the bound project (no 2D port:
    // no as-cut stamps); the cut toolpaths read through this bridge's `plan.toolpath.get` (a
    // test's handler applies, as main reads its own query)
    stock: {
      metrics: (planId) => Promise.resolve(planMetrics(planId)),
      inProcess: async (request) => {
        const p = project
        if (p === undefined) return { ok: false, error: NO_PROJECT_ERROR }
        const plan = loadPlan(p.d.doc, request.planId, 'in-process stock')
        const entries = new Map<string, CutToolpathEntry>()
        if (plan.isOk())
          for (const planOperationId of cutIds(plan.unwrap().dto)) {
            const got = await bridge.call('plan.toolpath.get', {
              planId: request.planId,
              planOperationId,
            })
            if (got.ok) entries.set(planOperationId, got.value as CutToolpathEntry)
          }
        const r = await planInProcessStock({
          doc: p.d.doc,
          planId: request.planId,
          zeros: request.zeros as Record<string, [number, number]> | undefined,
          toolpathOf: (planOperationId) => entries.get(planOperationId),
          run: (input) => Promise.resolve(inProcessStock(input.simulate, input.stamps)),
        })
        if (r.isErr()) return { ok: false, error: agentError(r.unwrapErr()).error }
        const v = r.unwrap()
        return v === null
          ? { ok: true, mesh: null, operations: 0 }
          : { ok: true, mesh: v.mesh, operations: v.operations }
      },
    },
    reference: {
      mesh: (referenceId) => {
        referenceMeshCalls.push(referenceId)
        return Promise.resolve(referenceMesh(referenceId))
      },
      section: (request) => {
        referenceSectionCalls.push(request)
        return Promise.resolve(referenceSection(request))
      },
      compareView: (request) => {
        referenceCompareViewCalls.push(request)
        return Promise.resolve(referenceCompareView(request))
      },
    },
    setPlanMetrics(handler) {
      planMetrics = handler
    },
    referenceMeshCalls,
    setReferenceMesh(handler) {
      referenceMesh = handler
    },
    referenceSectionCalls,
    setReferenceSection(handler) {
      referenceSection = handler
    },
    referenceCompareViewCalls,
    setReferenceCompareView(handler) {
      referenceCompareView = handler
    },
    menu: { onAction: (l) => menu.on(({ action, byKey }) => l(action, byKey)) },
    canvas: { setZoomTarget: () => {}, onZoom: () => () => {} },
    library: {
      open(target) {
        libraryOpens.push(target ?? {})
        return Promise.resolve()
      },
      onChanged: libraryChanges.on,
      context: () => Promise.resolve(libraryContext),
      onContext: libraryContexts.on,
      report: (state) => void libraryReports.push(state),
      onCloseRequest: libraryCloseRequests.on,
      close(quit) {
        libraryCloses.push(quit === true)
        return Promise.resolve()
      },
    },
    help: {
      open(target) {
        helpOpens.push(target ?? null)
        return Promise.resolve()
      },
      target: () => Promise.resolve(helpTarget),
      onTarget: helpTargets.on,
      openLicences() {
        licencesOpens.count++
        return Promise.resolve()
      },
    },
    helpOpens,
    licencesOpens,
    emitHelpTarget(target) {
      helpTarget = { target, seq: (helpTarget?.seq ?? 0) + 1 }
      helpTargets.emit(helpTarget)
    },
    shapeEditor: {
      open(target) {
        shapeEditorOpens.push({ partId: target.partId, shapeId: target.shapeId })
        return Promise.resolve()
      },
      target: () => Promise.resolve(shapeEditorTarget),
      onTarget: shapeEditorTargets.on,
      shown: (shown) => void shapeEditorShown.push(shown),
      onShown: shownChannel.on,
      shareImport(last) {
        sharedImports.push(last)
        lastImport = last
      },
      lastImport: () => Promise.resolve(lastImport),
      onImport: importChannel.on,
    },
    shapeEditorOpens,
    shapeEditorShown,
    emitShapeEditorShown: shownChannel.emit,
    sharedImports,
    emitSharedImport(last) {
      lastImport = last
      importChannel.emit(last)
    },
    emitShapeEditorTarget(t) {
      shapeEditorTarget = { ...t, seq: (shapeEditorTarget?.seq ?? 0) + 1 }
      shapeEditorTargets.emit(shapeEditorTarget)
    },
    libraryOpens,
    libraryReports,
    libraryCloses,
    appScope(d, lib) {
      app?.off()
      app = { d, off: lib === undefined ? () => {} : lib.subscribe(libraryChanges.emit) }
    },
    emitLibraryContext(c) {
      libraryContext = c
      libraryContexts.emit(c)
    },
    emitLibraryChange: libraryChanges.emit,
    emitLibraryCloseRequest: libraryCloseRequests.emit,
    saveDialogNames,
    exportDialogNames,
    shownInFolder,
    emitEvaluation(view) {
      evaluations.set(view.planId === undefined ? view.partId : `plan:${view.planId}`, view)
      evaluationPush.emit(view)
    },
    stepRequests,
    setPartAtStep(answer) {
      partAtStep = answer
    },
    emitMenu: (action, byKey = false) => menu.emit({ action, byKey }),
    emitOpenFile: openFiles.emit,
    setConnectInfo(info) {
      connectInfo = info
    },
    setRecentProjects(projects) {
      recentProjects = projects
    },
    forgottenRecent,
    projectViews,
    machinePorts,
    setFileChoice(choice) {
      fileChoice = { ...fileChoice, ...choice }
    },
    window: {
      // as if main picked this window (it has no project); tests check the calls
      openProject(name, args) {
        return bridge.call(name, args)
      },
      closeProject() {
        closeProjectCalls.count++
        bridge.bind(null)
        return Promise.resolve(true)
      },
      onCloseRequest: closeRequests.on,
      onOpenFile: openFiles.on,
      close(confirm) {
        closeCalls.push(confirm)
        return Promise.resolve({ ok: true, value: {}, revision: 0 })
      },
    },
    handle: (name, handler) => void handlers.set(name, handler),
    bind(d, key = 'p1', opts = {}) {
      project?.off()
      project =
        d === null
          ? undefined
          : {
              d,
              key,
              file: opts.file ?? null,
              dirty: opts.dirty ?? false,
              off: d.log.subscribe({ withPatches: true }, events.emit),
            }
      bound.emit(d === null ? null : key)
    },
    emitSessions(s) {
      agents = s
      sessions.emit(s)
    },
    emitSettings: settings.emit,
    emitDamage(n) {
      damage = n
      damagePush.emit(n)
    },
    emitCloseRequest: closeRequests.emit,
    emitRunStatus: runStatus.emit,
    setRunProgram(p) {
      runProgram = p
    },
    setLocalHttp(s) {
      localHttp = s
    },
  }
  return bridge
}

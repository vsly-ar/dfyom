// Preload bridge. Contract: src/shared/preload-api.ts
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { APP_VERSION } from '../shared/app-version'
import { flagValue, isLogLevel, LOG_IPC_CHANNEL, RENDERER_LOG_LEVEL_ARG } from '../shared/logging'
import {
  IPC,
  RUN_LINE_IPC_CHANNEL,
  RUN_SIM_TILES_IPC_CHANNEL,
  RUN_STATUS_IPC_CHANNEL,
  SETTINGS_ARG,
  type AgentSessionInfo,
  type CallReply,
  type ConnectInfo,
  type LocalHttpState,
  type MenuAction,
  type PartEvaluationView,
  type PartStepReply,
  type PreloadApi,
  type DamageNotice,
  type ProjectSnapshot,
  type RecentProjectView,
  type ReferenceMeshReply,
  type InProcessStockReply,
  type PlanMetricsReply,
  type ReferenceCompareViewReply,
  type ReferenceSectionReply,
  type RunFileOpened,
  type RunFileReadReply,
  type WindowCloseRequest,
  WINDOW_KIND_ARG,
  type LibraryCloseRequest,
  type LibraryContext,
  type ShapeEditorShown,
  type ShapeEditorTarget,
  type HelpTarget,
  type SharedImport,
  type WindowKind,
} from '../shared/preload-api'
import type { LibraryChange } from '../core/library/library'
import type { AppSettings } from '../shared/settings'
import type { ProjectView, RememberedPort } from '../shared/remembered-views'
import type { RunProgram, RunStatus } from '../core/run/service'
import type { RunJournal } from '../core/run/journal'
import type { SimTiles } from '../core/run/sim/tiles'
import type { AppLine } from '../core/run/host/protocol'
import type { AppErrorData } from '../shared/errors/app-error'
import type { ActionEvent } from '../core/commands/action-log'
import type { CanvasZoom } from '../shared/canvas-zoom'

/** Subscribes to a main → renderer channel; returns the unsubscribe. */
function on<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_e: Electron.IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => void ipcRenderer.removeListener(channel, handler)
}

/**
 * DF1731: main asks whether what was pressed so far was handled. Answered in a later task, so behind
 * the calls of every click and key before it; a message, since timers are slowed in a hidden window.
 * Doc: docs/modes/run.md#stopped-before-its-first-line-df1731
 */
const later = new MessageChannel()
later.port1.onmessage = (e: MessageEvent) => ipcRenderer.send(IPC.inputHeard, e.data)
on<unknown>(IPC.inputHeard, (n) => later.port2.postMessage(n))

const level = flagValue(process.argv, RENDERER_LOG_LEVEL_ARG)

/** The settings main passed at window creation (validated by main; JSON, URI-encoded). */
function initialSettings(): AppSettings | undefined {
  const raw = flagValue(process.argv, SETTINGS_ARG)
  if (raw === undefined) return undefined
  try {
    return JSON.parse(decodeURIComponent(raw)) as AppSettings
  } catch {
    return undefined
  }
}

/**
 * Files main hands this window to open (hardening U5). Main sends them once the page loaded, which
 * can be before the shell subscribes, so they wait here for the first listener.
 */
const openFiles: { queued: string[]; listener?: (file: string) => void } = { queued: [] }
ipcRenderer.on(IPC.windowOpenFile, (_e, file: unknown) => {
  if (typeof file !== 'string') return
  if (openFiles.listener === undefined) openFiles.queued.push(file)
  else openFiles.listener(file)
})

/** DF93: gCode files main hands this window before Run mode subscribes wait here. */
const runFiles: { queued: string[]; listener?: (file: string) => void } = { queued: [] }
ipcRenderer.on(IPC.runFileShow, (_e, file: unknown) => {
  if (typeof file !== 'string') return
  if (runFiles.listener === undefined) runFiles.queued.push(file)
  else runFiles.listener(file)
})

/** DF129 RC6: main's "show the recovery panel" before Run mode subscribes waits here. */
const showRecovery: { queued: boolean; listener?: () => void } = { queued: false }
ipcRenderer.on(IPC.runShowRecovery, () => {
  if (showRecovery.listener === undefined) showRecovery.queued = true
  else showRecovery.listener()
})

/** The window argument as a kind; a project window when absent or unknown. */
function windowKind(raw: string | undefined): WindowKind {
  return raw === 'library' || raw === 'shapes' || raw === 'help' ? raw : 'project'
}

const api: PreloadApi = {
  windowKind: windowKind(flagValue(process.argv, WINDOW_KIND_ARG)),
  versions: {
    app: APP_VERSION,
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
  },
  log: {
    level: isLogLevel(level) ? level : 'info',
    send: (batch) => ipcRenderer.send(LOG_IPC_CHANNEL, batch),
  },
  run: {
    onStatus: (listener) => on<RunStatus>(RUN_STATUS_IPC_CHANNEL, listener),
    program: (jobId) => ipcRenderer.invoke(IPC.runProgram, jobId) as Promise<RunProgram | null>,
    openFile: (path) => ipcRenderer.invoke(IPC.runFileOpen, path) as Promise<RunFileOpened | null>,
    onShowFile(listener) {
      runFiles.listener = listener
      for (const file of runFiles.queued.splice(0)) listener(file)
      return () => {
        if (runFiles.listener === listener) delete runFiles.listener
      }
    },
    readFile: (path) => ipcRenderer.invoke(IPC.runFileRead, path) as Promise<RunFileReadReply>,
    recentFiles: () => ipcRenderer.invoke(IPC.runFileRecent) as Promise<readonly string[]>,
    lastPort: (machineId) =>
      ipcRenderer.invoke(IPC.runLastPort, machineId) as Promise<RememberedPort | null>,
    rememberPort: (machineId, port) =>
      ipcRenderer.invoke(IPC.runRememberPort, machineId, port) as Promise<void>,
    reconnect: (action) =>
      ipcRenderer.invoke(IPC.runReconnect, action) as Promise<AppErrorData | null>,
    record: () => ipcRenderer.invoke(IPC.runRecord) as Promise<RunJournal | null>,
    recovery: (action) =>
      ipcRenderer.invoke(IPC.runRecovery, action) as Promise<AppErrorData | null>,
    simulateInput: (input, pressed) =>
      ipcRenderer.invoke(IPC.runSimulateInput, input, pressed) as Promise<AppErrorData | null>,
    onSimTiles: (listener) => on<SimTiles>(RUN_SIM_TILES_IPC_CHANNEL, listener),
    onLine: (listener) => on<AppLine>(RUN_LINE_IPC_CHANNEL, listener),
    jogLease: (id, step) =>
      ipcRenderer.invoke(IPC.runJogLease, id, step) as Promise<boolean | null>,
    simSnapshot: () => ipcRenderer.invoke(IPC.runSimSnapshot) as Promise<void>,
    onShowRecovery(listener) {
      showRecovery.listener = listener
      if (showRecovery.queued) {
        showRecovery.queued = false
        listener()
      }
      return () => {
        if (showRecovery.listener === listener) delete showRecovery.listener
      }
    },
  },
  call: (name, args, opts) => ipcRenderer.invoke(IPC.call, name, args, opts) as Promise<CallReply>,
  project: {
    onEvent: (listener) => on<ActionEvent>(IPC.projectEvent, listener),
    snapshot: () => ipcRenderer.invoke(IPC.projectSnapshot) as Promise<ProjectSnapshot | null>,
    onBound: (listener) => on<string | null>(IPC.projectBound, listener),
  },
  agents: {
    list: () => ipcRenderer.invoke(IPC.agentsList) as Promise<readonly AgentSessionInfo[]>,
    onSessions: (listener) => on<readonly AgentSessionInfo[]>(IPC.agentSessions, listener),
    stopScript: (source) => ipcRenderer.invoke(IPC.agentsStopScript, source) as Promise<boolean>,
    localHttp: () => ipcRenderer.invoke(IPC.localHttpGet) as Promise<LocalHttpState>,
    connectInfo: () => ipcRenderer.invoke(IPC.agentsConnectInfo) as Promise<ConnectInfo>,
  },
  settings: {
    initial: initialSettings(),
    update: (patch) => ipcRenderer.invoke(IPC.settingsUpdate, patch) as Promise<CallReply>,
    onChange: (listener) => on<AppSettings>(IPC.settingsChanged, listener),
  },
  damage: {
    list: () => ipcRenderer.invoke(IPC.damageList) as Promise<readonly DamageNotice[]>,
    dismiss: () => ipcRenderer.invoke(IPC.damageDismiss) as Promise<void>,
    show: (file) => ipcRenderer.invoke(IPC.damageShow, file) as Promise<void>,
    onChange: (listener) => on<readonly DamageNotice[]>(IPC.damageChanged, listener),
  },
  evaluation: {
    get: (partId) =>
      ipcRenderer.invoke(IPC.evaluationGet, partId) as Promise<PartEvaluationView | null>,
    getPlan: (planId) =>
      ipcRenderer.invoke(IPC.evaluationPlanGet, planId) as Promise<PartEvaluationView | null>,
    partAtStep: (request) =>
      ipcRenderer.invoke(IPC.evaluationPartAtStep, request) as Promise<PartStepReply | null>,
    onChange: (listener) => on<PartEvaluationView>(IPC.evaluationChanged, listener),
  },
  files: {
    chooseOpen: () => ipcRenderer.invoke(IPC.fileChooseOpen) as Promise<string | null>,
    chooseSave: (defaultName) =>
      ipcRenderer.invoke(IPC.fileChooseSave, defaultName) as Promise<string | null>,
    chooseExport: (defaultName) =>
      ipcRenderer.invoke(IPC.fileChooseExport, defaultName) as Promise<string | null>,
    chooseExportAll: (defaultName, count) =>
      ipcRenderer.invoke(IPC.fileChooseExportAll, defaultName, count) as Promise<{
        readonly targets: readonly string[]
        readonly existing: readonly string[]
      } | null>,
    existingExports: (paths) =>
      ipcRenderer.invoke(IPC.fileExistingExports, paths) as Promise<readonly string[]>,
    chooseFont: () => ipcRenderer.invoke(IPC.fileChooseFont) as Promise<string | null>,
    chooseReference: () => ipcRenderer.invoke(IPC.fileChooseReference) as Promise<string | null>,
    chooseSvg: () => ipcRenderer.invoke(IPC.fileChooseSvg) as Promise<string | null>,
    chooseImport: () => ipcRenderer.invoke(IPC.fileChooseImport) as Promise<string | null>,
    pathOf: (file) => webUtils.getPathForFile(file),
    showInFolder: (path) => ipcRenderer.invoke(IPC.fileShowInFolder, path) as Promise<boolean>,
    recent: () => ipcRenderer.invoke(IPC.fileRecent) as Promise<readonly RecentProjectView[]>,
    forgetRecent: (path) => ipcRenderer.invoke(IPC.fileForgetRecent, path) as Promise<void>,
    view: (path) => ipcRenderer.invoke(IPC.fileView, path) as Promise<ProjectView | null>,
    rememberView: (path, view) =>
      ipcRenderer.invoke(IPC.fileRememberView, path, view) as Promise<void>,
  },
  reference: {
    mesh: (referenceId) =>
      ipcRenderer.invoke(IPC.referenceMesh, referenceId) as Promise<ReferenceMeshReply>,
    section: (request) =>
      ipcRenderer.invoke(IPC.referenceSection, request) as Promise<ReferenceSectionReply>,
    compareView: (request) =>
      ipcRenderer.invoke(IPC.referenceCompareView, request) as Promise<ReferenceCompareViewReply>,
  },
  stock: {
    inProcess: (request) =>
      ipcRenderer.invoke(IPC.stockInProcess, request) as Promise<InProcessStockReply>,
    metrics: (planId) => ipcRenderer.invoke(IPC.planMetrics, planId) as Promise<PlanMetricsReply>,
  },
  library: {
    open: (target) => ipcRenderer.invoke(IPC.libraryOpen, target ?? {}) as Promise<void>,
    onChanged: (listener) => on<LibraryChange>(IPC.libraryChanged, listener),
    context: () => ipcRenderer.invoke(IPC.libraryContext) as Promise<LibraryContext>,
    onContext: (listener) => on<LibraryContext>(IPC.libraryContextChanged, listener),
    report: (state) => ipcRenderer.send(IPC.libraryState, state),
    onCloseRequest: (listener) => on<LibraryCloseRequest>(IPC.libraryCloseRequest, listener),
    close: (quit) => ipcRenderer.invoke(IPC.libraryClose, quit === true) as Promise<void>,
  },
  shapeEditor: {
    open: (target) => ipcRenderer.invoke(IPC.shapeEditorOpen, target) as Promise<void>,
    target: () => ipcRenderer.invoke(IPC.shapeEditorTarget) as Promise<ShapeEditorTarget | null>,
    onTarget: (listener) => on<ShapeEditorTarget>(IPC.shapeEditorTargetChanged, listener),
    shown: (shown) => ipcRenderer.send(IPC.shapeEditorShown, shown),
    onShown: (listener) => on<ShapeEditorShown | null>(IPC.shapeEditorShownChanged, listener),
    shareImport: (last) => ipcRenderer.send(IPC.shapeEditorImport, last),
    lastImport: () => ipcRenderer.invoke(IPC.shapeEditorLastImport) as Promise<SharedImport | null>,
    onImport: (listener) => on<SharedImport>(IPC.shapeEditorImportChanged, listener),
  },
  help: {
    open: (target) => ipcRenderer.invoke(IPC.helpOpen, target ?? null) as Promise<void>,
    target: () => ipcRenderer.invoke(IPC.helpTarget) as Promise<HelpTarget | null>,
    onTarget: (listener) => on<HelpTarget>(IPC.helpTargetChanged, listener),
    openLicences: () => ipcRenderer.invoke(IPC.licencesOpen) as Promise<void>,
  },
  menu: {
    onAction: (listener) => {
      const handler = (_e: Electron.IpcRendererEvent, action: MenuAction, byKey?: boolean) =>
        listener(action, byKey === true)
      ipcRenderer.on(IPC.menuAction, handler)
      return () => void ipcRenderer.removeListener(IPC.menuAction, handler)
    },
  },
  canvas: {
    setZoomTarget: (on) => ipcRenderer.send(IPC.canvasZoomTarget, on === true),
    onZoom: (listener) => on<CanvasZoom>(IPC.canvasZoom, listener),
  },
  window: {
    onCloseRequest: (listener) => on<WindowCloseRequest>(IPC.windowCloseRequest, listener),
    close: (confirm) => ipcRenderer.invoke(IPC.windowClose, confirm) as Promise<CallReply>,
    closeProject: () => ipcRenderer.invoke(IPC.windowCloseProject) as Promise<boolean>,
    openProject: (name, args) =>
      ipcRenderer.invoke(IPC.windowOpenProject, name, args) as Promise<CallReply>,
    onOpenFile(listener) {
      openFiles.listener = listener
      for (const file of openFiles.queued.splice(0)) listener(file)
      return () => {
        if (openFiles.listener === listener) delete openFiles.listener
      }
    },
  },
}

contextBridge.exposeInMainWorld('dfyom', api)

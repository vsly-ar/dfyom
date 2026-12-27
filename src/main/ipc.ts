// Project and agent IPC of the GUI: every window is a session of the app host (source
// `ui:win-<id>`), so windows open, edit and save projects through the same routing as MCP.
// Also the replica snapshot, the settings, closing a project with its last window and the window
// choice for New / Open (one window per project).
// Doc: docs/architecture/llm-api.md#processes-and-hosting, docs/conventions/ui.md#app-shell,
// docs/conventions/ui.md#project-files
// Contract: src/shared/preload-api.ts
import { existsSync } from 'node:fs'
import {
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import { agentError } from '../core/agent/results'
import { laserFilePath, setupExportPaths } from '../shared/export-paths'
import type { AgentSession, SessionInfo } from '../core/agent/session'
import { sourceKey } from '../core/commands/context'
import type { AppErrorData } from '../shared/errors/app-error'
import type { AppResult } from '../shared/result'
import {
  IPC,
  type AgentSessionInfo,
  type CallReply,
  type ConnectInfo,
  type LocalHttpState,
  type OpenedWindow,
  type ProjectSnapshot,
  type ReferenceMeshReply,
  type InProcessStockReply,
  type PlanMetricsReply,
  type ReferenceCompareViewReply,
  type ReferenceSectionReply,
  type WindowCloseRequest,
} from '../shared/preload-api'
import type { Dispatcher } from '../core/commands/dispatcher'
import type { OpenProjectInfo } from '../core/project/lifecycle'
import { closeProject } from './close-project'
import { connectInfo, type Installation } from './connect-agent'
import {
  evaluationView,
  followEvaluations,
  planEvaluationView,
  partStepReply,
} from './evaluation-push'
import {
  chooseExportFile,
  chooseOpenFile,
  chooseReferenceFile,
  chooseFontFile,
  chooseSvgFile,
  chooseImportFile,
  chooseSaveFile,
  type DialogFolders,
} from './file-dialogs'
import type { AppHost } from './host/app-host'
import { abortElsewhere } from './host/stop'
import type { LocalHttpControl } from './mcp/http'
import type { SettingsStore } from './settings/store'
import { saveFailedText, type SaveAllOutcome } from './quit'
import { windowLease } from './machine/window-leases'
import { tagToolpath } from './toolpath-tags'
import { closeNeedsProject } from './window-close'
import { isOpeningCommand, openTarget } from './window-open'

/**
 * A project window (the app shell), the Library window or a Shape Editor window. Only project
 * windows keep a project open, show it for New / Open and close it with themselves.
 */
type SessionKind = 'project' | 'library' | 'shapes' | 'help'

interface WindowSession {
  readonly win: BrowserWindow
  readonly kind: SessionKind
  readonly session: AgentSession
  /** The runtime whose log the window follows (identity: a reopened project is another). */
  following: Dispatcher | undefined
  unsubscribe: (() => void) | undefined
  /** Stops the part evaluation push of the followed project (task 3.6). */
  unfollowEvaluations: (() => void) | undefined
  /** Its project was closed (or it has none to close): the next `close` goes through. */
  closeApproved: boolean
  /** A project close for this window is in flight. */
  closing: boolean
}

const NOT_A_WINDOW_ERROR: AppErrorData = {
  code: 'input.malformed',
  message: 'not a DFYOM window',
  issues: [],
  frames: [],
}
const NOT_A_WINDOW: CallReply = { ok: false, error: NOT_A_WINDOW_ERROR, retryable: false }

/** The `gesture` of `call`'s options, if a short string (anything else is ignored). */
function gestureOf(opts: unknown): string | undefined {
  const g = isPlainObject(opts) ? opts['gesture'] : undefined
  return typeof g === 'string' && g.length > 0 && g.length <= 200 ? g : undefined
}

/** DF1514: the lease `call`'s options name, as this window's (docs/modes/run-machine.md#a-hold-is-leased-df1514). */
const leaseOf = (contentsId: number, opts: unknown): string | undefined =>
  isPlainObject(opts) ? windowLease(contentsId, opts['jogLease']) : undefined

function reply(r: AppResult<{ value: unknown; revision: number }>): CallReply {
  if (r.isOk()) return { ok: true, ...r.unwrap() }
  return { ok: false, ...agentError(r.unwrapErr()) }
}

/** Agent sessions only (the indicator names them, not windows or CLI runs). */
function agentSessions(sessions: readonly SessionInfo[]): AgentSessionInfo[] {
  return sessions
    .filter((s) => s.source.kind === 'agent')
    .map((s) => ({
      source: sourceKey(s.source),
      ...(s.client === undefined ? {} : { client: s.client }),
      ...(s.key === undefined ? {} : { key: s.key }),
      ...(s.script === undefined ? {} : { script: { calls: s.script.calls } }),
    }))
}

/** Window creation, owned by src/main/index.ts (size, preload, hidden test runs). */
export interface WindowFactory {
  /** A new window, not shown yet; cascaded from `from` (docs/conventions/ui.md#project-files). */
  create(from?: BrowserWindow): BrowserWindow
  /**
   * Shows the window once it is ready to show (never in hidden test runs); `inactive` without
   * taking focus or activating the app (a window an agent opened, DF162).
   */
  reveal(win: BrowserWindow, opts?: { readonly inactive?: boolean }): void
  /** Brings the window to the front (not in hidden test runs). */
  focus(win: BrowserWindow): void
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** A successful opening reply with the window that shows the project. */
function inWindow(r: CallReply, window: OpenedWindow): CallReply {
  if (!r.ok) return r
  return { ...r, value: { ...(isPlainObject(r.value) ? r.value : {}), window } }
}

export interface WindowSessions {
  /**
   * A new window as a session, bound to `key` if given, shown when ready; ended when the window
   * closes. Cascaded from the focused window. `inactive`: shown without taking focus (an agent's
   * project, DF162). Returns the window.
   */
  open(key?: string, opts?: { readonly inactive?: boolean }): BrowserWindow
  /**
   * The app quits now (every quit question answered, src/main/index.ts): windows close without
   * closing their project first; host.shutdown closes them (unsaved changes stay recoverable).
   */
  markQuitting(): void
  /**
   * "Save all" on quit (docs/conventions/ui.md#confirmations): saves each project to its file; an
   * untitled one asks for a file with the save dialog (on its window). Stops at the first
   * cancelled dialog or failed save.
   */
  saveAll(projects: readonly OpenProjectInfo[]): Promise<SaveAllOutcome>
  /**
   * Makes the Library window a session without a project (it calls the app-scope `library.*`
   * commands; docs/conventions/ui-library-window.md), ended when it closes.
   */
  attachLibrary(win: BrowserWindow): void
  /**
   * Makes the Help window a session without a project, like the Library window (DF229): its
   * toolbar's machine controls work through it; it opens no projects.
   */
  attachHelp(win: BrowserWindow): void
  /**
   * Makes a Shape Editor window a session bound to `key` (docs/conventions/ui.md#shape-editor-window-df94):
   * it edits the project like its project window but never keeps the project open or closes it.
   */
  attachShapeEditor(win: BrowserWindow, key: string): void
  /** Whether a DFYOM window (project, Library or Shape Editor) owns these web contents. */
  isWindow(webContentsId: number): boolean
  /** Whether a project window (the app shell) owns these web contents. */
  isProjectWindow(webContentsId: number): boolean
  /** The project window showing `key`, if any. */
  projectWindow(key: string): BrowserWindow | undefined
  /** The project a window shows: its key and runtime, if bound. */
  boundProject(webContentsId: number): { key: string; dispatcher: Dispatcher } | undefined
}

export function registerProjectIpc(
  host: AppHost,
  http: LocalHttpControl,
  settings: SettingsStore,
  windows: WindowFactory,
  folders: DialogFolders,
  installation: Installation,
): WindowSessions {
  const byContents = new Map<number, WindowSession>()
  // App quit closes every project itself (host.shutdown, unsaved changes stay recoverable); set
  // only once the quit questions are answered, so a cancelled quit leaves window closing as it was.
  let quitting = false

  /**
   * Re-subscribes the window to its project's action log when its bound runtime changed (bound,
   * unbound, or the project was closed: the session unbinds from a runtime that ended).
   */
  const follow = (ws: WindowSession) => {
    const bound = ws.session.bound()
    const d = bound.isSome() ? bound.unwrap() : undefined
    if (d === ws.following) return
    ws.unsubscribe?.()
    ws.unsubscribe = undefined
    ws.unfollowEvaluations?.()
    ws.unfollowEvaluations = undefined
    ws.following = d
    if (d !== undefined)
      ws.unsubscribe = d.log.subscribe({ withPatches: true }, (e) => {
        if (!ws.win.isDestroyed()) ws.win.webContents.send(IPC.projectEvent, e)
      })
    const key = ws.session.boundKey
    if (d !== undefined && key !== undefined)
      ws.unfollowEvaluations = followEvaluations(host, key, (view) => {
        if (!ws.win.isDestroyed()) ws.win.webContents.send(IPC.evaluationChanged, view)
      })
    // after subscribing: the snapshot the window takes now is followed by every later event
    if (!ws.win.isDestroyed())
      ws.win.webContents.send(IPC.projectBound, ws.session.boundKey ?? null)
  }
  host.onProjectsChanged(() => {
    for (const ws of byContents.values()) follow(ws)
  })

  /** Only a known window's main frame may call (no subframes, no navigated-away frames). */
  const sessionOf = (event: IpcMainInvokeEvent): WindowSession | undefined => {
    const frame = event.senderFrame
    const main = event.sender.mainFrame
    if (frame === null || frame.processId !== main.processId || frame.routingId !== main.routingId)
      return undefined
    return byContents.get(event.sender.id)
  }

  ipcMain.handle(
    IPC.call,
    async (event, name: unknown, args: unknown, opts: unknown): Promise<CallReply> => {
      const ws = sessionOf(event)
      if (ws === undefined || typeof name !== 'string') return NOT_A_WINDOW
      const gesture = gestureOf(opts)
      const jogLease = leaseOf(event.sender.id, opts)
      const r = await ws.session.call(name, args ?? {}, {
        ...(gesture === undefined ? {} : { gesture }),
        ...(jogLease === undefined ? {} : { jogLease }),
      })
      follow(ws)
      const out = reply(r.result)
      if (name === 'plan.toolpath.get')
        return tagToolpath(out, isPlainObject(opts) ? opts['toolpathTag'] : undefined)
      // Stop works from every window (ui.md#run-mode-safety-ui): a run job belongs to its
      // project's dispatcher, so a window without that project (another project, the Library
      // window) aborts it there; the session already reached the machine scope (DF80).
      if (out.ok || name !== 'job.abort') return out
      const elsewhere = await abortElsewhere(
        host,
        { kind: 'ui', id: `stop-${ws.win.id}` },
        ws.session.boundKey,
        args,
      )
      return elsewhere === undefined ? out : reply(elsewhere)
    },
  )

  // Same sender check for every handler: only a DFYOM window's main frame.
  ipcMain.handle(IPC.agentsList, (event) =>
    sessionOf(event) === undefined ? [] : agentSessions(host.sessions()),
  )
  // the indicator's Stop of an agent's script (llm-api.md#progress-cancellation-the-gui)
  ipcMain.handle(IPC.agentsStopScript, (event, source: unknown): boolean => {
    if (sessionOf(event) === undefined || typeof source !== 'string') return false
    const s = host
      .sessions()
      .find((x) => x.source.kind === 'agent' && sourceKey(x.source) === source)
    return s === undefined ? false : host.stopScript(s.source)
  })
  ipcMain.handle(IPC.localHttpGet, (event): LocalHttpState => {
    if (sessionOf(event) === undefined || http.server === undefined) return { enabled: false }
    return { enabled: true, port: http.server.port }
  })
  // Help → Connect an agent… (docs/conventions/ui.md#connect-an-agent-hardening-a4)
  ipcMain.handle(IPC.agentsConnectInfo, (event): ConnectInfo | null =>
    sessionOf(event) === undefined ? null : connectInfo(installation, http.server !== undefined),
  )
  ipcMain.handle(IPC.projectSnapshot, (event): ProjectSnapshot | null => {
    const ws = sessionOf(event)
    if (ws === undefined) return null
    follow(ws)
    const bound = ws.session.bound()
    const key = ws.session.boundKey
    if (bound.isNone() || key === undefined) return null
    const d = bound.unwrap()
    const info = host.list().find((p) => p.key === key)
    return {
      key,
      doc: d.doc,
      revision: d.revision,
      seq: d.log.lastSeq,
      file: info?.file ?? null,
      dirty: info?.dirty ?? false,
    }
  })

  // Part evaluations for the viewport (renderer only) and the native file dialogs (task 3.6).
  ipcMain.handle(IPC.evaluationGet, (event, partId: unknown) => {
    const ws = sessionOf(event)
    const key = ws?.session.boundKey
    if (key === undefined || typeof partId !== 'string') return null
    return evaluationView(host, key, partId)
  })
  ipcMain.handle(IPC.evaluationPlanGet, (event, planId: unknown) => {
    const ws = sessionOf(event)
    const key = ws?.session.boundKey
    if (key === undefined || typeof planId !== 'string') return null
    return planEvaluationView(host, key, planId)
  })
  ipcMain.handle(IPC.evaluationPartAtStep, (event, request: unknown) => {
    const key = sessionOf(event)?.session.boundKey
    if (key === undefined) return null
    return partStepReply(host, key, request, `window:${event.sender.id}`)
  })
  ipcMain.handle(IPC.fileChooseOpen, (event) => {
    const ws = sessionOf(event)
    return ws === undefined ? null : chooseOpenFile(ws.win, folders)
  })
  ipcMain.handle(IPC.fileChooseSave, (event, name: unknown) => {
    const ws = sessionOf(event)
    return ws === undefined
      ? null
      : chooseSaveFile(ws.win, folders, typeof name === 'string' ? name : '')
  })
  // the export paths each window chose: the only files "Show in Finder" reveals (DF48)
  const exportedPaths = new WeakMap<WebContents, Set<string>>()
  /** The chosen files, each with the laser file its program may come with (LZ6). */
  const registerExports = (sender: WebContents, chosen: readonly string[]): void => {
    const paths = exportedPaths.get(sender) ?? new Set<string>()
    for (const p of chosen) paths.add(p).add(laserFilePath(p))
    exportedPaths.set(sender, paths)
  }
  ipcMain.handle(IPC.fileChooseExport, async (event, name: unknown) => {
    const ws = sessionOf(event)
    if (ws === undefined) return null
    const path = await chooseExportFile(ws.win, folders, typeof name === 'string' ? name : '')
    if (path !== null) registerExports(event.sender, [path])
    return path
  })
  // DF234 LZ6: which of this window's chosen exports are there (a laser file beside a program,
  // which the dialog did not ask about)
  ipcMain.handle(IPC.fileExistingExports, (event, asked: unknown): string[] => {
    const known = exportedPaths.get(event.sender)
    return Array.isArray(asked)
      ? asked.filter(
          (p): p is string => typeof p === 'string' && known?.has(p) === true && existsSync(p),
        )
      : []
  })
  // DF303: "Export all setups": one dialog, the setups' files beside the chosen name registered
  // as this window's exports (so only they are revealed), and which of them exist already
  ipcMain.handle(IPC.fileChooseExportAll, async (event, name: unknown, count: unknown) => {
    const ws = sessionOf(event)
    if (ws === undefined || typeof count !== 'number' || !Number.isInteger(count) || count < 1)
      return null
    const path = await chooseExportFile(ws.win, folders, typeof name === 'string' ? name : '')
    if (path === null) return null
    const targets = setupExportPaths(path, Math.min(count, 100))
    registerExports(event.sender, targets)
    return { targets, existing: targets.filter((t) => existsSync(t)) }
  })
  ipcMain.handle(IPC.fileShowInFolder, (event, path: unknown): boolean => {
    if (typeof path !== 'string' || exportedPaths.get(event.sender)?.has(path) !== true)
      return false
    shell.showItemInFolder(path)
    return true
  })

  ipcMain.handle(IPC.fileChooseReference, (event) => {
    const ws = sessionOf(event)
    return ws === undefined ? null : chooseReferenceFile(ws.win, folders)
  })
  ipcMain.handle(IPC.fileChooseFont, (event) => {
    const ws = sessionOf(event)
    return ws === undefined ? null : chooseFontFile(ws.win, folders)
  })
  ipcMain.handle(IPC.fileChooseSvg, (event) => {
    const ws = sessionOf(event)
    return ws === undefined ? null : chooseSvgFile(ws.win, folders)
  })
  ipcMain.handle(IPC.fileChooseImport, (event) => {
    const ws = sessionOf(event)
    return ws === undefined ? null : chooseImportFile(ws.win, folders)
  })
  // The ghost's triangles (task R3): read by the worker, copied once to the renderer, which keeps
  // them per asset (docs/modes/reference-model.md#ghost-mesh-task-r3).
  ipcMain.handle(
    IPC.referenceMesh,
    async (event, referenceId: unknown): Promise<ReferenceMeshReply> => {
      const ws = sessionOf(event)
      const key = ws?.session.boundKey
      if (key === undefined || typeof referenceId !== 'string')
        return { ok: false, error: NOT_A_WINDOW_ERROR }
      const r = await host.referenceMesh(key, referenceId)
      return r.isOk()
        ? { ok: true, positions: r.unwrap().positions, edges: r.unwrap().edges }
        : { ok: false, error: agentError(r.unwrapErr()).error }
    },
  )
  // The reference section for the Shape Editor (task U3): cut in the worker, segments copied once
  // (docs/modes/design-v0.3.md#implementation-u3).
  ipcMain.handle(
    IPC.referenceSection,
    async (event, request: unknown): Promise<ReferenceSectionReply> => {
      const ws = sessionOf(event)
      const key = ws?.session.boundKey
      const req = request as {
        referenceId?: unknown
        matrix?: unknown
        level?: unknown
        fit?: unknown
      } | null
      if (
        key === undefined ||
        typeof req?.referenceId !== 'string' ||
        !Array.isArray(req.matrix) ||
        typeof req.level !== 'number'
      )
        return { ok: false, error: NOT_A_WINDOW_ERROR }
      const r = await host.referenceSection(
        key,
        req.referenceId,
        req.matrix,
        req.level,
        req.fit === true,
      )
      if (r.isErr()) return { ok: false, error: agentError(r.unwrapErr()).error }
      const { segments, loops } = r.unwrap()
      return loops === undefined ? { ok: true, segments } : { ok: true, segments, loops }
    },
  )
  // The compare overlay's distances and missing pieces (DF60 P5): measured in the worker against
  // the kept reference, copied once (docs/modes/reference-tools.md#overlay-ui).
  ipcMain.handle(
    IPC.referenceCompareView,
    async (event, request: unknown): Promise<ReferenceCompareViewReply> => {
      const ws = sessionOf(event)
      const key = ws?.session.boundKey
      const req = request as {
        referenceId?: unknown
        positions?: unknown
        threshold?: unknown
      } | null
      if (
        key === undefined ||
        typeof req?.referenceId !== 'string' ||
        !(req.positions instanceof Float32Array) ||
        typeof req.threshold !== 'number'
      )
        return { ok: false, error: NOT_A_WINDOW_ERROR }
      const r = await host.referenceCompareView(key, req.referenceId, req.positions, req.threshold)
      if (r.isErr()) return { ok: false, error: agentError(r.unwrapErr()).error }
      const { distances, missing } = r.unwrap()
      return missing === undefined ? { ok: true, distances } : { ok: true, distances, missing }
    },
  )

  // The in-process stock (cut-state C5, stock model SM-5): swept and meshed by the compute
  // worker, copied once (docs/architecture/stock-model.md#where-it-runs).
  ipcMain.handle(
    IPC.stockInProcess,
    async (event, request: unknown): Promise<InProcessStockReply> => {
      const ws = sessionOf(event)
      const key = ws?.session.boundKey
      const req = request as { planId?: unknown; zeros?: unknown; through?: unknown } | null
      const zeros = req?.zeros
      const through = req?.through
      if (
        key === undefined ||
        typeof req?.planId !== 'string' ||
        (zeros !== undefined && (typeof zeros !== 'object' || zeros === null)) ||
        (through !== undefined && typeof through !== 'string')
      )
        return { ok: false, error: NOT_A_WINDOW_ERROR }
      const r = await host.inProcessStock(
        key,
        req.planId,
        zeros as Record<string, [number, number]> | undefined,
        through,
      )
      if (r.isErr()) return { ok: false, error: agentError(r.unwrapErr()).error }
      const v = r.unwrap()
      return v === null
        ? { ok: true, mesh: null, operations: 0 }
        : { ok: true, mesh: v.mesh, operations: v.operations }
    },
  )

  // SM-11: a plan's optimisation metrics, the truth's swept in the compute worker
  // (docs/architecture/stock-model.md#optimisation-metrics-sm-11)
  ipcMain.handle(IPC.planMetrics, async (event, planId: unknown): Promise<PlanMetricsReply> => {
    const key = sessionOf(event)?.session.boundKey
    if (key === undefined || typeof planId !== 'string')
      return { ok: false, error: NOT_A_WINDOW_ERROR }
    const r = await host.planMetrics(key, planId)
    if (r.isErr()) return { ok: false, error: agentError(r.unwrapErr()).error }
    return { ok: true, metrics: r.unwrap() }
  })

  ipcMain.handle(IPC.settingsUpdate, (event, patch: unknown): CallReply => {
    if (sessionOf(event) === undefined) return NOT_A_WINDOW
    return reply(settings.update(patch).map((value) => ({ value, revision: 0 })))
  })
  settings.onChange((next) => {
    for (const win of BrowserWindow.getAllWindows())
      if (!win.isDestroyed()) win.webContents.send(IPC.settingsChanged, next)
  })

  /**
   * Closes the window's project (if this is its last window), then the window. A refusal is sent
   * to the window: unsaved changes ask for confirmation, other errors (a run) are shown.
   */
  const closeWindow = async (ws: WindowSession, confirm: boolean): Promise<CallReply> => {
    const key = closesProject(ws)
    if (key === undefined) {
      ws.closeApproved = true
      ws.win.close()
      return { ok: true, value: {}, revision: 0 }
    }
    ws.closing = true
    const r = await ws.session.call('project.close', { key, confirm })
    ws.closing = false
    const out = reply(r.result)
    if (out.ok) {
      ws.closeApproved = true
      if (!ws.win.isDestroyed()) ws.win.close()
      return out
    }
    if (!ws.win.isDestroyed()) {
      const unsaved = out.error.issues.some((i) => i.rule === 'unsavedChanges')
      const name = host.list().find((p) => p.key === key)?.name ?? key
      const request: WindowCloseRequest = unsaved
        ? { kind: 'unsavedChanges', name }
        : { kind: 'refused', error: out.error }
      ws.win.webContents.send(IPC.windowCloseRequest, request)
    }
    return out
  }
  /** The other project windows' projects (only project windows keep a project open). */
  const otherKeys = (ws: WindowSession): (string | undefined)[] =>
    [...byContents.values()]
      .filter((o) => o !== ws && o.kind === 'project')
      .map((o) => o.session.boundKey)
  /** The project closing `ws` must close first; never for a Library or Shape Editor window. */
  const closesProject = (ws: WindowSession): string | undefined =>
    ws.kind === 'project' ? closeNeedsProject(ws.session.boundKey, otherKeys(ws)) : undefined

  ipcMain.handle(IPC.windowClose, async (event, confirm: unknown): Promise<CallReply> => {
    const ws = sessionOf(event)
    if (ws === undefined) return NOT_A_WINDOW
    return closeWindow(ws, confirm === true)
  })

  // File → Close project (DF1527, docs/conventions/ui.md#project-files): the window stays, unbound
  ipcMain.handle(IPC.windowCloseProject, async (event): Promise<boolean> => {
    const ws = sessionOf(event)
    const key = ws?.session.boundKey
    if (ws === undefined || key === undefined || ws.kind !== 'project' || ws.closing) return false
    const info = () => host.list().find((p) => p.key === key)
    // the machine jobs of this project: its run, homing, probing, calibration cuts
    const machineJobs = () =>
      host
        .project(key)
        .map((d) =>
          d.jobs.list().filter((j) => j.state !== 'finished' && j.name.startsWith('run.')),
        )
        .unwrapOr([])
    ws.closing = true
    try {
      const r = await closeProject({
        runActive: () => machineJobs().length > 0,
        async stopRun() {
          const jobs = machineJobs()
          for (const j of jobs) await ws.session.call('job.abort', { jobId: j.id })
          await Promise.all(jobs.map((j) => j.result))
        },
        project: info,
        ask: (d) => dialog.showMessageBox(ws.win, d).then((a) => a.response),
        save: async () => {
          const project = info()
          return project === undefined ? { kind: 'cancelled' } : saveAll([project])
        },
        close: async (confirm) =>
          reply((await ws.session.call('project.close', { key, confirm })).result),
      })
      follow(ws)
      if (r?.ok === false && !ws.win.isDestroyed())
        ws.win.webContents.send(IPC.windowCloseRequest, {
          kind: 'refused',
          error: r.error,
        } satisfies WindowCloseRequest)
      return r?.ok === true
    } finally {
      ws.closing = false
    }
  })

  host.onSessions((sessions) => {
    const agents = agentSessions(sessions)
    for (const win of BrowserWindow.getAllWindows())
      if (!win.isDestroyed()) win.webContents.send(IPC.agentSessions, agents)
  })

  /** Makes `win` a session, bound to `key` if given; ended when the window closes. */
  const attach = (
    win: BrowserWindow,
    key: string | undefined,
    kind: SessionKind,
  ): WindowSession => {
    const session = host.openSession({ kind: 'ui', id: `win-${win.id}` })
    const ws: WindowSession = {
      win,
      kind,
      session,
      following: undefined,
      unsubscribe: undefined,
      unfollowEvaluations: undefined,
      closeApproved: false,
      closing: false,
    }
    if (key !== undefined) session.bind(key)
    const contentsId = win.webContents.id
    byContents.set(contentsId, ws)
    follow(ws)
    // Closing the last window of a project closes the project (docs/conventions/ui.md#app-shell).
    win.on('close', (event) => {
      if (quitting || ws.closeApproved) return
      if (closesProject(ws) === undefined) return
      event.preventDefault()
      if (!ws.closing) void closeWindow(ws, false)
    })
    win.on('closed', () => {
      ws.unsubscribe?.()
      ws.unfollowEvaluations?.()
      session.end()
      byContents.delete(contentsId)
    })
    return ws
  }

  /** A project window bound to `key`, other than `except`, if any. */
  const showing = (key: string, except?: WindowSession): WindowSession | undefined =>
    [...byContents.values()].find(
      (o) =>
        o !== except && o.kind === 'project' && o.session.boundKey === key && !o.win.isDestroyed(),
    )

  const focused = (target: WindowSession, asking: WindowSession, key: string): CallReply => {
    windows.focus(target.win)
    return {
      ok: true,
      value: { key, alreadyOpen: true, window: target === asking ? 'this' : 'other' },
      revision: target.session
        .bound()
        .map((d) => d.revision)
        .unwrapOr(0),
    }
  }

  // New / Open / Restore (docs/conventions/ui.md#project-files): one window per project. The
  // command runs through the session of the window that will show the project, so it binds that
  // window exactly as `call` binds the asking one.
  ipcMain.handle(
    IPC.windowOpenProject,
    async (event, name: unknown, args: unknown): Promise<CallReply> => {
      const ws = sessionOf(event)
      if (ws === undefined || ws.kind === 'shapes' || ws.kind === 'help' || !isOpeningCommand(name))
        return NOT_A_WINDOW
      const a = isPlainObject(args) ? args : {}
      const file = name === 'project.open' && typeof a['file'] === 'string' ? a['file'] : undefined
      const target = openTarget({
        name,
        senderKey: ws.session.boundKey,
        openKey: file === undefined ? undefined : await host.openKey(file),
        windowKeys: [...byContents.values()]
          .filter((o) => o.kind === 'project')
          .map((o) => o.session.boundKey),
        bindsNone: name === 'project.recovery.resolve' && a['action'] === 'discard',
      })
      let kind = target.kind
      if (target.kind === 'focus') {
        const other = showing(target.key)
        if (other !== undefined) return focused(other, ws, target.key)
        kind = ws.session.boundKey === undefined ? 'here' : 'newWindow' // closed meanwhile
      }
      if (kind !== 'newWindow') {
        const r = await ws.session.call(name, args ?? {})
        follow(ws)
        return inWindow(reply(r.result), 'this')
      }
      // Hidden until the command succeeded: a refusal (recovery, lock, error) closes it unseen and
      // the asking window shows the answer.
      const win = windows.create(ws.win)
      const created = attach(win, undefined, 'project')
      const r = await created.session.call(name, args ?? {})
      follow(created)
      const out = reply(r.result)
      const key = created.session.boundKey
      const other = key === undefined ? undefined : showing(key, created)
      if (!out.ok || key === undefined || other !== undefined) {
        created.closeApproved = true
        win.destroy()
        // opened meanwhile by another window (the check above raced with it)
        if (out.ok && key !== undefined && other !== undefined) return focused(other, ws, key)
        return out
      }
      windows.reveal(win)
      return inWindow(out, 'new')
    },
  )

  const windowOf = (key: string): BrowserWindow | null =>
    showing(key)?.win ?? BrowserWindow.getFocusedWindow() ?? null

  /** `WindowSessions.saveAll`. */
  const saveAll = async (projects: readonly OpenProjectInfo[]): Promise<SaveAllOutcome> => {
    // its own session, so no window's binding changes; the save reaches the windows' replicas
    // through the project log like any other session's save
    const session = host.openSession({ kind: 'ui', id: 'quit' })
    try {
      for (const p of projects) {
        let args: { target?: string; confirm?: boolean } = {}
        if (p.file === null) {
          const target = await chooseSaveFile(windowOf(p.key), folders, p.name)
          if (target === null) return { kind: 'cancelled' }
          // the OS dialog already asked before replacing a file (ui.md#project-files)
          args = { target, confirm: true }
        }
        const bound = session.bind(p.key)
        const r = bound.isErr() ? bound : (await session.call('project.save', args)).result
        if (r.isErr())
          return { kind: 'failed', name: p.name, message: saveFailedText(r.unwrapErr()) }
      }
      return { kind: 'saved' }
    } finally {
      session.end()
    }
  }

  return {
    markQuitting() {
      quitting = true
    },
    saveAll,
    open(key, opts) {
      const win = windows.create(BrowserWindow.getFocusedWindow() ?? undefined)
      attach(win, key, 'project')
      windows.reveal(win, opts)
      return win
    },
    attachLibrary(win) {
      attach(win, undefined, 'library')
    },
    attachHelp(win) {
      attach(win, undefined, 'help')
    },
    attachShapeEditor(win, key) {
      attach(win, key, 'shapes')
    },
    isWindow: (id) => byContents.has(id),
    isProjectWindow: (id) => byContents.get(id)?.kind === 'project',
    projectWindow: (key) => showing(key)?.win,
    boundProject(id) {
      const ws = byContents.get(id)
      const key = ws?.session.boundKey
      const bound = ws?.session.bound()
      if (key === undefined || bound === undefined || bound.isNone()) return undefined
      return { key, dispatcher: bound.unwrap() }
    },
  }
}

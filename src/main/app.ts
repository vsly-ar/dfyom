// Electron main process, loaded by src/main/index.ts (the boot entry) once --data-dir and the hidden-run crash guard are set. Process model: docs/architecture/overview.md
// The app host (projects, library, dispatchers) is shared with the headless CLI/MCP entry
// (src/main/cli); the GUI adds windows, project IPC and local HTTP (docs/architecture/llm-api.md).
import { app, BrowserWindow, dialog, ipcMain, screen, shell } from 'electron'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { APP_NAME } from '../shared/identity'
import { RENDERER_LOG_LEVEL_ARG, type Logger, type LogLevel } from '../shared/logging'
import { IPC, SETTINGS_ARG, WINDOW_KIND_ARG, type WindowKind } from '../shared/preload-api'
import type { AppSettings } from '../shared/settings'
import type { SimPreset } from '../core/run/sim/column-map'
import { createAppHost } from './host/app-host'
import { attachCanvasZoom, registerCanvasZoomIpc } from './canvas-zoom'
import { registerProjectIpc, type WindowFactory, type WindowSessions } from './ipc'
import { startLogging } from './logging/electron'
import { MACHINE_UTILITY_ENTRY_PATH } from './machine/bundled'
import {
  keepAwake,
  pushRunStatus,
  pushRunLine,
  pushSimTiles,
  registerRunProgramIpc,
  registerJogLeaseIpc,
  registerRunRecoveryIpc,
  utilityHostFactory,
} from './machine/electron'
import type { DamageNotice } from '../shared/preload-api'
import { createDamageNotices } from './persistence/damaged'
import { createRunJournalStore, readLaunchRecord } from './persistence/run-journal'
import type { MachineClient } from '../core/run/host/client'
import { createMachineClient } from './machine/spawn'
import { createHeadRestoreStore } from './persistence/head-restore'
import { createSettingsRestoreStore } from './persistence/settings-restore'
import { openSpindleToolStore } from './persistence/spindle-tool'
import { openZeroLevelStore } from './persistence/zero-level'
import { openCutLedgerStore } from './persistence/cut-ledger'
import { createLocalHttpControl, localHttpSetting } from './mcp/http'
import { libraryHandlesMenuAction } from './library-context'
import { installAppMenu, type MenuHooks } from './menu'
import { createFileQueue, fileRoute, projectFilesFromArgv, takesInstanceLock } from './open-file'
import { createExportFiles } from './persistence/export-file'
import { createGcodeFiles } from './persistence/gcode-file'
import { createSourceFiles } from './persistence/source-files'
import { createFontCatalog } from './fonts'
import { openRunFile, registerRunFileIpc, type RunFileDeps } from './run-file'
import { recentMenuLabels, registerRecentProjectsIpc } from './recent-projects'
import { registerRememberedViewsIpc } from './remembered-views'
import { otherCopies, resolveAppData } from './persistence/paths'
import {
  quitSteps,
  runIsActive,
  saveAllLetsQuit,
  saveFailedDialog,
  STOP_RUN_DIALOG,
  stopRunConfirmed,
  unsavedChangesDialog,
  unsavedChoice,
  type QuitDialog,
} from './quit'
import { createAppStateStore, loadAppState, type AppStateStore } from './settings/app-state'
import { registerDamageIpc } from './damage-ipc'
import { createSettingsStore, loadSettings } from './settings/store'
import { createLibraryWindows, type LibraryWindows } from './library-window'
import { createHelpWindows, helpHandlesMenuAction } from './help-window'
import { shapeEditorHandlesMenuAction } from './shape-editor-context'
import { createShapeEditorWindows, type ShapeEditorWindows } from './shape-editor-window'
import { createLicencesWindow, noticesPath } from './licences-window'
import {
  LIBRARY_WINDOW_SIZE,
  libraryWindowStart,
  revealSteps,
  SHAPE_EDITOR_WINDOW_SIZE,
  HELP_WINDOW_SIZE,
  windowStart,
  windowTitle,
  type WindowStart,
} from './window-state'
import { APP_VERSION } from './version'
import { createWindowInput } from './window-input'
import { WORKER_ENTRY_PATH } from './workers/bundled'
import { SCRIPT_ENTRY_PATH } from './script/bundled'
import { createScriptSandbox } from './script/node'
import { CAVALIER_WASM_PATH } from './region2d/bundled'
import { loadHostRegion2d } from './region2d/node'
import { createNodeWorkerPool } from './workers/node'
import { installHiddenDialogs } from './hidden-dialogs'

// End-to-end tests run the app with its windows never shown (docs/conventions/testing.md#app-playwright-for-electron),
// so a test run does not cover the developer's screen or take focus. Also honoured when packaged,
// for the packaged smoke test (docs/conventions/packaging.md#smoke-test).
const hideWindows = process.env['DFYOM_HIDE_WINDOWS'] === '1'
if (hideWindows && process.platform === 'darwin') app.setActivationPolicy('accessory')
// Hidden test runs are silent too: no probe tone (probe-beep.ts) or other page audio from the app under test.
if (hideWindows) app.commandLine.appendSwitch('mute-audio')
// Nor a native dialog, which has no hidden window to stay in (DF1643)
if (hideWindows)
  installHiddenDialogs(dialog, shell, (what) =>
    process.stderr.write(`DFYOM: hidden run, not shown: ${what}\n`),
  )
// DFYOM_SWIFTSHADER=1 (the e2e fixture sets it on CI): SwiftShader is the GPU, so a machine without
// one still composites on the GPU path. Without a GPU, Chromium composites in software, and an
// off-screen (hidden test) window's software output crashes the GPU process when a resize races a
// frame's draw (Electron 45, `SoftwareOutputDeviceProxy::DrawAck`), losing every WebGL context
// (hardening DF925, docs/conventions/testing.md#app-playwright-for-electron).
if (process.env['DFYOM_SWIFTSHADER'] === '1')
  app.commandLine.appendSwitch('use-angle', 'swiftshader')

/** Windows that fired `ready-to-show` (true) or not yet (false). */
const ready = new WeakMap<BrowserWindow, boolean>()
/** How each window starts; maximized / full screen apply when it is shown (never in hidden runs). */
const starts = new WeakMap<BrowserWindow, WindowStart>()
/** Windows whose page finished loading: their preload listens for files to open. */
const loaded = new WeakSet<BrowserWindow>()

/**
 * A window, not shown yet (`windowFactory` shows it). A project window is cascaded from `from`
 * with its size (docs/conventions/ui.md#project-files); without one, the remembered last window
 * (#remembered-window-state-and-dialog-folders), else the default size, centred. The Library window
 * (docs/conventions/ui-library-window.md) and the Shape Editor window (ui.md#shape-editor-window-df94)
 * start from their own remembered bounds.
 */
function createAppWindow(
  log: Logger,
  level: LogLevel,
  settings: AppSettings,
  appState: AppStateStore,
  kind: WindowKind,
  from: BrowserWindow | undefined,
): BrowserWindow {
  const workAreas = screen.getAllDisplays().map((d) => d.workArea)
  const primary = screen.getPrimaryDisplay().workArea
  const library = kind === 'library'
  const shapes = kind === 'shapes'
  const help = kind === 'help'
  // each of the tool windows has its own size and record; project windows cascade
  const own = library || shapes || help
  const start = own
    ? libraryWindowStart(
        library
          ? appState.get().libraryWindow
          : shapes
            ? appState.get().shapeEditorWindow
            : appState.get().helpWindow,
        workAreas,
        primary,
      )
    : windowStart({
        source: from === undefined || from.isDestroyed() ? undefined : from.getNormalBounds(),
        saved: appState.get().window,
        othersOpen: BrowserWindow.getAllWindows().length > 0,
        workAreas,
        primary,
      })
  const version = APP_VERSION
  const win = new BrowserWindow({
    ...(library
      ? LIBRARY_WINDOW_SIZE
      : shapes
        ? SHAPE_EDITOR_WINDOW_SIZE
        : help
          ? HELP_WINDOW_SIZE
          : { width: 1440, height: 900 }),
    ...start.bounds,
    // docs/conventions/ui.md#app-shell; the tool windows need less, Help least
    minWidth: help ? 720 : own ? 820 : 1024,
    minHeight: help ? 480 : own ? 520 : 640,
    show: false,
    title: windowTitle(library ? 'Library' : shapes ? 'Shapes' : help ? 'Help' : APP_NAME, version),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // a hidden test window must keep rendering and running timers at full rate
      backgroundThrottling: !hideWindows,
      // ... and drawing: a window never shown gets frames (and takes mouse input) only about once a
      // second, so each Playwright action waited 1–4 s and screenshots hung (hardening DF901, DF873,
      // DF883). Rendered off screen it draws at 60 frames a second when anything changes, idle
      // otherwise (docs/conventions/testing.md#app-playwright-for-electron). Test runs only.
      offscreen: hideWindows,
      // Read by the preload: renderers forward entries at the instance level, and apply the
      // settings (theme, motion, layout) before the first render; the window kind picks the screen.
      additionalArguments: [
        `${RENDERER_LOG_LEVEL_ARG}=${level}`,
        `${SETTINGS_ARG}=${encodeURIComponent(JSON.stringify(settings))}`,
        `${WINDOW_KIND_ARG}=${kind}`,
      ],
    },
  })
  log.debug({ win: win.id, kind, from: from?.id }, 'window created')
  ready.set(win, false)
  starts.set(win, start)
  win.once('ready-to-show', () => ready.set(win, true))
  win.webContents.once('did-finish-load', () => loaded.add(win))
  // Cmd/Ctrl + plus, minus, 0 zoom the canvas under the pointer, not the interface (DF335)
  attachCanvasZoom(win)
  // A file dropped where the window does not take it must not replace the app with the file
  // (v0.6 IM9: the project window imports drops itself, docs/modes/import.md#ui).
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  // No window opens another page or a browser (DF229, docs/conventions/ui.md#help-window-df229).
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // The native title adds the app name and version to the document title (ui.md#app-shell).
  win.on('page-title-updated', (event, title) => {
    event.preventDefault()
    win.setTitle(windowTitle(title, version))
  })
  // The last moved, resized or closed window is remembered for the next launch; the Library and
  // Shape Editor windows have their own records.
  const remember = () => {
    if (win.isDestroyed() || win.isMinimized()) return
    const state = {
      bounds: win.getNormalBounds(),
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen(),
    }
    if (library) appState.setLibraryWindow(state)
    else if (shapes) appState.setShapeEditorWindow(state)
    else if (help) appState.setHelpWindow(state)
    else appState.setWindow(state)
  }
  win.on('resize', remember)
  win.on('move', remember)
  win.on('maximize', remember)
  win.on('unmaximize', remember)
  win.on('enter-full-screen', remember)
  win.on('leave-full-screen', remember)
  win.on('close', remember)

  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devServerUrl) {
    void win.loadURL(devServerUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

/** Creates, shows and focuses windows; hidden test runs never show or focus one. */
function windowFactory(
  log: Logger,
  level: LogLevel,
  settings: () => AppSettings,
  appState: AppStateStore,
  isLibrary: (win: BrowserWindow) => boolean,
): WindowFactory & {
  createLibrary(): BrowserWindow
  createShapeEditor(): BrowserWindow
  createHelp(): BrowserWindow
} {
  // DF162: a window an agent opened is shown without taking focus (ui.md#project-files)
  const show = (win: BrowserWindow, inactive: boolean) => {
    const steps = revealSteps(starts.get(win), inactive)
    if (steps.inactive) win.showInactive()
    else win.show()
    if (steps.maximize) win.maximize()
    if (steps.fullScreen) win.setFullScreen(true)
  }
  return {
    // a project window never cascades from the Library window (another size and place)
    create: (from) =>
      createAppWindow(
        log,
        level,
        settings(),
        appState,
        'project',
        from !== undefined && isLibrary(from) ? undefined : from,
      ),
    createLibrary: () => createAppWindow(log, level, settings(), appState, 'library', undefined),
    createShapeEditor: () => createAppWindow(log, level, settings(), appState, 'shapes', undefined),
    createHelp: () => createAppWindow(log, level, settings(), appState, 'help', undefined),
    reveal(win, opts) {
      if (hideWindows || win.isDestroyed()) return
      const inactive = opts?.inactive === true
      if (ready.get(win) === true) show(win, inactive)
      else win.once('ready-to-show', () => show(win, inactive))
    },
    focus(win) {
      if (hideWindows || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.focus()
    },
  }
}

// The app's name in the Dock, app menu and task switcher, and the default `userData` folder name;
// `productName` gives the same when run as `electron .`, but not when run on a built file
// (`electron out/main/index.js`, the end-to-end tests). In development the macOS bundle name
// still says "Electron" unless `npm run dev` renamed it (scripts/dev-app-name.mjs).
// Doc: docs/conventions/ui.md#app-name-and-icon. Must be set before `ready`.
app.setName(APP_NAME)

// `--data-dir` (docs/architecture/persistence.md#files-and-folders) moves all app data: Electron's
// `userData` (Chromium profile) and the log folder too, so one flag isolates a run (the end-to-end
// tests use it). Must be set before `ready`.
const dataDir = resolveAppData(process.argv)
if (dataDir !== undefined) {
  app.setPath('userData', resolve(dataDir))
  app.setAppLogsPath(join(resolve(dataDir), 'logs'))
}

// Opening `.dfyom` files from Finder (docs/conventions/ui.md#project-files, hardening U5): macOS
// sends `open-file` before `ready` when a file launched the app, so files wait in a queue until
// the first window exists; so do the first launch's file arguments.
const fileQueue = createFileQueue()
app.on('open-file', (event, path) => {
  event.preventDefault()
  fileQueue.push(path)
})
for (const file of projectFilesFromArgv(process.argv, process.cwd())) fileQueue.push(file)

// One app instance per data folder: a second launch hands its arguments to this one and quits
// (Electron keys the lock by `userData`, set above). Not taken by the development build without
// `--data-dir`, so `npm run dev` never hands itself to an installed DFYOM.
const primary = !takesInstanceLock(app.isPackaged, dataDir) || app.requestSingleInstanceLock()
/** A second launch without files: bring a window to the front (set once the app is ready). */
let onBareSecondLaunch: (() => void) | undefined
app.on('second-instance', (_event, argv, workingDirectory) => {
  const files = projectFilesFromArgv(argv, workingDirectory)
  if (files.length === 0) onBareSecondLaunch?.()
  for (const file of files) fileQueue.push(file)
})
if (!primary) app.quit()

void app.whenReady().then(async () => {
  // a second instance quits without starting anything
  if (!primary) return
  const { log, level, instance, forward, report } = await startLogging()
  // A GPU process crash (a driver reset, DF925) loses every window's WebGL context; three.js
  // restores it when Chromium has restarted the process. Logged so a blank or redrawn 3D view has
  // its cause in the log. Only the GPU's: the app ends its own utility processes.
  app.on('child-process-gone', (_e, d) => {
    if (d.type !== 'GPU' || d.reason === 'clean-exit') return
    log.warn({ reason: d.reason, exitCode: d.exitCode }, 'GPU process gone')
  })
  // The 2D port: synchronously for the dispatcher, the same bytes for the worker lanes
  // (docs/architecture/shapes.md#where-the-2d-layer-runs). The module ships with the app.
  const region2d = loadHostRegion2d(CAVALIER_WASM_PATH, log)
  if (region2d.isErr()) {
    report(region2d.unwrapErr(), { kind: 'system', name: 'app.start' })
    app.exit(1)
    return
  }
  const { port: region2dPort, wasm: region2dWasm } = region2d.unwrap()
  // The app-wide compute pool (docs/architecture/workers.md#lanes-and-pool). Workers spawn lazily;
  // the host prewarms the geometry worker when the first project opens.
  const workers = createNodeWorkerPool({
    entryPath: WORKER_ENTRY_PATH,
    log,
    logLevel: level,
    forward,
    region2dWasm,
  })
  // EX5, EX12: files of the app data that cannot be read, told in the windows
  const damage = createDamageNotices()
  const onDamage = (n: DamageNotice) => damage.add(n)
  // The app instance's one machine connection (docs/modes/run-v0.1.md#processes): the host runs in
  // a utility process started by run.connection.open; it is `services.machine` of every project
  // dispatcher. Its status is pushed to renderers.
  // DF129: the journal of real runs in the app data, and the power-save blocker while they stream
  // (docs/modes/run-recovery.md#what-dfyom-keeps). The last run's journal is read now: an
  // interrupted run (a crash: `appCrashed`) is the recovery panel's record again (RC6, below).
  const runJournal = createRunJournalStore({
    appData: app.getPath('userData'),
    log: log.child({ scope: 'run.journal' }),
  })
  const launchRun = await readLaunchRecord(app.getPath('userData'), log, undefined, onDamage)
  // DF712: the tool the last session left in the real machine's spindle, if no other copy of the app
  // used a machine since (DF1536)
  const spindleTool = await openSpindleToolStore({
    appData: app.getPath('userData'),
    others: otherCopies(app.getPath('userData')),
    log: log.child({ scope: 'run.spindleTool' }),
  })
  // DF1558: on which surface the real machine's Z zero is, also when another copy set it (DF1571)
  const zeroLevel = openZeroLevelStore({
    appData: app.getPath('userData'),
    others: otherCopies(app.getPath('userData')),
    log: log.child({ scope: 'run.zeroLevel' }),
  })
  // DF1692: what the real machine cut, of every plan: the journal holds the last run only
  const cutLedger = await openCutLedgerStore({
    appData: app.getPath('userData'),
    log: log.child({ scope: 'run.cutLedger' }),
  })
  if (launchRun !== undefined)
    log.info(
      {
        reason: launchRun.lastRun?.interruption?.reason,
        jobId: launchRun.lastRun?.jobId ?? launchRun.operations?.jobId,
      },
      'last run journal found',
    )
  // DF129 RC4: the setting, once the settings store exists (below)
  let autoReconnect = (): boolean => true
  // DF227 SM4b: the remembered simulation quality, once the settings store exists (below)
  let simPreset = (): SimPreset => 'balanced'
  // DF227 SM8: the setting "Practice errors"
  let simPractice = (): boolean => false
  // DF1157: the app setting, for the projects' toolpaths (docs/modes/safe-links.md)
  let trustSetup = (): boolean => false
  // DF1532: the setting "Experimental"
  let experimental = (): boolean => false
  const windowInput = createWindowInput()
  const machine: MachineClient = createMachineClient({
    factory: utilityHostFactory(MACHINE_UTILITY_ENTRY_PATH),
    log,
    logLevel: level,
    forward,
    proc: 'utility',
    journal: runJournal,
    spindleTool,
    zeroLevel,
    cutLedger,
    // DF221: the original $20/$21 while Work area calibration has them off
    settingsRestore: createSettingsRestoreStore({
      appData: app.getPath('userData'),
      others: otherCopies(app.getPath('userData')),
      log: log.child({ scope: 'run.settingsRestore' }),
      onDamage,
    }),
    // DF234 LZ3: the spindle's $32/$30/$31 while a run has the laser's in the controller
    headRestore: createHeadRestoreStore({
      appData: app.getPath('userData'),
      log: log.child({ scope: 'run.headRestore' }),
      onDamage,
    }),
    keepAwake: keepAwake({
      log: log.child({ scope: 'run.keepAwake' }),
      onHeld: (held) => machine.sleepLockHeld(held),
    }),
    autoReconnect: () => autoReconnect(),
    simPreset: () => simPreset(),
    simPractice: () => simPractice(),
  })
  machine.onStatus(pushRunStatus)
  // DF227 SM4: the simulated stock's tiles (docs/modes/run-simulation.md#implementation-sm4)
  machine.onSimTiles(pushSimTiles)
  // DF1205: the app's own lines, for the Console (docs/modes/run-console.md#ui)
  machine.onLine(pushRunLine)
  // DF129 RC6: the interrupted run found at launch (docs/modes/run-recovery.md#implementation-rc6)
  if (launchRun !== undefined) machine.restoreLaunch(launchRun)
  const gcodeFiles = createGcodeFiles()
  const created = await createAppHost({
    appData: app.getPath('userData'),
    appVersion: APP_VERSION,
    instanceId: instance,
    log,
    report,
    workers,
    machine,
    exportFiles: createExportFiles(),
    gcodeFiles,
    sourceFiles: createSourceFiles(),
    fonts: createFontCatalog(),
    region2d: region2dPort,
    trustSetup: () => trustSetup(),
    experimental: () => experimental(),
    inputHeard: windowInput.heard,
    sandbox: createScriptSandbox({ entryPath: SCRIPT_ENTRY_PATH }),
  })
  if (created.isErr()) {
    report(created.unwrapErr(), { kind: 'system', name: 'app.start' })
    app.exit(1)
    return
  }
  const host = created.unwrap()
  void host.listRecovery().then((r) => {
    if (r.isOk()) log.info({ count: r.unwrap().length }, 'recoverable projects found')
    else log.warn({ err: r.unwrapErr().toJSON() }, 'recovery scan failed')
  })

  // App settings (docs/conventions/ui.md#settings), before anything that depends on them.
  const appData = app.getPath('userData')
  const settings = createSettingsStore({
    appData,
    initial: await loadSettings(appData, log, { onDamage }),
    log: log.child({ scope: 'settings' }),
  })
  autoReconnect = () => settings.get().autoReconnect
  simPreset = () => settings.get().simQuality
  simPractice = () => settings.get().simPractice
  trustSetup = () => settings.get().advancedUser
  experimental = () => settings.get().experimental
  // Remembered window bounds and dialog folders (docs/conventions/ui.md#remembered-window-state-and-dialog-folders).
  const appState = createAppStateStore({
    appData,
    initial: await loadAppState(appData, log),
    log: log.child({ scope: 'app-state' }),
  })

  // Local HTTP for agents: on by default, loopback only, token, Host/Origin checks
  // (docs/architecture/llm-api.md#local-http). The "Allow local agents to connect" setting
  // switches it; `--mcp-http=off|<port>` overrides the setting at start for one run.
  const httpSetting = localHttpSetting(process.argv, settings.get().allowLocalAgents)
  const http = createLocalHttpControl({
    host,
    appVersion: APP_VERSION,
    log,
    machine,
    ...(httpSetting.port === undefined ? {} : { port: httpSetting.port }),
  })
  const switchHttp = (enabled: boolean) =>
    void http.setEnabled(enabled).then((r) => {
      if (r.isErr()) report(r.unwrapErr(), { kind: 'system', name: 'mcp.http' })
    })
  if (httpSetting.enabled) switchHttp(true)
  settings.onChange((next, previous) => {
    if (next.allowLocalAgents !== previous.allowLocalAgents) switchHttp(next.allowLocalAgents)
  })

  // set below; the factory asks them which window is a tool window (never cascaded from)
  const library: { current?: LibraryWindows } = {}
  const shapeEditors: { current?: ShapeEditorWindows } = {}
  const windows = windowFactory(
    log.child({ scope: 'windows' }),
    level,
    () => settings.get(),
    appState,
    (win) =>
      library.current?.isLibrary(win) === true || shapeEditors.current?.isShapeEditor(win) === true,
  )
  const sessions: WindowSessions = registerProjectIpc(host, http, settings, windows, appState, {
    packaged: app.isPackaged,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
    execPath: process.execPath,
    mainDir: __dirname,
  })
  // DF84: the streamed program for run mode's gCode panel (renderer only)
  registerRunProgramIpc(machine, (id) => sessions.isWindow(id))
  registerRunRecoveryIpc(machine, (id) => sessions.isWindow(id))
  registerJogLeaseIpc(machine, (id) => sessions.isWindow(id))
  registerDamageIpc(damage, (id) => sessions.isWindow(id))
  // DF93: external gCode files for a run (docs/modes/run.md#run-an-external-g-code-file-df93)
  const runFiles: RunFileDeps = {
    folders: appState,
    recent: appState,
    files: gcodeFiles,
    isWindow: (id) => sessions.isWindow(id),
    hasProject: (id) => sessions.boundProject(id) !== undefined,
    openWindow: () => sessions.open(),
    show(win, path) {
      windows.focus(win)
      const send = () => {
        if (!win.isDestroyed()) win.webContents.send(IPC.runFileShow, path)
      }
      if (loaded.has(win)) send()
      else win.webContents.once('did-finish-load', send)
    },
  }
  registerRunFileIpc(runFiles)
  registerCanvasZoomIpc()
  // The one Library window (docs/conventions/ui-library-window.md): created hidden, shown by the
  // factory (never in hidden test runs).
  const libraryWindows = createLibraryWindows(host, sessions, {
    create: () => windows.createLibrary(),
    reveal: (win) => windows.reveal(win),
    focus: (win) => windows.focus(win),
  })
  library.current = libraryWindows
  // One Shape Editor window per project (docs/conventions/ui.md#shape-editor-window-df94, DF94)
  const shapeEditorWindows = createShapeEditorWindows(host, sessions, {
    create: () => windows.createShapeEditor(),
    reveal: (win) => windows.reveal(win),
    focus: (win) => windows.focus(win),
  })
  shapeEditors.current = shapeEditorWindows
  // Help → Open-source licences (docs/conventions/packaging.md#third-party-notices)
  const licences = createLicencesWindow({
    path: noticesPath(app.isPackaged, process.resourcesPath, app.getAppPath()),
    hidden: hideWindows,
  })
  // About DFYOM's Open-source licences button (DF960)
  ipcMain.handle(IPC.licencesOpen, (event) => {
    if (sessions.isWindow(event.sender.id)) licences.open()
  })
  // The one Help window (DF229, docs/conventions/ui.md#help-window-df229)
  const helpWindows = createHelpWindows(sessions, {
    create: () => windows.createHelp(),
    reveal: (win) => windows.reveal(win),
    focus: (win) => windows.focus(win),
  })
  /** Not a project window: the Library, a Shape Editor, the Help or the licences window. */
  const toolWindow = (win: BrowserWindow) =>
    libraryWindows.isLibrary(win) ||
    shapeEditorWindows.isShapeEditor(win) ||
    helpWindows.isHelp(win) ||
    licences.isLicences(win)
  // The last focused project window: menu items the Library window does not handle go there.
  let lastProjectWindow: BrowserWindow | undefined
  app.on('browser-window-focus', (_e, win) => {
    if (!toolWindow(win)) lastProjectWindow = win
  })
  // New / Open without any window (macOS): an empty window, whose start panel offers both.
  const menuHooks: MenuHooks = {
    noWindow: () => sessions.open(),
    openLicences: () => licences.open(),
    openHelp: () => helpWindows.open(),
    // DF960: no project window to show the dialog in (docs/conventions/ui.md#about-dfyom-df960)
    openAbout: () => {
      if (hideWindows) return
      app.setAboutPanelOptions({
        applicationName: APP_NAME,
        applicationVersion: APP_VERSION,
        version: '',
        copyright: 'GPL-3.0-or-later',
      })
      app.showAboutPanel()
    },
    openRunFile: () => {
      const focused = BrowserWindow.getFocusedWindow() ?? undefined
      const asking =
        focused !== undefined && sessions.isWindow(focused.webContents.id) ? focused : undefined
      void openRunFile(asking, undefined, runFiles)
    },
    openLibrary: () => {
      const focused = BrowserWindow.getFocusedWindow() ?? undefined
      libraryWindows.open(
        focused !== undefined && libraryWindows.isLibrary(focused) ? undefined : focused,
      )
    },
    target: (action) => {
      const focused =
        BrowserWindow.getFocusedWindow() ??
        BrowserWindow.getAllWindows().find((w) => !licences.isLicences(w))
      if (focused === undefined) return undefined
      const library = libraryWindows.isLibrary(focused)
      const shapes = shapeEditorWindows.isShapeEditor(focused)
      // the licences window runs nothing; the Library and Shape Editor windows run their own items
      if (!toolWindow(focused)) return focused
      // the Help window runs F1 (its search); the rest goes to a project window
      if (helpWindows.isHelp(focused) && helpHandlesMenuAction(action)) return focused
      if (library && libraryHandlesMenuAction(action)) return focused
      if (shapes && shapeEditorHandlesMenuAction(action)) return focused
      // a Shape Editor window passes the rest to its project's window (Save saves that project)
      const own = shapes ? shapeEditorWindows.projectWindowOf(focused) : undefined
      if (own !== undefined) return own
      const project =
        lastProjectWindow !== undefined && !lastProjectWindow.isDestroyed()
          ? lastProjectWindow
          : BrowserWindow.getAllWindows().find((w) => !toolWindow(w))
      return project
    },
  }
  // DF114: recent projects (docs/conventions/ui.md#project-files): every project opened or saved
  // with a file, by any source; File → Open Recent routes a file like one from Finder (below).
  const home = homedir()
  const installMenu = () => {
    const paths = appState.get().recentProjects.map((p) => p.path)
    const labels = recentMenuLabels(paths, home)
    installAppMenu({
      ...menuHooks,
      hotkeys: settings.get().hotkeys,
      recent: {
        items: paths.map((path, i) => ({ path, label: labels[i] ?? path })),
        open: (path) => fileQueue.push(path),
        clear: () => {
          appState.clearProjects()
          if (app.isPackaged && !hideWindows) app.clearRecentDocuments()
          installMenu()
        },
      },
    })
  }
  installMenu()
  // DF677: View › Jog and Dock show the keys chosen in Settings › Hotkeys
  settings.onChange((next, previous) => {
    if (next.hotkeys !== previous.hotkeys) installMenu()
  })
  host.onProjectFile((file) => {
    appState.rememberProject(file, Date.now())
    // the OS list (Dock menu, Finder's recent items) only for the installed app, never test runs
    if (app.isPackaged && !hideWindows) app.addRecentDocument(file)
    installMenu()
  })
  // DF362, DF363: where each project was left and each library machine's last serial port
  registerRememberedViewsIpc({
    store: appState,
    isProjectWindow: (id) => sessions.isProjectWindow(id),
  })
  registerRecentProjectsIpc({
    recent: appState,
    home,
    isProjectWindow: (id) => sessions.isProjectWindow(id),
    changed: installMenu,
  })
  // A project an agent opens gets its own window, which stays open after the session ends and is
  // shown without taking focus (DF162); the user's New / Open choose their window in ipc.ts (docs/conventions/ui.md#project-files).
  host.onProjectOpened((key, source) => {
    if (source.kind === 'agent') sessions.open(key, { inactive: true })
  })
  const first = sessions.open()
  // DF129 RC6: the first window shows the recovery panel of a run interrupted by a crash (Run mode)
  if (machine.status().lastRun?.interruption?.launch !== undefined) {
    const send = () => {
      if (!first.isDestroyed()) first.webContents.send(IPC.runShowRecovery)
    }
    if (loaded.has(first)) send()
    else first.webContents.once('did-finish-load', send)
  }
  app.on('activate', () => {
    // the licences window alone is not an app window
    if (BrowserWindow.getAllWindows().every((w) => licences.isLicences(w))) sessions.open()
  })

  // Files from Finder, launch arguments and second launches (ui.md#project-files, U5): one project
  // window runs File → Open's own path with each (recovery, lock and error prompts included).
  // oldest first, so "the first project window" is the one opened first
  const projectWindows = () =>
    BrowserWindow.getAllWindows()
      .filter(
        (w) => !w.isDestroyed() && sessions.isProjectWindow(w.webContents.id) && !toolWindow(w),
      )
      .sort((a, b) => a.id - b.id)
  const liveLastProject = () =>
    lastProjectWindow !== undefined && !lastProjectWindow.isDestroyed()
      ? lastProjectWindow
      : undefined
  fileQueue.start((file) => {
    const wins = projectWindows()
    const route = fileRoute(
      wins.map((w) => ({
        id: w.id,
        hasProject: sessions.boundProject(w.webContents.id) !== undefined,
      })),
      liveLastProject()?.id,
    )
    const win =
      (route.kind === 'window' ? wins.find((w) => w.id === route.id) : undefined) ?? sessions.open()
    log.info({ win: win.id, route: route.kind }, 'project file handed to a window')
    windows.focus(win)
    const send = () => {
      if (!win.isDestroyed()) win.webContents.send(IPC.windowOpenFile, file)
    }
    if (loaded.has(win)) send()
    else win.webContents.once('did-finish-load', send)
  })
  onBareSecondLaunch = () => {
    const win = liveLastProject() ?? projectWindows()[0]
    if (win === undefined) sessions.open()
    else windows.focus(win)
    if (!hideWindows) app.focus({ steal: true })
  }

  // Quitting asks first (docs/conventions/ui.md#confirmations): during a run whether to stop it
  // (docs/modes/run-v0.1.md#machine-host-and-protocol; quitting anyway stops it under control
  // below: hold, then reset, never by just closing the port), then one confirmation for every
  // project with unsaved changes. Each question is asked only if still needed when its turn comes.
  // Paths that skip `before-quit` (app.exit after a failed start or a crash) never ask; the
  // headless CLI has its own entry (src/main/cli).
  let quitConfirmed = false
  let asking = false
  const unsavedProjects = () => host.list().filter((p) => p.dirty)
  const ask = (options: QuitDialog) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    return (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).then(
      (r) => r.response,
    )
  }
  const confirmQuit = async (): Promise<boolean> => {
    if (runIsActive(machine.status().job?.phase) && !stopRunConfirmed(await ask(STOP_RUN_DIALOG)))
      return false
    const unsaved = unsavedProjects()
    if (unsaved.length === 0) return true
    const choice = unsavedChoice(await ask(unsavedChangesDialog(unsaved.map((p) => p.name))))
    if (choice !== 'saveAll') return choice === 'discard'
    const saved = await sessions.saveAll(unsavedProjects())
    if (saved.kind === 'failed') await ask(saveFailedDialog(saved.name, saved.message))
    return saveAllLetsQuit(saved)
  }
  app.on('before-quit', (event) => {
    const steps = quitSteps({
      runActive: runIsActive(machine.status().job?.phase),
      unsaved: unsavedProjects(),
    })
    // the Library window's unsaved draft first: it asks Save / Discard / Cancel and quits after
    if (!quitConfirmed && !libraryWindows.readyToQuit()) {
      event.preventDefault()
      return
    }
    if (quitConfirmed || steps.length === 0) {
      sessions.markQuitting()
      return
    }
    event.preventDefault()
    if (asking) return
    asking = true
    void confirmQuit()
      .then((ok) => {
        if (!ok) return
        quitConfirmed = true
        app.quit()
      })
      .finally(() => {
        asking = false
      })
  })

  // Quit: end agent sessions, close projects (unsaved changes not saved above stay recoverable), then the machine
  // connection under control (the host stops a running job: hold, reset; at most 3 s) and workers.
  let stopped = false
  app.on('will-quit', (event) => {
    if (stopped) return
    event.preventDefault()
    void (async () => {
      await http.setEnabled(false)
      await settings.flush()
      await appState.flush()
      await host.shutdown()
      await machine.shutdown(3000)
      await runJournal.flush()
      await spindleTool.flush()
      await zeroLevel.flush()
      await cutLedger.flush()
      workers.terminate()
    })().finally(() => {
      stopped = true
      app.quit()
    })
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

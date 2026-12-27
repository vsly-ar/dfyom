/**
 * Contract of the API the preload script exposes to the renderer as `window.dfyom`.
 * Implemented in src/preload/index.ts. Design: docs/architecture/overview.md#ipc
 *
 * Keep this surface small and typed; every capability added here must also be
 * reachable by LLM agents (docs/architecture/llm-api.md).
 */
import type { ActionEvent } from '../core/commands/action-log'
import type { CanvasZoom } from './canvas-zoom'
import type { EvaluationStatus } from '../core/design/evaluation'
import type { FittedLoop } from '../core/design/reference-section'
import type { PartEvaluation } from '../core/geometry/evaluate'
import type { StepEdges } from '../core/geometry/step-edges'
import type { ProjectDoc } from '../core/project/document'
import type { PlanMetrics } from '../core/plan/metrics'
import type { RunProgram, RunStatus } from '../core/run/service'
import type { RunJournal } from '../core/run/journal'
import type { JogHoldBy, JogLeaseState, JogLeaseStep } from '../core/run/host/jog-leases'
import type { SimulatedInput } from '../core/run/host/protocol'
import type { SimTiles } from '../core/run/sim/tiles'
import type { AppLine } from '../core/run/host/protocol'
import type { DxfImportReport } from '../core/import/dxf'
import type { SvgImportReport } from '../core/import/svg'
import type { LibraryTabKind } from '../core/library/item'
import type { LibraryChange } from '../core/library/library'
import type { UnitSystem } from '../core/project/document'
import type { AppErrorData } from './errors/app-error'
import type { LogLevel, LogRecord } from './logging'
import type { ProjectView, RememberedPort } from './remembered-views'
import type { AppSettings, AppSettingsPatch, DroppedSetting } from './settings'

/** Main → renderer push of the machine status (docs/modes/run-v0.1.md#status). */
export const RUN_STATUS_IPC_CHANNEL = 'dfyom:run.status'
/**
 * Main → renderer push of the simulated stock's changed tiles (hardening DF227 SM4,
 * docs/modes/run-simulation.md#where-it-runs). Renderer only.
 */
export const RUN_SIM_TILES_IPC_CHANNEL = 'dfyom:run.simTiles'
/** DF1205: a line the app sent the controller itself, with its answer (main → windows). */
export const RUN_LINE_IPC_CHANNEL = 'dfyom:run.line'

/**
 * Project and agent IPC (docs/architecture/llm-api.md#processes-and-hosting): every window is a
 * session of the app host (source `ui:win-<id>`), like an MCP session.
 */
/** DF129 RC5: the recovery panel's actions (renderer only, docs/modes/run-recovery.md#implementation-rc5). */
export type RunRecoveryAction = 'reconnectNow' | 'dismiss' | 'powerLost'

/** A file of the app data that could not be read (docs/architecture/persistence.md#files-that-cannot-be-read). */
export type DamageNotice = {
  /** Where the file is kept; absent when it could not be. */
  readonly file?: string
  /** It holds content of a newer DFYOM (docs/architecture/file-versions.md), so it is no damage. */
  readonly newer?: boolean
} & (
  | { readonly kind: 'settings'; readonly dropped: readonly DroppedSetting[] | 'all' }
  /**
   * EX12, records of runs: the run journal (the last run cannot be continued), the soft limit
   * settings (`$20`, `$21`) of a work area calibration, the spindle settings (`$30` to `$32`) of a
   * laser run: the last two were to be written back to the machine.
   */
  | { readonly kind: 'run' | 'softLimits' | 'headSettings' }
)

export const IPC = {
  /** Renderer → main (invoke): one command, query or session tool. */
  call: 'dfyom:call',
  /** Main → renderer: action-log events (with patches) of the window's project. */
  projectEvent: 'dfyom:project.event',
  /** Main → renderer: the attached agent sessions changed (indicator). */
  agentSessions: 'dfyom:agents.sessions',
  /** Renderer → main (invoke): the attached agent sessions. */
  agentsList: 'dfyom:agents.list',
  /** Renderer → main (invoke): stop an agent session's running script (code mode). */
  agentsStopScript: 'dfyom:agents.stopScript',
  /** Renderer → main (invoke): files of the app data that could not be read (alpha EX5, EX12). */
  damageList: 'dfyom:damage.list',
  damageDismiss: 'dfyom:damage.dismiss',
  /** Renderer → main (invoke): shows a kept file in the file manager. */
  damageShow: 'dfyom:damage.show',
  /** Main → renderer: the notices changed (a new one, or answered in another window). */
  damageChanged: 'dfyom:damage.changed',
  /** Renderer → main (invoke): local HTTP state (switched by the `allowLocalAgents` setting). */
  localHttpGet: 'dfyom:agents.localHttp.get',
  /** Renderer → main (invoke): the bound project's document for the replica, or null. */
  projectSnapshot: 'dfyom:project.snapshot',
  /** Main → renderer: the window's bound project runtime changed (key, or null): re-snapshot. */
  projectBound: 'dfyom:project.bound',
  /** Renderer → main (invoke): apply a settings patch (docs/conventions/ui.md#settings). */
  settingsUpdate: 'dfyom:settings.update',
  /** Main → renderer: the settings changed (any window, or main). */
  settingsChanged: 'dfyom:settings.changed',
  /** Main → renderer: closing the window would close its project and needs the user. */
  windowCloseRequest: 'dfyom:window.closeRequest',
  /** Renderer → main (invoke): close the window and its project (`confirm` for unsaved changes). */
  windowClose: 'dfyom:window.close',
  /** Renderer → main (invoke): File → Close project; resolves true once it is closed (DF1527). */
  windowCloseProject: 'dfyom:window.closeProject',
  /** Renderer → main (invoke): run an opening command in the window that should show it. */
  windowOpenProject: 'dfyom:window.openProject',
  /**
   * Main → renderer: open this project file as File → Open would (from Finder, a launch argument
   * or a second launch; docs/conventions/ui.md#project-files, hardening U5).
   */
  windowOpenFile: 'dfyom:window.openFile',
  /** Renderer → main (invoke): the "Connect an agent" lines (`ConnectInfo`, hardening A4). */
  agentsConnectInfo: 'dfyom:agents.connectInfo',
  /** Renderer → main (invoke): a part's evaluation (mesh included when done), or null. */
  evaluationGet: 'dfyom:evaluation.get',
  /** Renderer → main (invoke): a plan's part evaluation (snapshot scene, task E3b), or null. */
  evaluationPlanGet: 'dfyom:evaluation.planGet',
  /** Renderer → main (invoke): a part or a plan's part at a step (`PartStepRequest`), or null (DF1125, DF1126). */
  evaluationPartAtStep: 'dfyom:evaluation.partAtStep',
  /**
   * Main → renderer: a part evaluation of the window's project changed (`PartEvaluationView`), a
   * design part's or a plan's part's (`planId`).
   */
  evaluationChanged: 'dfyom:evaluation.changed',
  /**
   * Renderer → main (invoke): the program a run job streamed (`RunProgram`), or null when it is
   * no longer kept (DF84, docs/modes/run.md#gcode-panel-df84).
   */
  runProgram: 'dfyom:run.program',
  /**
   * Renderer → main (invoke): DF129 RC4 auto-reconnect: `cancel` ("Stop trying") or `simulate`
   * ("Simulate a lost connection" on the virtual machine during a run); null or the refusal.
   * Renderer only. Doc: docs/modes/run-recovery.md#implementation-rc4
   */
  runReconnect: 'dfyom:run.reconnect',
  /**
   * Renderer → main (invoke): DF129 the record of the current or last run (`RunJournal`), or
   * null. Renderer only (RC5's recovery panel; agents read `run.status.get`).
   */
  runRecord: 'dfyom:run.record',
  /**
   * Renderer → main (invoke): DF134 a virtual machine input (`x`/`y`/`z` limit switch, `door`)
   * pressed or released; null or the refusal. Renderer only (practice and end-to-end tests).
   * Doc: docs/modes/run-machine.md#after-a-hard-limit-df134
   */
  runSimulateInput: 'dfyom:run.simulateInput',
  /**
   * Renderer → main (invoke): DF227 SM4 a full snapshot of the simulated stock's tiles, pushed on
   * `RUN_SIM_TILES_IPC_CHANNEL` (a window that starts drawing it). Renderer only.
   */
  runSimSnapshot: 'dfyom:run.simSnapshot',
  /**
   * Renderer → main (invoke): DF1514 a step of this window's held jog's lease (`run.jogLease`).
   * Renderer only (docs/modes/run-machine.md#a-hold-is-leased-df1514).
   */
  runJogLease: 'dfyom:run.jogLease',
  /**
   * Renderer → main (invoke): DF129 RC5 the recovery panel's actions (`RunRecoveryAction`): null
   * when done, else the refusal (`AppErrorData`). Renderer only.
   */
  runRecovery: 'dfyom:run.recovery',
  /**
   * Main → renderer: DF129 RC6 the first window at launch shows the recovery panel of a run the
   * last session left interrupted (Run mode). Renderer only (docs/modes/run-recovery.md#implementation-rc6).
   */
  runShowRecovery: 'dfyom:run.showRecovery',
  /**
   * Renderer → main (invoke): run an external gCode file (DF93): the dialog unless a path is
   * given, then the window without a project that shows it (`RunFileOpened`, or null if cancelled).
   * Doc: docs/modes/run.md#run-an-external-g-code-file-df93
   */
  runFileOpen: 'dfyom:run.fileOpen',
  /** Main → renderer: show this gCode file in Run mode (DF93). */
  runFileShow: 'dfyom:run.fileShow',
  /** Renderer → main (invoke): a gCode file's text (`RunFileReadReply`, DF93). */
  runFileRead: 'dfyom:run.fileRead',
  /** Renderer → main (invoke): the recently run gCode files, newest first (DF93). */
  runFileRecent: 'dfyom:run.fileRecent',
  /**
   * Renderer → main (invoke): the recent projects for the start panel (`RecentProjectView[]`,
   * DF114). Doc: docs/conventions/ui.md#project-files
   */
  fileRecent: 'dfyom:file.recent',
  /** Renderer → main (invoke): remove a project file from the recent projects (DF114). */
  fileForgetRecent: 'dfyom:file.forgetRecent',
  /** Renderer → main (invoke): where a project file was left (`ProjectView` or null, DF362). */
  fileView: 'dfyom:file.view',
  /** Renderer → main (invoke): remember where a project file is left (DF362). */
  fileRememberView: 'dfyom:file.rememberView',
  /** Renderer → main (invoke): a library machine's last serial port (`RememberedPort` or null, DF363). */
  runLastPort: 'dfyom:run.lastPort',
  /** Renderer → main (invoke): remember a library machine's serial port after a connect (DF363). */
  runRememberPort: 'dfyom:run.rememberPort',
  /** Renderer → main (invoke): the native "Open project" dialog; the chosen path or null. */
  fileChooseOpen: 'dfyom:file.chooseOpen',
  /** Renderer → main (invoke): the native "Save project" dialog; the chosen path or null. */
  fileChooseSave: 'dfyom:file.chooseSave',
  /** Renderer → main (invoke): the native "Export gCode" dialog; the chosen path or null (3.7). */
  fileChooseExport: 'dfyom:file.chooseExport',
  /**
   * Renderer → main (invoke): DF303 "Export all setups": the "Export gCode" dialog, then the
   * setups' files beside the chosen name (`setupExportPaths`), registered as this window's exports,
   * and which of them exist; null when cancelled.
   */
  fileChooseExportAll: 'dfyom:file.chooseExportAll',
  /**
   * Renderer → main (invoke): DF234 LZ6: which of the given paths exist, of the exports this window
   * chose and their laser files (`laserFilePath`): the OS dialog asked only about the chosen name.
   */
  fileExistingExports: 'dfyom:file.existingExports',
  /**
   * Renderer → main (invoke): reveal an exported file in Finder / the file manager (DF48); only a
   * path this window chose in its "Export gCode" dialog. Whether it was shown.
   */
  fileShowInFolder: 'dfyom:file.showInFolder',
  /** Renderer → main (invoke): the native "Import reference" dialog (STL); the path or null (R3). */
  fileChooseReference: 'dfyom:file.chooseReference',
  fileChooseFont: 'dfyom:file.chooseFont',
  /** Renderer → main (invoke): the native "Import SVG" dialog; the path or null (I1). */
  fileChooseSvg: 'dfyom:file.chooseSvg',
  fileChooseImport: 'dfyom:file.chooseImport',
  /** Renderer → main (invoke): a reference's triangles for the ghost (`ReferenceMeshReply`, R3). */
  referenceMesh: 'dfyom:reference.mesh',
  /**
   * Renderer → main (invoke): a reference's section by a face-parallel plane for the Shape Editor
   * (`ReferenceSectionReply`, U3).
   */
  referenceSection: 'dfyom:reference.section',
  /**
   * Renderer → main (invoke): what the compare overlay draws (`ReferenceCompareViewReply`, DF60
   * P5): signed distances per part vertex and the missing pieces of the last compare.
   */
  referenceCompareView: 'dfyom:reference.compareView',
  /**
   * Renderer → main (invoke): a plan's in-process stock solid (`InProcessStockReply`, cut-state
   * C5, stock model SM-5): swept and meshed by the compute worker, copied once.
   */
  stockInProcess: 'dfyom:stock.inProcess',
  /**
   * Renderer → main (invoke): a plan's optimisation metrics (`PlanMetricsReply`, stock model
   * SM-11), waiting for the truth's sweep in the compute worker.
   */
  planMetrics: 'dfyom:plan.metrics',
  /** Main → renderer: a native application menu item was chosen (`MenuAction`). */
  menuAction: 'dfyom:menu.action',
  /**
   * Renderer → main (send): whether a canvas is the zoom target now (pointer over it, or focus in
   * it; hardening DF335, docs/conventions/ui.md#canvas-zoom-df335).
   */
  canvasZoomTarget: 'dfyom:canvas.zoomTarget',
  /** Main → renderer: a canvas zoom key main took from the interface zoom (`CanvasZoom`). */
  canvasZoom: 'dfyom:canvas.zoom',
  /**
   * Renderer → main (invoke): open (or focus) the Library window on a tab / item (`LibraryTarget`),
   * with the asking window's project as its context (docs/conventions/ui-library-window.md).
   */
  libraryOpen: 'dfyom:library.open',
  /** Main → renderer (every window): a library item was added, updated or removed (`LibraryChange`). */
  libraryChanged: 'dfyom:library.changed',
  /** Library window → main (invoke): its context (`LibraryContext`). */
  libraryContext: 'dfyom:library.context',
  /** Main → Library window: its context changed (opened again, the project's library use changed). */
  libraryContextChanged: 'dfyom:library.contextChanged',
  /** Library window → main (send): its unsaved draft and tab (`LibraryWindowState`). */
  libraryState: 'dfyom:library.state',
  /** Main → Library window: closing (or quitting) needs the user's choice about the draft. */
  libraryCloseRequest: 'dfyom:library.closeRequest',
  /** Library window → main (invoke): close now, the draft was saved or discarded. */
  libraryClose: 'dfyom:library.close',
  /**
   * Project window → main (invoke): open (or focus) its project's Shape Editor window on a shape
   * (`ShapeEditorTarget`; docs/conventions/ui.md#shape-editor-window-df94).
   */
  shapeEditorOpen: 'dfyom:shapeEditor.open',
  /** Shape Editor window → main (invoke): the shape it shows (`ShapeEditorTarget`), or null. */
  shapeEditorTarget: 'dfyom:shapeEditor.target',
  /** Main → Shape Editor window: it was opened again on a shape (`ShapeEditorTarget`). */
  shapeEditorTargetChanged: 'dfyom:shapeEditor.targetChanged',
  /** Shape Editor window → main (send): the shape it shows now (`ShapeEditorShown`). */
  shapeEditorShown: 'dfyom:shapeEditor.shown',
  /**
   * Main → project window: the shape its Shape Editor window shows (`ShapeEditorShown`), null once
   * that window closed; the 3D view tints the operations using it.
   */
  shapeEditorShownChanged: 'dfyom:shapeEditor.shownChanged',
  /** Project or Shape Editor window → main (send): its project's last import (`SharedImport`). */
  shapeEditorImport: 'dfyom:shapeEditor.import',
  /** Project or Shape Editor window → main (invoke): its project's last import, or null. */
  shapeEditorLastImport: 'dfyom:shapeEditor.lastImport',
  /** Main → the project's other window: a new last import (`SharedImport`). */
  shapeEditorImportChanged: 'dfyom:shapeEditor.importChanged',
  /**
   * Any window → main (invoke): open (or focus) the one Help window on an article id or alias, with
   * an optional `#anchor`; none shows the index (docs/conventions/ui.md#help-window-df229).
   */
  helpOpen: 'dfyom:help.open',
  licencesOpen: 'dfyom:licences.open',
  /** Help window → main (invoke): the article it was opened on (`HelpTarget`). */
  helpTarget: 'dfyom:help.target',
  /** Main → Help window: it was opened again on an article (`HelpTarget`). */
  helpTargetChanged: 'dfyom:help.targetChanged',
} as const

/** Window argument (`webPreferences.additionalArguments`): which window this is. */
export const WINDOW_KIND_ARG = '--dfyom-window'
/**
 * A project window (the app shell), the one Library window, a project's Shape Editor window
 * (docs/conventions/ui.md#shape-editor-window-df94) or the one Help window (DF229).
 */
export type WindowKind = 'project' | 'library' | 'shapes' | 'help'

/**
 * What the Help window shows: an article id or alias with an optional `#anchor`, or null for the
 * index; `seq` grows with every open, so opening the same article again still navigates.
 */
export interface HelpTarget {
  readonly target: string | null
  readonly seq: number
}

/**
 * What the Shape Editor window shows: a part and, optionally, one of its shapes; `seq` grows with
 * every open request, so opening the same shape again still refocuses it.
 */
export interface ShapeEditorTarget {
  readonly partId: string
  readonly shapeId: string | null
  readonly seq: number
}

/** The part and shape a Shape Editor window shows now (its project window tints their users). */
export interface ShapeEditorShown {
  readonly partId: string
  readonly shapeId: string | null
}

/**
 * A project's last import, kept by main while the project is open so either of its windows can
 * reopen the report (ui.md#shape-editor-window-df94); never saved.
 */
export interface SharedImport {
  readonly shapeIds: readonly string[]
  readonly report: SvgImportReport | DxfImportReport
}

/** Which tab and item the Library window shows when it is opened. */
export interface LibraryTarget {
  readonly kind?: LibraryTabKind
  readonly itemId?: string
  /**
   * Hardening DF653: a field of one of the tool's cutting presets (by name) to focus, as Plan's
   * "Cap preset in library" opens it; only with `itemId`.
   */
  readonly preset?: LibraryPresetField
}

/** DF653: a cutting preset's field of a library tool (the preset by its name). */
export interface LibraryPresetField {
  readonly name: string
  readonly field: 'spindleSpeed' | 'feedRate'
}

/** The project of the window that opened the Library window (L5 units, "Used in this project"). */
export interface LibraryProjectContext {
  readonly key: string
  readonly name: string
  readonly unitSystem: UnitSystem
  /** Library item ids the project uses (its snapshots and plan copies). */
  readonly used: readonly string[]
}

/** What the Library window shows beyond the library itself. Window plumbing, not for agents. */
export interface LibraryContext {
  /** Null when opened from a window without a project, or once that project closed. */
  readonly project: LibraryProjectContext | null
  /** The last open request's tab and item; `seq` grows with every request. */
  readonly target: (LibraryTarget & { readonly seq: number }) | null
  /** The tab to start on (the last one of this app instance). */
  readonly tab: LibraryTabKind
}

/** What the Library window reports to main: its unsaved draft (item name) and tab. */
export interface LibraryWindowState {
  readonly draft: string | null
  readonly tab: LibraryTabKind
}

/** Closing the Library window (or quitting) with a draft: the window asks Save / Discard / Cancel. */
export interface LibraryCloseRequest {
  readonly name: string
  /** The app quits once the window closed. */
  readonly quit: boolean
}

/** The mesh of a done evaluation as the viewport draws it (copied by IPC, ≤ about 1 MB). */
export type EvaluationMesh = Pick<
  PartEvaluation,
  'positions' | 'indices' | 'triangleSurface' | 'surfaces'
> & {
  /**
   * The construction surfaces with their patches (DF118 V3): drawn as dashed outlines and
   * pickable in pick mode (docs/modes/construction-surfaces.md#ui). Absent: none.
   */
  readonly construction?: PartEvaluation['construction']
}

/**
 * A part's evaluation as a window shows it (docs/architecture/workers.md#evaluation-status):
 * window plumbing like the replica, not an agent capability (agents read `design.warning.list`).
 */
export interface PartEvaluationView {
  /** The project key, so a window drops pushes of a project it no longer shows. */
  readonly key: string
  readonly partId: string
  /**
   * Set for the evaluation of a plan's part (its design snapshot with plan-only edits, drawn by
   * the plan scene: docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene); absent for
   * the design's part.
   */
  readonly planId?: string
  readonly status: EvaluationStatus
  /** Hash of the part's geometry input the status is for. */
  readonly inputHash?: string
  /** `done` only. */
  readonly mesh?: EvaluationMesh
  /**
   * `done` plans only: the chamfers and fillets (design operations) the plan does not cut
   * (docs/modes/edge-chamfers.md#chamfers-a-plan-does-not-cut).
   */
  readonly notCut?: readonly string[]
  /** `done` parts only: the length each chamfer and fillet breaks (mm), by operation. */
  readonly brokenLengths?: Readonly<Record<string, number>>
  /** `failed` only. */
  readonly error?: AppErrorData
}

/**
 * A part, or the part of a plan, with only some of its design operations cut (hardening DF1125, DF1126;
 * docs/architecture/workers.md#parts-at-a-step). A window's newer request aborts its older one
 * for the same subject (`op.aborted`), another window's never does.
 */
export interface PartStepRequest {
  readonly subject: { readonly kind: 'part' | 'plan'; readonly id: string }
  readonly operationIds: readonly string[]
  /** Steps to make ready when idle, most likely first. */
  readonly warmUp: readonly (readonly string[])[]
  /**
   * The operation or setup of the plan whose step it is: main then cuts only as far as the step's
   * tiles and tools go (DF1401), and makes that row's neighbours ready.
   */
  readonly at?: string
  /** Its edges too, for picking them (docs/architecture/geometry.md#edges-of-a-step). */
  readonly edges?: boolean
  /** Who in the window asks, when not its 3D view: each has a request of its own. */
  readonly asker?: PartStepAsker
}
/** `later`: the edges after the edge break being picked for, beside those before it (UXD-07). */
export type PartStepAsker = 'inspector' | 'later' | 'inspectorLater'

export type PartStepReply =
  | { readonly ok: true; readonly mesh: EvaluationMesh; readonly edges?: StepEdges }
  | { readonly ok: false; readonly error: AppErrorData }

/**
 * The triangles of a reference's stored STL for the viewport ghost (task R3,
 * docs/modes/reference-model.md#ghost-mesh-task-r3): 9 float32 per triangle in source units, read
 * once per asset by the worker; the renderer applies the placement itself. `edges` are its feature
 * edges (6 float32 per segment, source units), found by the worker too (U3). Window plumbing like
 * the evaluation push, not an agent capability.
 */
export type ReferenceMeshReply =
  | { readonly ok: true; readonly positions: Float32Array; readonly edges: Float32Array }
  | { readonly ok: false; readonly error: AppErrorData }

/**
 * A reference's section for the Shape Editor (task U3, docs/modes/design-v0.3.md#measure-and-snap):
 * `matrix` (column-major 4 × 4) takes the STL's source units into the face frame (mm), whose third
 * axis is the face normal; the mesh is cut at `w = level` there. The reply's `segments` are
 * `[u0, v0, u1, v1, …]` in the face frame (mm); with `fit` it also has the section's loops
 * fitted to lines and arcs with the default tolerance and corner angle (DF60, the Shape Editor
 * backdrop and the loops drawn on the ghost, docs/modes/reference-tools.md#ui).
 */
export interface ReferenceSectionRequest {
  readonly referenceId: string
  readonly matrix: readonly number[]
  readonly level: number
  readonly fit?: boolean
}

export type ReferenceSectionReply =
  | {
      readonly ok: true
      readonly segments: Float32Array
      readonly loops?: readonly FittedLoop[]
    }
  | { readonly ok: false; readonly error: AppErrorData }

/**
 * What the compare overlay draws (DF60 P5, docs/modes/reference-tools.md#overlay-ui): the window
 * sends the part mesh's vertices it shows (part frame, mm) and the compare's threshold; the reply
 * has the signed distance of each vertex to the placed reference (+ extra, − missing, mm) and,
 * when the last compare in the worker was of this mesh and threshold, its missing pieces over the
 * threshold as a triangle soup (part frame). Window plumbing (RT-G), not an agent capability.
 */
export interface ReferenceCompareViewRequest {
  readonly referenceId: string
  readonly positions: Float32Array
  readonly threshold: number
}

/** `run.openFile`'s answer: the file and whether this window or a new one shows it (DF93). */
export interface RunFileOpened {
  readonly path: string
  readonly window: 'this' | 'new'
}

/**
 * A recent project as the start panel lists it (DF114, docs/conventions/ui.md#project-files):
 * window plumbing like the dialog folders, not an agent capability (agents name files).
 */
export interface RecentProjectView {
  readonly path: string
  /** The file name without `.dfyom`. */
  readonly name: string
  /** The file's folder, the home folder shortened to `~`. */
  readonly folder: string
  /** When it was last opened or saved (epoch ms). */
  readonly openedAt: number
  /** The file is gone (moved, renamed or deleted): listed greyed, with "Remove from list". */
  readonly missing: boolean
}

/** `run.readFile`'s answer: the file's text, or the error (DF93). */
export type RunFileReadReply =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: AppErrorData }

export type ReferenceCompareViewReply =
  | { readonly ok: true; readonly distances: Float32Array; readonly missing?: Float32Array }
  | { readonly ok: false; readonly error: AppErrorData }

/**
 * A plan's in-process stock for the Plan and Run scenes (cut-state C5, stock model SM-5,
 * docs/architecture/stock-model.md#where-it-runs): `zeros` are the setups' work zeros as the
 * window knows them (Plan's alignment answer; absent: the core's own).
 */
export interface InProcessStockRequest {
  readonly planId: string
  readonly zeros?: Readonly<Record<string, readonly [number, number]>>
  /** SM-10e: the stock after this plan operation (Plan's Simulation view of a tilted setup). */
  readonly through?: string
}

/**
 * The solid (part frame, mm: xyz per vertex, three indices per triangle) and how many operations
 * it removes; `mesh: null` when nothing is drawn (no operation cut, or a cut one not generated).
 */
export type InProcessStockReply =
  | {
      readonly ok: true
      readonly mesh: { readonly positions: Float32Array; readonly indices: Uint32Array } | null
      readonly operations: number
    }
  | { readonly ok: false; readonly error: AppErrorData }

/**
 * A plan's optimisation metrics (stock model SM-11, docs/architecture/stock-model.md#optimisation-metrics-sm-11):
 * `plan.get`'s `metrics` once the truth is swept; `metrics: null` without toolpaths or a plan.
 */
export type PlanMetricsReply =
  | { readonly ok: true; readonly metrics: PlanMetrics | null }
  | { readonly ok: false; readonly error: AppErrorData }

/**
 * Native application menu items (docs/conventions/ui.md#app-shell, decision 12); main sends the
 * chosen one to the focused window, which runs it like the matching button or shortcut.
 */
export const MENU_ACTIONS = [
  'project.new',
  'project.open',
  'project.save',
  'project.saveAs',
  // DF1527: back to the start screen (docs/conventions/ui.md#project-files)
  'project.close',
  'file.import',
  'project.apply',
  'edit.undo',
  'edit.redo',
  'mode.design',
  'mode.plan',
  'mode.run',
  'view.navigator',
  'view.inspector',
  'view.dock',
  // hardening DF677: View › Jog (the jog overlay, docs/conventions/ui.md#jog-overlay-df677)
  'view.jog',
  'view.dockMaximise',
  'help.open',
  'help.shortcuts',
  'help.connectAgent',
  // DF960: the About dialog (docs/conventions/ui.md#about-dfyom-df960)
  'help.about',
  'app.settings',
  'window.shapeEditor',
  // QoL DF368: Edit › Duplicate, Edit › Add…, Plan › Generate toolpaths, Plan › Export gCode…
  'edit.duplicate',
  'edit.add',
  'plan.generate',
  'plan.export',
] as const
export type MenuAction = (typeof MENU_ACTIONS)[number]

/** Window argument (`webPreferences.additionalArguments`): the settings at window creation. */
export const SETTINGS_ARG = '--dfyom-settings'

/** The result of `call`: the `CommandOutcome`/`QueryOutcome`, or the error as agents see it. */
export type CallReply =
  | {
      readonly ok: true
      readonly value: unknown
      readonly revision: number
      /** The toolpath in `value` (`plan.toolpath.get`): the same tag, the same toolpath. */
      readonly toolpathTag?: string
      /** The window has it (`CallOpts.toolpathTag`): `value.toolpath` is left out (null). */
      readonly toolpathKept?: true
    }
  | { readonly ok: false; readonly error: AppErrorData; readonly retryable: boolean }

/** Options of `call`. */
export interface CallOpts {
  /**
   * A step of a live-edit gesture (the field's adjust popover): merged into one undo step with the
   * earlier steps of the same id (docs/architecture/commands.md#gestures-live-edits).
   */
  readonly gesture?: string
  /**
   * `plan.toolpath.get`: the tag of the toolpath the window holds for this operation; an unchanged
   * one is not sent again (docs/architecture/commands.md#kept-per-plan-record).
   */
  readonly toolpathTag?: string
  /** `run.machine.jog`: a held jog's lease (`run.jogLease`, DF1514). */
  readonly jogLease?: string
}

/** An attached agent session, for the "agent connected" indicator. */
export interface AgentSessionInfo {
  /** `agent:http-2` */
  readonly source: string
  /** MCP client name ("Claude Code"), if known. */
  readonly client?: string
  /** The project it is bound to. */
  readonly key?: string
  /** A code-mode script it is running, with its API calls so far (llm-api.md#progress-cancellation-the-gui). */
  readonly script?: { readonly calls: number }
}

/**
 * Help → Connect an agent… (docs/conventions/ui.md#connect-an-agent-hardening-a4): shell lines
 * with this installation's real launcher path, built by main (src/main/connect-agent.ts).
 */
export interface ConnectInfo {
  /** `claude mcp add … -- <launcher> mcp --connect`: attach to this running app. */
  readonly connect: string
  /** `claude mcp add … -- <launcher> mcp`: a headless server with its own projects. */
  readonly headless: string
  /** The launcher itself, for the command line. */
  readonly cli: string
  /** A development build (`node out/main/cli.js`), not an installed app. */
  readonly development: boolean
  /** "Allow local agents to connect" is on (the `--connect` line needs it). */
  readonly localAgents: boolean
}

export interface LocalHttpState {
  readonly enabled: boolean
  readonly port?: number
}

/**
 * The bound project as the replica starts from it (docs/conventions/ui.md#document-replica):
 * the document at `revision`, and the action-log `seq` it includes; later events follow.
 */
export interface ProjectSnapshot {
  readonly key: string
  readonly doc: ProjectDoc
  readonly revision: number
  readonly seq: number
  /** `null` until an untitled project is saved. */
  readonly file: string | null
  /** Unsaved changes at `revision`. */
  readonly dirty: boolean
}

/**
 * Closing the last window of a project closes the project; main asks the window when that is
 * refused: unsaved changes (`unsavedChanges`, confirm to close) or another error (e.g. a run).
 */
export type WindowCloseRequest =
  | { readonly kind: 'unsavedChanges'; readonly name: string }
  | { readonly kind: 'refused'; readonly error: AppErrorData }

/**
 * Which window shows the project after `window.openProject` (docs/conventions/ui.md#project-files):
 * the asking window, another window already showing it (brought to the front), or a new window.
 */
export type OpenedWindow = 'this' | 'other' | 'new'

export interface PreloadApi {
  /** Which window this is (window argument `--dfyom-window`; `project` when absent). */
  readonly windowKind: WindowKind
  readonly versions: {
    /** The app's version (`APP_VERSION`, app-version.ts), shown in Settings (DF962) and About (DF960). */
    readonly app: string
    readonly electron: string
    readonly chrome: string
    readonly node: string
  }
  /**
   * Renderer log forwarding to main (diagnostics plumbing, not a user capability).
   * Doc: docs/conventions/logging.md#port-and-helpers
   */
  readonly log: {
    /** Instance level; the renderer forwards every entry at or above it. */
    readonly level: LogLevel
    /** Fire-and-forget; main validates the batch and writes it to the log file. */
    send(batch: readonly LogRecord[]): void
  }
  /**
   * Run mode (docs/modes/run-v0.1.md#status): the machine status main mirrors, pushed on every
   * change. Agents read the same with the `run.status.get` query.
   */
  readonly run: {
    /** Returns the unsubscribe function. */
    onStatus(listener: (status: RunStatus) => void): () => void
    /**
     * The program run job `jobId` streamed, kept by main until the next run starts; null
     * otherwise. Renderer only, no agent tool (DF84, docs/modes/run.md#gcode-panel-df84).
     */
    program(jobId: string): Promise<RunProgram | null>
    /**
     * Run an external gCode file (DF93, docs/modes/run.md#run-an-external-g-code-file-df93): the
     * open dialog unless `path` is given; a window with a project hands it to a new window.
     */
    openFile(path?: string): Promise<RunFileOpened | null>
    /** A gCode file to show in Run mode (main's answer to `openFile`); queued until subscribed. */
    onShowFile(listener: (path: string) => void): () => void
    /** The file's text (an absolute gCode path, ≤ 50 MB); remembered in the recent files. */
    readFile(path: string): Promise<RunFileReadReply>
    /** The recently run gCode files, newest first (at most 8). */
    recentFiles(): Promise<readonly string[]>
    /** DF363: the serial port library machine `machineId` was last connected on, or null. */
    lastPort(machineId: string): Promise<RememberedPort | null>
    /** DF363: remembers the port of a serial connection to library machine `machineId`. */
    rememberPort(machineId: string, port: RememberedPort): Promise<void>
    /**
     * DF129 RC4: "Stop trying" (`cancel`) or "Simulate a lost connection" (`simulate`, the
     * virtual machine during a run); null when done, else the refusal. Renderer only
     * (docs/modes/run-recovery.md#implementation-rc4).
     */
    reconnect(action: 'cancel' | 'simulate'): Promise<AppErrorData | null>
    /** DF129: the record of the current or last run, or null (docs/modes/run-recovery.md#what-dfyom-keeps). */
    record(): Promise<RunJournal | null>
    /**
     * DF129 RC5: the recovery panel's "Reconnect now" / "Try again" (`reconnectNow`), "Dismiss"
     * (`dismiss`: the interruption and the journal) and "The machine lost power" (`powerLost`,
     * Q171); null when done, else the refusal (docs/modes/run-recovery.md#implementation-rc5).
     */
    recovery(action: RunRecoveryAction): Promise<AppErrorData | null>
    /**
     * DF134: the virtual machine's limit switch (`x`/`y`/`z`) or safety door pressed or released;
     * null when done, else the refusal (a real machine). Renderer only; no UI yet (practice and
     * end-to-end tests, docs/modes/run-machine.md#after-a-hard-limit-df134).
     */
    simulateInput(input: SimulatedInput, pressed: boolean): Promise<AppErrorData | null>
    /**
     * Hardening DF227 SM4: the simulated stock's changed tiles (docs/modes/run-simulation.md#where-it-runs);
     * returns the unsubscribe. Renderer only.
     */
    onSimTiles(listener: (tiles: SimTiles) => void): () => void
    /** DF227 SM4: asks for a full snapshot of the tiles (pushed through `onSimTiles`). */
    simSnapshot(): Promise<void>
    /**
     * DF1514: while a jog is held the window starts a lease (before the jog, which names it in
     * `CallOpts.jogLease`), renews it every `JOG_RENEW_MS` and ends it on release; the machine host
     * cancels the jog of one that is not renewed. Resolves whether it still lives, null when that
     * is not known (docs/modes/run-machine.md#a-hold-is-leased-df1514). `by` at the start says what
     * holds it: everything but a pointer ends after `JOG_KEY_HOLD_MS` (`limit`, DF1513).
     */
    jogLease(id: string, step: JogLeaseStep, by?: JogHoldBy): Promise<JogLeaseState | null>
    /**
     * Hardening DF1205: the lines the app sends itself, with their answers (the Console's "Show
     * all", docs/modes/run-console.md#ui); returns the unsubscribe. Renderer only.
     */
    onLine(listener: (line: AppLine) => void): () => void
    /**
     * DF129 RC6: main asks this window (the first at launch) to show the recovery panel of a run
     * the last session left interrupted; queued until subscribed. Returns the unsubscribe.
     */
    onShowRecovery(listener: () => void): () => void
  }
  /**
   * One command, query or session tool by registry name, through this window's session (the same
   * routing and results as MCP: `project.open` binds the window, project tools act on it).
   */
  call(name: string, args?: unknown, opts?: CallOpts): Promise<CallReply>
  readonly project: {
    /** Action-log events of the window's bound project, patches included (replica). */
    onEvent(listener: (event: ActionEvent) => void): () => void
    /** The bound project's document (replica start), or null when the window has none. */
    snapshot(): Promise<ProjectSnapshot | null>
    /** The window's bound project changed (bound, closed, reopened): take a new snapshot. */
    onBound(listener: (key: string | null) => void): () => void
  }
  /** The "agent connected" indicator and the local HTTP state (setting: `settings`). */
  readonly agents: {
    list(): Promise<readonly AgentSessionInfo[]>
    onSessions(listener: (sessions: readonly AgentSessionInfo[]) => void): () => void
    /** Stops the session's running script (`source` as listed); false when none runs. */
    stopScript(source: string): Promise<boolean>
    localHttp(): Promise<LocalHttpState>
    /** The "Connect an agent" lines for this installation (window plumbing). */
    connectInfo(): Promise<ConnectInfo>
  }
  /**
   * App settings (docs/conventions/ui.md#settings): GUI preferences owned by main, mirrored by
   * every window. Not an agent capability: agents must not change their own access.
   */
  readonly settings: {
    /** The settings when the window was created (applied before the first render). */
    readonly initial: AppSettings | undefined
    /** Applies a patch; the reply's value is the new settings. */
    update(patch: AppSettingsPatch): Promise<CallReply>
    onChange(listener: (settings: AppSettings) => void): () => void
  }
  /**
   * Files of the app data that could not be read, until the user was told
   * (docs/conventions/ui.md#saved-data-that-cannot-be-read-ex5-ex12). Window plumbing.
   */
  readonly damage: {
    list(): Promise<readonly DamageNotice[]>
    dismiss(): Promise<void>
    /** Reveals a kept file a notice named. */
    show(file: string): Promise<void>
    onChange(listener: (notices: readonly DamageNotice[]) => void): () => void
  }
  /**
   * Part evaluations of the window's project for the viewport (renderer mesh push and query;
   * docs/architecture/workers.md#transferred-vs-cloned). Window plumbing, not for agents.
   */
  readonly evaluation: {
    get(partId: string): Promise<PartEvaluationView | null>
    /** The evaluation of the plan's part (snapshot scene), or null. */
    getPlan(planId: string): Promise<PartEvaluationView | null>
    /** A part or a plan's part at a step, after the running evaluations; null without a project. */
    partAtStep(request: PartStepRequest): Promise<PartStepReply | null>
    onChange(listener: (view: PartEvaluationView) => void): () => void
  }
  /**
   * Native file dialogs for New / Open / Save (docs/conventions/ui.md#project-files) and the gCode
   * export (task 3.7). The renderer then calls `project.open` / `project.save` / `plan.export`
   * with the path, as an agent passes one.
   */
  readonly files: {
    chooseOpen(): Promise<string | null>
    /** `defaultName` without extension; the path ends in `.dfyom`. */
    chooseSave(defaultName: string): Promise<string | null>
    /** `defaultName` without extension; the path ends in `.nc`, `.gcode` or `.ngc`. */
    chooseExport(defaultName: string): Promise<string | null>
    /**
     * DF303: one dialog for `count` setups' files: `<chosen stem>-s<n>.<ext>` in machining order,
     * and the ones that exist already (the window asks before replacing them).
     */
    chooseExportAll(
      defaultName: string,
      count: number,
    ): Promise<{ readonly targets: readonly string[]; readonly existing: readonly string[] } | null>
    /** LZ6: the files among `paths` that are there: chosen exports and their laser files only. */
    existingExports(paths: readonly string[]): Promise<readonly string[]>
    /** An STL to import as a reference (R3); the window then calls `design.reference.import`. */
    chooseReference(): Promise<string | null>
    /** The font file dialog of a text (docs/modes/text.md#parameters); null when cancelled. */
    chooseFont(): Promise<string | null>
    /** An SVG to import as shapes (I1); the window then calls `design.shape.import`. */
    chooseSvg(): Promise<string | null>
    /** File › Import… (IM9): an SVG, DXF, STL or STEP; the window picks the import by extension. */
    chooseImport(): Promise<string | null>
    /** A dropped file's path (Electron's `webUtils.getPathForFile`; '' when it has none, IM9). */
    pathOf(file: File): string
    /** Reveals an exported file (a path from `chooseExport`) in Finder (DF48); whether it did. */
    showInFolder(path: string): Promise<boolean>
    /** The recently opened or saved projects, newest first (DF114). */
    recent(): Promise<readonly RecentProjectView[]>
    /** Removes `path` from the recent projects (DF114). */
    forgetRecent(path: string): Promise<void>
    /** DF362: the mode and plan the project file `path` was left in, or null. */
    view(path: string): Promise<ProjectView | null>
    /** DF362: remembers where the project file `path` is left (app state, not the file). */
    rememberView(path: string, view: ProjectView): Promise<void>
  }
  /**
   * Reference models of the window's project: the ghost's triangles (R3), a section (U3), the
   * compare overlay's distances and missing pieces (DF60 P5).
   */
  readonly reference: {
    mesh(referenceId: string): Promise<ReferenceMeshReply>
    section(request: ReferenceSectionRequest): Promise<ReferenceSectionReply>
    compareView(request: ReferenceCompareViewRequest): Promise<ReferenceCompareViewReply>
  }
  /** The stock model of the window's project (SM-5): the in-process stock solid of a plan (C5). */
  readonly stock: {
    inProcess(request: InProcessStockRequest): Promise<InProcessStockReply>
    /** SM-11: the plan's optimisation metrics, the truth's included (it waits for the sweep). */
    metrics(planId: string): Promise<PlanMetricsReply>
  }
  /**
   * The Library window (docs/conventions/ui-library-window.md): window plumbing around the
   * `library.*` commands, which every window calls with `call` like agents do.
   */
  readonly library: {
    /** Opens or focuses the Library window on a tab / item, with this window's project. */
    open(target?: LibraryTarget): Promise<void>
    /** Library writes by anyone (this instance's windows, agents). */
    onChanged(listener: (change: LibraryChange) => void): () => void
    /** Library window: its context. */
    context(): Promise<LibraryContext>
    onContext(listener: (context: LibraryContext) => void): () => void
    /** Library window: reports its draft (guards closing and quitting) and tab. */
    report(state: LibraryWindowState): void
    onCloseRequest(listener: (request: LibraryCloseRequest) => void): () => void
    /**
     * Library window: closes it (the draft was saved or discarded); `quit` passes on a close
     * request's `quit`, so the app quits once it closed.
     */
    close(quit?: boolean): Promise<void>
  }
  /**
   * The Shape Editor window (docs/conventions/ui.md#shape-editor-window-df94): window plumbing
   * around the `design.shape.*` commands, which it calls with `call` like agents do.
   */
  readonly shapeEditor: {
    /** Project window: opens or focuses its project's Shape Editor window on a part's shape. */
    open(target: { readonly partId: string; readonly shapeId: string | null }): Promise<void>
    /** Shape Editor window: what it shows, or null before main knows (never in practice). */
    target(): Promise<ShapeEditorTarget | null>
    /** Shape Editor window: opened again on a shape. */
    onTarget(listener: (target: ShapeEditorTarget) => void): () => void
    /** Shape Editor window: reports the shape it shows now. */
    shown(shown: ShapeEditorShown): void
    /** Project window: the shape its Shape Editor window shows; null once that window closed. */
    onShown(listener: (shown: ShapeEditorShown | null) => void): () => void
    /** Project or Shape Editor window: shares an import's report with the project's other window. */
    shareImport(last: SharedImport): void
    /** The project's last import, or null. */
    lastImport(): Promise<SharedImport | null>
    /** A new last import from the project's other window. */
    onImport(listener: (last: SharedImport) => void): () => void
  }
  /** The Help window (docs/conventions/ui.md#help-window-df229). */
  readonly help: {
    /** Any window: opens or focuses the Help window on an article (id or alias, `#anchor`). */
    open(target?: string): Promise<void>
    /** Help window: the article it was opened on. */
    target(): Promise<HelpTarget | null>
    /** Help window: opened again on an article. */
    onTarget(listener: (target: HelpTarget) => void): () => void
    /** Any window: opens or focuses the Open-source licences window (DF960, as Help's item). */
    openLicences(): Promise<void>
  }
  /** The native application menu's items for this window. */
  readonly menu: {
    /** `byKey`: macOS's Redo by its key, not chosen in the menu (DF1518). */
    onAction(listener: (action: MenuAction, byKey?: boolean) => void): () => void
  }
  /**
   * Canvas zoom keys (hardening DF335): the renderer reports whether a canvas is the zoom target;
   * while one is, main takes Cmd/Ctrl + plus, minus and 0 from the interface zoom and sends them
   * here.
   */
  readonly canvas: {
    setZoomTarget(on: boolean): void
    onZoom(listener: (zoom: CanvasZoom) => void): () => void
  }
  /** This window's lifecycle (closing a project with its last window). */
  readonly window: {
    onCloseRequest(listener: (request: WindowCloseRequest) => void): () => void
    /** Closes the window and its project; `confirm` closes with unsaved changes (recoverable). */
    close(confirm: boolean): Promise<CallReply>
    /**
     * File → Close project (DF1527): main asks as when quitting (a run, then unsaved changes),
     * closes the project and keeps the window. True once closed; false when the user cancelled or
     * the close was refused (then `onCloseRequest` says why).
     */
    closeProject(): Promise<boolean>
    /**
     * New / Open / Restore (docs/conventions/ui.md#project-files): runs `project.open`,
     * `project.create` or `project.recovery.resolve` in the window that should show the project
     * (this one when it has none, the one already showing the file, else a new window). The
     * reply is the command's; on success its value also has `window: OpenedWindow`.
     */
    openProject(
      name: 'project.open' | 'project.create' | 'project.recovery.resolve',
      args: unknown,
    ): Promise<CallReply>
    /**
     * Files main hands this window to open as File → Open would (Finder, launch arguments, a
     * second launch: hardening U5). Files that arrived before the first listener are delivered to
     * it at once. Returns the unsubscribe function.
     */
    onOpenFile(listener: (file: string) => void): () => void
  }
}

declare global {
  interface Window {
    readonly dfyom: PreloadApi
  }
}

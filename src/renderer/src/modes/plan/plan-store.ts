// Plan-mode state of one window (task 3.7): the chosen plan and setup (F6), the plan queries of the current
// revision (operations with resolved feeds, checks, stale list, toolpaths) shared by navigator,
// inspector, status bar and viewport, toolpath generation (a job, followed with `job.get`) and
// the gCode export, and the deviation panel's comparison (U4, a job like generation). Every change
// is a command over the bridge. One store per bridge.
// Doc: docs/conventions/ui.md#plan-mode-task-37, docs/modes/plan-v0.1.md#commands-and-queries-v01,
// docs/modes/deviation.md#implementation-u4
import type { KeepOut } from '../../../../core/plan/workholding/spot-clearance'
import type { ZRefUnusable } from '../../../../core/plan/z-reference'
import { useEffect } from 'react'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { AlignmentSourceDTO } from '../../../../core/plan/alignment.dto'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { OptimizeResult } from '../../../../core/plan/optimize-job'
import type { PlacementDTO, PlanDTO } from '../../../../core/plan/plan.dto'
import type { TouchOffPlace } from '../../../../core/plan/touch-off'
import type { NamedLink } from '../../../../core/toolpath/links'
import type { TravelEdit } from '../../../../core/toolpath/travel'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { CallReply, PreloadApi } from '../../../../shared/preload-api'
import { useCall } from '../../shell/hooks'
import {
  useLibraryVersion,
  usePending,
  usePlanEvaluation,
  useReplica,
  useShell,
} from '../../shell/ShellContext'
import type { PlanOperationView, PlanStale, ToolpathEntry } from './model'
import { laserFilePath } from '../../../../shared/export-paths'
import type { Box } from '../../viewport'
import { focusBox } from './deviation-region'
import { findingsMade } from '../../state/generation'

/** Progress poll of the toolpath job (`job.get`): progress ticks are not pushed (ui.md#jobs). */
export const GENERATE_POLL_MS = 250

/** A Z reference surface with its touch-off spot (DF69, `plan.warning.list` `zRefs`). */
export interface ZRefCandidateView {
  readonly surface: string
  readonly label: string
  /** Setup-frame Z, mm (≤ 0). */
  readonly level: number
  readonly at: readonly [number, number]
  readonly area: number
  /** DF1592: the workholding covers every spot: `at` is not to be used. */
  readonly blocked?: true
  readonly small: boolean
  readonly top: boolean
  /** DF670: the touch plate lies across cuts at the spot. */
  readonly bridged?: boolean
}

/**
 * DF670: a surface the user may pick and confirm when no surface qualifies, with its flat patch
 * (setup WCS, mm): a spot outside it lies over a cut. docs/modes/z-reference.md#bridged-touch-off-df670
 */
export interface ZRefPickableView {
  readonly surface: string
  readonly label: string
  readonly level: number
  readonly at: readonly [number, number]
  readonly area: number
  readonly top: boolean
  readonly eligible: boolean
  readonly patch: readonly ZRefPolygonView[]
}

/** A tool run's Z reference (DF69): docs/modes/z-reference.md#implementation-notes-df69. */
export interface ZRefRunView {
  /** DF1692: the coordinates of `zRef` do not count. */
  readonly noSpot?: true
  readonly setupId: string
  readonly planOperationId: string
  readonly toolNumber: number
  readonly zRef:
    | (ZRefCandidateView & {
        readonly chosen: boolean
        readonly rule: string
        /** DF670: confirmed by the user although the checks reject it. */
        readonly manual?: boolean
      })
    | null
  /** DF1562: Z0 is on the tilted setup's plane, `below` the stock's highest point (mm). */
  readonly onPlane?: { readonly below?: number }
  /** DF1573: the chosen surface, when it cannot be used. */
  readonly unusable?: ZRefUnusable
  /** DF978: where the run touches off on the stock top. */
  readonly place?: TouchOffPlace
  readonly candidates: readonly ZRefCandidateView[]
  /** DF670: surfaces to pick and confirm; only with a Z reference error or a confirmed choice. */
  readonly pickable?: readonly ZRefPickableView[]
  /** The reference's flat patch and spot area for the viewport (setup WCS, mm); null without one. */
  readonly outline?: ZRefOutlineView | null
}

/** A region piece as polygons (setup WCS, mm). */
export interface ZRefPolygonView {
  readonly outer: readonly (readonly [number, number])[]
  readonly holes: readonly (readonly (readonly [number, number])[])[]
}

/** DF69: docs/modes/z-reference.md#implementation-notes-df69 (viewport outline). */
export interface ZRefOutlineView {
  readonly patch: readonly ZRefPolygonView[]
  /** Where the spot may lie (the patch eroded by the clearance radius). */
  readonly spotArea: readonly ZRefPolygonView[]
  readonly clearance: number
  readonly grid: number
  /** DF1598: the workholding in the way of a spot. */
  readonly keepOut: readonly KeepOut[]
}

/** A setup's links (DF64, `plan.warning.list` `links`): docs/modes/safe-links.md#agent-api-and-settings. */
export interface SetupLinksView {
  readonly setupId: string
  /** Null until every toolpath of the setup is current. */
  readonly links: {
    readonly count: number
    readonly low: number
    readonly atClearance: number
    /** Null without a machine (no rates). */
    readonly seconds: number | null
    readonly savedSeconds: number | null
    /** DF225 T2: runs of rapids the travel pass raised and the time they add (null untimed). */
    readonly raised?: number
    readonly raisedSeconds?: number | null
    /** DF64 L3: the lowered links as moves (`namedProgram`) and what each saves (s). */
    readonly lowered?: readonly LoweredLinkView[]
    /**
     * DF225 U2: the raised runs per operation (core `RaisedRunDTO`), for the class totals; DF225:
     * their edits, for the scenes (`namedProgram`).
     */
    readonly raisedRuns?: readonly RaisedRunView[]
  } | null
}

/** A lowered link of `plan.warning.list` (core `LoweredLinkDTO`): safe-links.md#where-it-runs. */
export interface LoweredLinkView extends NamedLink {
  readonly savedSeconds: number
  /** DF225 U2: the rapid length it saves (mm). */
  readonly savedLength?: number
}

/** A raised run of `plan.warning.list` (core `RaisedRunDTO`, DF225 U2). */
export interface RaisedRunView {
  readonly planOperationId: string
  readonly seconds: number
  readonly length: number
  /** Its edit of the linked toolpath: the scenes draw the raised moves (DF225). */
  readonly edit: TravelEdit
}

/** DF78: a setup's work zero and alignment points (`plan.warning.list` `alignment`). */
export interface SetupAlignmentView {
  readonly setupId: string
  /** The work zero in the setup frame (mm from the front-left corner of the up face). */
  readonly zero: readonly [number, number]
  readonly zeroPoint?: string
  readonly points: readonly {
    readonly id: string
    readonly name: string
    readonly kind: 'point' | 'hole' | 'edge'
    /** Expected X, Y in the WCS (mm); null = its source is missing. */
    readonly wcs: readonly [number, number] | null
    /** A witness mark on a side wall: it checks this axis only (Q108). */
    readonly oneAxis?: 'x' | 'y'
  }[]
  /** Flip axes of registration holes, in the setup frame (mm; Q106). */
  readonly flipAxes?: readonly {
    readonly from: readonly [number, number]
    readonly to: readonly [number, number]
    readonly otherSetupId: string
  }[]
}

/** DF78: a source a setup may add as a point (`plan.warning.list` `alignmentSources`). */
export interface AlignmentSourceView {
  readonly source: AlignmentSourceDTO
  readonly name: string
  readonly kind: 'point' | 'hole' | 'edge'
  /** X, Y in the setup frame (mm). */
  readonly at: readonly [number, number]
}

/** How soon the findings are read again while a program is still compared with the design (ms). */
export const OVERCUT_REREAD_MS = 1000

export const overcutPending = (warnings: readonly PlanWarning[]): boolean =>
  warnings.some((w) => w.code === 'plan.overcut' && w.rule === 'pending')

/** Whether a comparison (with the design, with the model) is still to come: read again then. */
export const comparePending = (warnings: readonly PlanWarning[]): boolean =>
  overcutPending(warnings) ||
  warnings.some((w) => w.code === 'plan.modelDiffers' && w.rule === 'pending')

/** The plan queries of one revision. */
export interface PlanData {
  readonly planId: string
  /** `undefined` while loading or when the plan does not load (`error`). */
  readonly operations: readonly PlanOperationView[] | undefined
  readonly error?: AppErrorData | undefined
  /** The plan's active findings (DF893 PR2: the dismissed ones are not here, nor in any count). */
  readonly warnings: readonly PlanWarning[]
  /** DF893 PR2: the findings dismissed on the plan, listed on request only. */
  readonly dismissed: readonly PlanWarning[]
  /** DF69: the Z reference per tool run, by its first plan operation. */
  readonly zRefs: readonly ZRefRunView[]
  /** DF64: the links per setup. */
  readonly links: readonly SetupLinksView[]
  /** DF78: the setups with a work zero or alignment points. */
  readonly alignment: readonly SetupAlignmentView[]
  /** DF78: per setup, the sources its add menu offers. */
  readonly alignmentSources: readonly {
    readonly setupId: string
    readonly sources: readonly AlignmentSourceView[]
  }[]
  readonly stale: PlanStale | undefined
  readonly toolpaths: Readonly<Record<string, ToolpathEntry>>
  /** Its inputs have changes not applied yet (P3: notice, checks outdated, toolpaths dimmed). */
  readonly pendingApply: boolean
}

export interface PlanExportResult {
  readonly filePath: string
  readonly lines: number
  readonly stats: { estimatedSeconds: number; toolChanges: number }
  readonly warnings: readonly PlanWarning[]
  /** SF5: the plan's open warnings that `warnings` does not list. */
  readonly planWarnings?: { readonly count: number }
  readonly setupId?: string
  readonly softLimitChecked: boolean
  readonly regenerated: readonly string[]
  /** DF64: present when links run low (minimum retraction): the air-pass advice. */
  readonly linksNote?: string
  /** SF1: present when the stops lift in machine coordinates: the machine must be homed. */
  readonly homingNote?: string
  /** DF234 LZ6: the laser's own file, and what a person sends by hand before and after it. */
  readonly laserFile?: {
    readonly filePath: string
    readonly lines: number
    readonly stats: { readonly estimatedSeconds: number }
    readonly sendBefore: readonly string[]
    readonly sendAfter: readonly string[]
  }
}

/** A setup to export; `laser`: it has laser work, so its program comes with a laser file. */
export interface ExportSetup {
  readonly id: string
  readonly label: string
  readonly laser?: boolean | undefined
}

/** DF303: what "Export all setups" exports: the plan, the dialog's name, its setups. */
export interface ExportAllRequest {
  readonly planId: string
  readonly name: string
  readonly setups: readonly ExportSetup[]
}

/** DF303: the export-all files to write, one per setup in machining order. */
interface ExportAllWrite {
  readonly planId: string
  readonly setups: readonly ExportSetup[]
  readonly targets: readonly string[]
  /** The setups whose overcuts the user continues with. */
  readonly acceptOvercut?: readonly string[]
}

/** One program to write (`exportPlan`). */
interface ExportOneWrite {
  readonly planId: string
  readonly target: string
  readonly setup?: ExportSetup | undefined
  readonly all?: ExportAllRequest | undefined
  readonly acceptOvercut?: true
}

/** A region of the plan's simulated cut (`design.reference.compare`, source plan; V3). */
export interface DeviationRegionView {
  /** The stock face looked from (`stock.top`). */
  readonly face: string
  readonly bounds: readonly [readonly [number, number], readonly [number, number]]
  readonly area: number
  readonly volume: number
  readonly maxDev: number
  readonly sign: 'overcut' | 'undercut'
  readonly depthRange: readonly [number, number]
  readonly cause?: 'toolRadius' | 'workholding' | 'holeMouth' | 'drillPoint' | 'tab' | 'aid'
  /** The plan operation that cut most of it. */
  readonly operationId?: string
  /** That operation's size adjustment (mm, wanted − measured; hardening DF854). */
  readonly sizeAdjustment?: number
}

/** |dev| statistics (mm, areas mm²): docs/modes/deviation.md#implementation-v3. */
export interface DeviationStatsView {
  readonly cells: number
  readonly mean: number
  readonly p50: number
  readonly p95: number
  readonly p99: number
  readonly max: number
  readonly overcutMax: number
  readonly undercutMax: number
  readonly areaOver: number
}

/** The job's result for `source: plan` (V3). */
export interface DeviationResultView {
  readonly source: 'plan'
  readonly method: 'heightmap'
  readonly cell: number
  readonly threshold: number
  readonly stats: DeviationStatsView
  readonly faces: readonly (DeviationStatsView & { readonly face: string })[]
  readonly excluded: { readonly outsidePart: number; readonly edgeBand: number }
  readonly regions: readonly DeviationRegionView[]
  readonly more?: number
  readonly unexplained: number
  /** How many of the regions are tabs or alignment aids, listed last (DF1608). */
  readonly planned?: number
  readonly planId: string
}

/**
 * The deviation panel's run of one plan (U4, docs/modes/deviation.md#implementation-u4): the job
 * under way, the last result and what it was computed from (`basis`), the chosen region.
 */
export interface DeviationRun {
  readonly planId: string
  /** A job is under way (its id once started). */
  readonly running?: { readonly jobId?: string; readonly progress?: JobProgress }
  readonly result?: DeviationResultView
  /** The plan inputs the result belongs to (revision, pending set, library): stale when changed. */
  readonly basis?: string
  readonly error?: AppErrorData
  /** The region row chosen last (its operation, if any, was selected). */
  readonly chosen?: number
  /**
   * The chosen region's marker in the Plan viewport and the framing request (U4 follow-up,
   * docs/modes/deviation.md#region-marker-u4-follow-up): a new request per choice.
   */
  readonly marked?: {
    readonly box: Box
    readonly sign: DeviationRegionView['sign']
    readonly focus: { readonly box: Box; readonly seq: number }
  }
}

export interface JobProgress {
  readonly done: number
  readonly total?: number | undefined
  readonly label?: string | undefined
}

/** Regions the deviation panel asks for (the command's cap). */
export const DEVIATION_REGIONS = 20

export interface DeviationRequest {
  readonly planId: string
  readonly partId: string
  readonly referenceId?: string | undefined
  /** mm */
  readonly threshold: number
  readonly basis: string
}

/**
 * OP6 (DF1155): the last Optimize of this window, one at a time. Its result holds while the plan
 * is `basis`, the record it was started on: an edit takes it away.
 * Doc: docs/plans/proposal-optimal-paths.md#in-the-app
 */
export interface OptimizeRun {
  readonly planOperationId: string
  readonly basis: PlanDTO
  /** The job, without its id until main answers; `label`: the best so far. */
  readonly running?: {
    readonly jobId?: string
    readonly progress?: JobProgress
  }
  readonly result?: OptimizeResult
  readonly error?: AppErrorData
}

export interface PlanState {
  /** The plan the window shows (picker); undefined = the first one. */
  readonly planId: string | undefined
  /**
   * The setup or plan operation selected last (task F6): its setup is previewed and exported
   * while nothing is selected; undefined = the first setup (`currentSetup` in model.ts).
   */
  readonly lastSelection: string | undefined
  readonly data: PlanData | undefined
  /** Toolpath generation of this window. */
  readonly generating: { readonly planId: string; readonly jobId: string } | undefined
  readonly progress: { done: number; total?: number | undefined } | undefined
  /** Why the last generation failed as a whole (`plan.check` …), or undefined. */
  readonly generateError: AppErrorData | undefined
  /** Plan operations whose toolpath failed in the last generation, with the error. */
  readonly failures: Readonly<Record<string, AppErrorData>>
  readonly exporting: boolean
  /**
   * A navigator row's error or warning count was clicked (DF67): the plan operation whose
   * inspector focuses its Checks block, once (`findingsShown` clears it).
   */
  readonly findingsRequest: string | undefined
  /**
   * A plan finding with a field was chosen (the plan's checks list, S5): the plan operation's
   * inspector (DF1638: or the setup's, by its id) reveals that field and focuses it, once.
   */
  readonly fieldRequest: { readonly planOperationId: string; readonly field: string } | undefined
  /**
   * v0.7 PW5: per plan operation, the pass shown in the Plan dock's Passes tab (its id); an
   * operation without an entry shows its first pass (`shownPass`, workbench-model.ts).
   */
  readonly passChoice: Readonly<Record<string, string>>
  /**
   * PW5: the plan operation last selected by a click on its toolpath in the 3D view: the view
   * does not frame it (the user is looking at it); undefined: none.
   */
  readonly viewPick: string | undefined
  /**
   * DF69: the tool run (its first plan operation) whose tool-change row is hovered or focused, or
   * whose "Z from" is hovered: the viewport shows its Z reference instead of the selection's.
   */
  readonly zRefPreview: string | undefined
  /** DF78: the alignment point focused in the setup inspector (drawn larger in the viewport). */
  readonly alignmentPoint: string | undefined
  /**
   * DF146: the instance row hovered or focused (its design operation): the viewport highlights
   * that instance's position (`shownInstance`).
   */
  readonly instanceHover: string | undefined
  /**
   * DF1124: the plan operation row hovered or focused by key: its surfaces take the hover colour in
   * the 3D view (`planHighlight`).
   */
  readonly operationHover: string | undefined
  /** DF146: the instance row chosen last; highlighted while its group stays selected. */
  readonly instanceChosen: InstanceChoice | undefined
  /**
   * DF135: the toolpaths of already-cut operations are drawn (hidden by default,
   * docs/modes/cut-state.md#what-a-cut-operation-means-in-its-plan).
   */
  readonly showCutToolpaths: boolean
  /**
   * DF78 S22: the setup whose alignment points are being picked in the viewport (its valid
   * sources are drawn as targets); undefined: not picking.
   */
  readonly pickingAlignment: string | undefined
  /**
   * DF198 BH3: the placement the bed-hole pick panel previews for its setup (the Plan view draws
   * the holes and the reach at it); undefined: none (the stored placement is drawn).
   */
  readonly placementPreview:
    | {
        readonly setupId: string
        readonly placement: PlacementDTO
        /** The pick in progress (its stock point or stand-off), for the marked holes. */
        readonly pick?: BedPickMemory | undefined
      }
    | undefined
  /**
   * DF198 BH3: per setup, the stock point and stand-off of the last applied pick (not stored in
   * the plan, BQ7 (a)): the match readout names them while they reproduce the placement.
   */
  readonly bedPicks: Readonly<Record<string, BedPickMemory>>
  /**
   * DF198 BH4: a bed hole being picked in the viewport for a field of `setupId` (a bolt's Hole):
   * the Plan view shows the bed's holes as targets, a click calls `onPick` with the hole's label
   * and ends the pick; undefined: not picking. Reusable by any field that names a bed hole.
   */
  readonly bedHolePick: BedHolePick | undefined
  /**
   * The workholding item open in the setup inspector (workholding.md#ui-summary): the viewport
   * shows its keep-out zone.
   */
  readonly workholdingItem: { readonly setupId: string; readonly itemId: string } | undefined
  /** OP6: the Optimize running, or its result. */
  readonly optimize: OptimizeRun | undefined
  /** The deviation panel's last run (U4), of the plan it names. */
  readonly deviation: DeviationRun | undefined
  /** The export dialog shows this result, or the error. */
  /**
   * DF303: "Export all setups" found these setups' files already there, or (LZ6) an export its
   * laser file: Replace or Cancel.
   */
  readonly exportReplace:
    ((ExportAllWrite | ExportOneWrite) & { readonly existing: readonly string[] }) | undefined
  readonly exported:
    | {
        readonly ok: true
        readonly result: PlanExportResult
        /** DF654: the exported plan (its findings grouped by cause in the dialog). */
        readonly planId?: string
        readonly setup?: string
        /** DF303: every setup's file ("Export all setups"), in machining order. */
        readonly files?: readonly { readonly setup: string; readonly result: PlanExportResult }[]
        /** DF303: one setup of several was exported: the dialog offers them all. */
        readonly all?: ExportAllRequest
      }
    | {
        readonly ok: false
        readonly error: AppErrorData
        /** `plan.overcut`: what was asked, for Continue anyway. */
        readonly overcut?: ExportOneWrite | ExportAllWrite
      }
    | undefined
  choose(planId: string | undefined): void
  remember(selection: string): void
  /** Asks the plan operation's inspector to focus its findings (DF67). */
  revealFindings(planOperationId: string): void
  /** The inspector focused them. */
  findingsShown(): void
  /** Asks the plan operation's inspector to reveal and focus `field` (S5). */
  revealField(planOperationId: string, field: string): void
  /** The inspector focused it. */
  fieldShown(): void
  /** PW5: shows pass `passId` of plan operation `planOperationId` in the Passes tab. */
  choosePass(planOperationId: string, passId: string): void
  /** PW5: plan operation `id` is being selected by a click in the 3D view. */
  pickedInView(id: string): void
  /** Shows run `planOperationId`'s Z reference in the viewport; undefined: the selection's. */
  previewZRef(planOperationId: string | undefined): void
  /** Marks an alignment point in the viewport; undefined: none. */
  focusAlignmentPoint(id: string | undefined): void
  /** DF146: an instance row is hovered or focused; undefined: none. */
  hoverInstance(designOperationId: string | undefined): void
  /** DF1124: an operation row is hovered or focused by key; undefined: none. */
  hoverOperation(planOperationId: string | undefined): void
  /** DF146: an instance row was chosen (its group is selected with it). */
  chooseInstance(choice: InstanceChoice | undefined): void
  /** DF135: "Show cut toolpaths". */
  setShowCutToolpaths(show: boolean): void
  /** Starts (a setup id) or ends (undefined) picking alignment points in the viewport. */
  pickAlignment(setupId: string | undefined): void
  /** DF198 BH3: previews a picked placement in the Plan view; undefined ends the preview. */
  previewPlacement(preview: PlanState['placementPreview']): void
  /** DF198 BH3: remembers the last applied pick of a setup (`bedPicks`). */
  rememberBedPick(setupId: string, pick: BedPickMemory): void
  /** DF198 BH4: starts (a pick) or ends (undefined) picking a bed hole in the viewport. */
  pickBedHole(pick: BedHolePick | undefined): void
  /** Opens a workholding item in the setup inspector; undefined closes it. */
  selectWorkholding(item: { readonly setupId: string; readonly itemId: string } | undefined): void
  /** Loads the plan queries for `tag` (key, plan, revision, generation) once. */
  want(tag: string, planId: string): void
  /**
   * Generates the plan's toolpaths. QoL DF370: `applyFirst` (the plan waits for Apply) applies
   * the pending changes first and waits for the jobs that Apply starts, so one click does both
   * (docs/architecture/apply.md#apply-and-generate-df370).
   */
  generate(planId: string, opts?: { readonly applyFirst?: boolean }): Promise<void>
  /**
   * Exports one program: the whole plan when it has one setup, else `setup` (`setupId` and a
   * label for the outcome dialog; docs/modes/plan-v0.2.md#implementation-task-e2). `laser`: it has
   * laser work (a second file, docs/architecture/grbl.md#split-files).
   */
  exportPlan(
    planId: string,
    name: string,
    setup?: ExportSetup,
    all?: ExportAllRequest,
    laser?: boolean,
  ): Promise<void>
  /**
   * DF303 (UX audit 2026-12-08 #11): exports every setup, one program each, beside the file the
   * dialog chose: `<chosen stem>-s<n>.<ext>` (n: machining order, as `gcodeFileStem` names a
   * setup's file). Stops at the first failure, which the outcome dialog shows.
   */
  exportAll(planId: string, name: string, setups: readonly ExportSetup[]): Promise<void>
  /** DF303: replaces the existing files `exportReplace` lists and exports every setup. */
  confirmExportReplace(): Promise<void>
  /** DF303: keeps the existing files; nothing is exported. */
  cancelExportReplace(): void
  /** Continue anyway: writes the export that `plan.overcut` stopped. */
  continueExport(): Promise<void>
  closeExport(): void
  /**
   * Compares the plan's simulated cut with the part's reference (U4): a job, followed with
   * `job.get`; a running one is not started twice.
   */
  compareDeviation(request: DeviationRequest): Promise<void>
  /** Aborts the running comparison; the previous result comes back. */
  cancelDeviation(): void
  /** A region row was chosen. */
  chooseDeviationRegion(index: number, box?: Box): void
  /** OP6: searches quicker values for the operation; one at a time. */
  runOptimize(plan: PlanDTO, planOperationId: string): Promise<void>
  /** Ends the search; the best so far is its result. */
  cancelOptimize(): void
  /**
   * Sets the values found (one undo step) and generates. `revision`: the document the window
   * shows, whose plan is `basis`; a change since is refused (`command.conflict`).
   */
  applyOptimize(revision: number): Promise<void>
  /** Takes the result (or its error) away. */
  discardOptimize(): void
  /**
   * Re-reads the plan: toolpaths changed without a revision (an apply job finished, P3). `seq`:
   * the action-log event that says so; each event reloads once, however many hooks see it.
   */
  reload(seq: number): void
  /** Re-reads the plan: an app setting its toolpaths depend on changed (DF1157). */
  reread(): void
}

export type PlanStore = StoreApi<PlanState>

/** DF198 BH4: a bed hole picked in the viewport (`bedHolePick`). */
export interface BedHolePick {
  readonly setupId: string
  /** The field's label now (its target drawn filled). */
  readonly current?: string | undefined
  readonly onPick: (label: string) => void
}

/** DF198 BH3: what a bed-hole pick used (mm): the stock point and the stand-off. */
export interface BedPickMemory {
  readonly point?: readonly [number, number]
  readonly standOff?: number
}

/** DF146: an instance row of a group: its plan operation (the group) and design operation. */
export interface InstanceChoice {
  readonly planOperationId: string
  readonly designOperationId: string
}

/**
 * DF146: the design operation whose position the plan viewport highlights: the hovered or focused
 * instance row, else the chosen one while its group is selected; undefined: none.
 */
export function shownInstance(
  state: Pick<PlanState, 'instanceHover' | 'instanceChosen'>,
  selected: string | null | undefined,
): string | undefined {
  if (state.instanceHover !== undefined) return state.instanceHover
  const c = state.instanceChosen
  return c !== undefined && c.planOperationId === selected ? c.designOperationId : undefined
}

interface JobInfo {
  readonly state: string
  readonly progress?: JobProgress
  /** The generation's result while it only compares cuts for the notes (DF1352). */
  readonly ready?: unknown
  readonly outcome?: { ok: true; value: unknown } | { ok: false; error: AppErrorData }
}

/** A toolpath the store holds, by the tag main gave it (`CallReply.toolpathTag`). */
interface HeldToolpath {
  readonly tag: string
  readonly toolpath: NonNullable<ToolpathEntry['toolpath']>
}

export function createPlanStore(bridge: Pick<PreloadApi, 'call' | 'files'>): PlanStore {
  let tag: string | undefined
  /** Bumped when toolpaths may have changed without a revision (generation, export). */
  let round = 0
  /** The last event `reload` acted on. */
  let reloaded = -1
  /** Cancel was pressed before the comparison's job id came back. */
  let cancelDeviation = false
  /** As `cancelDeviation`, of Optimize. */
  let cancelOptimize = false
  const store = createStore<PlanState>()((set, get) => ({
    planId: undefined,
    lastSelection: undefined,
    data: undefined,
    generating: undefined,
    progress: undefined,
    generateError: undefined,
    failures: {},
    exporting: false,
    findingsRequest: undefined,
    fieldRequest: undefined,
    passChoice: {},
    viewPick: undefined,
    zRefPreview: undefined,
    alignmentPoint: undefined,
    instanceHover: undefined,
    operationHover: undefined,
    instanceChosen: undefined,
    showCutToolpaths: false,
    pickingAlignment: undefined,
    placementPreview: undefined,
    bedPicks: {},
    bedHolePick: undefined,
    workholdingItem: undefined,
    exported: undefined,
    exportReplace: undefined,
    deviation: undefined,
    optimize: undefined,
    choose: (planId) =>
      set({
        planId,
        lastSelection: undefined,
        generateError: undefined,
        failures: {},
        pickingAlignment: undefined,
        placementPreview: undefined,
        bedPicks: {},
        bedHolePick: undefined,
      }),
    remember: (lastSelection) => set({ lastSelection }),
    revealFindings: (findingsRequest) => set({ findingsRequest }),
    findingsShown: () => set({ findingsRequest: undefined }),
    revealField: (planOperationId, field) => set({ fieldRequest: { planOperationId, field } }),
    fieldShown: () => set({ fieldRequest: undefined }),
    pickedInView: (viewPick) => set({ viewPick }),
    choosePass: (planOperationId, passId) =>
      set((s) =>
        s.passChoice[planOperationId] === passId
          ? s
          : { passChoice: { ...s.passChoice, [planOperationId]: passId } },
      ),
    setShowCutToolpaths: (showCutToolpaths) => set({ showCutToolpaths }),
    focusAlignmentPoint: (alignmentPoint) => {
      if (get().alignmentPoint !== alignmentPoint) set({ alignmentPoint })
    },
    hoverInstance: (instanceHover) => {
      if (get().instanceHover !== instanceHover) set({ instanceHover })
    },
    hoverOperation: (operationHover) => {
      if (get().operationHover !== operationHover) set({ operationHover })
    },
    chooseInstance: (instanceChosen) => set({ instanceChosen }),
    pickAlignment: (pickingAlignment) => {
      if (get().pickingAlignment !== pickingAlignment) set({ pickingAlignment })
    },
    previewPlacement: (placementPreview) => {
      const was = get().placementPreview
      if (
        was?.setupId !== placementPreview?.setupId ||
        was?.placement.x !== placementPreview?.placement.x ||
        was?.placement.y !== placementPreview?.placement.y ||
        was?.pick?.point?.[0] !== placementPreview?.pick?.point?.[0] ||
        was?.pick?.point?.[1] !== placementPreview?.pick?.point?.[1] ||
        was?.pick?.standOff !== placementPreview?.pick?.standOff
      )
        set({ placementPreview })
    },
    pickBedHole: (bedHolePick) => {
      if (get().bedHolePick !== bedHolePick) set({ bedHolePick })
    },
    rememberBedPick: (setupId, pick) => set({ bedPicks: { ...get().bedPicks, [setupId]: pick } }),
    previewZRef: (zRefPreview) => {
      if (get().zRefPreview !== zRefPreview) set({ zRefPreview })
    },
    selectWorkholding: (workholdingItem) => {
      const was = get().workholdingItem
      if (was?.setupId !== workholdingItem?.setupId || was?.itemId !== workholdingItem?.itemId)
        set({ workholdingItem })
    },
    want(next, planId) {
      const t = `${next}:${round}`
      if (t === tag) return
      tag = t
      void load(planId, () => tag === t).then((data) => {
        if (data !== undefined && tag === t) set({ data })
      })
    },
    async generate(planId, opts) {
      if (get().generating !== undefined) return
      set({ generateError: undefined, failures: {}, progress: undefined })
      if (opts?.applyFirst === true) {
        const applied = await bridge.call('project.apply', {})
        if (!applied.ok) {
          set({ generateError: applied.error })
          return
        }
        // the jobs Apply starts (toolpaths of kept-current plans) finish first: the generate
        // after them then finds their toolpaths in the cache
        const jobIds = (applied.value as { jobIds?: readonly string[] }).jobIds ?? []
        if (jobIds[0] !== undefined) set({ generating: { planId, jobId: jobIds[0] } })
        for (const jobId of jobIds)
          for (;;) {
            const info = await bridge.call('job.get', { jobId })
            if (!info.ok) break
            const job = info.value as JobInfo
            if (job.state === 'finished' || job.ready !== undefined) break
            await new Promise((resolve) => setTimeout(resolve, GENERATE_POLL_MS))
          }
        set({ generating: undefined })
      }
      // DF305: operations with error findings are skipped (they keep their findings), not the plan
      const r = await bridge.call('plan.toolpath.generate', { planId, skipErrors: true })
      if (!r.ok) {
        set({ generateError: r.error })
        return
      }
      const { jobId } = r.value as { jobId: string }
      set({ generating: { planId, jobId } })
      for (;;) {
        const info = await bridge.call('job.get', { jobId })
        if (!info.ok) break
        const job = info.value as JobInfo
        if (job.progress) set({ progress: job.progress })
        // the toolpaths and their checks are in; the notes' other cuts come with `findingsMade`
        const o =
          job.outcome ??
          (job.ready === undefined ? undefined : { ok: true as const, value: job.ready })
        if (o !== undefined) {
          if (!o.ok) {
            if (o.error.code !== 'op.aborted') set({ generateError: o.error })
          } else {
            const ops = (
              o.value as {
                operations: { planOperationId: string; status: string; error?: AppErrorData }[]
              }
            ).operations
            const failures: Record<string, AppErrorData> = {}
            for (const op of ops)
              if (op.status === 'failed' && op.error) failures[op.planOperationId] = op.error
            set({ failures })
          }
          break
        }
        await new Promise((resolve) => setTimeout(resolve, GENERATE_POLL_MS))
      }
      round++
      set({ generating: undefined, progress: undefined })
      refresh()
    },
    async exportPlan(planId, name, setup, all, laser = false) {
      if (get().exporting) return
      const target = await bridge.files.chooseExport(name)
      if (target === null) return
      const request = { planId, target, setup, all }
      // the OS dialog asked only about the chosen name, not about the laser file beside it
      const existing = laser ? await bridge.files.existingExports([laserFilePath(target)]) : []
      if (existing.length > 0) {
        set({ exportReplace: { ...request, existing } })
        return
      }
      await writeOne(request)
    },
    async exportAll(planId, name, setups) {
      if (get().exporting || setups.length === 0) return
      const chosen = await bridge.files.chooseExportAll(name, setups.length)
      if (chosen === null) return
      const request = { planId, setups, targets: chosen.targets }
      // the OS dialog asked only about the chosen name: existing setups' files are asked once
      const lasers = setups.flatMap((s, i) => {
        const target = chosen.targets[i]
        return s.laser === true && target !== undefined ? [laserFilePath(target)] : []
      })
      const existing = [
        ...chosen.existing,
        ...(lasers.length === 0 ? [] : await bridge.files.existingExports(lasers)),
      ]
      if (existing.length > 0) {
        set({ exportReplace: { ...request, existing } })
        return
      }
      await writeAll(request)
    },
    async confirmExportReplace() {
      const pending = get().exportReplace
      if (pending === undefined) return
      set({ exportReplace: undefined })
      await ('targets' in pending ? writeAll(pending) : writeOne(pending))
    },
    cancelExportReplace: () => set({ exportReplace: undefined }),
    closeExport: () => set({ exported: undefined }),
    async continueExport() {
      const { exported, exporting } = get()
      if (exporting || exported?.ok !== false || exported.overcut === undefined) return
      const w = exported.overcut
      set({ exported: undefined })
      await ('targets' in w ? writeAll(w) : writeOne({ ...w, acceptOvercut: true }))
    },
    async compareDeviation({ planId, partId, referenceId, threshold, basis }) {
      const was = get().deviation
      if (was?.running !== undefined) return
      // the last result of this plan stays on screen while the new one runs, and after a cancel
      const kept: DeviationRun = {
        planId,
        ...(was?.planId === planId && was.result !== undefined
          ? {
              result: was.result,
              ...(was.basis === undefined ? {} : { basis: was.basis }),
              ...(was.chosen === undefined ? {} : { chosen: was.chosen }),
              ...(was.marked === undefined ? {} : { marked: was.marked }),
            }
          : {}),
      }
      cancelDeviation = false
      set({ deviation: { ...kept, running: {} } })
      const r = await bridge.call('design.reference.compare', {
        partId,
        ...(referenceId === undefined ? {} : { referenceId }),
        source: { kind: 'plan', planId },
        threshold,
        limit: DEVIATION_REGIONS,
      })
      // the current run without its job (a row chosen meanwhile is kept)
      const settled = (): DeviationRun => {
        const { running: _, error: __, ...rest } = get().deviation ?? kept
        return rest
      }
      if (!r.ok) {
        set({ deviation: { ...settled(), error: r.error } })
        return
      }
      const { jobId } = r.value as { jobId: string }
      set({ deviation: { ...settled(), running: { jobId } } })
      if (cancelDeviation) void bridge.call('job.abort', { jobId })
      for (;;) {
        const info = await bridge.call('job.get', { jobId })
        if (!info.ok) {
          set({ deviation: { ...settled(), error: info.error } })
          return
        }
        const job = info.value as JobInfo
        if (job.state === 'finished' && job.outcome !== undefined) {
          const o = job.outcome
          // the comparison generated the missing toolpaths into the cache: re-read them
          round++
          refresh()
          set({
            deviation: o.ok
              ? { planId, result: o.value as DeviationResultView, basis }
              : o.error.code === 'op.aborted'
                ? settled()
                : { ...settled(), error: o.error },
          })
          return
        }
        if (job.progress !== undefined)
          set({ deviation: { ...settled(), running: { jobId, progress: job.progress } } })
        await new Promise((resolve) => setTimeout(resolve, GENERATE_POLL_MS))
      }
    },
    cancelDeviation() {
      const running = get().deviation?.running
      if (running === undefined) return
      cancelDeviation = true
      if (running.jobId !== undefined) void bridge.call('job.abort', { jobId: running.jobId })
    },
    chooseDeviationRegion(chosen, box) {
      const d = get().deviation
      const region = d?.result?.regions[chosen]
      if (d === undefined || region === undefined) return
      // every choice is a new framing request, also of the row chosen already
      const { marked: was, ...rest } = d
      set({
        deviation: {
          ...rest,
          chosen,
          ...(box === undefined
            ? {}
            : {
                marked: {
                  box,
                  sign: region.sign,
                  focus: { box: focusBox(box), seq: (was?.focus.seq ?? 0) + 1 },
                },
              }),
        },
      })
    },
    async runOptimize(basis, planOperationId) {
      if (get().optimize?.running !== undefined) return
      cancelOptimize = false
      const run = { planOperationId, basis }
      set({ optimize: { ...run, running: {} } })
      const r = await bridge.call('plan.operation.optimize', { planId: basis.id, planOperationId })
      if (!r.ok) return set({ optimize: { ...run, error: r.error } })
      const { jobId } = r.value as { jobId: string }
      set({ optimize: { ...run, running: { jobId } } })
      if (cancelOptimize) void bridge.call('job.abort', { jobId })
      for (;;) {
        const info = await bridge.call('job.get', { jobId })
        if (!info.ok) return set({ optimize: { ...run, error: info.error } })
        const { progress, outcome } = info.value as JobInfo
        if (outcome !== undefined)
          return set({
            optimize: outcome.ok
              ? { ...run, result: outcome.value as OptimizeResult }
              : outcome.error.code === 'op.aborted'
                ? undefined
                : { ...run, error: outcome.error },
          })
        if (progress !== undefined) set({ optimize: { ...run, running: { jobId, progress } } })
        await new Promise((resolve) => setTimeout(resolve, GENERATE_POLL_MS))
      }
    },
    cancelOptimize() {
      const running = get().optimize?.running
      if (running === undefined) return
      cancelOptimize = true
      if (running.jobId !== undefined) void bridge.call('job.abort', { jobId: running.jobId })
    },
    async applyOptimize(revision) {
      const run = get().optimize
      const apply = run?.result?.apply
      if (run === undefined || apply == null) return
      // taken at once: a second press finds nothing to apply
      set({ optimize: undefined })
      const r = await bridge.call('plan.operation.update', { ...apply, expectedRevision: revision })
      if (r.ok) return get().generate(run.basis.id)
      // another search may have started meanwhile
      if (get().optimize === undefined)
        set({
          optimize: { planOperationId: run.planOperationId, basis: run.basis, error: r.error },
        })
    },
    discardOptimize() {
      if (get().optimize?.running === undefined) set({ optimize: undefined })
    },
    reload(seq) {
      if (seq <= reloaded) return
      reloaded = seq
      round++
      refresh()
    },
    reread() {
      round++
      refresh()
    },
  }))

  /** Re-reads the current plan after a generation or export (toolpaths changed, revision not). */
  const refresh = () => {
    const data = store.getState().data
    if (data === undefined || tag === undefined) return
    const base = tag.slice(0, tag.lastIndexOf(':'))
    store.getState().want(base, data.planId)
  }

  const overcut = (e: AppErrorData): boolean => e.code === 'plan.overcut'

  /** Exports one program (`confirm`: the OS dialog, or the window, asked about its files). */
  async function writeOne(w: ExportOneWrite): Promise<void> {
    store.setState({ exporting: true })
    const r = await bridge.call('plan.export', {
      planId: w.planId,
      ...(w.setup === undefined ? {} : { setupId: w.setup.id }),
      target: w.target,
      confirm: true,
      ...(w.acceptOvercut === true ? { acceptOvercut: true } : {}),
    })
    round++
    store.setState({
      exporting: false,
      exported: r.ok
        ? {
            ok: true,
            result: r.value as PlanExportResult,
            planId: w.planId,
            ...(w.setup === undefined ? {} : { setup: w.setup.label }),
            ...(w.all === undefined ? {} : { all: w.all }),
          }
        : { ok: false, error: r.error, ...(overcut(r.error) ? { overcut: w } : {}) },
    })
    refresh()
  }

  /**
   * DF303: exports every setup to its file (`confirm`: the OS dialog asked about the chosen name,
   * the window about any setup's file already there); stops at the first failure.
   */
  async function writeAll(w: ExportAllWrite): Promise<void> {
    store.setState({ exporting: true, exported: undefined })
    const files: { setup: string; result: PlanExportResult }[] = []
    let failed: AppErrorData | undefined
    let failedAt = ''
    for (const [i, setup] of w.setups.entries()) {
      const target = w.targets[i]
      if (target === undefined) break
      const r = await bridge.call('plan.export', {
        planId: w.planId,
        setupId: setup.id,
        target,
        confirm: true,
        ...(w.acceptOvercut?.includes(setup.id) === true ? { acceptOvercut: true } : {}),
      })
      if (!r.ok) {
        failed = r.error
        failedAt = setup.id
        break
      }
      files.push({ setup: setup.label, result: r.value as PlanExportResult })
    }
    round++
    store.setState({
      exporting: false,
      exported:
        // exportAll never starts without a setup: the first file is there unless one failed
        failed !== undefined
          ? {
              ok: false,
              error: failed,
              // Continue anyway answers for the setup that was shown, not for a later one
              ...(overcut(failed)
                ? { overcut: { ...w, acceptOvercut: [...(w.acceptOvercut ?? []), failedAt] } }
                : {}),
            }
          : { ok: true, result: files[0]!.result, files, planId: w.planId },
    })
    refresh()
  }

  const value = <T>(r: CallReply): T | undefined => (r.ok ? (r.value as T) : undefined)

  /** The toolpaths held, by plan operation: an unchanged one is neither sent nor made again. */
  let held: { readonly planId: string; readonly byId: Map<string, HeldToolpath> } | undefined

  async function toolpathOf(planId: string, id: string): Promise<ToolpathEntry | undefined> {
    if (held?.planId !== planId) held = { planId, byId: new Map() }
    const { byId } = held
    const had = byId.get(id)
    const args = { planId, planOperationId: id }
    const r = await (had === undefined
      ? bridge.call('plan.toolpath.get', args)
      : bridge.call('plan.toolpath.get', args, { toolpathTag: had.tag }))
    const v = value<ToolpathEntry>(r)
    if (!r.ok || v === undefined) return undefined
    if (r.toolpathKept === true && had !== undefined) return { ...v, toolpath: had.toolpath }
    if (r.toolpathTag !== undefined && v.toolpath !== null)
      byId.set(id, { tag: r.toolpathTag, toolpath: v.toolpath })
    return v
  }

  /** The plan's data; undefined when a newer load made it needless (`wanted`, DF1212). */
  async function load(planId: string, wanted: () => boolean): Promise<PlanData | undefined> {
    const ops = await bridge.call('plan.operation.list', { planId })
    if (!wanted()) return undefined
    const operations = value<{ operations: PlanOperationView[] }>(ops)?.operations
    const toolpaths: Record<string, ToolpathEntry> = {}
    if (operations !== undefined)
      await Promise.all(
        operations
          .flatMap((op) => [op.id, op.laserFill ?? []].flat())
          .map(async (id) => {
            const v = await toolpathOf(planId, id)
            if (v !== undefined) toolpaths[id] = v
          }),
      )
    // after the toolpaths, never beside them: a generation goes on meanwhile, and toolpaths newer
    // than the findings would look ready to export before their checks (DF1352)
    const [warnings, stale] = await Promise.all([
      bridge.call('plan.warning.list', { planId }),
      bridge.call('plan.stale.list', { planId }),
    ])
    if (!wanted()) return undefined
    const found = value<{ warnings: PlanWarning[] }>(warnings)?.warnings ?? []
    // a comparison goes on: read again until it is said
    if (comparePending(found))
      setTimeout(() => {
        if (wanted()) store.getState().reread()
      }, OVERCUT_REREAD_MS)
    return {
      planId,
      operations,
      error: ops.ok ? undefined : ops.error,
      warnings: found,
      dismissed: value<{ dismissed?: PlanWarning[] }>(warnings)?.dismissed ?? [],
      zRefs: value<{ zRefs?: ZRefRunView[] }>(warnings)?.zRefs ?? [],
      links: value<{ links?: SetupLinksView[] }>(warnings)?.links ?? [],
      alignment: value<{ alignment?: SetupAlignmentView[] }>(warnings)?.alignment ?? [],
      alignmentSources:
        value<{ alignmentSources?: PlanData['alignmentSources'] }>(warnings)?.alignmentSources ??
        [],
      stale: value<PlanStale>(stale),
      toolpaths,
      pendingApply:
        value<{ pendingApply?: boolean }>(warnings)?.pendingApply === true ||
        value<PlanStale>(stale)?.pendingApply === true,
    }
  }

  return store
}

const stores = new WeakMap<object, PlanStore>()

export function usePlanStore(): PlanStore {
  const { bridge } = useShell()
  let store = stores.get(bridge)
  if (store === undefined) {
    const made = createPlanStore(bridge)
    store = made
    stores.set(bridge, made)
    // DF1157: Advanced user outdates the toolpaths without a revision. Main's pushes, for the
    // window's life: its own settings change before main has them
    // (docs/modes/safe-links.md#nothing-but-the-setup-df1157)
    let trusted = bridge.settings.initial?.advancedUser === true
    bridge.settings.onChange((s) => {
      if (s.advancedUser === trusted) return
      trusted = s.advancedUser
      made.getState().reread()
    })
  }
  return store
}

export function usePlanState<T>(selector: (s: PlanState) => T): T {
  return useStore(usePlanStore(), selector)
}

/** The plan queries of `planId` at the current revision (undefined while the first one loads). */
export function usePlanData(planId: string | undefined): PlanData | undefined {
  const store = usePlanStore()
  const { replica: events } = useShell()
  const replica = useReplica()
  const data = useStore(store, (s) => s.data)
  const key = replica.status === 'open' ? replica.key : ''
  const revision = replica.status === 'open' ? replica.revision : -1
  // `pendingApply` changes with the pending set, also by an Apply without a new revision
  const { version: pending, reading } = usePending()
  // library writes change stale notices and checks without a revision (Library window, task L1)
  const library = useLibraryVersion()
  // RE4: which chamfers are cut is known once the plan's part is evaluated
  const evaluation = usePlanEvaluation(planId)
  const plan =
    replica.status === 'open' && planId !== undefined ? replica.doc.plans[planId] : undefined
  const evaluated =
    evaluation?.status === 'done' &&
    plan?.design.part.operations.some((o) => o.kind === 'chamfer') === true
      ? `:${evaluation.inputHash ?? ''}`
      : ''
  useEffect(() => {
    // DF1212: the pending answer of a new revision is on its way and may change the tag: loading
    // before it would ask for everything twice
    if (planId !== undefined && !reading)
      store
        .getState()
        .want(`${key}:${planId}:${revision}:${pending}:${library}${evaluated}`, planId)
  }, [store, key, planId, revision, pending, reading, library, evaluated])
  // toolpaths regenerated by an apply job (or another window) change without a revision
  useEffect(
    () =>
      events.onEvent((e) => {
        if (findingsMade(e)) store.getState().reload(e.seq)
      }),
    [events, store],
  )
  return data !== undefined && data.planId === planId ? data : undefined
}

/** Sends one command through the window's session (`useCall`: one gesture = one undo step). */
export const usePlanCommand = useCall

/**
 * The plan inputs a deviation result depends on (U4): an edit, an Apply or a library write makes
 * it outdated (the panel's note; the viewport drops the region marker).
 */
export function useDeviationBasis(planId: string): string {
  const replica = useReplica()
  const pending = usePending().version
  const library = useLibraryVersion()
  const revision = replica.status === 'open' ? `${replica.key}:${replica.revision}` : ''
  return `${planId}:${revision}:${pending}:${library}`
}

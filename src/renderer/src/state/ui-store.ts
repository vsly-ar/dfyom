// Per-window UI state (Zustand, ui.md decision 6): mode, shell overlays, the selection of each
// mode and pick mode (task 3.6), and reference visibility (task R3, decision D17). Never in the
// document or the undo history.
// Doc: docs/conventions/ui.md#where-things-live, #mode-switching, #selection-and-picking,
// docs/modes/reference-model.md#display
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { Placement, ReferenceWarning } from '../../../core/design/reference'
import type { ShapeItem } from '../../../core/design/shape.dto'
import type { AppErrorData, Issue } from '../../../shared/errors/app-error'
import type { ShapeEditorShown, SharedImport } from '../../../shared/preload-api'
import type { AppMode } from '../../../core/modes'
import type { CloneRowKind } from '../../../core/design/clones/clones'
import type { ClonePathData } from '../viewport/clone-path'
import type { ReferenceOverlayState } from '../modes/design/reference-overlay'
import {
  IDLE_COMPARE,
  type CompareSettings,
  type CompareState,
} from '../modes/design/reference-compare-state'
import type { Box } from '../viewport/mesh'

/** The Design navigator's multi-selection (DF135): top-level row ids in design order. */
/** Numbers the import requests (IM9), so a request is handled once. */
let importSeq = 0

/** A pending import (v0.6 IM9): a path (a drop), else File › Import… asks for one. */
/** QoL DF368: actions the shown mode runs on request (ui.md#keyboard-shortcuts). */
export type ShellAction = 'add' | 'duplicate' | 'generate' | 'export'

export interface ImportRequest {
  readonly path?: string
  readonly at: number
}

export interface DesignMulti {
  readonly ids: readonly string[]
  /** The row Shift ranges start from (the last row clicked or Cmd/Ctrl-clicked). */
  readonly anchor: string
}

/**
 * EB4 (proposal-edge-finishes.md § Entry points, "Select edges first"): the Design 3D view's Edges
 * selection filter is on; `keys` are the selected edges (`edge-pick.ts` candidate keys, a Clones
 * copy's as its source's), in click order. Window state only, never saved.
 */
export interface EdgeSelection {
  readonly keys: readonly string[]
}

/** Pick mode: a field asks the viewport for a surface (ui.md#selection-and-picking). */
export interface PickRequestState {
  /** Which field asked (unique per field; labels repeat across operations). */
  readonly owner: string
  /** The field's label, for the banner ("Pick a surface for On"). */
  readonly field: string
  /** Surface ids that may be picked. */
  readonly eligible: ReadonlySet<string>
  /** The banner's hint while no eligible surface faces the camera (R18; viewport default). */
  readonly noneFacing?: string | undefined
  /**
   * An edge pick (the chamfer's Edge, edge-chamfers.md § UI): the viewport draws the edges of the
   * eligible surfaces' operations as amber lines on the face instead of tinting the surfaces; a
   * click on any of an operation's surfaces still picks it.
   */
  readonly byEdge?: boolean | undefined
  /**
   * EB3 Pick edges (proposal-edge-finishes.md § Pick edges mode): the edge break whose edges the
   * 3D view toggles, click by click, until Escape or its toggle again (`useEdgePick`); `onPick`
   * is not called.
   */
  readonly edgeBreak?: string | undefined
  /**
   * Pick corners (corner-reliefs.md § UI): the pocket or profile whose relieved corners the 3D
   * view toggles, click by click, until Escape or its toggle again (`useCornerPick`); `onPick` is
   * not called.
   */
  readonly cornersOf?: string | undefined
  /** Called with the picked surface id; pick mode then ends. */
  readonly onPick: (surface: string) => void
}

/**
 * DF117: an operation inspector's refused field texts and the refusal's errors, kept while the
 * user looks elsewhere (ui.md#quantity-and-expression-input "Not applied"). Window state only.
 */
export interface FieldDrafts {
  /** Refused text by field path (`shape.length`). */
  readonly values: Readonly<Record<string, string>>
  /** The refusal's field errors, by path. */
  readonly errors: readonly { readonly path: string; readonly text: string }[]
}

/** The Shape Editor's per-window state (task U1): the selected item of the selected shape. */
/**
 * DF472: how the Shape Editor's segment rows take their end (per window, never saved): each row's
 * mode by `shapeId/item/segment`, the last mode chosen (a new row starts in it) and the angle
 * reference of a line's angle.
 */
export interface SegmentEntry {
  readonly rows: Readonly<Record<string, 'coords' | 'size'>>
  readonly last: 'coords' | 'size'
  readonly angle: 'absolute' | 'relative'
}

export interface ShapeEditorState {
  readonly shapeId: string
  /** The selected item's index (its fields, handles and dashed outline). */
  readonly item: number
  /** The selected segment row of a path item (its handles highlight), or null. */
  readonly segment: number | null
}

/**
 * A handle drag in progress (ui.md § Shapes: the outline follows the pointer every frame from the
 * renderer's 2D port; commands go out at most every 100 ms).
 */
export interface ShapePreview {
  readonly shapeId: string
  readonly index: number
  /** The dragged item's numbers (mm, degrees). */
  readonly item: ShapeItem<number>
}

/** Why the shown shape is invalid: a refused commit or an invalid drag state (red segment). */
export interface ShapeIssues {
  readonly shapeId: string
  readonly issues: readonly Issue[]
  /** A refused edit (not a drag state): Undo discards it first (DF481). */
  readonly refused?: boolean
  /**
   * The refused edit (DF449, DF488), wherever it was made (an inspector field, a Remove, the flat
   * view's Delete or fillet note): the command's error, the item it was for, the field whose text
   * it kept as "Not applied" and the items (JSON) it was refused against; it holds only while the
   * items are those. `useShapeEdits.ts`; Doc: docs/conventions/ui.md#shape-editor
   */
  readonly refusal?: {
    readonly error: AppErrorData
    readonly index: number
    readonly field?: { readonly key: string; readonly source: string }
    readonly items: string
  }
}

export interface UiState {
  readonly mode: AppMode
  setMode(mode: AppMode): void
  /** The settings dialog (opened from the toolbar or the agent indicator). */
  readonly settingsOpen: boolean
  setSettingsOpen(open: boolean): void
  /** The keyboard shortcut list (`?`, Help menu). */
  readonly shortcutsOpen: boolean
  setShortcutsOpen(open: boolean): void
  /**
   * Hardening DF228 RL1: View › Dock (`Ctrl/Cmd+Shift+J` since DF677, collapsed ↔ expanded)
   * and View › Maximise dock (no key) for the shown mode's dock; `seq` makes each a new request
   * (docs/modes/run-layout.md#34-splitter-keys-double-click).
   */
  readonly dockRequest: { readonly action: 'toggle' | 'maximise'; readonly seq: number } | null
  requestDock(action: 'toggle' | 'maximise'): void
  /**
   * Hardening DF677: the jog overlay (`Ctrl/Cmd+J` in every mode, View › Jog), a floating panel
   * with the jog pad (docs/conventions/ui.md#jog-overlay-df677).
   */
  readonly jogOverlayOpen: boolean
  setJogOverlayOpen(open: boolean): void
  /**
   * DF677: a hotkey whose button is disabled or not shown says why in a short notice (`seq` makes
   * a repeat a new notice); null: none.
   */
  readonly hotkeyNotice: {
    readonly action: string
    readonly text: string
    readonly seq: number
  } | null
  notifyHotkey(action: string, text: string): void
  dismissHotkeyNotice(): void
  /**
   * QoL DF368: a keyboard or menu action the shown mode runs (Add…, Duplicate, Generate, Export);
   * `seq` makes a repeat a new request.
   */
  /** QoL DF368: a menu shortcut for the mode shown when it was pressed (`mode`). */
  readonly actionRequest: {
    readonly action: ShellAction
    readonly seq: number
    readonly mode: AppMode
  } | null
  requestAction(action: ShellAction): void
  /** DF228 RL1: a maximised dock covers the 3D view, whose frame loop then pauses. */
  readonly viewCovered: boolean
  setViewCovered(covered: boolean): void
  /** Help → Connect an agent… (ui.md#connect-an-agent-hardening-a4). */
  readonly connectAgentOpen: boolean
  setConnectAgentOpen(open: boolean): void
  /** Help → About DFYOM (DF960, ui.md#about-dfyom-df960). */
  readonly aboutOpen: boolean
  setAboutOpen(open: boolean): void
  /** The open part-setup dialog of design mode (ui.md § Design sidebar and setup dialogs), or null. */
  readonly designDialog: DesignDialog | null
  setDesignDialog(dialog: DesignDialog | null): void
  /**
   * The part Design shows (split parts S0: window state, not document state); null or a removed
   * part: the first part. Switching clears the design selection and closes the Reference panel
   * and the Shape Editor. Doc: docs/modes/split-parts.md#prerequisite-several-parts-per-project
   */
  readonly designPart: string | null
  setDesignPart(partId: string | null): void
  /** The project key the Stock dialog opened by itself for (once per project and window). */
  readonly stockOfferedFor: string | null
  markStockOffered(key: string): void
  /**
   * Each mode keeps its own selection (an operation or, in design, a reference id; or null). A
   * design selection of another id closes the Reference panel (ui.md § Reference panel).
   */
  readonly selection: Readonly<Record<AppMode, string | null>>
  /** Selects one item (or none); in design it replaces a multi-selection (`designMulti`). */
  select(mode: AppMode, id: string | null): void
  /** QL4: the item the mode switch selected by itself; any selection made since clears it. */
  readonly carried: string | null
  /** Selects what the mode switch takes along. */
  carry(mode: AppMode, id: string): void
  /**
   * A click on an operation's row: selects it, or deselects the selected one. A carried selection
   * stays at the first click: the user means to choose it.
   */
  rowSelection(mode: AppMode, id: string): string | null
  /**
   * The Design navigator's multi-selection (DF135, ui.md § Multi-select in the Design navigator):
   * two or more top-level rows in design order and the anchor of Shift ranges; `selection.design`
   * is null meanwhile. Null: none (the single selection applies).
   */
  readonly designMulti: DesignMulti | null
  /** Sets the multi-selection: 2+ ids; one id becomes the single selection, none clears. */
  selectDesignMany(ids: readonly string[], anchor: string): void
  /**
   * EB4: the Edges selection filter (null: off). On, clicks in Design's 3D view select edges, not
   * items; any item selection (a row, Add) turns it off, and so does another part.
   */
  readonly edgeSelection: EdgeSelection | null
  /** Turns the Edges filter on (no edges, no item selected, any pick ended) or off. */
  setEdgeFilter(on: boolean): void
  /** The selected edges while the filter is on (ignored while it is off). */
  selectEdges(keys: readonly string[]): void
  /**
   * The Reference panel in the right sidebar (dogfood DF3, ui.md § Reference panel): open while
   * true; its reference is the design selection.
   */
  readonly referencePanel: boolean
  /** Opens the panel with this reference selected (null: none yet) and shows the inspector. */
  openReferencePanel(referenceId: string | null): void
  /** Closes the panel; a selected reference is deselected (the inspector shows the part). */
  closeReferencePanel(): void
  /** "See through stock" (DF2): per window, on at start. */
  readonly seeThroughStock: boolean
  setSeeThroughStock(on: boolean): void
  /** Fit mode's live preview (DF5): the ghost's placement while fitting, view state only. */
  readonly referencePreview: ReferencePreview | null
  setReferencePreview(preview: ReferencePreview | null): void
  /** Bumped to ask the shell to show a collapsed inspector (the Reference panel opened). */
  readonly inspectorRequest: number
  /** Asks the shell to show a collapsed inspector (the part menu's Split part…). */
  showInspector(): void
  /** DF1674: the same for a collapsed navigator (a hotkey whose button is there). */
  readonly navigatorRequest: number
  showNavigator(): void
  /**
   * The split line or level the Split section's field has focus on, or the viewport holds or
   * hovers (split parts 4a polish): drawn in the accent in the exploded preview. View state only.
   */
  readonly splitFocus: SplitFocus | null
  setSplitFocus(focus: SplitFocus | null): void
  /**
   * A surface the inspector points at outside the viewport: the `On` list's highlighted option
   * (DF118 follow-up). The viewport highlights it as a pointer hover does, a construction surface
   * by its dashed outline. View state only.
   */
  readonly surfaceHighlight: string | null
  setSurfaceHighlight(surface: string | null): void
  /** DF117: refused field texts per `<partId>:<operationId>` (never in the document). */
  readonly fieldDrafts: Readonly<Record<string, FieldDrafts>>
  /** Sets (null: drops) one operation's refused field texts. */
  setFieldDrafts(key: string, drafts: FieldDrafts | null): void
  /** Active pick mode, or null. */
  readonly pick: PickRequestState | null
  setPick(pick: PickRequestState | null): void
  /**
   * References hidden in this window (decision D17: per-window view state, no command, no undo
   * step, never saved); a new window or a newly bound project shows every reference.
   */
  readonly hiddenReferences: ReadonlySet<string>
  setReferenceVisible(id: string, visible: boolean): void
  /** The import's own warnings (unit guess, open mesh, many triangles) per reference, this window. */
  readonly referenceNotes: Readonly<Record<string, readonly ReferenceWarning[]>>
  setReferenceNotes(id: string, notes: readonly ReferenceWarning[]): void
  /** The window's project changed: every reference shows again, notes and refused field texts (DF117) are dropped, Design shows the first part. */
  resetReferenceView(): void
  /** Shape Editor (task U1): selected item and segment, null outside the editor. */
  readonly shapeEditor: ShapeEditorState | null
  selectShapeItem(shapeId: string, item: number, segment?: number | null): void
  readonly segmentEntry: SegmentEntry
  setSegmentEntry(entry: SegmentEntry): void
  /** "Show items": every item's outline drawn thinly (per window, no command). */
  readonly showShapeItems: boolean
  setShowShapeItems(show: boolean): void
  /** DF469: the Shape Editor's dimensions overlay (per window, like Show items). */
  readonly showShapeDimensions: boolean
  setShowShapeDimensions(show: boolean): void
  readonly shapePreview: ShapePreview | null
  setShapePreview(preview: ShapePreview | null): void
  readonly shapeIssues: ShapeIssues | null
  setShapeIssues(issues: ShapeIssues | null): void
  /**
   * The design navigator's undo toast ("Removed Pocket 2", "Removed segment 2"): one toast region
   * for the mode, which the inspector's removals (segment table, task U1) also use.
   */
  readonly removedToast: string | null
  /**
   * The toast reports an edit (DF120 R2: "R 3 mm too large · set to Round"): its Undo reverts that edit, through
   * the Apply entry Enter may have added on top (`undoEdit`); false: Undo is one step.
   */
  readonly removedToastEdit: boolean
  /** A refusal ("Text not added: …", UXD-13): nothing changed, so the toast has no Undo. */
  readonly removedToastRefusal: boolean
  setRemovedToast(message: string | null, opts?: { edit?: boolean; refusal?: boolean }): void
  /**
   * The operation whose rotation field has focus (task U2): the viewport draws its placed,
   * rotated bounding box thin and dashed; null otherwise.
   */
  readonly rotationGuide: string | null
  setRotationGuide(operationId: string | null): void
  /**
   * Adjust steps the user chose, per field role (`pocket.depth`), for the session; never saved
   * (docs/conventions/inspector-layout.md#field-step-model-df104 rule 4).
   */
  readonly steps: Readonly<Record<string, string>>
  rememberStep(key: string, step: string): void
  /**
   * The project's last import's report (task U2), reopened from the shape inspector; not persisted.
   * Main passes it between the project and Shape Editor windows (DF94, `useShapeEditorLink`).
   */
  readonly lastImport: LastImport | null
  setLastImport(last: LastImport | null): void
  /**
   * Project window: the part and shape its Shape Editor window shows, null while that window is
   * closed; the 3D view tints the operations using it (ui.md#shape-editor-window-df94).
   */
  readonly editedShape: ShapeEditorShown | null
  setEditedShape(shown: ShapeEditorShown | null): void
  /**
   * v0.6 IM9: File › Import… (`{ choose: true }`: ask for the file) or a dropped file (`path`),
   * waiting for the design mode's import host (`ImportHost.tsx`); `at` tells two requests apart.
   */
  readonly importRequest: ImportRequest | null
  requestImport(request: { readonly path?: string } | null): void
  /**
   * The viewport's measure tool is on (the main toolbar's Measure and `D`, DF19; per window). On
   * turns the coordinate tool off (hardening DF616: one view tool at a time).
   */
  readonly measuring: boolean
  setMeasuring(on: boolean): void
  /** DF1607: the 3D view looks at the part from below: Add puts new items on the bottom. */
  readonly seenFromBelow: boolean
  setSeenFromBelow(on: boolean): void
  /**
   * Hardening DF616: the coordinate tool is on (the main toolbar's Coordinates and `C`, every mode
   * and the Shape Editor's own; per window). On turns the measure tool off.
   */
  readonly coordinates: boolean
  setCoordinates(on: boolean): void
  /** The "Snap" toggle of the Shape Editor and the viewport (task U3; per window, on at start). */
  readonly snapOn: boolean
  setSnapOn(on: boolean): void
  /**
   * Depth (mm) of the reference section below the edited shape's face (task U3; per window); null:
   * the middle of the reference's height there.
   */
  readonly sectionDepth: number | null
  setSectionDepth(mm: number | null): void
  /**
   * The Reference panel's fitted section and hovered level, drawn on the ghost (DF60; per window,
   * set while the panel's Levels and Section rows show, null otherwise).
   */
  readonly referenceOverlay: ReferenceOverlayState | null
  setReferenceOverlay(overlay: ReferenceOverlayState | null): void
  /**
   * The compare overlay (DF60 P5; per window): on for this reference and threshold while set,
   * off when null. It outlives the Reference panel (choosing a region selects its operation, and
   * its edits re-colour the part); the Compare switch and the viewport legend's Hide turn it off.
   */
  readonly referenceCompare: CompareSettings | null
  setReferenceCompare(settings: CompareSettings | null): void
  /** The compare overlay's last result and its per-vertex view (`useReferenceCompare`). */
  readonly compareResult: CompareState
  setCompareResult(state: CompareState): void
  /** The region chosen in the compare list (its index in the result; a new result clears it). */
  readonly compareRegion: number | null
  setCompareRegion(index: number | null): void
  /** A box to frame the camera on (part frame); `seq` changes for each request (DF60 P5). */
  readonly viewportFocus: { readonly box: Box; readonly seq: number } | null
  focusViewport(box: Box): void
  /**
   * Feature rows expanded in the navigator (v0.4 task U1): per window and per feature while the
   * window is open, collapsed by default; no command, never saved.
   */
  readonly expandedFeatures: ReadonlySet<string>
  setFeatureExpanded(featureId: string, expanded: boolean): void
  /**
   * DF1200: the side Design's view has up (the last selected item's; null: the top), per window,
   * never saved (docs/conventions/ui.md#the-selected-side-up-df1200).
   */
  readonly designSide: { readonly partId: string; readonly side: string } | null
  setDesignSide(side: { readonly partId: string; readonly side: string } | null): void
  /**
   * DF1197: the sides folded in the navigator's operation list (`<part id>/<side key>`), per window
   * while it is open; all open by default, never saved.
   */
  readonly foldedSides: ReadonlySet<string>
  setSideFolded(key: string, folded: boolean): void
  /**
   * A feature field to focus once its inspector shows (task U1: "Edited through Hole 1" and
   * "Fix in Hole 1" select the feature, then its inspector focuses `field` and clears this).
   */
  readonly featureFocus: FeatureFocus | null
  setFeatureFocus(focus: FeatureFocus | null): void
  /**
   * The open "Make Clones…" draft (v0.4 task U3): shown in the inspector, its ghosts in the
   * viewport; no command and no undo step until "Make clones". Null when none is open.
   */
  readonly clonesDraft: ClonesDraftState | null
  setClonesDraft(draft: ClonesDraftState | null): void
  /** The selected (expanded) row of the Clones editor shown: its path segment is amber (U3). */
  readonly clonesRow: ClonesRowFocus | null
  setClonesRow(focus: ClonesRowFocus | null): void
  /**
   * DF240 CU4: the inspector tab chosen per Clones feature (`clones` or a source item's id), per
   * window for the session; never saved.
   */
  readonly clonesTabs: ReadonlyMap<string, string>
  setClonesTab(featureId: string, tab: string): void
  /** A polite announcement of the design viewport ("Clone 4 skipped."; U3), or null. */
  readonly announcement: string | null
  announce(message: string | null): void
}

/** A path row as the Clones editors hold it: `design.clones.*` args (quantities as entered). */
export type ClonesRowArg = {
  readonly kind: CloneRowKind
  readonly skip?: readonly number[]
} & Readonly<Record<string, unknown>>

/** The "Make Clones…" draft (ui.md § Clones). */
export interface ClonesDraftState {
  readonly partId: string
  /** What was selected when it opened (a selection change closes the draft). */
  readonly openedFor: string
  /**
   * Opened on a multi-selection (Clones v2, DF40): its rows (`openedFor` is the first); a change of
   * the multi-selection closes the draft.
   */
  readonly group?: readonly string[]
  /** The Source list: the selected item(s) first (fixed), then what sits on their surfaces. */
  readonly options: readonly {
    readonly id: string
    readonly label: string
    readonly fixed: boolean
    readonly host?: string
    readonly feature?: boolean
  }[]
  /** A feature source (one feature, no options). */
  readonly feature: boolean
  /** Source options the user unchecked. */
  readonly unchecked: ReadonlySet<string>
  readonly rows: readonly ClonesRowArg[]
  /** The last preview's path (the viewport's ghosts), or null before the first or after a refusal. */
  readonly preview: ClonePathData | null
  /**
   * DF240 CU3: the step (mm) a first added row takes in a draft without rows: the source's
   * footprint width plus a gap, so the first ghost sits beside the source.
   */
  readonly firstStep?: number
  /**
   * QoL Q4: a first grid's steps `[du, dv]` (mm) in a draft without rows: the source's inset
   * mirrored to the far edges of its stock face (core `insetSteps`).
   */
  readonly firstGrid?: readonly [number, number]
}

/** Which Clones editor's row is selected: a feature id, or `draft`. */
export interface ClonesRowFocus {
  readonly owner: string
  readonly row: number
}

/** A split line (index into `split.lines`) or level (into `split.levels`). */
export interface SplitFocus {
  readonly kind: 'line' | 'level'
  readonly index: number
}

/** Which feature field the feature inspector should focus (a dotted field path, `cbDiameter`). */
export interface FeatureFocus {
  readonly featureId: string
  readonly field: string
}

/** The last import's report and the shapes it created (ui.md#import-report: "Later access"). */
export type LastImport = SharedImport

/** Design mode's part-setup dialogs (D45): set once per project, opened from the toolbar. */
/** `newPart`: the Stock dialog creating another part (split parts S0). */
export type DesignDialog = 'stock' | 'shapes' | 'newPart' | 'newPartOnStock'

/** A reference's placement while Fit mode previews it (mm, degrees; DF5). */
export interface ReferencePreview {
  readonly referenceId: string
  readonly placement: Placement
}

export type UiStore = StoreApi<UiState>

export function createUiStore(initial: Partial<Pick<UiState, 'mode'>> = {}): UiStore {
  return createStore<UiState>()((set, get) => ({
    mode: initial.mode ?? 'design',
    setMode: (mode) => set({ mode }),
    settingsOpen: false,
    setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
    shortcutsOpen: false,
    setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
    dockRequest: null,
    requestDock: (action) =>
      set((s) => ({ dockRequest: { action, seq: (s.dockRequest?.seq ?? 0) + 1 } })),
    jogOverlayOpen: false,
    setJogOverlayOpen: (jogOverlayOpen) => set({ jogOverlayOpen }),
    hotkeyNotice: null,
    notifyHotkey: (action, text) =>
      set((s) => ({ hotkeyNotice: { action, text, seq: (s.hotkeyNotice?.seq ?? 0) + 1 } })),
    dismissHotkeyNotice: () => set({ hotkeyNotice: null }),
    actionRequest: null,
    requestAction: (action) =>
      set((s) => ({
        actionRequest: { action, seq: (s.actionRequest?.seq ?? 0) + 1, mode: s.mode },
      })),
    viewCovered: false,
    setViewCovered: (viewCovered) => set({ viewCovered }),
    connectAgentOpen: false,
    setConnectAgentOpen: (connectAgentOpen) => set({ connectAgentOpen }),
    aboutOpen: false,
    setAboutOpen: (aboutOpen) => set({ aboutOpen }),
    designDialog: null,
    setDesignDialog: (designDialog) => set({ designDialog }),
    designPart: null,
    setDesignPart: (designPart) =>
      set((s) =>
        s.designPart === designPart
          ? {}
          : {
              designPart,
              selection: { ...s.selection, design: null },
              designMulti: null,
              edgeSelection: null,
              referencePanel: false,
              referencePreview: null,
              shapeEditor: null,
            },
      ),
    stockOfferedFor: null,
    markStockOffered: (stockOfferedFor) => set({ stockOfferedFor }),
    selection: { design: null, plan: null, run: null },
    carried: null,
    carry: (mode, id) => {
      get().select(mode, id)
      set({ carried: id })
    },
    rowSelection: (mode, id) => {
      const { selection, carried } = get()
      return selection[mode] === id && carried !== id ? null : id
    },
    select: (mode, id) =>
      set((s) => ({
        carried: null,
        selection: { ...s.selection, [mode]: id },
        ...(mode === 'design' ? { designMulti: null } : {}),
        // EB4: selecting an item ends the Edges filter
        ...(mode === 'design' && id !== null ? { edgeSelection: null } : {}),
        ...(mode === 'design' && s.referencePanel && id !== s.selection.design
          ? { referencePanel: false, referencePreview: null }
          : {}),
      })),
    designMulti: null,
    selectDesignMany: (ids, anchor) =>
      set((s) => {
        const single = ids.length === 1 ? ids[0]! : null
        const designMulti = ids.length >= 2 ? { ids, anchor } : null
        const selection = { ...s.selection, design: single }
        const edges = ids.length === 0 ? {} : { edgeSelection: null }
        return s.referencePanel
          ? { designMulti, selection, referencePanel: false, referencePreview: null, ...edges }
          : { designMulti, selection, ...edges }
      }),
    edgeSelection: null,
    setEdgeFilter: (on) =>
      set((s) =>
        !on
          ? s.edgeSelection === null
            ? {}
            : { edgeSelection: null }
          : s.edgeSelection !== null
            ? {}
            : {
                edgeSelection: { keys: [] },
                selection: { ...s.selection, design: null },
                designMulti: null,
                pick: null,
                referencePanel: false,
                referencePreview: null,
              },
      ),
    selectEdges: (keys) =>
      set((s) => (s.edgeSelection === null ? {} : { edgeSelection: { keys: [...keys] } })),
    referencePanel: false,
    openReferencePanel: (id) =>
      set((s) => ({
        designMulti: null,
        referencePanel: true,
        selection: { ...s.selection, design: id },
        inspectorRequest: s.referencePanel ? s.inspectorRequest : s.inspectorRequest + 1,
      })),
    closeReferencePanel: () =>
      set((s) => ({
        referencePanel: false,
        referencePreview: null,
        selection: {
          ...s.selection,
          design: s.referencePanel ? null : s.selection.design,
        },
      })),
    seeThroughStock: true,
    setSeeThroughStock: (seeThroughStock) => set({ seeThroughStock }),
    referencePreview: null,
    setReferencePreview: (referencePreview) => set({ referencePreview }),
    inspectorRequest: 0,
    showInspector: () => set((s) => ({ inspectorRequest: s.inspectorRequest + 1 })),
    navigatorRequest: 0,
    showNavigator: () => set((s) => ({ navigatorRequest: s.navigatorRequest + 1 })),
    splitFocus: null,
    setSplitFocus: (splitFocus) =>
      set((s) =>
        s.splitFocus?.kind === splitFocus?.kind && s.splitFocus?.index === splitFocus?.index
          ? {}
          : { splitFocus },
      ),
    surfaceHighlight: null,
    setSurfaceHighlight: (surfaceHighlight) =>
      set((s) => (s.surfaceHighlight === surfaceHighlight ? {} : { surfaceHighlight })),
    fieldDrafts: {},
    setFieldDrafts: (key, drafts) =>
      set((s) => {
        if (drafts === null) {
          if (!(key in s.fieldDrafts)) return {}
          const { [key]: _dropped, ...rest } = s.fieldDrafts
          return { fieldDrafts: rest }
        }
        return { fieldDrafts: { ...s.fieldDrafts, [key]: drafts } }
      }),
    pick: null,
    setPick: (pick) => set({ pick }),
    hiddenReferences: new Set(),
    setReferenceVisible: (id, visible) =>
      set((s) => {
        if (s.hiddenReferences.has(id) === !visible) return {}
        const next = new Set(s.hiddenReferences)
        if (visible) next.delete(id)
        else next.add(id)
        return { hiddenReferences: next }
      }),
    referenceNotes: {},
    setReferenceNotes: (id, notes) =>
      set((s) => ({ referenceNotes: { ...s.referenceNotes, [id]: notes } })),
    resetReferenceView: () =>
      set({ hiddenReferences: new Set(), referenceNotes: {}, designPart: null, fieldDrafts: {} }),
    shapeEditor: null,
    selectShapeItem: (shapeId, item, segment = null) =>
      set({ shapeEditor: { shapeId, item, segment } }),
    segmentEntry: { rows: {}, last: 'coords', angle: 'absolute' },
    setSegmentEntry: (segmentEntry) => set({ segmentEntry }),
    showShapeItems: false,
    setShowShapeItems: (showShapeItems) => set({ showShapeItems }),
    showShapeDimensions: false,
    setShowShapeDimensions: (showShapeDimensions) => set({ showShapeDimensions }),
    shapePreview: null,
    setShapePreview: (shapePreview) => set({ shapePreview }),
    shapeIssues: null,
    setShapeIssues: (shapeIssues) => set({ shapeIssues }),
    removedToast: null,
    removedToastEdit: false,
    removedToastRefusal: false,
    setRemovedToast: (removedToast, opts) =>
      set({
        removedToast,
        removedToastEdit: opts?.edit === true,
        removedToastRefusal: opts?.refusal === true,
      }),
    rotationGuide: null,
    setRotationGuide: (rotationGuide) => set({ rotationGuide }),
    steps: {},
    rememberStep: (key, step) => set((s) => ({ steps: { ...s.steps, [key]: step } })),
    lastImport: null,
    setLastImport: (lastImport) => set({ lastImport }),
    editedShape: null,
    setEditedShape: (editedShape) => set({ editedShape }),
    importRequest: null,
    requestImport: (r) => set({ importRequest: r === null ? null : { ...r, at: ++importSeq } }),
    measuring: false,
    seenFromBelow: false,
    setSeenFromBelow: (seenFromBelow) => set({ seenFromBelow }),
    setMeasuring: (measuring) => set(measuring ? { measuring, coordinates: false } : { measuring }),
    coordinates: false,
    setCoordinates: (coordinates) =>
      set(coordinates ? { coordinates, measuring: false } : { coordinates }),
    snapOn: true,
    setSnapOn: (snapOn) => set({ snapOn }),
    sectionDepth: null,
    setSectionDepth: (sectionDepth) => set({ sectionDepth }),
    referenceOverlay: null,
    setReferenceOverlay: (referenceOverlay) => set({ referenceOverlay }),
    referenceCompare: null,
    setReferenceCompare: (referenceCompare) =>
      set((s) => ({
        referenceCompare,
        ...(referenceCompare === null ? { compareResult: IDLE_COMPARE, compareRegion: null } : {}),
        ...(referenceCompare?.referenceId !== s.referenceCompare?.referenceId
          ? { compareRegion: null }
          : {}),
      })),
    compareResult: IDLE_COMPARE,
    setCompareResult: (compareResult) =>
      set((s) =>
        compareResult.result === s.compareResult.result
          ? { compareResult }
          : { compareResult, compareRegion: null },
      ),
    compareRegion: null,
    setCompareRegion: (compareRegion) => set({ compareRegion }),
    viewportFocus: null,
    focusViewport: (box) =>
      set((s) => ({ viewportFocus: { box, seq: (s.viewportFocus?.seq ?? 0) + 1 } })),
    expandedFeatures: new Set(),
    setFeatureExpanded: (id, expanded) =>
      set((s) => {
        if (s.expandedFeatures.has(id) === expanded) return {}
        const next = new Set(s.expandedFeatures)
        if (expanded) next.add(id)
        else next.delete(id)
        return { expandedFeatures: next }
      }),
    designSide: null,
    setDesignSide: (designSide) =>
      set((s) =>
        s.designSide?.partId === designSide?.partId && s.designSide?.side === designSide?.side
          ? {}
          : { designSide },
      ),
    foldedSides: new Set(),
    setSideFolded: (key, folded) =>
      set((s) => {
        if (s.foldedSides.has(key) === folded) return {}
        const next = new Set(s.foldedSides)
        if (folded) next.add(key)
        else next.delete(key)
        return { foldedSides: next }
      }),
    featureFocus: null,
    setFeatureFocus: (featureFocus) => set({ featureFocus }),
    clonesDraft: null,
    setClonesDraft: (clonesDraft) => set({ clonesDraft }),
    clonesRow: null,
    setClonesRow: (clonesRow) => set({ clonesRow }),
    clonesTabs: new Map(),
    setClonesTab: (id, tab) =>
      set((s) =>
        s.clonesTabs.get(id) === tab ? {} : { clonesTabs: new Map(s.clonesTabs).set(id, tab) },
      ),
    announcement: null,
    announce: (announcement) => set({ announcement }),
  }))
}

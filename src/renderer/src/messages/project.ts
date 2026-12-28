// User-facing strings of the project file UI (New / Open / Save, recovery, locks) and the
// keyboard shortcut list (task 3.6). Doc: docs/conventions/ui.md#project-files, #keyboard-shortcuts
import type { UnitSystem } from '../../../core/project/document'
import { APP_NAME } from '../../../shared/identity'
import type { HelpTip } from '../ui/info/help-tip'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "Just now", "5 min ago", "3 h ago", "Yesterday", "4 days ago", else the date ("12 Nov 2026"). */
export function relativeTime(at: number, now: number): string {
  const d = Math.max(0, now - at)
  if (d < MINUTE) return 'Just now'
  if (d < HOUR) return `${Math.floor(d / MINUTE)} min ago`
  if (d < DAY) return `${Math.floor(d / HOUR)} h ago`
  if (d < 2 * DAY) return 'Yesterday'
  if (d < 7 * DAY) return `${Math.floor(d / DAY)} days ago`
  return new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

export const projectMessages = {
  start: {
    title: 'No project open',
    /** DF229 HL7: the start panel's (i)s (help tips, More › to their articles). */
    tips: {
      start: {
        what: 'A project holds the parts, their stock and the plans that cut them, in one file.',
        why: 'New starts empty, Open reads a file, Import model starts from a model.',
        more: { article: 'projects' },
      },
      recent: {
        what: 'Projects opened or saved lately, newest first; a click opens one.',
        why: 'A file that was moved or deleted shows File not found.',
        more: { article: 'projects', anchor: 'recent-projects' },
      },
      recover: {
        what: `Changes a project had when ${APP_NAME} last closed without saving them.`,
        why: 'Restore opens it with them, Discard drops them. After a crash both wait up to 30 s.',
        more: { article: 'projects', anchor: 'unsaved-changes' },
      },
      machine: {
        what: 'Connect, home and jog the machine without a project.',
        why: 'Run mode needs a plan only to cut one.',
        more: { article: 'run-mode' },
      },
      library: {
        what: 'Your machines and tools, shared by all projects.',
        why: 'A plan needs a machine and takes its tools from here.',
        more: { article: 'library-machine' },
      },
    } satisfies Record<string, HelpTip>,
    new: 'New project',
    open: 'Open project',
    /** UX audit 3 H1: the reference-first start (docs/modes/import.md#ui). */
    importModel: 'Import model…',
    /** DF114: above the unsaved changes. */
    recentTitle: 'Recent projects',
    recentOpen: (name: string, folder: string) => `Open ${name} from ${folder}`,
    recentMissing: 'File not found',
    recentRemove: 'Remove from list',
    recentRemoveLabel: (name: string) => `Remove ${name} from the recent projects`,
    /** When a recent project was last opened or saved, relative to `now` (epoch ms). */
    recentWhen: (at: number, now: number) => relativeTime(at, now),
    recentWhenTitle: (at: number) => `Last opened or saved ${new Date(at).toLocaleString('en-GB')}`,
    recoverTitle: 'Unsaved changes from an earlier session',
    untitled: 'Untitled project',
    /** QL9: what tells one unsaved project from another. */
    recoverParts: (n: number) => (n === 1 ? '1 part' : `${n} parts`),
    neverSaved: 'Never saved',
    recoverWhenTitle: (at: number) => `Last changed ${new Date(at).toLocaleString('en-GB')}`,
    /** QL1: the lock of the DFYOM that crashed still holds. */
    recoverReadyIn: (s: number) => `Ready in ${s} s`,
    restore: 'Restore',
    discard: 'Discard',
    /** DF80: Run mode needs no project. */
    machineTitle: 'Machine',
    machineAction: 'Go to Run',
    /** DF1596: the way to the Library window from the first screen. */
    libraryTitle: 'Library',
    machines: 'Machines',
    tools: 'Tools',
  },
  newDialog: {
    title: 'New project',
    description: 'A new, untitled project. Save it to choose where its file goes.',
    /** DF308: the (i) the description sits behind. */
    info: 'About new projects',
    name: 'Project name',
    defaultName: 'Untitled',
    units: 'Unit system',
    unitNames: { mm: 'Millimetres', inch: 'Inches' } satisfies Record<UnitSystem, string>,
    create: 'Create project',
    cancel: 'Cancel',
  },
  save: 'Save',
  saveAs: 'Save as',
  saved: (file: string) => `Saved to ${file}`,
  recovery: {
    title: 'Restore unsaved changes?',
    description: (file: string | null) =>
      file === null
        ? 'An untitled project has changes from an earlier session that were never saved.'
        : `“${file}” has changes from an earlier session that were not saved to the file.`,
    restore: 'Restore changes',
    discard: 'Discard changes',
    discardTitle: (name: string | null) =>
      name === null ? 'Discard the unsaved changes?' : `Discard the unsaved changes of “${name}”?`,
    discardDescription: (saved: boolean) =>
      saved
        ? 'The changes from the earlier session are deleted for good; the project file stays as it was saved.'
        : 'The project was never saved to a file: all of it is deleted for good.',
  },
  /** QL1: opened within 30 s of the crash of the DFYOM that had it open. */
  crashed: {
    title: 'The project is not free yet',
    description: (file: string) =>
      `${APP_NAME} closed without closing “${file}”. It opens by itself in a moment.`,
  },
  /** EX4: Save found another version of the file on disk than the one opened or last saved. */
  changed: {
    title: (file: string) => `“${file}” changed on disk`,
    description: (at: number | undefined, keepable: boolean) =>
      `Another program or another DFYOM saved it${at === undefined ? '' : ` on ${new Date(at).toLocaleString('en-GB')}`}, after you opened or last saved it here. ${
        keepable
          ? `Replace overwrites it and keeps a copy of that version in ${APP_NAME}’s save history. Save as leaves it as it is.`
          : 'It is not a valid project now, so Replace overwrites it without keeping a copy. Save as leaves it as it is.'
      }`,
    replace: 'Replace',
    saveAs: 'Save as…',
    cancel: 'Cancel',
  },
  locked: {
    title: 'The project is open elsewhere',
    description:
      'Another DFYOM window or instance has this project open. Close it there, or try again. A lock left by a DFYOM on another computer that stopped can be taken over 2 minutes after its last sign of life.',
    retry: 'Try again',
    retryLater: 'Retry in 2 min',
    waiting: (s: number) => `Retrying in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`,
    cancel: 'Cancel',
  },
  incompatible: {
    title: 'This project can’t be opened',
    description: (file: string) =>
      `“${file}” was saved by an earlier pre-alpha version of DFYOM, and its data no longer loads. Pre-alpha versions don’t upgrade projects: discard its content and start fresh with an empty project of the same name, or keep the file as it is.`,
    reset: 'Discard and start fresh',
    cancel: 'Cancel',
    confirmTitle: (file: string) => `Discard the content of “${file}”?`,
    confirmDescription:
      'The file is replaced by an empty project with the same name and units. Its parts and plans are deleted for good.',
  },
  // PW4 scoped plan reset: only the plans that no longer load
  incompatiblePlans: {
    title: (file: string) => `Reset plans of “${file}”?`,
    description: (plans: readonly string[]) =>
      `${plans.map((p) => `“${p}”`).join(', ')} ${plans.length === 1 ? 'was' : 'were'} saved by an earlier pre-alpha version. Resetting rebuilds ${plans.length === 1 ? 'it' : 'them'} with default passes; the design and the other plans stay.`,
    reset: 'Reset plans',
  },
  // PW8: Design's former roughing dropped on open (roughing is a Plan pass now)
  roughingDropped: {
    title: 'Roughing moved to Plan',
    description: (parts: readonly string[]) =>
      `${parts.map((p) => `“${p}”`).join(', ')} had roughing set in Design. Roughing is now a pass in Plan, so it was removed from the design: add it again in Plan with Add pass › Roughing. The project is modified; nothing changes on disk until you save.`,
    plans: (plans: readonly string[]) =>
      `${plans.map((p) => `“${p}”`).join(', ')} keep${plans.length === 1 ? 's' : ''} ${plans.length === 1 ? 'its' : 'their'} roughing as a Roughing pass with the same tool: the cut is unchanged.`,
    close: 'OK',
  },
  failed: {
    open: 'The project could not be opened',
    save: 'The project could not be saved',
    create: 'The project could not be created',
    /** UX audit 3 M10: the file named. */
    openFile: (name: string) => `${name} could not be opened`,
    /** EX2: with the version the file names. */
    newer: (version: string) =>
      `It was saved by DFYOM ${version}, which is newer than this one. Open it there; nothing in it was changed.`,
    close: 'Back to the project',
    /** With no project open there is none to go back to. */
    closeNone: 'Close',
  },
  /** UX audit 3 M10: Open project on a model or drawing (docs/conventions/ui.md#project-files). */
  notProject: {
    title: (name: string) => `${name} is not a project`,
    info: 'About importing',
    about:
      'A model or drawing is imported into a project: as a reference model, or as shapes. Without a project open, a new one is started from the file.',
    import: { model: 'Import as reference…', drawing: 'Import drawing…' },
    close: 'Close',
  },
  shortcuts: {
    title: 'Keyboard shortcuts',
    description: 'Shortcuts act while focus is not in a text field, except where noted.',
    close: 'Close',
    groups: {
      file: 'Project',
      edit: 'Edit',
      modes: 'Modes and panels',
      viewport: 'Viewport (while it has focus)',
      fields: 'Fields',
      design: 'Design navigator',
      /** v0.7 PW5: the operation workbench (a plan operation selected). */
      plan: 'Plan: selected operation',
      library: 'Library window',
      runJog: 'Run: jog (connected, no run going)',
      /** Hardening DF677: the app hotkeys (Settings › Hotkeys). */
      machine: 'Machine',
    },
    what: {
      /** DF88 (docs/conventions/ui.md#jog-hotkeys). */
      jog: (dir: string) => `Jog ${dir} (tap: one step, hold: until released)`,
      stopJog: 'Stop jogging',
      /** DF128 GT2 (docs/modes/run-goto.md#keyboard). */
      goTo: 'Go to coordinates…',
      jogOff: 'Jog keys are off (Settings → Jog keys)',
      /** Hardening DF677 (docs/conventions/ui.md#app-hotkeys-df677). */
      jogOverlay: 'Jog: the open dialog’s jog pad, else the jog overlay (every mode; again: close)',
      startRun: 'Start run? (Run, nothing to apply; the dialog then starts)',
      pause: 'Pause: feed hold (while a program streams)',
      stopMachine: 'Stop (every mode, also in a text field)',
      goToZero: 'Go to work zero: X and Y, the safe height first (Run)',
      probeZ: 'Open Probe Z? (Run; in a dialog: to its Probe Z)',
      home: 'Home (Run; with its confirmation)',
      /** DF1477: keys for a small keyboard at the machine; none moves it. */
      workPosition: 'Set work position… (Run)',
      xyZero: 'Set X/Y zero… (Run)',
      checkAlign: 'Check alignment… (Run)',
      /** DF1518 */
      probeStart: 'Probe: in “Probe Z?” and the change dialogs, after a touch (Run)',
      jogStep: 'Jog step 1 to 7 of the row (Run)',
      jogStepTool: 'Jog step 1/2 D, then 1 D (Run)',
      jogStepCustom: 'Custom jog step; hold to edit it (Run)',
      jogFeed: 'Jog feed down, up (Run)',
      zeroAxis: 'Set the work zero of X, Y, Z here (Run)',
      goZeroAxis: 'Go to the work zero of X, Y, Z (Run)',
      feedDown: 'Feed override −10 % (Run)',
      newProject: 'New project',
      openProject: 'Open project',
      save: 'Save',
      saveAs: 'Save as',
      /** v0.6 IM9: File › Import… (docs/modes/import.md#ui). */
      importFile: 'Import a drawing or model (SVG, DXF, STL, STEP)',
      apply: 'Apply changes (also in a text field)',
      settings: 'Settings',
      undo: 'Undo (in a text field: the text)',
      redo: 'Redo (Run: Ctrl+Y only)',
      redoNotRun: 'Redo (not in Run)',
      add: 'Add menu of the shown mode',
      duplicate: 'Duplicate the selected design item',
      generate: 'Generate toolpaths',
      exportGcode: 'Export gCode',
      escape: 'Clear the selection, cancel pick mode',
      modes: 'Design, Plan, Run',
      regions: 'Next region (Shift+F6: previous)',
      /** DF990 (docs/conventions/ui.md#moving-a-dialog-df990). */
      moveDialog: 'Move the focused dialog or panel (or drag its title)',
      /** DF228 RL1: the dock under the 3D view (Run; Plan with an operation selected, PW5). */
      dock: 'Collapse or expand the dock (Run, Plan)',
      /** v0.7 PW5 (docs/plans/proposal-plan-workbench.md#keyboard). */
      canvasView: '3D view, or back to the drawing',
      stepPass: 'Previous or next pass',
      /** SV2 (docs/plans/proposal-plan-simulation.md#scope-and-tool-change-marks). */
      simMark: 'Simulation time: next or previous pass start or tool change',
      list: 'This list',
      views: 'Top, Front, Right, Isometric view',
      oppositeViews: 'Bottom, Back, Left view',
      fit: 'Fit',
      orbit: 'Orbit (Shift: pan)',
      zoom: 'Zoom',
      canvasZoom: 'Zoom the view under the pointer (the interface zoom: View menu)',
      canvasFit: 'Fit the view under the pointer',
      openShapeEditor: 'Open the Shape Editor window (Window → Shape Editor)',
      move: 'Move the operation up or down',
      rowMenu: 'Open the focused row’s menu (Chamfer, Make Clones, Remove)',
      measure: 'Measure (dimension): point to point; Shift locks to an axis, Esc clears, then ends',
      coordinates: 'Coordinates: X Y Z of a point; a click pins it, Delete removes it, Esc ends',
      edgeFilter: 'Select edges (Design): Shift-click adds, Esc clears, then ends',
      moveOperation: 'Drag the selected pocket: move; its handles: resize',
      noSnap: 'Drag a handle or tab without snapping',
      angleStep: 'Drag a handle in 15° steps (no snapping)',
      commit: 'Commit the value (one undo step) and apply',
      commitOnly: 'Commit the value only (also a click away)',
      revert: 'Revert to the stored value',
      /** DF656 (QoL 2026-12-12 Q3): a dialog's primary button, after the field commits. */
      confirmDialog: 'Confirm the dialog (its primary button)',
      /** DF674: plain Enter, with the focus outside a field or button. */
      confirmDialogEnter: 'Confirm the dialog, focus not in a field or on a button',
      step: 'Step the value (Shift ×10, Alt ×0.1)',
      pick: 'Pick a surface in the viewport (again: cancel)',
      adjust: "Move into the field's adjust panel (Esc: back to the field)",
      references: 'References',
      openLibrary: 'Open the Library window (Window → Library)',
      librarySave: 'Save the item being edited',
      libraryList: 'Select an item in the list (Enter: edit it)',
    },
  },
} as const

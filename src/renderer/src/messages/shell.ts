// User-facing strings of the app shell (English only in v0.1; one module per feature, whole
// sentences as functions with typed params). Doc: docs/conventions/ui.md#internationalization
import type { AppMode } from '../../../core/modes'
import type { UnitSystem } from '../../../core/project/document'
import { APP_NAME } from '../../../shared/identity'
import type { HotkeyId, JogDir } from '../../../shared/hotkeys'
import type { DamageNotice } from '../../../shared/preload-api'
import type { AppSettings, DroppedSetting, ThemeSetting } from '../../../shared/settings'
import type { HelpTip } from '../ui/info/help-tip'

type More = NonNullable<HelpTip['more']>
/** What each setting is called when it could not be read (EX5). */
const SETTING_NAMES: Record<keyof AppSettings, string> = {
  theme: 'theme',
  reduceMotion: 'reduce motion',
  showWhy: 'show why',
  allowLocalAgents: 'local agents',
  panelSizes: 'panel sizes',
  defaultAnchor: 'default anchor',
  libraryUnits: 'library units',
  libraryGroups: 'library grouping',
  snapGrid: 'snap grid',
  autoApplyDelay: 'auto-apply',
  sidePanels: 'side panels',
  lastMachine: 'last machine',
  lastStock: 'last stock',
  jogKeys: 'jog keys',
  hotkeys: 'hotkeys',
  customJogKeys: 'custom jog keys',
  skipHomeConfirm: 'homing confirmation',
  autoReconnect: 'reconnect automatically',
  advancedUser: 'advanced user',
  experimental: 'experimental',
  storedWorkZeroUnhomed: 'work zero before homing',
  holdSpindleStop: 'spindle stop on feed hold',
  probeToneMuted: 'probe tone',
  limitBackOff: 'back-off distance',
  jogFeed: 'jog feeds',
  cuttingJogFeed: 'cutting jog feeds',
  jogStep: 'jog steps',
  inspectorGroups: 'open groups',
  showPlanes: 'planes shown',
  turnToSide: 'turn to the selected side',
  inspectorTabs: 'open tabs',
  infoChoices: 'help views',
  homingRepeatability: 'homing repeatability tests',
  calibration: 'calibration cuts',
  surfaceMaps: 'surface maps',
  surfaceMapMaxRange: 'surface map limit',
  bedMaps: 'bed maps',
  bedMapMaxAge: 'bed map age',
  quickSlots: 'quick slots',
  quickSlotFrame: 'the coordinates of the quick slots',
  dockLayouts: 'dock layout',
  simQuality: 'simulation quality',
  simPractice: 'practice errors',
}
const droppedSetting = (d: DroppedSetting): string =>
  d.entries === undefined
    ? SETTING_NAMES[d.field]
    : `${SETTING_NAMES[d.field]} (${d.entries} ${d.entries === 1 ? 'entry' : 'entries'})`

const settingsAt = (anchor?: string): More =>
  anchor === undefined ? { article: 'app-settings' } : { article: 'app-settings', anchor }

export const shellMessages = {
  appName: APP_NAME,
  /** Native title bar: the document name and its edit state only (decision 17). */
  windowTitle: (name: string, dirty: boolean) => (dirty ? `${name} — Edited` : name),

  /** DF1192: the right-click menu of a text field. */
  fieldMenu: {
    label: 'Edit text',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    selectAll: 'Select all',
  },

  regions: {
    toolbar: 'Main toolbar',
    navigator: 'Navigator',
    viewport: 'Viewport',
    inspector: 'Inspector',
    statusBar: 'Status bar',
  },
  /**
   * Hardening DF228 RL1: the dock under the 3D view (docs/modes/run-layout.md#39-accessibility).
   */
  dock: {
    region: 'Dock',
    tabs: 'Dock tabs',
    resize: 'Resize the dock',
    /** The collapse/expand button (`aria-expanded`). */
    toggle: 'Dock',
    maximise: 'Maximise dock',
    /** RL6: a pane's tab list among several. */
    tabsPane: (i: number, n: number) => `Dock tabs, pane ${i} of ${n}`,
    /** RL6: the split button and its menu. */
    split: 'Show beside',
    noRoom: 'No room: widen the window or narrow the side panels',
    maxPanes: 'At most 4 panes',
    allShown: 'Every tab is shown',
    /** RL6: a tab's context menu (the keyboard path of a drag). */
    tabMenu: (tab: string) => `${tab} tab`,
    moveNew: 'Move to new pane on the right',
    /** RL7: the keyboard path of a drag to a pane's left edge. */
    moveNewLeft: 'Move to new pane on the left',
    moveLeft: 'Move to the pane on the left',
    moveRight: 'Move to the pane on the right',
    mergeLeft: 'Merge pane into the left one',
    /** RL6: a pane strip's own context menu. */
    paneMenu: 'Pane',
    closePane: 'Close pane (merge into the left one)',
    resizePanes: 'Resize panes',
    /** RL6: what a pane made or closed by the user announces (politely). */
    beside: (tab: string, other: string) => `${tab} beside ${other}`,
    joined: (tab: string, other: string) => `${tab} with ${other}`,
    panes: (n: number) => (n === 1 ? '1 pane' : `${n} panes`),
    /** RL7: a refused drop zone's label while a tab is dragged over it (a label, not a sentence). */
    noRoomShort: 'No room',
    /** RL7: a refused drop, announced politely with its full reason. */
    announceNotMoved: (reason: string) => `Not moved: ${reason}`,
  },
  resize: {
    navigator: 'Resize navigator',
    inspector: 'Resize inspector',
  },
  toggles: {
    navigator: 'Navigator',
    inspector: 'Inspector',
  },
  settings: 'Settings',
  library: 'Library',
  /** The toolbar's File group (dogfood DF14): the File menu's New / Open / Save. */
  file: {
    toolbar: 'File',
    newProject: 'New project…',
    open: 'Open project…',
    save: 'Save',
    /** Save while the project has unsaved changes (the icon shows a dot). */
    saveDirty: 'Save (unsaved changes)',
  },
  /** The main toolbar's group of viewport tools (Measure, DF19). */
  viewTools: 'Tools',
  /** DF361: the start column's overflow button and menu (the buttons a narrow window cuts off). */
  moreTools: 'More tools',
  /**
   * DF229 HL7: a toolbar button's one short line under its name in the tooltip (proposal § 2.1;
   * ≤ 60 characters, no full stop, checked by help-shell.test).
   */
  controlTips: {
    newProject: 'A new window when this one has a project',
    open: 'A .dfyom file · a new window when this one has a project',
    save: 'Pending changes apply first',
    measure: 'Distance between two points in the 3D view',
    navigator: 'The mode’s list on the left',
    inspector: 'Edits the selection, on the right',
    library: 'Machines, tools, stock and workholding · own window',
    settings: 'Your preferences for every window',
    moreTools: 'The toolbar buttons this window is too narrow for',
  },

  modes: { design: 'Design', plan: 'Plan', run: 'Run' } satisfies Record<AppMode, string>,

  /** Undo/redo step names: the step's title, and whose step it is when not a user's. */
  historyStep: (title: string, sourceKind: string) => {
    const by: Record<string, string> = {
      agent: 'by agent',
      cli: 'by command line',
      automation: 'by automation',
      system: 'by DFYOM',
    }
    const who = by[sourceKind]
    return who === undefined ? title : `${title} – ${who}`
  },

  /** DF356: an undo/redo that changed another mode than the one shown: "Undid Add pocket · Design". */
  historyElsewhere: (which: 'undo' | 'redo', title: string, mode: AppMode): string =>
    `${which === 'undo' ? 'Undid' : 'Redid'} ${title} · ${shellMessages.modes[mode]}`,
  /** The toast's action: switch to that mode. */
  historyShow: 'Show',
  historyShowAlt: (mode: AppMode): string => `Show in ${shellMessages.modes[mode]}`,

  status: {
    noProject: 'No project',
    saved: 'Saved',
    unsaved: 'Unsaved changes',
    untitled: 'Not saved yet',
    units: { mm: 'mm', inch: 'inch' } satisfies Record<UnitSystem, string>,
    unitsLabel: (u: UnitSystem) => `Unit system: ${u === 'mm' ? 'millimetres' : 'inches'}`,
    /** DF229 HL7: the (i) beside the save state and the unit system. */
    saveAbout: 'About saving',
    saveTip: {
      what: 'Whether the project file has your latest changes; Save writes them.',
      why: 'Unsaved changes are kept aside and offered again after a crash.',
      more: { article: 'projects', anchor: 'saving' },
    } satisfies HelpTip,
    unitsAbout: 'About the unit system',
    unitsTip: {
      what: 'How this project shows lengths and feeds; a field also takes another unit typed.',
      why: 'Chosen in New project.',
      more: { article: 'unit-system' },
    } satisfies HelpTip,
  },

  agents: {
    connected: (n: number) => (n === 1 ? 'Agent connected' : `${n} agents connected`),
    popoverTitle: 'Connected agents',
    unknownClient: 'Unknown client',
    boundTo: (key: string) => `Project ${key}`,
    noProject: 'No project',
    script: (calls: number) => `Running a script · ${calls} ${calls === 1 ? 'call' : 'calls'}`,
    stopScript: 'Stop',
    stopScriptLabel: (client: string) => `Stop the script of ${client}`,
    openSettings: 'Agent settings',
    /** Hardening DF228 RL10: the popover's (i) beside Agent settings (it was a line of text). */
    explainAbout: 'About agents',
    explainHint:
      'Agents act through the same commands as you; their changes appear in place and can be undone.',
  },

  connectAgent: {
    title: 'Connect an agent',
    description: `Run one of these lines in a terminal to give Claude Code the ${APP_NAME} tools. Other MCP clients take the same command.`,
    connectTitle: 'Work in this app',
    connectHint: `Recommended. The agent works on the projects open here, while you watch; ${APP_NAME} must be running.`,
    localAgentsOff: '“Allow local agents to connect” is off, so this line cannot connect yet.',
    openSettings: 'Open settings',
    headlessTitle: 'Without the app',
    headlessHint:
      'The agent opens projects on its own. A project open here stays locked to the app.',
    cliTitle: 'Command line',
    cliHint: 'The launcher itself, for the command line: add “tools” to list the commands.',
    development: 'Development build: the lines run the built CLI from this checkout with node.',
    copy: 'Copy',
    copyLabel: (what: string) => `Copy: ${what}`,
    copied: 'Copied',
    copiedAnnounce: (what: string) => `${what} copied to the clipboard.`,
    copyFailed: 'Could not copy. Select the line and copy it.',
    loading: 'Reading the installation…',
    close: 'Close',
  },

  /** DF960: Help → About DFYOM (docs/conventions/ui.md#about-dfyom-df960). */
  about: {
    title: `About ${APP_NAME}`,
    version: 'Version',
    licence: 'Licence',
    /** package.json's `license` (ADR 0014). */
    licenceId: 'GPL-3.0-or-later',
    openLicences: 'Open-source licences',
    close: 'Close',
  },

  /** Hardening DF677: app hotkeys (docs/conventions/ui.md#app-hotkeys-df677). */
  hotkeys: {
    actions: {
      jog: 'Jog',
      dock: 'Dock',
      start: 'Start run',
      stop: 'Stop',
      goToZero: 'Go to work zero',
      probeZ: 'Probe Z',
      home: 'Home',
      workPosition: 'Set work position',
      xyZero: 'Set X/Y zero',
      checkAlign: 'Check alignment',
      feedDown: 'Feed −10 %',
      probeStart: 'Probe',
      jogStep1: '1st jog step',
      jogStep2: '2nd jog step',
      jogStep3: '3rd jog step',
      jogStep4: '4th jog step',
      jogStep5: '5th jog step',
      jogStep6: '6th jog step',
      jogStep7: '7th jog step',
      jogStepTool: 'Jog step 1/2 D, 1 D',
      jogStepCustom: 'Custom jog step',
      jogFeedDown: 'Jog feed down',
      jogFeedUp: 'Jog feed up',
      zeroX: 'Set X zero',
      zeroY: 'Set Y zero',
      zeroZ: 'Set Z zero',
      goZeroX: 'Go to work X zero',
      goZeroY: 'Go to work Y zero',
      goZeroZ: 'Go to work Z zero',
    } satisfies Record<HotkeyId, string>,
    jogDirs: {
      'x-': 'Jog X−',
      'x+': 'Jog X+',
      'y-': 'Jog Y−',
      'y+': 'Jog Y+',
      'z-': 'Jog Z−',
      'z+': 'Jog Z+',
    } satisfies Record<JogDir, string>,
    /** The notice of a key whose button is nowhere in the window. */
    notShown: 'Not shown',
    /** The notice of a key whose button is disabled without a stated reason. */
    unavailable: 'Not available now',
    /** DF1518: the shown jog pad has no step for this key. */
    noStep: 'No such step',
    /** DF1518: a dialog opened by itself this moment; the key was not for it. */
    justOpened: 'The dialog just opened: press again',
    record: 'Record',
    recordName: (action: string) => `Record a key for ${action}`,
    recording: 'Press a key',
    reset: 'Reset',
    resetName: (action: string) => `Reset ${action} to its default key`,
    resetAll: 'Reset all',
    swap: 'Swap',
    cancel: 'Cancel',
    /** Short refusals and conflicts beside the recorded key. */
    problems: {
      modifier: 'Needs Ctrl/Cmd or Alt',
      jogModifier: 'One key, no modifier',
      moves: 'Moves an axis: needs Ctrl/Cmd',
      reserved: (what: string) => `Taken: ${what}`,
      inUse: (other: string) => `In use: ${other}`,
    },
    /** The names of reserved keys (src/shared/hotkeys.ts RESERVED_CHORDS, RESERVED_JOG_CODES). */
    reserved: {
      selectAll: 'Select all',
      copy: 'Copy',
      paste: 'Paste',
      cut: 'Cut',
      undo: 'Undo',
      redo: 'Redo',
      quit: 'Quit',
      closeWindow: 'Close window',
      hide: 'Hide',
      minimise: 'Minimise',
      reload: 'Reload',
      find: 'Find',
      newProject: 'New project',
      openProject: 'Open project',
      save: 'Save',
      saveAs: 'Save as',
      importFile: 'Import',
      settings: 'Settings',
      modes: 'Modes',
      canvasFit: 'Fit',
      canvasZoom: 'Zoom',
      duplicate: 'Duplicate',
      add: 'Add',
      generate: 'Generate toolpaths',
      exportGcode: 'Export gCode',
      openLibrary: 'Library',
      openShapeEditor: 'Shape Editor',
      apply: 'Apply',
      back: 'Back',
      forward: 'Forward',
      move: 'Move up or down',
      system: 'System',
      escape: 'Stop jog',
      commit: 'Confirm',
      help: 'Help',
      regions: 'Next region',
      goTo: 'Go to',
      coordinates: 'Coordinates',
      rowMenu: 'Row menu',
    } as Readonly<Record<string, string>>,
  },

  /** EX5, EX12: files of the app data that could not be read (DamageDialog). */
  damage: {
    title: 'Some saved data could not be read',
    what: {
      settings: 'Settings',
      run: 'The last run',
      softLimits: 'Soft limits of the machine',
      headSettings: 'Spindle settings of the machine',
    } satisfies Record<DamageNotice['kind'], string>,
    effect: (n: DamageNotice): string => {
      if (n.kind === 'settings')
        return n.dropped === 'all'
          ? 'All are back to their defaults, the measurements of your machines included.'
          : `Lost: ${n.dropped.map((d) => droppedSetting(d)).join(', ')}. The rest is unchanged.`
      const effect =
        n.kind === 'run'
          ? 'It cannot be continued from where it stopped.'
          : n.kind === 'softLimits'
            ? 'A work area calibration may have left $20 and $21 off. Check them before you run.'
            : 'A laser run may have left $30, $31 and $32 changed. Check them before you run.'
      return n.newer === true ? `Written by a newer DFYOM. ${effect}` : effect
    },
    kept: (name: string) => `Kept as ${name}`,
    notKept: 'A copy could not be kept',
    show: 'Show in folder',
    close: 'OK',
  },
  settingsDialog: {
    title: 'Settings',
    description: 'Settings apply to every window and are kept for the next start.',
    /** DF962: the app and its version, in the footer. */
    appVersion: (version: string) => `${APP_NAME} ${version}`,
    /** DF1528: the dialog's tabs; Project only while one is open (DF248). */
    tabsLabel: 'Settings',
    tabs: {
      general: 'General',
      design: 'Design',
      run: 'Run',
      hotkeys: 'Hotkeys',
      project: 'Project',
    },
    groups: {
      appearance: 'Appearance',
      agents: 'Agents',
      functions: 'Functions',
      editing: 'Editing',
      snapping: 'Snapping',
      safety: 'Safety',
      jobs: 'During a run',
      maps: 'Height maps',
      /** Hardening DF677 (docs/conventions/ui.md#app-hotkeys-df677). */
      hotkeys: 'Hotkeys',
      /** Hardening DF248: the open project's own settings, saved with it. */
      project: 'This project',
    },
    /** DF248 (docs/modes/cut-state.md#mark-as-cut-after-a-run-df248). */
    markCutAfterRun: 'Mark as cut after a run',
    theme: 'Theme',
    themes: { light: 'Light', dark: 'Dark', system: 'System' } satisfies Record<
      ThemeSetting,
      string
    >,
    reduceMotion: 'Reduce motion',
    /** v0.7 PW16 (PQ8). */
    showWhy: 'Show why',
    allowAgents: 'Allow local agents to connect',
    defaultAnchor: 'Default anchor',
    snapGrid: 'Snap grid',
    snapGridMm: 'Snap grid in mm projects',
    snapGridInch: 'Snap grid in inch projects',
    snapGridPositive: 'Must be greater than 0.',
    autoApply: 'Auto-apply after',
    autoApplyOff: 'Off',
    /** DF1200 (docs/conventions/ui.md#the-selected-side-up-df1200). */
    turnToSide: 'Turn to the selected side',
    autoApplySeconds: (s: number) => `${s} s`,
    /** DF88 (docs/conventions/ui.md#jog-hotkeys). */
    jogKeys: 'Jog keys',
    jogKeyStyles: {
      game: 'Videogame (WASD, Space up, Q down)',
      gsender: 'gSender (arrows, Page Up/Down, without Shift)',
      arrows: "Arrow keys (/ and ' for Z)",
      custom: 'Custom',
      off: 'Off',
    },
    homeConfirm: 'Homing confirmation',
    homeConfirmReset: 'Ask again for every machine',
    /** DF129 RC4 (docs/modes/run-recovery.md#auto-reconnect). */
    autoReconnect: 'Reconnect automatically after a lost connection',
    /** Hardening DF143 (docs/modes/run.md#advanced-user-df143). */
    advancedUser: 'Advanced user',
    /** DF1532 (docs/conventions/ui.md#experimental). */
    experimental: 'Experimental',
    /** Hardening DF177 (docs/modes/run.md#work-zero-across-sessions-df167). */
    storedWorkZeroUnhomed: 'Use the controller’s work zero before homing',
    /** Hardening DF243 (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243). */
    holdSpindleStop: 'Stop spindle on feed hold',
    limitBackOff: 'Back-off distance',
    surfaceMapMaxRange: 'Surface map limit',
    bedMapMaxAge: 'Bed map age',
    bedMapAgeDays: (d: number) => `${d} days`,
    done: 'Done',
    /**
     * DF229 HL7: each setting's help tip behind its (i) (first what it is, then what it changes, DF1528),
     * More › to its heading of the App settings article. A state the tip reports (the agents'
     * port, the machines not asked) is part of its text.
     */
    tips: {
      theme: {
        what: 'The colours of every window: light, dark, or as the operating system has them.',
        why: 'Changes the look only; projects and drawings stay the same.',
        more: settingsAt('appearance'),
      },
      reduceMotion: {
        what: 'The app without its animations.',
        why: 'Panels, tips and the 3D view change at once instead of sliding or fading. Also on whenever the operating system asks for it.',
        more: settingsAt('appearance'),
      },
      showWhy: {
        what: 'Explanations that open by themselves in Plan, for learning.',
        why: 'On: the feeds’ Why and the drawing’s explain overlay start open. Off: they wait behind buttons.',
        more: settingsAt('show-why'),
      },
      autoApply: {
        what: 'The pause after your last edit before pending edits [[apply]] by themselves.',
        why: 'The button counts it down. Off: Enter in a field, the shortcut or the button apply.',
        typical: '10 s (default) · Off',
        more: settingsAt('auto-apply-after'),
      },
      turnToSide: {
        what: 'Design’s view follows the side of the selected operation.',
        why: 'On: that side is turned up, as Plan shows its setups. Off: the part keeps its top up.',
        typical: 'On (default)',
        more: settingsAt('turn-to-the-selected-side'),
      },
      defaultAnchor: {
        what: 'The point of a new pocket or profile its position gives, seen from above.',
        why: 'New ones start with it; existing ones keep theirs, and agents choose their own.',
        more: settingsAt('default-anchor'),
      },
      snapGrid: {
        what: 'The distance between the grid points that handles and tab markers [[snap]] to.',
        why: 'A smaller step places finer; a nearer point of the part still wins.',
        typical: '1 mm in mm projects · 1/16 in in inch projects',
        more: settingsAt('snap-grid'),
      },
      jogKeys: {
        what: 'The set of keys that [[jog]] the machine in Run and in the jog panel.',
        why: 'A short press jogs one step, holding jogs until released; Escape stops. Custom: one key each.',
        more: settingsAt('jog-keys'),
      },
      /** DF677: Settings › Hotkeys. */
      hotkeys: {
        what: 'Keys for Jog, Start run, Stop, Go to work zero, Probe Z and Home.',
        why: 'A key does what its button does, with its checks. Machine keys need Ctrl/Cmd or Alt, no Shift.',
        more: settingsAt('hotkeys'),
      },
      autoReconnect: {
        what: 'A new connection by itself when one is lost during a run.',
        why: 'DFYOM tries the same machine for up to 2 minutes. It only reads the controller; nothing moves.',
        more: settingsAt('reconnect-automatically'),
      },
      markCutAfterRun: {
        what: 'What a finished run does to this project’s operations.',
        why: 'On: those a real run cut are marked [[already-cut|already cut]]. Off (default), for batches: you mark them.',
        more: settingsAt('project'),
      },
      advancedUser: {
        what: 'Fewer questions and shorter moves, for a fully modelled setup.',
        why: 'On: all outside stock and modelled workholding counts as air; other clamps are not avoided.',
        more: settingsAt('advanced-user'),
      },
      experimental: {
        what: 'Offers what is not finished: now a round bar as the shape of a stock.',
        why: 'Projects made with it still open when it is off.',
        unset: 'Off (default): only finished functions are offered.',
        more: settingsAt('experimental'),
      },
      storedWorkZeroUnhomed: {
        what: 'The [[work-coordinates|work zero]] the controller kept from an earlier session.',
        why: 'On: Go to may use it before homing. Right only if the machine was switched on at its home position.',
        unset: 'Off (default): Go to waits for homing.',
        more: settingsAt('controller-work-zero-before-homing'),
      },
      holdSpindleStop: {
        what: 'What the spindle does during a run’s [[feed-hold|feed hold]].',
        why: 'On: it stops once the machine stands; Resume starts it and waits for its speed before the cut goes on.',
        unset: 'Off (default): the spindle keeps turning; Spindle off in the toolbar stops it.',
        more: settingsAt('stop-spindle-on-feed-hold'),
      },
      limitBackOff: {
        what: 'The distance Unlock and back off jogs off a [[limit-switch|limit switch]].',
        why: 'Longer clears a switch that is still pressed after the move.',
        typical: '3 mm (default) · 0.5–10 mm',
        more: settingsAt('back-off-distance'),
      },
      surfaceMapMaxRange: {
        what: 'The largest height difference of a stock surface map a run follows.',
        why: 'A map that varies more is refused: often a probe that missed or a tilted stock.',
        typical: '1 mm (default) · 0.1–5 mm',
        more: settingsAt('surface-map-limit'),
      },
      bedMapMaxAge: {
        what: 'The age from which a bed map counts as old.',
        why: 'An old one shows a warning and is still used. Spoilboards move with humidity and get surfaced.',
        typical: '30 days (default)',
        more: settingsAt('bed-map-age'),
      },
    } satisfies Record<string, HelpTip>,
    /** DF229 HL7: a setting whose tip reports a state. */
    homeConfirmTip: (n: number): HelpTip => ({
      what: 'The question before [[homing]] a real machine.',
      why:
        n === 0
          ? 'Asked for every machine. “Don’t ask again” in it turns it off for one.'
          : `Off for ${n === 1 ? '1 machine' : `${n} machines`} (“Don’t ask again”); the button brings it back for all.`,
      more: settingsAt('homing-confirmation'),
    }),
    allowAgentsTip: (port: number | undefined): HelpTip => ({
      what: `Access to ${APP_NAME} for agents on this computer; they act through the same commands as you.`,
      why:
        port === undefined
          ? 'Off: none can connect.'
          : `On: they can connect (port ${port}). Turning it off disconnects them.`,
      more: settingsAt('agents'),
    }),
  },

  close: {
    unsavedTitle: (name: string) => `Close “${name}” with unsaved changes?`,
    unsavedDescription: `The changes are not in the project file. They stay recoverable: ${APP_NAME} offers to restore them when you open the project again.`,
    confirm: 'Close without saving',
    refusedTitle: 'The project cannot be closed now',
    ok: 'Back to the project',
  },

  jobs: {
    /** Job command → label; unknown jobs show their command name. */
    labels: {
      'design.part.evaluate': 'Evaluate part',
      'design.reference.compare': 'Compare with reference',
      'plan.toolpath.generate': 'Generate toolpaths',
      'plan.operation.optimize': 'Optimize',
      'run.job.start': 'Run plan',
      'run.laserTest.start': 'Laser test',
      'run.machine.home': 'Home',
    } as Readonly<Record<string, string>>,
    /** The same once its result is ready and it only adds to it (DF1352). */
    readyLabels: {
      'plan.toolpath.generate': 'Compare cuts for notes',
    } as Readonly<Record<string, string>>,
  },

  empty: {
    design: {
      inspector: 'Select an operation to edit its parameters.',
    },
    plan: {
      noPart: {
        title: 'Design a part first',
        description: 'Plans are made from a part. Add a part in Design.',
        action: 'Go to Design',
      },
      inspector: 'Design a part to plan it.',
    },
    run: {
      inspector: 'The DRO, run progress and run controls show here once a project is open.',
    },
    noProject: 'No project open.',
  },
}

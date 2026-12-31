// User-facing strings of run mode (task 3.12; English only in v0.1, whole sentences as functions).
// Doc: docs/conventions/ui.md#run-mode-safety-ui, #internationalization
import { formatNumber } from '../../../core/post/grbl/format'
import type { UnitSystem } from '../../../core/project/document'
import type { MoveRole } from '../../../core/toolpath/model'
import type { HelpTip } from '../ui/info/help-tip'
import type { SetupTurn } from '../../../core/plan/setup-header'
import { setupTurnMessages } from './setup-turn'

/**
 * DF229 HL4: the help articles Run's (i)s open with More ›, by topic (src/core/help/articles;
 * every entry is checked in messages/help.test.ts). A state or reason (i) keeps its own text and
 * gains More › through `runTip`; a section's fixed explanation is a compact tip in `runTips`.
 */
export const RUN_ARTICLES = {
  run: { article: 'run-mode' },
  operations: { article: 'run-mode', anchor: 'operations' },
  file: { article: 'run-mode', anchor: 'gcode-files' },
  change: { article: 'run-mode', anchor: 'while-it-cuts' },
  airPass: { article: 'run-mode', anchor: 'air-pass' },
  machine: { article: 'library-machine' },
  connection: { article: 'connection' },
  lost: { article: 'connection', anchor: 'lost-connection' },
  controller: { article: 'connection', anchor: 'after-connecting' },
  settings: { article: 'grbl-settings' },
  writeSettings: { article: 'grbl-settings-write' },
  simulation: { article: 'simulation' },
  toolChange: { article: 'tool-change' },
  stickout: { article: 'stickout' },
  simStock: { article: 'simulation', anchor: 'the-simulated-stock' },
  simFindings: { article: 'simulation', anchor: 'findings-and-quality' },
  simPractice: { article: 'simulation', anchor: 'practice' },
  homing: { article: 'homing', anchor: 'in-run' },
  alarm: { article: 'alarm' },
  unlock: { article: 'unlock-and-reset' },
  unverified: { article: 'unlock-and-reset', anchor: 'unverified' },
  door: { article: 'safety-door' },
  feedHold: { article: 'feed-hold' },
  holdSpindle: { article: 'feed-hold', anchor: 'spindle-off-while-held' },
  laser: { article: 'laser-head', anchor: 'in-run' },
  laserTab: { article: 'laser-head', anchor: 'test-fire' },
  // the overcuts of a start (OvercutCheck)
  planChecks: { article: 'run-mode', anchor: 'the-usual-order' },
  overrides: { article: 'overrides' },
  feedOverride: { article: 'overrides', anchor: 'feed' },
  spindleOverride: { article: 'overrides', anchor: 'spindle' },
  rapidOverride: { article: 'overrides', anchor: 'rapids' },
  jog: { article: 'jog' },
  guard: { article: 'jog', anchor: 'workholding-guard' },
  position: { article: 'dro' },
  inputs: { article: 'dro', anchor: 'inputs' },
  workholding: { article: 'dro', anchor: 'workholding-and-clearance' },
  powerLost: { article: 'dro', anchor: 'position-options' },
  workZero: { article: 'work-zero' },
  zConfirm: { article: 'work-zero', anchor: 'confirming-z0' },
  goToWorkZero: { article: 'work-zero', anchor: 'go-to-work-zero' },
  zeroAtHome: { article: 'work-zero', anchor: 'zero-at-home-corner' },
  stockCorner: { article: 'work-zero', anchor: 'stock-on-the-machine' },
  wcs: { article: 'work-coordinates' },
  storedZero: { article: 'work-coordinates', anchor: 'kept-by-the-controller' },
  leftoverOffset: { article: 'work-coordinates', anchor: 'leftover-offsets' },
  quickSlots: { article: 'quick-slots' },
  probeZ: { article: 'probe-z' },
  touchPlate: { article: 'touch-plate' },
  xyZero: { article: 'set-xy-zero' },
  toolSetter: { article: 'tool-setter', anchor: 'in-run' },
  toolLength: { article: 'tool-length-offset' },
  /** DF1205 */
  console: { article: 'console' },
  spindle: { article: 'run-spindle' },
  spindleOff: { article: 'run-spindle', anchor: 'when-it-is-not-offered' },
  resume: { article: 'resume-from-line' },
  resumeLine: { article: 'resume-from-line', anchor: 'where-it-stopped' },
  resumeCheck: { article: 'resume-from-line', anchor: 'before-resuming' },
  resumeMapped: { article: 'resume-from-line', anchor: 'after-the-plan-changed' },
  piece: { article: 'resume-from-line', anchor: 'same-piece-or-new' },
  cutMarks: { article: 'resume-from-line', anchor: 'cut-marks' },
  quickCuts: { article: 'quick-cuts' },
  laserTest: { article: 'laser-head', anchor: 'calibration' },
  laserAim: { article: 'laser-head', anchor: 'over-the-point' },
  laserZero: { article: 'laser-head', anchor: 'zero-at-beam' },
  laserPart: { article: 'laser-head', anchor: 'show-the-marks-before-a-run' },
  calibration: { article: 'run-calibration' },
  checkAlignment: { article: 'run-calibration', anchor: 'check-alignment' },
  traceOutline: { article: 'run-calibration', anchor: 'trace-job-outline' },
  workArea: { article: 'work-area' },
  safeHeight: { article: 'safe-height' },
  estimate: { article: 'acceleration' },
} as const satisfies Readonly<Record<string, NonNullable<HelpTip['more']>>>

export type RunTopic = keyof typeof RUN_ARTICLES

/** A Run (i) that explains a state or a reason: its own text, with More › to the topic's article. */
export function runTip(topic: RunTopic, what: string): HelpTip {
  return { what, more: RUN_ARTICLES[topic] }
}

/**
 * DF229 HL4: the compact help tips of Run's sections and read-outs (docs/conventions/info-tips.md#copy-rules):
 * what it does in DFYOM, in standard terms with term links, typical values; the explanation is
 * the article behind More ›.
 */
export const runTips = {
  machine: {
    what: 'The [[library-machine|Library machine]] Run drives: it sets the [[travel]], the [[soft-limits|soft limits]] and the probe plate.',
    more: RUN_ARTICLES.machine,
  },
  operations: {
    what: 'One program per setup, run in this order; a row starts from its own first line.',
    more: RUN_ARTICLES.operations,
  },
  connectSim: {
    what: 'Connects to a [[simulation]] of the machine (GRBL 1.1); nothing is sent to a machine.',
    more: RUN_ARTICLES.connection,
  },
  connectSerial: {
    what: 'Connects to a real [[grbl|GRBL]] controller on this port; the machine moves only when you start it here.',
    typical: '115200 baud (GRBL 1.1)',
    more: RUN_ARTICLES.connection,
  },
  simulating: {
    what: 'Practise on a simulated machine and stock; nothing is sent to a machine.',
    more: RUN_ARTICLES.simulation,
  },
  homing: {
    what: '[[homing|Home]] ($H) finds machine zero at each [[limit-switch|limit switch]]; runs and [[soft-limits|soft limits]] need it.',
    why: '[[unlock-and-reset|Unlock]] ($X) clears an [[alarm]] without homing, to jog off a switch.',
    more: RUN_ARTICLES.homing,
  },
  jog: {
    what: 'Click jogs one step; hold jogs at the jog feed until released.',
    typical: 'Step 0.1–1 mm near the stock, 10–50 mm across · feed 1000–3000 mm/min',
    more: RUN_ARTICLES.jog,
  },
  position: {
    what: 'Work ([[work-coordinates|G54]]) and machine ([[machine-coordinates|G53]]) position; =0 sets an axis’s work zero, →0 goes to it.',
    why: 'The last digit can be one off: whole motor steps and GRBL’s rounding.',
    more: RUN_ARTICLES.position,
  },
  toolList: {
    what: 'The setup’s tools in the order the program first uses them, with the stickout to set. Exact: no longer, no shorter; the laser’s focus counts from the tip.',
    more: RUN_ARTICLES.stickout,
  },
  zConfirm: {
    what: 'You checked that this tool’s tip is at Z 0. A change of the tool, zero, plan or connection clears it.',
    why: 'Unseen: a tool that slipped, broke or was swapped.',
    more: RUN_ARTICLES.zConfirm,
  },
  overrides: {
    what: 'Scale the running program’s feed, spindle speed and rapids without changing it, until reset or the program ends.',
    typical: 'Feed and spindle 10–200 % · rapids 25, 50, 100 %',
    more: RUN_ARTICLES.overrides,
  },
  feedOverride: {
    what: 'Scales the running program’s [[feed-rate|feed]]; the machine’s [[max-rate|max rate]] caps it.',
    typical: '80–120 % while tuning a cut',
    more: RUN_ARTICLES.feedOverride,
  },
  spindleOverride: {
    what: 'Scales the running program’s [[spindle-speed|spindle speed]]; the spindle’s max and min speeds bound it.',
    typical: '80–120 % while tuning a cut',
    more: RUN_ARTICLES.spindleOverride,
  },
  rapidOverride: {
    what: 'Slows the program’s [[g0|G0]] rapids; slow rapids help on a first run.',
    typical: '25 %, 50 % or 100 %',
    more: RUN_ARTICLES.rapidOverride,
  },
  probing: {
    what: '[[probe-z|Probe Z]] touches the bit on the [[touch-plate|touch plate]] and sets work Z 0 at the stock top.',
    more: RUN_ARTICLES.probeZ,
  },
  goToWorkZero: {
    what: 'Rises to the [[safe-height|safe height]], then moves over the [[work-coordinates|work zero]].',
    more: RUN_ARTICLES.goToWorkZero,
  },
} as const satisfies Readonly<Record<string, HelpTip>>

/** Short alarm names for the badge ("Alarm 2: soft limit"); GRBL's full text goes in the panel. */
const ALARM_NAMES: Readonly<Record<number, string>> = {
  1: 'hard limit',
  2: 'soft limit',
  3: 'reset while moving',
  4: 'probe fail',
  5: 'probe fail',
  6: 'homing fail',
  7: 'homing fail',
  8: 'homing fail',
  9: 'homing fail',
  10: 'homing fail',
}

const pad = (n: number) => String(n).padStart(2, '0')

/** "O2", "O2 and O10", "B2, O2 and O10". */
const andList = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

/** DF718: " on Facing 1 floor, 0.50 below the stock top, at X20 Y15", "" when nothing is said. */
const zeroPlace = (surface: string | undefined): string =>
  surface === undefined ? '' : ` on ${surface}`

/**
 * Hardening DF978: the stock top as a touch-off place: `uncut` nothing has cut the spot; `faced`
 * the faced surface beside it and how much lower it is ("0.40 mm").
 */
export interface TopPlace {
  readonly uncut: boolean
  /** DF1692: no spot is named: the operator finds one that is still uncut. */
  readonly find?: true
  readonly faced?: { readonly label: string; readonly lower?: string }
  /** DF1132: an uneven stock's raw top: how far it may be off ("0.5 mm"), or more (`over`). */
  readonly raw?: { readonly off: string; readonly over: boolean }
  /** DF1592: no place is clear of the workholding. */
  readonly blocked?: true
}

/** DF978: "the stock top", "the uncut stock top" beside a faced surface. */
export const topName = (top: TopPlace | undefined): string =>
  top?.uncut === true && top.faced !== undefined ? 'the uncut stock top' : 'the stock top'

const notFaced = ({ faced }: TopPlace): string =>
  faced === undefined
    ? ''
    : `not ${faced.label}${faced.lower === undefined ? '' : `, ${faced.lower} lower`}`

/** DF1132: "uneven up to 0.5 mm", "uneven over 0.5 mm". */
export const unevenText = ({ off, over }: NonNullable<TopPlace['raw']>): string =>
  `uneven ${over ? 'over' : 'up to'} ${off}`

const FIND = 'find a spot that is still uncut'

/** What to know of the stock top besides its spot (DF978, DF1132, DF1692). */
/** DF1692: where to jog for touching off, when no spot is named. */
export const overTop = (top: TopPlace | undefined): string =>
  top?.find === true && top.blocked !== true ? 'the uncut stock top' : topName(top)

const topNotes = (top: TopPlace): string[] => [
  ...(top.blocked === true
    ? ['no spot clear of the workholding', ...(top.find === true ? ['must still be uncut'] : [])]
    : top.find === true
      ? [FIND]
      : []),
  ...(top.faced === undefined ? [] : [notFaced(top)]),
  ...(top.raw === undefined ? [] : [unevenText(top.raw)]),
]

/** DF978: the stock top, its spot and the faced surface it is not, for a sentence. */
export const topPlaceText = (top: TopPlace, spot: string | undefined): string => {
  const find = top.find === true && top.blocked !== true
  const notes = topNotes(top).filter((n) => n !== FIND)
  return `${topName(top)}${spot === undefined ? '' : ` at ${spot}`}${find ? `: ${FIND}` : ''}${notes.length === 0 ? '' : ` (${notes.join('; ')})`}`
}

/** DF978, DF1132: the (i) of a touch-off on the stock top; empty when there is nothing to say. */
const topInfo = (top: TopPlace, spot: string | undefined): string =>
  [
    facedInfo(top, spot),
    top.find === undefined
      ? ''
      : 'Look first: if anything cut there before, Z0 comes out too low. A spot is named only in a run started as a new piece, from its beginning.',
    top.raw === undefined
      ? ''
      : `Z0 is the raw top at this one spot. Elsewhere the stock may be ${top.raw.over ? 'more than' : 'up to'} ${top.raw.off} higher or lower, and the first cut that much deeper or shallower.`,
  ]
    .filter((s) => s !== '')
    .join(' ')

const facedInfo = ({ faced, uncut }: TopPlace, spot: string | undefined): string =>
  faced === undefined
    ? ''
    : `Z0 is the stock top. ${faced.label} is ${faced.lower === undefined ? 'lower' : `${faced.lower} lower`}: zeroed there, the tool cuts ${faced.lower ?? 'that much'} too deep.${uncut && spot !== undefined ? ` Nothing cuts the stock at ${spot} before or during this tool.` : ''}`

/** DF226 RO2: an estimated duration in whole minutes ("< 1 min", "3 min", "1 h 05 min"). */
export function duration(seconds: number): string {
  const min = Math.round(Math.max(0, seconds) / 60)
  if (min < 1) return '< 1 min'
  if (min < 60) return `${min} min`
  return `${Math.floor(min / 60)} h ${pad(min % 60)} min`
}

/** DF291: a tilted setup's hinge edge on the machine (`SetupHeader.tilt.side`). */
export type HingeSide = 'front' | 'back' | 'left' | 'right'

const HINGE_SIDE: Readonly<Record<HingeSide, string>> = {
  front: 'towards you',
  back: 'away from you',
  left: 'on the left',
  right: 'on the right',
}

/**
 * Hardening DF291: the zero the setup-change prompt asks for, read from the export's header
 * (`planSetupHeader`): the up face and the part corner at the zero, its offset or point, and a
 * tilted setup's Z0 below the stock's highest point and the hinge end the corner is.
 */
export interface SetupZero {
  readonly up: string
  readonly corner: string
  readonly offset?: readonly [string, string]
  readonly point?: string
  /**
   * Stock and part PF4: the zero on a corner of the part frame ("front left" as it lies on the
   * machine) of the part named; `offset` is then the frame's corner from the stock's, so the
   * operator touches off the stock corner and moves by it.
   */
  readonly part?: { readonly part: string; readonly corner: string }
  /** `below` absent: how high the earlier cuts left the stock is not known (DF1562). */
  readonly tilt?: { readonly below?: string; readonly end?: 'left' | 'front' }
}

/**
 * DF1605: the stock's corner under the zero, where it lies on the machine first: "front left on the
 * machine (the back-left corner of the bottom face)". The same words in every place that names it.
 */
const stockCorner = (z: SetupZero): string =>
  `front left on the machine (the ${z.corner.replace(' ', '-')} corner of the ${z.up} face)`

/** `stockCorner`, or how far the zero is from it (PF4, DF78). */
const zeroSpot = (z: SetupZero): string =>
  z.offset === undefined
    ? stockCorner(z)
    : `X ${z.offset[0]}, Y ${z.offset[1]} from the corner ${stockCorner(z)}`

/** DF291: a tilted setup's first step: the fixture, its angle and the hinge edge's place. */
export interface SetupTiltStep {
  readonly fixture: 'wedge' | 'sineVise' | 'anglePlate'
  readonly angle: string
  /** The hinge edge in part words ("top edge of the front face"). */
  readonly edge: string
  readonly side: HingeSide
}

/**
 * A step card of the tool-change and setup-change dialogs (DF206): `bold`, its important part,
 * then `rest` (starting with its own space or punctuation).
 */
export interface StepCard {
  /** DF945: the "Change to …" card, which shows the new tool's stickout. */
  readonly tool?: true
  readonly bold: string
  readonly rest: string
  /** Hardening DF635 (labels, not sentences): the card's sentence, behind an (i) after its words. */
  readonly info?: string
}

const changeTo = (name: string): StepCard => ({ bold: `Change to ${name}`, rest: '', tool: true })

/** DF225 U1: the executing line's role as the gCode panel's header says it, alone and with its operation. */
const DOING: Record<MoveRole, readonly [string, string]> = {
  cut: ['Cutting', 'Cutting'],
  plunge: ['Plunging', 'Plunging into'],
  ramp: ['Ramping', 'Ramping into'],
  leadIn: ['Leading in', 'Leading into'],
  leadOut: ['Leading out', 'Leading out of'],
  link: ['Linking', 'Linking in'],
  approach: ['Approaching', 'Approaching'],
  retract: ['Retracting', 'Retracting from'],
  traverse: ['Traversing', 'Traversing in'],
  drill: ['Drilling', 'Drilling'],
}

export const runMessages = {
  /** DF989: a minimized wait; the lines are the Minimize button's tooltip. */
  waitPanel: {
    minimize: 'Minimize',
    staysPaused: 'The run stays paused',
    startLater: 'The setup starts later',
    /** A test fire ends with its dialog: the beam is never on without it. */
    endsRun: 'Stops the run: the laser fires',
  },
  state: {
    offline: 'Not connected',
    connecting: 'Connecting…',
    /** Alpha UXR5: the toolbar's badge until the machine is connected again or confirmed stopped. */
    lost: 'Connection lost',
    idle: 'Idle',
    running: 'Running',
    jogging: 'Jogging',
    homing: 'Homing',
    stopping: 'Stopping',
    hold: 'Feed hold',
    holding: 'Holding…',
    /** DF82: a hold DFYOM did not send (the controller's feed-hold button or pin). */
    heldByMachine: 'Held (machine button)',
    door: 'Door open',
    /** GRBL `Door:0`: the safety door is closed again; Resume continues (DF82). */
    doorClosed: 'Held (door closed)',
    /** GRBL `Door:3`: restoring the spindle after the door, then moving on. */
    doorResuming: 'Resuming…',
    paused: 'Paused by program',
    needsHoming: 'Needs homing',
    toolChange: 'Tool change',
    headChange: 'Head change',
    setupChange: 'Setup change',
    alarm: (code: number | undefined) =>
      code === undefined ? 'Alarm' : `Alarm ${code}: ${ALARM_NAMES[code] ?? 'unknown'}`,
    other: (state: string) => state,
  },
  /** Badge region (polite live region; alarms are announced assertively by the dialog). */
  machineRegion: 'Machine',
  /** DF227 SM1: the toolbar chip of a simulation (the virtual machine), in every mode. */
  virtualChip: (scale: string) => `Simulation · ${scale}`,
  /** The chip shows the port's short name (`serialPortName`); its tooltip the full path (DF360). */
  serialChip: (port: string) => `Serial · ${port}`,
  timeScale: (scale: number | 'max') => (scale === 'max' ? 'Max' : `${scale}×`),
  /** Hardening DF228 RL4: a plain (i)'s accessible name (docs/conventions/info-tips.md#plain-i). */
  about: (what: string) => `About ${what}`,
  /**
   * RL4: the names of an (i) beside a button: never containing the button's name, so a query by
   * that name finds the button alone.
   */
  aboutButton: {
    checkAlign: 'About the alignment check',
    outlineTrace: 'About the outline trace',
    backOff: 'About backing off',
    simulateLost: 'About the practice disconnect',
    probeZ: 'About the touch plate',
    /** DF635: a step card's (i) (its title may be a button's name: "Continue"). */
    step: (n: number) => `About step ${n}`,
  },

  /** Hardening DF677: the jog overlay (docs/conventions/ui.md#jog-overlay-df677). */
  jogOverlay: {
    title: 'Jog',
    close: 'Close jog',
    /** DF128: the jog keys and pad rest while Go to is open. */
    goToOpen: 'Go to is open',
  },
  controls: {
    /** DF210: the badge of a waiting tool or setup change opens its dialog again. */
    showChange: 'Show the instructions',
    /** Alpha UXR6: the alarm badge leads to the Homing section. */
    showAlarm: 'Show the way out',
    showAlarmLabel: (state: string) => `${state}: show the way out`,
    showChangeLabel: (state: string) => `${state}: show the instructions`,
    stop: 'Stop',
    stopHint: 'Controlled stop: feed hold, then reset. Never asks for confirmation.',
    feedHold: 'Feed hold',
    feedHoldShortcut: 'Esc',
    resume: 'Resume',
    /** Hardening DF243: the spindle stop in a feed hold (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243). */
    holdSpindle: 'Spindle off',
    holdSpindleWhy: {
      holding: 'Wait until the machine stands still',
      starting: 'Spindle starting',
      door: 'Close the door first',
    },
    /** Hardening DF997: the probe contact tone's mute (docs/modes/run-probing.md#probe-tone-df205-df986). */
    muteProbeTone: 'Mute probe tone',
    reset: 'Reset (immediate)',
    resetShort: 'Reset',
    resetHint:
      'Resets the controller at once. Motion in progress raises alarm 3 and the machine must be homed again.',
  },

  /**
   * DF229 HL4: a control tooltip's one short line under its name and shortcut (HLQ3 (a)), only
   * where the action is not obvious; no full stop, at most 60 characters. The explanation is the
   * section's help tip and its article (docs/conventions/ui.md#copy-and-terminology).
   */
  controlTips: {
    reset: 'Alarm 3 if moving · home again',
    holdSpindle: 'While held · Resume restarts it first',
    holdSpindleOn: 'Starts it again · still held',
    muteProbeTone: 'Until the probe input opens',
    powerLost: 'Marks the position lost',
    setZero: (axis: string) => `Work ${axis} 0 here (G54) · nothing moves`,
    setWork: 'Type the values here (G54) · nothing moves',
    goZero: (axis: string) => (axis === 'Z' ? 'Moves Z only' : `Safe Z first, then ${axis} only`),
    slotEmpty: (kind: 'zero' | 'position') =>
      kind === 'zero' ? 'Empty · click stores the work zero' : 'Empty · click stores the position',
    slot: (
      kind: 'zero' | 'position',
      coords: string,
      unit: string,
      frame: 'machine' | 'work' = 'machine',
    ) =>
      `${frame === 'work' ? 'Work ' : ''}${coords} ${unit} · click ${kind === 'zero' ? 'sets G54' : 'goes to X Y'}`,
    goLast: 'Above the stock, over the last cut',
    goZero0: 'Above the work zero',
    restartSim: 'Not homed, as after power-on',
    homeAnyway: 'Only if the pressed switch is a homing switch',
    resetUnlock: 'Soft reset, then $X · nothing moves',
    homeAxis: (axis: string) => `$H${axis}`,
    goToWorkZero: (x: string, y: string, unit: string) =>
      `Safe height, then X ${x} Y ${y} ${unit} (machine)`,
    goToWorkZeroBare: 'Safe height, then over the work zero',
    goToWorkZeroUnhomed: 'Stored zero, not homed: may be off',
    zeroAtCorner: 'Work zero X Y Z where the setup puts it',
    layAtZero: 'Stock square at the X/Y work zero',
    savePlacement: 'Plan checks against this corner',
    touchProbe: 'Simulation: closes the probe input briefly',
    follow: 'Keeps the executing line in view',
    here: 'The spindle’s work X and Y',
    suggest: 'From the feeds and speeds calculator',
    undoZero: (x: string, y: string, unit: string) => `G54 back to X ${x} Y ${y} ${unit} (machine)`,
    checkTool: 'Probes the bit again: a moved setter shows',
  },

  /** DF1476: docs/modes/run-goto.md#set-the-work-position-df1476 */
  workPosition: {
    title: 'Set work position',
    description:
      'Type the work position where the spindle stands. It moves the work zero (G54), not the machine; an empty axis keeps its zero.',
    /** Over the fields. */
    stands: 'Work position here · nothing moves',
    stays: 'Stays',
    /** The new work zero per axis, before Set. */
    zero: 'Work zero (G54)',
    change: (from: string, to: string, unit: string) => `${from} → ${to} ${unit}`,
    set: 'Set',
    cancel: 'Cancel',
    invalid: 'Not a length.',
    nothing: 'Type a value: an axis left empty keeps its zero.',
    moved: 'The machine moved since this opened: close it and open it again.',
  },

  navigator: {
    title: 'Run',
    plan: 'Plan',
    planPlaceholder: 'Choose a plan',
    noPlan: 'No plan (manual control)',
    machine: 'Machine',
    machinePlaceholder: 'Choose a library machine',
    /** Hardening DF228 RL3: the label in the Operations section; `noMachines` in its (i). */
    noMachinesShort: 'No machines',
    status: 'Status',
    /**
     * Hardening DF228 RL4: the reason chip in place of the notice (docs/modes/run-layout.md#43-blocking-reasons-and-errors):
     * one short reason; the full sentences are its (i) and each disabled control's description.
     */
    reason: {
      notConnected: 'Not connected',
      alarm: 'Alarm',
      running: 'Run in progress',
      starting: 'Starting',
      moving: 'Moving',
      /**
       * DF238: a homing gate's words, a neutral hint (not a state): "Not homed" shows once, in the
       * Homing section's header (docs/modes/run.md#run-mode-presentation-df46).
       */
      homeFirst: 'Home first',
      door: 'Door open',
      limit: 'Limit switch',
      spindle: 'Spindle on',
      unverified: 'Unverified',
      workOffset: 'Leftover offset',
      zeroLevelUnknown: 'Set Z zero',
      noPlan: 'No plan',
      roundBar: 'Round bar',
      blocked: 'Blocked',
      ready: 'Ready',
    },
    /** Hardening DF228 RL4: explanations behind the navigator's (i) (labels, not sentences). */
    info: {
      homingAxes: 'This controller homes one axis at a time too ($HX, $HY, $HZ).',
      storedZero: (x: string, y: string, z: string, unit: string) =>
        `The controller kept a work zero: X ${x} Y ${y} Z ${z} ${unit}. It becomes valid after homing; homing keeps it.`,
      unhomedZero:
        'Not homed: positions count from where the controller was switched on. A work zero set now is lost when you home, and runs need homing.',
      unverified:
        'The machine backed off a limit switch without homing, so steps may be lost: re-home before cutting.',
      zeroAtHome:
        'The work zero is at machine 0, the home corner: set it where the setup puts it on the stock.',
      noMachines:
        'No machine in the library yet. Add one with New machine…, or in the Library window.',
      ready: 'Ready to jog.',
      readyNoPlan: 'Ready to jog (manual control).',
      lost: 'Connection to the machine lost. It may still be moving and the spindle may still be on: use the emergency stop.',
      noPlate: 'Set the machine’s touch plate thickness in the Library to probe Z.',
    },
    /** DF167, RL4: the stored work zero's label row before homing. */
    storedZero: 'Stored zero',
    storedZeroValue: (x: string, y: string, z: string, unit: string) =>
      `X ${x} Y ${y} Z ${z} ${unit}`,
    afterHoming: 'After homing',
    lostOnHoming: 'Lost on homing',
    zeroAtHome: 'Zero at home corner',
    goToWorkZero: 'Go to work zero',
    /** RL10: the (i) beside Go to work zero; never repeats the button's name. */
    goToWorkZeroInfo: 'About the move to work zero',
    /** RL4: Go to work zero's tooltip while no work zero is stored. */
    goToWorkZeroHintBare:
      'Rises to the safe height, then moves over the work zero once one is set.',
    goToWorkZeroHint: (x: string, y: string, unit: string) =>
      `Rises to the safe height, then moves over the work zero (machine X ${x} Y ${y} ${unit}).`,
    setup: 'Setup',
    /**
     * Hardening DF228 RL3: the navigator's first section (docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator):
     * the plan and setup selects and the operations; `setupHint` is its (i).
     */
    operations: 'Operations',
    /** Plan workbench PW7: the section's title while a plan is chosen (its rows are passes). */
    passes: 'Passes',
    connection: 'Connection',
    /** DF1674 RS1: the chip of a folded, connected Connection row. */
    connectionChip: {
      ok: 'OK',
      lost: 'Lost',
      // short: the row must not wrap, or Reset moves. What it is in full is in the toolbar's badge
      // and the panel under the row
      alarm: 'Alarm',
      door: 'Door',
      /** GRBL's lock at switch-on. */
      locked: 'Locked',
    },
    timeScale: 'Time scale',
    /** One label for both targets: the "Connect to" select above names the target. */
    connect: 'Connect',
    connectHint: 'To a simulation of the plan’s machine (GRBL 1.1). Nothing is sent to a machine.',
    connectHintSerial:
      'To a real GRBL controller on this port. The machine moves only when you start it here.',
    connectHintNoPlan:
      'To a simulation of the chosen library machine (GRBL 1.1). Nothing is sent to a machine.',
    disconnect: 'Disconnect',
    /**
     * DF227 SM1: simulation mode's entry and controls (docs/modes/run-simulation.md#ui-sketch);
     * the simulation is the virtual machine, under the virtual machine's rules.
     */
    sim: {
      simulate: 'Simulate',
      hint: 'Practise on a simulated machine and stock. Nothing is sent to a machine; no machine needs to be connected.',
      /** RL4: the disabled Simulate's tooltip and description (no visible line). */
      realOpenHint: 'Disconnect from the machine to simulate.',
      state: 'Simulation',
      restart: 'Restart simulation',
      stop: 'Stop simulation',
      planTitle: (plan: string) => `Restart the simulation with ${plan}?`,
      planDescription:
        'The simulated machine emulates one plan’s machine, so it starts again with this plan’s: not homed.',
      planConfirm: 'Restart simulation',
      /** The banner over the Run viewport. */
      banner: 'Simulation',
      /** RL4: the banner's (i); the region's name keeps "nothing is sent to a machine" (safety). */
      bannerHint: 'Nothing is sent to a machine; no machine needs to be connected.',
      bannerRegion: 'Simulation: nothing is sent to a machine',
      /** The tag beside the title of every run dialog and confirmation while simulating. */
      tag: 'Simulated',
    },
    homing: 'Homing',
    home: 'Home',
    unlock: 'Unlock',
    /** DF173 G2: a hard or soft limit's reset and `$X` in one click (run-machine.md#after-a-hard-limit-df134). */
    resetUnlock: 'Reset and unlock',
    /** DF173 G6: single-axis homing (`$HX`, `$HY`, `$HZ`). */
    homeAxes: 'Home one axis',
    homeAxis: (axis: string) => `Home ${axis}`,
    homedAxes: (axes: readonly string[]) => `Homed: ${axes.join(', ')}`,
    /** DF173 G4 (advanced user): home although the pressed switch's end is not known. */
    homeAnyway: 'Home anyway',
    homeAnywayHint:
      'Homes although a limit switch is pressed and DFYOM cannot tell which end it is at. If it is the far end, homing pulls off into it. Use only when you know it is the homing switch.',
    homed: 'Homed',
    notHomed: 'Not homed',
    /** DF143: backed off a limit switch without homing (docs/modes/run-machine.md#unlock-and-back-off-df143). */
    unverified: 'Unverified',
    jog: 'Jog',
    step: 'Jog step',
    jogButton: (axis: string, dir: '+' | '−') => `Jog ${axis}${dir}`,
    cancelJog: 'Stop jog',
    /** The step picker (DF88, docs/conventions/ui.md#jog-position-and-probing-df88). */
    stepCaption: 'Step',
    stepPresets: 'Jog step presets',
    stepPreset: (value: string, unit: string) => `${value} ${unit}`,
    /** DF1203: steps of the current tool's diameter ("1/2 D, 3 mm"). */
    stepTool: { half: '1/2 D', full: '1 D' },
    stepToolValue: (name: string, value: string, unit: string) => `${name}, ${value} ${unit}`,
    stepToolUnknown: (name: string) => `${name}: no tool known`,
    /** DF1518: why the steps of the tool's diameter are off. */
    noTool: 'No tool known',
    customStep: 'Custom jog step',
    /** DF1518: beside its key in the tooltip. */
    customStepKey: 'Hold the key to edit',
    customPlaceholder: 'Custom',
    customInvalid: (max: string, unit: string) => `Above 0, at most ${max} ${unit}`,
    jogFeed: 'Jog feed',
    /** v0.5 RV1: the jog feed while the spindle turns (Q217). */
    cuttingJogFeed: 'Cutting jog feed',
    /** DF1518: the notices of the jog feed's keys. */
    cuttingFeedNow: (feed: string) => `Cutting: ${feed}`,
    jogFeedEnd: (feed: string, top: boolean) => `${feed}, the ${top ? 'highest' : 'lowest'}`,
    /** How the pad works, the pad's description. */
    jogHint: 'Click to jog one step; hold to jog until released.',
    /** After a real connection was lost without a reset (run-machine.md#lost-connection-m2). */
    /** RL4: the safety headline and its short imperative; `info.lost` is announced and in the (i). */
    lostTitle: 'Connection lost',
    lostAction: 'Use the emergency stop',
    /**
     * DF129 RC4: auto-reconnect after a connection lost during a run, calm and polite
     * (docs/modes/run-recovery.md#implementation-rc4).
     */
    reconnect: {
      region: 'Reconnecting',
      trying: (attempt: number) => `Reconnecting · attempt ${attempt}`,
      tryingHint:
        'DFYOM connects again by itself. Reconnecting restarts the controller, which stops it; nothing moves until you say so.',
      reconnected: 'Reconnected · needs homing',
      reconnectedHint:
        'The controller restarted, so it no longer knows where the spindle is. Home it before you continue.',
      gaveUp: 'Gave up after 2 min',
      gaveUpHint: 'Check the cable and the controller’s power, then connect again.',
      stop: 'Stop trying',
      simulate: 'Simulate a lost connection',
      simulateHint: 'Practise: pull the simulated machine’s cable mid-run and see it reconnect.',
      simulateIdleHint: 'Only while a run streams.',
    },
    /** DF88: only Probe Z is left of the former "Work zero" section. */
    probing: 'Probing',
    /** DF215: the tab strip of the tool panels under the Jog section. */
    calibrationTab: 'Calibration',
    spindleTab: 'Spindle',
    /** DF219: the Quick cuts tab. */
    quickCutsTab: 'Quick cuts',
    /** The Spindle tab's live state while it turns (after its dot, for screen readers). */
    spindleOn: 'on',
    /** RL4: the chip in place of `info.noPlate` (in its (i)). */
    noPlateShort: 'No plate',
    zeroAxis: (axis: string) => `Zero ${axis}`,
  },

  /** Why a control is disabled (ui.md: disabled controls explain why). */
  why: {
    notConnected: 'Connect to a machine first.',
    homeFirst: 'Home the machine first.',
    busy: 'Not while the machine is moving.',
    running: 'Not while a run is going.',
    /** DF1731: from the click on Start until its first line. */
    starting: 'A run is being started.',
    criticalAlarm: 'Reset the controller first: Reset and unlock, or Reset (immediate).',
    /** DF134: `Pn:` shows a limit switch still pressed (homing would take it for home). */
    limitPressed: (axes: readonly string[]) =>
      `Release the ${axes.join(' and ')} limit switch${axes.length > 1 ? 'es' : ''} first.`,
    /** DF173 G4: a pressed switch known to be at the far end (homing would pull off into it). */
    limitFarEnd: (axes: readonly string[]) =>
      `The ${axes.join(' and ')} limit switch${axes.length > 1 ? 'es are' : ' is'} pressed at the far end: jog off it first.`,
    /** DF173 G8: a jog further into a pressed limit switch. */
    jogIntoSwitch: (axis: string, end: 1 | -1) =>
      `The ${axis} limit switch is pressed at ${axis}${end > 0 ? '+' : '−'}: jog ${axis}${end > 0 ? '−' : '+'} to move off it.`,
    /** DF134: `Pn:D`: GRBL refuses to home or unlock while the safety door is open. */
    doorOpen: 'Close the safety door first.',
    noPlan: 'Choose a plan first.',
    /** DF1532 (docs/architecture/library.md#shape-df1532). */
    roundBar: 'A round bar cannot be run yet: it can be designed and simulated.',
    roundBarEdges: 'A round bar has no edge or corner to find here.',
    roundBarTop: 'The top of a round bar is curved: no map of it yet.',
    nothingToStop: 'Nothing to stop: the machine is not moving.',
    otherPlan: 'The connection emulates another plan’s machine. Disconnect to switch plans.',
    /** DF143: backed off a limit switch: steps may be lost. */
    unverified: 'Home the machine first: the position is unverified after the limit switch.',
    /** DF1205: `G92` or a tool length offset is active. */
    workOffset: 'Clear the leftover offset first.',
    /** DF1558: Z0 was on a lower surface and G54 Z is another one since. */
    zeroLevelUnknown: 'Set Z zero first: the surface it was set on is not known.',
    /** DF1558: the last tool was zeroed on a floor and the run would start at once. */
    zeroLevelOther: (on: string, needed: string) =>
      `Z0 is still on ${on}. The next tool needs it on ${needed}, so it would cut too deep. Set Z zero first.`,
    /** DF1226: another G54 at a head change than the program ran with. */
    zeroChanged:
      'The work zero changed during the run. Put it back, or stop the run and start it again.',
    zeroChangedTitle: 'Work zero changed',
    /** DF1227: `testFireTooLong`. */
    fireTooLong:
      'It would burn longer than 10 s: raise the speed, or the feed override back to 100 %.',
    fireTooLongTitle: 'Test fire too long',
    /** DF143: the probe check (docs/modes/run-probing.md#probe-check-df143). */
    probeCheck: 'Touch the plate to the bit to test the probe first.',
  },

  /** DF1205: offsets set elsewhere (docs/modes/run-machine.md#leftover-offsets-df1205). */
  workOffset: {
    title: 'Leftover offset',
    about: 'About the leftover offset',
    g92: 'G92',
    toolLength: 'Tool length',
    clear: 'Clear',
    info: 'Another program or a pendant left an offset in the controller, on top of the work zero. It would shift the whole cut, so zeroing, probing and runs wait until it is cleared. Clear moves nothing and keeps the work zero.',
  },

  /** A jog refused for leaving the travel (`run.travel`, docs/modes/run.md DF33), in the project's unit. */
  travel: (axis: string, side: 'max' | 'min', limit: string, target: string, unit: string) =>
    `${axis} would leave the travel: ${side} ${limit} ${unit}, the jog would end at ${target} ${unit}.`,
  travelUnknown: 'The jog would leave the machine travel (soft limits).',
  /** A continuous jog from the end of the travel (`run.travel`, `atEdge`). */
  travelAtEdge: (axis: string, side: 'max' | 'min', limit: string, unit: string) =>
    `${axis} is at the end of its travel (${side} ${limit} ${unit}).`,
  /** v0.5 RV7: the same against the work area (docs/modes/run.md#work-area-rv7). */
  workAreaJog: (axis: string, side: 'max' | 'min', limit: string, target: string, unit: string) =>
    `${axis} would leave the work area: ${side} ${limit} ${unit}, the jog would end at ${target} ${unit}.`,
  workAreaAtEdge: (axis: string, side: 'max' | 'min', limit: string, unit: string) =>
    `${axis} is at the end of the work area (${side} ${limit} ${unit}).`,

  /**
   * The alarm panel: what happened and the next steps per GRBL alarm
   * (docs/modes/run-machine.md#machine-readiness-m3). `0` = locked without an alarm code.
   */
  alarm: {
    region: 'Alarm',
    lockedTitle: 'Locked (Alarm)',
    next: 'Next',
    grbl: 'Controller',
    codes: {
      0: {
        what: 'The controller starts locked until it is homed.',
        next: ['Home the machine.', 'Unlock only to jog an axis off a limit switch first.'],
      },
      1: {
        what: 'A limit switch tripped; the controller stopped everything and the position may be lost.',
        next: [
          'Check what tripped it: a crash, chips, a loose wire.',
          'Reset and unlock (nothing moves). If an axis rests on its switch, jog it off, or use Unlock and back off.',
          'Home the machine before the next run: a hard stop may lose steps.',
        ],
      },
      2: {
        what: 'A move would have left the travel; the controller stopped it and kept the position.',
        next: [
          'Reset and unlock (nothing moves): the machine stays homed.',
          'Check the work zero and the program before the next run.',
        ],
      },
      3: {
        what: 'The controller was reset during motion; steps may be lost.',
        next: ['Home the machine.', 'Check the work zero.'],
      },
      4: {
        what: 'The probe was already triggered before probing.',
        next: ['Check the probe or plate wiring and that nothing touches it.', 'Unlock.'],
      },
      5: {
        what: 'The probe made no contact within its travel.',
        next: ['Check the plate and its clip on the bit.', 'Unlock and probe again.'],
      },
      6: { what: 'Homing was reset before it finished.', next: ['Home the machine again.'] },
      7: {
        what: 'The safety door opened during homing.',
        next: ['Close the door.', 'Home the machine again.'],
      },
      8: {
        what: 'Homing could not pull off a limit switch.',
        next: [
          'Check the limit switch and its wiring.',
          'Unlock, jog the axis off the switch, home again.',
          'The pull-off ($27) may be too short: change it with your controller’s tool.',
        ],
      },
      9: {
        what: 'Homing found no limit switch within the search distance.',
        next: ['Check the limit switches and their wiring.', 'Home again.'],
      },
      10: {
        what: 'Homing found no second switch for a self-squared axis.',
        next: ['Check both switches of the axis.', 'Home again.'],
      },
    } as Readonly<Record<number, { what: string; next: readonly string[] }>>,
    other: { what: '', next: ['Reset (immediate), then home the machine.'] },
    /**
     * DF134: after Reset (immediate) from a hard or soft limit the controller waits locked: home
     * (recommended) or unlock, one line why (docs/modes/run-machine.md#after-a-hard-limit-df134).
     */
    afterReset: {
      title: (code: number) => `Alarm ${code}: reset done, still locked`,
      choice: {
        1: 'Home the machine (recommended): a hard limit stops the motors at once, so steps may be lost. Unlock keeps the position and the work zero; runs wait until you home.',
        2: 'Unlock: the controller kept the position and the work zero, and the machine stays homed.',
      } as Readonly<Record<number, string>>,
      limitPressed: (axes: readonly string[]) =>
        `The ${axes.join(' and ')} limit switch${axes.length > 1 ? 'es are' : ' is'} still pressed. Release it, then home. If the axis rests on its switch, unlock and jog it off (letting go may trip the alarm once more: reset again).`,
      /** DF173 G4: every pressed switch is at its homing end: Home works from there. */
      homeEndPressed: (axes: readonly string[]) =>
        `The ${axes.join(' and ')} limit switch${axes.length > 1 ? 'es are' : ' is'} pressed at the homing end: Home works from there (it pulls off first). Or unlock and jog off it.`,
    },
    /**
     * DF143 (advanced user): a hard limit hit while jogging, outside a run
     * (docs/modes/run-machine.md#unlock-and-back-off-df143).
     */
    backOff: {
      button: 'Unlock and back off',
      what: (move: string, unit: string) =>
        `Resets the controller if needed, unlocks it and jogs ${move} ${unit} off the switch, slowly. Jogging waits meanwhile.`,
      unknown: 'The way off the switch is not known: home, or unlock and jog off it by hand.',
      /** RL4: the label in place of `unknown` (its (i)). */
      unknownShort: 'Way off unknown',
      zHomeShort: 'Z home may be off',
      /** DF214: a homed lift ran into the Z switch below the top the homing gave. */
      zHome:
        'The Z limit switch closed on the way up while homed: Z is higher than the homing says, so the Z home may be off. Home again (Home does Z first) before the next Go to.',
      after:
        'The position may be off (a hard stop can lose steps): it stays unverified until you home again, and runs wait for that.',
    },
    /** DF134: `Pn:` letters in words, for "Inputs active: …". */
    pins: {
      label: 'Inputs active',
      names: {
        X: 'X limit switch',
        Y: 'Y limit switch',
        Z: 'Z limit switch',
        P: 'probe',
        D: 'safety door',
        H: 'feed hold button',
        R: 'reset / emergency stop',
        S: 'cycle start button',
      } as Readonly<Record<string, string>>,
    },
    /**
     * DF134: the safety door outside a run (no Resume there): close it, then reset; GRBL keeps the
     * position when it was not moving.
     */
    door: {
      region: 'Safety door',
      open: 'Safety door open',
      openWhat: 'The safety door (or the input wired to it) is open: the controller holds.',
      openNext: 'Close it.',
      /** RL4 (safety): the short imperatives on screen. */
      openAction: 'Close the door',
      closedAction: 'Reset (immediate) to continue',
      closed: 'Safety door closed',
      closedWhat: 'The controller waits for a cycle start before it takes commands again.',
      closedNext: 'Reset (immediate) to continue; the position and the work zero are kept.',
    },
  },

  /** Connect to a real controller (docs/modes/run-machine.md#ports-and-the-port-picker). */
  serial: {
    connectTo: 'Connect to',
    virtual: 'Simulation',
    serialPort: 'Serial port',
    port: 'Serial port',
    portPlaceholder: 'Choose a port',
    /** DF1480: the machine's last port is not in the list: nothing is selected in its place. */
    lastPortMissing: (port: string) => `${port} not found`,
    /** DF1480: the selected port may be another device (`portChoice`). */
    portNote: {
      otherPath: 'Other port than last time',
      severalAlike: 'Several alike',
    },
    portNoteHint: {
      otherPath:
        'The port this machine was last connected on is not there. This is the only adapter of the same kind; it has no serial number, so it could belong to another machine. Check it before you connect.',
      severalAlike:
        'Several adapters of the same kind are plugged in and they have no serial numbers, so the port of this machine cannot be told apart. Check it before you connect.',
    },
    noPortsShort: 'No serial ports',
    noPorts: 'No serial ports found. Connect the controller by USB and refresh.',
    refresh: 'Refresh ports',
    baud: 'Baud',
    mismatch: (
      against: 'plan' | 'machine',
      differences: readonly {
        setting: string
        field: string
        controller: string
        machine: string
      }[],
    ) =>
      `The controller's settings differ from the ${against === 'plan' ? 'plan’s machine' : 'library machine'}: ${differences
        .slice(0, 3)
        .map(
          (d) =>
            `${d.setting} ${d.field} is ${d.controller} on the controller, ${d.machine} in the ${against === 'plan' ? 'plan' : 'library'}`,
        )
        .join(
          '; ',
        )}${differences.length > 3 ? `; and ${differences.length - 3} more` : ''}. Runs are refused until they match.${
        differences.some((d) => d.setting === '$30' || d.setting === '$31')
          ? ' If your speed controller needs a $31/$30 other than the usable speed range, set it in the machine’s Controller PWM range ($31 / $30).'
          : ''
      }`,
    homingOff: 'Homing is off on the controller ($22=0): DFYOM runs only on a homed machine.',
    laserMode:
      'The controller is in laser mode ($32=1). The spindle output drops at every rapid move and can follow the feed, so a spindle would enter the cut slowing or stopped. Runs are refused until it is in spindle mode.',
    /** DF228: the warning's titles on screen; `mismatch` and `homingOff` are their (i). */
    mismatchShort: 'Settings differ',
    homingOffShort: 'Homing off ($22=0)',
    laserModeShort: 'Laser mode on ($32=1)',
    review: 'Review',
  },

  /** Home on a real connection while not homed (run.md § Safety 3). */
  homeConfirm: {
    title: 'Home the machine?',
    description:
      'It moves to its home corner. Keep hands clear and know where the emergency stop is.',
    confirm: 'Home',
    /** DF173 G6: one axis (`$HX`…). */
    axisTitle: (axis: string) => `Home the ${axis} axis?`,
    axisDescription: (axis: string) =>
      `${axis} moves to its home switch. Keep hands clear and know where the emergency stop is.`,
    /** DF88: per library machine, cleared in Settings. */
    dontAsk: 'Don’t ask again for this machine',
  },

  /** Z touch plate (docs/modes/run-machine.md#probing-and-re-zero-m4). */
  probe: {
    button: 'Probe Z',
    /** DF228 RL4: the label under Probe Z; `runTips.probing` is its (i). */
    plate: (thickness: string) => `Touch plate ${thickness}`,
    confirmTitle: 'Probe Z?',
    confirmDescription: (thickness: string, surface?: string) =>
      `Put the touch plate on ${surface ?? 'the stock'} under the bit and the clip on the bit. The spindle must be off. The bit moves down from where it is until it touches the plate (homed: at most to the bottom of the Z travel), backs off and touches it again slowly. Plate thickness: ${thickness}.`,
    confirm: 'Probe',
    /** DF1692: the tool is not known to be over the surface (`ToolChangeInfo.away`). */
    away: {
      title: 'Probe Z here?',
      description: (surface: string) =>
        `Jog over ${surface} first. Over a cut Z0 comes out lower, and the next tool cuts that much too deep.`,
      confirm: 'It is over it: probe',
      /** At its spot, on a piece that was not said to be new (`ToolChangeInfo.unsure`). */
      thereTitle: (surface: string) => `Is the tool over ${surface}?`,
      thereDescription: (depth: string | undefined) =>
        `${depth === undefined ? '' : `It lies ${depth} below the stock top. `}Earlier cuts may be there. Over a cut Z0 comes out lower, and the next tool cuts that much too deep.`,
    },
    /** v0.5 RV3: Test probe (docs/modes/run-probing.md#test-probe-rv3). */
    input: (touching: boolean) =>
      touching
        ? 'Probe input: touching. Probing waits until it reads open.'
        : 'Probe input: open. Touch the clip to the plate to test it.',
    /** DF143: the probe check and the live input (docs/modes/run-probing.md#probe-check-df143). */
    check: {
      region: 'Probe input',
      open: 'Open',
      touching: 'Touching',
      label: 'Probe input',
      prompt: 'Touch the plate to the bit to test the probe.',
      release: 'Touching: now let go.',
      ok: 'Probe tested: probing is enabled.',
      waits: 'Touching: probing waits until it reads open.',
      touch: 'Touch probe',
    },
    /**
     * DF168: the touch each Probe Z waits for in its confirmation
     * (docs/modes/run-probing.md#a-touch-before-each-probe-z-df168).
     */
    fresh: {
      region: 'Probe touch',
      prompt: 'Touch the plate to the bit: Probe waits until it sees the touch.',
      release: 'Touching: now let go and put the plate under the bit.',
      ok: 'Touch seen: the probe works.',
    },
    /**
     * Hardening DF172: an offset 3D probe on the Z carriage (machine field `probe.carriage3d`)
     * may hang below the bit and touch first (docs/modes/run-tool-setter-outline.md#safety).
     */
    retract: {
      label: '3D probe retracted or removed',
      needed:
        'The 3D probe on the Z carriage may hang below the bit and touch first: retract or remove it, then tick the box.',
    },
  },

  /** v0.5 RV5: Set X/Y zero (docs/modes/run-probing.md#set-xy-zero-rv5). */
  xyZero: {
    button: 'Set X/Y zero…',
    undo: 'Undo zero change',
    title: 'Set X/Y zero',
    description:
      'Pick a stock edge or corner, probe it or touch it with the bit, then set G54 so the plan’s zero lands right.',
    pick: 'Edge or corner',
    picks: {
      '-1,-1': 'Front left corner (X− Y−)',
      '0,-1': 'Front edge (Y−)',
      '1,-1': 'Front right corner (X+ Y−)',
      '-1,0': 'Left edge (X−)',
      '1,0': 'Right edge (X+)',
      '-1,1': 'Back left corner (X− Y+)',
      '0,1': 'Back edge (Y+)',
      '1,1': 'Back right corner (X+ Y+)',
    } as Record<string, string>,
    zeroOn: 'Plan zero: this corner.',
    zeroNear: 'Plan zero: at the ring.',
    noPlan: 'No plan: enter where the edge is in work coordinates.',
    edgeIs: (axis: string) => `This edge is ${axis} =`,
    method: 'Method',
    probe: 'Probe',
    touch: 'Touch',
    probeKindNo:
      'Probe X/Y needs an XYZ corner plate, the bit on a conductive stock or a 3D probe: set the probe kind in Machine settings (Probe), or touch the edge.',
    probeGeometryNo:
      'Set the corner plate’s thickness and wall offsets in Machine settings (Probe) to probe with it.',
    bit: 'Bit Ø',
    bitFromSpindle: (n: number | undefined) =>
      `From ${n === undefined ? 'the tool' : `tool ${n}`} in the spindle; enter a measured Ø if you have one.`,
    bitEnter: 'No tool in the spindle is known: enter the bit’s Ø.',
    ball: (d: string, unit: string) => `3D probe ball Ø ${d} ${unit} (Machine settings).`,
    feeler: 'Feeler',
    feelerHint: 'Paper ≈ 0.1 mm; 0 when the bit itself touches.',
    probeSteps: (what: string, kind: 'xyzPlate' | 'tool' | '3d', reach: string, unit: string) =>
      kind === 'xyzPlate'
        ? `Hook the corner plate on the ${what}, put the clip on the bit and the bit over the plate top within ${reach} ${unit} of the ${what}. It probes Z on the plate, then each side from outside.`
        : kind === 'tool'
          ? `Put the clip on the bit and on the stock (it must conduct), and the bit over the stock top within ${reach} ${unit} of the ${what}. It probes Z, then each side from outside.`
          : `Put the 3D probe over the stock top within ${reach} ${unit} of the ${what}. It probes Z, then each side from outside.`,
    spindleOff: 'The spindle must be off. Nothing moves until you press Probe.',
    probeGo: 'Probe',
    probing: 'Probing…',
    touchSteps: (what: string) =>
      `Jog the bit beside the ${what}, below the top, with the feeler between. Use small steps (0.1 mm or a custom one) until the feeler just drags, then press Touching.`,
    touching: (edge: string) => `Touching ${edge} edge`,
    touched: (edge: string, at: string, unit: string) => `${edge} edge: touched at ${at} ${unit}.`,
    input: (touching: boolean) => (touching ? 'Probe input: touching.' : 'Probe input: open.'),
    measured: 'Measured',
    edge: (edge: string, value: string, pm: string, unit: string) =>
      `${edge} edge at ${value} ± ${pm} ${unit} (machine)`,
    radiusNote: (d: string, unit: string) => `With the Ø ${d} ${unit} as entered.`,
    newZero: 'New zero',
    change: (axis: string, from: string, to: string, delta: string, unit: string) =>
      `G54 ${axis}: ${from} → ${to} ${unit} (${delta})`,
    review: 'Review',
    set: 'Set zero',
    back: 'Back',
    cancel: 'Cancel',
    gate: {
      running: 'Not while a program runs.',
      spindle: 'Stop the spindle first.',
      invalid: 'Enter a valid Ø.',
      touchFirst: 'Touch each edge first.',
    },
  },

  /** v0.5 RV6: Check alignment (docs/modes/alignment.md#check-alignment-rv6). */
  /** v0.5 RV8: Test homing repeatability (docs/modes/run-machine.md#homing-repeatability-rv8). */
  /** v0.5 RV9: Calibration cut (docs/modes/run-calibration.md). */
  calibration: {
    button: 'Calibration cut…',
    title: 'Calibration cut',
    description:
      'Cut a small test on a free spot of the stock, measure it and get suggested corrections for steps/mm, the tool diameter or the feed.',
    test: 'Test',
    tests: { dimension: 'Dimension test', feedLadder: 'Feed ladder' },
    testHint: {
      dimension:
        'A square pocket, a square boss and a slot: measure them with calipers to check steps/mm, backlash and the tool diameter.',
      feedLadder:
        "Slots side by side at the tool's feed and stepped percentages: pick the one that cut best for a new preset.",
    } as Record<string, string>,
    tool: 'Tool',
    spotX: 'Centre X',
    spotY: 'Centre Y',
    suggestSpot: 'Suggest a free spot',
    size: 'Size',
    depth: 'Depth',
    vary: 'Vary',
    varies: { feed: 'Feed', stepdown: 'Stepdown' },
    spread: 'Spread ±%',
    steps: 'Steps',
    checking: 'Checking…',
    program: (lines: number, time: string) => `${lines} lines, about ${time}.`,
    previewed: 'Shown in the viewport.',
    travelNotChecked: 'Connect and home to check the soft limits and the work area.',
    finding: 'The program leaves the soft limits or the work area here: move the spot.',
    problems: {
      outsideStock: 'Not on the stock top (2 mm clear of its edges): move the spot.',
      operation: (what: string) => `Overlaps ${what}: move the spot.`,
      earlierCut: 'Overlaps an earlier calibration cut: move the spot.',
      workholding: (message: string) => message,
    },
    invalid: 'Enter a number.',
    run: 'Run calibration cut',
    homeFirst: 'Home the machine first.',
    noMachine: 'Choose a library machine: the results are kept with it.',
    fixFirst: 'Fix the problems above first.',
    confirm: {
      title: 'Run the calibration cut',
      description:
        'The machine cuts the test on the stock at the spot shown. It first waits for the tool and its Z zero. Keep clear of the machine; Stop halts it at once.',
      confirm: 'Run',
    },
    progress: 'Calibration cut',
    running: (done: number, total: number) => `Line ${done} of ${total}`,
    waitTool: 'Install the tool and zero Z, then continue.',
    waitPause: 'The program paused: continue when ready.',
    continue: 'Continue',
    stop: 'Stop',
    stopped: 'The cut was stopped: run it again on a fresh spot.',
    close: 'Close',
    last: (date: string, tool: string) => `Last cut ${date} with ${tool}.`,
    none: 'No calibration cut for this test yet.',
    readings: 'Measured',
    reading: {
      pocketX: 'Pocket X',
      pocketY: 'Pocket Y',
      bossX: 'Boss X',
      bossY: 'Boss Y',
      slot: 'Slot width',
      depth: 'Depth',
    } as Record<string, string>,
    nominal: (size: string, depth: string, unit: string) =>
      `Nominal: ${size} ${unit} square, ${depth} ${unit} deep.`,
    pick: 'Best step',
    stepLabel: (n: number, value: string, percent: number) =>
      `Step ${n}: ${value} (${percent > 0 ? '+' : ''}${percent} %)`,
    save: 'Save results',
    saved: 'Results saved.',
    suggestions: 'Suggestions',
    suggest: {
      ok: 'Every reading is within tolerance: nothing to correct.',
      toolDiameter: (d: string, delta: string, unit: string) =>
        `The tool cuts as Ø ${d} ${unit} (${delta} ${unit} off the library).`,
      stepsPerMm: (axis: string, percent: string) =>
        `${axis} moves ${percent} % off: correct its steps/mm.`,
      stepsNoLine: 'Connect to read the controller value for the exact line.',
      backlash: (axis: string, mm: string, unit: string) =>
        `X and Y differ by ${mm} ${unit} (${axis} wider): check for backlash or a loose belt on ${axis}.`,
      depth: (mm: string, unit: string) =>
        `The depth is ${mm} ${unit} off: check the Z zero and the Z steps/mm.`,
      ladder: (vary: string, value: string, percent: number) =>
        `Set the tool's ${vary} preset to ${value} (${percent > 0 ? '+' : ''}${percent} % of the current).`,
      ladderHint:
        "Presets follow the calculator unless you lock them: edit the tool's preset in the Library.",
    },
    copy: 'Copy',
    copied: (line: string) => `Copied ${line}`,
    applyDiameter: (d: string, unit: string) => `Set library Ø to ${d} ${unit}`,
    applied: (d: string, unit: string) => `Library Ø set to ${d} ${unit}.`,
    undo: 'Undo',
    undone: 'Library Ø restored.',
    noLibraryTool: 'The tool is not from the library: edit its Ø in the plan.',
  },

  /** v0.5 RV10: Map stock surface (docs/modes/run-surface.md). */
  surface: {
    button: 'Map stock surface…',
    title: 'Map stock surface',
    description:
      'Probe a grid of heights on the stock top; a run can then follow the measured surface.',
    steps:
      'Put the bit or probe a few mm above the first point (front left) of the stock top, within the search depth. Map surface probes the points row by row; the heat map fills as each one ends.',
    margin: 'Margin from the edges (mm)',
    layout: 'Points',
    layouts: { count: 'Columns × rows', spacing: 'Spacing' } as Record<'count' | 'spacing', string>,
    cols: 'Columns',
    rows: 'Rows',
    spacing: 'Spacing (mm)',
    clearance: 'Clearance between points (mm)',
    depth: 'Search depth (mm)',
    gridSummary: (
      cols: number,
      rows: number,
      dx: string,
      dy: string,
      unit: string,
      n: number,
      minutes: number,
    ) =>
      `${cols} × ${rows} points, ${dx} × ${dy} ${unit} apart: ${n} to probe, about ${minutes} min.`,
    skipped: (n: number, items: string) =>
      `${n} ${n === 1 ? 'point' : 'points'} skipped under ${items}: filled from their neighbours.`,
    probeHint: {
      zPlate:
        'The probe clip needs a conductive top (aluminium, or a foil on the stock); wood or MDF needs a 3D probe.',
      xyzPlate:
        'The probe clip needs a conductive top (aluminium, or a foil on the stock); wood or MDF needs a 3D probe.',
      tool: 'The bit probes the top: it needs a conductive top (aluminium, or a foil on the stock).',
      '3d': 'The 3D probe touches each point.',
    } as Record<string, string>,
    areaTooSmall: 'The margin leaves no area on the stock top.',
    countRange: (min: number, max: number) => `Columns and rows: ${min} to ${max}.`,
    positive: 'Clearance and search depth must be above 0.',
    allSkipped: 'Every point is under workholding: change the margin or the grid.',
    noPlan: 'Choose a plan: the map is kept with its setup.',
    spindleOn: 'Turn the spindle off first.',
    idleFirst: 'Wait until the machine is idle.',
    run: 'Map surface',
    retry: 'Retry from here',
    stop: 'Stop map',
    close: 'Close',
    stopped: 'Stopped: the points measured so far are kept.',
    failed: (n: number) => `Point ${n} failed: the points before it are kept.`,
    progress: 'Mapping',
    running: (k: number, n: number) => `Point ${k} of ${n}…`,
    result: 'Surface map',
    when: (date: string, probe: string) => `Taken ${date} with the ${probe} probe.`,
    clear: 'Clear map',
    heatLabel: (min: string, max: string, range: string, unit: string, k: number, n: number) =>
      `Surface map: lowest ${min}, highest ${max}, range ${range} ${unit}; ${k} of ${n} points.`,
    range: (range: string, unit: string) => `Range ${range} ${unit}`,
    points: (k: number, n: number) => `${k} of ${n} points`,
    filledNote: 'hatched: filled',
    overLimit: (range: string, limit: string, unit: string) =>
      `The surface varies by ${range} ${unit}, more than the ${limit} ${unit} limit (Settings › Run).`,
    cellValue: (n: number, z: string, unit: string) => `Point ${n}: ${z} ${unit}`,
    cellFilled: (n: number, z: string, unit: string) => `Point ${n}: ${z} ${unit} (filled)`,
    cellMissing: (n: number) => `Point ${n}: not measured`,
    confirm: {
      title: 'Map stock surface',
      description: (n: number) =>
        `The machine probes ${n} points on the stock top, moving between them at the clearance with probe moves. Keep clear of the machine; Stop resets it at once.`,
    },
    follow: 'Follow the surface map',
    followHint: (date: string, range: string, unit: string, k: number) =>
      `The map of ${date}: range ${range} ${unit}, ${k} points. The program's Z follows it.`,
    followed: (dz: string, unit: string) => `The program moves by up to ${dz} ${unit}.`,
    /** v0.5 RV11: the bed map (docs/modes/run-surface.md#the-bed-map-rv11). */
    bed: {
      title: 'Map bed',
      description:
        'Probe a grid of heights on the bed in machine coordinates; it is kept with the machine as the floor for probing and for thin sheet laid on it.',
      steps:
        'Take clamps and fixtures off the bed. Put the bit or probe a few mm above the bed, within the search depth. Map bed probes the points row by row over the work area; the heat map fills as each one ends.',
      run: 'Map bed',
      result: 'Bed map',
      stickout: 'Stickout of what touches (mm)',
      stickoutPositive: 'The stickout must be above 0, or empty.',
      noMachine: 'Choose a library machine: the bed map is kept with it.',
      homeFirst: 'Home the machine first: the bed map is in machine coordinates.',
      unusable: {
        notHomed: 'Home the machine to use the bed map.',
        incomplete: 'The bed map is incomplete: Retry from here or map the bed again.',
        homing:
          'Stale: the homing changed since the map (travel, pull-off or homing direction). Map the bed again.',
        workArea: 'Stale: the work area changed since the map. Map the bed again.',
        repeatability:
          'Stale: a homing repeatability test failed since the map. Fix the homing, then map the bed again.',
      } as Record<string, string>,
      old: (days: number) =>
        `The bed map is ${days} days old: spoilboards move; map the bed again if it was surfaced.`,
      /** DF228: the Machine settings summary's chips; `unusable` and `old` are their (i). */
      unusableShort: {
        notHomed: 'After homing',
        incomplete: 'Incomplete',
      } as Readonly<Record<string, string>>,
      staleShort: 'Stale',
      oldShort: (days: number) => `${days} days old`,
      confirm: {
        title: 'Map bed',
        description: (n: number) =>
          `The machine probes ${n} points on the bed, moving between them at the clearance with probe moves. Keep clear of the machine; Stop resets it at once.`,
      },
      summary: 'Bed map',
      summaryNone: 'none',
      summaryMap: (cols: number, rows: number, range: string, unit: string, date: string) =>
        `${cols} × ${rows}, range ${range} ${unit}, ${date}`,
      floorStickout: (s: string, unit: string) => `; the floor assumes a ${s} ${unit} stickout`,
      open: 'Map bed…',
      clear: 'Clear',
      compensate: 'Compensate with the bed map',
      compensateHint: (date: string, range: string, unit: string) =>
        `For thin sheet laid on the bed: the map of ${date} (range ${range} ${unit}). The program's Z follows the bed.`,
    },
  },
  repeat: {
    button: 'Test homing repeatability…',
    title: 'Homing repeatability',
    description:
      'Home several times and probe the same fixed target after each: the spread shows how well homing returns to the same place.',
    steps: (what: string) =>
      `Fix ${what} on the bed where nothing will move it. Jog the tool a few mm above it, then press Use this position. Each cycle homes, moves above the target at the top, comes down with a probe move and probes it.`,
    target: {
      zPlate: 'the touch plate',
      xyzPlate: 'the XYZ corner plate (probed on its front-left corner)',
      tool: 'a metal block with a square front-left corner (the bit probes it)',
      '3d': 'a block with a square front-left corner (the 3D probe touches it)',
    } as Record<string, string>,
    useHere: 'Use this position',
    start: (x: string, y: string, z: string, unit: string) =>
      `Start: X ${x} Y ${y} Z ${z} ${unit} (machine)`,
    noStart: 'No start yet.',
    cycles: 'Homings',
    run: 'Start test',
    checkSteps: 'Check for lost steps',
    checkHint:
      'After a run, probe the target once without homing: a drift from the test shows lost steps.',
    homeFirst: 'Home the machine first.',
    idleFirst: 'Wait until the machine is idle.',
    noMachine: 'Choose a library machine: the result is kept with it.',
    spindleOn: 'Turn the spindle off first.',
    confirm: {
      title: 'Test homing repeatability',
      description: (n: number) =>
        `The machine homes ${n} times and probes the target after each, moving above it at the top and down with a probe move. Keep clear of the machine; Stop resets it at once.`,
      confirm: 'Start test',
    },
    running: (n: number, of: number, phase: string) =>
      `Cycle ${n} of ${of}: ${phase === 'home' ? 'homing' : 'probing'}`,
    progress: 'Repeatability test',
    stop: 'Stop test',
    stopped: 'The test was stopped.',
    result: 'Result',
    columns: { axis: 'Axis', spread: 'Spread', stdDev: 'Std dev', mean: 'Mean (machine)' },
    pass: (threshold: string, unit: string) => `Pass: every spread under ${threshold} ${unit}.`,
    fail: (threshold: string, unit: string) =>
      `Over ${threshold} ${unit}: check the homing switches and their mounts, the pull-off and the homing feeds ($24, $25), then test again.`,
    when: (date: string, n: number) => `Tested ${date}, ${n} homings.`,
    drift: 'Drift since the test',
    driftAxis: (axis: string, mm: string, unit: string) => `${axis} ${mm} ${unit}`,
    driftOk: (threshold: string, unit: string) => `No lost steps (under ${threshold} ${unit}).`,
    driftBad: 'Steps were lost: the position is off by the drift. Home before the next job.',
    summary: 'Homing repeatability',
    summaryNone: 'Not tested',
    summaryPass: (worst: string, unit: string, date: string) => `Pass, ${worst} ${unit} (${date})`,
    summaryFail: (worst: string, unit: string, date: string) => `Over, ${worst} ${unit} (${date})`,
    open: 'Test…',
    close: 'Close',
  },

  /** v0.5 RV7: the Work area dialog (docs/modes/run.md#work-area-rv7). */
  workArea: {
    button: 'Work area…',
    title: 'Work area',
    description:
      'Find the far ends of the axes from the stop switches; moves stay inside them less the margin, the controller’s soft limits the outer bound.',
    homeFirst: 'Home the machine first: marks are machine coordinates.',
    noMachine: 'Choose a library machine: the work area is saved with it.',
    idleFirst: 'Wait until the machine is idle.',
    unmarked: '—',
    /** Hardening DF268: the area the dialog keeps (margin, Clear). */
    area: 'Work area',
    margin: 'Margin',
    marginHint:
      'Kept inside every marked end: jogs, Go to and probing stop this far before a mark.',
    marginTooWide: (axis: string) =>
      `The margin is wider than half the marked ${axis} span: nothing can move on ${axis}.`,
    clear: 'Clear work area',
    saved: (what: string) => `${what} saved.`,
    cleared: 'Work area cleared.',
    /** A `$13n` line's (i) (Q219; Apply… writes it, DF266). */
    lower: (axis: string, reach: string, travel: string, setting: string, unit: string) =>
      `The ${axis} far mark is ${reach} ${unit} from the homing switch; the controller allows ${travel} ${unit} (${setting}). Set ${setting} to it to make the soft limits stop there too.`,
    raise: (axis: string, reach: string, travel: string, setting: string, unit: string) =>
      `The machine reaches ${reach} ${unit} in ${axis}; the controller allows ${travel} ${unit} (${setting}). Raise ${setting} to use it.`,
    copy: (line: string) => `Copy ${line}`,
    copied: (line: string) => `${line} copied to the clipboard.`,
    copyFailed: 'Could not copy to the clipboard.',
    close: 'Close',
    /** Hardening DF268: the per-axis table, closed under Details. */
    details: {
      summary: 'Details',
      hint: 'Per axis: the controller’s travel ($13n), the area DFYOM keeps (the marks less the margin, else the travel), the far mark and, after a calibration, the distance between the switches and where the far switch is (machine coordinates).',
      table: 'Work area per axis',
      columns: {
        axis: 'Axis',
        travel: 'Controller',
        area: 'Work area',
        far: 'Far mark',
        between: 'Between the switches',
        switch: 'Far switch',
      },
    },
    /** Hardening DF266: Apply the `$13n` travel to the library machine and the controller. */
    apply: {
      label: 'Controller travel differs',
      open: 'Apply…',
      title: 'Apply the travel?',
      description:
        'The travel between the switches, as the controller’s $13n and the library machine’s travel.',
      row: (setting: string, axis: string, travel: string, reach: string, unit: string) =>
        `${setting} ${axis} ${travel} → ${reach} ${unit}`,
      toLibrary: 'Library machine',
      toController: 'Controller',
      notConnected: 'not connected',
      confirm: 'Apply',
      controllerDone: (written: number, failed: number) =>
        failed === 0
          ? `Controller: ${written} written`
          : `Controller: ${written} written, ${failed} failed`,
      notInLibrary: (settings: string) => `Not in the library: ${settings}`,
      libraryDone: 'Library machine updated',
    },
    /** Hardening DF221: Work area calibration (docs/modes/run.md#work-area-calibration-df221). */
    calibrate: {
      heading: 'Calibrate between the stop switches',
      /** DF268: the heading's (i), the whole method (no sentences on screen). */
      headingHint:
        'With a stop switch at both ends of an axis, DFYOM finds the far one and saves it as the far mark. Hard and soft limits are off meanwhile ($20=0, $21=0) and written back after, also after a Stop, an alarm or an error. Each axis: touch the homing switch; out to 10 % of the travel (at least 10 mm) short of where the far switch should be (the smaller of $13n and the library travel), no faster than stops within 3 mm; on at the homing feed to the switch, back off, slowly onto it again (the measure); a rapid back, slowly onto the homing switch (lost steps show here). The next of X and Y seeks toward its own far switch while the current one comes back. A switch nearer than expected is met on the way out, passed by at most 3 mm; one further is searched up to 1.1 × the larger travel + 10 mm. Z moves alone, X and Y only with Z at the top.',
      axes: 'Axes to calibrate',
      axis: (axis: string) => axis,
      zLabel: 'Z',
      zHint:
        'Only for a Z with a bottom switch. Z goes down to it and back to the top before X and Y move.',
      /** DF268: Z only after both are ticked. */
      zPreconditions: 'Before calibrating Z',
      toolOut: 'Tool removed',
      toolOutHint:
        'Take the bit out of the collet: Z goes all the way down to its bottom switch, and a bit would hit the bed or the spoilboard.',
      bedClear: 'Clear below the spindle',
      bedClearHint:
        'Nothing on the bed under the spindle at the bottom of Z: no stock, clamps, probe or tool setter in its path.',
      zToolFirst: 'Tick Tool removed to calibrate Z.',
      zClearFirst: 'Tick Clear below the spindle to calibrate Z.',
      start: 'Calibrate…',
      confirmTitle: 'Calibrate the work area?',
      confirm: (axes: string, z: boolean) =>
        `The machine moves ${axes} from end to end: out to the far stop switch, slowly onto it, and back at rapid speed. Keep clear of the machine and keep a hand on the emergency stop. DFYOM turns hard and soft limits off ($20=0, $21=0) for the calibration and back on afterwards, also after a Stop or an error.${z ? ' Take the tool out first.' : ''}`,
      confirmLabel: 'Calibrate',
      stop: 'Stop calibration',
      steps: {
        settings: 'Turning hard and soft limits off',
        raise: 'Raising Z to the top',
        home: 'Finding the homing switch',
        far: 'Seeking the far switch',
        back: 'Back to the homing switch',
        restore: 'Turning hard and soft limits back on',
      } as Record<string, string>,
      progress: (step: string, axis: string | undefined) =>
        axis === undefined ? `${step}…` : `${axis}: ${step.toLowerCase()}…`,
      stopped: 'Calibration stopped. Hard and soft limits are back as before.',
      /** DF239: an alarm or error ended it, the settings written back. */
      settingsBack: 'Hard and soft limits are back as before.',
      notRestored:
        'Hard and soft limits are still off. Nothing moves until they are back: DFYOM writes them as soon as the controller answers, also after a new connection.',
      restored: (lines: string) =>
        `Restored ${lines}: an interrupted work area calibration had turned them off.`,
      pending: (lines: string, date: string) =>
        `Not written back: ${lines} (a work area calibration interrupted on ${date} left them changed).`,
      writeBack: (lines: string) => `Write ${lines}`,
      /** DF1680: below the Connection row, until they are written or kept. */
      limitsOff: 'Limits still off',
      limitsOffHint:
        'A work area calibration was cut short with soft and hard limits off. Nothing moves until they are written back; DFYOM does that itself when it knows the controller. Keep them off if this is another machine.',
      limitsRestore: 'Restore',
      limitsKeep: 'Keep off',
      /** DF1682: off in the controller, on before; nothing waits for it. */
      limitsFound: 'Limits are off',
      limitsFoundHint:
        'These limits are off in the controller. They were on at the last connection, or the machine in the library has them on. With soft limits off GRBL does not stop a move past the travel; with hard limits off the switches do not stop one. Turn on writes them to the controller. Keep off leaves it as it is and does not ask again for this controller.',
      limitsFoundNames: { '20': 'Soft limits ($20)', '21': 'Hard limits ($21)' },
      limitsTurnOn: 'Turn on',
      limitsNotOn: (line: string, reason: string | undefined) =>
        `${line} was not written${reason === undefined ? '' : `: ${reason}`}`,
      result: 'Calibration result',
      /** DF268: one line per axis: the travel between the switches. */
      resultLine: (axis: string, travel: string, unit: string) => `${axis} ${travel} ${unit}`,
      lostSteps: (axis: string, shift: string, unit: string) =>
        `${axis} came back ${shift} ${unit} off its home switch: it lost steps on the way. Check belts, pulleys and the feed, home again and calibrate again.`,
      unverified: 'Home the machine before a run: its position is unverified.',
      save: 'Save to the machine in the library',
      savedShort: 'Saved',
      saved: 'The far marks were saved to the library machine.',
      nothingToSave: 'No axis can be saved: every calibrated axis lost steps.',
    },
  },

  /** DF172 OT1: Trace outline (docs/modes/run-tool-setter-outline.md#r3--trace-outline-in-the-pre-flight). */
  outlineTrace: {
    /** DF649: "job" tells it from Scratch outline's stock / part outline and its Trace first. */
    button: 'Trace job outline…',
    title: 'Trace job outline',
    description:
      'Trace where the job cuts, spindle off, at a height above the stock top, to see where it lands on the stock.',
    shape: 'Shape',
    hull: 'Hull',
    rect: 'Rectangle',
    height: 'Height above the stock top',
    heightHint:
      'The tool tip runs this far above the stock top of the current work zero (at least 2 mm), capped at the machine top.',
    tooLow: (min: string, unit: string) => `At least ${min} ${unit} above the stock top.`,
    centre: (radius: string, unit: string) =>
      `The bit’s centre follows the outermost cut; the cut reaches one bit radius (${radius} ${unit}) further.`,
    centreNoRadius:
      'The bit’s centre follows the outermost cut; the cut reaches one bit radius further.',
    corners: 'Corners',
    length: 'Length',
    feed: 'Feed',
    steps: 'Steps',
    stepAround: (corners: number, length: string, unit: string) =>
      `Around the outline, ${corners} corners, ${length} ${unit}`,
    stepStart: (x: string, y: string) => `To the start corner X ${x} Y ${y}`,
    go: 'Go',
    again: 'Trace again',
    back: 'Back to Start run?',
    close: 'Close',
    done: 'Back at the start: the trace is done.',
    stopped: (x: string, y: string, z: string) =>
      `Stopped at X ${x} Y ${y} Z ${z} (work). Go starts again from the nearest corner.`,
    noZero: 'Set the work zero first: the outline is placed from it.',
    noCuts: 'The program has no cutting moves.',
    /** DF172 OT2: the 3D view's chip at the trace's first corner. */
    startMarker: 'Trace start',
    /** DF172 OT2: the navigator's Probing tab entry (RQ9). */
    checking: 'Checking the program…',
    noProgram: 'Choose a plan setup or load a file first.',
    checkFailed: (message: string) => `The program check failed: ${message}`,
  },

  checkAlign: {
    button: 'Check alignment…',
    zeroFirst: 'Set the X/Y zero first: the stops are where the plan puts the stock.',
    title: 'Check alignment',
    description:
      'Move the bit around the stock at a gap to see whether it is square to the axes, or measure an edge with the probe.',
    view: 'Check',
    pointer: 'Pointer',
    measure: 'Measure',
    stockPlan: (l: string, w: string, unit: string, setup: string) =>
      `Stock ${l} × ${w} ${unit}, from ${setup}.`,
    noPlan: 'No plan: enter the stock and where the work zero is on it.',
    length: 'Length (X)',
    width: 'Width (Y)',
    zeroAt: 'Work zero at',
    zeroCorners: {
      '-1,-1': 'Front left',
      '1,-1': 'Front right',
      '1,1': 'Back right',
      '-1,1': 'Back left',
    } as Record<string, string>,
    pattern: 'Pattern',
    patterns: { corners: 'Corners', edges: 'Edges', perimeter: 'Perimeter', both: 'Both' },
    gap: 'Gap',
    gapHint: 'The bit’s axis this far outside each stock edge.',
    height: 'Height',
    heightHint: 'The tip this far above the stock top; below 0 it passes beside the edge.',
    pointerSteps: (gap: string, height: string, unit: string) =>
      `The bit’s axis stops ${gap} ${unit} outside the stock’s edges, the tip ${height} ${unit} ${height.startsWith('-') ? 'below' : 'above'} the top. Compare the gap between the bit and the edge at each stop: where it differs, the stock is turned. Move the stock, not the program, then set the X/Y zero again.`,
    spindleOff: 'The spindle must be off. The machine moves only when you press a button.',
    traceFeed: (feed: string, unit: string) =>
      `Along the stock at ${feed} ${unit}; to the first stop at the jog feed, raised to the safe height first.`,
    stops: 'Stops',
    corners: {
      '-1,-1': 'Front left corner',
      '1,-1': 'Front right corner',
      '1,1': 'Back right corner',
      '-1,1': 'Back left corner',
    } as Record<string, string>,
    edges: {
      'y-1': 'Front edge',
      y1: 'Back edge',
      'x-1': 'Left edge',
      x1: 'Right edge',
    } as Record<string, string>,
    ends: {
      y: { '-1': 'left end', '1': 'right end' },
      x: { '-1': 'front end', '1': 'back end' },
    } as Record<'x' | 'y', Record<string, string>>,
    stopAt: (x: string, y: string) => `X ${x} Y ${y}`,
    start: 'Go to the first stop',
    startTrace: 'Start the trace',
    next: 'Next',
    previous: 'Previous',
    continue: 'Continue',
    again: 'Trace again',
    moving: (name: string) => `Moving to the ${name}…`,
    at: (name: string, n: number, total: number) =>
      `At the ${name} (${n} of ${total}). Look at the gap to the stock edge.`,
    traceDone: 'Back at the start: the trace is done.',
    travel: 'A stop lies outside the machine’s travel: check the zero, or make the gap smaller.',
    stopped: (x: string, y: string, z: string, unit: string) =>
      `Stopped at X ${x} Y ${y} Z ${z} ${unit} (work).`,
    problem: {
      belowBottom: 'The height is below the stock’s bottom.',
      sideTouches: (min: string, unit: string) =>
        `Below the top the bit’s side would touch the edge: make the gap at least ${min} ${unit}.`,
      negativeGap: 'The gap cannot be negative.',
      invalid: 'Enter valid sizes.',
    },
    edge: 'Edge',
    measureEdges: {
      'y-1': 'Front edge (Y−)',
      y1: 'Back edge (Y+)',
      'x-1': 'Left edge (X−)',
      x1: 'Right edge (X+)',
    } as Record<string, string>,
    measureNo:
      'Measure touches the edge at two points: it needs the bit on a conductive stock or a 3D probe (Machine settings, Probe). Use the pointer to check by eye.',
    measureSteps: (edge: string, kind: 'tool' | '3d', between: string, unit: string) =>
      kind === 'tool'
        ? `Put the clip on the bit and on the stock (it must conduct). It probes the ${edge} at two points ${between} ${unit} apart: Z on the top, then the edge from outside, at each.`
        : `It probes the ${edge} with the 3D probe at two points ${between} ${unit} apart: Z on the top, then the edge from outside, at each.`,
    measureGo: 'Measure',
    measuring: (n: number) => `Probing point ${n} of 2…`,
    measureFailed: 'Measure stopped: nothing was measured. The message above says why.',
    points: 'Probed',
    point: (
      n: number,
      edgeAxis: string,
      value: string,
      alongAxis: string,
      along: string,
      pm: string,
      unit: string,
    ) => `${n} · ${edgeAxis} ${value} ± ${pm} ${unit} at ${alongAxis} ${along} (machine)`,
    angle: (deg: string, pm: string, ccw: boolean) =>
      `Turned ${deg}° ${ccw ? 'counter-clockwise' : 'clockwise'} (± ${pm}°).`,
    square: (tol: string, unit: string) =>
      `Square: the far end is within ${tol} ${unit} of the near one.`,
    nudge: (keep: string, move: string, mm: string, unit: string, toward: string) =>
      `Keep the ${keep} where it is and move the ${move} ${mm} ${unit} toward ${toward}.`,
    after:
      'Then set the X/Y zero again and measure once more. Nothing was written: the program is not rotated.',
    again2: 'Measure again',
    close: 'Close',
    gate: {
      invalid: 'Enter a valid Ø.',
    },
  },

  /** DF69: "Move to touch-off spot" at a tool change (docs/modes/z-reference.md#dfyom-run). */
  touchOff: {
    button: 'Move to touch-off spot',
    confirmTitle: 'Move to the touch-off spot?',
    confirmDescription: (spot: string, surface: string) =>
      `The spindle must be off. The bit rises to the clearance height if it is lower, then moves to ${spot} over ${surface === '' ? 'the stock top' : surface}. A longer new tool sits lower than the last one: check that it clears the part.`,
    confirm: 'Move',
  },

  /**
   * Hardening DF172 TS2: the tool setter in the tool-change dialog and the navigator's Probing tab
   * (docs/modes/run-tool-setter-outline.md#ui-sketch).
   */
  toolSetter: {
    title: 'Tool setter',
    region: 'Tool setter',
    /** DF228 RL5: the row's active (i). */
    info: 'A plate fixed on the bed. Measure it once with a bit zeroed on the stock; after a tool change the new bit touches it and gets the same Z0 back (setter 8 mm below the stock top: Z0 is 8 mm above that touch).',
    /** The reference line. */
    reference: (below: string, unit: string, setup: string | undefined, time: string) =>
      `Setter: ${below} ${unit} below the stock top${setup === undefined ? '' : ` · ${setup}`} · ${time}`,
    referenceAbove: (above: string, unit: string, setup: string | undefined, time: string) =>
      `Setter: ${above} ${unit} above the stock top${setup === undefined ? '' : ` · ${setup}`} · ${time}`,
    none: 'No setter reference',
    /** DF228 RL4: a stale reference's chip; `stale` is its (i). */
    staleShort: 'Measure again',
    stale: {
      zeroChanged:
        'Z zero changed after the setter reference was measured: measure the reference again.',
      setupChanged: 'The setter reference belongs to another setup: measure it again.',
      drift:
        'The setter read off the reference (has the plate moved?): measure the reference again with Z zeroed on the stock.',
    },
    measure: 'Measure on the setter',
    check: 'Check on the setter',
    rezero: 'Re-zero on the setter',
    clear: 'Clear',
    /**
     * TS3 (RQ5 (a)): a reference kept from an earlier connection or the run journal, offered while
     * G54 Z is unchanged: the chip, its (i) and the button.
     */
    keptShort: 'Kept',
    kept: (time: string) =>
      `Use the setter reference from ${time}? The plate must not have moved, and Z zero is unchanged since.`,
    useKept: 'Use kept reference',
    /** The Probing row's button (outside the tool-change dialog). */
    measureLong: 'Measure on the tool setter',
    /** What Measure needs: the zero belongs to the tool in the spindle. */
    measureNote:
      'Measures the tool in the spindle with the current Z zero: before you take it out, or right after Probe Z or Set Z zero on the stock.',
    /** The steps under a button (the press is the confirmation). */
    steps: 'Steps',
    stepUp: (z: string) => `Up to machine Z ${z}`,
    stepTo: (x: string, y: string) => `To the setter X ${x} Y ${y}`,
    stepProbe: (z: string) => `Probe down at most to Z ${z}`,
    stepProbeTravel: 'Probe down, at most to the bottom of the Z travel',
    stepBack: 'Back to where the move started',
    stepsLabel: (n: number, text: string) => `${n} · ${text}`,
    plate: 'The plate must lie at the setter, the clip on the bit, the spindle off.',
    /** The seek bound, stated before the press (RQ4). */
    bound: (z: string, below: string, unit: string) =>
      `The bit moves down at most to machine Z ${z}, ${below} ${unit} below the lowest contact on the setter.`,
    boundFirst: (z: string, unit: string) =>
      `First contact on the setter in this connection: the bit moves down at most to machine Z ${z} ${unit} (the Z travel and work area; the host also stops 1 mm above a mapped bed).`,
    /** DF221: until Z's far side is marked (RQ4 (a)). */
    calibrateZ:
      'Calibrate the Z work area first: a missed probe would otherwise run into the Z bottom switch.',
    notHomed: 'Home the machine first: the tool setter is a machine position.',
    notIdle: 'The machine must be Idle to take its position.',
    spindleOn: 'Stop the spindle first.',
    busy: 'The tool setter is busy.',
    noReference: 'No setter reference: measure one with Z zeroed on the stock.',
    /** `setterOnStock`: the plate around the spot overlaps the stock at the live zero. */
    onStock:
      'The setter spot lies on the stock at the current work zero: the plate on the stock is not a setter. Move it off the stock and set the spot again.',
    onStockAnyway: 'Go anyway (the stock is not where the plan says)',
    /** While the button's sequence runs. */
    moving: 'Moving to the tool setter…',
    probing: 'Probing on the tool setter…',
    returning: 'Back to where the move started…',
    stopped: 'Stopped before the setter: nothing was probed.',
    /** Outcomes (role="status"). */
    measured: (below: string, unit: string) =>
      `Setter reference measured: ${below} ${unit} below the stock top.`,
    checked: (off: string, unit: string) =>
      `Setter reference checked: ${off} ${unit} off, updated.`,
    drift: (off: string, unit: string) =>
      `The setter reads ${off} ${unit} off the reference: has the plate moved? Measure the reference again with Z zeroed on the stock.`,
    rezeroed: (surface: string) => `Z set on the setter for ${surface}.`,
    stockTop: 'the stock top',
    /** The missed-probe line (as M4). */
    missed: (x: string, y: string) =>
      `No contact on the tool setter (Alarm 5): is the plate at machine X ${x} Y ${y} and the clip on the bit? Unlock, then try again.`,
    /** Below the setter block: today's touch-off on the surface. */
    fallback: 'Or touch off on the surface',
    /** The 3D disc's label. */
    disc: 'Tool setter',
    /** DF228: the Probing tab's chips; the sentences above are their (i). */
    short: {
      busy: 'Busy',
      moving: 'Moving',
      stopped: 'Stopped',
      measured: 'Measured',
      checked: 'Checked',
      drift: 'Plate moved?',
      rezeroed: 'Z set',
      missed: 'No contact',
    },
  },

  /**
   * The gCode panel (DF84, docs/modes/run.md#gcode-panel-df84), the dock's gCode tab since
   * hardening DF228 RL1 (docs/modes/run-layout.md#38-auto-reveal-and-run-time-behaviour).
   */
  gcode: {
    title: 'gCode',
    list: 'Program lines',
    /** DF228 RL1: the dock strip's place of the hidden tab (a status; its button shows the tab). */
    summary: 'gCode place',
    summaryHint: 'Show the gCode tab',
    /** The list's description (visually hidden, DF228). */
    legendDescription:
      'Muted lines have run. The highlighted line is the one the machine executes (estimated). A filled mark: acknowledged by the controller, waiting in its planner; a hollow mark: sent, not yet acknowledged.',
    follow: 'Follow',
    followHint: 'Keep the executing line in view. Scrolling the list turns it off.',
    // DF228: labels, not sentences (docs/conventions/ui.md#labels-not-sentences-df228)
    empty: 'No program',
    loading: 'Loading the program…',
    gone: 'Program no longer kept',
    line: (n: number, total: number) =>
      `Line ${n.toLocaleString('en-GB')} / ${total.toLocaleString('en-GB')}`,
    lines: (total: number) => `${total.toLocaleString('en-GB')} lines`,
    /** DF129 RC3: the pre-flight's start line, the skipped lines and the lead-in. */
    startLegendDescription:
      'Muted lines are skipped. The highlighted line is where the run starts, after its lead-in.',
    startLine: (n: number) => `Starts at line ${n.toLocaleString('en-GB')}`,
    startFromHere: 'Start from here…',
    rowMenu: (n: number) => `Line ${n.toLocaleString('en-GB')}`,
    /** DF129 RC6: an interrupted run's range of lines. */
    interruptedLegendDescription:
      'Muted lines had run. The highlighted lines are where the run was interrupted; a hollow mark: sent, the controller may have run it too.',
    interruptedAt: (from: number, to: number) =>
      from === to
        ? `Interrupted at line ${from.toLocaleString('en-GB')}`
        : `Interrupted at lines ${from.toLocaleString('en-GB')}–${to.toLocaleString('en-GB')}`,
    /**
     * Hardening DF225 U1 (docs/modes/run.md#gcode-panel-df84): each moving line's role, after the
     * line number, and the executing line's in the header ("Ramping into pocket1").
     */
    roleLegendDescription:
      'The word after a line number is what the move is for: cut, plunge, ramp, lead-in, lead-out, link, approach, retract, traverse or drill.',
    role: {
      cut: 'cut',
      plunge: 'plunge',
      ramp: 'ramp',
      leadIn: 'lead-in',
      leadOut: 'lead-out',
      link: 'link',
      approach: 'approach',
      retract: 'retract',
      traverse: 'traverse',
      drill: 'drill',
    } satisfies Record<MoveRole, string>,
    /** `air`: an air pass plunges into nothing and cuts nothing, whatever the line's role. */
    doing: (role: MoveRole, op: string | undefined, air = false): string => {
      if (air) return op === undefined || op === '' ? 'Air pass' : `Air pass · ${op}`
      const [alone, into] = DOING[role]
      return op === undefined || op === '' ? alone : `${into} ${op}`
    },
  },

  /**
   * DF129 RC3: the pre-flight's "Start at" (docs/modes/run-recovery.md#start-from-a-line): where
   * the program starts, the lead-in that brings the tool there, and the findings of a chosen line.
   */
  startAt: {
    label: 'Start at',
    beginning: 'Beginning',
    chooseLine: 'Choose a line…',
    lineField: 'Line',
    lineHint: (total: number) =>
      `1 to ${total.toLocaleString('en-GB')}. Press Enter to check the line.`,
    loading: 'Reading the program…',
    noPoints: 'No resume points found in this program: choose a line.',
    /** An option of the select: an operation's first pass, or a later pass. */
    operationStart: (line: number) => `Operation start · line ${line.toLocaleString('en-GB')}`,
    pass: (k: number, line: number) => `Pass ${k} · line ${line.toLocaleString('en-GB')}`,
    /** DF1222: inside the pass, a few seconds of cutting before the stop. */
    near: (line: number) => `Near where it stopped · line ${line.toLocaleString('en-GB')}`,
    stopNear: (label: string, at: number, stop: number) =>
      `Inside ${label} (line ${at.toLocaleString('en-GB')}), ${(stop - at).toLocaleString('en-GB')} lines before where it stopped (line ${stop.toLocaleString('en-GB')}).`,
    /** DF248: an option with its place (pass, operation, copy) before the step and line. */
    placed: (where: string, step: string) => `${where} · ${step}`,
    copy: (n: number, count: number) => `copy ${n}/${count}`,
    beforeOperations: 'Before the first operation',
    skipped: (from: number) =>
      from <= 2
        ? 'Line 1 is skipped.'
        : `Lines 1–${(from - 1).toLocaleString('en-GB')} are skipped: the machine runs from line ${from.toLocaleString('en-GB')} on.`,
    snapped: (asked: number, at: number) =>
      `Line ${asked.toLocaleString('en-GB')} is not a resume point: the run starts at the pass start on line ${at.toLocaleString('en-GB')} before it.`,
    useAnyway: (n: number) => `Start at line ${n.toLocaleString('en-GB')} anyway`,
    notAPoint: (n: number) =>
      `Line ${n.toLocaleString('en-GB')} is not an operation or pass start. Read what the lead-in does there.`,
    usePoint: (n: number, where: 'before' | 'after') =>
      `Use line ${n.toLocaleString('en-GB')} (resume point ${where})`,
    checking: 'Checking the start…',
    failed: 'Cannot start at this line',
    leadIn: 'Lead-in',
    leadInIntro: 'Before the program, the machine runs these steps:',
    leadInCode: 'Show the lead-in gCode',
    /** Q167: every lead-in waits at the tool. */
    toolWaitTitle: (n: number, name: string) => `The run first waits at tool ${n}: ${name}`,
    toolWaitText: (surface: string | undefined) =>
      `Nothing cuts before you continue: check or change the bit, set Z zero${zeroPlace(surface)} (Probe Z or Set Z zero here), then Continue.`,
    steps: {
      retract: 'Spindle and coolant off, then straight up to the tool-change height.',
      toolWait: (n: number, surface: string | undefined) => {
        const on = zeroPlace(surface)
        return `Waits at tool ${n} (the tool-change dialog)${on === '' ? '' : `: set Z zero${on}`}.`
      },
      coolant: (flood: boolean) => (flood ? 'Coolant on (flood).' : 'Coolant on (mist).'),
      spindle: (rpm: string, ccw: boolean, dwell: string | undefined) =>
        `Spindle on at ${rpm} rpm${ccw ? ' (counter-clockwise)' : ''}${dwell === undefined ? '.' : `, then waits ${dwell} s for it to spin up.`}`,
      spindleManual: (rpm: string) => `Pauses: start the spindle by hand at ${rpm} rpm.`,
      moveXY: (x: string, y: string, unit: string) => `Rapid to X ${x} Y ${y} ${unit} at the top.`,
      approach: (z: string, unit: string) => `Rapid down to Z ${z} ${unit}.`,
      plunge: (z: string, unit: string, feed: string | undefined) =>
        feed === undefined
          ? `Down to Z ${z} ${unit}.`
          : `Plunges to Z ${z} ${unit} at ${feed} ${unit}/min.`,
      program: (line: number) => `Runs the program from line ${line.toLocaleString('en-GB')}.`,
      /** DF226 RO5 "Stop after": the program up to the operation's end, then the lead-out. */
      programUntil: (line: number, label: string) =>
        `Runs the program from line ${line.toLocaleString('en-GB')} to the end of ${label}.`,
      leadOut:
        'Then straight up to the tool-change height, spindle and coolant off, and the program ends.',
    },
    /** DF226 RO5: what runs after the operation the start is in (OQ9). */
    then: 'Then',
    thisOperation: 'this operation',
    thenStopAfter: (label: string) => `Stop after ${label}`,
    thenContinue: 'Continue with the program',
    thenStopHint: (label: string) =>
      `The run ends at the end of ${label}: the tool rises to the tool-change height and the spindle stops. Later operations do not run.`,
    thenContinueHint: 'The rest of the program runs after it.',
    /**
     * DF226 RO5: "Resume from where it stopped…": the start chosen for the stop line (a pass start at
     * or before it, or the operation's start when it stopped on the way to its first pass); `inside`: a
     * line that starts no pass, as the stop line itself mostly is (DF1551).
     */
    stopSnapped: (label: string, pass: number, at: number, stop: number, inside: boolean) =>
      `${inside ? 'Inside' : 'From the start of'} ${pass <= 1 ? '' : `pass ${pass} of `}${label} (line ${at.toLocaleString('en-GB')})` +
      (at === stop
        ? ', where it stopped.'
        : at < stop
          ? `, ${(stop - at).toLocaleString('en-GB')} ${stop - at === 1 ? 'line' : 'lines'} before where it stopped (line ${stop.toLocaleString('en-GB')}).`
          : `: it stopped on the way to it (line ${stop.toLocaleString('en-GB')}).`),
    stopLineAnyway: (n: number) => `Start at line ${n.toLocaleString('en-GB')} where it stopped`,
    /** The program changed since the stop: the stop line means another line now. */
    stopChanged: (label: string) =>
      `The plan changed since the stop: resume ${label} from its start instead.`,
    stopChangedFile: 'The file changed since the stop: its stop line may point elsewhere now.',
    stopChangedAction: (label: string) => `Resume ${label} from its start…`,
    findings: {
      inMaterial: (z: string, unit: string) =>
        `The line starts in the material at Z ${z} ${unit}: the bit plunges straight into the cut. Fine for an end mill that cuts at its centre; a V-bit or a drill-style plunge may not be.`,
      ramp: (helix: boolean, from: number) =>
        `This line is part of ${helix ? 'a helical entry' : 'a ramp'}; starting here plunges straight down. Start at its first line (line ${from.toLocaleString('en-GB')}) instead.`,
      rampAction: (from: number) => `Start at line ${from.toLocaleString('en-GB')}`,
      incremental: 'This part of the program moves incrementally (G91).',
    },
    startAtLine: (n: number) => `Start at line ${n.toLocaleString('en-GB')}`,
    startMachineAtLine: (n: number) => `Start on the machine at line ${n.toLocaleString('en-GB')}`,
    /** The tool-change dialog of a lead-in. */
    waitNote:
      'This is the start’s tool wait: check the bit is intact and tight, set Z zero, then continue. The spindle starts and the machine moves to the start line after it.',
  },

  /** DF972: the tools of the chosen setup (docs/modes/run-layout.md#tools-of-the-setup-df972). */
  toolList: {
    title: 'Tools',
    /** "Ø6 mm", `Ø0.125"`: the decimals of the program's header. */
    diameter: (mm: number, units: UnitSystem) =>
      units === 'mm' ? `Ø${formatNumber(mm, 3)} mm` : `Ø${formatNumber(mm / 25.4, 4)}"`,
    inSpindle: 'In spindle',
  },

  /** DF1675: Z0 confirmed for the current tool (docs/modes/run.md#z0-confirmed-df1675). */
  zConfirm: {
    confirm: 'Confirm Z0',
    confirmed: 'Z0 confirmed',
    takeBack: 'Take back Z0 confirmed',
    /** What is missing first, by `zRefusal`. */
    why: {
      busy: 'When idle or at a tool change',
      home: 'Home first',
      toolUnknown: 'This tool is not known to be in the spindle',
      zeroUnset: 'Set Z zero first',
      surfaceUnknown: 'Set Z zero again: its surface is not known',
      workOffset: 'The controller counts from another zero',
      laser: 'The laser is in use',
    },
  },

  /** Feed, spindle and rapid overrides (docs/modes/run-machine.md#overrides-m6). */
  overrides: {
    title: 'Overrides',
    feed: 'Feed',
    spindle: 'Spindle',
    /** DF234 LZ4: the same override while the laser is the head (run-laser.md#laser-steps). */
    laserPower: 'Power',
    capLaserHint: 'In laser mode it scales the power of the marks, at most 100 %.',
    rapids: 'Rapids',
    minus: '−10 %',
    plus: '+10 %',
    reset: 'Reset',
    minusLabel: (what: string) => `Decrease ${what.toLowerCase()} override by 10 %`,
    plusLabel: (what: string) => `Increase ${what.toLowerCase()} override by 10 %`,
    resetLabel: (what: string) => `Reset ${what.toLowerCase()} override to 100 %`,
    percent: (v: number) => `${Math.round(v)} %`,
    unknown: '–',
    /** DF229 HL4: the group's and rows' (i)s are `runTips.overrides`, `.feedOverride`, `.spindleOverride`, `.rapidOverride`. */
    /** DF228 RL4: the cap and floor as labels; the sentences below are their (i). */
    maxShort: (max: number) => `Max ${max} %`,
    minShort: (min: number) => `Min ${min} %`,
    noOverride: 'No override',
    /** DF85: the slider per row. */
    sliderLabel: (what: string) => `${what} override`,
    /** The effective value next to the percent while a run streams. */
    effectiveFeed: (value: string, units: string) => `F ${value} ${units}`,
    effectiveSpindle: (rpm: number) => `S ${rpm.toFixed(0)} rpm`,
    spindleOff: 'Spindle off',
    valueText: (pct: number, effective: string | undefined) =>
      effective === undefined ? `${pct} %` : `${pct} %, ${effective}`,
    capFeedHint: (max: number, value: string, units: string) =>
      `Up to ${max} %: the machine's max feed is ${value} ${units}.`,
    capSpindleHint: (max: number, rpm: number) =>
      `Up to ${max} %: the machine's max spindle speed is ${rpm.toFixed(0)} rpm.`,
    /** DF86 follow-up: the floor at the spindle's usable minimum speed. */
    floorSpindleHint: (min: number, rpm: number) =>
      `From ${min} %: lower is below the spindle's minimum speed (${rpm.toFixed(0)} rpm).`,
    noSpindleManualHint: 'The spindle speed is set by hand on this machine: no spindle override.',
    noSpindleLaserHint: 'Laser mode is on ($32=1): no spindle override.',
  },

  /** v0.5 RV1: the spindle under the jog pad (docs/modes/run-machine.md#spindle-while-jogging-rv1). */
  spindle: {
    title: 'Spindle',
    off: 'Off',
    /** Hardening DF243: stopped in a feed hold, and spinning up again before Resume moves. */
    heldOff: 'Off · held',
    starting: 'Starting…',
    on: (rpm: string, dir: 'cw' | 'ccw' | undefined) =>
      dir === undefined ? `${rpm} rpm` : `${rpm} rpm · ${dir === 'cw' ? 'CW' : 'CCW'}`,
    speed: 'Spindle speed',
    rpm: (rpm: string) => `${rpm} rpm`,
    start: 'Start spindle',
    stop: 'Stop spindle',
    /** DF215: the Spindle tab's presets and the current tool's planned speed. */
    presets: 'Speed presets',
    preset: (rpm: string) => `${rpm} rpm`,
    tool: 'Tool',
    planned: (rpm: string) => `planned ${rpm} rpm`,
    usePlanned: (rpm: string) => `Use ${rpm} rpm`,
    /** DF655: the setup's spindle range findings, one card per cause. */
    checks: 'Spindle checks of this setup',
    notIdle: 'Stop the jog first: the spindle turns on only while the machine is idle.',
    runOwns: 'The run controls the spindle: Stop stops the run and the spindle.',
    manual: 'The spindle speed is set by hand: switch the router on and off at the router.',
    laser: 'The controller is in laser mode ($32=1): no spindle control.',
    /** DF228: the Spindle tab's labels; `manual` and `laser` are their (i). */
    manualShort: 'Speed set by hand',
    laserShort: 'Laser mode ($32=1)',
    confirm: {
      title: 'Start the spindle?',
      description: (rpm: string) =>
        `The spindle starts at ${rpm} rpm. Keep hands and loose clothing clear. Off stops it, also while jogging.`,
      confirm: 'Start spindle',
    },
    /**
     * Refusals by rule (`run.state`), in the navigator's banner: the title on screen
     * (`refusedTitle`, DF228 RL10), the sentence behind its (i) and in the alert text (`refused`).
     */
    refusedTitle: {
      spindleNotIdle: 'Machine moving',
      spindleStopping: 'Spindle stopping',
      runSpindle: 'Run controls the spindle',
      spindleOn: 'Spindle on',
      manualSpindle: 'Speed set by hand',
      laserMode: 'Laser mode',
      spindleReset: 'Controller reset · home again',
      laserWatch: 'Output was on',
      laserRange: 'Power out of range',
      laserSafety: 'Laser safety list',
      positionChanged: 'Machine moved',
      backingOff: 'Backing off a switch',
      jogUnconfirmed: 'Jog not confirmed',
    } as Readonly<Record<string, string>>,
    refused: {
      spindleNotIdle: 'Stop the jog first: the spindle turns on only while the machine is idle.',
      spindleStopping: 'The spindle is stopping: jog again once it is off.',
      runSpindle: 'The run controls the spindle: Stop stops the run and the spindle.',
      spindleOn: 'Stop the spindle first.',
      manualSpindle:
        'The spindle speed is set by hand: switch the router on and off at the router.',
      laserMode: 'The controller is in laser mode ($32=1): no spindle control.',
      spindleReset:
        'The jog did not stop in time: the controller was reset to stop the spindle. Home again.',
      laserWatch:
        'The controller reported its output on while DFYOM fired nothing, so it was stopped. Something else turned it on: a pendant or another program. Find it before you use the laser.',
      laserRange: 'The laser cannot do this power: see its range in the Library.',
      laserSafety: 'Tick the laser safety list first.',
      positionChanged: 'The machine moved in the meantime, so nothing was sent. Try again.',
      backingOff: 'The machine backs off a limit switch. Try again in a moment.',
      jogUnconfirmed:
        'The controller did not confirm a jog, so it may or may not have moved. Check the position. Nothing after it was sent.',
    } as Readonly<Record<string, string>>,
  },

  /** v0.5 RV2: the Run inspector's "Machine settings" (docs/conventions/ui.md#run-settings-v05-rv2). */
  machineSettings: {
    title: 'Machine settings',
    /** DF228: the labels on screen; `noMachine`, `ofHint` and `planCopy` are their (i). */
    noMachineShort: 'No machine',
    libraryMachine: 'Library machine',
    noMachine: 'Choose a machine to see its settings.',
    ofHint: 'Saved values apply to manual control, the settings check and new plans.',
    planCopy:
      "The plan uses its own copy of the machine; update the plan's machine to use these values.",
    unsaved: 'Unsaved',
    save: 'Save',
    revert: 'Revert',
    /**
     * Hardening DF198 BH7: why Bed holes › Measure cannot take the spindle's position (gates: the
     * chip's (i) and the buttons' descriptions; the chip is `navigator.reason`'s).
     */
    bedGate: {
      notHomed: 'Home the machine first: hole positions count from the homed travel.',
      notIdle: 'The machine must be Idle to take its position.',
      noTravel: 'The controller has not reported its travel yet.',
      noTravelShort: 'No travel',
    },
    conflict: 'Changed elsewhere',
    reload: 'Reload',
    controller: 'Controller settings',
    controllerHint:
      'Read from the controller ($$). Edit values and Write them to the controller (hardening DF233); on a real machine the current settings are kept as a backup on the library machine first. Or copy a line into your sender’s console.',
    /** Hardening DF233: writing settings (docs/modes/run-grbl-settings.md#ui). */
    write: {
      /** The table's (i) while editable: the help article on writing settings. */
      hint: {
        what: 'The controller’s $$: edit values and Write them; each is read back, and on a real machine the current settings are kept as a backup on the library machine first.',
        more: { article: 'grbl-settings-write' },
      } satisfies HelpTip,
      pending: (n: number) => `${n} pending`,
      write: (n: number) => (n === 1 ? 'Write 1 setting' : `Write ${n} settings`),
      discard: 'Discard',
      restore: 'Restore…',
      import: 'Import…',
      export: 'Export…',
      remove: (setting: string) => `Remove the change of ${setting}`,
      edit: (setting: string, name: string) => `${setting} ${name}`,
      change: (setting: string, name: string, from: string, to: string, unit: string) =>
        `${setting} ${name} ${from} → ${to}${unit === '' ? '' : ` ${unit}`}`,
      pendingList: 'Pending changes',
      /** Why Write is disabled: the chip's label, the sentence its (i). */
      busy: 'Machine busy',
      busyHint:
        'Settings are written only while the machine is Idle or in Alarm, with no run, probing, homing or jog.',
      noLibrary: 'No library machine',
      noLibraryHint:
        'On a real machine DFYOM keeps a backup of the settings on the library machine before writing: connect with a library machine.',
      invalid: 'Invalid values',
      invalidHint: 'Fix the values marked in the table, or remove their changes.',
      /** Short labels under a field (the rule of settingValueIssue). */
      issue: {
        range: (min: string, max: string, unit: string) =>
          `${min}–${max}${unit === '' ? '' : ` ${unit}`}`,
        integer: 'Whole number',
        precision: 'Max 3 decimals',
        statusReport: 'MPos needed: 1 or 3',
        number: 'Not a number',
      },
      confirmTitle: (n: number) =>
        n === 1 ? 'Write 1 setting to the controller?' : `Write ${n} settings to the controller?`,
      confirmBody:
        'Each setting is written to the controller’s EEPROM and read back; they apply at once.',
      confirmBackup: (machine: string) =>
        `The current settings are saved as a backup on ${machine} first.`,
      confirmVirtual: 'The virtual machine keeps them until it disconnects.',
      warnings: {
        homeAgain: 'The machine frame or step scale changes: home again before a run.',
        travel:
          'Soft limits and the settings check use the travel; the library machine may then differ.',
        /** The travel written is the library machine's own (DF1510). */
        travelAsLibrary: 'Soft limits and the settings check use the travel.',
        homingOff:
          'Homing off: DFYOM runs only on a homed machine, so runs are refused; GRBL also turns soft limits off.',
        limitsOff: 'Limits off: nothing but DFYOM’s own check stops a move past the travel.',
        signals:
          'Inverted signals: an axis may move the wrong way, or a limit or the probe may read as pressed. Keep a hand on the emergency stop.',
        stepIdle: '255 keeps the motors powered; a low value can let axes drift when they stop.',
        inches: 'Reports in inches (settings stay in mm).',
        laserMode: 'Laser mode: moves do not stop for spindle speed changes; only for a laser.',
      } as Readonly<Record<string, string>>,
      writing: 'Writing…',
      result: {
        written: 'Written',
        differs: (v: string) => `Differs ${v}`,
        error: (code: number) => `error:${code}`,
        notSent: 'Not sent',
      },
      summary: (written: number, failed: number) =>
        failed === 0 ? `${written} written` : `${written} written · ${failed} failed`,
      stopped: (why: string) => `Stopped: ${why}`,
      /** After a write: the library machine's mapped fields differ. */
      libraryDiffers: 'Library machine differs',
      libraryDiffersHint:
        'The controller’s settings map to fields of the library machine that hold other values (read at connect, after a settings write or a library change). Update copies the controller’s values into the machine; plans keep their own copy until you update it. Write to controller sends the machine’s values the other way, after a confirmation.',
      updateLibrary: 'Update library machine',
      /** DF1481: the other way; opens the write's confirmation in Machine settings. */
      writeLibrary: 'Write to controller…',
      notIdle: 'Not idle',
      notIdleHint:
        'The library machine’s values are written only while the machine is Idle with nothing running: home or unlock it first.',
      otherMachine: 'Another machine',
      otherMachineHint:
        'The connection was opened with another library machine: these values are not for it. Connect with this machine to write them.',
      libraryUpdated: 'Library machine updated',
      restoreTitle: 'Restore settings',
      restoreDescription: 'Choose a backup; its differing settings become pending changes.',
      restoreNone: 'No backups',
      restoreNoneHint:
        'A backup is kept on the library machine before each write on a real machine.',
      restoreUse: 'Use this backup',
      backupLabel: (date: string, reason: string, differs: number) =>
        `${date} · ${reason} · ${differs === 0 ? 'same as now' : `${differs} differ`}`,
      reasons: {
        edit: 'before an edit',
        restore: 'before a restore',
        file: 'before a file',
      } as Readonly<Record<string, string>>,
      fileRead: (changes: number, unknown: number) =>
        unknown === 0 ? `${changes} loaded` : `${changes} loaded · ${unknown} unknown skipped`,
      fileNone: 'No settings in the file',
      fileHeader: (machine: string, at: string) => `DFYOM GRBL settings · ${machine} · ${at}`,
    },
    columns: { setting: 'Setting', controller: 'Controller', machine: 'Machine' },
    differs: 'Differs from the machine',
    copy: (line: string) => `Copy ${line}`,
    copied: (line: string) => `${line} copied`,
    copyFailed: 'Copy failed',
    /** Hardening DF174: the controller's `$I` (docs/architecture/grbl.md#build-options-df174). */
    info: {
      title: 'Controller',
      firmware: (version: string, label: string | undefined) =>
        `Grbl ${version || '(no version)'}${label === undefined ? '' : ` · ${label}`}`,
      options: 'Build options',
      noOptions: 'not reported',
      buffers: (blocks: number | undefined, rx: number | undefined) =>
        [
          blocks === undefined ? undefined : `planner ${blocks} blocks`,
          rx === undefined ? undefined : `RX buffer ${rx} bytes`,
        ]
          .filter((x) => x !== undefined)
          .join(' · '),
      /** DF228: the Controller title's (i). */
      forcedOriginHint:
        'Machine 0 is the homed position (built with homing force origin): an axis that homes towards − spans 0 … +travel.',
      /** grbl's doc/csv/build_option_codes_en_US.csv (letters that report a disabled option say so). */
      letters: {
        V: 'Variable spindle',
        N: 'Line numbers',
        M: 'Mist coolant (M7)',
        C: 'CoreXY',
        P: 'Parking motion',
        Z: 'Homing force origin',
        H: 'Single-axis homing commands',
        T: 'Two limit switches on one axis',
        A: 'Feed overrides in probe cycles',
        D: 'Spindle direction as enable pin',
        '0': 'Spindle enable off at speed 0',
        S: 'Software limit pin debouncing',
        R: 'Parking override control',
        '+': 'Safety door input pin',
        '*': 'Restore-all EEPROM command disabled',
        $: 'Restore $ settings command disabled',
        '#': 'Restore parameters command disabled',
        I: 'Build info write command disabled',
        E: 'Force sync on EEPROM write disabled',
        W: 'Force sync on work offset change disabled',
        L: 'Homing lock at power-up disabled',
        '2': 'Dual axis motors',
      } as Readonly<Record<string, string>>,
    },
    /** v0.5 RV7: the work area's summary (docs/modes/run.md#work-area-rv7). */
    workArea: 'Work area',
    /** DF228: the summary's label; `workAreaNoneHint` is its (i). */
    workAreaNoneShort: 'Not marked',
    workAreaNoneHint: 'Moves are bounded by the travel.',
    workAreaAxis: (axis: string, min: string, max: string, unit: string) =>
      `${axis} ${min} … ${max} ${unit}`,
    workAreaMargin: (margin: string, unit: string) => `margin ${margin} ${unit}`,
    workAreaEdit: 'Work area…',
  },

  dro: {
    title: 'Position',
    work: 'Work',
    machine: 'Machine',
    workLabel: 'Work position',
    machineLabel: 'Machine position',
    feed: 'Feed',
    spindle: 'Spindle',
    units: { mm: 'mm', inch: 'in' } satisfies Record<UnitSystem, string>,
    feedUnits: { mm: 'mm/min', inch: 'in/min' } satisfies Record<UnitSystem, string>,
    rpm: 'rpm',
    /** A coordinate while the position is not known (DF46). */
    unknown: '—',
    unknownHint: 'Position unknown until homed.',
    /** DF173 G3: connected, not homed: GRBL's numbers, muted. */
    unhomedHint: 'Not homed: positions count from power-up.',
    /** DF173 G5: the live `Pn:` inputs line. */
    inputs: 'Inputs',
    /** DF229 HL7: the Inputs (i). */
    inputsHint:
      'Lit while the controller reports the pin active (GRBL Pn:). Lit with nothing touching it points to wiring or an inverted input.',
    inputOn: 'active',
    inputOff: 'off',
    inputNames: {
      X: 'X limit switch',
      Y: 'Y limit switch',
      Z: 'Z limit switch',
      P: 'Probe',
      D: 'Safety door',
      H: 'Feed hold button',
      R: 'Reset / emergency stop',
      S: 'Cycle start button',
    } as Readonly<Record<string, string>>,
    /** DF88: the per-axis zero buttons in the table. */
    zero: '=0',
    /** DF1476: the Work heading (docs/modes/run-goto.md#set-the-work-position-df1476). */
    setWork: 'Set work position…',
    setZero: (axis: string) => `Set ${axis} zero`,
    /** DF140: go to the work zero of one axis (docs/modes/run-goto.md#go-to-work-zero-per-axis-df140). */
    goZeroLabel: '→0',
    goZero: (axis: string) => `Go to work ${axis} zero`,
    /** DF128: a coordinate's Go to button. */
    goTo: (axis: string, value: string, frame: 'work' | 'machine') =>
      `Go to: ${axis} ${value} ${frame}`,
  },

  /** Hardening DF217: the Position panel's quick slots (docs/modes/run-goto.md#quick-slots-df217). */
  quickSlots: {
    title: 'Quick slots',
    rows: { zero: 'Zero', position: 'Pos' },
    /** DF1676: the coordinates the position slots show. */
    frame: 'Position slots in',
    frames: { machine: 'Machine', work: 'Work' },
    rowNames: { zero: 'Work zero slots', position: 'Position slots' },
    empty: '+',
    slotName: (kind: 'zero' | 'position', n: number) =>
      `${kind === 'zero' ? 'Work zero' : 'Position'} slot ${n}`,
    /** The accessible name: the stored value (or empty) and what a click does. */
    label: (
      kind: 'zero' | 'position',
      n: number,
      coords: string | undefined,
      frame: 'machine' | 'work' = 'machine',
    ) =>
      coords === undefined
        ? `${kind === 'zero' ? 'Work zero' : 'Position'} slot ${n}: empty; store the current ${kind === 'zero' ? 'work zero' : 'position'}`
        : `${kind === 'zero' ? 'Work zero' : 'Position'} slot ${n}: ${coords} ${frame}; ${kind === 'zero' ? 'set the work zero' : 'go to X Y'}`,
    set: 'Set',
    setHint: (kind: 'zero' | 'position') =>
      kind === 'zero' ? 'Store the current work zero (G54)' : 'Store the current machine position',
    clear: 'Clear',
    clearEmptyHint: 'The slot is empty.',
    /** Storing or using a slot before homing (decided: refused). */
    notHomedHint: 'Home the machine first: machine coordinates count from power-up.',
    confirmTitle: (n: number) => `Set the work zero from slot ${n}?`,
    confirmDescription: (from: string, to: string, unit: string) =>
      `G54 ${from} → ${to} ${unit} (machine). Nothing moves; the toolpaths move with the work zero.`,
    confirm: 'Set work zero',
  },

  /**
   * Hardening DF198 SP4: where the stock sits on the machine once X/Y zero is set, against the
   * setup's planned placement (docs/modes/stock-placement.md#ui-sketch).
   */
  stockCorner: {
    group: 'Stock on the machine',
    /** DF228 RL4: label rows; what they mean is the (i) (`info`). */
    at: (x: string, y: string, unit: string) => `Stock corner X ${x} Y ${y} ${unit}`,
    planned: (x: string | undefined, y: string | undefined, unit: string) =>
      x === undefined && y === undefined
        ? 'Planned anywhere'
        : `Planned X ${x === undefined ? 'anywhere' : `${x} ${unit}`} · Y ${y === undefined ? 'anywhere' : `${y} ${unit}`}`,
    /** DF228 RL4: a placed axis off by more than 0.5 mm, as a chip; `drift` is its (i). */
    driftShort: (axis: 'x' | 'y', by: string, unit: string) =>
      `${axis.toUpperCase()} off by ${by} ${unit}`,
    /** DF1630: the zero is where the stock was before another zero moved the placement. */
    asBefore: (axis: 'x' | 'y') => `${axis.toUpperCase()} as before the move`,
    /** DF1630: the zero is far from where the stock was planned or last cut. */
    jumpShort: (axis: 'x' | 'y', by: string, unit: string) =>
      `${axis.toUpperCase()} moved ${by} ${unit}`,
    /** A placed axis off by more than 0.5 mm: what it may mean (the pre-flight still decides). */
    driftHint: (axis: 'x' | 'y', more: boolean, by: string, unit: string, tiled: boolean) =>
      `The stock sits ${by} ${unit} further ${axis === 'x' ? (more ? 'right' : 'left') : more ? 'back' : 'to the front'} than planned: ${tiled ? 'tile marks' : 'cuts'} near the ${axis.toUpperCase()} reach may be out of reach.`,
    /** BH5: the bed bolts a drift brings closer to the cut, as a label; `driftBoltsHint` its (i). */
    driftBoltsShort: (holes: readonly string[]) =>
      `${holes.length === 1 ? 'Bolt' : 'Bolts'} ${holes.join(', ')}`,
    /** BH5: the bolts stay in their holes while the stock moved under them. */
    driftBoltsHint: (holes: readonly string[], by: string, unit: string) =>
      `${holes.length === 1 ? 'The bolt in' : 'The bolts in'} ${andList(holes)} ${holes.length === 1 ? 'is' : 'are'} ${by} ${unit} closer to the cut than in the plan: Run checks jogs against the bolts where they are.`,
    save: "Save as the setup's placement",
    saveHint:
      "Stores this corner as the setup's placement in the plan: Plan checks the cut, the zero and the marks against what the machine reaches there.",
    saved: 'Placement matches',
    /** SQ5: a finalized plan (or a tile copy) shows the comparison only (labels; `info`). */
    notEditableShort: 'Comparison only',
    tileCopyShort: 'Tile copy',
    info: {
      at: "The stock's front-left corner (of the up face) on the machine, measured from the travel's left and front ends, against the setup's planned placement.",
      notEditable: 'The plan is not editable: the comparison only.',
      tileCopy: "A tile copy follows tile 1's placement: save it on tile 1.",
      /** DF639: Start run?'s Placement row's (i). */
      preflight:
        "The setup's planned placement and the stock corner at this work zero disagree. The plan checks the reach and the travel at the placement: use the current zero to check them where the stock is.",
      /** DF1630: Start run?'s Placement row after a zero far from the last known place. */
      jump: 'This zero puts the stock this far from where it was planned or last cut. Fine when you moved the stock. Else check the zero: the clamps are drawn with the stock, so neither the simulation nor the jog guard sees one that stayed where it was.',
      /** DF620: the chip after X/Y zero moved the placement. */
      moved: (axes: string) =>
        `Setting ${axes} zero moved the setup's stock placement in the plan to this corner (the stock itself stays where it is); the toolpaths and plan checks were updated, so a cut past the travel shows here before Start.`,
    },
    /**
     * DF620: the placement followed the zero (chip, Undo restores the previous placement).
     * DF638: the plan's placement, not the stock (in a simulation the laid stock stays put).
     */
    movedShort: 'Placement moved',
    undoMove: 'Undo',
    undoMoveLine: 'Restore the previous placement',
    /** DF639: Start run?'s row while the setup's placement and the zero disagree. */
    preflightRow: 'Placement',
    useZero: 'Use the current zero',
    useZeroLine: "Save the stock corner at this zero as the setup's placement",
  },

  /**
   * DF133: the workholding in the Run scene and the jog guard: the Position panel's status line
   * per trust state (docs/modes/run-workholding.md#trust-what-the-guard-knows), the jog notice and
   * the Jog menu's switch (#jogs, RW3).
   */
  guard: {
    /**
     * DF228 RL4: the Position panel's workholding label per state; the sentences below are its
     * (i) (docs/modes/run-layout.md#42-run-inventory).
     */
    short: {
      label: 'Workholding',
      noItems: 'Workholding: none',
      notChecked: 'Workholding: not checked',
      checked: 'Workholding: checked',
      zUnset: 'Z not set for this tool',
      off: 'Workholding guard off',
    },
    noItems: 'No workholding in this setup.',
    notHomed: 'Home the machine to check jogs against the workholding.',
    zeroUnset: 'Set the work zero to check jogs against the workholding.',
    /** RW6: after a setup change, until G54 changes: the items stand at the old setup's zero. */
    zeroStale: 'New setup: set its work zero to check jogs against the workholding.',
    /** RW6: the setup-change dialog's line under its jog pad, until the new zero is set. */
    setupChange:
      'Clamps outlined: jogs are not checked against them until you set this setup’s work zero.',
    trusted: 'Checks the clamps as placed in Plan, at the work zero.',
    /** A setup with items and no tool: nothing to check a jog with. */
    unchecked:
      'Clamps drawn as placed in Plan, at the work zero. Jogs are not checked against them.',
    /** Q190: after a tool-change wait, until Probe Z or Set Z zero. */
    zUnset: 'Z not set for this tool yet: heights may be off by the difference in tool length.',
    off: 'Workholding guard off',
    /** The jog notice (Q185); DF228: status words, the pad's hints say the rest. */
    stopped: (gap: string, item: string, part: string) => `Stopped ${gap} from ${item} (${part})`,
    blocked: (item: string, part: string) => `Not moved: ${part} within the margin of ${item}`,
    moving: 'Not moved: machine still moving',
    /** DF1514: a held jog the machine host ended (docs/modes/run-machine.md#a-hold-is-leased-df1514). */
    leaseEnded: 'Stopped: window not responding',
    part: { tool: 'tool', nut: 'collet nut', body: 'spindle body' },
    stockTop: 'the stock top',
    anItem: 'an item',
    /** Q186: the notice's button; one deliberate click, no hotkey. */
    pastOnce: 'Jog past once',
    pastOnceHint: 'The next jog or Go to within 30 s is not checked against the workholding.',
    pastOnceArmed: 'Next jog unguarded',
    /**
     * DF213: beside the amber/red clearance chip and "Jog past once": the Jog menu's switch as a
     * button (a deliberate click, no hotkey); the warning line and the jog pads' notice offer it back.
     */
    turnOff: 'Turn the guard off',
    turnOffHint:
      'Jogs and Go to are not checked against the workholding until you turn it back on, reconnect or change the setup.',
    turnOn: 'Turn it back on',
    /** RW4 (Q187): a Go to's or a touch-off move's finding, under its steps. */
    moveHit: (
      n: number,
      step: string,
      item: string,
      part: string,
      gap: string,
      rel: 'above' | 'from',
      at: string,
    ) => `Step ${n} (${step}) hits ${item}: the ${part} stops ${gap} ${rel} it at ${at}.`,
    moveDeeper: (n: number, step: string, item: string, part: string) =>
      `Step ${n} (${step}) takes the ${part} deeper into ${item}.`,
    anyway: 'Go anyway (the clamps are not where the plan says)',
    anywayPastOnce: 'Jog past once is armed: this move is not checked.',
    /** RW5 (Q192): the live clearance chip under the Position table. */
    clearance: (gap: string, item: string, part: string) => `Clear: ${gap} to ${item} (${part})`,
    /** RW6: under 2 × the margin (amber): "Clear" would read as all clear. */
    clearanceClose: (gap: string, item: string, part: string) =>
      `Close: ${gap} to ${item} (${part})`,
    clearanceInside: (gap: string, item: string, part: string) =>
      `Within the margin: ${gap} to ${item} (${part})`,
    /** Its polite announcement: only a change of item or colour is read. */
    clearanceSays: {
      clear: (item: string) => `Nearest item: ${item}.`,
      close: (item: string) => `Close to ${item}.`,
      inside: (item: string) => `Within the margin of ${item}.`,
    },
    /** RW5 (Q189, Q190): the tool-change dialog's line under its jog pad. */
    toolChangeChecks: (tool: string) => `Jogs here are checked against the clamps with ${tool}.`,
    /** Q186: the Jog menu's switch. */
    switchLabel: 'Workholding guard',
    switchHint:
      'Stops jogs short of the clamps as placed in Plan. Off until you switch it on, reconnect or change the setup.',
    /** The holder ghost's chip: the tool the scene assumes in the spindle (Q189). */
    tool: (n: number | undefined, diameter: string, stickout: string, holder: string) =>
      `${n === undefined ? '' : `T${n} `}Ø${diameter} · stickout ${stickout} · ${holder}`,
    /** A measured holder has no name. */
    nut: (diameter: string) => `nut Ø${diameter}`,
  },

  /** DF128: the Go to dialog (docs/modes/run-goto.md). */
  goTo: {
    title: 'Go to',
    description: 'Type where the spindle should go. Nothing moves until Go.',
    frame: 'Frame',
    work: 'Work (G54)',
    machine: 'Machine (G53)',
    mode: 'Target',
    absolute: 'Absolute',
    relative: 'Relative',
    relativeFrame: 'Relative moves are the same in both frames.',
    axis: (axis: string, unit: string) => `${axis} (${unit})`,
    invalid: 'Not a length: type a number or an expression (12.5, 3/8in, 100 - 2).',
    shortcuts: 'Fill in',
    workZeroXY: 'Work zero XY',
    workZero: 'Work zero',
    machineTop: 'Machine top Z',
    liftTop: 'Lift to the top first',
    steps: 'Steps',
    stepUp: (z: string) => `Up to Z ${z}`,
    stepDown: (z: string) => `Down to Z ${z}`,
    /** DF1479: an axis that stays is not named. */
    stepXY: (x: string | undefined, y: string | undefined) =>
      `To${x === undefined ? '' : ` X ${x}`}${y === undefined ? '' : ` Y ${y}`}`,
    feed: (xy: string, z: string, unit: string) =>
      xy === z ? `at ${xy} ${unit}` : `at ${xy} ${unit} (Z ${z})`,
    seconds: (s: number) =>
      s < 60
        ? `about ${s} s`
        : `about ${Math.floor(s / 60)} min${s % 60 === 0 ? '' : ` ${s % 60} s`}`,
    /** GT2: the target marker's chip in the 3D view. */
    target: 'Go to target',
    /** GT2: the jog section's menu (Q157). */
    menu: 'Jog options',
    open: 'Go to…',
    openHint: 'Type coordinates to move to, in work or machine coordinates',
    already: 'Already there.',
    /** DF1479: an empty field's placeholder, and Go's reason when all three are empty. */
    stays: 'Stays',
    nothing: 'Type a coordinate: an axis left empty stays where it is.',
    /** RL4: Go to work zero with no work zero stored (its description). */
    noZero: 'No work zero is set yet.',
    travel: (axis: string, target: string, min: string, max: string, unit: string) =>
      `${axis} would leave the travel: the target is at machine ${target}, the travel is ${min} to ${max} ${unit}.`,
    /** DF214: a step ending above the machine top (−pull-off while homed). */
    aboveTop: (target: string, top: string, unit: string) =>
      `Z would rise above the machine top: the target is at machine ${target}, the top is ${top} ${unit}.`,
    /** DF1199: at a tool or setup change with Z not set yet; the work Z is the last one's. */
    zUnset: 'Z is not set for this tool yet: set Z zero first, or type a machine Z.',
    /** DF214: the safe height is above the machine top; the path runs at the top. */
    topShort: (above: string, clearance: string, unit: string, guarded: boolean) =>
      `The top is only ${above} ${unit} above the stock top (the clearance is ${clearance} ${unit}): ${guarded ? 'the path at the top is checked against the clamps.' : 'the path at the top is not checked against the clamps: the workholding guard is not on.'}`,
    /** DF214: "Lift to the top first" unticked and X/Y below the safe height. */
    noLift: (z: string, safe: string) =>
      `X and Y move at Z ${z}, below the safe height Z ${safe}: tick Lift to the top first to rise first.`,
    /** v0.5 RV7: a step outside the work area (its bound, the margin in). */
    workArea: (axis: string, target: string, min: string, max: string, unit: string) =>
      `${axis} would leave the work area: the target is at machine ${target}, the work area is ${min} to ${max} ${unit}.`,
    unknown: 'Home the machine first: the position is unknown.',
    /** DF173 G3: Go to before homing, with a work zero set in this connection. */
    unhomed:
      'Not homed: positions count from power-up. Moves in the work frame only; the machine top is unknown, so Lift to the top first lifts to the safe height above the work zero.',
    /** DF177: the controller's stored work zero before homing (the setting). */
    unhomedStored:
      'Not homed: this work zero is from an earlier session, but positions now count from where the machine was switched on. It is only right if the machine was switched on at its home position.',
    jogging: 'The machine is still jogging.',
    spindleOn: 'Stop the spindle first.',
    spindleReal: 'Make sure the spindle is off.',
    moving: (n: number, of: number) => `Moving: step ${n} of ${of}`,
    stopped: (x: string, y: string, z: string) => `Stopped at X ${x} Y ${y} Z ${z}.`,
    go: 'Go',
    stop: 'Stop',
    cancel: 'Cancel',
  },

  progress: {
    title: 'Run',
    label: 'Run progress',
    lines: (done: number, total: number) => `Line ${done} / ${total}`,
    linesText: (done: number, total: number) => `Line ${done} of ${total}`,
    elapsed: (seconds: number) => {
      const s = Math.max(0, Math.floor(seconds))
      const h = Math.floor(s / 3600)
      const mm = Math.floor((s % 3600) / 60)
      return h > 0 ? `${h}:${pad(mm)}:${pad(s % 60)}` : `${pad(mm)}:${pad(s % 60)}`
    },
    elapsedLabel: 'Elapsed',
    /** DF1668: a real run without the system's lock on sleep. */
    canSleep: {
      label: 'Sleep key not blocked',
      info: 'About sleep during a run',
      hint: 'The system did not let DFYOM block sleep for this run. A sleep key or menu still puts the computer to sleep and stops the run.',
    },
    /** Start run's description before a run (DF228 RL4: the readiness chips show it). */
    idleHint: 'No run yet. Connect, home, set the work zero, then start the run.',
    /** DF228 RL4: the readiness chips before a run, each ticked when done. */
    ready: {
      label: 'Ready to run',
      connected: 'Connected',
      homed: 'Homed',
      workZero: 'Work zero',
      done: 'done',
      todo: 'to do',
      /** DF584: a simulation's G54 off the laid stock (the chip's screen-reader state). */
      offStock: 'off the simulated stock',
    },
    /** Without a project (DF80): machine control works; only a plan run needs a project. */
    noProject: {
      title: 'Open a project to run a plan',
      description: 'Connecting, homing, jogging and setting the work zero need no project.',
      action: 'Open project',
    },
    startRun: 'Start run',
    /** DF563: the plan's estimate beside the run's time ("· plan 02:51"), when known. */
    done: (lines: number, time: string, plan?: string) =>
      `Run complete: ${lines} lines in ${time}${plan === undefined ? '' : ` · plan ${plan}`}`,
    /** DF563: the (i) of a run's time against the plan's. */
    doneHint: (withoutWaits: string) =>
      `The plan's estimate leaves out the waits at tool changes and pauses. Without them the run took ${withoutWaits}.`,
    stopped: 'Run stopped',
    /** DF1731: Stop or Esc before the first line. */
    stoppedBefore: 'Stopped before it started',
    failed: 'Run failed',
    /** DF1572: refused before the machine got anything. */
    notStarted: 'Run did not start',
    /** DF228 RL4: the end notes' (i). */
    stoppedHint: 'The machine kept its position: resume from where it stopped, or start again.',
    /** DF1632: nothing of a simulated run is written to disk. */
    stoppedHintSimulated:
      'The machine kept its position: resume from where it stopped, or start again. A simulated run is not saved: it is gone once DFYOM closes. A run on a real machine is offered again.',
    /** DF1232: how a cut without a plan or a file ended; a stopped run may still wait beside it. */
    smallCut: {
      name: { quickCut: 'Quick cut', calibration: 'Calibration cut' },
      done: (name: string, time: string) => `${name} complete in ${time}`,
      stopped: (name: string) => `${name} stopped`,
      failed: (name: string) => `${name} failed`,
      notStarted: (name: string) => `${name} did not start`,
      stoppedHint: 'The machine kept its position. This cut is not resumed: start it again.',
    },
    waitingToolChange: (n: number, name: string) => `Waiting for tool change ${n}: ${name}`,
    /** DF216, DF1202: the tool in the spindle (the guard's, Q189), its name in bold. */
    currentTool: (name: string, n: number | undefined) =>
      `Current tool ${name}${n === undefined ? '' : ` (T${n})`}`,
    /** DF785: with the tool out for the laser: the laser, as the operations list names it. */
    currentLaser: (laser: string) => `Current tool ${laser}`,
    waitingPause: (message: string) => `Paused: ${message}`,
    openWait: 'Show instructions',
    waitingSetupChange: (n: number, name: string) => `Next: setup ${n}, ${name}`,
    waitingSetupChangeHint: 'Turn the stock and set the work zero, then start the run.',
    /** Section resume (M5, docs/modes/run-machine.md#section-resume-m5). */
    resumeFrom: 'Resume from…',
    /** Whose run (M7): plan and setup of the running job. */
    runOf: (plan: string, setup: number, setups: number, setupName: string) =>
      setups > 1 ? `${plan} · setup ${setup} of ${setups}: ${setupName}` : plan,
    startedElsewhereShort: 'Started elsewhere',
    startedElsewhereHint: 'Started in another window or by an agent.',
  },

  /**
   * Hardening DF226 RO2: the current-operation card and the operations list in the Run group
   * (docs/modes/run-operations.md#ui-sketch).
   */
  operations: {
    card: 'Current operation',
    count: (n: number, total: number) => `Operation ${n} of ${total}`,
    upNext: 'Up next',
    tool: (n: number, name: string) => `Tool ${n}: ${name}`,
    /** DF234 LZ4: a pass of the laser's: what makes it, in place of the tool. */
    laser: (name: string) => (name === '' ? 'Laser' : `Laser: ${name}`),
    laserShort: (name: string) => (name === '' ? 'Laser' : name),
    progress: 'Operation progress',
    percent: (share: number) => `${Math.floor(share * 100)} %`,
    /** Time left at the run's pace (`job.operation.secondsLeft`, `job.secondsLeft`). */
    left: (seconds: number) =>
      seconds < 30 ? 'Under a minute left' : `About ${duration(seconds)} left`,
    /** What the machine does between and inside operations, when no move role says it. */
    phase: {
      toolChange: 'Changing tool',
      headChange: 'Changing head',
      programPause: 'Paused by program',
      held: 'Held',
      leadIn: 'Lead-in',
      next: 'Moving to it',
    },
    /** In an air pass: an operation passed over, not cut. */
    passed: 'Passed',
    list: 'Operations',
    /** Plan workbench PW7: a plan's rows are its setup's passes. */
    passList: 'Passes',
    passCount: (n: number, total: number) => `Pass ${n} of ${total}`,
    /**
     * Hardening DF248: the card's levels under the pass (docs/modes/run-operations.md#levels-on-the-card-df248):
     * the plan operation, and the Clones copy or the design feature, each with its bar.
     */
    levels: 'Levels',
    level: { operation: 'Operation', copy: 'Copy', feature: 'Feature' },
    levelProgress: (kind: string) => `${kind} level progress`,
    /** The copy's number first: the narrow card cuts the name. */
    copyName: (name: string, n: number, count: number) => `${n}/${count} · ${name}`,
    levelLeft: (seconds: number) => duration(seconds),
    status: {
      pending: (seconds: number) => duration(seconds),
      running: (share: number) => `${Math.floor(share * 100)} %`,
      done: 'Done',
      /** DF1629: finished by the last run, and changed in the plan since. */
      changed: 'Changed',
      /** After a run that did not finish, without its record: the operation it ended in. */
      unfinished: 'Not finished',
      /** RO3: stopped at a share of its time (the 90 % rule: completed (stopped) above it). */
      stopped: (share: number) => `${Math.floor(share * 100)} % · stopped`,
      completedStopped: 'Completed (stopped)',
      skipped: 'Skipped',
      /** DF1652: the machine lost power in the run: how far it was cut is not known. */
      notKnown: 'Not known',
    },
    statusLabel: {
      pending: 'Pending',
      running: 'Running',
      done: 'Done',
      changed: 'Changed since it was cut',
      unfinished: 'Not finished',
      stopped: 'Stopped',
      completedStopped: 'Completed (stopped)',
      skipped: 'Skipped',
    },
    /** DF1187: a pass marked as cut in the plan, in the list before a run. */
    cut: 'Cut',
    markFailed: 'Not marked',
    /** RO3: the remembered stop line (the setup's full program's or the file's numbering). */
    stopLine: (line: number) => `Stopped at line ${line.toLocaleString('en-GB')}`,
    /** RO3: the stop line under the row's label (narrow: the status column says stopped). */
    stopLineShort: (line: number) => `Line ${line.toLocaleString('en-GB')}`,
    toolShort: (n: number) => `T${n}`,
    /**
     * Hardening DF228 RL3: the list is a viewport of up to five rows; "Show all" lets it grow to
     * every row (docs/modes/run-layout.md#stable-height-df34).
     */
    showAll: (n: number) => `Show all ${n}`,
    showFewer: 'Show fewer',
    rowHint: 'Shows its lines in the gCode panel and its toolpath alone in the 3D view.',
    rowHintFile: 'Shows its lines in the gCode panel.',
    /** Hardening DF228 RL3: a plan's row before a run (no program yet: the 3D view only). */
    rowHintPreview: 'Shows its toolpath alone in the 3D view.',
    /** Announced politely once per operation. */
    started: (label: string) => `${label} started`,
    /**
     * RO5: a stopped row's entry (button and menu): from its stop line, or (no stop line known: a
     * re-entry before any full run) from the operation's start (M5).
     */
    resumeStopped: 'Resume from where it stopped…',
    resumeStoppedTip: (label: string) => `Resume ${label} from where it stopped…`,
    resumeStart: 'Resume from its start…',
    resumeStartTip: (label: string) =>
      `Resume ${label} from its start… (where it stopped is not known)`,
    menu: (label: string) => `${label} actions`,
  },

  /** DF135 C2: already-cut marks from Run (docs/modes/cut-state.md#marking). */
  cutMarks: {
    region: 'Already cut',
    /** DF228: the notice's labels; the `…Hint` sentences are their (i). */
    marked: (n: number) => (n === 1 ? 'Marked: 1 operation' : `Marked: ${n} operations`),
    markedHint: (n: number) =>
      n === 1
        ? 'Marked 1 operation as already cut in Design.'
        : `Marked ${n} operations as already cut in Design.`,
    undone: 'Marks taken back',
    undoneHint: 'The already-cut marks were taken back.',
    undo: 'Undo',
    offer: (n: number) => (n === 1 ? 'Finished: 1 operation' : `Finished: ${n} operations`),
    offerQuestionHint: (n: number) =>
      n === 1
        ? 'Mark the finished operation as already cut?'
        : `Mark the ${n} finished operations as already cut?`,
    offerHint:
      'Only operations the machine finished. The one in progress stays not cut: resume it or run it again.',
    /** DF226 RO6 (OQ8): a completed (stopped) unit, offered not ticked, with its percentage. */
    offerPartial: (n: number) =>
      n === 1 ? 'Completed (stopped): 1 operation' : `Completed (stopped): ${n} operations`,
    /** Onion skin: cut, its skin still holds the part. */
    toSkin: (name: string) => `${name} · to the skin`,
    partial: (share: number) => `Completed (stopped) · ${Math.floor(share * 100)} %`,
    offerTickedHint: 'Mark the ticked operations as already cut?',
    partialHint:
      'Completed (stopped) operations stopped above 90 % of their time. Their last part may be the finishing pass or the last depth, so they are not ticked: tick one only if its cut is good.',
    mark: 'Mark as already cut',
    /** DF248: a run to the end in a project that does not mark by itself. */
    doneOffer: (n: number) => (n === 1 ? 'Cut: 1 operation' : `Cut: ${n} operations`),
    doneHint:
      'The run cut these operations to the end. Mark them already cut for a one-off part, so Plan builds on what is cut; leave them for a batch, where the next blank needs them again. To mark by itself after every run, turn on Mark as cut after a run in Project settings.',
    markCut: 'Mark cut',
    notNow: 'Not now',
    changed: 'Nothing marked: plan changed',
    changedHint:
      'The plan changed since this program was exported, so nothing was marked. Mark operations by hand in Design.',
  },

  /** DF93: an external gCode file (docs/modes/run.md#run-an-external-g-code-file-df93). */
  file: {
    open: 'Run gCode file…',
    openHint:
      'A program from another CAM, or an earlier export. It runs after the same checks as a plan.',
    recent: 'Recent files',
    close: 'Close file',
    loading: (name: string) => `Reading ${name}…`,
    failed: (name: string) => `Cannot read ${name}`,
    facts: 'File',
    lines: 'Lines',
    units: 'Units',
    unitNames: { mm: 'mm (G21)', inch: 'inch (G20)', unknown: 'not set (runs in mm)' },
    toolChanges: 'Tool changes',
    noToolChanges: 'None',
    toolChange: (n: number, name: string) => `${n}: ${name}`,
    extent: 'Extent (work coordinates)',
    extentAxis: (axis: string, min: string, max: string, unit: string) =>
      `${axis} ${min} to ${max} ${unit}`,
    warnings: 'Warnings',
    refusals: (n: number) => (n === 1 ? '1 line cannot run' : `${n} lines cannot run`),
    /** DF228: the refusals' (i). */
    refusalsFixHint: 'Change these lines in the CAM post, then open the file again.',
    /** DF1573: a DFYOM file whose surface depth cannot be read. */
    exportAgainHint: 'Export the program from its project again, then open the new file.',
    issue: (line: number, message: string) => `Line ${line}: ${message}`,
    more: (n: number) => `and ${n} more`,
    runOf: (name: string) => `File ${name}`,
    startRun: 'Start run',
  },

  /**
   * DF694: the piece a start that counts on the last run is made on
   * (docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694).
   */
  piece: {
    label: 'Piece',
    same: 'Same as the last run',
    new: 'New piece',
    /** DF1186: the operator's word instead of the record ("start anyway"). */
    allCut: 'Everything before this start is cut',
    /** DF695: earlier operations the record does not show as finished; the start is allowed. */
    unfinished: (names: string) =>
      `Not known to be finished: ${names} · may cut more material than planned`,
    /** SF6: a start in the middle of an operation without a record of its cuts. */
    uncut: (operation: string, from: number, to: number, z: string | undefined, unit: string) =>
      `Not known to be cut: ${operation}, lines ${from.toLocaleString('en-GB')}–${to.toLocaleString('en-GB')}` +
      (z === undefined ? '' : ` · the tool goes down to Z ${z} ${unit}`),
    /** DF1692: neither is chosen: the last run finished, or the plan never ran. */
    pieceGate: 'Say which piece is clamped',
    uncutGate: 'Say that it is cut, or start at the operation',
    /** DF1121: what the last run finished by a toolpath the plan no longer has. */
    cutChanged: (names: string) => `${names} counts as not cut: its toolpath changed with the app`,
    /** DF1629: operations the last run finished that the plan cuts otherwise now. */
    edited: (names: string) => `Changed since it was cut: ${names}`,
    editedGate: 'Say it is cut, or start at the change',
    startAt: (name: string) => `Start at ${name}`,
    allCutHint:
      'DFYOM does not know that the earlier operations are finished. Tick this when you know they are cut in the clamped piece: the run then starts here as planned. If they are not cut, the tool goes into material too deep or at rapid speed. For this start only.',
    info: 'This start counts on what the last run cut, and DFYOM cannot see whether that piece is still clamped. Same as the last run: the finished operations count as cut. New piece: nothing counts as cut, and the run starts a new record.',
    /** What the last run's record holds ("Facing 1 finished · Pocket 1 stopped, 15:02"). */
    facts: (finished: string, stopped: string, time: string | undefined) =>
      [finished === '' ? '' : `${finished} finished`, stopped === '' ? '' : `${stopped} stopped`]
        .filter((x) => x !== '')
        .join(' · ') + (time === undefined ? '' : `, ${time}`),
  },
  /** docs/modes/run-air-pass.md#ui */
  airPass: {
    name: 'Air pass',
    choice: 'Run',
    cut: 'Cut',
    info: 'Cut runs the program. Air pass runs the same program above the stock with the spindle and coolant off, to check the zero, the clamps and the travel. Nothing is cut and the work zero stays.',
    start: 'Start air pass',
    startAtLine: (n: number) => `Start air pass at line ${n.toLocaleString('en-GB')}`,
    startCut: 'Start the cut',
    finalizeStart: 'Finalize and start air pass',
    lift: 'Lift',
    liftHint:
      'How far every Z of the program is raised. The default keeps the lowest point clear of the stock top. Empty: the default.',
    liftInvalid: 'Not a length of 0 or more',
    stockTop: 'Stock top',
    stockTopHint:
      'The highest point of the stock above the work zero. 0: Z is zeroed on the stock top. Of a DFYOM file for a tilted setup it is read from the file.',
    stockTopInvalid: 'Not a length',
    over: (gap: string, unit: string) => `Lowest point ${gap} ${unit} over the stock`,
    into: (depth: string, unit: string) => `Lowest point ${depth} ${unit} into the stock`,
    lowered: (n: number) => `${n} ${n === 1 ? 'retract' : 'retracts'} lowered to the Z top`,
    loweredHint:
      'These moves would pass the top of the Z travel, so they run just below it. They stay at or above their height in the cut.',
    low: 'Low lift',
    lowHint: (lift: string, unit: string) =>
      `Below the default of ${lift} ${unit}: the tool can touch the stock with the spindle off.`,
    lowConfirm: 'Run with this lift',
    lowGate: 'Confirm the low lift',
    spindle: 'Spindle off',
    spindleHint: 'The program does not start the spindle, and stops one that is on.',
    spindleManual: 'Switch the spindle off by hand',
    spindleManualHint:
      'This machine’s spindle has no command: DFYOM can neither stop it nor see it.',
    cutFindings: 'The cut does not fit',
    cutFindingsHint:
      'The air pass fits the travel, the cut at this work zero does not. Start the cut will refuse until the zero or the plan changes.',
    chip: (lift: string, unit: string) => `Air pass · Z +${lift} ${unit}`,
    done: (time: string) => `Air pass complete · ${time}`,
    doneHint: 'Nothing was cut. Start the cut checks everything again.',
    stopped: 'Air pass stopped',
    stoppedHint:
      'Nothing was cut, so there is nothing to resume: start the air pass or the cut again.',
    failed: 'Air pass failed',
    notStarted: 'Air pass did not start',
    toolChange: (n: number) => `Tool change ${n} · Air pass`,
    /** docs/modes/run-air-pass.md#keep-this-tool-ap2 */
    keepTool: 'Keep this tool',
    keepToolHint: 'Goes on with the tool in the spindle and its Z zero',
    /** The gCode panel's mark of a raised Z. */
    liftedDescription: 'Marked heights are raised by the air pass.',
    failure: {
      noRoomTitle: 'Not enough Z travel for the air pass',
      noRoomHint: (missing: string, fits: string | undefined, unit: string) =>
        `The lifted program needs ${missing} ${unit} more above the stock.${fits === undefined ? '' : ` A lift of ${fits} ${unit} fits.`}`,
      /** Continue after a tool change. */
      overHint: (by: string, unit: string) =>
        `With this tool’s Z zero the air pass goes ${by} ${unit} over the Z top. Set Z zero again, or stop and start it with a lift ${by} ${unit} smaller.`,
      raiseTitle: 'Tool too low',
      raiseHint: (z: string, unit: string) =>
        `The program moves across before it gives a height. Raise the tool to Z ${z} ${unit} or more.`,
      machineLowTitle: 'Machine move too low',
      machineLowHint: (by: string, unit: string) =>
        `A G53 move of the program goes ${by} ${unit} too low over the stock with this tool’s Z zero. Set Z zero again, or stop.`,
      lineTitle: (n: number) => `No air pass: line ${n.toLocaleString('en-GB')}`,
      stockTopTitle: 'Stock top not known',
      stockTopHint:
        'The stock reaches above Z0 in this setup, and the file does not say how far. Enter the stock top.',
      tooLowTitle: 'Lift too low',
      tooLowHint: (depth: string, unit: string) =>
        `The tool would go ${depth} ${unit} into the stock with the spindle off. Raise the lift.`,
    },
  },

  preflight: {
    title: 'Start run?',
    description: 'Check the run before the machine moves.',
    /** DF1360: the program holds a wire brush. */
    brushEyes: 'Wire brush: wear eye protection, it loses bristles',
    /** DF308: the (i) the description sits behind. */
    info: 'About starting a run',
    plan: 'Plan',
    setup: 'Setup',
    setupOf: (name: string, n: number, total: number) => `${name} (${n} of ${total})`,
    machine: 'Machine',
    target: 'Target',
    virtualTarget: (scale: string) => `Simulation at ${scale}`,
    serialTarget: (path: string, baud: number) => `Serial port ${path} at ${baud} baud`,
    workZero: 'Work zero (G54, machine coordinates)',
    /** DF1605: the corner or point of the setup it is ("front left on the machine (…)"). */
    zeroWhere: 'Zero on the stock',
    tools: 'Tools in order',
    /** DF712: the first tool is not known to be in the spindle. */
    waitsForTool: 'Waits for the first tool',
    waitsForToolHint:
      'DFYOM does not know that this tool is in the spindle: another one was used last, a tool change was stopped, or nothing is recorded for this machine. The run stops at its first tool for the change and its Z zero before it moves down.',
    /** DF1572: Z0 is on another surface than the first tool needs, which cuts at once. */
    zeroOther: 'Z0 is on another surface than the first tool needs',
    zeroUnknown: 'Surface of Z0 not known',
    /** DF1628: the zero was set with another tool than the first one, which cuts at once. */
    zeroTool: 'Z0 set with another tool',
    zeroSetWith: 'Z0 set with',
    zeroFirstTool: 'First tool',
    zeroToolHint:
      'Another tool may reach lower or less far, and every cut would be off by the difference. If you changed the tool by hand and touched off with it, Z0 is right.',
    zeroOn: 'Z0 is on',
    zeroNotKnown: 'Not known',
    zeroNeeds: 'First tool needs',
    zeroTooDeep: (depth: string, unit: string) => `Every cut would go ${depth} ${unit} too deep.`,
    zeroTooHigh: (height: string, unit: string) =>
      `Every cut would stay ${height} ${unit} too high. A Z zero set by hand counts as the stock top: if you touched off on that surface, it is right.`,
    zeroUnknownHint:
      'G54 Z changed outside DFYOM, or its record was lost, so the cuts could go too deep.',
    setZZero: 'Set Z zero…',
    noTools: 'No tools assigned',
    /** DF831: a setup that mills nothing, zeroed with the laser's leg: no tool at all. */
    legZero: 'None · laser leg',
    legZeroHint:
      'This setup mills nothing: no tool goes in the spindle and the spindle stays off. Lower the laser leg onto the stock, touch off or probe Z there, and raise the leg before the start.',
    /** Hardening DF292: the setup's open Plan findings (errors and warnings), a link to Plan. */
    planChecks: 'Plan checks',
    /** Alpha SF8, SF9: what the plan does not know about the holding, as plain facts. */
    clamps: 'Clamps',
    clampsNone: (clearance: string, unit: string) =>
      `None declared · travels at ${clearance} ${unit}`,
    clampsNoneHint:
      'The program travels at the clearance height as if nothing stood above the stock, and moves are not checked against clamps. Declare clamps under Workholding in Plan.',
    belowStock: 'Below the stock',
    belowStockValue: (depth: string, unit: string) => `${depth} ${unit} · no base declared`,
    belowStockHint:
      'Through cuts go this far below the stock, into what lies under it. Put a spoilboard there, and declare it under Workholding in Plan.',
    /** DF1187: the group of passes marked as cut, over the facts. */
    cutPassCheck: 'Marked as cut',
    /** DF1238: the start refused on a new piece, behind the (i) of its title. */
    cutPassNewPiece: (passes: string) =>
      `${passes} is marked as cut in the plan, but nothing is cut on a new piece. Clear marks puts it back in the program.`,
    planChecksNone: 'None open',
    planChecksReading: 'Reading…',
    planChecksCount: (errors: number, warnings: number, notes = 0) =>
      [
        errors === 0 ? '' : `${errors} ${errors === 1 ? 'error' : 'errors'}`,
        warnings === 0 ? '' : `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`,
        // UXD-15: the notes are named when there is nothing else
        errors + warnings > 0 || notes === 0 ? '' : `${notes} ${notes === 1 ? 'note' : 'notes'}`,
      ]
        .filter((x) => x !== '')
        .join(' · '),
    showInPlan: 'Show in Plan',
    planChecksList: 'Plan checks of this setup',
    /** The program's `plan.overcut` errors, over the facts, with Continue anyway. */
    overcut: 'Cuts into the part',
    continueAnyway: 'Continue anyway',
    continueAnywayHint:
      'The program removes material that the design keeps. Tick it only if that is fine for this piece; it counts for this start.',
    overcutGate: 'Fix the overcut or tick Continue anyway',
    /** Rule `failed`: the program could not be compared (DF1482). */
    notCompared: 'Not compared with the design',
    notComparedHint:
      'Whether the program cuts into the part is not known. Tick it only after a look in Simulation; it counts for this start.',
    notComparedGate: 'Not compared with the design: tick Continue anyway',
    /** Rule `oldSplit`: a piece of an old split of a framed part. */
    oldSplit: 'Holes in the wrong place',
    oldSplitHint:
      'The holes of this piece are not where the design has them. Tick it only if that is fine for this piece; it counts for this start.',
    oldSplitGate: 'Holes in the wrong place: update the plan or tick Continue anyway',
    /** Rule `misplacedCopies`: copies an earlier version mirrored about another line. */
    misplacedCopies: 'Copies in the wrong place',
    misplacedCopiesHint:
      'Mirrored copies in this plan are not where the design puts them. Tick it only if that is fine for this piece; it counts for this start.',
    misplacedCopiesGate: 'Copies in the wrong place: tick Continue anyway',
    /** DF702: the changed stock's own list, above the facts. */
    stockCheck: 'Plan’s stock',
    /** Hardening DF550 (UX audit 3 H5): the later setups' errors, before setup 1 is cut. */
    laterSetups: 'Later setups',
    laterSetupsNone: 'No errors',
    laterSetupCount: (n: number, errors: number) =>
      `Setup ${n}: ${errors} ${errors === 1 ? 'error' : 'errors'}`,
    laterSetupsList: 'Errors in later setups',
    laterSetup: (n: number, name: string) => `Setup ${n} · ${name}`,
    softLimits: 'Soft limits',
    softLimitsChecking: 'Checking…',
    softLimitsOk: 'Inside the travel at this work zero.',
    /** DF1587: a later tool that will not reach by the plan's stickouts; its sentence is the (i). */
    softLimitsFirstTool: 'First tool: inside the travel at this work zero.',
    laterTool: (n: number, tool: string, by: string, unit: string, end: 'low' | 'high' | 'both') =>
      end === 'both'
        ? `Tool ${n} · ${tool}: no stock height fits, ${by} ${unit} missing`
        : `Tool ${n} · ${tool}: ${by} ${unit} past the Z ${end === 'low' ? 'bottom' : 'top'}`,
    /** DF178, DF1229: a real connection whose machine is not this plan's copy. */
    machineDiffers: (fields: readonly string[]) =>
      `This plan’s machine copy differs from the connected machine (${fields.join(', ')}). The plan’s copy is used, and the controller’s settings are checked against it.`,
    /** One `softLimit` finding (DF46), lengths already in the project's unit. */
    softLimitsAxis: (
      axis: string,
      from: string,
      to: string,
      min: string,
      max: string,
      unit: string,
    ) =>
      `${axis} leaves the travel: the program spans ${from} to ${to} ${unit}, the travel is ${min} to ${max} ${unit}.`,
    /** DF259: one `softLimit` finding, compact: the program's span of the travel; details in its (i). */
    softLimitsNeed: (axis: string, span: string, room: string, unit: string) =>
      `${axis} needs ${span} of ${room} ${unit}`,
    /**
     * DF259: the run refused at this work zero, as an error: per axis the overrun and the zero's
     * move (`ends`: the axis's [low, high] end; `ways`: the zero's move [towards −, towards +]).
     */
    refusal: {
      title: 'Program outside the travel',
      about: 'About the program outside the travel',
      help: 'At this work zero the program runs past the end of the machine’s travel, where GRBL’s soft limits would stop it with an alarm. Move the work zero by the amount shown (jog there and set the zero again), or change the plan; the check runs again when the zero changes.',
      past: (axis: string, by: string, unit: string, end: string, move: string, way: string) =>
        `${axis}: ${by} ${unit} past the ${end} end · move zero ${move} ${unit} ${way}`,
      tooLong: (axis: string, by: string, unit: string) =>
        `${axis}: ${by} ${unit} longer than the travel · no work zero fits`,
      ends: {
        x: ['left', 'right'],
        y: ['front', 'back'],
        z: ['bottom', 'top'],
      } as Record<'x' | 'y' | 'z', readonly [string, string]>,
      ways: {
        x: ['left', 'right'],
        y: ['to the front', 'to the back'],
        z: ['down', 'up'],
      } as Record<'x' | 'y' | 'z', readonly [string, string]>,
    },
    /** v0.5 RV7: one `workArea` finding: inside the travel, outside the marked work area. */
    softLimitsArea: (
      axis: string,
      from: string,
      to: string,
      min: string,
      max: string,
      unit: string,
    ) =>
      `${axis} leaves the work area: the program spans ${from} to ${to} ${unit}, the work area is ${min} to ${max} ${unit}.`,
    /** DF169: the tool-change position below the clearance at this work zero (machine Z). */
    toolChangeLow: (lift: string, clearance: string, unit: string) =>
      `Tool changes would move down: the tool-change height is machine Z ${lift} ${unit}, below the clearance height at this work zero (machine Z ${clearance} ${unit}). Raise it in Machine settings › Tool change.`,
    /**
     * DF176: one operation alone is longer than the travel, so no work zero helps; for a facing
     * the overshoot that fits (`fits`, lengths in the project's unit) or a larger tool.
     */
    softLimitsTooLong: (
      operation: string,
      size: string,
      excess: string,
      unit: string,
      facing?: { overshoot: string; fits?: string },
    ) =>
      `${operation} alone spans ${size} ${unit}, ${excess} ${unit} more than the travel: no work zero fits it.` +
      (facing === undefined
        ? ''
        : facing.fits === undefined
          ? ` No overshoot fits it (now ${facing.overshoot} ${unit}): face with a larger tool.`
          : ` Set its overshoot to ${facing.fits} ${unit} (now ${facing.overshoot} ${unit}), or face with a larger tool.`),
    /** Alpha UXR8: the row while the check waits for what blocks the start. */
    softLimitsNotChecked: 'Not checked',
    noWorkZero: 'No work zero is set: set X, Y and Z on the stock.',
    /** Beside Start, in a few words (`shortReason`). */
    reason: {
      travel: 'Outside the travel',
      settings: 'Settings differ',
      limits: 'Limits off',
      planErrors: 'Errors in the plan',
      file: 'File refused',
      allCut: 'Nothing to cut',
    },
    /** DF1665: the status beside Start; what it asks leads to its section (`StartAsk`). */
    checksProgram: 'Program and travel',
    checksLine: 'Start line and travel',
    checksAir: 'Air pass and travel',
    checking: 'Checking…',
    ready: 'Ready',
    starting: 'Starting',
    asks: {
      resume: 'Where to resume?',
      line: 'Which line?',
      changed: 'Program changed',
      align: 'Confirm the alignment',
      zero: 'Work zero right?',
      z: 'Set Z zero',
      lift: 'Low lift?',
      piece: 'Same cuts?',
      uncut: 'Already cut?',
      marked: 'Marks right?',
      overcut: 'Cuts into the part',
      laser: 'Laser safety',
    },
    lineGate: 'Choose the line to start at',
    softLimitsFix: 'Move the work zero so the program fits the travel, then start again.',
    softLimitsDetails: (axis: string) => `About ${axis} and the travel`,
    softLimitsFailed: 'The soft-limit check failed:',
    checksTitle: 'Before you start',
    start: 'Start run',
    /** Real connection (docs/modes/run-machine.md#pre-flight-on-a-real-machine). */
    startMachine: 'Start on the machine',
    /** DF227 SM1: the simulation's primary (docs/modes/run-simulation.md#ui-sketch). */
    startSimulation: 'Start simulation',
    planStatus: 'Plan status',
    airCut: 'First run of this program? Choose Air pass, or trace the outline first.',
    /** DF172 OT1: the pre-flight's outline row (docs/modes/run-tool-setter-outline.md#ui-sketch). */
    outline: 'Outline',
    outlineHint: (height: string, unit: string) =>
      `Trace where the job cuts, spindle off, at Z ${height} ${unit} above the stock top.`,
    outlineNone: 'The program has no cutting moves.',
    outlineWait: 'After the soft-limit check.',
    outlineFailed: 'The check failed, so the outline is unknown.',
    /** DF639: the row's label when the check failed (`outlineFailed` under its (i)). */
    outlineUnknown: 'Unknown',
    notFinalized: 'A real machine runs only finalized plans. Finalize the plan in Plan mode first.',
    /** DF143: "Finalize and start" (docs/modes/run-machine.md#pre-flight-on-a-real-machine). */
    finalizeOffer:
      'A real machine runs only finalized plans. Finalize and start finalizes this plan (it becomes read-only; set it back to Settled design in Plan to edit it), then starts.',
    finalizeStart: 'Finalize and start',
    finalizing: 'Finalizing…',
    finalizeFailed: 'The plan could not be finalized:',
    /** DF135 Q199 (cut-state.md § A new blank): every operation of the setup is already cut. */
    allCut: (setup: string) =>
      `Everything in ${setup} is marked already cut. Cutting a new blank? Clear the marks to cut it all again.`,
    allCutGate: (setup: string) =>
      `Nothing to cut in ${setup}: every operation is marked already cut.`,
    clearMarks: 'Clear marks',
    /** UXR2 (cut-state.md § Design marks at a start): the operations a start leaves out. */
    markedCut: {
      title: 'Marked as cut, left out',
      tick: 'Already cut in this piece',
      hint: 'These operations are marked as cut in Design, so the program leaves them out and what follows counts on them. If the clamped piece is not cut there, the tool goes into full material. Clear marks puts them back in the program.',
      gate: 'Marked operations: already cut in this piece? Tick it, or clear the marks.',
    },
    allCutSnapshot: (plan: string, status: string) =>
      `${plan} (${status}) keeps its own copy of the marks: after clearing them, rebuild it in Plan (Settled design, then Rebuild).`,
    allCutCleared: (plan: string) =>
      `The marks are cleared in Design. ${plan} keeps its own copy until it is rebuilt in Plan (Settled design, then Rebuild).`,
    settingsMismatch: 'The controller’s settings differ from the plan’s machine (see Connection).',
    laserMode: 'The controller is in laser mode (see Connection).',
    headRestore: 'The spindle’s settings are not restored after the laser (see Connection).',
    limitsRestore: 'Soft and hard limits are off after a work area calibration (see Connection).',
    cancel: 'Cancel',
    /** Resume mode (M5, docs/modes/run-machine.md#section-resume-m5). */
    resumeTitle: 'Resume run?',
    resumeDescription: 'Restart the program at the start of an operation, never inside one.',
    resumeAt: 'Resume at',
    resumePoint: (label: string, tool: number, toolName: string) =>
      `${label} · tool ${tool}: ${toolName}`,
    resumePointLaser: (label: string, laser: string) =>
      `${label} · laser${laser === '' ? '' : ` ${laser}`}`,
    stoppedHere: (point: string) => `${point} (stopped here)`,
    /** DF1222: the options before the operations; the first is the default. */
    resumeNear: (line: number) => `Near where it stopped · line ${line.toLocaleString('en-GB')}`,
    resumePass: (line: number) => `Start of that pass · line ${line.toLocaleString('en-GB')}`,
    resumeNote:
      'The run waits at the tool first: check or change it and set Z zero, then continue. The spindle starts and the machine moves to the operation’s start at the clearance height.',
    resumeLineNote:
      'The run waits at the tool first: check or change it and set Z zero, then continue. The spindle starts, and the tool goes down at the plunge feed where it has already cut.',
    resume: 'Resume run',
    resumeMachine: 'Resume on the machine',
    /** DF85: the plan was edited since the stop. */
    planChanged:
      'The plan changed since the stop: the resumed program is exported from the current plan.',
    stoppedRemoved:
      'The operation the run stopped in is no longer in this setup. Choose where to resume.',
    /** RE6: the run had a chamfer or fillet the plan leaves out now. */
    stoppedNotCut: (name: string) =>
      `The run stopped in ${name}, which is not cut any more: its finding in Plan says why. Choose where to resume.`,
    notCutNow: (names: readonly string[]) =>
      `Not cut any more: ${names.join(', ')}. The finding in Plan says why.`,
    reordered: 'The operations were reordered since the stop. Check where to resume.',
    /** DF248: where the resume starts and how it was found (labels; the sentences are the (i)). */
    resumeStartsAtLabel: 'Starts at',
    resumeStartsAt: (place: string | undefined, line: number) =>
      `${place === undefined ? '' : `${place} · `}line ${line.toLocaleString('en-GB')}`,
    resumeStartReading: 'Reading the program…',
    resumeMappedLabel: 'Mapped',
    resumeMapped: { same: 'Same program', operation: 'By operation', none: 'Not mapped' },
    resumeMappedHint: {
      same: 'The plan is unchanged: the resume starts at the start of the chosen operation or pass in the program that ran.',
      operation:
        'The plan changed since the stop, so the program is exported again from the current plan and its line numbers differ. The stop is found by its operation and pass, never by its line: the resume starts at the first line of that pass in the new program.',
      none: 'The operation the run stopped in is no longer in this setup, so nothing maps to it. Choose where to resume.',
    },
    resumeCopyHint:
      'In a Clones the pass starts again at its first copy: copies already cut are cut again in the air unless marked already cut.',
    resumeNotMapped: 'Not mapped: choose where to resume',
    resumeChoose: 'Choose…',
    /** DF93: a file run. */
    file: 'File',
    fileSettingsMismatch:
      'The controller’s settings differ from the connection’s machine (see Connection).',
  },

  toolChange: {
    title: (n: number) => `Tool change ${n}`,
    description: (name: string) => `The run waits. Change to ${name}, set Z zero, then continue.`,
    /** DF635: the (i) the description sits behind (the cards say the steps). */
    info: 'About tool changes',
    /**
     * DF206: the steps as cards, the important part bold; raising and continuing share the last
     * card when the program raised the spindle (DF169: Machine settings › Tool change sets where).
     * DF635 (UX audit 2026-12-12 L2): each card a title and facts; its sentence is its (i).
     */
    cards: (
      name: string,
      surface?: string,
      spot?: string,
      raisedTo?: string,
      /**
       * DF172 TS2: the tool setter: `rezero` with a valid reference (measured at `since`), the
       * touch-off card then re-zeroes on it; `measure` without one, a first card to measure the
       * tool still in the spindle; absent: no setter spot.
       */
      setter?: { readonly mode: 'rezero'; readonly since: string } | { readonly mode: 'measure' },
      /** In an air pass: the spindle stays off, and a floor to touch off on is not cut yet. */
      air = false,
      /** DF978: the place on the stock top, as the plan knows it (with no `surface`). */
      top?: TopPlace,
      /** DF1692: the tool is not known to be over the surface (`ToolChangeInfo.away`). */
      away = false,
    ): StepCard[] => [
      ...(setter?.mode === 'measure'
        ? [
            {
              bold: 'Measure the tool in the spindle on the tool setter',
              rest: ' · before the change',
              info: 'Measure it before you take it out: DFYOM keeps where the setter lies.',
            },
          ]
        : []),
      ...(raisedTo === undefined
        ? [
            {
              bold: 'Raise the spindle',
              rest: ' · jog Z+',
              info: 'Raise it clear of the part. DFYOM’s own programs rise to the tool-change height set in Machine settings › Tool change.',
            },
          ]
        : []),
      changeTo(name),
      ...(away && setter?.mode !== 'rezero'
        ? [
            {
              bold: `Jog over ${surface ?? overTop(top)}`,
              rest: spot === undefined ? ' · no spot is known' : ` · at ${spot}`,
              info: `${spot === undefined ? 'No spot is known for certain on this piece, so the program does not move the tool to one' : 'The tool does not stand at the spot'}. Touched off over a cut, Z0 is that cut’s floor, and the next tool cuts that much too deep.`,
            },
          ]
        : []),
      setter?.mode === 'rezero'
        ? {
            bold: 'Re-zero the new tool on the tool setter',
            rest: ` · Z for ${surface ?? topName(top)}`,
            info: `DFYOM moves to the setter, probes and sets Z for ${surface ?? topName(top)}. The plate must not have moved since ${setter.since}.${spot === undefined ? '' : ` Or touch off on ${surface ?? (top === undefined ? topName(top) : topPlaceText(top, undefined))} at ${spot}.`}`,
          }
        : {
            bold: 'Touch off the new tool',
            rest: ` · ${surface === undefined ? (spot === undefined && top === undefined ? '' : `on ${topName(top)}${spot === undefined ? '' : ` at ${spot}`} · ${(top === undefined ? [] : topNotes(top)).map((n) => `${n} · `).join('')}`) : `on ${surface}${spot === undefined ? '' : ` at ${spot}`} · `}set Z zero`,
            ...(surface === undefined && top !== undefined && topNotes(top).length > 0
              ? { info: topInfo(top, spot) }
              : {}),
            ...(air && surface !== undefined
              ? {
                  info: `An air pass cuts nothing, so ${surface} may not be cut yet: touch off on the stock there. The tool then only runs higher.`,
                }
              : {}),
          },
      {
        bold: 'Continue',
        rest: air
          ? ' · spindle off, the air pass goes on'
          : raisedTo === undefined
            ? ' · spindle on, the run goes on'
            : ` · spindle on, down from machine Z ${raisedTo}`,
        info: air
          ? `Once ${name} is in and Z is set: the air pass goes on over the stock. The spindle stays off.`
          : raisedTo === undefined
            ? `Once ${name} is in and Z is set: the spindle starts and the run goes on.`
            : `Once ${name} is in and Z is set: the spindle starts and goes back down from the tool-change height (machine Z ${raisedTo}; Machine settings › Tool change sets it).`,
      },
    ],
    /** UXR4: Z was not set for this tool (inline, in the last card); `start`: at a run's first tool. */
    zUnset: {
      tool: 'Z not set for this tool · set Z zero or probe Z',
      start: 'Z set before the start · right only for this tool on this stock',
    },
    /** UXR4: in place of Continue while Z is not set: the run goes on with the zero it has. */
    zIsRight: 'Z is already right',
    /** DF1570: that zero is on another surface than this tool needs, or on one not known. */
    zeroOther: (on: string | undefined, needed: string) =>
      `${on === undefined ? 'Surface of Z0 not known' : `Z0 is on ${on}`} · this tool needs ${needed}`,
    /** DF1628: at a run's first tool: the zero was set with another tool. */
    zeroTool: (set: string, needed: string) => `Z0 set with ${set} · this tool is ${needed}`,
    withStickout: (name: string, stickout: string) => `${name}, stickout ${stickout}`,
    zAnyway: 'Use this Z anyway',
    /** DF1217: the zero set for this tool against the last tool's and the two stickouts. */
    zeroOff: {
      title: 'Z zero not where expected',
      about: 'About the expected Z zero',
      line: (by: string, unit: string, higher: boolean, than: string) =>
        `${by} ${unit} ${higher ? 'higher' : 'lower'} than ${than} and the stickouts give · check the stickout and the touch-off surface`,
      help: 'DFYOM expects this Z zero at the last tool’s, moved by the difference between the two stickouts in the plan. The stickouts are the plan’s, not measured. A tool set to another stickout is fine once it is touched off, as long as its holder clears the part. A touch on another surface is not: touch off again.',
    },
    /** DF1216: the program does not fit the travel at the zero set for this tool. */
    travel: {
      title: 'Program outside the travel',
      titleArea: 'Program outside the work area',
      about: 'About the program and the travel with this tool',
      help: 'The deepest and highest points up to the next tool change, at the zero set now, against the machine’s travel. A tool that sticks out too little puts Z zero too low: the machine would run onto its limit switch while cutting. Change the stickout, touch off again, and Continue comes back. A longer tool or a thicker spoilboard helps too.',
      helpArea:
        'The deepest and highest points up to the next tool change, at the zero set now, against the marked work area. A tool that sticks out too little puts Z zero too low. Change the stickout and touch off again, and Continue comes back.',
      deep: (z: string, by: string, unit: string) =>
        `Goes down to Z ${z} ${unit}, ${by} ${unit} too deep · pull the tool out at least ${by} ${unit}, touch off again`,
      high: (z: string, by: string, unit: string) =>
        `Goes up to Z ${z} ${unit}, ${by} ${unit} too high · push the tool in at least ${by} ${unit}, touch off again`,
      side: (axis: string, by: string, unit: string, end: string, way: string) =>
        `${axis}: ${by} ${unit} past the ${end} end · move zero ${by} ${unit} ${way}`,
      tooLong: (axis: string, by: string, unit: string) =>
        `${axis}: ${by} ${unit} longer than the room · no zero fits, stop and change the plan`,
    },
    setZ: 'Set Z zero here',
    continue: 'Continue',
    /** DF206: the left column's regions. */
    controls: 'Jog and Z zero',
    steps: 'Steps',
    announce: (n: number, name: string) => `Tool change ${n}: change to ${name}. The run waits.`,
  },

  setupChange: {
    title: (n: number, name: string) => `Setup change: setup ${n}, ${name}`,
    /**
     * DF207: the setup's state to check, not a flip instruction (the stock may already lie so);
     * DF291: a tilted setup names its plane and fixture.
     */
    description: (n: number, face: string, tilt?: { plane: string; fixture: string }) =>
      tilt === undefined
        ? `Setup ${n - 1} is done. Setup ${n} cuts the ${face} face: check the stock, set the work zero, then start.`
        : `Setup ${n - 1} is done. Setup ${n} cuts ${tilt.plane} on the ${tilt.fixture}: check the stock, set the work zero, then start.`,
    /** DF308: the (i) the description sits behind (the cards say the steps). */
    info: 'About setup changes',
    picture: (
      up: string,
      front: string,
      right: string,
      zero = 'front left on the machine',
      tilt?: string,
    ) =>
      `The stock on the machine${tilt === undefined ? '' : ` on the ${tilt}`}: ${up} face up, ${front} face towards you, ${right} face on the right. The work zero is ${zero}.`,
    /** DF291: the work zero in the picture's label (`SetupZero`, from the export's header). */
    pictureZero: (z: SetupZero) =>
      z.point !== undefined
        ? `on ${z.point}`
        : z.part !== undefined
          ? `the ${z.part.corner.replace(' ', '-')} corner of ${z.part.part}, ${zeroSpot(z)}`
          : z.tilt !== undefined
            ? z.offset === undefined && z.tilt.end !== undefined
              ? `the ${z.tilt.end} end of the hinge edge`
              : 'the front-left corner of the stock seen from above'
            : zeroSpot(z),
    faces: { up: 'Up', front: 'Front', right: 'Right' },
    workZero: 'Work zero',
    /** The zero to set (M7, docs/modes/run-machine.md#run-status-and-the-zero-to-set-m7). */
    zeroToSet: 'Zero to set',
    /**
     * DF291: the zero to set as the export's header says it: an axis setup's corner front left on
     * the machine (DF1605) and Z0 on that face; a tilted setup's corner seen from above
     * (the hinge edge's end when it is one) and Z0 on the plane.
     */
    zeroFact: (z: SetupZero) =>
      z.point !== undefined
        ? `X0 Y0 on ${z.point} · Z0 on the ${z.up} face`
        : z.part !== undefined
          ? `X0 Y0 on the ${z.part.corner.replace(' ', '-')} corner of ${z.part.part}: ${zeroSpot(z)} · Z0 on the ${z.up} face`
          : z.tilt !== undefined
            ? `${
                z.offset !== undefined
                  ? `X0 Y0 at X ${z.offset[0]}, Y ${z.offset[1]} from the front-left corner seen from above`
                  : z.tilt.end !== undefined
                    ? `X0 Y0 at the ${z.tilt.end} end of the hinge edge`
                    : 'X0 Y0 at the front-left corner seen from above'
              } · Z0 on the plane${z.tilt.below === undefined ? '' : `, ${z.tilt.below} below the highest point`}`
            : `X0 Y0 ${zeroSpot(z)} · Z0 on the ${z.up} face`,
    /** DF978: where the setup's first tool touches off Z. */
    touchOff: 'Touch off Z',
    touchOffValue: (top: TopPlace) =>
      [topName(top).replace(/^the (.)/, (_, c: string) => c.toUpperCase()), ...topNotes(top)].join(
        ' · ',
      ),
    touchOffInfo: topInfo,
    /** DF978: the first tool zeroes on another surface: the run waits for it (DF69). */
    touchOffLater: (surface: string, blocked: boolean) =>
      `${surface}${blocked ? ' · no spot clear of the workholding' : ''} · at tool change 1`,
    stockOnMachine: 'Stock on the machine',
    /** SM-10e: a tilted setup's fixture, tilt and height. */
    fixture: 'Fixture',
    fixtureValue: (fixture: string, angle: string, edge: string, height: string | undefined) =>
      [fixture, angle, edge, height ?? 'height unknown'].join(' · '),
    /** DF291: a tilted setup's hinge edge, in part words, and where it goes on the machine. */
    hinge: 'Hinge edge',
    hingeValue: (edge: string, side: HingeSide) =>
      `${edge.charAt(0).toUpperCase()}${edge.slice(1)} · ${HINGE_SIDE[side]}`,
    /** DF198 BH5: the setup's bed bolts by hole ("B2, B10, O2, O10"). */
    bedBolts: 'Bed bolts',
    zeroLabel: 'X0 Y0',
    /**
     * DF207: the cards; the last one is the start (`startCard`). DF291: a tilted setup's first
     * card sets the fixture's angle and lays the stock with its hinge edge on the low side; the
     * zero card says what the export's header says.
     */
    cards: (
      n: number,
      up: string,
      z: SetupZero,
      push?: string,
      tilt?: SetupTiltStep,
      turned?: { readonly from: number; readonly turn: SetupTurn },
    ): StepCard[] => [
      push !== undefined
        ? { bold: push, rest: ' Jog Z+ clear first.' }
        : tilt !== undefined
          ? {
              bold:
                tilt.fixture === 'wedge'
                  ? `Lay the stock on the ${tilt.angle} wedge`
                  : `Set the ${tilt.fixture === 'sineVise' ? 'sine vise' : 'angle plate'} to ${tilt.angle}`,
              rest: `: ${up} face up, the ${tilt.edge} on the low side, ${HINGE_SIDE[tilt.side]}. Jog Z+ clear first.${turned === undefined ? '' : ` From setup ${turned.from}: ${setupTurnMessages.inside(turned.turn)}.`}`,
            }
          : turned !== undefined && (turned.turn.up ?? turned.turn.turn) !== undefined
            ? {
                // DF1604: a blank board shows no front: the turn itself, from the setup before
                bold: setupTurnMessages.words(turned.turn),
                rest: ` (from setup ${turned.from}). ${up.charAt(0).toUpperCase()}${up.slice(1)} face up, clamped. Jog Z+ clear first.`,
              }
            : {
                bold: `Setup ${n} cuts the ${up} face`,
                rest: `: ${turned === undefined ? `${up} face up, as in the picture, clamped` : `the stock stays as it lies, ${up} face up, clamped`}. Jog Z+ clear before you turn or re-clamp it.`,
              },
      z.point !== undefined
        ? {
            bold: `Set the work zero on ${z.point}`,
            rest: `: X and Y on the mark, Z on the ${z.up} face.`,
          }
        : z.part !== undefined
          ? {
              bold: `Set the work zero on the ${z.part.corner.replace(' ', '-')} corner of ${z.part.part}`,
              rest: `: touch off the corner ${stockCorner(z)}${z.offset === undefined ? '' : `, then X0 Y0 at X ${z.offset[0]}, Y ${z.offset[1]} from it`} (Set X/Y zero does both), Z0 on its surface.`,
            }
          : z.tilt !== undefined
            ? {
                bold: 'Set the work zero',
                rest: `: X0 Y0 ${
                  z.offset !== undefined
                    ? `at X ${z.offset[0]}, Y ${z.offset[1]} from the front-left corner of the stock seen from above`
                    : z.tilt.end !== undefined
                      ? `at the ${z.tilt.end} end of the hinge edge (the front-left corner seen from above)`
                      : 'at the front-left corner of the stock seen from above'
                }, Z0 on the plane: on the hinge edge${z.tilt.below === undefined ? '' : `, ${z.tilt.below} below the stock’s highest point`}.`,
              }
            : {
                bold: 'Set the work zero',
                rest: `: X0 Y0 ${zeroSpot(z)}, Z0 on that face.`,
              },
    ],
    /**
     * DF208: the last card: the tools and what Start does. `change`: another tool is in the spindle
     * (or unknown), so the run starts at tool change 1.
     */
    /** DF831: a setup that mills nothing, zeroed with the laser's leg. */
    legStartCard: (n: number): StepCard => ({
      bold: `Start setup ${n} with the laser`,
      rest: ': no tool in the spindle. Lower the laser leg onto the stock, touch off or probe Z there, and raise the leg first.',
    }),
    startCard: (
      n: number,
      first: string | undefined,
      inSpindle: string | undefined,
      change: boolean,
    ): StepCard =>
      change
        ? {
            bold: `Start setup ${n} at tool change 1`,
            rest: `: ${first ?? 'another tool'} first${inSpindle === undefined ? '' : `, not the ${inSpindle} in the spindle`}. The run waits at the tool-change height for the change and touch-off.`,
          }
        : {
            bold: `Start cutting setup ${n}`,
            rest: ` with ${first ?? 'the tool'} in the spindle: cutting starts at once, no tool change.`,
          },
    /**
     * SO5: the optional "Check the zero" card before the start card: Scratch outline… hands over
     * to the scratch dialog (docs/plans/proposal-scratch-outline.md#setup-change-dialog).
     */
    scratch: {
      bold: 'Check the zero',
      rest: ' (optional)',
      button: 'Scratch outline…',
      /** The card's (i) and (SOQ11) the gate before the zero is set in the prompt. */
      info: {
        about: (depth: string) =>
          `Scratch the stock outline ${depth} deep with the tool in the spindle: the line shows where the program thinks the stock is. An uneven gap to the edges: X/Y is off; no line: Z is high; a deep groove at the start: Z is low.`,
        why: 'Set X, Y and Z zero on the turned stock first (Zero X, Zero Y, Zero Z or Probe Z beside the steps): the zero now is the last setup’s, and a scratch there checks nothing.',
      },
      /** DF633 (UX audit 2026-12-12 H4): names the cause, not "not set" beside a zero that is set. */
      reason: 'Last setup’s zero',
      /** The start card's note after a scratch ("Scratched 14:02"). */
      scratched: (time: string) => `Scratched ${time}`,
    },
    /** UXR3: axes not zeroed since the setup before ended; the tick is for a zero that still fits. */
    lastZero: {
      title: (axes: readonly string[]) => `Last setup’s zero: ${axes.join(', ').toUpperCase()}`,
      tick: 'Already right for this setup',
      hint: 'The work zero is still the one of the setup before. Set it again on the stock as it lies now, or tick this when it fits, for example against the same stops.',
      gate: 'Set the work zero, or say it is already right',
    },
    /** DF1484: the same question in the pre-flight, for a setup the zero was not set for. */
    otherZero: {
      title: (axes: readonly string[]) => `Zero of another setup: ${axes.join(', ').toUpperCase()}`,
      unknown: (axes: readonly string[]) => `Zero set earlier: ${axes.join(', ').toUpperCase()}`,
      hint: 'The work zero was set for another setup or file. Set it on the stock as it lies now, or tick this when it fits, for example against the same stops.',
      unknownHint:
        'The controller kept this work zero from before; which setup it was set for is not known. Set it on the stock as it lies now, or tick this when the stock has not moved since.',
      steps: 'Setup change steps…',
    },
    firstTool: 'First tool',
    /** DF831: no tool: the laser's leg takes Z0. */
    legZero: 'None · laser leg',
    inSpindle: 'In the spindle',
    /** DF208: the spindle's tool, from the setup before (`lastOf` setup n − 1). */
    spindleTool: (name: string, n: number) => `${name} (last tool of setup ${n})`,
    unknownTool: 'Unknown',
    /** DF208: says what Start does: cut at once, or wait at the first tool's change. */
    start: (n: number, change: boolean) =>
      change ? `Start setup ${n} at tool change 1` : `Start cutting setup ${n}`,
    /**
     * Hardening DF550 (UX audit 3 H5): Start's reason while the setup's plan has errors (its
     * program can't be made), and the list's name.
     */
    planErrors: (n: number, errors: number) =>
      `Setup ${n} has ${errors === 1 ? 'an error' : `${errors} errors`} in the plan: fix ${errors === 1 ? 'it' : 'them'} in Plan, then start.`,
    planErrorsList: (n: number) => `Errors in setup ${n}`,
    /** Tiling (DF184): the push before a tile, docs/modes/tiling.md#run-t5. */
    push: (tile: number, count: number, distance: string, axis: 'x' | 'y') =>
      `Tile ${tile} of ${count}: push the stock ${distance} ${axis === 'x' ? 'to the left (−X)' : 'towards you (−Y)'}, keep it against the fence, and re-clamp it.`,
    /** DF78: the alignment step (docs/modes/alignment.md#run-the-alignment-step). */
    align: {
      title: 'Alignment',
      /** DF207: the work zero is set first, on the mark when the setup puts it on one. */
      /** DF228: the title's (i). */
      introHint: (n: number, zeroPoint?: string) =>
        `${zeroPoint === undefined ? 'Set the work zero first.' : `Set the work zero on ${zeroPoint} first (X and Y on the mark, Z on the top).`} Then the spindle points at the zero and ${n === 1 ? 'the alignment point' : `the ${n} alignment points`} in turn. Turn or slide the stock until each lines up, check it, then confirm.`,
      start: 'Start alignment',
      confirmTitle: 'Move the spindle over the alignment points?',
      confirmDescription:
        'It moves at the clearance height each time you press Previous or Next. Keep your hands clear while it moves; the spindle must be off.',
      previous: 'Previous',
      next: 'Next',
      listLabel: 'Alignment points',
      at: (x: string, y: string) => `X ${x} · Y ${y}`,
      current: 'pointer here',
      linesUp: (name: string) => `${name} lines up`,
      setZeroHere: 'Set zero here',
      setZeroHereHint: 'Sets X and Y of the work zero at the pointer; clears every check.',
      /** DF212: the row's move, for the keyboard and screen readers. */
      goToEntry: (name: string, x: string, y: string) =>
        `Move the pointer to ${name} (X ${x} · Y ${y})`,
      confirm: 'Confirm alignment',
      confirmed: (skipped: number) =>
        skipped === 0 ? 'Alignment confirmed' : `Alignment confirmed · ${skipped} not checked`,
      skipTitle: (unticked: number, all: number) =>
        `${unticked} of ${all} points not checked. Continue anyway?`,
      skipDescription: 'The setup starts without them being lined up.',
      skipConfirm: 'Continue',
      pending: 'Confirm the alignment first.',
      zeroName: 'Work zero',
      /** Q108 (assumed): a mark on a side wall checks one axis. */
      oneAxis: (axis: 'x' | 'y') => `${axis.toUpperCase()} only`,
      oneAxisHint: (axis: 'x' | 'y') =>
        `On a side of the stock: it checks ${axis.toUpperCase()} only. Lower the pointer beside the side to sight it.`,
      /** Q107 (assumed): the step is a docked Run panel; the prompt points to it. */
      panelLabel: (setup: string) => `Alignment of ${setup}`,
      handover: (n: number, zeroPoint?: string) =>
        `${zeroPoint === undefined ? 'Set the work zero, then line' : `Set the work zero on ${zeroPoint}, then line`} up the stock in the Alignment panel beside the DRO (${n === 1 ? '1 point' : `${n} points`}): the jog pad and the position stay in view while you nudge it. Come back here to start.`,
      openPanel: 'Align in the Run panel',
      /** DF1669: going on with a run that stopped: a check is worth it, the start does not wait. */
      suggested: 'Not checked since the run stopped',
      suggestedHint:
        'The run can go on without it. If the stock or the position may have moved, check the alignment first.',
      /** DF1656: confirms the step from the window that starts, without a move. */
      skip: 'Skip alignment',
      backToChange: (n: number) => `Back to the setup change (start setup ${n})`,
      setupFor: (n: number, name: string) => `Setup ${n}, ${name}`,
    },
    announce: (n: number, name: string) =>
      `Setup ${n - 1} done. Setup change to setup ${n}, ${name}: check the stock and set the work zero.`,
  },

  /** DF234 LZ3: a laser beside the spindle (docs/modes/run-laser.md). */
  laser: {
    laser: 'Laser',
    spindle: 'spindle',
    laserNamed: (name: string | undefined) => (name === undefined ? 'laser' : `laser ${name}`),
    title: (n: number, head: string) => `Head change ${n}: ${head}`,
    description: 'The run waits with the output off. Continue once the other device has no power.',
    info: 'About head changes',
    spindleOff: 'Spindle power off',
    spindleOffHint:
      'Switch the spindle’s supply off. Laser and spindle can share one signal, so the spindle would turn while the laser works.',
    /** DF832: the plan says the module is off while this setup is milled (module-clearance.md). */
    module: 'Laser module',
    moduleOff: 'Take off before milling',
    moduleOffHint:
      'The plan says the laser module is off while this setup is milled, so it is not checked against the stock and the clamps. The run stops before the laser works, to mount it again.',
    laserOff: 'Laser power off',
    laserOffHint:
      'Switch the laser’s supply off; never plug or unplug it under power. Laser and spindle can share one signal, so a powered laser would fire while the spindle runs.',
    settings: 'the controller settings',
    writes: 'Writes',
    writesHint:
      'Written to the controller and read back before the laser starts. The spindle’s own values are recorded first and go back when the laser is done, also after a stop, an alarm or a lost connection.',
    restored: 'Back in spindle mode',
    restoredHint: 'The spindle’s own values are in the controller again, read back.',
    toLaser: 'Switch to laser',
    /** DF234 LZ4: the pre-flight's safety list (docs/modes/run-laser.md#laser-safety). */
    safety: 'Laser safety',
    safetyInfo: 'the laser safety list',
    safetyHint:
      'Asked at every run. A beam over 700 nm is invisible and blinds, also as a reflection. DFYOM cannot see goggles or a shield: you confirm them.',
    goggles: (nm: string) => `Goggles for ${nm} nm on, for everyone in the room`,
    enclosure: 'Enclosure or shield closed',
    air: 'Air assist and extraction on',
    safetyGate: 'Tick the laser safety list',
    /** The steps before Start laser (docs/modes/run-laser.md#laser-steps). */
    steps: 'Before the laser fires',
    stepsHint:
      'All optional. Frame goes around the marks with the beam off. Focus check goes to the first mark; jog Z until the spot is sharp, then Focus here moves all marks by that much. Test fire burns a cross of 2 mm where the beam stands, with the power and speed of the first mark: jog over scrap first. A step is off when the program does not say enough for it.',
    frame: 'Frame',
    focus: 'Focus check',
    focusHere: 'Focus here',
    testFire: 'Test fire',
    firing: 'Firing…',
    stopStep: 'Stop move',
    focusShift: (text: string) => `Focus moved ${text}`,
    stickoutHint:
      'The focus height is right only with the tool sticking out exactly this far. With another stickout use Focus check, jog Z until the spot is sharp, then Focus here.',
    start: 'Start laser',
    startDescription:
      'The controller is in laser mode, the beam is off. Start laser burns the marks.',
    jog: 'Jog the laser',
    /** DF234 LZ5: a calibration test's steps (docs/modes/run-laser-calibration.md). */
    testDescription: 'The controller is in laser mode, the beam is off.',
    offsetSteps: 'Beam onto the mark',
    offsetStepsHint:
      'Jog until the beam stands on the tool’s mark: first with the pointer, then with Test fire, a cross of 2 mm. Jog Z until the spot is smallest. Beam on mark takes X and Y, In focus takes Z.',
    testStepsHint:
      'Frame goes around the test with the beam off. Test fire burns a cross of 2 mm where the beam stands: jog over a free place first.',
    firePower: 'Power (%)',
    fireSpeed: (unit: string) => `Speed (${unit}/min)`,
    onMark: 'Beam on mark',
    inFocus: 'In focus',
    notTaken: '–',
    notFired: 'Not fired here',
    notFiredHint:
      'No test fire was made at this place. The pointer can stand beside the real beam: fire the cross, jog until it lies on the mark, then take it again.',
    finish: 'Finish',
    badge: 'LASER',
    badgeHint: 'The controller is in laser mode ($32=1).',
    toSpindle: 'Continue with spindle',
    switching: 'Switching…',
    waiting: (n: number, head: string) => `Waiting for head change ${n}: ${head}`,
    announce: (n: number, head: string) => `Head change ${n}: ${head}`,
    /** Laser mode found at the connection, without a run of ours behind it. */
    toSpindleMode: 'Switch to spindle mode',
    toSpindleModeTitle: 'Switch to spindle mode?',
    toSpindleModeDescription:
      'Writes the machine’s spindle settings to the controller and reads them back. Switch the laser’s supply off first.',
    keep: 'Keep',
    /** The spindle's settings a laser run left (`run.head.restore`). */
    pending: 'Spindle settings not restored',
    pendingHint:
      'A laser run ended and the spindle’s settings were not written back, or were changed since. Runs wait until you restore them or keep the controller’s.',
    restore: 'Restore',
    restoredShort: 'Spindle mode restored',
    restoredAtConnectHint: (lines: readonly string[]) =>
      `A laser run ended early. The spindle’s settings are back: ${lines.join(', ')}.`,
    /** A gCode file (`run.job.check` `laserFile`). */
    file: 'Looks like a laser file',
    fileHint:
      'It changes the power inside cuts or uses M4 as laser files do, but the controller is in spindle mode: the spindle would turn at those values.',
  },

  /** DF1230: the Laser tab and its Test fire (docs/modes/run-laser.md#the-laser-tab). */
  laserTab: {
    tab: 'Laser',
    active: 'laser mode',
    wavelength: (nm: number) => `${nm} nm`,
    spindleMode: 'Spindle mode',
    laserMode: 'Laser mode',
    restorePending: 'Restore pending',
    noLaser: 'No laser head',
    /** LS2 (docs/modes/run-laser.md#over-the-point, #zero-at-beam). */
    beam: 'Beam',
    over: 'Over the point',
    sides: { spindle: 'Spindle', beam: 'Beam' },
    overHint:
      'Which one stands over the point you aim at. Beam brings the beam to where the spindle was, Spindle brings the spindle back. The machine goes up, then across, and stays up: put the laser’s leg up first, then jog down and look. A jog keeps the side; a connect, homing or Go to sets it to Spindle. The beam stays off.',
    between: 'Stopped on the way',
    betweenHint:
      'The move did not end, so neither side is over the point. Click either one: it still goes for the same point.',
    notFiredHint:
      'No test fire was made at this place. The burnt mark counts, not the red pointer, which can stand some millimetres beside the beam. Fire the cross, jog until it lies on the spot, then zero.',
    zero: 'Zero at beam',
    zeroHint:
      'The beam’s place becomes X0 Y0; Z stays, and nothing moves. The marks then land right even with a rough offset. Milled cuts are off by the offset’s error: zero with the spindle for those. It does not measure the offset.',
    zeroed: 'Zeroed at beam',
    zeroRow: 'X/Y zero',
    zeroAtBeam: 'At the beam',
    zeroMillsHint:
      'X0 Y0 was set with the laser’s beam. The marks land right, but every milled cut is off by the error of the stored offset. Measure the offset, or zero with the spindle.',
    offsetChanged: 'Offset changed',
    offsetChangedHint:
      'The laser’s offset was edited after X0 Y0 was set at the beam, so the marks move by the difference. Set the zero at the beam again.',
    why: {
      notMeasuredHint: 'Measure the laser’s offset first (Calibrate…).',
      beamFirstHint: 'Choose Beam, or make a test fire here, first.',
    },
    guardTitle: { spindle: 'Spindle over the point?', beam: 'Beam over the point?' },
    guardDescription: 'Up first, then across.',
    guardConfirm: 'Move',
    hint: 'The laser beside the spindle, as the Library’s machine has it. Offset: from the spindle’s axis to the beam. Focus: how far the sharpest spot lies below the spindle nose. Switch the laser’s supply on last and off first. In laser mode the way back is under Connection.',
    button: 'Test fire…',
    title: 'Test fire',
    info: 'About the test fire',
    fireHint:
      'Burns a cross of 2 mm where the beam stands. It needs no plan, no work zero and no measured offset. The controller goes to laser mode until you press Finish; nothing moves at the start or at the end. Goggles on, and the leg of the laser up before you jog.',
    description: 'The controller goes to laser mode; nothing moves.',
    start: 'Start',
    cancel: 'Cancel',
    done: 'Done',
    changeDescription: 'The output is off. Continue once the other device has no power.',
    powerGate: 'Tick Spindle power off',
    preset: 'Preset',
    choosePreset: 'Choose',
    invalid: 'Not valid',
    burns: (seconds: number) => `${seconds < 9.95 ? seconds.toFixed(1) : Math.ceil(seconds)} s`,
    toolAtZero: 'Tool at Z0',
    toolAtZeroHint:
      'The tool in the spindle stands at or below the work zero. Beside the stock that is fine; over it, a jog would drag the tool. Jog Z up first.',
    stepsHint:
      'Burns a cross of 2 mm where the beam stands, once per click, with the power and speed above. Jog in between with the beam off. Finish switches back to spindle mode.',
    failed: 'The test fire stopped with an error',
  },

  /** DF1230 LS3 (docs/modes/run-laser.md#frame-and-focus-check-before-a-run). */
  laserPart: {
    label: 'Marks of the setup',
    button: { frame: 'Frame…', focus: 'Focus check…' },
    hint: 'Shows where the chosen setup’s laser marks land, before any run. Frame goes around them at the travel height. Focus check goes over the first mark, then down to its focus. The beam stays off; look at the module’s pointer or its nozzle. Put the laser’s leg up first.',
    waits: 'why these wait',
    refused: 'Not possible',
    title: { frame: 'Frame', focus: 'Focus check' },
    description: {
      frame: 'Go around the laser marks with the beam off.',
      focus: 'Go over the first laser mark and down to its focus height with the beam off.',
    },
    marker: { frame: 'Frame start', focus: 'First mark' },
    travel: 'Travel height',
    focus: 'Focus height',
    noTool: 'No tool in the spindle',
    noToolHint:
      'DFYOM does not know whether the spindle is empty, so you say it. A tool could touch the stock or a clamp on the way.',
    go: 'Go',
    again: 'Go again',
    close: 'Close',
    done: {
      frame: 'Done: around the marks',
      focus: 'Done: at the first mark',
    },
    stopped: (x: string, y: string, z: string) => `Stopped at X ${x} Y ${y} Z ${z} (work)`,
    reason: { noMarks: 'No laser marks', noZero: 'No work zero', notFinalized: 'Not finalized' },
    why: {
      noMarksHint: 'The chosen setup has no laser marks.',
      noZeroHint: 'Set the work zero of this setup first (X, Y and Z).',
      changedHint: 'The plan or the setup has changed: close this and open it again.',
      zeroLevelHint: 'Z0 is on another surface than the laser marks count from: set Z again.',
      toolHint: (name: string) =>
        `The way is checked with ${name} in the spindle, and another tool or an unknown one is there.`,
      tickToolHint: 'Take the tool out and tick No tool in the spindle.',
      noPartHint: 'The program does not say where its laser marks are.',
    },
  },

  /** DF234 LZ5: Run › Laser › Calibrate… (docs/modes/run-laser-calibration.md). */
  laserTest: {
    button: 'Calibrate…',
    title: 'Laser calibration',
    description:
      'Measure where the beam is and how high it must stand, and find a power and speed.',
    info: 'About laser calibration',
    test: 'Test',
    tests: { offset: 'Offset', focus: 'Focus', grid: 'Grid' },
    tip: {
      offset: 'Tool tip on a mark, touching',
      focus: 'Tool tip on the test piece, touching',
      grid: 'Tool tip on the test piece, touching',
    },
    tipHint: {
      offset:
        'Make a small mark with the tool, or use a witness cross. Leave the tip on its centre, touching, the spindle stopped. The head then rises and you bring the beam to the same mark.',
      focus:
        'The tip stands at the front left corner of the test, touching the surface, the spindle stopped. Nine short lines burn behind and right of it, each at another height. The thinnest one is the focus.',
      grid: 'The tip stands at the front left corner of the test, touching the surface, the spindle stopped. Squares burn behind and right of it: more power to the right, more speed to the back.',
    },
    notMeasured: 'Not measured',
    offset: 'Offset',
    focusBelowNose: 'Focus below nose',
    offsetText: (x: string, y: string, unit: string) => `X ${x}  Y ${y} ${unit}`,
    stickout: 'Stickout',
    stickoutHint:
      'From the spindle nose to the tool tip, measured now. The focus height is counted from the nose.',
    power: 'Power (%)',
    speed: (unit: string) => `Speed (${unit}/min)`,
    powerFrom: 'Power (%)',
    powerTo: 'to (%)',
    columns: 'Columns',
    speedFrom: (unit: string) => `Speed (${unit}/min)`,
    speedTo: (unit: string) => `to (${unit}/min)`,
    rows: 'Rows',
    interval: 'Interval (mm)',
    intervalHint: 'Between the lines that fill a square; the spot size gives a full area.',
    passes: 'Passes',
    limitsHint:
      'The fields start at the limits of the laser and the machine. They are no advice for a material.',
    place: 'Place',
    places: { stock: 'Stock', scrap: 'Scrap' },
    placeHint:
      'Stock: the plan’s stock and workholding are checked. Scrap: enter how far the piece reaches to the right of the tip and behind it. Only that is checked, so look at the clamps yourself.',
    scrapX: (unit: string) => `Right (${unit})`,
    scrapY: (unit: string) => `Behind (${unit})`,
    clear: 'No clamps in the way',
    keepClear: (x0: string, x1: string, y0: string, y1: string, unit: string) =>
      `X ${x0} to ${x1}, Y ${y0} to ${y1} ${unit} from the tip`,
    keepClearHint:
      'What the laser module and the spindle nose pass over, for a module of 40 × 40 mm and a nose of 60 mm.',
    toolOut: 'Take the tool out first',
    toolOutHint:
      'The run stops and asks for the tool to be taken out before the laser works. Needed when the tool reaches below the focus.',
    size: 'Test',
    program: (w: string, h: string, unit: string, time: string) => `${w} × ${h} ${unit}, ${time}`,
    start: 'Start',
    close: 'Close',
    noLaser: 'The machine has no laser head',
    noMachine: 'Choose a library machine',
    invalid: 'Not a number',
    fields: 'Fill in the fields',
    homeFirst: 'Home the machine first',
    idleFirst: 'The machine is moving',
    spindleFirst: 'Stop the spindle',
    fixFirst: 'Fix the problems above',
    checking: 'Checking…',
    travel: 'The test leaves the travel or the work area',
    nozzleUnchecked: 'Module height not checked',
    nozzleUncheckedHint:
      'The distance from the module’s lower face to its focus is not entered on the machine. Look at it yourself: the module must pass over everything.',
    result: 'Result',
    notFired: 'Not fired here',
    notFiredHint:
      'The beam was placed without a test fire at that spot. The pointer can stand beside the real beam. Save it only as a first value and check it with the Grid test.',
    needStickout: 'Enter the stickout',
    thinnest: 'Thinnest line',
    thinnestHint:
      'The front line is the longest, the middle one is the second longest. Count from them to the thinnest line.',
    lineLabel: (n: number, focus: string, unit: string) =>
      `Line ${n} from the front: ${focus} ${unit}`,
    atEnd: 'Run the test again',
    atEndHint:
      'The thinnest line is at the edge of the test: the focus can lie beyond it. Save this one and repeat.',
    best: 'Best square',
    bestHint:
      'Each column has as many short strokes in front of it, and each row as many at its left, as its number.',
    cellLabel: (power: string, speed: string, unit: string) =>
      `Power ${power} %, ${speed} ${unit}/min`,
    reached: (speed: string, unit: string) => `Reached ${speed} ${unit}/min`,
    reachedHint:
      'The square is too short for the full speed. The power follows the speed, so the burn per millimetre is right.',
    presetName: 'Preset name',
    nameTaken: 'This preset exists',
    material: 'Material',
    noMaterial: 'Any',
    finish: 'Finish',
    save: 'Save',
    savePreset: 'Save preset',
    saved: 'Saved',
    savedHint: 'A plan keeps its own copy of the machine: update it in Plan.',
  },

  pause: {
    title: (n: number) => `Program pause ${n}`,
    description: (message: string) => `The program paused the run: ${message}`,
    details:
      'Program pause (M0) in the gCode. Continue runs the next line; Minimize keeps the run paused.',
    continue: 'Continue',
    announce: (message: string) => `Program paused: ${message}`,
  },

  failure: {
    title: 'The run stopped with an error',
    alarmTitle: (code: number | undefined) =>
      code === undefined ? 'Machine alarm' : `Machine alarm ${code}`,
    line: (line: number) => `At line ${line}.`,
    didHold: 'DFYOM held the feed and reset the controller, so no later line ran.',
    /** Alpha UXR6: after a hard or soft limit, until the reset (what happened: `alarm.codes`). */
    mustReset: 'The controller takes no command until it is reset. The reset moves nothing.',
    nextHome: 'Home the machine again and check the work zero before the next run.',
    /** DF1230: after a laser session. */
    nextLaser: 'Switch the laser’s supply off before you go on.',
    nextCheck: 'Check the work zero and the program, then start the run again.',
    /**
     * Hardening DF550 (UX audit 3 H5): a run refused for a plan error (`plan.*`): nothing moved,
     * the setup's errors are listed, the next step is Plan, not the work zero.
     */
    planTitle: (n: number | undefined) =>
      n === undefined ? 'The run did not start' : `Setup ${n} did not start`,
    planErrorsList: 'Errors in the plan',
    nextPlan: 'Nothing moved. Fix the plan in Plan, then start the run again.',
    showInPlan: 'Show in Plan',
    /** DF1572: refused before the machine got anything. */
    nextNotStarted: 'Nothing moved.',
    /** DF1558: refused for the surface Z0 is on; the refusal says what to do. */
    nextZero: 'Nothing moved.',
    /** A real connection lost during the run (run-machine.md#lost-connection-m2). */
    /** Alpha UXR5: the advice is the headline, of an interrupted run's sheet too. */
    lostTitle: 'May still be moving: use the emergency stop',
    lostText: 'Connection to the machine lost. The spindle may still be on.',
    lostNext:
      'Check the cable and the controller’s power, then connect again and home the machine before the next run.',
    close: 'Close',
  },

  /**
   * DF129 RC5: the recovery panel after an interrupted run, calm and step by step
   * (docs/modes/run-recovery.md#the-recovery-panel, #implementation-rc5).
   */
  recovery: {
    region: 'Interrupted run',
    /** DF228 RL10: a label (the panel's heading and the short sheet's title). */
    title: 'Run interrupted',
    /** The title's (i). */
    titleHint: 'DFYOM kept where the job was. Follow the steps to continue.',
    /** The short sheet that replaces the failure dialog. */
    sheetDescription:
      'DFYOM kept where the job was. The Run inspector takes you through continuing.',
    showSteps: 'Show the steps',
    later: 'Later',
    /** DF228 RL10: what happened, as a label ("USB connection lost · 14:02:11 · 23 min in"). */
    happened: {
      connectionLost: 'USB connection lost',
      hostExit: 'Machine connection stopped',
      controllerReset: 'Controller restarted',
      machinePowerLost: 'Machine lost power',
      appCrashed: 'DFYOM closed unexpectedly',
      appClosed: 'DFYOM closed during the run',
      appClosedWaiting: 'DFYOM closed at a wait',
    },
    happenedLine: (what: string, time: string, into: string | undefined) =>
      into === undefined ? `${what} · ${time}` : `${what} · ${time} · ${into} in`,
    happenedInfo: 'About the interruption',
    /** The label's (i), and the short sheet's text (a dialog): what happened, in one sentence. */
    happenedHint: {
      connectionLost: (time: string, into: string) =>
        `The USB connection dropped at ${time}, ${into} into the run.`,
      hostExit: (time: string, into: string) =>
        `DFYOM’s machine connection stopped at ${time}, ${into} into the run.`,
      controllerReset: (time: string, into: string) =>
        `The controller restarted by itself at ${time}, ${into} into the run.`,
      machinePowerLost: (time: string) =>
        `You said the machine lost power (marked at ${time}). DFYOM cannot tell when it went, so it counts the position as lost.`,
      appCrashed: (time: string) =>
        `DFYOM was closed unexpectedly while the run was streaming (last saved ${time}).`,
      /** DF209: quit during the run; the host stopped the machine first. */
      appClosed: (time: string) =>
        `DFYOM was closed during the run at ${time}; it stopped the machine first.`,
      /** DF209: quit while the run waited at a change (`at`: `waitingAt`'s text). */
      appClosedWaiting: (time: string, at: string) =>
        `DFYOM was closed at ${time} while the run waited ${at}.`,
    },
    /** DF203: the run was waiting at a change when it ended (nothing was cutting). */
    waitingAt: {
      toolChange: (n: number, name: string) => `at the tool change to tool ${n}: ${name}`,
      toolChangeBare: 'at a tool change',
      programPause: (message: string) => `at the program pause “${message}”`,
      programPauseBare: 'at a program pause',
    },
    /** The Lines value while the run waited at a change (DF228 RL10: a label). */
    waiting: (at: string, line: number) => `Waiting ${at} · up to line ${line} done`,
    waitingHint: (at: string, line: number) =>
      `It was waiting ${at}. Nothing was cutting: the lines before it (up to ${line}) were done.`,
    nextTool: (n: number, name: string, done: number) => `Tool ${n}: ${name} (tool ${done} done)`,
    practice: 'Simulation',
    practiceHint: 'A practice run in the simulation.',
    factsLabel: 'Where the job was',
    operation: 'Operation',
    operationOf: (label: string, n: number, of: number) => `${label} (operation ${n} of ${of})`,
    tool: 'Tool',
    toolName: (n: number, name: string) => `Tool ${n}: ${name}`,
    lastSeen: 'Last seen',
    work: 'work',
    machine: 'machine',
    seenBefore: (seconds: string) => `${seconds} s before the run ended`,
    feedSpindle: 'Feed, spindle',
    spindleOff: 'spindle off',
    spindleRpm: (rpm: string) => `spindle ${rpm} rpm`,
    lines: 'Lines',
    /** DF228 RL10: the Lines value as labels; how the line is known is the row's (i). */
    range: (from: number, to: number) =>
      from === to ? `Around line ${from}` : `Around lines ${from}–${to}`,
    mayHaveContinued: (sent: number) => ` · up to ${sent} sent`,
    mayHaveContinuedHint: (sent: number) => `The controller may have continued up to line ${sent}.`,
    percent: (p: number) => `About ${p} %`,
    linesInfo: 'About the lines',
    fromHint: {
      reported: 'The controller reported the line.',
      estimate: 'Estimated from the last status report.',
      planner: 'Counted back from the lines the controller confirmed.',
    },
    notYet: 'Not started yet',
    steps: 'Steps',
    done: 'Done',
    stepState: { done: 'done', current: 'next step', upcoming: 'later' },
    /** DF228 RL10: a reason chip's (i) in a step (the gate's sentence). */
    gateInfo: 'Why not yet',
    safe: {
      title: 'Make it safe',
      /** Safety exception (ui.md): a visible headline and a short imperative; the sentence in the (i). */
      moving: 'May still be moving · spindle may be on',
      movingAction: 'If so, use the emergency stop',
      movingHint:
        'The machine may still be moving, and the spindle may still be on. If it is, press the emergency stop.',
      movingInfo: 'About the machine state',
      stopped: 'The machine is stopped',
      reconnected: 'Reconnected · spindle output off',
      /** Safety exception (ui.md): a router switched by hand keeps turning: a short imperative. */
      handSpindle: 'Switch off a spindle switched by hand',
      reconnectedHint:
        'Reconnected. The controller restarted, so it stopped moving and switched the spindle output off. A spindle switched by hand is still on: switch it off.',
      confirmed: 'Confirmed stopped',
      reset: 'Controller restarted · spindle output off',
      resetHint:
        'The controller restarted, so it stopped moving and switched the spindle output off.',
      resetInfo: 'About the restart',
    },
    reconnect: {
      waiting: (attempt: number, seconds: number) =>
        attempt === 0
          ? `Reconnecting… next attempt in ${seconds} s`
          : `Reconnecting… attempt ${attempt} failed, next in ${seconds} s`,
      connecting: (attempt: number) => `Connecting… attempt ${Math.max(1, attempt)}`,
      gaveUp: 'Stopped trying after 2 min',
      gaveUpHint: 'Check the cable, switch the controller off and on, then try again.',
      gaveUpInfo: 'About reconnecting',
      closed: 'Not connected',
      now: 'Reconnect now',
      again: 'Try again',
      connect: 'Connect',
      stop: 'Stop trying',
    },
    check: {
      title: 'Check the machine',
      intro: 'Before anything moves',
      introHint:
        'Have a look before anything moves. Nothing here is enforced. The bit is intact and tight in the collet; the stock has not moved (clamps, screws, tape); chips are cleared and nothing is in the way. Moving the gantry by hand does not matter now: homing finds the position again.',
      introInfo: 'About the checks',
      items: {
        bit: 'Bit intact and tight',
        stock: 'Stock not moved',
        chips: 'Chips cleared',
      },
      done: 'Checked',
      summary: (n: number, of: number) => (n === of ? 'All checked' : `${n} of ${of} checked`),
    },
    home: {
      title: 'Connect and home',
      lost: 'Position lost',
      whyHint:
        'The controller restarted, so it no longer knows where the spindle is. Homing finds it again.',
      whyPowerHint: 'The machine lost power, so its position is lost. Homing finds it again.',
      lostInfo: 'About the position',
      button: 'Home the machine',
      homed: 'Homed',
    },
    zero: {
      title: 'Check the work zero',
      same: (xyz: string) => `Same as the run · ${xyz} (G54)`,
      sameHint: 'The controller kept the work zero (G54), the same as during the run.',
      differs: 'Work zero differs from the run',
      movedInRun: 'X/Y zero was moved during the run',
      movedInRunHint:
        'It was set to another place while the run was on, even if it was put back since. What was cut before that lies elsewhere than the program has it: check it on the piece.',
      differsHint:
        'The zero was set again after the run cut, by hand or by another cut. The program runs from the zero as it is now, so what is left is cut this far from what was cut before.',
      movedBy: (by: string, unit: string) => `Moved ${by} ${unit}`,
      differsValues: (now: string, then: string) => `Now ${now} · run ${then}`,
      restore: 'Restore the run’s work zero',
      restoreTitle: 'Restore the run’s work zero?',
      restoreDescription: (xyz: string) =>
        `G54 is set back to ${xyz} (machine), as it was during the run.`,
      unknown: 'Unknown until homed',
      unknownHint: 'Home the machine to compare the work zero with the run’s.',
      info: 'About the work zero',
      goLast: 'Go to the last position',
      goLastHint: 'Above the stock: the bit should hang right over the cut it was making.',
      goZero: 'Go to the work zero',
      goZeroHint: 'Above the work zero, to see that it lines up.',
      moved: 'Stock moved · set X and Y zero',
      movedHint:
        'You did not tick “the stock has not moved”: set X and Y zero again where the setup puts it (Set X/Y zero touches off the stock and moves by the plan’s offset). Resuming after the stock moved may leave a visible step.',
      movedInfo: 'About the moved stock',
      z: 'Z zero: at the tool wait',
      zNoteHint:
        'If the bit was changed or slipped, Z zero is set again at the resume’s tool wait.',
      zInfo: 'About Z zero',
      next: 'The work zero is right',
    },
    /** The Go to confirmation (a dialog). */
    goTo: {
      title: (what: string) => `${what}?`,
      description: (xy: string, z: string) =>
        `To ${xy}, above the stock at Z ${z} (work coordinates).`,
      up: (z: string) => `Up to Z ${z}`,
      across: (xy: string) => `Across to ${xy}`,
      down: (z: string) => `Down to Z ${z}`,
      seconds: (s: number) => `About ${s} s.`,
      already: 'The bit is already there.',
      move: 'Move',
    },
    choose: {
      title: 'Choose how to continue',
      recommended: 'Recommended',
      /** DF228 RL10: each option a title and a short value; its sentence the option's (i). */
      fromLine: (line: number) => `From line ${line}`,
      near: 'Resume near where it stopped',
      nearInfo: 'About resuming near',
      /** DF1222: inside the pass, where the tool has just cut. */
      nearInsideHint: (line: number, from: number) =>
        `From line ${line}, a few seconds of cutting before the interrupted lines. Lines ${line}–${from} are cut again, in air.`,
      pass: 'Resume from the pass’s start',
      passInfo: 'About the pass’s start',
      nearHint: (line: number, label: string | undefined, from: number) =>
        `From ${label === undefined ? 'the pass start' : label} at line ${line}, just before the interrupted lines. Lines ${line}–${from} are cut again, mostly in air.`,
      /** DF203: the suggestion is the change the run waited at. */
      nearWaiting: 'Resume at the change it waited at',
      nearWaitingHint: (line: number, n: number | undefined) =>
        n === undefined
          ? `From line ${line}: the run waits at the change first, as it did. Nothing is cut again.`
          : `From line ${line}: the run waits for tool ${n} first, as it did. Nothing is cut again.`,
      nearStartHint: (line: number) =>
        `From line ${line}, where the cut it had reached starts. Whatever it already cut there is cut again, mostly in air.`,
      operation: 'Resume from the operation’s start',
      operationInfo: 'About the operation’s start',
      operationHint: (line: number, label: string | undefined) =>
        `From the start of ${label ?? 'the operation'} (line ${line}): the safest choice if you are unsure the stock stayed put.`,
      line: 'Choose a line…',
      lineValue: 'In the pre-flight',
      lineInfo: 'About choosing a line',
      lineHint: 'Pick another start line in the pre-flight.',
      again: 'Start again from the beginning',
      againValue: 'Cut again in air',
      againInfo: 'About starting again',
      againHint: 'Everything already cut is cut again in air.',
      resumeValue: 'Plan changed',
      resumeInfo: 'About resuming from an operation',
      after: 'Pre-flight first',
      afterHint: 'The pre-flight shows the lead-in and checks the travel before anything moves.',
      afterInfo: 'About the pre-flight',
      noProgram: 'No program',
      noProgramHint: 'Open the project or the file the run was from to resume it.',
      changedHint: 'The plan changed since the run: resume from an operation instead.',
      notCutHint:
        'The plan no longer cuts all of the run’s operations: resume from an operation instead.',
      fileChanged: 'File changed since the run',
      fileChangedHint: 'The file changed since the run.',
    },
    dismiss: 'Dismiss…',
    dismissAsk: 'Forget where the job stopped?',
    dismissAskHint: 'The suggested resume point is gone after this.',
    dismissAskInfo: 'About forgetting',
    dismissConfirm: 'Forget it',
    keep: 'Keep',
    /** A disclosure the user opens (an explanation asked for): its causes keep their sentences. */
    why: 'Why does this happen?',
    causes: [
      'The computer went to sleep (DFYOM keeps it and its display awake during real runs, also while a run waits at a tool change; on macOS and Windows a sleep key, a menu or closing a laptop’s lid still sleeps it).',
      'The USB cable runs next to the spindle or VFD wires; a shielded cable with a ferrite helps.',
      'An unpowered USB hub, or a loose connector.',
      'Electrical noise from the spindle through a shared ground.',
    ],
    /** Q171 after a Stop: the option's tooltip and description. */
    powerLostHint:
      'If the machine’s power went while the controller stayed on USB: DFYOM marks the position lost and helps you resume.',
    /** Q171 while idle: the Position table's menu (RC6). */
    positionMenu: 'Position options',
    powerLostItem: 'The machine lost power…',
    powerLostItemHint: 'Marks the position lost, so the machine is homed before it moves',
    powerLostTitle: 'The machine lost power?',
    powerLostDescription:
      'If the machine’s power went while the controller stayed on USB, the position shown is wrong. DFYOM marks it lost: home the machine before moving it. What the last run cut then counts as not cut: DFYOM cannot tell when the power went.',
    powerLostConfirm: 'Mark the position lost',
    /** The menu entry's disabled reason (its tooltip). */
    powerLostNotNowHint: 'Only while the machine is connected, homed and idle.',
    /** RC6: the run the last session left interrupted (the journal at launch). */
    launch: {
      source: 'From',
      plan: (plan: string, setup: number, setups: number, setupName: string) =>
        setups > 1
          ? `${plan}, setup ${setup} of ${setups} (${setupName})`
          : `${plan} (${setupName})`,
      project: (name: string) => `Project ${name}`,
      untitled: 'Unsaved project',
      untitledHint: 'An unsaved project: restore it from the start panel’s unsaved changes.',
      openProject: 'Open project',
      projectMissing: 'Project not found',
      projectMissingHint: 'The project is no longer at its path.',
      locateProject: 'Locate project…',
      file: (name: string) => `File ${name}`,
      openFile: 'Open file',
      fileMissing: 'File not found',
      fileMissingHint: 'The file is no longer at its path.',
      fileChanged: 'File changed since the run',
      fileChangedHint:
        'The file changed since the run, so it cannot resume by line. If you kept the original, locate it.',
      sourceInfo: 'About the source',
      locateFile: 'Locate file…',
      located: 'Located · the run’s content',
      locatedHint: 'This window has the file with the run’s content.',
      notKept: 'No program copy · no suggestion',
      notKeptHint:
        'DFYOM did not find its copy of the program, so it cannot suggest where to resume: choose an operation or a line.',
      /** Safety exception (ui.md): a visible headline and a short imperative. */
      moving: 'Spindle may still be on',
      movingAction: 'Switch it off or use the emergency stop',
      movingHint:
        'The machine ran out the lines it had and stopped, but the spindle may still be on. If it is, switch it off or press the emergency stop. Connecting restarts the controller, which switches the spindle output off.',
      connect: (port: string) => `Connect to ${port}`,
      connectVirtual: 'Start the simulation',
      connectByHand: 'Only on your click',
      connectInfo: 'Why by hand',
      connectHint:
        'DFYOM does not connect by itself after a restart: the machine may have been moved, or nobody is near it.',
      portMissing: (port: string) => `${port} not listed`,
      portMissingHint: (port: string) =>
        `${port} is not listed: plug the machine in, then connect.`,
      virtualNote: 'Simulation forgets its work zero',
      virtualNoteHint:
        'The simulation does not keep its work zero across a restart of DFYOM: restore the run’s work zero after homing.',
    },
  },

  noPlan: 'Choose a plan in the navigator.',

  /**
   * DF209: one line in the tool-change and setup-change dialogs on a real connection: the run
   * journal holds this point (docs/modes/run-recovery.md#the-run-reopens-where-it-was-saved-hardening-df209).
   */
  savedHere: 'DFYOM saved the run here. If the app closes, it reopens at this change.',

  /** DF209: the run the last session finished, read at launch. */
  completed: {
    /** DF228 RL4: labels; what the note means is its (i) (`noteHint`). */
    note: (time: string, plan: string, setup: number, setups: number, setupName: string) =>
      setups > 1
        ? `Finished ${time} · ${plan}, setup ${setup} of ${setups} (${setupName})`
        : `Finished ${time} · ${plan} (${setupName})`,
    noteHint: 'The last run of this plan finished in an earlier session of DFYOM.',
    allDone: 'All setups done',
    next: (setup: number, name: string) => `Next: setup ${setup} (${name})`,
    continue: (setup: number) => `Continue with setup ${setup}`,
    connectFirstHint: 'Connect the machine to continue.',
  },

  /** Hardening DF219: Quick cuts (docs/modes/run-quick-cuts.md). */
  quickCuts: {
    title: 'Quick cuts',
    /**
     * Hidden text (labels, not sentences, DF228 RL4): the Cut row's (i), the reasons behind the
     * status chip and Start's description, the summary rows' (i)s.
     */
    info: {
      about:
        'Surface an area, drill a hole or cut a line with the tool in the spindle, without a plan.',
      noMachine:
        'Choose a library machine first: a suggestion keeps to its spindle speed and feed limits.',
      kind: {
        surface: 'Faces a rectangle flat: the tool’s edge reaches its sides.',
        drill: 'One hole at a point: peck drilling, or a helix for a hole wider than the tool.',
        line: 'A slot the tool’s width from A to B.',
      },
      why: {
        invalid: 'Fix the fields first.',
        preview: 'Preview the cut first.',
        zeroUnset: 'Set the work zero first: a quick cut runs at G54.',
        fixFirst: 'Fix what the summary says first.',
        running: 'A quick cut is running.',
      },
      waitPause: 'Paused: do what the message says, then Continue.',
      noStock: 'No stock known: check what lies under the cut (the spoilboard).',
      travelOk: 'Inside the travel and the work area.',
      travelNotChecked: 'Connect and home to check the travel.',
      finding: 'Leaves the travel or the work area at this work zero: move the cut.',
      guardOk: 'Clear of the workholding as placed in Plan.',
      guardHit: (item: string, part: string, x: string, y: string) =>
        `The ${part} comes within the margin of ${item} at X ${x} Y ${y}.`,
      guardNone: 'Not checked against workholding (no plan’s setup with items shown).',
      guardOff: 'Workholding guard off: not checked.',
    },
    cut: 'Cut',
    cuts: { surface: 'Surface', drill: 'Drill', line: 'Line' },
    corner1: 'Corner 1',
    corner2: 'Corner 2',
    pointA: 'A',
    pointB: 'B',
    at: 'Hole at',
    x: 'X',
    y: 'Y',
    here: 'Here',
    depth: 'Depth',
    stepdown: 'Per pass',
    stepover: 'Stepover',
    pattern: 'Pattern',
    patterns: { x: 'X raster', y: 'Y raster', spiral: 'Spiral' },
    direction: 'Direction',
    directions: { climb: 'Climb', conventional: 'Conventional', both: 'Both ways' },
    method: 'Method',
    methods: { peck: 'Peck', helix: 'Helix' },
    peck: 'Peck depth',
    retract: 'Retract',
    holeDiameter: 'Hole Ø',
    pitch: 'Pitch per turn',
    ramp: 'Ramped entry',
    tool: 'Tool',
    otherTool: 'Other tool (type its Ø)',
    diameter: 'Tool Ø',
    spindle: 'Spindle',
    feed: 'Feed',
    plunge: 'Plunge',
    material: 'Material',
    suggest: 'Suggest feeds',
    /** DF1497: beside Suggest feeds, disabled without a machine. */
    noMachine: 'No machine',
    safeZ: 'Safe Z',
    preview: 'Preview',
    start: 'Start',
    startReal: 'Start on the machine',
    stop: 'Stop',
    continue: 'Continue',
    paused: 'Paused',
    /** A feed neither the tool's preset nor the calculator has for the material. */
    unset: 'Not set',
    /** The status chip's short reasons (`shortReason`); the sentences are `info.why`. */
    reason: {
      invalid: 'Check fields',
      preview: 'Not previewed',
      zeroUnset: 'No work zero',
      fixFirst: 'Check failed',
    },
    /** The summary's label: value rows; their explanations are under `info`. */
    summary: {
      cut: 'Cut',
      program: 'Program',
      programValue: (lines: number, time: string) => `${lines} lines · ≈ ${time}`,
      reach: 'Reach',
      reachValue: (x0: string, x1: string, y0: string, y1: string, unit: string) =>
        `X ${x0} to ${x1} · Y ${y0} to ${y1} ${unit}`,
      bottom: 'Bottom',
      bottomValue: (z: string, unit: string) => `Z −${z} ${unit}`,
      stock: 'Stock',
      unknown: 'Unknown',
      length: (v: string, unit: string) => `${v} ${unit}`,
      warning: 'Warning',
      /** A warning's short label by its rule (`QuickCutWarning.rule`); its message is the (i). */
      warnings: {
        safeZClamped: 'Safe Z lowered',
        core: 'Core left',
        throughStock: 'Into spoilboard',
      } as Readonly<Record<string, string>>,
      travel: 'Travel',
      inside: 'Inside',
      outside: 'Outside',
      notChecked: 'Not checked',
      workholding: 'Workholding',
      clear: 'Clear',
      near: (item: string) => `Near ${item}`,
      guardOff: 'Guard off',
    },
    progress: 'Quick cut',
    running: (done: number, total: number) => `${done} of ${total} lines`,
    stopped: 'Stopped',
    done: 'Done',
    confirm: {
      title: 'Start the quick cut?',
      description: (rpm: string) =>
        `The spindle starts at ${rpm} rpm and the tool cuts at once: the tool in the spindle must be the one named here, with its Z zero set.`,
      confirm: 'Start on the machine',
    },
  },
  /**
   * SO4: the Scratch outline dialog (docs/plans/proposal-scratch-outline.md#the-scratch-dialog).
   * Labels on screen; the sentences are the (i)s (`info`), the reasons (`why`) and the confirmation.
   */
  scratch: {
    button: 'Scratch outline…',
    title: 'Scratch outline',
    description:
      'Cut a shallow line around the stock or the part with the tool in the spindle, to see where the program thinks it is.',
    outline: 'Outline',
    outlines: { stock: 'Stock', part: 'Part', both: 'Both' },
    /** DF649: the chip beside Part / Both while they wait (the sentence `info.noPart`). */
    noPart: 'No part outline',
    /** DF649: Run › Probing's chip after a scratch done at the current work zero. */
    scratched: (time: string) => `Scratched ${time}`,
    length: 'Length',
    width: 'Width',
    zeroAt: 'Zero at',
    gap: 'Gap',
    depth: 'Depth',
    tool: 'Tool',
    chooseTool: 'Choose the tool in the spindle',
    inSpindle: (name: string) => `${name} · in the spindle`,
    otherTool: 'Other end mill (type its Ø)',
    diameter: 'Tool Ø',
    spindle: 'Spindle (rpm)',
    feed: 'Feed',
    plunge: 'Plunge',
    material: 'Material',
    suggest: 'Suggest feeds',
    scratch: 'Scratch',
    scratchReal: 'Scratch on the machine',
    again: 'Scratch again',
    hold: 'Hold',
    resume: 'Resume',
    stop: 'Stop',
    close: 'Close',
    /** SO5: opened from the setup-change prompt; DF632: "Back" on screen, the rest its name and tip. */
    back: 'Back',
    backTo: 'Back to setup change',
    /** SO6: the dry pass along the scratch's paths, spindle off (SOQ12). */
    trace: 'Trace first',
    stopTrace: 'Stop trace',
    tracing: 'Tracing',
    traced: 'Traced',
    traceStopped: 'Trace stopped',
    /** SO6: with a stock map of the setup (SOQ8). */
    followMap: 'Follow the surface map',
    progress: 'Scratch',
    running: (done: number, total: number) => `${done} of ${total} lines`,
    done: 'Done',
    stopped: 'Stopped',
    held: 'Held',
    invalid: 'Not a number',
    /** The summary's label: value rows. */
    summary: {
      outline: 'Outline',
      stockValue: (l: string, w: string, gap: string, unit: string) =>
        `Stock ${l} × ${w} ${unit} · gap ${gap} ${unit}`,
      partValue: (n: number, gap: string, unit: string) =>
        `Part · ${n} ${n === 1 ? 'line' : 'lines'} · gap ${gap} ${unit}`,
      bothValue: (n: number, gap: string, unit: string) =>
        `Stock and part · ${n} lines · gap ${gap} ${unit}`,
      groove: 'Groove',
      length: (v: string, unit: string) => `${v} ${unit}`,
      program: 'Program',
      bottom: 'Bottom',
      bottomValue: (z: string, unit: string) => `Z ${z} ${unit}`,
      zRef: 'Z0',
      zBelow: 'Below the top',
      safeZ: 'Safe Z',
      start: 'Start',
      startValue: (x: string, y: string, unit: string) => `X ${x} Y ${y} ${unit}`,
      note: 'Note',
      skip: 'Skip',
      /** A note's chip by its rule (`ScratchNote.rule`); the message is its (i). */
      notes: {
        outlineCut: 'Already cut',
        offStock: 'Off the stock',
        inKerf: 'In the kerf',
      } as Readonly<Record<string, string>>,
      skipValue: (item: string) => `Lift at ${item}`,
      /** SO6: the stock map row. */
      surface: 'Surface',
      surfaceValue: (dz: string, unit: string) => `Map ± ${dz} ${unit}`,
      noMap: 'No map',
      notFollowed: 'Map not followed',
      travel: 'Travel',
      workholding: 'Workholding',
    },
    /** Hidden text: the (i)s, the reasons behind the chip and Scratch's description. */
    info: {
      about:
        'A shallow line cut around the stock (inside its edges by the gap) or the part (outside it by the gap), to check the stock’s position and the zero.',
      noPart: 'No through outside profile left to cut in this setup: no part outline.',
      gap: 'The groove’s edge lies this far inside the stock’s edges, or outside the part.',
      depth: 'One pass this deep below the stock top of the current zero.',
      tool: 'The offset follows the tool’s groove width at the depth: name the tool really in the spindle.',
      feeds:
        'The calculator’s feed at the scratch’s cut, capped at the tool’s preset feed, with its spindle speed and plunge.',
      groove: (w: string, unit: string) => `The tool cuts a ${w} ${unit} wide line at the depth.`,
      zBelow: (s: string, z: string, unit: string) =>
        `Z0 is ${s} ${unit} below the stock top: the line is cut from the top, at Z ${z} ${unit}.`,
      start: 'The plunge: the corner nearest the spindle (or the work zero).',
      skip: (message: string) => `${message}: the tool lifts over it and plunges again past it.`,
      done: 'Look at the line against the edges: an even gap means the stock and the zero are where the program thinks.',
      travelOk: 'Inside the travel and the work area.',
      travelNotChecked: 'Connect and home to check the travel.',
      finding: 'Leaves the travel or the work area at this work zero.',
      guardOk: 'Clear of the workholding; clamps and bolts on the line are skipped.',
      guardHit: (item: string, part: string, x: string, y: string) =>
        `The ${part} comes within the margin of ${item} at X ${x} Y ${y}: raise the safe height or move the item.`,
      guardNone: 'Not checked against workholding (no plan’s setup with items).',
      guardOff: 'Workholding guard off: not checked.',
      followMap: (date: string, range: string, unit: string) =>
        `The stock map of ${date} (range ${range} ${unit}): the line follows the measured top, so it keeps its depth where the stock is warped.`,
      followed: (dz: string, range: string, unit: string) =>
        `The line follows the stock map: up to ${dz} ${unit} above or below Z0’s level (the map’s range ${range} ${unit}).`,
      noMap:
        'No stock map: the line may skip where the top is low. Map stock surface… in the Probing tab measures one.',
      notFollowed: 'The stock map is not followed: the line may skip where the top is low.',
    },
    why: {
      noTool: 'Choose the tool in the spindle first.',
      noStock: 'Enter the stock’s length and width first.',
      noFeeds: 'Enter the spindle speed, feed and plunge first.',
      invalid: 'Fix the fields first.',
      zeroUnset: 'Set the work zero first: the scratch runs at G54.',
      checking: 'Checking the scratch…',
      fixFirst: 'Fix what the summary says first.',
      running: 'The scratch is running.',
      tracing: 'The trace is running.',
      traceGuard: (item: string) =>
        `The trace comes within the margin of ${item}: raise the setup's clearance or move the item.`,
    },
    /** The status chip's short reasons (`shortReason`). */
    reason: {
      noTool: 'No tool',
      noStock: 'No stock',
      noFeeds: 'No feeds',
      invalid: 'Check fields',
      zeroUnset: 'No work zero',
      checking: 'Checking',
      fixFirst: 'Check failed',
      refused: 'Refused',
    },
    confirm: {
      title: 'Scratch the outline?',
      description: (rpm: string, depth: string, unit: string, tool: string) =>
        `The spindle starts at ${rpm} rpm and cuts ${depth} ${unit} deep around the outline: the tool in the spindle must be ${tool}, its Z zero set on the top.`,
      confirm: 'Scratch on the machine',
    },
  },
}

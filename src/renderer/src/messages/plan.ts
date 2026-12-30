// User-facing strings of plan mode (task 3.7). Labels follow docs/modes/plan-v0.1.md; terms from
// docs/glossary.md. Doc: docs/conventions/ui.md#internationalization, #plan-mode-task-37
import type { ZRefUnusable } from '../../../core/plan/z-reference'
import {
  areaText,
  boreRange,
  edgeBreakUncut,
  lengthSource,
  modelDiffersText,
  shareText,
} from './dfm'
import type { OperationKind } from '../../../core/design/part.dto'
import type { Provenance } from '../../../core/library/cutting-preset.dto'
import type { AdaptReason } from '../../../core/feeds-speeds/preset'
import type { PlanWarning, PlanWarningCode } from '../../../core/plan/checks'
import { FEED_FIELD_LABEL } from '../../../core/plan/feeds'
import { withoutOperationName } from '../../../core/plan/labels'
import type { FeedField, PlanStatus } from '../../../core/plan/plan.dto'
import type { StrategyKey } from '../../../core/plan/strategy'
import { LASER_CLEARANCE } from '../../../core/plan/module-watch'
import type { PassType } from '../../../core/plan/passes/model'
import type { PartCorner } from '../../../core/plan/alignment.dto'
import type { UnitSystem } from '../../../core/project/document'
import type { AppErrorData } from '../../../shared/errors/app-error'
import type { WarningTier } from '../ui'
import type { HelpTip } from '../ui/info/help-tip'
import { PLAN_ARTICLES, planMore, planTip } from './plan-help'
import { sentence } from './refusal'
import { lengthText, stockText } from './shape'

export { sentence }

export type FeedSource = 'override' | 'preset' | 'calculator' | 'strategy'
export type ToolpathState = 'ready' | 'stale' | 'none' | 'failed' | 'notCut'

/** DF1635: the tool types a decorative pass takes, in a sentence. */
const PASS_TOOL: Readonly<Record<string, string>> = {
  flatEndMill: 'flat end mill',
  bullNoseEndMill: 'bull nose end mill',
  ballEndMill: 'ball end mill',
  taperedBallEndMill: 'tapered ball end mill',
  chamferMill: 'V-bit',
  brush: 'brush',
}

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** How the plan takes the part's stock: only a settled (or draft) plan can be rebuilt. */
const takeStock = (status: PlanStatus): string =>
  status === 'inUse'
    ? 'Duplicate the plan and rebuild the copy to take it.'
    : status === 'finalized'
      ? 'Set the plan back to settled design, then rebuild it to take it.'
      : 'Rebuild the plan to take it.'

export const planMessages = {
  title: 'Plan',
  /** An id a finding names that the plan no longer has (DF43: never shown as the id). */
  unknownOperation: 'Unknown operation',
  unknownSetup: 'Unknown',
  /** DF228: a plain (i)'s accessible name (docs/conventions/info-tips.md#plain-i). */
  about: (what: string) => `About ${what}`,
  /** The description of a setup panel row with a row menu (DF70, as the design list's). */
  rowMenuHint: 'Right-click or Shift+F10 for actions.',
  statuses: {
    draft: 'Draft',
    settledDesign: 'Settled design',
    finalized: 'Finalized',
    inUse: 'In use',
    archived: 'Archived',
  } satisfies Record<PlanStatus, string>,
  statusLabel: 'Plan status',
  unarchive: 'Restore from archive',
  /** DF229 HL5: the navigator's help tips (status and machine; the plan picker needs none). */
  navTips: {
    picker: {
      what: 'Which of the part’s plans is shown; each keeps its own machine, setups, tools and toolpaths.',
      more: PLAN_ARTICLES.plan,
    },
    status: {
      what: 'Draft follows every design change; Settled design allows plan-only edits; Finalized and In use are read-only.',
      more: PLAN_ARTICLES.status,
    },
    inDesign: {
      what: 'Design shows another part than this plan cuts. The plan stays as it is; the button goes to that part’s own plan.',
      more: PLAN_ARTICLES.plan,
    },
    machine: {
      what: 'The machine this plan is for: its travel and limits check the plan, and gCode is written for it.',
      unset: 'No checks of travel and feed limits, no export',
      more: PLAN_ARTICLES.machine,
    },
  } satisfies Record<string, HelpTip>,

  empty: {
    title: 'Plan the part',
    description:
      'A plan turns the part into toolpaths: a setup per face it is machined from, a tool for every operation, feeds and speeds.',
    action: 'Create plan',
    /** DF308: the card's (i), its description behind it. */
    info: 'About plans',
    /** RL10: the navigator's empty state; `navigatorHint` is its (i). */
    navigator: 'No plan yet',
    navigatorHint: 'Create the plan in the view, on the Plan the part card.',
    /** The card's Part field with several parts (split parts S0). */
    part: 'Part',
    /** PF6: a part on a shared stock: plan every part on it together, or this part alone. */
    cut: 'Cut',
    together: 'All parts on this stock',
    alone: (part: string) => `Only ${part}`,
  },

  picker: {
    label: 'Plan',
    actions: 'Plan actions',
    create: 'New plan',
    /** With several parts New plan asks for the part (split parts S0): a group of parts. */
    createFor: 'New plan for',
    /** PF6: the parts on a shared stock planned together ("Bracket + Lid"). */
    together: (parts: readonly string[]) => parts.join(' + '),
    /** "Plan 1 · Enclosure 1": a plan with its part, while the project has several. */
    withPart: (plan: string, part: string) => `${plan} · ${part}`,
    /** DF1637: a split part next to its pieces ("Shelf (whole)" beside "Shelf · 1"). */
    whole: (part: string) => `${part} (whole)`,
    /** DF1637: Design shows a part this plan does not cut. */
    inDesign: (part: string) => `In Design: ${part}`,
    openPart: 'Open its plan',
    createPart: 'Plan it',
    duplicate: 'Duplicate plan',
    remove: 'Remove plan…',
    removeTitle: (name: string) => `Remove “${name}”?`,
    removeDescription:
      'The plan, its tool assignments and its feeds and speeds are removed from the project. You can undo it.',
    removeAction: 'Remove plan',
    cancel: 'Cancel',
  },

  /** RL10: the read-only line's label; `readOnlyHint` is its (i). */
  readOnly: (status: PlanStatus) =>
    status === 'archived'
      ? 'Archived · read-only'
      : status === 'inUse'
        ? 'In use · read-only'
        : 'Finalized · read-only',
  readOnlyHint: (status: PlanStatus) =>
    status === 'archived'
      ? 'Archived plans are read-only. Restore the plan from the archive to change it.'
      : status === 'inUse'
        ? 'Plans in use are read-only. Duplicate the plan to change it.'
        : 'Finalized plans are read-only. Set the status to settled design to edit, or duplicate the plan.',

  stale: {
    /** RL10: the stale banner's labels; the `…Hint` sentences are their (i). */
    design: 'Design changed',
    designHint: 'The design changed since this plan was made. Rebuild the plan to follow it.',
    /** DF697: the part has another stock than the plan; `planOnly`: the plan's copy alone moved. */
    stock: 'Stock changed',
    /** DF702: also the finding's sentence (`plan.stockChanged`); `blocked`: why a draft can't follow. */
    stockHint: (plan: string, design: string, status: PlanStatus, blocked?: string) =>
      `${
        plan === design
          ? 'The stock in Design has other values (its material or name) than this plan’s.'
          : `This plan cuts ${plan}; the stock in Design is now ${design}.`
      } ${blocked === undefined ? takeStock(status) : `The plan cannot take it: ${blocked.replace(/^rebuild blocked: /, '')}.`}`,
    stockPlanOnly: 'Own stock copy',
    stockPlanOnlyHint: (plan: string, design: string) =>
      `This plan’s stock was updated from the library: it cuts ${plan}. The stock in Design is still ${design}; update it there too.`,
    partRemoved: 'Part removed',
    partRemovedHint: 'The part of this plan was removed from the design.',
    rebuild: 'Rebuild plan',
    /** DF310: an empty tool library: its label, its (i) and the one action. */
    /** DF1578: what a rebuild dropped with operations the design no longer has. */
    dropped: 'Settings dropped',
    droppedHint:
      'The rebuild removed these operations, because the design no longer has them, together with what was set on them in this plan. Undo as far as the removal brings both back.',
    droppedUnnamed: 'Removed operation',
    dismiss: 'Dismiss',
    noTools: 'No tools',
    noToolsHint:
      'The tool library is empty, so no operation has a tool. Add starter tools: a 6 mm and a 3 mm flat end mill, a 6 mm drill and a 90° V-bit (inch projects: ¼″, ⅛″, ¼″, ½″). The plan then picks its tools from them.',
    addStarterTools: 'Add starter tools',
    discardTitle: (n: number) =>
      `Rebuild discards ${plural(n, 'plan-only edit', 'plan-only edits')}`,
    discardDraftTitle: (n: number) =>
      `Back to draft discards ${plural(n, 'plan-only edit', 'plan-only edits')}`,
    discardDescription:
      'The plan is rebuilt from the current design. Edits made to the part in this plan are lost. You can undo it.',
    discardDraftAction: 'Back to draft',
    discardCancel: 'Cancel',
    blocked: 'Cannot follow the design',
    blockedHint: (why: string) => `The plan cannot follow the design: ${why}`,
    library: (kind: string, name: string) => `Library ${kind} “${name}” changed`,
    libraryRemoved: (kind: string, name: string) => `Library ${kind} “${name}” removed`,
    libraryUnreadable: (kind: string, name: string) => `Library ${kind} “${name}” unreadable`,
    /** RL10: the (i) of a removed or unreadable library copy (else why it cannot be updated). */
    libraryKeptHint: 'This plan keeps its copy.',
    update: 'Update from library',
    kinds: {
      stock: 'stock',
      tool: 'tool',
      machine: 'machine',
      workholding: 'workholding device',
    } as Record<string, string>,
    rowChanged: 'Changed in design',
    rowRemoved: 'Removed from design',
    /** DF106 (c): a settled plan's row whose design item was switched off there. */
    rowOffInDesign:
      'Off in design: switched off there. Rebuild leaves it out; enable it in Design to keep it.',
    rowEdited: 'Edited in plan',
    /** A copy whose snapshot has no name (never its library id, DF43). */
    unnamed: 'unnamed',
  },

  machine: {
    title: 'Machine',
    /** A machine copy whose snapshot has no name (never its library id, DF43). */
    unnamed: 'Unnamed machine',
    label: 'Machine',
    /** DF893 PR4: the menu after the chosen machine (Edit in library, New machine…). */
    actions: 'Machine actions',
    placeholder: 'Choose a machine',
    /** Plan start card, several machines and none remembered (DF45): why Create plan waits. */
    choose: 'Choose the machine to plan for.',
    // dogfood re-report of DF29: the machine is needed to plan, not only to export
    empty:
      'The machine library is empty. Add a machine: the plan checks the stock and clearance height against its travel and the feeds against its limits, and exports gCode for it.',
    /** The plan inspector without a machine (DF29); RL10: `missingHint` is its (i). */
    missing: 'No machine',
    missingHint: 'Without a machine the plan cannot check travel and feed limits or export gCode.',
    /** RL10: the navigator's Machine section with an empty library; `empty` is its (i). */
    none: 'No machines in the library',
  },

  /** Drag to reorder setups and plan operations (hardening U3, ui.md § Reordering lists). */
  reorder: {
    grip: 'Drag to reorder (Alt+↑/↓)',
    /** "Moved Top to position 1 of 2." */
    moved: (name: string, position: number, of: number) =>
      `Moved ${name} to position ${position} of ${of}.`,
  },

  // setup panel (v0.2 task F6): docs/conventions/ui.md#design-and-plan-controls-v02
  /** Tiling (DF184): docs/modes/tiling.md#ui. */
  tiling: {
    group: 'Tiling',
    /** RL10: "X 1200 mm, travel 800 mm"; `introHint` is its (i). */
    intro: (axis: string, size: string, travel: string) => `${axis} ${size}, travel ${travel}`,
    introHint: (axis: string, size: string, travel: string) =>
      `The stock is ${size} along ${axis}, longer than the ${travel} travel: cut it in tiles, pushing the stock between them.`,
    axis: 'Push along',
    overlap: 'Overlap',
    margin: 'Margin',
    seam: 'Seam',
    aids: 'Marks',
    /** DF229 HL5: the tiling fields' tips. */
    tips: {
      axis: {
        what: 'The setup axis the stock is pushed along between tiles, the one longer than the travel.',
        more: { article: 'tiling', anchor: 'push-along' },
      },
      overlap: {
        what: 'How far neighbouring tile windows share the stock; the marks and the seam sit in it.',
        typical: '50 mm (default), at least 10 mm',
        more: { article: 'tiling', anchor: 'overlap-and-margin' },
      },
      margin: {
        what: 'Kept free at each end of the travel, so a tile window is the travel less twice this.',
        typical: '5 mm (default)',
        more: { article: 'tiling', anchor: 'overlap-and-margin' },
      },
      seam: {
        what: 'How far clearing runs past a tile’s boundary, so no ridge is left between tiles.',
        typical: '0.5 mm (default), at most 5 mm',
        more: { article: 'tiling', anchor: 'seam' },
      },
      aids: {
        what: 'What each tile cuts for the next one to line up on after the push.',
        more: { article: 'tiling', anchor: 'marks' },
      },
    } satisfies Record<string, HelpTip>,
    marks: 'Witness marks',
    holes: 'Registration holes',
    /** RL10: a short label; `islandsHint` is its (i). */
    islands: 'Marks on the part',
    islandsHint:
      'Also cut marks on the part itself, where the next tile clears it, not only in the overlap.',
    badge: (index: number, count: number) => `Tile ${index} of ${count}`,
    /** RL10: the tiled readout's (i), with the tiles' sketch. */
    tiledHint:
      'Each tile cuts what its window reaches; between tiles the stock is pushed by the push length, as the next program says.',
    tiled: (index: number, count: number, window: string, push: string) =>
      `Tile ${index} of ${count} · window ${window} · push ${push}`,
    /** RL10: a tile copy's label; `copyHint` is its (i). */
    copy: 'Follows tile 1',
    copyHint: 'Its operations follow tile 1; re-clamp after the push.',
    /** DF1374: the same label on a copy's operation. */
    operationHint:
      'A change here is made in every tile. The order of the passes, marks as cut and the Z surface of a pass’s own tool are set in tile 1.',
    /** Hardening DF198 BH6: the push in bed hole pitches (labels; the sentence is the finding). */
    pitch: (holes: number, pitch: string) => `Push ${holes} holes × ${pitch}`,
    pitchOverlap: (overlap: string, asked: string) => `overlap ${overlap} (${asked} entered)`,
    underPitch: (pitch: string) => `Push under 1 hole of ${pitch}`,
    /** RL10: the zero-outside notice's label; `zeroOutsideHint` is its (i). */
    zeroOutside: 'Work zero outside the tile',
    zeroOutsideHint: (x: string, y: string) =>
      `The work zero lies outside this tile's reach: the operator cannot touch it off. Move it to X ${x} Y ${y}, in the window.`,
    zeroFix: 'Move the zero into the window',
    tile: 'Tile this setup',
    update: 'Update tiling',
    remove: 'Remove tiling',
  },
  /** Hardening DF198 SP4: the setup inspector's On the machine (docs/modes/stock-placement.md#ui-sketch). */
  placement: {
    group: 'On the machine',
    info: 'Where the stock sits on the machine. Leave blank when it can go anywhere. Plan checks marks, the zero and the cut against what the machine reaches there.',
    x: 'Stock left edge',
    y: 'Stock front edge',
    xHint:
      "From the X travel's left end to the stock's left edge (the up face's front-left corner). Negative: the stock overhangs the travel.",
    yHint:
      "From the Y travel's front end to the stock's front edge (the up face's front-left corner). Negative: the stock overhangs the travel.",
    anywhere: 'anywhere',
    clear: 'Clear',
    clearHint: 'Clear both: the stock may go anywhere on the travel',
    reachLabel: 'Reach on the stock',
    reachAxis: (axis: string, lo: string, hi: string) => `${axis} ${lo} – ${hi}`,
    reachOut: (sides: readonly string[]) => `(${sides.join(', ')} out)`,
    reachSide: (side: string, mm: string) => `${side} ${mm}`,
    reachAnywhere: (axis: string) => `${axis} anywhere`,
    /** RL10: the reach without a machine; `noMachineHint` is its (i). */
    noMachine: 'Unknown',
    noMachineHint: 'The plan has no machine: the reach is not known.',
    takeFromRun: 'Take from Run',
    takeFromRunHint: (x: string, y: string) => `Run’s stock corner: X ${x} · Y ${y}`,
    /** RL10: the (i) beside a waiting Take from Run (never the button's own name). */
    takeFromRunAbout: 'the placement from Run',
    takeFromRunOffHint:
      'Connect in Run with this plan and setup, home and set X/Y zero: Run then knows where the stock sits.',
    /** RL10: a tile copy's placement label; `tileCopyHint` is its (i). */
    tileCopy: 'Follows tile 1',
    tileCopyHint:
      "A tile copy follows tile 1's placement (along the push, tile 1's less the push).",
    fix: (axis: string, at: string) => `Move the stock to ${axis} ${at}`,
  },
  /**
   * Hardening DF198 BH3: picking the placement from the bed's holes, the steppers and the match
   * readout in On the machine (docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes).
   * Labels, not sentences (ui.md#labels-not-sentences-df228): explanations under `info`/`…Hint`.
   */
  bedPick: {
    open: 'Pick from bed holes…',
    openHint: "Pick the stock's placement from the bed's bolt holes",
    title: 'Pick from bed holes',
    about: 'About picking from bed holes',
    /** The (i) texts: sentences live here (ui.md#labels-not-sentences-df228). */
    info: {
      panel:
        "Sets the placement from the bed's bolt holes: a stock hole over a bed hole, a stock edge against a column or row of bolts, or a corner into two bolts. Only the placement numbers are stored; the Plan view shows the holes and the reach at the picked placement until you apply or cancel.",
      point:
        "From the stock's front-left corner (the up face's) to the centre of the stock's bolt hole.",
      pointFrom:
        'A hole cut by an earlier setup fills the stock hole fields with its centre; Typed keeps the values entered.',
      standOff:
        "From the bolt's centre to the stock edge. The default is the bolt head's radius (washer included): the washer touches the edge. Enter the shank's radius when the edge sits against the bolt's shank.",
    },
    mode: 'Pick',
    /** DF229 HL5: the pick's field tips. */
    tips: {
      mode: {
        what: 'How the stock meets the bolts: a stock hole over a bed hole, an edge on a bolt line, or a corner into two bolts.',
        more: PLAN_ARTICLES.bedPick,
      },
      bedHole: {
        what: 'The bed’s threaded hole under the stock hole; the stock’s placement follows from both.',
        more: PLAN_ARTICLES.bedPick,
      },
      edge: {
        what: 'The stock side that rests against the bolts.',
        more: PLAN_ARTICLES.bedPick,
      },
      line: {
        what: 'The column or row of bed holes whose bolts the edge rests on.',
        more: PLAN_ARTICLES.bedPick,
      },
      corner: {
        what: 'The stock corner pushed into the two bolts.',
        more: PLAN_ARTICLES.bedPick,
      },
    } satisfies Record<string, HelpTip>,
    modes: { hole: 'Stock hole', edge: 'Edge', corner: 'Corner' },
    modesFull: {
      hole: 'Stock hole over a bed hole',
      edge: 'Edge against a bolt line',
      corner: 'Corner into two bolts',
    },
    pointX: 'Stock hole X',
    pointY: 'Stock hole Y',
    pointFrom: 'Hole of the stock',
    pointTyped: 'Typed',
    bedHole: 'Bed hole',
    hole: (label: string, x: string, y: string) => `${label} · X ${x} · Y ${y}`,
    edge: 'Edge',
    edges: { left: 'Left', right: 'Right', front: 'Front', back: 'Back' },
    corner: 'Corner',
    corners: {
      frontLeft: 'Front left',
      frontRight: 'Front right',
      backLeft: 'Back left',
      backRight: 'Back right',
    },
    column: 'Column',
    row: 'Row',
    line: (label: string, axis: string, at: string) => `${label} · ${axis} ${at}`,
    standOff: 'Stand-off',
    bedHoleSize: 'Bed hole',
    bedHoleValue: (diameter: string, thread: string | undefined) =>
      thread === undefined ? `Ø ${diameter}` : `Ø ${diameter} · ${thread}`,
    placement: 'Placement',
    placementValue: (x: string | undefined, y: string | undefined) =>
      [x === undefined ? undefined : `X ${x}`, y === undefined ? undefined : `Y ${y}`]
        .filter((p) => p !== undefined)
        .join(' · '),
    incomplete: 'Incomplete',
    reach: 'Reach',
    apply: 'Apply',
    cancel: 'Cancel',
    match: 'On the bed',
    matchHole: (u: string, v: string, label: string) => `stock hole (${u}, ${v}) over ${label}`,
    matchEdge: (edge: string, kind: 'column' | 'row', label: string, standOff?: string) =>
      standOff === undefined
        ? `${edge} edge against ${kind} ${label}`
        : `${edge} edge ${standOff} from ${kind} ${label}`,
    noMatch: 'Off the holes',
    step: {
      x: { down: 'One hole left', up: 'One hole right' },
      y: { down: 'One hole to the front', up: 'One hole to the back' },
    },
    /** A whole-pitch fix next to the exact one ("Move the stock one hole left: X 2.8 mm"). */
    pitchFix: (holes: number, axis: 'x' | 'y', at: string) => {
      const n = Math.abs(holes)
      const count = n === 1 ? 'one hole' : `${n} holes`
      const way =
        axis === 'x' ? (holes < 0 ? 'left' : 'right') : holes < 0 ? 'to the front' : 'to the back'
      return `Move the stock ${count} ${way}: ${axis.toUpperCase()} ${at}`
    },
  },
  /**
   * Hardening DF198 BH4: bed bolts in the setup inspector's Workholding (a screw in a bed hole),
   * labels from the start (copy.test.ts checks this group); sentences only under `info`, hints and
   * descriptions. Doc: docs/modes/bed-hole-pattern.md#ui-sketch
   */
  bedBolt: {
    add: 'Bolt in a bed hole',
    addDescription: "A screw in one of the bed's bolt holes, placed through the stock's placement",
    needsPlacement: 'Set the placement first',
    noFreeHole: 'No free bed hole',
    chip: 'bed bolt',
    hole: 'Hole',
    holeOption: (label: string, x: string, y: string) => `${label} · X ${x} · Y ${y}`,
    pick: 'Pick the hole in the view',
    picking: 'Click a bed hole',
    target: (label: string, x: string, y: string) => `${label} · X ${x} · Y ${y}`,
    onBed: 'On the bed',
    onStock: 'On the stock',
    at: (x: string, y: string) => `X ${x} · Y ${y}`,
    unplaced: (axes: string) => `${axes} not placed`,
    noHole: 'No such hole',
    /** BH6: a tile copy's bolt pushed past the pattern's front or left end. */
    offBed: 'Off the bed',
    standsOn: { stock: 'on the stock', spoilboard: 'on the spoilboard' },
    info: {
      hole: "The bed hole the bolt goes in, by its label (columns A, B, … from the left, rows 1, 2, … from the front). The bolt stays in its hole: its position on the stock follows the setup's placement.",
      headDiameter: "From the bed's bolt (machine › Bed holes) until you enter another value.",
      top: "From the bed's bolt until you enter another value: the head height above the stock top when the hole is under the stock, above the spoilboard beside it.",
    },
  },
  setup: {
    /** DF893 PR4 (user TG #1055): the navigator's tree of setups and their operations. */
    title: 'Operations',
    listLabel: 'Setups in machining order',
    /** DF893 PR4: the plan's own row, over the setups. */
    planMeta: (setups: number, operations: number) =>
      `${plural(setups, 'setup', 'setups')} · ${plural(operations, 'operation', 'operations')}`,
    /** A collapsed setup's meta ends with what it hides. */
    hidden: (n: number) => plural(n, 'operation', 'operations'),
    expand: (name: string) => `Show the operations of ${name}`,
    collapse: (name: string) => `Hide the operations of ${name}`,
    inspector: 'Setup',
    name: 'Setup name',
    position: (i: number, n: number) => `${i} of ${n}`,
    direction: 'Up face',
    /** DF228: the Overview's values are labels; the `…Hint` sentences are their (i). */
    directionValue: (face: string) => capital(face),
    directionHint: (face: string) => `The ${face} face points up to the spindle.`,
    faceName: (face: string) => capital(face),
    workOffset: 'Work zero',
    workOffsetValue: (zero: string) => `G54 ${zero}`,
    /** N6 (DF78): the corner only when the zero is one, else the offset from it or the point. */
    workOffsetHint: (
      zero: {
        readonly corner: string
        readonly offset?: readonly [string, string]
        readonly point?: string
        readonly part?: string
      },
      face: string,
    ) =>
      zero.point !== undefined
        ? `G54 on ${zero.point}.`
        : zero.part !== undefined
          ? `G54 on the part's ${zero.part} corner${zero.offset === undefined ? '' : `, X ${zero.offset[0]}, Y ${zero.offset[1]} from the stock's front-left corner on the machine`}.`
          : zero.offset !== undefined
            ? `G54 at X ${zero.offset[0]}, Y ${zero.offset[1]} from the corner front left on the machine, the ${zero.corner.replace(' ', '-')} corner of the ${face}.`
            : `G54 front left on the machine: the ${zero.corner.replace(' ', '-')} corner of the ${face}.`,
    /**
     * A setup row's work zero: "front left", "X 40 mm Y 25 mm", "on Hole 1". DF1605: the corner as
     * it lies on the machine, never by the part's faces alone.
     */
    rowZero: (zero: {
      readonly corner: string
      readonly offset?: readonly [string, string]
      readonly point?: string
      readonly part?: string
    }) =>
      zero.point !== undefined
        ? `on ${zero.point}`
        : zero.part !== undefined
          ? `part ${zero.part}`
          : zero.offset !== undefined
            ? `X ${zero.offset[0]} Y ${zero.offset[1]}`
            : 'front left',
    /** The face is left out when the setup's name already says it ("Top" over "G54 front left · 0°"). */
    rowMeta: (face: string, corner: string | undefined, rotation: number, name?: string) =>
      [
        name?.trim().toLowerCase() === face.toLowerCase() ? undefined : capital(face),
        corner === undefined ? undefined : `G54 ${corner}`,
        `${rotation}°`,
      ]
        .filter((x) => x !== undefined)
        .join(' · '),
    /** DF45: a field label, not only the group's name (the control had no visible label). */
    rotation: 'Rotation on the table',
    /** S5: the setup inspector's groups (inspector-layout.md § Per-inspector target layout). */
    setupGroup: 'Overview',
    linksGroup: 'Links and heights',
    // DF893 PR5: the rotation moved to On the machine
    linksSummary: (retract: string | undefined, full: boolean, moduleOff: boolean) =>
      [
        retract === undefined ? undefined : `Retract ${retract}`,
        full ? 'Full' : 'Minimum',
        moduleOff ? 'Laser module off' : undefined,
      ]
        .filter((x) => x !== undefined)
        .join(' · '),
    pointsSummary: (n: number) => (n === 0 ? 'None' : plural(n, 'point', 'points')),
    aidsSummary: 'Marks and holes for the next setup',
    rotationHint:
      'About the spindle axis; the work zero keeps its offset from the new front-left corner.',
    // DF78: docs/modes/alignment.md#plan-ui
    zeroTitle: 'Work zero',
    zeroX: 'Work zero X',
    zeroY: 'Work zero Y',
    /** DF229 HL5: the setup's field tips. */
    tips: {
      zeroX: {
        what: 'Where X0 of this setup’s program is, along X from the up face’s front-left corner.',
        typical: '0 mm (the corner)',
        more: PLAN_ARTICLES.workZero,
      },
      zeroY: {
        what: 'Where Y0 of this setup’s program is, along Y from the up face’s front-left corner.',
        typical: '0 mm (the corner)',
        more: PLAN_ARTICLES.workZero,
      },
      zeroOn: {
        what: 'The stock’s corner, or a corner of the part frame as it lies on the machine. A part corner follows the part when it moves on the stock; in Run you touch off the stock corner and move by the X and Y shown.',
        typical: 'Stock',
        more: PLAN_ARTICLES.workZero,
      },
      retractHeight: {
        what: 'Height above the cut stock that low links between cuts travel at.',
        typical: '2–5 mm',
        more: PLAN_ARTICLES.links,
      },
    } satisfies Record<string, HelpTip>,
    zeroHint:
      'From the front-left corner of the up face on the machine; negative or past the stock is fine.',
    zeroOnPoint: (name: string) => `On ${name}`,
    /** PF4: the zero on the part frame's corner (docs/plans/proposal-stock-and-part.md#implementation-pf4). */
    zeroOn: 'Zero on',
    zeroOnStock: 'Stock',
    zeroOnPart: {
      frontLeft: 'Part · front left',
      frontRight: 'Part · front right',
      backLeft: 'Part · back left',
      backRight: 'Part · back right',
    } satisfies Record<PartCorner, string>,
    zeroOnPartNote: 'Follows the part',
    zeroOnPartHint: 'A new X or Y takes the work zero off the part corner.',
    zeroOnPointHint: 'A new X or Y takes the work zero off the point.',
    zeroReset: 'Reset to corner',
    zeroResetDone: 'The work zero is at the corner',
    pointsTitle: 'Alignment points',
    pointsEmpty: 'None',
    pointsEmptyHint:
      'After zeroing, the spindle points at each one in turn so you can line up the stock.',
    pointsList: 'Alignment points in the order the spindle visits them',
    pointAdd: 'Add point',
    pointAddLabel: 'Add an alignment point',
    pointAddNone: 'Nothing to add',
    pointGroupStock: 'Stock corners and edges',
    pointGroupHoles: 'Holes cut before this setup',
    pointGroupVertices: 'Outline corners cut before this setup',
    pointName: (n: number) => `Point ${n} name`,
    pointAt: (x: string, y: string) => `X ${x}  Y ${y}`,
    pointMissing: 'Its source is gone',
    pointIsZero: 'Work zero',
    pointActions: (name: string) => `Actions for ${name}`,
    pointZeroHere: 'Zero on this point',
    pointMoveUp: 'Move up',
    pointMoveDown: 'Move down',
    pointRemove: 'Remove',
    pointRemoveZero: 'The work zero is on it: move the zero first',
    pointGroupAids: 'Alignment aids cut before this setup',
    // S22: picking points in the viewport
    pickStart: 'Pick in viewport',
    pickStop: 'Done picking',
    pickHint: 'Click a ring in the viewport to add that point. Esc ends picking.',
    pickTarget: (name: string, x: string, y: string) => `Add ${name} (X ${x}  Y ${y})`,
    // S18: alignment aids cut in this setup for the next one
    aidsTitle: 'Alignment aids',
    markLastFix: 'Move to end',
    aidsHint: (next: string) =>
      `Cut in this setup so ${next} can line up on them; each also becomes one of its points.`,
    aidsNone: 'Last setup',
    aidsNoneHint: 'This is the last setup: aids are cut for a later one.',
    /** DF228: the aids' explanation is an (i) by the group's choices. */
    aidsFor: (next: string) => `For ${next}`,
    /** Q106 (assumed): holes for a flip go on its axis, drawn dashed in the viewport. */
    /** The flip axis' label in the viewport (Q106). */
    flipAxis: (other: string) => `Flip axis with ${other}`,
    aidsFlipHint: (next: string) =>
      `Registration holes go on the flip axis to ${next} (the dashed line), for dowels in the spoilboard: the turned-over stock drops onto the same dowels.`,
    aidMarks: 'Add witness marks',
    aidHoles: 'Add registration holes',
    /** DF1606: the helper refused (`noClearSpot`); the command's sentence is its (i). */
    aidNoClearSpot: 'No clear place for the holes',
    // DF83: the helpers' choices
    aidEdges: 'Marks across',
    aidEdgeChoices: {
      auto: 'Longer edges',
      frontBack: 'Front and back',
      leftRight: 'Left and right',
    },
    aidHolesAt: 'Holes',
    aidHolesAtChoices: { axis: 'On the flip axis', corners: 'At corners' },
    aidInset: 'Inset',
    aidInsetDefault: 'Use default',
    aidInsetHint:
      'Marks: how far each line runs inside the edge (4 mm). Holes: the wall to the stock edge (3 mm). Empty: the default.',
    /** SM-10e: a tilted setup's tilt, fixture and fixture height. */
    tilt: 'Tilt',
    /**
     * DF560 (UX audit 3 M7): the 3D view's chip while the scene shows a setup as it sits on the
     * machine: "Setup 2 · Bottom up", "Setup 1 · Top up · 90°", "Setup 3 · Front · 20°".
     */
    poseChip: (index: number, face: string, turn: { rotation?: number; tilt?: string }) =>
      [
        `Setup ${index}`,
        turn.tilt === undefined ? `${capital(face)} up` : capital(face),
        turn.tilt ?? (turn.rotation ? `${turn.rotation}°` : undefined),
      ]
        .filter((x) => x !== undefined)
        .join(' · '),
    /** DF306: the face named first ("Front · 20° · Top edge · Wedge"). */
    tiltMeta: (face: string, angle: string, edge: string, fixture: string) =>
      `${capital(face)} · ${angle} · ${edge} · ${fixture}`,
    tiltValue: (face: string, angle: string, edge: string, plane: string) =>
      `${capital(face)} · ${angle} · ${edge} · ${plane}`,
    tiltHint: (plane: string) =>
      `The stock sits tilted so ${plane} looks at the spindle; Z0 is on the plane.`,
    fixture: 'Fixture',
    fixtures: { sineVise: 'Sine vise', anglePlate: 'Angle plate', wedge: 'Wedge' },
    fixtureHint:
      'What holds the stock at the plane’s angle. The fixture is this setup’s workholding: no clamps or vise items.',
    fixtureHeight: 'Fixture height',
    fixtureHeightPlaceholder: 'Unknown',
    fixtureHeightHint:
      'How far the fixture lifts the stock’s lowest corner above the table: the Z headroom and travel checks need it.',
    clearanceHeight: 'Clearance height',
    /** HL5: the clearance field's (i) when no note replaces it. */
    clearanceHint:
      'Height above the stock top that rapid moves between cuts travel at, clear of clamps.',
    /** DF59: the note on the clearance field while the setup has no workholding, with its value. */
    clampNoteHint: (height: string) =>
      `Keep clamps lower than ${height} above the stock top, or add them under Workholding.`,
    /** DF64 (safe-links.md): how the links between operations of one tool run. */
    retraction: 'Links',
    retractionMinimum: 'Minimum',
    retractionFull: 'Full',
    retractionHint: {
      minimum:
        'Between operations of one tool, the tool crosses low over the cut stock, at the retract height above it.',
      full: 'Between operations, the tool always rises to the clearance height.',
    },
    /** DF64: the clamp height field (setups without workholding items), its placeholder and note. */
    clampHeight: 'Clamp height',
    clampHeightPlaceholder: 'Unknown',
    clampHeightNoteHint:
      'How far clamps rise above the stock top: links between operations pass over them by the retract height.',
    clampHeightNoteUnknownHint:
      'Unknown: links stay inside the cut area or at the clearance height.',
    clampHeightNoteItemsHint: 'Not used: links keep clear of the workholding items instead.',
    /** DF832: whether the laser module is on while this setup is milled (module-clearance.md). */
    module: 'Laser module',
    moduleMounted: 'Mounted',
    moduleOff: 'Taken off',
    moduleHint: {
      mounted:
        'The module hangs beside the spindle while this setup is milled: it is checked against the stock and the workholding, as 40 mm wide from its nozzle up.',
      off: 'You take the module off before this setup is milled: it is not checked. The program says so at its start and stops before the laser works, to mount it again.',
    },
    moduleOffFix: 'Take module off',
    /** DF831: the tool that takes Z0 in a setup that mills nothing (laser-passes.md). */
    zeroTool: 'Z0 by',
    zeroLeg: 'Laser leg',
    zeroToolHint:
      'This setup mills nothing. Laser leg: with no tool in the spindle, lower the leg onto the stock, touch off or probe Z there, and raise the leg; Z0 is then the focus on the surface. Or choose a tool: you put it in only to zero Z with, and the focus counts from its tip.',
    zeroStickout: 'Z0 tool stickout',
    /** DF64: the setup's links as a fact. */
    links: 'Link time',
    linksValue: (low: number, count: number, saved: string | undefined) =>
      low === 0
        ? count === 0
          ? 'No links'
          : `All ${plural(count, 'link', 'links')} at clearance`
        : `${low} of ${plural(count, 'link', 'links')} low${saved === undefined ? '' : `, ${saved} saved`}`,
    linksNoneHint: 'No links: every operation follows a tool change.',
    linksFull: 'All at clearance',
    linksFullHint: 'Every link at the clearance height (full retraction).',
    /** DF228: a value not known before the toolpaths exist (Past the stock, Link time, Time). */
    notGenerated: 'Not generated',
    linksUnknownHint: 'Generate toolpaths to see the links between operations.',
    /** DF225 U2: the setup's estimated time, by move class below it. */
    time: 'Time',
    timeValue: (duration: string) => `About ${duration} without tool changes`,
    timeUnknownHint: 'Generate toolpaths to see the time.',
    /** DF59: how far the tool reaches past the stock sides on the machine. */
    reach: 'Past the stock',
    reachValue: (sides: readonly string[]) => capital(sides.join(', ')),
    reachValueHint: 'How far the tool reaches past these stock sides: keep clamps clear of them.',
    reachSide: (side: 'left' | 'right' | 'front' | 'back', length: string) => `${side} ${length}`,
    reachNone: 'None',
    reachNoneHint: 'The tool stays within the stock outline.',
    reachUnknownHint: 'Generate toolpaths to see where the tool leaves the stock.',
    retractHeight: 'Retract height',
    shown: 'Shown in the viewport and exported',
    moveUpItem: 'Move up',
    moveDownItem: 'Move down',
    actions: (name: string) => `Actions for setup ${name}`,
    merge: (name: string) => `Merge with ${name}`,
    noMerge: 'No other setup of this face to merge with',
    findings: 'Setup checks',
    /** DF68: the Z headroom estimate of this setup (the warnings are in the setup checks). */
    zHeadroom: 'Z headroom',
    zHeadroomOk: 'Enough',
    zHeadroomOkHint: 'Enough above the clearance height for every tool.',
    zHeadroomShort: 'Too little',
    zHeadroomShortHint: 'Too little for a tool: see the setup checks.',
    zHeadroomUnknown: 'Not checked',
    zHeadroomUnknownHint: (missing: readonly string[]) =>
      `Not checked: enter ${missing.join(' and ')} in the machine.`,
    zHeadroomPartly: (short: boolean) => (short ? 'Too little' : 'Enough without spoilboard'),
    zHeadroomPartlyHint: (missing: readonly string[], short: boolean) =>
      `${short ? 'Too little for a tool: see the setup checks' : 'Enough if there is no spoilboard'}; enter ${missing.join(' and ')} in the machine.`,
  },

  // workholding per setup (docs/modes/workholding.md#ui-summary, ui.md#workholding)
  workholding: {
    title: 'Workholding',
    count: (n: number) => (n === 0 ? 'None' : plural(n, 'item', 'items')),
    listLabel: (setup: string) => `Workholding of ${setup}`,
    /** RL10: the empty list's label; `emptyHint` is its (i). */
    empty: 'Nothing holds the stock',
    emptyHint: 'Rapids and cuts are not checked against clamps until you add what holds the stock.',
    add: 'Add',
    addMenu: 'Add workholding',
    // v0.4-llm-first W6 (workholding.md#automatic-arrangement-w6)
    arrange: 'Arrange automatically',
    /** RL10: the refusal's label; `arrangeNeedsToolpathsHint` is its (i). */
    arrangeNeedsToolpaths: 'Toolpaths needed',
    arrangeAbout: 'arranging',
    arrangeNeedsToolpathsHint: (setup: string) =>
      `Generate the toolpaths of ${setup} first: the clamps go where no toolpath passes.`,
    arrangeHint: 'Four toe clamps in the waste, clear of the toolpaths',
    /**
     * R13 (Q131): the result line after Arrange automatically, with the operations whose uncut
     * findings the clamps caused: "4 toe clamps placed; Facing 1 leaves the area under them uncut."
     */
    arranged: (n: number) => `${plural(n, 'toe clamp', 'toe clamps')} placed`,
    /** RL10: the uncut chip beside it; `arrangedUncutHint` is its (i). */
    arrangedUncut: 'Uncut under them',
    arrangedUncutHint: (uncut: readonly string[]) =>
      `${uncut.join(' and ')} ${uncut.length === 1 ? 'leaves' : 'leave'} the area under the clamps uncut.`,
    // v0.4-llm-first X2-5: the agent's `copyFrom` (workholding.md#ui-summary)
    copyFrom: 'Copy from…',
    copyFromMenu: 'Copy workholding from',
    copyFromHint: 'Replaces this setup’s workholding with another’s',
    copyNothing: 'Nothing to copy',
    kinds: {
      toeClamp: 'Toe clamp',
      vise: 'Vise',
      screw: 'Screw',
      block: 'Block',
      spoilboard: 'Spoilboard',
      fixturePlate: 'Fixture plate',
      tape: 'Tape',
      vacuum: 'Vacuum',
      glue: 'Glue',
    },
    kindHints: {
      toeClamp: 'A toe or strap clamp on one stock edge',
      vise: 'Machine vise jaws on two stock sides',
      screw: 'A hold-down screw through the waste',
      block: 'A fixture block, stop or dowel',
      spoilboard: 'What the stock sits on; cutting into it is fine',
      fixturePlate: 'What the stock sits on; cutting into it is an error',
      tape: 'Double-sided tape under the stock: holds pieces cut free',
      vacuum: 'A vacuum table under the stock: holds pieces cut free',
      glue: 'Glue or a glue-and-tape sheet under the stock: holds pieces cut free',
    },
    item: (name: string) => `Item ${name}`,
    // v0.4-llm-first X2-6: a toe clamp dragged in the viewport (workholding.md#toe-clamp-drag-x2-6)
    clampCaption: (name: string, where: string) => `${name}  ${where}`,
    clampLabel: (name: string, where: string) =>
      `${name}, ${where}: drag along the edge, or use the arrow keys`,
    remove: 'Remove',
    removeItem: (name: string) => `Remove ${name}`,
    name: 'Name',
    /** R12 (Q131): the open item's name field in its row. */
    rename: (name: string) => `Name of ${name}`,
    edge: 'Edge',
    edges: { uMin: 'Left', uMax: 'Right', vMin: 'Front', vMax: 'Back' },
    at: 'Position along the edge',
    width: 'Width',
    grip: 'Grip on the stock',
    reach: 'Reach past the edge',
    top: 'Top above Z0',
    // DF125: where the fields measure from (workholding.md#measured-from-df125)
    xyFrom: 'X/Y from',
    xyFromOptions: { corner: 'Corner', zero: 'Work zero' },
    xyFromHint:
      "Where positions are measured from: the front-left corner of the stock's up face, or the setup's work zero (as the DRO reads them). Only how the fields read: the item stays where it is.",
    zFrom: 'Heights from',
    zFromOptions: { top: 'Top', bottom: 'Bottom' },
    zFromHint:
      'Where heights are measured from: the stock top (Z0) or the stock bottom (the table, as a caliper reads them). Only how the fields read: the item stays where it is.',
    xyFromInfo: {
      corner: "From the front-left corner of the stock's up face.",
      zero: 'From the work zero: X/Y as the DRO reads them.',
    },
    zFromInfo: {
      top: 'Height above the stock top (Z0).',
      bottom: 'Height above the stock bottom, as a caliper reads it from the table.',
    },
    // DF1431: a block is placed by its left-front corner
    cornerX: 'Corner X',
    cornerY: 'Corner Y',
    cornerInfo: {
      corner:
        "The block's left-front corner, from the front-left corner of the stock's up face. Changing the length or width keeps it in place.",
      zero: "The block's left-front corner, from the work zero: X/Y as the DRO reads them. Changing the length or width keeps it in place.",
    },
    topFromBottom: 'Top above stock bottom',
    axis: 'Jaws close along',
    protrusion: 'Stock above the jaws',
    jawLength: 'Jaw length',
    jawThickness: 'Jaw thickness',
    soft: 'Soft jaws',
    centerX: 'Centre X',
    centerY: 'Centre Y',
    headDiameter: 'Head diameter',
    length: 'Length',
    rotation: 'Rotation',
    bottom: 'Bottom',
    type: 'Type',
    margin: 'Margin',
    marginHint: 'Kept clear around every item, sideways and above.',
    /** DF229 HL5: the item fields' tips (a position or height has its measured-from tip). */
    tips: {
      edge: {
        what: 'The stock side the clamp presses on; it sits in the waste outside that side.',
        more: PLAN_ARTICLES.itemFields,
      },
      width: {
        what: 'The item’s size across; with the margin it is the keep-out the toolpaths avoid.',
        more: PLAN_ARTICLES.itemFields,
      },
      length: {
        what: 'The item’s size along; with the margin it is the keep-out the toolpaths avoid.',
        more: PLAN_ARTICLES.itemFields,
      },
      grip: {
        what: 'How far the clamp’s nose reaches over the stock; no toolpath cuts there.',
        typical: '5–15 mm',
        more: PLAN_ARTICLES.itemFields,
      },
      reach: {
        what: 'How far the clamp body sits out past the stock side.',
        typical: '20–40 mm',
        more: PLAN_ARTICLES.itemFields,
      },
      axis: {
        what: 'The direction the vise jaws close in, so which stock sides they hold.',
        more: PLAN_ARTICLES.itemFields,
      },
      protrusion: {
        what: 'How much stock stands above the jaw tops; a cut deeper than this reaches the jaws.',
        typical: '5 mm (default)',
        more: PLAN_ARTICLES.itemFields,
      },
      jawLength: {
        what: 'Length of the jaws along the stock, centred on it.',
        typical: '150 mm (default)',
        more: PLAN_ARTICLES.itemFields,
      },
      jawThickness: {
        what: 'Thickness of each jaw, the keep-out on both held sides.',
        typical: '20 mm (default)',
        more: PLAN_ARTICLES.itemFields,
      },
      soft: {
        what: 'Marks the jaws as soft (aluminium or wood); it changes only the item’s label for now.',
        more: PLAN_ARTICLES.itemFields,
      },
      headDiameter: {
        what: 'Diameter of the bolt head or washer, the keep-out around the bolt.',
        more: PLAN_ARTICLES.bedBolts,
      },
      baseType: {
        what: 'What the stock sits on: the machine’s spoilboard or a fixture plate.',
        more: PLAN_ARTICLES.itemFields,
      },
    } satisfies Record<string, HelpTip>,
    /** The derived clearance height's note: "From Toe clamp 2 + 2 mm." */
    clearanceFromHint: (item: string, margin: string) => `From ${item} + ${margin}.`,
    /** W5: the open surface item's note (workholding.md § Held pieces). */
    surfaceHint:
      'Holds the bottom face: pieces cut free stay held, so this setup has no loose-piece warnings.',
    // DF121 WL4: devices from the library (workholding-library.md#implementation-wl4)
    onePerSetup: 'One per setup',
    /** A device in the Add menu's submenu: "Strap clamp M8 (default)", "Toe clamp (built-in)". */
    deviceChoice: (name: string, builtIn: boolean, isDefault: boolean) => {
      const tags = [...(isDefault ? ['default'] : []), ...(builtIn ? ['built-in'] : [])]
      return tags.length === 0 ? name : `${name} (${tags.join(', ')})`
    },
    ownItem: 'Own item',
    ownItemHint: 'Sizes typed here, not from the library',
    fromLibrary: (device: string) => `${device} · from library`,
    fromBuiltIn: (device: string) => `${device} · built-in`,
    unnamedDevice: 'Unnamed device',
    /** RL10: the detach label; `detachedHint` is its (i). */
    detached: 'Edited here',
    detachedHint: (device: string) => `Edited here: no longer follows ${device}.`,
    copyStatus: {
      libraryChanged: 'Library changed',
      libraryRemoved: 'Removed from the library',
      libraryUnreadable: 'Library item unreadable',
    } as Record<string, string>,
    /** RL10: the (i) of a removed or unreadable library copy. */
    copyKeptHint: 'This plan keeps its copy.',
    updateFromLibrary: 'Update from library',
    clearanceAuto: 'Follow the workholding',
    clearanceAutoHint: 'The highest item + the margin, at least the default',
  },

  // time and length by move class (hardening DF225 U2): docs/modes/plan-v0.1.md#time-and-length-by-class
  moveClasses: {
    name: { cutting: 'Cutting', entry: 'Entry', nonCutting: 'Non-cutting' },
    hint: {
      cutting: 'Cuts and drill cycles',
      entry: 'Plunges, ramps, leads and links between cuts',
      nonCutting: 'Approaches, retracts and traverses above the material',
    },
  },

  /**
   * Stock model SM-11: the optimisation metrics (OperationMetrics.tsx, the plan summary's group):
   * docs/architecture/stock-model.md#optimisation-metrics-sm-11
   */
  metrics: {
    title: 'Metrics',
    about: 'metrics',
    hint: 'Air: fed moves removing less than 0.01 mm³ per mm, against the material each earlier operation leaves. Load: the removal rate on cutting moves; CV is its variation, low is constant. Engagement: measured on adaptive passes against the limit. Sharp turns: direction changes over 30° per metre of feed. Arcs: the arcs’ share of the feed. Stay-down: travel between cuts done staying down.',
    planHint:
      'The program’s operations together. Leftover: the simulated stock after the plan less the design part, tabs and allowances included.',
    air: 'Air',
    removed: 'Removed',
    load: 'Load',
    engagement: 'Engagement',
    turns: 'Sharp turns',
    arcs: 'Arcs',
    retracts: 'Retracts',
    stayDown: 'Stay-down',
    leftover: 'Leftover',
    rough: 'Roughing',
    measuring: 'Measuring',
    waiting: 'Not generated',
    failed: 'Not measured',
    outdated: 'Outdated',
    tilted: 'Tilted',
    perMetre: (n: string) => `${n} /m`,
    cv: (n: string) => `CV ${n}`,
    over: (n: string) => `${n} over`,
  },

  // the setup's tool runs (hardening DF66): docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66
  /** Plan workbench PW7: the setup's pass order (`PassOrder.tsx`). */
  passOrder: {
    title: 'Pass order',
    count: (n: number) => plural(n, 'pass', 'passes'),
    listLabel: (setup: string) => `Passes of ${setup} in machining order`,
    earlier: 'Move earlier',
    later: 'Move later',
    byOperation: 'By operation',
    /** PW8: `passOrder: 'share'` */
    share: 'Share where safe',
    /** DF1207: a shared pass's row. */
    separate: 'Separate into one pass per operation',

    infoLabel: 'About the pass order',
    /** HL5: the group's help tip. */
    tip: {
      what: 'The order the passes run in; a pass may move past other operations’ passes, as both pockets roughed before their walls.',
      why: 'Walls follow their cut.',
      more: PLAN_ARTICLES.passOrder,
    } satisfies HelpTip,
    /** PW7: a refused move's label on screen: what must come first; `refused` is its (i). */
    needsFirst: (first: string) => `Needs ${first} first`,
    notMoved: 'Not moved',
    refusedInfo: 'Why it was not moved',
    refused: (message: string) => `Not moved: ${message}`,
  },
  toolChanges: {
    /**
     * DF893 PR5 (user TG #1055): the group is "Tools", one row per tool run; its meta counts the
     * changes between them ("2 changes"), never the tools.
     */
    title: 'Tools',
    /** QoL DF369: the run's tool menu (one assignment for the whole run). */
    replaceTool: 'Replace tool',
    /** DF1207: the run's shared passes split, one per operation. */
    separate: 'Separate shared passes',
    replaceToolOf: (tool: string, n: number) =>
      `Replace ${tool} in ${plural(n, 'operation', 'operations')}`,
    toolsLoading: 'Loading tools',
    noTools: 'No suitable tool',
    count: (n: number) => (n === 0 ? 'No change' : plural(n, 'change', 'changes')),
    listLabel: (setup: string) => `Tool runs of ${setup} in machining order`,
    /** "Ø 6 mm · Flat end mill" */
    toolMeta: (diameter: string | undefined, type: string | undefined) =>
      [diameter === undefined ? undefined : `Ø ${diameter}`, type]
        .filter((x) => x !== undefined)
        .join(' · '),
    noTool: 'No tool',
    time: (seconds: number) => formatDuration(seconds),
    timeTitle: 'Estimated time, without tool changes',
    noTimeHint: 'Generate toolpaths to see the time.',
    /** RL10: "Stays in the spindle from Bottom"; `carriedHint` is its (i). */
    carried: (setup: string) => `Stays in the spindle from ${setup}`,
    carriedHint: 'No tool change at the setup start: the tool is already in the spindle.',
    refused: (message: string) => `Not moved: ${message}`,
    /** DF979: part of an operation, "Pocket 1 · Clearing, Walls". */
    part: (operation: string, passes: readonly string[]) =>
      passes.length === 0 ? operation : `${operation} · ${passes.join(', ')}`,
    /** DF979: a run that has no place of its own in the operations' order; its (i). */
    movesWith: (operations: readonly string[]) =>
      operations.length === 0 ? 'Moves with its operations' : `Moves with ${operations.join(', ')}`,
    movesWithHint:
      'This run is a pass with its own tool, or part of an operation, so it has no place of its own in the operations. Move the operation under Operations, or the pass under Passes.',
    /** A run dropped where only such a run lies between. */
    staysWith: 'A pass stays with its operation',
    /** DF69: the tool run's Z reference surface (docs/modes/z-reference.md#ui). */
    zFrom: 'Z from',
    /** "Facing 1 floor · −0.5 mm" */
    zValue: (label: string, level: string) => `${label} · ${level}`,
    zNone: 'No flat surface',
    /** DF1573: a chosen surface that cannot be used: "Top face · not level". */
    zUnusable: (label: string, rule: ZRefUnusable['rule']) =>
      rule === 'missing'
        ? 'Chosen surface missing'
        : `${label} · ${{ notLevel: 'not level', notFlat: 'not flat', notYetCut: 'not cut yet', cutAway: 'cut away' }[rule]}`,
    /** DF1562: a tilted setup without a level surface. */
    zOnPlane: 'The plane',
    zButton: (tool: string, value: string, chosen: boolean) =>
      `Z from for ${tool}: ${value}${chosen ? '' : ' (default)'}. Choose the surface`,
    zDefault: (value: string | undefined) =>
      value === undefined ? 'Default' : `Default (${value})`,
    zDefaultHint:
      'The top face, else the last facing floor, else the largest flat floor; on an uneven stock a facing floor first',
    zCandidate: (area: string, spot: string, small: boolean, bridged = false) =>
      `Touch off at ${spot}, flat patch ${area}${small ? ', too small for the touch plate' : ''}${bridged ? ', touch plate across cuts' : ''}`,
    /** DF1215: no Apply appears after a choice (docs/modes/z-reference.md#ui). */
    zSurfaces: 'Flat surfaces, used at export',
    zAtExport: 'Used at export',
    /** DF1132: the raw top of an uneven stock (docs/modes/z-reference.md#an-uneven-stock-df1132). */
    zUneven: (off: string, over: boolean) => `Uneven ${over ? 'over' : 'up to'} ${off}`,
    zRefused: (message: string) => `Not changed: ${message}`,
    /**
     * The viewport's chip beside the touch-off spot: "X 50 mm  Y 30 mm"; with the workholding item
     * it is too close to, "X 50 mm  Y 30 mm · Clamp 1 in the way" (DF1598).
     */
    zSpotCaption: (x: string, y: string, blockedBy?: string) =>
      `X ${x}  Y ${y}${blockedBy === undefined ? '' : ` · ${blockedBy} in the way`}`,
    /** Operation inspector (DF69): the touch-off spot's coordinates. */
    zSpotX: 'Touch-off X',
    zSpotY: 'Touch-off Y',
    zSpotMoved: 'Moved by you',
    zSpotDefault: 'Use default spot',
    /** DF670: the semi-manual pick when no surface qualifies (docs/modes/z-reference.md#bridged-touch-off-df670). */
    zPick: 'Pick surface…',
    zPickFix: 'Pick surface',
    zPickTitle: 'Touch-off surface',
    zPickAbout: 'About picking a touch-off surface',
    zPickDescription:
      'Touch off Z on a surface the checks reject, at a spot you choose: the plan keeps it with a warning instead of an error.',
    zPickSurface: 'Surface',
    zPickOption: (area: string, eligible: boolean) =>
      eligible ? `Flat patch ${area}` : `Flat patch ${area}, cut features`,
    zPickOver: 'Over a cut',
    zPickOverHint:
      'The spot lies over a cut: the touch plate must lie across it, flat on the material around it.',
    zPickConfirm: 'Touch off here',
    zPickCancel: 'Cancel',
  },

  operations: {
    title: 'Operations',
    listLabel: 'Plan operations in machining order',
    /** With several setups, one list per setup. */
    setupListLabel: (setup: string) => `Plan operations of ${setup} in machining order`,
    noTool: 'No tool',
    /** DF122: the owner's "rest" chip after its roughing (roughing.md § UI) and its tip. */
    restChip: 'rest',
    restTip: (roughing: string) => `Cuts only what ${roughing} left`,
    moveUpItem: 'Move up',
    moveDownItem: 'Move down',
    actions: (name: string) => `Actions for ${name}`,
    split: 'Move to new setup',
    moveTo: (setup: string) => `Move to ${setup}`,
    errors: (n: number) => plural(n, 'error', 'errors'),
    warnings: (n: number) => plural(n, 'warning', 'warnings'),
    /** A row's error or warning count: its tooltip (DF67, the count shows the findings). */
    findingsTip: (count: string) => `${count}: click to show them in the inspector`,
    /** DF106: switch the design items a row machines off in this plan only (one way). */
    disableInPlan: 'Disable in this plan',
    enableInPlan: 'Enable in this plan',
    disabledInPlan: (name: string) => `${name} is off in this plan`,
    enabledInPlan: (name: string) => `${name} is back in this plan`,
    /** DF146 G2: a group row's chevron (its instances, read-only). */
    expand: (name: string) => `Show the instances of ${name}`,
    collapse: (name: string) => `Hide the instances of ${name}`,
    instancesLabel: (name: string) => `Instances of ${name}`,
    /** An instance row: its stable Clones number (1 = the source). */
    instance: (n: number) => `Instance ${n}`,
    instanceOf: (n: number, of: string) => `Instance ${n} of ${of}`,
    /** Its tip: the settings live on the group row. */
    instanceTip: (group: string) => `Cut as ${group}: edit the group to change it`,
  },

  /** Already-cut operations (DF135, docs/modes/cut-state.md): marked in Design. */
  cut: {
    marker: 'Cut',
    markerTip:
      'Already cut (marked in Design): not in the program; its material counts as removed for the operations after it.',
    showToolpaths: 'Show cut toolpaths',
    // DF1187: one pass, marked in the plan (cut-state.md#marking-a-single-pass-hardening-df1187)
    mark: (names?: string) => (names === undefined ? 'Mark as cut' : `Mark ${names} as cut`),
    unmark: (names?: string) =>
      names === undefined ? 'Mark as not cut' : `Mark ${names} as not cut`,
    markTip: 'Already cut in the clamped piece: out of the program, its material counts as gone',
    readOnly: (status: string) => `The plan is ${status.toLowerCase()}`,
    passMarkerTip:
      'Marked as cut in this plan: not in the program; its material counts as removed.',
    /** The setup list's chip of an operation with some passes marked. */
    passes: (names: readonly string[]) => `${names.join(', ')} cut`,
  },

  /** Items switched off for this plan (DF106, plan-v0.4.md § Disabling in a plan). */
  off: {
    listLabel: 'Off in this plan or in design',
    title: 'Off',
    inPlan: 'Off in this plan',
    inPlanTip:
      'Switched off in this plan only: no toolpath, kept in the design. Right-click to enable it.',
    inDesign: 'Off in design',
    inDesignTip: 'Switched off in Design: enable it there to plan it.',
    actions: (name: string) => `Actions for ${name} (off)`,
  },

  toolpaths: {
    title: 'Toolpaths',
    generate: 'Generate toolpaths',
    /** QoL DF370: the plan waits for Apply; one click applies, then generates. */
    applyAndGenerate: 'Apply and generate',
    generating: 'Generating toolpaths…',
    progress: 'Toolpath progress',
    state: {
      ready: 'Toolpath ready',
      stale: 'Toolpath outdated',
      none: 'No toolpath yet',
      failed: 'Toolpath failed',
      notCut: 'Not cut',
    } satisfies Record<ToolpathState, string>,
    summary: (ready: number, total: number) =>
      ready === total ? 'All toolpaths up to date' : `${ready} of ${total} toolpaths up to date`,
    /** DF301 (UX audit 2026-12-08 #8): the whole plan's time, its setups and tools. */
    total: (seconds: number, setups: number, tools: number) =>
      `≈ ${formatDuration(seconds)} · ${plural(setups, 'setup', 'setups')} · ${plural(tools, 'tool', 'tools')}`,
    totalLabel: 'Plan time',
    totalHint: (setups: readonly { readonly name: string; readonly seconds: number }[]) =>
      `The toolpaths’ estimate without tool changes: ${setups
        .map((s) => `${s.name} ${formatDuration(s.seconds)}`)
        .join(', ')}.`,
    /** RL10: Generate's reason chip; `blockedHint` is its (i) and the button's description. */
    blocked: 'Errors',
    blockedHint: 'Fix the errors before generating toolpaths.',
    /** DF305 (UX audit 2026-12-08 #4): operations with errors are skipped, the rest generate. */
    skips: (n: number) => `Skips ${n} with errors`,
    skipsHint: (n: number) =>
      `${plural(n, 'operation has', 'operations have')} errors and ${n === 1 ? 'gets' : 'get'} no toolpath until fixed; the others generate, preview and simulate.`,
    /** The reason's (i) names: never a button's name ("About Generate toolpaths" would clash). */
    aboutGenerate: 'generating',
    failed: 'Toolpaths not generated',
    someFailed: (n: number) => `${plural(n, 'toolpath', 'toolpaths')} failed`,
    /** DF1635: passes that are on and have no tool: nothing is generated for them. */
    withoutTool: (n: number) => `${plural(n, 'pass', 'passes')} without a tool`,
  },

  export: {
    action: 'Export gCode…',
    /** With several setups the panel exports the window's setup (one program per setup). */
    actionSetup: (setup: string) => `Export ${setup} gCode…`,
    setup: (setup: string, i: number, n: number) => `Setup ${setup} (${i} of ${n})`,
    busy: 'Exporting…',
    /** RL10: Export's reason chips; the `…Hint` sentences are their (i) and descriptions. */
    noMachine: 'No machine',
    noMachineHint: 'Choose a machine to export gCode.',
    archived: 'Archived',
    archivedHint: 'Archived plans cannot be exported.',
    blocked: 'Errors',
    blockedHint: 'Fix the errors before exporting.',
    aboutExport: 'exporting',
    doneTitle: 'gCode exported',
    /** DF48: the file name here; its folder on its own line, the full path as its tooltip. */
    doneDescription: (file: string) => `The GRBL program was written to ${file}.`,
    folder: (folder: string) => `In ${folder}`,
    /** DF303 (UX audit 2026-12-08 #11): every setup, one file each. */
    all: (n: number) => `Export all ${n} setups…`,
    allDoneTitle: 'gCode exported for every setup',
    allDoneDescription: (n: number) => `${n} GRBL programs were written, one per setup.`,
    allFiles: 'Exported files',
    /** DF303: setups' files already there, asked once before replacing them. */
    replaceTitle: (n: number) => (n === 1 ? 'Replace 1 file?' : `Replace ${n} files?`),
    replaceDescription: (n: number) =>
      n === 1
        ? 'This gCode file is already in the folder. Replacing it cannot be undone.'
        : 'These gCode files are already in the folder. Replacing them cannot be undone.',
    replaceFiles: 'Files to replace',
    replace: 'Replace',
    /** DF48: reveals the file; "Show in folder" off macOS. */
    showInFolder: (mac: boolean) => (mac ? 'Show in Finder' : 'Show in folder'),
    failedTitle: 'The gCode could not be exported',
    overcut: 'Cuts into the part',
    /** Rule `failed`: nobody knows whether it does (DF1482). */
    notCompared: 'Not compared with the design',
    /** Rule `oldSplit`: a piece of an old split of a framed part. */
    oldSplit: 'Holes in the wrong place',
    /** Rule `misplacedCopies`: copies an earlier version mirrored about another line. */
    misplacedCopies: 'Copies in the wrong place',
    /** `plan.overcut`: writes the program as it is. */
    continueAnyway: 'Continue anyway',
    lines: (n: number) => `${n} lines`,
    time: (seconds: number) => `About ${formatDuration(seconds)} without tool changes`,
    toolChanges: (n: number) => plural(n, 'tool change', 'tool changes'),
    // DF234 LZ6: the laser's own file
    laserFile: 'Laser file',
    laserFileHint:
      'For a sender that cannot switch to the laser. Run it after the program, with the spindle’s power off, the last tool still measured and laser glasses on. Send the lines under Before by hand first, and those under After when it is done. Run mode does all of this by itself.',
    /** DF831: a setup that mills nothing: its laser file is the only one. */
    laserOnly: 'Laser only',
    laserOnlyHint:
      'This setup mills nothing, so only the laser file is written. Zero X and Y, and Z as its header says (with the laser leg, or the tool it names), with the spindle’s power off and laser glasses on. Send the lines under Before by hand first, and those under After when it is done. Run mode does all of this by itself.',
    laserTime: (seconds: number) => `About ${formatDuration(seconds)}`,
    sendBefore: 'Before',
    sendAfter: 'After',
    /**
     * DF585 (UX audit 3 L17): the exported dialog's checks as labels; the sentences below are
     * their (i)s.
     */
    facts: {
      softLimits: 'Soft limits',
      softLimitsChecked: 'Soft limits checked',
      softLimitsAtRun: 'Soft limits at run start',
      zHeadroom: 'Z headroom',
      zHeadroomChecked: 'Z headroom checked',
      zHeadroomNotChecked: 'Z headroom not checked',
      zHeadroomNoSpoilboard: 'Z headroom without spoilboard',
      lowLinks: 'Low links',
      airCutFirst: 'Air cut first',
      homing: 'Homing',
      homeFirst: 'Home the machine first',
    },
    softLimitChecked: 'Soft limits checked at the connected machine’s work zero.',
    softLimitNotChecked:
      'Soft limits are checked when you start a run on a connected machine with its work zero set.',
    /** DF68: the Z headroom estimate (any shortfall is an export warning). */
    zHeadroomChecked: 'Z headroom checked from the machine’s Z height.',
    zHeadroomNotChecked: (missing: readonly string[]) =>
      `Z headroom not checked: enter ${missing.join(' and ')} in the machine.`,
    zHeadroomPartly: (missing: readonly string[]) =>
      `Z headroom checked as if there were no spoilboard: enter ${missing.join(' and ')} in the machine.`,
    /** DF64 (safe-links.md): links run low; the first real cut gets an air pass. */
    linksNote:
      'Links between operations run low over the stock. Before the first real cut with this program, run it once in the air with Z0 set 30 mm above the stock.',
    /** Alpha SF1: the stops lift with `G53`. */
    homingNote:
      'The program lifts in machine coordinates (G53) at each stop. Run mode homes first. In another sender, home the machine before the run: unhomed, the lift can go down into the stock.',
    warnings: 'Export warnings',
    /** DF1399: first in the dialog, with what stays and where. */
    uncut: (n: number) =>
      `${plural(n, 'place', 'places')} of the design ${n === 1 ? 'stays' : 'stay'} uncut`,
    noWarnings: 'No machine warnings.',
    /** SF5: the plan's open warnings the program's list does not repeat. */
    openInPlan: (n: number) => `${plural(n, 'open warning', 'open warnings')} in the plan`,
    close: 'Close',
    /** DF45: Export works with outdated toolpaths; its hint says it regenerates them. */
    /** RL10: "Generates 3 first"; `generatesFirstHint` is its (i) and Export's description. */
    generatesFirst: (n: number) => `Generates ${n} first`,
    generatesFirstHint: (n: number) =>
      `Export generates the ${plural(n, 'missing or outdated toolpath', 'missing or outdated toolpaths')} first.`,
    regenerated: (n: number) => `${plural(n, 'toolpath was', 'toolpaths were')} generated first.`,
  },

  // DF78 S13: an alignment aid's inspector group (docs/modes/alignment.md#alignment-aids)
  aid: {
    title: 'Alignment aid',
    kind: { witnessMark: 'witness mark', registrationHole: 'registration hole' } as Record<
      string,
      string
    >,
    hint: (kind: string, setup: string) =>
      `A ${kind} cut in ${setup} so a later setup can line up on it; not part of the design. Positions from the front-left corner of the up face.`,
    name: 'Name',
    at: 'Mark',
    from: 'Line start',
    to: 'Line end',
    center: 'Centre',
    diameter: 'Hole diameter',
    diameterHint: 'Dowel size + 0.2 mm, e.g. 6.2 mm for a 6 mm dowel.',
    spoilboardDepth: 'Into the spoilboard',
    spoilboardDepthHint: 'Below the stock, at most 15 mm.',
    markDiameter: 'Mark width',
    markHint: 'At the face; the V-bit cuts it at the depth its angle needs.',
    // DF83: the mark's depth by the V-bit's angle, a line's length, the viewport drag
    markDepth: 'Mark depth',
    markDepthHint: (angle: string) => `With the ${angle} V-bit; sets the mark width.`,
    /** RL10: without a V-bit; `markDepthNoneHint` is its (i). */
    markDepthNone: 'No V-bit',
    markDepthNoneHint: 'Assign a pointed V-bit (Tool) to set the depth instead of the width.',
    lineLength: 'Line length',
    lineLengthHint: 'Along the line from its start; at most 100 mm.',
    dragHint: 'Drag it in the viewport to move it; holes snap onto the flip axis.',
    dragCaption: (name: string, x: string, y: string, axis?: string) =>
      `${name}  X ${x}  Y ${y}${axis === undefined ? '' : `  ·  ${axis}`}`,
    onAxis: 'on the flip axis',
    offAxis: (d: string) => `${d} off the flip axis`,
    remove: 'Remove aid',
    // DF234 LZ4: which head makes the mark
    head: 'Made by',
    heads: { spindle: 'V-bit', laser: 'Laser' },
    headHint:
      'The laser draws the mark after the setup’s last cut, at the machine’s measured offset and focus.',
    crossSize: 'Cross size',
    crossHint: 'Both strokes of the cross, 2 mm unless set.',
    toolOut: 'Take tool out first',
    toolOutHint:
      'The program stops before the laser so the tool can come out: for a tool that would reach the stock or a clamp beside the beam. Z0 stays as it was.',
    takeToolOut: 'Take tool out',
  },
  inspector: {
    plan: 'Plan',
    name: 'Plan name',
    /** RL10: the plan inspector's line; `noSelectionHint` is its (i). */
    noSelection: 'No operation selected',
    noSelectionHint: 'Select a plan operation to choose its tool and feeds and speeds.',
    /** DF697: the stock the plan cuts. */
    stock: (size: string) => `Stock: ${size}`,
    /** A split piece's plan (split parts 4c): "Blank: Block 200 × 100.1 × 40 · 200 × 100.1 × 40". */
    pieceBlank: (stock: string | undefined, size: string) =>
      `Blank: ${stock === undefined ? `own block · ${size}` : `${stock} · ${size}`}`,
    noPlan: 'No plan yet',
    noPlanHint: 'Create the plan in the view to start.',
    summary: (n: number) => plural(n, 'operation', 'operations'),
    /** The count's tooltip (DF44): equal holes and chamfers share one plan operation. */
    summaryTip: (n: number, design: number) =>
      n === design
        ? `${plural(n, 'plan operation', 'plan operations')}, one per design operation.`
        : `${plural(n, 'plan operation', 'plan operations')} from the design's ${plural(design, 'operation', 'operations')}: equal holes and chamfers (clones too) are machined together as one.`,
    commandFailed: 'Change not applied',
    groups: {
      tool: 'Tool',
      strategy: 'Strategy',
      feeds: 'Feeds and speeds',
      /** S5: the rarely changed tool fields (inspector-layout.md § Per-inspector target layout). */
      toolSetup: 'Tool setup',
    },
    /** The closed Tool setup accordion's summary. */
    toolSetupSummary: (stickout: string | undefined) =>
      stickout === undefined ? 'Stickout, touch-off' : `Stickout ${stickout}`,
    /** RL10: the Feeds tab without a tool; `feedsNoToolHint` is its (i). */
    feedsNoTool: 'No tool',
    feedsNoToolHint:
      'Choose a tool in the inspector first: feeds and speeds come from its presets.',
    // plan-only edits (task E3b): docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene
    planCopy: {
      title: 'Part (plan copy)',
      edited: 'Edited in plan',
      revert: 'Revert to design',
      // DF48: what the draft does first, then how to edit (UX audit: it read twice-over)
      draftHint:
        'This plan follows the design while it is a draft. To edit this operation for this plan only, set the plan status to settled design.',
      settledHint: 'Changes here apply to this plan only, not to the design.',
      /** HL5: the group's help tip. */
      tip: {
        what: 'This plan’s own copy of the design operation: an edit here changes this plan, never the design.',
        more: PLAN_ARTICLES.planCopy,
      } satisfies HelpTip,
    },
    tool: 'Tool',
    toolPlaceholder: 'Choose a tool',
    /** RL10: the Tool field's short notes; the `…Hint` sentences join its (i). */
    noSuggestion: 'No fitting tool',
    /** DF541: New tool… pre-filled with a flute long enough for the depth no library tool reaches. */
    newLongerTool: (flute: string) => `New tool · flute ${flute}…`,
    noSuggestionHint:
      'No library tool can make this operation. Add a fitting one with “New tool…”.',
    designToolChanged: 'Design tool changed',
    suggestion: (name: string, diameter: string) => `${name} · Ø ${diameter}`,
    reasons: 'Why this tool',
    /** Where the plan operation's tool came from (`toolSource`, E4; shown by F5). */
    toolSourceHint: {
      design: 'From the design’s tool field.',
      plan: 'Chosen in this plan.',
    } as Record<string, string>,
    /** `designToolChanged` (`plan.stale.list`): the design's tool field differs from the plan's. */
    designToolChangedHint: (source: string | undefined) =>
      source === 'design'
        ? 'The design’s tool field changed since this plan was made. The tool follows it when the plan is rebuilt.'
        : 'The design’s tool field changed. This plan keeps the tool chosen here.',
    otherTool: (name: string) => `${name} (current)`,
    stickout: 'Stickout',
    /** DF307: the tool's own preset (its library presets or Auto), apart from pass presets. */
    preset: 'Tool preset',
    presetDefault: (name: string | null, auto: boolean) =>
      name !== null
        ? `Default (${name})`
        : auto
          ? 'Default (auto)'
          : 'Default (none for this material)',
    presetAuto: 'Auto (calculator)',
    /** A recommended preset's second line (library.md#recommended-presets). */
    presetFollows: 'Follows the calculator',
    /** RL10: the preset's note; `autoUnavailableHint` is the field's (i). */
    autoUnavailable: 'Auto (calculator) unavailable',
    autoUnavailableHint: (reason: string) => `Auto (calculator) is unavailable. ${reason}`,
    machines: (names: string) => `Machines: ${names}`,
    /** v0.7 PW11: the cutting pass's feeds level, its gauge, time, Why and chart. */
    level: {
      label: 'Level',
      /** The option that clears the pass's own level (the machine's), its tag and tooltip. */
      machineOption: 'Machine default',
      machineTag: 'Machine',
      machineTip: 'The plan machine’s feeds level (Library).',
      names: {
        conservative: 'Conservative',
        semiConservative: 'Semi-conservative',
        normal: 'Normal',
        slightlyAggressive: 'Slightly aggressive',
      } as Record<string, string>,
      /** The gauge: spindle load at the pass's values. */
      load: 'Load',
      loadValue: (pct: number) => `${Math.round(pct)} %`,
      loadNone: 'Load –',
      /** AC3: the cut load slider (25–120 %, the levels as its stops). */
      cutLoad: 'Cut load',
      cutLoadCustom: 'Custom',
      customTip: 'A cut load between the level stops; the level shown is the nearest.',
      time: 'Time',
      timeValue: (text: string) => `≈ ${text}`,
      /** DF357: the same pass's time with the other clearing strategy, last generated. */
      otherStrategyTime: (strategy: 'offset' | 'adaptive', text: string) =>
        `${strategy === 'adaptive' ? 'adaptive' : 'offset'} ≈ ${text}`,
      /** The chart's (i) name and its view. */
      about: 'levels',
      chartView: 'Levels',
      chartLabel: 'The cutting pass at each level',
      chartAxis: 'Relative to Normal',
      chartRows: {
        stepdown: 'Stepdown',
        stepover: 'Stepover',
        time: 'Time',
      },
      /** A level the pass cannot take (it would thin the chip): held at normal. */
      held: 'Held at Normal',
      heldHint:
        'At this level the chip would get thinner than at Normal (the feed cannot follow), so the pass keeps Normal’s values.',
      aeHeld: 'Stepover kept',
      aeHeldHint:
        'A narrower stepover would thin the chip at this feed, so the pass keeps Normal’s stepover; the stepdown follows the level.',
      why: 'Why',
      /** DF165: feed by engagement on an offset facing, pocket or profile. */
      byEngagement: 'Feed by engagement',
      byEngagementValue: (k: number) => `up to × ${k}`,
      /** DF403: the generated toolpath's factors and the share of its cut length fed faster. */
      byEngagementRange: (min: number, max: number, raised: number) => {
        const k = (v: number) => String(Math.round(v * 100) / 100)
        const range = k(min) === k(max) ? `× ${k(max)}` : `× ${k(min)}–${k(max)}`
        if (!(raised > 0)) return range
        return `${range} · ${raised < 0.01 ? '< 1' : Math.round(raised * 100)} % raised`
      },
      byEngagementAbout: 'feed by engagement',
      byEngagementHint:
        'Each stretch feeds by how much of the tool is in the material: lighter cuts faster at the same chip, up to the factor shown and the machine’s limit; heavier finishing corners slower. A full-width slot keeps its feed. Once generated: the factors the toolpath uses, slowed inside corners included, and the share of its cut length fed faster.',
      /** SM-13: the time air-cut trimming saved on the operation. */
      airTrimmed: 'Air trimmed',
      airTrimmedAbout: 'air trimmed',
      airTrimmedHint:
        'Stretches of the clearing that earlier operations already emptied are crossed as fast links at the same depth instead of being cut; the time shown is what that saves. Lock the feed rate to cut them as generated.',
      /** OP6 (DF1155): Optimize under the time. */
      optimize: {
        action: 'Optimize',
        about: 'Optimize',
        cancel: 'Cancel',
        apply: 'Apply',
        discard: 'Discard',
        progress: 'Search for quicker values',
        starting: 'Timing the values in use',
        failed: 'Optimize failed',
        gain: (before: string, after: string) => `${before} → ${after}`,
        none: (trials: number) =>
          trials === 0 ? 'No quicker one tried' : `Quickest of ${trials + 1}`,
        edited: 'Plan changed',
        hint: 'Generates this pocket with other strategies, entries and stepovers, times and checks each, and offers the quickest. Nothing changes before Apply; Cancel keeps the best so far.',
        modelHint:
          'Both times are the planner’s estimate, roughing and slope finish included, not measured on the machine.',
        editedHint: 'The plan was changed during the search, so its result no longer fits it.',
        changesHint: (list: string) => `Apply sets ${list}.`,
        triedHint: (trials: number, refused: number) =>
          `${trials === 1 ? '1 toolpath' : `${trials} toolpaths`} tried${
            refused === 0 ? '' : `, ${refused} quicker left out by a check`
          }.`,
        clearing: (v: string) => `the ${v} strategy`,
        entry: (v: string) => `the ${v} entry`,
        stepover: (v: string) => `stepover ${v}`,
        stepdown: (v: string) => `stepdown ${v}`,
        /** Why it is off, as a label with its explanation. */
        off: {
          cut: { label: 'Already cut', hint: 'The operation is marked as already cut.' },
          pass: {
            label: 'No clearing pass',
            hint: 'Optimize searches the values of the clearing pass; this pocket has none of its own.',
          },
          shared: {
            label: 'Shared pass',
            hint: 'The clearing pass cuts other operations too, and its values would change them. Separate it first.',
          },
          entered: {
            label: 'Values entered',
            hint: 'Optimize never changes a value you entered or a proven preset’s, and nothing else is left to try. Set strategy, entry or stepover back to automatic.',
          },
          busy: { label: 'Another pocket is running', hint: 'One search runs at a time.' },
          readOnly: {
            label: 'Read-only plan',
            hint: 'The values of a read-only plan cannot be changed.',
          },
        } satisfies Record<string, { label: string; hint: string }>,
      },
      /** AC6: an adaptive pass's optimal load line and its (i)'s views. */
      optimalLoad: 'Optimal load',
      optimalLoadValue: (ae: string, phi: number, k: number) =>
        `${ae} · φ ${phi}° · × ${Number(k.toFixed(2))}`,
      optimalLoadAbout: 'optimal load',
      optimalLoadView: 'Optimal load',
      chipThinningView: 'Chip thinning',
      optimalLoadHint:
        'The stepover an adaptive pass holds everywhere: the tool’s edge stays in the material over φ of its turn. The light cut thins the chip, so the feed is raised by the factor shown until the thickest chip is the slot’s.',
      chartHint:
        'Stepdown, stepover and time of this pass at each level, relative to Normal; the time is estimated from the removal rate.',
    },
    chipLoad: (mm: string) => `Chip load ${mm} per tooth`,
    /** HL5: the chip load line's (i) name ("About chip load"). */
    chipLoadLabel: 'chip load',
    /** DF139: a recommended preset adapted down to the plan machine (feeds-speeds.md). */
    adapted: {
      /** HL5: the (i) after the line. */
      about: 'adapting',
      info: 'Recommended values lowered to the plan machine: its spindle range, max feed rates and spindle power.',
      title: (machine: string | undefined) =>
        machine === undefined ? 'Adapted for the machine:' : `Adapted for ${machine}:`,
      field: {
        spindleSpeed: 'speed',
        feedRate: 'feed',
        plungeRate: 'plunge',
        stepdown: 'stepdown',
        stepover: 'stepover',
      } satisfies Record<FeedField, string>,
      reason: {
        spindleRange: 'spindle range',
        maxFeedRate: 'X/Y max feed',
        maxFeedRateZ: 'Z max feed',
        power: 'spindle power',
        chipLoad: 'chip load',
        stickout: 'long stickout',
      } satisfies Record<AdaptReason, string>,
      /** The tooltip: the limit that set the value, and what followed it. */
      reasonTip: {
        spindleRange: (range: string | undefined, follows: boolean) =>
          `${range === undefined ? 'Outside the spindle range.' : `Spindle range ${range}.`}${follows ? ' The feed follows the speed, so the chip load stays.' : ''}`,
        maxFeedRate: (max: string | undefined, follows: boolean, torque = false) =>
          `${max === undefined ? 'Above the X/Y max feed.' : `X/Y max feed ${max}.`}${torque ? ' The speed stays up for the spindle’s torque, so the chips get thinner.' : follows ? ' The speed follows the feed, so the chip load stays.' : ''}`,
        maxFeedRateZ: (max: string | undefined) =>
          max === undefined ? 'Above the Z max feed.' : `Z max feed ${max}.`,
        power: (power: string | undefined) =>
          `The preset needs more power than the ${power === undefined ? 'spindle' : `${power} spindle`} gives at this speed: the stepdown is reduced first, then the feed, down to the minimum chip load.`,
        /** DF882: a built-in's feed fitted into the data's chip-load range. */
        chipLoad: (raised: boolean) =>
          raised
            ? 'The built-in’s chip was thinner than the data minimum for this tool and material: the feed is raised so the tool cuts instead of rubbing.'
            : 'The built-in’s chip was thicker than the data maximum for this tool and material: the feed is lowered.',
        /** DF882: a built-in's stepdown at the long-stickout limit (DF877). */
        stickout: (max: string) =>
          `The tool sticks out far for its Ø: the stepdown is at most ${max}, so it does not deflect. Chuck it shorter for deeper steps.`,
      },
    },
    feeds: {
      spindleSpeed: 'Spindle speed',
      feedRate: 'Feed rate',
      plungeRate: 'Plunge rate',
      stepdown: 'Stepdown',
      stepover: 'Stepover',
    } satisfies Record<FeedField, string>,
    source: (source: FeedSource, preset: string | null) =>
      ({
        override: 'Entered by you.',
        preset: preset === null ? 'From the tool’s cutting preset.' : `From preset “${preset}”.`,
        calculator: 'Recommended by the calculator.',
        strategy: 'Strategy default.',
      })[source],
    /** The provenance tag on the field's title row; `source` is its tooltip (DF105). */
    sourceTag: {
      override: 'Entered',
      preset: 'Preset',
      calculator: 'Recommended',
      strategy: 'Default',
    } satisfies Record<FeedSource, string>,
    /** RL10: a feed's short notes (with their fix); `lockedHint`, `unresolvedHint` their (i). */
    entered: (recommended: string) => `Entered · recommended ${recommended}`,
    useRecommended: (value: string) => `Use ${value}`,
    /** DF897: the visible label of `useRecommended` beside `entered`, which names the value. */
    use: 'Use',
    locked: 'Locked',
    lockedHint: 'Locked: the other values follow it.',
    reset: 'Reset',
    useRecommendedStickout: 'Use recommended',
    unlock: 'Unlock',
    /** The operation's findings at the top of its inspector (DF67). */
    checks: 'Checks',
    unresolved: 'No value',
    unresolvedHint: 'No value: enter one, or add a cutting preset to the tool.',
    /**
     * DF229 HL5: the help tips of the operation's tool, tool setup and feeds fields (a state or
     * reason keeps its own text through `planTip`).
     */
    tips: {
      feedsGroup: {
        what: 'Speed, feed and depths of the pass: from its tool’s preset or the calculator, adapted to the machine.',
        more: PLAN_ARTICLES.feedSource,
      },
      spindleSpeed: {
        what: 'Rpm of the tool, the S word; with the feed and flutes it sets the [[chip-load|chip load]].',
        typical: '18,000 rpm (wood, plastics) · 8,000–16,000 rpm (aluminium, 6 mm)',
        more: planMore('feeds', 'spindle-speed'),
      },
      feedRate: {
        what: 'Cutting [[feed-rate|feed]] along the toolpath, the F word: chip load × flutes × rpm.',
        typical: '800–2000 mm/min (wood, 6 mm) · 300–800 mm/min (aluminium)',
        more: planMore('feeds', 'feed-rate'),
      },
      plungeRate: {
        what: 'Feed straight down into the stock ([[plunge-rate|plunge]]); slower than the feed, as chips clear poorly.',
        typical: '30–50 % of the feed rate',
        more: planMore('feeds', 'plunge-rate'),
      },
      stepdown: {
        what: 'Depth of each pass ([[stepdown|DOC]]); a deeper cut takes several passes.',
        typical: '0.5–1 × D (wood) · 0.1–0.25 × D (aluminium): 1–3 mm on 6 mm',
        more: planMore('feeds', 'stepdown-and-stepover'),
      },
      stepover: {
        what: 'Width of each clearing pass ([[stepover|WOC]]); a narrower one thins the chip, so the feed may rise. Enter 40% for 40 % of the tool diameter.',
        typical: '40–50 % of D (roughing) · 10–20 % (finishing)',
        more: planMore('feeds', 'stepdown-and-stepover'),
      },
      level: {
        what: 'How hard this pass uses the machine’s rigidity: shallower and narrower, or deeper and wider; never a thinner chip.',
        typical: 'Normal · Conservative for a first cut or an unattended run',
        unset: 'The machine’s feeds level, else Normal',
        more: PLAN_ARTICLES.feedsLevel,
      },
      cutLoad: {
        what: 'How hard this pass cuts; the levels are its stops (60, 80, 100, 120 %). Below 60 % the chip shrinks too, never into rubbing.',
        typical: '50 % for a first adaptive cut in metal · then step up',
        unset: 'The level’s stop',
        more: PLAN_ARTICLES.feedsLevel,
      },
      load: {
        what: 'Spindle power this pass needs at these values, of what the spindle gives at this speed.',
        typical: 'Up to 80 % (metals) · 100 % (wood, plastics)',
        more: PLAN_ARTICLES.feedsLevel,
      },
      chipLoad: {
        what: 'Feed per tooth at these values: feed ÷ (rpm × flutes); too low rubs, too high breaks the tool.',
        typical: '0.08–0.18 mm (wood, 3–6 mm) · up to 0.025 mm (aluminium)',
        more: PLAN_ARTICLES.chipLoad,
      },
      tool: {
        what: 'The library tool that cuts this operation; its cutting presets give the feeds and speeds.',
        unset: 'Suggested: the largest fitting tool',
        more: PLAN_ARTICLES.toolChoice,
      },
      preset: {
        what: 'Which of the tool’s [[cutting-presets|cutting presets]] gives the feeds; Auto asks the calculator.',
        unset: 'Default: the preset for the stock’s material class',
        more: PLAN_ARTICLES.preset,
      },
      stickout: {
        what: 'How far the tool sticks out of the collet, everywhere the plan uses it.',
        unset: 'The recommended one',
        more: PLAN_ARTICLES.toolSetup,
      },
      zFrom: {
        what: 'The flat surface this tool run touches off Z on. It counts when the program is made: the toolpaths stay as they are, so there is nothing to apply.',
        unset:
          'The top face, else the last facing floor; on an uneven stock the facing floor first',
        more: PLAN_ARTICLES.zReference,
      },
      zSpotX: {
        what: 'Where the [[touch-plate|touch plate]] goes on the Z surface: X from the up face’s front-left corner.',
        unset: 'The middle of the largest flat patch',
        more: PLAN_ARTICLES.zReference,
      },
      zSpotY: {
        what: 'Where the [[touch-plate|touch plate]] goes on the Z surface: Y from the up face’s front-left corner.',
        unset: 'The middle of the largest flat patch',
        more: PLAN_ARTICLES.zReference,
      },
    } satisfies Record<string, HelpTip>,
    strategy: {
      labels: {
        direction: 'Cut direction',
        pattern: 'Pattern',
        axis: 'Rows along',
        overshoot: 'Overshoot',
        workAreaClip: 'Clip to work area',
        entry: 'Entry',
        helixDiameter: 'Helix diameter',
        rampAngle: 'Ramp angle',
        finishAllowance: 'Finishing allowance',
        finishStepdown: 'Finish stepdown',
        cornerRadius: 'Ring corner radius',
        clearing: 'Strategy',
        cycle: 'Cycle',
        peckDepth: 'Peck depth',
        chipBreakBack: 'Chip-break retract',
        helixPitch: 'Helix pitch',
        breakthrough: 'Breakthrough',
        springPass: 'Spring pass',
        bothWays: 'Both ways',
        floorAllowance: 'Floor allowance',
        floorPattern: 'Pattern',
        peckDecrement: 'Peck decrement',
        minPeck: 'Minimum peck',
        stockRadial: 'Stock to leave, walls',
        stockAxial: 'Stock to leave, floor',
        finishDirection: 'Cut direction',
        lead: 'Lead-in/out',
        leadRadius: 'Lead radius',
        // FR1
        sizeAdjustment: 'Size adjustment',
        order: 'Order',
        helixAngle: 'Helix angle',
        // PW14: decorative finishes
        depthMax: 'Max depth',
        depthMin: 'Min depth, %',
        pitch: 'Pitch',
        scallop: 'Scallop',
        // DF886
        tipOffset: 'Tip offset',
        angle: 'Angle',
        angle2: 'Second angle',
        strokeLength: 'Stroke length',
        strokeMin: 'Shortest stroke, %',
        overlap: 'Overlap, %',
        variation: 'Variation, %',
        seed: 'Seed',
        boundaryOffset: 'Edge margin',
        // DF891: a slope finish's pass margin
        margin: 'Margin',
        marginSides: 'Margin sides',
        // PW15
        centreX: 'Centre X',
        centreY: 'Centre Y',
        morph: 'Morph',
        waves: 'Waves per turn',
        hub: 'Hub radius',
        spot: 'Spot Ø',
        spotMotion: 'Spot',
        dwell: 'Dwell, s',
        // DF1360
        press: 'Press',
        spacing: 'Spacing',
        testStrip: 'Test strip',
        ramp: 'Ramp length',
        // DF234 LZ4
        laserPreset: 'Laser preset',
        power: 'Power, %',
        speed: 'Speed',
        passes: 'Passes',
        zStepPerPass: 'Focus step',
        // DF234 LZ6
        lineInterval: 'Line interval',
        overscan: 'Overscan',
        outline: 'Outline',
        toolOut: 'Take tool out first',
      } satisfies Record<StrategyKey, string>,
      choices: {
        direction: { climb: 'Climb', conventional: 'Conventional' },
        pattern: { zigzag: 'Zigzag', oneWay: 'One way' },
        floorPattern: { zigzag: 'Zigzag', oneWay: 'One way' },
        axis: { x: 'X', y: 'Y' },
        entry: { helix: 'Helix', ramp: 'Ramp', plunge: 'Plunge', contour: 'Contour' },
        cycle: { simple: 'Simple', peck: 'Peck', chipBreak: 'Chip break', helix: 'Helical boring' },
        springPass: { off: 'Off', on: 'On' },
        bothWays: { off: 'Off', on: 'On' },
        outline: { off: 'Off', on: 'On' },
        testStrip: { off: 'Off', on: 'On' },
        spotMotion: { swirl: 'Swirl', touch: 'Touch' },
        toolOut: { off: 'Off', on: 'On' },
        workAreaClip: { off: 'Off', x: 'X', y: 'Y', xy: 'X Y' },
        clearing: { offset: 'Offset', adaptive: 'Adaptive' },
        finishDirection: { climb: 'Climb', conventional: 'Conventional' },
        lead: { arc: 'Arc', line: 'Line', none: 'None' },
        order: { depth: 'By depth', region: 'By region' },
        slopeDirection: { across: 'Across', along: 'Along' },
      } as Record<string, Record<string, string>>,
      /** DF280 slice 2: the slope finish's pass direction (its `angle`). */
      slopeDirection: 'Direction',
      /** DF891 PM3: the slope pass margin's sides, as the face sees them; each its tooltip. */
      marginSide: { uMin: 'Left', uMax: 'Right', vMin: 'Front', vMax: 'Back' } as Record<
        string,
        string
      >,
      marginSideTip: {
        uMin: 'Stop short of the left side',
        uMax: 'Stop short of the right side',
        vMin: 'Stop short of the front side',
        vMax: 'Stop short of the back side',
      } as Record<string, string>,
      /** FR1: the walls pass's cut size line and its Measured… helper (CutSize.tsx). */
      cutSize: {
        label: 'Cut size',
        tip: {
          what: 'The size the walls are cut at: the middle of the limits written in the design field, plus the size adjustment. A size without written limits is cut at its value.',
          more: PLAN_ARTICLES.cutSize,
        } satisfies HelpTip,
        keys: { length: 'L', width: 'W' } as Record<string, string>,
        limits: (low: string, high: string) => `limits ${low} – ${high}`,
        /** A named shape: every wall moves by half the adjustment. */
        named: (perWall: string) => `Each wall ${perWall}`,
        drawn: 'As drawn',
        measuredButton: 'Measured…',
        measured: 'Measured size',
        measuredSize: 'Measured',
        wantedSize: 'Wanted',
        result: (adjustment: string) => `Adjustment ${adjustment}`,
        apply: 'Apply',
      },
      /** DF23: a through profile's depth, linked to its breakthrough. */
      cutDepth: 'Cut depth',
      cutDepthHint: (material: string) =>
        `Or enter the depth: the breakthrough follows. The material is ${material}.`,
      cutDepthTooShallow: (material: string) =>
        `A through cut goes at least through the material, ${material}.`,
      notForTool: (label: string) => `${label} (doesn’t fit the tool)`,
      defaultTip: 'Default: worked out for this tool and stock; enter a value to set your own.',
      /** The provenance tag on a defaulted field's title row; `default` is its tooltip (DF105). */
      defaultTag: 'Default',
      entered: 'Entered',
      useDefault: 'Use default',
      /** H2 (Q208): the thin-wall hint's fix at Finish stepdown. */
      useStep: (step: string) => `Use ${step}`,
      /** DF256: a facing past the travel or work area: its overshoot's fix. */
      clipFix: (axis: string) => `Clip ${axis} to work area`,
      /** DF229 HL5: each pass parameter's help tip, by strategy key (and the cut depth). */
      tips: {
        direction: {
          what: 'Which way the edge meets the material: [[climb-milling|climb]] leaves cleaner walls; conventional suits a machine with backlash.',
          typical: 'Climb (default)',
          more: { article: 'pass-strategy', anchor: 'cut-direction' },
        },
        pattern: {
          what: 'How facing rows run: zigzag cuts both ways; one way cuts in one direction and returns above the stock.',
          typical: 'Zigzag (default, quickest)',
          more: { article: 'pass-strategy', anchor: 'pattern-and-rows' },
        },
        axis: {
          what: 'The machine axis facing rows follow, whatever the setup’s rotation; along the long side of the stock means fewer turns.',
          typical: 'The axis along the stock’s length (default)',
          more: { article: 'pass-strategy', anchor: 'pattern-and-rows' },
        },
        overshoot: {
          what: 'How far the tool’s edge runs past the stock edge on facing rows, so the edge is cut clean.',
          typical: '1 mm (default) · 2–5 mm on a rough sawn edge',
          more: { article: 'pass-strategy', anchor: 'overshoot' },
        },
        workAreaClip: {
          what: 'Keeps the facing inside the [[work-area|work area]] on X, Y or both, 0.5 mm in from the travel ends. Unplaced stock sits centred in it.',
          typical: 'Off · X on a plate wider than the travel',
          more: { article: 'pass-strategy', anchor: 'overshoot' },
        },
        entry: {
          what: 'How the tool gets down into the material: a helix or [[ramp-entry|ramp]] spreads the cut; a plunge goes straight in.',
          typical: 'Helix (pockets) · Ramp (profiles, lines)',
          more: { article: 'pass-strategy', anchor: 'entry' },
        },
        helixDiameter: {
          what: 'Diameter of the helix the tool spirals down on to enter a pocket.',
          typical: '0.8 × D (default): 4.8 mm on 6 mm',
          more: { article: 'pass-strategy', anchor: 'entry' },
        },
        rampAngle: {
          what: 'Slope of a ramp or helix entry; shallower is gentler on the tool, steeper is quicker.',
          typical: '3° (default) · 10° (lines) · 0.5–30°',
          more: { article: 'pass-strategy', anchor: 'entry' },
        },
        finishAllowance: {
          what: 'Material the clearing leaves on the walls ([[finishing-allowance|allowance]]) for one clean finishing cut.',
          typical: '0.2 mm (default) · 0.5 mm (wood) · 0 mm: no wall pass',
          more: { article: 'pass-strategy', anchor: 'finishing-allowance' },
        },
        finishStepdown: {
          what: 'Depth of each finishing pass on the walls; one pass over the full depth when it fits the flutes.',
          typical:
            'The full depth (default) · up to the flute length; ≤ 2 × D in wood (12 mm on 6 mm)',
          more: { article: 'pass-strategy', anchor: 'finish-stepdown' },
        },
        cornerRadius: {
          what: 'Rounds the corners of the clearing rings so the tool keeps a steady load; 0 is sharp.',
          typical: 'D/4 (default): 1.5 mm on 6 mm',
          more: { article: 'pass-strategy', anchor: 'ring-corner-radius' },
        },
        cycle: {
          what: 'How a hole is drilled: simple in one go, [[peck-drilling|peck]] or chip break for deep holes, helical boring with an end mill.',
          typical: 'Simple (shallow holes) · Peck (deep holes)',
          more: { article: 'pass-strategy', anchor: 'drilling-cycle' },
        },
        peckDepth: {
          what: 'Depth of the first peck; the drill then retracts to clear the chips.',
          typical: '1 × D (default): 3 mm on a 3 mm drill',
          more: { article: 'pass-strategy', anchor: 'drilling-cycle' },
        },
        chipBreakBack: {
          what: 'How far the drill backs off between pecks to break the chip, without leaving the hole.',
          typical: '0.5 mm (default)',
          more: { article: 'pass-strategy', anchor: 'drilling-cycle' },
        },
        helixPitch: {
          what: 'Depth per turn when an end mill bores the hole on a helix; the peck in a hole barely wider than the tool.',
          typical: 'The preset stepdown, else 0.25 × D (default): 1.5 mm on 6 mm',
          more: { article: 'pass-strategy', anchor: 'drilling-cycle' },
        },
        tipOffset: {
          what: 'How far a V-bit’s point runs below the bevel, in air already cut, so the cone’s side cuts; less where the air, a corner, tab or wall needs it.',
          typical: '0.5 mm (default) · 0.2–1 mm',
          more: { article: 'pass-strategy', anchor: 'tip-offset' },
        },
        breakthrough: {
          what: 'How far a through cut goes below the stock bottom so no skin is left; it cuts into the [[spoilboard]].',
          typical: '0.5 mm (default) · 0.2–1 mm',
          more: { article: 'pass-strategy', anchor: 'breakthrough-and-cut-depth' },
        },
        clearing: {
          ...planTip(
            'clearing',
            'Offset cuts rings along the walls from a full-width slot; adaptive keeps the tool’s engagement at the stepover after its helix entry.',
          ),
          typical: 'Offset (default) · Adaptive in metal, stepover 0.6 mm on 6 mm',
        },
        bothWays: {
          what: 'Adaptive passes cut back where they end, conventional at half the stepover, instead of linking back: faster in narrow channels and round islands.',
          typical: 'Off (default, climb only) · On after a clean test cut',
          more: { article: 'pass-strategy', anchor: 'both-ways' },
        },
        coverBothWays: {
          what: 'Rows cut there and back. Off cuts every row the same way and lifts between them: slower, one sheen per set.',
          typical: 'On (default)',
          more: { article: 'pass-strategy', anchor: 'finish-pattern' },
        },
        springPass: {
          what: 'Repeats the last wall pass once at the same depth, to take off what the tool sprang back.',
          typical: 'Off (default) · On for a tight fit',
          more: { article: 'pass-strategy', anchor: 'spring-pass' },
        },
        floorAllowance: {
          what: 'Floor stock the clearing leaves for the floor pass to take off at the finishing feed.',
          typical: '0.2 mm (default) · a crosshatch 0.05 mm, at most 0.3 mm',
          more: { article: 'pass-strategy', anchor: 'floor-allowance' },
        },
        peckDecrement: {
          what: 'Each peck is this much shorter than the last, as chips clear worse deeper down.',
          typical: '0 mm (default): every peck equal',
          more: { article: 'pass-strategy', anchor: 'drilling-cycle' },
        },
        minPeck: {
          what: 'The shortest peck once pecks get shorter by the decrement.',
          typical: '0.25 × D (default): 0.75 mm on a 3 mm drill',
          more: { article: 'pass-strategy', anchor: 'drilling-cycle' },
        },
        stockRadial: {
          what: 'Left on the walls by the roughing tool for the operation’s own tool to finish.',
          unset: 'The operation’s finishing allowance',
          more: PLAN_ARTICLES.stockToLeave,
        },
        stockAxial: {
          what: 'Left on the floor by the roughing tool for the operation’s own tool; on a chamfer, on the bevel for the V-bit.',
          unset: '0 mm; a through profile keeps a 0.5 mm skin; a chamfer 0.2 mm',
          more: PLAN_ARTICLES.stockToLeave,
        },
        floorPattern: {
          what: 'How the floor level’s rows run, apart from the levels above: one way cuts every row the same way, for an even face in metal.',
          unset: 'The clearing’s pattern',
          more: { article: 'pass-strategy', anchor: 'pattern-and-rows' },
        },
        finishDirection: {
          what: 'Which way the walls pass runs, apart from the clearing: conventional can leave a cleaner wall in wood that tears.',
          unset: 'The clearing’s cut direction',
          more: { article: 'pass-strategy', anchor: 'walls-direction-and-leads' },
        },
        lead: {
          what: 'How the walls pass meets and leaves the wall: a tangent arc, a straight line from the cleared side, or none (down on the wall).',
          typical: 'Arc (default; a line, then none, where an arc does not fit)',
          more: { article: 'pass-strategy', anchor: 'walls-direction-and-leads' },
        },
        leadRadius: {
          what: 'Radius of the lead arcs; smaller where the cleared room is tight.',
          typical: '0.5 × D (default): 3 mm on a 6 mm tool',
          more: { article: 'pass-strategy', anchor: 'walls-direction-and-leads' },
        },
        // FR1 (docs/modes/fits.md)
        sizeAdjustment: {
          what: 'Wanted minus measured: moves each wall by half of it; the design keeps its size.',
          why: 'Measure before unclamping. Cut the first part 0.1 mm small.',
          typical: '0 (default) · at most ± 0.5 mm',
          more: PLAN_ARTICLES.sizeAdjustment,
        },
        order: {
          what: 'With separate regions: each level across all of them, or each region down to its floor before the next.',
          typical: 'By depth (default) · By region for many small pockets',
          more: { article: 'pass-strategy', anchor: 'order' },
        },
        helixAngle: {
          what: 'Slope of the entry helix, apart from the ramp angle: shallower is gentler in a small bore.',
          unset: 'The ramp angle',
          more: { article: 'pass-strategy', anchor: 'entry' },
        },
        depthMax: {
          what: 'Deepest the pattern cuts below the surface; never closer than 0.5 mm to the part’s bottom.',
          typical:
            'Texture 0.5 mm · crosshatch, radial 0.4 mm · raster, spiral 0.3 mm · perlée 0.1 mm, touch 0.02 mm · fluting 1 mm',
          more: PLAN_ARTICLES.decorDepth,
        },
        depthMin: {
          what: 'Shallowest cut as a share of the max depth: the depth wanders between the two.',
          typical: 'Texture 60 % · spiral with waves 50 % · others 100 % (even)',
          more: PLAN_ARTICLES.decorDepth,
        },
        pitch: {
          what: 'Distance between rows or strokes; a spiral’s turns, a radial’s rays at the rim, perlée’s spots.',
          unset:
            'From the scallop and the tool’s profile; texture 1.3 × the scoop’s half width; perlée half the spot; fluting 1.5 × the flute’s width',
          more: PLAN_ARTICLES.decorPitch,
        },
        scallop: {
          what: 'Ridge height left between two rows or a fillet’s ball end mill rings; sets the pitch when no pitch is entered.',
          unset: 'Half the max depth; crosshatch and radial 80 %; a fillet 0.02 mm',
          more: PLAN_ARTICLES.decorPitch,
        },
        angle: {
          what: 'Direction of the rows or strokes from the machine X axis, whatever the setup’s rotation; a spiral’s start, a radial’s first ray.',
          typical: 'Raster 0° · crosshatch 45°',
          more: PLAN_ARTICLES.decorAngle,
        },
        angle2: {
          what: 'Direction of the crosshatch’s second set of rows.',
          unset: 'The angle + 90°',
          more: PLAN_ARTICLES.decorAngle,
        },
        strokeLength: {
          what: 'Longest stroke of the texture.',
          unset: '2.5 × the deepest scoop’s width',
          more: PLAN_ARTICLES.decorTexture,
        },
        strokeMin: {
          what: 'Shortest stroke as a share of the stroke length.',
          typical: '70 %',
          more: PLAN_ARTICLES.decorTexture,
        },
        overlap: {
          what: 'How far each stroke of a row runs into the next one.',
          typical: '40 %',
          more: PLAN_ARTICLES.decorTexture,
        },
        variation: {
          what: 'How much each stroke’s length, depth, turn and place wander: 0 is a regular pattern.',
          typical: '30 %',
          more: PLAN_ARTICLES.decorTexture,
        },
        seed: {
          what: 'Number the random pattern grows from: the same seed cuts the same pattern again.',
          unset: 'From the pass',
          more: PLAN_ARTICLES.decorSeed,
        },
        boundaryOffset: {
          what: 'Extra distance the pattern keeps from the walls or the stock’s edges.',
          typical: '0 mm',
          more: PLAN_ARTICLES.decor,
        },
        // DF891: docs/modes/sloped-floor.md#pass-margin-df891
        margin: {
          what: 'How far short of the chosen sides the slope pass stops. The strip it leaves stands until a later operation cuts it.',
          typical:
            '0 mm (none); Add margin on “Cut under uncut material” sets the least that clears it',
          more: { article: 'pocket', anchor: 'slope-margin' },
        },
        marginSides: {
          what: 'The sides of the slope the margin applies to: Left, Right, Front, Back as the face sees them.',
          typical: 'None',
          more: { article: 'pocket', anchor: 'slope-margin' },
        },
        centreX: {
          what: 'Where the pattern’s centre lies, along machine X from the middle of the area.',
          typical: '0 mm (the middle)',
          more: PLAN_ARTICLES.decorCentre,
        },
        centreY: {
          what: 'Where the pattern’s centre lies, along machine Y from the middle of the area.',
          typical: '0 mm (the middle)',
          more: PLAN_ARTICLES.decorCentre,
        },
        morph: {
          what: 'How long the rings stay round on the way out. Higher: circles for longer.',
          unset: '2, round in the middle (0.5–4)',
          more: { article: 'pass-strategy', anchor: 'finish-pattern' },
        },
        waves: {
          what: 'Depth swells per turn of the spiral, between the min and max depth: a rosette.',
          unset: 'None: an even depth, or the seed’s jitter',
          more: PLAN_ARTICLES.decorSpiral,
        },
        hub: {
          what: 'Radius the longest rays start at: a plain disc left at the centre.',
          typical: '0 mm',
          more: PLAN_ARTICLES.decorRadial,
        },
        spot: {
          what: 'Diameter of each perlée spot. A flat end mill leaves rings; the simulation shows discs.',
          unset: 'A flat end mill 2 × its Ø; another tool 4 × its cut’s half width',
          more: PLAN_ARTICLES.decorPerlee,
        },
        spotMotion: {
          what: 'Swirl circles out over each spot. Touch goes straight down, waits and lifts: a flat end mill leaves a ring, not a disc.',
          typical: 'Swirl; a change resets depth and pitch',
          more: PLAN_ARTICLES.decorTouch,
        },
        dwell: {
          what: 'How long the tool turns at the bottom of each spot. Longer rubs and hardens the metal.',
          typical: '0.3 s (0–2)',
          more: PLAN_ARTICLES.decorTouch,
        },
        press: {
          what: 'How far the bristles are pushed onto the face: the programmed Z lies this deep, the face stays. 0.5 mm to 25 % of the bristles.',
          unset: '10 % of the bristle length, at least 1 mm',
          more: PLAN_ARTICLES.brushPress,
        },
        spacing: {
          what: 'Distance between the rows. The first and the last lie on the edges of the face.',
          unset: 'Half the brush Ø',
          more: PLAN_ARTICLES.brush,
        },
        testStrip: {
          what: 'Brushes only a few rows of 50 mm, each pressed harder: 1 mm up to the most. Choose the press by them.',
          typical: 'On for a first try on scrap',
          more: PLAN_ARTICLES.brushStrip,
        },
        ramp: {
          what: 'How long each flute tapers in and out at its ends.',
          unset: '3 × the flute’s width',
          more: PLAN_ARTICLES.decorFlute,
        },
        // DF234 LZ4: a laser mark's and a laser pass's
        laserPreset: {
          what: 'A preset of the machine’s laser: its power, speed, passes and focus step.',
          unset: 'the values below',
          more: PLAN_ARTICLES.laserMark,
        },
        power: {
          what: 'Share of the laser’s full power while the beam is on. A value here wins over the preset.',
          typical: '20–100 % · test on scrap first',
          more: PLAN_ARTICLES.laserMark,
        },
        speed: {
          what: 'Feed along the lines. Slower burns deeper and darker.',
          typical: '300–1500 mm/min · test on scrap first',
          more: PLAN_ARTICLES.laserMark,
        },
        passes: {
          what: 'How often the laser runs over the drawing.',
          typical: 'one run',
          more: PLAN_ARTICLES.laserMark,
        },
        zStepPerPass: {
          what: 'How far the focus goes down before each further pass.',
          typical: '0 mm for a mark',
          more: PLAN_ARTICLES.laserMark,
        },
        // DF234 LZ6: a laser pass's
        lineInterval: {
          what: 'Distance between the lines of the fill. As wide as the burnt line fills the area; wider leaves stripes.',
          unset: 'The preset’s, else the laser’s spot size',
          more: PLAN_ARTICLES.laserFill,
        },
        overscan: {
          what: 'How far the head runs on past both ends of every line with the beam off, so it burns at full speed only.',
          typical: '1 mm (default) · more at a high speed',
          more: PLAN_ARTICLES.laserFill,
        },
        outline: {
          what: 'Also burns the edge of the area, after its lines.',
          typical: 'Off (default)',
          more: PLAN_ARTICLES.laserFill,
        },
        toolOut: {
          what: 'The program stops before the laser so the tool can come out: for a tool that would reach the stock or a clamp beside the beam. Z0 stays as it was.',
          typical: 'Off (default)',
          more: PLAN_ARTICLES.laserPasses,
        },
        cutDepth: {
          what: 'From the stock face to the bottom of the through cut: the material plus the breakthrough.',
          typical: 'The material + 0.5 mm',
          more: { article: 'pass-strategy', anchor: 'breakthrough-and-cut-depth' },
        },
        // DF280 slice 2: the slope finish's pass direction (its `angle`)
        slopeDirection: {
          what: 'Across runs the passes level along the slope’s hinge, stepping down it; along runs them up and down the fall.',
          typical: 'Across (default): each pass at one height',
          more: { article: 'pocket', anchor: 'sloped-floor' },
        },
      } satisfies Record<StrategyKey | 'cutDepth' | 'slopeDirection' | 'coverBothWays', HelpTip>,
    },
    calc: {
      show: 'Show calculation',
      /** HL5: the (i) beside Show calculation. */
      about: 'the calculation',
      info: 'How the calculator works the values out: inputs, surface speed, chip thinning, removal rate and power.',
      hide: 'Hide calculation',
      title: 'Calculation',
      loading: 'Calculating…',
      failed: 'Calculation unavailable',
      inputs: 'Inputs',
      material: 'Material',
      toolMaterial: 'Tool material',
      notSet: 'not set',
      diameter: 'Diameter',
      flutes: 'Flutes',
      cornerRadius: 'Corner radius',
      engagement: 'Engagement',
      engagements: {
        slot: 'Slot (full width)',
        stepover: (ae: string) => `Stepover ${ae}`,
        helix: (ap: string) => `Helix, pitch ${ap}`,
        drill: (depth: string | null) => (depth === null ? 'Drilling' : `Drilling, ${depth} deep`),
      },
      rigidity: 'Machine rigidity',
      spindlePower: 'Spindle power',
      noPower: 'not set: power check skipped',
      fields: 'Values and derivation',
      fieldValue: (label: string, value: string) => `${label}: ${value}`,
      steps: (label: string) => `How ${label.toLowerCase()} is calculated`,
      used: 'At the values used',
      surfaceSpeed: 'Surface speed',
      effectiveDiameter: 'Effective diameter',
      chipLoad: 'Chip load after chip thinning',
      chipThinning: 'Chip thinning',
      removalRate: 'Material removal rate',
      cuttingPower: 'Cutting power',
      spindleLoad: 'Spindle load',
      finish: 'Finishing pass',
      finishAllowance: 'Radial engagement (allowance)',
      finishFeed: 'Finishing feed',
      finishClamped: '(machine feed limit)',
      finishChipLoad: 'Finishing chip load',
      finishChipThinning: 'Finishing chip thinning',
      noData: (reason: string) => `No calculator data: ${reason}`,
    },
  },

  /**
   * v0.7 PW5: the operation workbench (proposal-plan-workbench.md § Layout): the Plan dock's tabs,
   * the canvas control, the Drawing placeholder and the Passes tab. Labels only; sentences are in
   * `…Hint` and `…Tip` keys (an (i) or a tooltip).
   */
  workbench: {
    tabs: { passes: 'Passes', feeds: 'Feeds', presets: 'Presets' },
    /** The canvas control (a segmented control at the canvas's top left). */
    canvas: 'Canvas view',
    views: { drawing: 'Drawing', simulation: 'Simulation', '3d': '3D', split: 'Split' },
    // the operation drawing's strings (PW9) are messages/drawing.ts
    /** DF1125: the (i) of the 3D view's part (`viewportMessages.partView`), beside the canvas control. */
    partHint: {
      what: 'In process draws the part as it is once the selected operation or setup is cut, everything before it included; Finished always the finished part.',
      why: 'It is the part as designed, without other tiles and regions the tool does not fit; the Simulation shows exactly what the toolpaths leave.',
      more: { article: 'plan-mode', anchor: 'the-part-in-the-3d-view' },
    } satisfies HelpTip,
    /** The Passes tab: the pass list and the shown pass's params. */
    passList: 'Passes of the operation',
    passTypes: {
      rough: 'Roughing',
      clear: 'Clearing',
      walls: 'Walls',
      floor: 'Floor',
      profile: 'Profile',
      drill: 'Drilling',
      chamfer: 'Chamfer',
      engrave: 'Engraving',
      mark: 'Witness mark',
      texture: 'Texture',
      raster: 'Decorative raster',
      crosshatch: 'Crosshatch',
      spiral: 'Spiral',
      radial: 'Radial',
      perlee: 'Perlée',
      flute: 'Fluting',
      brush: 'Brushing',
      slope: 'Slope finish',
      skin: 'Skin pass',
      laserMark: 'Laser mark',
      laserLine: 'Laser line',
      laserFill: 'Laser fill',
    },
    laserNoPreset: 'No preset',
    /** LZ6: a fill's own (i) texts where the shared keys mean something else. */
    laserTips: {
      angle: {
        what: 'Direction of the fill’s lines, from X.',
        unset: 'The preset’s, else 0°',
        more: PLAN_ARTICLES.laserFill,
      },
      bothWays: {
        what: 'Burns every second line backwards. Off burns all lines the same way: slower, and even when the lines’ ends do not meet.',
        typical: 'On (default)',
        more: PLAN_ARTICLES.laserFill,
      },
    } satisfies Record<string, HelpTip>,
    /** EB7: a fillet group's `chamfer` pass (proposal-edge-finishes.md § Plan passes). */
    filletPass: 'Fillet',
    /** DF1198: a cut Line's `engrave` pass (engraved-patterns.md § Line for cutting, LC5). */
    slotPass: 'Slot',
    slotPassTip: 'Cuts a slot along the line, as wide as the tool, level by level.',
    filletPassTip:
      'Rounds the edge: one ring of the corner rounding end mill, or ball end mill rings by the scallop.',
    /**
     * PW16: what each pass type cuts: its (i)'s hover text on the pass's field group; the (i)
     * opens the pass motion, its levels and its article.
     */
    passTips: {
      rough:
        'Clears most of the material with a larger tool, leaving stock for the operation’s own tool.',
      clear: 'Clears the area level by level, ring by ring or row by row.',
      walls: 'Finishes the walls in one ring at full depth, removing the finishing allowance.',
      floor: 'Finishes the floor in a last pass, removing the floor allowance.',
      profile: 'Cuts along the outline, level by level, on the side the operation keeps.',
      drill: 'Drills each hole: a feed to the bottom, or pecks that clear the chips.',
      chamfer: 'Bevels the edge with the V tool’s side at the chamfer’s depth.',
      engrave: 'Cuts a groove along the line at its depth.',
      mark: 'Cuts a small V mark the setups align to.',
      texture: 'Cuts short strokes of varying depth into the surface.',
      raster: 'Cuts parallel rows into the surface with a ball or tapered tool.',
      crosshatch: 'Cuts rows at two angles into the surface.',
      spiral: 'Cuts one spiral from the centre outwards into the surface.',
      radial: 'Cuts rays out from the centre into the surface.',
      perlee: 'Spots overlapping circles in rows: engine turning.',
      flute: 'Cuts parallel grooves with ramped ends.',
      brush: 'Drags a wire brush over the face in straight rows, the spindle off.',
      slope: 'Finishes a sloped floor in rows across or along the slope.',
      skin: 'Cuts the thin skin that holds the parts, last in the setup. The parts come loose: hold them with tape, vacuum or a push block. Switched off, the skin stays and you free the parts by hand.',
      laserMark:
        'Draws the mark with the machine’s laser, after everything the spindle cuts in the setup.',
      laserLine:
        'Draws the line or outline with the machine’s laser instead of cutting it, after everything the spindle cuts in the setup.',
      laserFill:
        'Fills the floor with laser lines, after everything the spindle cuts in the setup. With Clearing off, it fills the area on the uncut surface instead.',
    } satisfies Record<PassType, string>,
    /** PW16: the pass (i)'s accessible name. */
    aboutPass: (pass: string) => `About the ${pass} pass`,
    /** A facing operation's clearing pass. */
    facing: 'Facing',
    /** UXP5: a pass's row menu. */
    removePass: 'Remove pass',
    removeSharedPass: 'From this operation only',
    /** The enable box's accessible name. */
    passOn: (pass: string) => `${pass} on`,
    /** PW6: a finishing pass's own feeds group in the Feeds tab ("Walls feeds"). */
    passFeeds: (pass: string) => `${pass} feeds`,
    off: 'Off',
    offHint: 'The pass is switched off: it cuts nothing. Tick it to edit its parameters.',
    /** DF1187: a pass marked as cut. */
    cutHint:
      'Marked as cut in this plan: the pass is out of the program and its material counts as gone from the clamped piece. Mark it as not cut (right-click the pass) to edit it or cut it again.',
    /** A shared pass's chip and its tooltip (`⧉ n`). */
    shared: (n: number) => `⧉ ${n}`,
    sharedTip: (n: number) => `Shared by ${n} operations`,
    /** DF246: a recut pocket's Clearing row chip and its tooltip (depth below the stock face). */
    rework: 'Rework',
    reworkTip: (depth: string) => `Rework from ${depth}`,
    reworkHint:
      'A run already cut this pocket and it was edited since: the levels above the old floor are air and are skipped. The tool goes down fast and clears only the last 0.5 mm above the old floor again, in case Z zero differs, and anything deeper.',
    /** PW8: the shared pass's bar. */
    sharedBy: 'Shared',
    sharedHint:
      'One pass cuts these operations one after the other with one tool. A value set here sets it for all of them, except the ones each may keep as its own (direction, entry and the like).',
    moreTargets: (n: number) => `+${n}`,
    // PW8: a roughing pass's own tool and stock to leave (RoughPass.tsx)
    roughTool: 'Roughing tool',
    roughAuto: 'Auto (largest that fits)',
    skinTool: 'Skin pass tool',
    skinToolProfile: 'Profile’s tool',
    // FP1: a facing's floor finish (FloorPass.tsx)
    finishPattern: 'Finish pattern',
    finishPatterns: {
      lines: 'Lines',
      offset: 'Offset',
      crosshatch: 'Crosshatch',
      rings: 'Rings',
      outlineRings: 'Outline rings',
    },
    floorTool: 'Floor tool',
    floorToolOperation: 'Operation’s tool',
    roughDefault: 'Default',
    // PW14: a decorative pass's own tool (DecorPass.tsx)
    decorTool: 'Tool',
    decorAuto: 'Auto (ball, about Ø 6)',
    // DF1360: a brush pass's (DecorPass.tsx, DecorFeeds.tsx)
    brushAuto: 'Auto',
    brushForce: 'Force',
    brushForceValue: (from: number, to: number) => `≈ ${from}–${to} N`,
    /** A test strip's presses (mm), in the order they are brushed. */
    brushPresses: (mm: readonly number[], units: UnitSystem) =>
      units === 'inch'
        ? `${mm.map((v) => +(v / 25.4).toFixed(3)).join(' · ')} in`
        : `${mm.map((v) => +v.toFixed(2)).join(' · ')} mm`,
    brushSpindle: 'Spindle',
    brushSpindles: { off: 'Off', on: 'On' },
    stockRadial: 'Stock to leave, walls',
    stockAxial: 'Stock to leave, floor',
    /** DF601: a chamfer's roughing leaves its stock on the bevel. */
    stockBevel: 'Stock to leave, bevel',
    separate: 'Separate',
    ownValues: (n: number) => `${n} own ↺`,
    shareWith: 'Share with',
    addPass: 'Add pass',
    /** DF304: the Add pass menu's groups. */
    passGroups: {
      machining: 'Machining',
      finishing: 'Finishing',
      decorative: 'Decorative',
      drilling: 'Drilling',
      laser: 'Laser',
    },
    noParams: 'No parameters',
    noParamsHint: 'A witness mark plunges or cuts its line at its depth: nothing to set here.',
    laserPresetsHint:
      'A laser pass runs with a preset of the machine’s laser: choose it in the Passes tab.',
    noPass: 'No pass',
    noPassHint: 'No pass targets this operation: add one, or check the plan.',
    /** DF257: the shown pass's toolpath numbers (PassStats.tsx). */
    stats: {
      title: 'Toolpath',
      /** DF893 PR3 (user TG #1055): the closed accordion holding the pass's and the operation's numbers. */
      group: 'Stats',
      about: 'toolpath numbers',
      hint: 'From the generated toolpath: the shown pass, and the whole operation beside it. Serial wait: time the machine would wait for lines over a 115200-baud USB link, on top of the time. X, Y, Z: the tool tip’s lowest and highest position in work coordinates. Plunges · ramps: entries straight down and fed down while moving.',
      pass: 'Pass',
      operation: 'Operation',
      time: 'Time',
      /** DF1043: waits for lines over the serial link, on top of the time. */
      serialWait: 'Serial wait',
      cut: 'Cut length',
      rapid: 'Rapid length',
      levels: 'Levels',
      entries: 'Plunges · ramps',
      retracts: 'Retracts',
      holes: 'Holes',
      notGenerated: 'Not generated',
      /** DF1402: a generated toolpath without a cut of the shown pass. */
      empty: 'Nothing to cut',
      emptyHint:
        'The shown pass has no moves in this toolpath: the cuts before it left nothing for it, or its tool does not fit. What stays uncut is under Checks.',
      outdated: 'Outdated',
    },
    /** DF307: the tab's group holds the tool preset and the pass presets. */
    presets: 'Presets',
    noTool: 'No tool',
    noToolHint: 'Choose a tool in the inspector first: its presets show here.',
    /** v0.7 PW12: the Presets tab (PresetsTab.tsx) and Save as preset (SavePresetDialog.tsx). */
    presetsTab: {
      /** The shown pass's line: "Clearing presets". */
      title: (pass: string) => `${pass} presets`,
      about: 'pass presets',
      aboutHint:
        'Presets that fit this pass, best first: the same pass family and tool type; the chips say what else matched.',
      applied: 'Applied',
      appliedLabel: (name: string) => `Applied preset ${name}`,
      provenance: {
        builtin: 'Built-in',
        recommended: 'Recommended',
        user: 'Mine',
        proven: 'Proven',
      } satisfies Record<Provenance, string>,
      /** A tool's own preset's chip (in place of its provenance). */
      toolPreset: 'Tool',
      match: {
        tool: { same: 'This tool', similar: 'Similar Ø', other: 'Other Ø', any: '' },
        material: { same: 'Material', class: 'Class', neighbour: 'Near class', other: '', any: '' },
        machine: { same: 'This machine', rigidity: 'Same rigidity' },
      },
      apply: 'Apply',
      applyLabel: (name: string) => `Apply ${name}`,
      changed: 'Preset changed',
      missing: 'Preset removed',
      changedHint:
        'The preset was saved again in the Library: the pass still cuts with the values it was applied with.',
      missingHint:
        'The preset is no longer in the Library: the pass keeps its copy until you remove it.',
      update: 'Update',
      remove: 'Remove preset',
      more: (n: number) => `More (${n})`,
      fewer: 'Fewer',
      none: 'No presets',
      noneHint: 'No preset fits this pass’s type and tool type yet: save one from its values.',
      unreadable: (n: number) => `${n} unreadable`,
      unreadableHint: (n: number) =>
        `${n === 1 ? 'A preset file' : `${n} preset files`} in the Library did not load and ${n === 1 ? 'is' : 'are'} left out.`,
      save: 'Save as preset…',
      noValues: 'No values',
      noValuesHint: 'The pass has no speed and feed yet: choose a tool or enter them first.',
    },
    savePreset: {
      title: 'Save as preset',
      /** Read with the title by screen readers only (no sentence on screen); the Name (i) says it. */
      description: 'The pass’s values in use, as ratios of the tool Ø',
      name: 'Name',
      defaultName: (pass: string, material: string) => `${pass} · ${material}`,
      exactTool: 'This tool only',
      material: 'This material only',
      machine: 'This machine only',
      replaces: 'Replaces your preset of this name',
      save: 'Save',
      replace: 'Replace',
      cancel: 'Cancel',
    },
    /** DF229 HL5: the roughing pass's own fields (its clearing fields use `strategy.tips`). */
    tips: {
      roughTool: {
        what: 'A larger end mill that clears the bulk first; the operation’s own tool cuts only what it left. On a chamfer: a flat end mill, terraces before the V-bit.',
        unset: 'Auto: the largest library end mill that fits; a chamfer’s: its edge’s end mill',
        more: PLAN_ARTICLES.roughingTool,
      },
      skinTool: {
        what: 'The tool that cuts the [[onion-skin|skins]]. A down-cut bit leaves a clean bottom edge; another tool adds one tool change.',
        unset: 'The profile’s tool, with its feeds',
        more: { article: 'onion-skin', anchor: 'skin-pass' },
      },
      finishPattern: {
        what: 'The marks the face or floor is finished with. Along a wall one contour stays visible.',
        why: 'The look depends on tram, tool and material: cut a test piece.',
        typical: 'Lines, in a pocket Offset (default)',
        more: { article: 'pass-strategy', anchor: 'finish-pattern' },
      },
      floorTool: {
        what: 'Another end mill for the last level alone: one more tool change. The facing then leaves it the floor allowance.',
        unset: 'The operation’s tool',
        more: { article: 'pass-strategy', anchor: 'finish-pattern' },
      },
      decorTool: {
        what: 'The pass’s own tool: a ball; also a bull nose (raster) or a V-bit (crosshatch, spiral, radial, fluting). Perlée takes a flat end mill; elsewhere it is refused.',
        unset: 'Auto: the library ball nearest Ø 6 (perlée: a flat end mill)',
        more: PLAN_ARTICLES.decorTool,
      },
      brushTool: {
        what: 'A brush of the library: its diameter and its free bristle length.',
        unset: 'Auto: the plan’s brush, else the library’s nearest to Ø 6',
        more: PLAN_ARTICLES.brush,
      },
      brushPresses: {
        what: 'The press of each row of the test strip, in the order they are brushed.',
        why: 'The bristle length sets them.',
        more: PLAN_ARTICLES.brushStrip,
      },
      brushForce: {
        what: 'Estimated push of the whole brush on the part; wide, as its tips may slide or catch.',
        why: 'Over 250 N a light machine may give way. Thinner wire pushes less.',
        more: PLAN_ARTICLES.brushPress,
      },
      brushSpindle: {
        what: 'Off: the brush is dragged and leaves a straight grain. On: it turns, up to its max speed, and leaves arcs.',
        typical: 'Off',
        more: PLAN_ARTICLES.brushSpindle,
      },
      passFeeds: {
        what: 'This finishing pass’s own speed and feed for its light cut; it follows its cutting pass’s preset.',
        more: PLAN_ARTICLES.finishFeeds,
      },
    } satisfies Record<string, HelpTip>,
    /** DF229 HL5 (HLQ3 (a)): control tooltips' second line, no full stop, ≤ 60 characters. */
    controlTips: {
      lastCut: 'Keeps its cutting pass · switch the operation off instead',
      rework: 'Above it the earlier run’s cut: air, skipped',
      separate: 'Its own pass again, with its own values',
      ownValues: 'Back to the shared values',
      shareWith: 'Join a pass of the same type and tool',
      addPass: 'A default pass it no longer has, or a floor pass',
      shareWhereSafe: 'Same type and tool joined where the order allows',
      // PW12
      applyPreset: 'Scaled to this tool and machine; entered values stay',
      updatePreset: 'The preset’s values as saved now',
      removePreset: 'Back to the calculator or the tool’s preset',
      savePreset: 'This pass’s values in use, for any operation',
      morePresets: 'The other presets that fit, by rank',
    },
    /** PW12 Save as preset: the Name field's and each key choice's tip. */
    saveTips: {
      name: {
        what: 'Saves the pass’s values in use as ratios of the tool Ø, so they scale to any tool it fits.',
        more: PLAN_ARTICLES.presetSave,
      },
      exactTool: {
        what: 'Ranks first for this library tool; otherwise for any tool of this type, Ø and flute count.',
        more: PLAN_ARTICLES.presetSave,
      },
      material: {
        what: 'Ranks first for this stock material; otherwise for its material class.',
        more: PLAN_ARTICLES.presetSave,
      },
      machine: {
        what: 'Ranks first on this machine; otherwise on machines as rigid.',
        more: PLAN_ARTICLES.presetSave,
      },
    } satisfies Record<string, HelpTip>,
  },

  warnings: {
    title: 'Plan checks',
    none: 'No errors or warnings',
    count: (errors: number, warnings: number, notes = 0) =>
      errors === 0 && warnings === 0 && notes > 0
        ? plural(notes, 'note', 'notes')
        : errors > 0
          ? `${plural(errors, 'error', 'errors')}${warnings > 0 ? `, ${plural(warnings, 'warning', 'warnings')}` : ''}`
          : plural(warnings, 'warning', 'warnings'),
    severity: { soft: 'Note', hard: 'Warning', error: 'Error' } satisfies Record<
      WarningTier,
      string
    >,
    /**
     * UX audit 2026-12-08 #5 (DF300): one card for a finding of one cause on several operations:
     * its operations, the disclosure listing them.
     */
    operations: {
      subject: (names: readonly string[]) =>
        names.length <= 2 ? names.join(', ') : `${names.length} operations`,
      list: (title: string) => `Operations with ${title}`,
    },
    /** DF300: one-click fixes (one command per operation, one undo step). */
    fixes: {
      spindle: (rpm: string) => `Use ${rpm}`,
      feed: 'Use recommended feed',
      slope: 'Add slope finish',
      /** DF1635: the slope finish is there without a tool, and one fits. */
      slopeTool: 'Choose its tool',
      /** DF1641: the slope finish is there, switched off. */
      slopeOn: 'Turn on slope finish',
      /** FR3: the roughing pass of a `plan.roughSuggestion` note. */
      rough: 'Add roughing',
      /** DF1159: a slope's quicker pair, entered on its clearing pass. */
      pair: 'Use this cut',
      /** DF1143 */
      stepdown: 'Reset stepdown',
      adaptive: 'Use adaptive clearing',
      /** DF1279 */
      plain: 'Use offset clearing',
      /** TP5 */
      region: 'Cut by region',
      plainTip: (stepdown: string) => `Stepdown ${stepdown}, full-width slots`,
      /** DF988, DF1002: a floor pass One way, of a `plan.facingFinish` note. */
      face: 'Finish one way',
      faceTip: (stepover: string) => `Floor pass one way, rows ${stepover} apart`,
      /** DF1236: the setup's heights over an uneven raw top. */
      heights: (height: string) => `Raise to ${height}`,
      heightsTip: (retract: string, clearance: string | undefined) =>
        `Retract height ${retract}${clearance === undefined ? '' : `, clearance height ${clearance}`}`,
      /** DF984: the setup's default pass order of a `plan.toolOrder` note. */
      order: 'Group by tool',
      /** DF1439: a facing of the whole plane, put before the Line in the design. */
      facePlane: (plane: string) => `Face ${plane} first`,
      facePlaneTip: 'A facing on the plane, before this operation in the design',
      /** DF891 PM2: a slope finish's margin on a `cutIntoMaterial` refusal. */
      margin: 'Add margin',
      marginTip: (margin: string, sides: string) => `${margin} at ${sides}`,
      marginSides: { uMin: 'Left', uMax: 'Right', vMin: 'Front', vMax: 'Back' } as Record<
        string,
        string
      >,
      /** DF653 (QoL 2026-12-12 Q1): the fix for every operation with the finding, one undo step. */
      all: (n: number) => `All ${n}`,
      allTip: (fix: string, n: number) => `${fix} on ${n} operations`,
      /** DF653: opens the Library on the tool's preset, its speed focused. */
      capPreset: 'Cap preset in library',
      capPresetTip: (preset: string, tool: string) => `${preset} of ${tool}`,
    },
  },

  kinds: {
    facing: 'Facing',
    pocket: 'Pocket',
    drilling: 'Drilling',
    profile: 'Profile',
    chamfer: 'Chamfer',
    line: 'Line',
    mark: 'Mark',
    surfaceFinish: 'Surface finish',
  } satisfies Record<OperationKind, string>,
}

/** A failed plan check of the design's tool, by its rule (`params.check` of the E4 findings). */
const CHECK: Readonly<Record<string, string>> = {
  toolType: 'is the wrong tool type for the operation',
  stickoutRange: 'has a stickout out of range',
  stickoutStop: 'can’t go that far into the collet',
  fluteLength: 'has too short a flute',
  cornerRadius: 'is too wide for the corner radius',
  pocketSize: 'is too wide for the pocket',
  /** T3: an inside profile's opening narrower than the tool. */
  openingSize: 'is too wide for the opening',
  floorRadius: 'does not match the floor radius',
  drillDiameter: 'does not match the hole diameter',
  pointAngle: 'does not match the hole’s point angle',
  flatBottom: 'cannot make a flat bottom',
  helixDiameter: 'does not bore a hole of this size',
  drillPoint: 'cannot make a drill point',
  slotWidth: 'is wider than the slot',
  reach: 'does not reach the depth',
  // chamfer mills (v0.4 T1)
  angle: 'does not match the chamfer angle',
  tip: 'has a tip too wide for the edge',
  slant: 'has too short a cutting edge for the chamfer',
  // DF1294
  spotAngle: 'does not match the spot’s angle',
  spotDiameter: 'is narrower than the spot',
  spotTip: 'has a flat tip as wide as the spot',
  spotFlutes: 'has flutes shorter than the spot’s cone',
  spotRecess: 'would cut into the wall beside the spot',
  // DF429
  recess: 'would cut into the wall around the chamfer',
  // DF678
  through: 'would go through the board: the chamfer is deeper than it',
}

const FIXES = 'Assign another tool here, change the machine, or change the design.'

/** "Tools that fit: Flat 3, Flat 4." or "No library tool fits." */
const fitting = (alternatives: unknown): string =>
  typeof alternatives === 'string' && alternatives.length > 0
    ? `Tools that fit: ${alternatives}.`
    : 'No library tool fits.'

/**
 * Readable names of the ids a plan finding's params carry (DF43: visible text never shows an id):
 * a design operation, a plan operation, a setup.
 */
export interface FindingNames {
  readonly design: (id: string) => string
  readonly planOperation: (id: string) => string
  readonly setup: (id: string) => string
}

/** Without the plan at hand: generic words, never the id. */
const NO_NAMES: FindingNames = {
  design: () => 'an operation',
  planOperation: () => 'an operation',
  setup: () => 'one setup',
}

/**
 * A plan finding's text: the design tool findings of E4 worded from their params; the findings
 * whose core message names operations or setups by id (order, loose piece, cut-out before a
 * setup, corner radius, rest material) worded from their params with readable names (DF43);
 * every other code the core's message, sentence-cased (docs/modes/plan-v0.2.md § Implementation (task E4));
 * `plan.stepoverClamped` and the region-width `plan.check` errors (`pocketSize`, `openingSize`) in
 * the project's units (ui.md#info-notes, plan-v0.3.md § Tool checks).
 */
export function findingText(
  w: PlanWarning,
  units: UnitSystem = 'mm',
  names: FindingNames = NO_NAMES,
): string {
  const p = (w.params ?? {}) as Readonly<Record<string, unknown>>
  const str = (k: string): string | undefined =>
    typeof p[k] === 'string' ? (p[k] as string) : undefined
  const tool = String(p['designTool'] ?? 'tool')
  const hole =
    p['check'] === 'helixDiameter' && typeof p['hole'] === 'number' ? p['hole'] : undefined
  const range = (d: number) => boreRange(d, (v) => lengthSource(Number(v), units))
  const check =
    hole !== undefined
      ? `does not bore the Ø ${lengthSource(hole, units)} hole (that takes a flat end mill ${range(hole)})`
      : (CHECK[String(p['check'])] ?? 'fails a plan check')
  // D4: the core names the operation for agents; here the finding sits at its operation
  const message = withoutOperationName(w.message, w.planOperationId)
  switch (w.code) {
    case 'plan.alignment': {
      // DF78: the span in project units; the other rules' core text has no lengths
      const x = p['spanX']
      const y = p['spanY']
      if (w.rule !== 'outsideTravel' || typeof x !== 'number' || typeof y !== 'number')
        return sentence(message)
      return `The work zero and alignment points span X ${lengthText(x, units)} × Y ${lengthText(y, units)}, more than the machine travel.`
    }
    case 'plan.laser': {
      // DF832: the module beside the spindle while milling, in project units
      const mm = (k: string) => (typeof p[k] === 'number' ? lengthText(p[k], units) : undefined)
      if (w.rule === 'moduleUnchecked')
        return p['missing'] === 'focusDistance'
          ? 'Nozzle to focus is not entered: the module may hang low enough to hit. Enter it in the machine, or take the module off.'
          : `Not entered in the machine: ${String(p['missing'])
              .split(',')
              .map((f) => (f === 'offset' ? 'the laser’s offset' : 'the focus below the nose'))
              .join(' and ')}.`
      if (w.rule !== 'moduleStock' && w.rule !== 'moduleClamp') return sentence(message)
      const items = str('items')
      const what = items ?? 'the stock'
      const head = `With the tool at X ${mm('x')}, Y ${mm('y')} the nozzle is at Z ${mm('nozzleZ')} and ${what} under it at Z ${mm('top')}: ${mm('missing')} short of a ${lengthText(LASER_CLEARANCE.margin, units)} gap.`
      const stickout =
        mm('maxStickout') === undefined
          ? `Use at least ${mm('neededStickout')} stickout`
          : `The tool goes at most ${mm('maxStickout')} out: use a longer one`
      const tilted = p['tilted'] === 1 ? ' Checked against the whole block.' : ''
      const more = p['more']
      const also =
        typeof more === 'number'
          ? ` ${plural(more, 'more operation', 'more operations')} here.`
          : ''
      return `${head}${tilted} ${stickout}, raise the module or take it off${items === undefined ? '' : `, or move ${items}`}.${also}`
    }
    case 'plan.aid': {
      // DF78 S17: the depth into the table in project units; the other rules carry no length
      const depth = p['depth']
      // DF812: the gap and the dowel's height in project units
      const mm = (k: string) => (typeof p[k] === 'number' ? lengthText(p[k], units) : undefined)
      if (w.rule === 'pinHeight')
        return `${str('setup')} faces over it: dowel at most ${mm('height')} above the table.`
      if (w.rule === 'holeInCut') {
        const cut = `the cut of ${str('operation')} (${str('setup')})`
        if (mm('gap') !== undefined) return `${mm('gap')} from ${cut}: keep ${mm('clearance')}.`
        return mm('height') === undefined
          ? `In ${cut}.`
          : `In ${cut}: dowel at most ${mm('height')} above the table.`
      }
      if (w.rule !== 'noBase' || typeof depth !== 'number') return sentence(message)
      return `Add a spoilboard to ${String(p['setup'])}: ${String(p['aid'])} goes ${lengthText(depth, units)} into the table.`
    }
    case 'plan.stockShape':
      return 'A round bar can be designed and simulated, but not yet exported or run.'
    case 'plan.stockChanged': {
      // DF702: both sizes in project units, and the way out for the plan's status
      const n = (k: string) => Number(p[k])
      const size = (of: string) =>
        stockText([n(`${of}Length`), n(`${of}Width`), n(`${of}Thickness`)], units, p[`${of}Shape`])
      const status = p['status'] as PlanStatus
      return planMessages.stale.stockHint(size('plan'), size('design'), status, str('blocked'))
    }
    // DF1293: the toolpaths do not come from the part's mesh; `plan.overcut` `failed` is the gate
    case 'plan.partFailed':
      return `The part’s geometry can’t be made${p['name'] === undefined ? '' : ` at ${String(p['name'])}`}. Toolpaths still follow the design’s values, but nothing is checked against the part’s shape. Changing the operation slightly often helps.`
    case 'plan.designToolReplaced':
      return `The design’s tool, the ${tool}, ${check}: ${String(p['tool'])} is used instead.`
    case 'plan.designToolFailed':
      return `The design’s locked tool, the ${tool}, ${check}. ${fitting(p['alternatives'])} ${FIXES}`
    case 'plan.vBitAngle': {
      // DF1404: both bits, and what follows for the groove
      const op = str('operation')
      const [angle, designed, width, was] = [
        p['angle'],
        p['designAngle'],
        p['width'],
        p['designWidth'],
      ]
      if (
        op === undefined ||
        typeof angle !== 'number' ||
        typeof designed !== 'number' ||
        typeof width !== 'number' ||
        typeof was !== 'number'
      )
        return sentence(message)
      const deg = (v: number) => `${Math.round(v * 100) / 100}°`
      // DF1411: several operations with this pair: the widths where they differ most
      if (Number(p['count'] ?? 1) > 1)
        return `Cut with ${String(p['tool'])} (${deg(angle)}), but designed with ${String(p['designTool'])} (${deg(designed)}): the cuts come out ${w.rule}, at most ${lengthText(width, units)} instead of ${lengthText(was, units)}. Assign a ${deg(designed)} V-bit, or choose this one in Design.`
      return `${capital(names.design(op))} is cut with ${String(p['tool'])} (${deg(angle)}), but designed with ${String(p['designTool'])} (${deg(designed)}): the cut comes out ${w.rule}, ${lengthText(width, units)} instead of ${lengthText(was, units)}. Assign a ${deg(designed)} V-bit, or choose this one in Design.`
    }
    case 'plan.toolUnresolved':
      if (w.rule === 'noFittingTool') {
        // DF1613: what makes the hole, not what is wrong with the smallest tool
        const made =
          p['check'] === 'drillDiameter' && p['bottom'] !== 'drillPoint' ? p['hole'] : hole
        if (typeof made === 'number')
          return `The library has ${p['bottom'] === 'flat' ? '' : `no drill of Ø ${lengthSource(made, units)} and `}no flat end mill ${range(made)}: add one, or change the hole.`
        // DF541: a depth no tool reaches names the closest tool and the lengths
        const [needed, has] = [p['needed'], p['has']]
        if (typeof needed === 'number' && typeof has === 'number') {
          const what = p['check'] === 'reach' ? 'reaches' : 'flute'
          return `No library tool passes the plan checks: the closest, ${String(p['closest'])}, ${check} (${what} ${lengthText(has, units)}, needs ${lengthText(needed, units)}). Add a tool with a longer ${what === 'flute' ? 'flute' : 'reach'} to the library, or change the design.`
        }
        return `No library tool passes the plan checks: the smallest, ${String(p['closest'])}, ${check}. Add a tool that fits to the library, or change the design.`
      }
      return `No library tool that matches the design’s locked ${tool} passes the plan checks. ${fitting(p['alternatives'])} Add a matching tool to the library, or assign another tool here.`
    case 'plan.stepoverClamped': {
      // ui.md#info-notes: the effective value in project units; the core's text says which limit
      const effective = p['effective']
      if (typeof effective !== 'number') return sentence(message)
      const limit = message.includes('flat radius') ? 'the flat radius' : 'half the tool'
      return `Clamped to ${lengthText(effective, units)} (${limit}) for offset clearing.`
    }
    case 'plan.order': {
      const before = str('dependsOn')
      if (before === undefined) return sentence(message)
      return w.rule === 'edgeBefore'
        ? `This operation chamfers an edge of ${names.planOperation(before)}, which comes later.`
        : `This operation starts from a surface of ${names.planOperation(before)}, which comes later.`
    }
    case 'plan.loosePiece': {
      const profile = str('profile')
      const inside = str('operation')
      if (profile === undefined || inside === undefined) return sentence(message)
      // DF57: an operation after the cut that releases the part
      if (w.rule === 'releaseFirst')
        return `${capital(names.design(profile))} releases the part before ${names.design(inside)}: the part is held only by its tabs.`
      // DF147 SL3: a through Line before another cut of its face
      if (w.rule === 'cutOffFirst')
        return `${capital(names.design(profile))} cuts the stock in two before ${names.design(inside)}: both sides are held only by the workholding.`
      return `${capital(names.design(profile))} is cut before ${names.design(inside)} inside it: the piece may be loose.`
    }
    case 'plan.cutoutBeforeSetup': {
      const profile = str('profile')
      const setup = str('setupId')
      const next = str('nextSetupId')
      if (profile === undefined || setup === undefined || next === undefined)
        return sentence(message)
      if (str('skin') !== undefined)
        return `The skin pass of ${names.design(profile)} frees the part in setup ${names.setup(setup)} before setup ${names.setup(next)}: nothing holds it while re-fixtured.`
      return `${capital(names.design(profile))} cuts through in setup ${names.setup(setup)} before setup ${names.setup(next)}: held only by its tabs while re-fixtured.`
    }
    // onion skin (docs/modes/onion-skin.md#checks-and-findings)
    case 'plan.skinLoose': {
      const parts = typeof p['parts'] === 'number' ? p['parts'] : 1
      return `${parts === 1 ? 'The part comes' : `${parts} parts come`} loose in the skin pass: hold ${parts === 1 ? 'it' : 'them'} with tape, vacuum or a push block.`
    }
    case 'plan.skinByHand': {
      const skin = typeof p['thickness'] === 'number' ? p['thickness'] : undefined
      if (skin === undefined) return sentence(message)
      return `A skin of ${lengthText(skin, units)} stays after the run: free the part by hand.${str('tiled') === undefined ? '' : ' A tiled setup makes no skin pass.'}`
    }
    case 'plan.facingClosed': {
      const by = str('profile') === undefined ? undefined : names.design(str('profile')!)
      const why = {
        order: `${by} isn’t cut after it: its tabs or skin must be cut over the faced bottom. Move its setup after this one`,
        depth: 'it reaches the tabs or skin that hold the part',
        region: `it covers only a part of the frame, over the tabs or skin of ${by}`,
        otherFace: `${by} holds the part from another face`,
        earlier: 'what earlier runs cut there isn’t known',
      }[w.rule ?? '']
      if (why === undefined) return sentence(message)
      return `Stops at the part frame, without its overshoot, and leaves the frame’s corners round: ${why}.`
    }
    case 'plan.facingFinish': {
      const stepover = p['stepover']
      if (typeof stepover !== 'number') return sentence(message)
      return `Its last level is cut both ways, rows up to ${lengthText(stepover, units)} apart: in metal the face may come out rough.`
    }
    // DF1235, DF1236, DF1332: docs/modes/z-reference.md#findings-on-a-raw-uneven-top-df1235-df1236
    case 'plan.rawTop': {
      const mm = (k: string) => (typeof p[k] === 'number' ? lengthText(p[k], units) : '?')
      const off = `${p['over'] === 1 ? 'more than ' : ''}${mm('flatness')}`
      if (w.rule === 'facingShallow')
        return `Faces ${mm('depth')} deep, but the raw top may be ${off} lower in places than where Z0 is set: raw spots may stay. ${p['over'] === 1 ? 'Face deeper than the top is uneven.' : `Face at least ${mm('flatness')} deep.`}`
      if (w.rule === 'firstPassDeep')
        return `The first pass goes ${mm('first')} deep, but the raw top may stand ${off} higher in places than where Z0 is set: there it cuts ${p['over'] === 1 ? 'more than ' : ''}${mm('reach')}, and the feeds are for ${mm('allowed')}. Use a smaller stepdown.${typeof p['more'] === 'number' ? ` The same goes for ${p['more']} more ${p['more'] === 1 ? 'operation' : 'operations'} of this setup.` : ''}`
      // DF1237
      const others =
        typeof p['more'] === 'number'
          ? ` The same goes for ${p['more']} more ${p['more'] === 1 ? 'operation' : 'operations'} of this setup.`
          : ''
      if (w.rule === 'laserUneven')
        return `The raw top may be ${off} higher or lower in places than where Z0 is set: the laser is out of focus there, and its lines get wider and paler. Face the top first; a surface map does not move the laser.${others}`
      if (w.rule === 'grooveUneven' || w.rule === 'holeUneven') {
        const [key, what] = 'width' in p ? ['width', 'wide'] : ['depth', 'deep']
        const least = p['least'] === 0 ? 'nothing' : mm('least')
        return `${mm(key)} ${what} where Z0 is set, but the raw top may be ${off} higher or lower in places: there it comes out from ${least} to ${mm('most')} ${what}${p['over'] === 1 ? ', or more off' : ''}. Face the top first, or follow a surface map in Run.${others}`
      }
      const [clearance, needed] = [p['clearanceHeight'], p['needed']]
      const low =
        typeof clearance === 'number' && typeof needed === 'number' && clearance < needed - 1e-6
      return `Retract height ${mm('retractHeight')}${low ? `, clearance height ${mm('clearanceHeight')}` : ''}: the raw top may stand ${off} higher than where Z0 is set. Use at least ${mm('needed')} to travel ${mm('margin')} above it.`
    }
    // DF1331: docs/modes/safe-links.md#an-uneven-raw-top-df1331
    case 'plan.travel': {
      const [z, flatness] = [p['z'], p['flatness']]
      // DF1406: docs/modes/safe-links.md#a-retract-height-under-the-margin-df1406
      const [retract, needed] = [p['retractHeight'], p['needed']]
      if (w.rule === 'retractLow' && typeof retract === 'number' && typeof needed === 'number')
        return `The retract height is ${lengthText(retract, units)}, but travel stays at least ${lengthText(needed, units)} above the material. Set the retract height to ${lengthText(needed, units)} or more.`
      if (w.rule !== 'travelOverRawTop' || typeof z !== 'number' || typeof flatness !== 'number')
        return sentence(message)
      const off = `${p['over'] === 1 ? 'more than ' : ''}${lengthText(flatness, units)}`
      return `Travel at Z ${lengthText(z, units)} comes too close to the raw top, which may stand ${off} higher in places than where Z0 is set. Raise the retract and clearance heights, or face the top first.`
    }
    // RE4: a chamfer the plan does not cut, or not all of it
    case 'plan.edgeBreak':
      if (w.rule === 'beforeWall')
        return `${String(p['later'])} is cut later and lowers this edge: the chamfer mill goes into its material. Move it before the chamfer.`
      // RE7: what a run of before 0.6.70 cut, at other places than the edge
      if (w.rule === 'cutBefore')
        return 'An earlier version of the app cut this chamfer in the last run, at another height or place than its edge has now: it counts as not cut. Mark it as already cut to keep it as it is.'
      return edgeBreakUncut(w.rule ?? '', p, (v) =>
        typeof v === 'number' ? lengthText(v, units) : '?',
      )
    // RE7: what the tool of a chamfer does not reach
    case 'plan.chamferPartly':
    case 'plan.chamferNone': {
      const [sharp, of, better] = [p['sharp'], p['of'], p['better']]
      if (typeof sharp !== 'number' || typeof of !== 'number') return sentence(message)
      const instead =
        typeof better === 'string'
          ? ` ${better} reaches more of it.`
          : ' A narrower V-bit may reach it.'
      // RE8: where a slope climbs too steeply no V-bit of the angle helps
      if (w.rule === 'steep')
        return w.code === 'plan.chamferNone'
          ? 'This edge climbs too steeply for a V-bit of this angle: nothing is cut.'
          : `${lengthText(sharp, units)} of ${lengthText(of, units)} stay sharp, the edge climbs too steeply there for a V-bit of this angle.`
      return w.code === 'plan.chamferNone'
        ? `A wall stands too close to this edge for the tool: nothing is cut.${instead}`
        : `${lengthText(sharp, units)} of ${lengthText(of, units)} stay sharp, a wall is too close there for the tool.${instead}`
    }
    case 'plan.chamferOffcut': {
      const depth = p['depth']
      if (typeof depth !== 'number') return sentence(message)
      return `The V-bit cuts up to ${lengthText(depth, units)} deep into the offcut beside this edge. Use a smaller V-bit or tip offset.`
    }
    // DF1683: the point of a V-bit or ball on a floor an earlier cut finished
    case 'plan.tipOnFloor': {
      const n = (k: string) => Number(p[k])
      if (typeof p['gap'] !== 'number') return sentence(message)
      const how = p['gap'] < 0.005 ? 'runs on' : `comes within ${lengthText(p['gap'], units)} of`
      const next =
        w.rule === 'contour'
          ? 'Set Entry to Contour.'
          : w.rule === 'tipOffset'
            ? 'Use a smaller tip offset.'
            : w.rule === 'wall'
              ? 'Use a smaller V-bit or make the floor deeper.'
              : w.rule === 'slope'
                ? 'Use a bull nose end mill or make the floor deeper.'
                : 'Make this cut shallower or the floor deeper.'
      return `The tool’s point ${how} a finished floor and may leave a line in it, at X ${lengthText(n('x'), units)}, Y ${lengthText(n('y'), units)}, Z ${lengthText(n('z'), units)}. ${next}`
    }
    case 'plan.skinGone': {
      const [left, skin] = [p['left'], p['thickness']]
      if (typeof left !== 'number' || typeof skin !== 'number') return sentence(message)
      return `Another setup leaves ${left === 0 ? 'nothing' : `only ${lengthText(left, units)}`} at the slot, no room for the ${lengthText(skin, units)} skin: the part comes loose there. Cut less from the other side${left === 0 ? '' : ' or make the skin thinner'}.`
    }
    case 'plan.skinThick': {
      const [height, skin, lift] = [p['height'], p['thickness'], p['lift']]
      if (typeof height !== 'number' || typeof skin !== 'number' || typeof lift !== 'number')
        return sentence(message)
      return `The skin is up to ${lengthText(height, units)} thick, not ${lengthText(skin, units)}: another setup cuts ${lengthText(lift, units)} deep under the slot, and the skin is measured from there. Hold the part with tabs instead.`
    }
    case 'plan.tabsGone': {
      const [left, holds, tabs, count, thickness] = [
        p['left'],
        p['holds'],
        p['tabs'],
        p['count'],
        p['thickness'],
      ]
      if (
        typeof left !== 'number' ||
        typeof holds !== 'number' ||
        typeof tabs !== 'number' ||
        typeof count !== 'number' ||
        typeof thickness !== 'number'
      )
        return sentence(message)
      // DF1640: cuts from the profile's own side
      const by = str('by')?.split(',')
      if (by !== undefined)
        return `${by.map((id) => names.design(id)).join(', ')} cut${by.length === 1 ? 's' : ''} into ${tabs} of ${count} tabs: ${holds === 0 ? 'cut off' : `${lengthText(holds, units)} left of ${lengthText(thickness, units)}`}. Move the cut or the tabs.`
      return `Another setup leaves ${left === 0 ? 'nothing' : `only ${lengthText(left, units)}`} at ${tabs} of ${count} tabs, no room for their ${lengthText(thickness, units)}: ${holds === 0 ? 'they are cut off' : `they hold with ${lengthText(holds, units)}`}. Cut less from the other side${left === 0 ? '' : ' or make the tabs thinner'}.`
    }
    // DF136 H2 (Q208): thin webs or pins finished in deep levels
    case 'plan.thinWallFinish': {
      const [web, steps, suggested] = [p['web'], p['finishStepdown'], p['suggested']]
      if (typeof web !== 'number' || typeof steps !== 'number' || typeof suggested !== 'number')
        return sentence(message)
      const what = p['what'] === 'pins' ? 'pins' : 'webs'
      return `The ${what} are ${lengthText(web, units)} thin and finished in levels of ${lengthText(steps, units)}: a thin wall bends under a full-height pass. Finish in steps of at most ${lengthText(suggested, units)}.`
    }
    // DF122: a roughing wall margin under the pocket's finishing allowance
    case 'plan.roughingWallThin': {
      const owner = str('ownerId')
      const [wall, allowance] = [p['wall'], p['finishAllowance']]
      if (owner === undefined || typeof wall !== 'number' || typeof allowance !== 'number')
        return sentence(message)
      return `The roughing leaves ${lengthText(wall, units)} on the walls, less than the finishing allowance of ${names.design(owner)} (${lengthText(allowance, units)}): its finishing pass then takes less than its allowance. Raise Stock to leave, radial.`
    }
    // PW8: a roughing pass without a tool, or with one no larger than the operation's
    case 'plan.roughingNoTool':
      return `No ${p['larger'] === 1 ? 'larger ' : ''}library tool fits the roughing: it cuts nothing. Choose its tool, or remove the roughing pass.`
    case 'plan.roughingNoGain': {
      const [d, own] = [p['diameter'], p['operationDiameter']]
      if (typeof d !== 'number' || typeof own !== 'number') return sentence(message)
      return `The roughing tool (Ø ${lengthText(d, units)}) is not larger than the operation's (Ø ${lengthText(own, units)}): it only adds a tool change. Choose a larger roughing tool, or remove the pass.`
    }
    // FR3 (docs/modes/rough-suggestion.md#ui): the generated times, never an estimate
    case 'plan.roughSuggestion': {
      const [d, now, after, saved] = [
        p['diameter'],
        p['seconds'],
        p['suggestedSeconds'],
        p['saved'],
      ]
      const name = str('toolName')
      if (
        name === undefined ||
        typeof d !== 'number' ||
        typeof now !== 'number' ||
        typeof after !== 'number' ||
        typeof saved !== 'number'
      )
        return sentence(message)
      return `Roughing with ${name} (Ø ${lengthText(d, units)}) first: ${formatDuration(after)} instead of ${formatDuration(now)}, saves ${formatDuration(saved)}.`
    }
    // DF984 (docs/modes/plan-v0.4.md#passes-with-their-own-tool-df984)
    case 'plan.toolOrder':
      return typeof p['saved'] === 'number'
        ? `Grouping the passes by tool saves ${plural(p['saved'], 'tool change', 'tool changes')} in this setup.`
        : sentence(message)
    // FR1 (docs/modes/fits.md#findings)
    case 'plan.fit.depth': {
      const [nominal, low, high] = [p['nominal'], p['low'], p['high']]
      const name = str('name')
      if (
        name === undefined ||
        typeof nominal !== 'number' ||
        typeof low !== 'number' ||
        typeof high !== 'number'
      )
        return sentence(message)
      return `The depth of ${name}, ${lengthText(nominal, units)}, lies outside its own limits (${lengthText(low, units)} – ${lengthText(high, units)}): depths are cut at the written value. Write the depth inside its limits.`
    }
    case 'plan.fit.edgeBreak': {
      const a = p['adjustment']
      const op = str('operation')
      if (typeof a !== 'number' || op === undefined) return sentence(message)
      return `The edge breaks of ${names.design(op)} follow its drawn edge: with a size adjustment of ${lengthText(a, units)} their width changes by up to ${lengthText(Math.abs(a) / 2, units)}.`
    }
    // FR2 (docs/modes/fits.md#bores-fr2)
    case 'plan.fit.boreAllowance': {
      const [allowance, lap] = [p['allowance'], p['lap']]
      const op = str('operation')
      if (typeof allowance !== 'number' || typeof lap !== 'number' || op === undefined)
        return sentence(message)
      return `The end mill leaves ${lengthText(lap, units)} for the lap of ${names.design(op)}, not the ${lengthText(allowance, units)} allowance: it plunges at the centre and the lap cuts the rest.`
    }
    // DF811
    case 'plan.tabsMerge': {
      const op = str('operation')
      const [count, merged, d] = [p['count'], p['merged'], p['toolDiameter']]
      if (
        op === undefined ||
        typeof count !== 'number' ||
        typeof merged !== 'number' ||
        typeof d !== 'number'
      )
        return sentence(message)
      return `${merged} of ${count} gaps between tabs of ${names.design(op)} are too narrow for the ${lengthText(d, units)} tool: not cut free there. Use fewer or narrower tabs.`
    }
    // docs/modes/reference-model.md#match-with-the-model
    case 'plan.modelDiffers':
      if (w.rule === 'pending') return 'The part is still being compared with its model.'
      if (w.rule === 'failed')
        return 'The part could not be compared with its model: a difference would not be seen. Look at both in Design.'
      return modelDiffersText(p, (v) => (typeof v === 'number' ? lengthText(v, units) : '–'))
    // FR5 (features.md § Outlines side by side)
    case 'plan.overcut': {
      if (w.rule === 'pending') return 'The program is still being compared with the design.'
      if (w.rule === 'failed')
        return p['part'] === 1
          ? 'The part’s geometry can’t be made, so the program could not be compared with it: an overcut would not be seen. Fix the part, or check the program in Simulation.'
          : 'The program could not be compared with the design: an overcut would not be seen. Check it in Simulation.'
      if (w.rule === 'oldSplit')
        return `The holes of ${String(p['piece'])} are in the wrong place: the lines of its split counted from the stock. ${
          p['remade'] === 1
            ? 'Its pieces are remade: update this plan from the design.'
            : `In Design, remake the pieces of ${String(p['source'])}, then update this plan.`
        }`
      if (w.rule === 'misplacedCopies')
        return `Mirrored copies of ${String(p['clones'])} (${String(p['part'])}) are not where the design puts them. ${
          p['update'] === 1
            ? 'Update this plan from the design.'
            : 'In Design, select it and choose Place again, then update this plan.'
        }`
      const n = (k: string) => Number(p[k])
      // DF1670: the design's own bevel is wrong; x, y, z in the frame of its face
      if (w.rule === 'bevel')
        return `This bevel cuts into the part ${n('by') > 0 ? `${lengthText(n('by'), units)} too deep` : 'away from its edge'}. In Design, pick the edge again or chamfer it another way, then update this plan.`
      if (typeof p['into'] !== 'number') return sentence(message)
      const what =
        w.rule === 'tab'
          ? 'a tab'
          : w.rule === 'otherPart'
            ? 'another part on this stock'
            : 'the part'
      const how =
        p['wall'] === 1
          ? `About ${lengthText(n('into'), units)} into a wall of ${what}, over ${lengthText(n('depth'), units)} of its height`
          : `${lengthText(n('depth'), units)} too deep into ${what}`
      const more = n('count') > 1 ? ` (worst of ${n('count')} places)` : ''
      const next =
        p['noWaste'] === 1
          ? 'There is no waste here: leave a border round the part, or face it off.'
          : p['aid'] === 1
            ? 'Move it into the waste.'
            : typeof p['planeName'] === 'string'
              ? `Face ${p['planeName']} before it: the tool widens the stock left above the plane.`
              : 'Change its tool or passes, then generate again.'
      return `${how} at X ${lengthText(n('x'), units)}, Y ${lengthText(n('y'), units)}, Z ${lengthText(n('z'), units)}${more}. ${next}`
    }
    case 'plan.neighbourSlot': {
      const [op, other] = [str('operation'), str('other')]
      if (op === undefined || other === undefined) return sentence(message)
      const [a, b] = [names.design(op), names.design(other)]
      if (w.rule === 'into') return `The slot of ${a} cuts into ${b}. Move them apart.`
      if (w.rule === 'tabs' && typeof p['cut'] === 'number' && typeof p['count'] === 'number')
        return `The slot of ${a} cuts off ${p['cut']} of the ${p['count']} tabs of ${b}, which may come loose. Move them apart or line their tabs up.`
      if (w.rule === 'web' && typeof p['web'] === 'number' && typeof p['limit'] === 'number')
        return `Only ${lengthText(p['web'], units)} of stock stays between the slots of ${a} and ${b}: it may break and take the tabs with it. Leave at least ${lengthText(p['limit'], units)}.`
      return sentence(message)
    }
    case 'plan.restMaterial': {
      const op = str('operation')
      const [area, u, v] = [p['area'], p['u'], p['v']]
      // DF1365: a pattern's drawing, cut as far as the tool goes
      if (op !== undefined && p['unknown'] === 1)
        return `What stays uncut of ${names.design(op)} could not be measured: its drawing is too detailed. Check it in Simulation.`
      if (w.rule === 'cellsUncut' && op !== undefined && typeof area === 'number')
        return `${areaText(area, units)} (${shareText(p['share'])}) of ${names.design(op)} stays uncut: ${p['pieces'] === 0 ? 'only corners, which keep the tool radius' : 'parts of its cells are narrower than the tool'}.`
      // DF1399: whole regions, said once for the operation with the first places
      if (
        op !== undefined &&
        (w.rule === 'regionUncut' || w.rule === 'regionNoCut') &&
        typeof p['count'] === 'number' &&
        typeof p['places'] === 'string'
      ) {
        const [n, d] = [p['count'], p['diameter']]
        const places = p['places'].split(';').map((x) => {
          const [a = 0, b = 0] = x.split(',').map(Number)
          return `(${lengthText(a, units)}, ${lengthText(b, units)})`
        })
        const near = `${places.join(', ')}${n > places.length ? ` and ${n - places.length} more` : ''}`
        const why =
          w.rule === 'regionUncut'
            ? `narrower than the ${typeof d === 'number' ? `${lengthText(d, units)} ` : ''}tool`
            : 'no toolpath goes there'
        return n === 1
          ? `The region of ${names.design(op)} near ${near} is not cut: ${why}.`
          : `${n} regions of ${names.design(op)} are not cut, near ${near}: ${why}.`
      }
      if (
        op === undefined ||
        typeof area !== 'number' ||
        typeof u !== 'number' ||
        typeof v !== 'number'
      )
        return sentence(message)
      return `${areaText(area, units)} of ${names.design(op)} near (${lengthText(u, units)}, ${lengthText(v, units)}) stays uncut: ${w.rule === 'restAtFrame' ? 'the tool can’t run past the part frame there' : 'a neck is narrower than the tool'}.${typeof p['more'] === 'number' ? ` ${p['more']} more such ${p['more'] === 1 ? 'place' : 'places'}.` : ''}`
    }
    case 'plan.check': {
      if (w.rule === 'cornerRadius') {
        const op = str('operation')
        const [radius, corner] = [p['radius'], p['cornerRadius']]
        if (op === undefined || typeof radius !== 'number' || typeof corner !== 'number')
          return sentence(message)
        return `Tool radius ${lengthText(radius, units)} is above the smallest inside corner of ${names.design(op)} (${corner === 0 ? 'sharp' : lengthText(corner, units)}): that corner keeps the tool radius.`
      }
      if (w.rule === 'stickoutStop' && typeof p['stop'] === 'number')
        return `Set to ${lengthText(p['stickout'] as number, units)}, but the tool goes no further in than ${lengthText(p['stop'], units)} out: its shank ends at the bottom of the collet bore there.`
      // DF1121: finished by a toolpath the plan no longer has
      if (w.rule === 'cutChanged')
        return 'The last run cut this by the toolpath of an earlier version of the app; it is another one now, so it counts as not cut. If the cut is right, tick “Everything before this start is cut”. If not, start at this operation.'
      // DF1629: finished by the last run, changed since
      if (w.rule === 'cutEdited')
        return 'The last run cut this before it changed. Start at this operation to cut it as it is now. If the part already has it so, tick “Everything before this start is cut”.'
      // DF1169: a chamfer beside a slope left in steps: what to do, in one line
      if (w.rule === 'cutIntoMaterial' && typeof p['stepsOf'] === 'string') {
        const slope = `${names === NO_NAMES ? 'The slope beside this edge' : names.planOperation(p['stepsOf'])} still stands in steps`
        if (typeof p['stepsTool'] === 'string') return `${slope}: finish it first.`
        const widest = p['stepsWidest']
        const size = typeof widest === 'number' ? ` up to ${lengthText(widest, units)}` : ''
        return `${slope}: add a ball end mill${size} to the library, then a slope finish.`
      }
      // DF1635: the steps stay, and why: no tool fits, or the finish is there without one or off
      if (w.rule === 'slopeSteps') {
        const [match, widest] = [p['match'], p['widest']]
        const what = 'The clearing’s steps stay on the slope'
        if (typeof match === 'number')
          return `${what}: ${p['pass'] === 'on' ? 'its slope finish has no tool and cuts nothing' : 'no library tool fits a slope finish'}. Add a ball end mill${typeof widest === 'number' ? ` up to ${lengthText(widest, units)}` : ''} or a ${match}° V-bit to the library, then choose it in the pass.`
        const tool = str('tool')
        if (tool === undefined) return sentence(message)
        return p['pass'] === 'on'
          ? `${what}: its slope finish has no tool and cuts nothing. ${tool} fits.`
          : p['pass'] === 'off'
            ? `${what}: its slope finish is off.`
            : `${what}: add a slope finish, ${tool} fits.`
      }
      // DF1635: another pass that waits for a tool
      if (w.rule === 'passNoTool' && typeof p['needs'] === 'string') {
        const needs = p['needs'].split(',').map((x) => PASS_TOOL[x] ?? x)
        return `The pass has no tool and cuts nothing. Add one to the library, then choose it in the pass: ${needs.join(', ')}.`
      }
      // DF1338: an entered stepdown of a chamfer in its solid groove
      if (w.rule === 'slotLoad' && typeof p['load'] === 'number' && typeof p['limit'] === 'number')
        return `The groove is still solid: a pass removes ${(p['load'] / p['limit']).toFixed(1)} × what the material and machine allow. Without an entered stepdown its passes keep to it.`
      // DF1337: a chamfer before the cut that lowers its edge
      if (w.rule === 'cutTooDeep' && typeof p['depth'] === 'number')
        return `Cuts ${lengthText(p['depth'], units)} deep, planned for ${typeof p['planned'] === 'number' ? lengthText(p['planned'], units) : '?'}: ${String(p['later'])} is cut later and its material still stands over this edge. Move it before the chamfer.`
      // DF1452: a cut on a user plane into another part on the stock
      if (w.rule === 'planeCutsOtherPart' && typeof p['partName'] === 'string')
        return `This cut on a plane reaches into ${p['partName']}, another part on this stock. Move the parts apart, or change the plane.`
      // DF1462: a cut on a face into another part on the stock
      if (w.rule === 'cutsOtherPart' && typeof p['partName'] === 'string')
        return `This cut reaches into ${p['partName']}, another part on this stock. Move the parts apart, or change the cut.`
      // SL10: how deep the slope finish cuts into the fin of a valley
      if (w.rule === 'valleyCut') {
        const mm = (k: string) => lengthText(typeof p[k] === 'number' ? p[k] : 0, units)
        const more = `${mm('excess')} more than one stepdown.`
        const fix = 'Lower its feed rate, or clear these slopes with a smaller tool.'
        // DF1485: the post the clearing leaves where the line ends is small and the deepest cut
        const end = `X ${mm('endX')} Y ${mm('endY')}`
        if (p['endHeight'] === p['height'])
          return `The slope finish cuts up to ${mm('height')} deep into the fin at an end of the line where two floors meet, at ${end}: ${more} ${fix}`
        const deeper =
          p['endHeight'] === undefined
            ? ''
            : ` At an end of that line, ${end}, it cuts up to ${mm('endHeight')} deep.`
        return `The slope finish cuts up to ${mm('height')} deep into the fin where two floors meet, over ${mm('sizeX')} × ${mm('sizeY')} at X ${mm('x')} Y ${mm('y')}: ${more}${deeper} ${fix}`
      }
      // DF1636: the round a slope finish's tool leaves at the walls
      if (w.rule === 'wallFoot') {
        const mm = (k: string) => lengthText(typeof p[k] === 'number' ? p[k] : 0, units)
        return `About ${mm('height')} stands above the slope within ${mm('width')} of its walls, the most at X ${mm('x')} Y ${mm('y')}: the tool does not reach the foot of a wall. A smaller tool in the slope finish leaves less.`
      }
      // DF1115: how much stands, over what and where, in project units
      if (w.rule === 'materialStanding' || w.rule === 'floorStanding' || w.rule === 'nothingCut') {
        const mm = (k: string) => lengthText(typeof p[k] === 'number' ? p[k] : 0, units)
        // at its field (no names) the setup is the one shown
        const setup = names === NO_NAMES ? '' : ` in ${names.setup(String(p['setupId']))}`
        const area = `${mm('sizeX')} × ${mm('sizeY')} at X ${mm('x')} Y ${mm('y')}${setup}`
        if (w.rule === 'nothingCut')
          return `The pass has no cutting moves, but up to ${mm('height')} stands above the floor over ${area}.`
        return w.rule === 'materialStanding'
          ? `Up to ${mm('height')} stands above the floor over ${area}, ${mm('excess')} more than one stepdown.`
          : `Up to ${mm('height')} stands above the floor over ${area}, where the tool reaches.`
      }
      // DF1143: the time at the automatic stepdown is scaled from the generated one
      if (w.rule === 'slowStepdown') {
        const [own, now, auto] = [p['stepdown'], p['before'], p['seconds']]
        if (typeof own !== 'number' || typeof now !== 'number' || typeof auto !== 'number')
          return sentence(message)
        return `The pass takes ${formatDuration(now)} at the entered stepdown and about ${estimate(auto)} at the automatic ${lengthText(own, units)}.`
      }
      // DF1279: both times as generated, and both loads: adaptive is often chosen for its load
      if (w.rule === 'adaptiveSlower') {
        const n = (k: string) => (typeof p[k] === 'number' ? p[k] : undefined)
        const [now, plain] = [n('before'), n('seconds')]
        if (now === undefined || plain === undefined) return sentence(message)
        const cut = (width?: number, depth?: number, load?: number) =>
          width === undefined || depth === undefined
            ? undefined
            : `${lengthText(width, units)} wide and ${lengthText(depth, units)} deep${load === undefined ? '' : ` (spindle load ${load} %)`}`
        const own = cut(n('width'), n('depth'), n('load'))
        const slots = cut(n('diameter'), n('stepdown'), n('plainLoad'))
        const loads =
          own === undefined || slots === undefined
            ? ''
            : ` Adaptive cuts at most ${own}; offset passes cut slots ${slots}.`
        return `Adaptive clearing takes ${formatDuration(now)} here, offset passes ${formatDuration(plain)}.${loads} Adaptive keeps the load even; offset is quicker.`
      }
      // TP5: both times as generated, and what the slower order is for
      if (w.rule === 'regionFaster') {
        const [now, other] = [p['before'], p['seconds']]
        if (typeof now !== 'number' || typeof other !== 'number') return sentence(message)
        return `Each level across all regions takes ${formatDuration(now)}, each region to its floor ${formatDuration(other)}. By depth loads the walls between them less; here they are thick for their height.`
      }
      // the width rules carry the tool diameter and the narrowest width (mm) in their params
      const target = w.rule === 'openingSize' ? 'opening' : w.rule === 'pocketSize' ? 'pocket' : ''
      const width = p[target]
      const diameter = p['diameter']
      if (target === '' || typeof width !== 'number' || typeof diameter !== 'number')
        return sentence(message)
      return `The tool (${lengthText(diameter, units)}) is too wide for the ${target}: it is ${lengthText(width, units)} at its narrowest.`
    }
    case 'plan.adaptiveUnused': {
      // DF1325: the width with room to turn, in the project's units
      const slot = p['slot']
      return sentence(
        typeof slot === 'number' ? message.replace(`${slot} mm`, lengthText(slot, units)) : message,
      )
    }
    case 'plan.workholding.none':
      // the core's text names the agent tool; the app names the inspector section
      return `No workholding in ${names.setup(String(p['setupId']))}: rapids and cuts are not checked against clamps. Add what holds the stock under Workholding in the setup.`
    case 'plan.workholding.bedInsert': {
      // DF198 BH8: lengths in the project's units, the app's words for the placement
      // at its field (no names) the operation is the one shown
      const op =
        w.planOperationId === undefined || names === NO_NAMES
          ? 'The cut'
          : capital(names.planOperation(w.planOperationId))
      const num = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : 0)
      if (w.rule === 'bedInsertUnplaced')
        return `${op} breaks through, but the stock’s ${String(p['axes'] ?? '')
          .toUpperCase()
          .replace(
            ',',
            ' and ',
          )} placement is not set: the bed’s flush inserts are not checked. Set the placement under On the machine in the setup.`
      const holes = String(p['holes'] ?? '')
      return `${op} breaks through to Z ${lengthText(num('lowestZ'), units)} over ${holes.includes(',') ? 'bed holes' : 'bed hole'} ${holes} near X ${lengthText(num('x'), units)} Y ${lengthText(num('y'), units)}: the bit cuts into the flush insert. Use less breakthrough, a sacrificial board under the stock, or move the stock off the holes.`
    }
    case 'plan.holder.unknown':
      // DF132 Q181: the core's text names the machine field; the app names where it is entered
      return `The workholding of ${names.setup(String(p['setupId']))} is checked against the tool only: the machine has no collet nut size. Enter it under Holder in the machine’s Spindle tab (Library) to check the nut and spindle body against the clamps.`
    case 'plan.machine': {
      // DF68: the Z headroom in the document's units
      const num = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : undefined)
      const len = (k: string) => lengthText(num(k) ?? 0, units)
      const named = str('tool')
      // DF1587: the virtual machine, whose tools are all of one length
      if (w.rule === 'laterToolTravel' && named !== undefined && num('stickout') === undefined)
        return `${named}: on the virtual machine, where every tool is as long as the first, it runs ${len('by')} past the ${p['end'] === 'low' ? 'bottom' : 'top'} of the Z travel. Set the Z zero ${p['end'] === 'low' ? 'higher' : 'lower'}.`
      if (w.rule === 'travel' && (p['axis'] === 'x' || p['axis'] === 'y'))
        return pastTravel(w, units)
      if (named === undefined || num('stickout') === undefined) return sentence(message)
      const head = `${named} at ${len('stickout')} stickout`
      if (w.rule === 'zHeadroom' && num('needed') !== undefined && num('available') !== undefined)
        return `${head}: the clearance height ${len('clearanceHeight')} needs ${len('needed')} above the stock top, but with Z homed the tool tip is only ${len('available')} above it. Retracts and tool changes would hit the Z+ limit: lower the clearance height${num('recommendedStickout') === undefined ? ' or use a shorter tool' : ` or use the recommended stickout, ${len('recommendedStickout')}`}${num('spoilboardThickness') === undefined ? ', and enter the spoilboard thickness (checked as 0)' : ''}.`
      // DF1587: an estimate from the plan's stickouts, since that tool is touched off later
      if (w.rule === 'laterToolTravel') {
        const by = len('by')
        const than = `the first tool, ${str('firstTool') ?? ''}, has ${len('firstStickout')}`
        if (p['end'] === 'both')
          return `${head} needs the stock ${by} higher than the longest tool allows, so no height of the stock suits every tool. Let it stick out further, or the longer tool less.`
        return p['end'] === 'low'
          ? `${head} (${than}): touched off on the same stock, it runs ${by} past the bottom of the Z travel. Let it stick out further, or put a thicker board under the stock.`
          : `${head} (${than}): touched off on the same stock, it runs ${by} past the top of the Z travel. Let it stick out less, or lower the clearance height.`
      }
      if (w.rule === 'zReach' && num('zMin') !== undefined && num('lowest') !== undefined) {
        // DF150: once per setup; when every tool is short the profile is the likely error
        const n = num('toolsShort') ?? 1
        const others =
          n > 1 && num('shortMin') !== undefined
            ? ` ${n - 1} other tool${n > 2 ? 's are' : ' is'} short too (by at least ${len('shortMin')}).`
            : ''
        return `${head} cannot reach Z${len('zMin')}: the Z travel ends at Z${len('lowest')}.${others} ${num('recommendedStickout') === undefined ? 'R' : `Use the recommended stickout, ${len('recommendedStickout')}, or r`}aise the stock on a thicker spoilboard. If this machine does cut there, the machine profile is off: with Z homed, measure from the collet nut face down to the bare table and enter it as Spindle nose to table under Z height in the machine (Library); check the Z travel and the spoilboard thickness too.`
      }
      return sentence(message)
    }
    default:
      return sentence(message)
  }
}

/**
 * DF1638: longer than the X or Y travel, with the ways out. The stock by its own lengths, a
 * toolpath by the core's sentence.
 */
export function pastTravel(
  w: { readonly message: string; readonly params?: Readonly<Record<string, unknown>> | undefined },
  units: UnitSystem,
): string {
  const { axis, size, travel, excess } = w.params ?? {}
  const what =
    excess === undefined && typeof size === 'number' && typeof travel === 'number'
      ? `The stock is ${lengthText(size, units)} along ${String(axis).toUpperCase()}, the travel ${lengthText(travel, units)}.`
      : sentence(w.message)
  return `${what} Split the part in Design, or cut the setup in tiles.`
}

/**
 * Hardening DF228 RL10 (findings): a finding's short title per code, with titles per rule where
 * one code covers several checks. A label, never a sentence: no full stop (copy.test.ts). The
 * sentence (`findingText`) sits behind the card's (i). `default` covers a rule not listed.
 * Doc: docs/conventions/ui.md#labels-not-sentences-df228,
 * docs/modes/run-layout.md#implementation-rl10-findings
 */
export const FINDING_TITLES: Readonly<
  Record<
    PlanWarningCode,
    { readonly default: string; readonly rules?: Readonly<Record<string, string>> }
  >
> = {
  'plan.check': {
    default: 'Tool check failed',
    rules: {
      toolType: 'Wrong tool type',
      // FR2: a size adjustment on a drilled hole (docs/modes/fits.md#bores-fr2)
      drillDecides: 'The drill decides the size',
      earlierUnfinished: 'Earlier operation not finished',
      cutChanged: 'Cut by an earlier version',
      cutEdited: 'Changed since it was cut',
      cutPassMarked: 'Counts as cut',
      cutPassNewPiece: 'Marked as cut on a new piece',
      stickoutRange: 'Stickout out of range',
      stickoutStop: 'Stickout shorter than the collet allows',
      fluteLength: 'Flutes too short',
      cornerRadius: 'Tool radius above a corner',
      pocketSize: 'Tool too wide for the pocket',
      openingSize: 'Tool too wide for the opening',
      floorRadius: 'Floor radius mismatch',
      drillDiameter: 'Drill Ø mismatch',
      pointAngle: 'Point angle mismatch',
      flatBottom: 'No flat bottom with a drill',
      helixDiameter: 'Helix Ø out of range',
      drillPoint: 'No drill point with an end mill',
      slotWidth: 'Tool wider than the slot',
      reach: 'Deeper than the tool reaches',
      // DF1294: a spot's V-bit
      spotAngle: 'Spot angle mismatch',
      spotDiameter: 'V-bit narrower than the spot',
      spotTip: 'Flat tip as wide as the spot',
      spotFlutes: 'Flutes shorter than the spot’s cone',
      spotRecess: 'V-bit hits the wall beside the spot',
      angle: 'Chamfer angle mismatch',
      tip: 'Tip too wide for the edge',
      slant: 'Cutting edge too short',
      shankRub: 'Shank rubs the wall',
      fits: 'Helix too wide for the pocket',
      clampsAboveClearance: 'Clamps above the clearance height',
      cutIntoMaterial: 'Cut under uncut material',
      cutTooDeep: 'Cut too deep before another cut',
      slotLoad: 'Too much per pass in a solid groove',
      recutUnsure: 'Material from the last run not certain',
      earlierUnknown: 'An earlier setup cannot be generated',
      // DF1115: the stock after the pass against the designed floor
      materialStanding: 'Material left standing',
      floorStanding: 'Material left on the floor',
      // DF1636
      wallFoot: 'Slope not cut to its walls',
      valleyCut: 'Deep cut where slopes meet',
      nothingCut: 'Pass cuts nothing',
      cutsAir: 'Cuts only air',
      regionTooLarge: 'Moves too far apart to check',
      travel: 'Past the travel',
      workArea: 'Past the work area',
      maxFeedRate: 'Feed above the machine max',
      spindleRange: 'Spindle speed out of range',
      // UX audit 2026-12-08 #2 (DF298): every rule a check emits has its own title
      // (finding-rules.test.ts), so none reads "Tool check failed"
      noTool: 'No tool',
      untargeted: 'No pass cuts it',
      unknownPreset: 'Preset not on the tool',
      stockFit: 'Part past the stock copy',
      planeCutsOtherPart: 'Cuts into another part',
      cutsOtherPart: 'Cuts into another part',
      slopeSteps: 'Slope left stepped',
      // DF1635: a pass that is on and has no tool of its own
      passNoTool: 'Pass without a tool',
      // DF1123: a bevel wider than the V-bit's cutting edge
      bevelNoRough: 'Wide chamfer without roughing',
      slopeTool: 'Tool can’t finish a slope',
      slopeFlank: 'V-bit angle misses the slope',
      // DF891: a slope finish's pass margin
      slopeMargin: 'Slope left short',
      slopeMarginEmpty: 'Margin leaves no slope',
      // DF904: the slope finish takes the clearing's steps in layers first
      slopeLayers: 'Slope steps taken in layers',
      // OP1 (DF1150): a pair of the proven load that would clear the pocket sooner
      pairFaster: 'Faster cut to try',
      // DF1159, DF1153: the pair or order chosen by estimate is slower when generated
      pairSlower: 'Plain cut is faster',
      // DF1162: offset rings, slower than adaptive clearing when generated
      slopeAdaptive: 'Adaptive clearing is faster',
      // TP5: separate regions, slower level by level when generated
      regionFaster: 'By region is faster',
      // DF1143: an entered stepdown, over twice as slow as the automatic one
      slowStepdown: 'Slow stepdown',
      // DF1279: adaptive over twice as slow as the offset passes
      adaptiveSlower: 'Adaptive takes longer',
      notASide: 'Not a side',
      decorTool: 'Wrong tool for the finish',
      decorDepth: 'Finish too deep for the tool',
      decorThrough: 'Finish near the far side',
      decorPitch: 'Pitch too fine',
      decorGap: 'Flat left between the cuts',
      // DF1360: docs/modes/surface-finish.md#checks
      // docs/modes/surface-finish.md#touch-spots
      touchDepth: 'Touch depth out of range',
      touchCentre: 'Tool’s centre may rub',
      touchZ: 'Depth needs a true Z zero',
      brushPress: 'Press out of range',
      brushPressLow: 'Light press may leave gaps',
      brushSpacing: 'Rows too close',
      brushGap: 'Bare bands between the rows',
      brushThin: 'Bristles brush under the part',
      brushForce: 'Brush pushes hard',
      brushWire: 'Steel wire rusts on aluminium',
      brushSpeed: 'Too fast for the brush',
      brushStrip: 'Test strip only',
      // FP1: docs/modes/covering-finish.md#when-it-is-refused
      coverRoom: 'No room for the pattern’s tool',
      coverFace: 'Face can’t take the pattern',
      coverTool: 'Pattern needs a flat end',
      coverLeave: 'Floor allowance out of range',
      coverStepover: 'Stepover too wide for the pattern',
      coverAngles: 'Angles too close',
      coverCentre: 'Centre too far off',
      coverHull: 'Rings follow the outer shape',
      coverRest: 'Corners without the pattern',
      floorTool: 'Floor pass can’t have its own tool',
      floorLeave: 'Floor allowance too deep',
      notForKind: 'Not for this operation',
      range: 'Value out of range',
      positive: 'Value not above 0',
      nonNegative: 'Value below 0',
      linePlunge: 'Plunge needs a V-bit',
      stepped: 'Stepped chamfer entry',
      loopEntry: 'Contour entry needed',
      throughFloor: 'No floor to finish',
      plungeSize: 'Tool narrower than the chamfer',
      plungeDepth: 'Plunge below the edge',
      plungeThrough: 'Plunge below the board',
      recess: 'Tool hits the wall around the chamfer',
      through: 'Chamfer deeper than the board',
      // DF601: a bevel roughing's flat end mill
      roughAir: 'No air to enter the bevel',
      roughSlot: 'Roughing wider than the slot',
      // DF540 (UX audit 3 H4): a feed field with no entered, preset or calculator value; the
      // card's subtitle names the field
      unresolved: 'Value not set',
    },
  },
  'plan.order': {
    default: 'Operation order',
    rules: { edgeBefore: 'Chamfer before its edge', onBefore: 'Starts on a later surface' },
  },
  'plan.loosePiece': {
    default: 'Piece may come loose',
    rules: { releaseFirst: 'Part released early', cutOffFirst: 'Stock cut in two early' },
  },
  'plan.cutoutBeforeSetup': { default: 'Cut out before the next setup' },
  'plan.skinLoose': { default: 'Parts come loose' },
  'plan.edgeBreak': {
    default: 'Edge gone',
    rules: {
      height: 'Not cut in Plan',
      slope: 'Not cut in Plan',
      step: 'Not cut in Plan',
      more: 'Not cut in Plan',
      partly: 'Not cut in Plan',
      unmade: 'Edge partly sharp',
      beside: 'Bevel ends at a wall',
      beforeWall: 'Edge not cut yet',
      cutBefore: 'Cut by an earlier version',
    },
  },
  'plan.chamferPartly': { default: 'Edge partly sharp' },
  'plan.chamferNone': { default: 'No edge in reach' },
  'plan.chamferOffcut': { default: 'Cuts into the offcut' },
  'plan.tipOnFloor': { default: 'Point marks a finished floor' },
  'plan.skinGone': { default: 'Onion skin cut away' },
  'plan.skinThick': { default: 'Onion skin much thicker than set' },
  'plan.tabsGone': { default: 'Tabs cut away' },
  'plan.skinByHand': { default: 'Skin left to free by hand' },
  'plan.facingClosed': { default: 'Facing stops at the part frame' },
  // DF988
  'plan.facingFinish': { default: 'Face may come out rough' },
  // DF1235, DF1236
  'plan.rawTop': {
    default: 'Raw top uneven',
    rules: {
      heightLow: 'Travel low over the raw top',
      facingShallow: 'Facing may leave raw spots',
      firstPassDeep: 'First pass may cut too deep',
      grooveUneven: 'Groove width uneven on the raw top',
      holeUneven: 'Hole size uneven on the raw top',
      laserUneven: 'Laser out of focus on the raw top',
    },
  },
  'plan.machine': {
    default: 'Machine limit',
    rules: {
      travel: 'Past the travel',
      workArea: 'Past the work area',
      maxFeedRate: 'Feed above the machine max',
      spindleRange: 'Spindle speed out of range',
      softLimit: 'Past the soft limits',
      workAreaClip: 'Stock past the work area',
      toolChangeLow: 'Tool change position low',
      laterToolTravel: 'Later tool past the Z travel',
      zHeadroom: 'No Z headroom for the clearance',
      zReach: 'Depth below the Z travel',
      zHeadroomUnknown: 'Z headroom not checked',
      outsideReach: 'Cut past the reach',
      stockPastReach: 'Stock past the reach',
      zeroOutsideReach: 'Work zero out of reach',
      fixtureHeightUnknown: 'Fixture height not set',
      cutSize: 'No size left to cut',
    },
  },
  'plan.restMaterial': {
    default: 'Material left uncut',
    rules: {
      regionUncut: 'Region narrower than the tool',
      regionNoCut: 'Region without a cut',
    },
  },
  'plan.tabsMerge': { default: 'Tabs merge' },
  'plan.overcut': {
    default: 'Cuts into the part',
    rules: {
      part: 'Cuts into the part',
      tab: 'Cuts a tab away',
      otherPart: 'Cuts into another part',
      pending: 'Comparing with the design…',
      failed: 'Not compared with the design',
      oldSplit: 'Holes in the wrong place',
      misplacedCopies: 'Copies in the wrong place',
    },
  },
  'plan.modelDiffers': {
    default: 'Differs from the model',
    rules: { pending: 'Comparing with the model…', failed: 'Not compared with the model' },
  },
  // FR5
  'plan.neighbourSlot': {
    default: 'Slot too close to another part',
    rules: {
      into: 'Slot cuts into another part',
      tabs: 'Slot cuts off tabs',
      web: 'Thin web between slots',
    },
  },
  // FR1
  'plan.fit.depth': { default: 'Depth outside its limits' },
  'plan.fit.edgeBreak': { default: 'Edge break width changes' },
  // FR2
  'plan.fit.boreAllowance': { default: 'Lap allowance smaller' },
  'plan.roughingWallThin': { default: 'Wall margin below the allowance' },
  'plan.roughingNoTool': { default: 'No roughing tool fits' },
  'plan.roughingNoGain': { default: 'Roughing tool not larger' },
  // FR3
  'plan.roughSuggestion': { default: 'Rough first to save time' },
  // DF984
  'plan.toolOrder': { default: 'Fewer tool changes possible' },
  'plan.thinWallFinish': { default: 'Thin walls in deep levels' },
  'plan.stepoverClamped': { default: 'Stepover clamped' },
  'plan.designToolReplaced': { default: 'Design tool replaced' },
  'plan.designToolFailed': { default: 'Design tool fails the checks' },
  'plan.vBitAngle': { default: 'V-bit angle differs from the design' },
  'plan.toolUnresolved': {
    default: 'No matching library tool',
    rules: { noFittingTool: 'No library tool fits' },
  },
  'plan.libraryBlocked': { default: 'Library update blocked' },
  'plan.rebuildBlocked': { default: 'Rebuild blocked' },
  'plan.stockChanged': { default: 'Stock changed' },
  'plan.stockShape': { default: 'Round bar: no gCode yet' },
  'plan.partFailed': { default: 'Part can’t be evaluated' },
  'plan.broken': { default: 'Plan does not load' },
  'plan.trap': { default: 'Checks did not run' },
  'plan.zRef': {
    default: 'Z reference',
    rules: {
      notFlat: 'Z reference not flat',
      cutAway: 'Z reference cut away',
      missing: 'Z reference missing',
      notYetCut: 'Z reference not cut yet',
      spotNotFlat: 'Touch-off spot not flat',
      spotBlocked: 'Touch-off spot on workholding',
      noFreeSpot: 'No free touch-off spot',
      none: 'No surface to touch off',
      notLevel: 'Z reference not level',
      onPlane: 'Touch-off on the plane',
      chosen: 'Touch-off to check',
      inert: 'Z reference ignored',
      bridged: 'Touch plate across cuts',
      manual: 'Touch-off chosen by you',
    },
  },
  'plan.cutSetupOrder': { default: 'Flip back to cut' },
  'plan.zRefGone': { default: 'Z reference gone' },
  'plan.cutChanged': {
    default: 'Changed since cut',
    rules: { cutPassChanged: 'Mark as cut no longer fits' },
  },
  'plan.links.clampHeightUnknown': { default: 'Clamp height not set' },
  'plan.links.collision': {
    default: 'Link hits material',
    rules: { slantedEntry: 'Slanted way down' },
  },
  'plan.travel': {
    default: 'Travel through material',
    rules: {
      travelBesideStock: 'Rapid beside the stock',
      travelOverRawTop: 'Travel low over the raw top',
      rapidIntoRim: 'Rapid into stock at the tool’s edge',
      retractLow: 'Retract height too low',
    },
  },
  'plan.travel.engagement': { default: 'Unplanned cut' },
  'plan.alignment': {
    default: 'Alignment',
    rules: {
      missingSource: 'Point source gone',
      notYetCut: 'Point not cut yet',
      notReachable: 'Point hidden from above',
      sideMark: 'Point on a side',
      fitsWrongTurn: 'Points also fit a wrong turn',
      outsideTravel: 'Points past the travel',
      zeroCutAway: 'Work zero cut away',
      markLast: 'Witness marks not last',
      none: 'Zeroed on the work zero only',
    },
  },
  'plan.aid': {
    default: 'Alignment aid',
    rules: {
      pointedVBit: 'Needs a pointed V-bit',
      inPart: 'Aid in the part',
      noBase: 'No spoilboard',
      offAxis: 'Off the flip axis',
      onlyAids: 'Only aids left',
      pinInCut: 'Cuts into a dowel',
      holeInCut: 'Hole near a cut',
      pinHeight: 'Dowel height limit',
    },
  },
  'plan.laser': {
    default: 'Laser',
    rules: {
      untargeted: 'Mark without a pass',
      noHead: 'No laser head',
      tiled: 'No laser on tiles',
      tilted: 'No laser on a tilted setup',
      offStock: 'Laser beside the stock',
      unmeasured: 'Laser not measured',
      unknownPreset: 'Laser preset gone',
      noParams: 'Power and speed not set',
      laserRange: 'Power out of range',
      laserSpeed: 'Speed not set',
      laserStep: 'Focus step below 0',
      noZero: 'No cut before the laser',
      toolInTheWay: 'Tool in the way',
      headInTheWay: 'Head too low',
      clampInTheWay: 'Workholding in the way',
      uneven: 'Laser over a step',
      nozzleUnchecked: 'Module not checked',
      // DF832
      moduleStock: 'Laser module too low',
      moduleClamp: 'Laser module meets workholding',
      moduleUnchecked: 'Laser module not checked',
      // LZ6
      cutToo: 'Cut and laser line',
      throughFill: 'No floor to fill',
      keepsCut: 'Other cuts need this cut',
      noInterval: 'Line interval not set',
      laserInterval: 'Line interval is 0',
      laserOverscan: 'Overscan below 0',
      tooDense: 'Too many laser lines',
    },
  },
  'plan.tiling': {
    default: 'Tiling',
    rules: {
      pointOutsideWindow: 'Point outside the tile',
      zeroOutsideReach: 'Work zero outside the tile',
      bothAxes: 'Too large on both axes',
      markOutsideReach: 'Mark out of reach',
      markOnPart: 'Mark on the part',
      leadDeferred: 'Next tile cuts the rest',
      unreached: 'Past the tiles’ reach',
      travelChanged: 'Travel changed',
      stepUnderPitch: 'Push under one hole pitch',
      stepToPitch: 'Push in whole hole pitches',
      tabOnBoundary: 'Tab on a tile boundary',
      tileGap: 'Pass missing in a tile',
    },
  },
  'plan.workholding.none': { default: 'No workholding' },
  'plan.workholding.clearanceLow': { default: 'Clearance below the workholding' },
  'plan.workholding.collision': {
    default: 'Hits the workholding',
    rules: {
      cut: 'Cut hits the workholding',
      link: 'Link hits the workholding',
      rapid: 'Rapid hits the workholding',
      holder: 'Holder hits the workholding',
    },
  },
  'plan.workholding.close': { default: 'Close to the workholding' },
  'plan.workholding.unmachined': { default: 'Uncut under the workholding' },
  'plan.workholding.edgeHeld': { default: 'Edge sharp under the workholding' },
  'plan.adaptiveWiden': { default: 'Adaptive slot not widened' },
  'plan.adaptiveUnused': {
    default: 'Adaptive clearing not used',
    rules: {
      narrow: 'Too narrow for adaptive',
      boundary: 'Corners too sharp for adaptive',
      workholding: 'No adaptive by the workholding',
    },
  },
  'plan.workholding.breakthrough': { default: 'Breakthrough into the workholding' },
  'plan.workholding.inPart': { default: 'Screw through the part' },
  'plan.workholding.partLoose': {
    default: 'Part cut free',
    rules: { offcutsLoose: 'Offcuts come loose' },
  },
  'plan.workholding.cutOffLoose': { default: 'Pieces come loose' },
  'plan.workholding.outOfRange': {
    default: 'Outside the device’s range',
    rules: { grip: 'Grip out of range', opening: 'Wider than the vise opening' },
  },
  'plan.workholding.bedUnplaced': { default: 'Bed bolt not checked' },
  'plan.workholding.noBedHole': { default: 'No such bed hole' },
  'plan.workholding.bedInsert': {
    default: 'Breakthrough over bed holes',
    rules: { bedInsertUnplaced: 'Bed inserts not checked' },
  },
  'plan.holder.unknown': { default: 'Collet nut size not set' },
  'plan.holder.shankTooLarge': { default: 'Shank too large for the holder' },
  'feeds.rpmBelowMachine': { default: 'Spindle speed below the min' },
  'feeds.feedClamped': { default: 'Feed limited to the machine max' },
  'feeds.rubbing': { default: 'Tool rubs' },
  'feeds.chipLoadHigh': { default: 'Chip load high' },
  'feeds.powerExceeded': {
    default: 'Spindle power exceeded',
    rules: { powerFarExceeded: 'Far beyond the spindle’s power' },
  },
  'feeds.powerSkipped': { default: 'Spindle power not set' },
  'feeds.noData': { default: 'No feeds and speeds data' },
  'feeds.manyFlutes': { default: 'Too many flutes' },
  'feeds.lockInactive': { default: 'Lock inactive' },
  'feeds.farAbove': { default: 'Far above the suggestion' },
}

/** A finding's title for a code the catalogue does not know (a newer core). */
/**
 * UXP4: a refused pass change's cause (`plan.pass`, by its issue's rule): the title on screen, then
 * its (i). Another rule: the caller's own title and the code's sentence.
 */
const PASS_REFUSALS: Readonly<Record<string, readonly [title: string, message: string]>> = {
  wallsBeforeCut: [
    'Walls would come first',
    'The shared pass is cut after this operation’s walls or floor pass. Change the Pass order of the setup first.',
  ],
  dependency: [
    'Needs another operation first',
    'The shared pass is cut before an operation this one starts from. Change the Pass order of the setup first.',
  ],
  skinLast: ['Skin pass stays last', 'The skin holds the parts: its pass is cut after all others.'],
  otherParams: [
    'Pass values differ',
    'The two passes have other feeds or other values that a shared pass has only once. Set them alike first.',
  ],
  otherCut: [
    'Other tool or operation type',
    'Only operations of the same type with the same tool share a pass.',
  ],
  lastCut: [
    'Cutting pass stays',
    'An operation keeps its cutting pass. To leave it out, switch the operation off in this plan.',
  ],
  skinPass: ['Skin pass stays', 'It comes with the profile’s skin: switch the pass off instead.'],
}

/** The title and sentence of a refused pass change (`PASS_REFUSALS`), if its cause has them. */
export function passRefusal(
  error: Pick<AppErrorData, 'code' | 'issues'>,
): { title: string; message: string } | undefined {
  const rule = error.code === 'plan.pass' ? error.issues[0]?.rule : undefined
  const found = rule === undefined ? undefined : PASS_REFUSALS[rule]
  return found && { title: found[0], message: found[1] }
}

export const UNKNOWN_FINDING_TITLE = 'Check'

/** An estimated time (DF1143), no finer than it is known: whole minutes from two on, else 5 s. */
const estimate = (seconds: number): string => {
  const step = seconds >= 120 ? 60 : 5
  return formatDuration(Math.round(seconds / step) * step)
}

/**
 * A plan finding's short title (DF228 RL10): `FINDING_TITLES` by code and rule, with the params
 * that say what it is about where they make the title clearer (the axis of a reach or travel
 * finding, the bed holes under a breakthrough, the feed field of a lock, a plunge clamp).
 */
export function findingTitle(w: PlanWarning): string {
  const titles: Readonly<Record<string, (typeof FINDING_TITLES)[PlanWarningCode] | undefined>> =
    FINDING_TITLES
  const entry = titles[w.code]
  if (entry === undefined) return UNKNOWN_FINDING_TITLE
  const p = (w.params ?? {}) as Readonly<Record<string, unknown>>
  const axis = typeof p['axis'] === 'string' ? p['axis'].toUpperCase() : undefined
  switch (w.code) {
    // FR3: the saving at a glance (the generated times are in the sentence)
    case 'plan.roughSuggestion':
      if (typeof p['saved'] === 'number') return `Rough first: saves ${formatDuration(p['saved'])}`
      break
    case 'plan.machine':
    case 'plan.check':
      // DF1143: both times at a glance
      if (
        w.rule === 'slowStepdown' &&
        typeof p['before'] === 'number' &&
        typeof p['seconds'] === 'number'
      )
        return `Slow stepdown: ${formatDuration(p['before'])}, automatic ≈ ${estimate(p['seconds'])}`
      // DF1279: both are generated times
      if (
        w.rule === 'adaptiveSlower' &&
        typeof p['before'] === 'number' &&
        typeof p['seconds'] === 'number'
      )
        return `Adaptive: ${formatDuration(p['before'])}, offset ${formatDuration(p['seconds'])}`
      // TP5: both are generated times
      if (
        w.rule === 'regionFaster' &&
        typeof p['before'] === 'number' &&
        typeof p['seconds'] === 'number'
      )
        return `By depth: ${formatDuration(p['before'])}, by region ${formatDuration(p['seconds'])}`
      if (axis !== undefined && (w.rule === 'travel' || w.rule === 'workArea'))
        return `Past the ${axis} ${w.rule === 'travel' ? 'travel' : 'work area'}`
      if (axis !== undefined && w.rule === 'outsideReach') return `Cut past the ${axis} reach`
      if (axis !== undefined && w.rule === 'stockPastReach') return `Stock past the ${axis} reach`
      if (axis !== undefined && w.rule === 'workAreaClip') return `Stock past the ${axis} work area`
      if (axis !== undefined && w.rule === 'zeroOutsideReach')
        return `Work zero out of ${axis} reach`
      // the core's plunge rate check names the Z axis (checks.ts feedFindings)
      if (w.rule === 'maxFeedRate' && /^plunge/i.test(w.message)) return 'Plunge above the Z max'
      break
    case 'plan.workholding.bedInsert': {
      const holes = (typeof p['holes'] === 'string' ? p['holes'] : '')
        .split(',')
        .map((h) => h.trim())
        .filter((h) => h !== '')
      // a long list stays one line: the first two and how many more
      if (w.rule === 'bedInsert' && holes.length > 0)
        return `Breakthrough over ${
          holes.length > 3
            ? `${holes.slice(0, 2).join(', ')} +${holes.length - 2}`
            : holes.join(', ')
        }`
      break
    }
    case 'plan.alignment':
      // the core says which zero (alignment.ts: the stock corner or the setup's work zero)
      if (w.rule === 'none' && w.message.includes('stock corner'))
        return 'Zeroed on the corner only'
      break
    case 'plan.thinWallFinish':
      if (p['what'] === 'pins') return 'Thin pins in deep levels'
      break
    case 'feeds.feedClamped':
      // DF860: the tool's caps (plan/feeds.ts `toolCapped` rules; the calculator's message)
      if (w.rule === 'toolMaxPlunge' || /tool's max plunge/.test(w.message))
        return 'Plunge held at the tool max'
      if (w.rule === 'toolMaxFeed' || /tool's max feed/.test(w.message))
        return 'Feed held at the tool max'
      // the plunge clamp's message (feeds-speeds/suggest.ts: "Plunge rate limited to …")
      if (/^plunge/i.test(w.message)) return 'Plunge limited to Z max'
      break
    // DF1440: whether there is anywhere else for it
    case 'plan.tiling':
      if (w.rule === 'markOnPart' && p['noWaste'] === 1) return 'Mark on the part · no waste'
      break
    // SF4: which value and how far, at a glance
    case 'feeds.farAbove': {
      const label =
        w.field === 'strategy.helixPitch'
          ? 'Helix pitch'
          : (FEED_FIELD_LABEL as Readonly<Record<string, string | undefined>>)[w.field ?? '']
      if (label !== undefined && typeof p['times'] === 'number')
        return `${label} ${p['times'].toFixed(1)} × the suggestion`
      break
    }
    case 'feeds.lockInactive': {
      const label =
        w.field === undefined
          ? undefined
          : (FEED_FIELD_LABEL as Readonly<Record<string, string | undefined>>)[w.field]
      if (label !== undefined) return `${label} lock inactive`
      break
    }
  }
  return entry.rules?.[w.rule] ?? entry.default
}

/** DF68: the machine fields a `zHeadroomUnknown` finding names, as words. */
const Z_HEADROOM_FIELDS: Readonly<Record<string, string>> = {
  noseToTable: 'the spindle nose to table distance',
  spoilboardThickness: 'the spoilboard thickness (0 if none)',
}

/**
 * DF68: the plan's or export's `zHeadroomUnknown` note: the missing fields as words, and whether
 * only the spoilboard is missing (the top was checked as if there were none); undefined without one.
 */
export function zHeadroomNote(
  warnings: readonly PlanWarning[],
): { readonly missing: readonly string[]; readonly partly: boolean } | undefined {
  const w = warnings.find((x) => x.code === 'plan.machine' && x.rule === 'zHeadroomUnknown')
  if (w === undefined) return undefined
  const keys = String(w.params['missing'] ?? '')
    .split(',')
    .filter((f) => f !== '')
  return {
    missing: keys.map((f) => Z_HEADROOM_FIELDS[f] ?? f),
    partly: !keys.includes('noseToTable'),
  }
}

/** The words of a `zHeadroomUnknown` finding's missing fields, or undefined without one. */
export function zHeadroomMissing(warnings: readonly PlanWarning[]): string[] | undefined {
  const w = warnings.find((x) => x.code === 'plan.machine' && x.rule === 'zHeadroomUnknown')
  if (w === undefined) return undefined
  return String(w.params['missing'] ?? '')
    .split(',')
    .filter((f) => f !== '')
    .map((f) => Z_HEADROOM_FIELDS[f] ?? f)
}

/** "12 min 5 s", "45 s". */
/**
 * A length in the document's units rounded up (the tool reaches at most this far, DF59):
 * 0.1 mm or 0.01 in. "4.3 mm", "0.17 in".
 */
export function formatReach(mm: number, units: UnitSystem): string {
  const [v, step, unit] = units === 'inch' ? [mm / 25.4, 100, 'in'] : [mm, 10, 'mm']
  return `${Math.ceil(v * step - 1e-9) / step || 0} ${unit}`
}

/** A height in the document's units without trailing zeros: "10 mm", "0.394 in". */
export function formatHeight(mm: number, units: UnitSystem): string {
  return units === 'inch' ? `${+(mm / 25.4).toFixed(3)} in` : `${+mm.toFixed(2)} mm`
}

/**
 * A path length (DF225 U2): "850 mm" or "12.4 m"; '9.5 in' or '10.3 ft' in inch documents
 * (whole millimetres or tenths of an inch below a metre or ten feet).
 */
export function formatPathLength(mm: number, units: UnitSystem): string {
  const v = Math.max(0, mm)
  if (units === 'inch') {
    const inch = v / 25.4
    return inch < 120 ? `${+inch.toFixed(1)} in` : `${+(inch / 12).toFixed(1)} ft`
  }
  return v < 1000 ? `${Math.round(v)} mm` : `${+(v / 1000).toFixed(1)} m`
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h} h ${m} min`
  if (m > 0) return r > 0 ? `${m} min ${r} s` : `${m} min`
  return `${r} s`
}

/**
 * Hardening DF228 RL10: a core fact as a label: capitalised, without its full stop ("Diameter 6
 * mm", "Has a preset for aluminium"). Doc: docs/conventions/ui.md#labels-not-sentences-df228
 */
export function factLabel(text: string): string {
  const t = text.trim().replace(/(^|[^.])\.$/, '$1')
  return t.length === 0 ? t : t[0]!.toUpperCase() + t.slice(1)
}

/**
 * DF1578: a dropped setting as the inspector names it: `tool`, `stickout`, `zRef` or
 * `<pass>.<setting>` ("clear.feeds.feedRate": "Clearing: Feed rate").
 */
export function droppedSettingLabel(setting: string): string {
  const own: Record<string, string> = {
    tool: 'Tool',
    stickout: 'Stickout',
    zRef: planMessages.toolChanges.zFrom,
    enabled: 'Off',
  }
  const { feeds, strategy } = planMessages.inspector
  const { passTypes } = planMessages.workbench
  const [pass = '', ...rest] = setting.split('.')
  if (rest.length === 0) return own[pass] ?? pass
  const key = rest.at(-1) ?? ''
  const names: Record<string, string> = { ...strategy.labels, ...feeds, ...own }
  return `${(passTypes as Record<string, string>)[pass] ?? pass}: ${names[key] ?? key}`
}

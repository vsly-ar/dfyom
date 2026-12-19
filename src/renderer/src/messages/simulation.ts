// User-facing strings of the Simulation tab (hardening DF227 SM4): the simulated stock's
// read-outs, Reset stock, the quality presets and the findings. Labels and values only on screen;
// the explanations sit behind the (i) (ui.md § Labels, not sentences). Terms from
// docs/glossary.md. Doc: docs/modes/run-simulation.md#implementation-sm4,
// docs/conventions/ui.md#internationalization
import type { MotionKind } from '../../../core/run/grbl/emulator/motion-tap'
import type { SimPreset } from '../../../core/run/sim/column-map'
import type { FindingKind, SimTurn } from '../../../core/run/sim/stock-simulation'
import type { SimZeroOn } from '../../../core/run/sim/tiles'
import type { SimColourMode } from '../viewport/sim-colours'
import { deviationMessages } from './deviation'

/** DF915: a part corner as it lies on the machine, in a label ("front-left"). */
const simZeroCorner: Record<Exclude<SimZeroOn, 'stockCorner' | 'planned'>, string> = {
  frontLeft: 'front-left',
  frontRight: 'front-right',
  backLeft: 'back-left',
  backRight: 'back-right',
}

/** DF915: where "Zero at …" puts G54, in a sentence ("at the part's front-left corner"). */
const simZeroWhere = (on: SimZeroOn | undefined): string =>
  on === 'stockCorner'
    ? 'at the stock corner'
    : on === undefined || on === 'planned'
      ? 'where the setup puts it'
      : `at the part's ${simZeroCorner[on]} corner`

export const simulationMessages = {
  /** The navigator tab and the panel's name. */
  tab: 'Simulation',
  stock: 'Stock',
  /** The (i) after the Stock title: what the simulated stock is and what it does not simulate. */
  stockInfoLabel: 'About the simulated stock',
  stockInfo:
    'The simulated machine cuts a simulated stock with the tool in its spindle, along every move it makes: program lines, jogs, probes and Go to. Not simulated: cutting forces, deflection, chatter, workholding strength, chips and the spindle’s real speed; the collet nut and a shank wider than the cut are checked against the stock, not drawn. A clean simulation does not prove a real cut.',
  removed: 'Removed',
  cell: 'Cell',
  tool: 'Tool',
  toolNumber: (n: number) => `T${n}`,
  noTool: 'None',
  reset: 'Reset stock',
  resetHint: 'Raw stock again, findings cleared. The machine, homing and work zero stay.',
  /**
   * SM4b: G54 X, Y and Z on the simulated stock, where the setup's work zero lies. Hardening
   * DF915: named by what that zero is on (the laid stock's `zeroOn`, the plan's resolution): the
   * stock corner, the part's corner (PF4) or, for an offset or a point, "as planned"; unknown is
   * "as planned" too, never a corner it may not be.
   */
  zeroAt: (on: SimZeroOn | undefined) =>
    on === 'stockCorner'
      ? 'Zero at stock corner'
      : on === undefined || on === 'planned'
        ? 'Zero as planned'
        : `Zero at part ${simZeroCorner[on]} corner`,
  /** DF633, DF915: the setup change's chip once G54 is there (a label). */
  zeroedAt: (on: SimZeroOn | undefined) =>
    on === 'stockCorner'
      ? 'Zero on the stock corner'
      : on === undefined || on === 'planned'
        ? 'Zero as planned'
        : `Zero on the part's ${simZeroCorner[on]} corner`,
  zeroAtCornerHint:
    'Sets the work zero (X, Y and Z) where the setup puts it on the simulated stock, as jogging and zeroing on the real stock would.',
  /** The pre-flight's refusal in a simulation (a dialog: sentences). */
  zeroAtPreflight: (on: SimZeroOn | undefined) =>
    `The work zero is not on the simulated stock. Zero ${simZeroWhere(on)}, or jog and zero yourself.`,
  quality: 'Quality',
  qualityInfo:
    'The grid the stock is cut on. Finer shows V-bit lines and small slots better and needs more memory. Changing it lays the stock raw again.',
  presets: { fast: 'Fast', balanced: 'Balanced', fine: 'Fine' } satisfies Record<SimPreset, string>,
  /** "0.25 mm · 19 MB": the cell and the memory a preset needs for this stock. */
  presetDetail: (cell: string, mb: string) => `${cell} · ${mb} MB`,
  qualityTitle: 'Change the simulation quality?',
  qualityDescription:
    'The simulated stock is laid raw again on the new grid; findings are cleared.',
  qualityConfirm: 'Change quality',
  findings: 'Findings',
  findingsInfo:
    'What a real cut would have shown: a rapid or a spindle that was off in material, a feed beside the stock (usually a wrong X/Y zero), the tool through the stock’s bottom, the collet nut or a shank wider than the cut in material. The run is not stopped. Choose one to see where it is and its line.',
  noFindings: 'None',
  more: (n: number) => `+${n} more`,
  kind: {
    rapidInMaterial: 'Rapid in material',
    spindleOff: 'Spindle off in material',
    outsideStock: 'Outside the stock',
    throughBottom: 'Through the bottom',
    holder: 'Holder in material',
  } satisfies Record<FindingKind, string>,
  motion: {
    feed: 'Feed',
    rapid: 'Rapid',
    jog: 'Jog',
    probe: 'Probe',
    homing: 'Homing',
  } satisfies Record<MotionKind, string>,
  line: (n: number) => `Line ${n}`,
  /** A finding row's accessible name. */
  findingName: (kind: string, where: string, depth: string) => `${kind}, ${where}, ${depth}`,
  /**
   * SM6: the setup-change dialog's simulation note (a dialog: sentences). The virtual operator
   * turns the stock as the plan says; a side setup asks how it was turned.
   */
  setupChange: {
    title: 'Simulation',
    turned: (on: SimZeroOn | undefined) =>
      `The simulated stock was turned and laid as this setup says, with the cuts so far. Set the work zero on it, or zero ${simZeroWhere(on)}.`,
    side: 'Side setups are not simulated yet: the stock stays as it lies and this setup cuts it there.',
    /** STQ10: a tilted setup is laid on its fixture. */
    tilted: (on: SimZeroOn | undefined) =>
      `The simulated stock was laid on the fixture as this setup says, with the cuts so far. Set the work zero on it, or zero ${simZeroWhere(on)}.`,
    howTurned: 'How did you turn the stock?',
    choices: {
      keep: 'Keep as it is',
      leftRight: 'Turn over (left–right)',
      frontBack: 'Turn over (front–back)',
      raw: 'Reset to raw',
    } satisfies Record<'keep' | SimTurn | 'raw', string>,
    done: {
      keep: 'The stock stays as it lies.',
      leftRight: 'The stock was turned over left to right.',
      frontBack: 'The stock was turned over front to back.',
      raw: 'The stock is raw again.',
    } satisfies Record<'keep' | SimTurn | 'raw', string>,
  },
  /** Announced politely (at most once a second) when findings are added. */
  announce: (n: number) => (n === 1 ? '1 simulation finding' : `${n} simulation findings`),
  /** DF341: the banner's findings chip (the count on screen; a click shows the list). */
  chip: {
    label: (n: number) => (n === 1 ? '1 simulation finding' : `${n} simulation findings`),
    tip: 'Show the list',
  },
  /** DF341: Start run?'s latest crash-class finding (labels; the sentence behind the (i)). */
  crash: {
    title: 'Simulated crash',
    count: (n: number) => (n === 1 ? '1 finding' : `${n} findings`),
    line: (kind: string, where: string, depth: string) => `${kind} · ${where} · ${depth}`,
    info: 'The simulated machine went where a real one would have crashed or broken the tool: through the stock’s bottom, a rapid or a stopped spindle in material, or the holder in material. Often a work zero set too low or on the wrong corner. The run is not refused. Reset stock starts again from the raw stock.',
    show: 'Show',
  },
  /**
   * SM8: the start state, practice errors and "Lay stock at work zero" (labels; the explanation
   * behind the (i), the button's hint as its description).
   */
  practice: {
    title: 'Practice',
    info: 'Start: the raw stock, or As cut so far: the plan’s operations marked already cut in Design, cut into it; Reset stock lays the chosen start again. Practice errors: the stock lies a few millimetres off and slightly twisted, again at every setup change, and each tool after the first has its own length, so probing and the touch-off after a tool change matter. Off, everything is exact.',
    start: 'Start',
    starts: { raw: 'Raw', asCut: 'As cut so far' },
    errors: 'Practice errors',
    layAtZero: 'Lay stock at work zero',
    layAtZeroHint:
      'Moves the stock, square, so the setup’s work zero lies at the current X/Y work zero. It stays on the bed; the cuts stay.',
    running: 'Not during a run',
  },
  /**
   * SM7: the colour select, its legends and the deviation's statistics on demand (labels; the
   * explanation behind the (i)).
   */
  colours: {
    title: 'Colours',
    info: 'Material: raw and machined surfaces. Deviation: the simulated stock against the plan’s part, column by column from the top and the bottom: over-cut red, under-cut (material left) blue, grey within 0.1 mm and along walls; outside the part the material shows. Tool: the tool that last cut each spot. The colours follow every cut; Compare now measures the deviation once.',
    modes: { material: 'Material', deviation: 'Deviation', tool: 'Tool' } satisfies Record<
      SimColourMode,
      string
    >,
    legend: 'Legend',
    overcut: 'Over-cut',
    onSize: 'On size',
    undercut: 'Under-cut',
    /** "± 0.1 mm": the on-size band. */
    within: (threshold: string) => `± ${threshold}`,
    noTools: 'Nothing cut yet',
    /** A tool the plan no longer lists. */
    unknownTool: (n: number) => `Tool ${n}`,
    compare: 'Compare now',
    comparing: 'Comparing…',
    outdated: 'Outdated',
    statistics: 'Deviation',
    /** As the Plan's Deviation panel (messages/deviation.ts). */
    stat: {
      p95: deviationMessages.stat.p95,
      overcut: deviationMessages.stat.overcutMax,
      undercut: deviationMessages.stat.undercutMax,
      areaOver: deviationMessages.stat.areaOver,
      regions: 'Regions',
    },
  },
} as const

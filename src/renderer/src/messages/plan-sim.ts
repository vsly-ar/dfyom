// User-facing strings of the Plan simulation (v0.7 PW10): the playback bar's labels, states and
// their (i) explanations. Labels on screen, sentences only under (i)
// (docs/conventions/ui.md#labels-not-sentences-df228).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10
import type { HelpTip } from '../ui/info/help-tip'

const two = (n: number) => String(n).padStart(2, '0')

export const planSimMessages = {
  bar: 'Simulation',
  scope: 'Scope',
  scopes: { operation: 'Operation', pass: 'Pass', setup: 'Setup' },
  /** SV2: a tool change mark's tooltip: "T2 · Flat 6". */
  toolChange: (n: number, name: string) => (n > 0 ? `T${n} · ${name}` : name),
  play: 'Play',
  pause: 'Pause',
  time: 'Time',
  speed: 'Speed',
  speedOf: (s: number) => `${s}×`,
  /** A time on the scrubber: m:ss, h:mm:ss past an hour. */
  clock: (seconds: number): string => {
    const s = Math.max(0, Math.round(seconds))
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
  },
  /** The scrubber's spoken value. */
  timeText: (t: string, total: string) => `${t} of ${total}`,
  info: {
    what: 'Cuts the stock along the operation’s passes, the shown pass or the whole setup, as the program will: every pass before it is already cut.',
    why: 'Drag the time to see the stock at any point; play runs it at the speed chosen. Page Down and Page Up jump to the next or previous pass start or tool change.',
    more: { article: 'plan-simulation' },
  } satisfies HelpTip,
  infoLabel: 'About the simulation',
  laying: 'Laying stock',
  layingHint:
    'The stock is being cut up to this pass: every pass before it, earlier setups included.',
  /** SV5: the raw blank laid instead (the Stock group's Raw). */
  layingRawHint: 'The raw stock is being laid, nothing cut before the scope.',
  /** SV5: the 3D view's toggle (an icon button; its tooltip). */
  cutSoFar: 'Stock cut so far',
  waiting: 'No toolpath',
  waitingHint:
    'A pass up to this one has no toolpath yet. Generate toolpaths to simulate it (press W for the 3D view).',
  side: 'Side setup',
  sideHint:
    'The simulated stock is cut from the top or the bottom only: a side setup cannot be simulated yet.',
  /** SM-10f: a tilted setup's scope, played on the stock model. */
  tilted: 'Tilted',
  tiltedHint:
    'A tilted setup plays on the stock model at the display cell: the cut stock as it lies on the plane, with the tool and a ring where a rapid cut material.',
  empty: 'Nothing to cut',
  emptyHint: 'No pass of the scope cuts anything: it is switched off, or the operation has none.',
  error: 'Not simulated',
  outdated: 'Outdated',
  outdatedHint:
    'A toolpath simulated is the last one generated: the plan changed since. Generate toolpaths to simulate it as it is now.',
  sides: 'Side setups',
  sidesHint:
    'An earlier side setup’s cut is in the stock only where it opens the top or the bottom: the simulated stock is cut from the top or the bottom.',
  /** SV3–SV5: the Simulation panel (docs/plans/proposal-plan-simulation.md#the-panel). */
  panel: {
    label: 'Simulation panel',
    collapse: 'Collapse panel',
    expand: 'Expand panel',
    tool: 'Tool',
    pass: 'Pass',
    show: 'Show',
    stock: 'Stock',
    now: 'Now',
    next: 'Next',
    none: '–',
    /** The time to the next tool or pass: "in 1:42". */
    in: (clock: string) => `in ${clock}`,
    /** A pass's time span: "0:12–1:40". */
    span: (from: string, to: string) => `${from}–${to}`,
    /** "Ø 6 mm · Flat end mill" */
    toolMeta: (diameter: string, type: string) => `Ø ${diameter} · ${type}`,
    /** "Stickout 25 mm · needs 22 mm" */
    stickout: (stickout: string, needed: string | undefined) =>
      needed === undefined ? `Stickout ${stickout}` : `Stickout ${stickout} · needs ${needed}`,
    /** A holder without a preset name: "Nut Ø 19 mm". */
    nut: (diameter: string) => `Nut Ø ${diameter}`,
    noHolder: 'No holder',
    /** The rows' tooltips (they seek). */
    seekChange: 'Go to the tool change',
    seekPass: 'Go to the pass start',
    /** SV4: the Show group's switches (one word each). */
    switches: {
      tool: 'Tool',
      holder: 'Holder',
      projection: 'Projection',
      ahead: 'Toolpath ahead',
      behind: 'Toolpath behind',
      rapids: 'Rapids',
      others: 'Other toolpaths',
      stock: 'Stock',
      part: 'Part',
      workholding: 'Workholding',
    },
    /** SV5: the Stock group's start: the stock as cut so far, or the raw blank. */
    stockStart: 'Stock at the start',
    stockModes: { cut: 'Cut so far', raw: 'Raw' },
    /** The groups' (i)s. */
    tips: {
      tool: {
        what: 'The tool cutting at the time shown, at its planned stickout, and the next tool after a change.',
        why: 'The stickout turns red when it is shorter than the deepest cut needs. No holder: neither the tool nor the machine has a collet nut size, so none is drawn.',
        more: { article: 'plan-simulation' },
      } satisfies HelpTip,
      pass: {
        what: 'The pass cutting at the time shown, with its time span, and the next pass.',
        why: 'Click a pass to go to its start, the next tool to go to the change.',
        more: { article: 'plan-simulation' },
      } satisfies HelpTip,
      stock: {
        what: 'The stock the scope starts from. Cut so far: every pass before the scope already cut, earlier setups and the operations marked cut included. Raw: the blank, to see all the scope removes.',
        why: 'The 3D view shows the same cut-so-far stock with its Stock cut so far button.',
        more: { article: 'plan-simulation' },
      } satisfies HelpTip,
      show: {
        what: 'What the view draws while the simulation plays: the tool and its holder, the toolpath ahead of and behind the time, the other toolpaths of the setup, the stock, the part as a see-through ghost, the workholding.',
        why: 'Hide what is in the way. Kept for this window.',
        more: { article: 'plan-simulation' },
      } satisfies HelpTip,
    },
  },
}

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
}

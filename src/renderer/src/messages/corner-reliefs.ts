// Corner reliefs: the Corners group's fields, the corners' names and the pick in the 3D view.
// Doc: docs/modes/corner-reliefs.md#ui
import type { HelpTip } from '../ui/info/help-tip'

const at = (anchor: string): NonNullable<HelpTip['more']> => ({ article: 'corner-relief', anchor })

export const cornerReliefMessages = {
  relief: 'Relief',
  kinds: { none: 'None', dogbone: 'Dogbone', tbone: 'T-bone' },
  wall: 'Notch wall',
  walls: { longer: 'Longer', shorter: 'Shorter', a: 'First', b: 'Second' },
  corners: 'Relieved',
  which: { all: 'All', pick: 'Pick' },
  pick: 'Pick corners',
  pickDone: 'Done',
  clearance: 'Clearance',
  /** A rectangle's corners by index, seen from the top. */
  rectangle: ['Front left', 'Front right', 'Back right', 'Back left'] as readonly string[],
  corner: (n: number) => `Corner ${n}`,
  wallOf: (corner: string) => `${corner}: notch wall`,
  along: (axis: string) => (/^\d$/.test(axis) ? `Wall ${axis}` : `Along ${axis}`),
  list: 'Corners',
  /** The marker of a T-bone's other wall. */
  moveTo: (corner: string, axis: string) =>
    /^\d$/.test(axis) ? `${corner} · to wall ${axis}` : `${corner} · along ${axis}`,
  summary: (kind: 'dogbone' | 'tbone', picked: number | undefined) =>
    `${kind === 'tbone' ? 'T-bone' : 'Dogbone'}${picked === undefined ? '' : ` × ${picked}`}`,
  pickBanner: (name: string, walls: boolean) =>
    `Pick corners for ${name}${walls ? ' · the second ring moves a notch' : ''} · Esc to finish`,
  pickSummary: (all: number, relieved: number) =>
    `Picking corners: ${relieved} of ${all} relieved.`,
  tips: {
    relief: {
      what: 'Cuts past sharp inside corners so a square part fits: a [[corner-relief|dogbone]] into the corner, a [[t-bone|T-bone]] along one wall.',
      why: 'Its size follows the tool.',
      drawing: 'cornerRelief',
      more: at('kinds'),
    },
    wall: {
      what: 'The wall the T-bone’s notch is cut along. The other wall stays straight to the corner.',
      more: at('kinds'),
    },
    corners: {
      what: 'Every sharp inside corner, or only the ones you pick in the list or the 3D view.',
      more: at('which-corners'),
    },
    pick: {
      what: 'Click a corner’s ring in the 3D view to add or remove it, a T-bone’s second ring to move its notch; Esc to finish.',
      more: at('which-corners'),
    },
    clearance: {
      what: 'Added to the tool’s radius: how much wider than the tool the relief is.',
      typical: '0.05 mm (0.002″)',
      more: at('size'),
    },
    pattern: {
      what: 'Cuts past every cell’s sharp inside corners so square parts fit: a [[corner-relief|dogbone]] into the corner, a [[t-bone|T-bone]] along one wall.',
      drawing: 'cornerRelief',
      more: at('kinds'),
    },
  } satisfies Readonly<Record<string, HelpTip>>,
} as const

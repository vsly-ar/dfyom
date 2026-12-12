// How Pick edges / Select edges draws one loop (EB3, EdgePick3d.tsx): its colour role, line width,
// opacity and draw order by its state and whether the pointer is on it. DF648 (EB3d review): a
// hovered single side of a cut loop lies on its whole loop drawn in the same neutral colour, so a
// thicker line of that colour was hard to see; it is drawn in the selection colour, wider and
// above everything else, so the side reads at once (a click picks it: the same colour).
// Doc: docs/conventions/ui.md#pick-edges-eb3
import type { PickLoop } from './EdgePick3d'

/** The dimmed loops' opacity (other faces' edges; EB3 review: still visible from below). */
export const DIMMED_OPACITY = 0.55

export interface LoopStyle {
  /** The palette colour: `aid` (free), `selected` (picked; a hovered single side), `edge`. */
  readonly colour: 'aid' | 'selected' | 'edge'
  readonly width: number
  readonly opacity: number
  readonly renderOrder: number
}

export function loopStyle(loop: Pick<PickLoop, 'state' | 'narrow'>, hovered: boolean): LoopStyle {
  const { state } = loop
  // DF648: a single side under the pointer
  if (hovered && loop.narrow === true && (state === 'free' || state === 'picked'))
    return { colour: 'selected', width: 5, opacity: 1, renderOrder: 6 }
  return {
    colour: state === 'picked' ? 'selected' : state === 'free' ? 'aid' : 'edge',
    width: { free: 1.5, picked: 3, dimmed: 1.25, taken: 1.5 }[state] + (hovered ? 1.5 : 0),
    opacity: state === 'dimmed' ? DIMMED_OPACITY : state === 'taken' ? 0.6 : hovered ? 1 : 0.9,
    renderOrder: hovered ? 5 : state === 'picked' ? 4 : 3,
  }
}

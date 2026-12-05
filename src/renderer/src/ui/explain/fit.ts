// How tall an explain drawing may be where its view is shown (hardening DF228 RL6): an active
// (i)'s view in a short scrolling panel (a dock pane) passes the height left for its drawing, so
// the whole view fits the panel instead of being clipped; `Diagram` draws at most that tall (and
// narrower, keeping its proportions and its 11 px labels). React only.
// Doc: docs/conventions/info-tips.md#active-i
import { createContext, useContext } from 'react'

/** The least height (px) a fitted drawing keeps; a shorter panel scrolls to show the view. */
export const FIT_MIN_HEIGHT = 80

/** The tallest a drawing may be here (px); undefined: no limit but its own. */
export const DrawingFit = createContext<number | undefined>(undefined)

export const useDrawingFit = (): number | undefined => useContext(DrawingFit)

// "Make corner" (shape curves DF456, SCQ2): a smooth vertex made a corner changes no geometry, so
// the mark lives here, for the window's session: the next control drag at that vertex moves one
// side only. A mark ends once its vertex is no longer smooth (the drag broke it), so collinear
// tangents read as smooth again later. Keyed by the vertex's position (rounded to 1 nm): a mark
// whose vertex moved is simply never found again.
// Doc: docs/modes/shape-curves.md#shape-editor
import type { Vec2 } from '../../../core/geometry/model'

const marks = new Set<string>()
const keyOf = (at: Vec2): string => `${at[0].toFixed(6)},${at[1].toFixed(6)}`

/** Marks the smooth vertex at `at` a corner. */
export function markCorner(at: Vec2): void {
  marks.add(keyOf(at))
}

/** Whether the vertex at `at` was made a corner. */
export function isMarkedCorner(at: Vec2): boolean {
  return marks.has(keyOf(at))
}

/** Ends the mark of the vertex at `at` (it is a corner by its geometry now). */
export function clearCornerMark(at: Vec2): void {
  marks.delete(keyOf(at))
}

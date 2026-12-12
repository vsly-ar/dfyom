// The tool's projection on the work (hardening DF672): the footprint of the current tool looking
// down Z, a solid ring at the cutting Ø and, when the library's shank Ø differs, a dashed ring at
// the shank Ø. Pure: which rings and their points; `ToolMarker.tsx` draws them at the stock top
// under the tool tip, built once per shape, so a move only changes the group's position.
// Doc: docs/conventions/ui.md#tool-projection-df672
import type { ToolShape } from '../../../core/library/tool-shape'

/** One ring of the projection: its radius (mm) and what it is. */
export interface ProjectionRing {
  readonly radius: number
  readonly kind: 'cutting' | 'shank'
}

/** A shank within this of the cutting radius (mm) is the same Ø: one ring. */
export const SAME_RADIUS = 1e-3
/** Points around a ring (closed: the first repeated at the end). */
export const RING_SEGMENTS = 96
/** Dashes around the shank ring. */
export const SHANK_DASHES = 32

/** The rings to draw: none for an unknown tool, the cutting ring, the shank ring when it differs. */
export function projectionRings(shape: ToolShape | undefined): readonly ProjectionRing[] {
  if (shape === undefined) return []
  const rings: ProjectionRing[] = [{ radius: shape.cuttingRadius, kind: 'cutting' }]
  const rs = shape.shankRadius
  if (rs !== undefined && Math.abs(rs - shape.cuttingRadius) > SAME_RADIUS)
    rings.push({ radius: rs, kind: 'shank' })
  return rings
}

/** A closed circle of `radius` about the origin in the XY plane (z 0). */
export function ringPoints(radius: number, segments = RING_SEGMENTS): [number, number, number][] {
  return Array.from({ length: segments + 1 }, (_, i): [number, number, number] => {
    const a = (2 * Math.PI * (i % segments)) / segments
    return [radius * Math.cos(a), radius * Math.sin(a), 0]
  })
}

/** Dash and gap (mm, along the ring) for `SHANK_DASHES` equal dashes around a ring. */
export function ringDash(radius: number): { readonly dash: number; readonly gap: number } {
  const step = (2 * Math.PI * radius) / SHANK_DASHES
  return { dash: step / 2, gap: step / 2 }
}

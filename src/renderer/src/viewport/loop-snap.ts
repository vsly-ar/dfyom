// Screen-space loop snap of Pick edges (proposal-edge-finishes.md EB3, § Pick edges mode), pure:
// the loop nearest the pointer on screen within `SNAP_PX` (the measure tool's reach), measured to
// each loop's segments, not its vertices. Loops behind the surface under the pointer are left out
// (`maxDepth`); loops within `TIE_PX` of the nearest one count as one place, and the one nearest
// the camera wins (a through outline's top over its bottom, seen from above). A small helper of
// its own beside the measure tool's `snap.ts`, which it does not change.
// Doc: docs/conventions/ui.md#pick-edges-eb3, docs/conventions/ui.md#snap-and-measure

import { SNAP_PX } from './snap'

/** A projected point: screen x, y (px) and its depth along the pointer's ray (mm). */
export type ScreenPoint = readonly [number, number, number]

/** One candidate loop on screen. */
export interface ScreenLoop {
  readonly key: string
  readonly points: readonly ScreenPoint[]
  /** Which of the loop's lines it is, where cuts divide the loop (RE5); absent = the first. */
  readonly line?: number
  /** An open path (a groove wall): no segment from the last point back to the first. */
  readonly open?: boolean | undefined
}

/** The snapped loop and where on it: segment `segment` (from point i to i + 1) at `t` ∈ [0, 1]. */
export interface LoopSnap {
  readonly key: string
  readonly line: number
  readonly segment: number
  readonly t: number
  /** Screen distance (px). */
  readonly distance: number
}

/** Pixels within which two loops are equally near: the one nearest the camera wins. */
export const TIE_PX = 2

/**
 * The loop nearest `at` (px) within `tolerancePx`, or null. A segment counts where it is in front
 * of the camera (depth > 0) and not deeper than `maxDepth` at its nearest point.
 */
export function nearestLoop(
  at: readonly [number, number],
  loops: readonly ScreenLoop[],
  { tolerancePx = SNAP_PX, maxDepth = Infinity }: { tolerancePx?: number; maxDepth?: number } = {},
): LoopSnap | null {
  const near: (LoopSnap & { depth: number })[] = []
  for (const loop of loops) {
    const pts = loop.points
    const n = pts.length
    if (n < 2) continue
    const count = loop.open === true ? n - 1 : n
    let best: (LoopSnap & { depth: number }) | undefined
    for (let i = 0; i < count; i++) {
      const a = pts[i]!
      const b = pts[(i + 1) % n]!
      if (a[2] <= 0 || b[2] <= 0) continue
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const l2 = dx * dx + dy * dy
      const t =
        l2 === 0 ? 0 : Math.max(0, Math.min(1, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / l2))
      const distance = Math.hypot(at[0] - (a[0] + t * dx), at[1] - (a[1] + t * dy))
      if (distance > tolerancePx) continue
      const depth = a[2] + t * (b[2] - a[2])
      if (depth > maxDepth) continue
      if (best === undefined || distance < best.distance)
        best = { key: loop.key, line: loop.line ?? 0, segment: i, t, distance, depth }
    }
    if (best !== undefined) near.push(best)
  }
  if (near.length === 0) return null
  const closest = Math.min(...near.map((s) => s.distance))
  const { depth: _depth, ...snap } = near
    .filter((s) => s.distance <= closest + TIE_PX)
    .reduce((p, s) => (s.depth < p.depth ? s : p))
  return snap
}

/**
 * Picking the stock placement from the bed's holes (hardening DF198, slice BH3): the three pick
 * rules (a stock hole over a bed hole, an edge against a bolt line, a corner into two bolts), the
 * default stand-off, the match readout (which pick reproduces the stored placement) and the
 * nearest whole-pitch placement inside an interval (the `fixAt` fixes with a pattern).
 * The pick itself is not stored (BQ7 (a)): only the placement numbers are.
 * Doc: docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes
 *
 * Pure: plain numbers (mm; holes in the placement frame, stock points in the setup frame).
 * Headless.
 */
import { bedLineLabels, type BedHole } from '../library/bed'
import type { PlacementAxis } from './placement'

/** A pick reproduces a placement within this (mm; bed-hole-pattern.md § 3). */
export const MATCH_TOLERANCE = 0.05

export const PICK_EDGES = ['left', 'right', 'front', 'back'] as const
export type PickEdge = (typeof PICK_EDGES)[number]

export const PICK_CORNERS = ['frontLeft', 'frontRight', 'backLeft', 'backRight'] as const
export type PickCorner = (typeof PICK_CORNERS)[number]

/** The axis an edge sets: left/right X (against a column), front/back Y (against a row). */
export const EDGE_AXIS: Record<PickEdge, PlacementAxis> = {
  left: 'x',
  right: 'x',
  front: 'y',
  back: 'y',
}

/** A corner's two edges: its X edge, then its Y edge. */
export const CORNER_EDGES: Record<PickCorner, readonly [PickEdge, PickEdge]> = {
  frontLeft: ['left', 'front'],
  frontRight: ['right', 'front'],
  backLeft: ['left', 'back'],
  backRight: ['right', 'back'],
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0

/** **Stock hole over a bed hole:** `placement = hole − (u, v)` (both axes). */
export function holeOverPlacement(
  hole: Pick<BedHole, 'x' | 'y'>,
  point: readonly [number, number],
): { x: number; y: number } {
  return { x: r3(hole.x - point[0]), y: r3(hole.y - point[1]) }
}

/**
 * **Edge against a bolt line:** the placement on the edge's axis with the edge `standOff` from the
 * line (a column's X for left/right, a row's Y for front/back): left `line + standOff`, right
 * `line − standOff − L`, front and back likewise with W. `stock`: `[L, W]` (setup frame).
 */
export function edgePlacement(
  edge: PickEdge,
  line: number,
  standOff: number,
  stock: readonly [number, number],
): number {
  switch (edge) {
    case 'left':
      return r3(line + standOff)
    case 'right':
      return r3(line - standOff - stock[0])
    case 'front':
      return r3(line + standOff)
    case 'back':
      return r3(line - standOff - stock[1])
  }
}

/** The default stand-off: the bolt head's radius (the washer touches the edge). */
export const defaultStandOff = (bolt: { readonly headDiameter: number }): number =>
  bolt.headDiameter / 2

/** What reproduces a placement (the readout's match; absent parts: none found). */
export interface BedMatch {
  /** A stock point over a bed hole (both axes). */
  readonly hole?: { readonly u: number; readonly v: number; readonly label: string }
  /** An edge against a column (X) or a row (Y) at a stand-off, per axis not taken by `hole`. */
  readonly x?: { readonly edge: PickEdge; readonly line: string; readonly standOff: number }
  readonly y?: { readonly edge: PickEdge; readonly line: string; readonly standOff: number }
}

export interface BedMatchInput {
  readonly holes: readonly BedHole[]
  readonly placement: { readonly x?: number | undefined; readonly y?: number | undefined }
  /** The stock's size along the setup frame's X and Y. */
  readonly stock: readonly [number, number]
  /** Stand-offs an edge pick may have used (the default first). */
  readonly standOffs: readonly number[]
  /** Stock points a hole pick may have used (setup frame), in order of preference. */
  readonly points: readonly (readonly [number, number])[]
}

const near = (a: number, b: number) => Math.abs(a - b) <= MATCH_TOLERANCE + 1e-9

/**
 * The pick that reproduces the stored placement within `MATCH_TOLERANCE`
 * (bed-hole-pattern.md § 3, BQ7 (a)): with both axes placed, the first stock point over a bed
 * hole; else, per placed axis, an edge against a bolt line (left/front before right/back, the
 * first stand-off first). Undefined when nothing matches.
 */
export function bedMatch(input: BedMatchInput): BedMatch | undefined {
  const { x: px, y: py } = input.placement
  if (px !== undefined && py !== undefined)
    for (const [u, v] of input.points) {
      const hole = input.holes.find((h) => near(h.x, px + u) && near(h.y, py + v))
      if (hole !== undefined) return { hole: { u: r3(u), v: r3(v), label: hole.label } }
    }
  const { columns, rows } = bedLineLabels(input.holes)
  const edgeOf = (axis: PlacementAxis, p: number | undefined) => {
    if (p === undefined) return undefined
    const lines = axis === 'x' ? columns : rows
    const edges = (axis === 'x' ? ['left', 'right'] : ['front', 'back']) as PickEdge[]
    for (const edge of edges)
      for (const standOff of input.standOffs)
        for (const line of lines)
          if (near(edgePlacement(edge, line.at, standOff, input.stock), p))
            return { edge, line: line.label, standOff: r3(standOff) }
    return undefined
  }
  const x = edgeOf('x', px)
  const y = edgeOf('y', py)
  if (x === undefined && y === undefined) return undefined
  return { ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }) }
}

const fmt = (mm: number): string => String(Math.round(mm * 100) / 100 || 0)

/**
 * The match in words, mm (`plan.get`'s `bedMatch`, for agents): "stock point 14, 13 mm over B2",
 * "left edge 5 mm from column B; front edge 5 mm from row 1".
 */
export function bedMatchText(match: BedMatch): string {
  if (match.hole !== undefined)
    return `stock point ${fmt(match.hole.u)}, ${fmt(match.hole.v)} mm over ${match.hole.label}`
  const edge = (e: NonNullable<BedMatch['x']>, line: string) =>
    `${e.edge} edge ${fmt(e.standOff)} mm from ${line} ${e.line}`
  return [
    ...(match.x === undefined ? [] : [edge(match.x, 'column')]),
    ...(match.y === undefined ? [] : [edge(match.y, 'row')]),
  ].join('; ')
}

/**
 * The placement `p + k × pitch` (k a whole number ≠ 0, the smallest |k|) inside `[a, b]`, the
 * interval of placements that fit (bed-hole-pattern.md § 3: a bolted stock moves by pitches);
 * `holes` = k. Undefined when no whole pitch lands inside, or `p` itself is inside.
 */
export function wholePitchPlacement(
  p: number,
  a: number,
  b: number,
  pitch: number,
): { at: number; holes: number } | undefined {
  const eps = 1e-6
  if (!(pitch > 0) || a > b + eps || (p >= a - eps && p <= b + eps)) return undefined
  // the first whole step past the near end, then it must not pass the far end
  const k = p < a ? Math.ceil((a - p) / pitch - eps) : -Math.ceil((p - b) / pitch - eps)
  const at = p + k * pitch
  if (at < a - eps || at > b + eps) return undefined
  return { at: r3(at), holes: k }
}

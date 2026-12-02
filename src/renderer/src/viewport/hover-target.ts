// Hover preview geometry (hardening DF218), pure: the axial guide lines through a hovered target and
// the arrow from the tool to it, in work coordinates (mm). Drawn by HoverTarget.tsx.
// Doc: docs/modes/run-goto.md#hover-preview-df218
type P3 = readonly [number, number, number]

/** How far each guide reaches either side of the target without a travel box (mm). */
export const GUIDE_REACH_MM = 60
/** The arrow head's length and radius (mm); a shorter arrow gets a head of half its length. */
export const ARROW_HEAD = { length: 6, radius: 2 } as const
/** Below this distance the tool is at the target: no arrow (mm). */
const AT_TARGET_MM = 0.5

export interface HoverGuides {
  /** X, Y and Z guide lines through the target, in that order. */
  readonly axes: readonly [readonly [P3, P3], readonly [P3, P3], readonly [P3, P3]]
  /** The arrow: the shaft from the tool to the head's base, the head's base, unit direction. */
  readonly arrow?: {
    readonly from: P3
    readonly base: P3
    readonly dir: P3
    readonly headLength: number
  }
}

/**
 * The guides through `target` (across `bounds`, the travel box, when given, always reaching the
 * target and a little past it; else `GUIDE_REACH_MM` each way) and the arrow from `from` (the tool
 * tip; none when absent or already at the target).
 */
export function hoverGuides(
  target: P3,
  from: P3 | null | undefined,
  bounds?: { readonly min: P3; readonly max: P3 } | undefined,
): HoverGuides {
  const span = (i: 0 | 1 | 2): readonly [number, number] => {
    const t = target[i]
    if (bounds === undefined) return [t - GUIDE_REACH_MM, t + GUIDE_REACH_MM]
    const lo = Math.min(bounds.min[i], bounds.max[i])
    const hi = Math.max(bounds.min[i], bounds.max[i])
    return [Math.min(lo, t - 5), Math.max(hi, t + 5)]
  }
  const line = (i: 0 | 1 | 2): readonly [P3, P3] => {
    const [a, b] = span(i)
    const p = (v: number): P3 => [
      i === 0 ? v : target[0],
      i === 1 ? v : target[1],
      i === 2 ? v : target[2],
    ]
    return [p(a), p(b)]
  }
  const axes = [line(0), line(1), line(2)] as const
  if (from === null || from === undefined) return { axes }
  const d: P3 = [target[0] - from[0], target[1] - from[1], target[2] - from[2]]
  const len = Math.hypot(d[0], d[1], d[2])
  if (len < AT_TARGET_MM) return { axes }
  const dir: P3 = [d[0] / len, d[1] / len, d[2] / len]
  const headLength = Math.min(ARROW_HEAD.length, len / 2)
  const base: P3 = [
    target[0] - dir[0] * headLength,
    target[1] - dir[1] * headLength,
    target[2] - dir[2] * headLength,
  ]
  return { axes, arrow: { from: [from[0], from[1], from[2]], base, dir, headLength } }
}

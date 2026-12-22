// A routed corner with its relief (seen from the top, the pocket below right) and the square mate
// in it: one geometry for the help tip's drawings (TipDrawing) and the Relief field's
// illustration (hardening DF1195).
// Doc: docs/modes/corner-reliefs.md#ui

export interface ReliefDrawing {
  /** The walls and the relief, one line. */
  readonly cut: string
  /** The relief alone, on the same line. */
  readonly relief: string
  /** The mate's square corner. */
  readonly mate: string
}

const n = (v: number) => String(+v.toFixed(2))

/**
 * The corner at (c, c), a tool of radius `r`, the upper wall to x = `right`, the left one to
 * y = `bottom`, the mate `gap` inside. Dogbone: the circle passes through the corner, its centre on
 * the bisector; T-bone: its centre on the upper wall.
 */
export function reliefDrawing(
  kind: 'dogbone' | 'tbone',
  {
    c,
    r,
    right,
    bottom,
    gap,
  }: { c: number; r: number; right: number; bottom: number; gap: number },
): ReliefDrawing {
  const from = kind === 'dogbone' ? c + r * Math.SQRT2 : c
  const to = kind === 'dogbone' ? from : c + 2 * r
  const arc = `A${n(r)} ${n(r)} 0 0 1 ${n(to)} ${n(c)}`
  return {
    cut: `M${n(c)} ${n(bottom)}V${n(from)}${arc}H${n(right)}`,
    relief: `M${n(c)} ${n(from)}${arc}`,
    mate: `M${n(c + gap)} ${n(bottom)}V${n(c + gap)}H${n(right)}`,
  }
}

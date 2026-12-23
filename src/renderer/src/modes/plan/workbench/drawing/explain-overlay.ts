// v0.7 PW16: the drawing's explain overlay (proposal § Learning layer), pure: what the plan view
// marks while Explain is on. The entries named where they start (helix, ramp, plunge, lead-in,
// lead-out; one callout per kind, the count in the legend), the feed direction along the cuts
// (arrows spread evenly over the cut length), and every stepover along the probe line at the
// lowest level (the stepover dimension shows one; the overlay chains them all).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw16
import { crossings, planBox, type DrawSegment, type PassMoves, type Pt } from './drawing-model'

export const EXPLAIN_ENTRIES = ['helix', 'ramp', 'plunge', 'leadIn', 'leadOut'] as const
export type ExplainEntry = (typeof EXPLAIN_ENTRIES)[number]

export interface ExplainCallout {
  readonly kind: ExplainEntry
  /** Where its first one starts (plan view). */
  readonly at: Pt
}

export interface ExplainArrow {
  readonly at: Pt
  /** Feed direction, radians from +X (plan view). */
  readonly angle: number
}

export interface ExplainMarks {
  readonly callouts: readonly ExplainCallout[]
  /** How many of each entry the pass makes (a run of moves of one kind is one). */
  readonly counts: Readonly<Record<ExplainEntry, number>>
  readonly arrows: readonly ExplainArrow[]
  /** The stepovers chained along the probe line at the lowest level: the line's axis, where it
   * lies and the crossings along it (at least three, else none). */
  readonly chain:
    { readonly axis: 0 | 1; readonly at: number; readonly hits: readonly number[] } | undefined
}

const EPS = 1e-6

/** The overlay's marks for a pass's moves; at most `maxArrows` arrows. */
export function explainMarks(moves: PassMoves, maxArrows = 24): ExplainMarks {
  const counts: Record<ExplainEntry, number> = {
    helix: 0,
    ramp: 0,
    plunge: 0,
    leadIn: 0,
    leadOut: 0,
  }
  const first = new Map<ExplainEntry, Pt>()
  // runs of one entry role; a ramp run that turns (its chords not in line) is a helix
  const runs: { role: 'ramp' | 'plunge' | 'leadIn' | 'leadOut'; segs: DrawSegment[] }[] = []
  let cutLength = 0
  let open = false
  for (const s of moves.segments) {
    const role =
      !s.rapid &&
      (s.role === 'ramp' || s.role === 'plunge' || s.role === 'leadIn' || s.role === 'leadOut')
        ? s.role
        : undefined
    if (!s.rapid && s.role === 'cut') cutLength += Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])
    if (role === undefined) {
      open = false
      continue
    }
    const last = runs[runs.length - 1]
    if (open && last !== undefined && last.role === role) last.segs.push(s)
    else runs.push({ role, segs: [s] })
    open = true
  }
  for (const r of runs) {
    const kind: ExplainEntry = r.role === 'ramp' && turns(r.segs) ? 'helix' : r.role
    counts[kind] += 1
    const a = r.segs[0]!.a
    if (!first.has(kind)) first.set(kind, [a[0], a[1]])
  }
  const callouts = EXPLAIN_ENTRIES.flatMap((kind) => {
    const at = first.get(kind)
    return at === undefined ? [] : [{ kind, at }]
  })

  // the feed direction: an arrow every `step` of cut length, half a step in
  const arrows: ExplainArrow[] = []
  if (cutLength > EPS && maxArrows > 0) {
    const step = cutLength / maxArrows
    let next = step / 2
    let along = 0
    for (const s of moves.segments) {
      if (s.rapid || s.role !== 'cut') continue
      const dx = s.b[0] - s.a[0]
      const dy = s.b[1] - s.a[1]
      const len = Math.hypot(dx, dy)
      if (len < EPS) continue
      while (next <= along + len && arrows.length < maxArrows) {
        const t = (next - along) / len
        arrows.push({ at: [s.a[0] + dx * t, s.a[1] + dy * t], angle: Math.atan2(dy, dx) })
        next += step
      }
      along += len
    }
  }

  // the stepovers: the crossings at the lowest cut level along the box's middle
  let chain: ExplainMarks['chain']
  const box = planBox(moves)
  const zs = moves.segments
    .filter((s) => !s.rapid && s.role === 'cut' && Math.abs(s.a[2] - s.b[2]) < 1e-4)
    .map((s) => s.a[2])
  if (box !== undefined && zs.length > 0) {
    // not spread: a long path overflows the stack (DF1320)
    const z = zs.reduce((a, b) => Math.min(a, b))
    const cx = (box.min[0] + box.max[0]) / 2
    const cy = (box.min[1] + box.max[1]) / 2
    const x = crossings(moves, 0, cy, z)
    const y = crossings(moves, 1, cx, z)
    // the line with more crossings: the one across the rows
    // at least two gaps: two crossings alone are a contour's sides, not a stepover
    if (x.length >= 3 || y.length >= 3)
      chain = x.length >= y.length ? { axis: 0, at: cy, hits: x } : { axis: 1, at: cx, hits: y }
  }
  return { callouts, counts, arrows, chain }
}

/** Whether a run of chords turns: two in-plane chords neither in line nor reversed. */
function turns(segs: readonly DrawSegment[]): boolean {
  for (let i = 1; i < segs.length; i++) {
    const p = segs[i - 1]!
    const q = segs[i]!
    const ux = p.b[0] - p.a[0]
    const uy = p.b[1] - p.a[1]
    const vx = q.b[0] - q.a[0]
    const vy = q.b[1] - q.a[1]
    const lu = Math.hypot(ux, uy)
    const lv = Math.hypot(vx, vy)
    if (lu < EPS || lv < EPS) continue
    if (Math.abs(ux * vy - uy * vx) / (lu * lv) > 0.02) return true
  }
  return false
}

/**
 * XY extents of toolpaths and arcs: the export's travel check (DF176,
 * docs/architecture/grbl.md#export-checks) and the stock placement's reach check (DF198 SP3,
 * docs/modes/stock-placement.md#checks-that-use-it) share them, the material check's removal
 * region (DF251) and a tile's ring spans bound arcs by them too.
 *
 * Pure. Headless.
 */
import type { Move, Toolpath, Vec3 } from './model'
import { arcSweep, expandDrill, moveEnd } from './stats'

/** An arc as the program writes it: the centre as I/J offsets from its start. */
export interface ArcBlock {
  readonly to: Vec3
  readonly i: number
  readonly j: number
  readonly cw: boolean
}

/** Axis-aligned bounds of an arc (or helix) from `from`: ends plus the quadrant points it passes. */
export function arcBounds(from: Vec3, b: ArcBlock): Vec3[] {
  const cx = from[0] + b.i
  const cy = from[1] + b.j
  const r = Math.hypot(b.i, b.j)
  const full = b.to[0] === from[0] && b.to[1] === from[1]
  const a0 = Math.atan2(from[1] - cy, from[0] - cx)
  const s = full ? (b.cw ? -2 * Math.PI : 2 * Math.PI) : arcSweep(from, { ...b, center: [cx, cy] })
  const pts: Vec3[] = [from, b.to]
  const zMin = Math.min(from[2], b.to[2])
  for (let k = -8; k <= 8; k++) {
    const a = (k * Math.PI) / 2
    const t = (a - a0) / s
    if (t > 0 && t < 1) pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a), zMin])
  }
  return pts
}

/**
 * XY bounds (WCS mm) of `moves` from `start`: each move's end (a drill cycle's spot), an arc by
 * what it sweeps (`arcBounds`), never its whole circle: a near-straight arc's centre may be metres
 * away (DF251). An arc from an unknown position counts its end only. Undefined without moves.
 */
export function movesBounds(
  moves: readonly Move[],
  start?: Vec3,
): { lo: [number, number]; hi: [number, number] } | undefined {
  const lo: [number, number] = [Infinity, Infinity]
  const hi: [number, number] = [-Infinity, -Infinity]
  let at = start
  for (const m of moves) {
    const from = at
    const end = moveEnd(m)
    const pts =
      m.kind === 'arc' && from !== undefined
        ? arcBounds(from, {
            to: m.to,
            i: m.center[0] - from[0],
            j: m.center[1] - from[1],
            cw: m.cw,
          })
        : [end]
    for (const q of pts)
      for (const k of [0, 1] as const) {
        lo[k] = Math.min(lo[k], q[k])
        hi[k] = Math.max(hi[k], q[k])
      }
    at = end
  }
  return lo[0] <= hi[0] ? { lo, hi } : undefined
}

/** XY extent (WCS mm) of a toolpath's moves, arcs and drill cycles included. */
export function toolpathSpan(tp: Toolpath): { lo: number[]; hi: number[]; along?: 0 | 1 } {
  const lo = [Infinity, Infinity]
  const hi = [-Infinity, -Infinity]
  let longest = 0
  let along: 0 | 1 | undefined
  let from: Vec3 | undefined
  const visit = (m: Exclude<Move, { kind: 'drill' }>) => {
    const pts =
      m.kind === 'arc' && from !== undefined
        ? arcBounds(from, {
            to: m.to,
            i: m.center[0] - from[0],
            j: m.center[1] - from[1],
            cw: m.cw,
          })
        : [m.to]
    for (const q of pts)
      for (const k of [0, 1]) {
        lo[k] = Math.min(lo[k]!, q[k]!)
        hi[k] = Math.max(hi[k]!, q[k]!)
      }
    // the longest cut at one Z: a facing's row, so the axis it runs along
    if (m.kind === 'line' && from !== undefined && m.to[2] === from[2] && m.to[2] < 0) {
      const dx = Math.abs(m.to[0] - from[0])
      const dy = Math.abs(m.to[1] - from[1])
      if (Math.max(dx, dy) > longest) {
        longest = Math.max(dx, dy)
        along = dx >= dy ? 0 : 1
      }
    }
    from = m.to
  }
  for (const pass of tp.passes)
    for (const m of pass.moves)
      if (m.kind === 'drill') expandDrill(m).forEach(visit)
      else visit(m)
  return along === undefined ? { lo, hi } : { lo, hi, along }
}

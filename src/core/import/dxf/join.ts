/**
 * Joining a layer's open pieces into chains (IM2): ends within the join tolerance are welded,
 * the nearest free end taken with a preference for a tangent continuation, so loose `LINE`/`ARC`
 * outlines become loops. Points where three or more ends meet are reported as branches (the
 * chains through them break there); open chains whose ends are within 10 × the tolerance are
 * reported as nearly closed. Doc: docs/modes/import.md#curves-chaining-and-arc-fitting
 */
import type { Pt } from '../common/affine'
import { reverseSeg, segEnd, segStart, type Seg } from '../common/seg'
import type { Piece } from './entities'

export interface Joined {
  readonly segs: readonly Seg[]
  readonly closed: boolean
  /** Holds a sampled spline (always arc-fitted). */
  readonly sampled: boolean
}

export interface JoinStats {
  /** Welds of ends that did not coincide (over 1 µm apart). */
  welds: number
  largestGap: number
  branches: number
  nearlyClosed: number
}

export const emptyJoinStats = (): JoinStats => ({
  welds: 0,
  largestGap: 0,
  branches: 0,
  nearlyClosed: 0,
})

/** Ends closer than this coincide (mm). */
const SAME = 1e-6

const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y)

/** Unit direction of travel at the start (`at: 0`) or end (`at: 1`) of a segment. */
function direction(s: Seg, at: 0 | 1): Pt {
  let d: Pt
  if (s.kind === 'line') d = { x: s.b.x - s.a.x, y: s.b.y - s.a.y }
  else if (s.kind === 'cubic') {
    const [p, q] =
      at === 0 ? [s.p0, s.c1 === s.p0 ? s.c2 : s.c1] : [s.c2 === s.p3 ? s.c1 : s.c2, s.p3]
    d = { x: q.x - p.x, y: q.y - p.y }
  } else {
    const t = s.t0 + s.dt * at
    const k = Math.sign(s.dt)
    d = {
      x: k * (-s.u.x * Math.sin(t) + s.v.x * Math.cos(t)),
      y: k * (-s.u.y * Math.sin(t) + s.v.y * Math.cos(t)),
    }
  }
  const l = Math.hypot(d.x, d.y)
  return l === 0 ? { x: 0, y: 0 } : { x: d.x / l, y: d.y / l }
}

const reversed = (segs: readonly Seg[]): Seg[] => [...segs].reverse().map(reverseSeg)

/** Joins the open pieces of one layer; closed pieces pass through unchanged. */
export function joinPieces(pieces: readonly Piece[], tol: number, stats: JoinStats): Joined[] {
  const out: Joined[] = []
  const open: Piece[] = []
  for (const p of pieces)
    if (p.closed) out.push({ segs: p.segs, closed: true, sampled: p.sampled === true })
    else open.push(p)
  if (open.length === 0) return out
  // end index: 2k = start of piece k, 2k + 1 = its end
  const ends: Pt[] = open.flatMap((p) => [segStart(p.segs[0]!), segEnd(p.segs[p.segs.length - 1]!)])
  const cell = Math.max(tol, 1e-9)
  const grid = new Map<string, number[]>()
  const key = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`
  ends.forEach((q, i) => {
    const k = key(q.x, q.y)
    const list = grid.get(k)
    if (list) list.push(i)
    else grid.set(k, [i])
  })
  const near = (q: Pt, r: number): number[] => {
    const res: number[] = []
    const span = Math.ceil(r / cell)
    const cx = Math.floor(q.x / cell)
    const cy = Math.floor(q.y / cell)
    for (let dx = -span; dx <= span; dx++)
      for (let dy = -span; dy <= span; dy++)
        for (const i of grid.get(`${cx + dx},${cy + dy}`) ?? [])
          if (dist(ends[i]!, q) <= r) res.push(i)
    return res
  }
  // branches: a cluster of three or more ends, counted once (at its lowest end index)
  for (let i = 0; i < ends.length; i++) {
    const n = near(ends[i]!, tol)
    if (n.length >= 3 && Math.min(...n) === i) stats.branches++
  }
  const used = new Array<boolean>(open.length).fill(false)
  /** The best free end at `q` continuing direction `dir`: its piece and whether it is the start. */
  const next = (q: Pt, dir: Pt): { piece: number; atStart: boolean; gap: number } | undefined => {
    let best: { piece: number; atStart: boolean; gap: number; score: number } | undefined
    for (const i of near(q, tol)) {
      const piece = i >> 1
      if (used[piece]) continue
      const atStart = (i & 1) === 0
      const segs = open[piece]!.segs
      // the direction leaving q along the candidate
      const d = atStart
        ? direction(segs[0]!, 0)
        : (() => {
            const e = direction(segs[segs.length - 1]!, 1)
            return { x: -e.x, y: -e.y }
          })()
      const gap = dist(ends[i]!, q)
      // prefer the straightest continuation, then the nearest end
      const score = -(dir.x * d.x + dir.y * d.y) + gap / tol
      if (best === undefined || score < best.score) best = { piece, atStart, gap, score }
    }
    return best
  }
  const weld = (gap: number) => {
    if (gap > SAME) {
      stats.welds++
      stats.largestGap = Math.max(stats.largestGap, gap)
    }
  }
  for (let k = 0; k < open.length; k++) {
    if (used[k]) continue
    used[k] = true
    let segs: Seg[] = [...open[k]!.segs]
    let sampled = open[k]!.sampled === true
    // forward from the end
    for (;;) {
      const last = segs[segs.length - 1]!
      const n = next(segEnd(last), direction(last, 1))
      if (n === undefined) break
      used[n.piece] = true
      weld(n.gap)
      const p = open[n.piece]!
      sampled ||= p.sampled === true
      segs = segs.concat(n.atStart ? p.segs : reversed(p.segs))
    }
    // backward from the start (unless the chain already closed on itself)
    const ring = () => dist(segEnd(segs[segs.length - 1]!), segStart(segs[0]!)) <= tol
    for (; !(segs.length >= 2 && ring());) {
      const first = segs[0]!
      const d = direction(first, 0)
      const n = next(segStart(first), { x: -d.x, y: -d.y })
      if (n === undefined) break
      used[n.piece] = true
      weld(n.gap)
      const p = open[n.piece]!
      sampled ||= p.sampled === true
      // the piece must end at our start: reversed when its start is the one that meets
      segs = (n.atStart ? reversed(p.segs) : [...p.segs]).concat(segs)
    }
    const gap = dist(segEnd(segs[segs.length - 1]!), segStart(segs[0]!))
    const closed = segs.length >= 2 && gap <= tol
    if (closed) weld(gap)
    else if (segs.length >= 2 && gap <= 10 * tol) stats.nearlyClosed++
    out.push({ segs, closed, sampled })
  }
  return out
}

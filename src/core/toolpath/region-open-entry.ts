/**
 * Stock and part PF7: the entry of an adaptive pocket opened into the waste at its part frame
 * (PF3). The reach band is too narrow for an entry (a helix never fits, and its tool-centre
 * region reaches only r √½ past the frame), so the entry gets a **pad** of its own in the waste
 * (PFQ6 (b): all of the waste may be used): a line parallel to the frame's side the pocket opens
 * on, R + the allowance (and a little) outside it, along the opening, D to `RAMP_MAX` D long.
 * The roughing's region is the open region and the pad's slot (the line grown by R + the
 * allowance), so its tool-centre region holds the line; the walls keep the open region's.
 * - **From outside the stock:** a line at least R past the stock's edge: a plunge in the air at
 *   its end.
 * - **From the waste:** a ramp at the ramp angle along the line, back and forth, then once along
 *   it at the level (its floor flat); with the entry Plunge, a plunge at one end and a cut along
 *   it.
 * The tool's disc stays at least the allowance outside the frame, so the entry never cuts the
 * part. What it sweeps (and the air past the stock) seeds the level (SM-8's generator from a
 * seed); the first pass starts where it ended, back along the line, with the material on its
 * cutting side.
 * DF931: a pocket open at the stock's edge passes the stock face as its frame: every line lies
 * past the edge, so it is always entered from outside.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf7,
 * docs/plans/proposal-stock-and-part.md#open-at-the-stock-edge-df931
 *
 * Pure, headless; the 2D port is passed in.
 */
import type { Vec2 } from '../geometry/model'
import { arc, line, type Region, type RegionPiece } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { FaceRect } from '../geometry/open-sides'
import { Ok, type AppResult } from '../../shared/result'
import { flattenLoop } from './region-adaptive'

/**
 * The rectangles an open adaptive pocket enters by (face frame): the part frame (its sides open
 * into the waste), the stock face (past it: air) and the other parts' frames (kept out).
 */
export interface OpenEntryFrame {
  readonly frame: FaceRect
  readonly stock: FaceRect
  readonly others?: readonly FaceRect[]
}

/**
 * How a level is entered (tool-centre positions, face frame): along the line from `a` to `b`
 * (a ramp, or a plunge at `a` and a cut to `b`), or a plunge at `b` in the air (`outside`). The
 * tool ends at `b`; the first pass heads back towards `a`.
 */
export interface OpenEntry {
  readonly kind: 'ramp' | 'plunge'
  readonly a: Vec2
  readonly b: Vec2
  /** The line lies at least R past the stock's edge: a plunge at `b` in the air. */
  readonly outside: boolean
}

/** The line lies this share of D farther out than R + the allowance (its slot inside the pad). */
export const PAD_SHARE = 0.02
/** The line is at least D and at most this many D long. */
export const RAMP_MAX = 2

type Rect = readonly [x0: number, y0: number, x1: number, y1: number]
const lo = (r: Rect, k: 0 | 1): number => (k === 0 ? r[0] : r[1])
const hi = (r: Rect, k: 0 | 1): number => (k === 0 ? r[2] : r[3])
const rectOf = (r: FaceRect): Rect => {
  const [x, y] = r.at ?? [0, 0]
  return [x, y, x + r.length, y + r.width]
}

/** The stadium round the line a–b of radius r (a disc when a = b). */
function stadium(port: Region2dPort, a: Vec2, b: Vec2, r: number): AppResult<Region> {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1])
  if (L < 1e-9) {
    const s: Vec2 = [a[0] + r, a[1]]
    return port.normalise([{ elements: [arc(s, s, a, true)] }])
  }
  const n: Vec2 = [(-(b[1] - a[1]) / L) * r, ((b[0] - a[0]) / L) * r]
  const a0: Vec2 = [a[0] - n[0], a[1] - n[1]]
  const b0: Vec2 = [b[0] - n[0], b[1] - n[1]]
  const b1: Vec2 = [b[0] + n[0], b[1] + n[1]]
  const a1: Vec2 = [a[0] + n[0], a[1] + n[1]]
  return port.normalise([
    { elements: [line(a0, b0), arc(b0, b1, b, true), line(b1, a1), arc(a1, a0, a, true)] },
  ])
}

/** Per side's `k`: the axis across it (its normal's) and along it. */
const axes = (k: 0 | 1): { across: 0 | 1; along: 0 | 1 } =>
  k === 0 ? { across: 0, along: 1 } : { across: 1, along: 0 }

const overlaps = (r: Rect, s: Rect): boolean =>
  r[0] < s[2] && r[2] > s[0] && r[1] < s[3] && r[3] > s[1]

/**
 * The entry and its pad of a pocket opened into the waste, from `centres` (the open region's
 * tool-centre region, R + the allowance in): on the frame's side with the widest opening (its
 * tool-centre region past that side, measured along it), the first side of equals in the order
 * left, right, front, back; undefined when nothing opens past a side or every pad meets another
 * part's frame. `climb`: the passes' direction (the first pass keeps the material on its
 * cutting side); `plunge`: the pass's entry is Plunge.
 */
export function openPad(
  centres: Region,
  o: OpenEntryFrame & {
    readonly radius: number
    readonly allowance: number
    readonly climb: boolean
    readonly plunge: boolean
  },
): { readonly entry: OpenEntry; readonly pad: { a: Vec2; b: Vec2; radius: number } } | undefined {
  const R = o.radius
  const D = 2 * R
  const f = rectOf(o.frame)
  const st = rectOf(o.stock)
  const points = centres.pieces.flatMap((p) =>
    [p.outer, ...p.holes].flatMap((l) => flattenLoop(l, 0.01)),
  )
  const reach = R + o.allowance
  const dist = reach + PAD_SHARE * D
  // per side: its outward normal, the axis along it, the side's coordinate
  const sides = [
    { n: [-1, 0], k: 0, at: f[0] },
    { n: [1, 0], k: 0, at: f[2] },
    { n: [0, -1], k: 1, at: f[1] },
    { n: [0, 1], k: 1, at: f[3] },
  ] as const
  const found: { side: (typeof sides)[number]; lo: number; hi: number }[] = []
  for (const side of sides) {
    const { across, along } = axes(side.k)
    const n = side.n[across]
    let min = Infinity
    let max = -Infinity
    for (const p of points) {
      // past the side, and beside it (not past a corner of the frame)
      if ((p[across] - side.at) * n <= 1e-6) continue
      const s = p[along]
      if (s < lo(f, along) || s > hi(f, along)) continue
      min = Math.min(min, s)
      max = Math.max(max, s)
    }
    if (max > min) found.push({ side, lo: min, hi: max })
  }
  found.sort((x, y) => y.hi - y.lo - (x.hi - x.lo))
  for (const { side, lo: from, hi: to } of found) {
    const { across } = axes(side.k)
    const L = Math.min(RAMP_MAX * D, Math.max(D, to - from))
    const mid = (from + to) / 2
    const n = side.n[across]
    // the stock's edge within R past the line: the line moved out into the air (a plunge there)
    const edge = n < 0 ? lo(st, across) : hi(st, across)
    const inAir = (edge - side.at) * n + R + PAD_SHARE * D
    const outside = inAir <= dist + R
    const out = outside ? Math.max(dist, inAir) : dist
    const c = side.at + n * out
    const at = (s: number): Vec2 => (across === 0 ? [c, s] : [s, c])
    let a = at(mid - L / 2)
    let b = at(mid + L / 2)
    // the first pass runs from b back to a with the material (towards the frame) on its cutting
    // side: right of the travel for climb, left for conventional
    const h: Vec2 = [a[0] - b[0], a[1] - b[1]]
    const cut: Vec2 = o.climb ? [h[1], -h[0]] : [-h[1], h[0]]
    if (cut[0] * -side.n[0] + cut[1] * -side.n[1] < 0) [a, b] = [b, a]
    const padR = out
    // the pad runs the opening's length (the band's ends lie inside it), and the line's
    const pa = at(Math.min(from, mid - L / 2))
    const pb = at(Math.max(to, mid + L / 2))
    const box: Rect = [
      Math.min(pa[0], pb[0]) - padR,
      Math.min(pa[1], pb[1]) - padR,
      Math.max(pa[0], pb[0]) + padR,
      Math.max(pa[1], pb[1]) + padR,
    ]
    if ((o.others ?? []).some((r) => overlaps(box, rectOf(r)))) continue
    return {
      entry: { kind: o.plunge || outside ? 'plunge' : 'ramp', a, b, outside },
      pad: { a: pa, b: pb, radius: padR },
    }
  }
  return undefined
}

/** The pad's region (the line's slot, R + the allowance and a little wide). */
export function padRegion(
  port: Region2dPort,
  pad: { readonly a: Vec2; readonly b: Vec2; readonly radius: number },
): AppResult<Region> {
  return stadium(port, pad.a, pad.b, pad.radius)
}

/** Where the tool stands after the entry (at the level). */
export function entryEnd(e: OpenEntry): Vec2 {
  return e.b
}

/** The first pass's heading after the entry (rad): back along its line. */
export function entryHeading(e: OpenEntry): number {
  return Math.atan2(e.a[1] - e.b[1], e.a[0] - e.b[0])
}

/** The area the entry's tool sweeps (its line's slot; a plunge in the air: its disc). */
export function entrySwept(port: Region2dPort, e: OpenEntry, R: number): AppResult<Region> {
  return e.outside ? stadium(port, e.b, e.b, R) : stadium(port, e.a, e.b, R)
}

/**
 * The air past the stock's edge round `piece` (face frame): its box grown by `grow`, less the
 * stock face. Empty when the box lies on the stock.
 */
export function airAround(
  port: Region2dPort,
  pieces: readonly RegionPiece[],
  stock: FaceRect,
  grow: number,
): AppResult<Region> {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const p of pieces)
    for (const q of [p.outer, ...p.holes].flatMap((l) => flattenLoop(l, 0.01))) {
      x0 = Math.min(x0, q[0])
      y0 = Math.min(y0, q[1])
      x1 = Math.max(x1, q[0])
      y1 = Math.max(y1, q[1])
    }
  const s = rectOf(stock)
  if (!(x0 <= x1)) return Ok({ pieces: [] })
  ;[x0, y0, x1, y1] = [x0 - grow, y0 - grow, x1 + grow, y1 + grow]
  if (x0 >= s[0] && y0 >= s[1] && x1 <= s[2] && y1 <= s[3]) return Ok({ pieces: [] })
  const box = (r: Rect) =>
    port.normalise([
      {
        elements: [
          line([r[0], r[1]], [r[2], r[1]]),
          line([r[2], r[1]], [r[2], r[3]]),
          line([r[2], r[3]], [r[0], r[3]]),
          line([r[0], r[3]], [r[0], r[1]]),
        ],
      },
    ])
  return box([x0, y0, x1, y1]).andThen((b) => box(s).andThen((st) => port.difference(b, st)))
}

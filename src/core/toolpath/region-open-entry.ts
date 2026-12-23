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
import { arc, line, regionLoops, type Region, type RegionPiece } from '../geometry/2d/model'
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
/**
 * DF1091: an entry in the air starts this many R before the opening's end the passes come from:
 * the first passes are then turned along the opening where the material begins, and leave no
 * scrap at that end (measured 0–1 R: proposal-side-entry.md#where-the-passes-start-df1091).
 */
const START_BEYOND = 0.75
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

/** A side of the frame (its outward normal, the axis across it, its coordinate) the region opens past. */
interface Side {
  readonly n: readonly [number, number]
  readonly k: 0 | 1
  readonly at: number
}

/**
 * The stretch of `side` (between `from` and `to` along it: not past a corner of the frame) the
 * loops reach past it: their edges clipped there, so an opening over a corner counts up to it.
 */
function openAlong(
  loops: readonly (readonly Vec2[])[],
  side: Side,
  from: number,
  to: number,
): readonly [number, number] | undefined {
  const { across, along } = axes(side.k)
  const n = side.n[across]
  let min = Infinity
  let max = -Infinity
  for (const l of loops)
    for (const [k, p] of l.entries()) {
      const q = l[(k + 1) % l.length]!
      // the part u0..u1 of the edge past the side and beside it
      let u0 = 0
      let u1 = 1
      const keep = (a: number, b: number) => {
        if (a < 0 && b < 0) u1 = -1
        else if (a < 0) u0 = Math.max(u0, a / (a - b))
        else if (b < 0) u1 = Math.min(u1, a / (a - b))
      }
      keep((p[across] - side.at) * n - 1e-6, (q[across] - side.at) * n - 1e-6)
      keep(p[along] - from, q[along] - from)
      keep(to - p[along], to - q[along])
      if (u0 > u1) continue
      for (const u of [u0, u1]) {
        const s = p[along] + u * (q[along] - p[along])
        min = Math.min(min, s)
        max = Math.max(max, s)
      }
    }
  return max > min ? [min, max] : undefined
}

const overlaps = (r: Rect, s: Rect): boolean =>
  r[0] < s[2] && r[2] > s[0] && r[1] < s[3] && r[3] > s[1]

/**
 * The entry and its pad of a pocket opened into the waste, from `centres` (the open region's
 * tool-centre region, R + the allowance in): on the frame's side with the widest opening (its
 * tool-centre region past that side, measured along it), the first side of equals in the order
 * left, right, front, back; DF1091: where that opening runs on round corners of the frame, on the
 * side the passes come from, at the opening's end there; undefined when nothing opens past a side or every pad meets another
 * part's frame. `climb`: the passes' direction (the first pass keeps the material on its
 * cutting side); `plunge`: the pass's entry is Plunge.
 */
export function openPad(
  port: Region2dPort,
  centres: Region,
  o: OpenEntryFrame & {
    readonly radius: number
    readonly allowance: number
    readonly climb: boolean
    readonly plunge: boolean
    /** DF933: the workholding with its margin (face frame): no pad where it stands. */
    readonly held?: Region | undefined
  },
): { readonly entry: OpenEntry; readonly pad: { a: Vec2; b: Vec2; radius: number } } | undefined {
  const R = o.radius
  const D = 2 * R
  const f = rectOf(o.frame)
  const st = rectOf(o.stock)
  const loops = centres.pieces.flatMap((p) =>
    [p.outer, ...p.holes].map((l) => flattenLoop(l, 0.01)),
  )
  const reach = R + o.allowance
  const dist = reach + PAD_SHARE * D
  // per side, in the order a climb pass (the material on its right) runs along them: its outward
  // normal, the axis along it, the side's coordinate
  const sides = [
    { n: [-1, 0], k: 0, at: f[0] },
    { n: [0, 1], k: 1, at: f[3] },
    { n: [1, 0], k: 0, at: f[2] },
    { n: [0, -1], k: 1, at: f[1] },
  ] as const
  /** The way (±1 along its axis) the first pass runs on a side. */
  const wayOf = (side: (typeof sides)[number]): 1 | -1 => {
    const right = side.k === 0 ? -side.n[0] : side.n[1]
    return right > 0 === o.climb ? 1 : -1
  }
  interface Opening {
    readonly side: (typeof sides)[number]
    readonly lo: number
    readonly hi: number
  }
  const found: Opening[] = []
  for (const side of sides) {
    const { along } = axes(side.k)
    const range = openAlong(loops, side, lo(f, along), hi(f, along))
    if (range !== undefined && range[1] - range[0] > 1e-6)
      found.push({ side, lo: range[0], hi: range[1] })
  }
  // the widest first; of equals left, right, front, back
  const rank = (x: Opening) => 2 * x.side.k + (x.side.n[x.side.k] > 0 ? 1 : 0)
  found.sort((x, y) => {
    const d = y.hi - y.lo - (x.hi - x.lo)
    return Math.abs(d) > 1e-6 ? d : rank(x) - rank(y)
  })
  /**
   * DF1091: where the passes along `x` come from: the side before it round a corner of the frame
   * the opening runs over, as far back as it goes (all round: `x` itself).
   */
  const upstream = (x: Opening): Opening => {
    let at = x
    for (;;) {
      const { along } = axes(at.side.k)
      const w = wayOf(at.side)
      if (w > 0 ? at.lo > lo(f, along) + 1e-6 : at.hi < hi(f, along) - 1e-6) return at
      const k = sides.indexOf(at.side)
      const before = sides[(k + (o.climb ? 3 : 1)) % 4]!
      const y = found.find((q) => q.side === before)
      if (y === undefined || y === x) return y === undefined ? at : x
      const end = axes(before.k).along
      if (wayOf(before) > 0 ? y.hi < hi(f, end) - 1e-6 : y.lo > lo(f, end) + 1e-6) return at
      at = y
    }
  }
  const order = [...new Set(found.flatMap((x) => [upstream(x), x]))]
  for (const { side, lo: low, hi: high } of order) {
    const { across } = axes(side.k)
    const n = side.n[across]
    // the stock's edge within R past the line: the line moved out into the air (a plunge there)
    const edge = n < 0 ? lo(st, across) : hi(st, across)
    const inAir = (edge - side.at) * n + R + PAD_SHARE * D
    const outside = inAir <= dist + R
    const out = outside ? Math.max(dist, inAir) : dist
    const c = side.at + n * out
    const at = (s: number): Vec2 => (across === 0 ? [c, s] : [s, c])
    // the first pass runs from b back to a with the material (towards the frame) on its cutting
    // side: right of the travel for climb, left for conventional. DF1091: b at the opening's end
    // the passes come from (in the air a little before it), so they run its whole length: from
    // its middle, the stretch behind b was left to short passes across it
    const way = wayOf(side)
    const padR = out
    // DF933: the stretches of the opening beside the workholding, the widest first
    const free: readonly Span[] =
      o.held === undefined ? [[-Infinity, Infinity]] : freeAlong(port, o.held, side.k, c, padR)
    const stretches = free
      .map(([u, v]) => ({ u, v, from: Math.max(low, u), to: Math.min(high, v) }))
      .filter((x) => x.to - x.from > 1e-6 && x.v - x.u >= D)
      .sort((x, y) => y.to - y.from - (x.to - x.from))
    for (const { u, v, from, to } of stretches) {
      const L = Math.min(RAMP_MAX * D, Math.max(D, to - from))
      const mid = Math.min(Math.max((from + to) / 2, u + L / 2), v - L / 2)
      const beyond = outside ? START_BEYOND * R : 0
      const start =
        way > 0
          ? Math.max(u, Math.min(mid - L / 2, from - beyond))
          : Math.min(v, Math.max(mid + L / 2, to + beyond))
      const b = at(start)
      const a = at(start + way * L)
      // the pad runs the opening's length (the band's ends lie inside it), and the line's
      const pa = at(Math.min(from, mid - L / 2, start))
      const pb = at(Math.max(to, mid + L / 2, start))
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
  }
  return undefined
}

type Span = readonly [from: number, to: number]

/**
 * DF933: the stretches of the line `c` across axis `k` along which a pad of radius `r` keeps off
 * `held` (a 2D fault: none).
 */
function freeAlong(port: Region2dPort, held: Region, k: 0 | 1, c: number, r: number): Span[] {
  const { across, along } = axes(k)
  // a hair more than the radius: the flattened outline's chords
  const grown = port.offset(held, -(r + 0.02))
  if (grown.isErr()) return []
  const cuts = regionLoops(grown.unwrap())
    .flatMap((l) => {
      const pts = flattenLoop(l, 0.01)
      return pts.flatMap((q, i) => {
        const p = pts.at(i - 1)!
        if (p[across] > c === q[across] > c) return []
        const t = (c - p[across]) / (q[across] - p[across])
        return [p[along] + t * (q[along] - p[along])]
      })
    })
    .sort((x, y) => x - y)
  // even-odd: free before the first crossing, then every second stretch
  const ends = [-Infinity, ...cuts, Infinity]
  return ends.flatMap((u, i): Span[] => (i % 2 === 0 ? [[u, ends[i + 1]!]] : []))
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

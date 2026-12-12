/**
 * EB3b stock edges: a chamfer along a stock face's outline (`edgeOf` `stock.top` / `stock.bottom`),
 * whole or single sides. Pure, face frame (the face's rectangle [0, L] × [0, W]): the sides, where
 * the finished part still has the outline (`edge.stock.cuts`: a pocket, an outline profile, a
 * region facing take it off), and the stretches a bevel runs along. The toolpath
 * (`edge-chamfer.ts` `stockRuns`), the removal solid (`chamfer-solids.ts`) and the stale finding
 * (`edge-break.ts`) read it.
 * Doc: docs/plans/proposal-edge-finishes.md#stock-edges,
 * docs/plans/proposal-edge-finishes.md#implementation-eb3b
 */
import { regionLoops, type Loop, type Region } from './2d/model'
import { closestOnChains, regionContains } from './2d/measure'
import type { LoopChamferGeometry, StockClip, StockEdgeCut, Vec2 } from './model'
import { shapeOutline } from './outline'

type StockChamfer = Pick<LoopChamferGeometry, 'edge'>

/** The face's size (`u`, `v`) from the edge's rectangle. */
export function stockFaceSize(op: StockChamfer): {
  readonly length: number
  readonly width: number
} {
  const c = op.edge.shape.contour
  return c.kind === 'rectangle' ? { length: c.length, width: c.width } : { length: 0, width: 0 }
}

/**
 * Side `k` of the face rectangle counter-clockwise (the part on its left): its start, its unit
 * direction `d`, its outward normal `n` (into the air) and its length. 0 front (lowest v), 1 right
 * (highest u), 2 back, 3 left.
 */
export interface StockSide {
  readonly a: Vec2
  readonly d: Vec2
  readonly n: Vec2
  readonly length: number
}

export function stockSide(L: number, W: number, k: number): StockSide {
  switch (((k % 4) + 4) % 4) {
    case 0:
      return { a: [0, 0], d: [1, 0], n: [0, -1], length: L }
    case 1:
      return { a: [L, 0], d: [0, 1], n: [1, 0], length: W }
    case 2:
      return { a: [L, W], d: [-1, 0], n: [0, 1], length: L }
    default:
      return { a: [0, W], d: [0, -1], n: [-1, 0], length: W }
  }
}

/**
 * EB3c: vertical corner `k` of the face rectangle (the start of side k): 0 front-left, 1
 * front-right, 2 back-right, 3 back-left.
 */
export function stockCornerPoint(L: number, W: number, k: number): Vec2 {
  return stockSide(L, W, k).a
}

/** EB3c: the clip at vertical corner `k` (the start of side k), if a corner pocket clips it. */
export const stockClip = (op: StockChamfer, k: number): StockClip | undefined =>
  op.edge.stock?.clips?.find((c) => c.corner === ((k % 4) + 4) % 4)

/** EB3c: the setback of corner `k`'s clip along both its sides (0: unclipped). */
export const clipSize = (op: StockChamfer, k: number): number => stockClip(op, k)?.size ?? 0

/** The point at `s` along side `side`, `o` into the air. */
export const sidePoint = (side: StockSide, s: number, o = 0): Vec2 => [
  side.a[0] + side.d[0] * s + side.n[0] * o,
  side.a[1] + side.d[1] * s + side.n[1] * o,
]

/** The chosen sides, ascending (all four without `sides`). */
export function chosenStockSides(op: StockChamfer): number[] {
  const s = op.edge.stock?.sides
  return s === undefined ? [0, 1, 2, 3] : [...new Set(s)].sort((a, b) => a - b)
}

/** Distance within which an outline point on a cut's boundary still counts as the outline (mm). */
const ON_CUT = 1e-3

interface PreparedCut {
  readonly by: string
  readonly gone: 'inside' | 'outside'
  readonly region: Region
  readonly loops: Loop[]
}

function prepare(cuts: readonly StockEdgeCut[]): PreparedCut[] {
  const out: PreparedCut[] = []
  for (const c of cuts) {
    const o = shapeOutline(c.shape)
    if (o.kind !== 'region') continue
    out.push({ by: c.by, gone: c.gone, region: o.region, loops: regionLoops(o.region) })
  }
  return out
}

/** EB3c: the cut of `cuts` that takes face point `q` off in the finished part, if any. */
export const stockPointCutBy = (cuts: readonly StockEdgeCut[], q: Vec2): string | undefined =>
  goneBy(prepare(cuts), q)

/** The cut that takes the outline off at `q` (strictly inside / outside its shape), if any. */
function goneBy(cuts: readonly PreparedCut[], q: Vec2): string | undefined {
  for (const c of cuts) {
    const near = closestOnChains(c.loops, q)
    if (near !== undefined && near.distance <= ON_CUT) continue
    const inside = regionContains(c.region, q)
    if (inside === (c.gone === 'inside')) return c.by
  }
  return undefined
}

/** Sample spacing along a side when looking for where the outline survives (mm). */
const SAMPLE = 0.25

/**
 * The stretches [from, to] of [0, length] where `ok` holds: sampled every `SAMPLE`, each change
 * bisected to 1e-6 mm. Stretches shorter than 1e-6 mm are dropped.
 */
export function stretchesWhere(length: number, ok: (s: number) => boolean): [number, number][] {
  if (!(length > 0)) return []
  const n = Math.max(2, Math.ceil(length / SAMPLE))
  const out: [number, number][] = []
  let prev = ok(0)
  let start = prev ? 0 : undefined
  for (let k = 1; k <= n; k++) {
    const s = (length * k) / n
    const cur = ok(s)
    if (cur !== prev) {
      let a = (length * (k - 1)) / n
      let b = s
      while (b - a > 1e-6) {
        const m = (a + b) / 2
        if (ok(m) === prev) a = m
        else b = m
      }
      const at = (a + b) / 2
      if (cur) start = at
      else if (start !== undefined) {
        if (at - start > 1e-6) out.push([start, at])
        start = undefined
      }
    }
    prev = cur
  }
  if (start !== undefined && length - start > 1e-6) out.push([start, length])
  return out
}

/** A stretch of one side the bevel runs along: [from, to] along it from its start. */
export interface SideStretch {
  readonly side: number
  readonly from: number
  readonly to: number
}

/**
 * Where the chosen sides survive in the finished part (EB3b § Cut away later): per chosen side
 * its stretches outside every cut. Empty: the outline is gone (in the offcut of an outline
 * profile), the target is stale.
 */
export function stockEdgeLeft(op: StockChamfer): SideStretch[] {
  const { length: L, width: W } = stockFaceSize(op)
  const cuts = prepare(op.edge.stock?.cuts ?? [])
  const out: SideStretch[] = []
  for (const k of chosenStockSides(op)) {
    const side = stockSide(L, W, k)
    // EB3c: a clipped corner takes the side's end off (the outline runs across the corner)
    const lo = clipSize(op, k)
    const hi = side.length - clipSize(op, k + 1)
    if (!(hi - lo > 1e-6)) continue
    if (cuts.length === 0) {
      out.push({ side: k, from: lo, to: hi })
      continue
    }
    for (const [from, to] of stretchesWhere(
      hi - lo,
      (s) => goneBy(cuts, sidePoint(side, lo + s)) === undefined,
    ))
      out.push({ side: k, from: lo + from, to: lo + to })
  }
  return out
}

/** The first cut that takes a chosen side's outline off somewhere (the stale finding names it). */
export function stockEdgeCutBy(op: StockChamfer): string | undefined {
  const { length: L, width: W } = stockFaceSize(op)
  const cuts = prepare(op.edge.stock?.cuts ?? [])
  if (cuts.length === 0) return undefined
  for (const k of chosenStockSides(op)) {
    const side = stockSide(L, W, k)
    for (let i = 0; i <= 8; i++) {
      const by = goneBy(cuts, sidePoint(side, (side.length * i) / 8))
      if (by !== undefined) return by
    }
  }
  return undefined
}

/** The total length of `stretches` (mm). */
export const stretchLength = (stretches: readonly SideStretch[]): number =>
  stretches.reduce((s, x) => s + (x.to - x.from), 0)

/** A piece of a stock outline's run: a line, or an arc (radians, counter-clockwise positive). */
export type StockPiece =
  | { readonly kind: 'line'; readonly from: Vec2; readonly to: Vec2 }
  | {
      readonly kind: 'arc'
      readonly center: Vec2
      readonly radius: number
      readonly start: number
      readonly sweep: number
    }

/** One open (or, the whole outline, closed) chain of a stock outline's ring, counter-clockwise. */
export interface StockChain {
  readonly segs: StockPiece[]
  readonly closed: boolean
}

/** tan(22.5°): how far an inward offset trims the lines at a clip's 45° turn. */
const TAN_EIGHTH = Math.tan(Math.PI / 8)

/**
 * EB3b, EB3c: the chains of a stock outline's ring `o` into the air (negative: into the material),
 * counter-clockwise round the face (the part on the left): along each chosen side's stretches
 * where the outline survives (`stockEdgeLeft`). Two stretches meeting at a corner are one chain
 * round it: an unclipped corner by an arc about it (o > 0) or the sides' trimmed lines (o <= 0:
 * the sharp mitre); EB3c a clipped corner along its clip (a 45° cut: its line between two 45°
 * turns, each as the unclipped corner's; a fillet's arc about its centre, radius size + o). A
 * stretch ending at a corner whose neighbour is not cut runs straight on past it by `runOut`
 * into the air (past a clip from where the clip starts). The four whole sides are one closed
 * ring. The toolpath (`stockRuns`) and the removal solid share it.
 */
export function stockChains(op: StockChamfer, o: number, runOut: number): StockChain[] {
  const { length: L, width: W } = stockFaceSize(op)
  const left = stockEdgeLeft(op)
  const E = 1e-6
  const lo = (k: number) => clipSize(op, k)
  const hi = (k: number) => stockSide(L, W, k).length - clipSize(op, k + 1)
  const atStart = (x: SideStretch) => x.from <= lo(x.side) + E
  const atEnd = (x: SideStretch) => x.to >= hi(x.side) - E
  // whether stretch x's start meets the previous side's stretch at their corner
  const joinsPrev = (x: SideStretch) =>
    atStart(x) && left.some((y) => y.side === (x.side + 3) % 4 && atEnd(y))
  const closed = left.length === 4 && left.every((x) => atStart(x) && atEnd(x))
  const chains: SideStretch[][] = []
  if (closed) chains.push(left)
  else {
    const first = left.findIndex((x) => !joinsPrev(x))
    const order = first < 0 ? left : [...left.slice(first), ...left.slice(0, first)]
    for (const x of order) {
      if (chains.length > 0 && joinsPrev(x)) chains.at(-1)!.push(x)
      else chains.push([x])
    }
  }
  // how far a joined side's ring runs past its clip's start (k: the corner; negative: short of it)
  const trim = (k: number): number => {
    const clip = stockClip(op, k)
    if (clip === undefined || (clip.round === true && clip.size + o <= 0)) return Math.min(o, 0)
    if (clip.round === true) return 0
    return o < 0 ? o * TAN_EIGHTH : 0
  }
  const out: StockChain[] = []
  for (const chain of chains) {
    const segs: StockPiece[] = []
    chain.forEach((x, i) => {
      const side = stockSide(L, W, x.side)
      const joinedIn = closed || i > 0
      const joinedOut = closed || i < chain.length - 1
      const from = joinedIn ? lo(x.side) - trim(x.side) : atStart(x) ? lo(x.side) - runOut : x.from
      const to = joinedOut ? hi(x.side) + trim(x.side + 1) : atEnd(x) ? hi(x.side) + runOut : x.to
      if (to - from > 1e-9)
        segs.push({ kind: 'line', from: sidePoint(side, from, o), to: sidePoint(side, to, o) })
      if (joinedOut) segs.push(...cornerPieces(op, L, W, x.side + 1, o))
    })
    if (segs.length > 0) out.push({ segs, closed })
  }
  return out
}

/**
 * The ring `o` round corner `k` from side k - 1 to side k, counter-clockwise (the part on the
 * left): unclipped, an arc about the corner for o > 0 (nothing for o <= 0: the trimmed lines
 * meet); EB3c a 45° cut, its line with an arc about each end for o > 0; a fillet, its arc.
 */
function cornerPieces(op: StockChamfer, L: number, W: number, k: number, o: number): StockPiece[] {
  const prev = stockSide(L, W, k - 1)
  const next = stockSide(L, W, k)
  const clip = stockClip(op, k)
  const angle = (n: Vec2) => Math.atan2(n[1], n[0])
  if (clip === undefined || (clip.round === true && clip.size + o <= 0))
    return o > 1e-9
      ? [
          {
            kind: 'arc',
            center: sidePoint(prev, prev.length),
            radius: o,
            start: angle(prev.n),
            sweep: Math.PI / 2,
          },
        ]
      : []
  const c = clip.size
  if (clip.round === true) {
    const corner = next.a
    const center: Vec2 = [
      corner[0] - prev.d[0] * c + next.d[0] * c,
      corner[1] - prev.d[1] * c + next.d[1] * c,
    ]
    return [{ kind: 'arc', center, radius: c + o, start: angle(prev.n), sweep: Math.PI / 2 }]
  }
  const v1 = sidePoint(prev, prev.length - c)
  const v2 = sidePoint(next, c)
  const len = Math.hypot(v2[0] - v1[0], v2[1] - v1[1])
  const dd: Vec2 = [(v2[0] - v1[0]) / len, (v2[1] - v1[1]) / len]
  const nd: Vec2 = [(prev.n[0] + next.n[0]) / Math.SQRT2, (prev.n[1] + next.n[1]) / Math.SQRT2]
  const t = o < 0 ? -o * TAN_EIGHTH : 0
  const at = (v: Vec2, s: number): Vec2 => [
    v[0] + nd[0] * o + dd[0] * s,
    v[1] + nd[1] * o + dd[1] * s,
  ]
  const out: StockPiece[] = []
  if (o > 1e-9)
    out.push({ kind: 'arc', center: v1, radius: o, start: angle(prev.n), sweep: Math.PI / 4 })
  if (len - 2 * t > 1e-9) out.push({ kind: 'line', from: at(v1, t), to: at(v2, -t) })
  if (o > 1e-9)
    out.push({ kind: 'arc', center: v2, radius: o, start: angle(nd), sweep: Math.PI / 4 })
  return out
}

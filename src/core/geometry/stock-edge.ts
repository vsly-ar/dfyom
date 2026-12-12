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
import type { LoopChamferGeometry, StockEdgeCut, Vec2 } from './model'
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
    if (cuts.length === 0) {
      if (side.length > 0) out.push({ side: k, from: 0, to: side.length })
      continue
    }
    for (const [from, to] of stretchesWhere(
      side.length,
      (s) => goneBy(cuts, sidePoint(side, s)) === undefined,
    ))
      out.push({ side: k, from, to })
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

/**
 * The region stack (stock model SM-7, Q195 option 3): what is known to be cleared in one setup
 * frame, as layers – a region with no material from depth `top` down to depth `bottom` (mm below
 * the frame's stock face) – and the readers the material bands (P1, DF61) take from it: the depth
 * the layers clear over a whole target (`stackClearedDepth`), the best partial coverage of a pocket
 * (`stackPartialCover`) and the view itself, the region cleared down to a depth (`stackRegion`).
 * The layers are the design's claims (`materialBands`' clearings: facings, pockets, blind
 * profiles, openings, as-cut removals) and, with a truth (`RegionStackSource`, implemented over a
 * `StockQuery` in `src/core/stock/region-stack.ts`), the truth's contours; claims the truth refutes
 * are dropped. Without a source the stack is the claims alone: P1 as before, byte for byte.
 * Doc: docs/architecture/stock-model.md#the-region-stack-sm-7
 *
 * Pure; regions need the 2D port.
 */
import type { Region2dPort } from './2d/port'
import { chainBounds, regionArea, type Region } from './2d/model'
import type { PartialCover } from './through-depth'
import { EPSILON, type OperationGeometry } from './model'

/** Uncovered slot area that still counts as covered (mm²): boolean slivers along shared edges. */
export const COVER_AREA = 1e-3
/** Uncovered area (mm²) told from the boxes alone: far above what a boolean's rounding can add. */
const SURE_AREA = 1

/**
 * One layer of the stack: no material over `region` (the whole face: `'face'`; computed on first
 * use, undefined when the port fails: it then counts nowhere) from depth `top` down to `bottom`
 * (mm below the frame's stock face).
 */
export interface RegionLayer {
  readonly id: string
  readonly top: number
  readonly bottom: number
  readonly region: 'face' | (() => Region | undefined)
  /** Where it comes from (absent: a claim). */
  readonly source?: 'claim' | 'truth'
  /**
   * What a run cut (an earlier run's truth, counted down to its floor less the rework margin,
   * DF246); claims say so by their id in the as-cut set instead.
   */
  readonly asCut?: true
}

/** Whether `layer` stands for what a run cut (DF135 C4, DF246): by its flag or its claim's id. */
export const isAsCutLayer = (layer: RegionLayer, asCut?: ReadonlySet<string>): boolean =>
  layer.asCut === true || asCut?.has(layer.id) === true

/**
 * What a truth adds to the claims of one cut (SM-7): `layers` (the truth's contours at the depths
 * asked) and `refuted` (ids of the claims the truth contradicts: material where they say cleared).
 */
export interface StackFromTruth {
  readonly layers: readonly RegionLayer[]
  readonly refuted: ReadonlySet<string>
}

/**
 * A truth for the stack (SM-7): given a cut, the claims of its own direction (its face frame) and
 * the depths its bands are read at, what the truth before it adds and refutes. Undefined: no truth
 * for this cut (the claims alone).
 */
export type RegionStackSource = (
  op: OperationGeometry,
  claims: readonly RegionLayer[],
  depths: readonly number[],
) => StackFromTruth | undefined

/** The claims with the truth's verdict: refuted claims out, the truth's layers in. */
export function stackLayers(
  claims: readonly RegionLayer[],
  truth: StackFromTruth | undefined,
): RegionLayer[] {
  if (truth === undefined) return [...claims]
  return [...claims.filter((c) => !truth.refuted.has(c.id)), ...truth.layers]
}

/**
 * Whether much more of `target` than `COVER_AREA` surely lies outside `region`: more area than the
 * two boxes share. In a plan of many copies nearly every pair of cuts is apart, and is told so
 * without a boolean (DF1512).
 */
function sticksOut(target: Region, region: Region): boolean {
  const box = (r: Region) => chainBounds(r.pieces.flatMap((p) => p.outer.elements))
  const [a, b] = [box(target), box(region)]
  if (a === undefined || b === undefined) return false
  const shared = ([0, 1] as const).map((k) =>
    Math.max(0, Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k])),
  )
  return regionArea(target) - shared[0]! * shared[1]! > SURE_AREA
}

/**
 * Depth below the stock face of the clearings' direction (mm) to which `layers` (machined
 * earlier) clear the whole `target`: a facing from the face, a pocket only where its `on` level
 * is already cleared (stacked pockets add up), a blind profile or opening from the face, each only
 * when its region covers the target (less than `COVER_AREA` uncovered).
 */
export function stackClearedDepth(
  layers: readonly RegionLayer[],
  target: () => Region | undefined,
  port: Region2dPort | undefined,
): number {
  const memo = new Map<string, boolean>()
  const covered = (c: RegionLayer): boolean => {
    if (c.region === 'face') return true
    let v = memo.get(c.id)
    if (v === undefined) {
      const t = target()
      const r = c.region()
      v =
        t !== undefined &&
        r !== undefined &&
        port !== undefined &&
        !sticksOut(t, r) &&
        port.difference(t, r).mapOr(false, (left) => regionArea(left) <= COVER_AREA)
      memo.set(c.id, v)
    }
    return v
  }
  let depth = 0
  for (let changed = true; changed;) {
    changed = false
    for (const c of layers) {
      if (c.bottom <= depth + EPSILON || c.top > depth + EPSILON || !covered(c)) continue
      depth = c.bottom
      changed = true
    }
  }
  return depth
}

/**
 * DF953: the deepest level (mm below the stock face) to which `layers` clear any part of `target`,
 * chained as `stackClearedDepth`; a layer whose region the port failed on counts nowhere.
 */
export function stackTouchedDepth(
  layers: readonly RegionLayer[],
  target: Region,
  port: Region2dPort,
): number {
  const touched = layers.filter((c) => {
    if (c.region === 'face') return true
    const r = c.region()
    return (
      r !== undefined &&
      port.intersect(target, r).mapOr(false, (both) => regionArea(both) > COVER_AREA)
    )
  })
  let depth = 0
  for (let changed = true; changed;) {
    changed = false
    for (const c of touched) {
      if (c.bottom <= depth + EPSILON || c.top > depth + EPSILON) continue
      depth = c.bottom
      changed = true
    }
  }
  return depth
}

/** Area changes below this (mm²) end the partial-coverage iteration. */
const AREA_STABLE = 1e-6

/**
 * The deepest worthwhile partial coverage of `target` by `layers` (depths below the face), below
 * `from` (where the cut's material begins over its whole region) and not below `floor`: per
 * clearing the part of the target it clears (its region where the material above its own top is
 * already cleared – everywhere down to `whole`, the depth cleared over the whole target – the
 * least fixed point, so stacked pockets chain as in `clearedDepth`), then the
 * level L whose cleared part saves the most volume, (L − from) × area. Undefined without one.
 */
export function stackPartialCover(
  port: Region2dPort,
  layers: readonly RegionLayer[],
  target: Region,
  from: number,
  whole: number,
  floor: number,
  asCut?: ReadonlySet<string>,
): PartialCover | undefined {
  const shaped = layers
    .filter((c): c is RegionLayer & { region: () => Region | undefined } => c.region !== 'face')
    .sort((a, b) => a.top - b.top)
  const levels = [
    ...new Set(shaped.map((c) => Math.min(c.bottom, floor)).filter((L) => L > from + EPSILON)),
  ]
  if (levels.length === 0) return undefined
  const ok = <T>(r: { isOk(): boolean; unwrap(): T }): T | undefined =>
    r.isOk() ? r.unwrap() : undefined
  const own = new Map<RegionLayer, Region | undefined>()
  for (const c of shaped) {
    const r = c.region()
    own.set(c, r === undefined ? undefined : ok(port.intersect(r, target)))
  }
  const effective = new Map<RegionLayer, Region>()
  const union = (rs: readonly Region[]): Region | undefined => {
    let acc: Region | undefined
    for (const r of rs) {
      if (r.pieces.length === 0) continue
      acc = acc === undefined ? r : ok(port.union(acc, r))
      if (acc === undefined) return undefined
    }
    return acc ?? { pieces: [] }
  }
  const support = (c: RegionLayer): Region | undefined => {
    if (c.top <= whole + EPSILON) return target
    return union(
      shaped
        .filter((q) => q !== c && q.bottom >= c.top - EPSILON)
        .map((q) => effective.get(q))
        .filter((r): r is Region => r !== undefined),
    )
  }
  let total = -1
  for (let round = 0; round <= shaped.length; round++) {
    for (const c of shaped) {
      const o = own.get(c)
      const s = o === undefined ? undefined : support(c)
      const e = o === undefined || s === undefined ? undefined : ok(port.intersect(o, s))
      if (e === undefined) effective.delete(c)
      else effective.set(c, e)
    }
    const next = [...effective.values()].reduce((a, r) => a + regionArea(r), 0)
    if (Math.abs(next - total) <= AREA_STABLE) break
    total = next
  }
  let best: { score: number; cover: PartialCover } | undefined
  for (const L of levels) {
    const used = shaped.filter((q) => q.bottom >= L - EPSILON && effective.has(q))
    const region = union(used.map((q) => effective.get(q)!))
    if (region === undefined) continue
    const area = regionArea(region)
    if (area <= COVER_AREA) continue
    const score = (L - from) * area
    const recut = used.some((q) => isAsCutLayer(q, asCut))
    if (best === undefined || score > best.score)
      best = { score, cover: { level: -L, region, ...(recut ? { asCut: true as const } : {}) } }
  }
  return best?.cover
}

/**
 * The view (SM-7): the region where no material lies from the stack's face down to depth `bottom`
 * – the union of every layer that reaches `bottom`, each where the material above its own top is
 * cleared too (stacked layers chain as in `stackClearedDepth`) – within `within` (the face's
 * stock rectangle or a target). Undefined when the port fails.
 */
export function stackRegion(
  port: Region2dPort,
  layers: readonly RegionLayer[],
  bottom: number,
  within: Region,
): Region | undefined {
  const ok = <T>(r: { isOk(): boolean; unwrap(): T }): T | undefined =>
    r.isOk() ? r.unwrap() : undefined
  const memo = new Map<number, Region | undefined>()
  // the region cleared from the face down to depth d
  const clearedTo = (d: number, guard: number): Region | undefined => {
    if (d <= EPSILON) return within
    if (memo.has(d)) return memo.get(d)
    let acc: Region = { pieces: [] }
    for (const c of layers) {
      if (c.bottom < d - EPSILON || c.top >= d - EPSILON || guard > layers.length) continue
      const own = c.region === 'face' ? within : c.region()
      if (own === undefined) continue
      const above = clearedTo(c.top, guard + 1)
      if (above === undefined) return undefined
      const part = ok(port.intersect(own, above))
      if (part === undefined) return undefined
      if (part.pieces.length === 0) continue
      const next = acc.pieces.length === 0 ? part : ok(port.union(acc, part))
      if (next === undefined) return undefined
      acc = next
    }
    const out = acc.pieces.length === 0 ? acc : ok(port.intersect(acc, within))
    memo.set(d, out)
    return out
  }
  return clearedTo(bottom, 0)
}

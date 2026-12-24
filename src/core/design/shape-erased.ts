/**
 * DF1405: an `add` item of a shape that later `subtract` or `intersect` items take away whole, so
 * that nothing of it is in the shape. The items' regions are the ones the shape was resolved from.
 * Doc: docs/modes/design-v0.3.md#an-item-that-is-gone-df1405
 */
import type { Region2dPort } from '../geometry/2d/port'
import { elementPointAt, regionContains } from '../geometry/2d/measure'
import { chainBounds, regionArea, type Region } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import { foldOf, type FoldStep, type ResolvedShape } from './shape'
import { AREA_EPSILON } from './shape-items'

/** Item indexes (0-based): the one that is gone and the ones that take it away, in order. */
export interface ErasedItem {
  readonly item: number
  readonly by: readonly number[]
}

/** How far inside an item's edge (mm) it is looked for in the shape. */
const INSIDE = 0.01

/** Share of an item's area that rounding may leave of it. */
const RESIDUE = 1e-6

const known = new WeakMap<ResolvedShape, readonly ErasedItem[]>()

/** The items of a resolved shape that are gone; kept per resolved shape. */
export function erasedItems(port: Region2dPort, shape: ResolvedShape): readonly ErasedItem[] {
  const steps = foldOf(shape)
  if (steps === undefined || shape.kind !== 'region') return []
  let out = known.get(shape)
  if (out === undefined) {
    out = steps.flatMap((s, i) =>
      s.op === 'add' ? erased(port, s, steps.slice(i + 1), shape.region) : [],
    )
    known.set(shape, out)
  }
  return out
}

function erased(
  port: Region2dPort,
  own: FoldStep,
  later: readonly FoldStep[],
  shape: Region,
): ErasedItem[] {
  const removers = later.filter((s) => s.op !== 'add')
  if (removers.length === 0 || seenIn(own.region, shape)) return []
  const area = regionArea(own.region)
  const gone = (r: Region) => regionArea(r) <= Math.max(AREA_EPSILON, area * RESIDUE)
  const left = port.intersect(own.region, shape)
  if (left.isErr() || !gone(left.unwrap())) return []
  const without = (r: Region, s: FoldStep): Region => {
    if (apart(r, s.region)) return s.op === 'subtract' ? r : { pieces: [] }
    const cut = s.op === 'subtract' ? port.difference(r, s.region) : port.intersect(r, s.region)
    return cut.unwrapOr(r)
  }
  let rest = own.region
  const by: number[] = []
  for (const s of removers) {
    const next = without(rest, s)
    if (regionArea(rest) - regionArea(next) <= Math.max(AREA_EPSILON, area * RESIDUE)) continue
    // the one that takes all by itself is the one to name
    if (gone(without(own.region, s))) return [{ item: own.item, by: [s.item] }]
    by.push(s.item)
    rest = next
    if (gone(rest)) return [{ item: own.item, by }]
  }
  return []
}

/** Whether a point just inside the edge of `own` lies in `shape`: most items are found so. */
function seenIn(own: Region, shape: Region): boolean {
  return own.pieces.some((piece) =>
    piece.outer.elements.some((e) => {
      const { point, tangent } = elementPointAt(e, 0.5)
      // material lies left of an outer loop
      const p: Vec2 = [point[0] - tangent[1] * INSIDE, point[1] + tangent[0] * INSIDE]
      return regionContains(own, p) && regionContains(shape, p)
    }),
  )
}

function apart(a: Region, b: Region): boolean {
  const box = (r: Region) => chainBounds(r.pieces.flatMap((p) => p.outer.elements))
  const [p, q] = [box(a), box(b)]
  if (p === undefined || q === undefined) return true
  return [0, 1].some((k) => p.max[k]! < q.min[k]! || q.max[k]! < p.min[k]!)
}

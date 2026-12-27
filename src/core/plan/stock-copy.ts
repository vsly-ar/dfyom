/**
 * The plan's stock copy against its part's stock (hardening DF697). The part's stock snapshot is
 * replaced in place (its id kept), so the copies are compared by value, never by id.
 * Doc: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697
 *
 * `design.stock` is the part's stock as the plan took it, kept only once the plan's own copy was
 * updated from the library and so left it; absent = the copy is as taken. A change of the part's
 * stock is measured from there: an update of the copy alone is not the design's change, a new
 * stock in the design always is.
 */
import type { StockShape } from '../library/stock.dto'
import type { Issue } from '../../shared/errors/app-error'
import { Snapshot, type SnapshotDTO } from '../library/snapshot'
import { Stock } from '../library/stock'
import type { ProjectDoc, UnitSystem } from '../project/document'
import type { PlanDTO } from './plan.dto'
import { sameValue } from './same-value'
import { followStockSize } from './workholding/devices'

/** The plan's own stock copy, as it cuts. */
export const stockCopyOf = (plan: PlanDTO): SnapshotDTO | undefined =>
  plan.snapshots.find((s) => s.id === plan.design.part.stock)

/** The current stock snapshot of the plan's part; undefined when the part is gone. */
function partStock(plan: PlanDTO, doc: ProjectDoc): SnapshotDTO | undefined {
  const part = Object.hasOwn(doc.parts, plan.design.partId)
    ? doc.parts[plan.design.partId]
    : undefined
  return part !== undefined && Object.hasOwn(doc.snapshots, part.stock)
    ? doc.snapshots[part.stock]
    : undefined
}

/** The same values and library link (`takenAt` and the id say nothing about the block). */
const sameStock = (a: SnapshotDTO, b: SnapshotDTO): boolean =>
  a.libraryItemId === b.libraryItemId && sameValue(a.values, b.values)

/** Whether the part's stock is another one than the plan took: a rebuild takes it. */
export function partStockChanged(plan: PlanDTO, doc: ProjectDoc): boolean {
  const now = partStock(plan, doc)
  const taken = plan.design.stock ?? stockCopyOf(plan)
  return now !== undefined && (taken === undefined || !sameStock(taken, now))
}

/** How the plan's stock differs from its part's; sizes are length × width × thickness in mm. */
export interface StockDifference {
  /**
   * `changed`: the design has a new stock this plan does not have (it is stale). `planOnly`: the
   * plan's copy alone was updated from the library; the design still has the one it was made with.
   */
  readonly state: 'changed' | 'planOnly'
  readonly plan: readonly [number, number, number]
  readonly design: readonly [number, number, number]
  /** DF1532: the plan's and the design's shape, unless both are blocks. */
  readonly shapes?: readonly [StockShape, StockShape]
}

/** undefined when the plan cuts the part's stock (or the part is gone). */
export function stockDifference(plan: PlanDTO, doc: ProjectDoc): StockDifference | undefined {
  const now = partStock(plan, doc)
  const copy = stockCopyOf(plan)
  if (now === undefined || copy === undefined || sameValue(copy.values, now.values))
    return undefined
  const a = stockValues(copy)
  const b = stockValues(now)
  if (a === undefined || b === undefined) return undefined
  return {
    state: partStockChanged(plan, doc) ? 'changed' : 'planOnly',
    plan: sizeOf(a),
    design: sizeOf(b),
    ...(a.shape === 'block' && b.shape === 'block' ? {} : { shapes: [a.shape, b.shape] as const }),
  }
}

const sizeOf = (s: Stock): [number, number, number] => [
  s.length.canonical,
  s.width.canonical,
  s.thickness.canonical,
]

const stockValues = (dto: SnapshotDTO): Stock | undefined =>
  Snapshot.fromDTO(dto).mapOr<Stock | undefined>(undefined, (s) =>
    s.values instanceof Stock ? s.values : undefined,
  )

/**
 * Writes `next` as the stock copy of `plan` (a plain copy, changed in place) and lets what is
 * stored relative to the stock follow (`followStockSize`). The workholding issues the new size
 * makes: with any, the change must not be kept.
 */
export function replaceStockCopy(plan: PlanDTO, next: SnapshotDTO, units: UnitSystem): Issue[] {
  const old = stockCopyOf(plan)
  plan.snapshots =
    old === undefined
      ? [next, ...plan.snapshots]
      : plan.snapshots.map((s) => (s === old ? next : s))
  const from = old === undefined ? undefined : stockValues(old)
  const to = stockValues(next)
  return from === undefined || to === undefined ? [] : followStockSize(plan, from, to, units)
}

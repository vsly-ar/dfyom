/**
 * Validity of a plan's part against its own stock copy, and comparison by value.
 * Doc: docs/modes/plan-v0.1.md#implementation-task-213
 *
 * A plan's part was valid for the design's stock snapshot; the plan's stock copy may differ
 * (re-imported from the library), so re-imports and rebuilds re-check the part against it.
 */
import { Err, fail, type AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { enabledPart } from '../design/disabled'
import { partFromDTO, type Part } from '../design/operation'
import { shapeFacts } from '../design/placement'
import type { PartDTO } from '../design/part.dto'
import { partIssueText } from '../design/issue-text'
import { checkReferences } from '../design/surfaces'
import { checkOperations } from '../design/validate'
import type { LibraryItem } from '../library/library-item'
import { copiedValues, Snapshot, type SnapshotDTO } from '../library/snapshot'
import { Stock } from '../library/stock'
import type { ProjectDoc } from '../project/document'
import type { PlanDTO } from './plan.dto'
import { partStockChanged, replaceStockCopy } from './stock-copy'
import { reresolveCopy } from './workholding/devices'
import { currentMerged } from './plan-parts'

export { sameValue } from './same-value'

/**
 * References and constraints of a loaded part against a stock: with the 2D port the shape checks
 * that need the placed loop (`profileOneLoop`, `tabOutside`, `tabsOverlap`, `tabsFit`) run as in
 * the design (validate.ts `ShapeFacts`); without it they are skipped.
 */
export function checkPart(part: Part, stock: Stock, port?: Region2dPort): AppResult<void> {
  const ops = part.operations
  // SM-10c: operations on a user plane are planned in a tilted setup of their own
  return checkReferences(ops, stock, part.planes).andThen(() =>
    shapeFacts(ops, part.shapes, port).andThen((facts) =>
      checkOperations(ops, stock, undefined, facts, part.shapes, part.planes),
    ),
  )
}

/** The part's references and constraints against a stock copy (`model.invariant`, `design.referenced`). */
export function checkPartFits(
  part: PartDTO,
  stock: SnapshotDTO,
  where: string,
  port?: Region2dPort,
): AppResult<void> {
  const model = partFromDTO(part)
  if (model.isErr()) return Err(model.unwrapErr().withContext(where))
  const values = Snapshot.fromDTO(stock).map((s) => s.values)
  if (values.isErr()) return Err(values.unwrapErr().withContext(where))
  const s = values.unwrap()
  if (!(s instanceof Stock))
    return fail('input.malformed', 'the stock copy is not a stock', {
      where,
      data: { snapshotId: stock.id },
    })
  return checkPart(model.unwrap(), s, port).mapErr((e) => e.withContext(where))
}

/**
 * Why a part does not fit a stock copy: the readable text (items by name, fields in words, at most
 * three issues; DF43) and the failing fields as issue paths of the part for agents
 * (`operations.pocket1.depth`).
 */
export interface Blocker {
  readonly reason: string
  readonly fields: readonly string[]
}

function blockerOf(part: PartDTO, r: AppResult<void>): Blocker | undefined {
  if (r.isOk()) return undefined
  const e = r.unwrapErr()
  const issues = e.issues
  const more = issues.length > 3 ? ` (+ ${issues.length - 3} more)` : ''
  return {
    reason:
      issues.length === 0
        ? e.message
        : issues
            .slice(0, 3)
            .map((i) => partIssueText(part, i))
            .join('; ') + more,
    fields: issues.map((i) => i.path.join('.')),
  }
}

/**
 * Why re-importing a copy from `item` cannot be applied (the part and the workholding must fit a
 * new stock, the items their new device), else undefined.
 */
export function libraryUpdateBlocker(
  plan: PlanDTO,
  copy: SnapshotDTO,
  item: LibraryItem,
  port?: Region2dPort,
): Blocker | undefined {
  if (copy.kind === 'workholding') return deviceUpdateBlocker(plan, copy, item)
  if (copy.kind !== 'stock' || item.values.kind !== 'stock') return undefined
  const next = { ...copy, values: item.values.toDTO() } as SnapshotDTO
  const part = plan.design.part
  const why =
    blockerOf(part, checkPartFits(part, next, 'plan.libraryItem.update', port)) ??
    holdingBlocker(plan, next)
  return why === undefined
    ? undefined
    : {
        ...why,
        reason: `library update of stock "${item.values.name}" can't be applied: the part doesn't fit (${why.reason})`,
      }
}

/**
 * WL2: why updating a workholding copy cannot be applied: an item placed from it would break its
 * setup's rules with the new device (a strap now shorter than the grip).
 */
function deviceUpdateBlocker(
  plan: PlanDTO,
  copy: SnapshotDTO,
  item: LibraryItem,
): Blocker | undefined {
  const stockCopy = plan.snapshots.find((s) => s.id === plan.design.part.stock)
  const stock = stockCopy === undefined ? undefined : Snapshot.fromDTO(stockCopy)
  const values = stock?.isOk() === true ? stock.unwrap().values : undefined
  if (values?.kind !== 'stock') return undefined
  const next = JSON.parse(JSON.stringify(plan)) as PlanDTO
  next.snapshots = next.snapshots.map((s) =>
    s.id === copy.id ? ({ ...s, values: copiedValues(item.values).toDTO() } as SnapshotDTO) : s,
  )
  const issues = reresolveCopy(next, copy.id, values, 'mm')
  if (issues.length === 0) return undefined
  return {
    reason: `library update of workholding "${item.values.name}" can't be applied: ${issues.map((i) => i.message).join('; ')}`,
    fields: issues.map((i) => i.path.join('.')),
  }
}

/**
 * Why a new stock copy breaks the plan's workholding (a clamp off its edge, a vise above the
 * stock; DF697), else undefined.
 */
function holdingBlocker(plan: PlanDTO, next: SnapshotDTO): Blocker | undefined {
  const issues = replaceStockCopy(JSON.parse(JSON.stringify(plan)) as PlanDTO, next, 'mm')
  return issues.length === 0
    ? undefined
    : {
        reason: issues.map((i) => i.message).join('; '),
        fields: issues.map((i) => i.path.join('.')),
      }
}

/**
 * Why rebuilding from the current design is blocked, else undefined: the part does not fit the
 * stock the rebuilt plan would have – the part's new one (DF697), else the plan's own copy.
 * With the 2D port the shape checks run as in the design (`checkPart`); so does the library
 * update check above (v0.3 T3).
 */
export function rebuildBlocker(
  plan: PlanDTO,
  doc: ProjectDoc,
  port?: Region2dPort,
): Blocker | undefined {
  // PF6: a plan of several parts rebuilds their merged part
  const record =
    plan.design.parts !== undefined
      ? currentMerged(plan, doc)
      : Object.hasOwn(doc.parts, plan.design.partId)
        ? doc.parts[plan.design.partId]
        : undefined
  if (record === undefined) return undefined
  // DF106: the rebuild takes the enabled part (items disabled in the design or plan left out)
  const part = enabledPart(enabledPart(record), plan.disabled ?? [])
  const own = plan.snapshots.find((s) => s.id === part.stock)
  const changed = own === undefined || partStockChanged(plan, doc)
  const stock = changed
    ? Object.hasOwn(doc.snapshots, part.stock)
      ? doc.snapshots[part.stock]
      : undefined
    : own
  if (stock === undefined)
    return { reason: 'rebuild blocked: the stock copy is missing', fields: ['stock'] }
  const why =
    blockerOf(part, checkPartFits(part, stock, 'plan.rebuild', port)) ??
    (changed ? holdingBlocker(plan, stock) : undefined)
  return why === undefined
    ? undefined
    : {
        ...why,
        reason: changed
          ? `rebuild blocked: the part doesn't fit its new stock (${why.reason})`
          : `rebuild blocked: the current design doesn't fit the plan's stock copy (${why.reason})`,
      }
}

/**
 * Validity of a plan's part against its own stock copy, and comparison by value.
 * Doc: docs/modes/plan-v0.1.md#implementation-task-213
 *
 * A plan's part was valid for the design's stock snapshot; the plan's stock copy may differ
 * (re-imported from the library), so re-imports and rebuilds re-check the part against it.
 */
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { enabledPart } from '../design/disabled'
import { partFromDTO, type Part } from '../design/operation'
import { shapeFacts } from '../design/placement'
import type { PartDTO } from '../design/part.dto'
import { partIssueText } from '../design/issue-text'
import { checkReferences, SurfaceTable } from '../design/surfaces'
import { checkOperations } from '../design/validate'
import type { LibraryItem } from '../library/library-item'
import { copiedValues, Snapshot, type SnapshotDTO } from '../library/snapshot'
import { Stock } from '../library/stock'
import type { ProjectDoc } from '../project/document'
import type { PlanDTO } from './plan.dto'
import { reresolveCopy } from './workholding/devices'

/**
 * References and constraints of a loaded part against a stock: with the 2D port the shape checks
 * that need the placed loop (`profileOneLoop`, `tabOutside`, `tabsOverlap`, `tabsFit`) run as in
 * the design (validate.ts `ShapeFacts`); without it they are skipped.
 */
export function checkPart(part: Part, stock: Stock, port?: Region2dPort): AppResult<void> {
  const ops = part.operations
  return tiltedNotYet(part, stock).andThen(() =>
    checkReferences(ops, stock, part.planes).andThen(() =>
      shapeFacts(ops, part.shapes, port).andThen((facts) =>
        checkOperations(ops, stock, undefined, facts, part.shapes, part.planes),
      ),
    ),
  )
}

/**
 * Operations on a user plane need a tilted setup, which plans do not derive before stock model
 * SM-10c: `plan.setup`, rule `tiltedSetup`, rather than toolpaths in the wrong frame.
 * Doc: docs/architecture/stock-model.md#the-tilted-setup-plan
 */
function tiltedNotYet(part: Part, stock: Stock): AppResult<void> {
  if (part.planes === undefined) return Ok(undefined)
  const table = SurfaceTable.build(part.operations, stock, part.shapes, part.planes)
  const on = part.operations.filter((o) =>
    table.get(o.on).mapOr(false, (e) => e.plane !== undefined),
  )
  if (on.length === 0) return Ok(undefined)
  return fail(
    'plan.setup',
    `operations on a plane need a tilted setup: ${on.map((o) => o.id).join(', ')}`,
    {
      issues: on.map((o) => ({
        path: ['operations', o.id, 'on'],
        rule: 'tiltedSetup',
        message: `${o.on} lies on a plane: it needs a tilted setup (not in plans yet)`,
      })),
      where: 'checkPart',
    },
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

/** The stock copy a part resolves to in a plan (after a rebuild: the design's, if new). */
export function stockCopyFor(
  plan: PlanDTO,
  part: PartDTO,
  doc: ProjectDoc,
): SnapshotDTO | undefined {
  return (
    plan.snapshots.find((s) => s.id === part.stock) ??
    (Object.hasOwn(doc.snapshots, part.stock) ? doc.snapshots[part.stock] : undefined)
  )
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
 * Why re-importing a copy from `item` cannot be applied (only stock copies can fail: the part
 * must fit the new stock), else undefined.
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
  const why = blockerOf(part, checkPartFits(part, next, 'plan.libraryItem.update', port))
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
 * Why rebuilding from the current design is blocked by the plan's stock copy, else undefined.
 * With the 2D port the shape checks run as in the design (`checkPart`); so does the library
 * update check above (v0.3 T3).
 */
export function rebuildBlocker(
  plan: PlanDTO,
  doc: ProjectDoc,
  port?: Region2dPort,
): Blocker | undefined {
  const record = Object.hasOwn(doc.parts, plan.design.partId)
    ? doc.parts[plan.design.partId]
    : undefined
  if (record === undefined) return undefined
  // DF106: the rebuild takes the enabled part (items disabled in the design or plan left out)
  const part = enabledPart(enabledPart(record), plan.disabled ?? [])
  const stock = stockCopyFor(plan, part, doc)
  if (stock === undefined)
    return { reason: 'rebuild blocked: the stock copy is missing', fields: ['stock'] }
  const why = blockerOf(part, checkPartFits(part, stock, 'plan.rebuild', port))
  return why === undefined
    ? undefined
    : {
        ...why,
        reason: `rebuild blocked: the current design doesn't fit the plan's stock copy (${why.reason})`,
      }
}

// ── comparison by value ────────────────────────────────────────────────────────────────────

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isQuantity = (v: unknown): v is Rec =>
  isRec(v) && typeof v['kind'] === 'string' && typeof v['source'] === 'string' && isRec(v['exact'])

const sameRational = (a: unknown, b: unknown) =>
  isRec(a) && isRec(b) && a['num'] === b['num'] && a['den'] === b['den']

function sameQuantity(a: Rec, b: Rec): boolean {
  if (a['kind'] !== b['kind'] || !sameRational(a['exact'], b['exact'])) return false
  const ta = a['tolerance']
  const tb = b['tolerance']
  if (ta === undefined || tb === undefined) return ta === tb
  return (
    isRec(ta) &&
    isRec(tb) &&
    sameRational(ta['upper'], tb['upper']) &&
    sameRational(ta['lower'], tb['lower'])
  )
}

/**
 * Structural equality where quantities compare by exact value and tolerance deviations, not by
 * `source`, unit or notation (the design keeps the user's notation for display only).
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (isQuantity(a) && isQuantity(b)) return sameQuantity(a, b)
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameValue(x, b[i]))
  if (!isRec(a) || !isRec(b)) return false
  const ka = Object.keys(a).filter((k) => a[k] !== undefined)
  const kb = Object.keys(b).filter((k) => b[k] !== undefined)
  return ka.length === kb.length && ka.every((k) => sameValue(a[k], b[k]))
}

/**
 * Design snapshot of a plan and stale detection: the hash of a part, taking the snapshot, and
 * the stale indicators of operations and library copies (derived, never stored).
 * Doc: docs/modes/plan-v0.1.md#plans-are-snapshots
 */
import type { StockShape } from '../library/stock.dto'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import { disabledState, enabledPart } from '../design/disabled'
import { placedShapeIds } from '../design/operation'
import type { PartDTO } from '../design/part.dto'
import type { LibraryItemKind } from '../library/item'
import { withBuiltinWorkholding } from '../library/workholding-builtins'
import {
  Snapshot,
  snapshotStatus,
  type ItemLookup,
  type SnapshotDTO,
  type SnapshotStatus,
} from '../library/snapshot'
import type { Region2dPort } from '../geometry/2d/port'
import type { ProjectDoc } from '../project/document'
import { stableJson } from '../project/layout'
import type { PlanWarning } from './checks'
import type { DesignSnapshotDTO, PlanDTO, PlanStatus } from './plan.dto'
import { sameDesignToolField } from './design-tool'
import { partStockChanged, stockDifference, type StockDifference } from './stock-copy'
import { libraryUpdateBlocker, rebuildBlocker, sameValue } from './validity'
import { currentMerged, designRecords, otherParts, othersChanged, takeParts } from './plan-parts'

/** Hash of a part DTO (the design snapshot's `hash`). */
export const hashPart = (part: PartDTO): string => hashJson(part)

/**
 * cyrb53 of the stable JSON: a cheap content hash (stale detection itself deep-compares; the
 * toolpath cache keys on it).
 */
export function hashJson(value: unknown): string {
  const text = stableJson(value)
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')
}

/**
 * The plan's copy of a part of the design, of the part's stock snapshot and of the tool snapshots
 * of its specific design tools (same ids, so `part.stock` and the tool fields resolve in the plan's
 * own snapshots; a missing tool snapshot is left out). JSON copies: nothing is shared.
 */
export function takeDesignSnapshot(
  doc: ProjectDoc,
  partId: string,
  takenAt: string,
  where: string,
  /** The plan's own disabled list (DF106): left out of `part`, kept in `taken`. */
  planDisabled: readonly string[] = [],
  /**
   * PF6: the parts planned together (`partId` first), absent or one = `partId` alone. Several:
   * `taken` is their merged part (plan-parts.ts) and `parts` each one's copy.
   */
  partIds?: readonly string[],
  /** The 2D port the copies of the parts left out are measured with (DIR1). */
  port?: Region2dPort,
): AppResult<{ design: DesignSnapshotDTO; stock: SnapshotDTO; tools: SnapshotDTO[] }> {
  const several = partIds !== undefined && partIds.length > 1
  const record = Object.hasOwn(doc.parts, partId) ? doc.parts[partId] : undefined
  // DF106: the plan copies the enabled part; items disabled in the design are not in it
  const merged = several ? takeParts(doc, partIds, where) : undefined
  if (merged?.isErr() === true) return Err(merged.unwrapErr())
  const part = several
    ? merged!.unwrap().merged
    : record === undefined
      ? undefined
      : enabledPart(record)
  if (part === undefined)
    return fail('input.malformed', `part ${partId} does not exist`, {
      issues: [{ path: ['partId'], rule: 'unknownPart', message: 'no such part' }],
      where,
    })
  const stock = Object.hasOwn(doc.snapshots, part.stock) ? doc.snapshots[part.stock] : undefined
  if (stock === undefined)
    return fail('input.malformed', `stock snapshot ${part.stock} of part ${partId} is missing`, {
      where,
    })
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
  const toolIds = new Set(
    part.operations.flatMap((o) => (o.tool?.kind === 'specific' ? [o.tool.snapshotId] : [])),
  )
  const tools = [...toolIds].flatMap((id) => {
    const s = Object.hasOwn(doc.snapshots, id) ? doc.snapshots[id] : undefined
    return s?.kind === 'tool' ? [copy(s)] : []
  })
  // PF6 (DF917): the parts on the stock left out keep their frames as keep-outs
  const others = otherParts(doc, several ? partIds : [partId], port)
  return Ok({
    design: {
      partId,
      takenAt,
      hash: hashPart(part),
      taken: copy(part),
      part: copy(enabledPart(part, planDisabled)),
      // FR7: the variables as taken (docs/modes/variables.md#plans)
      ...(doc.variables === undefined || doc.variables.length === 0
        ? {}
        : { variables: copy(doc.variables) }),
      ...(several ? { parts: copy(merged!.unwrap().parts) } : {}),
      ...(others.length === 0 ? {} : { others }),
    },
    stock: copy(stock),
    tools,
  })
}

/** Stale indicators of one operation of the plan's design snapshot. */
export interface OperationStale {
  readonly operationId: string
  /** The design's version differs from the one the plan copied. */
  readonly changedInDesign: boolean
  /** The design no longer has the operation (one switched off there is not removed). */
  readonly removedFromDesign: boolean
  /**
   * The design has it but switched off (DF106; itself or an item it builds on): a rebuild leaves
   * it out, and enabling it in Design brings it back.
   */
  readonly disabledInDesign: boolean
  /** Edited in the plan (`plan.design.operation.update`). */
  readonly editedInPlan: boolean
  /**
   * The design's tool field differs from the snapshot's, or a rebuild kept a plan-assigned tool
   * although it changed (docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field).
   */
  readonly designToolChanged: boolean
}

/** Stale indicator of one library copy (`current` copies are not listed). */
export interface LibraryCopyStale {
  readonly snapshotId: string
  readonly kind: LibraryItemKind
  readonly libraryItemId: string
  readonly status: Exclude<SnapshotStatus, 'current'>
  /** Why re-importing this changed copy cannot be applied (the part must fit a new stock). */
  readonly blocked: string | null
  /** The part fields that do not fit the new stock (issue paths, `operations.pocket1.depth`). */
  readonly blockedFields: readonly string[]
}

export interface PlanStale {
  /** Operations of the snapshot with at least one indicator, in snapshot order. */
  readonly operations: readonly OperationStale[]
  readonly libraryCopies: readonly LibraryCopyStale[]
  /** The part itself is gone from the design. */
  readonly partRemoved: boolean
  /** Part-level fields (not operations) that differ from the design, e.g. `generalTolerance`. */
  readonly partChanged: readonly string[]
  /** The plan's stock against the part's (DF697); null when the plan cuts the part's stock. */
  readonly stock: StockDifference | null
  /** A `draft` plan that could not follow the design: why (rebuild blocked by its stock copy). */
  readonly rebuildBlocked: string | null
  /** The design part's fields that block the rebuild (issue paths, `operations.pocket1.depth`). */
  readonly rebuildBlockedFields: readonly string[]
}

/**
 * Deep compare with the current design and library. New design operations are deliberately not
 * reported: plans never suggest adding operations (only a rebuild takes them).
 */
export function planStale(
  plan: PlanDTO,
  doc: ProjectDoc,
  lookup: ItemLookup | undefined,
  port?: Region2dPort,
): PlanStale {
  const current = designPart(plan, doc)
  const operations: OperationStale[] = []
  const kept = new Set(
    plan.setups.flatMap((s) =>
      s.operations.flatMap((p) => (p.designToolChanged === true ? p.designOperationIds : [])),
    ),
  )
  const field = (o: PartDTO['operations'][number] | undefined) => ({
    tool: o?.tool,
    locked: o?.toolLocked === true,
  })
  // by id, the first of each (a scan per operation was quadratic, hardening P4)
  const byId = (ops: readonly PartDTO['operations'][number][] = []) => {
    const m = new Map<string, PartDTO['operations'][number]>()
    for (const o of ops) if (!m.has(o.id)) m.set(o.id, o)
    return m
  }
  const takenById = byId(plan.design.taken.operations)
  const nowById = byId(current?.operations)
  // PF6: a plan of several parts reads each part's record with the plan's ids
  const records = designRecords(plan, doc)
  const offInDesign =
    records.length === 0
      ? undefined
      : new Set(records.flatMap((r) => [...disabledState(r).operations]))
  for (const op of plan.design.part.operations) {
    const taken = takenById.get(op.id)
    const now = nowById.get(op.id)
    const off = now === undefined && offInDesign?.has(op.id) === true
    const s: OperationStale = {
      operationId: op.id,
      changedInDesign:
        now !== undefined &&
        (!sameValue(taken, now) || shapeChanged(now, plan.design.taken, current)),
      removedFromDesign: now === undefined && !off,
      disabledInDesign: off,
      editedInPlan: !sameValue(taken, op),
      designToolChanged:
        kept.has(op.id) || (now !== undefined && !sameDesignToolField(field(taken), field(now))),
    }
    if (
      s.changedInDesign ||
      s.removedFromDesign ||
      s.disabledInDesign ||
      s.editedInPlan ||
      s.designToolChanged
    )
      operations.push(s)
  }
  const libraryCopies: LibraryCopyStale[] = []
  // a copy of a built-in workholding device compares with the built-in of the project's units
  const look = lookup === undefined ? undefined : withBuiltinWorkholding(lookup, doc.unitSystem)
  if (look !== undefined)
    for (const dto of plan.snapshots) {
      const snap = Snapshot.fromDTO(dto)
      if (snap.isErr()) continue
      const status = snapshotStatus(snap.unwrap(), look)
      // a part's own stock (no libraryItemId, DF13) is always current
      if (status === 'current' || dto.libraryItemId === undefined) continue
      const found = look(dto.kind, dto.libraryItemId)
      const blocked =
        status === 'libraryChanged' && found.state === 'found'
          ? libraryUpdateBlocker(plan, dto, found.item, port)
          : undefined
      libraryCopies.push({
        snapshotId: dto.id,
        kind: dto.kind,
        libraryItemId: dto.libraryItemId,
        status,
        blocked: blocked?.reason ?? null,
        blockedFields: blocked?.fields ?? [],
      })
    }
  const stock = current === undefined ? undefined : stockDifference(plan, doc)
  const fields =
    current === undefined
      ? []
      : [...new Set([...Object.keys(plan.design.taken), ...Object.keys(current)])]
          .filter((k) => k !== 'operations' && k !== 'id')
          .filter(
            (k) =>
              !sameValue(
                (plan.design.taken as Record<string, unknown>)[k],
                (current as Record<string, unknown>)[k],
              ),
          )
  // a new stock keeps its snapshot's id, so the part record alone does not show it (DF697)
  // PF6 (DF917): the parts left out on the stock moved, so the keep-outs did
  const partChanged = [
    ...new Set([
      ...fields,
      ...(stock?.state === 'changed' ? ['stock'] : []),
      ...(current !== undefined && othersChanged(plan, doc, port) ? ['others'] : []),
    ]),
  ].sort()
  const blocker =
    plan.status === 'draft' && designChanged(plan, doc, port)
      ? rebuildBlocker(plan, doc, port)
      : undefined
  return {
    operations,
    libraryCopies,
    partRemoved: current === undefined,
    partChanged,
    stock: stock ?? null,
    rebuildBlocked: blocker?.reason ?? null,
    rebuildBlockedFields: blocker?.fields ?? [],
  }
}

/** How a plan past draft takes the part's stock (`plan.rebuild` is for editable plans only). */
const TAKE_STOCK: Readonly<Partial<Record<PlanStatus, string>>> = {
  settledDesign: 'rebuild the plan to take it',
  finalized: 'set the plan back to settled design and rebuild it to take it',
  inUse: 'duplicate the plan and rebuild the copy to take it',
}

const sizeText = (size: readonly number[], shape?: StockShape): string =>
  shape === 'roundBar'
    ? `Ø ${+size[2]!.toFixed(3)} × ${+size[0]!.toFixed(3)} mm round bar`
    : `${size.map((v) => String(+v.toFixed(3))).join(' × ')} mm`

/**
 * Hardening DF702: the plan cuts another stock than its part now has, said where the plan is
 * exported or started (a warning: a stale plan stays runnable). Rule `stockSize`: the stock has
 * another size or shape; `stockValues`: the same size, other values (material, name). None for a copy
 * updated in the plan alone (`planOnly`), for a draft that takes the stock on the next Apply, and
 * for an archived plan. Doc: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697
 */
export function stockChangedFindings(
  plan: PlanDTO,
  doc: ProjectDoc,
  port?: Region2dPort,
): PlanWarning[] {
  if (plan.status === 'archived') return []
  const d = stockDifference(plan, doc)
  if (d?.state !== 'changed') return []
  const blocked = plan.status === 'draft' ? rebuildBlocker(plan, doc, port)?.reason : undefined
  if (plan.status === 'draft' && blocked === undefined) return []
  const [was, now] = d.shapes ?? []
  const size = was !== now || d.plan.some((v, i) => Math.abs(v - d.design[i]!) > 1e-3)
  const change = size
    ? `the plan cuts a ${sizeText(d.plan, was)} stock, the part's stock is now ${sizeText(d.design, now)}`
    : `the part's stock has other values (material, flatness or name) than the plan's, at the same size (${sizeText(d.plan, was)})`
  return [
    {
      code: 'plan.stockChanged',
      severity: 'warning',
      message: `${change}: ${blocked ?? TAKE_STOCK[plan.status] ?? ''}`,
      rule: size ? 'stockSize' : 'stockValues',
      params: {
        status: plan.status,
        planLength: d.plan[0],
        planWidth: d.plan[1],
        planThickness: d.plan[2],
        designLength: d.design[0],
        designWidth: d.design[1],
        designThickness: d.design[2],
        ...(d.shapes === undefined ? {} : { planShape: d.shapes[0], designShape: d.shapes[1] }),
        ...(blocked === undefined ? {} : { blocked }),
      },
    },
  ]
}

/**
 * Whether the definition of a named shape the design's `op` places differs between the plan's
 * taken part and the current one: a shape-only edit changes the operation's cut (v0.3, K3 known
 * issue "stale indicators miss shape-only edits"). Doc: docs/modes/plan-v0.3.md#wiring-t1-t2
 */
function shapeChanged(
  op: PartDTO['operations'][number],
  taken: PartDTO,
  current: PartDTO | undefined,
): boolean {
  const find = (p: PartDTO | undefined, id: string) => p?.shapes?.find((x) => x.id === id)
  return placedShapeIds(op).some(({ id }) => !sameValue(find(taken, id), find(current, id)))
}

/**
 * Whether the current part differs from what the plan took of it: the part record, or the part's
 * stock by value (DF697; a plan's copy updated from the library alone is no change of the part).
 */
export function designChanged(plan: PlanDTO, doc: ProjectDoc, port?: Region2dPort): boolean {
  const part = designPart(plan, doc)
  return (
    part !== undefined &&
    (!sameValue(plan.design.taken, part) ||
      partStockChanged(plan, doc) ||
      othersChanged(plan, doc, port))
  )
}

/**
 * The plan's part in the current design as a snapshot would take it: without the items disabled
 * in the design (DF106); undefined when the part is gone.
 */
export function designPart(plan: PlanDTO, doc: ProjectDoc): PartDTO | undefined {
  // PF6: a plan of several parts compares with their merged part as it would be taken now
  if (plan.design.parts !== undefined) return currentMerged(plan, doc)
  const part = Object.hasOwn(doc.parts, plan.design.partId)
    ? doc.parts[plan.design.partId]
    : undefined
  return part === undefined ? undefined : enabledPart(part)
}

/**
 * Whether any operation carries plan-only edits (compared by value). Items disabled in this plan
 * only (DF106) are no edits: they are left out of both sides.
 */
export function hasPlanEdits(plan: PlanDTO): boolean {
  return !sameValue(enabledPart(plan.design.taken, plan.disabled ?? []), plan.design.part)
}

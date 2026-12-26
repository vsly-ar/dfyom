/**
 * Plans of several parts (stock and part PF6): the parts on one shared stock planned together, as
 * one workpiece. The plan keeps one part, as every plan does: the **merged part**, every planned
 * part's operations in stock coordinates (the workpiece view, workpiece.ts), so setups, order,
 * tools, the stock model, the toolpaths and the export work on it unchanged and share tools and
 * setups across the parts. Each part's own copy as taken stays beside it (`design.parts`), for its
 * frame, its name and its cut marks.
 *
 * Ids: the first part keeps its ids; part `i` (from 0) adds `i × PART_ID_STEP` to the number of
 * every id it owns (operations, features, shapes, planes: `pocket1` → `pocket10001`), everywhere
 * the id appears (references, roles, lists), so the merged part's ids are unique and stable while
 * the parts keep their order. Names say their part ("Pocket 1 · Lid").
 *
 * The parts on the stock left out of a plan (`design.others`) keep their frames as keep-outs.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf6
 */
import { Err, fail, Ok, collect, type AppResult } from '../../shared/result'
import { cutChangedUnits } from '../design/already-cut'
import { enabledPart } from '../design/disabled'
import { idNumber, PART_ID_STEP, partIndexOf } from '../design/merged-ids'
import { baseOf, snapshotFromRecord } from '../design/frozen-memo'
import { frameFromDTO, operationToDTO, partFromDTO, type PartFrame } from '../design/operation'
import type { CutMarkDTO, OperationDTO, PartDTO, PartFrameDTO } from '../design/part.dto'
import { copiesOutside } from '../design/copies-outside'
import { partsOnWorkpiece, type StockRect } from '../design/shared-stock'
import { framePart, workpiecePart } from '../design/workpiece'
import type { Region2dPort } from '../geometry/2d/port'
import { NAME_MAX } from '../library/item'
import { Snapshot } from '../library/snapshot'
import { Stock } from '../library/stock'
import { Quantity } from '../quantity/quantity'
import type { ProjectDoc } from '../project/document'
import type { PlanDTO, PlanOtherPartDTO, PlanPartDTO } from './plan.dto'
import { sameValue } from './same-value'

export { PART_ID_STEP, partIndexOf }

/** The parts a plan cuts, in its order: its `design.parts`, else its one part. */
export function planPartIds(plan: Pick<PlanDTO, 'design'>): string[] {
  return plan.design.parts?.map((p) => p.id) ?? [plan.design.partId]
}

/** Whether `plan` cuts part `partId`. */
export const plansPart = (plan: Pick<PlanDTO, 'design'>, partId: string): boolean =>
  planPartIds(plan).includes(partId)

/** The part (its id) of design operation `id` of `plan`'s part; the plan's part for one part. */
export function partOfOperation(plan: Pick<PlanDTO, 'design'>, id: string): string {
  const parts = plan.design.parts
  if (parts === undefined) return plan.design.partId
  return parts[partIndexOf(id)]?.id ?? plan.design.partId
}

/** Keys whose values are no ids (texts, dates, hashes, library and snapshot ids). */
const NOT_IDS = new Set([
  'name',
  'notes',
  'text',
  'font',
  'at',
  'fingerprint',
  'context',
  'snapshotId',
  'libraryItemId',
  'stock',
  'workpiece',
])

/** The ids part `dto` owns, by their leading token (prefix and number). */
function ownedIds(dto: PartDTO): Set<string> {
  const out = new Set<string>()
  const add = (id: string) => {
    const m = /^[a-z][a-zA-Z]*[1-9]\d*/.exec(id)
    if (m !== null) out.add(m[0])
  }
  for (const o of dto.operations) add(o.id)
  for (const f of dto.features ?? []) add(f.id)
  for (const s of dto.shapes ?? []) add(s.id)
  for (const p of dto.planes ?? []) add(p.id)
  return out
}

/** Whether every id `dto` owns has a number below `PART_ID_STEP` (the renaming stays unique). */
function idsInRange(dto: PartDTO): boolean {
  return [...ownedIds(dto)].every((id) => (idNumber(id) ?? 0) < PART_ID_STEP)
}

/** A token renamer: every owned id in a text, wherever it stands (`clones1_3_pocket2`). */
function renamer(owned: ReadonlySet<string>, offset: number): (text: string) => string {
  const token = /(?<![A-Za-z0-9])([a-z][a-zA-Z]*)([1-9]\d*)(?![a-z0-9])/g
  return (text) =>
    text.replace(token, (whole, prefix: string, n: string) =>
      owned.has(whole) ? `${prefix}${Number(n) + offset}` : whole,
    )
}

function renameValue(value: unknown, rename: (t: string) => string, key?: string): unknown {
  if (typeof value === 'string')
    return key !== undefined && NOT_IDS.has(key) ? value : rename(value)
  if (Array.isArray(value)) return value.map((v) => renameValue(v, rename, key))
  if (typeof value !== 'object' || value === null) return value
  // quantities and numbers carry no ids
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) out[k] = renameValue(v, rename, k)
  return out
}

/** `dto`'s ids moved by `offset` (part `i`'s: `i × PART_ID_STEP`); `dto` itself for 0. */
export function renamePartIds(dto: PartDTO, offset: number): PartDTO {
  if (offset === 0) return dto
  const rename = renamer(ownedIds(dto), offset)
  const marks =
    dto.alreadyCutMarks === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(dto.alreadyCutMarks).map(([id, m]) => [
            rename(id),
            renameValue(m, rename) as CutMarkDTO,
          ]),
        )
  return {
    ...dto,
    operations: renameValue(dto.operations, rename) as PartDTO['operations'],
    ...(dto.features === undefined
      ? {}
      : { features: renameValue(dto.features, rename) as NonNullable<PartDTO['features']> }),
    ...(dto.shapes === undefined
      ? {}
      : { shapes: renameValue(dto.shapes, rename) as NonNullable<PartDTO['shapes']> }),
    ...(dto.planes === undefined
      ? {}
      : { planes: renameValue(dto.planes, rename) as NonNullable<PartDTO['planes']> }),
    ...(dto.disabled === undefined ? {} : { disabled: dto.disabled.map(rename) }),
    ...(dto.alreadyCut === undefined ? {} : { alreadyCut: dto.alreadyCut.map(rename) }),
    ...(marks === undefined ? {} : { alreadyCutMarks: marks }),
  }
}

/**
 * `dto`'s operations in stock coordinates (the workpiece view, workpiece.ts), without its frame:
 * an operation the frame does not move keeps its record. `dto` itself without a frame.
 */
export function toStockCoordinates(dto: PartDTO, stock: Stock): AppResult<PartDTO> {
  if (dto.frame === undefined) return Ok(dto)
  const part = partFromDTO(dto)
  if (part.isErr()) return Err(part.unwrapErr())
  const view = workpiecePart(part.unwrap(), stock)
  const { frame: _frame, ...rest } = dto
  return Ok({
    ...rest,
    operations: dto.operations.map((o, i) => {
      const moved = view.operations[i]
      return moved === undefined || moved === part.unwrap().operations[i]
        ? o
        : operationToDTO(moved)
    }),
  })
}

/** `name · part`, within the name limit. */
function partName(name: string, part: string): string {
  const full = `${name} · ${part}`
  return full.length <= NAME_MAX ? full : `${full.slice(0, NAME_MAX - 1)}…`
}

/**
 * The marks of a part in a plan of several parts: plain marks (by hand, its skins as they stand).
 * A run mark's fingerprint and as-cut geometry are in the part's own frame and ids, so they do
 * not carry over; a unit a run cut and that changed since (`cutChangedUnits`) is left out of the
 * list: the plan cuts it again in full (as an unmarked run's; it cuts air where it was cut).
 */
function plainMarks(dto: PartDTO): Pick<PartDTO, 'alreadyCut' | 'alreadyCutMarks'> {
  if (dto.alreadyCut === undefined) return {}
  const changed = cutChangedUnits(dto)
  const list = dto.alreadyCut.filter((id) => !changed.has(id))
  const marks: Record<string, CutMarkDTO> = {}
  for (const id of list) {
    const m = dto.alreadyCutMarks?.[id]
    marks[id] = {
      by: 'hand',
      at: m?.at ?? '',
      ...(m?.toSkin === undefined ? {} : { toSkin: m.toSkin }),
    }
  }
  return list.length === 0 ? {} : { alreadyCut: list, alreadyCutMarks: marks }
}

/**
 * The merged part of `parts` (each its enabled copy as taken, in the plan's order) on `stock`:
 * every part's operations in stock coordinates and with its ids moved (`renamePartIds`), in part
 * order; names say their part; the first part's id, stock and general tolerance (a part with
 * another one gives it to its operations without their own).
 */
export function mergeParts(parts: readonly PartDTO[], stock: Stock): AppResult<PartDTO> {
  const first = parts[0]
  if (first === undefined) return fail('internal.unexpected', 'no part to merge', {})
  const moved = collect(
    parts.map((p, i) =>
      toStockCoordinates(withPlainMarks(p), stock).map((s) => renamePartIds(s, i * PART_ID_STEP)),
    ),
  )
  if (moved.isErr()) return Err(moved.unwrapErr())
  const all = moved.unwrap()
  const tolerance = first.generalTolerance
  const operations = all.flatMap((p, i) =>
    p.operations.map((o) => mergedOperation(o, parts[i]!, tolerance)),
  )
  const features = all.flatMap((p, i) =>
    (p.features ?? []).map((f) => ({ ...f, name: partName(f.name, parts[i]!.name) })),
  )
  const shapes = all.flatMap((p) => p.shapes ?? [])
  const planes = all.flatMap((p) => p.planes ?? [])
  const alreadyCut = all.flatMap((p) => p.alreadyCut ?? [])
  const marks = Object.assign({}, ...all.map((p) => p.alreadyCutMarks ?? {})) as Record<
    string,
    CutMarkDTO
  >
  const name = parts.map((p) => p.name).join(', ')
  const out: PartDTO = {
    id: first.id,
    name: name.length <= NAME_MAX ? name : `${name.slice(0, NAME_MAX - 1)}…`,
    stock: first.stock,
    ...(first.workpiece === undefined ? {} : { workpiece: first.workpiece }),
    ...(tolerance === undefined ? {} : { generalTolerance: tolerance }),
    ...(shapes.length === 0 ? {} : { shapes }),
    ...(planes.length === 0 ? {} : { planes }),
    ...(features.length === 0 ? {} : { features }),
    ...(alreadyCut.length === 0 ? {} : { alreadyCut, alreadyCutMarks: marks }),
    operations,
  }
  return Ok(out)
}

/**
 * Operation `o` of `part` (moved and renamed) as the merged part holds it: its name says its part;
 * without a tolerance of its own it takes its part's when that differs from the first part's
 * (`first`), the merged part's.
 */
function mergedOperation(
  o: OperationDTO,
  part: Pick<PartDTO, 'name' | 'generalTolerance'>,
  first: PartDTO['generalTolerance'],
): OperationDTO {
  return {
    ...o,
    name: partName(o.name, part.name),
    ...(o.generalTolerance === undefined && !sameValue(part.generalTolerance, first)
      ? { generalTolerance: part.generalTolerance ?? {} }
      : {}),
  }
}

/** `p` with its marks as plain marks (`plainMarks`). */
function withPlainMarks(p: PartDTO): PartDTO {
  const { alreadyCut: _a, alreadyCutMarks: _m, ...rest } = p
  return { ...rest, ...plainMarks(p) }
}

/** The block stock of `dto` in `doc` (its snapshot), or `input.malformed`. */
export function partStock(doc: ProjectDoc, dto: PartDTO, where: string): AppResult<Stock> {
  const snap = Object.hasOwn(doc.snapshots, dto.stock)
    ? baseOf(doc.snapshots[dto.stock])
    : undefined
  if (snap === undefined || snap.kind !== 'stock')
    return fail('input.malformed', `stock snapshot ${dto.stock} of part ${dto.id} is missing`, {
      where,
      data: { partId: dto.id, snapshotId: dto.stock },
    })
  return snapshotFromRecord(snap).andThen((s) =>
    s.values instanceof Stock
      ? Ok(s.values)
      : fail('input.malformed', 'part stock is not a stock snapshot', { where }),
  )
}

/** Refusal of a plan of parts that are not all on one shared stock, or unknown. */
function refuse(rule: string, message: string, where: string): AppResult<never> {
  return fail('input.malformed', message, {
    issues: [{ path: ['parts'], rule, message }],
    where,
  })
}

/**
 * The parts a new plan of `partId` cuts (PF6, PFQ7 (a)): `parts` given, those (with `partId`
 * first unless it is not among them: then their order); absent or `'all'`, every part on
 * `partId`'s shared stock, `partId` first (just `partId` on its own stock). Refused: an unknown part
 * (`unknownPart`), a part on another stock (`otherStock`), a repeated one (`repeated`).
 */
export function partsToPlan(
  doc: ProjectDoc,
  partId: string,
  parts: 'all' | readonly string[] | undefined,
  where: string,
): AppResult<string[]> {
  const part = Object.hasOwn(doc.parts, partId) ? doc.parts[partId] : undefined
  if (part === undefined)
    return fail('input.malformed', `part ${partId} does not exist`, {
      issues: [{ path: ['partId'], rule: 'unknownPart', message: 'no such part' }],
      where,
    })
  const onStock =
    part.workpiece === undefined ? [partId] : partsOnWorkpiece(doc, part.workpiece).map((p) => p.id)
  if (parts === undefined || parts === 'all')
    return Ok([partId, ...onStock.filter((id) => id !== partId)])
  if (parts.length === 0) return Ok([partId])
  if (new Set(parts).size !== parts.length)
    return refuse('repeated', 'a part is listed twice', where)
  for (const id of parts) {
    if (!Object.hasOwn(doc.parts, id))
      return refuse('unknownPart', `part ${id} does not exist`, where)
    if (!onStock.includes(id))
      return refuse('otherStock', `${id} is not on the stock of ${partId}`, where)
  }
  return Ok(parts.includes(partId) ? [partId, ...parts.filter((id) => id !== partId)] : [...parts])
}

/**
 * The other parts on the shared stock of `partIds` (none on an own stock): keep-outs. Each by its
 * frame and, DIR1, by a frame of the same id and name for each of its copies outside it.
 * Doc: docs/plans/proposal-stock-and-part.md#copies-outside-the-frame-dir1
 */
export function otherParts(
  doc: ProjectDoc,
  partIds: readonly string[],
  port?: Region2dPort,
): PlanOtherPartDTO[] {
  const first = Object.hasOwn(doc.parts, partIds[0] ?? '') ? doc.parts[partIds[0]!] : undefined
  if (first?.workpiece === undefined) return []
  return partsOnWorkpiece(doc, first.workpiece)
    .filter((p) => !partIds.includes(p.id))
    .flatMap((p) => {
      const { id, name } = p
      return [
        { id, name, ...(p.frame === undefined ? {} : { frame: copy(p.frame) }) },
        ...copiesOutside(doc, p, port).map((r) => ({ id, name, frame: frameOfRect(r) })),
      ]
    })
}

/** A rectangle of the stock as a frame record, whole µm outwards. */
export function frameOfRect(r: StockRect): PartFrameDTO {
  const down = (mm: number) => Math.floor(mm * 1000 + 1e-3)
  const up = (mm: number) => Math.ceil(mm * 1000 - 1e-3)
  const [x0, y0] = [down(r.x), down(r.y)]
  const length = (um: number) =>
    Quantity.parse(String(um / 1000), { kind: 'length', defaultUnit: 'mm' })
      .unwrap()
      .toDTO() as PartFrameDTO['size'][0]
  return {
    size: [length(up(r.x + r.length) - x0), length(up(r.y + r.width) - y0)],
    at: [length(x0), length(y0)],
  }
}

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/**
 * The enabled copies of `partIds` and their merged part (`mergeParts`), as a plan takes them.
 * Refused: a part with an id numbered `PART_ID_STEP` or more (`idRange`).
 */
export function takeParts(
  doc: ProjectDoc,
  partIds: readonly string[],
  where: string,
): AppResult<{ parts: PlanPartDTO[]; merged: PartDTO }> {
  const records: PartDTO[] = []
  for (const id of partIds) {
    const r = Object.hasOwn(doc.parts, id) ? doc.parts[id] : undefined
    if (r === undefined)
      return fail('input.malformed', `part ${id} does not exist`, {
        issues: [{ path: ['partId'], rule: 'unknownPart', message: 'no such part' }],
        where,
      })
    const enabled = copy(enabledPart(r))
    if (!idsInRange(enabled))
      return refuse('idRange', `${r.name} has an id numbered ${PART_ID_STEP} or more`, where)
    records.push(enabled)
  }
  const stock = partStock(doc, records[0]!, where)
  if (stock.isErr()) return Err(stock.unwrapErr())
  return mergeParts(records, stock.unwrap()).map((merged) => ({
    parts: records.map((taken) => ({ id: taken.id, taken })),
    merged,
  }))
}

/** Memo of `currentMerged`: per plan record, the part records and stock it was built from. */
const mergedMemo = new WeakMap<
  object,
  { readonly inputs: readonly unknown[]; readonly out: PartDTO | undefined }
>()

/**
 * The merged part of a plan of several parts as the current design gives it (as `takeParts`
 * would take it now): undefined when a planned part is gone or does not load.
 */
export function currentMerged(plan: Pick<PlanDTO, 'design'>, doc: ProjectDoc): PartDTO | undefined {
  const ids = planPartIds(plan)
  const records = ids.map((id) => (Object.hasOwn(doc.parts, id) ? doc.parts[id] : undefined))
  if (records.some((r) => r === undefined)) return undefined
  const stockId = records[0]!.stock
  const inputs = [...records, Object.hasOwn(doc.snapshots, stockId) ? doc.snapshots[stockId] : 0]
  const known = mergedMemo.get(plan.design)
  if (
    known !== undefined &&
    known.inputs.length === inputs.length &&
    known.inputs.every((v, i) => v === inputs[i])
  )
    return known.out
  const taken = takeParts(doc, ids, 'currentMerged')
  const out = taken.isOk() ? taken.unwrap().merged : undefined
  mergedMemo.set(plan.design, { inputs, out })
  return out
}

/** A planned part as a loaded plan sees it: its id, name and frame (absent = the whole stock). */
export interface PlanPartFrame {
  readonly id: string
  readonly name: string
  readonly frame?: PartFrame
}

/** Frames of the parts a plan cuts (several) and of those it leaves out on the stock. */
export function planPartFrames(plan: Pick<PlanDTO, 'design'>): AppResult<{
  readonly parts?: readonly PlanPartFrame[]
  readonly others?: readonly PlanPartFrame[]
}> {
  const load = (id: string, name: string, dto: PartFrameDTO | undefined) =>
    frameFromDTO(dto).map((frame): PlanPartFrame => ({
      id,
      name,
      ...(frame === undefined ? {} : { frame }),
    }))
  const parts = collect(
    (plan.design.parts ?? []).map((p) => load(p.id, p.taken.name, p.taken.frame)),
  )
  if (parts.isErr()) return Err(parts.unwrapErr())
  const others = collect((plan.design.others ?? []).map((p) => load(p.id, p.name, p.frame)))
  if (others.isErr()) return Err(others.unwrapErr())
  return Ok({
    ...(plan.design.parts === undefined ? {} : { parts: parts.unwrap() }),
    ...(plan.design.others === undefined ? {} : { others: others.unwrap() }),
  })
}

/**
 * The plan's design records as they are now, raw (switched-off items in), with the plan's ids:
 * the one part's record, or each planned part's moved by its ids (`renamePartIds`); positions are
 * not moved (for ids and lists only). Empty when the part is gone.
 */
export function designRecords(plan: Pick<PlanDTO, 'design'>, doc: ProjectDoc): PartDTO[] {
  return planPartIds(plan).flatMap((id, i) => {
    const r = Object.hasOwn(doc.parts, id) ? doc.parts[id] : undefined
    if (r === undefined) return []
    return [plan.design.parts === undefined ? r : renamePartIds(r, i * PART_ID_STEP)]
  })
}

/** Whether the parts left out on the stock (`design.others`) differ from the design's now. */
export function othersChanged(
  plan: Pick<PlanDTO, 'design'>,
  doc: ProjectDoc,
  port?: Region2dPort,
): boolean {
  if (!planPartIds(plan).every((id) => Object.hasOwn(doc.parts, id))) return false
  return !sameValue(plan.design.others ?? [], otherParts(doc, planPartIds(plan), port))
}

/**
 * Whether a design change of part `partId` concerns `plan`: one of its parts, or (PF6) a part on
 * its shared stock (its frame is a keep-out, or it joins the stock).
 */
export function planFollowsPart(
  plan: Pick<PlanDTO, 'design'>,
  doc: Pick<ProjectDoc, 'parts'>,
  partId: string,
): boolean {
  if (plansPart(plan, partId)) return true
  if (plan.design.others?.some((o) => o.id === partId) === true) return true
  const own = Object.hasOwn(doc.parts, plan.design.partId)
    ? doc.parts[plan.design.partId]
    : undefined
  const other = Object.hasOwn(doc.parts, partId) ? doc.parts[partId] : undefined
  return own?.workpiece !== undefined && own.workpiece === other?.workpiece
}

/** PF6: the parts each plan operation of a plan of several parts cuts, by plan operation id. */
export function operationParts(plan: Pick<PlanDTO, 'design' | 'setups'>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const s of plan.setups)
    for (const o of s.operations)
      out[o.id] = [...new Set(o.designOperationIds.map((id) => partOfOperation(plan, id)))]
  return out
}

/** A merged id's renaming back to part `dto`'s own (`renamePartIds` undone): `offset` 0 is none. */
function renamerBack(dto: PartDTO, offset: number): (text: string) => string {
  if (offset === 0) return (text) => text
  const owned = ownedIds(dto)
  const token = /(?<![A-Za-z0-9])([a-z][a-zA-Z]*)([1-9]\d*)(?![a-z0-9])/g
  return (text) =>
    text.replace(token, (whole, prefix: string, n: string) => {
      const back = `${prefix}${Number(n) - offset}`
      return Number(n) > offset && owned.has(back) ? back : whole
    })
}

/**
 * Hardening DF916: one part's own view of a plan's design (`partDesignView`): its record as the
 * plan has it, in its frame, ids and names; `toMerged` and `toPart` rename an id of the part
 * between the merged part's and its own.
 */
export interface PartDesignView {
  readonly partId: string
  /** The part's place in the plan (`design.parts`; 0 for one part). */
  readonly index: number
  /**
   * The part's copy as taken with its operations as the plan has them now (plan-only edits in),
   * in its own frame, ids and names; the copy as taken itself without a plan-only edit.
   */
  readonly dto: PartDTO
  readonly toMerged: (id: string) => string
  readonly toPart: (id: string) => string
}

/**
 * DF916: merged operation `m` (`mt` as the plan took it) of a part (`t` its own as taken) back in
 * the part's ids and names, still in stock coordinates; what the merge added and the plan did not
 * edit is taken away (the part's tolerance, a whole-face facing's frame region).
 */
function ownOperation(
  m: OperationDTO,
  mt: OperationDTO,
  t: OperationDTO,
  toPart: (id: string) => string,
  part: string,
): OperationDTO {
  const back = renameValue(m, toPart) as OperationDTO
  const suffix = ` · ${part}`
  const name =
    m.name === mt.name ? t.name : m.name.endsWith(suffix) ? m.name.slice(0, -suffix.length) : m.name
  const out: Record<string, unknown> = { ...back, name }
  if (t.generalTolerance === undefined && sameValue(m.generalTolerance, mt.generalTolerance))
    delete out['generalTolerance']
  if (
    t.kind === 'facing' &&
    t.region === undefined &&
    m.kind === 'facing' &&
    mt.kind === 'facing' &&
    sameValue(m.region, mt.region)
  )
    delete out['region']
  return out as OperationDTO
}

/**
 * Hardening DF916: part `partId`'s own view of `plan`'s design (`PartDesignView`): for a plan of
 * several parts, each of its operations as the merged part has it now, renamed back and moved into
 * its frame (exactly) – an operation without a plan-only edit is its copy as taken. A plan of one
 * part: its part itself. Undefined for a part the plan does not cut.
 * Doc: docs/plans/proposal-stock-and-part.md#plan-only-edits-per-part-df916
 */
export function partDesignView(
  plan: Pick<PlanDTO, 'design'>,
  partId: string,
  stock: Stock,
): AppResult<PartDesignView | undefined> {
  const parts = plan.design.parts
  if (parts === undefined)
    return Ok(
      partId === plan.design.partId
        ? { partId, index: 0, dto: plan.design.part, toMerged: (id) => id, toPart: (id) => id }
        : undefined,
    )
  const i = parts.findIndex((p) => p.id === partId)
  if (i < 0) return Ok(undefined)
  const taken = parts[i]!.taken
  const toPart = renamerBack(taken, i * PART_ID_STEP)
  const toMerged = i === 0 ? (id: string) => id : renamer(ownedIds(taken), i * PART_ID_STEP)
  const now = new Map(plan.design.part.operations.map((o) => [o.id, o]))
  const asTaken = new Map(plan.design.taken.operations.map((o) => [o.id, o]))
  const edited: number[] = []
  const mixed = taken.operations.map((t, k) => {
    const m = now.get(toMerged(t.id))
    const mt = asTaken.get(toMerged(t.id))
    if (m === undefined || mt === undefined || sameValue(m, mt)) return t
    edited.push(k)
    return ownOperation(m, mt, t, toPart, taken.name)
  })
  const view = { partId, index: i, toMerged, toPart }
  if (edited.length === 0) return Ok({ ...view, dto: taken })
  // the edited ones are in stock coordinates: back into the frame (the others are as taken)
  const loaded = partFromDTO({ ...taken, operations: mixed })
  if (loaded.isErr()) return Err(loaded.unwrapErr())
  const moved = framePart(loaded.unwrap(), stock)
  const operations = [...mixed]
  for (const k of edited) operations[k] = operationToDTO(moved.operations[k]!)
  return Ok({ ...view, dto: { ...taken, operations } })
}

/**
 * DF916: part `view`'s operations (`operations`, in its frame and ids, as `view.dto`'s) as the
 * merged part of `plan` holds them: in stock coordinates, renamed, named after their part
 * (`mergeParts`' rules). A plan of one part: `operations` themselves.
 */
export function mergedOperations(
  plan: Pick<PlanDTO, 'design'>,
  view: PartDesignView,
  operations: readonly OperationDTO[],
  stock: Stock,
): AppResult<OperationDTO[]> {
  const parts = plan.design.parts
  if (parts === undefined) return Ok([...operations])
  const dto: PartDTO = { ...view.dto, operations: [...operations] }
  const first = parts[0]!.taken.generalTolerance
  return toStockCoordinates(dto, stock).map((s) =>
    renamePartIds(s, view.index * PART_ID_STEP).operations.map((o) =>
      mergedOperation(o, view.dto, first),
    ),
  )
}

/** The plan's stock copy (its snapshot), undefined when it does not load. */
function planStock(plan: Pick<PlanDTO, 'design' | 'snapshots'>): Stock | undefined {
  const dto = plan.snapshots.find((s) => s.id === plan.design.part.stock)
  const values =
    dto === undefined ? undefined : Snapshot.fromDTO(dto).mapOr(undefined, (s) => s.values)
  return values instanceof Stock ? values : undefined
}

/**
 * DF916: `plan.get`'s view of a plan of several parts' design: by the merged part's operation id,
 * its part and the operation in that part's frame, ids and names (`partDesignView`), as
 * `plan.design.operation.update` reads its args. Undefined for a plan of one part, or when its
 * stock copy does not load.
 */
export function partOperations(
  plan: Pick<PlanDTO, 'design' | 'snapshots'>,
): Record<string, { part: string; operation: OperationDTO }> | undefined {
  const parts = plan.design.parts
  const stock = parts === undefined ? undefined : planStock(plan)
  if (parts === undefined || stock === undefined) return undefined
  const out: Record<string, { part: string; operation: OperationDTO }> = {}
  for (const p of parts) {
    const view = partDesignView(plan, p.id, stock)
    if (view.isErr() || view.unwrap() === undefined) return undefined
    const v = view.unwrap()!
    for (const operation of v.dto.operations)
      out[v.toMerged(operation.id)] = { part: p.id, operation }
  }
  return out
}

/** Hardening DF930: one part's own view of a plan (`partPlanView`). */
export interface PartPlanView {
  readonly partId: string
  readonly plan: PlanDTO
  readonly toMerged: (id: string) => string
  readonly toPart: (id: string) => string
}

/**
 * Hardening DF930: one part's own view of a plan of several parts, as a plan of that part alone
 * would be: `design.part` the part's record as the plan has it (`partDesignView`: its frame and
 * ids, plan-only edits in, DF937), each plan operation machining only that part's design
 * operations (renamed back). `toMerged` and `toPart` rename an id of the part between the two. For
 * a plan of one part, the plan itself. Undefined for a part the plan does not cut.
 */
export function partPlanView(plan: PlanDTO, partId: string): PartPlanView | undefined {
  const parts = plan.design.parts
  if (parts === undefined)
    return partId === plan.design.partId
      ? { partId, plan, toMerged: (id) => id, toPart: (id) => id }
      : undefined
  const i = parts.findIndex((p) => p.id === partId)
  if (i < 0) return undefined
  const taken = parts[i]!.taken
  const toPart = renamerBack(taken, i * PART_ID_STEP)
  const toMerged = i === 0 ? (id: string) => id : renamer(ownedIds(taken), i * PART_ID_STEP)
  // DF937: the plan-only edits are in (a stock that does not load: the copy as taken)
  const stock = planStock(plan)
  const own =
    stock === undefined
      ? taken
      : partDesignView(plan, partId, stock).mapOr(taken, (v) => v?.dto ?? taken)
  const { parts: _parts, ...design } = plan.design
  return {
    partId,
    toMerged,
    toPart,
    plan: {
      ...plan,
      design: { ...design, part: own },
      setups: plan.setups.map((s) => ({
        ...s,
        operations: s.operations.map((o) => ({
          ...o,
          designOperationIds: o.designOperationIds
            .filter((id) => partIndexOf(id) === i)
            .map(toPart),
        })),
      })),
    },
  }
}

/**
 * DF930: ids of a plan's merged part (units, skinned profiles) by the part they belong to, each
 * renamed back to its part's own id, in the plan's part order; parts without any left out. A plan of
 * one part gives its part all of them.
 */
export function idsByPart(
  plan: Pick<PlanDTO, 'design'>,
  ids: readonly string[],
): { readonly partId: string; readonly ids: string[] }[] {
  const parts = plan.design.parts
  if (parts === undefined)
    return ids.length === 0 ? [] : [{ partId: plan.design.partId, ids: [...ids] }]
  return parts.flatMap((p, i) => {
    const back = renamerBack(p.taken, i * PART_ID_STEP)
    const own = ids.filter((id) => partIndexOf(id) === i).map(back)
    return own.length === 0 ? [] : [{ partId: p.id, ids: own }]
  })
}

/**
 * Building plan records: create, rebuild from the current design, tool assignment with copy
 * reuse, duplicate. Pure functions over plain DTOs; the commands write the result.
 * Doc: docs/modes/plan-v0.1.md#plans-are-snapshots, docs/modes/plan-v0.1.md#plan-record
 */
import { isDecorType } from './passes/model'
import { finishOf, finishToolCopy } from './passes/finish'
import { bevelDepth, roughingTool } from './passes/rough-tool'
import { syncTiles } from './tiling'
import { issueSummary } from '../../shared/errors/app-error'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { IdGenerator } from '../commands/context'
import {
  circularEdgeDiameter,
  fieldContext,
  partFromDTO,
  type Operation,
  type Part,
} from '../design/operation'
import { enabledPart } from '../design/disabled'
import type { PartDTO } from '../design/part.dto'
import { designToolToDTO } from '../design/tool'
import { stableJson } from '../project/layout'
import { NAME_MAX } from '../library/item'
import type { LibraryItem } from '../library/library-item'
import { deepEqual, takeSnapshot, type SnapshotDTO } from '../library/snapshot'
import type { ProjectDoc, UnitSystem } from '../project/document'
import { Quantity } from '../quantity/quantity'
import type { Direction } from '../geometry/face'
import type { Region2dPort } from '../geometry/2d/port'
import type { OperationGeometry } from '../geometry/model'
import { throughDepths } from '../geometry/through-depth'
import { toGeometryInput } from '../design/geometry-input'
import {
  edgeDependencies,
  keepWithEdge,
  onDependencies,
  operationApproaches,
  placeByTool,
  repairOrder,
  surfaceDirection,
  surfacePlane,
} from './order'
import { changeTool } from './set-stickout'
import { findPlanOperation, loadPlanDTO, type PlanLoadCache } from './plan'
import {
  lengthDTO,
  type LengthDTO,
  type ParkedOperationDTO,
  type PlanDTO,
  type PlanOperationDTO,
  type SetupDTO,
} from './plan.dto'
import { defaultSetupIndex, deriveSetups, newSetup, setupApproach } from './setups'
import { takeDesignSnapshot } from './snapshot'
import { designRecords, planPartIds } from './plan-parts'
import { partStockChanged, replaceStockCopy } from './stock-copy'
import { designToolField, sameDesignToolField } from './design-tool'
import { resolveTool } from './tool-resolution'
import { isAid } from './aids'
import { bevelCutBefore } from './as-cut'
import { cutFirst, cutTest, type CutTest } from './cut'
import { cloneSources, edgeBreakCornerOf, edgeBreakOf } from './clone-groups'
import { alreadyCutOperations } from '../design/already-cut'
import { checkPartFits, sameValue } from './validity'
import {
  bevelRoughables,
  clearPreset,
  defaultPass,
  insertPass,
  orderedPasses,
  passTypesOf,
  roughDefaults,
  syncPasses,
  targetOf,
} from './passes/persisted'
import { orderSkins } from './passes/skin-order'
import { notedIds } from './passes/follow'
import { pruneNotes } from '../design/notes'
import { faceStays, toolFinishStepover } from './passes/facing-finish'
import { METALS } from './strategy'
import { operationEdgeTools, orderPassesByTool, placeNewPasses } from './pass-order'
import { slopeOf, slopeTool } from './passes/slope'

export interface BuildContext {
  readonly ids: IdGenerator
  /** ISO time for `takenAt` of new copies. */
  readonly now: string
  readonly units: UnitSystem
  /** Readable tool items of the library (empty without a library: no tool is assigned). */
  readonly tools: readonly LibraryItem[]
  /**
   * The 2D port (`services.region2d`): tool resolution and the part check then run the checks of
   * general shapes (width, `tabOutside`, …) as `plan.warning.list` does (v0.3 T3).
   */
  readonly region2d?: Region2dPort
}

/** Safe heights (docs/modes/plan-v0.1.md#setup-orientation-work-zero-safe-heights). */
const SAFE_HEIGHTS = {
  clearanceHeight: { mm: '10 mm', inch: '0.4"' },
  retractHeight: { mm: '2 mm', inch: '0.08"' },
} as const

export function defaultLength(source: string, units: UnitSystem): LengthDTO {
  return lengthDTO(Quantity.parse(source, fieldContext('length', units)).unwrap())
}

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/**
 * Drillings of one face direction with equal diameter, bottom, depth (and point angle) and an
 * equal design tool field share one plan operation (a plan operation lies in one setup and has
 * one tool, docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field).
 */
function drillKey(op: Operation, direction: string): string | undefined {
  if (op.kind !== 'drilling') return undefined
  const q = (v: Quantity) => v.exact.toString()
  const depth = op.depth.mapOr('-', q)
  const tool = op.tool.mapOr('-', (t) => stableJson(designToolToDTO(t)))
  return [
    direction,
    q(op.diameter),
    op.bottom,
    depth,
    op.pointAngle.mapOr('-', q),
    tool,
    op.toolLocked ? 'locked' : 'auto',
  ].join('|')
}

/**
 * Chamfers of one face direction with equal angle, width and edge diameter and an equal design
 * tool field share one plan operation, as equal holes do (plan-v0.4.md P-B): the generator cuts
 * them in nearest-neighbour order with one tool. `all` finds the edge.
 */
function chamferKey(
  op: Operation,
  direction: string,
  byId: ReadonlyMap<string, Operation>,
): string | undefined {
  if (op.kind !== 'chamfer') return undefined
  const edge = byId.get(op.edgeOf)
  const edgeDiameter = circularEdgeDiameter(edge)
  // not a round edge: the plan reports it; never grouped
  if (edgeDiameter === undefined) return undefined
  const q = (v: Quantity) => v.exact.toString()
  return [
    'chamfer',
    direction,
    q(op.angle),
    q(op.width),
    q(edgeDiameter),
    op.tool.mapOr('-', (t) => stableJson(designToolToDTO(t))),
    op.toolLocked ? 'locked' : 'auto',
  ].join('|')
}

/**
 * The key the design operations sharing one plan operation have in common, over the part's
 * operations `all`; undefined for an operation planned on its own. A clone source operation and
 * its instances share the source's key, for every kind (hardening DF146 G1, `cloneSources`);
 * an edge break's owned chamfers share its key (EB2, `edgeBreakOf`), its corner pockets another
 * (EB3c, `edgeBreakCornerOf`);
 * other drillings and round chamfers group by their equal values (`drillKey`, `chamferKey`). An
 * already cut operation (`cut`, DF135) never shares with an uncut one: the group would be cut
 * again.
 */
export function groupKeys(
  all: readonly Operation[],
  cut: ReadonlySet<string> = new Set(),
): (op: Operation) => string | undefined {
  const byId = new Map(all.map((o) => [o.id, o]))
  const sources = cloneSources(all)
  return (op) => {
    // SM-10c: operations on a user plane group apart (their own tilted setup)
    const plane = surfacePlane(op.on, byId)
    const direction = plane ?? surfaceDirection(op.on, byId)
    const source = sources.get(op.id)
    // EB2 (proposal-edge-finishes.md EB-F): an edge break's chamfers share one plan operation
    const edgeBreak = edgeBreakOf(op)
    const corners = edgeBreakCornerOf(op)
    const key =
      source !== undefined
        ? ['clone', direction, source].join('|')
        : edgeBreak !== undefined
          ? ['edgeBreak', direction, edgeBreak].join('|')
          : corners !== undefined
            ? ['edgeBreakCorners', direction, corners].join('|')
            : (drillKey(op, direction) ?? chamferKey(op, direction, byId))
    return key === undefined || !cut.has(op.id) ? key : `${key}|cut`
  }
}

/**
 * Groups of design operation ids, one per plan operation, in design order (`all`: the part's;
 * `cut`: its already cut operations).
 */
export function groupOperations(
  ops: readonly Operation[],
  all: readonly Operation[] = ops,
  cut: ReadonlySet<string> = new Set(),
): string[][] {
  const groupKey = groupKeys(all, cut)
  const groups: string[][] = []
  const byKey = new Map<string, string[]>()
  for (const op of ops) {
    const key = groupKey(op)
    const existing = key === undefined ? undefined : byKey.get(key)
    if (existing !== undefined) existing.push(op.id)
    else {
      const g = [op.id]
      groups.push(g)
      if (key !== undefined) byKey.set(key, g)
    }
  }
  return groups
}

/**
 * A rebuild's grouping of the kept plan operations (hardening DF146 G0): in each setup, plan
 * operations with one group key merge into the one machining the operation first in design
 * order, at its place and with its settings; `join` adds a group of new design operations to the
 * kept plan operation of its key (false when there is none: it gets its own). A plan made before
 * Clones (or another equal hole) was added thus plans the source and its instances as one, as
 * `plan.create` does. A cut plan operation and an uncut one never merge (DF135). Ids in design
 * order (path order).
 */
function mergeGroups(
  setups: SetupDTO[],
  ops: readonly Operation[],
  isCut: CutTest,
): { join: (designOperationIds: string[]) => boolean } {
  const byId = new Map(ops.map((o) => [o.id, o]))
  const groupKey = groupKeys(ops)
  const index = new Map(ops.map((o, i) => [o.id, i]))
  const at = (id: string) => index.get(id) ?? Infinity
  const inOrder = (ids: readonly string[]) => [...ids].sort((a, b) => at(a) - at(b))
  const first = (ids: readonly string[]) => Math.min(...ids.map(at))
  const keyOf = (ids: readonly string[], cut: boolean): string | undefined => {
    const op = byId.get(ids[0] ?? '')
    const key = op === undefined ? undefined : groupKey(op)
    return key === undefined ? undefined : `${key}|${cut ? 'cut' : 'uncut'}`
  }
  const all = new Map<string, PlanOperationDTO>()
  for (const s of setups) {
    const keeper = new Map<string, PlanOperationDTO>()
    for (const p of s.operations) {
      const key = isAid(p) ? undefined : keyOf(p.designOperationIds, isCut(p))
      if (key === undefined) continue
      const k = keeper.get(key)
      if (k === undefined || first(p.designOperationIds) < first(k.designOperationIds))
        keeper.set(key, p)
    }
    const merged = new Map<PlanOperationDTO, string[]>()
    s.operations = s.operations.filter((p) => {
      const key = isAid(p) ? undefined : keyOf(p.designOperationIds, isCut(p))
      const k = key === undefined ? undefined : keeper.get(key)
      if (k === undefined || k === p) return true
      merged.set(k, [...(merged.get(k) ?? k.designOperationIds), ...p.designOperationIds])
      return false
    })
    for (const [k, ids] of merged) k.designOperationIds = inOrder(ids)
    for (const [key, k] of keeper) if (!all.has(key)) all.set(key, k)
  }
  return {
    join: (ids) => {
      const key = keyOf(ids, isCut({ designOperationIds: ids }))
      const k = key === undefined ? undefined : all.get(key)
      if (k === undefined) return false
      k.designOperationIds = inOrder([...k.designOperationIds, ...ids])
      return true
    },
  }
}

function newPlanOperation(ids: IdGenerator, designOperationIds: string[]): PlanOperationDTO {
  return { id: ids.next('planOp'), designOperationIds }
}

/**
 * Removes tool copies neither a plan operation, a setup's zeroing tool (DF831) nor a design tool field of the plan's part
 * references, and workholding copies no setup item names (stock and machine copies stay).
 */
export function pruneSnapshots(plan: PlanDTO): void {
  const used = new Set([
    ...plan.setups.flatMap((s) => s.operations.flatMap((o) => o.tool ?? [])),
    // PW8: a roughing pass's own tool (a parked operation's too)
    ...plan.setups.flatMap((s) => s.passes.flatMap((p) => p.tool ?? [])),
    // DF831: the tool that takes Z0 in a setup that mills nothing
    ...plan.setups.flatMap((s) => s.zeroTool?.tool ?? []),
    ...(plan.parked ?? []).flatMap((p) => (p.passes ?? []).flatMap((x) => x.tool ?? [])),
    // a parked plan operation keeps its tool copy for when it comes back (DF106)
    ...(plan.parked ?? []).flatMap((p) => p.operation.tool ?? []),
    ...plan.design.part.operations.flatMap((o) =>
      o.tool?.kind === 'specific' ? [o.tool.snapshotId] : [],
    ),
  ])
  // and workholding copies no setup item names (a rebuild may drop a setup, WL2)
  const devices = new Set(
    plan.setups.flatMap((s) => (s.workholding ?? []).flatMap((i) => i.copyId ?? [])),
  )
  plan.snapshots = plan.snapshots.filter((s) =>
    s.kind === 'tool' ? used.has(s.id) : s.kind !== 'workholding' || devices.has(s.id),
  )
}

/**
 * A new snapshot id not used in the plan: its copies of the design's tool snapshots keep the
 * design's ids, which an id generator does not know about in tests.
 */
export function nextSnapshotId(plan: PlanDTO, ids: IdGenerator): string {
  for (;;) {
    const id = ids.next('snapshot')
    if (!plan.snapshots.some((s) => s.id === id)) return id
  }
}

/**
 * Assigns a library tool: reuses a copy with equal values of the same item, else takes a new
 * one; resets `presetName` (docs/modes/plan-v0.1.md#commands-and-queries-v01).
 */
export function assignTool(
  plan: PlanDTO,
  planOperationId: string,
  item: LibraryItem,
  c: Pick<BuildContext, 'ids' | 'now'>,
): AppResult<void> {
  const ref = findPlanOperation(plan, planOperationId, 'plan.tool.assign')
  if (ref.isErr()) return Ok(undefined)
  const op = plan.setups[ref.unwrap().setup]!.operations[ref.unwrap().index]!
  let snap = equalCopy(plan, item)
  if (snap === undefined) {
    const taken = takeSnapshot(item, nextSnapshotId(plan, c.ids), c.now)
    if (taken.isErr()) return Err(taken.unwrapErr())
    snap = taken.unwrap().toDTO()
    plan.snapshots.push(snap)
  }
  changeTool(plan, op, snap.id)
  clearPreset(plan, op)
  pruneSnapshots(plan)
  return Ok(undefined)
}

/** PW8: the plan's tool copy of `item` (an equal one, else a new copy); its id. */
export function toolCopyOf(
  plan: PlanDTO,
  item: LibraryItem,
  c: Pick<BuildContext, 'ids' | 'now'>,
): AppResult<string> {
  const known = equalCopy(plan, item)
  if (known !== undefined) return Ok(known.id)
  const taken = takeSnapshot(item, nextSnapshotId(plan, c.ids), c.now)
  if (taken.isErr()) return Err(taken.unwrapErr())
  const snap = taken.unwrap().toDTO()
  plan.snapshots.push(snap)
  return Ok(snap.id)
}

/** The plan's tool copy of `item` with its current values, if any. */
function equalCopy(plan: PlanDTO, item: LibraryItem): PlanDTO['snapshots'][number] | undefined {
  const values = item.values.toDTO()
  return plan.snapshots.find(
    (s) => s.kind === 'tool' && s.libraryItemId === item.id && deepEqual(s.values, values),
  )
}

/** Sets the tool copy; a different tool resets `presetName` and the set stickout (`changeTool`). */
function setTool(plan: PlanDTO, op: PlanOperationDTO, snapshotId: string | undefined): void {
  if (op.tool === snapshotId) return
  changeTool(plan, op, snapshotId)
  clearPreset(plan, op)
}

/**
 * Resolves the tool of each listed plan operation from the design tool field, in order
 * (docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field), and marks it
 * `toolSource: 'design'`. Never fails because of a tool: an unresolved one is a finding.
 */
export function resolveAndAssign(
  plan: PlanDTO,
  planOperationIds: readonly string[],
  c: BuildContext,
): AppResult<void> {
  // the part is not changed here: parsed once; the copies are reloaded per operation (a tool
  // assignment adds or prunes them), each parsed once
  const cache: PlanLoadCache = { snapshots: new Map() }
  for (const id of planOperationIds) {
    const loaded = loadPlanDTO(plan, c.units, 'plan.toolResolution', cache)
    if (loaded.isErr()) return Err(loaded.unwrapErr())
    const ref = findPlanOperation(plan, id, 'plan.toolResolution')
    if (ref.isErr()) continue
    const op = plan.setups[ref.unwrap().setup]!.operations[ref.unwrap().index]!
    op.toolSource = 'design'
    delete op.designToolChanged
    const r = resolveTool(loaded.unwrap(), op, c.tools, c.region2d)
    if (r.kind === 'copy') setTool(plan, op, r.snapshotId)
    else if (r.kind === 'none') setTool(plan, op, undefined)
    else if (
      r.kind === 'item' &&
      (op.tool === undefined || op.tool !== equalCopy(plan, r.item)?.id)
    ) {
      const assigned = assignTool(plan, id, r.item, c)
      if (assigned.isErr()) return assigned
    }
  }
  pruneSnapshots(plan)
  return Ok(undefined)
}

function partOf(plan: PlanDTO): AppResult<Part> {
  return partFromDTO(plan.design.part)
}

/**
 * DF1273: whether a through cut of `plan` goes deeper with the setups in `order` than in the
 * default order its tool was chosen for, as what cleared under it then comes later.
 */
function deepensThroughCut(
  plan: PlanDTO,
  order: readonly Direction[],
  c: Pick<BuildContext, 'units' | 'region2d'>,
): boolean {
  const at = (o: OperationGeometry) => order.indexOf(o.direction ?? '+z')
  return loadPlanDTO(plan, c.units, 'plan.create')
    .andThen(({ part, stock }) => toGeometryInput(part, stock, c.region2d))
    .mapOr(true, ({ operations, stock }) => {
      const usual = throughDepths(operations, stock, c.region2d)
      const then = throughDepths(operations, stock, c.region2d, (a, b) => at(a) < at(b))
      // without an entry a cut goes through the whole stock
      return [...usual].some(([id, depth]) => (then.get(id) ?? Infinity) > depth + 1e-6)
    })
}

/**
 * A new `draft` plan: design snapshot, one setup per approach direction in use (default setup
 * order), every operation, suggested tools, default order in each setup.
 * Doc: docs/modes/plan-v0.2.md#setups-from-face-directions
 */
export function createPlan(
  doc: ProjectDoc,
  args: {
    partId: string
    name?: string
    machine?: LibraryItem
    /** PF6: the parts planned together (`partIds`, plan-parts.ts); absent = `partId` alone. */
    parts?: readonly string[]
  },
  c: BuildContext,
  where: string,
): AppResult<PlanDTO> {
  const taken = takeDesignSnapshot(doc, args.partId, c.now, where, [], args.parts, c.region2d)
  if (taken.isErr()) return Err(taken.unwrapErr())
  const { design, stock, tools } = taken.unwrap()
  const part = partFromDTO(design.part)
  if (part.isErr()) return Err(part.unwrapErr().withContext(where))
  const id = c.ids.next('plan')
  const operations = groupOperations(
    part.unwrap().operations,
    part.unwrap().operations,
    alreadyCutOperations(design.part),
  ).map((g) => newPlanOperation(c.ids, g))
  const heights = safeHeights(c.units)
  const plan: PlanDTO = {
    id,
    name: args.name ?? `Plan ${Object.keys(doc.plans).length + 1}`,
    status: 'draft',
    design,
    snapshots: [stock, ...tools],
    // one setup holding every operation while tools are suggested; derived below
    setups: [{ ...newSetup('-', '+z', heights, []), operations }],
  }
  if (args.machine !== undefined) {
    const m = takeSnapshot(args.machine, nextSnapshotId(plan, c.ids), c.now)
    if (m.isErr()) return Err(m.unwrapErr().withContext(where))
    plan.snapshots.push(m.unwrap().toDTO())
    plan.machine = m.unwrap().id
  }
  const assigned = resolveAndAssign(
    plan,
    operations.map((o) => o.id),
    c,
  )
  if (assigned.isErr()) return Err(assigned.unwrapErr().withContext(where))
  // tools are resolved first: the default order keeps operations of one tool adjacent
  const suggested = plan.setups[0]!.operations
  plan.setups = deriveSetups(
    suggested,
    part.unwrap(),
    (d, setups, plane) => newSetup(c.ids.next('setup'), d, heights, setups, undefined, plane),
    c.region2d,
    (order) => deepensThroughCut(plan, order, c),
  )
  // PW4: every operation's default passes (one-for-one)
  syncPasses(plan)
  const rough = chooseRoughTools(plan, c)
  if (rough.isErr()) return Err(rough.unwrapErr().withContext(where))
  // DF601 (BR-E): a bevel wider than its V-bit's cutting edge is roughed by default
  const bevels = addBevelRoughs(plan, new Set(operations.map((o) => o.id)), c)
  if (bevels.isErr()) return Err(bevels.unwrapErr().withContext(where))
  // DF299: a sloped floor's slope finish by default
  const slope = addSlopeFinishes(plan, part.unwrap(), new Set(operations.map((o) => o.id)), c)
  if (slope.isErr()) return Err(slope.unwrapErr().withContext(where))
  addFacingFinishes(plan, new Set(operations.map((o) => o.id)), c.units)
  const finishes = chooseFinishTools(plan, c)
  if (finishes.isErr()) return Err(finishes.unwrapErr().withContext(where))
  // DF984: with every pass known, the ones with their own tool count in the order
  orderPassesByTool(plan, part.unwrap(), c.region2d)
  return Ok(plan)
}

/**
 * PW8: a tool for every `rough` pass without one (a hex recess's default roughing, a pass added
 * without a tool): `roughingTool`'s choice, copied into the plan; none fits: it stays without
 * (`plan.roughingNoTool`). Mutates `plan`.
 */
export function chooseRoughTools(
  plan: PlanDTO,
  c: Pick<BuildContext, 'ids' | 'now' | 'tools' | 'units' | 'region2d'>,
): AppResult<void> {
  for (const s of plan.setups)
    for (const p of s.passes) {
      if (p.type !== 'rough' || p.tool !== undefined) continue
      const choice = roughingTool(
        plan,
        p.targets.map((t) => t.op),
        c,
      )
      if (choice.isErr()) return Err(choice.unwrapErr())
      const found = choice.unwrap()
      if (found === undefined) continue
      if (found.kind === 'copy') changeTool(plan, p, found.snapshotId)
      else {
        const id = toolCopyOf(plan, found.item, c)
        if (id.isErr()) return Err(id.unwrapErr())
        changeTool(plan, p, id.unwrap())
      }
    }
  return Ok(undefined)
}

/** EB7: a fillet wider than this (mm) is roughed by default (proposal-edge-finishes.md § Plan passes). */
export const FILLET_ROUGH_MIN = 2

/** A chamfer's width in a DTO (mm). */
const lengthMm = (q: LengthDTO | undefined): number =>
  q === undefined ? 0 : Quantity.fromDTO(q).mapOr(0, (v) => v.canonical)

/**
 * DF601 (BR-E), EB7: whether a rough pass is the default of chamfer operation `o`: its widest bevel
 * is wider than its V-bit's cutting edge, or its round wider than `FILLET_ROUGH_MIN` whatever
 * finishes it (proposal-edge-finishes.md § Plan passes). Of a bevel already cut narrower only the
 * strip still to cut counts (`bevelCutBefore`).
 */
function wideBevel(plan: PlanDTO, o: PlanOperationDTO): boolean {
  // EB2: an edge break's group of loop chamfers, one size: the widest decides
  const bevels = bevelRoughables(plan, o)
  if (bevels.length === 0 || bevels.some((d) => bevelDepth(d) === undefined)) return false
  const width = Math.max(...bevels.map((d) => lengthMm(d.width)))
  if (bevels.every((d) => d.radius !== undefined)) return width > FILLET_ROUGH_MIN + 1e-9
  const vbit = plan.snapshots.find((x) => x.id === o.tool)
  if (vbit?.kind !== 'tool' || vbit.values.type !== 'chamferMill') return false
  const edge = (lengthMm(vbit.values.diameter) - lengthMm(vbit.values.tipDiameter)) / 2
  const strip = Math.max(
    ...bevels.map((d) => lengthMm(d.width) - bevelCutBefore(plan.design.part, d)),
  )
  return strip > edge + 1e-9
}

/**
 * DF1123: the operations of `plan` kept from `before` whose bevel has become wide since: it was not
 * before, so nobody has left its roughing out.
 */
function widenedBevels(plan: PlanDTO, before: PlanDTO): string[] {
  const old = new Map(before.setups.flatMap((s) => s.operations).map((o) => [o.id, o]))
  return plan.setups.flatMap((s) =>
    s.operations.flatMap((o) => {
      const was = old.get(o.id)
      if (was === undefined || !wideBevel(plan, o) || wideBevel(before, was)) return []
      const widest = (p: PlanDTO, x: PlanOperationDTO) =>
        Math.max(0, ...bevelRoughables(p, x).map((d) => lengthMm(d.width)))
      return widest(plan, o) > widest(before, was) + 1e-9 ? [o.id] : []
    }),
  )
}

/**
 * DF601 (BR-E, edge-chamfers.md § Roughing a wide bevel): each listed plan operation that is a
 * loop chamfer wider than its V-bit's cutting edge, w > (DC − dt) / 2 (the V-bit would cut it in
 * E4a levels), gets a `rough` pass before its chamfer pass, with `roughingTool`'s flat end mill,
 * when one fits; none fits, or a narrower bevel: no pass (Add pass offers it). EB7: a fillet's
 * group (every edge a round) when its radius is over `FILLET_ROUGH_MIN`. Mutates `plan`.
 */
export function addBevelRoughs(
  plan: PlanDTO,
  planOperationIds: ReadonlySet<string>,
  c: Pick<BuildContext, 'ids' | 'now' | 'tools' | 'units' | 'region2d'>,
): AppResult<void> {
  for (const s of plan.setups)
    for (const o of s.operations) {
      if (!planOperationIds.has(o.id) || o.tileOf !== undefined || o.aid !== undefined) continue
      if (!passTypesOf(plan, o).includes('rough')) continue
      if (s.passes.some((p) => p.type === 'rough' && targetOf(p, o.id) !== undefined)) continue
      if (!wideBevel(plan, o)) continue
      const choice = roughingTool(plan, [o.id], c)
      if (choice.isErr()) return Err(choice.unwrapErr())
      const found = choice.unwrap()
      if (found === undefined) continue
      const tool = found.kind === 'copy' ? Ok(found.snapshotId) : toolCopyOf(plan, found.item, c)
      if (tool.isErr()) return Err(tool.unwrapErr())
      const pass = {
        ...defaultPass(o, 'rough', new Set(s.passes.map((p) => p.id))),
        params: roughDefaults(plan, o),
        tool: tool.unwrap(),
      }
      // before the chamfer's own pass: the roughing runs first
      const at = s.passes.findIndex((p) => targetOf(p, o.id) !== undefined)
      if (at < 0) s.passes.push(pass)
      else s.passes.splice(at, 0, pass)
    }
  return Ok(undefined)
}

/**
 * UX audit 2026-12-08 #3 (hardening DF299): a sloped floor gets its slope finish by default. Each
 * listed plan operation (new to the plan, or its floor sloped since the last rebuild) whose design
 * operation is sloped and takes a `slope` pass gets one with `slopeTool`'s automatic tool, when a
 * library tool fits and the operation has none yet; no tool fits: no pass (the `slopeSteps`
 * finding says so, with its fix). Mutates `plan`.
 * Doc: docs/modes/sloped-floor.md#finishing-the-slope-pass
 */
export function addSlopeFinishes(
  plan: PlanDTO,
  part: Part,
  planOperationIds: ReadonlySet<string>,
  c: Pick<BuildContext, 'ids' | 'now' | 'tools'>,
): AppResult<void> {
  for (const s of plan.setups) {
    let added = false
    for (const o of s.operations) {
      if (!planOperationIds.has(o.id) || o.tileOf !== undefined || o.aid !== undefined) continue
      if (!passTypesOf(plan, o).includes('slope')) continue
      if (s.passes.some((p) => p.type === 'slope' && targetOf(p, o.id) !== undefined)) continue
      const tilt = slopeOf(
        part,
        part.operations.find((d) => d.id === o.designOperationIds[0]),
      )
      const item = tilt === undefined ? undefined : slopeTool(tilt.angle, tilt.widest, c.tools)
      if (item === undefined) continue
      const id = toolCopyOf(plan, item, c)
      if (id.isErr()) return Err(id.unwrapErr())
      const pass = defaultPass(o, 'slope', new Set(s.passes.map((p) => p.id)))
      // where a pass the user adds goes: right after the operation's last pass
      changeTool(plan, pass, id.unwrap())
      insertPass(s.passes, pass, o.id)
      added = true
    }
    if (added) s.passes = orderedPasses(s)
  }
  return Ok(undefined)
}

/**
 * DF988, DF1002: each listed (new) plan operation that faces metal and leaves the face
 * (`faceStays`) gets a floor pass cut One way with rows `FACE_FINISH_STEPOVER` × its tool apart;
 * the levels above keep the clearing's pattern. Stored values: an operation the plan has keeps its
 * passes. Mutates `plan`.
 * Doc: docs/modes/plan-v0.1.md#a-face-that-stays-df988, #the-floor-levels-own-pattern-df1002
 */
export function addFacingFinishes(
  plan: PlanDTO,
  planOperationIds: ReadonlySet<string>,
  units: UnitSystem,
): void {
  const stock = plan.snapshots.find((x) => x.id === plan.design.part.stock)
  if (stock?.kind !== 'stock' || !METALS.has(stock.values.material.class)) return
  const all = plan.design.part.operations
  for (const s of plan.setups) {
    let added = false
    for (const o of s.operations) {
      if (!planOperationIds.has(o.id) || o.tileOf !== undefined || o.aid !== undefined) continue
      const design = all.find((d) => d.id === o.designOperationIds[0])
      if (!faceStays(design, all)) continue
      if (!s.passes.some((p) => p.type === 'clear' && targetOf(p, o.id) !== undefined)) continue
      if (s.passes.some((p) => p.type === 'floor' && targetOf(p, o.id) !== undefined)) continue
      const pass = defaultPass(o, 'floor', new Set(s.passes.map((p) => p.id)))
      // DF1002: only the floor level One way; the clearing keeps its pattern
      pass.params = { ...pass.params, floorPattern: 'oneWay' }
      const stepover = toolFinishStepover(plan, o.tool, units)
      if (stepover !== undefined) pass.feeds = { overrides: { stepover } }
      insertPass(s.passes, pass, o.id)
      added = true
    }
    if (added) s.passes = orderedPasses(s)
  }
}

/**
 * DF1359: a tool for each surface finish whose pass has none, last, when the plan's other tools are
 * known: one of them, else the library's (`finishTool`). None: `noTool`. Mutates `plan`.
 * Doc: docs/modes/surface-finish.md#plan
 */
export function chooseFinishTools(
  plan: PlanDTO,
  c: Pick<BuildContext, 'ids' | 'now' | 'tools'>,
): AppResult<void> {
  for (const s of plan.setups)
    for (const p of s.passes) {
      if (p.tool !== undefined || !isDecorType(p.type)) continue
      const finish = finishOf(
        plan,
        s.operations.find((o) => o.id === p.targets[0]?.op),
      )
      if (finish === undefined) continue
      const id = finishToolCopy(plan, finish, c, (item) => toolCopyOf(plan, item, c))
      if (id.isErr()) return Err(id.unwrapErr())
      if (id.unwrap() !== undefined) changeTool(plan, p, id.unwrap())
    }
  return Ok(undefined)
}

/** The default clearance height (plan.setup.update's `auto` restores it, WH-C). */
export const defaultClearance = (units: UnitSystem): LengthDTO =>
  defaultLength(SAFE_HEIGHTS.clearanceHeight[units], units)

function safeHeights(units: UnitSystem): Pick<SetupDTO, 'clearanceHeight' | 'retractHeight'> {
  return {
    clearanceHeight: defaultLength(SAFE_HEIGHTS.clearanceHeight[units], units),
    retractHeight: defaultLength(SAFE_HEIGHTS.retractHeight[units], units),
  }
}

const RANK: Record<Operation['kind'], number> = {
  facing: 0,
  drilling: 1,
  pocket: 2,
  chamfer: 3,
  line: 3,
  profile: 4,
  // DF234 LZ7: drawn by the laser after the setup's cuts
  mark: 5,
  // DF1359: after the setup's cuts, before one that frees the part (surface-finish.md § Plan)
  surfaceFinish: 3.5,
}

/**
 * The plan with its design snapshot replaced by the current design: plan operations matched by
 * design operation id keep tool, preset, overrides, strategy and setup; ones whose operations are
 * gone are dropped; a drilling group whose holes no longer match splits (the split-off ones keep
 * the settings); new design operations get new plan operations with a suggested tool, placed by
 * the default group order in the last setup of their direction (a new direction: a new setup at
 * its default position; an operation whose direction changed moves the same way); empty setups
 * are removed; then each setup's order is repaired so every `on` dependency holds.
 * Doc: docs/modes/plan-v0.2.md#merge-split-reorder The
 * rebuilt plan takes the part's stock when that changed (DF697,
 * docs/modes/plan-v0.1.md#the-plans-stock-copy-df697), else keeps its own copy; the part and the
 * workholding must fit it (else `model.invariant`, the plan unchanged).
 * Plan-only edits are discarded (the command checks the flag).
 */
export function rebuildPlan(
  current: PlanDTO,
  doc: ProjectDoc,
  c: BuildContext,
  where: string,
  /**
   * DF106: rebuild from the plan's own snapshot (its plan edits kept) instead of the current
   * design, after its own disabled list changed: Design changes are not taken.
   */
  own = false,
): AppResult<PlanDTO> {
  const taken = own
    ? Ok(ownSnapshot(current, doc))
    : takeDesignSnapshot(
        doc,
        current.design.partId,
        c.now,
        where,
        current.disabled,
        // PF6: the same parts, in the same order (their ids stay)
        current.design.parts === undefined ? undefined : planPartIds(current),
        c.region2d,
      )
  if (taken.isErr()) return Err(taken.unwrapErr())
  const { design, stock, tools } = taken.unwrap()
  const plan = copy(current)
  // DF697: the part's stock when it is another one than the plan took (its id may be the same);
  // a copy updated from the library in the plan alone stays, with the stock it was taken from
  const restocked =
    !own && (design.part.stock !== current.design.part.stock || partStockChanged(current, doc))
  if (restocked) {
    const issues = replaceStockCopy(plan, stock, c.units)
    if (issues.length > 0)
      return fail('model.invariant', `the new stock does not fit: ${issueSummary(issues)}`, {
        issues,
        where,
        data: { planId: plan.id },
      })
  }
  // tiling (DF184): the tile copies sit out the rebuild and follow tile 1 after it
  const aside = plan.setups.filter((s) => s.tile !== undefined && s.tile.index > 0)
  plan.setups = plan.setups.filter((s) => !aside.includes(s))
  const before = current.design.taken
  plan.design =
    restocked || current.design.stock === undefined
      ? design
      : { ...design, stock: copy(current.design.stock) }
  // copies of new design tool snapshots; an existing copy stays (it follows the library itself)
  for (const t of tools) if (!plan.snapshots.some((s) => s.id === t.id)) plan.snapshots.push(t)
  const part = partOf(plan)
  if (part.isErr()) return Err(part.unwrapErr().withContext(where))
  const ops = part.unwrap().operations
  const byId = new Map(ops.map((o) => [o.id, o]))
  const cutOps = alreadyCutOperations(plan.design.part)
  // DF106: design operations that still exist but are off (in the design or in this plan); a
  // plan operation of only such operations is parked, not dropped, and comes back when they do
  // PF6: each planned part's record with the plan's ids
  const records = designRecords(current, doc)
  const exists = new Set([
    ...records.flatMap((r) => r.operations.map((o) => o.id)),
    ...(own ? current.design.taken.operations.map((o) => o.id) : []),
  ])
  const isOff = (ids: readonly string[]) =>
    ids.length > 0 && ids.every((id) => exists.has(id) && !byId.has(id))
  const parked: ParkedOperationDTO[] = []
  const planEdits = new Map(current.design.part.operations.map((o) => [o.id, o]))
  const takenById = new Map(current.design.taken.operations.map((o) => [o.id, o]))
  // kept plan operations per setup (a drilling group whose holes no longer match splits)
  const setups: SetupDTO[] = plan.setups.map((s) => {
    const kept: PlanOperationDTO[] = []
    s.operations.forEach((p, index) => {
      // alignment aids are no design operation: a rebuild keeps them in place (S20)
      if (isAid(p)) {
        kept.push(p)
        return
      }
      const ids = p.designOperationIds.filter((id) => byId.has(id))
      if (ids.length === 0) {
        if (isOff(p.designOperationIds)) {
          // the plan's own edits of its design operations go with it (a settled plan's toggle)
          const edits = p.designOperationIds.flatMap((id) => {
            const e = planEdits.get(id)
            return e !== undefined && !sameValue(e, takenById.get(id)) ? [copy(e)] : []
          })
          parked.push({
            setupId: s.id,
            index,
            operation: p,
            ...(own && edits.length > 0 ? { edits } : {}),
          })
        }
        return
      }
      const groups = groupOperations(
        ids.map((id) => byId.get(id)!),
        ops,
        cutOps,
      )
      kept.push({ ...p, designOperationIds: groups[0]! })
      for (const g of groups.slice(1))
        kept.push({ ...copy(p), id: c.ids.next('planOp'), designOperationIds: g })
    })
    return { ...s, operations: kept }
  })
  // DF106: parked plan operations whose design operations are all back return with their
  // settings, at their place when their setup is still there; others stay parked while off
  const usedIds = new Set(setups.flatMap((s) => s.operations.map((p) => p.id)))
  const restored: PlanOperationDTO[] = []
  const loose: PlanOperationDTO[] = []
  for (const entry of current.parked ?? []) {
    const ids = entry.operation.designOperationIds
    if (ids.length > 0 && ids.every((id) => byId.has(id))) {
      const p = copy(entry.operation)
      if (usedIds.has(p.id)) p.id = c.ids.next('planOp')
      usedIds.add(p.id)
      restored.push(p)
      const home = setups.find((s) => s.id === entry.setupId)
      if (home === undefined) loose.push(p)
      else home.operations.splice(Math.min(entry.index, home.operations.length), 0, p)
    } else if (isOff(ids)) {
      const { edits, ...rest } = entry
      // a rebuild from the design discards plan edits; a toggle keeps them
      parked.push(own && edits !== undefined ? { ...rest, edits } : rest)
    }
  }
  if (parked.length > 0) plan.parked = parked
  else delete plan.parked
  const keepers = mergeGroups(setups, ops, cutTest(plan.design.part))
  const covered = new Set([
    ...setups.flatMap((s) => s.operations.flatMap((p) => p.designOperationIds)),
    ...loose.flatMap((p) => p.designOperationIds),
  ])
  const fresh = groupOperations(
    ops.filter((o) => !covered.has(o.id)),
    ops,
    cutOps,
  )
    .filter((g) => !keepers.join(g))
    .map((g) => newPlanOperation(c.ids, g))
  // SM-10c: by approach (a user plane's operations to its tilted setup)
  const direction = operationApproaches(
    [...setups.flatMap((s) => s.operations), ...loose, ...fresh],
    part.unwrap(),
  )
  // an operation whose `on` changed direction moves like a new one
  const placed: PlanOperationDTO[] = []
  for (const s of setups)
    s.operations = s.operations.filter((p) => {
      if (isAid(p)) return true
      const same = direction.get(p.id) === setupApproach(s)
      if (!same) placed.push(p)
      return same
    })
  placed.push(...loose, ...fresh)
  // an aid ranks as a drilling (holes) or last (marks), alignment.md § Alignment aids (Order)
  const rank = (p: PlanOperationDTO) =>
    p.aid !== undefined
      ? p.aid.kind === 'registrationHole'
        ? RANK.drilling
        : Infinity
      : RANK[byId.get(p.designOperationIds[0]!)!.kind]
  const owner = new Map<string, string>()
  for (const s of setups)
    for (const p of s.operations) for (const d of p.designOperationIds) owner.set(d, p.id)
  const heights = setups[0]!
  // DF135: new work never goes into a setup before the last one with cut operations (the part
  // would have to be flipped back): a new setup at the end (docs/modes/cut-state.md#setups-and-work-zero)
  const isCut = cutTest(plan.design.part)
  const lastCut = setups.findLastIndex((s) => s.operations.some(isCut))
  for (const p of placed) {
    const d = direction.get(p.id) ?? '+z'
    // after the setups holding its dependencies (E4b: a bottom chamfer after its through
    // profile's setup of another direction)
    const deps = new Set(
      p.designOperationIds.flatMap((id) => {
        const o = byId.get(id)
        return o === undefined
          ? []
          : [...onDependencies(o), ...edgeDependencies(o)].flatMap((x) => owner.get(x) ?? [])
      }),
    )
    const after = Math.max(
      setups.findLastIndex((s) => s.operations.some((q) => deps.has(q.id))),
      isCut(p) ? -1 : lastCut - 1,
    )
    // the last setup of its direction, else a new setup at its default position
    let target = setups.findLast(
      (s, i) => setupApproach(s) === d && i >= after && (isCut(p) || i >= lastCut),
    )
    if (target === undefined) {
      const plane = part.unwrap().planes?.find((x) => x.id === d)
      target =
        plane === undefined
          ? newSetup(c.ids.next('setup'), d as Direction, heights, setups)
          : newSetup(c.ids.next('setup'), plane.face, heights, setups, undefined, plane)
      // a tilted setup after the axis setups (SM-10c)
      const home = plane === undefined ? defaultSetupIndex(setups, d as Direction) : setups.length
      const at = Math.max(home, after + 1, isCut(p) ? 0 : lastCut + 1)
      setups.splice(at, 0, target)
    }
    for (const id of p.designOperationIds) owner.set(id, p.id)
    // after the last operation of an earlier or equal group, and after its `on` dependencies
    const list = target.operations
    let at = 0
    list.forEach((q, i) => {
      if (rank(q) <= rank(p)) at = i + 1
    })
    for (const id of p.designOperationIds) {
      const o = byId.get(id)
      // its `on` surface's operation and a chamfer's edge (T1) come first
      for (const d of o === undefined ? [] : [...onDependencies(o), ...edgeDependencies(o)]) {
        const dep = list.findIndex((q) => q.id === owner.get(d))
        at = Math.max(at, dep + 1)
      }
    }
    list.splice(at, 0, p)
  }
  for (const s of setups) s.operations = repairOrder(s.operations, part.unwrap())
  // an empty setup is removed; one left with only alignment aids is kept with them, never
  // dropped silently (S20, DF78 known gap closed: `plan.aid` info `onlyAids`); a plan keeps at
  // least one setup
  const used = setups.filter((s) => s.operations.length > 0)
  plan.setups = used.length > 0 ? used : setups.slice(0, 1)
  pruneSnapshots(plan)
  // the design fits the design's stock; the plan's own stock copy may differ
  const stockCopy = plan.snapshots.find((x) => x.id === plan.design.part.stock)
  if (stockCopy === undefined)
    return fail('input.malformed', `plan ${plan.id}: the stock copy is missing`, { where })
  const fits = checkPartFits(plan.design.part, stockCopy, where, c.region2d)
  if (fits.isErr()) return Err(fits.unwrapErr().withContext(where, { planId: plan.id }))
  // re-resolve `design` tools whose design tool field changed; plan assignments stay, flagged
  const changed: string[] = []
  const freshIds = new Set(fresh.map((p) => p.id))
  const restoredIds = new Set(restored.map((p) => p.id))
  for (const s of plan.setups)
    for (const p of s.operations) {
      if (freshIds.has(p.id)) continue
      // a restored one: its design tool is resolved again when it came from the design; a
      // tool assigned in the plan stays (no earlier tool field to compare with)
      if (restoredIds.has(p.id)) {
        if (p.toolSource === 'design') changed.push(p.id)
        continue
      }
      if (sameDesignToolField(designToolField(before, p), designToolField(design.part, p))) continue
      if (p.toolSource === 'design') changed.push(p.id)
      else p.designToolChanged = true
    }
  const resolved = [...changed, ...fresh.map((p) => p.id)]
  const assigned = resolveAndAssign(plan, resolved, c)
  if (assigned.isErr()) return Err(assigned.unwrapErr().withContext(where))
  // with tools known: a new operation moves to where it adds the fewest tool changes (order
  // v2), and a resolved chamfer sharing its edge operation's tool joins it (F7)
  for (const s of plan.setups) {
    const placedByTool = placeByTool(
      s.operations,
      part.unwrap(),
      freshIds,
      c.region2d,
      operationEdgeTools(s),
    )
    s.operations = keepWithEdge(placedByTool, part.unwrap(), new Set(resolved))
    // DF135: cut operations were machined before every uncut one
    // (an `on` dependency still comes first: a repair moves it back)
    if (s.operations.some(isCut))
      s.operations = repairOrder(cutFirst(s.operations, isCut), part.unwrap())
  }
  for (const t of aside) {
    const at = plan.setups.findIndex((s) => s.id === t.tile!.group)
    if (at < 0) continue
    let k = at
    while (plan.setups[k + 1]?.tile?.group === t.tile!.group) k++
    plan.setups.splice(k + 1, 0, t)
  }
  const synced = syncTiles(plan, undefined, () => c.ids.next('planOp'))
  // PW4: kept operations keep their passes, new ones get their defaults
  syncPasses(synced, current)
  const rough = chooseRoughTools(synced, c)
  if (rough.isErr()) return Err(rough.unwrapErr().withContext(where))
  // DF601 (BR-E): a new wide bevel is roughed by default (a kept one keeps its passes, DF1123:
  // unless it was widened)
  const wide = new Set([...freshIds, ...widenedBevels(synced, current)])
  const bevels = addBevelRoughs(synced, wide, c)
  if (bevels.isErr()) return Err(bevels.unwrapErr().withContext(where))
  // DF299: a new sloped floor, or one sloped since, gets its slope finish by default
  const flatBefore = (id: string | undefined) => {
    const o = before.operations.find((x) => x.id === id)
    return o !== undefined && (o.kind === 'pocket' || o.kind === 'facing') && o.slope === undefined
  }
  const slopeIds = new Set([
    ...freshIds,
    ...synced.setups.flatMap((s) =>
      s.operations.filter((o) => flatBefore(o.designOperationIds[0])).map((o) => o.id),
    ),
  ])
  const slope = addSlopeFinishes(synced, part.unwrap(), slopeIds, c)
  if (slope.isErr()) return Err(slope.unwrapErr().withContext(where))
  addFacingFinishes(synced, new Set(freshIds), c.units)
  const finishes = chooseFinishTools(synced, c)
  if (finishes.isErr()) return Err(finishes.unwrapErr().withContext(where))
  // DF984: a new pass with its own tool joins that tool's run where the order allows
  const keptPasses = new Set(current.setups.flatMap((s) => s.passes.map((p) => p.id)))
  for (const p of current.parked ?? []) for (const q of p.passes ?? []) keptPasses.add(q.id)
  for (const s of synced.setups)
    placeNewPasses(synced, s, (p) => !keptPasses.has(p.id), part.unwrap(), c.region2d)
  // the parts of a skin pass, smallest first (an Apply runs no document hook)
  orderSkins(synced, c.region2d)
  // DF1533: an Apply runs no document hooks
  pruneNotes(synced, notedIds(synced))
  return Ok(synced)
}

/**
 * The plan's own design snapshot with its disabled list applied again (DF106): `taken` and the
 * snapshot time stay; `part` is `taken` with the plan's edits (its version of each operation it
 * still has) minus the plan's disabled items. Tool snapshots of re-enabled operations come from
 * the document when the plan no longer holds them.
 */
function ownSnapshot(
  plan: PlanDTO,
  doc: ProjectDoc,
): { design: PlanDTO['design']; stock: PlanDTO['snapshots'][number]; tools: SnapshotDTO[] } {
  const edited = new Map([
    // the plan's edits of parked operations (DF106), then of the ones it has
    ...(plan.parked ?? []).flatMap((p) => (p.edits ?? []).map((o) => [o.id, o] as const)),
    ...plan.design.part.operations.map((o) => [o.id, o] as const),
  ])
  const merged: PartDTO = {
    ...plan.design.taken,
    operations: plan.design.taken.operations.map((o) => edited.get(o.id) ?? o),
  }
  const part = copy(enabledPart(merged, plan.disabled ?? []))
  const stock = plan.snapshots.find((x) => x.id === part.stock)!
  const tools = part.operations.flatMap((o) => {
    const id = o.tool?.kind === 'specific' ? o.tool.snapshotId : undefined
    if (id === undefined || plan.snapshots.some((x) => x.id === id)) return []
    const t = Object.hasOwn(doc.snapshots, id) ? doc.snapshots[id] : undefined
    return t?.kind === 'tool' ? [copy(t)] : []
  })
  return { design: { ...plan.design, part }, stock, tools }
}

/**
 * Deep copy with a new id; status `settledDesign` (docs/modes/plan-v0.1.md#plan-status). It
 * names the plans it comes from (`duplicateOf`), so a run stopped on them resumes on the copy
 * (hardening DF85, docs/modes/run-machine.md#section-resume-m5).
 */
export function duplicatePlan(source: PlanDTO, id: string, name: string | undefined): PlanDTO {
  const { statusBeforeArchive: _, ...rest } = copy(source)
  const copyName = `${source.name.slice(0, NAME_MAX - ' (copy)'.length)} (copy)`
  return {
    ...rest,
    id,
    name: name ?? copyName,
    status: 'settledDesign',
    duplicateOf: [...(source.duplicateOf ?? []), source.id],
  }
}

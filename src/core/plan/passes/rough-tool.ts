/**
 * PW8: the tool a `rough` pass gets when it is added without one (proposal § Implementation
 * (PW8)): the first library tool, in Design's auto-choice order, that fits every target's
 * roughing operation (R1's fit rules: within 0.6 × the narrowest width, a hex recess's within
 * 0.8 × across flats, HX-E) and is larger than an operation's own tool, else it saves nothing
 * (UXP5); a hex recess's hole end mill first when it fits (HX-C).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import { toGeometryInput } from '../../design/geometry-input'
import { pocketSides } from '../../design/open-faces'
import { partFromDTO, type Part } from '../../design/operation'
import type { OperationDTO } from '../../design/part.dto'
import {
  dfmTool,
  fitOf,
  fittingLibraryTools,
  partWaste,
  type ChoiceInput,
} from '../../design/tool-choice'
import { boxesOutside } from '../../design/copies-outside'
import { partFace } from '../../design/workpiece'
import { regionArea, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import { isRegion2dTrap } from '../../geometry/2d/traps'
import type { PartGeometryInput } from '../../geometry/model'
import { faceRectangle, openReach, openRegion, type FaceRect } from '../../geometry/open-sides'
import { pocketRegion } from '../../geometry/outline'
import { ROUGHING_SHARE } from '../../geometry/tool-fit'
import { clogsInClosedCut, machineLimits } from '../../feeds-speeds/suggest'
import type { LibraryItem } from '../../library/library-item'
import { Machine } from '../../library/machine'
import type { Rigidity } from '../../library/machine.dto'
import { Snapshot } from '../../library/snapshot'
import { Stock } from '../../library/stock'
import { Tool } from '../../library/tool'
import type { UnitSystem } from '../../project/document'
import type { PlanDTO } from '../plan.dto'
import { partIndexOf, planPartFrames } from '../plan-parts'
import { withPlanReliefs } from '../relief-tools'
import { Quantity } from '../../quantity/quantity'
import { bevelRoughables, roughable } from './persisted'
import { ownPassTarget, roughedPlanOperation, roughingFor } from './roughing'

/** A plan tool copy (its id) or a library tool to copy into the plan. */
export type RoughTool =
  | { readonly kind: 'copy'; readonly snapshotId: string }
  | { readonly kind: 'library'; readonly item: LibraryItem }

/** The tool copy of snapshot `id` in the plan, if it is one. */
function planTool(plan: PlanDTO, id: string | undefined): Tool | undefined {
  const dto = plan.snapshots.find((s) => s.id === id)
  if (dto === undefined) return undefined
  const s = Snapshot.fromDTO(dto)
  return s.isOk() && s.unwrap().values instanceof Tool ? (s.unwrap().values as Tool) : undefined
}

/** What a roughing tool choice reads: the library, the units and the 2D port. */
export interface RoughToolContext {
  readonly tools: readonly LibraryItem[]
  readonly units: UnitSystem
  readonly region2d?: Region2dPort | undefined
}

/**
 * The tool for a `rough` pass on plan operations `targets` (of one setup); undefined when no
 * tool fits them all (the pass then waits for one: `plan.roughingNoTool`).
 */
export function roughingTool(
  plan: PlanDTO,
  targets: readonly string[],
  c: RoughToolContext,
): AppResult<RoughTool | undefined> {
  const clears = clearsChips(plan)
  const bevel = bevelRoughTool(plan, targets, c.tools, clears)
  if (bevel !== 'none') return Ok(bevel)
  return roughingFits(plan, targets, c).map((f) => {
    if (f === undefined) return undefined
    // HX-C: a hex recess is roughed with its hole's end mill when it fits
    if (f.hexCopy !== undefined) return { kind: 'copy', snapshotId: f.hexCopy }
    // UXP5: one no larger than every target's own tool would only add a tool change
    const own = smallestOwnTool(plan, targets)
    const found = f.items.find((i) => {
      const t = i.values as Tool
      return clears(t) && t.diameter.canonical > own + 1e-9
    })
    return found === undefined ? undefined : { kind: 'library', item: found }
  })
}

/** The smallest Ø (mm) among the targets' own tools; 0 while none has one. */
function smallestOwnTool(plan: PlanDTO, targets: readonly string[]): number {
  const own = plan.setups
    .flatMap((s) => s.operations)
    .filter((o) => targets.includes(o.id))
    .flatMap((o) => planTool(plan, o.tool)?.diameter.canonical ?? [])
  return own.length === 0 ? 0 : Math.min(...own)
}

/**
 * TP4, SF10: whether a roughing pass of `plan` may be given a tool: not one that
 * `feeds.manyFlutes` would warn about (the same rule, `clogsInClosedCut`, on the plan's stock and
 * machine). Doc: docs/modes/roughing.md#tool-automatic-or-the-users-choice
 */
function clearsChips(plan: PlanDTO): (t: Tool) => boolean {
  const stock = planCopy(plan, plan.design.part.stock)
  if (!(stock instanceof Stock)) return () => true
  const rigidity = planRigidity(plan)
  return (t) => !clogsInClosedCut(t, stock.material.class, rigidity)
}

const planCopy = (plan: PlanDTO, id: string | undefined) => {
  const dto = plan.snapshots.find((s) => s.id === id)
  return dto === undefined ? undefined : Snapshot.fromDTO(dto).mapOr(undefined, (s) => s.values)
}

/** The plan machine's rigidity; undefined without a machine. */
function planRigidity(plan: PlanDTO): Rigidity | undefined {
  const machine = planCopy(plan, plan.machine)
  return machine instanceof Machine ? machineLimits(machine).rigidity : undefined
}

/**
 * FR3: every library tool a `rough` pass on pocket or profile `targets` may be given by itself, in
 * `roughingTool`'s order (its first is the auto choice); undefined when no target takes a
 * roughing operation. Loop chamfers (DF601) are not covered: their rule is `bevelRoughTool`'s.
 * Doc: docs/modes/rough-suggestion.md#when-an-operation-is-looked-at
 */
export function roughingTools(
  plan: PlanDTO,
  targets: readonly string[],
  c: RoughToolContext,
): AppResult<readonly LibraryItem[]> {
  const clears = clearsChips(plan)
  return roughingFits(plan, targets, c).map(
    (f) => f?.items.filter((i) => clears(i.values as Tool)) ?? [],
  )
}

/**
 * DF1133: the library tools `plan.tool.suggest` ranks for operation `id` of the plan as machined:
 * for a roughing pass (`<op>_rough`) of pockets or profiles those that fit all its operations (one
 * that clogs too: the user may choose it, ranked last), else all (the checks of the operation
 * decide).
 */
export function passToolItems(
  plan: PlanDTO,
  id: string,
  c: RoughToolContext,
): AppResult<readonly LibraryItem[]> {
  if (roughedPlanOperation(id) === undefined) return Ok(c.tools)
  const targets = ownPassTarget(plan, id)?.pass.targets.map((t) => t.op) ?? []
  if (bevelRoughTool(plan, targets, [], () => true) !== 'none') return Ok(c.tools)
  return roughingFits(plan, targets, c).map((f) => f?.items ?? [])
}

/** The library tools fitting every target's roughing operation, and a hex recess's own copy. */
function roughingFits(
  plan: PlanDTO,
  targets: readonly string[],
  c: RoughToolContext,
): AppResult<{ items: LibraryItem[]; hexCopy?: string } | undefined> {
  const ops = plan.setups.flatMap((s) => s.operations)
  const parts = [...plan.design.part.operations]
  const roughIds: string[] = []
  const owners: OperationDTO[] = []
  for (const t of targets) {
    for (const id of ops.find((o) => o.id === t)?.designOperationIds ?? []) {
      const at = parts.findIndex((o) => o.id === id)
      const d = parts[at]
      if (!roughable(d)) continue
      const r = roughingFor(d, {})
      parts[at] = r.owner
      if (!parts.some((o) => o.id === r.roughing.id)) parts.splice(at, 0, r.roughing)
      roughIds.push(r.roughing.id)
      owners.push(d)
    }
  }
  if (roughIds.length === 0) return Ok(undefined)
  const dto = { ...plan.design.part, operations: parts }
  const part = partFromDTO(dto)
  const stockDto = plan.snapshots.find((s) => s.id === plan.design.part.stock)
  const stock = stockDto === undefined ? undefined : Snapshot.fromDTO(stockDto)
  if (part.isErr() || stock?.isOk() !== true || !(stock.unwrap().values instanceof Stock))
    return Ok(undefined)
  const p = withPlanReliefs(plan, part.unwrap(), dto)
  const st = stock.unwrap().values as Stock
  const geometry = toGeometryInput(p, st, c.region2d)
  // DF630: a 2D-library trap is passed on, never read as "no tool fits"
  if (geometry.isErr())
    return isRegion2dTrap(geometry.unwrapErr()) ? Err(geometry.unwrapErr()) : Ok(undefined)
  const input = geometry.unwrap()
  const wasteOf = partWaste(input, c.region2d)
  const sides = frameSides(plan, p, st, input, c.region2d)
  const rigidity = planRigidity(plan)
  const inputs: ChoiceInput[] = roughIds.map((id) => {
    const i = p.operations.findIndex((o) => o.id === id)
    const waste = wasteOf(input.operations[i]!)
    const open = sides(id)
    return {
      op: p.operations[i]!,
      geometry: input.operations[i]!,
      stock: input.stock,
      units: c.units,
      materialClass: st.material.class,
      library: c.tools,
      snapshots: {},
      ...(rigidity !== undefined && { rigidity }),
      ...(c.region2d !== undefined && { region2d: c.region2d }),
      ...(waste !== undefined && { waste }),
      ...(open !== undefined && { sides: open }),
    }
  })
  const fitsAll = (t: Tool) =>
    inputs.every((i) => fitOf(dfmTool(t), i) === undefined && roughsOpen(t, i))
  const items = fittingLibraryTools(inputs[0]!)
    .filter((x) => fitsAll(x.tool))
    .map((x) => x.item)
  // HX-C: a hex recess is roughed with its hole's end mill when it fits
  for (const d of owners) {
    if (d.featureRole !== 'hex') continue
    const drill = ops.find((o) => o.designOperationIds.includes(`${d.featureId}_drill`))
    const tool = planTool(plan, drill?.tool)
    if (tool !== undefined && clearsChips(plan)(tool) && fitsAll(tool))
      return Ok({ items, hexCopy: drill!.tool! })
  }
  return Ok({ items })
}

/**
 * DF941: the part frame a roughing pocket's sides open on into the waste (`pocketSides`, by its own
 * part's frame, clear of the other parts'), as its toolpath cuts it; undefined: they don't open. Its
 * own pocket is left out of what may clear part of it first: that one is cut after it.
 */
function frameSides(
  plan: PlanDTO,
  part: Part,
  stock: Stock,
  input: PartGeometryInput,
  port: Region2dPort | undefined,
): (roughId: string) => FaceRect | undefined {
  const loaded = planPartFrames(plan)
  if (loaded.isErr()) return () => undefined
  const { parts, others = [] } = loaded.unwrap()
  return (roughId) => {
    const own = parts?.[partIndexOf(roughId)]
    const frame = parts === undefined ? part.frame : own?.frame
    if (frame === undefined) return undefined
    const neighbours = [...(parts ?? []).filter((x) => x !== own), ...others].flatMap((x) => {
      const f = partFace(x.frame, stock, '+z')
      if (f === undefined) return []
      const [left, front] = f.at ?? [0, 0]
      const rect = { x: left, y: front, length: f.length, width: f.width }
      // DF1451: a planned part's copies beside its frame (those of one left out are in `others`)
      const i = parts?.indexOf(x) ?? -1
      const cuts = i < 0 ? [] : input.operations.filter((o) => partIndexOf(o.id) === i)
      const copies = boxesOutside(part.operations, cuts, input.stock, rect)
      return [rect, ...copies].map((r) => ({ id: x.id, name: x.name, rect: r }))
    })
    const op = part.operations.find((o) => o.id === roughId)
    const owner = op !== undefined && 'roughingOf' in op ? op.roughingOf : undefined
    const operations = input.operations.filter((o) => o.id !== owner)
    // only its own answer: judging every copy's pocket for each copy took seconds (DF1505)
    const all = { ...input, operations }
    return pocketSides({ frame }, stock, all, neighbours, port, roughId).get(roughId)
  }
}

/**
 * DF941: every tool fits a pocket with open sides (it enters from outside), so a tool that fits only
 * thanks to them must also clear it: at most `ROUGHING_SHARE` of the open pocket's width over at
 * least half of what the pocket has in the part.
 */
function roughsOpen(tool: Tool, i: ChoiceInput): boolean {
  const { sides, ...closed } = i
  const { region2d: port, geometry: g } = i
  if (sides === undefined || port === undefined || g.kind !== 'pocket') return true
  if (fitOf(dfmTool(tool), closed) === undefined) return true
  // the radius a pocket just wide enough for the tool has
  const half = tool.diameter.canonical / 2 / ROUGHING_SHARE
  const inPart = (r: Region) => port.intersect(r, faceRectangle(sides)).map(regionArea)
  const region = pocketRegion(g).region
  return openRegion(port, region, sides, openReach(half, 0))
    .andThen((open) => port.offset(open, half))
    .andThen((inner) => (inner.pieces.length === 0 ? Ok(inner) : port.offset(inner, -half)))
    .andThen(inPart)
    .andThen((cleared) => inPart(region).map((whole) => cleared >= whole / 2))
    .unwrapOr(false)
}

/** DF601: a loop chamfer's bevel depth below its face (mm); undefined when unreadable. */
export function bevelDepth(d: Extract<OperationDTO, { kind: 'chamfer' }>): number | undefined {
  const w = Quantity.fromDTO(d.width).ok()
  const a = Quantity.fromDTO(d.angle).ok()
  if (w.isNone() || a.isNone()) return undefined
  return w.unwrap().canonical / Math.tan((a.unwrap().canonical * Math.PI) / 360)
}

/** DF954: a roughing end mill is at least this much narrower than the round edge it goes down in (mm). */
const ROUND_AIR = 0.2

/** The Ø of a hole or round pocket (mm); undefined for another operation or an unreadable one. */
function roundMouth(edge: OperationDTO | undefined): number | undefined {
  const d =
    edge?.kind === 'drilling'
      ? edge.diameter
      : edge?.kind === 'pocket' && edge.shape.kind === 'circle'
        ? edge.shape.diameter
        : undefined
  return d === undefined ? undefined : Quantity.fromDTO(d).mapOr(undefined, (q) => q.canonical)
}

/**
 * DF601 (edge-chamfers.md § Roughing a wide bevel): the flat end mill that roughs chamfers
 * `targets` in terraces: the end mill that cut each chamfer's edge when its flutes reach the
 * bevel's depth (it fits beside the edge: a pocket's width, a profile's slot), else the largest
 * library flat end mill reaching it and not wider than those edges' tools; undefined when none
 * fits; `'none'` when the targets are no such chamfers (the other operations' rule applies). DF954:
 * narrower than a round edge, in whose air it goes down. TP4: only a tool that `clears` its chips.
 */
function bevelRoughTool(
  plan: PlanDTO,
  targets: readonly string[],
  library: readonly LibraryItem[],
  clears: (t: Tool) => boolean,
): RoughTool | undefined | 'none' {
  const ops = plan.setups.flatMap((s) => s.operations)
  // EB2: every chamfer of each target it roughs (an edge break's group holds several)
  const per = targets.map((t) => {
    const o = ops.find((x) => x.id === t)
    return o === undefined ? [] : bevelRoughables(plan, o)
  })
  if (per.some((c) => c.length === 0)) return 'none'
  const chamfers = per.flat()
  let depth = 0
  let widest = Infinity
  const edgeTools: string[] = []
  for (const d of chamfers) {
    const h = bevelDepth(d)
    if (h === undefined) return undefined
    depth = Math.max(depth, h)
    const mouth = roundMouth(plan.design.part.operations.find((o) => o.id === d.edgeOf))
    if (mouth !== undefined) widest = Math.min(widest, mouth - ROUND_AIR)
    const cut = ops.find((o) => o.designOperationIds.includes(d.edgeOf))
    const tool = planTool(plan, cut?.tool)
    if (tool !== undefined && cut?.tool !== undefined) {
      widest = Math.min(widest, tool.diameter.canonical)
      if (tool.type === 'flatEndMill') edgeTools.push(cut.tool)
    }
  }
  const reaches = (t: Tool | undefined) =>
    t?.type === 'flatEndMill' &&
    clears(t) &&
    t.fluteLength.canonical >= depth - 1e-9 &&
    t.diameter.canonical <= widest + 1e-9
  const own = edgeTools.find((id) => reaches(planTool(plan, id)))
  if (own !== undefined) return { kind: 'copy', snapshotId: own }
  let best: { item: LibraryItem; d: number } | undefined
  for (const item of library) {
    const t = item.values
    if (!(t instanceof Tool) || !reaches(t)) continue
    if (best === undefined || t.diameter.canonical > best.d)
      best = { item, d: t.diameter.canonical }
  }
  return best === undefined ? undefined : { kind: 'library', item: best.item }
}

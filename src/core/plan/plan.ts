/**
 * A plan loaded from its DTO: the plan's part (its design snapshot) and its own library copies
 * as models. Plans read only their own copies, never the current design or library.
 * Doc: docs/modes/plan-v0.1.md#plan-record
 */
import { Err, fail, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import { toGeometryInput } from '../design/geometry-input'
import { partFromDTO, type Operation, type Part, type PartFrame } from '../design/operation'
import type { Region2dPort } from '../geometry/2d/port'
import type { PartGeometryInput } from '../geometry/model'
import { Machine } from '../library/machine'
import { Snapshot, type SnapshotDTO } from '../library/snapshot'
import { Stock } from '../library/stock'
import { Tool } from '../library/tool'
import type { ProjectDoc, UnitSystem } from '../project/document'
import { isLaserMark } from './aids'
import { keepLoad, keptLoad, markLoaded } from './kept-plan'
import { feedModeIssues } from './feeds'
import { planOpLabel } from './labels'
import { machiningDTO, uncutPartOf } from './passes/roughing'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from './plan.dto'
import { withPlanReliefs } from './relief-tools'
import { partIndexOf, planPartFrames, type PlanPartFrame } from './plan-parts'

export interface LoadedPlan {
  readonly dto: PlanDTO
  /** The plan's version of the part (design snapshot with plan-only edits). */
  readonly part: Part
  readonly stock: Stock
  readonly units: UnitSystem
  /** Tool copies by snapshot id. */
  readonly tools: ReadonlyMap<string, Tool>
  readonly machine: Option<Machine>
  /** Setups in machining order (at least one). */
  readonly setups: readonly SetupDTO[]
  /**
   * Every plan operation in machining order: the setups in order, each in its order; tile copies
   * (`tileOf`, DF184) left out: they machine tile 1's work again, after a push, so the in-process
   * stock, order and findings are tile 1's (docs/modes/tiling.md#model). Laser marks (DF234 LZ4)
   * too: they cut nothing and have no tool (laser-marks.ts).
   */
  readonly operations: readonly PlanOperationDTO[]
  /**
   * On a plan without its laser marks (`millingPlan`): the setups with them, so that alignment
   * points and a zero on a laser mark still resolve (alignment.ts).
   */
  readonly withMarks?: readonly SetupDTO[]
  /**
   * LZ6: the part with the operations the laser draws instead of a cut, when there are any: `part`
   * is without them (docs/modes/laser-passes.md#model).
   */
  readonly uncut?: Part
  /**
   * PF6: a plan of several parts: each part's id, name and frame, in the plan's order (`part` is
   * their merged part, without a frame). Absent for a plan of one part.
   */
  readonly parts?: readonly PlanPartFrame[]
  /** PF6 (DF917): the parts on the shared stock the plan leaves out (keep-outs). */
  readonly others?: readonly PlanPartFrame[]
}

/** Where a plan operation is: its setup and its index in that setup. */
export interface PlanOperationRef {
  readonly setup: number
  readonly index: number
  readonly op: PlanOperationDTO
}

export function unknownPlan(planId: string, where: string): AppResult<never> {
  return fail('input.malformed', `plan ${planId} does not exist`, {
    issues: [{ path: ['planId'], rule: 'unknownPlan', message: 'no such plan' }],
    where,
  })
}

export function findPlanDTO(doc: ProjectDoc, planId: string, where: string): AppResult<PlanDTO> {
  const plan = Object.hasOwn(doc.plans, planId) ? doc.plans[planId] : undefined
  return plan === undefined ? unknownPlan(planId, where) : Ok(plan)
}

export function snapshotById(plan: PlanDTO, id: string): SnapshotDTO | undefined {
  return plan.snapshots.find((s) => s.id === id)
}

/**
 * A plan record that does not load. The message is shown as the `plan.broken` finding, so it names
 * no ids (DF43); they are in `data`.
 */
function broken(
  plan: PlanDTO,
  message: string,
  where: string,
  data: Readonly<Record<string, unknown>> = {},
): AppResult<never> {
  return fail('input.malformed', message, {
    where,
    data: { planId: plan.id, ...data },
  })
}

/**
 * Models already parsed by an earlier `loadPlanDTO` of the same plan, for a caller that reloads
 * it after changes it knows (hardening P4: reloading per plan operation was quadratic). The
 * part is reused as is (the caller does not change `design.part`), snapshots by record identity
 * (a changed copy is a new record).
 */
export interface PlanLoadCache {
  part?: Part
  readonly snapshots: Map<SnapshotDTO, Snapshot>
}

/** Models of a plan's copies; a broken record is `input.malformed`. */
export function loadPlanDTO(
  plan: PlanDTO,
  units: UnitSystem,
  where: string,
  cache?: PlanLoadCache,
): AppResult<LoadedPlan> {
  const part: AppResult<Part> =
    cache?.part === undefined ? partFromDTO(plan.design.part) : Ok(cache.part)
  if (part.isErr()) return Err(part.unwrapErr().prefixIssues('design', 'part').withContext(where))
  if (cache !== undefined) cache.part = part.unwrap()
  const models = new Map<string, Snapshot>()
  for (const dto of plan.snapshots) {
    const known = cache?.snapshots.get(dto)
    const s = known === undefined ? Snapshot.fromDTO(dto) : Ok(known)
    if (s.isErr()) return Err(s.unwrapErr().prefixIssues('snapshots', dto.id).withContext(where))
    models.set(dto.id, s.unwrap())
    cache?.snapshots.set(dto, s.unwrap())
  }
  const stockModel = models.get(plan.design.part.stock)
  if (stockModel === undefined) return broken(plan, 'the stock copy is missing', where)
  const stock = stockModel.values
  // a copy under the stock's id that is another kind (a tool snapshot written over it) is named
  // as such, never "missing"
  if (!(stock instanceof Stock))
    return broken(plan, `the stock copy is not a stock (a ${stockModel.kind})`, where, {
      snapshotId: plan.design.part.stock,
    })
  const tools = new Map<string, Tool>()
  for (const [id, s] of models) if (s.values instanceof Tool) tools.set(id, s.values)
  let machine: Option<Machine> = None
  if (plan.machine !== undefined) {
    const m = models.get(plan.machine)?.values
    if (!(m instanceof Machine)) return broken(plan, 'the machine copy is missing', where)
    machine = Some(m)
  }
  if (plan.setups.length === 0) return broken(plan, 'the plan has no setup', where)
  for (const [si, setup] of plan.setups.entries()) {
    // DF198: a placement is finite (docs/modes/stock-placement.md#model)
    for (const axis of ['x', 'y'] as const) {
      const v = setup.placement?.[axis]
      if (v !== undefined && !Number.isFinite(v))
        return fail('model.invariant', `${setup.name} has an invalid stock placement`, {
          issues: [
            {
              path: ['setups', setup.id, 'placement', axis],
              rule: 'finite',
              message: 'must be a finite length',
            },
          ],
          where,
          data: { planId: plan.id, setupId: setup.id },
        })
    }
    for (const op of setup.operations) {
      if (op.tool !== undefined && !tools.has(op.tool))
        return broken(
          plan,
          `the tool copy of ${planOpLabel(plan.design.part, op)} is missing`,
          where,
          { planOperationId: op.id, snapshotId: op.tool },
        )
    }
    // PW8: a roughing pass's tool copy
    for (const pass of setup.passes)
      if (pass.tool !== undefined && !tools.has(pass.tool))
        return broken(plan, `the tool copy of the roughing pass ${pass.id} is missing`, where, {
          passId: pass.id,
          snapshotId: pass.tool,
        })
    // PW4: a pass's feeds inputs (the cutting pass of its first operation's kind)
    for (const pass of setup.passes) {
      if (pass.feeds === undefined) continue
      const op = setup.operations.find((o) => o.id === pass.targets[0]?.op)
      const kind =
        op === undefined
          ? undefined
          : op.aid !== undefined
            ? undefined
            : operationById(part.unwrap(), op.designOperationIds[0] ?? '')?.kind
      const issues = kind === undefined ? [] : feedModeIssues(pass.feeds, kind)
      if (op !== undefined && issues.length > 0)
        return fail('model.invariant', `${planOpLabel(plan.design.part, op)} has invalid locks`, {
          issues: issues.map((i) => ({
            ...i,
            path: ['setups', si, 'passes', pass.id, 'feeds', ...i.path],
          })),
          where,
          data: { planId: plan.id, planOperationId: op.id, passId: pass.id },
        })
    }
  }
  const { setups } = plan
  const operations = setups.flatMap((x) =>
    x.operations.filter((o) => o.tileOf === undefined && !isLaserMark(o)),
  )
  const relieved = withPlanReliefs(plan, part.unwrap(), plan.design.part)
  const drawn = uncutPartOf(plan)
  const uncut: AppResult<Part | undefined> =
    drawn === undefined ? Ok(undefined) : partFromDTO(drawn)
  if (uncut.isErr()) return Err(uncut.unwrapErr().prefixIssues('design', 'part').withContext(where))
  const whole = uncut.unwrap()
  const frames = planPartFrames(plan)
  if (frames.isErr()) return Err(frames.unwrapErr().prefixIssues('design').withContext(where))
  const made: LoadedPlan = {
    dto: plan,
    part: relieved,
    stock,
    units,
    tools,
    machine,
    setups,
    operations,
    ...(whole === undefined ? {} : { uncut: whole }),
    ...frames.unwrap(),
  }
  return Ok(markLoaded(made))
}

/**
 * PF6: the frame of the part design operation `id` belongs to (a plan of several parts: its
 * part's; else the plan's part's), and the frames of every other part on the stock (the other
 * planned parts and those left out). Where its toolpath may not go is more: `keepOutFrames`
 * (planned-copies.ts) adds the planned parts' copies.
 */
export function operationFrames(
  plan: Pick<LoadedPlan, 'part' | 'parts' | 'others' | 'dto'>,
  id: string,
): { readonly frame?: PartFrame; readonly others: readonly PartFrame[] } {
  const parts = plan.parts
  const own = parts === undefined ? undefined : parts[partIndexOf(id)]
  const frame = parts === undefined ? plan.part.frame : own?.frame
  const others = [...(parts ?? []).filter((p) => p !== own), ...(plan.others ?? [])].flatMap((p) =>
    p.frame === undefined ? [] : [p.frame],
  )
  return { ...(frame === undefined ? {} : { frame }), others }
}

/**
 * The plan as it is machined (PW8): its `rough` passes expanded into their roughing operations
 * (`machiningDTO`, passes/roughing.ts). For everything that machines or measures; commands edit
 * the stored plan (`loadPlanDTO`). Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
export function loadMachiningPlan(
  plan: PlanDTO,
  units: UnitSystem,
  where: string,
  cache?: PlanLoadCache,
): AppResult<LoadedPlan> {
  // DF1212: a committed record is loaded once (kept-plan.ts)
  const known = keptLoad(plan, units)
  if (known !== undefined) return Ok(known)
  const machined = machiningDTO(plan)
  return loadPlanDTO(machined, units, where, machined === plan ? cache : undefined).map((made) => {
    keepLoad(plan, units, made)
    return made
  })
}

/** The plan `planId` of `doc` as it is machined (`loadMachiningPlan`). */
export function loadPlan(doc: ProjectDoc, planId: string, where: string): AppResult<LoadedPlan> {
  return findPlanDTO(doc, planId, where).andThen((p) => loadMachiningPlan(p, doc.unitSystem, where))
}

/** Operations by id per operations array (immutable models; hardening P4: no scan per lookup). */
const byIdMemo = new WeakMap<readonly Operation[], ReadonlyMap<string, Operation>>()

/** The part's operation `id` (the first of that id), if any. */
function operationById(part: Part, id: string): Operation | undefined {
  let byId = byIdMemo.get(part.operations)
  if (byId === undefined) {
    const m = new Map<string, Operation>()
    for (const o of part.operations) if (!m.has(o.id)) m.set(o.id, o)
    byIdMemo.set(part.operations, (byId = m))
  }
  return byId.get(id)
}

/** The design operations a plan operation machines, in the plan's part (missing ids skipped). */
export function designOperations(plan: LoadedPlan, op: PlanOperationDTO): Operation[] {
  return op.designOperationIds.flatMap((id) => {
    const found = operationById(plan.part, id)
    return found === undefined ? [] : [found]
  })
}

export function findPlanOperation(
  plan: Pick<LoadedPlan, 'setups'>,
  planOperationId: string,
  where: string,
): AppResult<PlanOperationRef> {
  for (const [setup, s] of plan.setups.entries()) {
    const index = s.operations.findIndex((o) => o.id === planOperationId)
    if (index >= 0) return Ok({ setup, index, op: s.operations[index]! })
  }
  return fail('input.malformed', `plan operation ${planOperationId} does not exist`, {
    issues: [{ path: ['planOperationId'], rule: 'unknownPlanOperation', message: 'no such one' }],
    where,
  })
}

/** The setup a plan operation belongs to (the first setup for an unknown id). */
export function setupOf(plan: Pick<LoadedPlan, 'setups'>, planOperationId: string): SetupDTO {
  return (
    plan.setups.find((s) => s.operations.some((o) => o.id === planOperationId)) ?? plan.setups[0]!
  )
}

/**
 * The geometry input of the plan's part (its design snapshot with plan-only edits) on the plan's
 * stock copy: what the plan scene draws, without the cuts the laser draws instead (LZ6). Only the part and the stock copy are read, so a broken
 * tool copy never hides the scene.
 * Doc: docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene
 */
export function planGeometryInput(
  doc: ProjectDoc,
  planId: string,
  region2d?: Region2dPort,
): AppResult<PartGeometryInput> {
  const where = 'planGeometryInput'
  const found = findPlanDTO(doc, planId, where)
  if (found.isErr()) return found
  const plan = machinedPart(found.unwrap())
  const part = partFromDTO(plan.design.part)
  if (part.isErr()) return Err(part.unwrapErr().prefixIssues('design', 'part').withContext(where))
  const dto = snapshotById(plan, plan.design.part.stock)
  if (dto === undefined) return broken(plan, 'the stock copy is missing', where)
  const stock = Snapshot.fromDTO(dto)
  if (stock.isErr()) return Err(stock.unwrapErr().withContext(where))
  const values = stock.unwrap().values
  if (!(values instanceof Stock)) return broken(plan, 'the stock copy is not a stock', where)
  // a Line's groove takes its tool's shape from the plan's copies (engraved-patterns.md E1)
  const snapshots = Object.fromEntries(plan.snapshots.map((s) => [s.id, s]))
  const relieved = withPlanReliefs(plan, part.unwrap(), plan.design.part)
  return toGeometryInput(withPlanSlots(plan, relieved), values, region2d, snapshots)
}

/**
 * DF1299: `part` with the plan's tool on each Line that a one-sided chamfer bevels: its groove, and
 * so the edge the chamfer follows, is as wide as the plan cuts it (`wallSlot`).
 */
function withPlanSlots(plan: PlanDTO, part: Part): Part {
  const bevelled = new Set(
    part.operations.flatMap((o) => (o.kind === 'chamfer' && o.edgeSide.isSome() ? [o.edgeOf] : [])),
  )
  const toolOf = (id: string) =>
    bevelled.has(id)
      ? plan.setups.flatMap((s) => s.operations).find((p) => p.designOperationIds.includes(id))
          ?.tool
      : undefined
  if (![...bevelled].some((id) => toolOf(id) !== undefined)) return part
  return {
    ...part,
    operations: part.operations.map((o) => {
      const snapshotId = o.kind === 'line' ? toolOf(o.id) : undefined
      return snapshotId === undefined
        ? o
        : { ...o, tool: Some({ kind: 'specific' as const, snapshotId }) }
    }),
  }
}

/** `plan` with the part of its machining view where the laser draws instead of a cut (LZ6). */
function machinedPart(plan: PlanDTO): PlanDTO {
  const view = machiningDTO(plan)
  return uncutPartOf(view) === undefined
    ? plan
    : { ...plan, design: { ...plan.design, part: view.design.part } }
}

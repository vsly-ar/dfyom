/**
 * Plan findings of workholding (WH-A–F): `plan.workholding.none` (info), `.clearanceLow` (error),
 * `.unmachined` (warning, one per operation, needs the 2D port), `.inPart` and `.partLoose` (warnings, W5,
 * `held.ts`), `.edgeHeld` (warning, EB3b: a stock outline's bevel lifted over an item), and on a
 * setup's current toolpaths `.collision` (error), `.close` (warning) and
 * `.breakthrough` (error; DF132 H2: kind `holder` for the collet nut or spindle body), and
 * `plan.holder.unknown` (info: items, no holder on the machine and a tool without its own, H6).
 * Errors block `plan.export` and `run.job.start` of their setup (the export guard), never
 * toolpath generation.
 * Doc: docs/modes/workholding.md#collision-check
 */
import { isStockEdgeId, roughingOwnerId } from '../../design/operation'
import { regionContains } from '../../geometry/2d/measure'
import type { Region2dPort } from '../../geometry/2d/port'
import { localStock } from '../../geometry/face'
import type { OperationGeometry, Vec2 } from '../../geometry/model'
import { pocketRegion, regionPocket } from '../../geometry/outline'
import type { Toolpath } from '../../toolpath/model'
import { toGeneratorInputs } from '../../toolpath/inputs'
import type { GeneratorRequest } from '../../toolpath/request'
import { setupWcs, toWcs, type SetupWcs } from '../../toolpath/wcs'
import { setupZero } from '../alignment'
import { stickoutRemedy, usableStickout, type PlanWarning } from '../checks'
import { clearedElsewhere, type Elsewhere, type Left, type PathOf } from '../cleared-elsewhere'
import { HOLDER_PRESET_NAMES, resolveHolder, type Holder } from '../../library/holder'
import type { Option } from '../../../shared/result'
import { findingScope, gradedToken, nameToken, placeToken, roughly } from '../finding-key'
import type { PlanOperationInput } from '../inputs'
import { keptByContent } from '../kept-by-content'
import { aidName, planOpLabel } from '../labels'
import { milledOperations } from '../aids'
import type { LoadedPlan } from '../plan'
import type { PlanOperationDTO, SetupDTO } from '../plan.dto'
import { planGeometry } from '../through'
import type { PlanStickout } from '../stickout'
import { offBedSide } from './bed-bolts'
import { INSERT_RING_MARGIN, insertHits } from './bed-inserts'
import type { CheckInput, CheckOperation, Collision } from './check'
import type { HolderSizes } from './envelope'
import { heldFindings } from './held'
import { adaptiveUnusedFindings } from '../adaptive-unused'
import { widenFindings } from '../adaptive-widen'
import { rangeFindings } from './devices'
import { keptMoveCheck, movesInSetup } from './kept-check'
import { highestTop, pointDistance } from './obstacles'
import { setupWorkholding, type SetupWorkholding } from './setup'
import { stickoutNeed, type ClampTerm } from './stickout'

/** Rounded for messages (params keep the exact value). */
const mm = (v: number): string => String(Math.round(v * 100) / 100)

const itemName = (h: SetupWorkholding, id: string) =>
  h.items.find((i) => i.id === id)?.name ?? 'an item'

/**
 * Findings that need no toolpath, per setup: `none` (no items) and `clearanceLow` (a clearance
 * height the user set below the highest item's top + margin).
 */
export function staticWorkholdingFindings(plan: LoadedPlan, setupId?: string): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const setup of plan.setups) {
    if (setupId !== undefined && setup.id !== setupId) continue
    const h = setupWorkholding(setup, plan)
    if (h.items.length === 0) {
      out.push({
        code: 'plan.workholding.none',
        severity: 'info',
        message: `No workholding in ${setup.name}: rapids are not checked against clamps (plan_workholding_set adds them)`,
        rule: 'none',
        params: { setupId: setup.id },
      })
      continue
    }
    out.push(...bedBoltFindings(setup, h))
    // WL2: an item placed from a library device outside the device's range (warning)
    out.push(...rangeFindings(plan.dto, setup, h.stock))
    // DF132 Q181: the clamps are checked against the tool only while the machine has no holder;
    // H6: unless every tool of the setup carries its own
    if (
      h.prisms.length > 0 &&
      plan.machine.mapOr(false, (m) => m.holder.isNone()) &&
      (setup.operations.length === 0 ||
        milledOperations(setup).some((op) => operationHolder(plan, op).isNone()))
    )
      out.push({
        code: 'plan.holder.unknown',
        severity: 'info',
        message: `The machine has no collet nut size: ${setup.name}'s workholding is checked against the tool only. Enter the collet nut size (machine holder) to check it against the clamps`,
        field: 'machine.holder',
        rule: 'unknown',
        params: {
          setupId: setup.id,
          // DF1407: an item added later is checked against the tool only as well
          scope: findingScope(h.prisms.map((p) => nameToken(p.itemId))),
        },
      })
    const top = highestTop(h.prisms)
    if (top !== undefined && h.clearanceSet && h.clearance < top.zMax + h.margin - 1e-6)
      out.push({
        code: 'plan.workholding.clearanceLow',
        severity: 'error',
        message: `The clearance height of ${setup.name} (${mm(h.clearance)} mm) is below ${itemName(h, top.itemId)} (top ${mm(top.zMax)} mm + margin ${mm(h.margin)} mm): raise it to at least ${mm(top.zMax + h.margin)} mm or let it follow the workholding`,
        field: 'setup.clearanceHeight',
        rule: 'clearanceLow',
        params: {
          setupId: setup.id,
          itemId: top.itemId,
          clearanceHeight: h.clearance,
          needed: top.zMax + h.margin,
        },
      })
  }
  return out
}

/**
 * Hardening DF198 BH4: a bed bolt without a position is no obstacle, and says so (never a silent
 * "clear"): `plan.workholding.noBedHole` (the machine copy's bed has no such hole) and
 * `plan.workholding.bedUnplaced` (a placement axis is not set). Warnings: the export guard keeps
 * errors only, as for `outOfRange`.
 * Doc: docs/modes/bed-hole-pattern.md#bed-bolt-a-screw-on-a-hole
 */
export function bedBoltFindings(setup: SetupDTO, h: SetupWorkholding): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const item of h.items) {
    if (item.kind !== 'screw' || item.bed === undefined || item.bed.state === 'placed') continue
    const { hole } = item.bed
    const params = { setupId: setup.id, itemId: item.id, hole }
    if (item.bed.state === 'noHole') {
      // BH6: a tile copy's bolt pushed past the pattern's end (`shiftedBedHole`)
      const side = offBedSide(hole)
      out.push({
        code: 'plan.workholding.noBedHole',
        severity: 'warning',
        message:
          side === undefined
            ? `${item.name} names bed hole ${hole}, which the machine's bed does not have: it is not checked; choose another hole (hole) or give it a center`
            : `${item.name} would sit ${side === 'front' ? 'in front of' : 'left of'} the bed after the push (${hole}): it is not checked; move it to another stock hole (hole) or remove it`,
        field: 'hole',
        rule: 'noBedHole',
        params,
      })
      continue
    }
    const axes = item.bed.unplacedAxes.map((a) => a.toUpperCase()).join(' and ')
    out.push({
      code: 'plan.workholding.bedUnplaced',
      severity: 'warning',
      message: `${item.name} sits in bed hole ${hole}, but the stock's ${axes} placement is not set: it is not checked; set the placement (plan_setup_update placement)`,
      field: 'setup.placement',
      rule: 'bedUnplaced',
      params: { ...params, axes: item.bed.unplacedAxes.join(',') },
    })
  }
  return out
}

/**
 * The check's view of a setup's toolpaths (with their inputs, in machining order), in the setup
 * frame of the items: the toolpaths are in the WCS, so a moved work zero (DF78,
 * docs/modes/alignment.md#frames) is added back to their moves.
 */
export function checkOperations(
  pairs: readonly { readonly input: PlanOperationInput; readonly toolpath: Toolpath }[],
  zero: readonly [number, number] = [0, 0],
): CheckOperation[] {
  return pairs.map(({ input, toolpath }) => {
    // DF132 H2: the holder (H6: the tool's own, else the machine's) and the operation's stickout
    // make the stepped envelope
    const holder = resolveHolder(input.tool, input.machine)
    return {
      planOperationId: input.planOperationId,
      tool: {
        diameter: input.tool.diameter.canonical,
        ...(input.tool.shankDiameter.isSome()
          ? { shankDiameter: input.tool.shankDiameter.unwrap().canonical }
          : {}),
        ...(holder.isSome()
          ? { stickout: input.stickout, holder: holderSizes(holder.unwrap()) }
          : {}),
        usable: usableStickout(input.tool),
        ...(input.recommendedStickout === undefined
          ? {}
          : { recommended: input.recommendedStickout }),
      },
      moves: movesInSetup(toolpath, zero),
      ...(input.stickoutNeeded === undefined ? {} : { stickoutNeeded: input.stickoutNeeded }),
    }
  })
}

/**
 * The holder a plan operation's tool runs in (DF132 H6, `resolveHolder`): the tool copy's own
 * override, else the plan machine's; none without a tool on the operation and on the machine.
 */
export function operationHolder(plan: LoadedPlan, op: PlanOperationDTO): Option<Holder> {
  return resolveHolder(op.tool === undefined ? undefined : plan.tools.get(op.tool), plan.machine)
}

/** A holder's sizes in mm and its short name for messages (tool-holder.md § Checks). */
export function holderSizes(h: Holder): HolderSizes {
  return {
    nutDiameter: h.nutDiameter.canonical,
    nutLength: h.nutLength.canonical,
    bodyDiameter: h.bodyDiameter.canonical,
    ...(h.preset.isSome() ? { name: HOLDER_PRESET_NAMES[h.preset.unwrap()] } : {}),
  }
}

const KIND_WORD: Readonly<Record<Collision['kind'], string>> = {
  rapid: 'a rapid',
  link: 'the link between operations',
  cut: 'a cut',
  holder: 'the holder',
}

const PART_WORD = { nut: 'collet nut', body: 'spindle body' } as const

/** What a setup's program is checked against; undefined: neither an item nor a fixture plate. */
export function moveCheckInput(
  h: SetupWorkholding,
  operations: readonly CheckOperation[],
): CheckInput | undefined {
  const plate = h.items.find((i) => i.kind === 'base' && i.type === 'fixturePlate')
  if (h.prisms.length === 0 && plate === undefined) return undefined
  return {
    operations,
    prisms: h.prisms,
    margin: h.margin,
    clearanceZ: h.clearance,
    ...(plate === undefined
      ? {}
      : { fixturePlate: { itemId: plate.id, stockBottom: -h.stock.thickness } }),
  }
}

/**
 * The collision findings of one setup's program (`operations` in machining order, the final moves
 * of every operation of the setup, in the setup frame as `checkOperations` gives them). Their
 * X and Y (message and params) are in the WCS, what the operator reads on the machine: the check's
 * setup-frame point less the work `zero` (DF78 S12, as `unmachined`).
 */
export function moveFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  operations: readonly CheckOperation[],
  zero: readonly [number, number] = [0, 0],
): PlanWarning[] {
  const h = setupWorkholding(setup, plan)
  const plate = h.items.find((i) => i.kind === 'base' && i.type === 'fixturePlate')
  // BH8: on a fixture plate the stock does not sit on the spoilboard (its breakthrough is an error)
  const inserts = plate === undefined ? bedInsertFindings(plan, setup, h, operations, zero) : []
  const input = moveCheckInput(h, operations)
  if (input === undefined) return inserts
  const { check: result, terms } = keptMoveCheck(input)
  const label = (id: string) => {
    const op = setup.operations.find((o) => o.id === id)
    return op === undefined ? 'An operation' : planOpLabel(plan.dto.design.part, op)
  }
  const x = (c: Collision) => c.at[0] - zero[0]
  const y = (c: Collision) => c.at[1] - zero[1]
  const params = (c: Collision) => ({
    setupId: setup.id,
    itemId: c.itemId,
    kind: c.kind,
    moveIndex: c.moveIndex,
    x: x(c),
    y: y(c),
    lowestZ: c.lowestZ,
    gap: c.gap,
    ...(c.part === undefined ? {} : { part: c.part }),
    ...(c.partZ === undefined ? {} : { partZ: c.partZ }),
    ...(c.needed === undefined ? {} : { neededStickout: c.needed }),
  })
  const out: PlanWarning[] = []
  const holderOf = (id: string) => operations.find((o) => o.planOperationId === id)?.tool.holder
  // DF138 F2: a stickout remedy beyond the tool's usable length is replaced by moving the item
  // or a longer tool; DF945: the recommended stickout first
  const remedy = (id: string, needed: number) => {
    const tool = operations.find((o) => o.planOperationId === id)?.tool
    const fix = stickoutRemedy(needed, tool?.usable, tool?.recommended)
    return fix.tooLong
      ? `${fix.text}: move the item further from the cut or use a longer tool`
      : `${fix.text}, or move the item`
  }
  // DF132 H3: the minimum stickout with the clamp term names the stickout that clears the holder
  const needs = stickoutsOf(h, operations, terms, zero)
  for (const c of result.collisions) {
    const name = itemName(h, c.itemId)
    if (c.kind === 'holder' && c.part !== undefined) {
      // DF132 H2: the nut or body hits where the tool clears (tool-holder.md § Checks)
      const holder = holderOf(c.planOperationId)
      const size = c.part === 'nut' ? holder?.nutDiameter : holder?.bodyDiameter
      const what = [holder?.name, size === undefined ? undefined : `Ø${mm(size)}`]
        .filter((x) => x !== undefined)
        .join(', ')
      const part = PART_WORD[c.part]
      const needed = Math.max(c.needed ?? 0, needs?.get(c.planOperationId)?.needed ?? 0)
      out.push({
        code: 'plan.workholding.collision',
        severity: 'error',
        message: `${label(c.planOperationId)}: the ${part}${what === '' ? '' : ` (${what})`} at Z${mm(c.partZ ?? 0)} hits ${name} near X${mm(x(c))} Y${mm(y(c))} (tip Z${mm(c.lowestZ)}, ${name} top Z${mm(maxTop(h, c.itemId))}, margin ${mm(h.margin)} mm): ${remedy(c.planOperationId, needed)}`,
        planOperationId: c.planOperationId,
        field: 'stickout',
        rule: 'holder',
        params: { ...params(c), neededStickout: needed },
      })
      continue
    }
    const fix =
      c.kind === 'cut'
        ? 'move the item, or cut this in a second setup'
        : c.kind === 'link'
          ? 'let the clearance height follow the workholding'
          : `raise the retract height above Z${mm(maxTop(h, c.itemId) + h.margin)} or move the item`
    out.push({
      code: 'plan.workholding.collision',
      severity: 'error',
      message: `${label(c.planOperationId)}: ${KIND_WORD[c.kind]} at Z${mm(c.lowestZ)} hits ${name} near X${mm(x(c))} Y${mm(y(c))} (gap ${mm(c.gap)} mm, margin ${mm(h.margin)} mm): ${fix}`,
      planOperationId: c.planOperationId,
      rule: c.kind,
      params: params(c),
    })
  }
  for (const c of result.breakthrough)
    out.push({
      code: 'plan.workholding.breakthrough',
      severity: 'error',
      message: `${label(c.planOperationId)} cuts to Z${mm(c.lowestZ)}, below the stock bottom, into ${itemName(h, c.itemId)}: use a spoilboard or less breakthrough`,
      planOperationId: c.planOperationId,
      field: 'strategy.breakthrough',
      rule: 'breakthrough',
      params: params(c),
    })
  out.push(...inserts)
  for (const c of result.close)
    out.push({
      code: 'plan.workholding.close',
      severity: 'warning',
      message: `${label(c.planOperationId)}: ${KIND_WORD[c.kind]} passes ${mm(c.gap)} mm from ${itemName(h, c.itemId)}`,
      planOperationId: c.planOperationId,
      rule: c.kind,
      // DF1415: dismissed for one item, it still comes for another; SF3: and at another distance
      params: {
        ...params(c),
        scope: findingScope([gradedToken(nameToken(c.itemId), roughly(c.gap))]),
      },
    })
  return out
}

/**
 * Hardening DF198 BH8: with flush metal inserts at the spoilboard top (`bed.inserts` of the plan's
 * machine copy), `plan.workholding.bedInsert` per operation whose breakthrough passes over a hole
 * ring (warning; X and Y of the first hole in the WCS), and per setup with an unplaced axis whose
 * program breaks through, an info (the holes' positions are unknown: never a silent "clear").
 * Doc: docs/modes/bed-hole-pattern.md#implementation-notes-bh8
 */
function bedInsertFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  h: SetupWorkholding,
  operations: readonly CheckOperation[],
  zero: readonly [number, number],
): PlanWarning[] {
  if (plan.machine.isNone()) return []
  const machine = plan.machine.unwrap()
  const bed = machine.bed.isSome() ? machine.bed.unwrap() : undefined
  if (bed?.inserts !== true) return []
  const px = setup.placement?.x
  const py = setup.placement?.y
  const ringRadius = bed.holeDiameter.canonical / 2 + INSERT_RING_MARGIN
  const stockBottom = -h.stock.thickness
  const label = (id: string) => {
    const op = setup.operations.find((o) => o.id === id)
    return op === undefined ? 'An operation' : planOpLabel(plan.dto.design.part, op)
  }
  if (px === undefined || py === undefined) {
    const { through } = insertHits({ operations, holes: [], ringRadius, stockBottom })
    if (through === undefined) return []
    const axes = [px === undefined ? 'x' : undefined, py === undefined ? 'y' : undefined].filter(
      (a) => a !== undefined,
    )
    return [
      {
        code: 'plan.workholding.bedInsert',
        severity: 'info',
        message: `${label(through)} breaks through, but the stock's ${axes.map((a) => a.toUpperCase()).join(' and ')} placement is not set: the bed's flush inserts are not checked; set the placement (plan_setup_update placement)`,
        planOperationId: through,
        field: 'setup.placement',
        rule: 'bedInsertUnplaced',
        params: { setupId: setup.id, axes: axes.join(',') },
      },
    ]
  }
  const holes = machine.bedHoles().map((o) => ({ label: o.label, x: o.x - px, y: o.y - py }))
  return insertHits({ operations, holes, ringRadius, stockBottom }).hits.map((c) => {
    const x = c.at[0] - zero[0]
    const y = c.at[1] - zero[1]
    const list = c.holes.join(', ')
    return {
      code: 'plan.workholding.bedInsert',
      severity: 'warning',
      message: `${label(c.planOperationId)} breaks through to Z${mm(c.lowestZ)} over ${c.holes.length === 1 ? 'bed hole' : 'bed holes'} ${list} (flush inserts) near X${mm(x)} Y${mm(y)}: the bit cuts into the insert; use less breakthrough, a sacrificial board under the stock, or move the stock off the holes`,
      planOperationId: c.planOperationId,
      field: 'strategy.breakthrough',
      rule: 'bedInsert',
      params: {
        setupId: setup.id,
        holes: list,
        moveIndex: c.moveIndex,
        x,
        y,
        lowestZ: c.lowestZ,
        ringDiameter: 2 * ringRadius,
      },
    }
  })
}

const maxTop = (h: SetupWorkholding, itemId: string) =>
  Math.max(...h.prisms.filter((p) => p.itemId === itemId).map((p) => p.zMax))

/**
 * What decides a minimum stickout (DF132 H3, `plan_get`'s `toolRuns[].stickoutReason`): the
 * deepest cut (DF130) or a workholding item under the collet nut or spindle body, with the
 * deciding move's point in the WCS.
 * Doc: docs/modes/tool-holder.md#minimum-stickout-gains-the-clamp-term
 */
export interface StickoutReason {
  readonly kind: 'cut' | 'workholding' | 'module' | 'min' | 'max' | 'stop'
  readonly planOperationId: string
  readonly itemId?: string
  readonly itemName?: string
  readonly part?: 'nut' | 'body'
  readonly x?: number
  readonly y?: number
  /** The tool tip's Z at the deciding move (its lowest Z; WCS, mm): where H5's ghost stands. */
  readonly z?: number
}

/** An operation's minimum stickout (mm, not rounded) with the clamp term, and its reason. */
export interface OperationStickout {
  readonly needed: number
  readonly reason: StickoutReason
}

/**
 * The minimum stickout of each operation (with DF130's `stickoutNeeded`) of one setup's program
 * with the clamp term; undefined when nothing is checked: no item with a prism, or no operation
 * whose tool has a holder (the read-out is DF130's then).
 */
function stickoutsOf(
  h: SetupWorkholding,
  operations: readonly CheckOperation[],
  terms: ReadonlyMap<string, ClampTerm>,
  zero: readonly [number, number],
): Map<string, OperationStickout> | undefined {
  if (h.prisms.length === 0 || operations.every((o) => o.tool.holder === undefined))
    return undefined
  const out = new Map<string, OperationStickout>()
  for (const o of operations) {
    if (o.stickoutNeeded === undefined) continue
    const need = stickoutNeed(o.stickoutNeeded, terms.get(o.planOperationId))
    const c = need.clamp
    out.set(o.planOperationId, {
      needed: need.needed,
      reason:
        c === undefined
          ? { kind: 'cut', planOperationId: o.planOperationId }
          : {
              kind: 'workholding',
              planOperationId: o.planOperationId,
              itemId: c.itemId,
              itemName: itemName(h, c.itemId),
              part: c.part,
              x: c.at[0] - zero[0],
              y: c.at[1] - zero[1],
              z: c.at[2],
            },
    })
  }
  return out
}

/**
 * `plan.operation.list`'s reason of the stickout recommended for an operation's tool: its limit
 * (min, max, stop) or the largest need over the tool's operations, with the item named and the
 * point in the WCS of its setup. `clamps`: whether items count for this operation at all.
 */
export function stickoutReason(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  stickout: Pick<PlanStickout, 'limit' | 'need'>,
  port?: Region2dPort,
): StickoutReason & { readonly clamps: 'checked' | 'none' } {
  const own = plan.setups.find((s) => s.operations.some((o) => o.id === op.id))
  const clamps =
    own !== undefined &&
    operationHolder(plan, op).isSome() &&
    setupWorkholding(own, plan).prisms.length > 0
      ? 'checked'
      : 'none'
  const { cause } = stickout.need
  const planOperationId = cause.planOperationId === '' ? op.id : cause.planOperationId
  if (stickout.limit !== 'need') return { kind: stickout.limit, planOperationId, clamps }
  const setup = plan.setups.find((s) => s.id === cause.setupId)
  if (cause.kind === 'module')
    return {
      kind: 'module',
      planOperationId,
      clamps,
      ...(setup === undefined || cause.itemId === undefined
        ? {}
        : {
            itemId: cause.itemId,
            itemName: itemName(setupWorkholding(setup, plan), cause.itemId),
          }),
    }
  if (setup === undefined || cause.itemId === undefined || cause.at === undefined)
    return { kind: 'cut', planOperationId, clamps }
  const zero = setupZero(plan, setup, port)
  return {
    kind: 'workholding',
    planOperationId,
    clamps,
    itemId: cause.itemId,
    itemName: itemName(setupWorkholding(setup, plan), cause.itemId),
    ...(cause.part === undefined ? {} : { part: cause.part }),
    x: cause.at[0] - zero[0],
    y: cause.at[1] - zero[1],
    z: cause.at[2],
  }
}

type Uncut = GeneratorRequest['unmachined']
const keptUnmachined = keptByContent<Uncut>({ entries: 1024, chars: 2 ** 20 })

/**
 * `plan.workholding.unmachined`: per facing or pocket, one finding for the material the keep-out
 * leaves under every item it goes around (design review R13, D75: one per item read as if an
 * automatic arrangement failed). The message names each item with its area and bounds in the
 * setup's WCS; `params` carry the total `area`, the union bounds, `itemIds` (comma-separated, in
 * the keep-out's order) and, with one item, `itemId`. Needs the 2D port; a mapping failure is left
 * to the toolpath job. DF1410: not what another operation cuts (`pathOf`: by its current toolpath),
 * nor under a roughing pass what its own operation names there.
 */
export function unmachinedFindings(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  port: Region2dPort,
  pathOf: PathOf,
): PlanWarning[] {
  const out: PlanWarning[] = []
  const elsewhere = clearedElsewhere(plan, port, pathOf)
  const geometry = planGeometry(plan, port)
  const kept = (input: PlanOperationInput): NonNullable<Uncut> =>
    // the key covers all that the request, and so a toolpath kept under it, is made of
    keptUnmachined(
      input.inputHash,
      () => toGeneratorInputs(input, port).mapOr<Uncut>(undefined, (r) => r.unmachined),
      port,
    ) ?? []
  for (const input of inputs) {
    if (input.keepOut === undefined) continue
    const owners = new Set(input.operations.flatMap((o) => roughingOwnerId(o) ?? []))
    const named = new Set(
      owners.size === 0
        ? []
        : inputs
            .filter(
              (i) => i.setup.id === input.setup.id && i.operations.some((o) => owners.has(o.id)),
            )
            .flatMap((i) => (i.keepOut === undefined ? [] : kept(i).map((u) => u.itemId))),
    )
    const all = kept(input).filter((u) => !named.has(u.itemId))
    if (all.length === 0) continue
    const setup = plan.setups.find((s) => s.id === input.setup.id)
    if (setup === undefined) continue
    const h = setupWorkholding(setup, plan)
    const wcs = setupWcs(
      input.setup.direction,
      input.setup.rotation,
      {
        length: input.stock.length.canonical,
        width: input.stock.width.canonical,
        thickness: input.stock.thickness.canonical,
      },
      input.setup.zero,
    )
    const list = all.flatMap((u) => {
      const left = heldLeft(elsewhere, geometry, input, u, wcs)
      return left === undefined ? [] : [{ ...left, whole: u.bounds }]
    })
    if (list.length === 0) continue
    const parts = list.map((u) => {
      const boxOf = (bounds: Held['bounds']) => {
        const corners = bounds.map((p) => (wcs === undefined ? p : toWcs(p, wcs)))
        const xs = corners.map((p) => p[0])
        const ys = corners.map((p) => p[1])
        return {
          xMin: Math.min(...xs),
          xMax: Math.max(...xs),
          yMin: Math.min(...ys),
          yMax: Math.max(...ys),
        }
      }
      // a dismissal holds whatever part of the place another operation cuts
      const { xMin, yMin, xMax, yMax } = boxOf(u.whole)
      const scope = placeToken([xMin, yMin, xMax, yMax])
      return { itemId: u.itemId, area: u.area, scope, ...boxOf(u.bounds) }
    })
    const name = planOpLabel(plan.dto.design.part, {
      designOperationIds: input.operations.map((o) => o.id),
      ...aidName(plan.dto, input.planOperationId),
    })
    const box = (p: (typeof parts)[number]) =>
      `X${mm(p.xMin)}–${mm(p.xMax)} Y${mm(p.yMin)}–${mm(p.yMax)}`
    const area = parts.reduce((a, p) => a + p.area, 0)
    const one = parts.length === 1 ? parts[0] : undefined
    const each = parts.map((p) => `${itemName(h, p.itemId)} (${mm(p.area)} mm², ${box(p)})`)
    const under =
      one !== undefined
        ? `${itemName(h, one.itemId)} (${box(one)})`
        : `${each.slice(0, -1).join(', ')} and ${each[each.length - 1]!}`
    out.push({
      code: 'plan.workholding.unmachined',
      severity: 'warning',
      message: `${name} leaves ${mm(area)} mm² uncut under ${under}`,
      planOperationId: input.planOperationId,
      rule: 'unmachined',
      params: {
        setupId: input.setup.id,
        ...(one === undefined ? {} : { itemId: one.itemId }),
        itemIds: parts.map((p) => p.itemId).join(','),
        scope: findingScope(parts.map((p) => p.scope)),
        area,
        xMin: Math.min(...parts.map((p) => p.xMin)),
        xMax: Math.max(...parts.map((p) => p.xMax)),
        yMin: Math.min(...parts.map((p) => p.yMin)),
        yMax: Math.max(...parts.map((p) => p.yMax)),
      },
    })
  }
  return out
}

type Held = NonNullable<Uncut>[number]

/** What of the material `u` that `input` leaves under an item no other operation cuts (DF1410). */
function heldLeft(
  elsewhere: Elsewhere,
  geometry: ReadonlyMap<string, OperationGeometry>,
  input: PlanOperationInput,
  u: Held,
  wcs: SetupWcs | undefined,
): Held | undefined {
  const { zones, margin } = input.keepOut!
  const own = zones.filter((z) => z.itemId === u.itemId)
  const by = { op: input.planOperationId, radius: input.tool.diameter.canonical / 2 }
  const face = localStock(input.setup.direction, {
    length: input.stock.length.canonical,
    width: input.stock.width.canonical,
    thickness: input.stock.thickness.canonical,
  })
  const under = (p: Vec2) => {
    const q = wcs === undefined ? p : toWcs(p, wcs)
    return own.some((z) => pointDistance(z.footprint, q) < margin)
  }
  const inStock = (p: Vec2) => p[0] >= 0 && p[0] <= face.length && p[1] >= 0 && p[1] <= face.width
  const parts: { left: Left | undefined }[] = []
  for (const o of input.operations) {
    const g = geometry.get(o.id)
    if (g?.kind !== 'pocket' && g?.kind !== 'facing') continue
    const pocket = g.kind === 'pocket' ? g : g.region && regionPocket(g, g.region)
    const region = pocket === undefined ? undefined : pocketRegion(pocket).region
    const holds = (p: Vec2) =>
      inStock(p) && under(p) && (region === undefined || regionContains(region, p))
    const box = { min: u.bounds[0], max: u.bounds[1] }
    parts.push({ left: elsewhere.left({ box, holds }, g, by) })
  }
  // a group of several regions is judged as one: it goes when all of it is cut
  if (parts.length === 0) return u
  const left = parts.flatMap((p) => (p.left === undefined ? [] : [p.left]))
  if (left.length === 0) return undefined
  const [only] = left
  if (parts.length > 1 || only!.box === undefined) return u
  return { ...u, area: u.area * only!.share, bounds: [only!.box.min, only!.box.max] }
}

/**
 * `plan.workholding.edgeHeld` (EB3b, proposal-edge-finishes.md § Stock edges: Workholding): per
 * stock outline bevel and item, the length of the edge the bevel lifts over (it stays sharp
 * under the clamp): "8 mm of Stock top's edge stays sharp under Toe clamp 2: move the clamp in a
 * second setup". Needs the 2D port; a mapping failure is left to the toolpath job.
 */
export function edgeHeldFindings(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  port: Region2dPort,
): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const input of inputs) {
    if (input.keepOut === undefined || input.kind !== 'chamfer') continue
    const request = toGeneratorInputs(input, port)
    if (request.isErr()) continue
    const list = request.unwrap().held
    if (list === undefined || list.length === 0) continue
    const setup = plan.setups.find((s) => s.id === input.setup.id)
    if (setup === undefined) continue
    const h = setupWorkholding(setup, plan)
    const edge = input.operations.find((o) => o.kind === 'chamfer' && isStockEdgeId(o.edgeOf))
    const face =
      edge?.kind === 'chamfer' && edge.edgeOf === 'stock.bottom' ? 'Stock bottom' : 'Stock top'
    for (const held of list)
      out.push({
        code: 'plan.workholding.edgeHeld',
        severity: 'warning',
        message: `${mm(held.length)} mm of ${face}'s edge stays sharp under ${itemName(h, held.itemId)}: move the clamp in a second setup`,
        planOperationId: input.planOperationId,
        rule: 'edgeHeld',
        params: {
          setupId: input.setup.id,
          itemId: held.itemId,
          length: held.length,
          // which item, and where along the edge: a clamp moved to another place is another finding
          scope: findingScope(held.places.map((at) => nameToken(held.itemId, placeToken(at)))),
          ...(edge === undefined ? {} : { operationId: edge.id }),
        },
      })
  }
  return out
}

/**
 * Every workholding finding of the plan (or one setup): the static ones, `unmachined` with the
 * port, and the move check of each setup whose toolpaths are all current (`current` returns the
 * cached toolpath of an input, or undefined).
 */
export function workholdingFindings(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[] | undefined,
  current: (input: PlanOperationInput) => Toolpath | undefined,
  port?: Region2dPort,
  setupId?: string,
): PlanWarning[] {
  return checkedWorkholdingFindings(plan, inputs, current, port, setupId, false).findings
}

/**
 * `workholdingFindings`, and with `partial` (`plan.workholding.set` answers at once, DF90) the
 * move check also of a setup whose toolpaths are only partly current: the current ones are
 * checked whole; an operation without keep-out (a profile, a drilling: its cuts do not depend on
 * the items, only its retracts on the clearance they raise) by the cuts of its `last` toolpath;
 * the others are listed in `unchecked` (a facing or pocket keeps out of the items and
 * regenerates; `plan.warning.list` and the export check them once generated).
 */
export function checkedWorkholdingFindings(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[] | undefined,
  current: (input: PlanOperationInput) => Toolpath | undefined,
  port: Region2dPort | undefined,
  setupId: string | undefined,
  partial: boolean,
  last: (input: PlanOperationInput) => Toolpath | undefined = () => undefined,
): { findings: PlanWarning[]; unchecked: PlanOperationInput[] } {
  // W5: held pieces and screws in the part need no toolpath
  const out = [...staticWorkholdingFindings(plan, setupId), ...heldFindings(plan, setupId, port)]
  const unchecked: PlanOperationInput[] = []
  if (inputs === undefined) return { findings: out, unchecked }
  if (port !== undefined) {
    const mine = inputs.filter((i) => setupId === undefined || i.setup.id === setupId)
    const byId = new Map(inputs.map((i) => [i.planOperationId, i]))
    const pathOf: PathOf = (id) => {
      const input = byId.get(id)
      return input === undefined ? undefined : current(input)
    }
    out.push(...unmachinedFindings(plan, mine, port, pathOf))
    // EB3b: a stock outline's bevel lifted over the workholding
    out.push(...edgeHeldFindings(plan, mine, port))
    // AC7b: a widened adaptive roughing slot cut by its offset passes, and what narrowed it
    out.push(...widenFindings(plan, mine, current, port))
    // DF1161, DF1325: an adaptive pocket or profile cut by offset passes throughout, and why
    out.push(...adaptiveUnusedFindings(plan, mine, current, port))
  }
  for (const setup of plan.setups) {
    if (setupId !== undefined && setup.id !== setupId) continue
    const mine = inputs.filter((i) => i.setup.id === setup.id)
    if (mine.length === 0) continue
    // the items are in the setup frame, the toolpaths in the WCS (DF78, alignment.md#frames)
    const zero = setupZero(plan, setup, port)
    const pairs = mine.map((input) => ({ input, toolpath: current(input) }))
    type Pair = { input: PlanOperationInput; toolpath: Toolpath }
    const ready = pairs.filter((p): p is Pair => p.toolpath !== undefined)
    if (!partial) {
      if (ready.length === pairs.length)
        out.push(...moveFindings(plan, setup, checkOperations(ready, zero), zero))
      else unchecked.push(...pairs.filter((p) => p.toolpath === undefined).map((p) => p.input))
      continue
    }
    const earlier: Pair[] = []
    for (const p of pairs) {
      if (p.toolpath !== undefined) continue
      const tp = p.input.keepOut === undefined ? last(p.input) : undefined
      if (tp === undefined) unchecked.push(p.input)
      else earlier.push({ input: p.input, toolpath: tp })
    }
    if (ready.length > 0) out.push(...moveFindings(plan, setup, checkOperations(ready, zero), zero))
    if (earlier.length > 0)
      out.push(
        ...moveFindings(plan, setup, checkOperations(earlier, zero), zero).filter(
          (f) =>
            f.rule === 'cut' ||
            f.code === 'plan.workholding.breakthrough' ||
            f.code === 'plan.workholding.bedInsert',
        ),
      )
  }
  return { findings: out, unchecked }
}

// The setup's workholding and the holder in the Run scene (hardening DF133 RW1): how far the scene
// can vouch for where the items are (`workholdingTrust`: solid only when homed with a work zero
// set, Q184), the items as the Plan viewport draws them (outlined while not trusted, hidden while
// G54 was never set) and the tool the guard assumes in the spindle with its holder ghost at the
// tool marker (Q189: the tool-change wait's tool, else the one main knows is in (DF1631), else the
// last one seen in this connection, else the setup's first). Pure.
// Doc: docs/modes/run-workholding.md#trust-what-the-guard-knows, #scene, #implementation-rw1
import type { Tool } from '../../../../core/library/tool'
import type { UnitSystem } from '../../../../core/project/document'
import { resolveHolder } from '../../../../core/library/holder'
import { unmilledTest } from '../../../../core/plan/passes/laser'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { overridesOf } from '../../../../core/plan/evaluate'
import { focusCountsFrom } from '../../../../core/plan/laser-marks'
import { programToolOrder } from '../../../../core/plan/program-tools'
import { toolStickout } from '../../../../core/plan/stickout'
import { pickPreset } from '../../../../core/plan/feeds'
import type { LoadedPlan } from '../../../../core/plan/plan'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import {
  toolEnvelope,
  type EnvelopeSegment,
  type HolderSizes,
} from '../../../../core/plan/workholding/envelope'
import { holderSizes } from '../../../../core/plan/workholding/findings'
import type { SetupWorkholding } from '../../../../core/plan/workholding/setup'
import type { RunStatus } from '../../../../core/run/service'
import {
  holdsCopy,
  toolStickout as confirmedStickout,
  type ToolInSpindle,
} from '../../../../core/run/spindle-tool'
import type { HolderGhostOverlay, WorkholdingOverlay } from '../../viewport'
import { bodyShown } from '../plan/holder-ghost'
import { stickoutInfo } from '../plan/stickout-view'
import { shiftOverlay, workholdingOverlay } from '../plan/workholding-scene'
import { lengthSource } from '../../messages/dfm'
import { stickoutValue } from '../../messages/stickout'
import { runMessages } from '../../messages/run'
import { settingsOf } from '../../../../core/plan/passes/persisted'

/**
 * What the Run scene knows about the items' place (run-workholding.md § Trust):
 * `noItems` the setup has no clamps, vise, screws or blocks; `disconnected` and `notHomed` the
 * items outlined at the plan's zero; `zeroUnset` homed but G54 never set (0 0 0): hidden;
 * `zeroStale` (RW6) a setup change began and G54 is still the previous setup's: outlined;
 * `trusted` homed with G54 set: solid.
 */
export type WorkholdingTrust =
  'noItems' | 'disconnected' | 'notHomed' | 'zeroUnset' | 'zeroStale' | 'trusted'

export function workholdingTrust(
  status: Pick<RunStatus, 'connection' | 'homed' | 'workZero'>,
  hasItems: boolean,
  zeroStale = false,
): WorkholdingTrust {
  if (!hasItems) return 'noItems'
  if (status.connection.state !== 'open') return 'disconnected'
  if (!status.homed) return 'notHomed'
  if (status.workZero.every((v) => v === 0)) return 'zeroUnset'
  if (zeroStale) return 'zeroStale'
  return 'trusted'
}

/**
 * The Run scene's items: the Plan viewport's overlay without selection, halo or collision hits
 * (read-only), shifted into the WCS by the setup's work `zero`; `outlined` unless trusted, none
 * while the zero is unset or the setup has no items.
 */
export function runWorkholdingOverlay(
  holding: SetupWorkholding,
  setupId: string,
  zero: readonly [number, number],
  trust: WorkholdingTrust,
): WorkholdingOverlay | undefined {
  if (trust === 'noItems' || trust === 'zeroUnset') return undefined
  const o = shiftOverlay(workholdingOverlay(holding, setupId, undefined, []), zero)
  if (o === undefined) return undefined
  return trust === 'trusted' ? o : { ...o, outlined: true }
}

/** The tool the guard assumes in the spindle (Q189), with what its envelope needs. */
export interface GuardTool {
  /**
   * The tool number as the program has it (first use in the setup, 1-based); absent: a tool still
   * in from the setup before that this one does not use (DF1621).
   */
  readonly n?: number
  /** Its copy in the plan. */
  readonly toolId: string
  readonly tool: Tool
  /** The planned stickout of its first operation in the setup (mm). */
  readonly stickout: number
  /** A laser's focus counts from its tip (DF945): the stickout is exact. */
  readonly exact?: true
  /** The (i) of its stickout: what decides it, the tool's range. */
  readonly stickoutInfo?: string
  /** Its holder (H6: the tool's own, else the machine's); absent: the tool cylinder alone. */
  readonly holder?: HolderSizes
  /**
   * DF215: the planned spindle speed of its first operation (rpm): the operation's own, else its
   * cutting preset's; absent in auto mode (the calculator decides in Plan) or without either.
   */
  readonly rpm?: number
}

/**
 * Tool `n` of the setup's program (numbered by first use, as the program's tool changes are;
 * `resumePoints`), or the first when `n` is undefined or not in the setup.
 */
export function programTool(
  plan: LoadedPlan,
  setup: SetupDTO,
  n: number | undefined,
): { readonly n: number; readonly toolId: string; readonly tool: Tool } | undefined {
  // DF972: the program's own numbering; a copy that does not load keeps its number
  const order = programToolOrder(plan.dto, setup.id)
  const index = n !== undefined && n >= 1 && n <= order.length ? n - 1 : 0
  const toolId = order[index]
  const tool = toolId === undefined ? undefined : plan.tools.get(toolId)
  return toolId === undefined || tool === undefined ? undefined : { n: index + 1, toolId, tool }
}

/** A tool known to be in the spindle: its copy in the plan, and the stickout it was set to (mm). */
export interface HeldTool {
  readonly toolId: string
  /** Absent: as planned. */
  readonly stickout?: number
}

/**
 * DF1631: the tool main knows is in the spindle (DF712: the last one confirmed, kept over a lost
 * connection), as a copy of the plan: the setup's own first; undefined when it is not known or
 * not a tool of this plan.
 */
export function confirmedTool(
  plan: LoadedPlan,
  setup: SetupDTO,
  spindle: ToolInSpindle | undefined,
): HeldTool | undefined {
  if (spindle?.tool === undefined) return undefined
  const own = programToolOrder(plan.dto, setup.id)
  const copies = plan.dto.snapshots.filter((s) => plan.tools.has(s.id) && holdsCopy(spindle, s))
  const copy = copies.find((s) => own.includes(s.id)) ?? copies[0]
  if (copy === undefined) return undefined
  const stickout = confirmedStickout(spindle.tool.key)
  return { toolId: copy.id, ...(stickout === undefined ? {} : { stickout }) }
}

/**
 * The tool known to be in the spindle (DF1631 `confirmedTool`; DF1621: `setupChangeTools` while the
 * change to `setup` waits), by its copy in the plan; its number only where `setup` uses it too.
 */
export function heldTool(
  plan: LoadedPlan,
  setup: SetupDTO,
  toolId: string,
): { readonly n?: number; readonly toolId: string; readonly tool: Tool } | undefined {
  const tool = plan.tools.get(toolId)
  const i = programToolOrder(plan.dto, setup.id).indexOf(toolId)
  return tool === undefined ? undefined : { ...(i < 0 ? {} : { n: i + 1 }), toolId, tool }
}

/**
 * `programTool` as the guard takes it: with its stickout, holder and planned speed. `held`: the
 * tool known to be in, which comes first (`heldTool`), with the stickout it was confirmed with.
 */
export function guardTool(
  plan: LoadedPlan,
  setup: SetupDTO,
  n: number | undefined,
  port?: Region2dPort,
  units: UnitSystem = 'mm',
  held?: HeldTool,
): GuardTool | undefined {
  const at =
    (held === undefined ? undefined : heldTool(plan, setup, held.toolId)) ??
    programTool(plan, setup, n)
  if (at === undefined) return undefined
  const { toolId, tool } = at
  // (a pass's own tool has no operation of its own here, so no planned speed)
  const unmilled = unmilledTest(plan.dto)
  const op = setup.operations.find((o) => o.tool === toolId && !unmilled(o))
  const holder = resolveHolder(tool, plan.machine).mapOr(undefined, holderSizes)
  const rpm = op === undefined ? undefined : plannedRpm(plan, op, tool)
  const planned = toolStickout(plan, toolId, port)
  // another stickout than planned now: the tool still sits as it was confirmed
  const set = held?.toolId === toolId ? held.stickout : undefined
  const asPlanned =
    set === undefined || planned.mapOr(false, (s) => Math.abs(s.stickout - set) < 1e-3)
  const exact =
    asPlanned && planned.mapOr(false, (s) => focusCountsFrom(plan, toolId, s.stickout, port))
  return {
    ...(at.n === undefined ? {} : { n: at.n }),
    toolId,
    tool,
    stickout: asPlanned ? planned.mapOr(0, (s) => s.stickout) : set,
    ...(exact ? { exact: true as const } : {}),
    ...(asPlanned
      ? planned.mapOr<{ stickoutInfo?: string }>({}, (s) => ({
          stickoutInfo: stickoutInfo(plan, s, units, { exact, port }),
        }))
      : {}),
    ...(holder === undefined ? {} : { holder }),
    ...(rpm === undefined ? {} : { rpm }),
  }
}

/**
 * DF215: a plan operation's spindle speed as planned without the calculator (rpm): its own entry,
 * else its preset's (`pickPreset`, as Plan picks it); undefined in auto mode or without a preset.
 * Doc: docs/modes/run-machine.md#spindle-while-jogging-rv1
 */
export function plannedRpm(
  plan: LoadedPlan,
  op: SetupDTO['operations'][number],
  tool: Tool,
): number | undefined {
  // PW4: the feeds inputs are its cutting pass's
  const s = settingsOf(plan.dto, op)
  const own = overridesOf(s).spindleSpeed
  if (own !== undefined) return own.canonical
  if (s.auto === true) return undefined
  return pickPreset(tool, plan.stock.material.class, s.presetName).mapOr(
    undefined,
    (p) => p.spindleSpeed.canonical,
  )
}

/** The guard's envelope of the tool (`toolEnvelope` with its planned stickout and holder). */
export function guardEnvelope(g: GuardTool): EnvelopeSegment[] {
  const tool = {
    diameter: g.tool.diameter.canonical,
    ...g.tool.shankDiameter.mapOr<{ shankDiameter?: number }>({}, (q) => ({
      shankDiameter: q.canonical,
    })),
  }
  return toolEnvelope(tool, g.stickout, g.holder)
}

/**
 * The holder ghost at the tool marker (`tip`, WCS mm): tool, nut and body by the planned stickout
 * (the body broken off as in Plan, `bodyShown`); none without a holder (the tool marker alone).
 */
export function runHolderGhost(
  g: GuardTool | undefined,
  tip: readonly [number, number, number] | null,
  label: (g: GuardTool) => string,
): HolderGhostOverlay | undefined {
  if (g === undefined || g.holder === undefined || tip === null) return undefined
  const holder = g.holder
  return {
    key: `T${g.n ?? g.tool.name}:${tip.join(',')}`,
    tip,
    parts: guardEnvelope(g).map((s) => ({
      part: s.part,
      radius: s.radius,
      zFrom: s.zFrom,
      zTo: Number.isFinite(s.zTo) ? s.zTo : s.zFrom + bodyShown(holder),
    })),
    colliding: false,
    label: label(g),
  }
}

/** The tool the guard assumes, as its chip names it: "T1 Ø6 mm · stickout 30 mm · ER11" (without a number: "Ø6 mm · …"). */
export function guardToolLabel(g: GuardTool, units: UnitSystem): string {
  return runMessages.guard.tool(
    g.n,
    lengthSource(g.tool.diameter.canonical, units),
    stickoutValue(g.stickout, units),
    g.holder?.name ?? runMessages.guard.nut(lengthSource(g.holder?.nutDiameter ?? 0, units)),
  )
}

// The Run scene's workholding (hardening DF133 RW1) as the scene, the jog guard and the Position
// panel read it: the run's setup (a run job's own setup when it is of the shown plan, else the
// chosen one), its items and work zero, how far the scene can vouch for them (`workholdingTrust`),
// the tool in the spindle (Q189; DF1631: main's, else the store's `spindleTool`) and the status line that says
// what the guard does (RW3: the guard's wording; "guard off" in the warning colour; the Z note
// after a tool change, Q190). `undefined` without a plan (an external gCode file, manual control).
// DF198 BH5: once homed, bed bolts sit at their hole's machine position (`runWorkholding`), so the
// scene, the guard and the chip see the bolt where it is when the stock lies elsewhere than planned.
// Doc: docs/modes/run-workholding.md#trust-what-the-guard-knows, #implementation-rw1, #implementation-rw3,
// docs/modes/bed-hole-pattern.md#implementation-notes-bh5
import { useMemo } from 'react'
import { setupAlignment } from '../../../../core/plan/alignment'
import type { LoadedPlan } from '../../../../core/plan/plan'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { setupTools } from '../../../../core/plan/program-tools'
import type { ProjectDoc } from '../../../../core/project/document'
import type { SetupWorkholding } from '../../../../core/plan/workholding/setup'
import { runPlacement, runWorkholding } from '../../../../core/run/run-bed-bolts'
import { runMessages } from '../../messages/run'
import { useRegion2d, useReplica } from '../../shell/ShellContext'
import { loadedPlanOf } from '../plan/model'
import { activeJob } from './machine-state'
import { useRunPlan } from './run-plan'
import { runSetup, setupChangeTools } from './plan-info'
import type { Vec3 } from '../../../../core/toolpath/model'
import { zeroStale } from './run-guard'
import { useRun } from './run-store'
import { useSettledStatus } from './settled-status'
import {
  confirmedTool,
  guardTool,
  heldTool,
  programTool,
  workholdingTrust,
  type GuardTool,
  type HeldTool,
  type WorkholdingTrust,
} from './run-workholding'

export interface RunWorkholding {
  readonly plan: LoadedPlan
  readonly setup: SetupDTO
  /**
   * The items as Run places them: bed bolts at their hole's machine position once homed (BH5),
   * else as planned; every other item as entered.
   */
  readonly holding: SetupWorkholding
  /** The setup's work zero in the setup frame (DF78). */
  readonly zero: readonly [number, number]
  readonly trust: WorkholdingTrust
  /** The tool the guard assumes in the spindle (Q189); absent: the setup has no tool. */
  readonly tool?: GuardTool
  /** The Position panel's status line; absent when there is nothing to say (not connected). */
  readonly line?: string
  /** DF228 RL4: the line's label on screen ("Workholding: checked"); `line` is its (i). */
  readonly short?: string
  /** The line is a warning (the guard switched off). */
  readonly warn?: true
  /** RW6: the G54 a setup change to this setup began with, while it is still set (the guard's). */
  readonly staleZero?: Vec3
}

const g = runMessages.guard

/** The status line per state (run-workholding.md § Trust, the guard's wording since RW3). */
export const trustLine: Readonly<Record<WorkholdingTrust, string | undefined>> = {
  noItems: g.noItems,
  disconnected: undefined,
  notHomed: g.notHomed,
  zeroUnset: g.zeroUnset,
  zeroStale: g.zeroStale,
  trusted: g.trusted,
}

/** The plan and setup Run works on (a run job's own setup when it is of the shown plan). */
function useRunSetup(): Pick<RunWorkholding, 'plan' | 'setup' | 'zero'> | undefined {
  const replica = useReplica()
  const planId = useRun((s) => s.planId)
  const chosenSetup = useRun((s) => s.setupId)
  const file = useRun((s) => s.file)
  const doc = replica.status === 'open' ? replica.doc : undefined
  const plan = useRunPlan(
    file === undefined && planId !== undefined ? doc?.plans[planId] : undefined,
  )
  const setupId = useRun((s) => {
    const job = activeJob(s.status)?.plan
    return job !== undefined && job.planId === planId ? job.setupId : chosenSetup
  })
  return useMemo(() => {
    if (doc === undefined || plan === undefined) return undefined
    const loaded = loadedPlanOf(doc, plan)
    if (loaded === undefined) return undefined
    const setup = runSetup(plan, setupId)
    const zero = setupAlignment(loaded, setup).zero
    return { plan: loaded, setup, zero: [zero[0], zero[1]] as const }
  }, [doc, plan, setupId])
}

/**
 * The tool known to be in the spindle: the last one confirmed, as main keeps it (DF1631); else,
 * while the change to `setup` waits and no tool change has begun, the setup before's
 * (`setupChangeTools`, DF1621). Undefined at a tool-change wait and when it is not known.
 */
function useHeldTool(
  base: Pick<RunWorkholding, 'plan' | 'setup'> | undefined,
): HeldTool | undefined {
  const waits = useRun((s) => s.setupChange === base?.setup.id && s.spindleTool === undefined)
  const status = useSettledStatus()
  const { toolInSpindle } = status
  const changing = activeJob(status)?.phase === 'toolChange'
  return useMemo(() => {
    if (base === undefined || changing) return undefined
    const known = confirmedTool(base.plan, base.setup, toolInSpindle)
    if (known !== undefined || !waits) return known
    const toolId = setupChangeTools(base.plan.dto, base.setup.id, toolInSpindle).inSpindle?.id
    return toolId === undefined ? undefined : { toolId }
  }, [base, changing, waits, toolInSpindle])
}

/**
 * DF1203: the diameter (mm) of Run's current tool (the tool line's, `guardTool`); undefined when
 * no tool is known: no plan, a setup without one, or the tool out for the laser.
 */
export function useCurrentToolDiameter(): number | undefined {
  const base = useRunSetup()
  const n = useRun((s) => s.spindleTool)
  const toolOut = useRun((s) => s.toolOut)
  const held = useHeldTool(base)
  return useMemo(() => {
    if (base === undefined || toolOut) return undefined
    const at =
      (held === undefined ? undefined : heldTool(base.plan, base.setup, held.toolId)) ??
      programTool(base.plan, base.setup, n)
    return at?.tool.diameter.canonical
  }, [base, n, toolOut, held])
}

export function useRunWorkholding(): RunWorkholding | undefined {
  const replica = useReplica()
  const port = useRegion2d()
  const status = useSettledStatus()
  const units = (replica.status === 'open' ? replica.doc.unitSystem : undefined) ?? 'mm'
  const base = useRunSetup()
  // BH5: where the setup frame sits on the machine (the tool marker's MPos − WPos), by value
  const atX = useRun((s) => (base === undefined ? undefined : runPlacement(s.status, base.zero)?.x))
  const atY = useRun((s) => (base === undefined ? undefined : runPlacement(s.status, base.zero)?.y))
  const holding = useMemo(
    () =>
      base === undefined
        ? undefined
        : runWorkholding(
            base.setup,
            base.plan,
            atX === undefined || atY === undefined ? undefined : { x: atX, y: atY },
          ),
    [base, atX, atY],
  )
  // RW6: after a setup change to this setup, until its zero is set (outlined, the guard off)
  const setupChange = useRun((s) => s.setupChange)
  const changeZero = useRun((s) => s.setupChangeZero)
  // DF1607: a zero set again at the same place, or said to be right, is this setup's too
  const zeroOwn = useRun((s) => s.zeroSinceChange.length > 0 || s.zeroKept)
  const staleZero =
    base !== undefined && setupChange === base.setup.id && !zeroOwn ? changeZero : undefined
  // DF1558: outlined and unchecked too while the zero's surface is not known
  const levelUnknown = status.zeroLevelUnknown === true
  const trust =
    holding === undefined
      ? undefined
      : workholdingTrust(
          status,
          holding.prisms.length > 0,
          levelUnknown || zeroStale(status.workZero, staleZero),
        )
  const n = useRun((s) => s.spindleTool)
  const off = useRun((s) => s.guardOff)
  const zUnset = useRun((s) => s.zUnset)
  const held = useHeldTool(base)
  const tool = useMemo(
    () => (base === undefined ? undefined : guardTool(base.plan, base.setup, n, port, units, held)),
    [base, n, port, units, held],
  )
  return useMemo(() => {
    if (base === undefined || holding === undefined || trust === undefined) return undefined
    const head = {
      ...base,
      holding,
      trust,
      ...(tool === undefined ? {} : { tool }),
      ...(staleZero === undefined ? {} : { staleZero }),
    }
    if (trust === 'trusted' && off)
      return { ...head, line: g.off, short: g.short.off, warn: true as const }
    // a setup without a tool: nothing to check with, the RW1 line says so
    const line =
      trust === 'trusted'
        ? tool === undefined
          ? g.unchecked
          : zUnset
            ? `${g.trusted} ${g.zUnset}`
            : g.trusted
        : trust === 'zeroStale' && levelUnknown
          ? g.zeroUnset
          : trustLine[trust]
    const short =
      trust === 'noItems'
        ? g.short.noItems
        : trust === 'trusted' && tool !== undefined
          ? zUnset
            ? `${g.short.checked} · ${g.short.zUnset}`
            : g.short.checked
          : g.short.notChecked
    return { ...head, ...(line === undefined ? {} : { line, short }) }
  }, [base, holding, trust, tool, off, zUnset, staleZero, levelUnknown])
}

/**
 * DF945: the stickout (DF1204: and diameter) of the first tool of a setup's program (a setup that mills nothing: its Z0
 * tool), as the program's header says it, for the pre-flight and the setup change.
 */
export function useFirstTool(
  doc: ProjectDoc | undefined,
  plan: PlanDTO | undefined,
  setupId: string | undefined,
): { readonly diameter: number; readonly stickout?: number; readonly exact: boolean } | undefined {
  const port = useRegion2d()
  return useMemo(() => {
    const loaded = doc === undefined || plan === undefined ? undefined : loadedPlanOf(doc, plan)
    if (loaded === undefined || plan === undefined || setupId === undefined) return undefined
    const setup = runSetup(plan, setupId)
    const tools = setupTools(loaded, setup, port)
    const first = tools === 'leg' ? undefined : tools[0]
    return first === undefined
      ? undefined
      : {
          diameter: first.tool.diameter.canonical,
          ...(first.stickout === undefined ? {} : { stickout: first.stickout }),
          exact: first.exact === true,
        }
  }, [doc, plan, setupId, port])
}

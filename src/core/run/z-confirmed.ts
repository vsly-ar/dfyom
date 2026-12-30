/**
 * "Z0 confirmed" (DF1675): the operator's word that the tip of the tool in the spindle is at the
 * live Z zero. It is a fact about exact values, kept by main in memory only: it stands while every
 * value it was given for is the live one, and what may have changed one of them unseen clears it
 * (`KEEPS`, `keptByJob` name what does not; all else does). In doubt it is cleared.
 * Pure and headless. Doc: docs/modes/run.md#z0-confirmed-df1675
 */
import { z } from 'zod'
import { fail, Ok, type AppResult } from '../../shared/result'
import { deepEqual } from '../library/snapshot'
import type { PlanDTO } from '../plan/plan.dto'
import type { Vec3 } from '../toolpath/model'
import type { HostStatus, MachineAction } from './host/protocol'
import { runPlanHash } from './plan-hash'
import type { FileJobAbout, JobAbout, MachineService } from './service'
import { SpindleToolSchema, type SpindleTool } from './spindle-tool'

/** The status field: what the confirmation is of. */
export const ZConfirmedSchema = z.object({
  tool: SpindleToolSchema,
  planId: z.string(),
  setupId: z.string(),
})
export type ZConfirmed = z.output<typeof ZConfirmedSchema>

/** What the operator saw when confirming; anything else live refuses it. */
export interface ZConfirmAsk {
  readonly planId: string
  readonly setupId: string
  /** `runPlanHash` of that plan and setup. */
  readonly planHash: string
  /** The tool's identity, stickout included (`spindleToolKey`). */
  readonly toolKey: string
  /** G54 in machine coordinates (mm). */
  readonly workZero: Vec3
}

/** The live values a confirmation is of. */
export interface ZFacts {
  readonly tool: string | undefined
  readonly workZero: Vec3
  /** The controller's reports count from that G54 (a pendant or another sender may write it). */
  readonly reported: boolean
  readonly level: number
  readonly surface: string | undefined
  readonly levelUnknown: boolean
  readonly workOffset: HostStatus['workOffset']
  readonly modes: readonly string[]
  readonly homed: boolean
  readonly homedAxes: HostStatus['homedAxes']
  readonly positionUnverified: boolean
  readonly alarm: boolean
  readonly laserMode: boolean
  readonly settingsWrites: number
}

export type ZHost = Pick<
  HostStatus,
  | 'state'
  | 'mpos'
  | 'wpos'
  | 'workZero'
  | 'workZeroSet'
  | 'zeroLevel'
  | 'zeroSurface'
  | 'zeroLevelUnknown'
  | 'workOffset'
  | 'leftModes'
  | 'homed'
  | 'homedAxes'
  | 'positionUnverified'
  | 'alarm'
  | 'laserMode'
  | 'settingsWrites'
>

export interface ZRecord {
  readonly of: ZConfirmAsk
  readonly tool: SpindleTool
  readonly facts: ZFacts
}

/** The last digit of a report's positions (mm). */
const REPORT_MM = 2e-3
const reported = (h: ZHost): boolean =>
  h.workZero.every((v, i) => Math.abs(h.mpos[i]! - h.wpos[i]! - v) <= REPORT_MM)

export const zFacts = (h: ZHost, tool: SpindleTool | undefined): ZFacts => ({
  tool: tool?.key,
  workZero: [h.workZero[0], h.workZero[1], h.workZero[2]],
  reported: reported(h),
  level: h.zeroLevel ?? 0,
  surface: h.zeroSurface,
  levelUnknown: h.zeroLevelUnknown === true,
  workOffset: h.workOffset,
  modes: h.leftModes ?? [],
  homed: h.homed,
  homedAxes: h.homedAxes,
  positionUnverified: h.positionUnverified === true,
  alarm: h.alarm !== undefined,
  laserMode: h.laserMode === true,
  settingsWrites: h.settingsWrites ?? 0,
})

/** GRBL's states it stands in: not Home, Alarm, Door (hands in the machine), Check, Sleep. */
const STANDS_IN: ReadonlySet<string> = new Set(['Idle', 'Run', 'Jog', 'Hold'])

/** The record while every value is the one it was given for; else undefined. */
export function zStands(
  r: ZRecord | undefined,
  h: ZHost | undefined,
  tool: SpindleTool | undefined,
): ZRecord | undefined {
  if (r === undefined || h === undefined) return undefined
  if (!STANDS_IN.has(h.state.split(':')[0]!)) return undefined
  return deepEqual(r.facts, zFacts(h, tool)) ? r : undefined
}

/** Machine actions that change neither the tool, the zero, the position's truth nor the piece. */
const KEEPS: ReadonlySet<MachineAction['kind']> = new Set([
  'jog',
  'jogCancel',
  'feedHold',
  'cycleStart',
  'override',
  'overrideTo',
  'spindle',
  'holdSpindle',
  'workArea',
  'floor',
])
/** Console lines that only read. */
const READS = /^(\?|\$\$|\$#|\$G|\$I|\$N)$/i
/** What the window asks of the simulated stock without moving, turning or replacing it. */
const SIM_READS: ReadonlySet<string> = new Set(['kind', 'snapshot', 'map', 'preset'])

export function keptByAction(a: MachineAction): boolean {
  if (a.kind === 'console') return READS.test(a.line.trim())
  if (a.kind === 'simStock') return Object.keys(a).every((k) => SIM_READS.has(k))
  return KEEPS.has(a.kind)
}

/**
 * Whether it outlives the start of a job: only a run of the same plan and setup as confirmed, on
 * the same piece, without a laser. A file or another program may move the zero or use another tool.
 */
export function keptByJob(
  r: ZRecord,
  about: JobAbout | FileJobAbout | undefined,
  laser: boolean,
): boolean {
  return !laser && about !== undefined && isOf(r.of, about)
}

const isOf = (of: ZConfirmAsk, about: JobAbout | FileJobAbout): boolean =>
  'plan' in about &&
  about.newPiece !== true &&
  about.plan.planId === of.planId &&
  about.plan.setupId === of.setupId &&
  about.planHash === of.planHash

/** What confirming is asked in; `rule`s are in docs/modes/run.md#z0-confirmed-df1675. */
export interface ZConfirmState {
  readonly host: ZHost
  /** The tool in the spindle; at a tool change's wait the one asked for. */
  readonly tool: SpindleTool | undefined
  /** A program is starting or a machine action is under way. */
  readonly busy: boolean
  /** The running job; `zUnset`: Z was not set for the tool its wait asks for. */
  readonly job?:
    | {
        readonly about: JobAbout | FileJobAbout | undefined
        readonly waits: boolean
        readonly zUnset: boolean
      }
    | undefined
}

export type ZRefusal =
  'busy' | 'home' | 'toolUnknown' | 'zeroUnset' | 'surfaceUnknown' | 'workOffset' | 'laser'

/** Why Z0 cannot be confirmed now, the first reason; undefined: it can. The button asks it too. */
export function zRefusal(
  h: ZHost,
  tool: SpindleTool | undefined,
  job?: { readonly waits: boolean; readonly zUnset: boolean },
): ZRefusal | undefined {
  if (h.alarm !== undefined || !h.homed || h.positionUnverified === true) return 'home'
  if (h.state !== 'Idle' || job?.waits === false) return 'busy'
  if (h.laserMode === true) return 'laser'
  if (tool === undefined) return 'toolUnknown'
  if (h.workOffset !== undefined || h.leftModes?.some((m) => /^G5[5-9]/.test(m)) === true)
    return 'workOffset'
  if (job?.zUnset === true || (h.workZeroSet !== true && h.workZero.every((v) => v === 0)))
    return 'zeroUnset'
  if (h.zeroLevelUnknown === true) return 'surfaceUnknown'
  if (!reported(h)) return 'workOffset'
  return undefined
}

const SAYS: Readonly<Record<ZRefusal, string>> = {
  busy: 'the machine must be idle or wait at a tool change',
  home: 'home the machine first',
  toolUnknown: 'the tool in the spindle is not known',
  zeroUnset: 'set Z zero first',
  surfaceUnknown: 'the surface of the Z zero is not known: set Z zero again',
  workOffset: 'a G92, a tool length offset or another coordinate system is active: clear it first',
  laser: 'the laser is in use',
}

export function confirmZ(s: ZConfirmState, ask: ZConfirmAsk, where: string): AppResult<ZRecord> {
  const { host, tool, job } = s
  const refuse = (rule: string, message: string) =>
    fail('run.state', message, {
      where,
      data: { state: host.state },
      issues: [{ path: [], rule, message }],
    })
  const why = s.busy ? 'busy' : zRefusal(host, tool, job)
  if (why !== undefined || tool === undefined)
    return refuse(why ?? 'toolUnknown', SAYS[why ?? 'toolUnknown'])
  // a waiting file may move the zero itself, and another plan's run is not what was looked at
  if (job !== undefined && (job.about === undefined || !isOf(ask, sameRun(job.about))))
    return refuse('otherRun', 'the run that waits is not of this plan and setup')
  if (tool.key !== ask.toolKey || !ask.workZero.every((v, i) => v === host.workZero[i]))
    return refuse('changed', 'the tool or the zero changed meanwhile: look again')
  return Ok({ of: ask, tool, facts: zFacts(host, tool) })
}

/** A run under way: its new piece is the one on the machine by now. */
function sameRun(about: JobAbout | FileJobAbout): JobAbout | FileJobAbout {
  if (!('plan' in about)) return about
  const { newPiece: _begun, ...rest } = about
  return rest
}

/**
 * Tells the machine port of every change of the project's plans (each action of its dispatcher),
 * and of the project's end: a confirmation of a plan that changed does not stand. Returns the end.
 */
export function followPlans(
  d: {
    readonly doc: { readonly plans: Readonly<Record<string, PlanDTO>> }
    readonly log: { subscribe(f: object, l: () => void): () => void }
  },
  machine: Pick<MachineService, 'status' | 'planNow'>,
): () => void {
  let seen: { plan: PlanDTO; setupId: string } | undefined
  /** The plans before this action: one confirmed since then may be removed by it. */
  let before = d.doc.plans
  const look = () => {
    const was = before
    before = d.doc.plans
    const now = machine.planNow === undefined ? undefined : machine.status().zConfirmed
    const plan = now === undefined ? undefined : d.doc.plans[now.planId]
    if (now === undefined || plan === undefined) {
      // removed here (or an undo took it away), where it was a moment ago
      if (now !== undefined && was[now.planId] !== undefined)
        machine.planNow?.(now.planId, undefined)
      seen = undefined
      return
    }
    if (seen?.plan === plan && seen.setupId === now.setupId) return
    seen = { plan, setupId: now.setupId }
    machine.planNow?.(plan.id, runPlanHash(plan, now.setupId))
  }
  const stop = d.log.subscribe({}, look)
  return () => {
    stop()
    const now = machine.status().zConfirmed
    if (now !== undefined && d.doc.plans[now.planId] !== undefined)
      machine.planNow?.(now.planId, undefined)
  }
}

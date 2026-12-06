/**
 * Work area calibration (hardening DF221): the seek between the stop switches at both ends of each
 * chosen axis over a `SeekPort` (the machine host wires the sender to it). Hard and soft limits off
 * (`$20=0`, `$21=0`, written even when `$$` already reads 0: DF239) for its duration and always
 * back afterwards; per axis the home switch first
 * (proves the controller reports `Pn:`), the far switch fast then slow, the home switch again (lost
 * steps). Headless; the pending-restore record main keeps while the settings are off is here too.
 * Doc: docs/modes/run.md#work-area-calibration-df221
 */
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { AppError } from '../../shared/errors/app-error'
import type { Vec3 } from '../toolpath/model'
import { BACK_OFF_FEED } from './back-off'
import { machineTopZ } from './goto'
import { homedPosition, homesNegative, travelRange, type Envelope } from './grbl/envelope'
import { alarmText, limitSwitches } from './grbl/status'
import {
  SEEK_APPROACH_EXTRA_MM,
  SEEK_BOUND_EXTRA_MM,
  SEEK_BOUND_FACTOR,
  SEEK_HOME_EXTRA_MM,
  SEEK_POLL_MS,
  seekAxisResult,
  seekBackOffMm,
  seekFeeds,
  seekOrder,
  WORK_AREA_AXES,
  type SeekAxisResult,
  type WorkAreaAxis,
} from './work-area'

/** The status the seek reads (MPos in mm). */
export interface SeekPortStatus {
  readonly state: string
  readonly mpos: Vec3
  /** `Pn:` of the report. */
  readonly pins?: string | undefined
}

/** What the seek needs from a connection. */
export interface SeekPort {
  /** A status report requested now. */
  status(): Promise<AppResult<SeekPortStatus>>
  /** One line to its `ok` (`$J=`, `$20=0`). */
  command(line: string): Promise<AppResult<readonly string[]>>
  /** After a critical alarm (1, 2): the reset GRBL needs before it answers again, and its restart. */
  resetCritical(): Promise<AppResult<void>>
  /** Jog cancel (`0x85`). */
  jogCancel(): AppResult<void>
  /** Calls `listener` on every `ALARM:n` until the returned function is called. */
  onAlarm(listener: (code: number) => void): () => void
  /** Waits `ms` of machine time. */
  pause(ms: number): Promise<void>
  /** Machine time, ms. */
  now(): number
}

/** The settings the calibration turns off and back on. */
export const SEEK_SETTINGS = ['20', '21'] as const
export type SeekSetting = (typeof SEEK_SETTINGS)[number]

export const SEEK_STEPS = ['settings', 'raise', 'home', 'far', 'back', 'restore'] as const
export type SeekStep = (typeof SEEK_STEPS)[number]

export interface SeekProgress {
  readonly step: SeekStep
  readonly axis?: WorkAreaAxis
}

export interface SeekSpec {
  /** The axes to calibrate (any order; the seek takes Z, X, Y). */
  readonly axes: readonly WorkAreaAxis[]
  readonly envelope: Pick<Envelope, 'travel' | 'homingMask' | 'pullOff' | 'forcedOrigin'>
  /** The controller's `$$` by number (`$20`, `$21`, `$110–$112`, `$25`). */
  readonly settings: Readonly<Record<string, number>>
  /** Checked at every poll: true ends the seek with `op.aborted` after a jog cancel. */
  readonly cancelled?: () => boolean
  readonly progress?: (p: SeekProgress) => void
}

export interface SeekOutcome {
  readonly axes: readonly SeekAxisResult[]
  /** Some axis lost steps (or its home switch was not found again): home before a run. */
  readonly positionUnverified: boolean
}

/** A jog ended by the pin (`hit`, MPos on the axis of the first report showing it) or by itself. */
interface Moved {
  readonly hit?: number
  readonly at: number
}

const fmt = (v: number) => {
  const s = v.toFixed(3).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}

const WHERE = 'runWorkAreaSeek'
/** DF239: a restore write refused (error:8 while the controller restarts) is tried this often more. */
const RESTORE_RETRIES = 3
const RESTORE_RETRY_MS = 500

/**
 * Runs the calibration. Ok: per axis the touches; Err: why it stopped, with a frame
 * `{ restored, positionUnverified }` (restored: the settings are as before, or nothing was
 * written; false: the pending restore is still needed). The settings are put back in every case
 * the controller still answers.
 */
export async function runWorkAreaSeek(
  port: SeekPort,
  spec: SeekSpec,
): Promise<AppResult<SeekOutcome & { readonly restored: true }>> {
  let alarm: number | undefined
  const offAlarm = port.onAlarm((code) => (alarm ??= code))
  const original: Record<SeekSetting, number> = {
    '20': spec.settings['20'] ?? 0,
    '21': spec.settings['21'] ?? 0,
  }
  const written: SeekSetting[] = []
  let unverified = false
  const results: SeekAxisResult[] = []
  const progress = (step: SeekStep, axis?: WorkAreaAxis) =>
    spec.progress?.(axis === undefined ? { step } : { step, axis })

  // ── motion helpers ──────────────────────────────────────────────────────────────────────

  const stateFail = (message: string, rule: string, data: Record<string, unknown> = {}) =>
    fail('run.state', message, { where: WHERE, data, issues: [{ path: [], rule, message }] })

  /** The alarm that stopped the calibration, as its error. */
  const alarmFail = () => {
    const code = alarm ?? 0
    return fail('machine.alarm', `alarm ${code} during the calibration: ${alarmText(code)}`, {
      where: WHERE,
      data: { code },
    })
  }

  /** Polls until the machine stands (Idle or Alarm), at most `ms`. */
  async function stopped(ms = 10_000): Promise<AppResult<SeekPortStatus>> {
    const deadline = port.now() + ms
    for (;;) {
      const s = await port.status()
      if (s.isErr()) return s
      const st = s.unwrap().state
      if (st === 'Idle' || st.startsWith('Alarm')) return s
      if (port.now() >= deadline) return stateFail('the machine did not stop', 'seekTimeout')
      await port.pause(SEEK_POLL_MS)
    }
  }

  /**
   * One jog of axis `i` to machine `target` at `feed`, watching the axis's pin in a fresh report
   * every `SEEK_POLL_MS` (`watch`); the first report with it cancels the jog.
   */
  async function move(
    i: number,
    target: number,
    feed: number,
    watch = true,
  ): Promise<AppResult<Moved>> {
    const letter = 'XYZ'[i]!
    const before = await port.status()
    if (before.isErr()) return Err(before.unwrapErr())
    const from = before.unwrap().mpos[i]!
    const jog = await port.command(`$J=G21 G53 ${letter}${fmt(target)} F${fmt(feed)}`)
    // a jog refused in Alarm (error:8): the alarm is the reason
    if (jog.isErr()) return alarm === undefined ? Err(jog.unwrapErr()) : alarmFail()
    const deadline = port.now() + (Math.abs(target - from) / feed) * 60_000 * 2 + 10_000
    let moving = false
    let polls = 0
    for (;;) {
      if (spec.cancelled?.() === true) {
        port.jogCancel()
        await stopped()
        return fail('op.aborted', 'the calibration was stopped', { where: WHERE })
      }
      const r = await port.status()
      // after a critical alarm GRBL answers no `?` until a reset: the alarm is the reason
      if (r.isErr() && alarm === undefined) return Err(r.unwrapErr())
      const s = r.isOk() ? r.unwrap() : undefined
      polls++
      if (alarm !== undefined || s === undefined || s.state.startsWith('Alarm')) return alarmFail()
      if (s.state.startsWith('Door')) {
        port.jogCancel()
        await stopped()
        return stateFail('the safety door opened: the calibration stopped', 'door')
      }
      if (watch && limitSwitches(s.pins).includes(letter as 'X' | 'Y' | 'Z')) {
        const hit = s.mpos[i]!
        const c = port.jogCancel()
        if (c.isErr()) return Err(c.unwrapErr())
        const st = await stopped()
        if (st.isErr()) return alarm === undefined ? Err(st.unwrapErr()) : alarmFail()
        // DF239: the switch raised a hard limit as the jog was cancelled
        if (alarm !== undefined || st.unwrap().state.startsWith('Alarm')) return alarmFail()
        return Ok({ hit, at: st.unwrap().mpos[i]! })
      }
      if (s.state.startsWith('Jog')) moving = true
      else if (s.state === 'Idle' && (moving || polls >= 2)) return Ok({ at: s.mpos[i]! })
      if (port.now() >= deadline) {
        port.jogCancel()
        await stopped()
        return stateFail(`the ${letter} jog did not end in time`, 'seekTimeout')
      }
      await port.pause(SEEK_POLL_MS)
    }
  }

  /**
   * Off a pressed switch: jogs of `step` toward `sign` until the pin is clear, `limit` in all
   * (DF237 follow-up: `seekBackOffMm`, which covers the fast seek's stopping distance).
   */
  async function release(
    i: number,
    sign: 1 | -1,
    step: number,
    limit: number,
    feed: number,
  ): Promise<AppResult<number>> {
    const letter = 'XYZ'[i] as 'X' | 'Y' | 'Z'
    let total = 0
    while (total < limit - 1e-6) {
      const distance = Math.min(step, limit - total)
      const s = await port.status()
      if (s.isErr()) return Err(s.unwrapErr())
      const moved = await move(i, s.unwrap().mpos[i]! + sign * distance, feed, false)
      if (moved.isErr()) return Err(moved.unwrapErr())
      total += distance
      const after = await port.status()
      if (after.isErr()) return Err(after.unwrapErr())
      if (!limitSwitches(after.unwrap().pins).includes(letter)) return Ok(total)
    }
    return stateFail(
      `the ${letter} limit switch is still pressed after backing off`,
      'limitPressed',
    )
  }

  // ── one axis ──────────────────────────────────────────────────────────────────────────────

  async function seekAxis(a: WorkAreaAxis): Promise<AppResult<SeekAxisResult>> {
    const i = WORK_AREA_AXES.indexOf(a)
    const letter = a.toUpperCase()
    const env = spec.envelope
    // toward the homing switch
    const dir: 1 | -1 = homesNegative(env.homingMask, i) ? -1 : 1
    const { fast, slow } = seekFeeds(spec.settings, i)
    const backFeed = Math.min(BACK_OFF_FEED, fast)
    const pull = Math.max(env.pullOff, 1)
    // every switch is met at the fast feed at most: back off its stopping distance too
    const backOff = seekBackOffMm(spec.settings, i, fast, pull)
    const travel = env.travel[i]!
    const homed = homedPosition({ ...env, forcedOrigin: env.forcedOrigin === true })[i]!

    // 1. the home switch: does the controller report it?
    progress('home', a)
    const toHomed = await move(i, homed, fast)
    if (toHomed.isErr()) return Err(toHomed.unwrapErr())
    let home = toHomed.unwrap().hit
    if (home === undefined) {
      const near = await move(i, toHomed.unwrap().at + dir * (pull + SEEK_HOME_EXTRA_MM), slow)
      if (near.isErr()) return Err(near.unwrapErr())
      home = near.unwrap().hit
    }
    if (home === undefined)
      return stateFail(
        `The controller did not report the ${letter} limit switch (Pn:) at its home switch: DFYOM cannot see the switches. Mark the ends by hand.`,
        'noLimitPins',
        { axis: a },
      )
    const off1 = await release(i, -dir as 1 | -1, pull, backOff, backFeed)
    if (off1.isErr()) return Err(off1.unwrapErr())

    // 2. the far switch: fast, back off, slow
    progress('far', a)
    const reach = SEEK_BOUND_FACTOR * travel + SEEK_BOUND_EXTRA_MM
    const bound = home - dir * reach
    const seek = await move(i, bound, fast)
    if (seek.isErr()) return Err(seek.unwrapErr())
    if (seek.unwrap().hit === undefined) {
      unverified = true
      return stateFail(
        `No ${letter} switch within ${fmt(reach)} mm of the home switch: the axis may have stalled against its end. Home again.`,
        'noFarSwitch',
        { axis: a },
      )
    }
    const backed = await release(i, dir, pull, backOff, backFeed)
    if (backed.isErr()) return Err(backed.unwrapErr())
    const here = await port.status()
    if (here.isErr()) return Err(here.unwrapErr())
    const slowFar = await move(
      i,
      here.unwrap().mpos[i]! - dir * (backed.unwrap() + SEEK_APPROACH_EXTRA_MM),
      slow,
    )
    if (slowFar.isErr()) return Err(slowFar.unwrapErr())
    const far = slowFar.unwrap().hit
    if (far === undefined) {
      unverified = true
      return stateFail(
        `The ${letter} far switch was not found again on the slow approach: the axis may have lost steps. Home again.`,
        'farSwitchLost',
        { axis: a },
      )
    }
    const off2 = await release(i, dir, pull, backOff, backFeed)
    if (off2.isErr()) return Err(off2.unwrapErr())

    // 3. back to the home switch: fast to short of it, slow onto it
    progress('back', a)
    const short = home - dir * (pull + SEEK_APPROACH_EXTRA_MM)
    const back = await move(i, short, fast)
    if (back.isErr()) return Err(back.unwrapErr())
    let homeAgain = back.unwrap().hit
    const searched = pull + SEEK_APPROACH_EXTRA_MM + SEEK_HOME_EXTRA_MM
    if (homeAgain === undefined) {
      const onto = await move(i, back.unwrap().at + dir * searched, slow)
      if (onto.isErr()) return Err(onto.unwrapErr())
      homeAgain = onto.unwrap().hit
    }
    if (homeAgain !== undefined) {
      const off3 = await release(i, -dir as 1 | -1, pull, backOff, backFeed)
      if (off3.isErr()) return Err(off3.unwrapErr())
    }
    const result = seekAxisResult(a, home, far, homeAgain, searched)
    if (result.lostSteps) unverified = true
    else {
      // the switch may lie beyond the travel's end: end where homing leaves the axis, inside it
      const rest = await move(i, homed, backFeed, false)
      if (rest.isErr()) return Err(rest.unwrapErr())
    }
    return Ok(result)
  }

  // ── the whole calibration ──────────────────────────────────────────────────────────────────

  async function body(): Promise<AppResult<void>> {
    progress('settings')
    // DF239: written even when `$$` reads 0: a write re-initialises the limit pins (GRBL's
    // `limits_init()`), and a board was seen with its hard limits armed at start and `$21=0`
    for (const k of SEEK_SETTINGS) {
      const w = await port.command(`$${k}=0`)
      if (w.isErr()) return Err(w.unwrapErr())
      written.push(k)
    }
    const order = seekOrder(spec.axes)
    if (!order.includes('z')) {
      // the tool up first, never onto the Z switch
      progress('raise')
      const top = machineTopZ(spec.envelope)
      const s = await port.status()
      if (s.isErr()) return Err(s.unwrapErr())
      if (s.unwrap().mpos[2] < top - 0.01) {
        const up = await move(2, top, seekFeeds(spec.settings, 2).fast)
        if (up.isErr()) return Err(up.unwrapErr())
        if (up.unwrap().hit !== undefined)
          return stateFail('the Z switch closed below the machine top: home again', 'zSwitch')
      }
    }
    for (const a of order) {
      const r = await seekAxis(a)
      if (r.isErr()) return Err(r.unwrapErr())
      results.push(r.unwrap())
    }
    return Ok(undefined)
  }

  /** The original `$20`/`$21` back (the machine stands first: GRBL takes `$` writes Idle or in Alarm). */
  async function restore(): Promise<boolean> {
    if (written.length === 0) return true
    progress('restore')
    // a critical alarm (1, 2): GRBL answers nothing until a reset
    if (alarm === 1 || alarm === 2) {
      const reset = await port.resetCritical()
      if (reset.isErr()) return false
    }
    const s = await port.status()
    if (s.isErr()) return false
    if (s.unwrap().state.startsWith('Jog')) {
      port.jogCancel()
      if ((await stopped()).isErr()) return false
    }
    let ok = true
    // soft limits first, hard limits last (the order they were turned off); a write refused while
    // the controller is still restarting (error:8, DF239) is tried again once it stands
    for (const k of written) {
      let w = await port.command(`$${k}=${fmt(original[k])}`)
      for (let attempt = 0; w.isErr() && attempt < RESTORE_RETRIES; attempt++) {
        await port.pause(RESTORE_RETRY_MS)
        if ((await stopped()).isErr()) break
        w = await port.command(`$${k}=${fmt(original[k])}`)
      }
      if (w.isErr()) ok = false
    }
    return ok
  }

  let r: AppResult<void>
  try {
    const s = await port.status()
    if (s.isErr()) r = Err(s.unwrapErr())
    else if (s.unwrap().state !== 'Idle')
      r = stateFail(`the machine is ${s.unwrap().state}, not Idle`, 'notIdle')
    else if (limitSwitches(s.unwrap().pins).length > 0)
      r = stateFail(
        `the ${limitSwitches(s.unwrap().pins).join(', ')} limit switch is pressed: jog off it first`,
        'limitPressed',
      )
    else r = await body()
  } finally {
    offAlarm()
  }
  const restored = await restore()
  const frame = { restored, positionUnverified: unverified }
  if (r.isErr()) return Err(r.unwrapErr().withContext(WHERE, frame))
  if (!restored)
    return fail('machine.connection', 'the calibration ended but $20/$21 could not be restored', {
      where: WHERE,
      data: frame,
    })
  return Ok({ axes: results, positionUnverified: unverified, restored: true })
}

/** The `restored` / `positionUnverified` flags of a calibration error (its `runWorkAreaSeek` frame). */
export function seekErrorFlags(e: Pick<AppError, 'frames'>): {
  restored: boolean
  positionUnverified: boolean
} {
  const f = e.frames.find((x) => x.where === WHERE && x.data?.['restored'] !== undefined)
  return {
    restored: f?.data?.['restored'] === true,
    positionUnverified: f?.data?.['positionUnverified'] === true,
  }
}

/** The virtual machine's stop switches lie this far outside the travel (mm, beyond any homing scatter). */
export const VIRTUAL_SWITCH_BEYOND_MM = 3

/**
 * The virtual machine's stop switches (`limitSwitches: 'travelEnds'`): both ends of X and Y and
 * the Z switch at its homing end, `VIRTUAL_SWITCH_BEYOND_MM` outside the travel, so moves inside
 * the travel never reach them and Work area calibration finds them (Z has no far switch).
 */
export function virtualLimitSwitches(
  frame: Pick<Envelope, 'travel' | 'homingMask' | 'forcedOrigin'>,
): Partial<Record<WorkAreaAxis, { min?: number; max?: number }>> {
  const out: Partial<Record<WorkAreaAxis, { min?: number; max?: number }>> = {}
  WORK_AREA_AXES.forEach((a, i) => {
    const [lo, hi] = travelRange(frame, i)
    const neg = homesNegative(frame.homingMask, i)
    const min = lo - VIRTUAL_SWITCH_BEYOND_MM
    const max = hi + VIRTUAL_SWITCH_BEYOND_MM
    if (a === 'z') out[a] = neg ? { min } : { max }
    else out[a] = { min, max }
  })
  return out
}

// ── The pending restore (main keeps it while the settings are off) ─────────────────────────

/** `<appData>/settings-restore.json`: what to write back if the calibration could not. */
export const PendingRestoreSchema = z.object({
  format: z.literal(1),
  /** The connection's machine key (the library machine or the plan's copy). */
  machineKey: z.string().max(200),
  /**
   * Hardening DF237: the connection's library machine, when it had one. The key is a hash of the
   * machine's values, which any library edit changes (the calibration's own result save, the
   * work area margin): the library id still names the machine at the next connect.
   */
  libraryMachineId: z.string().max(200).exactOptional(),
  /** The original values. */
  settings: z.object({ '20': z.number().finite(), '21': z.number().finite() }),
  /** ISO time the calibration started. */
  at: z.string().max(40),
})
export type PendingRestore = z.output<typeof PendingRestoreSchema>

/** Main's store of the pending restore (src/main/persistence/settings-restore.ts). */
export interface SettingsRestorePort {
  load(): Promise<PendingRestore | undefined>
  /** Durable before it resolves Ok; the calibration is refused when it fails. */
  save(record: PendingRestore): Promise<AppResult<void>>
  clear(): Promise<void>
}

/**
 * Hardening DF237: whether `pending` was recorded for the machine of a connection with `machineKey`
 * and `libraryMachineId` (the library id when both have one, else the key).
 */
export function pendingRestoreFor(
  pending: PendingRestore,
  machineKey: string,
  libraryMachineId: string | undefined,
): boolean {
  if (pending.libraryMachineId !== undefined && libraryMachineId !== undefined)
    return pending.libraryMachineId === libraryMachineId
  return pending.machineKey === machineKey
}

/** The settings of `pending` the controller (its `$$`) does not have; empty: nothing to write. */
export function restoreNeeded(
  pending: PendingRestore,
  current: Readonly<Record<string, number>>,
): Partial<Record<SeekSetting, number>> {
  const out: Partial<Record<SeekSetting, number>> = {}
  for (const k of SEEK_SETTINGS)
    if (current[k] !== pending.settings[k]) out[k] = pending.settings[k]
  return out
}

/** `$20=1`-style lines of a settings record, `$20` first. */
export function settingLines(settings: Partial<Record<SeekSetting, number>>): string[] {
  return SEEK_SETTINGS.filter((k) => settings[k] !== undefined).map(
    (k) => `$${k}=${fmt(settings[k]!)}`,
  )
}

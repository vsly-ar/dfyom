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
import { isJogUnconfirmed } from './jog-unconfirmed'
import {
  SEEK_APPROACH_EXTRA_MM,
  SEEK_BOUND_EXTRA_MM,
  SEEK_BOUND_FACTOR,
  SEEK_HOME_EXTRA_MM,
  SEEK_LEASH_STEP,
  SEEK_POLL_MS,
  seekAxisResult,
  seekBackOffMm,
  seekFarFeed,
  seekFeeds,
  seekLeashMm,
  seekOrder,
  seekRapidFeed,
  seekRapidMargin,
  seekTravels,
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
  /**
   * One line to its `ok` (`$J=`, `$20=0`). A `$J=` whose `ok` was lost while the connection still
   * works fails with `isJogUnconfirmed`, the machine standing (DF1660).
   */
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
  /**
   * Hardening DF267: the library machine's travel (mm, X Y Z) when the connection has one: the
   * rapids aim at the smaller of it and `$13n`, the search bound at the larger.
   */
  readonly libraryTravel?: Vec3 | undefined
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

/** DF267: a jog of one or two axes; `hitAxis` the axis whose watched pin ended it. */
interface MovedAxes {
  readonly hitAxis?: number
  readonly hit?: number
  readonly at: Vec3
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

  /** The axis of `watch` whose switch a report shows closed. */
  const closed = (s: SeekPortStatus, watch: readonly number[]) => {
    const pins = limitSwitches(s.pins)
    return watch.find((i) => pins.includes('XYZ'[i] as 'X' | 'Y' | 'Z'))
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
   * A move of the axes of `targets` (`[axis, machine target]`, one or two) at `feed`, watching
   * the pins of `watch` in a fresh report every `SEEK_POLL_MS`; the first report with one cancels
   * it (DF267: the next axis rides along on a rapid, both pins watched).
   * DF1658: a watched move is sent as jogs that GRBL joins, each to at most the leash
   * (`seekLeashMm`) past the last position reported with the switches open. A switch is never
   * nearer than such a position, so without a report the axis stops by itself within the leash of
   * it. A late report is an older position: it only makes the leash shorter.
   */
  async function moveAxes(
    targets: readonly (readonly [number, number])[],
    feed: number,
    watch: readonly number[],
  ): Promise<AppResult<MovedAxes>> {
    const before = await port.status()
    if (before.isErr()) return Err(before.unwrapErr())
    const from = before.unwrap().mpos
    const pressed = closed(before.unwrap(), watch)
    if (pressed !== undefined) return Ok({ hitAxis: pressed, hit: from[pressed]!, at: from })
    const length = Math.hypot(...targets.map(([i, t]) => t - from[i]!))
    const deadline = port.now() + (length / feed) * 60_000 * 2 + 10_000
    /** At most this far past a position with the switches open, along the move. */
    // (DF1681: each axis by its own share of the feed, on a move of two)
    const leash = Math.min(
      ...targets.flatMap(([i, t]) => {
        const share = Math.abs(t - from[i]!) / length
        if (!watch.includes(i) || !(share > 0)) return []
        return [seekLeashMm(spec.settings, i, feed * share) / share]
      }),
    )
    /** How far along the move the jogs sent so far go. */
    let sent = 0
    let moving = false
    let polls = 0

    /** Extends the move to the leash past `at` (switches open there), when that is worth a jog. */
    const extend = async (at: Vec3): Promise<AppResult<void>> => {
      // how far along the move `at` is: the axis least far on counts
      const done = Math.min(
        ...targets.map(([i, t]) =>
          t === from[i] ? length : ((at[i]! - from[i]!) / (t - from[i]!)) * length,
        ),
      )
      const next = Math.min(length, done + leash)
      if (next <= sent || (next < length && next - sent < leash * SEEK_LEASH_STEP))
        return Ok(undefined)
      const words = targets
        .map(
          ([i, t]) =>
            `${'XYZ'[i]!}${fmt(next === length ? t : from[i]! + ((t - from[i]!) * next) / length)}`,
        )
        .join(' ')
      const jog = await port.command(`$J=G21 G53 ${words} F${fmt(feed)}`)
      // a jog refused in Alarm (error:8): the alarm is the reason
      if (jog.isErr() && alarm !== undefined) return alarmFail()
      // its `ok` was lost and the machine stands (DF1660): the next report decides, then sent again
      const unconfirmed = jog.isErr() && isJogUnconfirmed(jog.unwrapErr())
      if (jog.isErr() && !unconfirmed) return Err(jog.unwrapErr())
      sent = unconfirmed ? 0 : next
      moving = false
      polls = 0
      return Ok(undefined)
    }

    const first = await extend(from)
    if (first.isErr()) return Err(first.unwrapErr())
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
      const hitAxis = closed(s, watch)
      if (hitAxis !== undefined) {
        const hit = s.mpos[hitAxis]!
        const c = port.jogCancel()
        if (c.isErr()) return Err(c.unwrapErr())
        const st = await stopped()
        if (st.isErr()) return alarm === undefined ? Err(st.unwrapErr()) : alarmFail()
        // DF239: the switch raised a hard limit as the jog was cancelled
        if (alarm !== undefined || st.unwrap().state.startsWith('Alarm')) return alarmFail()
        return Ok({ hitAxis, hit, at: st.unwrap().mpos })
      }
      if (s.state.startsWith('Jog')) moving = true
      else if (s.state === 'Idle' && sent >= length && (moving || polls >= 2))
        return Ok({ at: s.mpos })
      if (port.now() >= deadline) {
        port.jogCancel()
        await stopped()
        const letters = targets.map(([i]) => 'XYZ'[i]!).join('')
        return stateFail(`the ${letters} jog did not end in time`, 'seekTimeout')
      }
      const more = await extend(s.mpos)
      if (more.isErr()) return Err(more.unwrapErr())
      await port.pause(SEEK_POLL_MS)
    }
  }

  /** One jog of axis `i` to machine `target` at `feed`, its pin watched (`watch`). */
  async function move(
    i: number,
    target: number,
    feed: number,
    watch = true,
  ): Promise<AppResult<Moved>> {
    const m = await moveAxes([[i, target]], feed, watch ? [i] : [])
    if (m.isErr()) return Err(m.unwrapErr())
    const { hit, at } = m.unwrap()
    return Ok(hit === undefined ? { at: at[i]! } : { hit, at: at[i]! })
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

  /** What one axis's seek reads from the settings and the envelope (DF267: rapid and margin). */
  function axisPlan(a: WorkAreaAxis) {
    const i = WORK_AREA_AXES.indexOf(a)
    const env = spec.envelope
    // toward the homing switch
    const dir: 1 | -1 = homesNegative(env.homingMask, i) ? -1 : 1
    const { fast, slow } = seekFeeds(spec.settings, i)
    const travels = seekTravels(env.travel[i]!, spec.libraryTravel?.[i])
    const margin = seekRapidMargin(travels.expected)
    return {
      i,
      letter: a.toUpperCase(),
      dir,
      fast,
      slow,
      /** Out toward the far switch (DF1681), and home again. */
      out: seekFarFeed(spec.settings, i),
      rapid: seekRapidFeed(spec.settings, i, margin),
      margin,
      expected: travels.expected,
      reach: SEEK_BOUND_FACTOR * travels.search + SEEK_BOUND_EXTRA_MM,
      backFeed: Math.min(BACK_OFF_FEED, fast),
      pull: Math.max(env.pullOff, 1),
      homed: homedPosition({ ...env, forcedOrigin: env.forcedOrigin === true })[i]!,
    }
  }

  /** The home touch of each axis (step 1), MPos. */
  const homeTouch: Partial<Record<WorkAreaAxis, number>> = {}
  /** DF267: axes whose first seek toward the far switch is done (they rode along, or met it). */
  const outDone = new Set<WorkAreaAxis>()

  /** DF267: where the first seek of axis `a` ends: the expected switch less the margin. */
  const farSeekTarget = (a: WorkAreaAxis, home: number) => {
    const p = axisPlan(a)
    return home - p.dir * (p.expected - p.margin)
  }

  /** More than 0.5 mm to go from `from` to `target` in direction `toward`. */
  const ahead = (from: number, target: number, toward: number) => (target - from) * toward > 0.5

  /** The axis's machine position now. */
  async function pos(i: number): Promise<AppResult<number>> {
    const s = await port.status()
    return s.map((x) => x.mpos[i]!)
  }

  /** Off a switch met at `feed` on axis plan `p`, moving `sign` (its stopping distance covered). */
  const releaseFrom = (p: ReturnType<typeof axisPlan>, sign: 1 | -1, feed: number) =>
    release(p.i, sign, p.pull, seekBackOffMm(spec.settings, p.i, feed, p.pull), p.backFeed)

  /** 1. The home switch: does the controller report it? (the home touch, then off it) */
  async function touchHome(a: WorkAreaAxis): Promise<AppResult<void>> {
    const p = axisPlan(a)
    progress('home', a)
    const toHomed = await move(p.i, p.homed, p.fast)
    if (toHomed.isErr()) return Err(toHomed.unwrapErr())
    let home = toHomed.unwrap().hit
    if (home === undefined) {
      const near = await move(
        p.i,
        toHomed.unwrap().at + p.dir * (p.pull + SEEK_HOME_EXTRA_MM),
        p.slow,
      )
      if (near.isErr()) return Err(near.unwrapErr())
      home = near.unwrap().hit
    }
    if (home === undefined)
      return stateFail(
        `The controller did not report the ${p.letter} limit switch (Pn:) at its home switch: DFYOM cannot see the switches.`,
        'noLimitPins',
        { axis: a },
      )
    const off = await releaseFrom(p, -p.dir as 1 | -1, p.fast)
    if (off.isErr()) return Err(off.unwrapErr())
    homeTouch[a] = home
    return Ok(undefined)
  }

  /**
   * 2. The far switch (DF267, DF1681: the first seek to the margin short of where it is expected, on to it,
   * back off, slow) and 3. back to the home switch (rapid, fast, slow). `next`, an X/Y axis after
   * an X/Y one, seeks toward its own far switch in the same jog as this axis's rapid home.
   */
  async function measure(
    a: WorkAreaAxis,
    next: WorkAreaAxis | undefined,
  ): Promise<AppResult<SeekAxisResult>> {
    const p = axisPlan(a)
    const { i, dir } = p
    const home = homeTouch[a]!

    // 2. the far switch
    progress('far', a)
    let metAt: number | undefined
    let metFeed = p.fast
    if (!outDone.has(a)) {
      const here = await pos(i)
      if (here.isErr()) return Err(here.unwrapErr())
      const target = farSeekTarget(a, home)
      if (ahead(here.unwrap(), target, -dir)) {
        const r = await move(i, target, p.out)
        if (r.isErr()) return Err(r.unwrapErr())
        // the switch nearer than expected: met on the first seek
        if (r.unwrap().hit !== undefined) {
          metAt = r.unwrap().hit
          metFeed = p.out
        }
      }
    }
    if (metAt === undefined) {
      const seek = await move(i, home - dir * p.reach, p.fast)
      if (seek.isErr()) return Err(seek.unwrapErr())
      metAt = seek.unwrap().hit
      if (metAt === undefined) {
        unverified = true
        return stateFail(
          `No ${p.letter} switch within ${fmt(p.reach)} mm of the home switch: the axis may have stalled against its end. Home again.`,
          'noFarSwitch',
          { axis: a },
        )
      }
    }
    const backed = await releaseFrom(p, dir, metFeed)
    if (backed.isErr()) return Err(backed.unwrapErr())
    const here = await pos(i)
    if (here.isErr()) return Err(here.unwrapErr())
    const slowFar = await move(
      i,
      here.unwrap() - dir * (backed.unwrap() + SEEK_APPROACH_EXTRA_MM),
      p.slow,
    )
    if (slowFar.isErr()) return Err(slowFar.unwrapErr())
    const far = slowFar.unwrap().hit
    if (far === undefined) {
      unverified = true
      return stateFail(
        `The ${p.letter} far switch was not found again on the slow approach: the axis may have lost steps. Home again.`,
        'farSwitchLost',
        { axis: a },
      )
    }
    const off2 = await releaseFrom(p, dir, p.slow)
    if (off2.isErr()) return Err(off2.unwrapErr())

    // 3. back to the home switch: a rapid to the margin short of it (the next axis along), fast
    // to short of it, slow onto it
    progress('back', a)
    let homeAgain: number | undefined
    let homeFeed = p.fast
    const rapidHome = home - dir * p.margin
    const start = await pos(i)
    if (start.isErr()) return Err(start.unwrapErr())
    if (ahead(start.unwrap(), rapidHome, dir)) {
      const rode = await rideAlong(p, rapidHome, next)
      if (rode.isErr()) return Err(rode.unwrapErr())
      homeAgain = rode.unwrap().hit
      homeFeed = rode.unwrap().feed
    }
    if (homeAgain === undefined) {
      const fastBack = await move(i, home - dir * (p.pull + SEEK_APPROACH_EXTRA_MM), p.fast)
      if (fastBack.isErr()) return Err(fastBack.unwrapErr())
      homeAgain = fastBack.unwrap().hit
      homeFeed = p.fast
    }
    const searched = p.pull + SEEK_APPROACH_EXTRA_MM + SEEK_HOME_EXTRA_MM
    if (homeAgain === undefined) {
      const at = await pos(i)
      if (at.isErr()) return Err(at.unwrapErr())
      const onto = await move(i, at.unwrap() + dir * searched, p.slow)
      if (onto.isErr()) return Err(onto.unwrapErr())
      homeAgain = onto.unwrap().hit
      homeFeed = p.slow
    }
    if (homeAgain !== undefined) {
      const off3 = await releaseFrom(p, -dir as 1 | -1, homeFeed)
      if (off3.isErr()) return Err(off3.unwrapErr())
    }
    const result = seekAxisResult(a, home, far, homeAgain, searched)
    if (result.lostSteps) unverified = true
    else {
      // the switch may lie beyond the travel's end: end where homing leaves the axis, inside it
      const rest = await move(i, p.homed, p.backFeed, false)
      if (rest.isErr()) return Err(rest.unwrapErr())
    }
    return Ok(result)
  }

  /**
   * DF267: the rapid of axis plan `p` home to `target`, with `next` seeking toward its far switch
   * in the same jog when it may (its home touched, its first seek not done, more than 0.5 mm to go).
   * Answers the home switch's reading when it closed on the way (lost steps) and the feed.
   */
  async function rideAlong(
    p: ReturnType<typeof axisPlan>,
    target: number,
    next: WorkAreaAxis | undefined,
  ): Promise<AppResult<{ hit?: number | undefined; feed: number }>> {
    const n = next === undefined ? undefined : axisPlan(next)
    const nHome = next === undefined ? undefined : homeTouch[next]
    if (next !== undefined && n !== undefined && nHome !== undefined && !outDone.has(next)) {
      const from = await pos(n.i)
      if (from.isErr()) return Err(from.unwrapErr())
      const nTarget = farSeekTarget(next, nHome)
      const here = await pos(p.i)
      if (here.isErr()) return Err(here.unwrapErr())
      if (ahead(from.unwrap(), nTarget, -n.dir)) {
        // DF1681: both at once, each no faster than its own feed (home rapid, out at `out`)
        const [dp, dn] = [Math.abs(target - here.unwrap()), Math.abs(nTarget - from.unwrap())]
        const feed = Math.hypot(dp, dn) * Math.min(p.rapid / Math.max(dp, 1e-6), n.out / dn)
        const both = await moveAxes(
          [
            [p.i, target],
            [n.i, nTarget],
          ],
          feed,
          [p.i, n.i],
        )
        if (both.isErr()) return Err(both.unwrapErr())
        const b = both.unwrap()
        if (b.hitAxis === p.i) return Ok({ hit: b.hit, feed: p.rapid })
        outDone.add(next)
        if (b.hitAxis === undefined) return Ok({ feed: p.rapid })
        // the next axis met its far switch early (its estimate too large): off it (its far seek
        // goes on from there), and this axis finishes its rapid alone
        const off = await releaseFrom(n, n.dir, n.out)
        if (off.isErr()) return Err(off.unwrapErr())
      }
    }
    const r = await move(p.i, target, p.rapid)
    if (r.isErr()) return Err(r.unwrapErr())
    return Ok({ hit: r.unwrap().hit, feed: p.rapid })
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
    // DF267: every home switch before the first long move (a controller blind to a pin is found
    // with every axis still at home)
    for (const a of order) {
      const r = await touchHome(a)
      if (r.isErr()) return Err(r.unwrapErr())
    }
    for (const [k, a] of order.entries()) {
      const following = order[k + 1]
      // only X and Y ride along together: never while Z is down or moving
      const next = a !== 'z' && following !== undefined && following !== 'z' ? following : undefined
      const r = await measure(a, next)
      if (r.isErr()) return Err(r.unwrapErr())
      results.push(r.unwrap())
      // Z lost steps: it may not be back at the top, so X and Y do not move
      if (a === 'z' && r.unwrap().lostSteps) break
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

/** Whether the error is of a calibration that ran, so it may have written the settings. */
export const seekRan = (e: Pick<AppError, 'frames'>): boolean =>
  e.frames.some((x) => x.where === WHERE && x.data?.['restored'] !== undefined)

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

/** One calibration's original values: what to write back if it could not. */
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
  /** DF1680: which controller the values were read from (`sameController`); absent: before it. */
  serialNumber: z.string().max(200).exactOptional(),
  frame: z.record(z.string().max(5), z.number().finite()).exactOptional(),
  /** The original values. */
  settings: z.object({ '20': z.number().finite(), '21': z.number().finite() }),
  /** ISO time the calibration started. */
  at: z.string().max(40),
})
export type PendingRestore = z.output<typeof PendingRestoreSchema>

/** Which controller an entry is about (`sameRecordedController`). */
export type RecordedController = Pick<
  PendingRestore,
  'machineKey' | 'libraryMachineId' | 'serialNumber' | 'frame'
>

/**
 * DF1682: a controller connected with limits off that were on before: what the notice offers until
 * it is answered, and what the user keeps off. A limit seen on again leaves both.
 * Doc: docs/modes/run.md#limits-found-off-df1682
 */
export const LimitsNoteSchema = z.object({
  machineKey: z.string().max(200),
  libraryMachineId: z.string().max(200).exactOptional(),
  serialNumber: z.string().max(200).exactOptional(),
  frame: z.record(z.string().max(5), z.number().finite()).exactOptional(),
  /** The values it had while they were on. */
  on: z.object({
    '20': z.number().finite().exactOptional(),
    '21': z.number().finite().exactOptional(),
  }),
  keptOff: z.array(z.enum(SEEK_SETTINGS)).max(2),
})
export type LimitsNote = z.output<typeof LimitsNoteSchema>

/**
 * `<appData>/settings-restore.json` (DF1680; a file of before holds one `PendingRestore` alone).
 * `done`: records of the app's other copies this one has written back; their files are only read.
 */
export const SettingsRestoreFileSchema = z.object({
  format: z.literal(2),
  records: z.array(PendingRestoreSchema).max(100),
  done: z.array(z.object({ machineKey: z.string().max(200), at: z.string().max(40) })).max(100),
  /** DF1682; absent: none. */
  limits: z.array(LimitsNoteSchema).max(100).exactOptional(),
})

/** A record and, when it is another copy of the app's, that copy's name. */
export type FoundRestore = PendingRestore & { readonly copy?: string }

/** Main's store of the pending restores (src/main/persistence/settings-restore.ts). */
export interface SettingsRestorePort {
  /** The records not written back yet, this copy's first, then the other copies'. */
  load(): Promise<readonly FoundRestore[]>
  /** Replaces the machine's record; durable before it resolves Ok, else the calibration is refused. */
  save(record: PendingRestore): Promise<AppResult<void>>
  /** The record has done its job. */
  clear(record: FoundRestore): Promise<void>
  /** DF1682: the notes of this copy. */
  notes(): Promise<readonly LimitsNote[]>
  /** Replaces the controller's note; one that says nothing removes it. */
  note(note: LimitsNote): Promise<void>
}

/** The settings that tell one controller from another: steps per mm and travel. */
const FRAME_SETTINGS = ['100', '101', '102', '130', '131', '132'] as const

export function frameSettings(settings: Readonly<Record<string, number>>): Record<string, number> {
  return Object.fromEntries(
    FRAME_SETTINGS.flatMap((k) => (settings[k] === undefined ? [] : [[k, settings[k]]])),
  )
}

/** What a connection knows of its controller's identity. */
export interface ControllerIdentity {
  /** The USB serial number; many adapters have none. */
  readonly serialNumber?: string | undefined
}

/**
 * DF1680: whether nothing speaks against `record` being read from this controller: values are
 * written without asking only then. The user may have connected with the wrong machine selected.
 */
export function sameController(
  record: Pick<PendingRestore, 'serialNumber' | 'frame'>,
  now: ControllerIdentity & { readonly settings: Readonly<Record<string, number>> },
): boolean {
  if (
    record.serialNumber !== undefined &&
    now.serialNumber !== undefined &&
    record.serialNumber !== now.serialNumber
  )
    return false
  return Object.entries(record.frame ?? {}).every(([k, v]) => now.settings[k] === v)
}

/**
 * Hardening DF237: whether `pending` was recorded for the machine of a connection with `machineKey`
 * and `libraryMachineId` (the library id when both have one, else the key).
 */
export function pendingRestoreFor(
  pending: RecordedController,
  machineKey: string,
  libraryMachineId: string | undefined,
): boolean {
  if (pending.libraryMachineId !== undefined && libraryMachineId !== undefined)
    return pending.libraryMachineId === libraryMachineId
  return pending.machineKey === machineKey
}

/** Whether two records are of one controller: the newer replaces the older. */
export const sameRecordedController = (a: RecordedController, b: RecordedController): boolean =>
  pendingRestoreFor(a, b.machineKey, b.libraryMachineId) &&
  sameController(a, { serialNumber: b.serialNumber, settings: b.frame ?? {} })

/**
 * The limits of `pending` that are still off in the controller's `$$`; empty: nothing to write. Only
 * a value the calibration wrote (0) is replaced: another one is somebody's since (DF1680).
 */
export function restoreNeeded(
  pending: PendingRestore,
  current: Readonly<Record<string, number>>,
): Partial<Record<SeekSetting, number>> {
  const out: Partial<Record<SeekSetting, number>> = {}
  for (const k of SEEK_SETTINGS)
    if (current[k] === 0 && pending.settings[k] !== 0) out[k] = pending.settings[k]
  return out
}

/** `$20=1`-style lines of a settings record, `$20` first. */
export function settingLines(settings: Partial<Record<SeekSetting, number>>): string[] {
  return SEEK_SETTINGS.filter((k) => settings[k] !== undefined).map(
    (k) => `$${k}=${fmt(settings[k]!)}`,
  )
}

/**
 * The Console in the machine host (hardening DF1205): one typed line, classified here again on the
 * machine as it is now, sent only when still, its answer read. The renderer's and the command's own
 * check are for the operator; this one decides, so nothing sends a line around it.
 * Doc: docs/modes/run-console.md#in-the-host
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { ownEffects, sameEffects, type ConsoleEffect } from '../console-effect'
import { classifyConsoleLine, type ConsoleLine } from '../console-line'
import {
  consolePlan,
  consoleReplyMs,
  leftoverCoolant,
  leftoverModes,
  type ConsoleMachine,
  type ConsolePlan,
} from '../console-plan'
import type { Vec3 } from '../grbl/emulator/planner'
import type { SenderStatus } from '../grbl/sender'
import { noWorkOffset } from '../work-offset'
import type { ConsoleOutcome, SpindleLimits } from './protocol'

const WHERE = 'machineHost.console'

/** The open connection as a console line needs it. */
export interface ConsolePort {
  /** GRBL's state in a report asked for now; undefined: no report came. */
  fresh(): Promise<SenderStatus | undefined>
  /** The last report as the controller printed it. */
  report(): string
  /** ALARM:1/2 without a reset since: the controller answers nothing. */
  critical(): boolean
  /** Stop or Reset was pressed since the line came in. */
  stopped(): boolean
  /** GRBL's state in the last report. */
  state(): string
  /** `$G`, `$#` and a status read now; the app's own picture follows them. */
  machine(): Promise<AppResult<ConsoleMachine>>
  readonly settings: Readonly<Record<string, number>>
  command(line: string, timeoutMs?: number): Promise<AppResult<readonly string[]>>
  /** The spindle the app may turn on; undefined: switched by hand. */
  readonly spindle: SpindleLimits | undefined
  /** `M3`/`M4` as Run's Spindle on sends it, its spin-up included. */
  spindleOn(on: NonNullable<ConsolePlan['spindleOn']>): Promise<AppResult<unknown>>
  /** Every point of a move within the travel and the work area, none into a pressed limit switch. */
  travel(plan: ConsolePlan, from: Vec3): AppResult<void>
  /** Laser mode: the output confirmed off before anything moves (DF771). */
  dark(): Promise<AppResult<void>>
  /** From here Stop is a controlled stop of this line. */
  begin(kind: 'jog' | 'feed'): void
  /** The motion's end: standing still at `to`; stopped or in an alarm, an error. */
  rest(to: Vec3): Promise<AppResult<void>>
  /**
   * The line changed G54: what the app keeps about it follows. `z`: G54 Z too; `atTool`: from the
   * tool's position (`L20`), as Set zero does, not as a number (`L2`).
   */
  zeroSet(z: boolean, atTool: boolean): void
  /** The app's own guarded actions. */
  home(axis: 'X' | 'Y' | 'Z' | undefined): Promise<AppResult<unknown>>
  unlock(): Promise<AppResult<unknown>>
  hold(): Promise<AppResult<unknown>>
  resume(): Promise<AppResult<unknown>>
}

/** `run.state` with the rule the Console shows a short text for. */
export const consoleState = (
  rule: string,
  message: string,
  state: string,
  effects?: readonly ConsoleEffect[],
): AppResult<never> =>
  fail('run.state', message, {
    where: WHERE,
    data: { state, ...(effects === undefined ? {} : { effects }) },
    issues: [{ path: ['line'], rule, message }],
  })

/** Real-time lines act at once, whatever runs: nothing waits for them and they wait for nothing. */
export async function consoleRealTime(
  port: ConsolePort,
  line: ConsoleLine,
): Promise<AppResult<ConsoleOutcome>> {
  if (line.line === '?') {
    if ((await port.fresh()) === undefined) return noReport()
    return Ok({ line: line.line, replies: [port.report()] })
  }
  const r = await (line.line === '!' ? port.hold() : port.resume())
  return r.map(() => ({ line: line.line, replies: [] }))
}

export const isRealTime = (l: ConsoleLine): boolean => l.kind === 'realTime' || l.line === '?'

const noReport = (): AppResult<never> =>
  fail('machine.connection', 'the controller sent no status report', { where: WHERE })

/**
 * Runs one line that is not real time; the caller holds the connection for it alone. `confirmed`:
 * the effects the operator saw; they must be the ones of now.
 */
export async function consoleLine(
  port: ConsolePort,
  line: ConsoleLine,
  confirmed: readonly ConsoleEffect[] | undefined,
): Promise<AppResult<ConsoleOutcome>> {
  if (port.critical())
    return consoleState(
      'consoleReset',
      'a hard or soft limit alarm: reset the controller first',
      'Alarm',
    )
  const now = await port.fresh()
  if (now === undefined) return noReport()
  const { state } = now
  if (state !== 'Idle' && state !== 'Alarm')
    return consoleState('consoleNotIdle', `the machine is not still (${state})`, state)
  // main writes settings: the backup on the library machine comes first
  if (line.kind === 'setting')
    return consoleState('consoleOwn', `${line.line} is written with run.settings.write`, state)
  if (line.kind === 'gcode' || line.kind === 'jog') return block(port, line, confirmed, state)
  const effects = ownEffects(line)
  const agreed = confirm(line, effects, confirmed, state)
  if (agreed.isErr()) return agreed
  if (port.stopped()) return aborted()
  if (line.kind === 'home') return own(line, await port.home(line.axis))
  if (line.kind === 'unlock') return own(line, await port.unlock())
  return answer(line, await port.command(line.line))
}

/** Sends a checked and confirmed line and waits for its motion's end. */
async function go(
  port: ConsolePort,
  line: Extract<ConsoleLine, { kind: 'gcode' | 'jog' }>,
  plan: ConsolePlan,
  machine: ConsoleMachine,
): Promise<AppResult<readonly string[]>> {
  const end = plan.moves.at(-1)?.target
  if (end !== undefined && machine.laserMode === true) {
    const dark = await port.dark()
    if (dark.isErr()) return Err(dark.unwrapErr().withContext(WHERE))
    if (port.stopped()) return aborted()
  }
  if (end !== undefined || plan.spindleOn !== undefined || plan.dwell > 0)
    port.begin(line.kind === 'jog' ? 'jog' : 'feed')
  if (plan.spindleOn !== undefined) {
    // up to speed before the line's own move; the line then finds it turning
    const on = await port.spindleOn(plan.spindleOn)
    if (on.isErr()) return Err(on.unwrapErr().withContext(WHERE))
    if (port.stopped()) return aborted()
  }
  const sent = await port.command(line.line, consoleReplyMs(plan, machine.mpos, port.settings))
  if (sent.isErr() || end === undefined) return sent
  const rest = await port.rest(end)
  return rest.isErr() ? Err(rest.unwrapErr().withContext(WHERE)) : sent
}

const aborted = (): AppResult<never> =>
  fail('op.aborted', 'stopped before the line was sent', { where: WHERE })

/**
 * A gCode line: worked out on the modes, offsets and position read now, confirmed when it does more
 * than set modes, and the state read again after it (docs/modes/run-console.md#after-a-line).
 */
async function block(
  port: ConsolePort,
  line: Extract<ConsoleLine, { kind: 'gcode' | 'jog' }>,
  confirmed: readonly ConsoleEffect[] | undefined,
  state: string,
): Promise<AppResult<ConsoleOutcome>> {
  // GRBL would answer `error:9`
  if (state !== 'Idle') return consoleState('consoleAlarm', 'home or unlock first', state)
  const read = await port.machine()
  if (read.isErr()) return Err(read.unwrapErr().withContext(WHERE))
  const machine = read.unwrap()
  // a hold button or an alarm while it was read
  if (port.state() !== 'Idle')
    return consoleState(
      'consoleNotIdle',
      `the machine is not still (${port.state()})`,
      port.state(),
    )
  const planned = consolePlan(line, machine)
  if (planned.isErr()) return Err(planned.unwrapErr().withContext(WHERE, { state }))
  const plan = planned.unwrap()
  const allowed = permitted(port, plan, machine, state)
  if (allowed.isErr()) return Err(allowed.unwrapErr())
  const agreed = confirm(line, plan.effects, confirmed, state)
  if (agreed.isErr()) return Err(agreed.unwrapErr())
  if (port.stopped()) return aborted()
  const sent = await go(port, line, plan, machine)
  const zero = plan.effects.find((e) => e.kind === 'zero' && e.system === 'G54')
  if (sent.isOk() && zero?.kind === 'zero') {
    const atTool =
      line.kind === 'gcode' && line.words.some((w) => w.letter === 'L' && w.value === 20)
    port.zeroSet(zero.from[2] !== zero.to[2], atTool)
  }
  // a failed read leaves the modes unknown: the app's next own action reads them first
  const after = await port.machine()
  const left = after.isErr() ? [] : leftOf(after.unwrap().modes)
  // stopped, in an alarm or cut off: not an answer
  return answer(line, sent).map((o) => (left.length === 0 ? o : { ...o, left }))
}

/** What DFYOM would not have set: modes and coolant (docs/modes/run-console.md#leftovers). */
export const leftOf = (modes: readonly string[]): string[] => [
  ...leftoverModes(modes),
  ...leftoverCoolant(modes),
]

/** The rules a line must meet whatever was confirmed. */
function permitted(
  port: ConsolePort,
  plan: ConsolePlan,
  machine: ConsoleMachine,
  state: string,
): AppResult<void> {
  const inside = port.travel(plan, machine.mpos)
  if (inside.isErr()) return Err(inside.unwrapErr().withContext(WHERE))
  // as the app's own zero: with G92 active the position would not read what was typed
  if (plan.effects.some((e) => e.kind === 'zero' && e.system === 'G54')) {
    const none = noWorkOffset(machine.workOffset, state, WHERE)
    if (none.isErr()) return none
  }
  if (plan.spindleOn !== undefined) {
    const range = port.spindle
    if (range === undefined)
      return consoleState('manualSpindle', 'the spindle is switched on and off by hand', state)
    const { rpm } = plan.spindleOn
    if (rpm < range.min - 1e-9 || rpm > range.max + 1e-9)
      return consoleState('spindleRange', `between ${range.min} and ${range.max} rpm`, state)
  }
  return Ok(undefined)
}

/** Lines with effects go out only as they were shown (docs/modes/run-console.md#checked-twice). */
export function confirm(
  line: ConsoleLine,
  effects: readonly ConsoleEffect[],
  confirmed: readonly ConsoleEffect[] | undefined,
  state: string,
): AppResult<void> {
  if (confirmed === undefined) {
    if (effects.length === 0) return Ok(undefined)
    return consoleState(
      'consoleConfirm',
      `${line.line} needs a confirmation: send it again with data.effects`,
      state,
      effects,
    )
  }
  if (sameEffects(effects, confirmed)) return Ok(undefined)
  return consoleState(
    'consoleChanged',
    `${line.line} would now do something else than was confirmed`,
    state,
    effects,
  )
}

const own = (line: ConsoleLine, r: AppResult<unknown>): AppResult<ConsoleOutcome> =>
  answer(
    line,
    r.map(() => []),
  )

/** `error:n` is an answer to show, not a failure of the console; anything else is. */
function answer(line: ConsoleLine, r: AppResult<readonly string[]>): AppResult<ConsoleOutcome> {
  if (r.isOk()) return Ok({ line: line.line, replies: [...r.unwrap(), 'ok'] })
  const e = r.unwrapErr()
  const { code, text } = (e.frames[0]?.data ?? {}) as { code?: unknown; text?: unknown }
  if (e.code !== 'machine.error' || typeof code !== 'number') return Err(e.withContext(WHERE))
  return Ok({
    line: line.line,
    replies: [`error:${code}`],
    error: { code, text: typeof text === 'string' ? text : '' },
  })
}

/** The line as the host reads it (never the renderer's reading of it). */
export const readConsoleLine = (text: string): AppResult<ConsoleLine> =>
  classifyConsoleLine(text).mapErr((e) => e.withContext(WHERE))

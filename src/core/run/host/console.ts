/**
 * The Console in the machine host (hardening DF1205): one typed line, classified here again on the
 * machine as it is now, sent only when still, its answer read. The renderer's and the command's own
 * check are for the operator; this one decides, so nothing sends a line around it.
 * Doc: docs/modes/run-console.md#in-the-host
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { ownEffects, sameEffects, type ConsoleEffect } from '../console-effect'
import { classifyConsoleLine, consoleClasses, type ConsoleLine } from '../console-line'
import type { SenderStatus } from '../grbl/sender'
import type { ConsoleOutcome } from './protocol'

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
  command(line: string): Promise<AppResult<readonly string[]>>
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
  if (line.kind !== 'read' && line.kind !== 'home' && line.kind !== 'unlock')
    return consoleState(
      'consoleReadsOnly',
      `the console does not send ${consoleClasses(line).join(', ')} lines yet`,
      state,
    )
  const effects = ownEffects(line)
  const agreed = confirm(line, effects, confirmed, state)
  if (agreed.isErr()) return agreed
  if (port.stopped())
    return fail('op.aborted', 'stopped before the line was sent', { where: WHERE })
  if (line.kind === 'home') return own(line, await port.home(line.axis))
  if (line.kind === 'unlock') return own(line, await port.unlock())
  return answer(line, await port.command(line.line))
}

/** Lines with effects go out only as they were shown (docs/modes/run-console.md#checked-twice). */
function confirm(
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

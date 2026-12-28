/**
 * DF1660: a jog the controller never answered. It may or may not have moved, so it is never sent
 * again, nor is anything asked before the operator could know (docs/modes/run-machine.md#a-jog-without-an-answer-df1660).
 */
import { AppError } from '../../shared/errors/app-error'

const RULE = 'jogUnconfirmed'

export function jogUnconfirmed(where: string): AppError {
  const message = 'the controller did not confirm a jog: check the position'
  return new AppError('run.state', message, {
    where,
    issues: [{ path: [], rule: RULE, message }],
  })
}

export const isJogUnconfirmed = (e: AppError): boolean =>
  e.code === 'run.state' && e.issues[0]?.rule === RULE

/** What may still run from the queue after a lost jog: it neither moves nor uses the position. */
const STILL_RUNS: ReadonlySet<string> = new Set([
  'run.connection.open',
  'run.connection.close',
  'run.machine.spindle',
  'run.workArea.set',
  'run.workArea.calibrateStop',
  'run.timeScale.set',
])

/** Whether a queued machine command is dropped when a jog was lost while it waited. */
export const droppedByLostJog = (command: string): boolean => !STILL_RUNS.has(command)

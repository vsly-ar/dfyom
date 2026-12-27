/**
 * CLI exit codes by error code. Doc: docs/architecture/llm-api.md#cli (the mapping
 * docs/conventions/error-handling/boundaries.md leaves to it).
 */
import type { ErrorCode } from '../../shared/errors/codes'

export const EXIT = {
  ok: 0,
  internal: 1,
  /** Usage, `command.unknown`, `input.malformed` and other input/model codes. */
  input: 2,
  /** Retryable conflicts: `command.conflict`, `persist.locked`. */
  conflict: 3,
  permission: 4,
  /** `op.aborted`, `op.timeout`. */
  aborted: 5,
  /** Any other `AppError` (domain, persistence, machine). */
  other: 6,
} as const

export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

/** Every `ERROR_CODES` key has an entry: the `Record` makes a new code a type error here. */
const BY_CODE: Record<ErrorCode, ExitCode> = {
  'model.invariant': EXIT.input,
  'quantity.syntax': EXIT.input,
  'quantity.unit': EXIT.input,
  'expression.reference': EXIT.input,
  'expression.cycle': EXIT.input,
  'expression.dimension': EXIT.input,
  'expression.domain': EXIT.input,
  'input.malformed': EXIT.input,
  'command.unknown': EXIT.input,
  'command.conflict': EXIT.conflict,
  'persist.locked': EXIT.conflict,
  'permission.denied': EXIT.permission,
  'op.aborted': EXIT.aborted,
  'op.timeout': EXIT.aborted,
  'job.notPausable': EXIT.other,
  'script.syntax': EXIT.input,
  'script.runtime': EXIT.other,
  'script.limit': EXIT.other,
  'script.busy': EXIT.conflict,
  'internal.unexpected': EXIT.internal,
  'persist.newer': EXIT.other,
  'persist.changed': EXIT.other,
  'persist.migration': EXIT.other,
  'persist.io': EXIT.other,
  'persist.verify': EXIT.other,
  'persist.recovery': EXIT.other,
  'external.failure': EXIT.other,
  'geometry.evaluation': EXIT.other,
  'reference.unmeasured': EXIT.other,
  'design.referenced': EXIT.other,
  'design.featureOwned': EXIT.other,
  'machine.connection': EXIT.other,
  'machine.reset': EXIT.other,
  'machine.error': EXIT.other,
  'machine.alarm': EXIT.other,
  'run.notConnected': EXIT.other,
  'run.busy': EXIT.other,
  'run.state': EXIT.other,
  'run.notSimulating': EXIT.other,
  'run.program': EXIT.other,
  'run.noLaser': EXIT.other,
  'run.laserDiffers': EXIT.other,
  'run.softLimit': EXIT.other,
  'run.surfaceMap': EXIT.other,
  'run.settings': EXIT.other,
  'run.airPass': EXIT.other,
  'run.travel': EXIT.other,
  'plan.status': EXIT.other,
  'plan.order': EXIT.other,
  'plan.setup': EXIT.other,
  'plan.alignment': EXIT.other,
  'plan.aid': EXIT.other,
  'plan.tiling': EXIT.other,
  'plan.pass': EXIT.other,
  'plan.incompatible': EXIT.other,
  'plan.check': EXIT.other,
  'plan.workholding': EXIT.other,
  'post.noMachine': EXIT.other,
  'plan.links.collision': EXIT.other,
  'plan.travel.collision': EXIT.other,
  'plan.overcut': EXIT.other,
}

export function exitCodeOf(code: ErrorCode): ExitCode {
  return BY_CODE[code] ?? EXIT.internal
}

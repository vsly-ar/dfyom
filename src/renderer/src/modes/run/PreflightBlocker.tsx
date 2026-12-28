// Alpha UXR8: why Start waits, where it is seen: what blocks a start is the first thing in the
// start dialogs, above the facts (`PreflightBlocker`), and the same reason in a few words stands
// beside Start (`PreflightReason`). A question the dialog asks (a low lift, an overcut, the safety
// list) has its own section above the facts: only the words beside Start name it.
// Doc: docs/modes/run.md#why-start-waits-alpha-uxr8
import type { ReactNode } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { RunStatus } from '../../../../core/run/service'
import { runMessages } from '../../messages/run'
import { errorTitle, Icon, StatusChip } from '../../ui'
import { startZeroGate, StartZeroNotice, startZeroOf } from './StartZero'
import { shortReason } from './machine-state'
import { checkFailure, SoftLimitRefusal, SoftLimitResult } from './RunDialogs'
import type { PreflightCheck } from './run-store'
import styles from './Run.module.css'

const m = runMessages.preflight

type Check = Exclude<PreflightCheck, { state: 'idle' }> | undefined

/**
 * What the check's findings refuse the start for: with no work zero set, only that (its travel and
 * tool-change heights mean nothing yet); else the zero to move.
 */
export function findingsGate(check: Check, status: RunStatus): string | null {
  if (check?.state !== 'done') return null
  const found = check.findings.length > 0
  if (found && status.workZeroSet !== true && status.workZero.every((v) => v === 0))
    return m.noWorkZero
  // DF1572: before the travel, which counts from that Z0
  return startZeroGate(startZeroOf(check, status)) ?? (found ? m.softLimitsFix : null)
}

/** The blocking reason as the dialog's first section, with what puts it right (`children`). */
export function PreflightBlocker({
  id,
  blocker,
  check,
  status,
  units,
  onSetZ,
  children,
}: {
  id: string
  blocker: string | null
  check: Check
  status: RunStatus
  units: UnitSystem
  /** Leaves the dialog for the Z zero (`useSetZZero`). */
  onSetZ: () => void
  children?: ReactNode
}): React.JSX.Element | null {
  const zero = startZeroOf(check, status)
  if (blocker === null)
    return check?.state === 'failed' ? (
      <div id={id} data-preflight-blocker="">
        <SoftLimitResult check={check} units={units} />
      </div>
    ) : zero !== undefined ? (
      // a higher surface, or another tool's zero: said, not refused
      <StartZeroNotice zero={zero} units={units} onSetZ={onSetZ} />
    ) : null
  return (
    <div className={styles['blocker']} data-preflight-blocker="">
      {blocker === m.softLimitsFix ? (
        <SoftLimitRefusal id={id} check={check} units={units} />
      ) : zero !== undefined && blocker === startZeroGate(zero) ? (
        <StartZeroNotice id={id} zero={zero} units={units} onSetZ={onSetZ} />
      ) : (
        <div id={id} role="alert" className={styles['notice']} data-tone="danger">
          <Icon name="error" />
          <span>{blocker}</span>
        </div>
      )}
      {children}
    </div>
  )
}

/** The reason in a few words beside Start; nothing once it can start. */
export function PreflightReason({
  id,
  blocker,
  question,
  check,
  units,
}: {
  /** Of the chip, while it is the only place that says the reason (`question`). */
  id: string
  blocker: string | null
  question: string | null
  check: Check
  units: UnitSystem
}): React.JSX.Element | null {
  if (blocker !== null) {
    const { label, tone } = shortReason(blocker)
    return (
      <span data-preflight-reason="">
        <StatusChip tone={tone}>{label}</StatusChip>
      </span>
    )
  }
  if (check?.state === 'failed')
    return (
      <span data-preflight-reason="">
        <StatusChip tone="danger">
          {checkFailure(check.error, units)?.title ?? errorTitle(check.error)}
        </StatusChip>
      </span>
    )
  if (question === null) return null
  return (
    <span id={id} data-preflight-reason="">
      <StatusChip tone="warning">{question}</StatusChip>
    </span>
  )
}

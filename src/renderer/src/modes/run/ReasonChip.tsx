// The reason chip (hardening DF228 RL4, moved out of the navigator in RL2): one short reason
// ("Not connected", "Run in progress", … or "Ready") on one reserved line (DF34), its (i) holding
// the full sentences (or the next step), and each distinct sentence a hidden element that a disabled
// control names in its `aria-describedby` ("Home, dimmed, Connect to a machine first."). The
// navigator shows the shared one (a polite status); each dock tab with gated controls shows its own
// at its top with the reasons of its controls (RL2), not live, so a change is announced once.
// Doc: docs/modes/run-layout.md#43-blocking-reasons-and-errors
import { useId } from 'react'
import { runMessages, runTip } from '../../messages/run'
import { Info, StatusChip } from '../../ui'
import { shortReason, type ReasonTone } from './machine-state'
import styles from './Run.module.css'

const m = runMessages.navigator

/** A reason's sentence and the id of its hidden element. */
export interface Reason {
  readonly id: string
  readonly text: string
}

/**
 * The distinct non-null reasons of `gates`, in order, each with an id under this component's own
 * prefix; `reasonId` gives a sentence's id ('' when it is not one of them).
 */
export function useReasons(gates: readonly (string | null)[]): {
  reasons: readonly Reason[]
  reasonId: (text: string | null) => string
} {
  const base = useId()
  const reasons = [...new Set(gates.filter((r) => r !== null))].map((text, i) => ({
    id: `${base}-${i}`,
    text,
  }))
  return { reasons, reasonId: (r) => reasons.find((x) => x.text === r)?.id ?? '' }
}

export function ReasonChip({
  reasons,
  next,
  live = true,
  status,
}: {
  reasons: readonly Reason[]
  /** The (i)'s text when nothing blocks (the next step); none: no (i) then. */
  next?: string | undefined
  /** A polite status (the navigator's); a dock tab's chip is not live (RL2). */
  live?: boolean
  /** Shown in place of the short reason: an action's end ("Done", "Stopped"; Quick cuts, DF219). */
  status?: { readonly label: string; readonly tone: ReasonTone } | undefined
}): React.JSX.Element {
  const short = status ?? shortReason(reasons[0]?.text ?? null)
  const info = reasons.length === 0 ? next : reasons.map((r) => r.text).join(' ')
  return (
    <div className={styles['reasonRow']} data-run-reason="">
      <span
        {...(live ? { role: 'status', 'aria-label': m.status } : {})}
        className={styles['reasonStatus']}
      >
        <StatusChip tone={short.tone}>{short.label}</StatusChip>
      </span>
      {info === undefined ? null : (
        <Info label={runMessages.about(m.status)} align="start" testId="reason-info">
          {runTip('run', info)}
        </Info>
      )}
      {reasons.map((r) => (
        <span key={r.id} id={r.id} hidden>
          {r.text}
        </span>
      ))}
    </div>
  )
}

// Why a machine-position action of Run's Machine settings is blocked (DF228 copy sweep, labels not
// sentences): a short chip ("Not homed") with the full sentence behind its (i), and the sentence as
// a hidden element under `id` for the disabled button's `aria-describedby`. Used by Tool setter's
// "Use current position" and its Z work-area warning, and by Bed holes › Measure (DF198 BH7).
// Doc: docs/conventions/ui.md#labels-not-sentences-df228
import { libraryMessages } from '../messages/library'
import { Info, StatusChip, type StatusTone } from '../ui'
import styles from './LibraryForm.module.css'

/** Bed holes › Measure's position (DF198 BH7): the spindle's X/Y from the travel's left/front ends. */
export interface BedPosition {
  readonly at?: readonly [number, number] | undefined
  readonly reason?: string | undefined
  readonly short?: PositionGateShort | undefined
}

export interface PositionGateShort {
  readonly label: string
  readonly tone: StatusTone
}

export function PositionGate({
  id,
  reason,
  short,
  ...rest
}: {
  /** The hidden sentence's id (for `aria-describedby`). */
  id?: string | undefined
  reason: string
  short: PositionGateShort | undefined
  [data: `data-${string}`]: string
}): React.JSX.Element {
  const chip = short ?? { label: libraryMessages.machine.blocked, tone: 'warning' as const }
  return (
    <p className={styles['gate']} {...rest}>
      <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
      <Info label={libraryMessages.machine.about(chip.label)} align="start">
        {reason}
      </Info>
      {id === undefined ? null : (
        <span id={id} hidden>
          {reason}
        </span>
      )}
    </p>
  )
}

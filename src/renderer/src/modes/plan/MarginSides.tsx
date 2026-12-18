// DF891 PM3: the slope pass margin's sides, four toggles by part side (Left, Right, Front, Back as
// the face sees them: the face frame's uMin, uMax, vMin, vMax), each with its tooltip and name.
// A toggle writes the pass's `marginSides` (one `plan.operation.update`), none left clears it.
// Doc: docs/modes/sloped-floor.md#pass-margin-df891
import { MARGIN_SIDES, type MarginSide } from '../../../../core/plan/plan.dto'
import { planMessages } from '../../messages/plan'
import { ToggleSet } from '../../ui'

const s = planMessages.inspector.strategy

export function MarginSides({
  label,
  value,
  disabled,
  onChange,
  id,
  'aria-describedby': describedBy,
}: {
  label: string
  /** The stored sides, comma-separated ("uMin,vMax"); empty: none. */
  value: string
  disabled: boolean
  /** The sides in `MARGIN_SIDES` order, comma-separated; null: none. */
  onChange: (sides: string | null) => void
  /** Set by a wrapping `Field`. */
  id?: string
  'aria-describedby'?: string
}): React.JSX.Element {
  const on = MARGIN_SIDES.filter((x) => value.split(',').includes(x))
  return (
    <ToggleSet<MarginSide>
      label={label}
      options={MARGIN_SIDES.map((x) => ({
        value: x,
        label: s.marginSide[x] ?? x,
        tip: s.marginSideTip[x] ?? x,
      }))}
      value={on}
      disabled={disabled}
      {...(id === undefined ? {} : { id })}
      {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
      onValueChange={(next) => onChange(next.length === 0 ? null : next.join(','))}
    />
  )
}

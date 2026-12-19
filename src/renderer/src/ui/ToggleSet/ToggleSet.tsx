// ToggleSet: a few toggles of one set, any number on (the slope margin's sides, DF891); the look
// of SegmentedControl's track, each pressed item amber. Radix ToggleGroup "multiple" (a group of
// pressed buttons, roving arrow keys); each item may carry a tooltip.
// Doc: docs/conventions/ui.md#buttons
import { ToggleGroup } from 'radix-ui'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './ToggleSet.module.css'

export interface ToggleSetOption<V extends string> {
  value: V
  label: string
  /** Its tooltip (shared Tooltip, never a native title). */
  tip?: string
}

export interface ToggleSetProps<V extends string> {
  /** Accessible name of the group (e.g. "Margin sides"). */
  label: string
  options: readonly ToggleSetOption<V>[]
  /** The options on, in any order. */
  value: readonly V[]
  /** The options on, in the options' order. */
  onValueChange: (value: V[]) => void
  disabled?: boolean
  /** Set by a wrapping `Field`: its support area describes the group. */
  id?: string
  'aria-describedby'?: string
}

export function ToggleSet<V extends string>({
  label,
  options,
  value,
  onValueChange,
  disabled = false,
  id,
  'aria-describedby': describedBy,
}: ToggleSetProps<V>): React.JSX.Element {
  return (
    <ToggleGroup.Root
      type="multiple"
      role="group"
      aria-label={label}
      {...(id === undefined ? {} : { id })}
      {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
      value={[...value]}
      disabled={disabled}
      className={styles['root']}
      // its toggles' width counts as the property grid's input (useFieldLabelWidth, U9)
      data-toggle-set=""
      onValueChange={(next) =>
        onValueChange(options.map((o) => o.value).filter((v) => next.includes(v)))
      }
    >
      {options.map((o) => {
        const item = (
          <ToggleGroup.Item key={o.value} value={o.value} className={styles['item']}>
            {o.label}
          </ToggleGroup.Item>
        )
        return o.tip === undefined ? (
          item
        ) : (
          <Tooltip key={o.value} content={o.tip}>
            {item}
          </Tooltip>
        )
      })}
    </ToggleGroup.Root>
  )
}

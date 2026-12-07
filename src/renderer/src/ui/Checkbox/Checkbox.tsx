// Checkbox with its label: amber box with a dark check (or dash when mixed) that scales in.
// Doc: docs/conventions/ui.md#buttons (toggles use the accent); look: ui-design-system.html (.check)
import { Checkbox as RadixCheckbox } from 'radix-ui'
import { useId, type Ref } from 'react'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './Checkbox.module.css'

export type CheckedState = boolean | 'indeterminate'

export interface CheckboxProps {
  label: string
  checked?: CheckedState
  defaultChecked?: CheckedState
  onCheckedChange?: (checked: CheckedState) => void
  disabled?: boolean
  id?: string
  'aria-describedby'?: string
  /** The label for assistive tech only (a list row whose name is shown beside it; v0.7 PW5). */
  hideLabel?: boolean
  /** Tooltip text (a disabled box's reason), in the shared `Tooltip`. */
  title?: string | undefined
  /** Layout only; appended to the wrapper's class. */
  className?: string | undefined
  ref?: Ref<HTMLButtonElement>
}

export function Checkbox({
  label,
  id,
  className,
  ref,
  hideLabel = false,
  title,
  ...rest
}: CheckboxProps): React.JSX.Element {
  const autoId = useId()
  const boxId = id ?? autoId
  const box = (
    <span className={[styles['root'], className].filter(Boolean).join(' ')}>
      <RadixCheckbox.Root {...rest} ref={ref} id={boxId} className={styles['box']}>
        <RadixCheckbox.Indicator forceMount className={styles['indicator']} />
      </RadixCheckbox.Root>
      <label htmlFor={boxId} className={hideLabel ? styles['srOnly'] : styles['label']}>
        {label}
      </label>
    </span>
  )
  // the shared Tooltip, never a native title (DF229 HLQ8)
  return title === undefined || title === '' ? (
    box
  ) : (
    <Tooltip content={title} side="top" align="start">
      {box}
    </Tooltip>
  )
}

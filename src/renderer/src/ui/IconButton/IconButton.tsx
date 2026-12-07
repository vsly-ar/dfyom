// IconButton: icon-only control with an accessible name and a tooltip of the same text plus its
// shortcut. As a toggle (`pressed`), the icon's accent part turns amber. `aria-disabled` looks
// disabled and keeps its tooltip (DF228 RL6: the split button's reason).
// Doc: docs/conventions/ui.md#radix-wrapping-pattern, #buttons, #icons
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './IconButton.module.css'

export interface IconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'className' | 'aria-label' | 'aria-pressed' | 'children'
> {
  /** Accessible name and tooltip text (sentence case, e.g. "Rectangle"). */
  label: string
  icon: ReactNode
  /** Shown in the tooltip after the label. */
  shortcut?: string
  /**
   * The tooltip's text when it is not the label (DF228 RL6: an `aria-disabled` control's reason,
   * "No room: widen the window or narrow the side panels").
   */
  tooltip?: ReactNode
  /**
   * DF229 (HLQ3 (a)): the tooltip's one short line under the name and shortcut, only where the
   * action is not obvious; no full stop.
   */
  tooltipLine?: ReactNode
  /** Toggle state (tool selection, view options); omit for plain actions. */
  pressed?: boolean
  size?: 'md' | 'lg'
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left'
  /** Layout only; appended to the wrapper's class. */
  className?: string | undefined
  ref?: Ref<HTMLButtonElement>
}

export function IconButton({
  label,
  icon,
  shortcut,
  tooltip,
  tooltipLine,
  pressed,
  size = 'md',
  tooltipSide,
  className,
  type = 'button',
  ...rest
}: IconButtonProps): React.JSX.Element {
  return (
    <Tooltip
      content={tooltip ?? label}
      {...(shortcut ? { shortcut } : {})}
      {...(tooltipLine === undefined ? {} : { line: tooltipLine })}
      {...(tooltipSide ? { side: tooltipSide } : {})}
    >
      <button
        {...rest}
        type={type}
        aria-label={label}
        {...(pressed !== undefined ? { 'aria-pressed': pressed } : {})}
        data-size={size}
        className={[styles['button'], className].filter(Boolean).join(' ')}
      >
        {icon}
      </button>
    </Tooltip>
  )
}

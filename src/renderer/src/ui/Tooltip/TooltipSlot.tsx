// A control tooltip (DF229 § 2.1: name, shortcut, one short line) on a trigger that is itself the
// child of another Radix trigger (a Menu's or ContextMenu's `asChild`): the outer trigger's props
// reach this component, and the Slot passes them on to the control with the tooltip's own, so the
// menu and the tooltip both work. Never a native `title` on a button (HLQ8).
// Doc: docs/conventions/ui.md#copy-and-terminology, docs/plans/proposal-help-tips.md#21-three-kinds-of-help-never-mixed
import { Slot } from 'radix-ui'
import type { HTMLAttributes, ReactElement, ReactNode, Ref } from 'react'
import { Tooltip } from './Tooltip'

export interface TooltipSlotProps extends HTMLAttributes<HTMLElement> {
  /** The control's name (its visible label or accessible name). */
  tip: ReactNode
  shortcut?: string
  line?: ReactNode
  side?: 'top' | 'right' | 'bottom' | 'left'
  /** One focusable element: the control. */
  children: ReactElement
  ref?: Ref<HTMLElement>
}

export function TooltipSlot({
  tip,
  shortcut,
  line,
  side,
  children,
  ...rest
}: TooltipSlotProps): React.JSX.Element {
  return (
    <Tooltip
      content={tip}
      {...(shortcut === undefined ? {} : { shortcut })}
      {...(line === undefined ? {} : { line })}
      {...(side === undefined ? {} : { side })}
    >
      <Slot.Root {...rest}>{children}</Slot.Root>
    </Tooltip>
  )
}

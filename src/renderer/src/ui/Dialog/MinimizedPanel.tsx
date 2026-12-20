// MinimizedPanel (hardening DF989): what is left on screen of a dialog that was minimized: its title,
// what it waits for and a button that opens it again. Not a dialog: it takes no focus on its own,
// holds none and stops no shortcut; it lies over the window, under every dialog and the jog overlay.
// Doc: docs/modes/run.md#a-minimized-wait-df989
import { type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from '../icons/Icon'
import { IconButton } from '../IconButton/IconButton'
import { usePortalContainer } from '../UiProvider/UiProvider'
import { MOVE_HANDLE, useMovable } from './movable'
import styles from './MinimizedPanel.module.css'

/** Marks the panel, so the dialog it stands for can give it the focus on minimizing. */
const MINIMIZED_ATTR = 'data-minimized-panel'

export interface MinimizedPanelProps {
  /** The dialog's title; also the panel's name. */
  title: string
  /** What it waits for, when the title does not say it (one line, cut with an ellipsis). */
  detail?: ReactNode
  icon: IconName
  openLabel: string
  onOpen: () => void
}

export function MinimizedPanel({
  title,
  detail,
  icon,
  openLabel,
  onOpen,
}: MinimizedPanelProps): React.JSX.Element {
  const container = usePortalContainer()
  // DF990: dragged anywhere but on its button, Alt + arrows with the focus on it
  const { attach, onPointerDown, onKeyDown } = useMovable({
    remember: 'minimized',
    belowToolbar: true,
  })
  return createPortal(
    <div
      role="group"
      aria-label={title}
      className={styles['panel']}
      {...{ [MINIMIZED_ATTR]: '' }}
      {...MOVE_HANDLE}
      ref={attach}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <Icon name={icon} />
      <div className={styles['text']}>
        <strong className={styles['title']}>{title}</strong>
        {detail === undefined ? null : <span className={styles['detail']}>{detail}</span>}
      </div>
      <IconButton label={openLabel} icon={<Icon name="maximise" />} onClick={onOpen} />
    </div>,
    container ?? document.body,
  )
}

/**
 * A minimized dialog's `onCloseAutoFocus`: the focus goes to the panel's button, so the keyboard
 * gets back to the dialog; closed because the wait is over (no panel), as any dialog.
 */
export function focusMinimized(event: Event): void {
  const button = document.querySelector<HTMLElement>(`[${MINIMIZED_ATTR}] button`)
  if (button === null) return
  event.preventDefault()
  button.focus({ preventScroll: true })
}

// FloatingPanel (hardening DF677): a small non-modal panel (Radix Dialog, `modal={false}`) that
// floats over the window and over a modal dialog opened before it. Opening gives the panel itself
// the focus; a click elsewhere never closes it (only its close button, Escape, or its owner); on
// close the focus goes back to where it was. Marked `data-jog-overlay` (`JOG_OVERLAY_ATTR`), so a
// modal dialog under it stays open when it is used. Its look and place come from `className`.
// Doc: docs/conventions/ui.md#jog-overlay-df677
import { Dialog as RadixDialog } from 'radix-ui'
import { useRef, type ReactNode } from 'react'
import { usePortalContainer } from '../UiProvider/UiProvider'
import { focusDialog } from './Dialog'
import { InDialogContext } from './in-dialog'
import { useMovable } from './movable'
import { JOG_OVERLAY_ATTR } from './modal-stack'

export interface FloatingPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The panel's look and place. */
  className?: string | undefined
  /** Escape: `preventDefault()` keeps it open (the jog overlay while a jog runs). */
  onEscapeKeyDown?: (event: KeyboardEvent) => void
  /**
   * DF990: it moves by its title row (`MOVE_HANDLE`) and opens again where it was left, under this
   * name, until the window closes.
   */
  remember: string
  children: ReactNode
}

export function FloatingPanel({
  open,
  onOpenChange,
  className,
  onEscapeKeyDown,
  remember,
  children,
}: FloatingPanelProps): React.JSX.Element {
  const container = usePortalContainer()
  const { attach, onPointerDown, onKeyDown } = useMovable({ remember, belowToolbar: true })
  // the focus before opening, given back on close (the panel has no trigger)
  const before = useRef<Element | null>(null)
  return (
    <RadixDialog.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal container={container}>
        <RadixDialog.Content
          ref={attach}
          onPointerDown={onPointerDown}
          onKeyDown={onKeyDown}
          className={className}
          {...{ [JOG_OVERLAY_ATTR]: '' }}
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            before.current = document.activeElement
            focusDialog(e)
          }}
          onInteractOutside={(e) => e.preventDefault()}
          {...(onEscapeKeyDown === undefined ? {} : { onEscapeKeyDown })}
          onCloseAutoFocus={(e) => {
            const el = before.current
            before.current = null
            if (el instanceof HTMLElement && el.isConnected && el !== document.body) {
              e.preventDefault()
              el.focus({ preventScroll: true })
            }
          }}
        >
          <InDialogContext.Provider value={true}>{children}</InDialogContext.Provider>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/** The panel's title (its accessible name). */
export function FloatingPanelTitle({
  className,
  children,
}: {
  className?: string | undefined
  children: ReactNode
}): React.JSX.Element {
  return <RadixDialog.Title className={className}>{children}</RadixDialog.Title>
}

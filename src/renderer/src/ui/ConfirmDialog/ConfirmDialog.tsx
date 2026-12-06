// ConfirmDialog: only for what cannot be undone. Names the item and the consequence; the
// confirming button names the action ("Remove plan", never "OK"); Cancel is focused first.
// Doc: docs/conventions/ui.md#confirmations (decision 11)
import { AlertDialog } from 'radix-ui'
import { useRef, type ReactElement, type ReactNode } from 'react'
import { Button } from '../Button/Button'
import { DialogHead, useOpenState } from '../Dialog/Dialog'
import styles from '../Dialog/Dialog.module.css'
import { useFocusMoveGuard } from '../Dialog/focus-guard'
import { useModalStack } from '../Dialog/modal-stack'
import { InDialogContext } from '../Dialog/in-dialog'
import { MODAL_ATTR } from '../ApplyButton/ApplyScope'
import { usePortalContainer } from '../UiProvider/UiProvider'

export interface ConfirmDialogProps {
  /** Names the item: 'Remove plan "Roughing"?' */
  title: ReactNode
  /** The consequence: "Its toolpaths and export settings are deleted. This cannot be undone." */
  description: ReactNode
  /** Below the description, e.g. a "Don't ask again" checkbox (DF88). */
  extra?: ReactNode
  /** Verb + object naming the action ("Remove plan"). */
  confirmLabel: string
  onConfirm: () => void
  cancelLabel?: string
  /** Destructive actions use the danger button (red label, never a red fill). */
  destructive?: boolean
  /** The confirming button is disabled (e.g. a finding in `extra` blocks it, DF133 RW4). */
  confirmDisabled?: boolean
  trigger?: ReactElement
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
}

export function ConfirmDialog({
  title,
  description,
  extra,
  confirmLabel,
  onConfirm,
  cancelLabel = 'Cancel',
  destructive = true,
  confirmDisabled = false,
  trigger,
  open,
  defaultOpen,
  onOpenChange,
}: ConfirmDialogProps): React.JSX.Element {
  const container = usePortalContainer()
  const [isOpen, setOpen] = useOpenState(open, defaultOpen, onOpenChange)
  const content = useRef<HTMLDivElement>(null)
  useModalStack(isOpen, content, () => setOpen(false))
  const focusGuard = useFocusMoveGuard()
  return (
    <AlertDialog.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger> : null}
      <AlertDialog.Portal container={container}>
        <AlertDialog.Overlay className={styles['overlay']} />
        <AlertDialog.Content
          ref={content}
          className={styles['content']}
          {...focusGuard}
          data-size="sm"
          {...{ [MODAL_ATTR]: '' }}
        >
          <InDialogContext.Provider value={true}>
            <DialogHead
              title={<AlertDialog.Title className={styles['title']}>{title}</AlertDialog.Title>}
            />
            <AlertDialog.Description className={styles['body']}>
              {description}
            </AlertDialog.Description>
            {extra === undefined ? null : <div className={styles['body']}>{extra}</div>}
            <div className={styles['footer']}>
              {/* Radix focuses Cancel first: the safe choice */}
              <AlertDialog.Cancel asChild>
                <Button>{cancelLabel}</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button
                  variant={destructive ? 'danger' : 'default'}
                  disabled={confirmDisabled}
                  onClick={onConfirm}
                >
                  {confirmLabel}
                </Button>
              </AlertDialog.Action>
            </div>
          </InDialogContext.Provider>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

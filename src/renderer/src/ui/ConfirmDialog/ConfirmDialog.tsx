// ConfirmDialog: only for what cannot be undone. Names the item and the consequence; the
// confirming button names the action ("Remove plan", never "OK"). DF674: it opens with the focus
// on itself and Enter (or Cmd/Ctrl+Enter) presses the enabled confirm action, Escape cancels, Tab
// reaches Cancel first; with `enterKey={false}` (an action that loses the user's work) Cancel is
// focused first and no key confirms (Apple HIG: a destructive action is never the default).
// Doc: docs/conventions/ui.md#confirmations (decision 11), #keyboard-and-focus
import { AlertDialog } from 'radix-ui'
import { useCallback, useRef, type ReactElement, type ReactNode } from 'react'
import { Button } from '../Button/Button'
import { DialogHead, useOpenState } from '../Dialog/Dialog'
import styles from '../Dialog/Dialog.module.css'
import { useFocusMoveGuard } from '../Dialog/focus-guard'
import { useModalStack } from '../Dialog/modal-stack'
import { MOVE_HANDLE, useMovable } from '../Dialog/movable'
import { InDialogContext } from '../Dialog/in-dialog'
import { noteUntouched, UNTOUCHED } from '../Dialog/untouched'
import { MODAL_ATTR } from '../ApplyButton/ApplyScope'
import { focusDialog } from '../Dialog/Dialog'
import { enabledButton, onDialogPrimaryKey } from '../Dialog/primary-key'
import { Tooltip } from '../Tooltip/Tooltip'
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
  /** The id of the text that says why the confirming button is disabled. */
  confirmDescribedBy?: string
  /** DF1518: an app hotkey that presses the confirming button: its tooltip and marks. */
  confirmHotkey?: {
    readonly shortcut: string
    readonly aria: string
    readonly attrs: { readonly 'data-hotkey': string }
  }
  /**
   * DF674: Enter confirms (default true; the dialog opens focused on itself). False for an action
   * that loses the user's work (remove, discard, reset, close without saving): Cancel is focused
   * first and only the confirm button itself confirms.
   */
  enterKey?: boolean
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
  confirmDescribedBy,
  confirmHotkey,
  enterKey = true,
  trigger,
  open,
  defaultOpen,
  onOpenChange,
}: ConfirmDialogProps): React.JSX.Element {
  const container = usePortalContainer()
  const [isOpen, setOpen] = useOpenState(open, defaultOpen, onOpenChange)
  const content = useRef<HTMLDivElement>(null)
  const movable = useMovable()
  const moveRef = movable.attach
  const setContent = useCallback(
    (el: HTMLDivElement | null) => {
      content.current = el
      if (el !== null) noteUntouched(el)
      moveRef(el)
    },
    [moveRef],
  )
  const confirm = useRef<HTMLButtonElement>(null)
  useModalStack(isOpen, content, () => setOpen(false))
  const focusGuard = useFocusMoveGuard()
  const ariaKeys = [enterKey ? 'Enter' : '', confirmHotkey?.aria ?? ''].filter((k) => k !== '')
  const action = (
    <AlertDialog.Action asChild>
      <Button
        ref={confirm}
        variant={destructive ? 'danger' : 'default'}
        disabled={confirmDisabled}
        {...(confirmDescribedBy === undefined ? {} : { 'aria-describedby': confirmDescribedBy })}
        {...confirmHotkey?.attrs}
        {...(ariaKeys.length > 0 ? { 'aria-keyshortcuts': ariaKeys.join(' ') } : {})}
        onClick={onConfirm}
      >
        {confirmLabel}
      </Button>
    </AlertDialog.Action>
  )
  return (
    <AlertDialog.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger> : null}
      <AlertDialog.Portal container={container}>
        <AlertDialog.Overlay className={styles['overlay']} />
        <AlertDialog.Content
          ref={setContent}
          {...UNTOUCHED}
          onPointerDown={movable.onPointerDown}
          className={styles['content']}
          {...focusGuard}
          data-size="sm"
          {...{ [MODAL_ATTR]: '' }}
          // DF674: Enter confirms, so no button holds the focus (Space presses nothing)
          {...(enterKey ? { onOpenAutoFocus: focusDialog } : {})}
          onKeyDown={(e) => {
            movable.onKeyDown(e)
            if (enterKey)
              onDialogPrimaryKey(e.nativeEvent, content.current, () =>
                enabledButton(confirm.current),
              )
          }}
        >
          <InDialogContext.Provider value={true}>
            <div className={styles['handle']} {...MOVE_HANDLE}>
              <DialogHead
                title={<AlertDialog.Title className={styles['title']}>{title}</AlertDialog.Title>}
              />
            </div>
            {/* DF392: only the description and the extra scroll, between the title and the footer */}
            <div className={styles['scroll']} data-dialog-scroll="">
              <AlertDialog.Description className={styles['body']}>
                {description}
              </AlertDialog.Description>
              {extra === undefined ? null : <div className={styles['body']}>{extra}</div>}
            </div>
            <div className={styles['footer']}>
              {/* without the Enter key Radix focuses Cancel first: the safe choice */}
              <AlertDialog.Cancel asChild>
                <Button>{cancelLabel}</Button>
              </AlertDialog.Cancel>
              {confirmHotkey === undefined ? (
                action
              ) : (
                <Tooltip content={confirmLabel} shortcut={confirmHotkey.shortcut}>
                  {action}
                </Tooltip>
              )}
            </div>
          </InDialogContext.Provider>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

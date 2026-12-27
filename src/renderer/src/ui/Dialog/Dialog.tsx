// Dialog: modal panel over the --bg-overlay scrim with a title, body and a footer of actions
// (tool change, export). Focus is trapped and returns to the trigger. Confirmations use
// ConfirmDialog. Enter in a field inside never applies; Cmd/Ctrl+Enter presses the footer's
// enabled primary instead of applying (QoL Q3, DF656, primary-key.ts; apply.md#keyboard), and so
// does Enter with the focus on the dialog or a control without an Enter of its own (DF674).
// `placement="end"` (DF128 GT2, the Go to dialog) puts it at the bottom of the window's end edge
// with a clear scrim, so the 3D view stays visible while focus is still held in it. Doc: docs/conventions/ui.md#radix-wrapping-pattern, #elevation
import { Dialog as RadixDialog, VisuallyHidden } from 'radix-ui'
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useCallback,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { ApplyScope, MODAL_ATTR } from '../ApplyButton/ApplyScope'
import type { HelpTip } from '../info/help-tip'
import { Info } from '../info/Info'
import { Icon } from '../icons/Icon'
import { IconButton } from '../IconButton/IconButton'
import { MOVE_HANDLE, useMovable } from './movable'
import { usePortalContainer } from '../UiProvider/UiProvider'
import styles from './Dialog.module.css'
import { useFocusMoveGuard } from './focus-guard'
import { InDialogContext } from './in-dialog'
import { noteUntouched, UNTOUCHED } from './untouched'
import { DIALOG_FOOTER_ATTR, inJogOverlay, onSafetyControl, useModalStack } from './modal-stack'
import {
  DIALOG_PRIMARY_KEY_SHORTCUTS,
  DialogFooterKeyContext,
  footerPrimary,
  noteDialogArmTime,
  onDialogPrimaryKey,
  PRIMARY_KEY_ARM_MS,
} from './primary-key'

/** Controlled or uncontrolled open state, so a toast's Escape can close the dialog (U1). */
export function useOpenState(
  open: boolean | undefined,
  defaultOpen: boolean | undefined,
  onOpenChange: ((open: boolean) => void) | undefined,
): [boolean, (open: boolean) => void] {
  const [inner, setInner] = useState(defaultOpen ?? false)
  const change = (o: boolean) => {
    if (open === undefined) setInner(o)
    onOpenChange?.(o)
  }
  return [open ?? inner, change]
}

/**
 * A tag shown beside the title of every `Dialog` and `ConfirmDialog` below the provider (DF227
 * SM1: "Simulated" on run dialogs while simulating, docs/modes/run-simulation.md#ui-sketch). It is
 * not part of the title, so the dialog's accessible name stays the same.
 */
const DialogTagContext = createContext<ReactNode>(undefined)

export function DialogTagProvider({
  tag,
  children,
}: {
  tag: ReactNode
  children?: ReactNode
}): React.JSX.Element {
  return <DialogTagContext.Provider value={tag}>{children}</DialogTagContext.Provider>
}

/**
 * The title row: the title alone, or the title with its (i) (`info`, DF308) and the provider's
 * tag beside it.
 */
export function DialogHead({
  title,
  info,
  end,
}: {
  title: ReactElement
  info?: ReactNode
  /** At the row's end: the window's own button (DF989: minimize). */
  end?: ReactNode
}): React.JSX.Element {
  const tag = useContext(DialogTagContext)
  const noTag = tag === undefined || tag === null || tag === false
  if (noTag && info === undefined && end === undefined) return title
  return (
    <div className={styles['head']}>
      {title}
      {info}
      {noTag ? null : tag}
      {end === undefined ? null : <span className={styles['headEnd']}>{end}</span>}
    </div>
  )
}

export interface DialogProps {
  title: ReactNode
  /** One-sentence summary, read with the title; hidden when `hideDescription`. */
  description?: ReactNode
  hideDescription?: boolean
  /**
   * Hardening DF308 (labels, not sentences; docs/conventions/ui.md#labels-not-sentences-df228):
   * the description goes behind an (i) beside the title, a help tip named `label` ("About new
   * projects") whose More › opens `more`; it stays the dialog's accessible description.
   */
  about?: { readonly label: string; readonly more: NonNullable<HelpTip['more']> }
  children?: ReactNode
  /** Action buttons, right-aligned in the footer (at most one primary). */
  footer?: ReactNode
  /** Optional trigger element (Radix `asChild`); otherwise control `open`. */
  trigger?: ReactElement
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** Modal by default; the gallery shows dialogs inline with `modal={false}`. */
  modal?: boolean
  /**
   * Where focus goes on close when the dialog has no `trigger` (it was opened from elsewhere, e.g.
   * a toolbar button through a store): called with the close event, `preventDefault()` keeps
   * Radix from focusing the body.
   */
  onCloseAutoFocus?: (event: Event) => void
  /**
   * Width: `sm` 340 px (confirmations, About); `md` 420 px (default); `lg` 560 px for reports with a list beside a picture (DF48);
   * `xl` 720 px for a grid of picture cards (DF107: pattern presets).
   */
  size?: 'sm' | 'md' | 'lg' | 'xl'
  /** One height whatever the content (DF1528: tabs of different lengths); the body scrolls. */
  tall?: boolean
  /**
   * `center` (default): centred over the dimming scrim. `end` (DF128 GT2): at the bottom of the
   * window's end edge, the scrim clear (it still takes outside clicks), so the view beside it
   * stays visible; still modal (focus held, Escape closes).
   */
  placement?: 'center' | 'end'
  /**
   * Enter (focus on the dialog or a control without an Enter of its own, DF674) and Cmd/Ctrl+Enter
   * (DF656) press the footer's primary (default true). `'armed'`: only from `PRIMARY_KEY_ARM_MS`
   * after the dialog opened, for a dialog that opens by itself mid-run (tool change, program
   * pause, setup change), so a key meant for the field under it never continues the machine.
   * False: no key presses it (ui.md § Run-mode safety UI).
   */
  primaryKey?: boolean | 'armed'
  /**
   * DF1518: it opens by itself mid-run while no key presses its primary (`primaryKey={false}`): app
   * hotkeys act in it only from `PRIMARY_KEY_ARM_MS` after it opened, as `'armed'` has it.
   */
  opensItself?: boolean
  /**
   * DF673/DF674: `'dialog'` opens with the focus on the dialog itself, not its first control: Enter
   * presses the primary, Tab reaches the first control, and in a dialog with a jog pad the jog
   * keys (Space: Z+) jog instead of pressing a focused control. Default `'first'`.
   */
  initialFocus?: 'first' | 'dialog'
  /**
   * DF989: a dialog the run waits in closes to a `MinimizedPanel` its owner shows: a Minimize button
   * in the title row (`line`: what the wait does meanwhile); Escape does the same.
   */
  minimize?: { readonly label: string; readonly line: string; readonly onMinimize: () => void }
}

/** Keyboard-reachable elements, in document order (Radix's own first-focus choice, roughly). */
const TABBABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * DF229 HL7: a dialog opens with focus on its first control, not on an (i) before it: focus on an
 * (i) would open its help tip at once, and the first Escape would close the tip, not the dialog.
 */
function skipInfoOnOpen(event: Event): void {
  const root = event.target
  if (!(root instanceof HTMLElement)) return
  const all = [...root.querySelectorAll<HTMLElement>(TABBABLE)]
  if (all[0]?.hasAttribute('data-info-trigger') !== true) return
  const first = all.find((el) => !el.hasAttribute('data-info-trigger'))
  if (first === undefined) return
  event.preventDefault()
  first.focus()
}

/** DF673/DF674: the dialog itself takes the focus on open (Radix's content has `tabindex=-1`). */
export function focusDialog(event: Event): void {
  const root = event.target
  if (!(root instanceof HTMLElement)) return
  event.preventDefault()
  root.focus({ preventScroll: true })
}

export function Dialog({
  title,
  description,
  hideDescription = false,
  about,
  children,
  footer,
  trigger,
  open,
  defaultOpen,
  onOpenChange,
  modal = true,
  onCloseAutoFocus,
  size,
  tall = false,
  placement = 'center',
  primaryKey = true,
  opensItself = false,
  initialFocus = 'first',
  minimize,
}: DialogProps): React.JSX.Element {
  const container = usePortalContainer()
  const [isOpen, setOpen] = useOpenState(open, defaultOpen, onOpenChange)
  const content = useRef<HTMLDivElement>(null)
  // DF990: moved by its title row or Alt + arrows; opens at its own place each time
  const movable = useMovable({ enabled: modal })
  const moveRef = movable.attach
  const armDelay = primaryKey === 'armed' || opensItself ? PRIMARY_KEY_ARM_MS : 0
  const setContent = useCallback(
    (el: HTMLDivElement | null) => {
      content.current = el
      if (el !== null) {
        noteDialogArmTime(el, performance.now() + armDelay)
        noteUntouched(el)
      }
      moveRef(el)
    },
    [moveRef, armDelay],
  )
  useModalStack(isOpen && modal, content, () => setOpen(false))
  // Tab from a field whose blur removes nodes (an adjust panel) still reaches the next one (DF235)
  const focusGuard = useFocusMoveGuard()
  const infoId = useId()
  const inInfo = about !== undefined && typeof description === 'string'
  // DF674: when the keys arm (an `'armed'` dialog's open time + the delay)
  const armedAt = useRef(0)
  useEffect(() => {
    if (isOpen)
      armedAt.current = performance.now() + (primaryKey === 'armed' ? PRIMARY_KEY_ARM_MS : 0)
  }, [isOpen, primaryKey])
  const keys = modal && primaryKey !== false
  const shownDescription = description !== undefined && !inInfo && !hideDescription
  return (
    <RadixDialog.Root modal={modal} open={isOpen} onOpenChange={setOpen}>
      {trigger ? <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger> : null}
      <RadixDialog.Portal container={container}>
        <RadixDialog.Overlay
          className={styles['overlay']}
          {...(placement === 'end' ? { 'data-placement': 'end' } : {})}
        />
        <RadixDialog.Content
          ref={setContent}
          {...UNTOUCHED}
          onPointerDown={movable.onPointerDown}
          className={styles['content']}
          {...(modal ? focusGuard : {})}
          {...(size !== undefined && size !== 'md' ? { 'data-size': size } : {})}
          {...(tall ? { 'data-tall': '' } : {})}
          {...(placement === 'end' ? { 'data-placement': 'end' } : {})}
          {...(description === undefined ? { 'aria-describedby': undefined } : {})}
          {...(inInfo ? { 'aria-describedby': infoId } : {})}
          {...(modal ? { [MODAL_ATTR]: '' } : {})}
          {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
          onOpenAutoFocus={initialFocus === 'dialog' ? focusDialog : skipInfoOnOpen}
          // DF677: the jog overlay opened on top: using it never closes this dialog; alpha UXR9:
          // nor does Feed hold or Stop
          onInteractOutside={(e) => {
            if (inJogOverlay(e.target) || onSafetyControl(e.target)) e.preventDefault()
          }}
          onKeyDown={(e) => {
            movable.onKeyDown(e)
            if (keys)
              onDialogPrimaryKey(
                e.nativeEvent,
                content.current,
                (c) => footerPrimary(c, `[${DIALOG_FOOTER_ATTR}]`),
                armedAt.current,
              )
          }}
        >
          <InDialogContext.Provider value={true}>
            {/* only this dialog's own footer names the key, not a dialog's footer around it */}
            <DialogFooterKeyContext.Provider value={undefined}>
              <div className={styles['handle']} {...(modal ? MOVE_HANDLE : {})}>
                <DialogHead
                  title={<RadixDialog.Title className={styles['title']}>{title}</RadixDialog.Title>}
                  info={
                    inInfo ? (
                      <Info label={about.label} id={infoId} align="start" side="bottom">
                        {{ what: description, more: about.more }}
                      </Info>
                    ) : undefined
                  }
                  end={
                    minimize === undefined ? undefined : (
                      <IconButton
                        label={minimize.label}
                        line={minimize.line}
                        shortcut="Esc"
                        icon={<Icon name="minimize" />}
                        onClick={minimize.onMinimize}
                      />
                    )
                  }
                />
              </div>
              {description !== undefined && !inInfo && hideDescription ? (
                <VisuallyHidden.Root asChild>
                  <RadixDialog.Description>{description}</RadixDialog.Description>
                </VisuallyHidden.Root>
              ) : null}
              {/* DF392: only the description and the body scroll, between the title and the footer */}
              {shownDescription || children ? (
                <div className={styles['scroll']} data-dialog-scroll="">
                  {shownDescription ? (
                    <RadixDialog.Description className={styles['body']}>
                      {description}
                    </RadixDialog.Description>
                  ) : null}
                  {/* dialogs hold local form state: Enter in their fields never applies (apply.md#keyboard) */}
                  {children ? (
                    <ApplyScope onApply={null}>
                      <div className={styles['body']}>{children}</div>
                    </ApplyScope>
                  ) : null}
                </div>
              ) : null}
              {/* a context menu opened in the dialog keeps clear of it (Menu.tsx, design review R21) */}
              {footer ? (
                <div className={styles['footer']} {...{ [DIALOG_FOOTER_ATTR]: '' }}>
                  <DialogFooterKeyContext.Provider
                    value={keys ? DIALOG_PRIMARY_KEY_SHORTCUTS : undefined}
                  >
                    {footer}
                  </DialogFooterKeyContext.Provider>
                </div>
              ) : null}
            </DialogFooterKeyContext.Provider>
          </InDialogContext.Provider>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/** Wraps a footer button so it closes the dialog (Cancel, Done). */
export function DialogClose({ children }: { children: ReactElement }): React.JSX.Element {
  return <RadixDialog.Close asChild>{children}</RadixDialog.Close>
}

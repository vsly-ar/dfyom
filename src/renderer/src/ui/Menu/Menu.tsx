// Menu: row and viewport actions in a dropdown, with shortcuts; destructive items in --danger-text.
// v0.4 (task U1): labelled groups ("Operations", "Features") and items disabled with a stated
// reason (`aria-disabled`, still focusable, the reason under the label and in its description).
// Dogfood DF18: an item's one-line `description` shows as a tooltip beside it while highlighted. DF16:
// `ContextMenu` (right-click; same entries and look) and `openContextMenu` (Shift+F10 / Menu key).
// DF121 WL4: a submenu entry (`MenuSub`, one level: the workholding Add menu's devices per type).
// DF659 (QoL 2026-12-12 Q9): Enter right after a typeahead letter chooses the item the letter
// found (`useTypeaheadEnter`), not the one focused before it.
// Doc: docs/conventions/ui.md#radix-wrapping-pattern, #inventory-v01, #feature-rows-and-add
import { ContextMenu as RadixContextMenu, DropdownMenu } from 'radix-ui'
import {
  useId,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { dialogCollision } from '../Dialog/modal-stack'
import { Icon } from '../icons/Icon'
import { usePortalContainer } from '../UiProvider/UiProvider'
import styles from './Menu.module.css'

export interface MenuItem {
  label: string
  onSelect: () => void
  icon?: ReactNode
  shortcut?: string
  /** A chip at the end of the item (DF234 LZ7: Add › Mark's Laser), after the label. */
  badge?: ReactNode
  danger?: boolean
  disabled?: boolean
  /**
   * Why the item can't be chosen now: it stays focusable (`aria-disabled`), choosing it does
   * nothing, and the reason shows under its label (ui.md: disabled actions say why).
   */
  disabledReason?: string | undefined
  /**
   * One line on what the item does: a tooltip beside the item while it is highlighted (hover or
   * keyboard focus) and its accessible description (DF18). Drawn by the menu itself, not a Radix
   * tooltip, so a single Escape still closes the menu.
   */
  description?: string | undefined
  /**
   * One of a choice (the part menu's parts, split parts S0): `menuitemradio` with `aria-checked`,
   * a check mark at the end while true.
   */
  checked?: boolean | undefined
  /**
   * With `checked`: an on/off item (`menuitemcheckbox`, a view toggle such as the bed holes,
   * DF198 BH2) instead of one of a choice.
   */
  toggle?: boolean | undefined
  /** React key when labels may repeat (two parts of the same name); default the label. */
  id?: string | undefined
  /** One level in under the item before it (a split's pieces under their source, split parts 4a). */
  inset?: boolean | undefined
}

/** A labelled group of items (`role="group"` named by its label). */
export interface MenuGroup {
  group: string
  items: readonly MenuItem[]
}

/**
 * An item that opens a submenu of items (one level; ArrowRight or hover opens it, ArrowLeft and
 * Escape close it). Takes no description: its tooltip would cover the submenu.
 */
export interface MenuSub {
  label: string
  icon?: ReactNode
  sub: readonly MenuItem[]
}

export type MenuEntry = MenuItem | MenuGroup | MenuSub | 'separator'

export interface MenuProps {
  /** One focusable element; it becomes the trigger (Radix `asChild`). */
  children: ReactElement
  items: readonly MenuEntry[]
  /** Accessible name of the menu (defaults to the trigger's name). */
  label?: string
  align?: 'start' | 'center' | 'end'
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** Modal by default (outside clicks only close it); the gallery shows menus non-modal. */
  modal?: boolean
  /**
   * When the closed menu would focus its trigger; `preventDefault()` keeps it from doing so (an item
   * that opens a dialog opens it here, so the dialog's own focus is not taken back, DF128 GT2).
   */
  onCloseAutoFocus?: (e: Event) => void
}

export function Menu({
  children,
  items,
  label,
  align = 'start',
  open,
  defaultOpen,
  onOpenChange,
  modal = true,
  onCloseAutoFocus,
}: MenuProps): React.JSX.Element {
  const container = usePortalContainer()
  // DF496: the last input in the menu or on its trigger; a menu left with the pointer gives focus
  // back to its trigger without the keyboard ring (UX report B18: a heavy ring stayed on "+")
  const byPointer = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const pointer = () => {
    byPointer.current = true
  }
  const keys = () => {
    byPointer.current = false
  }
  const typeaheadEnter = useTypeaheadEnter()
  return (
    <DropdownMenu.Root
      modal={modal}
      {...(open !== undefined ? { open } : {})}
      {...(defaultOpen !== undefined ? { defaultOpen } : {})}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      <DropdownMenu.Trigger asChild ref={trigger} onPointerDown={pointer} onKeyDown={keys}>
        {children}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content
          className={styles['content']}
          onKeyDownCapture={typeaheadEnter}
          align={align}
          sideOffset={4}
          collisionPadding={8}
          {...(label ? { 'aria-label': label } : {})}
          onPointerDown={pointer}
          onPointerDownOutside={pointer}
          onKeyDown={keys}
          onCloseAutoFocus={(e) => {
            onCloseAutoFocus?.(e)
            if (e.defaultPrevented || !byPointer.current || trigger.current === null) return
            e.preventDefault()
            quietFocus(trigger.current)
          }}
        >
          <Entries p={DROPDOWN} items={items} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/**
 * DF659 (QoL 2026-12-12 Q9): Radix's typeahead moves the focus to the found item in a timeout, so
 * Enter typed at once after "p" chose the item focused before (Facing, not Pocket). An Enter
 * while a letter's move is pending waits for it (one task after Radix's timeout, the same delay
 * queued later), then goes to the item that has focus.
 */
function useTypeaheadEnter(): (e: KeyboardEvent<HTMLElement>) => void {
  const pending = useRef(0)
  const held = useRef(0)
  return (e) => {
    const menu = e.currentTarget
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      pending.current += 1
      setTimeout(() =>
        setTimeout(() => {
          pending.current -= 1
          if (pending.current > 0) return
          for (; held.current > 0; held.current -= 1) {
            const item = document.activeElement
            if (item === null || !menu.contains(item)) break
            item.dispatchEvent(
              new globalThis.KeyboardEvent('keydown', {
                key: 'Enter',
                bubbles: true,
                cancelable: true,
              }),
            )
          }
          held.current = 0
        }, 0),
      )
      return
    }
    if (e.key !== 'Enter' || pending.current === 0) return
    e.preventDefault()
    e.stopPropagation()
    held.current += 1
  }
}

/**
 * Focuses `el` after a pointer interaction without the keyboard focus ring (DF496): Chromium shows
 * `:focus-visible` on a script focus that follows focus on a menu item, whatever input moved it.
 * `data-quiet-focus` hides the ring (base.css) until the next key on it or it loses focus; a key
 * then shows the ring as usual.
 */
export function quietFocus(el: HTMLElement): void {
  el.setAttribute('data-quiet-focus', '')
  const end = () => {
    el.removeAttribute('data-quiet-focus')
    el.removeEventListener('keydown', end)
    el.removeEventListener('blur', end)
  }
  el.addEventListener('keydown', end)
  el.addEventListener('blur', end)
  el.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
}

export interface ContextMenuProps {
  /** The element right-click (or `openContextMenu`) opens the menu on (Radix `asChild`). */
  children: ReactElement
  items: readonly MenuEntry[]
  /** Accessible name of the menu. */
  label: string
  /** Where focus goes when the menu closes (the row it was opened on). */
  onCloseAutoFocus?: (e: Event) => void
}

/** The right-click menu of an element: the same entries and look as `Menu`, at the pointer. */
export function ContextMenu({
  children,
  items,
  label,
  onCloseAutoFocus,
}: ContextMenuProps): React.JSX.Element {
  const container = usePortalContainer()
  // R21: in a modal dialog the menu stays inside it and above its footer (flips or shifts up)
  const [avoid, setAvoid] = useState<ReturnType<typeof dialogCollision>>(undefined)
  const typeaheadEnter = useTypeaheadEnter()
  return (
    <RadixContextMenu.Root>
      <RadixContextMenu.Trigger
        asChild
        onContextMenu={(e) => setAvoid(dialogCollision(e.currentTarget))}
      >
        {children}
      </RadixContextMenu.Trigger>
      <RadixContextMenu.Portal container={container}>
        <RadixContextMenu.Content
          className={`${styles['content']} ${styles['context']}`}
          onKeyDownCapture={typeaheadEnter}
          collisionPadding={avoid?.padding ?? 8}
          {...(avoid !== undefined ? { collisionBoundary: avoid.boundary } : {})}
          aria-label={label}
          {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
        >
          <Entries p={CONTEXT} items={items} />
        </RadixContextMenu.Content>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Root>
  )
}

export interface PointerMenuProps {
  /** Window coordinates the menu opens at; null = closed. */
  at: { readonly x: number; readonly y: number } | null
  /** The element the menu is about: inside a modal dialog the menu stays above its footer (R21). */
  about?: Element | null
  items: readonly MenuEntry[]
  /** Accessible name of the menu. */
  label: string
  onClose: () => void
  /** Where focus goes when the menu closes; `preventDefault()` it to place the focus yourself. */
  onCloseAutoFocus?: (e: Event) => void
}

/**
 * The same menu at a point, for a target the caller does not render (DF1192: any text field of the
 * window, `shell/FieldMenu`). A target that is rendered here takes a `ContextMenu`.
 */
export function PointerMenu({
  at,
  about = null,
  items,
  label,
  onClose,
  onCloseAutoFocus,
}: PointerMenuProps): React.JSX.Element {
  const container = usePortalContainer()
  const typeaheadEnter = useTypeaheadEnter()
  const avoid = at !== null && about !== null ? dialogCollision(about) : undefined
  return (
    <DropdownMenu.Root open={at !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DropdownMenu.Trigger asChild>
        <span
          aria-hidden="true"
          style={{ position: 'fixed', left: at?.x ?? 0, top: at?.y ?? 0, pointerEvents: 'none' }}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content
          className={styles['content']}
          onKeyDownCapture={typeaheadEnter}
          align="start"
          sideOffset={2}
          collisionPadding={avoid?.padding ?? 8}
          {...(avoid !== undefined ? { collisionBoundary: avoid.boundary } : {})}
          // its trigger is only a point: the menu names itself
          aria-labelledby={undefined}
          aria-label={label}
          {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
        >
          <Entries p={DROPDOWN} items={items} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/**
 * Opens the `ContextMenu` of `el` from the keyboard (`Shift+F10`, the Menu key): a `contextmenu`
 * event at its start edge, as a right-click there would send (macOS Chromium sends none itself).
 */
export function openContextMenu(el: Element): void {
  const r = el.getBoundingClientRect()
  el.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: r.left + Math.min(24, r.width / 2),
      clientY: r.top + r.height,
    }),
  )
}

/** `Shift+F10` or the Menu key: the key that opens a context menu. */
export const isContextMenuKey = (e: { key: string; shiftKey: boolean }): boolean =>
  e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)

/** The Radix parts an entry renders with (DropdownMenu's and ContextMenu's share their props). */
interface Parts {
  Item: ComponentType<DropdownMenu.DropdownMenuItemProps>
  Group: ComponentType<DropdownMenu.DropdownMenuGroupProps>
  Label: ComponentType<DropdownMenu.DropdownMenuLabelProps>
  Separator: ComponentType<DropdownMenu.DropdownMenuSeparatorProps>
  Sub: ComponentType<DropdownMenu.DropdownMenuSubProps>
  SubTrigger: ComponentType<DropdownMenu.DropdownMenuSubTriggerProps>
  SubContent: ComponentType<DropdownMenu.DropdownMenuSubContentProps>
  Portal: ComponentType<DropdownMenu.DropdownMenuPortalProps>
}
const DROPDOWN: Parts = DropdownMenu
const CONTEXT = RadixContextMenu as unknown as Parts

function Entries({ p, items }: { p: Parts; items: readonly MenuEntry[] }): React.JSX.Element {
  return (
    <>
      {items.map((item, i) =>
        item === 'separator' ? (
          <p.Separator key={`sep-${i}`} className={styles['separator']} />
        ) : 'group' in item ? (
          <Group key={`group-${item.group}`} p={p} group={item} />
        ) : 'sub' in item ? (
          <Sub key={`sub-${item.label}`} p={p} sub={item} />
        ) : (
          <Item key={item.id ?? item.label} p={p} item={item} />
        ),
      )}
    </>
  )
}

function Group({ p, group }: { p: Parts; group: MenuGroup }): React.JSX.Element {
  const id = useId()
  return (
    <p.Group className={styles['group']} aria-labelledby={id}>
      <p.Label id={id} className={styles['label']}>
        {group.group}
      </p.Label>
      {group.items.map((item) => (
        <Item key={item.id ?? item.label} p={p} item={item} />
      ))}
    </p.Group>
  )
}

function Sub({ p, sub }: { p: Parts; sub: MenuSub }): React.JSX.Element {
  const container = usePortalContainer()
  return (
    <p.Sub>
      <p.SubTrigger className={styles['item']}>
        {sub.icon}
        <span className={styles['text']}>{sub.label}</span>
        <span className={styles['subArrow']} aria-hidden="true">
          <Icon name="chevron-down" size="sm" />
        </span>
      </p.SubTrigger>
      <p.Portal container={container}>
        <p.SubContent
          className={`${styles['content']} ${styles['subContent']}`}
          sideOffset={2}
          alignOffset={-5}
          collisionPadding={8}
          aria-label={sub.label}
        >
          {sub.sub.map((item) => (
            <Item key={item.id ?? item.label} p={p} item={item} />
          ))}
        </p.SubContent>
      </p.Portal>
    </p.Sub>
  )
}

function Item({ p, item }: { p: Parts; item: MenuItem }): React.JSX.Element {
  const reasonId = useId()
  const descriptionId = useId()
  const reason = item.disabledReason
  const description = item.description
  return (
    <p.Item
      className={styles['item']}
      data-inset={item.inset || undefined}
      data-danger={item.danger || undefined}
      data-reason={reason !== undefined || undefined}
      disabled={item.disabled ?? false}
      {...(item.checked !== undefined
        ? { role: item.toggle ? 'menuitemcheckbox' : 'menuitemradio', 'aria-checked': item.checked }
        : {})}
      {...(description !== undefined && reason === undefined
        ? { 'aria-describedby': descriptionId }
        : {})}
      {...(description !== undefined ? { 'aria-label': item.label } : {})}
      {...(reason !== undefined
        ? {
            'aria-label': item.label,
            'aria-disabled': true,
            'aria-describedby': reasonId,
            'data-disabled': '',
          }
        : {})}
      onSelect={(e) => {
        // a disabled item with a reason stays focusable; choosing it keeps the menu open
        if (reason !== undefined) return e.preventDefault()
        item.onSelect()
      }}
    >
      {item.icon}
      <span className={styles['text']}>
        {item.label}
        {reason !== undefined ? (
          <span id={reasonId} className={styles['reason']}>
            {reason}
          </span>
        ) : null}
      </span>
      {item.badge !== undefined ? (
        <span className={styles['badge']} aria-hidden="true">
          {item.badge}
        </span>
      ) : null}
      {item.shortcut ? <kbd className={styles['kbd']}>{item.shortcut}</kbd> : null}
      {item.checked === true ? (
        <span className={styles['check']} aria-hidden="true">
          <Icon name="check" size="sm" />
        </span>
      ) : null}
      {description !== undefined ? (
        <span id={descriptionId} role="tooltip" className={styles['description']}>
          {description}
        </span>
      ) : null}
    </p.Item>
  )
}

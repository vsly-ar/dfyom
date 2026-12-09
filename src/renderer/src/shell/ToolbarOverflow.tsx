// DF361: the main toolbar's start column is clipped last (DF340, so Stop keeps its place); the
// buttons it cuts off are reached through a "More tools" button at its end, which shows only while
// something is cut off. The menu lists the cut-off buttons of every toolbar in the column (File,
// Edit, the mode's tools, Measure) with their names, icons, shortcuts, disabled and pressed states,
// read from the buttons themselves when it opens; choosing an item clicks that button.
// Doc: docs/conventions/ui.md#app-shell
import { useCallback, useLayoutEffect, useState, type RefObject } from 'react'
import { shellMessages as m } from '../messages/shell'
import { Icon, IconButton, Menu, type IconName, type MenuEntry } from '../ui'

/** A button of the start column that the column cuts off (wholly or in part). */
export interface ClippedButton {
  readonly button: HTMLButtonElement
  readonly label: string
  /** The `data-icon` of the button's icon, if it has one. */
  readonly icon: string | undefined
  readonly shortcut: string | undefined
  readonly disabled: boolean
  readonly pressed: boolean | undefined
  /** The toolbar it belongs to (a separator goes between toolbars). */
  readonly group: Element | null
}

/** Half a pixel of slack: sub-pixel layout never counts as cut off. */
const SLACK = 0.5

/** The buttons of `column` that reach past its right edge, in order. */
export function clippedButtons(column: HTMLElement): ClippedButton[] {
  const edge = column.getBoundingClientRect().right + SLACK
  return [...column.querySelectorAll<HTMLButtonElement>('button')]
    .filter((b) => b.getBoundingClientRect().right > edge)
    .map((button) => ({
      button,
      label: button.getAttribute('aria-label') ?? button.textContent ?? '',
      icon: button.querySelector('svg[data-icon]')?.getAttribute('data-icon') ?? undefined,
      shortcut: button.dataset['shortcut'],
      disabled: button.disabled || button.getAttribute('aria-disabled') === 'true',
      pressed: button.hasAttribute('aria-pressed')
        ? button.getAttribute('aria-pressed') === 'true'
        : undefined,
      group: button.closest('[role="toolbar"]'),
    }))
    .filter((b) => b.label !== '')
}

/** The menu's entries: one item per cut-off button, a separator between toolbars. */
export function overflowEntries(clipped: readonly ClippedButton[]): MenuEntry[] {
  const out: MenuEntry[] = []
  clipped.forEach((c, i) => {
    if (i > 0 && clipped[i - 1]?.group !== c.group) out.push('separator')
    out.push({
      label: c.label,
      id: `${i}:${c.label}`,
      onSelect: () => c.button.click(),
      ...(c.icon === undefined ? {} : { icon: <Icon name={c.icon as IconName} /> }),
      ...(c.shortcut === undefined ? {} : { shortcut: c.shortcut }),
      ...(c.disabled ? { disabled: true } : {}),
      ...(c.pressed === undefined ? {} : { checked: c.pressed, toggle: true }),
    })
  })
  return out
}

/** Whether `column` cuts off any of its content; follows its size and content. */
function useOverflowing(column: RefObject<HTMLElement | null>): boolean {
  const [overflowing, setOverflowing] = useState(false)
  useLayoutEffect(() => {
    const el = column.current
    if (el === null) return
    const update = () => setOverflowing(el.scrollWidth > el.clientWidth + SLACK)
    update()
    const resize = new ResizeObserver(update)
    resize.observe(el)
    // the content changes with the mode (its tools) and the history (Undo's name)
    const watch = () => {
      for (const child of el.children) resize.observe(child)
    }
    watch()
    const mutation = new MutationObserver(() => {
      watch()
      update()
    })
    mutation.observe(el, { childList: true, subtree: true })
    return () => {
      resize.disconnect()
      mutation.disconnect()
    }
  }, [column])
  return overflowing
}

/** The "More tools" button of the start column, shown while `column` cuts buttons off. */
export function ToolbarOverflow({
  column,
}: {
  column: RefObject<HTMLElement | null>
}): React.JSX.Element | null {
  const overflowing = useOverflowing(column)
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<MenuEntry[]>([])
  const onOpenChange = useCallback(
    (next: boolean) => {
      // read the buttons as they are now (names, disabled and pressed states)
      if (next && column.current !== null)
        setEntries(overflowEntries(clippedButtons(column.current)))
      setOpen(next)
    },
    [column],
  )
  if (!overflowing && !open) return null
  return (
    <Menu items={entries} label={m.moreTools} open={open} onOpenChange={onOpenChange}>
      <IconButton
        label={m.moreTools}
        line={m.controlTips.moreTools}
        icon={<Icon name="more" />}
        data-toolbar-overflow=""
      />
    </Menu>
  )
}

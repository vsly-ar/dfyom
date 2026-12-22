// DF1192: the right-click menu of every text field (Cut, Copy, Paste, Select all): Electron shows no
// menu of its own there. One per window, beside the app: it listens on the document, so a field
// needs nothing for it. A field inside a row with its own context menu gets this one.
//
// The menu takes the focus, and a field that loses focus commits, closes its adjust panel or (an
// in-place editor) goes away. So while the menu is open the field's focus events are held back:
// for the field and its owner nothing happened until Paste arrives as an ordinary edit.
// Doc: docs/conventions/ui.md#field-menu
import { useEffect, useRef, useState } from 'react'
import { shellMessages } from '../messages/shell'
import { PointerMenu, type MenuEntry } from '../ui'
import { shortcutLabel } from './shortcuts'

type TextField = HTMLInputElement | HTMLTextAreaElement

const TEXT_TYPES = new Set(['text', 'search', 'url', 'tel', 'password'])

/** The text field an event is in (types without a text selection, such as number, are not). */
function textFieldOf(target: EventTarget | null): TextField | null {
  if (target instanceof HTMLTextAreaElement) return target
  return target instanceof HTMLInputElement && TEXT_TYPES.has(target.type) ? target : null
}

interface Opened {
  readonly field: TextField
  readonly at: { readonly x: number; readonly y: number }
  /** The selection when it opened (kept by the field while the menu has the focus). */
  readonly start: number
  readonly end: number
}

/**
 * Puts `text` in place of the selection as typing does: undoable, with the input event the field's
 * owner listens to. `execCommand` is the only way to both (jsdom has none: the event alone).
 */
function replaceSelection(field: TextField, text: string): void {
  if (typeof document.execCommand === 'function') {
    document.execCommand(text === '' ? 'delete' : 'insertText', false, text)
    return
  }
  field.setRangeText(text, field.selectionStart ?? 0, field.selectionEnd ?? 0, 'end')
  field.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }),
  )
}

export function FieldMenu(): React.JSX.Element {
  const m = shellMessages.fieldMenu
  const [opened, setOpened] = useState<Opened | null>(null)
  /** The field whose focus events are held back; until the focus is back in it. */
  const held = useRef<TextField | null>(null)
  /** The chosen action, run once the focus is back in the field. */
  const action = useRef<((field: TextField) => void) | null>(null)

  useEffect(() => {
    /** The field a right press focused: it arrives with its whole value selected. */
    let arrived: TextField | null = null
    const onPointerDown = (e: PointerEvent) => {
      const field = e.button === 2 ? textFieldOf(e.target) : null
      arrived = field !== null && document.activeElement !== field ? field : null
    }
    const onContextMenu = (e: MouseEvent) => {
      const field = textFieldOf(e.target)
      if (field === null || field.disabled) return
      e.preventDefault()
      e.stopPropagation()
      if (document.activeElement !== field) field.focus()
      if (arrived === field && field.selectionStart === field.selectionEnd) field.select()
      arrived = null
      held.current = field
      setOpened({
        field,
        at: { x: e.clientX, y: e.clientY },
        start: field.selectionStart ?? 0,
        end: field.selectionEnd ?? 0,
      })
    }
    const holdBack = (e: FocusEvent) => {
      if (held.current !== null && e.target === held.current) e.stopImmediatePropagation()
    }
    // the menu is not in the React tree of a popover around the field: its focus must not reach
    // that popover's "focus went outside" listener on the document, which would close it
    const keepPopover = (e: FocusEvent) => {
      if (held.current !== null) e.stopPropagation()
    }
    const root = document.documentElement
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('contextmenu', onContextMenu, true)
    window.addEventListener('focusout', holdBack, true)
    window.addEventListener('focusin', holdBack, true)
    root.addEventListener('focusin', keepPopover)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('contextmenu', onContextMenu, true)
      window.removeEventListener('focusout', holdBack, true)
      window.removeEventListener('focusin', holdBack, true)
      root.removeEventListener('focusin', keepPopover)
    }
  }, [])

  const choose = (run: (field: TextField) => void): void => {
    action.current = run
  }
  const editable = opened !== null && !opened.field.readOnly
  const selected = opened !== null && opened.start !== opened.end
  const copy = (field: TextField) =>
    navigator.clipboard.writeText(
      field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0),
    )
  // a clipboard that refuses (no text in it, no access) changes nothing, as the shortcuts do
  const nothing = () => undefined
  const items: MenuEntry[] = [
    {
      label: m.cut,
      shortcut: shortcutLabel('X'),
      disabled: !editable || !selected,
      // the text goes only once it is on the clipboard
      onSelect: () =>
        choose((field) => void copy(field).then(() => replaceSelection(field, ''), nothing)),
    },
    {
      label: m.copy,
      shortcut: shortcutLabel('C'),
      disabled: !selected,
      onSelect: () => choose((field) => void copy(field).catch(nothing)),
    },
    {
      label: m.paste,
      shortcut: shortcutLabel('V'),
      disabled: !editable,
      onSelect: () =>
        choose(
          (field) =>
            void navigator.clipboard.readText().then((text) => {
              if (text !== '' && document.activeElement === field) replaceSelection(field, text)
            }, nothing),
        ),
    },
    'separator',
    {
      label: m.selectAll,
      shortcut: shortcutLabel('A'),
      disabled: opened === null || opened.field.value === '',
      onSelect: () => choose((field) => field.select()),
    },
  ]

  return (
    <PointerMenu
      at={opened?.at ?? null}
      about={opened?.field ?? null}
      items={items}
      label={m.label}
      onClose={() => setOpened(null)}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        const field = held.current
        const run = action.current
        action.current = null
        if (field?.isConnected === true) {
          field.focus({ preventScroll: true })
          held.current = null
          run?.(field)
        }
        held.current = null
      }}
    />
  )
}

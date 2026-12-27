// Tooltip: short help with an optional shortcut, inverted surface (--text on --bg-app), after
// --delay-tooltip on hover and at once on keyboard focus. A pressed trigger keeps it down until the
// pointer re-enters it or focus moves to another control (DF48: no tooltip over the menu or dialog
// the trigger opened, none when focus returns from it). A control's tooltip (the default) never takes
// the pointer and goes at once, without its exit animation, on pointer leave, a press or any key,
// so it never covers the neighbour the pointer moves to (the jog pad's −Y under +Y's tooltip);
// `hoverable` keeps Radix's hoverable content for text the user reads ((i), terms).
// Doc: docs/conventions/ui.md#radix-wrapping-pattern
import { Tooltip as RadixTooltip } from 'radix-ui'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { inUntouchedDialog } from '../Dialog/untouched'
import { usePortalContainer } from '../UiProvider/UiProvider'
import styles from './Tooltip.module.css'

export interface TooltipProps {
  /** The tooltip text; for icon-only controls the same text as their `aria-label`. */
  content: ReactNode
  /** Keyboard shortcut shown after the text (e.g. "R", "⌘Z"). */
  shortcut?: string
  /**
   * DF229 (HLQ3 (a)): a control tooltip's one short line under its name and shortcut, only where
   * the action is not obvious ("Current X becomes work X 0 (G54)"); no full stop.
   */
  line?: ReactNode
  /** One focusable element; it becomes the trigger (Radix `asChild`). */
  children: ReactElement
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  /** Rich tooltip: a block of several lines (title, explanation, list), wider (Apply button). */
  rich?: boolean
  /** Controlled open state (the gallery shows tooltips open). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /**
   * A press keeps the tooltip (DF48's "pressed trigger keeps it down" off): the trigger opens
   * nothing else, its text is what it is for (the plain (i), docs/conventions/info-tips.md).
   */
  keepOnPress?: boolean
  /**
   * Text the user may hover or select (the (i), a glossary term): the pointer may move onto it
   * and it fades out. Off (the default, every control): it takes no pointer events and closes
   * at once on pointer leave, a press or any key (ui.md#radix-wrapping-pattern).
   */
  hoverable?: boolean
}

/**
 * Escape keydowns a control tooltip closed (Radix dismisses the topmost layer and marks the event
 * handled), and whether anything after it took the key as well. A control tooltip goes on any key
 * and the key still does its job, so a handler that skips handled Escapes may still act on one
 * only the tooltip took (`escapeTakenOnlyByTooltip`; the Clones draft, DF240 follow-up). A help
 * tip counts only while it fades out: open, one Escape closes it and nothing else.
 */
const tooltipEscapes = new WeakMap<Event, { others: boolean }>()

function markEscape(e: KeyboardEvent): void {
  if (tooltipEscapes.has(e)) return
  const rec = { others: e.defaultPrevented }
  tooltipEscapes.set(e, rec)
  // Radix calls preventDefault right after this callback; a later call is another handler's
  const native = e.preventDefault.bind(e)
  let radix = !e.defaultPrevented
  e.preventDefault = () => {
    if (radix) radix = false
    else rec.others = true
    native()
  }
}

/** The Escape was handled only by closing a control tooltip (nothing else prevented it). */
export function escapeTakenOnlyByTooltip(e: Event): boolean {
  const rec = tooltipEscapes.get(e)
  return rec !== undefined && !rec.others
}

/** Where focus goes when a trigger opens something: its tooltip stays down meanwhile. */
const POPUP = '[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]'

/** The scroll offsets of an element's ancestors. */
type Offsets = ReadonlyMap<Element, { readonly left: number; readonly top: number }>

function scrollOffsets(of: Element | null): Offsets {
  const at = new Map<Element, { left: number; top: number }>()
  for (let el = of?.parentElement; el; el = el.parentElement)
    at.set(el, { left: el.scrollLeft, top: el.scrollTop })
  return at
}

/**
 * Radix closes a tooltip on any `scroll` event around its trigger, but the event comes a frame
 * after the scroll: one from just before the tooltip opened (a click right after a scroll, or focus
 * that scrolled its control into view) would close it again (DF976). True for such an event: its
 * scroller stands where it stood when the tooltip opened.
 */
function scrolledBefore(e: Event | undefined, opened: Offsets): boolean {
  if (e?.type !== 'scroll') return false
  const el = e.target instanceof Document ? e.target.scrollingElement : e.target
  if (!(el instanceof Element)) return false
  const at = opened.get(el)
  return at !== undefined && at.left === el.scrollLeft && at.top === el.scrollTop
}

export function Tooltip({
  content,
  shortcut,
  line,
  children,
  side = 'bottom',
  align = 'center',
  rich = false,
  open,
  onOpenChange,
  keepOnPress = false,
  hoverable = false,
}: TooltipProps): React.JSX.Element {
  const container = usePortalContainer()
  const [inner, setInner] = useState(false)
  const shown = open ?? inner
  // the trigger was pressed: no tooltip until a new hover or focus on another control (DF48)
  const pressed = useRef(false)
  // the pointer is on it: else what opens it is the focus
  const hovered = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const opened = useRef<Offsets>(new Map())
  useLayoutEffect(() => {
    if (shown) opened.current = scrollOffsets(trigger.current)
  }, [shown])
  const change = (o: boolean) => {
    if (o && pressed.current) return
    // DF1542: not for the focus a dialog opens with
    if (o && !hovered.current && inUntouchedDialog(trigger.current)) return
    // Radix does not say why it closes: the event being dispatched does
    if (!o && scrolledBefore(window.event, opened.current)) return
    setInner(o)
    onOpenChange?.(o)
  }
  const press = () => {
    if (keepOnPress) return
    pressed.current = true
    change(false)
  }
  // a control's tooltip goes on any key (a jog key, typing, Tab), never lingering over the work
  useEffect(() => {
    if (!shown || hoverable) return
    const onKey = () => {
      setInner(false)
      onOpenChange?.(false)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [shown, hoverable, onOpenChange])
  return (
    <RadixTooltip.Root open={shown} onOpenChange={change} disableHoverableContent={!hoverable}>
      <RadixTooltip.Trigger
        asChild
        ref={trigger}
        onPointerDown={press}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') press()
        }}
        onPointerEnter={() => {
          pressed.current = false
          hovered.current = true
        }}
        onPointerLeave={() => {
          hovered.current = false
        }}
        onBlur={(e) => {
          // focus went to another control, not into the menu or dialog the trigger opened
          const to = e.relatedTarget
          if (to instanceof Element && to.closest(POPUP) === null) pressed.current = false
        }}
      >
        {children}
      </RadixTooltip.Trigger>
      <RadixTooltip.Portal container={container}>
        <RadixTooltip.Content
          className={styles['content']}
          side={side}
          align={align}
          sideOffset={6}
          data-rich={rich || undefined}
          data-control={hoverable ? undefined : ''}
          data-line={line === undefined || line === null ? undefined : ''}
          // DF740: fading out it is still the topmost layer and takes the key, a help tip too
          {...(hoverable && shown ? {} : { onEscapeKeyDown: markEscape })}
        >
          {line === undefined || line === null ? (
            <>
              {content}
              {shortcut && !rich ? <kbd className={styles['kbd']}>{shortcut}</kbd> : null}
            </>
          ) : (
            <>
              <span className={styles['head']}>
                {content}
                {shortcut ? <kbd className={styles['kbd']}>{shortcut}</kbd> : null}
              </span>
              <span className={styles['line']}>{line}</span>
            </>
          )}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  )
}

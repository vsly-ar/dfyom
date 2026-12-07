// TruncatedText: a name or path that may end in "…", with its full text in the shared `Tooltip`
// only when there is more to see (DF229 HLQ8): when the text is clipped, or when `full` holds more
// than the shown text (a file name with its path). Never a native `title` (unstyled, the OS delay,
// nothing on keyboard focus). Keyboard: inside a focusable control (a row button) the control's
// keyboard focus reveals it; inside a `<label>` (a field's label, DF235) it is never a Tab stop: the
// labelled control takes the focus, its accessible name carries the full label, and its keyboard
// focus reveals the text; standing alone it becomes a Tab stop while there is more to see.
// Doc: docs/conventions/ui.md#copy-and-terminology, docs/plans/proposal-help-tips.md#21-three-kinds-of-help-never-mixed
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './TruncatedText.module.css'

/** A focusable ancestor whose keyboard focus reveals the full text. */
const FOCUSABLE =
  'button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [role="button"], [role="option"], [role="row"], [role="treeitem"]'

export interface TruncatedTextProps {
  /**
   * The shown text (a name, a path); clipped with "…" by `className` or the default style. Marked
   * up text (a name whose count keeps with its sign, Plan's rows) needs `full` as its plain text.
   */
  children: ReactNode
  /**
   * The full value when the shown text is a short form of it (a file's name of its path): the
   * tooltip shows it whenever it says more than the shown text. With marked-up `children` it is
   * their plain text, shown only while clipped.
   */
  full?: string | undefined
  /** The element: a `span` in rows and lines (default), `p` or `dd` where the text stands alone. */
  as?: 'span' | 'p' | 'dd' | 'div'
  /** The clipping style; without it the default one-line ellipsis. */
  className?: string | undefined
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  /** Extra content of the tooltip after the full text (a muted second line). */
  line?: ReactNode
  /**
   * Whether keyboard focus on the host (the control around it, or the control a `<label>` around
   * it labels) opens the tooltip; off where the host shows the full text its own way (Field's (i)
   * tip, which opens on the same focus). Default on.
   */
  revealOnFocus?: boolean
  /** Passed through (e2e and tests find a row's name by it). */
  'data-testid'?: string
}

/** Whether `el`'s text is cut off (one line by width, a clamp by height). */
export function isClipped(el: HTMLElement): boolean {
  return el.scrollWidth > el.clientWidth + 0.5 || el.scrollHeight > el.clientHeight + 0.5
}

export function TruncatedText({
  children,
  full,
  as = 'span',
  className,
  side = 'top',
  align = 'start',
  line,
  revealOnFocus = true,
  'data-testid': testId,
}: TruncatedTextProps): React.JSX.Element {
  const ref = useRef<HTMLElement>(null)
  const [open, setOpen] = useState(false)
  // a Tab stop of its own: only standing alone (no focusable control around it) with more to see
  const [stop, setStop] = useState(false)
  const more = full !== undefined && typeof children === 'string' && full !== children
  const revealable = useCallback(
    () => more || (ref.current !== null && isClipped(ref.current)),
    [more],
  )
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    // a label names a control: that control is the Tab stop, never the label's text (DF235)
    const label = el.parentElement?.closest('label') ?? null
    const host =
      el.parentElement?.closest<HTMLElement>(FOCUSABLE) ??
      (label === null ? null : labelledControl(label))
    const update = () => setStop(host === null && label === null && revealable())
    update()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    observer?.observe(el)
    if (host === null || !revealOnFocus) return () => observer?.disconnect()
    // the control's keyboard focus (not a click) reveals the full text
    const onFocus = () => {
      if (focusVisible(host) && revealable()) setOpen(true)
    }
    const onBlur = () => setOpen(false)
    host.addEventListener('focus', onFocus)
    host.addEventListener('blur', onBlur)
    return () => {
      observer?.disconnect()
      host.removeEventListener('focus', onFocus)
      host.removeEventListener('blur', onBlur)
    }
  }, [children, revealable, revealOnFocus])
  const Tag = as as 'span'
  return (
    <Tooltip
      content={full ?? children}
      {...(line === undefined ? {} : { line })}
      side={side}
      align={align}
      open={open}
      onOpenChange={(o) => setOpen(o && revealable())}
    >
      <Tag
        ref={ref}
        className={className ?? styles['text']}
        tabIndex={stop ? 0 : undefined}
        data-truncated-text=""
        {...(testId === undefined ? {} : { 'data-testid': testId })}
      >
        {children}
      </Tag>
    </Tooltip>
  )
}

/** The control a `<label>` labels (`for`, else the control inside it). */
function labelledControl(label: HTMLLabelElement): HTMLElement | null {
  if (label.control !== null) return label.control
  return label.htmlFor === '' ? null : label.ownerDocument.getElementById(label.htmlFor)
}

/** Keyboard focus (`:focus-visible`); true where the engine cannot tell (jsdom). */
function focusVisible(el: HTMLElement): boolean {
  try {
    return el.matches(':focus-visible')
  } catch {
    return true
  }
}

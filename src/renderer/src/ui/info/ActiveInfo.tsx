// The active (i) (docs/conventions/info-tips.md#active-i). Adopted from cnc-code `src/ui/Info.tsx`
// (`ActiveInfo`, `ActiveView`, `Card`), rewritten on DFYOM's parts: the hover text is the shared
// `Tooltip`, the views menu `ContextMenu` (right-click, Shift+F10, the Menu key) and `Menu` (the
// open view's `…`), Close an `IconButton`, the glyph DFYOM's `info` icon, neutral, with a short
// accent underline (DF228 RL6; RL5's amber "i" read as a "!" beside a chip). The behaviour and the
// `ActiveView` type are cnc-code's.
//
// A click, Enter or Space opens the default view (the remembered pick, `useInfoChoice`); again
// closes it. An inline view opens in the nearest `InfoSlot` (a card under the icon without one); a
// `show` view calls its `open` (the mode toggles a highlight in its 3D scene) and the (i) reads
// `aria-pressed`. Escape with the focus on the (i) or in the view closes it and the focus returns
// to the (i). The run's feed hold listens on `document` in the capture phase (MachineToolbar,
// ui.md decision 11), so it acts before this handler whatever it does.
// Hardening DF228 RL6: an inline view in a short scrolling panel (a dock pane) fits it: its
// drawing is drawn at most as tall as the panel leaves (`DrawingFit`), so the whole view shows
// once it has scrolled into sight; and an open view closes when its `InfoScope` changes (the
// mode's selection: Run's plan or setup), as info-tips.md says.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { infoMessages as t } from '../../messages/info'
import { Icon } from '../icons/Icon'
import { IconButton } from '../IconButton/IconButton'
import { ContextMenu, isContextMenuKey, Menu, openContextMenu, type MenuItem } from '../Menu/Menu'
import { motionMs, useReducedMotion } from '../motion'
import { Tooltip } from '../Tooltip/Tooltip'
import { DrawingFit, FIT_MIN_HEIGHT } from '../explain/fit'
import type { TipContent } from './help-tip'
import { tipParts } from './HelpTipView'
import { useInfoChoice, useInfoScope, useInfoSlot, viewKey } from './infoSlot'
import styles from './Info.module.css'

/** What an active (i) can open; the kinds and when to use each: info-tips.md#view-kinds. */
export type ActiveKind =
  'diagram' | 'sketch' | 'chart' | 'anim' | 'compare' | 'calc' | 'presets' | 'show' | 'reference'

/**
 * One view of an active (i). `render`: drawn inline in the (i)'s `InfoSlot` (a card under the
 * icon without one). `open`: called on a click instead (a dialog, a 3D highlight).
 */
export type ActiveView = {
  readonly kind: ActiveKind
  /** Its name in the views menu and the open view's header ("Homing cycle"). */
  readonly label: string
  /** Remembered in place of the kind when an (i) has two views of one kind. */
  readonly key?: string
} & (
  | { readonly render: () => ReactNode; readonly open?: never; readonly on?: never }
  | {
      readonly open: () => void
      /** A `show` that is on now: the (i) reads as pressed. */
      readonly on?: boolean
      readonly render?: never
    }
)

export interface ActiveInfoProps {
  /** The hover text, also the accessible description; a `HelpTip` shows More › (DF229 HL4). */
  children: TipContent
  /** The accessible name: "About Homing". */
  label: string
  /** Stable id (`run.homing`): the remembered pick in the settings' `infoChoices`, tests. */
  infoId: string
  views: readonly ActiveView[]
  /** The hidden text's id, for a control it explains; generated when not given. */
  id?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  testId?: string
  className?: string | undefined
}

export function ActiveInfo({
  children,
  label,
  infoId,
  views,
  id,
  side = 'top',
  align = 'center',
  testId = 'info',
  className,
}: ActiveInfoProps): React.JSX.Element {
  const icon = useRef<HTMLButtonElement>(null)
  const own = useId()
  const descId = id ?? own
  const slot = useInfoSlot()
  const choice = useInfoChoice(infoId, views)
  // the open inline view by key; dialogs and highlights are not "open" here
  const [openKey, setOpenKey] = useState<string | null>(null)
  // the view folding closed (--motion-fast), still drawn until its motion ends
  const [closing, setClosing] = useState<string | null>(null)
  const [tip, setTip] = useState(false)
  const viewEl = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  const shown = openKey === null ? undefined : views.find((v) => viewKey(v) === openKey)
  const leaving =
    shown === undefined && closing !== null ? views.find((v) => viewKey(v) === closing) : undefined
  const drawn = shown ?? leaving
  const main = views[Math.max(0, choice.index)]!
  const several = views.length > 1
  const pressed = main.open !== undefined && main.on !== undefined ? main.on : undefined
  const lit = shown !== undefined || views.some((v) => v.on === true)

  // DF228 RL6: the view fits its scrolling panel: its drawing at most as tall as the panel's
  // height less the view's own chrome (header, padding, the drawing's neighbours), re-measured as
  // the panel resizes; a panel too short for FIT_MIN_HEIGHT scrolls instead
  const [fit, setFit] = useState<number | undefined>(undefined)
  useLayoutEffect(() => {
    const view = viewEl.current
    if (openKey === null || view === null || slot === null) return
    const scroller = scrollParent(view)
    if (scroller === null) return
    const measure = (): void => {
      const drawn = [...view.querySelectorAll<SVGSVGElement>('svg[role="img"], [role="img"] > svg')]
        .map((svg) => svg.height?.baseVal?.value ?? 0)
        .reduce((a, h) => Math.max(a, h), 0)
      if (!(drawn > 0) || !(scroller.clientHeight > 0)) return
      const cs = getComputedStyle(scroller)
      const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
      const room = scroller.clientHeight - pad - (view.offsetHeight - drawn)
      const next = Math.max(FIT_MIN_HEIGHT, Math.floor(room))
      setFit((f) => (f === next ? f : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(scroller)
    return () => ro.disconnect()
  }, [openKey, slot])

  // DF228 RL6: a change of scope (Run's plan or setup) closes the open view at once
  const scope = useInfoScope()
  const [openScope, setOpenScope] = useState(scope)
  if (openScope !== scope) {
    setOpenScope(scope)
    if (openKey !== null) setOpenKey(null)
    if (closing !== null) setClosing(null)
  }

  // an opened view below the fold of a scrolling panel (the dock, the inspector) comes into sight
  useEffect(() => {
    if (openKey === null) return
    viewEl.current?.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
  }, [openKey, reduced])

  useEffect(() => {
    if (closing === null) return
    const timer = setTimeout(() => setClosing(null), Math.max(0, motionMs('--motion-fast')))
    return () => clearTimeout(timer)
  }, [closing])

  const hide = () => {
    if (openKey !== null) setClosing(openKey)
    setOpenKey(null)
  }
  const activate = (v: ActiveView) => {
    if (v.open !== undefined) {
      hide()
      v.open()
    } else if (openKey === viewKey(v)) hide()
    else {
      setClosing(null)
      setOpenKey(viewKey(v))
    }
  }
  const close = () => {
    hide()
    icon.current?.focus()
  }
  const items: MenuItem[] = views.map((v, i) => ({
    label: v.label,
    checked: i === choice.index,
    onSelect: () => {
      choice.pick(viewKey(v))
      if (v.open !== undefined) activate(v)
      else {
        setClosing(null)
        setOpenKey(viewKey(v))
      }
    },
  }))

  const body =
    drawn?.render === undefined ? null : (
      <div
        ref={viewEl}
        className={styles['view']}
        role="group"
        aria-label={drawn.label}
        aria-describedby={descId}
        data-view={viewKey(drawn)}
        data-info-view={infoId}
        data-anim={shown === undefined ? 'closing' : undefined}
        // again at its full height once it has unfolded
        onAnimationEnd={(e) => {
          if (shown !== undefined && e.target === e.currentTarget)
            e.currentTarget.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          close()
        }}
      >
        <div className={styles['viewHead']}>
          <span className={styles['viewTitle']}>{drawn.label}</span>
          {several ? (
            <Menu items={items} label={t.views} align="end">
              <button type="button" className={styles['viewMore']} aria-label={t.otherViews}>
                <Icon name="more" size="sm" />
              </button>
            </Menu>
          ) : null}
          <IconButton
            className={styles['viewClose']}
            label={t.close(drawn.label)}
            icon={<Icon name="close" size="sm" />}
            onClick={close}
          />
        </div>
        <div className={styles['viewBody']}>
          <DrawingFit.Provider value={fit}>{drawn.render()}</DrawingFit.Provider>
        </div>
      </div>
    )

  const parts = tipParts(children, styles['tip'])
  const button = (
    <button
      ref={icon}
      type="button"
      data-info-trigger=""
      aria-label={label}
      aria-describedby={descId}
      aria-expanded={pressed === undefined ? shown !== undefined : undefined}
      aria-pressed={pressed}
      aria-haspopup={several ? 'menu' : undefined}
      className={[styles['info'], styles['active'], className].filter(Boolean).join(' ')}
      data-testid={testId}
      data-help-article={parts.article}
      data-info-id={infoId}
      data-open={lit || undefined}
      data-several={several || undefined}
      onClick={(e) => {
        // inside a label or a summary a click would also toggle the control or the section
        e.preventDefault()
        e.stopPropagation()
        setTip(false)
        if (shown !== undefined) hide()
        else activate(main)
      }}
      onKeyDown={(e) => {
        if (isContextMenuKey(e)) {
          if (!several) return
          e.preventDefault()
          setTip(false)
          openContextMenu(e.currentTarget)
        } else if (e.key === 'Escape' && shown !== undefined) {
          e.preventDefault()
          e.stopPropagation()
          hide()
        }
      }}
    >
      <Icon name="info" />
    </button>
  )

  const tipped = (
    <Tooltip
      content={parts.content}
      side={side}
      align={align}
      open={tip && shown === undefined}
      onOpenChange={setTip}
      hoverable
    >
      {button}
    </Tooltip>
  )

  return (
    <>
      {/* the wrapper takes the right-click (the menu) and Radix's own aria-describedby */}
      {several ? (
        <ContextMenu
          items={items}
          label={t.views}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            if (openKey === null) icon.current?.focus()
          }}
        >
          <span className={styles['trigger']}>{tipped}</span>
        </ContextMenu>
      ) : (
        <span className={styles['trigger']}>{tipped}</span>
      )}
      <span id={descId} hidden>
        {parts.text}
      </span>
      {body === null ? null : slot !== null ? (
        createPortal(body, slot)
      ) : (
        <Card anchor={icon} onClose={hide}>
          {body}
        </Card>
      )}
    </>
  )
}

const GAP = 6
const MARGIN = 8

/** Below the anchor, flipped above when there is no room; clamped to the window. */
function place(a: DOMRect, c: DOMRect): { left: number; top: number } {
  const left = Math.min(
    Math.max(MARGIN, a.left + a.width / 2 - c.width / 2),
    window.innerWidth - c.width - MARGIN,
  )
  const below = a.bottom + GAP
  const top =
    below + c.height > window.innerHeight - MARGIN
      ? Math.max(MARGIN, a.top - GAP - c.height)
      : below
  return { left, top }
}

/**
 * A view in a card under the icon (an (i) outside a section, group or row: a read-out, a chip):
 * it takes clicks and stays until closed or a press elsewhere (cnc-code's `Card`).
 */
function Card({
  anchor,
  onClose,
  children,
}: {
  anchor: RefObject<HTMLElement | null>
  onClose: () => void
  children: ReactNode
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!anchor.current || !box.current) return
    setPos(place(anchor.current.getBoundingClientRect(), box.current.getBoundingClientRect()))
  }, [anchor])
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const target = e.target as Node
      if (!box.current?.contains(target) && !anchor.current?.contains(target)) closeRef.current()
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [anchor])
  return createPortal(
    <div
      ref={box}
      className={styles['card']}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
    >
      {children}
    </div>,
    document.body,
  )
}

/** The nearest ancestor of `el` that scrolls vertically (a dock pane's tab, a side panel). */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p !== null; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if (o === 'auto' || o === 'scroll') return p
  }
  return null
}

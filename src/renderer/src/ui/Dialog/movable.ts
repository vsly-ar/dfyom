// Hardening DF990: a dialog or floating panel is moved by dragging its title row (an element with
// `data-move-handle`), or with Alt + an arrow key while the focus is in it. It stays inside the
// window, also when the window or the panel changes size. The offset is the CSS `translate`
// property, which adds to the element's own place and animation.
// Doc: docs/conventions/ui.md#moving-a-dialog-df990
import { useCallback, useEffect, useMemo, useRef } from 'react'

export interface Offset {
  readonly x: number
  readonly y: number
}

interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Kept free between a moved panel and the window's edges, px. */
export const MOVE_MARGIN_PX = 8
/** One press of Alt + an arrow key, px. */
export const MOVE_STEP_PX = 24

/** The title row (or the whole small panel) that a press drags by. */
export const MOVE_HANDLE = { 'data-move-handle': '' } as const

/** What a press on keeps its own meaning. */
const CONTROLS = 'button, a[href], input, select, textarea, [role="button"], [contenteditable]'

const KEYS: Readonly<Record<string, Offset>> = {
  ArrowLeft: { x: -MOVE_STEP_PX, y: 0 },
  ArrowRight: { x: MOVE_STEP_PX, y: 0 },
  ArrowUp: { x: 0, y: -MOVE_STEP_PX },
  ArrowDown: { x: 0, y: MOVE_STEP_PX },
}

/**
 * The offset nearest to `want` that keeps the panel (`home`: its box without an offset) in the
 * window; one larger than the window keeps its start and top edge, where the title is.
 */
export function clampOffset(
  want: Offset,
  home: Box,
  window: { readonly width: number; readonly height: number },
  minTop = MOVE_MARGIN_PX,
): Offset {
  const within = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  return {
    x: within(
      want.x,
      MOVE_MARGIN_PX - home.left,
      window.width - MOVE_MARGIN_PX - home.left - home.width,
    ),
    y: within(want.y, minTop - home.top, window.height - MOVE_MARGIN_PX - home.top - home.height),
  }
}

/** Where a panel with a `remember` name was left, while the window is open. */
const places = new Map<string, Offset>()

export interface MovableOptions {
  /** Off: nothing is bound (an inline dialog in the gallery). */
  readonly enabled?: boolean
  /** Opens again where it was left, until the window closes; without it, at its own place. */
  readonly remember?: string
  /** A non-modal panel stays under the toolbar, so Stop is never covered. */
  readonly belowToolbar?: boolean
}

export interface Movable {
  /** The element's `ref` (the same function every render: a new one would reset the place). */
  readonly attach: (el: HTMLElement | null) => void
  readonly onPointerDown: (e: React.PointerEvent) => void
  readonly onKeyDown: (e: React.KeyboardEvent) => void
}

/** The toolbar's height (3.25 rem) and a gap: where the jog overlay opens. */
const belowToolbarPx = () =>
  3.5 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)

export function useMovable({
  enabled = true,
  remember,
  belowToolbar = false,
}: MovableOptions = {}): Movable {
  const el = useRef<HTMLElement | null>(null)
  const offset = useRef<Offset>({ x: 0, y: 0 })
  const detach = useRef<(() => void) | undefined>(undefined)
  const endDrag = useRef<(() => void) | undefined>(undefined)

  const moveTo = useCallback(
    (want: Offset) => {
      const node = el.current
      if (node === null) return
      const r = node.getBoundingClientRect()
      const now = offset.current
      const next = clampOffset(
        want,
        { left: r.left - now.x, top: r.top - now.y, width: r.width, height: r.height },
        { width: window.innerWidth, height: window.innerHeight },
        belowToolbar ? belowToolbarPx() : MOVE_MARGIN_PX,
      )
      offset.current = next
      node.style.setProperty('translate', `${next.x}px ${next.y}px`)
      if (remember !== undefined) places.set(remember, next)
    },
    [belowToolbar, remember],
  )

  const attach = useCallback(
    (node: HTMLElement | null) => {
      endDrag.current?.()
      detach.current?.()
      detach.current = undefined
      el.current = node
      offset.current = { x: 0, y: 0 }
      if (node === null || !enabled) return
      const left = remember === undefined ? undefined : places.get(remember)
      if (left !== undefined) moveTo(left)
      // never moved: its own CSS places it, so a resize leaves it alone
      const keepInside = () => {
        if (offset.current.x !== 0 || offset.current.y !== 0) moveTo(offset.current)
      }
      window.addEventListener('resize', keepInside)
      const sizes =
        typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(keepInside)
      sizes?.observe(node)
      detach.current = () => {
        window.removeEventListener('resize', keepInside)
        sizes?.disconnect()
      }
    },
    [enabled, moveTo, remember],
  )
  useEffect(() => () => endDrag.current?.(), [])

  return useMemo(
    () => ({
      attach,
      onPointerDown: (e) => {
        const node = el.current
        const target = e.target
        // `contains`: React also bubbles the presses of a dialog opened from this one
        if (!enabled || e.button !== 0 || !(target instanceof Element) || !node?.contains(target))
          return
        const handle = target.closest<HTMLElement>('[data-move-handle]')
        if (handle === null || !node.contains(handle) || target.closest(CONTROLS) !== null) return
        endDrag.current?.()
        const from = { x: e.clientX - offset.current.x, y: e.clientY - offset.current.y }
        const id = e.pointerId
        // (jsdom has no pointer capture)
        handle.setPointerCapture?.(id)
        const move = (ev: PointerEvent) => {
          if (ev.pointerId === id) moveTo({ x: ev.clientX - from.x, y: ev.clientY - from.y })
        }
        const end = (ev?: PointerEvent) => {
          if (ev !== undefined && ev.pointerId !== id) return
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', end)
          window.removeEventListener('pointercancel', end)
          endDrag.current = undefined
        }
        endDrag.current = () => end()
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', end)
        window.addEventListener('pointercancel', end)
      },
      onKeyDown: (e) => {
        const by = KEYS[e.key]
        const target = e.target
        if (!enabled || by === undefined || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
          return
        // a list that reorders with the same keys took it; a field's steps stay the field's
        if (e.defaultPrevented || !(target instanceof Element) || !el.current?.contains(target))
          return
        if (target.closest('input, select, textarea, [contenteditable]') !== null) return
        e.preventDefault()
        e.stopPropagation()
        moveTo({ x: offset.current.x + by.x, y: offset.current.y + by.y })
      },
    }),
    [enabled, moveTo, attach],
  )
}

// Canvas zoom keys in the renderer (hardening DF335): Cmd/Ctrl + plus, minus and 0 zoom in, out
// and fit the canvas the pointer is over, else the one focus is in (the 3D view, the Shape
// Editor's flat view, the Plan drawing), instead of the interface. Each canvas registers with
// `useCanvasZoom`; the window tells main whether a canvas is the target, and main sends the keys
// back (src/main/canvas-zoom.ts) so the View menu's interface zoom does not run too. Without main
// (gallery, unit tests, input main does not see) the window reads the keys itself.
// Doc: docs/conventions/ui.md#canvas-zoom-df335
import { useEffect, useRef, type RefObject } from 'react'
import { canvasZoomKey, type CanvasZoom } from '../../../shared/canvas-zoom'
import type { PreloadApi } from '../../../shared/preload-api'
import { IS_MAC_WHEEL } from './wheel'

/** The zoom buttons' shortcut text (the keys work over the canvas, Cmd on macOS, Ctrl elsewhere). */
export const ZOOM_IN_SHORTCUT = IS_MAC_WHEEL ? '⌘+' : 'Ctrl++'
export const ZOOM_OUT_SHORTCUT = IS_MAC_WHEEL ? '⌘−' : 'Ctrl+−'

export interface CanvasZoomHandlers {
  zoom(direction: 1 | -1): void
  fit(): void
}

interface Entry {
  readonly el: HTMLElement
  readonly handlers: RefObject<CanvasZoomHandlers>
}

/** Canvases under the pointer, innermost last (a canvas may lie inside another's region). */
const hovered: Entry[] = []
let focused: Entry | null = null
let reported = false
let listening = false

const bridge = (): PreloadApi | undefined => (globalThis as { dfyom?: PreloadApi }).dfyom

/** The canvas the zoom keys act on: the innermost one under the pointer, else the focused one. */
function target(): Entry | null {
  return hovered[hovered.length - 1] ?? focused
}

function report(): void {
  const on = target() !== null
  if (on === reported) return
  reported = on
  bridge()?.canvas?.setZoomTarget(on)
}

/** Runs `zoom` on the target canvas; false when there is none. */
export function applyCanvasZoom(zoom: CanvasZoom): boolean {
  const t = target()?.handlers.current
  if (!t) return false
  if (zoom === 'fit') t.fit()
  else t.zoom(zoom === 'in' ? 1 : -1)
  return true
}

function onKeyDown(e: KeyboardEvent): void {
  const zoom = canvasZoomKey(
    {
      key: e.key,
      code: e.code,
      ctrl: e.ctrlKey,
      meta: e.metaKey,
      alt: e.altKey,
      shift: e.shiftKey,
    },
    IS_MAC_WHEEL,
  )
  if (zoom === undefined || target() === null) return
  e.preventDefault()
  e.stopPropagation()
  applyCanvasZoom(zoom)
}

function listen(): void {
  if (listening) return
  listening = true
  bridge()?.canvas?.onZoom((zoom) => applyCanvasZoom(zoom))
  document.addEventListener('keydown', onKeyDown, true)
}

/** Makes the element in `ref` a canvas the zoom keys act on while hovered or focused. */
export function useCanvasZoom(
  ref: RefObject<HTMLElement | null>,
  handlers: CanvasZoomHandlers,
): void {
  const latest = useRef(handlers)
  useEffect(() => {
    latest.current = handlers
  })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    listen()
    const entry: Entry = { el, handlers: latest }
    const leave = (): void => {
      const i = hovered.indexOf(entry)
      if (i >= 0) hovered.splice(i, 1)
    }
    const onEnter = (): void => {
      leave()
      hovered.push(entry)
      report()
    }
    const onLeave = (): void => {
      leave()
      report()
    }
    const onFocusIn = (): void => {
      focused = entry
      report()
    }
    const onFocusOut = (e: FocusEvent): void => {
      if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return
      if (focused === entry) focused = null
      report()
    }
    el.addEventListener('pointerenter', onEnter)
    el.addEventListener('pointerleave', onLeave)
    el.addEventListener('focusin', onFocusIn)
    el.addEventListener('focusout', onFocusOut)
    if (el.contains(document.activeElement)) onFocusIn()
    return () => {
      el.removeEventListener('pointerenter', onEnter)
      el.removeEventListener('pointerleave', onLeave)
      el.removeEventListener('focusin', onFocusIn)
      el.removeEventListener('focusout', onFocusOut)
      leave()
      if (focused === entry) focused = null
      report()
    }
  }, [ref])
}

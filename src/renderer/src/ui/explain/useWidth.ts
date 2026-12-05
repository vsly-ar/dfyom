// The width an explain view draws at: its slot's content width, followed with a ResizeObserver
// (cnc-code drew at a fixed 356 px; DFYOM's slots are as wide as their panel or dock pane,
// docs/conventions/info-tips.md#what-is-ported-and-what-is-rewritten). React only.
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Drawn when the box cannot be measured (jsdom, a hidden pane), px. */
export const FALLBACK_WIDTH = 320
/** Narrowest and widest an explain drawing is drawn, px. */
export const MIN_WIDTH = 200
export const MAX_WIDTH = 520

const clampWidth = (w: number): number => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(w)))

/** A ref for the view's box and its width (px), clamped to MIN_WIDTH…MAX_WIDTH. */
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(FALLBACK_WIDTH)
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    const read = (w: number) => {
      if (w > 0) setWidth(clampWidth(w))
    }
    read(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) read(e.contentRect.width)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

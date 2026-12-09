// Positions a sliding indicator (segmented thumb, mode underline) under the selected item; the
// CSS transition does the slide (--motion-slow / --motion-emphasis). Doc: docs/conventions/ui.md#motion
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'

/**
 * The selected item of a single-choice Radix ToggleGroup (role radio). Not `[data-state="on"]`: a
 * Tooltip trigger wrapping the item (asChild) puts its own data-state ("closed") on the same
 * button, so the selected item lost its "on" and the indicator went hidden (HL7, DF393).
 */
export const SELECTED_ITEM = '[aria-checked="true"]'

/**
 * Measures the element matching `selector` inside `root` whenever `key` changes or the root
 * resizes, and returns the indicator's style. `inset` shrinks it on both sides (px). Hidden
 * until the first measurement; the first placement and resizes jump, selection changes slide.
 * `rows`: the items wrap onto several rows (the hole types' card grid, DF181), so the indicator
 * also follows the item's top and height.
 */
export function useSlidingIndicator(
  root: RefObject<HTMLElement | null>,
  selector: string,
  key: unknown,
  inset = 0,
  rows = false,
): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  const placed = useRef(false)

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const measure = (jump: boolean): void => {
      const target = el.querySelector<HTMLElement>(selector)
      if (!target) {
        setStyle({ visibility: 'hidden' })
        placed.current = false
        return
      }
      setStyle({
        width: `${Math.max(0, target.offsetWidth - 2 * inset)}px`,
        ...(rows
          ? {
              top: 0,
              height: `${target.offsetHeight}px`,
              transform: `translate(${target.offsetLeft + inset}px, ${target.offsetTop}px)`,
            }
          : { transform: `translateX(${target.offsetLeft + inset}px)` }),
        ...(jump ? { transition: 'none' } : {}),
      })
      placed.current = true
    }
    measure(!placed.current)
    const ro = new ResizeObserver(() => measure(true))
    ro.observe(el)
    return () => ro.disconnect()
  }, [root, selector, key, inset, rows])

  // after a jump, re-enable the transition for the next selection change
  useLayoutEffect(() => {
    if (style.transition !== 'none') return
    const id = requestAnimationFrame(() => setStyle(({ transition: _t, ...rest }) => rest))
    return () => cancelAnimationFrame(id)
  }, [style])

  return style
}

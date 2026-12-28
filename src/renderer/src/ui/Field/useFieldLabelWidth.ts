// The label column of the fields inside a container, sized to its widest label (v0.7 PW11): at
// least the default 9.5 rem (152 px at the 16 px root, DF393), at most what leaves every input `MIN_INPUT` px, so a label stays on one
// line where the pane has the room instead of wrapping in a fixed column (HL5 known issue: the
// Plan dock's narrow panes). Sets `--field-label-width` on the container; a label still longer
// clips with "…" (Field's TruncatedText).
// Doc: docs/conventions/ui.md#field, docs/plans/proposal-plan-workbench.md#implementation-pw11
import { useCallback, useRef } from 'react'

/** The default label column (Field.module.css), in rem. */
export const LABEL_WIDTH_REM = 9.5
/** The default label column in px at the designed 16 px root (DF393). */
export const LABEL_WIDTH = LABEL_WIDTH_REM * 16
/** The narrowest input box a wider label column leaves (a 5-digit value, its unit and tag). */
export const MIN_INPUT = 112
/** The lock column and the two column gaps (Field.module.css). */
const LOCK_AND_GAPS = 20 + 2 * 6
/** The narrowest label column a wide control may leave (U9: the slope margin's four sides). */
export const MIN_LABEL = 96

/**
 * The label column for `fields` (each `[field, label, text]`): widest natural, capped. `input`:
 * a control that needs more than `MIN_INPUT` (a segmented control's options, DF896).
 */
export function labelWidth(
  fields: readonly {
    field: number
    label: number
    text: number
    textNatural: number
    input?: number | undefined
  }[],
  min = LABEL_WIDTH,
): number {
  if (fields.length === 0) return min
  const natural = Math.max(...fields.map((f) => f.label - f.text + f.textNatural))
  const room = Math.min(
    ...fields.map((f) => f.field - LOCK_AND_GAPS - Math.max(MIN_INPUT, f.input ?? 0)),
  )
  const column = Math.max(min, Math.min(natural, room))
  // U9: a control wider than the default column leaves (four segments or toggles) narrows the
  // labels below the default, down to MIN_LABEL, instead of running out of the pane
  const wide = Math.min(
    ...fields.flatMap((f) =>
      (f.input ?? 0) > MIN_INPUT ? [f.field - LOCK_AND_GAPS - f.input!] : [],
    ),
  )
  return Math.ceil(Math.min(column, Math.max(MIN_LABEL, wide)))
}

/**
 * A ref for the container of a field list whose label column fits its labels. `min`: the narrowest
 * column (px) of a roomier form (the Library window's editor); else the default.
 */
export function useFieldLabelWidth(min?: number): (el: HTMLElement | null) => void {
  const cleanup = useRef<(() => void) | undefined>(undefined)
  return useCallback(
    (el: HTMLElement | null) => {
      cleanup.current?.()
      cleanup.current = undefined
      if (el === null || typeof ResizeObserver === 'undefined') return
      let frame = 0
      const measure = () => {
        frame = 0
        const rows = [...el.querySelectorAll<HTMLElement>('[data-layout="row"]')].flatMap(
          (field) => {
            const label = field.querySelector<HTMLElement>(':scope > label')
            const text = label?.querySelector<HTMLElement>('[data-label-text]')
            // a field laid out label-above (the narrow-container rule) spans the row: not counted
            if (!label || !text || label.offsetWidth >= field.clientWidth - 1) return []
            // the clipping element is the text's own (TruncatedText's span), else the text box
            const clip = (text.firstElementChild as HTMLElement | null) ?? text
            // DF896: a segmented control keeps its options' width (it does not shrink): its column
            // must hold it, so a long label clips instead of pushing the options out of the pane
            // (its options' extent from its start: the root is their offset parent, 2 px padding);
            // U9: a ToggleSet's toggles alike (the slope margin's four sides)
            const options = field.querySelectorAll<HTMLElement>(
              ':scope > div > * > [role="radio"], :scope > div > [data-toggle-set] > button',
            )
            const last = options[options.length - 1]
            return [
              {
                field: field.clientWidth,
                label: label.offsetWidth,
                text: clip.offsetWidth,
                textNatural: clip.scrollWidth,
                input: last === undefined ? undefined : last.offsetLeft + last.offsetWidth + 2,
              },
            ]
          },
        )
        const root = parseFloat(getComputedStyle(el.ownerDocument.documentElement).fontSize) || 16
        const w = `${labelWidth(rows, min ?? LABEL_WIDTH_REM * root)}px`
        if (el.style.getPropertyValue('--field-label-width') === w) return
        el.style.setProperty('--field-label-width', w)
        // the new column changes what the labels measure (fonts, the (i) after a clipped text):
        // measure again until it holds, a few times at most
        if (++settle < 4) schedule()
      }
      let settle = 0
      const schedule = () => {
        if (frame === 0) frame = requestAnimationFrame(measure)
      }
      const changed = () => {
        settle = 0
        schedule()
      }
      const resize = new ResizeObserver(changed)
      resize.observe(el)
      const mutation = new MutationObserver(changed)
      mutation.observe(el, { childList: true, subtree: true, characterData: true })
      schedule()
      cleanup.current = () => {
        resize.disconnect()
        mutation.disconnect()
        cancelAnimationFrame(frame)
      }
    },
    [min],
  )
}

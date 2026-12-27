// Jog step picker (DF88): seven presets as a radio group (one tab stop, arrow keys move and
// choose) and an inline custom field as the eighth cell of one row (DF102: one line, scrolled
// sideways when the panel is narrower, the chosen cell kept in view; DF148: no scroll bar, the
// wheel scrolls it sideways) – no dialog, no popover. The step is in mm; presets and the field are in the project unit. A custom value
// is chosen when committed (Enter, leaving the field) or when the field is focused holding a
// valid value; an invalid one shows its reason in the caption row (reserved: nothing moves).
// DF1203: "1/2 D" and "1 D" after the presets, of the current tool's diameter.
// Doc: docs/conventions/ui.md#jog-position-and-probing-df88
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages } from '../../messages/run'
import {
  formatStep,
  fromMm,
  jogPresetOf,
  JOG_PRESETS,
  MAX_JOG_STEP_MM,
  toMm,
} from './machine-state'
import type { HotkeyMarks } from '../../shell/app-hotkeys'
import { Tooltip } from '../../ui'
import styles from './JogStepPicker.module.css'

const m = runMessages.navigator

export interface JogStepPickerProps {
  units: UnitSystem
  /** The chosen step (mm). */
  step: number
  /** The custom field's value (mm), if one was entered. */
  custom: number | undefined
  onStep: (stepMm: number) => void
  onCustom: (stepMm: number) => void
  /** DF1203: the current tool's diameter (mm): the steps "1/2 D" and "1 D"; off when not known. */
  toolDiameter?: number | undefined
  disabled?: boolean
  /** DF1477: the keys of the next smaller and larger preset. */
  keys?: StepKeys | undefined
}

/** DF1477: the hotkeys Jog step smaller and Jog step larger. */
export interface StepKeys {
  readonly down: HotkeyMarks
  readonly up: HotkeyMarks
}

/** DF1203: the steps of the tool's diameter (their share of it). */
const TOOL_STEPS = [
  ['half', 0.5],
  ['full', 1],
] as const

/** A cell of the radio group: a preset, or a share of the tool's diameter (`mm` undefined: off). */
interface StepCell {
  readonly key: string
  readonly text: string
  readonly name: string
  readonly mm: number | undefined
}

/** A field text as a step (mm), if valid: a positive number up to `MAX_JOG_STEP_MM`. */
export function parseCustomStep(text: string, units: UnitSystem): number | undefined {
  const t = text.trim().replace(',', '.')
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return undefined
  const mm = toMm(Number(t), units)
  return mm > 0 && mm <= MAX_JOG_STEP_MM + 1e-9 ? mm : undefined
}

export function JogStepPicker({
  units,
  step,
  custom,
  onStep,
  onCustom,
  toolDiameter,
  disabled = false,
  keys,
}: JogStepPickerProps): React.JSX.Element {
  const presets = JOG_PRESETS[units]
  const unit = runMessages.dro.units[units]
  const preset = jogPresetOf(step, units)
  const ladder = presets.map((p): StepCell => {
    const text = formatStep(p)
    return {
      key: text,
      text: text.replace(/^0\./, '.'),
      name: m.stepPreset(text, unit),
      mm: toMm(p, units),
    }
  })
  const ofTool = TOOL_STEPS.map(([key, share]): StepCell => {
    const text = m.stepTool[key]
    const mm = toolDiameter === undefined ? undefined : toolDiameter * share
    return {
      key,
      text,
      name:
        mm === undefined
          ? m.stepToolUnknown(text)
          : m.stepToolValue(text, formatStep(fromMm(mm, units)), unit),
      mm,
    }
  })
  const cells = [...ladder, ...ofTool]
  // the preset's cell; else the tool's, of the same length; else (−1) the custom field: a custom
  // step, one from the other unit, or one of a tool no longer in the spindle
  const chosenIndex =
    preset === undefined
      ? cells.findIndex((c) => c.mm !== undefined && Math.abs(c.mm - step) <= c.mm * 1e-9)
      : presets.indexOf(preset)
  // DF1477: the presets beside the step, which its keys press (none past the ends)
  const smaller = ladder.findLastIndex((c) => c.mm! < step * (1 - 1e-9))
  const larger = ladder.findIndex((c) => c.mm! > step * (1 + 1e-9))
  const customMm = chosenIndex < 0 ? step : custom
  const shown = (mm: number | undefined) => (mm === undefined ? '' : formatStep(fromMm(mm, units)))
  // the text being typed; undefined = the custom value as stored
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const text = draft ?? shown(customMm)
  const [invalid, setInvalid] = useState(false)
  const radios = useRef<(HTMLButtonElement | null)[]>([])
  const row = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const captionId = useId()

  const commit = () => {
    if (text.trim() === '') {
      setInvalid(false)
      setDraft(undefined)
      return
    }
    const mm = parseCustomStep(text, units)
    setInvalid(mm === undefined)
    if (mm !== undefined) {
      setDraft(undefined)
      onCustom(mm)
    }
  }
  const onRadioKey = (e: React.KeyboardEvent, i: number) => {
    const delta =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0
    if (delta === 0) return
    e.preventDefault()
    let next = i
    do next = (next + delta + cells.length) % cells.length
    while (cells[next]!.mm === undefined)
    onStep(cells[next]!.mm!)
    radios.current[next]?.focus()
  }
  const tabStop = Math.max(0, chosenIndex)
  // DF102: the chosen cell stays in view in the scrolled row (sideways only: the panel never moves)
  const [more, setMore] = useState<{ start: boolean; end: boolean }>({ start: false, end: false })
  const measure = () => {
    if (row.current === null) return
    const next = hiddenEdges(row.current)
    setMore((m) => (m.start === next.start && m.end === next.end ? m : next))
  }
  useLayoutEffect(() => {
    const el = chosenIndex < 0 ? field.current : radios.current[chosenIndex]
    if (row.current !== null && el != null) keepInView(row.current, el)
    measure()
  }, [chosenIndex])
  // the edge with cells out of view fades (the scroll bar may be hidden until scrolled, macOS)
  useEffect(() => {
    const el = row.current
    if (el === null) return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    // DF148: no scroll bar, so a plain mouse wheel scrolls the row sideways (not the panel) while
    // the row can still move that way; non-passive to keep the panel still
    const wheel = (e: WheelEvent) => {
      if (e.deltaX !== 0 || e.deltaY === 0) return
      const max = el.scrollWidth - el.clientWidth
      if (max <= 0 || (e.deltaY < 0 ? el.scrollLeft <= 0 : el.scrollLeft >= max)) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', wheel)
    }
  }, [])

  const cell = (c: StepCell, i: number) => {
    const checked = i === chosenIndex
    const key = i === smaller ? keys?.down : i === larger ? keys?.up : undefined
    const button = (
      <button
        ref={(el) => {
          radios.current[i] = el
        }}
        type="button"
        role="radio"
        aria-checked={checked}
        aria-label={c.name}
        tabIndex={i === tabStop ? 0 : -1}
        disabled={disabled || c.mm === undefined}
        className={styles['cell']}
        data-state={checked ? 'on' : 'off'}
        onClick={() => {
          if (c.mm !== undefined) onStep(c.mm)
        }}
        onKeyDown={(e) => onRadioKey(e, i)}
        {...key?.attrs}
      >
        {c.text}
      </button>
    )
    return (
      <Tooltip
        key={c.key}
        content={c.name}
        side="top"
        {...(key === undefined ? {} : { shortcut: key.shortcut })}
      >
        {button}
      </Tooltip>
    )
  }

  return (
    <div className={styles['root']} role="group" aria-labelledby={captionId}>
      <div className={styles['caption']}>
        <span id={captionId}>
          <span aria-hidden="true">
            {m.stepCaption} · {unit}
          </span>
          <span className={styles['srOnly']}>{m.step}</span>
        </span>
        {/* role="status", not an aria-live attribute: Radix's modal hiding (aria-hidden) keeps every
            [aria-live] element's ancestors exposed, which would leave the navigator readable
            behind a tool-change dialog */}
        <span id={errorId} className={styles['error']} role="status">
          {invalid ? m.customInvalid(formatStep(fromMm(MAX_JOG_STEP_MM, units)), unit) : null}
        </span>
      </div>
      <div
        ref={row}
        className={styles['grid']}
        data-jog-steps=""
        data-more={more.start ? (more.end ? 'both' : 'start') : more.end ? 'end' : undefined}
        onScroll={measure}
      >
        <div role="radiogroup" aria-label={m.stepPresets} className={styles['presets']}>
          <div className={styles['ladder']}>{ladder.map((c, i) => cell(c, i))}</div>
          <div className={styles['toolSteps']}>
            {ofTool.map((c, i) => cell(c, ladder.length + i))}
          </div>
        </div>
        <input
          ref={field}
          type="text"
          inputMode="decimal"
          className={styles['custom']}
          aria-label={`${m.customStep} (${unit})`}
          placeholder={m.customPlaceholder}
          data-state={chosenIndex < 0 ? 'on' : 'off'}
          aria-invalid={invalid || undefined}
          {...(invalid ? { 'aria-describedby': errorId } : {})}
          disabled={disabled}
          value={text}
          onFocus={() => {
            const mm = parseCustomStep(text, units)
            if (mm !== undefined && chosenIndex >= 0) onCustom(mm)
          }}
          onChange={(e) => {
            setDraft(e.target.value)
            setInvalid(false)
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            } else if (e.key === 'Escape' && draft !== undefined) {
              // the typed text goes back, the dialog around stays open
              e.stopPropagation()
              setDraft(undefined)
              setInvalid(false)
            }
          }}
        />
      </div>
    </div>
  )
}

/** Scrolls `row` sideways just enough to show `el` (its offset parent) with the row's padding. */
export function keepInView(row: HTMLElement, el: HTMLElement): void {
  const pad = 2
  const start = el.offsetLeft - pad
  const end = el.offsetLeft + el.offsetWidth + pad
  if (start < row.scrollLeft) row.scrollLeft = start
  else if (end > row.scrollLeft + row.clientWidth) row.scrollLeft = end - row.clientWidth
}

/** Which ends of the scrolled row have cells (partly) out of view. */
export function hiddenEdges(row: HTMLElement): { start: boolean; end: boolean } {
  return {
    start: row.scrollLeft > 1,
    end: row.scrollLeft + row.clientWidth < row.scrollWidth - 1,
  }
}

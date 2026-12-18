// Slider: one value on a track; arrows move one step, Page Up/Down and Shift+arrows ten. A
// `limit` below `max` keeps the thumb at or under it and hatches the track past it, a `floor`
// above `min` likewise below it (the reason is the caller's, through `aria-describedby`). `marks` are ticks (e.g. 100 %);
// `majorMarks` taller ticks with a notch and a tooltip each (Plan simulation's tool changes, SV2).
// Doc: docs/conventions/ui.md#components (Slider; never the only way to enter a quantity)
import { Slider as RadixSlider } from 'radix-ui'
import type { Ref } from 'react'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './Slider.module.css'

/** A taller tick with a notch over the track and its tooltip ("T2 · Flat 6"). */
export interface SliderMajorMark {
  readonly value: number
  readonly label: string
}

export interface SliderProps {
  /** Accessible name of the thumb. */
  label: string
  min: number
  max: number
  step?: number
  value: number
  /** While dragging or per key press. */
  onValueChange: (value: number) => void
  /** At the end of a drag or a key press. */
  onValueCommit?: (value: number) => void
  /** Highest value that can be reached (≤ `max`); the track past it is hatched. */
  limit?: number | undefined
  /** Lowest value that can be reached (≥ `min`); the track below it is hatched. */
  floor?: number | undefined
  /** Values marked with a tick on the track. */
  marks?: readonly number[]
  /** Taller ticks with a notch above the track, each with its tooltip (not spoken: decoration). */
  majorMarks?: readonly SliderMajorMark[]
  /** Spoken value, e.g. "120 %, 1440 mm/min". */
  valueText?: (value: number) => string
  disabled?: boolean
  'aria-describedby'?: string | undefined
  /**
   * `run`: Run mode's 44 px target (decision 9; UI audit 2026-12-08 #5, DF383): a 44 px tall root
   * (the track's hit area) and a 24 px thumb, in px so it holds at any root font.
   */
  size?: 'md' | 'run'
  /** Layout only; appended to the root's class. */
  className?: string | undefined
  ref?: Ref<HTMLSpanElement>
}

export function Slider({
  label,
  min,
  max,
  step = 1,
  value,
  onValueChange,
  onValueCommit,
  limit,
  floor,
  marks = [],
  majorMarks = [],
  valueText,
  disabled = false,
  'aria-describedby': describedBy,
  size = 'md',
  className,
  ref,
}: SliderProps): React.JSX.Element {
  const top = limit === undefined ? max : Math.max(min, Math.min(max, limit))
  const bottom = floor === undefined ? min : Math.max(min, Math.min(top, floor))
  const clamp = (v: number) => Math.max(bottom, Math.min(top, v))
  const at = (v: number) => `${((v - min) / (max - min)) * 100}%`
  const shown = Math.max(min, Math.min(max, value))
  return (
    <RadixSlider.Root
      ref={ref}
      className={[styles['root'], className].filter(Boolean).join(' ')}
      data-size={size === 'run' ? 'run' : undefined}
      min={min}
      max={max}
      step={step}
      value={[shown]}
      disabled={disabled}
      onValueChange={([v]) => {
        if (v !== undefined) onValueChange(clamp(v))
      }}
      {...(onValueCommit === undefined
        ? {}
        : {
            onValueCommit: ([v]: number[]) => {
              if (v !== undefined) onValueCommit(clamp(v))
            },
          })}
    >
      <RadixSlider.Track className={styles['track']}>
        {top < max ? (
          <span
            className={styles['beyond']}
            data-testid="slider-beyond"
            style={{ left: at(top), right: 0 }}
          />
        ) : null}
        {bottom > min ? (
          <span
            className={styles['beyond']}
            data-testid="slider-below"
            style={{ left: 0, right: `${((max - bottom) / (max - min)) * 100}%` }}
          />
        ) : null}
        {marks.map((v) => (
          <span key={v} className={styles['mark']} style={{ left: at(v) }} aria-hidden="true" />
        ))}
        <RadixSlider.Range className={styles['range']} />
      </RadixSlider.Track>
      {majorMarks.map((mk) => (
        <Tooltip key={mk.value} content={mk.label} side="top">
          <span
            className={styles['major']}
            style={{ left: at(mk.value) }}
            data-slider-major=""
            aria-hidden="true"
          />
        </Tooltip>
      ))}
      <RadixSlider.Thumb
        className={styles['thumb']}
        aria-label={label}
        {...(valueText === undefined ? {} : { 'aria-valuetext': valueText(shown) })}
        {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
      />
    </RadixSlider.Root>
  )
}

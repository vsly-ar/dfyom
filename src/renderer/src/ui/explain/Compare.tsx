// Adopted from cnc-code `src/ui/explain/Compare.tsx` (port: the structure as-is; styles from
// tokens). One small picture per option of a choice, for a `compare` view: the current one
// highlighted, a click picks one. React only. Doc: docs/conventions/info-tips.md#view-kinds
import type { ReactNode } from 'react'
import styles from './explain.module.css'

export function Compare<T extends string>(props: {
  /** The choice's name (its accessible name). */
  label: string
  value: T
  /** `disabled`: shown greyed, can't be picked (an option the current settings rule out). */
  options: readonly { value: T; label: string; picture: ReactNode; disabled?: boolean }[]
  onPick(v: T): void
  /** One option per row (an option is a line of text) instead of side by side. */
  rows?: boolean
}): React.JSX.Element {
  return (
    <div
      className={styles['compare']}
      data-rows={props.rows === true || undefined}
      role="radiogroup"
      aria-label={props.label}
    >
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === props.value}
          disabled={o.disabled}
          onClick={() => props.onPick(o.value)}
        >
          {props.rows === true && <span>{o.label}</span>}
          {o.picture}
          {props.rows !== true && <span>{o.label}</span>}
        </button>
      ))}
    </div>
  )
}

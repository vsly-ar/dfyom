// FieldInput: the plain input box of a Field (mono, tabular digits, or the UI face for names, muted unit suffix, the Field's
// provenance tag after it since PW11, `field-tag.tsx`). Nothing else sits in the box since DF9 (the adjust panel opens under the field on focus), so Tab goes
// from field to field. QuantityInput (task 3.4) adds parsing, echo, steppers and the panel.
// Doc: docs/conventions/ui.md#field, #quantity-and-expression-input
import { useRef, type InputHTMLAttributes, type MouseEvent, type ReactNode, type Ref } from 'react'
import styles from './Field.module.css'
import { FieldTag } from './field-tag'

export interface FieldInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> {
  /** Muted unit suffix of a bare number ("mm"). */
  unit?: string
  /**
   * Decoration drawn over the text, aligned with it (same font, `aria-hidden`): QuantityInput's
   * error underline and the muted computed value after the source.
   */
  overlay?: ReactNode
  /**
   * `text`: a name or other words, set in the UI face; mono (the default) is for quantities and
   * expressions only (ui.md § Type; UI audit 2026-12-08 #11, DF388).
   */
  face?: 'mono' | 'text'
  /**
   * A click that brings the focus selects the whole value (DF1192). Default: a field of one number,
   * that is one with a `unit`, a numeric `inputMode` or a quantity box.
   */
  selectOnClick?: boolean
  /** Layout only; appended to the box's class. */
  className?: string | undefined
  ref?: Ref<HTMLInputElement>
}

export function FieldInput({
  unit,
  overlay,
  face = 'mono',
  className,
  type = 'text',
  selectOnClick,
  onMouseDown,
  onMouseUp,
  ...rest
}: FieldInputProps): React.JSX.Element {
  // DF1192: a click into a value selects it, as Tab does, so typing or a paste replaces it (at the
  // caret "101 + 3.11 mm" pasted into "8" read "8101 + 3.11 mm"); a second click places the caret,
  // a drag selects its part. Names and lists keep the plain click.
  const oneValue =
    selectOnClick ??
    (unit !== undefined ||
      rest.role === 'combobox' ||
      /^(decimal|numeric)$/.test(rest.inputMode ?? ''))
  const arriving = useRef(false)
  const input = (
    <input
      {...rest}
      type={type}
      className={styles['input']}
      spellCheck={false}
      onMouseDown={(e: MouseEvent<HTMLInputElement>) => {
        arriving.current = oneValue && e.button === 0 && document.activeElement !== e.currentTarget
        onMouseDown?.(e)
      }}
      onMouseUp={(e: MouseEvent<HTMLInputElement>) => {
        const el = e.currentTarget
        if (arriving.current && el.selectionStart === el.selectionEnd) el.select()
        arriving.current = false
        onMouseUp?.(e)
      }}
    />
  )
  return (
    <span
      className={[styles['box'], className].filter(Boolean).join(' ')}
      data-invalid={rest['aria-invalid'] === true || rest['aria-invalid'] === 'true' || undefined}
      data-readonly={rest.readOnly || undefined}
      data-face={face === 'text' ? 'text' : undefined}
    >
      {overlay === undefined ? (
        input
      ) : (
        <span className={styles['slot']}>
          {input}
          <span className={styles['overlay']} aria-hidden="true">
            {overlay}
          </span>
        </span>
      )}
      {unit ? (
        <span className={styles['unit']} aria-hidden="true">
          {unit}
        </span>
      ) : null}
      {/* PW11: its Field's provenance tag, after the unit */}
      <FieldTag />
    </span>
  )
}

// Building blocks of the library forms (ToolFields, MachineFields, StockFields): fields beside
// an aside, a quantity field over a stored quantity DTO (shown in the window's unit system, L5), the name
// and notes fields. Doc: docs/conventions/ui-library-window.md#layout
import { createContext, useContext, type ReactNode } from 'react'
import type { UnitSystem } from '../../../core/project/document'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import type { QuantityKind } from '../../../core/quantity/units'
import { libraryMessages } from '../messages/library'
import {
  Field,
  FieldIcon,
  FieldInput,
  Icon,
  IconButton,
  InspectorGroup,
  Menu,
  QuantityInput,
  type FieldIconName,
  type FieldMessage,
  type StepKind,
} from '../ui'
import type { TipContent } from '../ui/info/help-tip'
import { displayQuantity, libraryUnit, type QDto } from './form'
import styles from './LibraryForm.module.css'

/** What every library form component gets. */
export interface FormProps<V> {
  readonly values: V
  readonly onChange: (next: V) => void
  readonly units: UnitSystem
  /** The issues at a field (dotted path below the values) as field messages. */
  readonly messages: (field: string) => FieldMessage[]
  /**
   * `quick`: the fields the add dialogs need (v0.1); `full`: every field (Library window); `run`:
   * a machine's fields Run uses (v0.5 RV2, Run's "Machine settings" dock tab).
   */
  readonly variant: 'quick' | 'full' | 'run'
  /** Focus entered a field (the tool drawing highlights its dimension). */
  readonly onFocusField?: ((field: string | undefined) => void) | undefined
}

/**
 * The fields beside an aside in wide containers (the tool drawing); stacked in narrow ones. The
 * group around it is the shared `InspectorGroup` (DF110).
 */
export function WithAside({
  aside,
  children,
}: {
  aside: ReactNode
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className={styles['withAside']}>
      <div className={styles['fields']}>{children}</div>
      <div className={styles['aside']}>{aside}</div>
    </div>
  )
}

/** A field that reports focus by its key (the drawing's highlighted dimension). */
export function Focusable({
  field,
  onFocusField,
  children,
}: {
  field: string
  onFocusField?: ((field: string | undefined) => void) | undefined
  children: ReactNode
}): React.JSX.Element {
  if (onFocusField === undefined) return <>{children}</>
  return (
    <div
      className={styles['focusable']}
      onFocus={() => onFocusField(field)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onFocusField(undefined)
      }}
    >
      {children}
    </div>
  )
}

/**
 * DF354: where a library form's quantity fields report a typed value that does not read (the
 * Library window's store; none in the add dialogs).
 */
export const InvalidFieldContext = createContext<
  ((field: string, invalid: boolean) => void) | undefined
>(undefined)

export function QuantityField<K extends QuantityKind>({
  field,
  label,
  kind,
  value,
  units,
  icon,
  messages,
  info,
  code,
  stepKind,
  stepMax,
  optional = false,
  placeholder,
  readOnly = false,
  onChange,
  onFocusField,
}: {
  field: string
  label: string
  kind: K
  value: QuantityDTO | undefined
  units: UnitSystem
  icon: FieldIconName
  messages: (field: string) => FieldMessage[]
  /** Static explanation: the (i) tip on the title row (inspector-layout.md § Info tips); a help tip (DF229). */
  info?: TipContent | undefined
  /** DF229 (HL2): the GRBL settings it mirrors, the label's `$N` chip. */
  code?: number | undefined
  /** What the field measures, for its adjust steps (inspector-layout.md § Step kinds). */
  stepKind: StepKind
  /** The field's maximum (count fields): the step ladder stops at half of it. */
  stepMax?: number
  /** Emptying it removes the value (an optional library field). */
  optional?: boolean
  /** Shown while empty (an optional field: what empty means, "0: pointed"). */
  placeholder?: string | undefined
  /** Shown, not editable (a built-in workholding device, WL3). */
  readOnly?: boolean
  onChange: (value: QDto<K> | undefined) => void
  onFocusField?: ((field: string | undefined) => void) | undefined
}): React.JSX.Element {
  const reportInvalid = useContext(InvalidFieldContext)
  const common = {
    readOnly,
    label,
    kind,
    defaultUnit: libraryUnit(kind, units),
    value: displayQuantity(value, units),
    illustration: <FieldIcon name={icon} />,
    messages: messages(field),
    stepKind,
    stepKey: `library.${field}`,
    ...(stepMax !== undefined ? { stepMax } : {}),
    ...(info !== undefined ? { info } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(placeholder !== undefined ? { placeholder } : {}),
    ...(reportInvalid === undefined
      ? {}
      : { onInvalidChange: (bad: boolean) => reportInvalid(field, bad) }),
  }
  return (
    <Focusable field={field} onFocusField={onFocusField}>
      {optional ? (
        <QuantityInput
          {...common}
          optional
          onCommit={(q) => onChange(q?.toDTO() as QDto<K> | undefined)}
        />
      ) : (
        <QuantityInput {...common} onCommit={(q) => onChange(q.toDTO() as QDto<K>)} />
      )}
    </Focusable>
  )
}

export function NameField({
  value,
  onChange,
  messages,
  label = libraryMessages.name,
  readOnly = false,
  suggestions = [],
}: {
  value: string
  onChange: (name: string) => void
  messages: FieldMessage[]
  label?: string
  readOnly?: boolean
  /** DF1530: names a button at the field's end offers. */
  suggestions?: readonly string[]
}): React.JSX.Element {
  const field = (
    <Field label={label} messages={messages} readOnly={readOnly}>
      <FieldInput
        face="text"
        value={value}
        maxLength={120}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  )
  if (suggestions.length === 0) return field
  const suggest = libraryMessages.stock.suggestNames
  return (
    <div className={styles['nameRow']}>
      {field}
      <Menu
        label={suggest}
        align="end"
        items={suggestions.map((name) => ({ label: name, onSelect: () => onChange(name) }))}
      >
        <IconButton label={suggest} icon={<Icon name="chevron-down" />} />
      </Menu>
    </div>
  )
}

export function NotesField({
  value,
  onChange,
  messages,
  readOnly = false,
}: {
  value: string | undefined
  onChange: (notes: string | undefined) => void
  messages: FieldMessage[]
  readOnly?: boolean
}): React.JSX.Element {
  return (
    <Field
      label={libraryMessages.notes}
      messages={messages}
      info={libraryMessages.notesHint}
      readOnly={readOnly}
    >
      <textarea
        className={styles['notes']}
        readOnly={readOnly}
        rows={4}
        maxLength={4000}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      />
    </Field>
  )
}

/**
 * The Notes accordion of the machine and stock forms (DF110): closed by default with the first
 * line as its summary, open while the notes have an issue; remembered per item kind.
 */
export function NotesGroup({
  kind,
  value,
  onChange,
  messages,
}: {
  kind: 'machine' | 'stock'
  value: string | undefined
  onChange: (notes: string | undefined) => void
  messages: FieldMessage[]
}): React.JSX.Element {
  const w = libraryMessages.window
  const problem = messages.some((x) => x.severity === 'error')
  return (
    <InspectorGroup
      title={w.groups.notes}
      collapsible
      rememberKey={`library.${kind}.notes`}
      forceOpen={problem}
      summary={w.notesSummary(value)}
      severity={problem ? 'error' : undefined}
    >
      <NotesField value={value} messages={messages} onChange={onChange} />
    </InspectorGroup>
  )
}

/** A fixed value shown as read-only text in the field grid (controller, tool changer). */
export function FixedField({
  label,
  value,
  info,
}: {
  label: string
  value: string
  /** The field's (i) tip (RL10: the explanation of a short value); a help tip (DF229). */
  info?: TipContent | undefined
}): React.JSX.Element {
  return (
    <Field label={label} readOnly {...(info === undefined ? {} : { info })}>
      <FieldInput value={value} readOnly />
    </Field>
  )
}

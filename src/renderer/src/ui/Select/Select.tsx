// Select: one value from a list (strategy, tool). Looks like a Field input in the UI font with a
// chevron; the list is a raised menu, optionally in labelled groups (`on` by face direction),
// options optionally with a second line (`description`: a tool's reasons, F5). `muted` shows a
// value that is about to change (the tool field's "Chosen again on Apply"). `onHighlight` reports
// the option under the pointer or keyboard focus while the list is open (the `On` list highlights
// that surface in the viewport, DF118 follow-up), and `null` when none is or the list closes.
// Doc: docs/conventions/ui.md#inventory-v01, #design-and-plan-controls-v02
import { Icon } from '../icons/Icon'
import { Select as RadixSelect } from 'radix-ui'
import { useId, useState, type Ref } from 'react'
import { usePortalContainer } from '../UiProvider/UiProvider'
import { FieldTag } from '../Field/field-tag'
import styles from './Select.module.css'

export interface SelectOption<V extends string> {
  value: V
  label: string
  disabled?: boolean
  /** Group heading; options with the same group are listed together, in order of first use. */
  group?: string
  /** A second, smaller line in the list (not in the trigger); the option's accessible description. */
  description?: string
  /** A small picture before the label in the list (a shape's mini outline), never in the trigger. */
  icon?: React.ReactNode
}

/** Options by group, in order of first appearance (ungrouped ones under `undefined`). */
export function groupOptions<O extends { group?: string }>(
  options: readonly O[],
): { group: string | undefined; options: O[] }[] {
  const groups: { group: string | undefined; options: O[] }[] = []
  for (const o of options) {
    const g = groups.find((x) => x.group === o.group)
    if (g) g.options.push(o)
    else groups.push({ group: o.group, options: [o] })
  }
  return groups
}

/** Options a closed list keeps mounted, so typing on the closed control still finds one. */
const MOUNTED_MAX = 60

export interface SelectProps<V extends string> {
  options: readonly SelectOption<V>[]
  value?: V
  defaultValue?: V
  onValueChange?: (value: V) => void
  /** The list opened or closed (e.g. to re-read options that change outside the document). */
  onOpenChange?: (open: boolean) => void
  /**
   * The highlighted option (pointer or keyboard) while the list is open; `null` when the pointer
   * leaves the options or the list closes.
   */
  onHighlight?: (value: V | null) => void
  placeholder?: string
  /** Accessible name when no `<label>` points at it (a Field provides one via `id`). */
  'aria-label'?: string
  id?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  disabled?: boolean
  /** The value shows muted (it is about to change); still operable. */
  muted?: boolean
  /** A decorative icon before the value in the trigger (the tool field's tool type). */
  valueIcon?: React.ReactNode
  /** Layout only; appended to the trigger's class. */
  className?: string | undefined
  ref?: Ref<HTMLButtonElement>
}

function itemOf<V extends string>(onHighlight: ((value: V | null) => void) | undefined) {
  return (o: SelectOption<V>): React.JSX.Element => (
    <SelectItem key={o.value} option={o} onHighlight={onHighlight} />
  )
}

function SelectItem<V extends string>({
  option: o,
  onHighlight,
}: {
  option: SelectOption<V>
  onHighlight: ((value: V | null) => void) | undefined
}): React.JSX.Element {
  const id = useId()
  return (
    <RadixSelect.Item
      value={o.value}
      // Radix focuses the highlighted item (pointer move and arrow keys)
      {...(onHighlight === undefined
        ? {}
        : {
            onFocus: () => onHighlight(o.value),
            onBlur: (e: React.FocusEvent) => {
              // moving to the next option reports that one, without a null in between
              if ((e.relatedTarget as Element | null)?.getAttribute('role') !== 'option')
                onHighlight(null)
            },
          })}
      disabled={o.disabled ?? false}
      className={styles['item']}
      data-described={o.description !== undefined || undefined}
      data-icon={o.icon !== undefined || undefined}
      {...(o.description !== undefined ? { 'aria-describedby': id } : {})}
    >
      {o.icon !== undefined ? (
        <span className={styles['optionIcon']} aria-hidden="true">
          {o.icon}
        </span>
      ) : null}
      <ItemBody option={o} id={id} />
      <RadixSelect.ItemIndicator className={styles['indicator']}>
        <Icon name="check" />
      </RadixSelect.ItemIndicator>
    </RadixSelect.Item>
  )
}

/** The label and the optional description; wrapped in a column beside an icon. */
function ItemBody<V extends string>({
  option: o,
  id,
}: {
  option: SelectOption<V>
  id: string
}): React.JSX.Element {
  const body = (
    <>
      <RadixSelect.ItemText>{o.label}</RadixSelect.ItemText>
      {o.description !== undefined ? (
        <span id={id} className={styles['description']}>
          {o.description}
        </span>
      ) : null}
    </>
  )
  return o.icon === undefined ? body : <span className={styles['optionText']}>{body}</span>
}

/**
 * DF1537: Radix gives the focus back to the control in a timer after the list has closed. A field
 * taken up in between keeps it: else the next Enter there opened the list again. (A dialog's own
 * frame, which takes the focus when the list goes, is no field: `tabIndex` −1, as the body's.)
 */
function keepMovedFocus(e: Event): void {
  if (document.activeElement instanceof HTMLElement && document.activeElement.tabIndex >= 0)
    e.preventDefault()
}

export function Select<V extends string>({
  options,
  value,
  defaultValue,
  onValueChange,
  onOpenChange,
  onHighlight,
  placeholder,
  disabled = false,
  muted = false,
  valueIcon,
  className,
  ref,
  ...aria
}: SelectProps<V>): React.JSX.Element {
  const container = usePortalContainer()
  const item = itemOf(onHighlight)
  // Radix mounts a closed list too (for the value's text): hundreds of a line-art drawing's shapes
  // with their previews are mounted when it opens, closed only the value (DF1364)
  const [open, setOpen] = useState(false)
  const lazy = !open && options.length > MOUNTED_MAX && value !== undefined
  const mounted = lazy ? options.filter((o) => o.value === value) : options
  return (
    <RadixSelect.Root
      {...(value !== undefined ? { value } : {})}
      {...(defaultValue !== undefined ? { defaultValue } : {})}
      {...(onValueChange ? { onValueChange: (v: string) => onValueChange(v as V) } : {})}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) onHighlight?.(null)
        onOpenChange?.(next)
      }}
      disabled={disabled}
    >
      <RadixSelect.Trigger
        {...aria}
        ref={ref}
        data-muted={muted || undefined}
        className={[styles['trigger'], className].filter(Boolean).join(' ')}
      >
        {valueIcon !== undefined ? (
          <span className={styles['valueIcon']} aria-hidden="true">
            {valueIcon}
          </span>
        ) : null}
        <span className={styles['value']}>
          <RadixSelect.Value {...(placeholder ? { placeholder } : {})} />
        </span>
        {/* PW11: its Field's provenance tag, before the chevron (field-tag.tsx) */}
        <FieldTag />
        <RadixSelect.Icon className={styles['chevron']}>
          <Icon name="chevron-down" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal container={container}>
        <RadixSelect.Content
          className={styles['content']}
          position="popper"
          sideOffset={4}
          onCloseAutoFocus={keepMovedFocus}
        >
          <RadixSelect.Viewport className={styles['viewport']}>
            {groupOptions(mounted).map((g, i) =>
              g.group === undefined && i === 0 ? (
                g.options.map(item)
              ) : g.group === undefined ? (
                // DF492: ungrouped options after a group (actions such as "New shape…") sit
                // apart under a rule, with no heading
                <RadixSelect.Group key={`${i}:`} className={styles['group']}>
                  {g.options.map(item)}
                </RadixSelect.Group>
              ) : (
                <RadixSelect.Group key={`${i}:${g.group}`} className={styles['group']}>
                  <RadixSelect.Label className={styles['label']}>{g.group}</RadixSelect.Label>
                  {g.options.map(item)}
                </RadixSelect.Group>
              ),
            )}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  )
}

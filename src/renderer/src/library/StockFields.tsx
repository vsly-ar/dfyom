// The stock form of the Library window's editor (library.md#stock): name (suggested from the sizes and material, DF1530), the block's length,
// width and thickness or the bar's diameter, the material name and class, notes (a closed accordion, DF110). The stock
// setup in design mode keeps its own short form.
// Docs: docs/conventions/ui-library-window.md#layout, docs/conventions/inspector-layout.md
import { MATERIAL_CLASSES } from '../../../core/library/item'
import { FLATNESS_UNKNOWN } from '../../../core/library/stock.dto'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import { libraryMessages } from '../messages/library'
import { Field, FieldInput, InspectorGroup, Select } from '../ui'
import { formOf, stockNames, withShape, type StockDraft } from './form'
import { FormField } from './FormField'
import { FlatnessField } from './FlatnessField'
import { ShapeField } from './ShapeField'
import { NameField, NotesGroup, QuantityField, type FormProps } from './fields'

const m = libraryMessages.stock
const g = libraryMessages.window.groups

export const STOCK_FIELDS: readonly string[] = [
  'name',
  'shape',
  'form',
  'length',
  'width',
  'thickness',
  'diameter',
  'flatness',
  'material.name',
  'material.class',
  'material',
  'notes',
]

export function StockFields({
  values,
  onChange,
  units,
  messages,
  autoName = false,
  takenNames = [],
  onNameTyped,
}: FormProps<StockDraft> & {
  /** DF1530: the name follows the sizes and the material until the user types or picks one. */
  autoName?: boolean
  /** The other stocks' names: a suggested name avoids them (DF47). */
  takenNames?: readonly string[]
  onNameTyped?: () => void
}): React.JSX.Element {
  const set = (patch: object) => onChange({ ...values, ...patch } as StockDraft)
  const size = (
    field: 'length' | 'width' | 'thickness' | 'diameter',
    value: QuantityDTO,
    icon: 'stock-length' | 'stock-width' | 'stock-thickness',
  ) => (
    <QuantityField
      field={field}
      label={m[field]}
      kind="length"
      value={value}
      units={units}
      icon={icon}
      messages={messages}
      stepKind={field === 'thickness' || field === 'diameter' ? 'depth' : 'xy'}
      info={m.tips[field]}
      onChange={(v) => {
        if (v !== undefined) set({ [field]: v })
      }}
    />
  )
  const names = stockNames(values, takenNames)
  const { form: _form, ...plain } = values
  return (
    <>
      <NameField
        value={autoName && values.name === '' ? names[0]! : values.name}
        messages={messages('name')}
        suggestions={names}
        onChange={(name) => {
          onNameTyped?.()
          set({ name })
        }}
      />
      <InspectorGroup title={g.size}>
        <ShapeField
          value={values.shape}
          messages={messages('shape')}
          onChange={(shape) => onChange(withShape(values, shape))}
        />
        <FormField
          shape={values.shape}
          value={values.form}
          suggested={formOf(plain)}
          messages={messages('form')}
          onChange={(form) => onChange(form === undefined ? plain : { ...plain, form })}
        />
        {size('length', values.length, 'stock-length')}
        {values.shape === 'roundBar' ? (
          size('diameter', values.diameter, 'stock-thickness')
        ) : (
          <>
            {size('width', values.width, 'stock-width')}
            {size('thickness', values.thickness, 'stock-thickness')}
            <FlatnessField
              value={values.flatness ?? FLATNESS_UNKNOWN}
              units={units}
              messages={messages('flatness')}
              onChange={(f) => {
                const { flatness: _, ...rest } = values
                onChange(f === FLATNESS_UNKNOWN ? rest : { ...rest, flatness: f })
              }}
            />
          </>
        )}
      </InspectorGroup>
      <InspectorGroup title={g.material}>
        <Field
          label={m.materialName}
          messages={messages('material.name')}
          info={m.tips.materialName}
        >
          <FieldInput
            value={values.material.name}
            maxLength={120}
            onChange={(e) => set({ material: { ...values.material, name: e.target.value } })}
          />
        </Field>
        <Field
          label={m.materialClass}
          messages={messages('material.class')}
          info={m.tips.materialClass}
        >
          <Select
            options={MATERIAL_CLASSES.map((c) => ({ value: c, label: libraryMessages.classes[c] }))}
            value={values.material.class}
            onValueChange={(c) => set({ material: { ...values.material, class: c } })}
          />
        </Field>
      </InspectorGroup>
      <NotesGroup
        kind="stock"
        value={values.notes}
        messages={messages('notes')}
        onChange={(notes) => set({ notes })}
      />
    </>
  )
}

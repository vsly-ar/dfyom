// The stock's Form (DF1531): what the piece is called, the suggested one of its sizes first.
// Doc: docs/architecture/library.md#form-df1531
import { FORMS_OF, type StockForm, type StockShape } from '../../../core/library/stock.dto'
import { libraryMessages } from '../messages/library'
import { Field, Select, type FieldMessage } from '../ui'

const m = libraryMessages.stock

/** The first choice: none picked, the form follows the sizes. */
const SUGGESTED = 'suggested'

export function FormField({
  shape,
  value,
  suggested,
  messages = [],
  onChange,
}: {
  shape: StockShape
  value: StockForm | undefined
  suggested: StockForm
  messages?: FieldMessage[]
  onChange: (value: StockForm | undefined) => void
}): React.JSX.Element {
  return (
    <Field label={m.form} info={m.tips.form} messages={messages}>
      <Select<StockForm | typeof SUGGESTED>
        options={[
          { value: SUGGESTED, label: m.suggestedForm(m.forms[suggested]) },
          ...FORMS_OF[shape].map((f) => ({ value: f, label: m.forms[f] })),
        ]}
        value={value ?? SUGGESTED}
        onValueChange={(f) => onChange(f === SUGGESTED ? undefined : f)}
      />
    </Field>
  )
}

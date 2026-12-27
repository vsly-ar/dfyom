// The stock's Shape (DF1532): a round bar only with Experimental on, or when the stock is one.
// Doc: docs/architecture/library.md#shape-df1532
import { STOCK_SHAPES, type StockShape } from '../../../core/library/stock.dto'
import { libraryMessages } from '../messages/library'
import { useSettings } from '../shell/ShellContext'
import { Field, Select, type FieldMessage } from '../ui'
import { FixedField } from './fields'

const m = libraryMessages.stock

export function ShapeField({
  value,
  messages = [],
  onChange,
}: {
  value: StockShape
  messages?: FieldMessage[]
  onChange: (value: StockShape) => void
}): React.JSX.Element {
  const experimental = useSettings((s) => s.settings.experimental)
  const names = libraryMessages.window.shapes
  if (!experimental && value === 'block')
    return <FixedField label={m.shape} value={names[value]} info={m.tips.shape} />
  return (
    <Field label={m.shape} info={m.tips.shape} messages={messages}>
      <Select<StockShape>
        options={STOCK_SHAPES.map((s) => ({ value: s, label: names[s] }))}
        value={value}
        onValueChange={onChange}
      />
    </Field>
  )
}

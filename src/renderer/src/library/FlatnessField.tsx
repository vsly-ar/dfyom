// The stock's Flatness (DF1132): how flat its raw top and bottom are, "Not known" first. Shared by
// the Library's stock form and the Stock dialog. Doc: docs/architecture/library.md#flatness-df1132
import type { UnitSystem } from '../../../core/project/document'
import {
  FLATNESS_UNKNOWN,
  STOCK_FLATNESS,
  type StockFlatness,
} from '../../../core/library/stock.dto'
import { libraryMessages } from '../messages/library'
import { Field, Select, type FieldMessage } from '../ui'

const m = libraryMessages.stock

export type FlatnessChoice = StockFlatness | typeof FLATNESS_UNKNOWN

const CHOICES: readonly FlatnessChoice[] = [FLATNESS_UNKNOWN, ...STOCK_FLATNESS]

export function FlatnessField({
  value,
  units,
  messages = [],
  onChange,
}: {
  value: FlatnessChoice
  units: UnitSystem
  messages?: FieldMessage[]
  onChange: (value: FlatnessChoice) => void
}): React.JSX.Element {
  return (
    <Field label={m.flatness} info={m.tips.flatness} messages={messages}>
      <Select<FlatnessChoice>
        options={CHOICES.map((f) => ({
          value: f,
          label: m.flatnessOption(f, units),
        }))}
        value={value}
        onValueChange={onChange}
      />
    </Field>
  )
}

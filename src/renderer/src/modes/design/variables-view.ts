// FR7: the project variables as Design shows them (docs/modes/variables.md#ui): the fields'
// provider value (resolver and autocomplete names) and a row's read-out.
import { useMemo } from 'react'
import type { VariableTable, Variable } from '../../../../core/design/variables'
import { lengthText } from './clones-view'
import type { UnitSystem } from '../../../../core/project/document'
import type { FieldVariables } from '../../ui'

/** A formula over other variables (not a plain value): its result is shown beside it. */
export function isFormula(v: Variable, names: readonly string[]): boolean {
  return names.some((n) =>
    new RegExp(`(^|[^A-Za-z0-9_])${n}($|[^A-Za-z0-9_])`).test(v.value.source),
  )
}

/** The value a formula comes to, in the project unit ("0.3 mm", "15°", "4"). */
export function resultText(v: Variable, units: UnitSystem): string {
  const q = v.value
  if (q.kind === 'length') return lengthText(q.canonical, units)
  const n = +q.canonical.toFixed(4)
  return q.kind === 'angle' ? `${n}°` : String(n)
}

/** The fields' variables (provider value) of a table; memoized per table. */
export function useFieldVariablesOf(table: VariableTable | undefined): FieldVariables | undefined {
  return useMemo(
    () =>
      table === undefined || table.list.length === 0
        ? undefined
        : {
            resolver: table,
            options: table.list.map((v) => ({ id: v.name, label: v.value.source })),
          },
    [table],
  )
}

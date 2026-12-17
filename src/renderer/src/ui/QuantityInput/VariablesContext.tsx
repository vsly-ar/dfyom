// FR7: the project variables every QuantityInput below reads (docs/modes/variables.md#ui): Design
// and the Shape Editor provide them; Plan, Library and Run do not (their fields take no variables).
// A field's own resolver keeps dotted names (surfaces); bare names resolve here, and the names
// join the field's autocomplete list.
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { ReferenceResolver } from '../../../../core/expression/evaluate'
import type { ReferenceOption } from './QuantityInput'

export interface FieldVariables {
  /** Bare names → their values. */
  readonly resolver: ReferenceResolver
  /** Offered while a name is typed: the name, its value as the label. */
  readonly options: readonly ReferenceOption[]
}

const Context = createContext<FieldVariables | undefined>(undefined)

export function VariablesProvider({
  variables,
  children,
}: {
  variables: FieldVariables | undefined
  children: ReactNode
}): React.JSX.Element {
  return <Context.Provider value={variables}>{children}</Context.Provider>
}

/** A field's resolver and references with the provided variables added. */
export function useFieldVariables(
  resolver: ReferenceResolver,
  references: readonly ReferenceOption[],
): { resolver: ReferenceResolver; references: readonly ReferenceOption[] } {
  const vars = useContext(Context)
  return useMemo(() => {
    if (vars === undefined || vars.options.length === 0) return { resolver, references }
    return {
      resolver: {
        resolve: (name) =>
          name.includes('.') ? resolver.resolve(name) : vars.resolver.resolve(name),
      },
      references: [...vars.options, ...references],
    }
  }, [vars, resolver, references])
}

// The navigator's "Variables" group (FR7): the project's variables, each a row with its name and
// value edited in place (`project.variable.set`, one undo step each), a formula's result beside it,
// its use count, and a row menu that deletes (disabled while used, the users in its reason). [+]
// adds `var<n> = 0`, its name selected. Doc: docs/modes/variables.md#ui
import { useMemo, useRef, useState } from 'react'
import {
  variableUses,
  useText,
  type Variable,
  type VariableTable,
} from '../../../../core/design/variables'
import type { ProjectDoc } from '../../../../core/project/document'
import { designMessages } from '../../messages/design'
import { infoMessages } from '../../messages/info'
import { useUi } from '../../shell/ShellContext'
import {
  FieldInput,
  HelpTipView,
  Icon,
  IconButton,
  Info,
  Menu,
  PanelHeader,
  Tooltip,
} from '../../ui'
import styles from './Design.module.css'
import { useCommand } from './useDesign'
import { isFormula, resultText } from './variables-view'

const v = designMessages.variables

/** The uses of each variable as text (`parts.part1.operations.pocket1.depth`). */
export function variableUseTexts(
  doc: ProjectDoc,
  table: VariableTable,
): ReadonlyMap<string, readonly string[]> {
  const uses = variableUses(doc, table.list)
  return new Map([...uses].map(([name, list]) => [name, list.map((u) => useText(doc, u.path))]))
}

/** The first `var<n>` not taken (ignoring case). */
function freeName(table: VariableTable): string {
  for (let n = table.list.length + 1; ; n++) {
    const name = v.newName(n)
    if (table.find(name) === undefined) return name
  }
}

export function VariablesGroup({
  doc,
  table,
}: {
  doc: ProjectDoc
  table: VariableTable
}): React.JSX.Element {
  const call = useCommand()
  const uses = useMemo(() => variableUseTexts(doc, table), [doc, table])
  const [focusName, setFocusName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const add = async () => {
    const name = freeName(table)
    const r = await call('project.variable.set', { name, value: '0' })
    if (r.ok) {
      setFocusName(name)
      setError(null)
    } else setError(r.error.message)
  }
  return (
    <section aria-label={v.group} data-testid="variables-group">
      <PanelHeader
        title={v.group}
        actions={
          <>
            <Info label={infoMessages.about(v.group)} align="end">
              <HelpTipView tip={v.tips.group} />
            </Info>
            <IconButton label={v.add} icon={<Icon name="add" />} onClick={() => void add()} />
          </>
        }
      />
      {error === null ? null : (
        <p className={styles['fieldError']} role="alert">
          {error}
        </p>
      )}
      {table.list.length === 0 ? null : (
        <ul className={styles['variables']}>
          {table.list.map((variable) => (
            <VariableRow
              key={variable.id}
              variable={variable}
              names={table.names}
              units={doc.unitSystem}
              uses={uses.get(variable.name) ?? []}
              autoFocus={focusName === variable.name}
              onFocused={() => setFocusName(null)}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

/** A text box committing on Enter or blur (Escape reverts); a refusal stays in the box. */
function InPlace({
  label,
  stored,
  face,
  autoFocus,
  onFocused,
  onCommit,
}: {
  label: string
  stored: string
  face: 'mono' | 'text'
  autoFocus?: boolean
  onFocused?: () => void
  /** Resolves the refusal's message, or null when it landed. */
  onCommit: (text: string) => Promise<string | null>
}): React.JSX.Element {
  const [draft, setDraft] = useState(stored)
  const [seen, setSeen] = useState(stored)
  const [error, setError] = useState<string | null>(null)
  const focused = useRef(false)
  if (stored !== seen) {
    setSeen(stored)
    setDraft(stored)
  }
  const commit = async () => {
    const text = draft.trim()
    if (text === '' || text === stored) {
      setDraft(stored)
      setError(null)
      return
    }
    setError(await onCommit(text))
  }
  return (
    <span className={styles['variableField']}>
      <FieldInput
        face={face}
        aria-label={label}
        aria-invalid={error !== null}
        value={draft}
        ref={(el) => {
          if (autoFocus === true && el !== null && !focused.current) {
            focused.current = true
            el.focus()
            el.select()
            onFocused?.()
          }
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit()
          } else if (e.key === 'Escape' && draft !== stored) {
            e.preventDefault()
            setDraft(stored)
            setError(null)
          }
        }}
      />
      {error === null ? null : (
        <span className={styles['fieldError']} role="alert">
          {error}
        </span>
      )}
    </span>
  )
}

function VariableRow({
  variable,
  names,
  units,
  uses,
  autoFocus,
  onFocused,
}: {
  variable: Variable
  names: readonly string[]
  units: ProjectDoc['unitSystem']
  uses: readonly string[]
  autoFocus: boolean
  onFocused: () => void
}): React.JSX.Element {
  const call = useCommand()
  const setRemovedToast = useUi((st) => st.setRemovedToast)
  const name = variable.name
  const set = async (args: object): Promise<string | null> => {
    const r = await call('project.variable.set', { name, ...args })
    return r.ok ? null : r.error.message
  }
  const remove = async () => {
    const r = await call('project.variable.set', { name, value: null })
    if (r.ok) setRemovedToast(v.removed(name))
  }
  return (
    <li className={styles['variableRow']} data-variable-row={name}>
      <InPlace
        label={v.nameOf(name)}
        stored={name}
        face="text"
        autoFocus={autoFocus}
        onFocused={onFocused}
        onCommit={(text) => set({ rename: text })}
      />
      <span className={styles['variableEq']} aria-hidden="true">
        =
      </span>
      <InPlace
        label={v.valueOf(name)}
        stored={variable.value.source}
        face="mono"
        onCommit={(text) => set({ value: text })}
      />
      <Menu
        label={v.rowMenu(name)}
        items={[
          {
            label: v.remove,
            icon: <Icon name="delete" />,
            danger: true,
            disabledReason: uses.length === 0 ? undefined : v.used(uses),
            onSelect: () => void remove(),
          },
        ]}
      >
        <IconButton label={v.rowMenu(name)} icon={<Icon name="more" />} />
      </Menu>
      {/* second line: a formula's result, then the uses */}
      <span className={styles['variableMeta']}>
        {isFormula(variable, names) ? (
          <span className={styles['variableResult']} data-testid="variable-result">
            {resultText(variable, units)}
          </span>
        ) : null}
        {uses.length === 0 ? (
          <span data-testid="variable-uses">{v.uses(0)}</span>
        ) : (
          <Tooltip content={v.used(uses)}>
            <span data-testid="variable-uses">{v.uses(uses.length)}</span>
          </Tooltip>
        )}
      </span>
    </li>
  )
}

// The navigator's "Variables" group (FR7): the project's variables, each a row reading `name = value`
// with a formula's result and its use count. A click edits it in a dialog (DF1534,
// `VariableDialog`), as [+] adds one; the row menu edits and deletes (disabled while used, the
// users in its reason). Doc: docs/modes/variables.md#ui
import { useMemo, useState } from 'react'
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
  HelpTipView,
  Icon,
  IconButton,
  Info,
  Menu,
  PanelHeader,
  Tooltip,
  TruncatedText,
} from '../../ui'
import styles from './Design.module.css'
import { useCommand } from './useDesign'
import { VariableDialog } from './VariableDialog'
import { isFormula, resultText } from './variables-view'

const v = designMessages.variables

/** `editing` while the dialog adds one (no id looks like it). */
const NEW = 'new'

/** The uses of each variable as text (`parts.part1.operations.pocket1.depth`). */
export function variableUseTexts(
  doc: ProjectDoc,
  table: VariableTable,
): ReadonlyMap<string, readonly string[]> {
  const uses = variableUses(doc, table.list)
  return new Map([...uses].map(([name, list]) => [name, list.map((u) => useText(doc, u.path))]))
}

export function VariablesGroup({
  doc,
  table,
}: {
  doc: ProjectDoc
  table: VariableTable
}): React.JSX.Element {
  const uses = useMemo(() => variableUseTexts(doc, table), [doc, table])
  // DF1534: the dialog's variable, by id (another window may rename it); 'new' adds one
  const [editing, setEditing] = useState<string | null>(null)
  const edited = table.list.find((x) => x.id === editing)
  return (
    <section aria-label={v.group} data-testid="variables-group">
      <PanelHeader
        title={v.group}
        actions={
          <>
            <Info label={infoMessages.about(v.group)} align="end">
              <HelpTipView tip={v.tips.group} />
            </Info>
            <IconButton label={v.add} icon={<Icon name="add" />} onClick={() => setEditing(NEW)} />
          </>
        }
      />
      {table.list.length === 0 ? null : (
        <ul className={styles['variables']}>
          {table.list.map((variable) => (
            <VariableRow
              key={variable.id}
              variable={variable}
              names={table.names}
              units={doc.unitSystem}
              uses={uses.get(variable.name) ?? []}
              onEdit={() => setEditing(variable.id)}
            />
          ))}
        </ul>
      )}
      {editing === NEW || edited !== undefined ? (
        <VariableDialog
          table={table}
          units={doc.unitSystem}
          variable={edited}
          uses={edited === undefined ? [] : (uses.get(edited.name) ?? [])}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  )
}

function VariableRow({
  variable,
  names,
  units,
  uses,
  onEdit,
}: {
  variable: Variable
  names: readonly string[]
  units: ProjectDoc['unitSystem']
  uses: readonly string[]
  onEdit: () => void
}): React.JSX.Element {
  const call = useCommand()
  const setRemovedToast = useUi((st) => st.setRemovedToast)
  const name = variable.name
  const remove = async () => {
    const r = await call('project.variable.set', { name, value: null })
    if (r.ok) setRemovedToast(v.removed(name))
  }
  return (
    <li className={styles['variableRow']} data-variable-row={name}>
      {/* the whole row is the button's target (its ::after); the menu and the uses stay above it */}
      <button type="button" className={styles['variableName']} onClick={onEdit}>
        <TruncatedText>{name}</TruncatedText>
        <span className={styles['variableEq']}>=</span>
        <TruncatedText className={styles['variableValue']}>{variable.value.source}</TruncatedText>
      </button>
      <Menu
        label={v.rowMenu(name)}
        items={[
          { label: v.editItem, icon: <Icon name="edit" />, onSelect: onEdit },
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

// "Add variable" and "Edit variable" (DF1534): a variable's name and value in one dialog, one
// `project.variable.set` (one undo step) for both. Under Value a formula's result as typed so far;
// an edited variable names its users. A refusal shows at its field and the dialog stays open.
// Doc: docs/modes/variables.md#ui
import { useState } from 'react'
import {
  nameRefusal,
  readVariableValue,
  VariableTable,
  type Variable,
} from '../../../../core/design/variables'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { Button, Dialog, Field, FieldInput, Icon, type FieldMessage } from '../../ui'
import styles from './Design.module.css'
import { useCommand } from './useDesign'
import { isFormula, resultText } from './variables-view'

const v = designMessages.variables

/** The first `var<n>` not taken (ignoring case). */
function freeName(table: VariableTable): string {
  for (let n = table.list.length + 1; ; n++) {
    const name = v.newName(n)
    if (table.find(name) === undefined) return name
  }
}

export function VariableDialog({
  table,
  units,
  variable,
  uses,
  onClose,
}: {
  table: VariableTable
  units: UnitSystem
  /** The variable edited; undefined adds one. */
  variable?: Variable | undefined
  uses: readonly string[]
  onClose: () => void
}): React.JSX.Element {
  const call = useCommand()
  const [name, setName] = useState(() => variable?.name ?? freeName(table))
  const [value, setValue] = useState(variable?.value.source ?? '')
  const [error, setError] = useState<AppErrorData | null>(null)
  const [busy, setBusy] = useState(false)

  const typedName = name.trim()
  const typedValue = value.trim()
  const clash = table.find(typedName)
  // a name of another variable would change that one: refused here, not sent
  const badName =
    clash !== undefined && clash.id !== variable?.id
      ? v.taken(clash.name)
      : typedName === ''
        ? undefined
        : nameRefusal(typedName)?.message
  const others = VariableTable.of(table.list.filter((x) => x.id !== variable?.id))
  const read = typedValue === '' ? undefined : readVariableValue(typedValue, units, others)
  const result =
    read?.isOk() === true
      ? { id: variable?.id ?? '', name: typedName, value: read.unwrap() }
      : undefined

  const sent = (fields: readonly string[]): FieldMessage[] =>
    (error?.issues ?? [])
      .filter((i) => fields.includes(String(i.path[0])))
      .map((i, n) => ({ id: `sent${n}`, severity: 'error', text: i.message }))
  const atName: FieldMessage[] =
    badName === undefined
      ? sent(['name', 'rename'])
      : [{ id: 'name', severity: 'error', text: badName }]
  const atValue = sent(['value', 'variables'])
  // what neither field explains (a pocket the new value makes deeper than the stock)
  const elsewhere =
    error !== null && atName.length + atValue.length === 0 ? error.message : undefined

  const submit = async () => {
    setBusy(true)
    const r = await call(
      'project.variable.set',
      variable === undefined
        ? { name: typedName, value: typedValue }
        : {
            name: variable.name,
            ...(typedName === variable.name ? {} : { rename: typedName }),
            ...(typedValue === variable.value.source ? {} : { value: typedValue }),
          },
    )
    setBusy(false)
    if (r.ok) onClose()
    else setError(r.error)
  }
  const unchanged =
    variable !== undefined && typedName === variable.name && typedValue === variable.value.source

  return (
    <Dialog
      open
      size="sm"
      title={variable === undefined ? v.add : v.edit}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {v.cancel}
          </Button>
          <Button
            variant="primary"
            icon={<Icon name={variable === undefined ? 'add' : 'check'} />}
            disabled={
              busy || unchanged || typedName === '' || typedValue === '' || badName !== undefined
            }
            onClick={() => void submit()}
          >
            {variable === undefined ? v.addAction : v.save}
          </Button>
        </>
      }
    >
      <div className={styles['variableForm']}>
        <Field label={v.name} messages={atName} info={v.tips.name}>
          <FieldInput
            face="text"
            value={name}
            maxLength={32}
            ref={selectOnce}
            onChange={(e) => {
              setName(e.target.value)
              setError(null)
            }}
          />
        </Field>
        <Field label={v.value} messages={atValue} info={v.tips.value}>
          <FieldInput
            face="mono"
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setError(null)
            }}
          />
        </Field>
        <div className={styles['variableFormMeta']}>
          {result !== undefined && isFormula(result, table.names) ? (
            <span className={styles['variableResult']} data-testid="variable-result">
              {resultText(result, units)}
            </span>
          ) : null}
          {uses.length === 0 ? null : <span>{v.used(uses)}</span>}
        </div>
        {elsewhere === undefined ? null : (
          <p className={styles['fieldError']} role="alert">
            {elsewhere}
          </p>
        )}
      </div>
    </Dialog>
  )
}

/** The name opens selected: a new one is typed over the suggestion. */
function selectOnce(el: HTMLInputElement | null): void {
  el?.select()
}

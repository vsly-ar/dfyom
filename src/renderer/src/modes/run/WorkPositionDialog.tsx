// Set work position (hardening DF1476): the operator types what the work position is where the
// spindle stands ("X is 25 here"). It is the "=0" with a value: `run.workZero.set` with `values`
// (`G10 L20 P1`), behind the same gate, recorded for the same setup; nothing moves. An empty field
// leaves its axis alone, as in Go to. The new G54 shows per axis before Set.
// Doc: docs/modes/run-goto.md#set-the-work-position-df1476
import { useEffect, useId, useState } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { Vec3 } from '../../../../core/run/goto'
import { runMessages } from '../../messages/run'
import { Button, Dialog, Field, FieldInput, Icon } from '../../ui'
import { parseGoToField } from './GoToDialog'
import { formatLength, runGates } from './machine-state'
import { useRun, useRunStore, type Axis } from './run-store'
import { RunDialogFooter } from './RunStop'
import styles from './Run.module.css'

const m = runMessages.workPosition
const AXES = ['x', 'y', 'z'] as const

export function WorkPositionDialog({
  units,
  onClose,
}: {
  units: UnitSystem
  onClose: () => void
}): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const actionError = useRun((s) => s.actionError)
  const [texts, setTexts] = useState<Readonly<Record<Axis, string>>>({ x: '', y: '', z: '' })
  const [state, setState] = useState<'editing' | 'sending' | 'failed'>('editing')
  /** Where the spindle stood when the dialog opened: the typed values are for that place. */
  const [at] = useState<Vec3>(() => [status.mpos[0], status.mpos[1], status.mpos[2]])
  // the dialog unmounts on close, so Radix cannot give the focus back
  const [opener] = useState(() => document.activeElement)
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    },
    [opener],
  )
  const whyId = useId()
  const changesId = useId()
  const unit = runMessages.dro.units[units]

  const values = AXES.map((a) => parseGoToField(texts[a], units))
  const bad = (i: number) => texts[AXES[i]!].trim() !== '' && values[i] === undefined
  const chosen = AXES.filter((_, i) => values[i] !== undefined)
  const moved = at.some((v, i) => Math.abs(v - status.mpos[i]!) > 5e-4)
  const why =
    runGates(status, { planChosen: false }).workZero ??
    (moved
      ? m.moved
      : AXES.some((_, i) => bad(i))
        ? m.invalid
        : chosen.length === 0
          ? m.nothing
          : null)
  const canSet = why === null && state !== 'sending'

  const apply = async () => {
    if (!canSet) return
    setState('sending')
    const ok = await store
      .getState()
      .setWorkPosition(Object.fromEntries(chosen.map((a) => [a, values[AXES.indexOf(a)]!])))
    if (ok) onClose()
    else setState('failed')
  }

  return (
    <Dialog
      open
      placement="end"
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={m.title}
      description={m.description}
      hideDescription
      footer={
        <RunDialogFooter>
          <Button onClick={onClose}>{m.cancel}</Button>
          <Button
            variant="primary"
            icon={<Icon name="check" />}
            disabled={!canSet}
            aria-describedby={`${changesId} ${whyId}`}
            onClick={() => void apply()}
          >
            {m.set}
          </Button>
        </RunDialogFooter>
      }
    >
      <div className={styles['goTo']}>
        <div className={styles['goToFields']}>
          <p className={styles['hint']}>{m.stands}</p>
          {AXES.map((axis, i) => (
            <Field
              key={axis}
              label={axis.toUpperCase()}
              messages={bad(i) ? [{ id: 'invalid', severity: 'error', text: m.invalid }] : []}
            >
              <FieldInput
                unit={unit}
                inputMode="decimal"
                value={texts[axis]}
                placeholder={m.stays}
                autoFocus={i === 0}
                readOnly={state === 'sending'}
                onChange={(e) => setTexts({ ...texts, [axis]: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return
                  e.preventDefault()
                  void apply()
                }}
              />
            </Field>
          ))}
        </div>
        <div className={styles['goToSteps']}>
          <p className={styles['sectionLabel']}>{m.zero}</p>
          <ul id={changesId} className={styles['goToList']} aria-label={m.zero}>
            {chosen.map((a) => {
              const i = AXES.indexOf(a)
              return (
                <li key={a}>
                  <span>{a.toUpperCase()}</span>
                  <span className={styles['mono']}>
                    {m.change(
                      formatLength(status.workZero[i]!, units),
                      formatLength(status.mpos[i]! - values[i]!, units),
                      unit,
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
        <p id={whyId} className={styles['why']} role="status">
          {why ?? ''}
        </p>
        {state === 'failed' && actionError !== undefined ? (
          <p className={styles['why']}>{actionError.message}</p>
        ) : null}
      </div>
    </Dialog>
  )
}

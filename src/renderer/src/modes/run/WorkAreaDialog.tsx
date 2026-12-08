// Work area (v0.5 RV7, Q223; hardening DF221, DF268): the dialog is Work area calibration
// (WorkAreaCalibration.tsx: the far marks from the stop switches, saved to the library machine)
// and the area it keeps: the margin, Clear work area and the closed Details (per axis the
// controller's travel, the area, the far mark and the last calibration). Every write goes through
// `run.workArea.set`, and the open connection follows at once (jogs, Go to, "→0", probing and the
// run's soft-limit check stop at the marks less the margin). Marking by hand (the jog pad and the
// Mark buttons) was removed in DF268. The `$13n` lines of stored marks: TravelApply (DF266).
// Doc: docs/modes/run.md#work-area-rv7
import { useId, useMemo, useState } from 'react'
import type { LibraryItemDTO } from '../../../../core/library/library-item'
import type { ProjectDoc } from '../../../../core/project/document'
import {
  switchSide,
  travelSuggestions,
  workAreaBounds,
  WORK_AREA_AXES,
  type WorkAreaMarks,
} from '../../../../core/run/work-area'
import type { Envelope } from '../../../../core/run/grbl/envelope'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { Button, Dialog, ErrorMessage, Field, FieldInput, Icon, Info } from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { parseGoToField } from './GoToDialog'
import { useMachineJog } from './JogPad'
import { formatLength, isConnected } from './machine-state'
import { workAreaOfValues } from './plan-info'
import { useRun, useRunStore, useRunUnits } from './run-store'
import { RunDialogFooter } from './RunStop'
import { TravelApply } from './TravelApply'
import { WorkAreaCalibration, type CalibrationOutcome } from './WorkAreaCalibration'
import styles from './Run.module.css'

const m = runMessages.workArea

/** Mounted with the run dialogs; open while the run store's `workAreaOpen` is set. */
export function WorkAreaDialog({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element | null {
  const open = useRun((s) => s.workAreaOpen)
  return open ? <WorkAreaOpen doc={doc} /> : null
}

function WorkAreaOpen({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const { bridge } = useShell()
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const units = useRunUnits(doc)
  const unit = runMessages.dro.units[units]
  const key = useMachineJog(doc).key
  // read again after each write (the window's library broadcast may come later)
  const [writes, setWrites] = useState(0)
  const machines = useLibraryItems('machine', writes)
  const item = machines?.find((x) => x.id === key) as LibraryItemDTO | undefined
  const stored = useMemo(() => workAreaOfValues(item), [item])
  // the field shows the stored margin until edited, and again after the edit is saved
  const [marginEdit, setMarginEdit] = useState<string | undefined>(undefined)
  const marginText = marginEdit ?? formatLength(stored.margin, units)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [announce, setAnnounce] = useState('')
  const [writing, setWriting] = useState(false)
  const [outcome, setOutcome] = useState<CalibrationOutcome | undefined>(undefined)
  // the revision the last write made: until the list read again shows it, `item` (its revision,
  // its marks) is stale, and a write then would be refused (command.conflict) or build on old
  // marks; the controls wait, as during the write itself
  const [written, setWritten] = useState(0)
  const saving = writing || (item !== undefined && item.revision < written)
  const ids = { why: useId() }

  const env = isConnected(status) ? status.envelope : undefined
  const why =
    item === undefined
      ? m.noMachine
      : !isConnected(status)
        ? runMessages.why.notConnected
        : !status.homed
          ? m.homeFirst
          : status.state !== 'Idle'
            ? m.idleFirst
            : null

  const write = async (
    args: { marks?: WorkAreaMarks | null; margin?: number },
    what: string,
  ): Promise<boolean> => {
    if (item === undefined) return false
    setWriting(true)
    const r = await bridge.call('run.workArea.set', {
      machineId: item.id,
      revision: item.revision,
      ...args,
    })
    setWriting(false)
    if (r.ok) {
      setError(undefined)
      setWritten((r.value as { revision: number }).revision)
      setWrites((n) => n + 1)
      setAnnounce(what)
    } else setError(r.error)
    return r.ok
  }
  const margin = parseGoToField(marginText, units)
  const commitMargin = () => {
    if (margin === undefined || margin < 0 || margin > 100) return
    if (Math.abs(margin - stored.margin) < 1e-6) return setMarginEdit(undefined)
    void write({ margin }, m.saved(m.margin)).then((ok) =>
      ok ? setMarginEdit(undefined) : undefined,
    )
  }
  const copy = (line: string) =>
    void (navigator.clipboard?.writeText(line) ?? Promise.reject(new Error('no clipboard')))
      .then(() => setAnnounce(m.copied(line)))
      .catch(() => setAnnounce(m.copyFailed))

  const bounds =
    env === undefined
      ? undefined
      : workAreaBounds(
          env.travel,
          { marks: stored.marks, margin: stored.margin },
          env.homingMask,
          env.forcedOrigin === true,
        )
  const tooWide = WORK_AREA_AXES.filter(
    (_a, i) => bounds !== undefined && bounds.min[i]! > bounds.max[i]! + 1e-9,
  )
  const anyMark = WORK_AREA_AXES.some(
    (a) => stored.marks[a]?.min !== undefined || stored.marks[a]?.max !== undefined,
  )
  // the stored marks' `$13n` lines (a calibration's own lines show with its result)
  const storedSuggestions =
    env === undefined || outcome !== undefined ? [] : travelSuggestions(env, stored.marks)
  const close = () => store.getState().setWorkAreaOpen(false)

  return (
    <Dialog
      open
      placement="end"
      onOpenChange={(o) => (o ? undefined : close())}
      title={m.title}
      description={m.description}
      hideDescription
      footer={
        <RunDialogFooter>
          <Button onClick={close}>{m.close}</Button>
        </RunDialogFooter>
      }
    >
      <div className={styles['xyZero']} data-work-area="">
        <WorkAreaCalibration
          env={env}
          marks={stored.marks}
          margin={stored.margin}
          units={units}
          why={why}
          whyId={ids.why}
          saving={saving}
          write={write}
          copy={copy}
          item={item}
          outcome={outcome}
          onOutcome={setOutcome}
          onLibraryChanged={() => setWrites((n) => n + 1)}
        />
        <TravelApply
          suggestions={storedSuggestions}
          item={item}
          units={units}
          copy={copy}
          onLibraryChanged={() => setWrites((n) => n + 1)}
        />
        <p className={styles['sectionLabel']}>{m.area}</p>
        <Field
          label={m.margin}
          info={runTip('workArea', m.marginHint)}
          messages={
            margin === undefined || margin < 0 || margin > 100
              ? [{ id: 'invalid', severity: 'error', text: runMessages.goTo.invalid }]
              : tooWide.map((a) => ({
                  id: `wide-${a}`,
                  severity: 'soft' as const,
                  text: m.marginTooWide(a.toUpperCase()),
                }))
          }
        >
          <FieldInput
            unit={unit}
            inputMode="decimal"
            value={marginText}
            disabled={item === undefined || saving}
            onChange={(e) => setMarginEdit(e.target.value)}
            onBlur={commitMargin}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitMargin()
            }}
          />
        </Field>
        <div className={styles['buttons']}>
          <Button
            size="sm"
            disabled={!anyMark || saving || item === undefined}
            onClick={() => void write({ marks: null }, m.cleared)}
          >
            {m.clear}
          </Button>
        </div>
        <WorkAreaDetails
          env={env}
          marks={stored.marks}
          bounds={bounds}
          outcome={outcome}
          units={units}
        />
        <p id={ids.why} className={styles['why']} role="status">
          {why ?? ''}
        </p>
        {error === undefined ? null : <ErrorMessage error={error} />}
        <p role="status" className={styles['srOnly']}>
          {announce}
        </p>
      </div>
    </Dialog>
  )
}

/**
 * Hardening DF268: the per-axis table, closed by default under "Details" with its (i): the
 * controller's travel, the area DFYOM keeps, the far mark and, after a calibration, the switch
 * positions and the distance between them.
 */
function WorkAreaDetails({
  env,
  marks,
  bounds,
  outcome,
  units,
}: {
  env: Envelope | undefined
  marks: WorkAreaMarks
  bounds: { min: readonly number[]; max: readonly number[] } | undefined
  outcome: CalibrationOutcome | undefined
  units: 'mm' | 'inch'
}): React.JSX.Element {
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => `${formatLength(mm, units)} ${unit}`
  const d = m.details
  const measured = outcome?.axes ?? []
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div
      className={styles['workAreaDetails']}
      data-work-area-details=""
      data-open={open || undefined}
    >
      <div className={styles['labelInfo']}>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          aria-controls={id}
          icon={<Icon name="chevron-down" />}
          onClick={() => setOpen((o) => !o)}
        >
          {d.summary}
        </Button>
        <Info label={runMessages.about(d.summary)} align="start">
          {runTip('workArea', d.hint)}
        </Info>
      </div>
      {open ? (
        <table id={id} className={styles['settingsTable']} aria-label={d.table}>
          <thead>
            <tr>
              <th scope="col">{d.columns.axis}</th>
              <th scope="col">{d.columns.travel}</th>
              <th scope="col">{d.columns.area}</th>
              <th scope="col">{d.columns.far}</th>
              {measured.length > 0 ? (
                <>
                  <th scope="col">{d.columns.between}</th>
                  <th scope="col">{d.columns.switch}</th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {WORK_AREA_AXES.map((a, i) => {
              const side = env === undefined ? undefined : switchSide(env.homingMask, i)
              const farSide = side === 'max' ? 'min' : 'max'
              const mark = side === undefined ? undefined : marks[a]?.[farSide]
              const r = measured.find((x) => x.axis === a)
              return (
                <tr key={a} data-axis={a} data-lost-steps={r?.lostSteps === true ? '' : undefined}>
                  <th scope="row">{a.toUpperCase()}</th>
                  <td className={styles['mono']}>
                    {env === undefined ? m.unmarked : `$13${i} ${f(env.travel[i]!)}`}
                  </td>
                  <td className={styles['mono']} data-area={a}>
                    {bounds === undefined
                      ? m.unmarked
                      : `${formatLength(bounds.min[i]!, units)} … ${formatLength(bounds.max[i]!, units)} ${unit}`}
                  </td>
                  <td className={styles['mono']} data-mark={`${a}-${farSide}`}>
                    {mark === undefined ? m.unmarked : f(mark)}
                  </td>
                  {measured.length > 0 ? (
                    <>
                      <td className={styles['mono']}>
                        {r === undefined ? m.unmarked : f(r.travel)}
                      </td>
                      <td className={styles['mono']}>{r === undefined ? m.unmarked : f(r.far)}</td>
                    </>
                  ) : null}
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : null}
    </div>
  )
}

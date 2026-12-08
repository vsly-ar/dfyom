// Work area calibration (hardening DF221; DF267 rapids, DF268 the revamp), the first part of the
// Work area dialog: the axes to seek (Z unticked; with Z ticked two preconditions, tool removed and
// clear below the spindle), a pre-flight confirm every time, `run.workArea.calibrate` (a job) with
// its progress from the run status and the dialog's Stop calibration, then the result: one line per
// axis (the travel between the switches), "Save to the machine in the library" (the far marks
// through the dialog's `run.workArea.set`) and the `$13n` lines with Apply… (TravelApply, DF266).
// The per-axis table is the dialog's Details. A pending restore this connection did not write back
// by itself (DF237) shows with its lines and a button that writes them
// (`run.workArea.restoreSettings`). Sentences live in the (i) (DF268).
// Doc: docs/modes/run.md#work-area-calibration-df221
import { useId, useState } from 'react'
import type { LibraryItemDTO } from '../../../../core/library/library-item'
import {
  seekMarks,
  seekSuggestions,
  WORK_AREA_AXES,
  type SeekAxisResult,
  type WorkAreaAxis,
  type WorkAreaMarks,
} from '../../../../core/run/work-area'
import type { Envelope } from '../../../../core/run/grbl/envelope'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { Button, Checkbox, ConfirmDialog, ErrorMessage, Info, LabelInfo } from '../../ui'
import { formatLength, isConnected } from './machine-state'
import { useRun } from './run-store'
import { TravelApply } from './TravelApply'
import styles from './Run.module.css'

const m = runMessages.workArea
const c = m.calibrate

export interface CalibrationOutcome {
  readonly axes: readonly SeekAxisResult[]
  readonly positionUnverified: boolean
}

/** Whether an error's frames say the settings were not written back (a lost connection, a failed write). */
const notRestored = (e: AppErrorData) => e.frames.some((f) => f.data?.['restored'] === false)

export function WorkAreaCalibration(props: {
  env: Envelope | undefined
  marks: WorkAreaMarks
  margin: number
  units: 'mm' | 'inch'
  /** Why nothing can start now (not homed, not Idle, no library machine), or null. */
  why: string | null
  /** The dialog's element that shows `why`. */
  whyId: string
  saving: boolean
  /** The dialog's `run.workArea.set` write. */
  write: (args: { marks: WorkAreaMarks }, what: string) => Promise<boolean>
  copy: (line: string) => void
  /** The library machine (Apply writes its travel, DF266). */
  item: LibraryItemDTO | undefined
  /** The last calibration's result, kept by the dialog (its Details show it). */
  outcome: CalibrationOutcome | undefined
  onOutcome: (o: CalibrationOutcome | undefined) => void
  onLibraryChanged: () => void
}): React.JSX.Element {
  const { env, marks, margin, units, why, whyId, saving, write, copy, outcome, onOutcome } = props
  const { bridge } = useShell()
  const status = useRun((s) => s.status)
  const [axes, setAxes] = useState<Record<WorkAreaAxis, boolean>>({ x: true, y: true, z: false })
  // DF268: Z only with the tool out and nothing under the spindle at the bottom of Z
  const [toolOut, setToolOut] = useState(false)
  const [bedClear, setBedClear] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState(false)
  const headingId = useId()
  const zWhyId = useId()
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => formatLength(mm, units)
  const chosen = WORK_AREA_AXES.filter((a) => axes[a])
  const zMissing = !axes.z
    ? undefined
    : !toolOut
      ? c.zToolFirst
      : !bedClear
        ? c.zClearFirst
        : undefined
  const progress = isConnected(status) ? status.calibration : undefined
  const restored = isConnected(status) ? status.settingsRestored : undefined
  const pending = isConnected(status) ? status.pendingRestore : undefined
  const [writing, setWriting] = useState(false)
  const writeBack = async () => {
    setError(undefined)
    setWriting(true)
    try {
      const r = await bridge.call('run.workArea.restoreSettings', {})
      if (!r.ok) setError(r.error)
    } finally {
      setWriting(false)
    }
  }

  const start = async () => {
    setConfirming(false)
    setError(undefined)
    onOutcome(undefined)
    setNote('')
    setSaved(false)
    setRunning(true)
    try {
      const r = await bridge.call('run.workArea.calibrate', { axes: chosen })
      if (!r.ok) return setError(r.error)
      const jobId = (r.value as { jobId: string }).jobId
      let w = await bridge.call('job.wait', { jobId, timeoutSeconds: 300 })
      while (w.ok && (w.value as { timedOut?: boolean }).timedOut === true)
        w = await bridge.call('job.wait', { jobId, timeoutSeconds: 300 })
      if (!w.ok) return setError(w.error)
      const o = (w.value as { outcome?: { ok: boolean; value?: unknown; error?: AppErrorData } })
        .outcome
      if (o?.ok === true) return onOutcome(o.value as CalibrationOutcome)
      const e = o?.error
      if (e === undefined) return
      // DF239: whether the settings are back is said after every error (an alarm too)
      if (notRestored(e)) setNote(c.notRestored)
      else if (e.frames.some((f) => f.data?.['restored'] === true)) setNote(c.settingsBack)
      if (e.code === 'op.aborted' || e.code === 'machine.reset') {
        if (!notRestored(e)) setNote(c.stopped)
      } else setError(e)
    } finally {
      setRunning(false)
    }
  }
  const stop = () => void bridge.call('run.workArea.calibrateStop', {})

  const results = outcome?.axes ?? []
  const usable = results.filter((r) => !r.lostSteps)
  const suggestions = env === undefined ? [] : seekSuggestions(env, usable, margin)
  const save = () => {
    if (env === undefined) return
    void write({ marks: seekMarks(marks, usable, env.homingMask) }, c.saved).then(
      (ok) => ok && setSaved(true),
    )
  }
  const startWhy = why ?? zMissing ?? null

  return (
    <section aria-labelledby={headingId} data-work-area-calibration="">
      <div className={styles['labelInfo']}>
        <p id={headingId} className={styles['sectionLabel']}>
          {c.heading}
        </p>
        <Info label={runMessages.about(c.heading)} align="start" testId="calibration-info">
          {runTip('workArea', c.headingHint)}
        </Info>
      </div>
      <div role="group" aria-label={c.axes} className={styles['buttons']}>
        {WORK_AREA_AXES.map((a) => (
          <Checkbox
            key={a}
            label={c.axis(a.toUpperCase())}
            checked={axes[a]}
            disabled={running}
            onCheckedChange={(v) => setAxes((s) => ({ ...s, [a]: v === true }))}
          />
        ))}
        <Info label={runMessages.about(c.zLabel)} align="start">
          {runTip('workArea', c.zHint)}
        </Info>
      </div>
      {axes.z ? (
        <div role="group" aria-label={c.zPreconditions} className={styles['zPreconditions']}>
          <LabelInfo label={runMessages.about(c.toolOut)} info={runTip('workArea', c.toolOutHint)}>
            <Checkbox
              label={c.toolOut}
              checked={toolOut}
              disabled={running}
              onCheckedChange={(v) => setToolOut(v === true)}
            />
          </LabelInfo>
          <LabelInfo
            label={runMessages.about(c.bedClear)}
            info={runTip('workArea', c.bedClearHint)}
          >
            <Checkbox
              label={c.bedClear}
              checked={bedClear}
              disabled={running}
              onCheckedChange={(v) => setBedClear(v === true)}
            />
          </LabelInfo>
        </div>
      ) : null}
      <div className={styles['buttons']}>
        {running ? (
          <Button size="sm" onClick={stop}>
            {c.stop}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={startWhy !== null || chosen.length === 0 || saving}
            aria-describedby={why !== null ? whyId : zMissing !== undefined ? zWhyId : undefined}
            onClick={() => setConfirming(true)}
          >
            {c.start}
          </Button>
        )}
        <span id={zWhyId} hidden>
          {zMissing ?? ''}
        </span>
      </div>
      <p role="status" className={styles['hint']} data-calibration-progress="">
        {running && progress !== undefined
          ? c.progress(c.steps[progress.step] ?? progress.step, progress.axis?.toUpperCase())
          : note}
      </p>
      {restored === undefined || restored.length === 0 ? null : (
        <p className={styles['hint']} data-tone="warning" data-settings-restored="">
          {c.restored(restored.join(' '))}
        </p>
      )}
      {pending === undefined ? null : (
        <div className={styles['buttons']} data-pending-restore="">
          <p className={styles['hint']} data-tone="warning">
            {c.pending(pending.lines.join(' '), pending.at.slice(0, 10))}
          </p>
          <Button size="sm" disabled={writing || running} onClick={() => void writeBack()}>
            {c.writeBack(pending.lines.join(' '))}
          </Button>
        </div>
      )}
      {error === undefined ? null : <ErrorMessage error={error} />}
      {outcome === undefined ? null : (
        <div className={styles['calibrationResult']} data-calibration-result="">
          <ul aria-label={c.result} className={styles['resultLines']}>
            {results.map((r) => (
              <li
                key={r.axis}
                data-axis={r.axis}
                data-lost-steps={r.lostSteps ? '' : undefined}
                className={styles['mono']}
              >
                {c.resultLine(r.axis.toUpperCase(), f(r.travel), unit)}
              </li>
            ))}
          </ul>
          {results
            .filter((r) => r.lostSteps)
            .map((r) => (
              <p key={r.axis} className={styles['hint']} data-tone="warning">
                {c.lostSteps(r.axis.toUpperCase(), f(Math.abs(r.shift)), unit)}
              </p>
            ))}
          {outcome.positionUnverified ? (
            <p className={styles['hint']} data-tone="warning">
              {c.unverified}
            </p>
          ) : null}
          {usable.length === 0 ? (
            <p className={styles['hint']}>{c.nothingToSave}</p>
          ) : (
            <div className={styles['buttons']}>
              <Button size="sm" disabled={saving || saved} onClick={save}>
                {saved ? c.savedShort : c.save}
              </Button>
            </div>
          )}
          <TravelApply
            suggestions={suggestions}
            item={props.item}
            units={units}
            copy={copy}
            onLibraryChanged={props.onLibraryChanged}
          />
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={c.confirmTitle}
        description={c.confirm(chosen.map((a) => a.toUpperCase()).join(' and '), axes.z)}
        confirmLabel={c.confirmLabel}
        onConfirm={() => void start()}
      />
    </section>
  )
}

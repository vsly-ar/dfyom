// Work area calibration (hardening DF221), the first part of the Work area dialog: the axes to
// seek (Z unticked), a pre-flight confirm every time, `run.workArea.calibrate` (a job) with its
// progress from the run status and the dialog's Stop calibration, then the result: the travel
// between the switches, the far switch, the current mark, `$13n`; "Save to the machine in the
// library" writes the far marks through the dialog's `run.workArea.set`; `$13n` lines to copy only
// (Q219). A pending restore this connection did not write back by itself (DF237) shows with
// its lines and a button that writes them (`run.workArea.restoreSettings`).
// Doc: docs/modes/run.md#work-area-calibration-df221
import { useId, useState } from 'react'
import {
  seekMarks,
  seekSuggestions,
  switchSide,
  WORK_AREA_AXES,
  type SeekAxisResult,
  type WorkAreaAxis,
  type WorkAreaMarks,
} from '../../../../core/run/work-area'
import type { Envelope } from '../../../../core/run/grbl/envelope'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { Button, Checkbox, ConfirmDialog, ErrorMessage, Icon } from '../../ui'
import { formatLength, isConnected } from './machine-state'
import { useRun } from './run-store'
import styles from './Run.module.css'

const m = runMessages.workArea
const c = m.calibrate

interface Outcome {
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
}): React.JSX.Element {
  const { env, marks, margin, units, why, whyId, saving, write, copy } = props
  const { bridge } = useShell()
  const status = useRun((s) => s.status)
  const [axes, setAxes] = useState<Record<WorkAreaAxis, boolean>>({ x: true, y: true, z: false })
  const [confirming, setConfirming] = useState(false)
  const [running, setRunning] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState(false)
  const headingId = useId()
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => formatLength(mm, units)
  const chosen = WORK_AREA_AXES.filter((a) => axes[a])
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
    setOutcome(undefined)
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
      if (o?.ok === true) return setOutcome(o.value as Outcome)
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
  const settingOf = (i: number) =>
    env === undefined ? undefined : `$13${i} = ${f(env.travel[i]!)} ${unit}`

  return (
    <section aria-labelledby={headingId} data-work-area-calibration="">
      <p id={headingId} className={styles['sectionLabel']}>
        {c.heading}
      </p>
      <p className={styles['hint']}>{c.intro}</p>
      <div role="group" aria-label={c.axes} className={styles['buttons']}>
        {WORK_AREA_AXES.map((a) => (
          <Checkbox
            key={a}
            label={a === 'z' ? `${c.axis('Z')} (${c.zHint})` : c.axis(a.toUpperCase())}
            checked={axes[a]}
            disabled={running}
            onCheckedChange={(v) => setAxes((s) => ({ ...s, [a]: v === true }))}
          />
        ))}
      </div>
      <div className={styles['buttons']}>
        {running ? (
          <Button size="sm" onClick={stop}>
            {c.stop}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={why !== null || chosen.length === 0 || saving}
            aria-describedby={why === null ? undefined : whyId}
            onClick={() => setConfirming(true)}
          >
            {c.start}
          </Button>
        )}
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
        <>
          <table className={styles['settingsTable']} aria-label={c.result}>
            <thead>
              <tr>
                <th scope="col">{c.columns.axis}</th>
                <th scope="col">{c.columns.travel}</th>
                <th scope="col">{c.columns.far}</th>
                <th scope="col">{c.columns.current}</th>
                <th scope="col">{c.columns.setting}</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => {
                const i = WORK_AREA_AXES.indexOf(r.axis)
                const far =
                  env === undefined
                    ? undefined
                    : switchSide(env.homingMask, i) === 'max'
                      ? 'min'
                      : 'max'
                const current = far === undefined ? undefined : marks[r.axis]?.[far]
                return (
                  <tr
                    key={r.axis}
                    data-axis={r.axis}
                    data-lost-steps={r.lostSteps ? '' : undefined}
                  >
                    <th scope="row">{r.axis.toUpperCase()}</th>
                    <td className={styles['mono']}>{`${f(r.travel)} ${unit}`}</td>
                    <td className={styles['mono']}>{`${f(r.far)} ${unit}`}</td>
                    <td className={styles['mono']}>
                      {current === undefined ? m.unmarked : `${f(current)} ${unit}`}
                    </td>
                    <td className={styles['mono']}>{settingOf(i) ?? m.unmarked}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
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
                {c.save}
              </Button>
            </div>
          )}
          {suggestions.map((s) => (
            <div key={s.axis} className={styles['notice']} data-suggestion={s.setting}>
              <Icon name="info" />
              <div>
                <p className={styles['hint']}>
                  {(s.kind === 'raise' ? m.raise : m.lower)(
                    s.axis.toUpperCase(),
                    f(s.reach),
                    f(s.travel),
                    s.setting,
                    unit,
                  )}
                </p>
                <div className={styles['buttons']}>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Icon name="copy" />}
                    aria-label={m.copy(s.line)}
                    onClick={() => copy(s.line)}
                  >
                    <span className={styles['mono']}>{s.line}</span>
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={c.confirmTitle}
        description={c.confirm(chosen.map((a) => a.toUpperCase()).join(' and '))}
        confirmLabel={c.confirmLabel}
        onConfirm={() => void start()}
      />
    </section>
  )
}

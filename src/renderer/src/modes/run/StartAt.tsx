// The pre-flight's "Start at" (DF129 RC3, Q168): Beginning, the program's resume points (operation
// and pass starts, grouped by operation) or "Choose a line…" (any line, Q169), and for a start
// line the preview `run.job.check { fromLine }` returns: the lines skipped, the tool wait every
// lead-in makes (Q167, shown first and plainly), the findings of the line (in material, a ramp
// or helix with "Start at its first line", G91), and the lead-in's steps with its gCode behind a
// disclosure. `usePreflightStart` runs the check for both pre-flights (plan and file);
// `useStartPreview` gives the gCode panel and the 3D view the program and its start line.
// DF226 RO5: opened by a stopped row's "Resume from where it stopped…" the start is placed at the
// resume point at or before the stop line (said in a note, with the stop line itself a click away;
// a changed program offers the operation's start instead), and a start line has "Then: Stop after
// <operation> · Continue with the program" (`untilOperationEnd`, its lead-out among the steps).
// Doc: docs/modes/run-recovery.md#implementation-rc3, docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run-operations.md#resume-a-stopped-operation
import { useEffect, useId, useMemo, useState } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { ResumePoint } from '../../../../core/run/recovery'
import { runMessages } from '../../messages/run'
import { Button, ErrorMessage, FieldInput, Icon, SegmentedControl, Select } from '../../ui'
import { formatLength } from './machine-state'
import {
  startLineOf,
  useRun,
  useRunStore,
  type NearPoint,
  type PreflightCheck,
  type ResumePreviewView,
  type StartAt,
  pieceAskOf,
} from './run-store'
import { leadInSteps, startAtOptions, stepText, type StartAtValue } from './start-at'
import styles from './Run.module.css'

const m = runMessages.startAt

/** The program "Start at" offers: a loaded file's own lines, else the plan's from the check. */
export function useStartProgram():
  | {
      readonly lines: readonly string[]
      readonly sections: readonly { readonly fromLine: number; readonly label: string }[]
      readonly points: readonly ResumePoint[]
      readonly near?: NearPoint | undefined
    }
  | undefined {
  const file = useRun((s) => s.file)
  const planProgram = useRun((s) => s.startProgram)
  const open = useRun((s) => s.preflightOpen)
  // a file's resume points come with its preparation (the file worker, DF93)
  if (file?.state === 'ready')
    return open
      ? { lines: file.prepared.lines, sections: file.prepared.sections, points: file.points }
      : undefined
  return planProgram
}

/**
 * The pre-flight's check with its start line (`baseKey`: what else the check depends on):
 * runs `run.job.check` (with `fromLine` for a start line) while `canCheck`; `at` is what
 * `run.job.start` takes once the preview is in; `ready` is false while a chosen line waits for it.
 */
export function usePreflightStart(
  baseKey: string,
  setupId: string | undefined,
  canCheck: boolean,
  /** Resume from this operation or pass (M5): checked as it will start. */
  from?: string,
  /** An air pass with this lift (mm; undefined: the default one). */
  airPass?: {
    readonly lift: number | undefined
    readonly stockTop?: number | undefined
  },
  /** DF1238: the plan's pass marks (`cutPassMarks`). */
  marks = 0,
): {
  readonly current: Exclude<PreflightCheck, { state: 'idle' }> | undefined
  readonly startAt: StartAt
  readonly line: number | undefined
  readonly preview: ResumePreviewView | undefined
  readonly at:
    | {
        readonly fromLine: number
        readonly programHash: string
        readonly leadIn: number
        readonly untilOperationEnd?: boolean
      }
    | undefined
  readonly ready: boolean
  /** DF129 RC5: the preview is of another program than the interrupted run's (`startHash`). */
  readonly changed: boolean
  /** What the chosen start still needs before it can be checked or run (`ready` stays false). */
  readonly asks: { readonly ask: 'line' | 'changed'; readonly text: string } | null
} {
  const store = useRunStore()
  const check = useRun((s) => s.preflightCheck)
  const startAt = useRun((s) => s.startAt)
  const expected = useRun((s) => s.startHash)
  const stopAfter = useRun((s) => s.stopAfter)
  const points = useStartProgram()?.points
  const line = startLineOf(startAt)
  // DF694: what is left out and the piece decide the check too; the line stays last
  // (`useStartPreview`)
  const piece = useRun((s) => s.piece)
  const until = line !== undefined && stopAfter && thenOf(points, line) !== undefined
  const air = airPass !== undefined
  const lift = airPass?.lift
  const stockTop = airPass?.stockTop
  const key = `${baseKey}|${air ? `air${lift ?? ''} ${stockTop ?? ''}` : ''}|${from ?? ''}|${until ? 'until' : ''}|${piece ?? ''}|${marks}|${line ?? ''}`
  useEffect(() => {
    if (canCheck)
      void store.getState().checkRun(setupId, key, {
        fromLine: line,
        from,
        untilOperationEnd: until,
        marks,
        ...(air ? { airPass: { lift, stockTop } } : {}),
      })
  }, [canCheck, key, setupId, line, from, until, marks, air, lift, stockTop, store])
  const current = check.state !== 'idle' && check.key === key ? check : undefined
  const preview = current?.state === 'done' ? current.resume : undefined
  // a start from the recovery panel refers to the interrupted run's program (DF129 RC5)
  const changed =
    line !== undefined &&
    preview !== undefined &&
    expected !== undefined &&
    preview.programHash !== expected
  const at =
    line !== undefined && preview !== undefined && !changed
      ? {
          fromLine: preview.fromLine,
          programHash: preview.programHash,
          leadIn: preview.leadIn.length,
          // DF226 RO5: "Stop after" (only where a later operation follows)
          ...(stopAfter && thenOf(points, preview.fromLine) !== undefined
            ? { untilOperationEnd: true }
            : {}),
        }
      : undefined
  const ready = startAt.kind === 'beginning' || at !== undefined
  const asks = changed
    ? { ask: 'changed' as const, text: runMessages.preflight.planChanged }
    : startAt.kind !== 'beginning' && line === undefined
      ? { ask: 'line' as const, text: runMessages.preflight.lineGate }
      : null
  return { current, startAt, line, preview, at, ready, changed, asks }
}

/** "Start at" and, for a start line, its preview (inside the pre-flight dialog). */
export function StartAtSection({
  current,
  units,
}: {
  current: Exclude<PreflightCheck, { state: 'idle' }> | undefined
  units: UnitSystem
}): React.JSX.Element | null {
  const store = useRunStore()
  const startAt = useRun((s) => s.startAt)
  const expected = useRun((s) => s.startHash)
  const stopResume = useRun((s) => s.stopResume)
  const stopAfter = useRun((s) => s.stopAfter)
  const file = useRun((s) => (s.file?.state === 'ready' ? s.file : undefined))
  // an air pass runs to the program's end
  const air = useRun((s) => s.runKind === 'airPass')
  const program = useStartProgram()
  // DF226 RO5: the stop line's resume point, once the program's points are known
  useEffect(() => {
    if (program !== undefined && stopResume?.placed === false)
      store.getState().placeStopResume(program.points, program.near)
  }, [program, stopResume, store])
  const selectId = useId()
  const lineId = useId()
  const hintId = useId()
  const a = store.getState()
  const points = useMemo(() => program?.points ?? [], [program])
  // DF1222: near the last run's stop, as the program or the recovery panel says it
  const suggested = useRun((s) => s.status.lastRun?.interruption?.suggestion)
  const nears = useMemo(() => {
    const lines = [
      ...(program?.near === undefined ? [] : [program.near.line]),
      ...(suggested?.kind === 'near' ? [suggested.line] : []),
    ]
    const now = startLineOf(startAt)
    // one of them: the chosen one, when they differ
    return lines.includes(now ?? -1) ? [now!] : lines.slice(0, 1)
  }, [program, suggested, startAt])
  const options = useMemo(() => startAtOptions(points, nears), [points, nears])
  if (program === undefined)
    return current?.state === 'checking' ? <p className={styles['hint']}>{m.loading}</p> : null
  const total = program.lines.length
  // DF226 RO5: the operation "Then" is about (from the checked start once in)
  const asked = startLineOf(startAt)
  const from =
    current?.state === 'done' && current.resume !== undefined ? current.resume.fromLine : asked
  const then = from === undefined || air ? undefined : thenOf(points, from)
  const thenLabel = then === undefined ? undefined : (stopResume?.label ?? then.label)
  // a point the program does not list (the recovery panel's start of a run that itself started
  // at a line, DF129 RC5) shows as a chosen line
  const asLine =
    startAt.kind === 'line' ||
    (startAt.kind === 'point' &&
      !nears.includes(startAt.line) &&
      !points.some((p) => p.line === startAt.line))
  const value: StartAtValue =
    startAt.kind === 'beginning' ? 'beginning' : asLine ? 'line' : `p:${startAt.line}`
  const choose = (v: StartAtValue) => {
    if (v === 'beginning') a.setStartAt({ kind: 'beginning' })
    else if (v === 'line') a.setStartAt({ kind: 'line', line: startLineOf(startAt) })
    else a.setStartAt({ kind: 'point', line: Number(v.slice(2)) })
  }
  /** A line from a finding's or a hint's button: a resume point when it is one. */
  const goTo = (n: number) =>
    a.setStartAt(
      points.some((p) => p.line === n) ? { kind: 'point', line: n } : { kind: 'line', line: n },
    )
  return (
    <section className={styles['startAt']} aria-labelledby={selectId}>
      <div className={styles['startAtFields']}>
        <label id={selectId} htmlFor={`${selectId}-select`} className={styles['rowLabel']}>
          {m.label}
        </label>
        <Select id={`${selectId}-select`} options={options} value={value} onValueChange={choose} />
        {asLine ? (
          <LineField
            // a line set from a button shows in the field
            key={startLineOf(startAt) ?? ''}
            id={lineId}
            hintId={hintId}
            total={total}
            line={startLineOf(startAt)}
            onLine={(n) => a.setStartAt({ kind: 'line', line: n })}
          />
        ) : null}
      </div>
      {points.length === 0 && startAt.kind === 'beginning' ? (
        <p className={styles['hint']}>{m.noPoints}</p>
      ) : null}
      {stopResume !== undefined && asked !== undefined && stopResume.placed ? (
        <StopNote
          points={points}
          label={stopResume.label}
          stop={stopResume.stopLine}
          at={asked}
          near={nears.includes(asked)}
          onStop={() => a.setStartAt({ kind: 'line', line: stopResume.stopLine })}
        />
      ) : startAt.kind === 'point' && startAt.snappedFrom !== undefined ? (
        <div className={styles['notice']} role="note">
          <Icon name="info" />
          <div>
            <p className={styles['why']}>{m.snapped(startAt.snappedFrom, startAt.line)}</p>
            <div className={styles['buttons']}>
              <Button
                size="sm"
                onClick={() => a.setStartAt({ kind: 'line', line: startAt.snappedFrom })}
              >
                {m.useAnyway(startAt.snappedFrom)}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {/* DF129 RC5: the recovery panel's start refers to the interrupted run's program */}
      {expected !== undefined &&
      startLineOf(startAt) !== undefined &&
      current?.state === 'done' &&
      current.resume !== undefined &&
      current.resume.programHash !== expected ? (
        <div className={styles['notice']} data-tone="warning" role="note">
          <Icon name="warning" />
          <div>
            <p className={styles['why']}>
              {stopResume !== undefined
                ? file === undefined
                  ? m.stopChanged(stopResume.label)
                  : m.stopChangedFile
                : file === undefined
                  ? runMessages.recovery.choose.changedHint
                  : runMessages.recovery.choose.fileChangedHint}
            </p>
            {stopResume?.id !== undefined && file === undefined ? (
              <div className={styles['buttons']}>
                <Button size="sm" onClick={() => a.openResume(stopResume.id)}>
                  {m.stopChangedAction(stopResume.label)}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {thenLabel === undefined ? null : (
        <ThenChoice label={thenLabel} stopAfter={stopAfter} onChange={(v) => a.setStopAfter(v)} />
      )}
      {startLineOf(startAt) === undefined ? null : (
        <StartPreview
          current={current}
          units={units}
          asked={startAt.kind === 'line' ? startAt.line : undefined}
          onLine={goTo}
          until={stopAfter ? thenLabel : undefined}
          near={asked !== undefined && nears.includes(asked)}
        />
      )}
    </section>
  )
}

/**
 * DF226 RO5: the operation a start at `line` runs in, when a later operation follows it (else
 * "Stop after" changes nothing): its label from the program's operation starts (the tool part of a
 * section label dropped).
 */
export function thenOf(
  points: readonly ResumePoint[] | undefined,
  line: number,
): { readonly label: string } | undefined {
  const starts = (points ?? []).filter((p) => p.kind === 'operation')
  if (!starts.some((p) => p.line > line)) return undefined
  const holding = starts.filter((p) => p.line <= line).at(-1) ?? starts[0]
  const raw = holding?.label ?? ''
  const label = raw.replace(/(^| · )tool \d+: .*$/i, '').trim()
  return { label: label !== '' ? label : raw !== '' ? raw : m.thisOperation }
}

/** DF226 RO5: "Then: Stop after <operation> · Continue with the program" (OQ9). */
function ThenChoice({
  label,
  stopAfter,
  onChange,
}: {
  label: string
  stopAfter: boolean
  onChange(stopAfter: boolean): void
}): React.JSX.Element {
  const hintId = useId()
  return (
    <div className={styles['startAtThen']} data-then="">
      <span className={styles['rowLabel']}>{m.then}</span>
      <SegmentedControl
        label={m.then}
        size="sm"
        options={[
          { value: 'stop', label: m.thenStopAfter(label) },
          { value: 'continue', label: m.thenContinue },
        ]}
        value={stopAfter ? 'stop' : 'continue'}
        onValueChange={(v) => onChange(v === 'stop')}
        aria-describedby={hintId}
        className={styles['startAtThenChoice']}
      />
      <p id={hintId} className={`${styles['hint']} ${styles['startAtHint']}`}>
        {stopAfter ? m.thenStopHint(label) : m.thenContinueHint}
      </p>
    </div>
  )
}

/**
 * DF226 RO5: where "Resume from where it stopped…" starts: the pass (or operation) start chosen
 * for the stop line, and the stop line itself a click away (with the lead-in's findings there).
 */
function StopNote({
  points,
  label,
  stop,
  at,
  near,
  onStop,
}: {
  points: readonly ResumePoint[] | undefined
  label: string
  stop: number
  at: number
  /** DF1222: `at` is near the stop, not a pass's start. */
  near: boolean
  onStop(): void
}): React.JSX.Element {
  // the pass number as "Start at" counts them: the operation start is pass 1
  const list = points ?? []
  const opStart = list.filter((p) => p.kind === 'operation' && p.line <= at).at(-1)?.line ?? 0
  const pass = list.filter((p) => p.kind === 'pass' && p.line > opStart && p.line <= at).length + 1
  // DF1551: the stop line itself mostly lies inside its pass
  const inside = points !== undefined && !list.some((p) => p.line === at)
  return (
    <div className={styles['notice']} role="note" data-stop-note="">
      <Icon name="info" />
      <div>
        <p className={styles['why']}>
          {near ? m.stopNear(label, at, stop) : m.stopSnapped(label, pass, at, stop, inside)}
        </p>
        {at === stop ? null : (
          <div className={styles['buttons']}>
            <Button size="sm" onClick={onStop}>
              {m.stopLineAnyway(stop)}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

/** "Choose a line…"'s number field: checked on Enter or when it loses the focus. */
function LineField({
  id,
  hintId,
  total,
  line,
  onLine,
}: {
  id: string
  hintId: string
  total: number
  line: number | undefined
  onLine(n: number): void
}): React.JSX.Element {
  const [text, setText] = useState(line === undefined ? '' : String(line))
  const n = Number(text.replace(/[,\s]/g, ''))
  const valid = text.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= total
  const commit = () => {
    if (valid && n !== line) onLine(n)
  }
  return (
    <>
      <label htmlFor={id} className={styles['rowLabel']}>
        {m.lineField}
      </label>
      <div className={styles['lineField']}>
        <FieldInput
          id={id}
          inputMode="numeric"
          value={text}
          aria-describedby={hintId}
          aria-invalid={text.trim() !== '' && !valid}
          onChange={(e) => setText(e.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            commit()
          }}
        />
      </div>
      <p id={hintId} className={`${styles['hint']} ${styles['startAtHint']}`}>
        {m.lineHint(total)}
      </p>
    </>
  )
}

/** The checked start: skipped lines, the tool wait, the findings, the lead-in's steps. */
function StartPreview({
  current,
  units,
  asked,
  onLine,
  until,
  near = false,
}: {
  current: Exclude<PreflightCheck, { state: 'idle' }> | undefined
  units: UnitSystem
  /** The line typed behind "Choose a line…" (its resume-point hint). */
  asked: number | undefined
  onLine(n: number): void
  /** DF226 RO5: "Stop after" this operation: the program ends at its end with the lead-out. */
  until?: string | undefined
  /** DF1222: near a stop, where the tool goes down in what it has cut. */
  near?: boolean
}): React.JSX.Element {
  if (current === undefined || current.state === 'checking')
    return (
      <p className={styles['hint']} aria-live="polite">
        {m.checking}
      </p>
    )
  // the piece is asked for above
  if (current.state === 'failed' && pieceAskOf(current.error) !== undefined) return <></>
  if (current.state === 'failed')
    // DF228: one banner titled by the refusal, no frame around it (a dialog: its sentence shows)
    return <ErrorMessage error={current.error} title={m.failed} />
  const preview = current.resume
  if (preview === undefined) return <></>
  const { steps, unit } = leadInSteps(preview.leadIn)
  const wait = steps.find((s) => s.kind === 'toolWait')
  const len = (mm: number) => formatLength(mm, units)
  const warnings = preview.findings.flatMap((f): { key: string; text: string; from?: number }[] =>
    f.rule === 'inMaterial'
      ? near
        ? []
        : [
            {
              key: 'inMaterial',
              text: m.findings.inMaterial(len(f.z), runMessages.dro.units[units]),
            },
          ]
      : f.rule === 'ramp'
        ? [{ key: 'ramp', text: m.findings.ramp(f.helix, f.from), from: f.from }]
        : f.rule === 'incremental'
          ? [{ key: 'incremental', text: m.findings.incremental }]
          : [],
  )
  // a typed line that is not a resume point: the nearest ones, a click away
  const notAPoint = asked !== undefined && preview.before !== preview.fromLine
  return (
    <div className={styles['startPreview']} aria-live="polite">
      <p className={styles['hint']}>{m.skipped(preview.fromLine)}</p>
      {wait?.kind === 'toolWait' ? (
        <div className={styles['toolWait']} role="note">
          <Icon name="flat-end-mill" />
          <div>
            <p className={styles['toolWaitTitle']}>{m.toolWaitTitle(wait.n, wait.name)}</p>
            <p className={styles['why']}>{m.toolWaitText(wait.surface, wait.spot)}</p>
          </div>
        </div>
      ) : null}
      {warnings.length > 0 ? (
        <div className={styles['notice']} data-tone="warning" role="note">
          <Icon name="warning" />
          <div>
            {warnings.map((w) => (
              <p key={w.key} className={styles['why']}>
                {w.text}
              </p>
            ))}
            {warnings.flatMap(({ key, from }) =>
              from === undefined
                ? []
                : [
                    <div key={`${key}-action`} className={styles['buttons']}>
                      <Button size="sm" onClick={() => onLine(from)}>
                        {m.findings.rampAction(from)}
                      </Button>
                    </div>,
                  ],
            )}
          </div>
        </div>
      ) : null}
      {notAPoint ? (
        <div className={styles['notice']} role="note">
          <Icon name="info" />
          <div>
            <p className={styles['why']}>{m.notAPoint(preview.fromLine)}</p>
            <div className={styles['buttons']}>
              {preview.before === undefined ? null : (
                <Button size="sm" onClick={() => onLine(preview.before!)}>
                  {m.usePoint(preview.before, 'before')}
                </Button>
              )}
              {preview.after === undefined ? null : (
                <Button size="sm" onClick={() => onLine(preview.after!)}>
                  {m.usePoint(preview.after, 'after')}
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : null}
      <section className={styles['leadIn']} aria-label={m.leadIn}>
        <h3 className={styles['leadInTitle']}>{m.leadIn}</h3>
        <p className={styles['hint']}>{m.leadInIntro}</p>
        <ol className={styles['leadInSteps']}>
          {steps.map((s, i) => (
            <li key={i} data-kind={s.kind}>
              {stepText(s, unit)}
            </li>
          ))}
          <li data-kind="program">
            {until === undefined
              ? m.steps.program(preview.fromLine)
              : m.steps.programUntil(preview.fromLine, until)}
          </li>
          {until === undefined ? null : <li data-kind="leadOut">{m.steps.leadOut}</li>}
        </ol>
        <details className={styles['leadInCode']}>
          <summary>{m.leadInCode}</summary>
          <pre className={styles['mono']}>{preview.leadIn.join('\n')}</pre>
        </details>
      </section>
    </div>
  )
}

/**
 * DF129 RC3: the program and start line the gCode panel and the 3D view show while the pre-flight
 * has a start line and no run streams; undefined otherwise.
 */
export function useStartPreview():
  | {
      readonly lines: readonly string[]
      readonly sections: readonly { readonly fromLine: number; readonly label: string }[]
      readonly start: number
    }
  | undefined {
  const open = useRun((s) => s.preflightOpen)
  const running = useRun((s) => s.status.job !== undefined)
  const startAt = useRun((s) => s.startAt)
  const check = useRun((s) => s.preflightCheck)
  const file = useRun((s) => s.file)
  const planProgram = useRun((s) => s.startProgram)
  const air = useRun((s) => s.runKind === 'airPass')
  const line = startLineOf(startAt)
  if (!open || running || line === undefined) return undefined
  const program =
    file?.state === 'ready' && !air
      ? { lines: file.prepared.lines, sections: file.prepared.sections }
      : planProgram
  if (program === undefined) return undefined
  // the checked start (a tool-change marker passed over) once the check of this line is in
  const resume = check.state === 'done' && check.key.endsWith(`|${line}`) ? check.resume : undefined
  return { lines: program.lines, sections: program.sections, start: resume?.fromLine ?? line }
}

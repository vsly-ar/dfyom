// The air pass in the window: the pre-flight's "Run: Cut | Air pass" with the lift, what it does
// to the program (lowest point, lowered retracts, a low lift to confirm, the spindle) and the
// cut's own findings; the chip and the end note of an air pass. The info tone throughout: an air
// pass is never shown as a warning, and never as a cut.
// Doc: docs/modes/run-air-pass.md#ui, docs/conventions/ui.md#run-mode-safety-ui
import { notStarted } from '../../../../core/run/not-started'
import { useState } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import {
  Checkbox,
  Field,
  FieldInput,
  Icon,
  Info,
  LabelInfo,
  SegmentedControl,
  StatusChip,
} from '../../ui'
import { parseGoToField } from './GoToDialog'
import { formatLength } from './machine-state'
import { refusalLines, softLimitText } from './soft-limits'
import { useRun, useRunStore, type PreflightCheck, type RunEnd } from './run-store'
import styles from './Run.module.css'

const m = runMessages.airPass
type Check = Exclude<PreflightCheck, { state: 'idle' }> | undefined

/** "Run: Cut · Air pass": what the primary button starts. */
export function RunKindChoice(): React.JSX.Element {
  const store = useRunStore()
  const kind = useRun((s) => s.runKind)
  return (
    <div className={styles['startAtThen']} data-run-kind={kind}>
      <LabelInfo
        as="span"
        className={styles['rowLabel']}
        label={runMessages.about(m.name)}
        info={runTip('airPass', m.info)}
      >
        {m.choice}
      </LabelInfo>
      <SegmentedControl
        label={m.choice}
        size="sm"
        options={[
          { value: 'cut', label: m.cut },
          { value: 'airPass', label: m.name },
        ]}
        value={kind}
        onValueChange={(v) => store.getState().setRunKind(v)}
        className={styles['startAtThenChoice']}
      />
    </div>
  )
}

/** The lift and what it gives, from the check. */
export function AirPassSettings({
  check,
  units,
  manualSpindle,
  ofFile = false,
}: {
  check: Check
  units: UnitSystem
  manualSpindle: boolean
  /** A gCode file: its stock top is the user's to say. */
  ofFile?: boolean
}): React.JSX.Element {
  const store = useRunStore()
  const stockTop = useRun((s) => s.airStockTop)
  const lift = useRun((s) => s.airLift)
  const confirmed = useRun((s) => s.airLowLift)
  const unit = runMessages.dro.units[units]
  const len = (mm: number) => formatLength(mm, units)
  const air = check?.state === 'done' ? check.airPass : undefined
  return (
    <section className={styles['airPass']} aria-label={m.name}>
      {ofFile ? (
        <LengthField
          label={m.stockTop}
          info={runTip('airPass', m.stockTopHint)}
          invalidText={m.stockTopInvalid}
          // what the file says, once the check has read it (DF1557)
          value={stockTop ?? air?.stockTop}
          units={units}
          onChange={(mm) => store.getState().setAirStockTop(mm)}
        />
      ) : null}
      <LengthField
        label={m.lift}
        info={runTip('airPass', m.liftHint)}
        invalidText={m.liftInvalid}
        min={0}
        // the default lift, once the check knows it, shows in the field
        value={lift ?? air?.lift}
        units={units}
        onChange={(mm) => store.getState().setAirLift(mm)}
      />
      <div className={styles['airPassFacts']} aria-live="polite">
        {air === undefined ? null : (
          <span data-air-gap="">
            {air.gap >= 0 ? m.over(len(air.gap), unit) : m.into(len(-air.gap), unit)}
          </span>
        )}
        {air === undefined || air.lowered === 0 ? null : (
          <LabelInfo
            as="span"
            label={runMessages.about(m.lowered(air.lowered))}
            info={runTip('airPass', m.loweredHint)}
          >
            {m.lowered(air.lowered)}
          </LabelInfo>
        )}
        {manualSpindle ? (
          <span className={styles['labelInfo']} data-spindle-by-hand="">
            <StatusChip tone="warning">{m.spindleManual}</StatusChip>
            <Info label={runMessages.about(m.spindleManual)} align="start">
              {runTip('airPass', m.spindleManualHint)}
            </Info>
          </span>
        ) : (
          <LabelInfo
            as="span"
            label={runMessages.about(m.spindle)}
            info={runTip('airPass', m.spindleHint)}
          >
            {m.spindle}
          </LabelInfo>
        )}
      </div>
      {air?.low === true ? (
        <div className={styles['notice']} data-tone="warning" role="group" aria-label={m.low}>
          <Icon name="warning" />
          <div>
            <LabelInfo
              className={styles['why']}
              label={runMessages.about(m.low)}
              info={runTip('airPass', m.lowHint(len(air.defaultLift), unit))}
            >
              <strong>{m.low}</strong>
            </LabelInfo>
            <Checkbox
              label={m.lowConfirm}
              checked={confirmed}
              onCheckedChange={(c) => store.getState().setAirLowLift(c === true)}
            />
          </div>
        </div>
      ) : null}
    </section>
  )
}

/** Kept as typed until Enter or the field is left; empty: the default. */
function LengthField({
  label,
  info,
  invalidText,
  min = -Infinity,
  value,
  units,
  onChange,
}: {
  label: string
  info: ReturnType<typeof runTip>
  invalidText: string
  min?: number
  value: number | undefined
  units: UnitSystem
  onChange(mm: number | undefined): void
}): React.JSX.Element {
  const shown = value === undefined ? '' : formatLength(value, units)
  // what is being typed: a check that ends meanwhile does not take it away
  const [typed, setTyped] = useState<string>()
  const text = typed ?? shown
  const mm = parseGoToField(text, units)
  const invalid = text.trim() !== '' && (mm === undefined || mm < min)
  const commit = () => {
    if (invalid) return
    setTyped(undefined)
    if (text !== shown) onChange(mm)
  }
  return (
    <Field
      label={label}
      info={info}
      messages={invalid ? [{ id: 'length', severity: 'error', text: invalidText }] : []}
    >
      <FieldInput
        unit={runMessages.dro.units[units]}
        inputMode="decimal"
        value={text}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          // Enter takes the value; it never starts the machine
          if (e.key !== 'Enter') return
          e.preventDefault()
          commit()
        }}
      />
    </Field>
  )
}

/** What the cut itself would be refused for at this work zero: told, never blocking the air pass. */
export function CutFindings({
  check,
  units,
}: {
  check: Check
  units: UnitSystem
}): React.JSX.Element | null {
  const cut = check?.state === 'done' ? (check.airPass?.cut ?? []) : []
  if (cut.length === 0) return null
  const lines = refusalLines(cut, units)
  return (
    <div className={styles['notice']} data-tone="warning" role="note" data-cut-findings="">
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={runMessages.about(m.cutFindings)}
          info={runTip('airPass', m.cutFindingsHint)}
        >
          <strong>{m.cutFindings}</strong>
        </LabelInfo>
        <ul className={styles['refusalAxes']}>
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
          {/* a finding without an axis to move (the work area, the tool-change height) */}
          {cut
            .filter((f) => refusalLines([f], units).length === 0)
            .map((f, i) => (
              <li key={i}>{softLimitText(f, units)}</li>
            ))}
        </ul>
      </div>
    </div>
  )
}

/** The refusal of an air pass (`run.airPass`) in the project's unit. */
export function airPassFailure(
  error: AppErrorData,
  units: UnitSystem,
): { readonly title: string; readonly message: string } {
  const unit = runMessages.dro.units[units]
  const issue = error.issues[0]
  // rounded up: what is asked for is enough
  const up = (v: unknown) => formatLength(Math.ceil(Number(v) * 100) / 100, units)
  const p = issue?.params ?? {}
  const f = m.failure
  if (issue?.rule === 'airPassStockHeight')
    return { title: f.stockTopTitle, message: f.stockTopHint }
  if (issue?.rule === 'airPassTooLow')
    return { title: f.tooLowTitle, message: f.tooLowHint(up(-Number(p['gap'])), unit) }
  if (issue?.rule === 'airPassRaise')
    return { title: f.raiseTitle, message: f.raiseHint(up(p['least']), unit) }
  if (issue?.rule === 'airPassMachineLow')
    return { title: f.machineLowTitle, message: f.machineLowHint(up(p['under']), unit) }
  // a line of a file it cannot raise: the message names it
  if (typeof p['line'] === 'number')
    return { title: f.lineTitle(p['line']), message: issue!.message }
  if (issue?.rule === 'airPassNoRoom' && typeof p['over'] === 'number')
    return { title: f.noRoomTitle, message: f.overHint(up(p['over']), unit) }
  if (issue?.rule === 'airPassNoRoom') {
    const fits = p['fits']
    const down = typeof fits === 'number' ? Math.floor(fits * 100) / 100 : undefined
    return {
      title: f.noRoomTitle,
      message: f.noRoomHint(
        up(p['missing']),
        down === undefined ? undefined : formatLength(down, units),
        unit,
      ),
    }
  }
  return { title: m.failed, message: issue?.message ?? error.message }
}

/** The Run group's first line while an air pass runs. */
export function AirPassChip({
  lift,
  units,
}: {
  lift: number
  units: UnitSystem
}): React.JSX.Element {
  return (
    <p className={styles['labelInfo']} data-air-pass="">
      <StatusChip tone="info">
        {m.chip(formatLength(lift, units), runMessages.dro.units[units])}
      </StatusChip>
      <Info label={runMessages.about(m.name)} align="start">
        {runTip('airPass', m.info)}
      </Info>
    </p>
  )
}

/** How an air pass ended: never "Run complete", and never with a way to resume it. */
export function AirPassEndNote({ ended }: { ended: RunEnd }): React.JSX.Element {
  const text =
    ended.kind === 'done'
      ? m.done(runMessages.progress.elapsed(ended.summary.elapsedSeconds))
      : ended.kind === 'stopped'
        ? ended.beforeStart === true
          ? runMessages.progress.stoppedBefore
          : m.stopped
        : notStarted(ended.error)
          ? m.notStarted
          : m.failed
  return (
    <p className={styles['endNote']} data-kind={ended.kind} data-air-pass="" role="status">
      <StatusChip tone={ended.kind === 'failed' ? 'warning' : 'info'}>{text}</StatusChip>
      <Info label={runMessages.about(text)} align="end" testId="end-info">
        {runTip('airPass', ended.kind === 'done' ? m.doneHint : m.stoppedHint)}
      </Info>
    </p>
  )
}

// The run inspector's "Overrides" section (M6, sliders DF85): feed and spindle each with a slider
// over the controller's override range (GRBL 10–200 %), capped by the machine's max feed and
// spindle speed for the programmed F and S, the spindle floored at its minimum speed (DF86
// follow-up), "−10 %"/"+10 %" buttons, arrow keys for 1 % and
// "Reset" to 100 %; rapids at 100/50/25 %. The values are the ones GRBL reports (`Ov`), next to
// the resulting F and S while a run streams. A slider drag is debounced and one target is in
// flight at a time; a value other than 100 % is marked and explained.
// Doc: docs/modes/run-machine.md#overrides-m6, docs/conventions/ui.md#run-mode-safety-ui
import { useEffect, useId, useRef, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import {
  overrideCap,
  overrideLimits,
  type OverrideKind,
  type OverrideLimits,
} from '../../../../core/run/override'
import type { RunStatus } from '../../../../core/run/service'
import type { SettledStatus } from './settled-status'
import { runMessages, runTip, runTips } from '../../messages/run'
import {
  Button,
  Info,
  InfoSlot,
  InspectorGroup,
  SegmentedControl,
  Slider,
  useInfoSlotHost,
  Tooltip,
} from '../../ui'
import type { HotkeyMarks } from '../../shell/app-hotkeys'
import { useLibraryItems } from '../plan/usePlan'
import { formatFeed } from './machine-state'
import { machineOverrideLimits, type MachineOverrideLimits } from './plan-info'
import { NO_PLAN, useRun, type OverrideChange } from './run-store'
import { overrideViews, RUN_INFO } from './runInfoViews'
import type { FoldState } from './run-view'
import styles from './Run.module.css'

const m = runMessages.overrides
const RAPIDS = ['100', '50', '25'] as const
type Rapid = (typeof RAPIDS)[number]

/** Quiet time of a slider drag before its value is sent (ms); the release sends at once. */
export const OVERRIDE_DEBOUNCE_MS = 150

/** The override limits of the chosen plan's machine, or the manual-control machine (DF85). */
export function useMachineOverrideLimits(doc: ProjectDoc | undefined): MachineOverrideLimits {
  const planId = useRun((s) => s.planId)
  const machineId = useRun((s) => s.machineId)
  const machines = useLibraryItems('machine')
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  return machineOverrideLimits(plan, machines, machineId)
}

type OverridesStatus = Omit<SettledStatus, 'job'> & {
  readonly job?: SettledStatus['job'] & Partial<Pick<NonNullable<RunStatus['job']>, 'programmed'>>
}

/** Folded, what is not at 100 %: "Feed 80 %". */
function changedSummary(ov: OverridesStatus['overrides']): string | undefined {
  if (ov === undefined) return undefined
  const changed = (
    [
      [m.feed, ov.feed],
      [m.spindle, ov.spindle],
      [m.rapids, ov.rapid],
    ] as const
  ).filter(([, v]) => v !== 100)
  return changed.length === 0 ? undefined : changed.map(([l, v]) => `${l} ${v} %`).join(' · ')
}

export function OverridesSection({
  status,
  onChange,
  machine = {},
  units = 'mm',
  controller = overrideLimits('grbl'),
  feedDownKey,
  fold,
}: {
  /** `programmed`: the F and S of the last acknowledged line, which the overrides scale. */
  status: OverridesStatus
  onChange: (change: OverrideChange) => Promise<void> | void
  machine?: MachineOverrideLimits
  units?: UnitSystem
  /** The connected controller's override limits (data, per controller kind). */
  controller?: OverrideLimits
  /** DF1477: the hotkey of the feed's − (there is none for +). */
  feedDownKey?: HotkeyMarks | undefined
  /** DF1674: folds, as the navigator says; absent: always open. */
  fold?: FoldState | undefined
}): React.JSX.Element {
  const ov = status.overrides
  // a critical alarm waits for a reset: GRBL takes no override then
  const disabled =
    status.alarm !== undefined && (status.alarm.code === 1 || status.alarm.code === 2)
  const programmed = status.job?.programmed
  // DF234 LZ4: in a run's laser part it scales the marks' power, never above what they say
  const laserRun = status.laserMode === true && status.job !== undefined
  const noSpindle =
    machine.spindleControl === 'manual' && !laserRun
      ? m.noSpindleManualHint
      : status.laserMode === true && !laserRun
        ? m.noSpindleLaserHint
        : undefined
  const rapid = String(ov?.rapid ?? 100) as Rapid
  return (
    // DF228 RL4: "Overrides apply until reset …" is the section's (i), not a line that appears
    <InspectorGroup
      title={m.title}
      info={runTips.overrides}
      infoLabel={runMessages.about(m.title)}
      {...(fold === undefined ? {} : { collapsible: true, ...fold, summary: changedSummary(ov) })}
      data-run-overrides=""
    >
      <OverrideRow
        which="feed"
        label={m.feed}
        value={ov?.feed}
        range={controller.feed}
        programmed={programmed?.feed}
        machineMax={machine.maxFeed}
        disabled={disabled}
        units={units}
        onChange={onChange}
        minusKey={feedDownKey}
      />
      <OverrideRow
        which="spindle"
        label={laserRun ? m.laserPower : m.spindle}
        value={ov?.spindle}
        range={laserRun ? { ...controller.spindle, max: 100 } : controller.spindle}
        programmed={laserRun ? undefined : programmed?.spindle}
        machineMax={laserRun ? undefined : machine.maxSpindle}
        machineMin={laserRun ? undefined : machine.minSpindle}
        {...(laserRun ? { note: m.capLaserHint } : {})}
        disabled={disabled}
        units={units}
        onChange={onChange}
        {...(noSpindle === undefined ? {} : { unavailable: noSpindle })}
      />
      <div className={`${styles['overrideRow']} ${styles['overrideRapidsRow']}`}>
        <span className={styles['overrideLabelInfo']}>
          <span className={styles['overrideLabel']} aria-hidden="true">
            {m.rapids}
          </span>
          <Info label={runMessages.about(m.rapids)} align="start" testId="override-rapids-info">
            {runTips.rapidOverride}
          </Info>
        </span>
        <SegmentedControl<Rapid>
          label={m.rapids}
          size="sm"
          disabled={disabled}
          className={styles['overrideRapids']}
          options={RAPIDS.map((v) => ({ value: v, label: `${v} %` }))}
          value={RAPIDS.includes(rapid) ? rapid : '100'}
          onValueChange={(v) => void onChange({ rapid: Number(v) as 100 | 50 | 25 })}
        />
      </div>
    </InspectorGroup>
  )
}

function OverrideRow({
  which,
  label,
  value,
  range,
  programmed,
  machineMax,
  machineMin,
  disabled,
  unavailable,
  note,
  units,
  onChange,
  minusKey,
}: {
  which: OverrideKind
  label: string
  /** As GRBL reports it; undefined before the first `Ov`. */
  value: number | undefined
  range: { min: number; max: number }
  programmed: number | undefined
  machineMax: number | undefined
  /** The spindle's usable minimum speed (rpm): the floor of the spindle override. */
  machineMin?: number | undefined
  disabled: boolean
  /** Why this override does not exist on the machine. */
  unavailable?: string
  /** What it scales here, when that is not the spindle. */
  note?: string
  units: UnitSystem
  onChange: (change: OverrideChange) => Promise<void> | void
  minusKey?: HotkeyMarks | undefined
}): React.JSX.Element {
  const reasonId = useId()
  const slot = useInfoSlotHost()
  const cap = overrideCap(range, programmed, machineMax, machineMin)
  // the target being dragged or sent; the reported value shows once nothing is pending
  const [draft, setDraft] = useState<number | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // `last`: the target sent last (a key press commits before its change event re-arms the
  // debounce, which then must not send the same target again)
  const flight = useRef<{ busy: boolean; next: number | undefined; last: number | undefined }>({
    busy: false,
    next: undefined,
    last: undefined,
  })
  useEffect(() => () => clearTimeout(timer.current), [])
  const off = disabled || unavailable !== undefined

  /** One target in flight at a time; the latest one waiting goes next. */
  const send = async (target: OverrideChange[OverrideKind]): Promise<void> => {
    const f = flight.current
    if (f.busy) {
      if (typeof target === 'number') f.next = target
      return
    }
    f.busy = true
    f.last = typeof target === 'number' ? target : undefined
    try {
      await onChange({ [which]: target })
      while (f.next !== undefined) {
        const next = f.next
        f.next = undefined
        if (next === f.last) continue
        f.last = next
        await onChange({ [which]: next })
      }
    } finally {
      f.busy = false
      setDraft(undefined)
    }
  }
  const sendNow = (target: number) => {
    clearTimeout(timer.current)
    setDraft(target)
    void send(target)
  }

  const shown = draft ?? value
  const pct = shown ?? 100
  const effective =
    programmed === undefined
      ? undefined
      : which === 'feed'
        ? programmed > 0
          ? m.effectiveFeed(
              formatFeed((programmed * pct) / 100, units),
              runMessages.dro.feedUnits[units],
            )
          : undefined
        : programmed > 0
          ? m.effectiveSpindle((programmed * pct) / 100)
          : m.spindleOff
  const capReason =
    cap.by === 'machine' && machineMax !== undefined
      ? which === 'feed'
        ? m.capFeedHint(cap.max, formatFeed(machineMax, units), runMessages.dro.feedUnits[units])
        : m.capSpindleHint(cap.max, machineMax)
      : undefined
  const floorReason =
    cap.floorBy === 'machine' && machineMin !== undefined
      ? m.floorSpindleHint(cap.min, machineMin)
      : undefined
  const reasons = [floorReason, capReason].filter((x) => x !== undefined)
  const reason = unavailable ?? (reasons.length === 0 ? undefined : reasons.join(' '))
  const reasonShort =
    unavailable !== undefined
      ? m.noOverride
      : [
          floorReason === undefined ? undefined : m.minShort(cap.min),
          capReason === undefined ? undefined : m.maxShort(cap.max),
        ]
          .filter((x) => x !== undefined)
          .join(' · ')
  // ±10 %: GRBL's own coarse step unless the machine cap or floor ends the range first (a value
  // below the floor, e.g. set before the run, goes up to the floor at once)
  const step = (dir: 1 | -1) => {
    // a step ends a pending drag: its debounced target would follow and undo the step
    clearTimeout(timer.current)
    const v = value ?? 100
    if (dir > 0 && cap.by === 'machine' && v + 10 > cap.max) return sendNow(cap.max)
    if (cap.floorBy === 'machine' && v + dir * 10 < cap.min) return sendNow(cap.min)
    void send(dir > 0 ? '+10' : '-10')
  }
  return (
    <div className={styles['overrideItem']} role="group" aria-label={label}>
      <div className={styles['overrideHead']}>
        {/* DF228 RL5: an active (i): programmed vs actual over the override range */}
        <span className={styles['overrideLabelInfo']}>
          <span className={styles['overrideLabel']}>{label}</span>
          <InfoSlot value={slot.el}>
            <Info
              label={runMessages.about(label)}
              align="start"
              testId={`override-${which}-info`}
              {...(note === undefined
                ? {
                    active: overrideViews(
                      { which, range, programmed, machineMax, machineMin, value },
                      units,
                    ),
                    infoId: which === 'feed' ? RUN_INFO.feed : RUN_INFO.spindle,
                  }
                : {})}
            >
              {which === 'feed'
                ? runTips.feedOverride
                : note === undefined
                  ? runTips.spindleOverride
                  : runTip('laser', note)}
            </Info>
          </InfoSlot>
        </span>
        <span
          className={styles['overrideValue']}
          data-changed={shown !== undefined && shown !== 100 ? '' : undefined}
        >
          {shown === undefined ? m.unknown : m.percent(shown)}
        </span>
        <span className={styles['overrideEffective']}>{effective ?? ''}</span>
        <Button
          size="sm"
          variant="ghost"
          aria-label={m.resetLabel(label)}
          disabled={off || value === undefined || value === 100}
          onClick={() => {
            clearTimeout(timer.current)
            setDraft(100)
            void send('reset')
          }}
        >
          {m.reset}
        </Button>
      </div>
      {slot.slot}
      <div className={styles['overrideControl']}>
        <Tooltip
          content={m.minusLabel(label)}
          side="top"
          {...(minusKey === undefined ? {} : { shortcut: minusKey.shortcut })}
        >
          <Button
            size="sm"
            aria-label={m.minusLabel(label)}
            {...minusKey?.attrs}
            disabled={
              off ||
              (value !== undefined &&
                (cap.floorBy === 'machine' ? value <= cap.min : value - 10 < range.min))
            }
            onClick={() => step(-1)}
          >
            {m.minus}
          </Button>
        </Tooltip>
        <Slider
          size="run"
          label={m.sliderLabel(label)}
          min={range.min}
          max={range.max}
          value={pct}
          limit={cap.max}
          floor={cap.min}
          marks={[100]}
          disabled={off}
          valueText={(v) => m.valueText(v, effective)}
          aria-describedby={reason === undefined ? undefined : reasonId}
          onValueChange={(v) => {
            setDraft(v)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => {
              if (v !== flight.current.last || flight.current.busy) void send(v)
            }, OVERRIDE_DEBOUNCE_MS)
          }}
          onValueCommit={sendNow}
        />
        <Button
          size="sm"
          aria-label={m.plusLabel(label)}
          disabled={off || (value !== undefined && value >= cap.max)}
          onClick={() => step(1)}
        >
          {m.plus}
        </Button>
      </div>
      {/* DF228 RL4: "Max 133 %" as a label, the sentence behind its (i) and the slider's
          description */}
      {reason === undefined ? null : (
        <p className={styles['overrideReason']}>
          <span>{reasonShort}</span>
          <Info id={reasonId} label={runMessages.about(reasonShort ?? label)} align="start">
            {runTip(which === 'feed' ? 'feedOverride' : 'spindleOverride', reason)}
          </Info>
        </p>
      )}
    </div>
  )
}

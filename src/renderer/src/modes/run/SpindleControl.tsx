// The spindle panel (v0.5 RV1; the navigator's Spindle tab since DF215): the state from the status
// report ("Off", or "12 000 rpm · CW" in the accent while it turns), the current tool with its
// planned speed and "Use … rpm", speed presets (DF215), the speed slider over the machine's
// minSpeed–maxSpeed, "Start spindle" (confirmed; Idle only, its gate's reason as the description)
// (DF143: not for an advanced user) and "Stop spindle" (never confirmed, whenever connected outside a run: in a jog the host cancels
// the jog first). While it turns, a committed speed is sent at once (in a jog through the spindle
// override). A manual spindle or laser mode shows why there is no control. DF345: the slider and
// the pressed preset show the commanded speed under a run, else the chosen one, else the expected
// tool's planned speed (not the range's middle).
// Doc: docs/modes/run-machine.md#spindle-while-jogging-rv1, docs/modes/run.md#tool-panels-in-tabs-df215
import { useId, useState } from 'react'
import type { RunStatus } from '../../../../core/run/service'
import { runMessages, runTip } from '../../messages/run'
import { Button, ConfirmDialog, LabelInfo, Slider } from '../../ui'
import { LaserPowerLine } from './LaserHead'
import { activeJob, spindleStartGate, spindleStopGate } from './machine-state'
import type { MachineOverrideLimits } from './plan-info'
import styles from './Run.module.css'

const m = runMessages.spindle

/** Slider steps (rpm). */
export const SPINDLE_STEP = 100

/** rpm as the run panels show speeds ("12000", like the overrides' "S 19800 rpm"). */
export const formatRpm = (rpm: number): string => Math.round(rpm).toString()

/** The speed range (rpm) and the default (the middle, rounded to 1000 rpm, inside the range). */
export function spindleRange(machine: MachineOverrideLimits): {
  min: number
  max: number
  initial: number
} {
  const max = machine.maxSpindle ?? 24_000
  const min = Math.min(machine.minSpindle ?? SPINDLE_STEP, max)
  const mid = Math.round((min + max) / 2 / 1000) * 1000
  return { min, max, initial: Math.min(max, Math.max(min, mid)) }
}

/**
 * DF215: the speed presets: 25, 50, 75 and 100 % of the maximum, rounded to 1000 rpm and clamped
 * into the range, duplicates dropped.
 */
export function spindlePresets(range: { min: number; max: number }): number[] {
  const out: number[] = []
  for (const f of [0.25, 0.5, 0.75, 1]) {
    const v = Math.min(range.max, Math.max(range.min, Math.round((range.max * f) / 1000) * 1000))
    if (!out.includes(v)) out.push(v)
  }
  return out
}

/** DF215/DF216: the tool expected in the spindle, its program number and planned speed (rpm). */
export interface SpindleTool {
  readonly name: string
  readonly n?: number | undefined
  readonly rpm?: number | undefined
}

export function SpindleControl({
  status,
  machine,
  onSpindle,
  tool,
  sharedReason = () => '',
  confirmStart = true,
}: {
  status: RunStatus
  machine: MachineOverrideLimits
  onSpindle: (on: boolean, rpm?: number) => Promise<void> | void
  /** DF215: the current tool (a plan whose setup has one). */
  tool?: SpindleTool | undefined
  /**
   * The id of a reason the navigator already shows (its notice line), or '': each reason is said
   * once and the buttons point at it (DF34).
   */
  sharedReason?: (text: string) => string
  /** DF143: false for an advanced user: Start spindle starts at once. */
  confirmStart?: boolean
}): React.JSX.Element {
  const range = spindleRange(machine)
  // undefined until chosen: the default follows the machine once its limits have loaded
  const [speed, setSpeed] = useState<number | undefined>(undefined)
  const [drag, setDrag] = useState<number | undefined>(undefined)
  const [confirm, setConfirm] = useState(false)
  const startWhy = useId()
  const stopWhy = useId()
  const turning = status.spindle > 0
  const unavailable =
    machine.spindleControl === 'manual' ? m.manual : status.laserMode === true ? m.laser : undefined
  const clamp = (v: number) => Math.min(range.max, Math.max(range.min, v))
  const planned = tool?.rpm === undefined ? undefined : clamp(tool.rpm)
  // DF345: the speed shown (slider, pressed preset) is the commanded one while it turns under a
  // run, else the one chosen here, else the turning speed, the current tool's planned speed, or
  // the range's middle
  const commanded = turning ? status.spindle : undefined
  const owned = activeJob(status) !== undefined && commanded !== undefined
  const shown = clamp(
    drag ?? (owned ? commanded : (speed ?? commanded ?? planned ?? range.initial)),
  )
  const startGate = spindleStartGate(status)
  const stopGate = spindleStopGate(status)
  const startShared = startGate === null ? '' : sharedReason(startGate)
  const stopShared = stopGate === null ? '' : sharedReason(stopGate)
  // DF243: stopped in a feed hold, spinning up again before Resume moves
  const state =
    status.holdSpindle === 'stopped'
      ? m.heldOff
      : status.holdSpindle === 'starting' && !turning
        ? m.starting
        : turning
          ? m.on(formatRpm(status.spindle), status.spindleDirection)
          : m.off
  // a slider commit, a preset or "Use … rpm": while it turns a new speed applies at once (Idle, or
  // a jog of a spindle started here: the host changes it through the spindle override)
  const commit = (v: number) => {
    setDrag(undefined)
    setSpeed(v)
    const jogging = status.state.startsWith('Jog') && status.manualSpindle !== undefined
    if (turning && (startGate === null || jogging)) void onSpindle(true, v)
  }
  return (
    <div className={styles['spindle']} data-spindle="">
      <div className={styles['spindleReadout']}>
        <span>{m.title}</span>
        <span
          className={styles['spindleState']}
          data-on={turning ? '' : undefined}
          role="status"
          aria-label={`${m.title}: ${state}`}
        >
          {state}
        </span>
      </div>
      {tool === undefined ? null : (
        // DF216: the current tool's name in bold
        <div className={styles['spindleTool']} data-planned-tool="">
          <p>
            {m.tool} <strong>{tool.name}</strong>
            {tool.rpm === undefined ? null : (
              <span className={styles['hint']}> · {m.planned(formatRpm(tool.rpm))}</span>
            )}
          </p>
          {planned === undefined || unavailable !== undefined ? null : (
            <Button
              size="sm"
              variant="ghost"
              disabled={planned === shown}
              onClick={() => commit(planned)}
            >
              {m.usePlanned(formatRpm(planned))}
            </Button>
          )}
        </div>
      )}
      {unavailable !== undefined ? (
        // DF228: a label, the sentence behind its (i)
        <LabelInfo
          label={runMessages.about(m.title)}
          info={runTip('spindleOff', unavailable)}
          className={styles['why']}
          testId="spindle-unavailable-info"
        >
          {unavailable === m.manual ? m.manualShort : m.laserShort}
        </LabelInfo>
      ) : (
        <>
          <div className={styles['spindlePresets']} role="group" aria-label={m.presets}>
            {spindlePresets(range).map((v) => (
              <button
                key={v}
                type="button"
                className={styles['spindlePreset']}
                aria-label={m.preset(formatRpm(v))}
                aria-pressed={v === shown}
                onClick={() => commit(v)}
              >
                {formatRpm(v)}
              </button>
            ))}
          </div>
          <Slider
            size="run"
            label={m.speed}
            min={range.min}
            max={range.max}
            step={SPINDLE_STEP}
            value={shown}
            valueText={(v) => m.rpm(formatRpm(v))}
            onValueChange={setDrag}
            onValueCommit={commit}
          />
          <div className={styles['buttons']}>
            <Button
              size="sm"
              disabled={startGate !== null || turning}
              {...(startGate === null
                ? {}
                : { 'aria-describedby': startShared === '' ? startWhy : startShared })}
              onClick={() => (confirmStart ? setConfirm(true) : void onSpindle(true, shown))}
            >
              {m.start}
            </Button>
            <Button
              size="sm"
              disabled={stopGate !== null}
              {...(stopGate === null
                ? {}
                : { 'aria-describedby': stopShared === '' ? stopWhy : stopShared })}
              onClick={() => void onSpindle(false)}
            >
              {m.stop}
            </Button>
          </div>
          {/* reserved: a reason never moves the buttons (DF34) */}
          <p id={startWhy} className={styles['spindleWhy']}>
            {startGate !== null && !turning && startShared === '' ? startGate : ''}
          </p>
          {stopGate === null || stopShared !== '' ? null : (
            <span id={stopWhy} className={styles['srOnly']}>
              {stopGate}
            </span>
          )}
          <ConfirmDialog
            open={confirm}
            onOpenChange={setConfirm}
            title={m.confirm.title}
            description={m.confirm.description(formatRpm(shown))}
            extra={<LaserPowerLine status={status} />}
            confirmLabel={m.confirm.confirm}
            onConfirm={() => void onSpindle(true, shown)}
          />
        </>
      )}
    </div>
  )
}

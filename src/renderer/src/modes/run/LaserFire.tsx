// Test fire without a run (DF1230 LS1): which machine's laser the Laser tab shows, the power and
// speed the operator enters (shared by the tab and the session's steps dialog; DFYOM suggests
// none) and the session's first dialog: the laser safety list and "Spindle power off", then Start,
// which switches to the laser with the tick just given. The steps themselves are the run's own
// dialog (LaserHead.tsx). Doc: docs/modes/run-laser.md#the-laser-tab
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { LaserDTO, LaserPresetDTO } from '../../../../core/library/laser.dto'
import type { MachineValuesDTO } from '../../../../core/library/machine.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import type { LaserFire } from '../../../../core/run/host/protocol'
import { TEST_FIRE, testFireSeconds } from '../../../../core/run/laser-stretch'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { runMessages, runTip } from '../../messages/run'
import { useReplica, useShell } from '../../shell/ShellContext'
import {
  Button,
  Checkbox,
  Dialog,
  ErrorMessage,
  Field,
  FieldInput,
  Icon,
  LabelInfo,
  Select,
  StatusChip,
} from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { useMachineJog } from './JogPad'
import { laserGate, LaserSafetyList, useLaserSafety } from './LaserHead'
import {
  actionText,
  actionTitle,
  activeJob,
  formatStep,
  fromMm,
  isConnected,
  runGates,
  toMm,
  withMinus,
  type Gate,
} from './machine-state'
import { useRun, useRunStore, useRunUnits, type LaserFactsView, useStarting } from './run-store'
import { RunDialogFooter } from './RunStop'
import type { RunStatus } from '../../../../core/run/service'
import styles from './Run.module.css'

const m = runMessages.laserTab
type Units = ProjectDoc['unitSystem']

export const canonical = (q: QuantityDTO | undefined): number | undefined =>
  q === undefined
    ? undefined
    : Quantity.fromDTO(q).mapOr<number | undefined>(undefined, (v) => v.canonical)
/** A length or speed as typed: no trailing zeros. */
export const short = (mm: number, units: Units, digits = units === 'inch' ? 4 : 3): string =>
  withMinus(formatStep(Number(fromMm(mm, units).toFixed(digits))))
const numberOf = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text))

/**
 * The chosen machine's laser from the library, connected or not. `present`: it, or the connection's
 * machine, has one (a plan's copy may have a laser the library machine lost).
 */
export function useLaserMachine(): {
  readonly key: string | undefined
  readonly laser: LaserDTO | undefined
  readonly present: boolean
} {
  const replica = useReplica()
  const key = useMachineJog(replica.status === 'open' ? replica.doc : undefined).key
  const item = useLibraryItems('machine')?.find((x) => x.id === key) as
    (MachineValuesDTO & { id: string }) | undefined
  const connected = useRun((s) => isConnected(s.status) && s.status.laser !== undefined)
  return { key, laser: item?.laser, present: connected || item?.laser !== undefined }
}

/** Why no session starts; the host's and main's rules, said before the click. */
export function laserFireGate(s: RunStatus, underWay = false): Gate {
  const gates = runGates(s, { planChosen: true, starting: underWay })
  if (!isConnected(s) || activeJob(s) !== undefined) return gates.start
  if (s.laser === undefined) return runMessages.laserTest.noLaser
  return laserGate(s) ?? (s.spindle > 0 ? runMessages.goTo.spindleOn : gates.start)
}

export interface LaserFireEntry {
  readonly power: string
  readonly speed: string
  readonly presets: readonly LaserPresetDTO[]
  set(patch: { power?: string; speed?: string }): void
  /** Entered in full and inside the ten seconds; undefined: Test fire waits. */
  readonly fire: LaserFire | undefined
  readonly seconds: number | undefined
}

/** The power (%) and speed as typed, kept per machine and unit. */
export function useLaserFire(): LaserFireEntry {
  const store = useRunStore()
  const replica = useReplica()
  const units = useRunUnits(replica.status === 'open' ? replica.doc : undefined)
  const machine = useLaserMachine()
  const key = `${machine.key ?? ''}:${units}`
  const texts = useRun((s) => s.laserFire)
  // the host reads the override itself just before the shot (DF1227)
  const override = useRun((s) => (isConnected(s.status) ? (s.status.overrides?.feed ?? 100) : 100))
  const { power, speed } = texts.key === key ? texts : { power: '', speed: '' }
  const share = numberOf(power) / 100
  const feed = toMm(numberOf(speed), units)
  const seconds = feed > 0 ? testFireSeconds(feed, override) : undefined
  return {
    power,
    speed,
    presets: machine.laser?.presets ?? [],
    set: (patch) => store.getState().setLaserFire({ key, power, speed, ...patch }),
    seconds,
    fire:
      share > 0 && share <= 1 && seconds !== undefined && seconds <= TEST_FIRE.maxSeconds
        ? { power: share, feed }
        : undefined,
  }
}

/** Power, speed, the laser's presets, how long the cross burns and (`children`) the button for it. */
export function LaserFireFields({
  entry,
  units,
  disabled = false,
  children,
}: {
  children: ReactNode
  entry: LaserFireEntry
  units: Units
  disabled?: boolean
}): React.JSX.Element {
  const { seconds, presets } = entry
  const power = numberOf(entry.power)
  const badPower = entry.power.trim() !== '' && !(power > 0 && power <= 100)
  const badSpeed = entry.speed.trim() !== '' && seconds === undefined
  const invalid = (bad: boolean) =>
    bad ? [{ id: 'invalid', severity: 'error' as const, text: m.invalid }] : []
  const pick = (name: string) => {
    const p = presets.find((x) => x.name === name)
    const share = canonical(p?.power)
    const speed = canonical(p?.speed)
    if (share === undefined || speed === undefined) return
    entry.set({
      power: formatStep(Number((share * 100).toFixed(2))),
      speed: short(speed, units, units === 'inch' ? 2 : 0),
    })
  }
  return (
    <div className={styles['laserFireRow']} data-laser-fire="">
      <div className={styles['quickCutsCell']}>
        <Field label={runMessages.laser.firePower} messages={invalid(badPower)}>
          <FieldInput
            inputMode="decimal"
            value={entry.power}
            disabled={disabled}
            onChange={(e) => entry.set({ power: e.target.value })}
          />
        </Field>
      </div>
      <div className={styles['quickCutsCell']}>
        <Field
          label={runMessages.laser.fireSpeed(runMessages.dro.units[units])}
          messages={invalid(badSpeed)}
        >
          <FieldInput
            inputMode="decimal"
            value={entry.speed}
            disabled={disabled}
            onChange={(e) => entry.set({ speed: e.target.value })}
          />
        </Field>
      </div>
      {presets.length === 0 ? null : (
        <div className={styles['quickCutsCell']}>
          <Field label={m.preset}>
            {/* fills the fields; they stay free to edit, so it keeps no choice of its own */}
            <Select
              options={presets.map((p) => ({ value: p.name, label: p.name }))}
              value=""
              placeholder={m.choosePreset}
              disabled={disabled}
              onValueChange={pick}
            />
          </Field>
        </div>
      )}
      <span className={styles['withChip']}>
        {seconds === undefined ? null : (
          <span data-burn-time="">
            {seconds > TEST_FIRE.maxSeconds ? (
              <LabelInfo
                as="span"
                label={runMessages.about(runMessages.why.fireTooLongTitle)}
                info={runTip('laser', runMessages.why.fireTooLong)}
              >
                <StatusChip tone="warning">{m.burns(seconds)}</StatusChip>
              </LabelInfo>
            ) : (
              <span className={styles['mono']}>{m.burns(seconds)}</span>
            )}
          </span>
        )}
        {children}
      </span>
    </div>
  )
}

/** Open from the tab's **Test fire…** until the laser waits, or the start is refused and closed. */
export function LaserFireDialog(): React.JSX.Element | null {
  const open = useRun((s) => s.laserFireOpen)
  return open ? <LaserFireOpen /> : null
}

function LaserFireOpen(): React.JSX.Element {
  const { bridge } = useShell()
  const store = useRunStore()
  const replica = useReplica()
  const units = useRunUnits(replica.status === 'open' ? replica.doc : undefined)
  const status = useRun((s) => s.status)
  const toolOut = useRun((s) => s.toolOut)
  const refused = useRun((s) => s.actionError)
  const starting = useRun(
    (s) => s.pending.includes('run.laserTest.start') || s.laserSession?.switching === true,
  )
  const [ticked, setTicked] = useState(false)
  /** An error from before this dialog's own click is not about it. */
  const [tried, setTried] = useState(false)
  const [facts, setFacts] = useState<LaserFactsView | undefined>(undefined)
  const [checkError, setCheckError] = useState<AppErrorData | undefined>(undefined)
  const underWay = useStarting()
  const gate = starting ? null : laserFireGate(status, underWay)
  const ready = gate === null && !starting
  // main's own view of the connection's laser: the list asks for its wavelength and its air
  useEffect(() => {
    if (!ready) return
    let live = true
    void bridge.call('run.laserTest.check', { spec: { test: 'fire' } }).then((r) => {
      if (!live) return
      setCheckError(r.ok ? undefined : r.error)
      if (r.ok) setFacts((r.value as { laser: LaserFactsView }).laser)
    })
    return () => {
      live = false
    }
  }, [bridge, ready])
  const check = useMemo(
    () =>
      facts === undefined
        ? undefined
        : { state: 'done' as const, key: 'laserFire', findings: [], laser: facts },
    [facts],
  )
  const safety = useLaserSafety(check, true)
  const asked = status.laser?.powerCheck === true
  const why =
    gate ??
    (starting || checkError !== undefined
      ? null
      : facts === undefined
        ? runMessages.laserTest.checking
        : (safety.gate ?? (asked && !ticked ? m.powerGate : null)))
  // a known tool at or below the work zero may be beside the stock: a warning, not a refusal
  const toolAtZero =
    status.workZero[2] !== 0 &&
    status.wpos[2] <= 0 &&
    status.toolInSpindle?.tool !== undefined &&
    !toolOut
  const start = () => {
    setTried(true)
    void store.getState().startLaserSession(ticked)
  }
  return (
    <Dialog
      open
      primaryKey={false}
      initialFocus="dialog"
      onOpenChange={(o) => (o || starting ? undefined : store.getState().setLaserFireOpen(false))}
      title={m.title}
      description={m.description}
      hideDescription
      about={{ label: m.info, more: { article: 'laser-head', anchor: 'test-fire' } }}
      footer={
        <RunDialogFooter>
          <Button disabled={starting} onClick={() => store.getState().setLaserFireOpen(false)}>
            {m.cancel}
          </Button>
          <Button
            variant="primary"
            icon={<Icon name="run" />}
            disabled={starting || why !== null || facts === undefined || checkError !== undefined}
            onClick={start}
          >
            {starting ? runMessages.laser.switching : m.start}
          </Button>
        </RunDialogFooter>
      }
    >
      <div className={styles['headChange']} data-laser-session="">
        <LaserSafetyList safety={safety} />
        {asked ? (
          <LabelInfo
            as="span"
            label={runMessages.about(runMessages.laser.spindleOff)}
            info={runTip('laser', runMessages.laser.spindleOffHint)}
          >
            <Checkbox
              label={runMessages.laser.spindleOff}
              checked={ticked}
              disabled={starting}
              onCheckedChange={(c) => setTicked(c === true)}
            />
          </LabelInfo>
        ) : null}
        {toolAtZero ? (
          <LabelInfo
            as="span"
            label={runMessages.about(m.toolAtZero)}
            info={runTip('laser', m.toolAtZeroHint)}
          >
            <StatusChip tone="warning">{m.toolAtZero}</StatusChip>
          </LabelInfo>
        ) : null}
        <p className={styles['why']} role="status">
          {why ?? ''}
        </p>
        {checkError === undefined ? null : (
          <ErrorMessage
            error={checkError}
            title={actionTitle(checkError)}
            message={actionText(checkError, units)}
          />
        )}
        {tried && refused !== undefined ? (
          <ErrorMessage
            error={refused}
            title={actionTitle(refused)}
            message={actionText(refused, units)}
          />
        ) : null}
      </div>
    </Dialog>
  )
}

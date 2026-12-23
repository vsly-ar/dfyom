// A laser beside the spindle, in Run (DF234 LZ3, LZ4): the pre-flight's laser safety list, the
// head-change dialog with its power checklist, the steps before Start laser, the LASER badge,
// the "Laser power off" line before spindle runs, laser mode found at the connection ("Switch to
// spindle mode", "Keep") and the spindle's settings a laser run left to restore. The rules are
// main's and the host's; these only show them. Doc: docs/modes/run-laser.md
import { useEffect, useId, useState } from 'react'
import { millsNothing } from '../../../../core/plan/laser-marks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import type { HostStatus, LaserReading } from '../../../../core/run/host/protocol'
import type { RunStatus } from '../../../../core/run/service'
import type { SettingChange } from '../../../../core/run/grbl/settings-write'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { stickoutMessages, stickoutValue } from '../../messages/stickout'
import { runMessages, runTip } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  ErrorMessage,
  Field,
  FieldInput,
  focusMinimized,
  Icon,
  Info,
  LabelInfo,
  StatusChip,
  Tooltip,
} from '../../ui'
import { JogPad, type JogControls } from './JogPad'
import { LaserFireFields, useLaserFire } from './LaserFire'
import {
  actionText,
  actionTitle,
  activeJob,
  formatLength,
  isConnected,
  toMm,
  withMinus,
  type RunGates,
} from './machine-state'
import { useRun, useRunStore, type LaserFactsView, type PreflightCheck } from './run-store'
import { MinimizedWait, minimizeTo } from './MinimizedWait'
import { RunDialogFooter } from './RunStop'
import { WorkOffsetNotice } from './WorkOffsetNotice'
import styles from './Run.module.css'

const m = runMessages.laser
const tab = runMessages.laserTab

export type HeadChangeView = NonNullable<NonNullable<HostStatus['job']>['headChange']>

/** The head a change goes to, in words: "laser IR 2 W", "spindle". */
export const headOf = (c: HeadChangeView): string =>
  c.to === 'spindle' ? m.spindle : m.laserNamed(c.name)

/** `$32=1 · $30=1000 · $31=0`, each on one piece. */
function SettingLines({ lines }: { lines: readonly string[] }): React.JSX.Element | null {
  if (lines.length === 0) return null
  return <p className={`${styles['mono']} ${styles['hint']}`}>{lines.join(' · ')}</p>
}

/** DF1226: a leftover offset with its Clear, and why the last click was refused. */
function HeadNotices({
  units,
  error,
}: {
  units: ProjectDoc['unitSystem']
  error: AppErrorData | undefined
}): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const clearing = useRun((s) => s.pending.includes('run.workOffset.clear'))
  return (
    <>
      <WorkOffsetNotice
        status={status}
        units={units}
        busy={clearing}
        onClear={() => void store.getState().clearWorkOffset()}
      />
      {error === undefined ? null : (
        <ErrorMessage error={error} title={actionTitle(error)} message={actionText(error, units)} />
      )}
    </>
  )
}

/**
 * The run waits at a head change: the other device's supply ticked off, then the switch. No key
 * confirms it, and the tick is asked at every change (the dialog is keyed by the wait).
 */
export function HeadChangeDialog({
  change,
  session = false,
  open,
  busy,
  units,
  error,
  onLater,
  onOpen,
  onConfirm,
}: {
  change: HeadChangeView
  /** DF1230: a Laser tab session, not a run: its own words. */
  session?: boolean
  open: boolean
  busy: boolean
  units: ProjectDoc['unitSystem']
  error: AppErrorData | undefined
  onLater: () => void
  onOpen: () => void
  onConfirm: (powerOff: boolean) => void
}): React.JSX.Element {
  const [ticked, setTicked] = useState(false)
  /** An error from before this dialog's own click is not about it. */
  const [tried, setTried] = useState(false)
  const offset = useRun((s) => s.status.workOffset !== undefined)
  const toLaser = change.to === 'laser'
  const switching = change.stage === 'switching' || busy
  const asked = change.powerCheck
  const title = session ? tab.title : m.title(change.n, headOf(change))
  const dialog = (
    <Dialog
      open={open}
      minimize={minimizeTo(onLater)}
      onCloseAutoFocus={focusMinimized}
      primaryKey={false}
      initialFocus="dialog"
      onOpenChange={(o) => (o ? onOpen() : onLater())}
      title={title}
      description={session ? tab.changeDescription : m.description}
      about={{ label: m.info, more: { article: 'laser-head', anchor: 'in-run' } }}
      footer={
        <RunDialogFooter>
          <Button
            variant="primary"
            icon={<Icon name="run" />}
            disabled={switching || offset || (asked && !ticked)}
            onClick={() => {
              setTried(true)
              onConfirm(ticked)
            }}
          >
            {switching ? m.switching : toLaser ? m.toLaser : session ? tab.done : m.toSpindle}
          </Button>
        </RunDialogFooter>
      }
    >
      <div className={styles['headChange']} data-head-change={change.stage}>
        {asked ? (
          <LabelInfo
            as="span"
            label={runMessages.about(toLaser ? m.spindleOff : m.laserOff)}
            info={runTip('laser', toLaser ? m.spindleOffHint : m.laserOffHint)}
          >
            <Checkbox
              label={toLaser ? m.spindleOff : m.laserOff}
              checked={ticked}
              disabled={switching}
              onCheckedChange={(c) => setTicked(c === true)}
            />
          </LabelInfo>
        ) : null}
        {/* to the laser: what is written now; back: what is in the controller again */}
        <LabelInfo
          as="span"
          label={runMessages.about(m.settings)}
          info={runTip('laser', toLaser ? m.writesHint : m.restoredHint)}
        >
          {toLaser ? m.writes : m.restored}
        </LabelInfo>
        <SettingLines lines={change.settings} />
        <HeadNotices units={units} error={tried ? error : undefined} />
      </div>
    </Dialog>
  )
  return (
    <>
      {open ? null : <MinimizedWait title={title} onOpen={onOpen} />}
      {dialog}
    </>
  )
}

/**
 * The run waits before Start laser: laser mode is on, the beam off. Frame, focus and a test fire
 * are offered, none is asked; no key starts the laser. Stop ends the run, Stop move only the move.
 * Doc: docs/modes/run-laser.md#laser-steps
 */
export function LaserStepsDialog({
  change,
  open,
  jog,
  gates,
  units,
  onLater,
  onOpen,
}: {
  change: HeadChangeView
  open: boolean
  jog: JogControls
  gates: RunGates
  units: ProjectDoc['unitSystem']
  onLater: () => void
  onOpen: () => void
}): React.JSX.Element {
  const store = useRunStore()
  const jogId = useId()
  const refused = useRun((s) => s.actionError)
  const starting = useRun((s) => s.pending.includes('run.job.laser'))
  const idle = useRun((s) => s.status.state === 'Idle')
  const offset = useRun((s) => s.status.workOffset !== undefined)
  /** An error from before this dialog's own click is not about it. */
  const [tried, setTried] = useState(false)
  const steps = change.steps
  const running = steps?.running
  const busy = running !== undefined || starting || !idle
  const go = (step: Parameters<ReturnType<typeof store.getState>['laserStep']>[0]) => {
    setTried(true)
    void store.getState().laserStep(step)
  }
  /** LZ5: the Offset test brings its own power, entered here; nothing is filled in for it. */
  const test = steps?.test
  const run = useRun((s) => s.laserTest)
  const [firePower, setFirePower] = useState('')
  const [fireSpeed, setFireSpeed] = useState('')
  const fire = {
    power: numberOf(firePower) / 100,
    feed: toMm(numberOf(fireSpeed), units),
  }
  const canFire = fire.power > 0 && fire.power <= 1 && fire.feed > 0
  /** DF1230: the session's values are the Laser tab's, still editable here. */
  const entry = useLaserFire()
  const session = test === 'fire'
  const measure = (part: 'mark' | 'focus') => {
    setTried(true)
    void store.getState().measureLaser(part)
  }
  /** Minimize while it fires ends the run: the beam never stays on behind a closed dialog. */
  const leave = () => {
    if (running === 'testFire') void store.getState().stop()
    onLater()
  }
  const button = (step: 'frame' | 'focus' | 'focusHere' | 'testFire', can: boolean | undefined) => (
    <Button disabled={busy || can !== true} data-laser-step={step} onClick={() => go(step)}>
      {step === 'testFire' && running === 'testFire' ? m.firing : m[step]}
    </Button>
  )
  const shift = steps?.focusShift
  const title = session ? tab.title : m.title(change.n, headOf(change))
  const dialog = (
    <Dialog
      open={open}
      minimize={minimizeTo(
        leave,
        running === 'testFire' ? runMessages.waitPanel.endsRun : runMessages.waitPanel.staysPaused,
      )}
      onCloseAutoFocus={focusMinimized}
      primaryKey={false}
      initialFocus="dialog"
      // while it fires a click beside it leaves it open; Esc is the toolbar's Stop, which ends the run
      onOpenChange={(o) => (o ? onOpen() : running === 'testFire' ? undefined : onLater())}
      title={title}
      description={test === undefined ? m.startDescription : m.testDescription}
      about={{ label: m.info, more: { article: 'laser-head', anchor: 'in-run' } }}
      footer={
        <RunDialogFooter>
          <Button
            variant="primary"
            icon={<Icon name="run" />}
            disabled={busy || offset}
            onClick={() => go('start')}
          >
            {test === 'offset' || session ? m.finish : m.start}
          </Button>
        </RunDialogFooter>
      }
    >
      <div className={styles['headChange']} data-head-change="laser">
        {session ? (
          <LaserFireFields entry={entry} units={units} disabled={running !== undefined}>
            <Button
              disabled={busy || entry.fire === undefined}
              data-laser-step="testFire"
              onClick={() => {
                setTried(true)
                void store.getState().laserStep('testFire', entry.fire)
              }}
            >
              {running === 'testFire' ? m.firing : m.testFire}
            </Button>
            <Info label={runMessages.about(m.testFire)} align="start" testId="session-info">
              {runTip('laserTab', tab.stepsHint)}
            </Info>
          </LaserFireFields>
        ) : test === 'offset' ? (
          <>
            <LabelInfo
              as="span"
              label={runMessages.about(m.offsetSteps)}
              info={runTip('laserTest', m.offsetStepsHint)}
            >
              {m.offsetSteps}
            </LabelInfo>
            <div className={styles['laserFire']}>
              <div className={styles['quickCutsCell']}>
                <Field label={m.firePower}>
                  <FieldInput
                    inputMode="decimal"
                    value={firePower}
                    disabled={running !== undefined}
                    onChange={(e) => setFirePower(e.target.value)}
                  />
                </Field>
              </div>
              <div className={styles['quickCutsCell']}>
                <Field label={m.fireSpeed(runMessages.dro.units[units])}>
                  <FieldInput
                    inputMode="decimal"
                    value={fireSpeed}
                    disabled={running !== undefined}
                    onChange={(e) => setFireSpeed(e.target.value)}
                  />
                </Field>
              </div>
              <Button
                disabled={busy || !canFire}
                data-laser-step="testFire"
                onClick={() => {
                  setTried(true)
                  void store.getState().laserStep('testFire', fire)
                }}
              >
                {running === 'testFire' ? m.firing : m.testFire}
              </Button>
            </div>
            <div className={styles['laserReadings']} role="group" aria-label={m.offsetSteps}>
              <Button disabled={busy} data-measure="mark" onClick={() => measure('mark')}>
                {m.onMark}
              </Button>
              <Reading at={run?.mark} axes="xy" units={units} />
              <Button disabled={busy} data-measure="focus" onClick={() => measure('focus')}>
                {m.inFocus}
              </Button>
              <Reading at={run?.focus} axes="z" units={units} />
            </div>
          </>
        ) : (
          <LabelInfo
            as="span"
            label={runMessages.about(m.steps)}
            info={runTip('laser', test === undefined ? m.stepsHint : m.testStepsHint)}
          >
            {m.steps}
          </LabelInfo>
        )}
        {test === 'offset' || session ? null : (
          <div className={styles['buttons']} role="group" aria-label={m.steps}>
            {button('frame', steps?.frame)}
            {button('focus', steps?.focus)}
            {/* LZ5: a test measures the focus, so it never moves it */}
            {test === undefined ? button('focusHere', steps?.focus) : null}
            {button('testFire', steps?.testFire)}
            {running === 'frame' || running === 'focus' ? (
              <Button onClick={jog.cancel}>{m.stopStep}</Button>
            ) : null}
          </div>
        )}
        {shift === undefined ? null : (
          <p role="status" className={styles['mono']} data-focus-shift="">
            {m.focusShift(
              `${shift > 0 ? '+' : ''}${withMinus(formatLength(shift, units))} ${runMessages.dro.units[units]}`,
            )}
          </p>
        )}
        {steps?.planned === undefined ? null : (
          <LabelInfo
            as="span"
            label={runMessages.about(stickoutMessages.label)}
            info={runTip('laser', m.stickoutHint)}
          >
            <span data-planned-stickout="">
              {`${stickoutMessages.text(stickoutValue(steps.planned.stickout, units), true)}, ${steps.planned.tool}`}
            </span>
          </LabelInfo>
        )}
        <section aria-label={m.jog}>
          <JogPad controls={jog} disabledReason={gates.jog} reasonId={jogId} hintShown={false} />
        </section>
        <HeadNotices units={units} error={tried ? refused : undefined} />
      </div>
    </Dialog>
  )
  return (
    <>
      {open ? null : <MinimizedWait title={title} onOpen={onOpen} />}
      {dialog}
    </>
  )
}

const numberOf = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text))

/** LZ5: a reading of the Offset test, from where the run began; a warning without a test fire. */
function Reading({
  at,
  axes,
  units,
}: {
  at: LaserReading | undefined
  axes: 'xy' | 'z'
  units: ProjectDoc['unitSystem']
}): React.JSX.Element {
  if (at === undefined) return <span className={styles['hint']}>{m.notTaken}</span>
  const text = (['x', 'y', 'z'] as const)
    .flatMap((a, i) =>
      axes.includes(a)
        ? [`${a.toUpperCase()} ${withMinus(formatLength(at.beam[i]! - at.tip[i]!, units))}`]
        : [],
    )
    .join('  ')
  return (
    <span role="status" data-reading={axes}>
      <span className={styles['mono']}>{text}</span>
      {axes === 'xy' && !at.fired ? (
        <LabelInfo
          as="span"
          label={runMessages.about(m.notFired)}
          info={runTip('laserTest', m.notFiredHint)}
        >
          <StatusChip tone="warning">{m.notFired}</StatusChip>
        </LabelInfo>
      ) : null}
    </span>
  )
}

export interface LaserSafety {
  /** The laser the program fires; undefined: no laser in it, or not checked yet. */
  readonly laser: LaserFactsView | undefined
  readonly ticks: ReadonlySet<SafetyItem>
  toggle(item: SafetyItem): void
  /** Why Start waits: not everything is ticked. */
  readonly gate: string | null
}
type SafetyItem = 'goggles' | 'enclosure' | 'air'
const safetyItems = (laser: LaserFactsView): readonly SafetyItem[] =>
  laser.air ? ['goggles', 'enclosure', 'air'] : ['goggles', 'enclosure']

/**
 * The laser safety list of a start (docs/modes/run-laser.md#laser-safety): asked at each opening
 * of the dialog, kept while it checks again. The store carries the answer to the start.
 */
export function useLaserSafety(
  check: Exclude<PreflightCheck, { state: 'idle' }> | undefined,
  open: boolean,
): LaserSafety {
  const store = useRunStore()
  const [ticks, setTicks] = useState<ReadonlySet<SafetyItem>>(new Set())
  const [known, setKnown] = useState<LaserFactsView | undefined>(undefined)
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    setTicks(new Set())
    setKnown(undefined)
  }
  // while it checks again the list stays; a finished check says whether there is one
  const checked = check?.state === 'done' ? check.laser : known
  if (open && JSON.stringify(checked) !== JSON.stringify(known)) setKnown(checked)
  const laser = open ? checked : undefined
  const all = laser !== undefined && safetyItems(laser).every((i) => ticks.has(i))
  useEffect(() => {
    if (!open) return
    store.getState().setLaserSafety(all)
    return () => store.getState().setLaserSafety(false)
  }, [open, all, store])
  return {
    laser,
    ticks,
    toggle: (item) =>
      setTicks((was) => {
        const next = new Set(was)
        if (!next.delete(item)) next.add(item)
        return next
      }),
    gate: laser !== undefined && !all ? m.safetyGate : null,
  }
}

/** The list itself; nothing for a program without a laser stretch. */
export function LaserSafetyList({ safety }: { safety: LaserSafety }): React.JSX.Element | null {
  const { laser } = safety
  if (laser === undefined) return null
  const label = {
    goggles: m.goggles(String(laser.wavelength)),
    enclosure: m.enclosure,
    air: m.air,
  }
  return (
    <div
      className={styles['notice']}
      data-tone="warning"
      role="group"
      aria-label={m.safety}
      data-laser-safety=""
    >
      <Icon name="warning" />
      <div className={styles['laserSafety']}>
        <LabelInfo label={runMessages.about(m.safetyInfo)} info={runTip('laser', m.safetyHint)}>
          <strong>{m.safety}</strong>
        </LabelInfo>
        {safetyItems(laser).map((i) => (
          <Checkbox
            key={i}
            label={label[i]}
            checked={safety.ticks.has(i)}
            onCheckedChange={() => safety.toggle(i)}
          />
        ))}
      </div>
    </div>
  )
}

/** The status bar's LASER, in every mode, as long as the controller is in laser mode. */
export function LaserBadge(): React.JSX.Element | null {
  const on = useRun((s) => isConnected(s.status) && s.status.laserMode === true)
  if (!on) return null
  return (
    <Tooltip content={m.badgeHint}>
      <span data-laser-badge="">
        <StatusChip tone="warning">{m.badge}</StatusChip>
      </span>
    </Tooltip>
  )
}

/**
 * Why no spindle program starts: laser mode (DF770, the simulation too), or the spindle's settings
 * still to restore. The connection's notice has the way out.
 */
export const laserGate = (s: RunStatus): string | null =>
  s.pendingHeadRestore !== undefined
    ? runMessages.preflight.headRestore
    : s.laserMode === true
      ? runMessages.preflight.laserMode
      : null

/** Whether a spindle start must remind of the laser's supply (docs/modes/run-laser.md#the-dialog). */
export const laserPowerAsked = (s: RunStatus): boolean => s.laser?.powerCheck === true

/** "Laser power off", before a spindle start on a machine whose laser may share its signal. */
export function LaserPowerLine({ status }: { status: RunStatus }): React.JSX.Element | null {
  if (!laserPowerAsked(status)) return null
  return (
    <span data-laser-power="">
      <LabelInfo
        as="span"
        label={runMessages.about(m.laserOff)}
        info={runTip('laser', m.laserOffHint)}
      >
        {m.laserOff}
      </LabelInfo>
    </span>
  )
}

/** The same as a row of the pre-flight's facts. */
export function LaserPowerRow({ status }: { status: RunStatus }): React.JSX.Element | null {
  if (!laserPowerAsked(status)) return null
  return (
    <>
      <dt>{m.laser}</dt>
      <dd>
        <LaserPowerLine status={status} />
      </dd>
    </>
  )
}

/** DF832: the module is off while the setup is milled, as the plan says: a row of the facts. */
export function ModuleOffRow({
  plan,
  setupId,
}: {
  plan: PlanDTO | undefined
  setupId: string | undefined
}): React.JSX.Element | null {
  const setup = plan?.setups.find((s) => s.id === setupId)
  // DF831: a setup that mills nothing ignores it (module-clearance.md)
  if (plan === undefined || setup?.moduleOff !== true || millsNothing(setup)) return null
  const machine = plan.snapshots.find((s) => s.id === plan.machine)?.values
  if (machine === undefined || !('laser' in machine) || machine.laser === undefined) return null
  return (
    <>
      <dt>{m.module}</dt>
      <dd data-module-off="">
        <LabelInfo
          as="span"
          label={runMessages.about(m.module)}
          info={runTip('laser', m.moduleOffHint)}
        >
          {m.moduleOff}
        </LabelInfo>
      </dd>
    </>
  )
}

/** A gCode file that looks like a laser job while the controller is in spindle mode (§ Files). */
export function LaserFileNotice(): React.JSX.Element {
  return (
    <div className={styles['notice']} data-tone="warning" role="note" data-laser-file="">
      <Icon name="warning" />
      <div>
        <LabelInfo label={runMessages.about(m.file)} info={runTip('laser', m.fileHint)}>
          {m.file}
        </LabelInfo>
      </div>
    </div>
  )
}

/**
 * Under an open connection, between runs: laser mode (`$32=1`) with the way out, or the spindle's
 * settings a laser run left. Nothing here is written without a click.
 */
export function LaserConnectionNotices(): React.JSX.Element | null {
  const status = useRun((s) => s.status)
  if (!isConnected(status) || activeJob(status) !== undefined) return null
  if (status.pendingHeadRestore !== undefined)
    return <PendingRestore lines={status.pendingHeadRestore.lines} />
  if (status.laserMode === true) return <LaserMode />
  if (status.headRestored !== undefined && status.headRestored.length > 0)
    return (
      <div role="status" data-head-restored="">
        <LabelInfo
          label={runMessages.about(m.restoredShort)}
          info={runTip('laser', m.restoredAtConnectHint(status.headRestored))}
        >
          {m.restoredShort}
        </LabelInfo>
      </div>
    )
  return null
}

function LaserMode(): React.JSX.Element {
  const { bridge } = useShell()
  const [kept, setKept] = useState(false)
  const [changes, setChanges] = useState<readonly SettingChange[] | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const { laserModeShort: title, laserMode: text } = runMessages.serial
  /** What would be written, asked now: the machine or the controller may have changed. */
  const ask = async () => {
    setError(undefined)
    const r = await bridge.call('run.settings.check', {})
    if (!r.ok) return setError(r.error)
    setChanges((r.value as { spindleMode?: SettingChange[] }).spindleMode)
  }
  const write = async () => {
    if (changes === undefined) return
    setBusy(true)
    const r = await bridge.call('run.settings.write', { changes })
    setBusy(false)
    if (!r.ok) setError(r.error)
  }
  return (
    <div
      className={styles['settingsWarning']}
      role={kept ? 'note' : 'alert'}
      data-laser-mode={kept ? 'kept' : 'ask'}
    >
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={runMessages.about(title)}
          info={runTip('laser', text)}
        >
          {title}
        </LabelInfo>
        <span className={styles['srOnly']}>{text}</span>
        <div className={styles['buttons']}>
          <Button size="sm" disabled={busy} onClick={() => void ask()}>
            {m.toSpindleMode}
          </Button>
          {kept ? null : (
            <Button size="sm" variant="ghost" onClick={() => setKept(true)}>
              {m.keep}
            </Button>
          )}
        </div>
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
      <ConfirmDialog
        open={changes !== undefined}
        onOpenChange={(o) => {
          if (!o) setChanges(undefined)
        }}
        title={m.toSpindleModeTitle}
        description={m.toSpindleModeDescription}
        extra={<SettingLines lines={(changes ?? []).map((c) => `$${c.n}=${c.value}`)} />}
        destructive={false}
        confirmLabel={m.toSpindleMode}
        onConfirm={() => void write()}
      />
    </div>
  )
}

function PendingRestore({ lines }: { lines: readonly string[] }): React.JSX.Element {
  const store = useRunStore()
  const { bridge } = useShell()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const idle = useRun((s) => s.status.state === 'Idle' || s.status.state.startsWith('Alarm'))
  const answer = async (keep: boolean) => {
    setBusy(true)
    setError(undefined)
    const r = await bridge.call('run.head.restore', { keep })
    setBusy(false)
    if (!r.ok) setError(r.error)
    else store.getState().clearActionError()
  }
  return (
    <div className={styles['settingsWarning']} role="alert" data-head-pending="">
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={runMessages.about(m.pending)}
          info={runTip('laser', m.pendingHint)}
        >
          {m.pending}
        </LabelInfo>
        <SettingLines lines={lines} />
        <div className={styles['buttons']}>
          <Button size="sm" disabled={busy || !idle} onClick={() => void answer(false)}>
            {m.restore}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(true)}>
            {m.keep}
          </Button>
        </div>
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
    </div>
  )
}

// The navigator's alarm panel (M3): while the machine is in Alarm, the alarm's name, what happened
// in plain words, the next steps and GRBL's own text. At the end of the navigator, so it never moves
// the controls (DF34); announced by the run dialogs' assertive announcer, so not a live region here.
// GRBL's start-up lock shows as "Needs homing" in neutral colours, not as an error (DF46).
// Also the warning after a real connection was lost without a reset (M2), and auto-reconnect's
// state after a connection lost during a run (DF129 RC4: polite, neutral, "Stop trying").
// DF143 (advanced user): "Unlock and back off" after a hard limit hit while jogging, outside a run.
// DF214: a homed jog up into the Z switch says the Z home may be off (home again).
// DF228 RL4: headlines, status words and actions on screen, the explanations behind (i); safety
// headlines keep a short imperative (docs/modes/run-layout.md#43-blocking-reasons-and-errors).
// Doc: docs/modes/run-machine.md#machine-readiness-m3, #lost-connection-m2, #unlock-and-back-off-df143,
// docs/modes/run.md#run-mode-presentation-df46, docs/modes/run-recovery.md#implementation-rc4
import { runMessages, runTip } from '../../messages/run'
import { useId } from 'react'
import { Button, Icon, Info, LabelInfo, StatusChip } from '../../ui'
import { limitSwitches } from '../../../../core/run/grbl/status'
import { backOffMove, type JogDirection, type SwitchEnds } from '../../../../core/run/back-off'
import type { UnitSystem } from '../../../../core/project/document'
import {
  activeJob,
  formatLength,
  homeFromHomeSwitch,
  isConnected,
  isCriticalAlarm,
  isResetAlarm,
  needsHoming,
} from './machine-state'
import type { SettledStatus } from './settled-status'
import styles from './Run.module.css'

const m = runMessages.alarm

/** DF134: the active `Pn:` inputs in words ("X limit switch, safety door"), or undefined. */
export function pinsText(pins: string | undefined): string | undefined {
  if (pins === undefined || pins === '') return undefined
  return [...pins].map((p) => m.pins.names[p] ?? p).join(', ')
}

/** True while the panel shows: connected and in Alarm (or a critical alarm awaiting its reset). */
export function inAlarm(s: SettledStatus): boolean {
  return isConnected(s) && (s.state.startsWith('Alarm') || isCriticalAlarm(s))
}

/** DF143: "X+ 3.000" per axis of a back-off move. */
function moveText(v: readonly number[], units: UnitSystem): string {
  return v
    .map((d, i) =>
      d === 0 ? '' : `${'XYZ'[i]}${d > 0 ? '+' : '−'} ${formatLength(Math.abs(d), units)}`,
    )
    .filter((t) => t !== '')
    .join(', ')
}

/** DF143: what "Unlock and back off" does here, and the button; or why it cannot. */
function BackOffOffer({
  jog,
  pins,
  ends,
  distance,
  units,
  busy,
  onBackOff,
}: {
  jog: JogDirection
  pins: string | undefined
  /** DF214: the pressed switches' known ends: the back-off goes away from them. */
  ends: SwitchEnds | undefined
  distance: number
  units: UnitSystem
  busy: boolean
  onBackOff: () => void
}): React.JSX.Element {
  const id = useId()
  const move = backOffMove(jog, pins, distance, 'BackOffOffer', ends)
  if (move.isErr())
    return (
      <LabelInfo
        label={runMessages.about(m.backOff.unknownShort)}
        info={runTip('alarm', m.backOff.unknown)}
      >
        {m.backOff.unknownShort}
      </LabelInfo>
    )
  // DF228 RL4: the button with what it does behind its (i) and in its description
  const what = `${m.backOff.what(moveText(move.unwrap(), units), runMessages.dro.units[units])} ${m.backOff.after}`
  return (
    <div className={styles['buttons']} data-back-off="">
      <Button disabled={busy} aria-describedby={id} onClick={onBackOff}>
        {m.backOff.button}
      </Button>
      <Info id={id} label={runMessages.aboutButton.backOff} align="start">
        {runTip('alarm', what)}
      </Info>
    </div>
  )
}

export function AlarmPanel({
  status,
  backOff,
}: {
  status: SettledStatus
  /** DF143: offered to an advanced user (the setting's distance, mm). */
  backOff?: {
    readonly distance: number
    readonly units: UnitSystem
    readonly busy: boolean
    readonly onBackOff: () => void
  }
}): React.JSX.Element | null {
  if (!inAlarm(status)) return null
  const code = status.alarm?.code
  const info = code === undefined ? m.codes[0]! : (m.codes[code] ?? m.other)
  // the start-up lock is the next step, not an error (DF46): the badge's words, neutral colours
  const lock = needsHoming(status)
  // DF134: reset from a hard or soft limit: home (recommended) or unlock, or release a switch first
  const afterReset = code !== undefined && isResetAlarm(status)
  const pressed = limitSwitches(status.pins)
  const steps = afterReset
    ? [
        pressed.length === 0
          ? (m.afterReset.choice[code] ?? '')
          : homeFromHomeSwitch(status)
            ? m.afterReset.homeEndPressed(pressed)
            : m.afterReset.limitPressed(pressed),
      ]
    : info.next
  const pins = pinsText(status.pins)
  const title = lock
    ? runMessages.state.needsHoming
    : code === undefined
      ? m.lockedTitle
      : afterReset
        ? m.afterReset.title(code)
        : runMessages.state.alarm(code)
  // DF228 RL4: the headline and the actions stay visible; what happened and the next steps are
  // the (i) (announced with the alarm, RunDialogs' Announcer)
  return (
    <section
      className={styles['alarmPanel']}
      data-kind={lock ? 'lock' : 'alarm'}
      aria-label={lock ? runMessages.state.needsHoming : m.region}
    >
      <Icon name={lock ? 'info' : 'error'} />
      <div>
        <div className={styles['alarmHead']}>
          <h3 className={styles['alarmTitle']}>{title}</h3>
          <Info label={runMessages.about(title)} align="end" testId="alarm-info">
            {runTip(
              lock ? 'homing' : 'alarm',
              [info.what, `${m.next}: ${steps.join(' ')}`].filter((t) => t !== '').join(' '),
            )}
          </Info>
        </div>
        {pins === undefined ? null : (
          <p className={styles['hint']}>
            {m.pins.label}: {pins}
          </p>
        )}
        {status.alarm?.text ? (
          <p className={styles['hint']}>
            {m.grbl}: {status.alarm.text}
          </p>
        ) : null}
        {code === 1 &&
        status.alarm?.jog?.[2] === 1 &&
        status.positionUnverified === true &&
        !activeJob(status) ? (
          <p className={styles['labelInfo']} data-z-home="">
            <StatusChip tone="warning">{m.backOff.zHomeShort}</StatusChip>
            <Info label={runMessages.about(m.backOff.zHomeShort)} align="start">
              {runTip('unverified', m.backOff.zHome)}
            </Info>
          </p>
        ) : null}
        {backOff !== undefined &&
        code === 1 &&
        status.alarm?.jog !== undefined &&
        !activeJob(status) ? (
          <BackOffOffer
            jog={status.alarm.jog}
            pins={status.pins}
            ends={status.switchEnds}
            {...backOff}
          />
        ) : null}
      </div>
    </section>
  )
}

/**
 * DF134: the safety door outside a run job (a run's door hold has the toolbar's Resume): open →
 * close it; closed → GRBL waits for a cycle start, so Reset (immediate) continues (the position
 * kept: nothing moved). Neutral like the start-up lock; the badge says the state.
 */
export function DoorPanel({ status }: { status: SettledStatus }): React.JSX.Element | null {
  if (!isConnected(status) || !status.state.startsWith('Door') || activeJob(status) !== undefined)
    return null
  const closed = status.state === 'Door:0'
  const pins = pinsText(status.pins)
  return (
    <section className={styles['alarmPanel']} data-kind="lock" aria-label={m.door.region}>
      <Icon name="info" />
      <div>
        {/* DF228 RL4 (safety): the headline and a short imperative; the sentences in the (i) */}
        <div className={styles['alarmHead']}>
          <h3 className={styles['alarmTitle']}>{closed ? m.door.closed : m.door.open}</h3>
          <Info label={runMessages.about(m.door.region)} align="end">
            {runTip(
              'door',
              closed
                ? `${m.door.closedWhat} ${m.door.closedNext}`
                : `${m.door.openWhat} ${m.door.openNext}`,
            )}
          </Info>
        </div>
        <p className={styles['why']}>{closed ? m.door.closedAction : m.door.openAction}</p>
        {pins === undefined ? null : (
          <p className={styles['hint']}>
            {m.pins.label}: {pins}
          </p>
        )}
      </div>
    </section>
  )
}

/** After a real connection was lost: it may still be moving (run.md § Safety 6). */
export function LostConnectionWarning({
  status,
}: {
  status: SettledStatus
}): React.JSX.Element | null {
  // DF129 RC4: also while auto-reconnect connects (lost is kept), so it is not announced again
  if (status.connection.state === 'open' || status.connection.lost?.target !== 'serial') return null
  // DF228 RL4 (safety): the headline "Connection lost" and "Use the emergency stop" on screen;
  // the alert announces the full sentence, which is also the (i)
  const n = runMessages.navigator
  return (
    <div className={styles['alarmPanel']} data-lost="">
      <Icon name="error" />
      <div>
        <div className={styles['alarmHead']}>
          <h3 className={styles['alarmTitle']} aria-hidden="true">
            {n.lostTitle}
          </h3>
          <Info label={runMessages.about(n.lostTitle)} align="end">
            {runTip('lost', n.info.lost)}
          </Info>
        </div>
        <p className={styles['why']} aria-hidden="true">
          {n.lostAction}
        </p>
        <p role="alert" className={styles['srOnly']}>
          {n.info.lost}
        </p>
      </div>
    </div>
  )
}

const r = runMessages.navigator.reconnect

/**
 * DF129 RC4: auto-reconnect after a connection lost during a run: "Reconnecting… attempt n" with
 * "Stop trying", "Reconnected — machine needs homing" until homed, "Gave up after 2 min". A polite
 * live region: only the loss itself is assertive (docs/modes/run-recovery.md#auto-reconnect).
 */
export function ReconnectStatus({
  status,
  onStop,
}: {
  status: SettledStatus
  onStop: () => void
}): React.JSX.Element | null {
  const rc = status.connection.reconnect
  const trying = rc !== undefined && (rc.phase === 'waiting' || rc.phase === 'connecting')
  const shown =
    rc !== undefined &&
    (trying || rc.phase === 'gaveUp' || (rc.phase === 'reconnected' && !status.homed))
  return (
    <div role="status" aria-label={r.region}>
      {shown ? (
        <div className={styles['alarmPanel']} data-kind="lock">
          <Icon name="info" />
          <div>
            {/* DF228 RL4: status words, the explanation behind the (i) */}
            <div className={styles['alarmHead']}>
              <h3 className={styles['alarmTitle']}>
                {trying
                  ? r.trying(Math.max(1, rc.attempt))
                  : rc.phase === 'gaveUp'
                    ? r.gaveUp
                    : r.reconnected}
              </h3>
              <Info label={runMessages.about(r.region)} align="end">
                {runTip(
                  'lost',
                  trying ? r.tryingHint : rc.phase === 'gaveUp' ? r.gaveUpHint : r.reconnectedHint,
                )}
              </Info>
            </div>
            {trying ? <Button onClick={onStop}>{r.stop}</Button> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

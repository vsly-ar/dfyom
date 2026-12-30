// DRO: work and machine coordinates per axis in the project's units, mono tabular digits
// (--text-dro), plus feed and spindle; "—" until the machine is homed (DF46, the position is
// unknown before). DF88: a "0" button by each axis letter sets that axis' work zero ("Set X
// zero"; the former navigator's "Zero X/Y/Z"), and the live G54 shows under the table. DF128:
// each coordinate is a button that opens the Go to dialog on its frame and axis. DF140: the zero
// button reads "=0", and a "→0" button after each work coordinate goes to that axis's work zero
// through the Go to dialog (safe order, workholding guard); both have tooltips saying what they do.
// DF173 G5: an "Inputs" line while connected: GRBL's live `Pn:` inputs, lit when active (a sticky
// switch shows before it alarms; the wiring checks without a wizard). DF173 G3: connected and not
// homed, the numbers show muted with "Not homed: positions count from power-up.", and only the
// work column opens Go to (no machine-frame targets before homing). DF218: hovering or focusing a
// "→0" previews its target in the 3D view (`goZero.onHover`). DF228 RL4: no sentences under the
// table (docs/modes/run-layout.md#42-run-inventory): the state is the Position header's chip and
// its (i), "Zero at home corner" a chip with its (i).
// Doc: docs/conventions/ui.md#run-mode-safety-ui (DRO), #jog-position-and-probing-df88,
// docs/modes/run-goto.md#what-the-user-does, #go-to-work-zero-per-axis-df140;
// look: ui-design-system.html (.dro)
import { useId } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { RunStatus } from '../../../../core/run/service'
import { runMessages, runTip } from '../../messages/run'
import { useHotkeyMarks, type HotkeyMarks } from '../../shell/app-hotkeys'
import { Info, StatusChip, Tooltip } from '../../ui'
import { formatFeed, formatLength, isConnected, positionKnown } from './machine-state'
import type { Axis, GoToRequest } from './run-store'
import styles from './Run.module.css'

const m = runMessages.dro
const AXES = ['X', 'Y', 'Z'] as const
/** DF173 G5: GRBL's `Pn:` letters in the order shown, with their short labels. */
const INPUTS = [
  ['X', 'X'],
  ['Y', 'Y'],
  ['Z', 'Z'],
  ['P', 'Probe'],
  ['D', 'Door'],
  ['H', 'Hold'],
  ['R', 'Reset'],
  ['S', 'Start'],
] as const

export function Dro({
  status,
  units,
  zero,
  goTo,
  goZero,
  g54,
}: {
  status: RunStatus
  units: UnitSystem
  /** DF1674: the G54 line also without the zero buttons (the active run). */
  g54?: boolean
  /** The per-axis zero buttons: the work-zero gate and the action (`run.workZero.set`). */
  zero?: {
    gate: string | null
    onZero: (axis: Axis) => void
    /** DF1476: the Work heading opens Set work position. */
    onSet?: (() => void) | undefined
    /** DF1477: Set work position's hotkey. */
    setKey?: HotkeyMarks | undefined
  }
  /** DF128: the coordinates as Go to buttons: why they cannot open it now, and the action. */
  goTo?: { gate: string | null; onGoTo: (request: GoToRequest) => void }
  /**
   * DF140: the "→0" buttons after the work coordinates: why they cannot move now (the Go to
   * dialog's Go gate: Idle, homed, no run job, spindle off), and the action.
   */
  goZero?: {
    gate: string | null
    onGoZero: (axis: Axis) => void
    /** DF218: hovered or focused (the axis) and left (undefined): the 3D view's preview. */
    onHover?: ((axis: Axis | undefined) => void) | undefined
  }
}): React.JSX.Element {
  // DF1518: each axis' "=0" and "→0" have a key
  const marks = useHotkeyMarks()
  const unit = m.units[units]
  const known = positionKnown(status)
  const hintId = useId()
  const whyId = useId()
  const connected = isConnected(status)
  // DF173 G3: before homing the numbers count from power-up: shown, muted, with the hint
  const shown = known || connected
  const show = (mm: number) => (shown ? formatLength(mm, units) : m.unknown)
  const atHome = connected && status.homed && status.workZero.every((v) => v === 0)
  const zeroDisabled = zero !== undefined && zero.gate !== null
  const goWhyId = useId()
  const goDisabled = goTo !== undefined && goTo.gate !== null
  const goZeroWhyId = useId()
  const inputsId = useId()
  const goZeroDisabled = goZero !== undefined && goZero.gate !== null
  /** A coordinate: plain text, or the Go to button of its frame and axis (DF128). */
  const value = (mm: number, axis: (typeof AXES)[number], frame: GoToRequest['frame']) =>
    goTo === undefined || (frame === 'machine' && !known) ? (
      show(mm)
    ) : (
      <button
        type="button"
        className={styles['droGo']}
        aria-label={m.goTo(axis, show(mm), frame)}
        disabled={goDisabled}
        {...(goDisabled ? { 'aria-describedby': goWhyId } : {})}
        onClick={() => goTo.onGoTo({ frame, axis: axis.toLowerCase() as Axis })}
      >
        {show(mm)}
      </button>
    )
  return (
    <div className={styles['dro']}>
      <table
        className={styles['droTable']}
        aria-label={m.title}
        data-known={known ? undefined : 'false'}
        {...(known ? {} : { 'aria-describedby': hintId })}
      >
        <thead>
          <tr>
            <th scope="col">
              <span className={styles['srOnly']}>Axis</span>
            </th>
            <th scope="col">
              {zero?.onSet === undefined ? (
                m.work
              ) : (
                <Tooltip
                  content={m.setWork}
                  line={runMessages.controlTips.setWork}
                  {...(zero.setKey === undefined ? {} : { shortcut: zero.setKey.shortcut })}
                >
                  <button
                    type="button"
                    className={styles['droHead']}
                    aria-label={m.setWork}
                    disabled={zeroDisabled}
                    {...(zeroDisabled ? { 'aria-describedby': whyId } : {})}
                    onClick={zero.onSet}
                    {...zero.setKey?.attrs}
                  >
                    {m.work}
                  </button>
                </Tooltip>
              )}
            </th>
            <th scope="col">{m.machine}</th>
          </tr>
        </thead>
        <tbody>
          {AXES.map((axis, i) => (
            <tr key={axis}>
              <th scope="row" className={styles['droAxis']}>
                <span className={styles['droAxisCell']}>
                  {axis}
                  {zero === undefined ? null : (
                    <Tooltip
                      content={m.setZero(axis)}
                      line={runMessages.controlTips.setZero(axis)}
                      shortcut={marks(`zero${axis}`).shortcut}
                    >
                      <button
                        type="button"
                        className={`${styles['droZero']} ${styles['setZero']}`}
                        aria-label={m.setZero(axis)}
                        disabled={zeroDisabled}
                        {...(zeroDisabled ? { 'aria-describedby': whyId } : {})}
                        data-glyph={m.zero}
                        {...marks(`zero${axis}`).attrs}
                        onClick={() => zero.onZero(axis.toLowerCase() as Axis)}
                      />
                    </Tooltip>
                  )}
                </span>
              </th>
              <td className={styles['droWork']} aria-label={`${m.workLabel} ${axis}`}>
                {value(status.wpos[i]!, axis, 'work')}
                <small aria-hidden="true">{unit}</small>
                {goZero === undefined ? null : (
                  <Tooltip
                    content={m.goZero(axis)}
                    line={runMessages.controlTips.goZero(axis)}
                    shortcut={marks(`goZero${axis}`).shortcut}
                  >
                    <button
                      type="button"
                      className={styles['droZero']}
                      data-dro-go-zero=""
                      data-glyph={m.goZeroLabel}
                      aria-label={m.goZero(axis)}
                      disabled={goZeroDisabled}
                      {...(goZeroDisabled ? { 'aria-describedby': goZeroWhyId } : {})}
                      {...marks(`goZero${axis}`).attrs}
                      onClick={() => {
                        goZero.onHover?.(undefined)
                        goZero.onGoZero(axis.toLowerCase() as Axis)
                      }}
                      onPointerEnter={() => goZero.onHover?.(axis.toLowerCase() as Axis)}
                      onPointerLeave={() => goZero.onHover?.(undefined)}
                      onFocus={() => goZero.onHover?.(axis.toLowerCase() as Axis)}
                      onBlur={() => goZero.onHover?.(undefined)}
                    />
                  </Tooltip>
                )}
              </td>
              <td className={styles['droMachine']} aria-label={`${m.machineLabel} ${axis}`}>
                {value(status.mpos[i]!, axis, 'machine')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {/* DF228 RL4: no visible line (the em dashes and the Position header's "Not homed" chip say
          it, its (i) explains); the sentence stays the coordinates' description */}
      {known ? null : (
        <span id={hintId} hidden>
          {connected ? m.unhomedHint : m.unknownHint}
        </span>
      )}
      {zeroDisabled ? (
        <span id={whyId} className={styles['srOnly']}>
          {zero.gate}
        </span>
      ) : null}
      {goDisabled ? (
        <span id={goWhyId} className={styles['srOnly']}>
          {goTo.gate}
        </span>
      ) : null}
      {goZeroDisabled ? (
        <span id={goZeroWhyId} className={styles['srOnly']}>
          {goZero.gate}
        </span>
      ) : null}
      <dl className={styles['droMeta']}>
        <div>
          <dt>{m.feed}</dt>
          <dd>
            {formatFeed(status.feed, units)} {m.feedUnits[units]}
          </dd>
        </div>
        <div>
          <dt>{status.laserMode === true ? runMessages.laser.laser : m.spindle}</dt>
          {/* v0.5 RV1: accent while the spindle turns */}
          <dd data-on={status.spindle > 0 ? '' : undefined}>
            {status.laserMode === true
              ? `S ${status.spindle.toFixed(0)}`
              : `${status.spindle.toFixed(0)} ${m.rpm}`}
          </dd>
        </div>
      </dl>
      {connected ? (
        <div className={styles['droInputs']}>
          <span id={inputsId}>{m.inputs}</span>
          {/* DF229 HL7: what the pins are behind an (i); a pin's name in the shared Tooltip */}
          <Info label={runMessages.about(m.inputs)} align="start" testId="dro-inputs-info">
            {runTip('inputs', m.inputsHint)}
          </Info>
          <ul aria-labelledby={inputsId}>
            {INPUTS.map(([pin, label]) => {
              const on = status.pins?.includes(pin) === true
              return (
                <Tooltip key={pin} content={m.inputNames[pin]} side="top">
                  <li data-on={on ? '' : undefined}>
                    {label}
                    <span className={styles['srOnly']}>
                      {` ${m.inputNames[pin]}: ${on ? m.inputOn : m.inputOff}`}
                    </span>
                  </li>
                </Tooltip>
              )
            })}
          </ul>
        </div>
      ) : null}
      {g54 !== true && zero === undefined ? null : (
        <p className={styles['droG54']}>
          {connected ? (
            <>
              G54{' '}
              <span className={styles['mono']}>
                {status.workZero.map((v) => formatLength(v, units)).join(' · ')}
              </span>{' '}
              {unit}
              {atHome ? (
                // DF228 RL4: a warning chip, the sentence behind its (i)
                <span className={styles['droAtHome']}>
                  <StatusChip tone="warning">{runMessages.navigator.zeroAtHome}</StatusChip>
                  <Info
                    label={runMessages.about(runMessages.navigator.zeroAtHome)}
                    align="start"
                    testId="zero-at-home-info"
                  >
                    {runTip('zeroAtHome', runMessages.navigator.info.zeroAtHome)}
                  </Info>
                </span>
              ) : null}
            </>
          ) : (
            // DF228 RL4: before connecting the G54 line is a label; "Set the work zero (G54) per
            // axis …" is the Position header's (i)
            <>
              G54 <span className={styles['mono']}>{m.unknown}</span>
            </>
          )}
        </p>
      )}
    </div>
  )
}

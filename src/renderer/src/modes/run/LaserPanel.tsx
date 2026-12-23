// The Laser tab of Run's dock (DF1230 LS1): the chosen machine's laser, its mode, the measured
// offset and focus, Calibrate… and Test fire…. There as soon as the machine has a laser, connected
// or not; during a run the values stay and the buttons wait.
// Doc: docs/modes/run-laser.md#the-laser-tab
import type { ReactNode } from 'react'
import { runMessages, runTip } from '../../messages/run'
import { useReplica } from '../../shell/ShellContext'
import { Button, Info, StatusChip } from '../../ui'
import { BeamRow, beamOffset, LaserAimRow } from './LaserAim'
import {
  canonical,
  laserFireGate,
  LaserFireFields,
  short,
  useLaserFire,
  useLaserMachine,
} from './LaserFire'
import { LaserPartRow } from './LaserPart'
import { activeJob, isConnected } from './machine-state'
import { ReasonChip, useReasons } from './ReasonChip'
import { useRun, useRunStore, useRunUnits } from './run-store'
import { TabBody } from './RunToolPanels'
import styles from './Run.module.css'

const m = runMessages.laserTab

/** Which mode the controller is in; nothing while not connected. The ways out are at Connection. */
function ModeChip(): React.JSX.Element | null {
  const status = useRun((s) => s.status)
  if (!isConnected(status)) return null
  const during = activeJob(status) !== undefined
  // during a session the record is kept on purpose; it is "pending" only once nothing runs
  if (!during && status.pendingHeadRestore !== undefined)
    return <StatusChip tone="warning">{m.restorePending}</StatusChip>
  return status.laserMode === true ? (
    <StatusChip tone="warning">{m.laserMode}</StatusChip>
  ) : (
    <StatusChip tone="neutral">{m.spindleMode}</StatusChip>
  )
}

export function LaserPanel(): React.JSX.Element {
  const a = useRunStore().getState()
  const status = useRun((s) => s.status)
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const units = useRunUnits(doc)
  const { laser } = useLaserMachine()
  const entry = useLaserFire()
  const unit = runMessages.dro.units[units]
  const [storedX, storedY] = [canonical(laser?.offset?.x), canonical(laser?.offset?.y)]
  // while connected the connection's: the moves, the zero and the runs go by it
  const offset = beamOffset(
    status,
    storedX === undefined || storedY === undefined ? undefined : [storedX, storedY],
  )
  const focus = canonical(laser?.focusBelowNose)
  const nm = canonical(laser?.wavelength)
  const calibrateGate = !isConnected(status)
    ? runMessages.why.notConnected
    : activeJob(status) !== undefined
      ? runMessages.why.running
      : null
  const fireGate = laserFireGate(status)
  const { reasons, reasonId } = useReasons([calibrateGate, fireGate])
  const described = (gate: string | null) =>
    gate === null ? {} : { 'aria-describedby': reasonId(gate) }
  const value = (text: string | undefined): ReactNode =>
    text === undefined ? (
      <StatusChip tone="neutral">{runMessages.laserTest.notMeasured}</StatusChip>
    ) : (
      <span className={styles['mono']}>{text}</span>
    )
  return (
    <TabBody tab="laser">
      <ReasonChip reasons={reasons} live={false} />
      <div className={styles['buttons']} data-laser-machine="">
        <strong>{laser?.name ?? status.laser?.name}</strong>
        {nm === undefined ? null : <span className={styles['mono']}>{m.wavelength(nm)}</span>}
        <ModeChip />
        <Info label={runMessages.about(m.tab)} align="start" testId="laser-info">
          {runTip('laserTab', m.hint)}
        </Info>
      </div>
      <div className={styles['laserMeasured']}>
        {laser === undefined ? null : (
          <dl className={styles['facts']} data-laser-measured="">
            <dt>{runMessages.laserTest.offset}</dt>
            <dd>
              {value(
                offset === undefined
                  ? undefined
                  : runMessages.laserTest.offsetText(
                      short(offset[0], units),
                      short(offset[1], units),
                      unit,
                    ),
              )}
            </dd>
            <dt>{runMessages.laserTest.focusBelowNose}</dt>
            <dd>{value(focus === undefined ? undefined : `${short(focus, units)} ${unit}`)}</dd>
            {offset === undefined || !isConnected(status) || !status.homed ? null : (
              <BeamRow offset={offset} doc={doc} />
            )}
          </dl>
        )}
        <Button
          disabled={calibrateGate !== null}
          {...described(calibrateGate)}
          onClick={() => a.setLaserTestOpen(true)}
        >
          {runMessages.laserTest.button}
        </Button>
      </div>
      <LaserAimRow
        offset={offset}
        doc={doc}
        gate={fireGate}
        gateId={fireGate === null ? '' : reasonId(fireGate)}
      />
      <LaserPartRow
        doc={doc}
        gate={fireGate}
        gateId={fireGate === null ? '' : reasonId(fireGate)}
      />
      <LaserFireFields entry={entry} units={units}>
        <Button
          disabled={fireGate !== null}
          {...described(fireGate)}
          onClick={() => a.setLaserFireOpen(true)}
        >
          {m.button}
        </Button>
        <Info label={runMessages.about(m.title)} align="start" testId="laser-fire-info">
          {runTip('laserTab', m.fireHint)}
        </Info>
      </LaserFireFields>
    </TabBody>
  )
}

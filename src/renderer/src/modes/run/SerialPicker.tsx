// The Run navigator's connect choice (serial port first and chosen by default, DF101; or the
// virtual machine) with the port and baud selects, and the settings-check warning of an open
// serial connection.
// Doc: docs/modes/run-machine.md#ports-and-the-port-picker, #settings-check
import { useId } from 'react'
import type { SettingsCheck } from '../../../../core/run/settings-check'
import { BAUD_RATES, type SerialPortInfo } from '../../../../core/run/serial'
import { LibraryLink } from '../../library/LibraryLink'
import { runMessages, runTip } from '../../messages/run'
import { Icon, IconButton, Info, SegmentedControl, Select, StatusChip } from '../../ui'
import { serialPortName } from './machine-state'
import type { ConnectTo, PortNote } from './run-store'
import styles from './Run.module.css'

const m = runMessages.serial

export function portLabel(p: SerialPortInfo): string {
  return p.manufacturer === undefined ? p.path : `${p.path} · ${p.manufacturer}`
}

export function SerialPicker({
  connectTo,
  ports,
  portPath,
  portNote,
  lastPort,
  baud,
  scanning,
  disabled,
  onConnectTo,
  onPort,
  onBaud,
  onScan,
}: {
  connectTo: ConnectTo
  ports: readonly SerialPortInfo[] | undefined
  portPath: string | undefined
  /** DF1480: the selected port may be another device: said under the select. */
  portNote: PortNote | undefined
  /** DF1480: the machine's last port, named when no port is selected because it is not there. */
  lastPort: string | undefined
  baud: number
  scanning: boolean
  disabled: boolean
  onConnectTo: (to: ConnectTo) => void
  onPort: (path: string) => void
  onBaud: (baud: number) => void
  onScan: () => void
}): React.JSX.Element {
  const noteId = useId()
  const none = ports !== undefined && ports.length === 0
  return (
    <>
      <SegmentedControl
        label={m.connectTo}
        size="sm"
        disabled={disabled}
        options={[
          { value: 'serial', label: m.serialPort },
          { value: 'virtual', label: m.virtual },
        ]}
        value={connectTo}
        onValueChange={onConnectTo}
      />
      {connectTo === 'serial' ? (
        <>
          <div className={styles['portRow']}>
            <Select
              aria-label={m.port}
              placeholder={
                none
                  ? m.noPortsShort
                  : ports !== undefined && lastPort !== undefined
                    ? m.lastPortMissing(serialPortName(lastPort))
                    : m.portPlaceholder
              }
              disabled={disabled || ports === undefined || none}
              options={(ports ?? []).map((p) => ({ value: p.path, label: portLabel(p) }))}
              // '' shows the placeholder (and keeps the select controlled)
              value={portPath ?? ''}
              {...(portNote === undefined ? {} : { 'aria-describedby': noteId })}
              onValueChange={onPort}
            />
            <IconButton
              label={m.refresh}
              icon={<Icon name="refresh" />}
              disabled={disabled || scanning}
              onClick={onScan}
            />
            {/* DF228: the select says "No serial ports"; what to do is behind the (i) */}
            {none ? (
              <Info label={runMessages.about(m.noPortsShort)} align="end" testId="no-ports-info">
                {runTip('connection', m.noPorts)}
              </Info>
            ) : null}
          </div>
          {portNote === undefined ? null : (
            <p className={styles['labelInfo']} data-port-note={portNote}>
              <span id={noteId}>
                <StatusChip tone="warning">{m.portNote[portNote]}</StatusChip>
              </span>
              <Info
                label={runMessages.about(m.portNote[portNote])}
                align="start"
                testId="port-note-info"
              >
                {runTip('connection', m.portNoteHint[portNote])}
              </Info>
            </p>
          )}
          <div className={styles['row']}>
            <span className={styles['rowLabel']} aria-hidden="true">
              {m.baud}
            </span>
            <Select
              aria-label={m.baud}
              disabled={disabled}
              options={BAUD_RATES.map((b) => ({ value: String(b), label: String(b) }))}
              value={String(baud)}
              onValueChange={(v) => onBaud(Number(v))}
            />
          </div>
        </>
      ) : null}
    </>
  )
}

/** The hard warning under an open serial connection whose `$$` differs from the machine copy. */
export function SettingsWarning({
  check,
  machineId,
}: {
  check: SettingsCheck
  /** The library machine to review (manual control); with a plan the Library opens on machines. */
  machineId: string | undefined
}): React.JSX.Element | null {
  // laser mode has its own notice (LaserHead.tsx)
  if (check.matches || check.mode === 'laser') return null
  // DF228: an error title on screen; the sentence is its (i) and the alert's announcement
  const [title, text] = check.homingEnabled
    ? [m.mismatchShort, m.mismatch(check.against, check.differences)]
    : [m.homingOffShort, m.homingOff]
  return (
    <div className={styles['settingsWarning']} role="alert">
      <Icon name="warning" />
      <div>
        <p className={styles['labelInfo']}>
          <span className={styles['why']} aria-hidden="true">
            {title}
          </span>
          <Info label={runMessages.about(title)} align="start" testId="settings-warning-info">
            {runTip('controller', text)}
          </Info>
        </p>
        <span className={styles['srOnly']}>{text}</span>
        <LibraryLink
          target={{ kind: 'machine', ...(machineId === undefined ? {} : { itemId: machineId }) }}
          label={m.review}
        />
      </div>
    </div>
  )
}

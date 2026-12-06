// The controller's `$$` as a read-only table (v0.5 RV2): setting, GRBL's name and description, the
// controller's value with its unit, the machine field it maps to with the machine's value; a row
// whose value differs is marked and offers its `$n=value` copy line. Shared by Run's Machine
// settings tab (the open connection's `$$`) and, since hardening DF231, the Library window's
// machine page (the `$$` the machine keeps, viewable offline). Also the `$I` "Controller" block
// (DF174). DFYOM never writes `$` settings.
// Doc: docs/conventions/ui.md#run-settings-v05-rv2,
// docs/conventions/ui-library-window.md#controller-settings-df229
import { useState } from 'react'
import type { HomingCorner } from '../../../../core/library/machine.dto'
import type { ControllerSettingRow } from '../../../../core/run/grbl/settings-catalog'
import { hasBuildOption, type BuildInfo } from '../../../../core/run/grbl/status'
import { libraryMessages } from '../../messages/library'
import { runMessages } from '../../messages/run'
import { Button, Info } from '../../ui'
import styles from './Run.module.css'

const m = runMessages.machineSettings
const corners = libraryMessages.machine.homingCorners

/**
 * Hardening DF174: the controller's `$I`: firmware version, build options by name, planner and RX
 * sizes, and what a forced origin means (docs/architecture/grbl.md#build-options-df174).
 */
export function ControllerInfo({ build }: { build: BuildInfo }): React.JSX.Element {
  const t = m.info
  const o = build.options
  const letters = [...(o?.letters ?? '')]
  const buffers = o === undefined ? '' : t.buffers(o.blocks, o.rx)
  return (
    <section className={styles['controllerSettings']} aria-label={t.title} data-controller-info="">
      <p className={styles['labelInfo']}>
        <span className={styles['controllerTitle']} role="heading" aria-level={3}>
          {t.title}
        </span>
        {hasBuildOption(o, 'Z') ? (
          <Info label={runMessages.about(t.title)} align="start" testId="forced-origin-info">
            {t.forcedOriginHint}
          </Info>
        ) : null}
      </p>
      <p className={styles['hint']} data-firmware="">
        {t.firmware(build.version, build.label)}
      </p>
      <p className={styles['hint']} data-build-options={o?.letters ?? ''}>
        <span className={styles['settingName']}>{t.options}</span>
        {o === undefined
          ? t.noOptions
          : letters.length === 0
            ? '—'
            : letters.map((c) => `${c} ${t.letters[c] ?? '?'}`).join(' · ')}
        {buffers === '' ? null : <span className={styles['settingName']}>{buffers}</span>}
      </p>
    </section>
  )
}

export function ControllerSettingsTable({
  rows,
  caption,
  hint = m.controllerHint,
}: {
  rows: readonly ControllerSettingRow[]
  /** DF231: under the title, e.g. the capture's date and port (the Library's kept `$$`). */
  caption?: React.ReactNode
  /** The title's (i). */
  hint?: string
}): React.JSX.Element {
  const [announce, setAnnounce] = useState('')
  const copy = (line: string) =>
    void (navigator.clipboard?.writeText(line) ?? Promise.reject(new Error('no clipboard')))
      .then(() => setAnnounce(m.copied(line)))
      .catch(() => setAnnounce(m.copyFailed))
  return (
    <section className={styles['controllerSettings']} aria-label={m.controller}>
      <p className={styles['labelInfo']}>
        <span className={styles['controllerTitle']} role="heading" aria-level={3}>
          {m.controller}
        </span>
        <Info label={runMessages.about(m.controller)} align="start">
          {hint}
        </Info>
      </p>
      {caption === undefined ? null : (
        <p className={styles['hint']} data-controller-caption="">
          {caption}
        </p>
      )}
      {/* DF228 RL8: in a wide pane the rows flow into columns (Run.module.css) */}
      <div className={styles['settingsTableFlow']}>
        <table className={styles['settingsTable']} aria-label={m.controller}>
          <thead>
            <tr>
              <th scope="col">{m.columns.setting}</th>
              <th scope="col">{m.columns.controller}</th>
              <th scope="col">{m.columns.machine}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.n} data-differs={r.differs ? '' : undefined}>
                <th scope="row">
                  <span className={styles['mono']}>{r.setting}</span>{' '}
                  {r.name === undefined ? null : (
                    <span className={styles['settingName']}>{r.name}</span>
                  )}
                  {r.description === undefined ? null : (
                    <span className={styles['settingDescription']} data-setting-description="">
                      {r.description}
                    </span>
                  )}
                </th>
                <td className={styles['mono']}>
                  {r.controller}
                  {r.unit === undefined || r.unit === 'mask' || r.unit === 'boolean'
                    ? ''
                    : ` ${r.unit}`}
                </td>
                <td>
                  {r.field === 'homingCorner' && r.machine !== undefined
                    ? (corners[r.machine as HomingCorner] ?? r.machine)
                    : (r.machine ?? '—')}
                  {r.differs ? <span className={styles['srOnly']}> ({m.differs})</span> : null}
                  {r.copy === undefined ? null : (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={m.copy(r.copy)}
                      onClick={() => copy(r.copy!)}
                    >
                      <span className={styles['mono']}>{r.copy}</span>
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p role="status" className={styles['srOnly']}>
        {announce}
      </p>
    </section>
  )
}

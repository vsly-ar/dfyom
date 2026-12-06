// The controller's `$$` as a read-only table (v0.5 RV2): setting, GRBL's name and its help tip (an
// (i) per row since DF229 HL2; it was the visible description), the
// controller's value with its unit, the machine field it maps to with the machine's value; a row
// whose value differs is marked and offers its `$n=value` copy line. Shared by Run's Machine
// settings tab (the open connection's `$$`) and, since hardening DF231, the Library window's
// machine page (the `$$` the machine keeps, viewable offline). Also the `$I` "Controller" block
// (DF174). Hardening DF233: with `edit` (Run, connected) the controller's value of every GRBL 1.1
// setting is a field; a changed value is pending (tinted), a bad one shows a short label, and
// after a write each row shows what took.
// Doc: docs/conventions/ui.md#run-settings-v05-rv2,
// docs/conventions/ui-library-window.md#controller-settings-df231, docs/modes/run-grbl-settings.md#ui
import { useState } from 'react'
import type { HomingCorner } from '../../../../core/library/machine.dto'
import type { ControllerSettingRow } from '../../../../core/run/grbl/settings-catalog'
import type { SettingWriteResult } from '../../../../core/run/grbl/settings-write'
import { hasBuildOption, type BuildInfo } from '../../../../core/run/grbl/status'
import { libraryMessages } from '../../messages/library'
import { grblHelp } from '../../messages/grbl'
import { runMessages, runTip } from '../../messages/run'
import { Button, Info, StatusChip, type StatusTone } from '../../ui'
import type { TipContent } from '../../ui/info/help-tip'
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
            {runTip('settings', t.forcedOriginHint)}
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

/** DF233: the table's editing (Run's Machine settings while connected). */
export interface SettingsEdit {
  /** The typed text per setting number, while it differs from the controller's. */
  readonly texts: Readonly<Record<number, string>>
  readonly onChange: (n: number, text: string) => void
  /** A short label per setting whose text is not a value DFYOM writes. */
  readonly issues: Readonly<Record<number, string>>
  /** The last write's rows, until the next edit. */
  readonly results?: Readonly<Record<number, SettingWriteResult>> | undefined
  readonly disabled?: boolean
  /** Above the table: the write bar, the pending list. */
  readonly bar?: React.ReactNode
}

const w = m.write

function resultChip(r: SettingWriteResult): { tone: StatusTone; label: string } {
  switch (r.status) {
    case 'written':
      return { tone: 'success', label: w.result.written }
    case 'differs':
      return { tone: 'warning', label: w.result.differs(String(r.readBack ?? '')) }
    case 'error':
      return { tone: 'danger', label: w.result.error(r.error?.code ?? 0) }
    case 'notSent':
      return { tone: 'neutral', label: w.result.notSent }
  }
}

const unitText = (unit: string | undefined) =>
  unit === undefined || unit === 'mask' || unit === 'boolean' ? '' : unit

export function ControllerSettingsTable({
  rows,
  caption,
  hint = m.controllerHint,
  edit,
}: {
  rows: readonly ControllerSettingRow[]
  /** DF231: under the title, e.g. the capture's date and port (the Library's kept `$$`). */
  caption?: React.ReactNode
  /** The title's (i): a sentence or a help tip (DF233: Run's links the settings-write article). */
  hint?: TipContent
  /** DF233: editable values (Run, connected); read-only without. */
  edit?: SettingsEdit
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
      {edit?.bar}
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
            {rows.map((r) => {
              const text = edit?.texts[r.n]
              const issue = edit?.issues[r.n]
              const pending = text !== undefined && issue === undefined
              const result = edit?.results?.[r.n]
              const editable = edit !== undefined && r.name !== undefined
              return (
                <tr
                  key={r.n}
                  data-differs={r.differs ? '' : undefined}
                  data-pending={pending ? '' : undefined}
                  data-invalid={issue === undefined ? undefined : ''}
                >
                  <th scope="row">
                    <span className={styles['mono']}>{r.setting}</span>
                    {/* DF229 HL2: the setting's help tip behind an (i) beside its code, not a
                        sentence on screen; the name on the line below */}
                    {r.name === undefined ? null : (
                      <Info
                        label={runMessages.about(`${r.setting} ${r.name}`)}
                        align="start"
                        testId="setting-info"
                        className={styles['settingInfo']}
                      >
                        {grblHelp[r.n] ?? r.description}
                      </Info>
                    )}{' '}
                    {r.name === undefined ? null : (
                      <span className={styles['settingName']}>{r.name}</span>
                    )}
                  </th>
                  {editable ? (
                    <td>
                      <span className={styles['settingEdit']}>
                        <input
                          className={styles['settingInput']}
                          aria-label={w.edit(r.setting, r.name!)}
                          aria-invalid={issue === undefined ? undefined : true}
                          inputMode="decimal"
                          spellCheck={false}
                          disabled={edit.disabled}
                          value={text ?? r.controller}
                          onChange={(e) => edit.onChange(r.n, e.target.value)}
                        />
                        {unitText(r.unit) === '' ? null : (
                          <span className={styles['settingUnit']}>{unitText(r.unit)}</span>
                        )}
                      </span>
                      {issue === undefined ? null : (
                        <span className={styles['settingIssue']} data-setting-issue="">
                          {issue}
                        </span>
                      )}
                      {pending ? (
                        <span className={styles['settingWas']} data-setting-was="">
                          {r.controller}
                        </span>
                      ) : null}
                      {result === undefined ? null : (
                        <span data-setting-result={result.status}>
                          <StatusChip tone={resultChip(result).tone}>
                            {resultChip(result).label}
                          </StatusChip>
                        </span>
                      )}
                    </td>
                  ) : (
                    <td className={styles['mono']}>
                      {r.controller}
                      {unitText(r.unit) === '' ? '' : ` ${r.unit}`}
                    </td>
                  )}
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
              )
            })}
          </tbody>
        </table>
      </div>
      <p role="status" className={styles['srOnly']}>
        {announce}
      </p>
    </section>
  )
}

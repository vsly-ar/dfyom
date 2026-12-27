// Hardening DF266: the `$130–$132` lines of Work area calibration (and of marks already stored)
// with Copy and **Apply…**: one confirmation that writes the travel to the controller
// (`run.settings.write`: connected, Idle, no job; the backup, each line read back) and to the
// library machine (`library.machine.update`: the read-back values of the rows written, else the
// asked ones). The user's confirmed write (run.md § 7, run-grbl-settings.md); the calibration
// itself writes nothing. Doc: docs/modes/run.md#work-area-calibration-df221
import { useState } from 'react'
import type { LibraryItemDTO } from '../../../../core/library/library-item'
import type { MachineValuesDTO } from '../../../../core/library/machine.dto'
import { itemUnitSystem, libraryUnit } from '../../../../core/library/values-input'
import { Quantity } from '../../../../core/quantity/quantity'
import type { SettingWriteResult } from '../../../../core/run/grbl/settings-write'
import type { TravelSuggestion } from '../../../../core/run/work-area'
import { WORK_AREA_AXES } from '../../../../core/run/work-area'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { commandInput, itemValues, type MachineDraft } from '../../library/form'
import { runMessages, runTip } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { Button, Checkbox, ConfirmDialog, ErrorMessage, Icon, LabelInfo } from '../../ui'
import { activeJob, formatLength, isConnected } from './machine-state'
import { useRun } from './run-store'
import styles from './Run.module.css'

const m = runMessages.workArea
const t = m.apply
const w = runMessages.machineSettings.write

/** The travel written as the library machine's quantity: bare in an mm machine, `mm` written out in inch. */
function travelQuantity(mm: number, units: 'mm' | 'inch') {
  const text = mm.toFixed(3).replace(/\.?0+$/, '')
  return Quantity.parse(units === 'mm' ? text : `${text} mm`, {
    kind: 'length',
    defaultUnit: libraryUnit('length', units),
  }).map((q) => q.toDTO())
}

export function TravelApply({
  suggestions,
  item,
  units,
  copy,
  onLibraryChanged,
}: {
  suggestions: readonly TravelSuggestion[]
  /** The connection's library machine (its travel is written). */
  item: LibraryItemDTO | undefined
  units: 'mm' | 'inch'
  copy: (line: string) => void
  onLibraryChanged: () => void
}): React.JSX.Element | null {
  const { bridge } = useShell()
  const status = useRun((s) => s.status)
  const [open, setOpen] = useState(false)
  const [toLibrary, setToLibrary] = useState(true)
  const [toController, setToController] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [summary, setSummary] = useState<string | undefined>(undefined)
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => formatLength(mm, units)
  const real = status.connection.target === 'serial'
  // the controller only connected, Idle, no job (the settings write's own rule allows Alarm too)
  const controllerWhy = !isConnected(status)
    ? t.notConnected
    : activeJob(status) !== undefined || status.state !== 'Idle'
      ? w.busy
      : undefined
  const controller = toController && controllerWhy === undefined
  const library = toLibrary && item !== undefined
  // after an Apply the lines may be gone (the controller has them now): its outcome stays
  if (suggestions.length === 0)
    return summary === undefined && error === undefined ? null : (
      <div data-travel-apply="">
        {summary === undefined ? null : (
          <p role="status" className={styles['hint']} data-apply-summary="">
            {summary}
          </p>
        )}
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
    )

  const row = (s: TravelSuggestion) =>
    t.row(s.setting, s.axis.toUpperCase(), f(s.travel), f(s.reach), unit)

  const apply = async () => {
    setBusy(true)
    setError(undefined)
    setSummary(undefined)
    const parts: string[] = []
    try {
      // the asked value per setting; the controller's read-back where it was written
      let values = new Map(suggestions.map((s) => [s.setting, Number(s.reach.toFixed(3))]))
      if (controller) {
        const changes = suggestions.map((s) => ({
          n: Number(s.setting.slice(1)),
          value: Number(s.reach.toFixed(3)),
        }))
        const r = await bridge.call('run.settings.write', { changes, reason: 'edit' })
        if (!r.ok) return setError(r.error)
        const results = (r.value as { results: SettingWriteResult[] }).results
        const written = results.filter((x) => x.status === 'written')
        parts.push(t.controllerDone(written.length, results.length - written.length))
        values = new Map(written.map((x) => [`$${x.n}`, x.readBack ?? x.to]))
        const failed = results.filter((x) => x.status !== 'written').map((x) => `$${x.n}`)
        if (failed.length > 0) parts.push(t.notInLibrary(failed.join(', ')))
      }
      if (library && values.size > 0) {
        // read again: the settings write keeps the controller's `$$` on the machine (DF231), a
        // new revision
        const got = await bridge.call('library.machine.get', { id: item.id })
        if (!got.ok) {
          setSummary(parts.join(' · ') || undefined)
          return setError(got.error)
        }
        const { holes: _holes, ...fresh } = got.value as LibraryItemDTO & { holes?: unknown }
        const unitsOf = itemUnitSystem(fresh, units)
        const draft = itemValues(fresh) as MachineDraft
        let travel = { ...draft.travel }
        for (const [setting, v] of values) {
          const axis = WORK_AREA_AXES[Number(setting.slice(3))]
          const q = travelQuantity(v, unitsOf)
          if (axis === undefined || q.isErr()) continue
          travel = { ...travel, [axis]: q.unwrap() }
        }
        const input = commandInput({ ...draft, travel } as MachineValuesDTO, {
          units: unitsOf,
          base: fresh,
        })
        const u = await bridge.call('library.machine.update', {
          ...input,
          id: fresh.id,
          revision: fresh.revision,
        })
        if (!u.ok) {
          setSummary(parts.join(' · ') || undefined)
          return setError(u.error)
        }
        parts.push(t.libraryDone)
        onLibraryChanged()
      }
      setSummary(parts.join(' · '))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles['notice']} data-tone="warning" data-travel-apply="">
      <Icon name="info" />
      <div>
        <LabelInfo
          label={runMessages.about(t.label)}
          info={runTip(
            'workArea',
            suggestions
              .map((s) =>
                (s.kind === 'raise' ? m.raise : m.lower)(
                  s.axis.toUpperCase(),
                  f(s.reach),
                  f(s.travel),
                  s.setting,
                  unit,
                ),
              )
              .join(' '),
          )}
        >
          {t.label}
        </LabelInfo>
        <div className={styles['buttons']}>
          {suggestions.map((s) => (
            <Button
              key={s.setting}
              size="sm"
              variant="ghost"
              icon={<Icon name="copy" />}
              aria-label={m.copy(s.line)}
              data-suggestion={s.setting}
              onClick={() => copy(s.line)}
            >
              <span className={styles['mono']}>{s.line}</span>
            </Button>
          ))}
        </div>
        <div className={styles['buttons']}>
          <Button
            size="sm"
            icon={<Icon name="download" />}
            disabled={busy}
            onClick={() => {
              setToController(controllerWhy === undefined)
              setToLibrary(item !== undefined)
              setOpen(true)
            }}
          >
            {t.open}
          </Button>
        </div>
        {summary === undefined ? null : (
          <p role="status" className={styles['hint']} data-apply-summary="">
            {summary}
          </p>
        )}
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t.title}
        description={t.description}
        confirmLabel={t.confirm}
        confirmDisabled={!controller && !library}
        onConfirm={() => void apply()}
        extra={
          <div className={styles['settingsConfirm']} data-travel-confirm="">
            <ul className={styles['pendingList']}>
              {suggestions.map((s) => (
                <li key={s.setting} className={styles['mono']}>
                  {row(s)}
                </li>
              ))}
            </ul>
            <Checkbox
              label={t.toLibrary}
              checked={library}
              disabled={item === undefined}
              onCheckedChange={(v) => setToLibrary(v === true)}
            />
            <Checkbox
              label={
                controllerWhy === undefined
                  ? t.toController
                  : `${t.toController} (${controllerWhy})`
              }
              checked={controller}
              disabled={controllerWhy !== undefined}
              onCheckedChange={(v) => setToController(v === true)}
            />
            {controller ? (
              <p className={styles['hint']}>
                {/* the library machine gets the same travel here (DF1510) */}
                {w.warnings[library ? 'travelAsLibrary' : 'travel']}{' '}
                {real
                  ? w.confirmBackup(item?.kind === 'machine' ? item.name : '')
                  : w.confirmVirtual}
              </p>
            ) : null}
          </div>
        }
      />
    </div>
  )
}

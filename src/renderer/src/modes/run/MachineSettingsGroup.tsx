// Run's "Machine settings" (v0.5 RV2, Q218/Q219): the library machine's fields Run uses (the
// Library form, variant `run`), edited as a draft with Save / Revert (one `library.machine.update`;
// library edits are not undoable, Revert is the undo of an unsaved edit), and, while connected, the
// controller's `$$` read-only with names, units, the machine field each maps to and a `$n=value`
// line to copy where the machine differs. DFYOM never writes `$` settings.
// Hardening DF228 RL8: the dock's last tab (it was a collapsed group at the end of the Run
// inspector): the library machine, the draft's chip, Revert and Save in a bar that stays at the
// tab's top, then the sub-groups (probe, travel, homing, tool change, tool setter, feeds, spindle,
// the work area, repeatability and bed map summaries, the controller) flowing into columns of at
// least 20 rem in a wide pane (`.settingsColumns`, Run.module.css).
// Doc: docs/conventions/ui.md#run-settings-v05-rv2, docs/modes/run-layout.md#implementation-rl8
import { useEffect, useMemo, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { WORK_AREA_AXES } from '../../../../core/run/work-area'
import type { HomingCorner, MachineValuesDTO } from '../../../../core/library/machine.dto'
import { itemUnitSystem } from '../../../../core/library/values-input'
import {
  controllerSettingsTable,
  type ControllerSettingRow,
} from '../../../../core/run/grbl/settings-catalog'
import { hasBuildOption, type BuildInfo } from '../../../../core/run/grbl/status'
import { bedSpot } from '../../../../core/run/bed-measure'
import type { AppErrorData, Issue } from '../../../../shared/errors/app-error'
import { MachineFields, type CurrentPosition } from '../../library/MachineFields'
import type { RunStatus } from '../../../../core/run/service'
import { issueMessages } from '../../library/LibraryForm'
import { commandInput, draftIssues, itemValues, type MachineDraft } from '../../library/form'
import type { LibraryItemDTO } from '../../../../core/library/library-item'
import { libraryMessages } from '../../messages/library'
import { runMessages } from '../../messages/run'
import { useSettings, useShell } from '../../shell/ShellContext'
import { Button, ErrorMessage, Icon, Info, LabelInfo, StatusChip, type StatusTone } from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { useMachineJog } from './JogPad'
import { formatLength, isConnected } from './machine-state'
import { workAreaOfValues } from './plan-info'
import { NO_PLAN, useRun, useRunStore, useRunUnits } from './run-store'
import { surfaceRange } from './SurfaceHeatMap'
import { useBedMap } from './useBedMap'
import styles from './Run.module.css'

const m = runMessages.machineSettings
const corners = libraryMessages.machine.homingCorners

/** The dock's Machine settings tab (DF228 RL8; its body scrolls inside the dock pane). */
export function MachineSettingsTab({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const { bridge } = useShell()
  const key = useMachineJog(doc).key
  // read again after a save (the window's library broadcast may come later)
  const [saves, setSaves] = useState(0)
  const machines = useLibraryItems('machine', saves)
  const item = machines?.find((x) => x.id === key) as LibraryItemDTO | undefined
  const planId = useRun((s) => s.planId)
  const status = useRun((s) => s.status)
  const fallbackUnits = useRunUnits(doc)
  const [draft, setDraft] = useState<{ id: string; values: MachineDraft } | undefined>(undefined)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [conflict, setConflict] = useState(false)
  const [saving, setSaving] = useState(false)
  const read = useControllerRead()
  const settings = read?.settings

  const stored = useMemo(
    () => (item === undefined ? undefined : (itemValues(item) as MachineDraft)),
    [item],
  )
  // a draft belongs to its machine: another machine chosen drops it
  const values = draft !== undefined && draft.id === item?.id ? draft.values : stored
  const dirty = draft !== undefined && draft.id === item?.id
  const units = item === undefined ? fallbackUnits : itemUnitSystem(item, fallbackUnits)
  const live = useMemo<Issue[]>(() => (dirty && values ? draftIssues(values) : []), [dirty, values])
  const issues = error !== undefined && error.issues.length > 0 ? error.issues : live
  const rows = useMemo(
    () =>
      settings === undefined
        ? undefined
        : controllerSettingsTable(settings, stored as MachineValuesDTO | undefined),
    [settings, stored],
  )

  const save = async () => {
    if (item === undefined || values === undefined) return
    if (draftIssues(values).length > 0) return
    const input = commandInput(values, { units, base: item })
    setSaving(true)
    const r = await bridge.call('library.machine.update', {
      ...input,
      id: item.id,
      revision: item.revision,
    })
    setSaving(false)
    if (r.ok) {
      setSaves((n) => n + 1)
      setDraft(undefined)
      setError(undefined)
      setConflict(false)
    } else if (r.error.code === 'command.conflict') setConflict(true)
    else setError(r.error)
  }
  const revert = () => {
    setDraft(undefined)
    setError(undefined)
    setConflict(false)
  }

  return (
    <div className={styles['dockTab']} data-run-tab="machineSettings">
      {item === undefined || values === undefined ? (
        // DF228: labels on screen, the sentences behind the (i)
        <LabelInfo label={runMessages.about(m.noMachineShort)} info={m.noMachine}>
          {m.noMachineShort}
        </LabelInfo>
      ) : (
        <>
          {/* RL8: the machine and the draft's Save / Revert stay in view while the tab scrolls */}
          <div className={styles['settingsBar']} data-settings-bar="">
            <LabelInfo
              label={runMessages.about(m.libraryMachine)}
              info={
                planId !== undefined && planId !== NO_PLAN ? `${m.ofHint} ${m.planCopy}` : m.ofHint
              }
            >
              <span className={styles['settingName']}>{m.libraryMachine}</span> {item.name}
            </LabelInfo>
            <div className={styles['buttons']}>
              {dirty ? <StatusChip tone="warning">{m.unsaved}</StatusChip> : null}
              <Button size="sm" disabled={!dirty || saving} onClick={revert}>
                {m.revert}
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={<Icon name="save" />}
                disabled={!dirty || saving || live.length > 0}
                onClick={() => void save()}
              >
                {m.save}
              </Button>
            </div>
          </div>
          {conflict ? (
            <div className={styles['notice']} role="alert">
              <p className={styles['why']}>{m.conflict}</p>
              <Button size="sm" onClick={revert}>
                {m.reload}
              </Button>
            </div>
          ) : null}
          {error !== undefined && error.issues.length === 0 ? <ErrorMessage error={error} /> : null}
        </>
      )}
      <div className={styles['settingsColumns']} data-settings-columns="">
        {item === undefined || values === undefined ? null : (
          <>
            <MachineFields
              variant="run"
              currentPosition={currentPosition(status)}
              values={values}
              units={units}
              messages={(field) => issueMessages(issues, field)}
              onChange={(next) => {
                setDraft({ id: item.id, values: next })
                setError(undefined)
              }}
            />
            <div className={styles['settingsSummaries']}>
              <WorkAreaSummary values={item} units={fallbackUnits} />
              <RepeatabilitySummary machineId={item.id} units={fallbackUnits} />
              <BedMapSummary doc={doc} units={fallbackUnits} />
            </div>
          </>
        )}
        {isConnected(status) && read?.controller !== undefined ? (
          <ControllerInfo build={read.controller} />
        ) : null}
      </div>
      {/* the $$ table under the groups, its rows flowing into columns of their own */}
      {isConnected(status) && rows !== undefined ? <ControllerSettings rows={rows} /> : null}
    </div>
  )
}

/**
 * DF172 TS2: "Use current position" for the tool setter spot: the live machine X/Y while homed
 * and Idle (machine positions before homing count from power-up), else why not (the sentence for
 * the chip's (i), DF228; the chip from `navigator.reason`). DF198 BH7: the same for Bed holes ›
 * Measure, in the placement frame (`bedSpot`: MPos − travelMin).
 */
function currentPosition(status: RunStatus): CurrentPosition {
  const t = runMessages.toolSetter
  const r = runMessages.navigator.reason
  const g = m.bedGate
  const spot = bedSpot(status)
  const bed: CurrentPosition['bed'] =
    spot.at !== undefined
      ? { at: spot.at }
      : {
          notConnected: { reason: runMessages.why.notConnected, short: chip(r.notConnected) },
          notHomed: { reason: g.notHomed, short: chip(r.notHomed, 'warning') },
          notIdle: { reason: g.notIdle, short: chip(r.moving, 'busy') },
          noTravel: { reason: g.noTravel, short: chip(g.noTravelShort) },
        }[spot.refused]
  if (!isConnected(status))
    return { reason: runMessages.why.notConnected, short: chip(r.notConnected), bed }
  if (!status.homed || status.positionUnverified === true)
    return { reason: t.notHomed, short: chip(r.notHomed, 'warning'), bed }
  if (status.state !== 'Idle') return { reason: t.notIdle, short: chip(r.moving, 'busy'), bed }
  return { xy: [status.mpos[0], status.mpos[1]], bed }
}

const chip = (label: string, tone: StatusTone = 'neutral') => ({ label, tone })

/** What `run.settings.check {}` answers about the open connection. */
interface ControllerRead {
  readonly settings?: Readonly<Record<string, number>>
  /** DF174: `$I`'s version, user string and `[OPT:]`. */
  readonly controller?: BuildInfo
}

/** The open connection's `$$` and `$I` (`run.settings.check {}`), read once per connection. */
function useControllerRead(): ControllerRead | undefined {
  const { bridge } = useShell()
  const open = useRun((s) => s.status.connection.state === 'open')
  const [read, setRead] = useState<ControllerRead | undefined>(undefined)
  useEffect(() => {
    if (!open) return
    let live = true
    void bridge.call('run.settings.check', {}).then((r) => {
      if (live && r.ok) setRead(r.value as ControllerRead)
    })
    return () => {
      live = false
      setRead(undefined)
    }
  }, [bridge, open])
  return open ? read : undefined
}

/** The open connection's `$$` (`run.settings.check {}`), read once per connection. */
export function useControllerSettings(): Readonly<Record<string, number>> | undefined {
  return useControllerRead()?.settings
}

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

function ControllerSettings({ rows }: { rows: readonly ControllerSettingRow[] }) {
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
          {m.controllerHint}
        </Info>
      </p>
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

/**
 * v0.5 RV8: the machine's last homing repeatability test, read-only (run in the Homing
 * repeatability dialog, which this opens; docs/modes/run-machine.md#homing-repeatability-rv8).
 */
function RepeatabilitySummary({
  machineId,
  units,
}: {
  machineId: string
  units: UnitSystem
}): React.JSX.Element {
  const store = useRunStore()
  const r = useSettings((s) => s.settings.homingRepeatability[machineId])
  const t = runMessages.repeat
  const unit = runMessages.dro.units[units]
  const worst =
    r === undefined ? 0 : Math.max(0, ...Object.values(r.axes).map((x) => x?.spread ?? 0))
  const date = r === undefined ? '' : new Date(r.date).toLocaleDateString()
  return (
    <div className={styles['buttons']} data-repeatability-summary="">
      <p className={styles['hint']}>
        <span className={styles['settingName']}>{t.summary}</span>
        {r === undefined
          ? t.summaryNone
          : (r.pass ? t.summaryPass : t.summaryFail)(formatLength(worst, units), unit, date)}
      </p>
      <Button size="sm" onClick={() => store.getState().setRepeatOpen(true)}>
        {t.open}
      </Button>
    </div>
  )
}

/**
 * v0.5 RV11: the machine's bed map, read-only, with why it is stale or old and the stickout the
 * floor assumes; Map bed… opens the surface map dialog in bed mode, Clear removes it
 * (docs/modes/run-surface.md#the-bed-map-rv11).
 */
function BedMapSummary({
  doc,
  units,
}: {
  doc: ProjectDoc | undefined
  units: UnitSystem
}): React.JSX.Element {
  const store = useRunStore()
  const update = useSettings((s) => s.update)
  const bed = useBedMap(doc)
  const t = runMessages.surface.bed
  const unit = runMessages.dro.units[units]
  const r = bed.record
  const note =
    bed.state === undefined
      ? undefined
      : bed.state.unusable !== undefined
        ? t.unusable[bed.state.unusable]
        : bed.state.old
          ? t.old(bed.state.ageDays)
          : undefined
  const assumed = r?.stickout ?? bed.stickout
  return (
    <div className={styles['buttons']} data-bed-map-summary="">
      <p className={styles['hint']}>
        <span className={styles['settingName']}>{t.summary}</span>
        {r === undefined
          ? t.summaryNone
          : t.summaryMap(
              r.cols,
              r.rows,
              formatLength(surfaceRange(r.z), units),
              unit,
              new Date(r.date).toLocaleDateString(),
            ) + (assumed === undefined ? '' : t.floorStickout(formatLength(assumed, units), unit))}
      </p>
      {/* DF228: a chip, the sentence behind its (i) */}
      {note === undefined || bed.state === undefined ? null : (
        <p className={styles['labelInfo']} data-bed-map-note="">
          <StatusChip tone="warning">
            {bed.state.unusable !== undefined
              ? (t.unusableShort[bed.state.unusable] ?? t.staleShort)
              : t.oldShort(bed.state.ageDays)}
          </StatusChip>
          <Info label={runMessages.about(t.summary)} align="start">
            {note}
          </Info>
        </p>
      )}
      <Button size="sm" onClick={() => store.getState().setBedMapOpen(true)}>
        {t.open}
      </Button>
      {r === undefined || bed.key === undefined ? null : (
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="delete" />}
          onClick={() => update({ bedMaps: { [bed.key!]: null } })}
        >
          {t.clear}
        </Button>
      )}
    </div>
  )
}

/**
 * v0.5 RV7: the marked work area, read-only (marked in the Work area dialog, which this opens;
 * docs/modes/run.md#work-area-rv7). An unmarked side shows the travel's end as "—".
 */
function WorkAreaSummary({
  values,
  units,
}: {
  values: unknown
  units: UnitSystem
}): React.JSX.Element {
  const store = useRunStore()
  const { marks, margin } = workAreaOfValues(values)
  const unit = runMessages.dro.units[units]
  const f = (mm: number | undefined) => (mm === undefined ? '—' : formatLength(mm, units))
  const axes = WORK_AREA_AXES.filter((a) => marks[a] !== undefined)
  return (
    <div className={styles['buttons']} data-work-area-summary="">
      <p className={styles['hint']}>
        <span className={styles['settingName']}>{m.workArea}</span>
        {axes.length === 0
          ? m.workAreaNoneShort
          : `${axes
              .map((a) => m.workAreaAxis(a.toUpperCase(), f(marks[a]?.min), f(marks[a]?.max), unit))
              .join(' · ')}; ${m.workAreaMargin(f(margin), unit)}`}
        {axes.length === 0 ? (
          <Info label={runMessages.about(m.workArea)} align="start">
            {m.workAreaNoneHint}
          </Info>
        ) : null}
      </p>
      <Button size="sm" onClick={() => store.getState().setWorkAreaOpen(true)}>
        {m.workAreaEdit}
      </Button>
    </div>
  )
}

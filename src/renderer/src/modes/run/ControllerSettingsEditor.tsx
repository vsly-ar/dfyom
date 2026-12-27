// Hardening DF233: the controller settings table made editable (Run's Machine settings tab while
// connected): pending changes from typed values, a restored backup or an imported file; one
// "Write N settings" confirmation listing old → new and the warnings; `run.settings.write`; the
// rows' results; the prompt to update the library machine's mapped fields; Restore… and
// Import… / Export… of a settings file. Refusals are short chips with their sentence in the (i).
// Doc: docs/modes/run-grbl-settings.md#ui
import { useEffect, useMemo, useRef, useState } from 'react'
import type { LibraryItemDTO } from '../../../../core/library/library-item'
import type { ControllerSettingsBackupDTO } from '../../../../core/library/controller-settings'
import type { ControllerSettingRow } from '../../../../core/run/grbl/settings-catalog'
import { GRBL_SETTINGS } from '../../../../core/run/grbl/settings-catalog'
import {
  sameSettingValue,
  settingNumber,
  settingsFileChanges,
  settingsFileText,
  settingValueIssue,
  settingWarnings,
  type SettingChange,
  type SettingWarningKind,
  type SettingWriteResult,
} from '../../../../core/run/grbl/settings-write'
import type { RunStatus } from '../../../../core/run/service'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import {
  Button,
  ConfirmDialog,
  Dialog,
  ErrorMessage,
  Icon,
  IconButton,
  LabelInfo,
  StatusChip,
} from '../../ui'
import { ControllerSettingsTable } from './ControllerSettingsTable'
import {
  libraryDiffOf,
  LibraryDiffersNotice,
  type LibraryDiff,
  type PreviewChange,
} from './LibraryDiffers'
import { useRun, useRunStore, type SettingsProposal } from './run-store'
import styles from './Run.module.css'

const m = runMessages.machineSettings
const w = m.write

type Reason = 'edit' | 'restore' | 'file'

/** The short label for a typed text, or undefined when it is a value DFYOM writes. */
export function textIssue(n: number, text: string): string | undefined {
  const t = text.trim()
  const v = Number(t)
  if (t === '' || !Number.isFinite(v)) return w.issue.number
  const bad = settingValueIssue(n, v)
  if (bad === undefined) return undefined
  const info = GRBL_SETTINGS.get(n)
  switch (bad.rule) {
    case 'range':
      return w.issue.range(
        settingNumber(info?.min ?? 0),
        settingNumber(info?.max ?? 0),
        info === undefined || info.unit === 'mask' || info.unit === 'boolean' ? '' : info.unit,
      )
    case 'integer':
      return w.issue.integer
    case 'precision':
      return w.issue.precision
    case 'statusReport':
      return w.issue.statusReport
    default:
      return w.issue.number
  }
}

/** The pending changes (valid texts that differ from the controller) and the bad ones. */
export function pendingChanges(
  texts: Readonly<Record<number, string>>,
  settings: Readonly<Record<string, number>>,
): { changes: SettingChange[]; issues: Record<number, string> } {
  const changes: SettingChange[] = []
  const issues: Record<number, string> = {}
  for (const [k, text] of Object.entries(texts)) {
    const n = Number(k)
    const issue = textIssue(n, text)
    if (issue !== undefined) {
      issues[n] = issue
      continue
    }
    const value = Number(text.trim())
    const was = settings[String(n)]
    if (was === undefined || !sameSettingValue(was, value)) changes.push({ n, value })
  }
  return { changes: changes.sort((a, b) => a.n - b.n), issues }
}

interface WriteResult {
  readonly results: SettingWriteResult[]
  readonly settings?: Record<string, number>
  readonly stopped?: string
}

interface WarningLine {
  readonly kind: SettingWarningKind
  readonly settings: readonly string[]
  readonly text: string
}

/**
 * The confirmation's warnings: one line per kind, naming its settings. A travel that takes the
 * library machine's own values cannot leave the two different, so it does not say so (DF1510).
 */
function warningLines(
  changes: readonly SettingChange[],
  rows: ReadonlyMap<number, ControllerSettingRow>,
): WarningLine[] {
  const byKind = new Map<SettingWarningKind, number[]>()
  for (const { n, kind } of settingWarnings(changes))
    byKind.set(kind, [...(byKind.get(kind) ?? []), n])
  const asLibrary = (n: number) => {
    // `$130=800`, there while the controller has another value than the machine
    const copy = rows.get(n)?.copy
    const value = changes.find((c) => c.n === n)?.value
    return (
      copy !== undefined &&
      value !== undefined &&
      sameSettingValue(Number(copy.slice(copy.indexOf('=') + 1)), value)
    )
  }
  return [...byKind].map(([kind, ns]) => ({
    kind,
    settings: ns.map((n) => `$${n}`),
    text: w.warnings[kind === 'travel' && ns.every(asLibrary) ? 'travelAsLibrary' : kind] ?? '',
  }))
}

/** A file name part: letters, digits, dashes. */
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'machine'

export function ControllerSettingsEditor({
  rows,
  settings,
  item,
  status,
  onLibraryChanged,
}: {
  rows: readonly ControllerSettingRow[]
  /** The controller's `$$` of the open connection. */
  settings: Readonly<Record<string, number>>
  /** The library machine of the tab (the backups, the name, the mapped fields). */
  item: LibraryItemDTO | undefined
  status: RunStatus
  /** The library machine was written (read it again). */
  onLibraryChanged: () => void
}): React.JSX.Element {
  const { bridge } = useShell()
  const [texts, setTexts] = useState<Record<number, string>>({})
  const [reason, setReason] = useState<Reason>('edit')
  const [results, setResults] = useState<Record<number, SettingWriteResult> | undefined>()
  const [summary, setSummary] = useState<string | undefined>()
  const [confirm, setConfirm] = useState(false)
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [writing, setWriting] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>()
  const [note, setNote] = useState('')
  const [libraryDiff, setLibraryDiff] = useState<LibraryDiff | undefined>()
  const file = useRef<HTMLInputElement>(null)

  const { changes, issues } = useMemo(() => pendingChanges(texts, settings), [texts, settings])
  const real = status.connection.target === 'serial'
  const machineName = item?.kind === 'machine' ? item.name : undefined
  const backups: readonly ControllerSettingsBackupDTO[] =
    (item as { controllerSettingsBackups?: ControllerSettingsBackupDTO[] } | undefined)
      ?.controllerSettingsBackups ?? []
  const idle =
    status.job === undefined && (status.state === 'Idle' || status.state.startsWith('Alarm'))
  const refusal =
    Object.keys(issues).length > 0
      ? { label: w.invalid, info: w.invalidHint }
      : !idle
        ? { label: w.busy, info: w.busyHint }
        : real && item === undefined
          ? { label: w.noLibrary, info: w.noLibraryHint }
          : undefined
  const byN = new Map(rows.map((r) => [r.n, r]))

  const edit = (n: number, text: string) => {
    setResults(undefined)
    setSummary(undefined)
    setLibraryDiff(undefined)
    setError(undefined)
    setTexts((t) => {
      const next = { ...t }
      const was = settings[String(n)]
      const v = Number(text.trim())
      if (text.trim() !== '' && was !== undefined && Number.isFinite(v) && sameSettingValue(v, was))
        delete next[n]
      else next[n] = text
      return next
    })
  }
  const load = (loaded: readonly SettingChange[], why: Reason) => {
    setResults(undefined)
    setSummary(undefined)
    setLibraryDiff(undefined)
    setError(undefined)
    setReason(why)
    setTexts(Object.fromEntries(loaded.map((c) => [c.n, settingNumber(c.value)])))
  }
  // DF1481: the library machine's values from the connection's notice: pending changes as a file's
  // or a backup's, then the usual confirmation (never a write of its own)
  const store = useRunStore()
  const proposal = useRun((s) => s.settingsProposal)
  const itemId = item?.id
  const [seen, setSeen] = useState<SettingsProposal | undefined>()
  const arrived = proposal !== undefined && itemId !== undefined
  if (arrived && proposal !== seen) {
    setSeen(proposal)
    if (proposal.machineId === itemId && !writing) {
      load(proposal.changes, 'edit')
      const next = pendingChanges(
        Object.fromEntries(proposal.changes.map((c) => [c.n, settingNumber(c.value)])),
        settings,
      )
      const valid = next.changes.length > 0 && Object.keys(next.issues).length === 0
      if (valid && status.state === 'Idle' && status.job === undefined) setConfirm(true)
    }
  }
  useEffect(() => {
    if (arrived) store.getState().settingsProposalTaken()
  }, [arrived, store])
  const discard = () => {
    setTexts({})
    setReason('edit')
    setError(undefined)
  }

  const write = async () => {
    setWriting(true)
    const r = await bridge.call('run.settings.write', { changes, reason })
    setWriting(false)
    if (!r.ok) {
      setError(r.error)
      return
    }
    const out = r.value as WriteResult
    setResults(Object.fromEntries(out.results.map((x) => [x.n, x])))
    const written = out.results.filter((x) => x.status === 'written').length
    const failed = out.results.length - written
    setSummary(
      out.stopped === undefined
        ? w.summary(written, failed)
        : `${w.summary(written, failed)} · ${w.stopped(out.stopped)}`,
    )
    setTexts({})
    setReason('edit')
    if (real) onLibraryChanged()
    // the library machine's mapped fields of the written settings (a prompt, never automatic)
    if (item !== undefined && out.settings !== undefined) {
      const text = settingsFileText(out.settings, '')
      const sent = new Set(
        out.results
          .filter((x) => x.status !== 'notSent' && x.status !== 'error')
          .map((x) => `$${x.n}`),
      )
      const p = await bridge.call('library.machine.settings.preview', { id: item.id, text })
      if (p.ok)
        setLibraryDiff(libraryDiffOf((p.value as { changes: PreviewChange[] }).changes, text, sent))
    }
  }

  const updateLibrary = async () => {
    if (item === undefined || libraryDiff === undefined) return
    const r = await bridge.call('library.machine.settings.import', {
      id: item.id,
      revision: item.revision,
      text: libraryDiff.text,
      accept: libraryDiff.accept,
    })
    if (r.ok) {
      setLibraryDiff(undefined)
      setNote(w.libraryUpdated)
      onLibraryChanged()
    } else setError(r.error)
  }

  const exportFile = () => {
    const at = new Date().toISOString()
    const text = settingsFileText(settings, w.fileHeader(machineName ?? 'controller', at))
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${slug(machineName ?? 'controller')}-grbl-settings-${at.slice(0, 10)}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }
  const importFile = async (f: File) => {
    const read = settingsFileChanges(await f.text(), settings)
    if (read.isErr()) {
      setNote(w.fileNone)
      return
    }
    const r = read.unwrap()
    load(r.changes, 'file')
    setNote(w.fileRead(r.changes.length, r.unknown.length))
  }

  const row = (c: SettingChange) => {
    const r = byN.get(c.n)
    const unit = r?.unit === undefined || r.unit === 'mask' || r.unit === 'boolean' ? '' : r.unit
    return w.change(`$${c.n}`, r?.name ?? '', r?.controller ?? '—', settingNumber(c.value), unit)
  }
  const warnings = warningLines(changes, byN)

  const bar = (
    <div className={styles['settingsWrite']} data-settings-write="">
      <div className={styles['buttons']}>
        {changes.length > 0 ? (
          <StatusChip tone="warning">{w.pending(changes.length)}</StatusChip>
        ) : null}
        {refusal !== undefined && (changes.length > 0 || Object.keys(issues).length > 0) ? (
          <LabelInfo
            as="span"
            label={runMessages.about(refusal.label)}
            info={runTip('writeSettings', refusal.info)}
          >
            <span data-write-refusal="">{refusal.label}</span>
          </LabelInfo>
        ) : null}
        <Button
          size="sm"
          variant="primary"
          icon={<Icon name="machine" />}
          disabled={changes.length === 0 || refusal !== undefined || writing}
          onClick={() => setConfirm(true)}
        >
          {writing ? w.writing : w.write(changes.length)}
        </Button>
        <Button size="sm" disabled={Object.keys(texts).length === 0 || writing} onClick={discard}>
          {w.discard}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setRestoreOpen(true)}>
          {w.restore}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => file.current?.click()}>
          {w.import}
        </Button>
        <Button size="sm" variant="ghost" onClick={exportFile}>
          {w.export}
        </Button>
        <input
          ref={file}
          type="file"
          accept=".txt,.nc,text/plain"
          hidden
          aria-hidden="true"
          tabIndex={-1}
          data-settings-file=""
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f !== undefined) void importFile(f)
          }}
        />
      </div>
      {changes.length > 0 ? (
        <ul className={styles['pendingList']} aria-label={w.pendingList}>
          {changes.map((c) => (
            <li key={c.n}>
              <span className={styles['mono']}>{row(c)}</span>
              <IconButton
                size="md"
                label={w.remove(`$${c.n}`)}
                icon={<Icon name="close" />}
                onClick={() =>
                  setTexts((t) => {
                    const next = { ...t }
                    delete next[c.n]
                    return next
                  })
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
      {summary === undefined ? null : (
        <p role="status" className={styles['hint']} data-write-summary="">
          {summary}
        </p>
      )}
      {libraryDiff === undefined ? null : (
        <LibraryDiffersNotice diff={libraryDiff} onUpdate={() => void updateLibrary()} />
      )}
      {error === undefined ? null : <ErrorMessage error={error} />}
      <p role="status" className={styles['srOnly']}>
        {note}
      </p>
    </div>
  )

  return (
    <>
      <ControllerSettingsTable
        rows={rows}
        hint={w.hint}
        edit={{
          texts,
          onChange: edit,
          issues,
          results,
          disabled: writing,
          bar,
        }}
      />
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={w.confirmTitle(changes.length)}
        description={w.confirmBody}
        confirmLabel={w.write(changes.length)}
        onConfirm={() => void write()}
        extra={
          <div className={styles['settingsConfirm']} data-settings-confirm="">
            <ul className={styles['pendingList']}>
              {changes.map((c) => (
                <li key={c.n} className={styles['mono']}>
                  {row(c)}
                </li>
              ))}
            </ul>
            {warnings.length > 0 ? (
              <ul className={styles['settingsWarnings']}>
                {warnings.map((x) => (
                  <li key={x.kind}>
                    <span className={styles['mono']}>{x.settings.join(' ')}</span> {x.text}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className={styles['hint']}>
              {real ? w.confirmBackup(machineName ?? '') : w.confirmVirtual}
            </p>
          </div>
        }
      />
      <RestoreDialog
        open={restoreOpen}
        onOpenChange={setRestoreOpen}
        backups={backups}
        settings={settings}
        onUse={(b) => {
          const read = settingsFileChanges(settingsFileText(b.settings, ''), settings)
          load(read.isOk() ? read.unwrap().changes : [], 'restore')
          setRestoreOpen(false)
        }}
      />
    </>
  )
}

/** Restore…: the library machine's backups, newest first; one chosen becomes pending changes. */
function RestoreDialog({
  open,
  onOpenChange,
  backups,
  settings,
  onUse,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  backups: readonly ControllerSettingsBackupDTO[]
  settings: Readonly<Record<string, number>>
  onUse: (b: ControllerSettingsBackupDTO) => void
}): React.JSX.Element {
  const [chosen, setChosen] = useState(0)
  const differ = (b: ControllerSettingsBackupDTO) =>
    Object.entries(b.settings).filter(
      ([k, v]) =>
        GRBL_SETTINGS.has(Number(k)) &&
        (settings[k] === undefined || !sameSettingValue(settings[k], v)),
    ).length
  const picked = backups[chosen]
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={w.restoreTitle}
      description={w.restoreDescription}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            icon={<Icon name="undo" />}
            disabled={picked === undefined || differ(picked) === 0}
            onClick={() => picked !== undefined && onUse(picked)}
          >
            {w.restoreUse}
          </Button>
        </>
      }
    >
      {backups.length === 0 ? (
        <LabelInfo
          label={runMessages.about(w.restoreNone)}
          info={runTip('writeSettings', w.restoreNoneHint)}
        >
          {w.restoreNone}
        </LabelInfo>
      ) : (
        <div role="radiogroup" aria-label={w.restoreTitle} className={styles['backupList']}>
          {backups.map((b, i) => (
            <label key={`${b.savedAt}-${i}`} className={styles['backupItem']}>
              <input
                type="radio"
                name="settings-backup"
                checked={chosen === i}
                onChange={() => setChosen(i)}
              />
              {w.backupLabel(
                new Date(b.savedAt).toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }),
                w.reasons[b.reason] ?? b.reason,
                differ(b),
              )}
            </label>
          ))}
        </div>
      )}
    </Dialog>
  )
}

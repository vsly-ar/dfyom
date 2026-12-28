// The navigator without a project (Design, Plan): New project, Open project, Import model… (UX
// audit 3 H1: the reference-first start, a project from an STL or STEP), the recent projects
// (DF114: click opens, a file that is gone is greyed with "Remove from list"), the projects with
// unsaved changes from an earlier session (restore or discard, persistence.md#crash-recovery; asked
// again while the panel is open, QL1), and
// "Go to Run": the machine needs no project (DF80, docs/modes/run.md#run-without-a-project-df80);
// below it the Library window's Machines and Tools, which a new user fills first (DF1596).
// DF229 HL7: the explanations are help tips behind (i)s with More ›; names and paths that do not
// fit reveal themselves in the shared Tooltip (TruncatedText), never a native title.
// Doc: docs/conventions/ui.md#project-files
import { useEffect, useState, type KeyboardEvent } from 'react'
import type { RecentProjectView } from '../../../../shared/preload-api'
import { useStore } from 'zustand'
import { projectMessages as m } from '../../messages/project'
import { infoMessages } from '../../messages/info'
import {
  Button,
  ConfirmDialog,
  Icon,
  Info,
  tipArticle,
  Tooltip,
  TruncatedText,
  type HelpTip,
} from '../../ui'
import type { RecoverableView } from './files'
import { useShell, useUi } from '../ShellContext'
import styles from './Project.module.css'
import { startFromFile } from './start-from-file'

/** The unsaved projects are listed again this often while the panel is open (QL1). */
export const RECOVER_REFRESH_MS = 30_000

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path

export function StartPanel(): React.JSX.Element {
  const shell = useShell()
  const { files, bridge } = shell
  const recoverable = useStore(files, (s) => s.recoverable)
  const recent = useStore(files, (s) => s.recent)
  const recentAt = useStore(files, (s) => s.recentAt)
  const busy = useStore(files, (s) => s.busy)
  const setMode = useUi((s) => s.setMode)
  const recoverableAt = useStore(files, (s) => s.recoverableAt)
  const [discard, setDiscard] = useState<RecoverableView | undefined>(undefined)
  useEffect(() => {
    void files.getState().refreshRecent()
    // QL1: another instance may close or crash while this panel is open, and the lock of one that
    // crashed holds for a while: ask again, at the latest when the first such lock lets go
    let timer: ReturnType<typeof setTimeout> | undefined
    let shown = true
    const refresh = async () => {
      clearTimeout(timer)
      await files.getState().refreshRecoverable()
      if (!shown) return
      const free = files.getState().recoverable.flatMap((p) => p.freeAt ?? [])
      const wait = Math.min(RECOVER_REFRESH_MS, ...free.map((at) => at - Date.now()))
      clearTimeout(timer)
      timer = setTimeout(() => void refresh(), Math.max(500, wait))
    }
    const onFocus = () => void refresh()
    void refresh()
    window.addEventListener('focus', onFocus)
    return () => {
      shown = false
      clearTimeout(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [files])

  return (
    <div className={styles['start']}>
      <h2 className={styles['title']}>
        {m.start.title}
        <HeadingInfo label={m.start.title} tip={m.start.tips.start} />
      </h2>
      <div className={styles['actions']}>
        <Button
          variant="primary"
          icon={<Icon name="file-new" />}
          onClick={() => files.getState().newProject()}
        >
          {m.start.new}
        </Button>
        <Button icon={<Icon name="open" />} onClick={() => void files.getState().open()}>
          {m.start.open}
        </Button>
        <Button
          icon={<Icon name="import" />}
          disabled={busy}
          onClick={() => void startFromFile(shell)}
        >
          {m.start.importModel}
        </Button>
      </div>
      {recent.length > 0 ? (
        <section className={styles['recent']} aria-labelledby="start-recent">
          <h3 id="start-recent" className={styles['subtitle']}>
            {m.start.recentTitle}
            <HeadingInfo label={m.start.recentTitle} tip={m.start.tips.recent} />
          </h3>
          <ul className={styles['recentList']} onKeyDown={moveFocus}>
            {recent.map((p) => (
              <RecentRow
                key={p.path}
                project={p}
                busy={busy}
                now={recentAt}
                onOpen={() => void files.getState().openFile(p.path)}
                onRemove={() => void files.getState().forgetRecent(p.path)}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {recoverable.length > 0 ? (
        <section className={styles['recover']} aria-labelledby="start-recover">
          <h3 id="start-recover" className={styles['subtitle']}>
            {m.start.recoverTitle}
            <HeadingInfo label={m.start.recoverTitle} tip={m.start.tips.recover} />
          </h3>
          <ul className={styles['recoverList']}>
            {recoverable.map((p) => (
              <RecoverRow
                key={p.key}
                project={p}
                busy={busy}
                now={recoverableAt}
                onRestore={() => void files.getState().recover(p.key, 'restore')}
                onDiscard={() => setDiscard(p)}
              />
            ))}
          </ul>
        </section>
      ) : null}
      <section className={styles['machine']} aria-labelledby="start-machine">
        <h3 id="start-machine" className={styles['subtitle']}>
          {m.start.machineTitle}
          <HeadingInfo label={m.start.machineTitle} tip={m.start.tips.machine} />
        </h3>
        <Button size="sm" icon={<Icon name="arrow-right" />} onClick={() => setMode('run')}>
          {m.start.machineAction}
        </Button>
      </section>
      <section className={styles['machine']} aria-labelledby="start-library">
        <h3 id="start-library" className={styles['subtitle']}>
          {m.start.libraryTitle}
          <HeadingInfo label={m.start.libraryTitle} tip={m.start.tips.library} />
        </h3>
        <div className={styles['libraryActions']}>
          <Button
            size="sm"
            icon={<Icon name="machine" />}
            onClick={() => void bridge.library.open({ kind: 'machine' })}
          >
            {m.start.machines}
          </Button>
          <Button
            size="sm"
            icon={<Icon name="flat-end-mill" />}
            onClick={() => void bridge.library.open({ kind: 'tool' })}
          >
            {m.start.tools}
          </Button>
        </div>
      </section>
      {discard !== undefined ? (
        <ConfirmDialog
          // DF674: it loses work: Cancel is focused first, no key confirms
          enterKey={false}
          open
          onOpenChange={(o) => {
            if (!o) setDiscard(undefined)
          }}
          title={m.recovery.discardTitle(recoverName(discard))}
          description={m.recovery.discardDescription(discard.filePath !== null)}
          confirmLabel={m.recovery.discard}
          destructive
          onConfirm={() => {
            const { key } = discard
            setDiscard(undefined)
            void files
              .getState()
              .recover(key, 'discard', { open: false })
              .then(() => files.getState().refreshRecoverable())
          }}
        />
      ) : null}
    </div>
  )
}

/** A heading's (i): its help tip, with the article for F1 on the (i). */
function HeadingInfo({ label, tip }: { label: string; tip: HelpTip }): React.JSX.Element {
  return (
    <span className={styles['headingInfo']} data-help-article={tipArticle(tip)}>
      <Info label={infoMessages.about(label)} align="start">
        {tip}
      </Info>
    </span>
  )
}

/** ↑ / ↓ move between the recent projects' controls (Tab still walks them in order). */
function moveFocus(e: KeyboardEvent<HTMLUListElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const controls = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
  const at = controls.indexOf(document.activeElement as HTMLButtonElement)
  if (at < 0) return
  const next = controls[at + (e.key === 'ArrowDown' ? 1 : -1)]
  if (next === undefined) return
  e.preventDefault()
  next.focus()
}

const recoverName = (p: RecoverableView): string =>
  p.name ?? (p.filePath === null ? m.start.untitled : baseName(p.filePath))

/** An unsaved project (QL9): name and last change, below them its parts and file. */
function RecoverRow({
  project: p,
  busy,
  now,
  onRestore,
  onDiscard,
}: {
  project: RecoverableView
  busy: boolean
  now: number
  onRestore: () => void
  onDiscard: () => void
}): React.JSX.Element {
  const name = recoverName(p)
  const wait = useSecondsUntil(p.freeAt, now)
  const file = p.filePath === null ? m.start.neverSaved : baseName(p.filePath)
  const facts = [...(p.parts === null ? [] : [m.start.recoverParts(p.parts)]), file].join(' · ')
  return (
    <li className={styles['recoverItem']}>
      <TruncatedText className={styles['recentName']}>{name}</TruncatedText>
      {p.changedAt === null ? (
        <span />
      ) : (
        <Tooltip content={m.start.recoverWhenTitle(p.changedAt)}>
          <span className={styles['recentWhen']}>{m.start.recentWhen(p.changedAt, now)}</span>
        </Tooltip>
      )}
      <TruncatedText className={styles['recoverFacts']} full={p.filePath ?? undefined}>
        {facts}
      </TruncatedText>
      <div className={styles['recoverActions']}>
        <Button
          size="sm"
          disabled={busy || wait > 0}
          aria-label={`${m.start.restore} ${name}`}
          onClick={onRestore}
        >
          {m.start.restore}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || wait > 0}
          aria-label={`${m.start.discard} ${name}`}
          onClick={onDiscard}
        >
          {m.start.discard}
        </Button>
        {wait > 0 ? (
          <span className={styles['recentWhen']}>{m.start.recoverReadyIn(wait)}</span>
        ) : null}
      </div>
    </li>
  )
}

/** Whole seconds until `at` (clock ms), counting down from `from`; 0 without one. */
function useSecondsUntil(at: number | null, from: number): number {
  const [now, setNow] = useState(from)
  useEffect(() => {
    if (at === null) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [at])
  return at === null ? 0 : Math.max(1, Math.ceil((at - Math.max(now, from)) / 1000))
}

function RecentRow({
  project: p,
  busy,
  now,
  onOpen,
  onRemove,
}: {
  project: RecentProjectView
  busy: boolean
  now: number
  onOpen: () => void
  onRemove: () => void
}): React.JSX.Element {
  const when = <span className={styles['recentWhen']}>{m.start.recentWhen(p.openedAt, now)}</span>
  if (p.missing)
    return (
      <li className={styles['recentItem']} data-missing="">
        <div className={styles['recentMissing']}>
          <TruncatedText className={styles['recentName']} full={p.path}>
            {p.name}
          </TruncatedText>
          <Button
            size="sm"
            variant="ghost"
            aria-label={m.start.recentRemoveLabel(p.name)}
            onClick={onRemove}
          >
            {m.start.recentRemove}
          </Button>
          <span className={styles['recentMissingLine']}>
            <span className={styles['recentNote']}>{m.start.recentMissing} ·</span>
            <span className={styles['recentFolder']}>
              <span dir="ltr">{p.folder}</span>
            </span>
          </span>
        </div>
      </li>
    )
  return (
    <li className={styles['recentItem']}>
      {/* the full path and the exact time in the shared Tooltip (DF229 HLQ8), not a native title */}
      <Tooltip
        content={<span dir="ltr">{p.path}</span>}
        line={m.start.recentWhenTitle(p.openedAt)}
        side="right"
        align="start"
      >
        <button
          type="button"
          className={styles['recentRow']}
          aria-label={m.start.recentOpen(p.name, p.folder)}
          disabled={busy}
          onClick={onOpen}
        >
          <span className={styles['recentName']}>{p.name}</span>
          {when}
          <span className={styles['recentFolder']}>
            <span dir="ltr">{p.folder}</span>
          </span>
        </button>
      </Tooltip>
    </li>
  )
}

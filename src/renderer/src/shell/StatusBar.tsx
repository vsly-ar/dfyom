// Status bar: save state, the mode's status (design: evaluation status and warning count, 3.6),
// jobs, unit system, agent connection. Doc: docs/conventions/ui.md#app-shell
import { shellMessages } from '../messages/shell'
import { ModeStatus } from '../modes/ModePanels'
import { LaserBadge } from '../modes/run/LaserHead'
import { isDirty } from '../state/replica'
import { Info, JobIndicator, tipArticle } from '../ui'
import { AgentIndicator } from './AgentIndicator'
import styles from './AppShell.module.css'
import { useAgentSessions, useJobs } from './hooks'
import { useReplica, useShell, useUi } from './ShellContext'

const m = shellMessages.status

export function StatusBar(): React.JSX.Element {
  const replica = useReplica()
  const jobs = useJobs()
  const sessions = useAgentSessions()
  const { bridge } = useShell()
  const openSettings = useUi((s) => s.setSettingsOpen)
  const mode = useUi((s) => s.mode)
  const open = replica.status === 'open' ? replica : undefined
  const save =
    open === undefined
      ? m.noProject
      : open.file === null
        ? m.untitled
        : isDirty(open)
          ? m.unsaved
          : m.saved
  return (
    <>
      <span
        className={styles['statusItem']}
        data-tone={open && isDirty(open) ? 'dirty' : 'clean'}
        data-help-article={tipArticle(m.saveTip)}
      >
        <span>{save}</span>
        {open ? (
          <Info label={m.saveAbout} side="top" align="start" testId="status-save-info">
            {m.saveTip}
          </Info>
        ) : null}
      </span>
      <ModeStatus mode={mode} doc={open?.doc} />
      <JobIndicator
        jobs={jobs.jobs}
        onPause={jobs.pause}
        onResume={jobs.resume}
        onCancel={jobs.cancel}
      />
      <span className={styles['statusSpacer']} />
      <LaserBadge />
      {open ? (
        <span className={styles['statusItem']} data-help-article={tipArticle(m.unitsTip)}>
          <span className={styles['srOnly']}>{m.unitsLabel(open.doc.unitSystem)}</span>
          <span aria-hidden="true">{m.units[open.doc.unitSystem]}</span>
          <Info label={m.unitsAbout} side="top" align="end" testId="status-units-info">
            {m.unitsTip}
          </Info>
        </span>
      ) : null}
      <span aria-live="polite" className={styles['statusLive']}>
        <AgentIndicator
          sessions={sessions}
          onOpenSettings={() => openSettings(true)}
          onStopScript={(source) => void bridge.agents.stopScript(source)}
        />
      </span>
    </>
  )
}

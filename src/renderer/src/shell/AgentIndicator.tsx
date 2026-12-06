// "Agent connected" indicator in the status bar: visible while at least one agent session is
// attached, naming the sessions (client name and source id, bound project, a running script with
// Stop) and linking to the "Allow local agents to connect" setting; how agents act is the (i)
// beside it (hardening DF228 RL10, labels not sentences).
// Doc: docs/architecture/llm-api.md#local-http, #progress-cancellation-the-gui
import type { AgentSessionInfo } from '../../../shared/preload-api'
import { shellMessages } from '../messages/shell'
import { Icon, Button, Info, Popover } from '../ui'
import styles from './AppShell.module.css'

const m = shellMessages.agents

export interface AgentIndicatorProps {
  sessions: readonly AgentSessionInfo[]
  onOpenSettings: () => void
  /** Stops a session's running script (code mode). */
  onStopScript: (source: string) => void
}

export function AgentIndicator({
  sessions,
  onOpenSettings,
  onStopScript,
}: AgentIndicatorProps): React.JSX.Element | null {
  if (sessions.length === 0) return null
  return (
    <Popover
      label={m.popoverTitle}
      title={m.popoverTitle}
      side="top"
      content={
        <div className={styles['agents']}>
          <ul className={styles['agentList']}>
            {sessions.map((s) => (
              <li key={s.source} className={styles['agent']}>
                <span>{s.client ?? m.unknownClient}</span>
                <code className={styles['mono']}>{s.source}</code>
                <span className={styles['muted']}>
                  {s.key === undefined ? m.noProject : m.boundTo(s.key)}
                </span>
                {s.script === undefined ? null : (
                  <span className={styles['agentScript']}>
                    <span>{m.script(s.script.calls)}</span>
                    <Button
                      size="sm"
                      aria-label={m.stopScriptLabel(s.client ?? m.unknownClient)}
                      onClick={() => onStopScript(s.source)}
                    >
                      {m.stopScript}
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <div className={styles['agentActions']}>
            <Button size="sm" icon={<Icon name="settings" />} onClick={onOpenSettings}>
              {m.openSettings}
            </Button>
            <Info label={m.explainAbout} align="start">
              {m.explainHint}
            </Info>
          </div>
        </div>
      }
    >
      <button type="button" className={styles['statusButton']} data-tone="info">
        <Icon name="agent" className={styles['statusIcon']} />
        {m.connected(sessions.length)}
      </button>
    </Popover>
  )
}

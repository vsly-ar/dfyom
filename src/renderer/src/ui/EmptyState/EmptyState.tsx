// EmptyState: a mode or panel without its input names the next step in its title and offers one
// primary action ("Design a part first" → "Go to Design"). Hardening DF228 RL10: the one-sentence
// explanation is the title's (i), not text on screen (ui.md#labels-not-sentences-df228).
// Doc: docs/conventions/ui.md#mode-switching, #copy-and-terminology
import type { ReactNode } from 'react'
import { Button } from '../Button/Button'
import { Info } from '../info/Info'
import { infoMessages } from '../../messages/info'
import styles from './EmptyState.module.css'

export interface EmptyStateProps {
  /** An own 16-grid icon (ui/icons); its `data-accent` part is amber. */
  icon?: ReactNode
  title: string
  /** One sentence: the title's (i) ("About Design a part first"), hidden text. */
  description: ReactNode
  action?: { label: string; icon: ReactNode; onClick: () => void }
  /** Another way in, under the primary one. */
  other?: { label: string; icon: ReactNode; onClick: () => void }
  /** Heading level of the title within the page outline. */
  headingLevel?: 2 | 3 | 4
  /** Layout only; appended to the wrapper's class. */
  className?: string | undefined
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  other,
  headingLevel = 3,
  className,
}: EmptyStateProps): React.JSX.Element {
  const Heading = `h${headingLevel}` as const
  return (
    <div className={[styles['root'], className].filter(Boolean).join(' ')}>
      {icon ? <span className={styles['icon']}>{icon}</span> : null}
      <div className={styles['heading']}>
        <Heading className={styles['title']}>{title}</Heading>
        <Info label={infoMessages.about(title)} testId="empty-info">
          {description}
        </Info>
      </div>
      {action ? (
        <Button variant="primary" icon={action.icon} onClick={action.onClick}>
          {action.label}
        </Button>
      ) : null}
      {other ? (
        <Button icon={other.icon} onClick={other.onClick}>
          {other.label}
        </Button>
      ) : null}
    </div>
  )
}

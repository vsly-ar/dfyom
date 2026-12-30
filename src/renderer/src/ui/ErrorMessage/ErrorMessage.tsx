// ErrorMessage: an AppError shown inline in the panel that started the action. Hardening DF228
// RL10 (labels, not sentences): a short title (the call site's, else the code's `title`) with the
// friendly sentence (the catalogue's message, else `errorSentence`) behind the title's (i)
// and, for screen readers, as visually hidden text in the alert; inside a dialog (or with
// `sentence="visible"`) the sentence shows in full, dialogs keep sentences. Code, developer
// message, issues and frames only in a "Details" expander with "Copy details" (for bug reports).
// Info-level errors (incl. `op.aborted`) render neutral.
// Doc: docs/conventions/ui.md#errors, docs/conventions/ui.md#labels-not-sentences-df228
import { Icon, type IconName } from '../icons/Icon'
import { Collapsible } from 'radix-ui'
import { useState } from 'react'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { ERROR_CODES } from '../../../../shared/errors/codes'
import { infoMessages } from '../../messages/info'
import { errorSentence } from '../../messages/refusal'
import { Button } from '../Button/Button'
import { useInDialog } from '../Dialog/in-dialog'
import { Info } from '../info/Info'
import styles from './ErrorMessage.module.css'

export interface ErrorMessageProps {
  error: AppErrorData
  /**
   * The short title on screen (a label, no full stop: "Compare failed"); default: the code's
   * `title`. Inside a dialog it leads the sentence when given.
   */
  title?: string | undefined
  /** Catalogue sentence for this error (messages/); default: `errorSentence`. */
  message?: string | undefined
  /**
   * `visible`: the sentence in full under the title (a dialog's error); `info`: behind the
   * title's (i). Default: `visible` inside a dialog, else `info`.
   */
  sentence?: 'visible' | 'info'
  /** Shown as "Try again" when the error is retryable. */
  onRetry?: () => void
  /** Overrides the code's `retryable` (e.g. a reply's own flag). */
  retryable?: boolean
  /** Layout only; appended to the wrapper's class. */
  className?: string | undefined
}

type Tone = 'neutral' | 'warning' | 'danger'

function toneOf(error: AppErrorData): Tone {
  const severity = ERROR_CODES[error.code]?.severity ?? 'error'
  if (severity === 'info') return 'neutral'
  return severity === 'warn' ? 'warning' : 'danger'
}

const ICONS = { neutral: 'info', warning: 'warning', danger: 'error' } as const satisfies Record<
  Tone,
  IconName
>

/** Developer-facing text of the error, as copied for bug reports. */
export function errorDetails(error: AppErrorData): string {
  return JSON.stringify(error, null, 2)
}

/** The error's short title: the code's (`title` in the registry), else a word for its tone. */
export function errorTitle(error: AppErrorData): string {
  const known = ERROR_CODES[error.code]?.title
  if (known !== undefined) return known
  const tone = toneOf(error)
  return tone === 'danger' ? 'Error' : tone === 'warning' ? 'Not done' : 'Note'
}

export function ErrorMessage({
  error,
  title,
  message,
  sentence,
  onRetry,
  retryable,
  className,
}: ErrorMessageProps): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const inDialog = useInDialog()
  const tone = toneOf(error)
  const icon = ICONS[tone]
  const text = message ?? errorSentence(error)
  const visible = (sentence ?? (inDialog ? 'visible' : 'info')) === 'visible'
  const head = title ?? errorTitle(error)
  const canRetry = (retryable ?? ERROR_CODES[error.code]?.retryable ?? false) && onRetry
  return (
    <div
      role={tone === 'neutral' ? 'status' : 'alert'}
      data-tone={tone}
      className={[styles['root'], className].filter(Boolean).join(' ')}
    >
      <Icon name={icon} className={styles['icon']} />
      <div className={styles['body']}>
        {visible ? (
          <>
            {title !== undefined ? <p className={styles['title']}>{title}</p> : null}
            <p className={styles['text']}>{text}</p>
          </>
        ) : (
          <p className={styles['head']}>
            <span className={styles['title']}>{head}</span>
            <Info label={infoMessages.about(head)} align="start" testId="error-info">
              {text}
            </Info>
            {/* the alert's announcement: the whole sentence (ui.md alert pattern) */}
            <span className={styles['srOnly']}>{text}</span>
          </p>
        )}
        <Collapsible.Root className={styles['details']}>
          <div className={styles['actions']}>
            {canRetry ? (
              <Button size="sm" onClick={onRetry}>
                Try again
              </Button>
            ) : null}
            <Collapsible.Trigger asChild>
              <Button size="sm" variant="ghost">
                Details
              </Button>
            </Collapsible.Trigger>
          </div>
          <Collapsible.Content className={styles['content']}>
            <dl className={styles['facts']}>
              <dt>Code</dt>
              <dd>
                <code>{error.code}</code>
              </dd>
              <dt>Message</dt>
              <dd>{error.message}</dd>
              {error.issues.length > 0 ? (
                <>
                  <dt>Issues</dt>
                  <dd>
                    <ul className={styles['list']}>
                      {error.issues.map((i, n) => (
                        <li key={n}>
                          <code>{i.path.join('.') || '(root)'}</code> {i.rule}: {i.message}
                        </li>
                      ))}
                    </ul>
                  </dd>
                </>
              ) : null}
              {error.frames.length > 0 ? (
                <>
                  <dt>Where</dt>
                  <dd>
                    <code>{error.frames.map((f) => f.where).join(' ← ')}</code>
                  </dd>
                </>
              ) : null}
            </dl>
            <Button
              size="sm"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(errorDetails(error))
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false))
              }}
            >
              {copied ? 'Copied' : 'Copy details'}
            </Button>
          </Collapsible.Content>
        </Collapsible.Root>
      </div>
    </div>
  )
}

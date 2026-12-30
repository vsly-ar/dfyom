// The one status beside Start in "Start run?", the setup change and the tool change (DF1665), the
// hook that keeps a short check from flickering, and what the windows need around it.
// Doc: docs/modes/run.md#the-status-beside-start-df1665
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { runMessages } from '../../messages/run'
import { StatusChip } from '../../ui'
import type { StartAsk, StartStatus } from './start-status'
import styles from './Run.module.css'

const m = runMessages.preflight

/** A check that takes no longer shows nothing. */
export const BUSY_AFTER_MS = 150
/** Once shown it stays this long before Ready; a refusal and a question never wait. */
export const BUSY_AT_LEAST_MS = 400

export interface ShownStart {
  readonly status: StartStatus
  /** The spinner is up: the check runs for longer than a moment. */
  readonly busyShown: boolean
}

/**
 * `now`, with the delays of the busy state. While it is held Start is off, as the status says.
 * `open`: a closed window checks nothing, so it opens without a spinner.
 */
export function useStartStatus(now: StartStatus, open: boolean): ShownStart {
  const [shownSince, setShownSince] = useState<number | undefined>(undefined)
  const busy = open && now.kind === 'busy'
  const last = useRef('')
  useEffect(() => {
    if (now.kind === 'busy') last.current = now.what
  })
  const [what, setWhat] = useState('')
  useEffect(() => {
    if (busy && shownSince === undefined) {
      const t = setTimeout(() => {
        setWhat(last.current)
        setShownSince(performance.now())
      }, BUSY_AFTER_MS)
      return () => clearTimeout(t)
    }
    if (busy || shownSince === undefined) return
    const rest =
      open && now.kind === 'ready' ? shownSince + BUSY_AT_LEAST_MS - performance.now() : 0
    const t = setTimeout(() => setShownSince(undefined), Math.max(0, rest))
    return () => clearTimeout(t)
  }, [busy, open, now.kind, shownSince])
  if (shownSince !== undefined && now.kind === 'ready')
    return { status: { kind: 'busy', what }, busyShown: true }
  return { status: now, busyShown: busy && shownSince !== undefined }
}

/** Asked in another one's section. */
const SECTION: Partial<Record<StartAsk, StartAsk>> = { uncut: 'piece', changed: 'line' }
const askedId = (id: string, ask: StartAsk): string => `${id}-${SECTION[ask] ?? ask}`

/** A section that asks something: the question beside Start leads to it. */
export function Asked({
  id,
  ask,
  children,
}: {
  /** The window's `StartStatusLine` id. */
  id: string
  ask: StartAsk
  children: ReactNode
}): React.JSX.Element {
  return (
    <div id={askedId(id, ask)} tabIndex={-1} className={styles['asked']} data-asked={ask}>
      {children}
    </div>
  )
}

/** To what the status is about: in view, with the focus. */
function goTo(id: string): void {
  const section = document.getElementById(id)
  if (section === null) return
  // a part that takes the focus itself (the alignment)
  const el = section.querySelector<HTMLElement>(':scope > [tabindex="-1"]') ?? section
  if (!el.hasAttribute('tabindex')) el.tabIndex = -1
  el.scrollIntoView?.({ block: 'nearest' })
  el.focus({ preventScroll: true })
}

export function StartStatusLine({
  id,
  shown: { status, busyShown },
  refusalId,
  questionId,
}: {
  /** Start's description; in a refusal that is `refusalId`, the reason in the window. */
  id: string
  shown: ShownStart
  refusalId: string
  /** Where the question is asked, when not in an `Asked` section. */
  questionId?: string
}): React.JSX.Element {
  const reason = status.kind === 'refusal' || status.kind === 'question'
  return (
    <span
      className={styles['startStatus']}
      data-start-status={status.kind}
      aria-live="polite"
      {...(reason ? { 'data-preflight-reason': '' } : {})}
    >
      {status.kind === 'refusal' ? (
        <button type="button" className={styles['startGo']} onClick={() => goTo(refusalId)}>
          <StatusChip tone={status.refusal.tone}>{status.refusal.label}</StatusChip>
        </button>
      ) : status.kind === 'question' ? (
        <>
          <button
            type="button"
            className={styles['startGo']}
            onClick={() => goTo(questionId ?? askedId(id, status.question.ask))}
          >
            <StatusChip tone="warning">{m.asks[status.question.ask]}</StatusChip>
          </button>
          <span id={id} hidden>
            {status.question.text}
          </span>
        </>
      ) : status.kind === 'busy' ? (
        <span id={id} data-waiting={busyShown ? undefined : ''}>
          <StatusChip tone="busy">{status.what}</StatusChip>
        </span>
      ) : status.kind === 'starting' ? (
        <span id={id}>
          <StatusChip tone="busy">{m.starting}</StatusChip>
        </span>
      ) : (
        <StatusChip tone="success">{m.ready}</StatusChip>
      )}
    </span>
  )
}

/**
 * Start's own words, or "Checking…" over them: the button keeps its width, and its name for a screen
 * reader, which hears the state in the description.
 */
export function StartLabel({
  busy,
  children,
}: {
  busy: boolean
  children: string
}): React.JSX.Element {
  return (
    <span className={styles['startLabel']}>
      <span data-behind={busy ? '' : undefined}>{children}</span>
      {busy ? <span aria-hidden="true">{m.checking}</span> : null}
    </span>
  )
}

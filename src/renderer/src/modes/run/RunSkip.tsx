// Hardening DF226 RO4: "Stop and start next". The button under the current-operation card (with a
// reserved reason line: disabled at the last operation, while the run waits for the operator,
// between operations; DF34) and its one confirmation (OQ4): what happens in order (the operation
// marked stopped or completed (stopped) by the 90 % rule with its line, the tool rising out of the
// cut, the tool change or, with the same tool, "Wait at the tool first" (OQ2), the start), the
// next operation's `run.job.check` (a finding or a failed check disables the primary), and the
// sequence's progress and failure. Stop stays in the footer and cancels the sequence.
// Hardening DF228 RL3: the reason line shows a short reason ("Last operation") with the sentence in
// its (i) and in the button's description; without a button its place stays reserved, so the
// card keeps its height (docs/modes/run-layout.md#stable-height-df34).
// Doc: docs/modes/run-operations.md#stop-this-operation-and-start-the-next, #safety
import { useEffect, useId } from 'react'
import type { RunProgram } from '../../../../core/run/service'
import { runMessages, runTip } from '../../messages/run'
import { Button, Checkbox, Dialog, ErrorMessage, Icon, Info, Tooltip } from '../../ui'
import { activeJob } from './machine-state'
import { useRun, useRunStore, useRunUnits } from './run-store'
import { useReplica } from '../../shell/ShellContext'
import { skipOffer, stopAndStartNextFlag, type SkipTarget } from './run-skip'
import { SoftLimitResult } from './RunDialogs'
import { RunDialogFooter } from './RunStop'
import { withToolName } from './ToolName'
import styles from './Run.module.css'

const m = runMessages.skip

/** RL3: the visible short reason of each disabled reason (labels, not sentences). */
const SHORT: ReadonlyMap<string, string> = new Map([
  [m.waiting, m.short.waiting],
  [m.between, m.short.between],
  [m.last, m.short.last],
  [m.inTurns, m.short.inTurns],
  [m.unknown, m.short.unknown],
])

/** The button's place on the card: none while the feature is off (DF693). */
export function SkipButton(props: { program: RunProgram | undefined }): React.JSX.Element | null {
  return stopAndStartNextFlag.on ? <SkipControl {...props} /> : null
}

/**
 * The button under the current-operation card, with its reserved reason line. `program`
 * undefined (not timed yet) or no offer: the same box, invisible, so the card never changes height.
 */
function SkipControl({ program }: { program: RunProgram | undefined }): React.JSX.Element {
  const store = useRunStore()
  const job = useRun((s) => s.status.job)
  const record = useRun((s) => s.status.operationRecord)
  const file = useRun((s) => (s.file?.state === 'ready' ? s.file : undefined))
  const busy = useRun((s) => s.skip !== undefined && s.skip.phase !== 'confirm')
  const reasonId = useId()
  const offer = skipOffer({ program, job, record, file })
  // an air pass is of the whole program: core refuses a skip in it (run-air-pass.md#refused)
  if (offer.kind === 'none' || job?.airPass !== undefined)
    return (
      <div className={styles['opSkip']} data-reserved="" aria-hidden="true">
        <Button size="sm" icon={<Icon name="skip-forward" />} disabled tabIndex={-1}>
          {m.button}
        </Button>
        <p className={styles['opSkipReason']} />
      </div>
    )
  const target = offer.kind === 'ready' ? offer.target : undefined
  const reason = offer.kind === 'disabled' ? offer.reason : undefined
  const button = (
    <Button
      size="sm"
      icon={<Icon name="skip-forward" />}
      disabled={target === undefined || busy}
      aria-describedby={reason === undefined ? undefined : reasonId}
      data-skip=""
      onClick={() => (target === undefined ? undefined : void store.getState().openSkip(target))}
    >
      {m.button}
    </Button>
  )
  return (
    <div className={styles['opSkip']}>
      {target === undefined ? (
        button
      ) : (
        <Tooltip content={m.tooltip(target.current.label, target.next.label)}>{button}</Tooltip>
      )}
      {/* reserved: a reason never moves the controls (DF34); RL3: short, the sentence in its (i) (RL4: the plain (i), a Tab stop) */}
      <p className={styles['opSkipReason']} data-skip-reason="">
        {reason === undefined ? null : (
          <>
            <span>{SHORT.get(reason) ?? reason}</span>
            <Info
              id={reasonId}
              label={runMessages.aboutButton.skip}
              align="start"
              testId="skip-reason-info"
            >
              {runTip('operations', reason)}
            </Info>
          </>
        )}
      </p>
    </div>
  )
}

/** Step 1's mark by the 90 % rule. */
function statusText(t: SkipTarget): string {
  const c = t.current
  return c.status === 'skipped' ? m.status.skipped : m.status[c.status](c.progress)
}

/** The confirmation and the sequence's progress (mounted with the run dialogs). */
export function SkipDialog(): React.JSX.Element | null {
  const store = useRunStore()
  const skip = useRun((s) => s.skip)
  const running = useRun((s) => activeJob(s.status)?.jobId)
  const replica = useReplica()
  const units = useRunUnits(replica.status === 'open' ? replica.doc : undefined)
  const waitId = useId()
  // the run ended another way (Stop, a failure) while the confirmation was open: nothing to stop
  const gone = skip?.phase === 'confirm' && running !== skip.target.jobId
  useEffect(() => {
    if (gone) store.getState().closeSkip()
  }, [gone, store])
  if (skip === undefined) return null
  const { target, phase, check } = skip
  const a = store.getState()
  const next = target.next
  const tool =
    next.tool === undefined ? undefined : runMessages.operations.tool(next.tool.n, next.tool.name)
  const toolLine =
    tool === undefined || next.tool === undefined
      ? null
      : target.run.kind === 'file'
        ? withToolName(m.fileTool(tool), next.tool.name)
        : target.sameTool
          ? withToolName(m.sameTool(tool), next.tool.name)
          : withToolName(m.toolChange(tool), next.tool.name)
  const blocked = check.state !== 'done' || check.findings.length > 0
  const confirmable = phase === 'confirm' && !blocked
  const busy = phase === 'stopping' || phase === 'starting'
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : a.closeSkip())}
      title={m.title(target.current.label, next.label)}
      description={m.description}
      footer={
        <RunDialogFooter>
          {phase === 'failed' ? (
            <>
              {next.id === undefined ? null : (
                <Button
                  onClick={() => {
                    a.closeSkip()
                    a.openResume(next.id)
                  }}
                >
                  {m.resume}
                </Button>
              )}
              <Button variant="primary" icon={<Icon name="close" />} onClick={() => a.closeSkip()}>
                {m.close}
              </Button>
            </>
          ) : (
            <>
              <Button disabled={busy} autoFocus={!confirmable} onClick={() => a.closeSkip()}>
                {m.cancel}
              </Button>
              <Button
                variant="primary"
                icon={<Icon name="skip-forward" />}
                disabled={!confirmable}
                data-skip-confirm=""
                onClick={() => void a.confirmSkip()}
              >
                {phase === 'stopping'
                  ? m.stopping
                  : phase === 'starting'
                    ? m.starting(next.label)
                    : m.confirm(next.label)}
              </Button>
            </>
          )}
        </RunDialogFooter>
      }
    >
      <ol className={styles['skipSteps']} data-skip-steps="">
        <li data-skip-status={target.current.status}>
          {m.stops(target.current.label, statusText(target), target.current.stopLine)}
        </li>
        <li>{m.rises}</li>
        {toolLine === null ? null : (
          <li>
            {toolLine}
            {target.run.kind === 'plan' && target.sameTool ? (
              <div className={styles['skipWait']}>
                <Checkbox
                  label={m.waitTool}
                  checked={skip.waitTool}
                  disabled={phase !== 'confirm'}
                  aria-describedby={waitId}
                  onCheckedChange={(c) => a.setSkipWaitTool(c === true)}
                />
                <p id={waitId} className={styles['why']}>
                  {m.waitToolHint}
                </p>
              </div>
            ) : null}
          </li>
        )}
        <li>
          {next.fromLine === undefined
            ? m.starts(next.label)
            : m.startsFile(next.label, next.fromLine)}
        </li>
      </ol>
      <dl className={styles['facts']}>
        <dt>{runMessages.preflight.softLimits}</dt>
        <dd aria-live="polite" data-skip-check={check.state}>
          {check.state === 'failed' ? (
            <ErrorMessage error={check.error} message={runMessages.preflight.softLimitsFailed} />
          ) : (
            <SoftLimitResult
              check={check.state === 'checking' ? undefined : { ...check, key: '' }}
              units={units}
            />
          )}
        </dd>
      </dl>
      {phase === 'failed' && skip.failure !== undefined ? (
        <p className={styles['why']} role="alert" data-skip-failure="">
          {skip.failure}
        </p>
      ) : null}
    </Dialog>
  )
}

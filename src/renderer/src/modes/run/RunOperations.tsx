// Hardening DF226 RO2: the operations of the run in the Run inspector's Run group, under the
// progress bar, in machining order: the done ones (more than three collapse into "n done"), the
// current-operation card in its place (count, label, the tool in bold (DF216), progress by
// estimated time, time left, what the machine does; between operations the next one, "Up next"),
// then the ones to come, each row with its status (pending, running, done). A row's click scrolls the gCode panel to the
// operation's first line and shows its toolpath alone in the 3D view (again: back to all). The
// operations come with the program (`RunProgram.runOperations`, `useRunProgram`), the current one
// and the time left with the 5 Hz status (`job.operation`, `job.secondsLeft`); the statuses from
// the executing line (`operationStatuses`, core). A program of one operation shows neither: the
// run's progress bar says it all. RO3 adds stopped, completed (stopped) and skipped rows.
// Doc: docs/modes/run-operations.md#ui-sketch, #implementation-ro2
import { useId, useState } from 'react'
import { roleOfCode } from '../../../../core/post/program'
import { operationStatuses, type RunOperation } from '../../../../core/run/operations'
import type { RunProgram, RunStatus } from '../../../../core/run/service'
import { runMessages } from '../../messages/run'
import { Icon, Progress } from '../../ui'
import { useDwell, PHRASE_DWELL_MS } from './GcodePanel'
import { useRun, useRunProgram, useRunStore, type RunEnd } from './run-store'
import { withToolName } from './ToolName'
import styles from './Run.module.css'

const m = runMessages.operations

type RowStatus = 'pending' | 'running' | 'done' | 'unfinished'

/** Done rows shown before they collapse into "n done" (docs/modes/run-operations.md#ui-sketch). */
export const DONE_SHOWN = 3

/** The connected section: the program's operations and where the run is in them. */
export function RunOperations(): React.JSX.Element | null {
  const load = useRunProgram()
  const job = useRun((s) => s.status.job)
  const ended = useRun((s) => s.ended)
  const program = load.state === 'ready' ? load.value : undefined
  const ops = program?.runOperations
  // the last executing line of each job: after a run that did not finish, where it ended
  const [last, setLast] = useState<{ jobId: string; line: number } | undefined>(undefined)
  const seen = job?.jobId === program?.jobId ? job?.executing : undefined
  if (job !== undefined && seen !== undefined && (last?.jobId !== job.jobId || last.line !== seen))
    setLast({ jobId: job.jobId, line: seen })
  if (program === undefined || ops === undefined || ops.length < 2) return null
  const live = job !== undefined && job.jobId === program.jobId ? job : undefined
  return (
    <RunOperationsView
      program={program}
      ops={ops}
      job={live}
      ended={ended?.jobId === program.jobId ? ended : undefined}
      lastLine={last?.jobId === program.jobId ? last.line : undefined}
    />
  )
}

export interface RunOperationsViewProps {
  program: RunProgram
  ops: readonly RunOperation[]
  /** The status's job while it streams this program; undefined after it. */
  job: NonNullable<RunStatus['job']> | undefined
  /** How the job of this program ended, once it has. */
  ended: RunEnd | undefined
  /** The last executing line seen of this job (after it: where it ended). */
  lastLine: number | undefined
}

export function RunOperationsView({
  program,
  ops,
  job,
  ended,
  lastLine,
}: RunOperationsViewProps): React.JSX.Element {
  const store = useRunStore()
  const focus = useRun((s) => s.focusedOperation)
  const listId = useId()
  const hintId = useId()
  const executing = job?.executing ?? (job === undefined ? lastLine : undefined)
  const finished = job === undefined && ended?.kind === 'done'
  const statuses: RowStatus[] = operationStatuses(ops, executing, finished).map((s) =>
    s === 'running' && job === undefined ? 'unfinished' : s,
  )
  const now = job?.operation
  const current = now === undefined ? undefined : ops.findIndex((o) => o.index === now.index)
  const progressOf = (i: number): number =>
    i === current && now !== undefined ? now.progress : statuses[i] === 'done' ? 1 : 0
  const doneCount = statuses.filter((s) => s === 'done').length
  const [showDone, setShowDone] = useState(false)
  const collapse = doneCount > DONE_SHOWN && !showDone
  const focusedIndex = focus?.jobId === program.jobId ? focus.index : undefined
  const plan = ops.some((o) => o.id !== undefined)
  const choose = (o: RunOperation): void => {
    const s = store.getState()
    const again = focusedIndex === o.index
    s.focusOperation(again ? undefined : { jobId: program.jobId, index: o.index, id: o.id })
    if (!again) s.revealLine(o.first)
  }
  const card = job !== undefined && now !== undefined && current !== undefined ? current : -1
  return (
    <div className={styles['operations']}>
      <p id={hintId} className={styles['srOnly']}>
        {plan ? m.rowHint : m.rowHintFile}
      </p>
      <ol id={listId} className={styles['opList']} aria-label={m.list}>
        {collapse ? (
          <li>
            <button
              type="button"
              className={styles['opDoneToggle']}
              aria-expanded={false}
              aria-controls={listId}
              onClick={() => setShowDone(true)}
            >
              <Icon name="check" className={styles['opIcon']} />
              {m.doneCollapsed(doneCount)}
            </button>
          </li>
        ) : null}
        {ops.map((o, i) => {
          const status = statuses[i]!
          if (collapse && status === 'done') return null
          const text =
            status === 'pending'
              ? m.status.pending(o.seconds)
              : status === 'running'
                ? m.status.running(progressOf(i))
                : status === 'done'
                  ? m.status.done
                  : m.status.unfinished
          if (i === card)
            return (
              <li key={`${o.index}:${o.first}`}>
                <OperationCard
                  program={program}
                  op={o}
                  n={i + 1}
                  total={ops.length}
                  job={job!}
                  now={now!}
                  focused={focusedIndex === o.index}
                  hintId={hintId}
                  onChoose={() => choose(o)}
                />
              </li>
            )
          return (
            <li key={`${o.index}:${o.first}`}>
              <button
                type="button"
                className={styles['opRow']}
                data-status={status}
                data-op-index={o.index}
                aria-pressed={focusedIndex === o.index}
                aria-current={status === 'running' ? 'step' : undefined}
                aria-label={[
                  o.label,
                  m.statusLabel[status],
                  ...(status === 'pending' || status === 'running' ? [text] : []),
                  ...(o.tool === undefined ? [] : [m.tool(o.tool.n, o.tool.name)]),
                ].join(', ')}
                aria-describedby={hintId}
                onClick={() => choose(o)}
              >
                <StatusIcon status={status} />
                <span className={styles['opLabel']}>{o.label}</span>
                {o.tool === undefined ? (
                  <span />
                ) : (
                  <span className={styles['opTool']} title={m.tool(o.tool.n, o.tool.name)}>
                    {m.toolShort(o.tool.n)}
                  </span>
                )}
                <span className={styles['opStatus']}>{text}</span>
              </button>
            </li>
          )
        })}
        {doneCount > DONE_SHOWN && showDone ? (
          <li>
            <button
              type="button"
              className={styles['opDoneToggle']}
              aria-expanded={true}
              aria-controls={listId}
              onClick={() => setShowDone(false)}
            >
              {m.doneHide}
            </button>
          </li>
        ) : null}
      </ol>
    </div>
  )
}

function StatusIcon({ status }: { status: RowStatus }): React.JSX.Element {
  const name =
    status === 'done'
      ? 'check'
      : status === 'running'
        ? 'play'
        : status === 'unfinished'
          ? 'pause'
          : 'not-started'
  return <Icon name={name} className={styles['opIcon']} />
}

/** The card of the operation the executing line is in, or of the next one between operations. */
function OperationCard({
  program,
  op,
  n,
  total,
  job,
  now,
  focused,
  hintId,
  onChoose,
}: {
  program: RunProgram
  op: RunOperation
  n: number
  total: number
  job: NonNullable<RunStatus['job']>
  now: NonNullable<NonNullable<RunStatus['job']>['operation']>
  focused: boolean
  hintId: string
  onChoose: () => void
}): React.JSX.Element {
  const running = now.phase === 'running'
  const line = job.executing
  const role =
    running && line !== undefined && job.phase === 'streaming'
      ? roleOfCode(program.lineRoles?.[line - 1] ?? 0)
      : undefined
  const leadIn =
    program.sections[0]?.label === 'Lead-in' &&
    line !== undefined &&
    line < (program.sections[1]?.fromLine ?? 0)
  const phase =
    job.phase === 'toolChange'
      ? m.phase.toolChange
      : job.phase === 'programPause'
        ? m.phase.programPause
        : job.phase === 'held'
          ? m.phase.held
          : role !== undefined
            ? runMessages.gcode.doing(role, undefined)
            : leadIn
              ? m.phase.leadIn
              : running
                ? undefined
                : m.phase.next
  // the move role changes several times a second: held as the gCode panel's header holds it
  const shownPhase = useDwell(phase, PHRASE_DWELL_MS, job.phase === 'streaming')
  // announced once per operation (politely): the text changes only when the operation does
  const announced = running ? m.started(op.label) : ''
  const tool = now.tool ?? op.tool
  const cutting = running && job.phase === 'streaming'
  return (
    <section
      className={styles['opCard']}
      aria-label={m.card}
      data-phase={now.phase}
      data-cutting={cutting ? '' : undefined}
    >
      {/* keyed: a new operation slides in */}
      <div key={`${op.index}:${now.phase}`} className={styles['opCardBody']}>
        <div className={styles['opCardHead']}>
          <span>{running ? m.count(n, total) : m.upNext}</span>
          {running ? <span className={styles['mono']}>{m.percent(now.progress)}</span> : null}
        </div>
        <button
          type="button"
          className={styles['opCardLabel']}
          data-op-index={op.index}
          aria-pressed={focused}
          aria-describedby={hintId}
          onClick={onChoose}
        >
          {op.label}
        </button>
        {tool === undefined ? null : (
          <p className={styles['opCardTool']}>
            {withToolName(m.tool(tool.n, tool.name), tool.name)}
          </p>
        )}
        <Progress
          label={m.progress}
          value={Math.round(now.progress * 1000)}
          max={1000}
          valueText={m.percent(now.progress)}
        />
        <div className={styles['progressLine']}>
          <span data-op-phase="">{shownPhase ?? ''}</span>
          <span className={styles['mono']}>{m.left(now.secondsLeft)}</span>
        </div>
      </div>
      <p className={styles['srOnly']} role="status" aria-live="polite">
        {announced}
      </p>
    </section>
  )
}

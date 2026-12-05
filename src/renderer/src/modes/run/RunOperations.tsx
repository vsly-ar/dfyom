// Hardening DF226 RO2: the operations of the run in the Run inspector's Run group, under the
// progress bar, in machining order: the done ones (more than three collapse into "n done"), the
// current-operation card in its place (count, label, the tool in bold (DF216), progress by
// estimated time, time left, what the machine does; between operations the next one, "Up next"),
// then the ones to come, each row with its status (pending, running, done). A row's click scrolls the gCode panel to the
// operation's first line and shows its toolpath alone in the 3D view (again: back to all). The
// operations come with the program (`RunProgram.runOperations`, `useRunProgram`), the current one
// and the time left with the 5 Hz status (`job.operation`, `job.secondsLeft`); the statuses from
// the executing line (`operationStatuses`, core). A program of one operation shows neither: the
// run's progress bar says it all. RO3: with the run's operation record (`status.operationRecord`)
// the rows are the record's: every operation of the setup program or file across its jobs, with
// stopped (the stop line under the label), completed (stopped) and skipped rows; the operations
// a job does not stream (earlier ones) have no lines to show. RO4: the card carries "Stop and start
// next" (RunSkip.tsx). RO5: once no job runs, a stopped or completed (stopped) row has "Resume from
// where it stopped…" (a button beside it and the row's context menu): the pre-flight at its stop
// line's resume point; without a stop line (an M5 re-entry before any full run) "Resume from its
// start…" (M5's operation resume).
// Doc: docs/modes/run-operations.md#ui-sketch, #implementation-ro2, #implementation-ro3,
// #implementation-ro4, #implementation-ro5
import { useId, useState } from 'react'
import { roleOfCode } from '../../../../core/post/program'
import { operationStatuses, type RunOperation } from '../../../../core/run/operations'
import type { RunProgram, RunStatus } from '../../../../core/run/service'
import type { OperationRecord, RecordEntry } from '../../../../core/run/operation-record'
import { runMessages } from '../../messages/run'
import {
  ContextMenu,
  Icon,
  IconButton,
  isContextMenuKey,
  openContextMenu,
  Progress,
} from '../../ui'
import { useDwell, PHRASE_DWELL_MS } from './GcodePanel'
import { useRun, useRunProgram, useRunStore, type RunEnd } from './run-store'
import { withToolName } from './ToolName'
import { SkipButton } from './RunSkip'
import styles from './Run.module.css'

const m = runMessages.operations

type RowStatus =
  'pending' | 'running' | 'done' | 'unfinished' | 'stopped' | 'completedStopped' | 'skipped'

/** One row of the list: an operation of the program, of the record, or both. */
interface Row {
  readonly key: string
  /** The program's operation (lines, seconds); absent for a record's operation not streamed. */
  readonly op?: RunOperation
  readonly label: string
  readonly tool?: { readonly n: number; readonly name: string } | undefined
  readonly status: RowStatus
  readonly progress: number
  readonly stopLine?: number | undefined
  /** RO5: the record's entry (the resume entry of a stopped row). */
  readonly entry?: RecordEntry
}

/** Done rows shown before they collapse into "n done" (docs/modes/run-operations.md#ui-sketch). */
export const DONE_SHOWN = 3

/** The connected section: the program's operations and where the run is in them. */
export function RunOperations(): React.JSX.Element | null {
  const load = useRunProgram()
  const job = useRun((s) => s.status.job)
  const ended = useRun((s) => s.ended)
  const program = load.state === 'ready' ? load.value : undefined
  const ops = program?.runOperations
  const record = useRun((s) => s.status.operationRecord)
  // the last executing line of each job: after a run that did not finish, where it ended
  const [last, setLast] = useState<{ jobId: string; line: number } | undefined>(undefined)
  const seen = job?.jobId === program?.jobId ? job?.executing : undefined
  if (job !== undefined && seen !== undefined && (last?.jobId !== job.jobId || last.line !== seen))
    setLast({ jobId: job.jobId, line: seen })
  if (program === undefined || ops === undefined) return null
  const own = record?.jobId === program.jobId ? record : undefined
  if ((own?.operations.length ?? ops.length) < 2) return null
  const live = job !== undefined && job.jobId === program.jobId ? job : undefined
  return (
    <RunOperationsView
      program={program}
      ops={ops}
      record={own}
      job={live}
      ended={ended?.jobId === program.jobId ? ended : undefined}
      lastLine={last?.jobId === program.jobId ? last.line : undefined}
    />
  )
}

export interface RunOperationsViewProps {
  program: RunProgram
  ops: readonly RunOperation[]
  /** RO3: the run's operation record, when its last job is this program's. */
  record?: OperationRecord | undefined
  /** The status's job while it streams this program; undefined after it. */
  job: NonNullable<RunStatus['job']> | undefined
  /** How the job of this program ended, once it has. */
  ended: RunEnd | undefined
  /** The last executing line seen of this job (after it: where it ended). */
  lastLine: number | undefined
}

/** The rows: the record's when there is one (RO3), else the program's by the executing line. */
function rowsOf(
  ops: readonly RunOperation[],
  record: OperationRecord | undefined,
  job: RunOperationsViewProps['job'],
  executing: number | undefined,
  finished: boolean,
): Row[] {
  const now = job?.operation
  if (record !== undefined)
    return record.operations.map((e) => {
      const op = ops.find((o) => (o.originIndex ?? o.index) === e.index)
      const running = e.status === 'running' && op !== undefined && now?.index === op.index
      return {
        key: `r${e.index}`,
        ...(op === undefined ? {} : { op }),
        label: e.label,
        tool: e.tool,
        status: e.status === 'running' && job === undefined ? 'unfinished' : e.status,
        progress: running ? now.progress : e.progress,
        stopLine: e.stopLine,
        entry: e,
      }
    })
  return operationStatuses(ops, executing, finished).map((s, i) => {
    const op = ops[i]!
    const status: RowStatus = s === 'running' && job === undefined ? 'unfinished' : s
    return {
      key: `${op.index}:${op.first}`,
      op,
      label: op.label,
      tool: op.tool,
      status,
      progress: now !== undefined && now.index === op.index ? now.progress : s === 'done' ? 1 : 0,
    }
  })
}

export function RunOperationsView({
  program,
  ops,
  record,
  job,
  ended,
  lastLine,
}: RunOperationsViewProps): React.JSX.Element {
  const store = useRunStore()
  const focus = useRun((s) => s.focusedOperation)
  const filePath = useRun((s) => (s.file?.state === 'ready' ? s.file.path : undefined))
  // RO5: a stopped row resumes once no job runs: a plan's record, or the file shown's
  const resumable =
    job === undefined &&
    record !== undefined &&
    (record.key.startsWith('plan:') ||
      (filePath !== undefined && record.key.startsWith(`file:${filePath}:`)))
  const listId = useId()
  const hintId = useId()
  const executing = job?.executing ?? (job === undefined ? lastLine : undefined)
  const finished = job === undefined && ended?.kind === 'done'
  const rows = rowsOf(ops, record, job, executing, finished)
  const now = job?.operation
  const current = now === undefined ? -1 : rows.findIndex((r) => r.op?.index === now.index)
  const doneCount = rows.filter((r) => r.status === 'done').length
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
  const card = job !== undefined && now !== undefined ? current : -1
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
        {rows.map((row, i) => {
          const { status, op: o } = row
          if (collapse && status === 'done') return null
          const text = statusText(row)
          if (i === card && o !== undefined)
            return (
              <li key={row.key}>
                <OperationCard
                  program={program}
                  op={o}
                  n={i + 1}
                  total={rows.length}
                  job={job!}
                  now={now!}
                  focused={focusedIndex === o.index}
                  hintId={hintId}
                  onChoose={() => choose(o)}
                />
              </li>
            )
          const stop =
            row.stopLine !== undefined && (status === 'stopped' || status === 'completedStopped')
              ? m.stopLine(row.stopLine)
              : undefined
          const tool = row.tool
          const entry =
            resumable &&
            row.entry !== undefined &&
            (status === 'stopped' || status === 'completedStopped') &&
            (row.entry.stopLine !== undefined || plan)
              ? row.entry
              : undefined
          const button = (
            <button
              type="button"
              className={styles['opRow']}
              data-status={status}
              data-op-index={o?.index}
              aria-pressed={o !== undefined && focusedIndex === o.index}
              aria-current={status === 'running' ? 'step' : undefined}
              aria-label={[
                row.label,
                m.statusLabel[status],
                ...(status === 'pending' || status === 'running' ? [text] : []),
                ...(stop === undefined ? [] : [stop]),
                ...(tool === undefined ? [] : [m.tool(tool.n, tool.name)]),
              ].join(', ')}
              aria-describedby={o === undefined ? undefined : hintId}
              // an operation this program does not stream has no lines to show
              aria-disabled={o === undefined ? true : undefined}
              onClick={() => (o === undefined ? undefined : choose(o))}
            >
              <StatusIcon status={status} />
              <span className={styles['opLabel']}>
                {row.label}
                {stop === undefined ? null : (
                  <span className={styles['opStopLine']} data-stop-line={row.stopLine} title={stop}>
                    {m.stopLineShort(row.stopLine!)}
                  </span>
                )}
              </span>
              {tool === undefined ? (
                <span />
              ) : (
                <span className={styles['opTool']} title={m.tool(tool.n, tool.name)}>
                  {m.toolShort(tool.n)}
                </span>
              )}
              <span className={styles['opStatus']}>{text}</span>
            </button>
          )
          if (entry === undefined) return <li key={row.key}>{button}</li>
          const fromStop = entry.stopLine !== undefined
          const resume = () => store.getState().openStopResume(entry)
          const name = fromStop ? m.resumeStopped : m.resumeStart
          return (
            <li key={row.key} className={styles['opRowWith']} data-row-menu="">
              <ContextMenu label={m.menu(row.label)} items={[{ label: name, onSelect: resume }]}>
                {/* Shift+F10 / the Menu key: the row's menu, at the row */}
                <div
                  onKeyDown={(e) => {
                    if (!isContextMenuKey(e)) return
                    e.preventDefault()
                    openContextMenu(e.currentTarget)
                  }}
                >
                  {button}
                </div>
              </ContextMenu>
              <IconButton
                label={fromStop ? m.resumeStoppedTip(row.label) : m.resumeStartTip(row.label)}
                icon={<Icon name="run" />}
                data-resume-stopped={fromStop ? '' : undefined}
                data-resume-start={fromStop ? undefined : ''}
                onClick={resume}
              />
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

/** A row's status text, right-aligned (docs/modes/run-operations.md#ui-sketch). */
function statusText(row: Row): string {
  switch (row.status) {
    case 'pending':
      return row.op === undefined ? '' : m.status.pending(row.op.seconds)
    case 'running':
      return m.status.running(row.progress)
    case 'done':
      return m.status.done
    case 'unfinished':
      return m.status.unfinished
    case 'stopped':
      return m.status.stopped(row.progress)
    case 'completedStopped':
      return m.status.completedStopped
    case 'skipped':
      return m.status.skipped
  }
}

const STATUS_ICON = {
  done: 'check',
  running: 'play',
  unfinished: 'pause',
  pending: 'not-started',
  stopped: 'stopped',
  // done in the warning tone (CSS): its last 10 % may be the finishing pass
  completedStopped: 'check',
  skipped: 'skipped',
} as const satisfies Record<RowStatus, string>

function StatusIcon({ status }: { status: RowStatus }): React.JSX.Element {
  return <Icon name={STATUS_ICON[status]} className={styles['opIcon']} />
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
      {/* RO4: outside the keyed body, so it does not slide with a new operation */}
      <SkipButton program={program} />
      <p className={styles['srOnly']} role="status" aria-live="polite">
        {announced}
      </p>
    </section>
  )
}

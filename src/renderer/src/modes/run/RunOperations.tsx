// Hardening DF226 RO2: the operations of the run in machining order: the current-operation card
// (count, label, the tool in bold (DF216), progress by estimated time, time left, what the machine
// does; between operations the next one, "Up next"), then the list, each row with its status
// (pending, running, done). A row's click scrolls the gCode panel to the operation's first line
// and shows its toolpath alone in the 3D view (again: back to all). The operations come with the
// program (`RunProgram.runOperations`, `useRunProgram`), the current one and the time left with
// the 5 Hz status (`job.operation`, `job.secondsLeft`); the statuses from the executing line
// (`operationStatuses`, core). A program of one operation shows neither: the run's progress bar
// says it all. RO3: with the run's operation record (`status.operationRecord`) the rows are the
// record's: every operation of the setup program or file across its jobs, with stopped (the stop
// line under the label), completed (stopped) and skipped rows; the operations a job does not
// stream (earlier ones) have no lines to show. RO5: once no job runs, a stopped or
// completed (stopped) row has "Resume from
// where it stopped…" (a button beside it and the row's context menu): the pre-flight at its stop
// line's resume point; without a stop line (an M5 re-entry before any full run) "Resume from its
// start…" (M5's operation resume).
// Hardening DF228 RL3: the section sits at the top of the Run navigator under the plan and setup
// selects, with a stable height so the jog pad below never moves (DF34): the card is above the
// list and keeps its box and every line from the run's start until the plan, setup or record
// changes (after the run: where it ended); the list shows every row (the current one in the
// accent) in a viewport of up to five rows that scrolls itself to keep the current row in view
// (instant under reduced motion), with "Show all" to let it grow. Before a run the list shows the
// chosen setup's operations from the plan (label, tool, the toolpath's estimated time), all
// pending, without a card; a loaded gCode file shows its operations (`fileOperations`, computed
// in the file worker when the file loads, DF93).
// DF1674 RS3: the card is in the inspector's Run group (`RunPassCard`), the list in the navigator,
// as tall as the navigator has room (docs/modes/run-layout.md#left-and-right-df1674).
// Doc: docs/modes/run-operations.md#ui-sketch, #implementation-ro2, #implementation-ro3,
// #implementation-ro4, #implementation-ro5; docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { cutPassItems, type CutPassEdit } from '../plan/cut-pass-menu'
import { passSeconds } from '../../../../core/plan/passes/sections'
import { roleOfCode } from '../../../../core/post/program'
import { operationStatuses, type RunOperation } from '../../../../core/run/operations'
import type { RunProgram, RunStatus } from '../../../../core/run/service'
import type { OperationRecord, RecordEntry } from '../../../../core/run/operation-record'
import { runMessages } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { RUN_PANEL_ATTR } from '../../shell/app-hotkeys'
import {
  Button,
  ContextMenu,
  ErrorMessage,
  Icon,
  IconButton,
  isContextMenuKey,
  type MenuItem,
  openContextMenu,
  Progress,
  Tooltip,
  TruncatedText,
  useReducedMotion,
} from '../../ui'
import { useDwell, PHRASE_DWELL_MS } from './GcodePanel'
import { useRunPlan } from './run-plan'
import { resumePoints, runSetup, withoutIdle } from './plan-info'
import { useChangedOperations } from './use-changed-operations'
import { usePointToolpaths } from './use-point-toolpaths'
import { NO_PLAN, PREVIEW_JOB, useRun, useRunProgram, useRunStore, type RunEnd } from './run-store'
import { withToolName } from './ToolName'
import styles from './Run.module.css'

const m = runMessages.operations

type RowStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'changed'
  | 'unfinished'
  | 'stopped'
  | 'completedStopped'
  | 'skipped'

type Tool = { readonly n: number; readonly name: string }

/** One row of the list: an operation of the program, of the record, of the plan or the file. */
interface Row {
  readonly key: string
  /** The program's operation (lines, seconds); absent for a record's operation not streamed. */
  readonly op?: RunOperation
  readonly label: string
  /**
   * PW7: a pass of an operation of several passes: the row shows the operation's name on its
   * first line and the pass's name (muted, with the stop line) on its second.
   */
  readonly split?: { readonly name: string; readonly pass: string } | undefined
  readonly tool?: Tool | undefined
  /** DF234 LZ4: the laser that makes it, in place of the tool. */
  readonly laser?: string | undefined
  readonly status: RowStatus
  readonly progress: number
  readonly stopLine?: number | undefined
  /** RO5: the record's entry (the resume entry of a stopped row). */
  readonly entry?: RecordEntry
  /** RL3: a pending row's estimated seconds when there is no program (the plan's toolpath). */
  readonly seconds?: number | undefined
  /** RL3: before a run, the plan operation (3D focus) or the file's first line (gCode panel). */
  readonly preview?: { readonly id?: string; readonly first?: number }
  /** In an air pass: a `done` row was passed over, not cut. */
  readonly air?: boolean
  /** DF1187: a pass marked as cut in the plan (before a run): not in the program. */
  readonly cut?: true
  /** DF1187: the plan's pass of a row before a run (its menu marks it as cut). */
  readonly passId?: string | undefined
}

/** What makes an operation, in words: the laser (DF234 LZ4), else the tool. */
function madeBy(o: {
  tool?: Tool | undefined
  laser?: string | undefined
}): { text: string; short: string; name: string } | undefined {
  if (o.laser !== undefined)
    return { text: m.laser(o.laser), short: m.laserShort(o.laser), name: o.laser }
  if (o.tool === undefined) return undefined
  const { n, name } = o.tool
  return { text: m.tool(n, name), short: m.toolShort(n), name }
}

/** PW7: a plan's rows are its passes (a file's are operations). */
const isPassRow = (r: Row): boolean =>
  r.op?.passId !== undefined || r.entry?.passId !== undefined || r.key.startsWith('plan:')

/** RL3: rows shown before the list scrolls inside itself (docs/modes/run-layout.md#stable-height-df34). */
export const VIEWPORT_ROWS = 5

export interface RunOperationsProps {
  readonly doc?: ProjectDoc | undefined
  /** The plan chosen in the navigator; undefined: none, manual control or no project. */
  readonly planId?: string | undefined
  /** The setup whose program runs (the navigator's choice, resolved). */
  readonly setupId?: string | undefined
  /** DF1674 RS3: the navigator shows the list, the inspector's Run group the card. */
  readonly part?: OperationsPart | undefined
  /** In place of the card or list when there is none. */
  readonly otherwise?: React.ReactNode
}

type OperationsPart = 'all' | 'list' | 'card'

/**
 * Whether the current or last job's program is the one to show: a running job always is; after
 * it, unless it is known to be another plan's or setup's (the last run, the record's key) or a
 * file's while a plan is chosen.
 */
function programFits(
  program: RunProgram,
  job: RunStatus['job'],
  lastRun: RunStatus['lastRun'],
  record: OperationRecord | undefined,
  planId: string | undefined,
  setupId: string | undefined,
): boolean {
  if (job !== undefined) return job.jobId === program.jobId
  const samePlan = (p: string, s: string | undefined) =>
    p === planId && (setupId === undefined || s === undefined || s === setupId)
  if (lastRun?.jobId === program.jobId && lastRun.planId !== undefined)
    return samePlan(lastRun.planId, lastRun.setupId)
  const key = record?.key
  if (key?.startsWith('plan:')) {
    const [, p = '', s] = key.split(':')
    return samePlan(p, s)
  }
  if (key?.startsWith('file:')) return planId === undefined
  return true
}

const NO_OPERATIONS: readonly RunOperation[] = []

/** The navigator's operations: the run's (card and list), else the plan's or the file's (list). */
export function RunOperations({
  doc,
  planId,
  setupId,
  part = 'all',
  otherwise = null,
}: RunOperationsProps): React.JSX.Element | null {
  const load = useRunProgram()
  const job = useRun((s) => s.status.job)
  const lastRun = useRun((s) => s.status.lastRun)
  const ended = useRun((s) => s.ended)
  const record = useRun((s) => s.status.operationRecord)
  const fileOps = useRun((s) => (s.file?.state === 'ready' ? s.file.operations : undefined))
  const filePath = useRun((s) => (s.file?.state === 'ready' ? s.file.path : undefined))
  const program = load.state === 'ready' ? load.value : undefined
  // the last executing line of each job: after a run that did not finish, where it ended
  const [last, setLast] = useState<{ jobId: string; line: number } | undefined>(undefined)
  const seen = job?.jobId === program?.jobId ? job?.executing : undefined
  if (job !== undefined && seen !== undefined && (last?.jobId !== job.jobId || last.line !== seen))
    setLast({ jobId: job.jobId, line: seen })
  const plan = useRunPlan(planId === undefined ? undefined : doc?.plans[planId])
  const preview = usePreviewRows(plan, setupId, plan === undefined ? fileOps : undefined)
  const own = program !== undefined && record?.jobId === program.jobId ? record : undefined
  // alpha UXR12: a run of before the app was closed has its record, but no timed operations
  const ops =
    program?.runOperations ?? (job === undefined && own !== undefined ? NO_OPERATIONS : undefined)
  const runShown =
    program !== undefined &&
    ops !== undefined &&
    (own?.operations.length ?? ops.length) >= 2 &&
    programFits(program, job, lastRun, own, planId, setupId)
  const changed = useChangedOperations(doc, planId, job === undefined ? own : undefined)
  // a plan row chosen before a run stops being chosen once its list is not shown
  const store = useRunStore()
  const previewFocus = useRun((s) => s.focusedOperation?.jobId === PREVIEW_JOB)
  const previewShown = !runShown && preview.length >= 2
  useEffect(() => {
    if (part !== 'card' && previewFocus && !previewShown) store.getState().focusOperation(undefined)
  }, [part, previewFocus, previewShown, store])
  if (runShown && program !== undefined && ops !== undefined) {
    const live = job !== undefined && job.jobId === program.jobId ? job : undefined
    return (
      <RunOperationsView
        program={program}
        ops={ops}
        record={own}
        job={live}
        ended={ended?.jobId === program.jobId ? ended : undefined}
        lastLine={last?.jobId === program.jobId ? last.line : undefined}
        changed={changed}
        part={part}
      />
    )
  }
  if (!previewShown) return <>{otherwise}</>
  // the run's own job before main has timed its program: the card's place is kept from its start
  const ownJob =
    job !== undefined &&
    (job.plan !== undefined
      ? job.plan.planId === planId && (setupId === undefined || job.plan.setupId === setupId)
      : job.file !== undefined && job.file.path === filePath)
  if (part === 'card' && !ownJob) return <>{otherwise}</>
  // DF247: once the job's executing line is known, the card never says "Up next": it names the
  // plan operation at that line (the program's first lines) until the program's rows arrive
  const executing = ownJob && job?.jobId === program?.jobId ? job?.executing : undefined
  const at =
    executing === undefined || program === undefined
      ? undefined
      : program.operations.filter((o) => o.fromLine <= executing).at(-1)?.planOperationId
  return (
    <PreviewView
      rows={preview}
      reserveCard={ownJob}
      started={executing !== undefined}
      at={at}
      plan={plan}
      part={part}
    />
  )
}

/**
 * DF1674 RS3: the pass's progress right below the plan's, in the inspector's Run group. It is
 * there from the run's start; the navigator's list keeps the mark of the running pass.
 */
export function RunPassCard({
  doc,
  otherwise,
}: {
  doc: ProjectDoc | undefined
  otherwise?: React.ReactNode
}): React.JSX.Element | null {
  const planId = useRun((s) => (s.planId === NO_PLAN ? undefined : s.planId))
  const setupId = useRun((s) => s.setupId)
  const plan = useRunPlan(planId === undefined ? undefined : doc?.plans[planId])
  return (
    <RunOperations
      doc={doc}
      planId={plan === undefined ? undefined : planId}
      setupId={plan === undefined ? undefined : runSetup(plan, setupId).id}
      part="card"
      otherwise={otherwise}
    />
  )
}

/**
 * RL3: the operations before a run: the plan's chosen setup (label, tool numbered as the program
 * numbers them, the toolpath's estimated time while it is current; already-cut ones left out,
 * DF137), else a loaded file's (`fileOperations`; their times need the controller's rates).
 */
function usePreviewRows(
  plan: PlanDTO | undefined,
  setupId: string | undefined,
  fileOperations: readonly RunOperation[] | undefined,
): Row[] {
  // DF1187: with the passes marked as cut: seen, and undone, where the program starts
  const points = useMemo(
    () => (plan ? resumePoints(plan, setupId, { marked: true }) : []),
    [plan, setupId],
  )
  const toolpaths = usePointToolpaths(plan?.id, points)
  const fileOps = fileOperations ?? NO_OPERATIONS
  return useMemo((): Row[] => {
    if (plan !== undefined) {
      const byPass = new Map([...toolpaths].map(([id, tp]) => [id, passSeconds(tp)]))
      return withoutIdle(points, toolpaths).map((p) => {
        // an operation of several passes has a row per pass, with the pass's share of its time
        const total = toolpaths.get(p.planOperationId)?.stats.estimatedSeconds
        const own = p.pass !== undefined && p.passType !== undefined
        const name =
          own && p.label.endsWith(` · ${p.pass!}`)
            ? p.label.slice(0, -` · ${p.pass!}`.length)
            : p.label
        return {
          key: `plan:${p.from}`,
          label: own ? `${name} · ${p.pass!}` : p.label,
          ...(own ? { split: { name, pass: p.pass! } } : {}),
          tool: p.toolName === '–' || p.cut === true ? undefined : { n: p.tool, name: p.toolName },
          laser: p.laser,
          status: 'pending',
          progress: 0,
          seconds: own ? byPass.get(p.planOperationId)?.get(p.passType!) : total,
          preview: { id: p.planOperationId },
          passId: p.passId,
          ...(p.cut === true ? { cut: true as const } : {}),
        }
      })
    }
    return fileOps.map((o) => ({
      key: `file:${o.index}:${o.first}`,
      label: o.label,
      tool: o.tool,
      laser: o.laser,
      status: 'pending',
      progress: 0,
      preview: { first: o.first },
    }))
  }, [plan, points, toolpaths, fileOps])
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
  /** DF1629: finished operations the plan cuts otherwise now: not done. */
  changed?: ReadonlySet<string> | undefined
  part?: OperationsPart | undefined
}

/**
 * PW7: the rows that are passes of an operation with several rows get their label split at its
 * last " · " ("Pocket 1 · Walls": the operation, then the pass's name, as the export labels them).
 */
function splitPasses(rows: readonly Row[]): Row[] {
  const opOf = (r: Row) =>
    r.op?.passId !== undefined || r.entry?.passId !== undefined
      ? (r.op?.id ?? r.entry?.id)
      : undefined
  const counts = new Map<string, number>()
  for (const r of rows) {
    const id = opOf(r)
    if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return rows.map((r) => {
    const id = opOf(r)
    const k = r.label.lastIndexOf(' · ')
    if (id === undefined || (counts.get(id) ?? 0) < 2 || k <= 0) return r
    return { ...r, split: { name: r.label.slice(0, k), pass: r.label.slice(k + 3) } }
  })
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
        laser: e.laser,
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
      laser: op.laser,
      status,
      progress: now !== undefined && now.index === op.index ? now.progress : s === 'done' ? 1 : 0,
    }
  })
}

/** What the card shows: the live operation, or (no live one) where the run ended or stands. */
interface CardModel {
  /** Keyed body: a new operation slides in. */
  readonly key: string
  readonly op?: RunOperation | undefined
  readonly label: string
  readonly tool?: Tool | undefined
  /** DF234 LZ4: the laser that makes it, in place of the tool. */
  readonly laser?: string | undefined
  /** "Operation 3 of 7", "Up next", or how it ended ("Stopped"). */
  readonly head: string
  readonly percent?: string | undefined
  readonly progress: number
  /** The live operation's state (phase, time left, the announcement); absent after the run. */
  readonly live?: {
    readonly job: NonNullable<RunStatus['job']>
    readonly now: NonNullable<NonNullable<RunStatus['job']>['operation']>
  }
  /** After the run: the line under the progress (the stop line). */
  readonly note?: string | undefined
  /**
   * DF248: the card shows the operation and the copy or feature under the pass (a plan's passes),
   * while live.
   */
  readonly levelRows?: boolean
}

/** The row the card stands for when no operation is live: the furthest one reached. */
function restingRow(rows: readonly Row[]): number {
  const reached = rows.findLastIndex((r) => r.status !== 'pending' && r.status !== 'skipped')
  if (reached >= 0) return reached
  const next = rows.findIndex((r) => r.status === 'pending')
  return next >= 0 ? next : 0
}

export function RunOperationsView({
  program,
  ops,
  record,
  job,
  ended,
  lastLine,
  changed,
  part = 'all',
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
  const hintId = useId()
  const executing = job?.executing ?? (job === undefined ? lastLine : undefined)
  const finished = job === undefined && ended?.kind === 'done'
  const rows = splitPasses(rowsOf(ops, record, job, executing, finished)).map((r): Row => {
    if (job?.airPass !== undefined) return { ...r, air: true }
    const id = r.entry?.id
    return r.status === 'done' && id !== undefined && changed?.has(id) === true
      ? { ...r, status: 'changed' }
      : r
  })
  const now = job?.operation
  const current = now === undefined ? -1 : rows.findIndex((r) => r.op?.index === now.index)
  const focusedIndex = focus?.jobId === program.jobId ? focus.index : undefined
  const plan = ops.some((o) => o.id !== undefined) || record?.key.startsWith('plan:') === true
  const choose = (o: RunOperation): void => {
    const s = store.getState()
    const again = focusedIndex === o.index
    s.focusOperation(again ? undefined : { jobId: program.jobId, index: o.index, id: o.id })
    if (!again) s.revealLine(o.first)
  }
  const at = job !== undefined && now !== undefined && current >= 0 ? current : restingRow(rows)
  const row = rows[at]!
  const card: CardModel =
    job !== undefined && now !== undefined && current >= 0
      ? {
          key: `${now.index}:${now.phase}`,
          op: row.op,
          label: row.op?.label ?? row.label,
          tool: now.tool ?? row.op?.tool ?? row.tool,
          laser: now.laser ?? row.op?.laser ?? row.laser,
          // DF247: a pass that has started is never "Up next" (passes cut in turns)
          head:
            now.phase === 'running' || now.progress > 0
              ? (rows.some(isPassRow) ? m.passCount : m.count)(at + 1, rows.length)
              : m.upNext,
          percent: now.phase === 'running' ? m.percent(now.progress) : undefined,
          progress: now.progress,
          live: { job, now },
          levelRows: rows.some(isPassRow),
        }
      : {
          key: `rest:${row.key}:${row.status}`,
          op: row.op,
          label: row.label,
          tool: row.tool,
          laser: row.laser,
          head: row.status === 'pending' ? m.upNext : m.statusLabel[row.status],
          percent: row.status === 'pending' ? undefined : m.percent(row.progress),
          progress: row.progress,
          note:
            row.stopLine !== undefined &&
            (row.status === 'stopped' || row.status === 'completedStopped')
              ? m.stopLineShort(row.stopLine)
              : undefined,
          levelRows: rows.some(isPassRow),
        }
  return (
    <div className={styles['operations']}>
      <p id={hintId} className={styles['srOnly']}>
        {plan ? m.rowHint : m.rowHintFile}
      </p>
      {part === 'list' ? null : (
        <OperationCard
          program={program}
          model={card}
          focused={card.op !== undefined && focusedIndex === card.op.index}
          hintId={hintId}
          onChoose={card.op === undefined ? undefined : () => choose(card.op!)}
        />
      )}
      {part === 'card' ? null : (
        <OperationList
          rows={rows}
          current={at}
          chosen={rows.find((r) => r.op !== undefined && r.op.index === focusedIndex)}
        >
          {(r) => {
            const { status, op: o } = r
            const entry =
              resumable &&
              r.entry !== undefined &&
              (status === 'stopped' || status === 'completedStopped') &&
              (r.entry.stopLine !== undefined || plan)
                ? r.entry
                : undefined
            const button = (
              <OperationRow
                row={r}
                pressed={o !== undefined && focusedIndex === o.index}
                hintId={o === undefined ? undefined : hintId}
                // an operation this program does not stream has no lines to show
                onChoose={o === undefined ? undefined : () => choose(o)}
              />
            )
            if (entry === undefined) return <li key={r.key}>{button}</li>
            const fromStop = entry.stopLine !== undefined
            const resume = () => store.getState().openStopResume(entry)
            const name = fromStop ? m.resumeStopped : m.resumeStart
            return (
              <li key={r.key} className={styles['opRowWith']} data-row-menu="">
                <RowContextMenu label={m.menu(r.label)} items={[{ label: name, onSelect: resume }]}>
                  {button}
                </RowContextMenu>
                <IconButton
                  label={fromStop ? m.resumeStoppedTip(r.label) : m.resumeStartTip(r.label)}
                  icon={<Icon name="run" />}
                  data-resume-stopped={fromStop ? '' : undefined}
                  data-resume-start={fromStop ? undefined : ''}
                  onClick={resume}
                />
              </li>
            )
          }}
        </OperationList>
      )}
    </div>
  )
}

/**
 * RL3: before a run, the plan's or the file's operations, all pending; a row shows its toolpath
 * alone in the 3D view (a plan) or its lines in the gCode panel (a file). `reserveCard`: the run
 * of these operations has started but main has not timed its program yet: the card's box is kept.
 */
function PreviewView({
  rows,
  reserveCard,
  started,
  at,
  plan,
  part,
}: {
  rows: readonly Row[]
  reserveCard: boolean
  /** DF247: the run's executing line is known: the card does not say "Up next". */
  started: boolean
  /** DF247: the plan operation at the executing line, when the program says it. */
  at: string | undefined
  /** The plan whose operations these are; undefined: a file's. */
  plan: PlanDTO | undefined
  part: OperationsPart
}): React.JSX.Element {
  const { bridge } = useShell()
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const store = useRunStore()
  const focus = useRun((s) => s.focusedOperation)
  const hintId = useId()
  const focusedId = focus?.jobId === PREVIEW_JOB ? focus.id : undefined
  const choose = (r: Row): void => {
    const s = store.getState()
    const id = r.preview?.id
    if (id !== undefined) {
      const again = focusedId === id
      s.focusOperation(again ? undefined : { jobId: PREVIEW_JOB, index: -1, id })
    } else if (r.preview?.first !== undefined) s.revealLine(r.preview.first)
  }
  // DF1187: mark a pass as cut, or not, where the program starts (the plan's own edit)
  const mark = async (edit: CutPassEdit): Promise<void> => {
    const r = await bridge.call('plan.operation.update', { planId: plan!.id, ...edit })
    setError(r.ok ? undefined : r.error)
  }
  // a pass marked as cut is not in the program, so never up next
  const first = rows.find((r) => r.cut !== true) ?? rows[0]!
  // DF247: started, the card names the operation at the executing line (its name, not a pass:
  // which pass runs is only known from the program's rows)
  const shown = started ? rows.find((r) => at !== undefined && r.preview?.id === at) : first
  const startedLabel = shown?.split?.name ?? shown?.label ?? ''
  return (
    <div className={styles['operations']}>
      <p id={hintId} className={styles['srOnly']}>
        {plan === undefined ? m.rowHintFile : m.rowHintPreview}
      </p>
      {reserveCard && part !== 'list' ? (
        <OperationCard
          program={undefined}
          model={
            started
              ? {
                  key: `started:${at ?? ''}`,
                  label: startedLabel,
                  tool: shown?.tool,
                  laser: shown?.laser,
                  head: m.statusLabel.running,
                  progress: 0,
                  levelRows: plan !== undefined,
                }
              : {
                  key: 'starting',
                  label: first.label,
                  tool: first.tool,
                  laser: first.laser,
                  head: m.upNext,
                  progress: 0,
                  levelRows: plan !== undefined,
                }
          }
          focused={false}
          hintId={hintId}
          onChoose={undefined}
        />
      ) : null}
      {part === 'card' ? null : (
        <OperationList
          rows={rows}
          current={-1}
          chosen={
            focusedId === undefined ? undefined : rows.find((r) => r.preview?.id === focusedId)
          }
        >
          {(r) => {
            const button = (
              <OperationRow
                row={r}
                pressed={r.preview?.id !== undefined && focusedId === r.preview.id}
                hintId={hintId}
                onChoose={() => choose(r)}
              />
            )
            // not once the run of these operations has started
            const items =
              plan === undefined || reserveCard || r.preview?.id === undefined
                ? []
                : cutPassItems(plan, r.preview.id, r.passId, (edit) => void mark(edit))
            if (items.length === 0) return <li key={r.key}>{button}</li>
            return (
              <li key={r.key} data-row-menu="">
                <RowContextMenu label={m.menu(r.label)} items={items}>
                  {button}
                </RowContextMenu>
              </li>
            )
          }}
        </OperationList>
      )}
      {error === undefined ? null : <ErrorMessage error={error} title={m.markFailed} />}
    </div>
  )
}

/** DF1674 RS3: this long after the user scrolled the list, it doesn't follow the run. */
const OWN_SCROLL_MS = 10_000

/**
 * DF1674 RS3: the height a list of more than `VIEWPORT_ROWS` rows gets: what the navigator's panel
 * has left, at least five rows and half the panel (what comes after it scrolls first), at most all of
 * them (then without "Show all"). What comes after
 * the Jog section (a refusal) doesn't count, so a message never moves the jog pad (DF34).
 */
export function listRoom(m: {
  /** The panel's inner height. */
  panel: number
  /** The sections up to Jog with their gaps and the padding, without the list and its button. */
  rest: number
  /** The button with its gap. */
  button: number
  rows: number
  row: number
}): { height: number; all: boolean } {
  const content = m.rows * m.row
  const free = Math.floor(m.panel - m.rest)
  if (content <= free) return { height: content, all: true }
  return {
    height: Math.max(VIEWPORT_ROWS * m.row, Math.floor(m.panel / 2), free - m.button),
    all: false,
  }
}

/** Keeps the list's height at `listRoom`; undefined where there is no panel (or no layout). */
function useListRoom(
  ref: React.RefObject<HTMLOListElement | null>,
  button: React.RefObject<HTMLSpanElement | null>,
  viewport: boolean,
  rows: number,
): { height: number; all: boolean } | undefined {
  const [room, setRoom] = useState<{ height: number; all: boolean } | undefined>(undefined)
  useLayoutEffect(() => {
    const list = ref.current
    const panel = list?.closest<HTMLElement>(`[${RUN_PANEL_ATTR}]`)
    if (!viewport || list == null || panel == null || typeof ResizeObserver === 'undefined') return
    const counted = (): HTMLElement[] => {
      const all = [...panel.children] as HTMLElement[]
      const jog = all.findIndex((c) => c.hasAttribute('data-run-jog'))
      return all.slice(0, jog < 0 ? undefined : jog + 1)
    }
    const measure = () => {
      const last = list.lastElementChild as HTMLElement | null
      if (panel.clientHeight === 0 || last === null) return
      const css = getComputedStyle(panel)
      const px = (v: string) => Number.parseFloat(v) || 0
      const shown = counted().filter((c) => c.offsetHeight > 0)
      const gap = px(css.rowGap)
      const margins = shown.reduce((a, c) => {
        const own = getComputedStyle(c)
        return a + px(own.marginTop) + px(own.marginBottom)
      }, 0)
      const buttonHeight = button.current?.offsetHeight ?? 0
      const listGap = px(getComputedStyle(list.parentElement!).rowGap)
      const next = listRoom({
        panel: panel.clientHeight,
        rest:
          shown.reduce((a, c) => a + c.offsetHeight, 0) +
          margins +
          gap * Math.max(0, shown.length - 1) +
          px(css.paddingTop) +
          px(css.paddingBottom) -
          list.offsetHeight -
          (buttonHeight === 0 ? 0 : buttonHeight + listGap),
        button: SHOW_ALL_PX + listGap,
        rows,
        row: (last.offsetTop + last.offsetHeight) / rows,
      })
      setRoom((r) => (r?.height === next.height && r.all === next.all ? r : next))
    }
    const ro = new ResizeObserver(measure)
    const observe = () => {
      ro.disconnect()
      ro.observe(panel)
      counted().forEach((c) => ro.observe(c))
    }
    // a notice or a section comes or goes
    const children = new MutationObserver(observe)
    children.observe(panel, { childList: true })
    observe()
    return () => {
      ro.disconnect()
      children.disconnect()
    }
  }, [ref, button, viewport, rows])
  return viewport ? room : undefined
}

/** "Show all" (`Button` size sm). */
const SHOW_ALL_PX = 24

/**
 * RL3: the list as a viewport of at least `VIEWPORT_ROWS` rows (DF1674: more where the navigator
 * has room, `useListRoom`), scrolled inside itself to keep the
 * `current` row in view with one row before it; "Show all" lets it grow to every row.
 */
function OperationList({
  rows,
  current,
  chosen,
  children,
}: {
  rows: readonly Row[]
  current: number
  /** The row whose toolpath is shown alone: its tool stays marked in Tools. */
  chosen: Row | undefined
  children: (row: Row) => React.ReactNode
}): React.JSX.Element {
  const listId = useId()
  const ref = useRef<HTMLOListElement>(null)
  const buttonRef = useRef<HTMLSpanElement>(null)
  const store = useRunStore()
  const [all, setAll] = useState(false)
  const reduced = useReducedMotion()
  const scrolls = rows.length > VIEWPORT_ROWS
  const viewport = scrolls && !all
  const room = useListRoom(ref, buttonRef, viewport, rows.length)
  const target = rows[current]?.key
  // a row that stopped gets more lines: shown whole
  const targetStatus = rows[current]?.status
  const scrolledAt = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    if (!viewport || target === undefined) return
    const show = () => {
      const list = ref.current
      if (list === null) return
      const items = [...list.children] as HTMLElement[]
      const i = rows.findIndex((r) => r.key === target)
      const anchor = items[Math.max(0, i - 1)]
      if (anchor === undefined || typeof list.scrollTo !== 'function') return
      // inside the list only: the navigator itself never scrolls for it
      list.scrollTo({ top: anchor.offsetTop, behavior: reduced ? 'instant' : 'smooth' })
    }
    const wait = scrolledAt.current + OWN_SCROLL_MS - Date.now()
    if (wait <= 0) return show()
    const t = setTimeout(show, wait)
    return () => clearTimeout(t)
    // the rows' keys are stable; a new target, another height or the viewport coming
    // back moves it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, targetStatus, viewport, reduced, room?.height])
  const chosenTool = chosen?.tool?.n
  useEffect(() => {
    store.getState().setPassTool({ chosen: chosenTool })
    return () => store.getState().setPassTool({ chosen: undefined, hover: undefined })
  }, [store, chosenTool])
  const mark = (target: EventTarget | null) => {
    const i = [...(ref.current?.children ?? [])].findIndex((li) => li.contains(target as Node))
    store.getState().setPassTool({ hover: rows[i]?.tool?.n })
  }
  const own = () => {
    scrolledAt.current = Date.now()
  }
  return (
    <>
      <ol
        ref={ref}
        id={listId}
        className={styles['opList']}
        aria-label={rows.some(isPassRow) ? m.passList : m.list}
        // a scrolling viewport; its rows are buttons, so Tab reaches the ones past its fold
        data-viewport={viewport ? '' : undefined}
        style={room === undefined ? undefined : { height: room.height }}
        onPointerOver={(e) => mark(e.target)}
        onPointerLeave={() => mark(null)}
        onFocus={(e) => mark(e.target)}
        onBlur={() => mark(null)}
        onWheel={own}
        onPointerDown={own}
        onKeyDown={own}
      >
        {rows.map((r) => children(r))}
      </ol>
      {scrolls && !(room?.all === true) ? (
        <span ref={buttonRef} className={styles['opShowAll']}>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={all}
            aria-controls={listId}
            onClick={() => setAll(!all)}
          >
            {all ? m.showFewer : m.showAll(rows.length)}
          </Button>
        </span>
      ) : null}
    </>
  )
}

/** A row's context menu: right-click, or Shift+F10 / the Menu key at the row. */
function RowContextMenu({
  label,
  items,
  children,
}: {
  label: string
  items: readonly MenuItem[]
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <ContextMenu label={label} items={items}>
      <div
        onKeyDown={(e) => {
          if (!isContextMenuKey(e)) return
          e.preventDefault()
          openContextMenu(e.currentTarget)
        }}
      >
        {children}
      </div>
    </ContextMenu>
  )
}

/** A row's button: status icon, label (and the stop line), tool number, status text. */
function OperationRow({
  row,
  pressed,
  hintId,
  onChoose,
}: {
  row: Row
  pressed: boolean
  hintId: string | undefined
  /** Absent: a record's operation without lines in this program (`aria-disabled`). */
  onChoose: (() => void) | undefined
}): React.JSX.Element {
  const { status, op: o } = row
  const made = madeBy(row)
  const text = statusText(row)
  const stop =
    row.stopLine !== undefined && (status === 'stopped' || status === 'completedStopped')
      ? m.stopLine(row.stopLine)
      : undefined
  const split = row.split
  return (
    <button
      type="button"
      className={styles['opRow']}
      data-status={status}
      data-cut={row.cut === true ? '' : undefined}
      data-pass-row={split === undefined ? undefined : ''}
      data-op-index={o?.index}
      aria-pressed={pressed}
      aria-current={status === 'running' ? 'step' : undefined}
      aria-label={rowName(row, text, stop, made)}
      aria-describedby={hintId}
      aria-disabled={onChoose === undefined ? true : undefined}
      onClick={onChoose}
    >
      {/* DF387: a space between the parts (no layout in a grid or flex box), so the text read out
          of the row is "Pocket 1 T1 Clearing", as its name begins (axe joins nodes without one) */}
      <StatusIcon status={status} cut={row.cut === true} />
      {split === undefined ? (
        <span className={styles['opLabel']}>
          {row.label}
          {stop === undefined ? null : ' '}
          {stop === undefined ? null : (
            <Tooltip content={stop} side="top">
              <span className={styles['opStopLine']} data-stop-line={row.stopLine}>
                {m.stopLineShort(row.stopLine!)}
              </span>
            </Tooltip>
          )}
        </span>
      ) : (
        // PW7: the operation and its tool on the first line; the pass (and the stop line) muted
        // and the status on the second (the status wraps under them when the row is narrow)
        <TruncatedText className={styles['opLabel']} full={row.label}>
          {split.name}
        </TruncatedText>
      )}{' '}
      {made === undefined ? (
        <span className={styles['opToolSlot']} />
      ) : (
        <Tooltip content={made.text} side="top">
          <span className={styles['opTool']} data-laser={row.laser === undefined ? undefined : ''}>
            {made.short}
          </span>
        </Tooltip>
      )}{' '}
      {split === undefined ? (
        <span className={styles['opStatus']}>{text}</span>
      ) : (
        <span className={styles['opSub']}>
          <span className={styles['opPass']}>
            <span data-op-pass="">{split.pass}</span>
            {stop === undefined ? null : (
              <Tooltip content={stop} side="top">
                <span data-stop-line={row.stopLine}>{` · ${m.stopLineShort(row.stopLine!)}`}</span>
              </Tooltip>
            )}
          </span>{' '}
          <span className={styles['opStatus']}>{text}</span>
        </span>
      )}
    </button>
  )
}

/**
 * A row's accessible name (UI audit 2026-12-08 #9, DF387; axe `label-content-name-mismatch`): the
 * text it shows, in its order ("Pocket 1 T1 Clearing 1 min"), then what the eye gets from the icon
 * and the tooltips: the status (unless the shown text says it), the stop line and the tool
 * ("…, Pending, Tool 1: Flat 6"; docs/conventions/ui.md#keyboard-and-focus).
 */
function rowName(
  row: Row,
  text: string,
  stop: string | undefined,
  made: { text: string; short: string } | undefined,
): string {
  const short = stop === undefined ? undefined : m.stopLineShort(row.stopLine!)
  const shown = (
    row.split === undefined
      ? [row.label, short, made?.short, text]
      : [row.split.name, made?.short, row.split.pass, short, text]
  ).filter((p): p is string => p !== undefined && p !== '')
  const status =
    row.cut === true
      ? m.cut
      : row.air === true && row.status === 'done'
        ? m.passed
        : m.statusLabel[row.status]
  return [
    shown.join(' '),
    ...(text.toLowerCase().includes(status.toLowerCase()) ? [] : [status]),
    ...(stop === undefined ? [] : [stop]),
    ...(made === undefined ? [] : [made.text]),
  ].join(', ')
}

/** A row's status text, right-aligned (docs/modes/run-operations.md#ui-sketch). */
function statusText(row: Row): string {
  if (row.cut === true) return m.cut
  switch (row.status) {
    case 'pending': {
      const seconds = row.op?.seconds ?? row.seconds
      return seconds === undefined ? '' : m.status.pending(seconds)
    }
    case 'running':
      return m.status.running(row.progress)
    case 'done':
      return row.air === true ? m.passed : m.status.done
    case 'changed':
      return m.status.changed
    case 'unfinished':
      return m.status.unfinished
    case 'stopped':
      return row.stopLine === undefined && row.progress === 0
        ? m.status.notKnown
        : m.status.stopped(row.progress)
    case 'completedStopped':
      return m.status.completedStopped
    case 'skipped':
      return m.status.skipped
  }
}

const STATUS_ICON = {
  done: 'check',
  changed: 'warning',
  running: 'play',
  unfinished: 'pause',
  pending: 'not-started',
  stopped: 'stopped',
  // done in the warning tone (CSS): its last 10 % may be the finishing pass
  completedStopped: 'check',
  skipped: 'skipped',
} as const satisfies Record<RowStatus, string>

function StatusIcon({
  status,
  cut = false,
}: {
  status: RowStatus
  cut?: boolean
}): React.JSX.Element {
  return <Icon name={cut ? STATUS_ICON.done : STATUS_ICON[status]} className={styles['opIcon']} />
}

type Levels = NonNullable<NonNullable<NonNullable<RunStatus['job']>['operation']>['levels']>
type Level = NonNullable<Levels['operation']>

/**
 * Hardening DF248: the card's levels under the pass: the plan operation (when it has several
 * passes) and the Clones copy ("Clones 1 · 12/48") or the design feature, each a row with its
 * name, bar, percentage and time left, right-aligned. Only the levels there are (DF1674), and no
 * name the card's own begins with: each fact once
 * (docs/modes/run-operations.md#levels-on-the-card-df248).
 */
function LevelRows({
  levels,
  pass,
}: {
  levels: Levels | undefined
  /** The card's own name. */
  pass: string
}): React.JSX.Element | null {
  const o = levels?.operation
  const f = levels?.feature
  if (o === undefined && f === undefined) return null
  const featureKind = f === undefined ? m.level.feature : m.level[f.kind]
  const featureName =
    f === undefined
      ? undefined
      : f.kind === 'copy' && f.n !== undefined && f.count !== undefined
        ? m.copyName(f.label, f.n, f.count)
        : f.label
  return (
    <dl className={styles['opLevels']} aria-label={m.levels}>
      {o === undefined ? null : (
        <LevelRow
          kind={m.level.operation}
          level={o}
          name={`${pass} · `.startsWith(`${o.label} · `) ? undefined : o.label}
        />
      )}
      {f === undefined ? null : <LevelRow kind={featureKind} level={f} name={featureName} />}
    </dl>
  )
}

function LevelRow({
  kind,
  level,
  name,
}: {
  kind: string
  level: Level
  name: string | undefined
}): React.JSX.Element {
  return (
    <div className={styles['opLevel']}>
      <dt>{kind}</dt>
      <dd className={styles['opLevelName']}>
        {name === undefined ? null : <TruncatedText>{name}</TruncatedText>}
      </dd>
      <dd className={styles['mono']}>{m.percent(level.progress)}</dd>
      <dd className={styles['mono']}>{m.levelLeft(level.secondsLeft)}</dd>
      {/* the bar under its row, the card's width */}
      <dd className={styles['opLevelBar']}>
        <Progress
          label={m.levelProgress(kind)}
          value={Math.round(level.progress * 1000)}
          max={1000}
          valueText={m.percent(level.progress)}
        />
      </dd>
    </div>
  )
}

/**
 * The phase under the card's progress. Inside the card's keyed body, so a new operation starts
 * with its own phase at once; the move role changes several times a second: held as the gCode
 * panel's header holds it.
 */
function PhaseText({ phase, hold }: { phase: string | undefined; hold: boolean }) {
  const shown = useDwell(phase, PHRASE_DWELL_MS, hold)
  return <span data-op-phase="">{shown ?? ''}</span>
}

/**
 * The card of the operation the executing line is in (between operations the next one), else of
 * where the run ended or stands. RL3: every line keeps its place whether or not it has content
 * (the tool, the phase and time left), so the card never
 * changes height and the sections below it never move (DF34).
 */
function OperationCard({
  program,
  model,
  focused,
  hintId,
  onChoose,
}: {
  program: RunProgram | undefined
  model: CardModel
  focused: boolean
  hintId: string
  onChoose: (() => void) | undefined
}): React.JSX.Element {
  const live = model.live
  const made = madeBy(model)
  const job = live?.job
  const now = live?.now
  const running = now?.phase === 'running'
  const line = job?.executing
  const role =
    running && line !== undefined && job?.phase === 'streaming'
      ? roleOfCode(program?.lineRoles?.[line - 1] ?? 0)
      : undefined
  const leadIn =
    program !== undefined &&
    program.sections[0]?.label === 'Lead-in' &&
    line !== undefined &&
    line < (program.sections[1]?.fromLine ?? 0)
  const phase =
    job === undefined
      ? undefined
      : job.phase === 'toolChange'
        ? m.phase.toolChange
        : job.phase === 'headChange'
          ? m.phase.headChange
          : job.phase === 'programPause'
            ? m.phase.programPause
            : job.phase === 'held'
              ? m.phase.held
              : role !== undefined
                ? runMessages.gcode.doing(role, undefined, job.airPass !== undefined)
                : leadIn
                  ? m.phase.leadIn
                  : running
                    ? undefined
                    : m.phase.next
  // announced once per operation (politely): the text changes only when the operation does
  const announced = running ? m.started(model.label) : ''
  const cutting = running && job?.phase === 'streaming'
  return (
    <section
      className={styles['opCard']}
      aria-label={m.card}
      data-phase={now?.phase ?? 'rest'}
      data-cutting={cutting ? '' : undefined}
    >
      {/* keyed: a new operation slides in */}
      <div key={model.key} className={styles['opCardBody']}>
        <div className={styles['opCardHead']}>
          <span>{model.head}</span>
          {model.percent === undefined ? null : (
            <span className={styles['mono']}>{model.percent}</span>
          )}
        </div>
        {onChoose === undefined ? (
          <p className={styles['opCardLabel']}>{model.label}</p>
        ) : (
          <button
            type="button"
            className={styles['opCardLabel']}
            data-op-index={model.op?.index}
            aria-pressed={focused}
            aria-describedby={hintId}
            onClick={onChoose}
          >
            {model.label}
          </button>
        )}
        {/* reserved: an operation without a tool keeps the line */}
        <p className={styles['opCardTool']}>
          {made === undefined ? null : withToolName(made.text, made.name)}
        </p>
        <Progress
          label={m.progress}
          value={Math.round(model.progress * 1000)}
          max={1000}
          valueText={m.percent(model.progress)}
        />
        <div className={styles['progressLine']}>
          {live === undefined ? (
            <span data-op-phase="">{model.note ?? ''}</span>
          ) : (
            <PhaseText phase={phase} hold={job?.phase === 'streaming'} />
          )}
          <span className={styles['mono']}>{now === undefined ? '' : m.left(now.secondsLeft)}</span>
        </div>
        {model.levelRows === true ? <LevelRows levels={now?.levels} pass={model.label} /> : null}
      </div>
      <p className={styles['srOnly']} role="status" aria-live="polite">
        {announced}
      </p>
    </section>
  )
}

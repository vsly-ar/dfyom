// Run mode's gCode panel under the 3D view (DF84): the program the run job streams, as a
// collapsible, resizable, virtualized list with a header row at each section start; the executing
// line (estimated in main from `Bf`, the acknowledged lines' planner blocks and the position)
// highlighted, the lines in the planner and the lines sent marked. A DFYOM program's lines carry
// their move role ("link", "ramp") and the header names the executing line's ("Ramping into
// pocket1"; hardening DF225 U1, from the export's line map), each phrase held for at least
// `PHRASE_DWELL_MS` so short moves do not make it flicker. "Follow" keeps the executing
// line in view; the user's own scroll turns it off. The program comes once per job from main
// (`window.dfyom.run.program`, renderer only, no agent tool). DF129 RC6: after an interrupted
// run, the lines where it stopped are marked (from the executing estimate to the acknowledged
// line, then the lines sent that may have run too) and scrolled into view.
// Doc: docs/modes/run.md#gcode-panel-df84, docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run-recovery.md#implementation-rc6, docs/plans/proposal-toolpath-ir.md#uses-of-roles
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { roleOfCode } from '../../../../core/post/program'
import { streamedLine } from '../../../../core/run/interruption'
import { resumePoints, scanProgram } from '../../../../core/run/recovery'
import type { RunProgram, RunStatus } from '../../../../core/run/service'
import { runMessages } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { ContextMenu, Icon, isContextMenuKey, openContextMenu } from '../../ui'
import {
  lineState,
  ProgramRows,
  scrollGeometry,
  scrollTopFor,
  sectionParts,
  visibleRows,
  type RunIndices,
} from './gcode-rows'
import { GCODE_HEIGHT_REM, useRun, useRunStore, type GcodePanelState } from './run-store'
import { useStartPreview } from './StartAt'
import { segmentGroupOfRole } from '../../viewport'
import styles from './Run.module.css'

const m = runMessages.gcode

/** Fixed row height (px) of the virtual list; the CSS row matches it. */
export const GCODE_ROW_PX = 20
/** Rows rendered beyond the visible ones on each side. */
export const GCODE_OVERSCAN = 20
/** The header row (rem); the collapsed panel is this tall. */
export const GCODE_HEADER_REM = 2
export const GCODE_MIN_REM = 6
/** The open panel's largest share of the viewport. */
export const GCODE_MAX_SHARE = 0.6

/**
 * The least time (ms) a streaming run's header phrase stays before it changes (DF225 U1
 * follow-up): the executing estimate can pass several short moves a second.
 */
export const PHRASE_DWELL_MS = 400

/**
 * `value`, but while `hold` a new value replaces the shown one only once the shown one has been
 * up for `ms`; the latest value then shows (the ones in between are skipped). Without `hold` a
 * change shows at once. Values compare with `Object.is`.
 */
export function useDwell<T>(value: T, ms: number, hold: boolean): T {
  const [shown, setShown] = useState(value)
  // when the shown value came up (the first on mount)
  const since = useRef(0)
  useLayoutEffect(() => {
    since.current = Date.now()
  }, [])
  useLayoutEffect(() => {
    if (Object.is(value, shown)) return
    const show = (): void => {
      since.current = Date.now()
      setShown(value)
    }
    const wait = since.current + ms - Date.now()
    if (!hold || wait <= 0) {
      show()
      return
    }
    const timer = setTimeout(show, wait)
    return () => clearTimeout(timer)
  }, [value, shown, ms, hold])
  return shown
}

/** Keys that scroll a focused list: pressing one ends Follow. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

/** The panel's height (rem) as the 3D view must leave it. */
export function gcodePanelRem(state: GcodePanelState): number {
  return state.open ? Math.max(GCODE_MIN_REM, state.height) : GCODE_HEADER_REM
}

/** Where the job is, from the status (undefined without a job of this program). */
export function runIndices(status: RunStatus, jobId: string | undefined): RunIndices | undefined {
  const job = status.job
  if (job === undefined || job.jobId !== jobId) return undefined
  return {
    acknowledged: job.line,
    sent: job.sent ?? job.line,
    executing: job.executing,
    finished: job.phase === 'done',
  }
}

/** DF129 RC6: an interrupted run's lines in the program shown: certainly reached, possibly sent. */
export interface InterruptedRange {
  readonly from: number
  readonly to: number
  readonly sent: number
}

/**
 * The interrupted run's range in `program` (the lines of the original program; a streamed
 * program that starts with a resume's lead-in is shifted past it), or undefined.
 */
export function interruptedRange(
  status: RunStatus,
  program: RunProgram | undefined,
): InterruptedRange | undefined {
  const i = status.lastRun?.interruption
  if (i === undefined || status.job !== undefined || program === undefined || i.executing < 1)
    return undefined
  const leadIn = program.sections[0]?.label === 'Lead-in' && program.sections[0].fromLine === 1
  const map = (l: number) => streamedLine(l, leadIn ? i.resumedRun : undefined)
  const from = map(i.executing)
  if (from === undefined) return undefined
  const to = map(Math.max(i.executing, i.acknowledged)) ?? from
  const sent = map(Math.max(i.executing, i.acknowledged, i.sent)) ?? to
  const n = program.lines.length
  return { from: Math.min(from, n), to: Math.min(to, n), sent: Math.min(sent, n) }
}

/** The connected panel: run store state, the program fetched from main once per job. */
export function GcodePanel({ insetRight = 0 }: { insetRight?: number }): React.JSX.Element {
  const { bridge } = useShell()
  const status = useRun((s) => s.status)
  const gcode = useRun((s) => s.gcode)
  const setGcode = useRun((s) => s.setGcode)
  const jobId = status.job?.jobId ?? status.lastRun?.jobId
  const program = useProgram(bridge.run.program, jobId)
  // DF93: a loaded gCode file shows its prepared lines while no run streams
  const file = useRun((s) => s.file)
  const filePrepared = file?.state === 'ready' ? file.prepared : undefined
  const fileProgram = useMemo(
    (): ProgramLoad | undefined =>
      filePrepared === undefined
        ? undefined
        : {
            state: 'ready',
            value: {
              jobId: '',
              lines: filePrepared.lines,
              sections: filePrepared.sections,
              operations: [],
            },
          },
    [filePrepared],
  )
  // DF129 RC3: the pre-flight's start line: the program it starts (a plan's from the check)
  const start = useStartPreview()
  const startLines = start?.lines
  const startSections = start?.sections
  const startProgram = useMemo(
    (): ProgramLoad | undefined =>
      startLines === undefined || startSections === undefined
        ? undefined
        : {
            state: 'ready',
            value: { jobId: '', lines: startLines, sections: startSections, operations: [] },
          },
    [startLines, startSections],
  )
  const store = useRunStore()
  const preflightOpen = useRun((s) => s.preflightOpen)
  const shown =
    startProgram ?? (status.job === undefined && fileProgram !== undefined ? fileProgram : program)
  // "Start from here…" on a loaded file's lines while no run streams (plans: the pre-flight)
  const startFromHere =
    filePrepared !== undefined && status.job === undefined && !preflightOpen
      ? (line: number) =>
          store.getState().startFromHere(line, resumePoints(scanProgram(filePrepared.lines)))
      : undefined
  // RC6: the interrupted run's lines, in its own program or in the loaded file it ran
  const lastFile = status.lastRun?.file
  const interrupted =
    startProgram !== undefined
      ? undefined
      : shown === program && program.value?.jobId === status.lastRun?.jobId
        ? interruptedRange(status, program.value)
        : shown === fileProgram && lastFile !== undefined && file?.path === lastFile.path
          ? interruptedRange(status, fileProgram.value)
          : undefined
  return (
    <GcodePanelView
      program={shown}
      {...(interrupted === undefined ? {} : { interrupted })}
      run={startProgram === undefined ? runIndices(status, program.value?.jobId) : undefined}
      state={gcode}
      onChange={setGcode}
      insetRight={insetRight}
      {...(start === undefined ? {} : { start: start.start })}
      {...(startFromHere === undefined ? {} : { onStartFromHere: startFromHere })}
    />
  )
}

type ProgramLoad =
  | { readonly state: 'none' | 'loading' | 'gone'; readonly value?: undefined }
  | { readonly state: 'ready'; readonly value: RunProgram }

/** Fetches job `jobId`'s program once; main keeps it from the start, so a miss is retried. */
function useProgram(
  fetch: (jobId: string) => Promise<RunProgram | null>,
  jobId: string | undefined,
): ProgramLoad {
  const [load, setLoad] = useState<{ jobId: string; load: ProgramLoad } | undefined>(undefined)
  useEffect(() => {
    if (jobId === undefined) return
    let live = true
    let tries = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const attempt = (): void => {
      void fetch(jobId).then(
        (p) => {
          if (!live) return
          if (p !== null) setLoad({ jobId, load: { state: 'ready', value: p } })
          else if (++tries < 5) timer = setTimeout(attempt, 400)
          else setLoad({ jobId, load: { state: 'gone' } })
        },
        () => live && setLoad({ jobId, load: { state: 'gone' } }),
      )
    }
    attempt()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [fetch, jobId])
  if (jobId === undefined) return { state: 'none' }
  return load?.jobId === jobId ? load.load : { state: 'loading' }
}

export interface GcodePanelViewProps {
  program: ProgramLoad
  run: RunIndices | undefined
  state: GcodePanelState
  onChange(patch: Partial<GcodePanelState>): void
  insetRight?: number
  /** DF129 RC3: the line a run starts at (before it): earlier lines skipped, this one marked. */
  start?: number
  /** DF129 RC3: "Start from here…" in a row's context menu; absent = not offered. */
  onStartFromHere?: (line: number) => void
  /** DF129 RC6: an interrupted run's lines (no run streams). */
  interrupted?: InterruptedRange
}

export function GcodePanelView({
  program,
  run,
  state,
  onChange,
  insetRight = 0,
  start,
  onStartFromHere,
  interrupted,
}: GcodePanelViewProps): React.JSX.Element {
  const bodyId = useId()
  const legendId = useId()
  const rootRef = useRef<HTMLElement>(null)
  const p = program.value
  const rows = useMemo(
    () => (p === undefined ? undefined : new ProgramRows(p.lines.length, p.sections)),
    [p],
  )
  const total = p?.lines.length ?? 0
  // a start line or a run take precedence over the interrupted run's range
  const stopped = start === undefined && run === undefined ? interrupted : undefined
  const current =
    start !== undefined
      ? start
      : stopped !== undefined
        ? stopped.from
        : run === undefined
          ? undefined
          : run.finished === true
            ? total
            : run.executing !== undefined && run.executing > 0
              ? run.executing
              : run.acknowledged > 0
                ? run.acknowledged
                : undefined
  const section = rows !== undefined && current !== undefined ? rows.sectionOf(current) : undefined
  // DF225 U1: while a run streams, the executing line's role names what the machine does
  const role =
    run !== undefined && run.finished !== true && current !== undefined && start === undefined
      ? roleOfCode(p?.lineRoles?.[current - 1] ?? 0)
      : undefined
  const parts = sectionParts(section)
  const phrase =
    role === undefined
      ? section
      : [m.doing(role, parts.op), parts.tool].filter((x) => x !== undefined).join(' · ')
  // held while a run streams; a start line, a stop or the end shows at once
  const streaming = run !== undefined && run.finished !== true && start === undefined
  const shownPhrase = useDwell(`${role ?? ''}\n${phrase ?? ''}`, PHRASE_DWELL_MS, streaming)
  const split = shownPhrase.indexOf('\n')
  const headingRole = shownPhrase.slice(0, split) || undefined
  const heading = shownPhrase.slice(split + 1) || undefined
  const heightRem = gcodePanelRem(state)
  // the 3D view ends above the panel (AppShell's `.viewportCanvas` reads the inset)
  useLayoutEffect(() => {
    const parent = rootRef.current?.parentElement
    if (parent === null || parent === undefined) return
    parent.style.setProperty('--viewport-inset-bottom', `${heightRem}rem`)
    return () => {
      parent.style.removeProperty('--viewport-inset-bottom')
    }
  }, [heightRem])
  // the viewport's height bounds the open panel's (60 %)
  const [parentPx, setParentPx] = useState(0)
  useLayoutEffect(() => {
    const parent = rootRef.current?.parentElement
    if (parent === null || parent === undefined) return
    const read = (): void => setParentPx(parent.clientHeight)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(parent)
    return () => ro.disconnect()
  }, [])
  return (
    <section
      ref={rootRef}
      className={styles['gcodePanel']}
      aria-label={m.region}
      data-open={state.open ? '' : undefined}
      style={{ height: `${heightRem}rem`, right: insetRight }}
    >
      {state.open ? (
        <ResizeHandle
          height={state.height}
          parentPx={parentPx}
          onHeight={(height) => onChange({ height })}
        />
      ) : null}
      <div className={styles['gcodeHeader']}>
        <button
          type="button"
          className={styles['gcodeDisclosure']}
          aria-expanded={state.open}
          aria-controls={state.open ? bodyId : undefined}
          onClick={() => onChange({ open: !state.open })}
        >
          <Icon name="chevron-down" className={styles['gcodeChevron']} />
          {m.title}
        </button>
        <span className={styles['gcodeSection']} data-role={headingRole}>
          {heading ?? ''}
        </span>
        {p !== undefined ? (
          <span className={styles['gcodeCount']}>
            {start !== undefined
              ? m.startLine(start)
              : stopped !== undefined
                ? m.interruptedAt(stopped.from, stopped.to)
                : current !== undefined && run !== undefined && run.finished !== true
                  ? m.line(current, total)
                  : m.lines(total)}
          </span>
        ) : null}
        {state.open ? (
          <button
            type="button"
            className={styles['gcodeFollow']}
            aria-pressed={state.follow}
            title={m.followHint}
            onClick={() => onChange({ follow: !state.follow })}
          >
            {m.follow}
          </button>
        ) : null}
      </div>
      {state.open ? (
        <div id={bodyId} className={styles['gcodeBody']}>
          {p !== undefined && rows !== undefined ? (
            <>
              <p id={legendId} className={styles['gcodeLegend']}>
                {start !== undefined
                  ? m.startLegend
                  : stopped !== undefined
                    ? m.interruptedLegend
                    : m.legend}
                {p.lineRoles !== undefined ? ` ${m.roleLegend}` : ''}
              </p>
              <ProgramList
                program={p}
                rows={rows}
                run={run}
                start={start}
                interrupted={stopped}
                follow={state.follow}
                legendId={legendId}
                onUserScroll={() => state.follow && onChange({ follow: false })}
                onStartFromHere={onStartFromHere}
              />
            </>
          ) : (
            <p className={styles['gcodeEmpty']}>
              {program.state === 'loading'
                ? m.loading
                : program.state === 'gone'
                  ? m.gone
                  : m.empty}
            </p>
          )}
        </div>
      ) : null}
    </section>
  )
}

/** The panel's top edge: drag or arrow keys to resize (rem, 6 to 60 % of the viewport). */
function ResizeHandle({
  height,
  parentPx,
  onHeight,
}: {
  height: number
  parentPx: number
  onHeight(height: number): void
}): React.JSX.Element {
  const remPx = (): number => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  const maxRem = parentPx > 0 ? Math.max(GCODE_MIN_REM, (parentPx * GCODE_MAX_SHARE) / remPx()) : 40
  const clamp = (h: number): number => Math.min(maxRem, Math.max(GCODE_MIN_REM, h))
  const drag = useRef<{ y: number; h: number } | undefined>(undefined)
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={m.resize}
      aria-valuenow={Math.round(height)}
      aria-valuemin={GCODE_MIN_REM}
      aria-valuemax={Math.round(maxRem)}
      tabIndex={0}
      className={styles['gcodeResize']}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture?.(e.pointerId)
        drag.current = { y: e.clientY, h: height }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (d !== undefined) onHeight(clamp(d.h + (d.y - e.clientY) / remPx()))
      }}
      onPointerUp={() => (drag.current = undefined)}
      onPointerCancel={() => (drag.current = undefined)}
      onKeyDown={(e) => {
        const to =
          e.key === 'ArrowUp'
            ? height + 1
            : e.key === 'ArrowDown'
              ? height - 1
              : e.key === 'Home'
                ? GCODE_MIN_REM
                : e.key === 'End'
                  ? maxRem
                  : undefined
        if (to === undefined) return
        e.preventDefault()
        onHeight(clamp(to))
      }}
      onDoubleClick={() => onHeight(clamp(GCODE_HEIGHT_REM))}
    />
  )
}

function ProgramList({
  program,
  rows,
  run,
  start,
  interrupted,
  follow,
  legendId,
  onUserScroll,
  onStartFromHere,
}: {
  program: RunProgram
  rows: ProgramRows
  run: RunIndices | undefined
  start: number | undefined
  interrupted: InterruptedRange | undefined
  follow: boolean
  legendId: string
  onUserScroll(): void
  onStartFromHere: ((line: number) => void) | undefined
}): React.JSX.Element {
  // the row a context menu was opened on (DF129 RC3)
  const [menuLine, setMenuLine] = useState<number | undefined>(undefined)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewPx, setViewPx] = useState(0)
  useLayoutEffect(() => {
    const el = scrollerRef.current
    if (el === null) return
    const read = (): void => setViewPx(el.clientHeight)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // jsdom and a first frame without layout: render a screenful
  const view = viewPx > 0 ? viewPx : 12 * GCODE_ROW_PX
  const { spacer } = scrollGeometry(rows.count, GCODE_ROW_PX, view)
  const { first, last, offset } = visibleRows(
    rows.count,
    GCODE_ROW_PX,
    view,
    scrollTop,
    GCODE_OVERSCAN,
  )
  const executing = run?.finished === true ? undefined : run?.executing
  const target =
    start ??
    interrupted?.from ??
    executing ??
    (run !== undefined && run.acknowledged > 0 ? run.acknowledged : 0)
  // a resumed run's lead-in (DF129 RC2: its own first section), muted until it runs
  const leadInEnd =
    program.sections[0]?.label === 'Lead-in' && program.sections[0].fromLine === 1
      ? (program.sections[1]?.fromLine ?? program.lines.length + 1)
      : 0
  const scrollTo = useCallback(
    (line: number) => {
      const el = scrollerRef.current
      if (el === null || line < 1) return
      const top = scrollTopFor(rows.rowOfLine(line), rows.count, GCODE_ROW_PX, view)
      if (Math.abs(el.scrollTop - top) >= 1) {
        el.scrollTop = top
        setScrollTop(top)
      }
    },
    [rows, view],
  )
  useLayoutEffect(() => {
    if (follow) scrollTo(target)
  }, [follow, target, scrollTo])
  const gutter = `${String(program.lines.length).length + 1}ch`
  const roles = program.lineRoles
  const items: React.JSX.Element[] = []
  for (let r = first; r <= last; r++) {
    const row = rows.row(r)
    const top = scrollTop + r * GCODE_ROW_PX - offset
    if (row.kind === 'section') {
      items.push(
        <div
          key={`s${r}`}
          role="listitem"
          aria-posinset={r + 1}
          aria-setsize={rows.count}
          className={styles['gcodeSectionRow']}
          style={{ top }}
        >
          {row.label}
        </div>,
      )
      continue
    }
    const state =
      start !== undefined
        ? row.line < start
          ? 'skipped'
          : row.line === start
            ? 'start'
            : 'pending'
        : interrupted !== undefined
          ? row.line < interrupted.from
            ? 'done'
            : row.line <= interrupted.to
              ? 'interrupted'
              : row.line <= interrupted.sent
                ? 'sent'
                : 'pending'
          : lineState(row.line, run)
    items.push(
      <div
        key={`l${row.line}`}
        role="listitem"
        aria-posinset={r + 1}
        aria-setsize={rows.count}
        aria-current={
          state === 'executing'
            ? 'step'
            : state === 'start' || (state === 'interrupted' && row.line === interrupted?.from)
              ? 'location'
              : undefined
        }
        data-state={state}
        data-line={row.line}
        data-lead-in={row.line < leadInEnd ? '' : undefined}
        className={styles['gcodeRow']}
        style={{ top }}
      >
        <span className={styles['gcodeNumber']} style={{ width: gutter }}>
          {row.line}
        </span>
        <span className={styles['gcodeMark']} aria-hidden="true" />
        {roles !== undefined ? <RoleMark code={roles[row.line - 1] ?? 0} /> : null}
        <span className={styles['gcodeText']}>{program.lines[row.line - 1]}</span>
      </div>,
    )
  }
  const list = (
    <div
      ref={scrollerRef}
      role="list"
      aria-label={m.list}
      aria-describedby={legendId}
      {...(onStartFromHere === undefined ? {} : { 'aria-keyshortcuts': 'Shift+F10' })}
      tabIndex={0}
      className={styles['gcodeList']}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onWheel={onUserScroll}
      onTouchStart={onUserScroll}
      onPointerDown={(e) => {
        // the scroll bar belongs to the list element itself; rows are its descendants
        if (e.target === e.currentTarget) onUserScroll()
      }}
      onContextMenu={(e) => {
        const row = (e.target as Element).closest?.('[data-line]')
        setMenuLine(
          row === null || row === undefined ? undefined : Number(row.getAttribute('data-line')),
        )
      }}
      onKeyDown={(e) => {
        if (SCROLL_KEYS.has(e.key)) onUserScroll()
        // Shift+F10 / the Menu key: the menu for the first line in view (DF129 RC3)
        if (onStartFromHere !== undefined && isContextMenuKey(e)) {
          e.preventDefault()
          const first = rows.row(Math.min(rows.count - 1, Math.ceil(offset / GCODE_ROW_PX)))
          const el = e.currentTarget.querySelector(
            first.kind === 'line' ? `[data-line="${first.line}"]` : '[data-line]',
          )
          if (el !== null) openContextMenu(el)
        }
      }}
    >
      <div className={styles['gcodeSpacer']} style={{ height: spacer }}>
        {items}
      </div>
    </div>
  )
  if (onStartFromHere === undefined) return list
  return (
    <ContextMenu
      label={menuLine === undefined ? m.list : m.rowMenu(menuLine)}
      items={[
        {
          label: m.startFromHere,
          disabled: menuLine === undefined,
          onSelect: () => {
            if (menuLine !== undefined) onStartFromHere(menuLine)
          },
        },
      ]}
    >
      {list}
    </ContextMenu>
  )
}

/** DF225 U1: a line's move role after its number, with its colour group's line sample. */
function RoleMark({ code }: { code: number }): React.JSX.Element {
  const role = roleOfCode(code)
  return (
    <span
      className={styles['gcodeRole']}
      data-group={role === undefined ? undefined : segmentGroupOfRole(role)}
    >
      {role === undefined ? '' : m.role[role]}
    </span>
  )
}

// Hardening DF226 RO2: the operations in the Run group against the fake bridge: the program's
// operations from `run.program` (fetched again once the status is timed), the current-operation
// card (count, label, the tool in bold, progress, time left, phase), the list's statuses and the
// collapse of done rows, a row's click (the gCode panel's line, the 3D focus), axe. RO3: the rows
// from the run's operation record (stopped with its line, completed (stopped), skipped). RO5: a
// stopped row's "Resume from where it stopped…" (button and menu), from its start without a line.
// Doc: docs/modes/run-operations.md#implementation-ro2, #implementation-ro3, #implementation-ro5
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { RunOperation } from '../../../../core/run/operations'
import { closedStatus, type RunProgram, type RunStatus } from '../../../../core/run/service'
import type { RecordEntry } from '../../../../core/run/operation-record'
import { duration } from '../../messages/run'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runStoreOf } from './run-store'
import { RunOperations } from './RunOperations'

const OPS: RunOperation[] = [
  {
    index: 0,
    id: 'face',
    label: 'Facing 1',
    tool: { n: 1, name: 'Flat 6' },
    first: 2,
    last: 10,
    seconds: 60,
  },
  {
    index: 1,
    id: 'p1',
    label: 'Pocket 1',
    tool: { n: 1, name: 'Flat 6' },
    first: 11,
    last: 20,
    seconds: 120,
  },
  {
    index: 2,
    id: 'p2',
    label: 'Pocket 2',
    tool: { n: 2, name: 'Flat 3' },
    first: 21,
    last: 30,
    seconds: 300,
  },
  {
    index: 3,
    id: 'd1',
    label: 'Drill 1',
    tool: { n: 3, name: 'Drill 3' },
    first: 31,
    last: 40,
    seconds: 20,
  },
  {
    index: 4,
    id: 'd2',
    label: 'Drill 2',
    tool: { n: 3, name: 'Drill 3' },
    first: 41,
    last: 50,
    seconds: 30,
  },
  {
    index: 5,
    id: 'pr',
    label: 'Profile 1',
    tool: { n: 2, name: 'Flat 3' },
    first: 51,
    last: 60,
    seconds: 200,
  },
]

const program = (withOps: boolean): RunProgram => ({
  jobId: 'run-1',
  lines: Array.from({ length: 61 }, (_, i) => `G1 X${i}`),
  sections: [],
  operations: [],
  ...(withOps ? { runOperations: OPS } : {}),
})

function job(over: Partial<NonNullable<RunStatus['job']>> = {}): RunStatus {
  return {
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 1 },
    state: 'Run',
    homed: true,
    job: {
      jobId: 'run-1',
      phase: 'streaming',
      line: 26,
      startedAt: '2026-12-05T10:00:00Z',
      elapsedSeconds: 200,
      ...over,
    },
  } as RunStatus
}

async function renderOps() {
  const bridge = createFakeBridge()
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <RunOperations />
    </ShellProvider>,
  )
  const emit = (s: RunStatus) => act(() => bridge.emitRunStatus(s))
  return { ...r, bridge, emit, store: runStoreOf(bridge) }
}

describe('Run: operations in the Run group (DF226 RO2)', () => {
  it('fetches the operations once the status is timed and shows the card and the list', async () => {
    const t = await renderOps()
    // main has not timed the program yet: no operations
    t.bridge.setRunProgram(program(false))
    t.emit(job({ executing: 25 }))
    await waitFor(() => expect(t.store.getState().program?.load.state).toBe('ready'))
    expect(screen.queryByRole('list', { name: 'Operations' })).toBeNull()
    // timed: fetched again, now with the operations
    t.bridge.setRunProgram(program(true))
    const operation = {
      index: 2,
      id: 'p2',
      label: 'Pocket 2',
      tool: { n: 2, name: 'Flat 3' },
      phase: 'running' as const,
      progress: 0.623,
      secondsLeft: 185,
    }
    t.emit(job({ executing: 25, operation, secondsLeft: 600 }))
    const list = await screen.findByRole('list', { name: 'Operations' })
    const card = within(list).getByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Operation 3 of 6')
    expect(card).toHaveTextContent('62 %')
    expect(card).toHaveTextContent('Tool 2: Flat 3')
    expect(within(card).getByText('Flat 3').tagName).toBe('STRONG')
    expect(card).toHaveTextContent('About 3 min left')
    expect(within(card).getByRole('progressbar', { name: 'Operation progress' })).toHaveAttribute(
      'aria-valuetext',
      '62 %',
    )
    expect(card).toHaveAttribute('data-cutting')
    // done above the card, pending below with their estimated times
    const rows = within(list).getAllByRole('button', { name: /^[^,]+, (Done|Pending)/ })
    expect(rows.map((b) => b.getAttribute('data-status'))).toEqual([
      'done',
      'done',
      'pending',
      'pending',
      'pending',
    ])
    expect(rows[0]).toHaveTextContent('Done')
    expect(rows[2]).toHaveTextContent('Drill 1T3< 1 min')
    expect(rows[2]).toHaveAccessibleName('Drill 1, Pending, < 1 min, Tool 3: Drill 3')
    expect(rows[4]).toHaveTextContent(`Profile 1T2${duration(200)}`)
    // announced once per operation
    expect(within(card).getByRole('status')).toHaveTextContent('Pocket 2 started')
    await expectNoAxeViolations(list)
  })

  it('between operations the card shows the next one; a tool-change wait names its phase', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram(program(true))
    t.emit(
      job({
        phase: 'toolChange',
        executing: 20,
        toolChange: { n: 2, name: 'Flat 3' },
        operation: {
          index: 1,
          id: 'p1',
          label: 'Pocket 1',
          tool: { n: 1, name: 'Flat 6' },
          phase: 'running',
          progress: 1,
          secondsLeft: 0,
        },
        secondsLeft: 500,
      }),
    )
    const card = await screen.findByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Changing tool')
    expect(card).not.toHaveAttribute('data-cutting')
    t.emit(
      job({
        executing: 20,
        operation: {
          index: 2,
          id: 'p2',
          label: 'Pocket 2',
          tool: { n: 2, name: 'Flat 3' },
          phase: 'next',
          progress: 0,
          secondsLeft: 300,
        },
        secondsLeft: 500,
      }),
    )
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Current operation' })).toHaveTextContent(
        'Up next',
      ),
    )
    const now = screen.getByRole('region', { name: 'Current operation' })
    expect(now).toHaveTextContent('Pocket 2')
    expect(now).toHaveTextContent('Moving to it')
    expect(now).not.toHaveTextContent('Operation 3 of 6')
  })

  it('collapses more than three done rows into "n done"; expands and hides again', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram(program(true))
    t.emit(
      job({
        executing: 52,
        operation: {
          index: 5,
          id: 'pr',
          label: 'Profile 1',
          tool: { n: 2, name: 'Flat 3' },
          phase: 'running',
          progress: 0.1,
          secondsLeft: 180,
        },
        secondsLeft: 180,
      }),
    )
    const list = await screen.findByRole('list', { name: 'Operations' })
    const more = within(list).getByRole('button', { name: '5 done' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(within(list).queryByRole('button', { name: /Facing 1/ })).toBeNull()
    await t.user.click(more)
    expect(within(list).getByRole('button', { name: /Facing 1, Done/ })).toBeInTheDocument()
    await t.user.click(within(list).getByRole('button', { name: 'Hide done' }))
    expect(within(list).getByRole('button', { name: '5 done' })).toBeInTheDocument()
  })

  it("a row's click reveals its first line in the gCode panel and focuses its toolpath; again: back", async () => {
    const t = await renderOps()
    t.bridge.setRunProgram(program(true))
    t.emit(job({ executing: 5, secondsLeft: 700 }))
    const row = await screen.findByRole('button', { name: /Pocket 2, Pending/ })
    await t.user.click(row)
    const s = t.store.getState()
    expect(s.focusedOperation).toEqual({ jobId: 'run-1', index: 2, id: 'p2' })
    expect(s.gcodeReveal?.line).toBe(21)
    expect(s.gcode).toEqual({ follow: false })
    // DF228 RL1: the dock shows the gCode tab (a user's action)
    expect(s.dockReveal).toEqual({ tab: 'gcode', seq: 1 })
    expect(row).toHaveAttribute('aria-pressed', 'true')
    await t.user.click(row)
    expect(t.store.getState().focusedOperation).toBeUndefined()
    expect(row).toHaveAttribute('aria-pressed', 'false')
  })

  it('after the run: all done when it finished; the one it ended in is not finished after a stop', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram(program(true))
    t.emit(job({ executing: 25, secondsLeft: 600 }))
    await screen.findByRole('list', { name: 'Operations' })
    t.store.setState({ ended: { jobId: 'run-1', kind: 'stopped' } })
    t.emit({ ...closedStatus(), lastRun: { jobId: 'run-1', outcome: 'stopped' } } as RunStatus)
    const row = await screen.findByRole('button', { name: /Pocket 2, Not finished/ })
    expect(row).toHaveAttribute('data-status', 'unfinished')
    expect(screen.queryByRole('region', { name: 'Current operation' })).toBeNull()
    t.store.setState({
      ended: {
        jobId: 'run-1',
        kind: 'done',
        summary: { lines: 61, elapsedSeconds: 900 },
      } as never,
    })
    expect(await screen.findByRole('button', { name: '6 done' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Pending|Not finished/ })).toBeNull()
  })

  it('RO3: after a stop the record says stopped (with its line), completed (stopped), skipped', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram(program(true))
    t.emit(job({ executing: 25, secondsLeft: 600 }))
    await screen.findByRole('list', { name: 'Operations' })
    const entry = (i: number, over: object) => ({
      index: i,
      id: OPS[i]!.id!,
      label: OPS[i]!.label,
      tool: OPS[i]!.tool!,
      status: 'pending' as const,
      progress: 0,
      jobId: 'run-1',
      ...over,
    })
    const operationRecord = {
      key: 'plan:p:s:h',
      jobId: 'run-1',
      operations: [
        entry(0, { status: 'done', progress: 1 }),
        entry(1, { status: 'completedStopped', progress: 0.94, stopLine: 19, stoppedBy: 'user' }),
        entry(2, { status: 'stopped', progress: 0.62, stopLine: 4705, stoppedBy: 'user' }),
        entry(3, { status: 'skipped' }),
        entry(4, {}),
        entry(5, {}),
      ],
    }
    t.store.setState({ ended: { jobId: 'run-1', kind: 'stopped' } })
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped' },
      operationRecord,
    } as RunStatus)
    const stopped = await screen.findByRole('button', { name: /^Pocket 2, Stopped/ })
    expect(stopped).toHaveAttribute('data-status', 'stopped')
    expect(stopped).toHaveTextContent('62 % · stopped')
    expect(stopped).toHaveTextContent('Line 4,705')
    expect(stopped).toHaveAccessibleName(/Stopped at line 4,705/)
    const completed = screen.getByRole('button', { name: /^Pocket 1, Completed \(stopped\)/ })
    expect(completed).toHaveTextContent('Line 19')
    expect(screen.getByRole('button', { name: /^Drill 1, Skipped/ })).toHaveAttribute(
      'data-status',
      'skipped',
    )
    expect(screen.getByRole('button', { name: /^Drill 2, Pending/ })).toHaveTextContent(
      duration(30),
    )
    await expectNoAxeViolations(t.container)
    // the record of another job (a new run starting) is not this program's: back to the lines
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped' },
      operationRecord: { ...operationRecord, jobId: 'run-2' },
    } as RunStatus)
    expect(await screen.findByRole('button', { name: /^Pocket 2, Not finished/ })).toBeVisible()
  })

  it('RO3: a re-entry lists the record’s earlier operations, without lines to show', async () => {
    const t = await renderOps()
    // the program streams Pocket 2 on; Facing 1 and Pocket 1 come from the record
    t.bridge.setRunProgram({ ...program(true), runOperations: OPS.slice(2) })
    const operationRecord = {
      key: 'plan:p:s:h',
      jobId: 'run-1',
      operations: OPS.map((o, i) => ({
        index: i,
        id: o.id!,
        label: o.label,
        status: i === 0 ? ('done' as const) : i === 1 ? ('stopped' as const) : ('pending' as const),
        progress: i === 0 ? 1 : i === 1 ? 0.5 : 0,
        ...(i === 1 ? { stopLine: 15, stoppedBy: 'skip' as const } : {}),
      })),
    }
    t.emit({ ...job({ executing: 22, secondsLeft: 600 }), operationRecord } as RunStatus)
    const earlier = await screen.findByRole('button', { name: /^Pocket 1, Stopped/ })
    expect(earlier).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getAllByRole('listitem')).toHaveLength(6)
  })

  it('RO5: stopped rows resume from where they stopped once no job runs; no stop line: from the start', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram(program(true))
    const entry = (i: number, over: object) => ({
      index: i,
      id: OPS[i]!.id!,
      label: OPS[i]!.label,
      tool: OPS[i]!.tool!,
      status: 'done' as const,
      progress: 1,
      jobId: 'run-1',
      ...over,
    })
    const stopped = entry(2, {
      status: 'stopped',
      progress: 0.62,
      stopLine: 26,
      first: 21,
      last: 30,
    })
    const operationRecord = {
      key: 'plan:p:s:h',
      jobId: 'run-1',
      programHash: 'hash-1',
      operations: [
        entry(0, {}),
        entry(1, { status: 'completedStopped', progress: 0.94, stopLine: 19, first: 11, last: 20 }),
        stopped,
        entry(3, {}),
        entry(4, {}),
        entry(5, {}),
      ],
    }
    // while the run streams: no resume entry
    t.emit({ ...job({ executing: 25, secondsLeft: 600 }), operationRecord } as RunStatus)
    await screen.findByRole('list', { name: 'Operations' })
    expect(screen.queryByRole('button', { name: /from where it stopped/ })).toBeNull()
    t.store.setState({ ended: { jobId: 'run-1', kind: 'stopped' } })
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped' },
      operationRecord,
    } as RunStatus)
    const resume = await screen.findByRole('button', {
      name: 'Resume Pocket 2 from where it stopped…',
    })
    expect(
      screen.getByRole('button', { name: 'Resume Pocket 1 from where it stopped…' }),
    ).toBeVisible()
    // done rows have none
    expect(screen.getAllByRole('button', { name: /^Resume / })).toHaveLength(2)
    await expectNoAxeViolations(t.container)
    await act(async () => resume.click())
    // the pre-flight with the stop line to place, the record's program to compare; every later
    // operation is done: Stop after by default
    expect(t.store.getState()).toMatchObject({
      preflightOpen: true,
      planId: 'p',
      setupId: 's',
      startHash: 'hash-1',
      stopAfter: true,
      stopResume: { index: 2, label: 'Pocket 2', stopLine: 26, first: 21, last: 30, placed: false },
    })
    // the store places it at the point at or before the stop line inside the operation
    act(() =>
      t.store.getState().placeStopResume([
        { line: 11, kind: 'operation' },
        { line: 21, kind: 'operation' },
        { line: 24, kind: 'pass' },
        { line: 28, kind: 'pass' },
      ]),
    )
    expect(t.store.getState().startAt).toEqual({ kind: 'point', line: 24, snappedFrom: 26 })
    act(() => t.store.getState().setPreflightOpen(false))
    expect(t.store.getState().stopResume).toBeUndefined()
    // the row's context menu has the same entry
    const row = screen.getByRole('button', { name: /^Pocket 2, Stopped/ })
    fireEvent.contextMenu(row)
    await t.user.click(
      await screen.findByRole('menuitem', { name: 'Resume from where it stopped…' }),
    )
    expect(t.store.getState().stopResume?.index).toBe(2)
    act(() => t.store.getState().setPreflightOpen(false))
    // M5's gap: no stop line (a re-entry before any full run): from the operation's start
    const { stopLine: _s, ...noLine } = stopped as RecordEntry
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped' },
      operationRecord: {
        ...operationRecord,
        operations: operationRecord.operations.map((e) => (e.index === 2 ? noLine : e)),
      },
    } as RunStatus)
    const fromStart = await screen.findByRole('button', {
      name: 'Resume Pocket 2 from its start… (where it stopped is not known)',
    })
    await act(async () => fromStart.click())
    expect(t.store.getState()).toMatchObject({
      preflightOpen: true,
      resumeFrom: 'p2',
      stopResume: undefined,
    })
  })

  it('RO5: a file’s stopped row resumes only while that file is shown', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram({ ...program(true), runOperations: OPS.map(({ id: _i, ...o }) => o) })
    const operationRecord = {
      key: 'file:/cam/a.nc:abc',
      jobId: 'run-1',
      operations: OPS.map((o, i) => ({
        index: i,
        label: o.label,
        status: i === 2 ? ('stopped' as const) : ('pending' as const),
        progress: i === 2 ? 0.5 : 0,
        ...(i === 2 ? { stopLine: 25, first: 21, last: 30, stoppedBy: 'user' as const } : {}),
      })),
    }
    t.store.setState({ ended: { jobId: 'run-1', kind: 'stopped' } })
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped' },
      operationRecord,
    } as RunStatus)
    await screen.findByRole('button', { name: /^Pocket 2, Stopped/ })
    expect(screen.queryByRole('button', { name: /from where it stopped/ })).toBeNull()
    act(() =>
      t.store.setState({
        file: {
          state: 'ready',
          path: '/cam/a.nc',
          name: 'a.nc',
          prepared: { lines: [], sections: [], refusalCount: 0, refusals: [], warnings: [] },
        } as never,
      }),
    )
    expect(
      await screen.findByRole('button', { name: 'Resume Pocket 2 from where it stopped…' }),
    ).toBeVisible()
  })

  it('a program of one operation shows neither card nor list', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram({ ...program(true), runOperations: [OPS[0]!] })
    t.emit(job({ executing: 5, secondsLeft: 60 }))
    await waitFor(() => expect(t.store.getState().program?.load.state).toBe('ready'))
    expect(screen.queryByRole('list', { name: 'Operations' })).toBeNull()
  })
})

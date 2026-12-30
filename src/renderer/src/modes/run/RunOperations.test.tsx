// Hardening DF226 RO2: the operations in the Run group against the fake bridge: the program's
// operations from `run.program` (fetched again once the status is timed), the current-operation
// card (count, label, the tool in bold, progress, time left, phase), the list's statuses and the
// collapse of done rows, a row's click (the gCode panel's line, the 3D focus), axe. RO3: the rows
// from the run's operation record (stopped with its line, completed (stopped), skipped). RO5: a
// stopped row's "Resume from where it stopped…" (button and menu), from its start without a line.
// DF228 RL3: the card above the list keeps its box after the run (where it ended), every row in
// the list (the current one too) in a viewport of five rows that scrolls to the current one, "Show
// all", short skip reasons with the sentence as description, the run of another setup not shown.
// Doc: docs/modes/run-operations.md#implementation-ro2, #implementation-ro3, #implementation-ro5,
// docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { analyseGcodeFile } from '../../../../core/run/gcode-file-analysis'
import type { RunOperation } from '../../../../core/run/operations'
import { closedStatus, type RunProgram, type RunStatus } from '../../../../core/run/service'
import type { RecordEntry } from '../../../../core/run/operation-record'
import { duration } from '../../messages/run'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runStoreOf } from './run-store'
import { RunOperations, type RunOperationsProps } from './RunOperations'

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

/** The navigator's plan and setup: the record keys' (`plan:p:s:…`) unless a test says otherwise. */
async function renderOps(props: RunOperationsProps = { planId: 'p', setupId: 's' }) {
  const bridge = createFakeBridge()
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <RunOperations {...props} />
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
    // RL3: the card above the list, the current row in the list in the accent
    const card = screen.getByRole('region', { name: 'Current operation' })
    expect(list).not.toContainElement(card)
    expect(within(list).getByRole('button', { name: /^Pocket 2 .*62 %, Running/ })).toHaveAttribute(
      'aria-current',
      'step',
    )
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
    const rows = within(list).getAllByRole('button', { name: /^[^,]+ (Done|.+, Pending)/ })
    expect(rows.map((b) => b.getAttribute('data-status'))).toEqual([
      'done',
      'done',
      'pending',
      'pending',
      'pending',
    ])
    expect(rows[0]).toHaveTextContent('Done')
    expect(rows[2]).toHaveTextContent('Drill 1 T3 < 1 min')
    expect(rows[2]).toHaveAccessibleName('Drill 1 T3 < 1 min, Pending, Tool 3: Drill 3')
    expect(rows[4]).toHaveTextContent(`Profile 1 T2 ${duration(200)}`)
    // announced once per operation
    expect(within(card).getByRole('status')).toHaveTextContent('Pocket 2 started')
    await expectNoAxeViolations(t.container)
  })

  it('DF234: a laser mark names the laser in the card and the row, not the tool beside it', async () => {
    const t = await renderOps()
    const { tool: _tool, ...mark } = { ...OPS[5]!, label: 'Witness mark 1', laser: 'IR 2 W' }
    t.bridge.setRunProgram({ ...program(false), runOperations: [...OPS.slice(0, 5), mark] })
    const { index, id, label, laser } = mark
    t.emit(
      job({
        phase: 'headChange',
        executing: 50,
        operation: { index, id: id!, label, laser, phase: 'next', progress: 0, secondsLeft: 20 },
        secondsLeft: 20,
      }),
    )
    const card = await screen.findByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Laser: IR 2 W')
    expect(within(card).getByText('IR 2 W').tagName).toBe('STRONG')
    expect(card).not.toHaveTextContent('Tool')
    const row = screen.getByRole('button', { name: /^Witness mark 1 .*, Pending/ })
    expect(row).toHaveAccessibleName(/, Laser: IR 2 W$/)
    expect(row).toHaveTextContent('IR 2 W')
    expect(row).not.toHaveTextContent('T2')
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

  it('RL3: more than five rows scroll inside a viewport to the current row; Show all lifts it', async () => {
    const scrolled: number[] = []
    // jsdom has no element scrolling
    const had = 'scrollTo' in HTMLElement.prototype
    if (!had) HTMLElement.prototype.scrollTo = () => undefined
    const scrollTo = vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (
      this: HTMLElement,
      o?: ScrollToOptions | number,
    ) {
      if (typeof o === 'object') scrolled.push(o.top ?? 0)
    })
    try {
      const t = await renderOps()
      t.bridge.setRunProgram(program(true))
      const at = (index: number, label: string) =>
        job({
          executing: OPS[index]!.first + 1,
          operation: {
            index,
            id: OPS[index]!.id!,
            label,
            tool: OPS[index]!.tool!,
            phase: 'running',
            progress: 0.1,
            secondsLeft: 180,
          },
          secondsLeft: 180,
        })
      t.emit(at(2, 'Pocket 2'))
      const list = await screen.findByRole('list', { name: 'Operations' })
      expect(list).toHaveAttribute('data-viewport')
      // every row is in the list (no "n done" collapse): it scrolls instead
      expect(within(list).getAllByRole('listitem')).toHaveLength(6)
      await waitFor(() => expect(scrollTo).toHaveBeenCalled())
      const calls = scrollTo.mock.calls.length
      // the next operation: scrolled again, inside the list only
      t.emit(at(5, 'Profile 1'))
      await waitFor(() => expect(scrollTo.mock.calls.length).toBeGreaterThan(calls))
      expect(scrollTo.mock.contexts.every((c) => c === list)).toBe(true)
      const all = screen.getByRole('button', { name: 'Show all 6' })
      expect(all).toHaveAttribute('aria-expanded', 'false')
      expect(all).toHaveAttribute('aria-controls', list.id)
      await t.user.click(all)
      expect(list).not.toHaveAttribute('data-viewport')
      const fewer = screen.getByRole('button', { name: 'Show fewer' })
      expect(fewer).toHaveAttribute('aria-expanded', 'true')
      await expectNoAxeViolations(t.container)
      await t.user.click(fewer)
      expect(list).toHaveAttribute('data-viewport')
      expect(scrolled.length).toBeGreaterThan(0)
    } finally {
      scrollTo.mockRestore()
      if (!had) delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo
    }
  })

  it('RL3: five rows or fewer are no viewport and have no Show all', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram({ ...program(true), runOperations: OPS.slice(0, 5) })
    t.emit(job({ executing: 25, secondsLeft: 600 }))
    const list = await screen.findByRole('list', { name: 'Operations' })
    expect(list).not.toHaveAttribute('data-viewport')
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })

  it("a row's click reveals its first line in the gCode panel and focuses its toolpath; again: back", async () => {
    const t = await renderOps()
    t.bridge.setRunProgram(program(true))
    t.emit(job({ executing: 5, secondsLeft: 700 }))
    const row = await screen.findByRole('button', { name: /^Pocket 2 .*, Pending/ })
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
    const row = await screen.findByRole('button', { name: /^Pocket 2 .*Not finished/ })
    expect(row).toHaveAttribute('data-status', 'unfinished')
    // RL3: the card keeps its box, on the operation the run ended in
    const card = screen.getByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Not finished')
    expect(card).toHaveTextContent('Pocket 2')
    expect(card).toHaveAttribute('data-phase', 'rest')
    t.store.setState({
      ended: {
        jobId: 'run-1',
        kind: 'done',
        summary: { lines: 61, elapsedSeconds: 900 },
      } as never,
    })
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: / Done(,|$)/ })).toHaveLength(6),
    )
    expect(screen.queryByRole('button', { name: /Pending|Not finished/ })).toBeNull()
    expect(screen.getByRole('region', { name: 'Current operation' })).toHaveTextContent('Profile 1')
  })

  it('DF1629: a finished operation the plan cuts otherwise now is not done', async () => {
    const doc = { plans: {} } as RunOperationsProps['doc']
    const t = await renderOps({ planId: 'p', setupId: 's', doc })
    const asked: unknown[] = []
    t.bridge.handle('run.operations.changed', (args) => {
      asked.push(args)
      return { ok: true, value: { operationIds: ['p1', 'p2'] }, revision: 0 }
    })
    t.bridge.setRunProgram(program(true))
    t.emit(job({ executing: 25, secondsLeft: 600 }))
    await screen.findByRole('list', { name: 'Operations' })
    const moves = { path: 'a', served: 'a', from: 'a' }
    const entry = (i: number, over: object) => ({
      index: i,
      id: OPS[i]!.id!,
      label: OPS[i]!.label,
      status: 'done' as const,
      progress: 1,
      jobId: 'run-1',
      moves,
      ...over,
    })
    t.store.setState({ ended: { jobId: 'run-1', kind: 'stopped' } })
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped' },
      operationRecord: {
        key: 'plan:p:s:h',
        jobId: 'run-1',
        plan: { planId: 'p', setupId: 's' },
        operations: [
          entry(0, {}),
          entry(1, {}),
          entry(2, { status: 'stopped', progress: 0.62, stopLine: 25 }),
        ],
      },
    } as RunStatus)
    const row = await screen.findByRole('button', { name: /^Pocket 1 .*Changed/ })
    expect(row).toHaveAttribute('data-status', 'changed')
    expect(row).not.toHaveTextContent('Done')
    expect(screen.getByRole('button', { name: /^Facing 1 .*Done/ })).toBeVisible()
    // it stopped there: that is said
    expect(screen.getByRole('button', { name: /^Pocket 2 .*stopped/ })).toBeVisible()
    expect(asked).toEqual([{ planId: 'p', setupId: 's' }])
    await expectNoAxeViolations(t.container)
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
    const stopped = await screen.findByRole('button', { name: /^Pocket 2 .*· stopped,/ })
    expect(stopped).toHaveAttribute('data-status', 'stopped')
    expect(stopped).toHaveTextContent('62 % · stopped')
    expect(stopped).toHaveTextContent('Line 4,705')
    expect(stopped).toHaveAccessibleName(/Stopped at line 4,705/)
    // RL3: the card on where it stopped, with its line
    const card = screen.getByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Stopped')
    expect(card).toHaveTextContent('Line 4,705')
    const completed = screen.getByRole('button', { name: /^Pocket 1 .*Completed \(stopped\)/ })
    expect(completed).toHaveTextContent('Line 19')
    expect(screen.getByRole('button', { name: /^Drill 1 .*Skipped/ })).toHaveAttribute(
      'data-status',
      'skipped',
    )
    expect(screen.getByRole('button', { name: /^Drill 2 .*, Pending/ })).toHaveTextContent(
      duration(30),
    )
    await expectNoAxeViolations(t.container)
    // the record of another job (a new run starting) is not this program's: back to the lines
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped' },
      operationRecord: { ...operationRecord, jobId: 'run-2' },
    } as RunStatus)
    expect(await screen.findByRole('button', { name: /^Pocket 2 .*Not finished/ })).toBeVisible()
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
        ...(i === 1 ? { stopLine: 15, stoppedBy: 'user' as const } : {}),
      })),
    }
    t.emit({ ...job({ executing: 22, secondsLeft: 600 }), operationRecord } as RunStatus)
    const earlier = await screen.findByRole('button', { name: /^Pocket 1 .*· stopped,/ })
    expect(earlier).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getAllByRole('listitem')).toHaveLength(6)
  })

  // alpha UXR12: after a restart the program comes from its kept copy, without timed operations
  it('a run stopped before the app was closed shows its record and resumes (UXR12)', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram(program(false))
    const entry = (i: number, over: object) => ({
      index: i,
      id: OPS[i]!.id!,
      label: OPS[i]!.label,
      status: 'pending' as const,
      progress: 0,
      jobId: 'run-1',
      ...over,
    })
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', planId: 'p', setupId: 's', outcome: 'stopped' },
      operationRecord: {
        key: 'plan:p:s:h',
        jobId: 'run-1',
        operations: [
          entry(0, { status: 'done', progress: 1 }),
          entry(1, { status: 'stopped', progress: 0.62, stopLine: 19, stoppedBy: 'user' }),
          entry(2, {}),
        ],
      },
    } as RunStatus)
    const row = await screen.findByRole('button', { name: /^Pocket 1 .*· stopped,/ })
    expect(row).toHaveTextContent('62 % · stopped')
    await t.user.click(
      screen.getByRole('button', { name: 'Resume Pocket 1 from where it stopped…' }),
    )
    expect(t.store.getState().stopResume).toBeDefined()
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
    const row = screen.getByRole('button', { name: /^Pocket 2 .*· stopped,/ })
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
    const t = await renderOps({})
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
    await screen.findByRole('button', { name: /^Pocket 2 .*· stopped,/ })
    expect(screen.queryByRole('button', { name: /from where it stopped/ })).toBeNull()
    act(() =>
      t.store.setState({
        file: {
          state: 'ready',
          path: '/cam/a.nc',
          name: 'a.nc',
          ...analyseGcodeFile(''),
        },
      }),
    )
    expect(
      await screen.findByRole('button', { name: 'Resume Pocket 2 from where it stopped…' }),
    ).toBeVisible()
  })

  it('RL3: the last run of another setup is not shown; a run streaming always is', async () => {
    const t = await renderOps({ planId: 'p', setupId: 'other' })
    t.bridge.setRunProgram(program(true))
    t.emit(job({ executing: 25, secondsLeft: 600 }))
    // streaming: shown whichever setup the navigator names
    await screen.findByRole('list', { name: 'Operations' })
    t.store.setState({ ended: { jobId: 'run-1', kind: 'stopped' } })
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped', planId: 'p', setupId: 's' },
    } as RunStatus)
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Operations' })).toBeNull())
  })

  it('RL3: a loaded file shows its operations before a run, all pending; a row shows its lines', async () => {
    const t = await renderOps({})
    const lines = [
      '(Contour1)',
      '(DFYOM TOOL CHANGE 1: Flat 6)',
      'M0',
      'G0 X0 Y0',
      'G1 X10 F600',
      '(Contour2)',
      '(DFYOM TOOL CHANGE 2: Flat 3)',
      'M0',
      'G0 X0 Y0',
      'G1 X20 F600',
    ]
    act(() =>
      t.store.setState({
        file: {
          state: 'ready',
          path: '/cam/b.nc',
          name: 'b.nc',
          ...analyseGcodeFile(lines.join('\n')),
        },
      }),
    )
    const list = await screen.findByRole('list', { name: 'Operations' })
    const rows = within(list).getAllByRole('button')
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['pending', 'pending'])
    expect(rows[0]).toHaveAccessibleName('Contour1 T1, Pending, Tool 1: Flat 6')
    expect(screen.queryByRole('region', { name: 'Current operation' })).toBeNull()
    await t.user.click(rows[1]!)
    // the file's operation starts at its tool change
    expect(t.store.getState().gcodeReveal?.line).toBe(7)
    await expectNoAxeViolations(t.container)
  })

  it('PW7: a plan program’s rows are its passes, completed (stopped) per pass', async () => {
    const t = await renderOps()
    // the pocket roughed, the drilling, then the pocket's walls (passes apart)
    const passes: RunOperation[] = [
      {
        ...OPS[1]!,
        index: 0,
        passId: 'p1.clear',
        label: 'Pocket 1 · Clearing',
        first: 2,
        last: 20,
      },
      { ...OPS[3]!, index: 2, passId: 'd1.drill', first: 21, last: 40 },
      { ...OPS[1]!, index: 1, passId: 'p1.walls', label: 'Pocket 1 · Walls', first: 41, last: 60 },
    ]
    t.bridge.setRunProgram({ ...program(false), runOperations: passes })
    const operation = {
      index: 1,
      id: 'p1',
      passId: 'p1.walls',
      label: 'Pocket 1 · Walls',
      tool: { n: 1, name: 'Flat 6' },
      phase: 'running' as const,
      progress: 0.5,
      secondsLeft: 60,
    }
    t.emit(job({ executing: 50, operation, secondsLeft: 60 }))
    const list = await screen.findByRole('list', { name: 'Passes' })
    expect(
      within(list)
        .getAllByRole('button')
        .map((b) => b.getAttribute('data-status')),
    ).toEqual(['done', 'done', 'running'])
    // a pass of an operation of several passes: the operation, then the pass under it; the
    // drilling (its operation's only pass) keeps one line
    const rows = within(list).getAllByRole('button')
    expect(rows.map((b) => b.hasAttribute('data-pass-row'))).toEqual([true, false, true])
    expect(rows[2]!.querySelector('[data-op-pass]')).toHaveTextContent(/^Walls$/)
    expect(rows[2]).toHaveTextContent(/^Pocket 1 T1 Walls/)
    expect(rows[1]).toHaveTextContent(/^Drill 1/)
    const card = screen.getByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Pass 3 of 3')
    expect(card).toHaveTextContent('Pocket 1 · Walls')
    // stopped above 90 % in the walls: that pass is completed (stopped), the roughing done
    const entry = (o: RunOperation, over: object) => ({
      index: o.index,
      id: o.id!,
      passId: o.passId!,
      label: o.label,
      tool: o.tool!,
      status: 'done' as const,
      progress: 1,
      jobId: 'run-1',
      ...over,
    })
    t.store.setState({ ended: { jobId: 'run-1', kind: 'stopped' } })
    t.emit({
      ...closedStatus(),
      lastRun: { jobId: 'run-1', outcome: 'stopped' },
      operationRecord: {
        key: 'plan:p:s:h',
        jobId: 'run-1',
        operations: [
          entry(passes[0]!, {}),
          entry(passes[2]!, { status: 'completedStopped', progress: 0.95, stopLine: 59 }),
          entry(passes[1]!, {}),
        ],
      },
    } as RunStatus)
    const walls = await screen.findByRole('button', { name: /^Pocket 1 T\d+ Walls .*Completed/ })
    // the stop line beside the pass's name, the status on the operation's line
    expect(walls.querySelector('[data-stop-line="59"]')!.parentElement).toHaveTextContent(
      'Walls · Line 59',
    )
    expect(walls).toHaveTextContent('Completed (stopped)')
    expect(screen.getByRole('button', { name: /^Pocket 1 T\d+ Clearing Done/ })).toBeVisible()
    await expectNoAxeViolations(t.container)
  })

  it('DF247: a clone group’s passes cut in turns: the card follows the executing line’s pass', async () => {
    const t = await renderOps()
    const tool = { n: 1, name: 'wexme 1/4" 1F' }
    const passes: RunOperation[] = [
      {
        index: 0,
        id: 'p1',
        passId: 'p1.clear',
        label: 'Pocket 1 × 48 · Clearing',
        tool,
        first: 2,
        last: 50,
        spans: [
          [2, 20],
          [31, 50],
        ],
        seconds: 600,
      },
      {
        index: 1,
        id: 'p1',
        passId: 'p1.walls',
        label: 'Pocket 1 × 48 · Walls',
        tool,
        first: 21,
        last: 60,
        spans: [
          [21, 30],
          [51, 60],
        ],
        seconds: 40,
      },
    ]
    t.bridge.setRunProgram({ ...program(false), runOperations: passes })
    const now = (passId: string, progress: number, phase: 'running' | 'next' = 'running') => ({
      index: passId === 'p1.clear' ? 0 : 1,
      id: 'p1',
      passId,
      label: passId === 'p1.clear' ? passes[0]!.label : passes[1]!.label,
      tool,
      phase,
      progress,
      secondsLeft: 100,
    })
    t.emit(job({ executing: 10, operation: now('p1.clear', 0.25), secondsLeft: 500 }))
    const list = await screen.findByRole('list', { name: 'Passes' })
    const card = screen.getByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Pass 1 of 2')
    expect(card).toHaveTextContent('Pocket 1 × 48 · Clearing')
    expect(card).toHaveTextContent('25 %')
    // in the first pocket's walls: Walls is current, Clearing started (never pending)
    t.emit(job({ executing: 25, operation: now('p1.walls', 0.15), secondsLeft: 400 }))
    await waitFor(() => expect(card).toHaveTextContent('Pass 2 of 2'))
    expect(card).toHaveTextContent('Pocket 1 × 48 · Walls')
    expect(
      within(list)
        .getAllByRole('button')
        .map((b) => b.getAttribute('data-status')),
    ).toEqual(['running', 'running'])
    // a pass that has started is never "Up next", even between its spans
    t.emit(job({ executing: 25, operation: now('p1.clear', 0.4, 'next'), secondsLeft: 400 }))
    await waitFor(() => expect(card).toHaveTextContent('Pass 1 of 2'))
    expect(card).not.toHaveTextContent('Up next')
  })

  it('DF248: the card shows its levels: the operation over its passes, the copy, each with its bar', async () => {
    const t = await renderOps()
    const passes: RunOperation[] = [
      {
        index: 0,
        id: 'p1',
        passId: 'p1.clear',
        label: 'Pocket 1 × 48 · Clearing',
        first: 2,
        last: 50,
        seconds: 600,
      },
      {
        index: 1,
        id: 'p1',
        passId: 'p1.walls',
        label: 'Pocket 1 × 48 · Walls',
        first: 51,
        last: 60,
        seconds: 40,
      },
    ]
    t.bridge.setRunProgram({ ...program(false), runOperations: passes })
    const operation = {
      index: 1,
      id: 'p1',
      passId: 'p1.walls',
      label: passes[1]!.label,
      phase: 'running' as const,
      progress: 0.5,
      secondsLeft: 20,
    }
    // before main has the levels: no empty rows
    t.emit(job({ executing: 55, operation, secondsLeft: 20 }))
    const card = await screen.findByRole('region', { name: 'Current operation' })
    expect(card.querySelector('[aria-label="Levels"]')).toBeNull()
    expect(within(card).queryByRole('progressbar', { name: 'Operation level progress' })).toBeNull()
    t.emit(
      job({
        executing: 55,
        operation: {
          ...operation,
          levels: {
            operation: { label: 'Pocket 1 × 48', progress: 0.97, secondsLeft: 20 },
            feature: {
              kind: 'copy',
              label: 'Pocket 1 clones',
              n: 12,
              count: 48,
              progress: 0.4,
              secondsLeft: 8,
            },
          },
        },
        secondsLeft: 20,
      }),
    )
    const levels = await waitFor(() => {
      const el = card.querySelector<HTMLElement>('[aria-label="Levels"]')
      expect(el).not.toBeNull()
      return el!
    })
    // the operation's name is in the pass's already
    expect(levels).not.toHaveTextContent('Pocket 1 × 48')
    expect(levels).toHaveTextContent('Copy12/48 · Pocket 1 clones')
    expect(levels).toHaveTextContent('97 %')
    expect(levels).toHaveTextContent('40 %')
    expect(
      within(card).getByRole('progressbar', { name: 'Operation level progress' }),
    ).toHaveAttribute('aria-valuenow', '970')
    expect(within(card).getByRole('progressbar', { name: 'Copy level progress' })).toHaveAttribute(
      'aria-valuenow',
      '400',
    )
    await expectNoAxeViolations(card)
  })

  it('a program of one operation shows neither card nor list', async () => {
    const t = await renderOps()
    t.bridge.setRunProgram({ ...program(true), runOperations: [OPS[0]!] })
    t.emit(job({ executing: 5, secondsLeft: 60 }))
    await waitFor(() => expect(t.store.getState().program?.load.state).toBe('ready'))
    expect(screen.queryByRole('list', { name: 'Operations' })).toBeNull()
  })
})

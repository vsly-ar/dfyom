// Hardening DF226 RO4: "Stop and start next" against the fake bridge: the button under the card
// and its disabled reasons (the last operation, a wait, between operations), the confirmation
// (the 90 % rule's mark with the stop line, the tool line, "Wait at the tool first" for the same
// tool, the next operation's check gating the primary), the sequence (run.job.skip, job.abort, an
// Idle and homed machine, then run.job.start { from, keepTool? }), nothing started without a
// standstill, in an alarm or after Stop, a file's start at a line after the lead-in; axe.
// Doc: docs/modes/run-operations.md#stop-this-operation-and-start-the-next, #implementation-ro4
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunOperation } from '../../../../core/run/operations'
import type { OperationRecord } from '../../../../core/run/operation-record'
import { closedStatus, type RunProgram, type RunStatus } from '../../../../core/run/service'
import { analyseGcodeFile } from '../../../../core/run/gcode-file-analysis'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runStoreOf } from './run-store'
import { RunOperations } from './RunOperations'
import { SkipDialog } from './RunSkip'
import { skipOffer, stopAndStartNextFlag, stopStatus } from './run-skip'

const op = (index: number, id: string, label: string, n: number, name: string): RunOperation => ({
  index,
  id,
  label,
  tool: { n, name },
  first: index * 10 + 2,
  last: index * 10 + 11,
  seconds: 60,
})

const OPS: RunOperation[] = [
  op(0, 'face', 'Facing 1', 1, 'Flat 6'),
  op(1, 'p1', 'Pocket 1', 1, 'Flat 6'),
  op(2, 'p2', 'Pocket 2', 2, 'Flat 3'),
]

const PROGRAM: RunProgram = {
  jobId: 'run-1',
  lines: Array.from({ length: 40 }, (_, i) => `G1 X${i}`),
  sections: [],
  operations: [],
  runOperations: OPS,
}

const PLAN = {
  planId: 'plan-1',
  planName: 'Plan',
  setupId: 'setup-1',
  setupName: 'Top',
  setup: 1,
  setups: 1,
}

function record(running: number, line: number): OperationRecord {
  return {
    key: 'plan:plan-1:setup-1:h',
    jobId: 'run-1',
    operations: OPS.map((o) => ({
      index: o.index,
      id: o.id!,
      label: o.label,
      tool: o.tool!,
      status: o.index < running ? 'done' : o.index === running ? 'running' : 'pending',
      progress: o.index < running ? 1 : 0,
      first: o.first,
      last: o.last,
      ...(o.index === running ? { stopLine: line, jobId: 'run-1' } : {}),
    })),
  }
}

/** The run streaming operation `index` at `progress`. */
function status(
  index: number,
  progress: number,
  over: Partial<NonNullable<RunStatus['job']>> = {},
): RunStatus {
  const o = OPS[index]!
  const line = o.first + 3
  return {
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 1 },
    state: 'Run',
    homed: true,
    job: {
      jobId: 'run-1',
      phase: 'streaming',
      line,
      executing: line,
      startedAt: '2026-12-05T10:00:00Z',
      elapsedSeconds: 100,
      plan: PLAN,
      secondsLeft: 300,
      operation: {
        index,
        id: o.id!,
        label: o.label,
        tool: o.tool!,
        phase: 'running',
        progress,
        secondsLeft: 40,
      },
      ...over,
    },
    operationRecord: record(index, line),
  } as RunStatus
}

const idle = (over: Partial<RunStatus> = {}): RunStatus =>
  ({
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 1 },
    state: 'Idle',
    homed: true,
    ...over,
  }) as RunStatus

async function renderSkip() {
  const bridge = createFakeBridge()
  const shell = createShell(bridge)
  bridge.setRunProgram(PROGRAM)
  const findings: { current: unknown[] } = { current: [] }
  bridge.handle('run.job.check', () => ({
    ok: true,
    value: { findings: findings.current },
    revision: 0,
  }))
  bridge.handle('run.job.skip', () => ({ ok: true, value: {}, revision: 0 }))
  bridge.handle('job.abort', () => ({ ok: true, value: {}, revision: 0 }))
  bridge.handle('run.job.start', () => ({ ok: true, value: { jobId: 'run-2' }, revision: 0 }))
  bridge.handle('job.get', () => ({
    ok: true,
    value: { jobId: 'run-2', name: 'run.job.start', state: 'running', startRevision: 0 },
    revision: 0,
  }))
  const r = renderUi(
    <ShellProvider shell={shell}>
      <RunOperations />
      <SkipDialog />
    </ShellProvider>,
  )
  const store = runStoreOf(bridge)
  act(() => store.setState({ planId: 'plan-1' }))
  const emit = (s: RunStatus) => act(() => bridge.emitRunStatus(s))
  const button = () => screen.findByRole('button', { name: 'Stop and start next' })
  const called = (name: string) => bridge.calls.filter((c) => c.name === name)
  return { ...r, bridge, store, emit, button, findings, called }
}

// DF693: off in the app; its tests switch it on
beforeEach(() => {
  stopAndStartNextFlag.on = true
})
afterEach(() => {
  stopAndStartNextFlag.on = false
})

describe('Run: Stop and start next is off (DF693)', () => {
  it('the card has no button and no place for it, and nothing opens the dialog', async () => {
    const t = await renderSkip()
    t.emit(status(0, 0.5))
    const offer = skipOffer({
      program: PROGRAM,
      job: status(0, 0.5).job,
      record: undefined,
      file: undefined,
    })
    if (offer.kind !== 'ready') throw new Error('expected an offer')
    await t.button()
    t.unmount()
    stopAndStartNextFlag.on = false
    const off = await renderSkip()
    off.emit(status(0, 0.5))
    const card = await screen.findByRole('region', { name: 'Current operation' })
    expect(within(card).queryByText('Stop and start next')).toBeNull()
    expect(card.querySelector('[data-reserved]')).toBeNull()
    await act(() => off.store.getState().openSkip(offer.target))
    expect(off.store.getState().skip).toBeUndefined()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Run: Stop and start next (DF226 RO4)', () => {
  it('marks by the 90 % rule', () => {
    expect(stopStatus(0)).toBe('skipped')
    expect(stopStatus(0.62)).toBe('stopped')
    expect(stopStatus(0.9)).toBe('stopped')
    expect(stopStatus(0.901)).toBe('completedStopped')
  })

  it('is disabled with its reason at the last operation, at a wait and between operations', async () => {
    const t = await renderSkip()
    t.emit(status(2, 0.5))
    expect(await t.button()).toBeDisabled()
    expect(screen.getByText('This is the last operation: use Stop.')).toBeInTheDocument()
    t.emit(status(1, 0.5, { phase: 'toolChange' }))
    await waitFor(() =>
      expect(screen.getByText('The run waits for you: continue or use Stop.')).toBeInTheDocument(),
    )
    expect(await t.button()).toBeDisabled()
    const between = status(1, 0)
    between.job!.operation = { ...between.job!.operation!, phase: 'next' }
    t.emit(between)
    await waitFor(() =>
      expect(screen.getByText('No operation is cutting yet: use Stop.')).toBeInTheDocument(),
    )
    // a program of one operation, or no run: no button
    expect(
      skipOffer({
        program: { ...PROGRAM, runOperations: [OPS[0]!] },
        job: status(0, 0.5).job,
        record: undefined,
        file: undefined,
      }).kind,
    ).toBe('none')
    // a re-entry at the last operation: its program holds one, the record all three
    const last = status(2, 0.5)
    expect(
      skipOffer({
        program: { ...PROGRAM, runOperations: [OPS[2]!] },
        job: last.job,
        record: last.operationRecord,
        file: undefined,
      }),
    ).toEqual({ kind: 'disabled', reason: 'This is the last operation: use Stop.' })
  })

  it('DF247: passes cut in turns never skip to each other; the next is the row after both', () => {
    const tool = { n: 1, name: 'Flat 6' }
    const clear: RunOperation = {
      index: 0,
      id: 'p1',
      passId: 'p1.clear',
      label: 'Pocket 1 × 2 · Clearing',
      tool,
      first: 2,
      last: 15,
      spans: [
        [2, 5],
        [11, 15],
      ],
      seconds: 60,
    }
    const walls: RunOperation = {
      ...clear,
      index: 1,
      passId: 'p1.walls',
      label: 'Pocket 1 × 2 · Walls',
      first: 6,
      last: 20,
      spans: [
        [6, 10],
        [16, 20],
      ],
    }
    const drill: RunOperation = { ...OPS[2]!, index: 2, passId: 'd1.drill', first: 21, last: 30 }
    const offer = (ops: RunOperation[]) => {
      const s = status(0, 0.3)
      const job = { ...s.job!, executing: 12, operation: { ...s.job!.operation!, index: 0 } }
      return skipOffer({
        program: { ...PROGRAM, runOperations: ops },
        job,
        record: undefined,
        file: undefined,
      })
    }
    expect(offer([clear, walls])).toEqual({
      kind: 'disabled',
      reason: 'Its passes are cut in turns with the next: use Stop.',
    })
    const ready = offer([clear, walls, drill])
    expect(ready.kind === 'ready' && ready.target.next.id).toBe('d1.drill')
  })

  it('confirms with what happens and the check, then stops and starts the next operation (another tool)', async () => {
    const t = await renderSkip()
    t.emit(status(1, 0.62))
    const button = await t.button()
    expect(button).toBeEnabled()
    await userEvent.click(button)
    const dialog = await screen.findByRole('dialog', { name: 'Stop Pocket 1 and start Pocket 2?' })
    const steps = within(dialog).getAllByRole('listitem')
    expect(steps[0]).toHaveTextContent(
      'Pocket 1 stops at once and is marked stopped at 62 % (line 15 is remembered).',
    )
    expect(steps[1]).toHaveTextContent('rises straight up out of the cut')
    expect(steps[2]).toHaveTextContent('The run waits at the tool change for Tool 2: Flat 3.')
    expect(within(steps[2]!).getByText('Flat 3').tagName).toBe('STRONG')
    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    expect(t.called('run.job.check')[0]?.args).toEqual({
      planId: 'plan-1',
      setupId: 'setup-1',
      from: 'p2',
      // DF694: the piece the run still cuts
      piece: 'same',
    })
    const confirm = within(dialog).getByRole('button', { name: 'Stop and start Pocket 2' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await expectNoAxeViolations(dialog)
    await userEvent.click(confirm)
    await waitFor(() => expect(t.called('job.abort')).toHaveLength(1))
    expect(t.called('run.job.skip')[0]?.args).toEqual({ jobId: 'run-1' })
    // nothing starts before the job ended and the machine stands Idle and homed
    expect(t.called('run.job.start')).toHaveLength(0)
    t.emit(idle())
    await waitFor(() => expect(t.called('run.job.start')).toHaveLength(1))
    expect(t.called('run.job.start')[0]?.args).toEqual({
      planId: 'plan-1',
      setupId: 'setup-1',
      from: 'p2',
      piece: 'same',
      // UXR2: the marked operations were answered for when the stopped run started
      markedCut: true,
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('the same tool: no wait unless "Wait at the tool first" is ticked (keepTool)', async () => {
    const t = await renderSkip()
    t.emit(status(0, 0.95))
    await userEvent.click(await t.button())
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('marked completed (stopped) at 95 %')
    expect(dialog).toHaveTextContent('Tool 1: Flat 6 stays in the spindle: no tool change.')
    const confirm = within(dialog).getByRole('button', { name: 'Stop and start Pocket 1' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await userEvent.click(confirm)
    t.emit(idle())
    await waitFor(() => expect(t.called('run.job.start')).toHaveLength(1))
    expect(t.called('run.job.start')[0]?.args).toMatchObject({ from: 'p1', keepTool: true })
    // again with the box ticked: the run waits at the tool as M5 does
    t.emit(status(0, 0.5))
    await userEvent.click(await t.button())
    const again = await screen.findByRole('dialog')
    await userEvent.click(within(again).getByRole('checkbox', { name: 'Wait at the tool first' }))
    const confirm2 = within(again).getByRole('button', { name: 'Stop and start Pocket 1' })
    await waitFor(() => expect(confirm2).toBeEnabled())
    await userEvent.click(confirm2)
    t.emit(idle())
    await waitFor(() => expect(t.called('run.job.start')).toHaveLength(2))
    expect(t.called('run.job.start')[1]?.args).not.toHaveProperty('keepTool')
  })

  it('a finding of the check disables the primary', async () => {
    const t = await renderSkip()
    t.findings.current = [
      { rule: 'softLimit', params: { axis: 'x', min: -900, max: 10, travel: 800 } },
    ]
    t.emit(status(1, 0.5))
    await userEvent.click(await t.button())
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(dialog).toHaveTextContent('X'))
    expect(within(dialog).getByRole('button', { name: 'Stop and start Pocket 2' })).toBeDisabled()
  })

  it('no standstill (reset in motion, not homed): nothing starts and the dialog says why', async () => {
    const t = await renderSkip()
    t.emit(status(1, 0.5))
    await userEvent.click(await t.button())
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Stop and start Pocket 2' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await userEvent.click(confirm)
    await waitFor(() => expect(t.called('job.abort')).toHaveLength(1))
    t.emit(idle({ state: 'Alarm', homed: false }))
    expect(
      await within(dialog).findByText(/did not come to a standstill, so nothing was started/),
    ).toBeInTheDocument()
    expect(t.called('run.job.start')).toHaveLength(0)
    // "Resume from…" opens the pre-flight on the next operation
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resume from…' }))
    expect(t.store.getState()).toMatchObject({
      preflightOpen: true,
      resumeFrom: 'p2',
      skip: undefined,
    })
  })

  it('an alarm on a homed machine (a limit during the stop): nothing starts', async () => {
    const t = await renderSkip()
    t.emit(status(1, 0.5))
    await userEvent.click(await t.button())
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Stop and start Pocket 2' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await userEvent.click(confirm)
    await waitFor(() => expect(t.called('job.abort')).toHaveLength(1))
    t.emit(idle({ state: 'Alarm' }))
    expect(await within(dialog).findByText(/in alarm, so nothing was started/)).toBeInTheDocument()
    expect(t.called('run.job.start')).toHaveLength(0)
  })

  it('Stop during the sequence cancels it: nothing starts after the stop', async () => {
    const t = await renderSkip()
    t.emit(status(1, 0.5))
    await userEvent.click(await t.button())
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Stop and start Pocket 2' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await userEvent.click(confirm)
    await waitFor(() => expect(t.called('job.abort')).toHaveLength(1))
    await act(() => t.store.getState().stop())
    t.emit(idle())
    await new Promise((r) => setTimeout(r, 50))
    expect(t.called('run.job.start')).toHaveLength(0)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a file: the next operation at its first resume point, after the lead-in the check made', async () => {
    const t = await renderSkip()
    const text = [
      'G90 G21',
      '(DFYOM TOOL CHANGE 1: Flat 6)',
      'G0 Z5',
      'G0 X0 Y0',
      'G1 Z-1 F100',
      'G1 X10',
      'G0 Z5',
      '(DFYOM TOOL CHANGE 2: Flat 3)',
      'M0',
      'G0 X20 Y0',
      'G1 Z-1 F100',
      'G1 X30',
      'G0 Z5',
      'M30',
    ].join('\n')
    const analysis = analyseGcodeFile(text)
    act(() =>
      t.store.setState({ file: { state: 'ready', path: '/f.nc', name: 'f.nc', ...analysis } }),
    )
    t.bridge.handle('run.job.check', () => ({
      ok: true,
      value: {
        findings: [],
        resume: { fromLine: 11, programHash: 'abc', leadIn: ['G0 Z5', 'M0'], findings: [] },
      },
      revision: 0,
    }))
    const ops: RunOperation[] = [
      {
        index: 0,
        label: 'Tool 1: Flat 6',
        tool: { n: 1, name: 'Flat 6' },
        first: 2,
        last: 7,
        seconds: 9,
      },
      {
        index: 1,
        label: 'Tool 2: Flat 3',
        tool: { n: 2, name: 'Flat 3' },
        first: 8,
        last: 14,
        seconds: 9,
      },
    ]
    t.bridge.setRunProgram({ ...PROGRAM, lines: analysis.prepared.lines, runOperations: ops })
    const s = status(0, 0.5, { file: { name: 'f.nc', path: '/f.nc' } })
    s.job!.operation = { ...s.job!.operation!, label: ops[0]!.label, tool: ops[0]!.tool! }
    delete (s.job as { plan?: unknown }).plan
    delete (s as { operationRecord?: unknown }).operationRecord
    t.emit(s)
    await userEvent.click(await t.button())
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('The run waits at the tool for Tool 2: Flat 3')
    const fromLine = (t.called('run.job.check')[0]?.args as { fromLine: number }).fromLine
    expect(t.called('run.job.check')[0]?.args).toEqual({ file: '/f.nc', fromLine })
    expect(fromLine).toBeGreaterThanOrEqual(8)
    const confirm = within(dialog).getByRole('button', { name: /^Stop and start Tool 2/ })
    await waitFor(() => expect(confirm).toBeEnabled())
    await userEvent.click(confirm)
    t.emit(idle())
    await waitFor(() => expect(t.called('run.job.start')).toHaveLength(1))
    expect(t.called('run.job.start')[0]?.args).toEqual({
      file: '/f.nc',
      fromLine: 11,
      programHash: 'abc',
    })
  })
})

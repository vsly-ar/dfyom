// Hardening DF1674 RS2. Doc: docs/modes/run-layout.md#run-states-df1674
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { layoutDelay, RUN_PANELS, RUN_VIEWS, runView, type RunView } from './run-view'

const PHASES = [
  'streaming',
  'held',
  'programPause',
  'toolChange',
  'headChange',
  'stopping',
  'done',
  'failed',
  'stopped',
] as const
const STATES = ['Idle', 'Run', 'Jog', 'Home', 'Hold:0', 'Hold:1', 'Door:1', 'Alarm'] as const

const open = (state: string, phase?: (typeof PHASES)[number]): RunStatus => ({
  ...closedStatus(),
  connection: { state: 'open', target: 'serial', timeScale: 1 },
  state,
  homed: true,
  ...(phase === undefined
    ? {}
    : {
        job: {
          jobId: 'run-1',
          phase,
          line: 1,
          startedAt: '2026-11-20T10:00:00Z',
          elapsedSeconds: 1,
        } as unknown as NonNullable<RunStatus['job']>,
      }),
})

let view: RunView = 'idle'
vi.mock('./settled-status', () => ({ useSettledStatus: () => STATUS[view] }))
vi.mock('./run-store', () => ({
  useRun: (f: (s: unknown) => unknown) =>
    f({ setupChange: undefined, probeJobId: undefined, ended: undefined }),
}))
const STATUS: Partial<Record<RunView, RunStatus>> = {
  idle: open('Idle'),
  active: open('Run', 'streaming'),
  paused: open('Hold:0', 'held'),
  toolChange: open('Run', 'toolChange'),
  stopping: open('Hold:0', 'stopping'),
  alarm: open('Alarm'),
  disconnected: closedStatus(),
}

describe('runView', () => {
  it('names one state for every phase and GRBL state', () => {
    const row = (phase?: (typeof PHASES)[number]) =>
      STATES.map((s) => runView(open(s, phase))).join(' ')
    expect(Object.fromEntries([undefined, ...PHASES].map((p) => [p ?? 'none', row(p)]))).toEqual({
      none: 'idle busy busy homing paused paused alarm alarm',
      streaming: 'active active active homing paused paused alarm alarm',
      held: 'paused paused paused paused paused paused alarm alarm',
      programPause: 'paused paused paused paused paused paused alarm alarm',
      toolChange: 'toolChange toolChange toolChange toolChange toolChange toolChange alarm alarm',
      headChange: 'toolChange toolChange toolChange toolChange toolChange toolChange alarm alarm',
      stopping: 'stopping stopping stopping stopping stopping stopping alarm alarm',
      done: 'idle busy busy homing paused paused alarm alarm',
      failed: 'idle busy busy homing paused paused alarm alarm',
      stopped: 'idle busy busy homing paused paused alarm alarm',
    })
  })

  it('without a job: what the window waits for, then how the last run ended', () => {
    const idle = open('Idle')
    expect(runView(idle, { probing: true })).toBe('probing')
    expect(runView(idle, { setupChange: true, ended: 'done' })).toBe('setupChange')
    expect(runView(idle, { ended: 'done' })).toBe('finished')
    expect(runView(idle, { ended: 'failed' })).toBe('stopped')
    expect(runView(idle, { ended: 'stopped' })).toBe('stopped')
    // none of it over a machine that runs, or is gone
    expect(runView(open('Run', 'streaming'), { setupChange: true, ended: 'done' })).toBe('active')
    expect(runView(closedStatus(), { setupChange: true })).toBe('disconnected')
  })
})

describe('the panels', () => {
  it('only the active run locks, hides or drops a tab; the jog pad returns at a tool change', () => {
    for (const v of RUN_VIEWS) {
      const p = RUN_PANELS[v]
      const active = v === 'active'
      expect([p.zeroing, p.notes, p.tabs === 'all'], v).toEqual([!active, !active, !active])
      expect(p.homing === 'locked' || p.jog === 'locked', v).toBe(active)
    }
    expect(RUN_PANELS.toolChange.jog).toBe('open')
    expect(RUN_PANELS.alarm.homing).toBe('open')
  })
})

describe('useLayoutView', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const mount = async (from: RunView) => {
    const { useLayoutView } = await import('./run-view')
    view = from
    const h = renderHook(() => useLayoutView())
    return {
      now: () => h.result.current,
      to: (v: RunView) => {
        view = v
        h.rerender()
      },
      wait: (ms: number): void =>
        act(() => {
          vi.advanceTimersByTime(ms)
        }),
    }
  }

  it('a hold shorter than a second changes nothing, a longer one does', async () => {
    const t = await mount('active')
    t.to('paused')
    t.wait(500)
    expect(t.now()).toBe('active')
    t.to('active')
    t.wait(5000)
    expect(t.now()).toBe('active')
    t.to('paused')
    t.wait(1000)
    expect(t.now()).toBe('paused')
  })

  it('a program that ends at once never shows the active run', async () => {
    const t = await mount('idle')
    t.to('active')
    t.wait(500)
    t.to('idle')
    t.wait(5000)
    expect(t.now()).toBe('idle')
    t.to('active')
    t.wait(600)
    expect(t.now()).toBe('active')
  })

  it('an alarm, a lost connection and a tool change show in the same render, in a delay too', async () => {
    for (const urgent of ['alarm', 'disconnected', 'toolChange'] as const) {
      const t = await mount('active')
      t.to(urgent)
      expect(t.now()).toBe(urgent)
      const held = await mount('active')
      held.to('paused')
      held.wait(300)
      held.to(urgent)
      expect(held.now()).toBe(urgent)
      held.wait(5000)
      expect(held.now()).toBe(urgent)
    }
    for (const from of RUN_VIEWS)
      for (const to of ['alarm', 'disconnected', 'toolChange', 'setupChange'] as const)
        expect(layoutDelay(from, to), `${from} → ${to}`).toBe(0)
  })
})

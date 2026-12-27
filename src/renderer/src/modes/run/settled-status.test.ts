// Hardening DF906: the settled status keeps its identity while only live values change, and says
// everything else the moment the status does. Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import { describe, expect, it } from 'vitest'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { settledOf } from './settled-status'

const running = (): RunStatus => ({
  ...closedStatus(),
  connection: { state: 'open', target: 'virtual', timeScale: 1 },
  state: 'Run',
  homed: true,
  mpos: [-10, -10, -1],
  wpos: [10, 10, -1],
  workZero: [-20, -20, 0],
  feed: 600,
  spindle: 18000,
  buffer: { blocks: 3, rx: 40 },
  job: {
    jobId: 'run-1',
    phase: 'streaming',
    line: 12,
    sent: 15,
    executing: 10,
    startedAt: '2026-12-27T10:00:00Z',
    elapsedSeconds: 65,
    secondsLeft: 100,
    programmed: { feed: 600, spindle: 18000 },
    operation: { index: 0, label: 'Pocket 1', phase: 'running', progress: 0.2, secondsLeft: 40 },
  },
  simulation: { cell: 0.5, removedVolume: 100, findings: [], revision: 7 },
})
const job = (over: Partial<NonNullable<RunStatus['job']>>): Partial<RunStatus> => ({
  job: { ...running().job!, ...over },
})

describe('settledOf', () => {
  const live: [string, Partial<RunStatus>][] = [
    ['the position', { mpos: [-11, -10, -1], wpos: [9, 10, -1] }],
    ['the feed', { feed: 150 }],
    ['the buffer', { buffer: { blocks: 9, rx: 1 } }],
    ['the line', job({ line: 13, sent: 16, executing: 11 })],
    ['the times', job({ elapsedSeconds: 66, secondsLeft: 99 })],
    ['the programmed feed', job({ programmed: { feed: 150, spindle: 18000 } })],
    [
      'the progress',
      job({
        operation: {
          index: 0,
          label: 'Pocket 1',
          phase: 'running',
          progress: 0.3,
          secondsLeft: 30,
        },
      }),
    ],
    ['the stock', { simulation: { cell: 0.5, removedVolume: 101, findings: [], revision: 8 } }],
  ]
  it.each(live)('is the same object when only %s changed', (_, over) => {
    const before = settledOf(running())
    expect(settledOf({ ...running(), ...over })).toBe(before)
  })

  const told: [string, Partial<RunStatus>][] = [
    ['a feed hold', { state: 'Hold:0', ...job({ phase: 'held' }) }],
    ['an alarm', { state: 'Alarm', alarm: { code: 1, text: 'Hard limit' } }],
    ['a pressed switch', { pins: 'X' }],
    ['the spindle off', { spindle: 0 }],
    ['the position lost', { homed: false }],
    ['a new work zero', { workZero: [-21, -20, 0] }],
    ['an override', { overrides: { feed: 50, rapid: 100, spindle: 100 } }],
    ['a lost connection', { connection: { state: 'closed', timeScale: 1 } }],
    ['the run over', { job: undefined as never }],
    ['a tool change', job({ phase: 'toolChange', toolChange: { n: 2, name: 'Ball 3' } as never })],
  ]
  it.each(told)('says %s with the status that brings it, and that it is over', (_, over) => {
    const before = settledOf(running())
    const now = settledOf({ ...running(), ...over })
    expect(now).not.toBe(before)
    for (const k of Object.keys(over) as (keyof typeof now)[])
      if (k !== 'job') expect(now[k]).toEqual(over[k])
    expect(now.job?.phase).toBe('job' in over ? over.job?.phase : 'streaming')
    expect(settledOf(running())).toEqual(before)
  })

  it('leaves the status as it is', () => {
    const s = running()
    settledOf(s)
    expect(s).toEqual(running())
  })
})

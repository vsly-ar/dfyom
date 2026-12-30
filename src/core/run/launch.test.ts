// The interrupted run found at launch (hardening DF129, RC6): a journal becomes the last run's
// record with `launch`; a run that itself started at a line maps back to the original program,
// with and without the kept copy; an ended run is nothing to recover.
// Spec: docs/modes/run-recovery.md#implementation-rc6
import { describe, expect, it } from 'vitest'
import { originalLine, streamedLine } from './interruption'
import { JOURNAL_FORMAT, type RunJournal } from './journal'
import { launchRecord, originalProgramHash } from './launch'

const original = [
  'G21 G90',
  'G0 Z5',
  'G0 X0 Y0',
  'G1 Z-1 F300',
  ...Array.from({ length: 20 }, (_, i) => `G1 X${i + 1} F600`),
  'G0 Z5',
  'G0 X0 Y5',
  'G1 Z-1 F300',
  ...Array.from({ length: 20 }, (_, i) => `G1 X${i + 1} F600`),
]

const journal = (
  over: Partial<RunJournal['job']> = {},
  progress = { executing: 15 },
): RunJournal => ({
  format: JOURNAL_FORMAT,
  state: 'interrupted',
  reason: 'appCrashed',
  startedAt: '2026-11-27T10:00:00.000Z',
  updatedAt: '2026-11-27T10:05:00.000Z',
  job: {
    jobId: 'job-r',
    kind: 'file',
    file: { name: 'lid.nc', path: '/w/lid.nc' },
    programHash: 'streamed',
    // started at line 27 (the second pass) behind a lead-in of 10 lines
    resumed: { programHash: 'original', fromLine: 27, leadIn: 10 },
    lines: 10 + original.length - 26,
    sections: [
      { fromLine: 1, label: 'Lead-in' },
      { fromLine: 11, label: 'Tool 1' },
    ],
    toolChanges: [],
    ...over,
  },
  machine: { target: 'virtual', machineKey: 'k' },
  workZero: { start: [-400, -300, -50], last: [-400, -300, -50] },
  progress: {
    sent: progress.executing + 8,
    acknowledged: progress.executing + 3,
    executing: progress.executing,
    executingFrom: 'estimate',
    sentAt: '2026-11-27T10:05:00.000Z',
    acknowledgedAt: '2026-11-27T10:05:00.000Z',
    executingAt: '2026-11-27T10:05:00.000Z',
  },
  position: {
    section: 'Tool 1',
    modal: {
      motion: 1,
      units: 'mm',
      distance: 'absolute',
      feed: 600,
      spindle: 'cw',
      spindleSpeed: 18_000,
      toolWord: 1,
      plane: 17,
      coolant: { mist: false, flood: false },
    },
  },
})

describe('launchRecord (DF129 RC6)', () => {
  it('a run started at a line: lines mapped to the original program, its start suggested again', () => {
    const j = journal()
    expect(originalProgramHash(j)).toBe('original')
    const r = launchRecord({ journal: j, program: original, file: 'same' })!
    const i = r.lastRun!.interruption!
    // streamed line 15 is original line 15 − 10 + 27 − 1 = 31
    expect(i).toMatchObject({
      reason: 'appCrashed',
      executing: 31,
      acknowledged: 34,
      sent: 39,
      lines: original.length,
      programHash: 'original',
      suggestion: { line: 27 },
      resumedRun: { fromLine: 27, leadIn: 10 },
      launch: { machine: { target: 'virtual' }, file: 'same', program: true },
    })
    expect(r.lastRun).toMatchObject({ jobId: 'job-r', file: { path: '/w/lid.nc' } })
    // the panel's program is the original: the lead-in's section dropped, the rest shifted back
    expect(r.program?.lines).toBe(original)
    expect(r.program?.sections).toEqual([{ fromLine: 27, label: 'Tool 1' }])
    expect(streamedLine(31, i.resumedRun)).toBe(15)
    expect(streamedLine(20, i.resumedRun)).toBeUndefined()
    expect(originalLine(15, { ...i.resumedRun!, lines: original })).toBe(31)
  })

  it('without the kept program: the facts and the mapping, no program; only a start line is known', () => {
    const r = launchRecord({ journal: journal(), file: 'changed' })!
    const i = r.lastRun!.interruption!
    expect(i.executing).toBe(31)
    // the run's own start line is the one resume point known without the program
    expect(i.suggestion).toEqual({ line: 27, kind: 'pass' })
    expect(i.launch).toMatchObject({ file: 'changed', program: false })
    expect(r.program).toBeUndefined()
    // a run from the beginning keeps the journal's line count
    const { resumed: _resumed, ...job } = journal().job
    const plain: RunJournal = {
      ...journal(),
      job: { ...job, programHash: 'p', lines: 44, sections: [] },
    }
    const p = launchRecord({ journal: plain })!.lastRun!.interruption!
    expect(p.suggestion).toBeUndefined()
    expect(p).toMatchObject({
      lines: 44,
      executing: 15,
      programHash: 'p',
      launch: { file: 'missing', program: false },
    })
  })

  it('DF1186: a run the operator ended keeps its record, and nothing to recover', () => {
    const operations = {
      key: 'plan:p1:s1:h',
      jobId: 'job-r',
      real: true as const,
      operations: [
        { index: 0, id: 'a', label: 'Pocket 1', status: 'done' as const, progress: 1 },
        { index: 1, id: 'b', label: 'Pocket 2', status: 'skipped' as const, progress: 0 },
      ],
    }
    for (const state of ['stopped', 'failed'] as const) {
      const j = journal()
      const r = launchRecord({ journal: { ...j, state, operations } })!
      expect(r.lastRun).toBeUndefined()
      expect(r.program).toBeUndefined()
      // DF1234: the work zero of the run, which this record does not have itself
      const workZero = j.workZero.last
      expect(r.operations).toEqual({ ...operations, workZero, endedAt: j.updatedAt })
    }
  })

  it('an ended run is nothing to recover', () => {
    for (const state of ['done', 'stopped', 'failed'] as const)
      expect(launchRecord({ journal: { ...journal(), state }, program: original })).toBeUndefined()
  })

  const plan = {
    planId: 'p1',
    planName: 'Lid',
    setupId: 's1',
    setupName: 'Top',
    setup: 1,
    setups: 2,
    planHash: 'h1',
    operations: [
      { planOperationId: 'op1', fromLine: 1 },
      { planOperationId: 'op2', fromLine: 26 },
    ],
  }
  const planJournal = (over: Partial<RunJournal> = {}): RunJournal => {
    const { resumed: _r, file: _f, ...job } = journal().job
    return {
      ...journal(),
      job: { ...job, kind: 'plan', plan, programHash: 'original', lines: original.length },
      machine: {
        target: 'serial',
        port: { path: '/dev/cu.usbmodem1101', baud: 115200 },
        machineKey: 'k',
      },
      ...over,
    }
  }

  it('DF226 RO3: the journal’s operation record comes back, the running one stopped by interruption', () => {
    const entry = (index: number, status: 'done' | 'running' | 'pending', progress: number) => ({
      index,
      id: `op${index + 1}`,
      label: `Op ${index + 1}`,
      status,
      progress,
      ...(status === 'running' ? { stopLine: 30 } : {}),
    })
    const operations = {
      key: 'plan:p1:s1:h1',
      jobId: 'job-r',
      operations: [entry(0, 'done', 1), entry(1, 'running', 0.4), entry(2, 'pending', 0)],
    }
    const r = launchRecord({ journal: planJournal({ operations }), program: original })!
    expect(r.operations!.operations.map((e) => e.status)).toEqual(['done', 'stopped', 'pending'])
    expect(r.operations!.operations[1]).toMatchObject({ stopLine: 30, stoppedBy: 'interruption' })
    // a finished run's record is kept as it was; a journal without one has none
    const done = launchRecord({ journal: planJournal({ state: 'done', operations }) })!
    expect(done.operations?.operations[0]!.status).toBe('done')
    expect(launchRecord({ journal: planJournal(), program: original })!.operations).toBeUndefined()
  })

  // docs/modes/run-recovery.md#the-run-reopens-where-it-was-saved-hardening-df209
  it('alpha UXR12: a plan run the operator stopped is the last run again, with where it stopped', () => {
    const entry = (id: string, status: 'done' | 'stopped' | 'pending', passId?: string) => ({
      index: 0,
      id,
      label: id,
      status,
      progress: status === 'done' ? 1 : 0.4,
      ...(passId === undefined ? {} : { passId }),
      ...(status === 'stopped' ? { stopLine: 30, stoppedBy: 'user' as const } : {}),
      jobId: 'job-r',
    })
    const operations = {
      key: 'plan:p1:s1:h1',
      jobId: 'job-r',
      operations: [entry('op1', 'done'), entry('op2', 'stopped'), entry('op3', 'pending')],
    }
    const of = (over: Partial<RunJournal>) =>
      launchRecord({ journal: planJournal(over), program: original })!
    const stopped = of({ state: 'stopped', operations })
    expect(stopped.lastRun).toMatchObject({
      jobId: 'job-r',
      planId: 'p1',
      setupId: 's1',
      outcome: 'stopped',
      planOperationId: 'op2',
      operations: ['op1', 'op2', 'op3'],
      finished: ['op1'],
      real: true,
    })
    expect(stopped.lastRun).not.toHaveProperty('interruption')
    expect(stopped.lastRun).not.toHaveProperty('passId')
    expect(stopped.program?.lines).toEqual(original)
    expect(of({ state: 'failed', operations }).lastRun?.outcome).toBe('failed')
    // an operation whose passes are cut apart: at the pass it stopped in
    const apart = [
      entry('op1', 'done', 'a'),
      entry('op2', 'stopped', 'b'),
      entry('op1', 'pending', 'c'),
    ]
    expect(
      of({ state: 'stopped', operations: { ...operations, operations: apart } }).lastRun,
    ).toMatchObject({ planOperationId: 'op2' })
    const sections = [entry('op1', 'done', 'a'), entry('op1', 'stopped', 'b')]
    expect(
      of({ state: 'stopped', operations: { ...operations, operations: sections } }).lastRun,
    ).toMatchObject({ planOperationId: 'op1', passId: 'b' })
    // DF1644: it cut nothing and kept the record of a run of another program: not what it finished
    const other = of({ state: 'stopped', operations: { ...operations, jobId: 'job-q' } })
    expect(other.lastRun).not.toHaveProperty('finished')
    expect(other.lastRun).not.toHaveProperty('planOperationId')
    expect(other.operations?.jobId).toBe('job-q')
    // a file's: only what it cut
    const { plan: _p, ...job } = planJournal().job
    const file = of({ state: 'stopped', operations, job: { ...job, kind: 'file' } })
    expect(file.lastRun).toBeUndefined()
    expect(file.operations?.operations).toHaveLength(3)
  })

  describe('DF1650: a crashed plan run has what it finished and where to resume', () => {
    type Status = 'done' | 'running' | 'stopped' | 'pending'
    const entry = (
      index: number,
      id: string,
      status: Status,
      jobId = 'job-r',
      passId?: string,
    ) => ({
      index,
      id,
      label: id,
      status,
      progress: status === 'done' ? 1 : status === 'pending' ? 0 : 0.4,
      jobId,
      ...(passId === undefined ? {} : { passId }),
    })
    const last = (
      acknowledged: number,
      operations: ReturnType<typeof entry>[],
      over: Partial<RunJournal> = {},
      record: { key?: string; jobId?: string } = {},
    ) =>
      launchRecord({
        journal: planJournal({
          progress: { ...journal().progress, sent: 44, acknowledged, executing: acknowledged },
          operations: { key: 'plan:p1:s1:h1', jobId: 'job-r', operations, ...record },
          ...over,
        }),
        program: original,
      })!.lastRun!
    // op2 starts at line 26; GRBL may hold 16 lines behind the acknowledged one
    const inSecond = [entry(0, 'op1', 'done'), entry(1, 'op2', 'running')]

    it('finished once a full planner behind the acknowledged lines is past it, as after a lost connection', () => {
      const past = last(42, inSecond)
      expect(past).toMatchObject({ finished: ['op1'], planOperationId: 'op2', real: true })
      expect(past.interruption?.reason).toBe('appCrashed')
      // one line earlier its last move may not have run, whatever the record estimated
      const early = last(41, inSecond)
      expect(early).not.toHaveProperty('finished')
      expect(early.planOperationId).toBe('op1')
      // a larger planner holds more
      const machine = { target: 'serial' as const, machineKey: 'k', plannerBlocks: 30 }
      expect(last(42, inSecond, { machine })).not.toHaveProperty('finished')
    })

    it('at a tool change all before it has run', () => {
      const waiting = { kind: 'toolChange' as const, line: 25, at: '2026-11-27T10:04:00.000Z' }
      const ops = [entry(0, 'op1', 'done'), entry(1, 'op2', 'pending')]
      expect(last(25, ops, { waiting })).toMatchObject({
        finished: ['op1'],
        planOperationId: 'op2',
      })
      // the message of a pause does not say so
      expect(last(25, ops, { waiting: { ...waiting, kind: 'programPause' } })).not.toHaveProperty(
        'finished',
      )
    })

    it('never more than the operation record says', () => {
      expect(last(44, [entry(0, 'op1', 'running'), entry(1, 'op2', 'pending')])).not.toHaveProperty(
        'finished',
      )
      expect(last(44, inSecond, {}, { key: 'plan:p1:s1:other' })).not.toHaveProperty('finished')
      const { operations: _o, ...none } = planJournal()
      expect(launchRecord({ journal: none, program: original })!.lastRun).not.toHaveProperty(
        'finished',
      )
      // the lines after the power went prove nothing
      expect(last(44, inSecond, { reason: 'machinePowerLost' })).not.toHaveProperty('finished')
      // DF1652: but what the run before it finished stays
      const only2 = {
        ...planJournal().job.plan!,
        operations: [{ planOperationId: 'op2', fromLine: 1 }],
      }
      const lost = last(44, [entry(0, 'op1', 'done', 'job-q'), entry(1, 'op2', 'done')], {
        reason: 'machinePowerLost',
        job: { ...planJournal().job, plan: only2 },
      })
      expect(lost.finished).toEqual(['op1'])
      // practice stays practice
      const virtual = last(42, inSecond, { machine: { target: 'virtual', machineKey: 'k' } })
      expect(virtual).not.toHaveProperty('real')
    })

    it('keeps what the run it resumed had finished', () => {
      const only2 = { ...plan, operations: [{ planOperationId: 'op2', fromLine: 1 }] }
      const job = { ...planJournal().job, plan: only2 }
      const ops = [entry(0, 'op1', 'done', 'job-q'), entry(1, 'op2', 'running')]
      expect(last(20, ops, { job })).toMatchObject({ finished: ['op1'], planOperationId: 'op2' })
      // DF1644: crashed before it cut, with the record of the run before under its id
      const only3 = { ...plan, operations: [{ planOperationId: 'op3', fromLine: 1 }] }
      const stood = [
        entry(0, 'op1', 'done'),
        entry(1, 'op2', 'stopped'),
        entry(2, 'op3', 'pending'),
      ]
      expect(last(3, stood, { job: { ...job, plan: only3 } })).toMatchObject({
        finished: ['op1'],
        planOperationId: 'op2',
      })
    })

    it('an operation cut in sections: at its pass, finished with its last one', () => {
      const operations = [
        { planOperationId: 'op1', fromLine: 1 },
        { planOperationId: 'op2', fromLine: 10 },
        { planOperationId: 'op1', fromLine: 20 },
      ]
      const job = { ...planJournal().job, plan: { ...plan, operations } }
      const ops = [
        entry(0, 'op1', 'done', 'job-r', 'a'),
        entry(1, 'op2', 'done', 'job-r', 'b'),
        entry(2, 'op1', 'running', 'job-r', 'c'),
      ]
      expect(last(40, ops, { job })).toMatchObject({
        finished: ['op2'],
        planOperationId: 'op1',
        passId: 'c',
      })
    })
  })

  it('DF172 TS3: the journal’s kept setter reference comes back with its machine', () => {
    const kept = { height: -8, setupId: 's1', measuredAt: 1000, lowestContact: -58, workZeroZ: -50 }
    const r = launchRecord({ journal: { ...journal(), toolSetter: kept }, program: original })!
    expect(r.toolSetter).toEqual({ kept, machineKey: 'k' })
    expect(
      launchRecord({ journal: planJournal({ state: 'done', toolSetter: kept }) })!.toolSetter,
    ).toEqual({ kept, machineKey: 'k' })
    expect(launchRecord({ journal: journal(), program: original })!.toolSetter).toBeUndefined()
  })

  it('DF209: a plan run that finished is the completed run, its operations finished', () => {
    const r = launchRecord({ journal: planJournal({ state: 'done' }) })!
    expect(r.program).toBeUndefined()
    expect(r.lastRun).toEqual({
      jobId: 'job-r',
      planId: 'p1',
      setupId: 's1',
      outcome: 'done',
      planHash: 'h1',
      operations: ['op1', 'op2'],
      finished: ['op1', 'op2'],
      real: true,
      completed: {
        at: '2026-11-27T10:05:00.000Z',
        plan: { planName: 'Lid', setupName: 'Top', setup: 1, setups: 2 },
      },
    })
  })

  it('DF203/DF209: closed while it waited at a tool change: the wait, the next tool suggested', () => {
    // the first pass (lines 1–24) done, waiting before the second (its first feed move: line 28)
    const r = launchRecord({
      journal: planJournal({
        reason: 'appClosed',
        progress: { ...journal().progress, sent: 24, acknowledged: 24, executing: 22 },
        waiting: {
          kind: 'toolChange',
          line: 24,
          at: '2026-11-27T10:04:00.000Z',
          tool: { n: 2, name: '3 mm flat' },
        },
      }),
      program: original,
    })!
    const i = r.lastRun!.interruption!
    expect(i.reason).toBe('appClosed')
    expect(i.waiting).toEqual({ kind: 'toolChange', tool: { n: 2, name: '3 mm flat' } })
    expect(i.suggestion?.line).toBeGreaterThan(24)
    expect(i.suggestion?.line).toBeLessThanOrEqual(28)
  })
})

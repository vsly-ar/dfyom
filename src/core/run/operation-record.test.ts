/**
 * The operation record (hardening DF226 RO3): statuses across jobs, the 90 % rule, stop lines in
 * the origin program's numbering for a full program, a start at a line and a re-entry, the carry
 * by key, a file resumed at a line, and an interrupted record read back.
 * Doc: docs/modes/run-operations.md#the-run-record-across-jobs, #operation-status, #stop-line
 */
import { describe, expect, it } from 'vitest'
import {
  COMPLETED_ABOVE,
  endRecord,
  inOriginFile,
  interruptedRecord,
  liveRecord,
  recordKey,
  sameStatuses,
  standingRecord,
  startRecord,
  type OperationRecord,
  type RecordFrame,
  type RecordJob,
  OperationRecordSchema,
} from './operation-record'
import { firstCutLine } from './first-cut'
import { fileOperations, type RunOperation } from './operations'

/** Three operations of 10 s each over lines 3–12, 13–22, 23–32 (1 s per line), header and footer. */
const LINES = 34
const timeline = Float64Array.from({ length: LINES }, (_, i) =>
  Math.max(0, Math.min(30, i + 1 - 2)),
)
const op = (index: number, first: number, last: number, extra: Partial<RunOperation> = {}) =>
  ({
    index,
    id: `p${index}`,
    label: `Op ${index}`,
    tool: { n: index + 1, name: `Tool ${index + 1}` },
    first,
    last,
    seconds: timeline[last - 1]! - timeline[first - 2]!,
    ...extra,
  }) satisfies RunOperation
const OPS: RunOperation[] = [op(0, 3, 12), op(1, 13, 22), op(2, 23, 32)]
const FULL: RecordFrame = { kind: 'full' }
const job = (
  jobId: string,
  ops: readonly RunOperation[] = OPS,
  frame: RecordFrame = FULL,
  tl = timeline,
): RecordJob => ({
  jobId,
  ops,
  frame,
  timeline: tl,
})
const KEY = 'plan:p:s:h'
const statuses = (r: OperationRecord) => r.operations.map((e) => e.status)
const stopped = (
  r: OperationRecord,
  j: RecordJob,
  executing: number,
  extra: { atToolChange?: boolean } = {},
) =>
  endRecord(r, j, {
    outcome: 'stopped',
    by: 'user',
    executing,
    acknowledged: executing + 5,
    atToolChange: extra.atToolChange ?? false,
  })

describe('recordKey', () => {
  it('keys plans by plan, setup and hash, files by path and hash, nothing else', () => {
    expect(
      recordKey({ plan: { planId: 'p', setupId: 's' }, planHash: 'h', origin: undefined }),
    ).toBe(KEY)
    expect(recordKey({ file: { path: '/a.nc' }, origin: { programHash: 'x' } })).toBe(
      'file:/a.nc:x',
    )
    expect(recordKey(undefined)).toBeUndefined()
  })
})

describe('live and end statuses', () => {
  const start = startRecord(undefined, KEY, 'j1', OPS, FULL)

  it('starts pending with the origin lines, then running and done by the executing line', () => {
    expect(statuses(start)).toEqual(['pending', 'pending', 'pending'])
    expect(start.operations[1]).toMatchObject({ first: 13, last: 22, progress: 0, jobId: 'j1' })
    const live = liveRecord(start, job('j1'), 17)
    expect(statuses(live)).toEqual(['done', 'running', 'pending'])
    expect(live.operations[1]).toMatchObject({ progress: 0.5, stopLine: 17 })
    expect(live.operations[0]!.progress).toBe(1)
  })

  it('a stop at 50 % is stopped with its line, the acknowledged line and who stopped it', () => {
    const r = stopped(start, job('j1'), 17)
    expect(statuses(r)).toEqual(['done', 'stopped', 'pending'])
    expect(r.operations[1]).toMatchObject({
      status: 'stopped',
      progress: 0.5,
      stopLine: 17,
      stopAcknowledged: 22,
      stoppedBy: 'user',
    })
  })

  it('the 90 % rule: 90.0 % is stopped, above it completed (stopped)', () => {
    // 9 of 10 s: line 21 ends at 19 s, the operation started at 10 s
    expect(stopped(start, job('j1'), 21).operations[1]).toMatchObject({
      status: 'stopped',
      progress: COMPLETED_ABOVE,
    })
    const finer = Float64Array.from(timeline, (t, i) => (i === 20 ? 19.01 : t))
    expect(stopped(start, job('j1', OPS, FULL, finer), 21).operations[1]).toMatchObject({
      status: 'completedStopped',
      stoppedBy: 'user',
    })
  })

  it('a record a "Stop and start next" was written in still loads (DF693)', () => {
    const r = stopped(start, job('j1'), 17)
    const old = {
      ...r,
      operations: r.operations.map((o) =>
        o.stoppedBy === undefined ? o : { ...o, stoppedBy: 'skip' as const },
      ),
    }
    expect(OperationRecordSchema.parse(JSON.parse(JSON.stringify(old)))).toEqual(old)
  })

  it('nothing cut (progress 0, or waiting at its tool change) is skipped, no line', () => {
    const zero = Float64Array.from(timeline, (t, i) => (i === 12 ? 10 : t))
    const r = stopped(start, job('j1', OPS, FULL, zero), 13)
    expect(r.operations[1]).toMatchObject({ status: 'skipped', progress: 0 })
    expect(r.operations[1]!.stopLine).toBeUndefined()
    const w = stopped(start, job('j1'), 14, { atToolChange: true })
    expect(w.operations[1]).toMatchObject({ status: 'skipped', progress: 0 })
  })

  it('a done job marks every streamed operation done; a failure says so', () => {
    const done = endRecord(start, job('j1'), {
      outcome: 'done',
      by: 'user',
      executing: 20,
      acknowledged: 34,
      atToolChange: false,
    })
    expect(statuses(done)).toEqual(['done', 'done', 'done'])
    const failed = endRecord(start, job('j1'), {
      outcome: 'failed',
      by: 'failure',
      executing: 5,
      acknowledged: 9,
      atToolChange: false,
    })
    expect(failed.operations[0]).toMatchObject({ status: 'stopped', stoppedBy: 'failure' })
  })
})

describe('across jobs', () => {
  const first = stopped(startRecord(undefined, KEY, 'j1', OPS, FULL), job('j1'), 17)

  it('a re-entry from the next operation keeps the stop, maps its lines from the end', () => {
    // M5's program: a 6-line re-entry before operation 1 (its lift, tool change, approach)
    const re: RunOperation[] = [op(2, 4, 19, { seconds: 16 })]
    const tl = Float64Array.from({ length: 21 }, (_, i) => Math.max(0, Math.min(16, i + 1 - 3)))
    const frame: RecordFrame = { kind: 'reentry' }
    const second = startRecord(first, KEY, 'j2', re, frame)
    expect(statuses(second)).toEqual(['done', 'stopped', 'pending'])
    expect(second.operations[1]).toMatchObject({ stopLine: 17, jobId: 'j1' })
    expect(second.operations[2]).toMatchObject({ first: 23, last: 32, jobId: 'j2' })
    // its line 15 is 4 before its end: the origin's line 28; a line of the re-entry: its first
    const r = stopped(second, job('j2', re, frame, tl), 15)
    expect(r.operations[2]).toMatchObject({ status: 'stopped', stopLine: 28 })
    expect(stopped(second, job('j2', re, frame, tl), 5).operations[2]!.stopLine).toBe(23)
  })

  it('DF691: only the operations an unproven one changed lose their stop line', () => {
    const re: RunOperation[] = [op(2, 4, 19, { id: 'x', seconds: 16 })]
    const line = (apart: readonly string[]) => {
      const frame: RecordFrame = { kind: 'reentry', apart }
      return stopped(startRecord(first, KEY, 'j2', re, frame), job('j2', re, frame), 15)
        .operations[2]!.stopLine
    }
    expect([line(['x']), line(['other'])]).toEqual([undefined, 28])
  })

  it('a re-entry before any full run has no origin lines: statuses, no stop line', () => {
    const re: RunOperation[] = [op(1, 4, 19)]
    const frame: RecordFrame = { kind: 'reentry' }
    const r = stopped(startRecord(undefined, KEY, 'j', re, frame), job('j', re, frame), 12)
    expect(r.operations[0]!.status).toBe('stopped')
    expect(r.operations[0]!.stopLine).toBeUndefined()
  })

  it('a start at a line maps the lines through the lead-in', () => {
    // 4 lead-in lines, then the origin from line 15 on (inside operation 1)
    const frame: RecordFrame = { kind: 'lines', fromLine: 15, leadIn: 4 }
    const shifted: RunOperation[] = [op(1, 5, 12), op(2, 13, 22)]
    const second = startRecord(first, KEY, 'j2', shifted, frame)
    expect(second.operations[1]).toMatchObject({ status: 'pending', first: 13, last: 22 })
    const r = stopped(second, job('j2', shifted, frame), 16)
    // line 16 of the job is the origin's 15 + (16 − 4 − 1) = 26
    expect(r.operations[2]).toMatchObject({ status: 'stopped', stopLine: 26 })
    expect(statuses(r)).toEqual(['done', 'done', 'stopped'])
  })

  it('"Stop after" (DF226 RO5): the operation done, the lead-out mapped to its end, later ones left out', () => {
    // 4 lead-in lines, the origin's 15–22 (the rest of operation 1), then a 5-line lead-out
    const frame: RecordFrame = { kind: 'lines', fromLine: 15, leadIn: 4, until: 22 }
    const shifted: RunOperation[] = [op(1, 5, 12)]
    const second = startRecord(first, KEY, 'j2', shifted, frame, 'hash')
    expect(second.programHash).toBe('hash')
    expect(second.operations[1]).toMatchObject({ status: 'pending', first: 13, last: 22 })
    // a stop in the lead-out: the operation is done (its last line passed), operation 2 untouched
    const inLeadOut = stopped(second, job('j2', shifted, frame), 15)
    expect(statuses(inLeadOut)).toEqual(['done', 'done', 'skipped'])
    // a stop inside it maps through the lead-in as any start at a line
    expect(stopped(second, job('j2', shifted, frame), 8).operations[1]).toMatchObject({
      status: 'stopped',
      stopLine: 18,
    })
    const done = endRecord(second, job('j2', shifted, frame), {
      outcome: 'done',
      by: 'user',
      executing: 17,
      acknowledged: 17,
      atToolChange: false,
    })
    expect(statuses(done)).toEqual(['done', 'done', 'skipped'])
  })

  it('keeps the program hash across a re-entry, takes a new one from a full or line start', () => {
    const a = startRecord(undefined, KEY, 'j1', OPS, FULL, 'h1')
    expect(a.programHash).toBe('h1')
    const re = startRecord(a, KEY, 'j2', [op(2, 4, 13)], { kind: 'reentry' }, 'other')
    expect(re.programHash).toBe('h1')
    expect(
      startRecord(undefined, KEY, 'j', [op(2, 4, 13)], { kind: 'reentry' }, 'x'),
    ).not.toHaveProperty('programHash')
    expect(startRecord(re, KEY, 'j3', OPS, FULL, 'h2').programHash).toBe('h2')
  })

  it('a start from an operation leaves the ones before it skipped, unless done or stopped', () => {
    const fresh = startRecord(undefined, KEY, 'j1', OPS, FULL)
    const later = startRecord(fresh, KEY, 'j2', [op(2, 4, 13)], { kind: 'reentry' })
    expect(statuses(later)).toEqual(['skipped', 'skipped', 'pending'])
  })

  it('another key starts a new record; the same program from the start resets it', () => {
    expect(startRecord(first, 'plan:other', 'j2', OPS, FULL).operations[1]!.status).toBe('pending')
    const again = startRecord(first, KEY, 'j2', OPS, FULL)
    expect(statuses(again)).toEqual(['pending', 'pending', 'pending'])
    expect(again.operations[1]!.stopLine).toBeUndefined()
  })
})

describe('files', () => {
  const file = [
    'G21 G90',
    '(Pocket1)',
    'M6 T1',
    'G0 X0 Y0',
    'G1 X10 F500',
    'G1 X20',
    'G0 Z5',
    '(Contour2)',
    'M6 T2',
    'G0 X0 Y0',
    'G1 X30 F500',
    'G1 X40',
    'M30',
  ]
  it('a file started at a line takes the whole file’s operation index and label', () => {
    const whole = fileOperations(file, new Float64Array(file.length))
    expect(whole.map((o) => o.label)).toEqual(['Pocket1', 'Contour2'])
    // lead-in of 3 lines, then from line 11 (inside Contour2)
    const resumed = { fromLine: 11, leadIn: 3, lines: file }
    const streamed: RunOperation[] = [
      { index: 0, label: 'Tool 2: x', first: 1, last: 3, seconds: 0 },
      { index: 1, label: 'Operation 2', first: 4, last: 5, seconds: 1 },
    ]
    const mapped = inOriginFile(streamed, resumed)
    expect(mapped[0]!.originIndex).toBeUndefined()
    expect(mapped[1]).toMatchObject({ originIndex: 1, label: 'Contour2' })
    const r = startRecord(undefined, 'file:a', 'j', mapped, {
      kind: 'lines',
      fromLine: 11,
      leadIn: 3,
    })
    expect(r.operations.map((e) => [e.index, e.label])).toEqual([[1, 'Contour2']])
  })
})

describe('interruptedRecord and sameStatuses', () => {
  it('the running operation of a journal stops at its last line by interruption', () => {
    const live = liveRecord(startRecord(undefined, KEY, 'j1', OPS, FULL), job('j1'), 22)
    const r = interruptedRecord(live)
    expect(r.operations[1]).toMatchObject({
      status: 'completedStopped',
      stopLine: 22,
      stoppedBy: 'interruption',
    })
    expect(sameStatuses(live, r)).toBe(false)
    expect(sameStatuses(live, liveRecord(live, job('j1'), 21))).toBe(true)
  })

  it('DF694: what the virtual machine cut is not carried into a real run, nor the other way round', () => {
    const cuts = { stands: [], plan: { planId: 'p', setupId: 's' } }
    const virtual = { ...cuts, real: false }
    const serial = { ...cuts, real: true }
    const first = stopped(startRecord(undefined, KEY, 'j1', OPS, FULL, 'h', virtual), job('j1'), 17)
    expect(first.operations.some((e) => e.stopLine !== undefined)).toBe(true)
    const re = OPS.slice(-1)
    const kept = startRecord(first, KEY, 'j2', re, { kind: 'reentry' }, 'h', virtual)
    expect(kept.operations.length).toBe(OPS.length)
    const fresh = startRecord(first, KEY, 'j2', re, { kind: 'reentry' }, 'h', serial)
    expect(fresh.operations.every((e) => e.jobId === 'j2')).toBe(true)
    expect(fresh.programHash).toBeUndefined()
  })
})

describe('firstCutLine (DF1644)', () => {
  it('the first feed move or canned cycle; moves without one, and words in comments, cut nothing', () => {
    expect(firstCutLine(['(G1 first)', 'G90 G17 G21', 'M0', 'G0 X1', 'Z5', 'G1Z-1 F100'])).toBe(6)
    expect(firstCutLine(['G53 G0 Z-1', 'G03 X1 Y1 I1'])).toBe(2)
    expect(firstCutLine(['G17 G21', 'G81 X1 Z-2 R1'])).toBe(2)
    expect(firstCutLine(['G0 X1', 'N20 G 1.0 X2'])).toBe(2)
    expect(firstCutLine(['G10 L20', 'G28.1', 'G38.2 Z-5 F50', 'G0 X1 ; G1'])).toBeUndefined()
  })
  it('a move before any motion word, which runs as the last program left it', () => {
    expect(firstCutLine(['G90 G21', 'X1 F300', 'G0 X1'])).toBe(2)
    expect(firstCutLine(['G10 L20 P1 X0', 'G28 Z0', 'G0 Z5', 'X1', 'Y1', 'G1 Z-1'])).toBe(6)
  })
})

describe('standingRecord (DF1644)', () => {
  const entry = (jobId: string) => ({ index: 0, label: 'Pocket 1', progress: 1, jobId })
  const before = {
    key: 'k',
    jobId: 'b',
    operations: [
      { ...entry('a'), status: 'done' as const },
      { ...entry('b'), index: 1, status: 'stopped' as const },
    ],
  }
  it('of the same program: the job’s own, with the entries of the record’s job', () => {
    const r = standingRecord(before, { jobId: 'c', key: 'k', real: false })!
    expect([r.jobId, ...r.operations.map((e) => e.jobId)]).toEqual(['c', 'a', 'c'])
    expect(r.operations.map((e) => e.status)).toEqual(['done', 'stopped'])
  })
  it('after a power loss without the stop lines: where it stopped is not known', () => {
    const [done, stop] = before.operations
    const at = { ...before, operations: [done!, { ...stop!, stopLine: 9, stopAcknowledged: 12 }] }
    const job = { jobId: 'c', real: false }
    expect(standingRecord(at, { ...job, key: 'k' })!.operations[1]).toMatchObject({ stopLine: 9 })
    expect(standingRecord(at, { ...job, key: 'k' }, true)).toEqual(
      standingRecord(before, { ...job, key: 'k' }),
    )
    expect(standingRecord(at, { ...job, key: 'x' }, true)).toEqual(before)
  })
  it('of another program as it is; none of the other kind of connection', () => {
    expect(standingRecord(before, { jobId: 'c', key: 'x', real: false })).toBe(before)
    expect(standingRecord(before, { jobId: 'c', key: 'k', real: true })).toBeUndefined()
    expect(standingRecord(undefined, { jobId: 'c', key: 'k', real: true })).toBeUndefined()
  })
})

// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw7: Run's rows are the setup's
// passes (`programOperations` with `linePasses`), the cut marks count an operation cut in
// sections finished only when all its sections are, and an operation is completed (stopped) from
// its passes' record.
import { describe, expect, it } from 'vitest'
import { completedStoppedOperations, finishedOperations } from './cut-marks'
import type { OperationRecord, RecordEntry } from './operation-record'
import { programOperations } from './operations'
import type { LastRun } from './service'

const lines = [
  '(Program)', // 1 header
  '(Pocket 1 - Roughing)', // 2  op 0, pass 0
  'G1 X1', // 3
  '(Drilling 1)', // 4  op 1, pass 2
  'G1 X2', // 5
  '(Pocket 1 - Walls)', // 6  op 2, pass 1
  'G1 X3', // 7
  'M30', // 8 footer
]
const passes = [
  { id: 'p1.clear', planOperationId: 'p1', label: 'Pocket 1 · Clearing' },
  { id: 'p1.walls', planOperationId: 'p1', label: 'Pocket 1 · Walls' },
  { id: 'd1.drill', planOperationId: 'd1', label: 'Drilling 1' },
]
const map = {
  lineOps: Int32Array.from([-1, 0, 0, 1, 1, 2, 2, -1]),
  linePasses: Int32Array.from([-1, 0, 0, 2, 2, 1, 1, -1]),
  passes,
  operations: [
    { planOperationId: 'p1', fromLine: 2 },
    { planOperationId: 'd1', fromLine: 4 },
    { planOperationId: 'p1', fromLine: 6 },
  ],
}
const timeline = Float64Array.from([0, 0, 1, 1, 2, 2, 3, 3])

describe("Run's Passes (PW7)", () => {
  it('one row per pass in program order, indexed by the pass', () => {
    const rows = programOperations(lines, map, timeline)
    expect(rows.map((r) => [r.index, r.id, r.passId, r.label, r.first, r.last])).toEqual([
      [0, 'p1', 'p1.clear', 'Pocket 1 · Clearing', 2, 3],
      [2, 'd1', 'd1.drill', 'Drilling 1', 4, 5],
      [1, 'p1', 'p1.walls', 'Pocket 1 · Walls', 6, 7],
    ])
  })

  it('a pass cut in turns is one row with its spans (DF247); operations when a line has none', () => {
    const interleaved = { ...map, linePasses: Int32Array.from([-1, 0, 1, 2, 2, 1, 1, -1]) }
    const rows = programOperations(lines, interleaved, timeline)
    expect(rows.map((r) => [r.passId, r.first, r.last, r.spans, r.seconds])).toEqual([
      ['p1.clear', 2, 2, undefined, 0],
      [
        'p1.walls',
        3,
        7,
        [
          [3, 3],
          [6, 7],
        ],
        2,
      ],
      ['d1.drill', 4, 5, undefined, 1],
    ])
    const unnamed = { ...map, linePasses: Int32Array.from([-1, 0, 0, -1, -1, 1, 1, -1]) }
    expect(programOperations(lines, unnamed, timeline)).toHaveLength(3)
    expect(programOperations(lines, unnamed, timeline)[1]!.passId).toBeUndefined()
  })

  it('an operation cut in sections is finished only when all its sections are', () => {
    // stopped in the drilling: the pocket's walls are still to come
    expect(finishedOperations(map.operations, 'stopped', 'd1', 4)).toEqual([])
    // stopped in the pocket's walls: the drilling is finished
    expect(finishedOperations(map.operations, 'stopped', 'p1', 6)).toEqual(['d1'])
    expect(finishedOperations(map.operations, 'done', undefined)).toEqual(['p1', 'd1'])
    // without the section's line: the operation's first section (as before PW7)
    expect(finishedOperations(map.operations, 'stopped', 'p1')).toEqual([])
  })

  it('an operation is completed (stopped) when its passes are done or completed (stopped)', () => {
    const lastRun = { jobId: 'j', planId: 'plan', setupId: 's', outcome: 'stopped' } as LastRun
    const entry = (passId: string, status: RecordEntry['status'], progress: number) =>
      ({ index: 0, id: 'p1', passId, label: passId, status, progress }) as RecordEntry
    const record = (operations: RecordEntry[]): OperationRecord =>
      ({ key: 'plan:plan:s:', jobId: 'j', operations }) as unknown as OperationRecord
    expect(
      completedStoppedOperations(
        lastRun,
        record([entry('p1.clear', 'done', 1), entry('p1.walls', 'completedStopped', 0.95)]),
      ),
    ).toEqual(new Map([['p1', 0.95]]))
    expect(
      completedStoppedOperations(
        lastRun,
        record([entry('p1.clear', 'completedStopped', 0.93), entry('p1.walls', 'pending', 0)]),
      ).size,
    ).toBe(0)
  })
})

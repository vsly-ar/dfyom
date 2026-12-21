/**
 * The operations of a run program (hardening DF226 RO1): the timeline replays the export's
 * estimate, operations come from the line map or a file's text, and the current operation's
 * progress and time left follow the executing line.
 * Doc: docs/modes/run-operations.md#model
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { exportProgram, programToolChanges } from '../post/export'
import { OPTS, testMachine, testPartExport } from '../post/post.fixture'
import { machinePlanner } from '../toolpath/motion-time'
import { prepareGcodeFile } from './gcode-file'
import type { Vec3 } from './grbl/emulator/planner'
import {
  currentOperation,
  operationStatuses,
  PACE_AFTER_SECONDS,
  programOperations,
  programTimeline,
  ProgramTimer,
  runPace,
  secondsOf,
  timingOf,
  WHOLE_PROGRAM,
  type ProgramTiming,
  type RunOperation,
} from './operations'

// core stays environment-neutral (no node: imports, eslint): the built-in fs as gcode-file.test.ts
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, e: 'utf8'): string } }
  }
).process.getBuiltinModule('node:fs')
const fileLines = (name: string) =>
  prepareGcodeFile(fs.readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8'))
    .lines

const machine = testMachine()
const timing = (m = machine): ProgramTiming => ({
  maxRate: [m.maxFeedRate.x, m.maxFeedRate.y, m.maxFeedRate.z].map(
    (q) => q.canonical,
  ) as unknown as Vec3,
  planner: machinePlanner(m),
})
const e = expectOk(exportProgram(testPartExport(machine), OPTS))
const timeline = programTimeline(e.lines, timing())
/** The export's map as `SenderProgram` and `JobAbout` carry it. */
const map = {
  lineOps: e.lineOps,
  toolChanges: programToolChanges(e),
  operations: [
    { planOperationId: 'p-facing', fromLine: 13 },
    { planOperationId: 'p-pocket', fromLine: 37 },
  ],
}
const ops = programOperations(e.lines, map, timeline)
const total = timeline.at(-1)!

describe('programTimeline', () => {
  it("replays the export's planner estimate on the text within 0.1 %", () => {
    expect(timeline).toHaveLength(e.lines.length)
    expect(Math.abs(total / e.stats.estimatedSeconds - 1)).toBeLessThan(0.001)
    // cumulative, never back
    for (let i = 1; i < timeline.length; i++)
      expect(timeline[i]!).toBeGreaterThanOrEqual(timeline[i - 1]!)
  })

  it('without acceleration: feeds at F and rapids at the slowest axis, every move timed', () => {
    const flat = programTimeline(['G21 G90', 'G0 X50 Y0 Z0', 'G1 X50 Y100 F600', 'G4 P2', 'M0'], {
      maxRate: [5000, 5000, 1000],
    })
    // the rapid 50 mm at 5000 mm/min, the feed 100 mm at 600 mm/min, the dwell, the pause 0 s
    expect(Array.from(flat)).toEqual([0, 0.6, 10.6, 12.6, 12.6].map((v) => expect.closeTo(v, 6)))
  })

  it('times G53 moves only in a known frame', () => {
    const lines = ['G21 G90', 'G0 Z10', 'G53 G0 Z-1', 'G0 Z10']
    const t = timing()
    const without = programTimeline(lines, t)
    expect(secondsOf(without, 3, 3)).toBe(0)
    // the work zero 40 mm below the top of the travel: the lift rises 29 mm
    const frame = { mpos: [0, 0, -40] as Vec3, workZero: [0, 0, -40] as Vec3 }
    const framed = programTimeline(lines, { ...t, frame })
    expect(secondsOf(framed, 3, 3)).toBeGreaterThan(0.3)
  })

  it('in slices as at once', () => {
    const t = new ProgramTimer(e.lines, timing())
    let slices = 0
    while (!t.step(100)) {
      expect(t.timeline).toBeUndefined()
      slices++
    }
    expect(slices).toBe(Math.ceil(e.lines.length / 100) - 1)
    expect(Array.from(t.timeline!)).toEqual(Array.from(timeline))
  })

  it("reads the controller's $$", () => {
    expect(timingOf({ '110': 5000, '111': 5000 })).toBeUndefined()
    expect(timingOf({ '110': 5000, '111': 5000, '112': 1000 })).toEqual({
      maxRate: [5000, 5000, 1000],
      arcTolerance: 0.002,
    })
    expect(
      timingOf({ '110': 1, '111': 2, '112': 3, '120': 400, '121': 400, '122': 200, '11': 0.02 }),
    ).toMatchObject({
      planner: { acceleration: [400, 400, 200], junctionDeviation: 0.02, arcTolerance: 0.002 },
    })
    // DF1051: the build's planner blocks ([OPT:VMZHL,35,254]); out of range ones are not taken
    const s = { '110': 1, '111': 2, '112': 3, '120': 400, '121': 400, '122': 200 }
    expect(timingOf(s, { blocks: 35 })?.planner?.blocks).toBe(35)
    expect(timingOf(s, { blocks: 1 })?.planner).not.toHaveProperty('blocks')
    expect(timingOf(s, {})?.planner).not.toHaveProperty('blocks')
  })
})

describe('programOperations', () => {
  it("from the export's line map: lines, labels, tools, ids and times", () => {
    expect(
      ops.map(({ index, id, label, tool, first, last }) => ({
        index,
        id,
        label,
        tool,
        first,
        last,
      })),
    ).toEqual([
      {
        index: 0,
        id: 'p-facing',
        label: 'op-facing',
        tool: { n: 1, name: expect.any(String) },
        first: 13,
        last: 36,
      },
      {
        index: 1,
        id: 'p-pocket',
        label: 'op-pocket1',
        tool: { n: 2, name: expect.any(String) },
        first: 37,
        last: 708,
      },
      {
        index: 2,
        id: undefined,
        label: 'op-drill1',
        tool: { n: 3, name: expect.any(String) },
        first: 709,
        last: 724,
      },
      {
        index: 3,
        id: undefined,
        label: 'op-drill2',
        tool: { n: 4, name: expect.any(String) },
        first: 725,
        last: 816,
      },
      {
        index: 4,
        id: undefined,
        label: 'op-drill3',
        tool: { n: 3, name: expect.any(String) },
        first: 817,
        last: 838,
      },
      // no tool change: the drill still in the spindle
      {
        index: 5,
        id: undefined,
        label: 'op-drill4',
        tool: { n: 3, name: expect.any(String) },
        first: 839,
        last: 850,
      },
      {
        index: 6,
        id: undefined,
        label: 'op-profile1',
        tool: { n: 5, name: expect.any(String) },
        first: 851,
        last: 1102,
      },
    ])
    expect(ops[1]!.tool!.name).toMatch(/^6 mm bull nose/)
    // the operations' times add up to the program's but for the header and footer (no operation)
    const sum = ops.reduce((s, o) => s + o.seconds, 0)
    expect(sum).toBeCloseTo(
      total - secondsOf(timeline, 1, 12) - secondsOf(timeline, 1114, e.lines.length),
      6,
    )
    expect(ops[1]!.seconds).toBeGreaterThan(ops[0]!.seconds)
  })

  it('labels an operation a resume entered at a line by its section', () => {
    const lines = ['(Lead-in)', 'G0 Z5', 'G1 X1 F100', 'G1 X2', '(op-b)', 'G1 X3']
    const r = programOperations(
      lines,
      {
        lineOps: Int32Array.from([-1, -1, 4, 4, 5, 5]),
        sections: [
          { fromLine: 1, label: 'Lead-in' },
          { fromLine: 3, label: 'op-a · tool 2: 6 mm end mill' },
          { fromLine: 5, label: 'op-b · tool 2: 6 mm end mill' },
        ],
      },
      programTimeline(lines, timing()),
    )
    expect(r.map((o) => [o.index, o.label, o.first, o.last])).toEqual([
      [4, 'op-a', 3, 4],
      [5, 'op-b', 5, 6],
    ])
  })

  it('a map that does not fit the lines is not read: the text is', () => {
    const r = programOperations(e.lines, { lineOps: new Int32Array(3) }, timeline)
    expect(r.every((o) => o.id === undefined)).toBe(true)
    expect(r.length).toBeGreaterThan(1)
  })

  it('files: tool changes and operation comments (Fusion), tool changes alone (Estlcam)', () => {
    const fusion = fileLines('fusion-grbl.nc')
    const f = programOperations(fusion, null, programTimeline(fusion, timing()))
    expect(f.map((o) => [o.label, o.tool?.n])).toEqual([
      ['Pocket1', 1],
      ['Contour2', 2],
    ])
    expect(fusion[f[0]!.first - 1]).toBe('(Pocket1)')
    expect(fusion[f[1]!.first - 1]).toBe('(Contour2)')
    expect(f[0]!.last).toBe(f[1]!.first - 1)
    expect(f.every((o) => o.seconds > 0)).toBe(true)
    const est = fileLines('estlcam.nc')
    const g = programOperations(est, null, programTimeline(est, timing()))
    // the comment before the first tool's moves labels them; the marker starts the second
    expect(g.map((o) => [o.label, o.tool?.n, o.first])).toEqual([
      [expect.stringMatching(/^Estlcam style/), undefined, 1],
      [expect.stringMatching(/^Tool 2: /), 2, expect.any(Number)],
    ])
  })

  it("a file's cuts before its first boundary are an operation of their own", () => {
    const lines = [
      'G21 G90',
      'G0 X0 Y0 Z5',
      'G1 Z-1 F100',
      'G0 Z5',
      '(DFYOM TOOL CHANGE 2: V-bit)',
      'M0',
      'G0 X5 Y5',
      'G1 Z-1 F100',
      'G0 Z5',
    ]
    const r = programOperations(lines, null, programTimeline(lines, timing()))
    expect(r.map((o) => [o.label, o.tool?.n, o.first, o.last])).toEqual([
      ['Operation 1', undefined, 1, 4],
      ['Tool 2: V-bit', 2, 5, 9],
    ])
  })

  it('a file without tool changes or comments is one operation, the whole program', () => {
    const lines = ['G21 G90', 'G0 X0 Y0 Z5', 'G1 Z-1 F100', 'G1 X10', 'G0 Z5', 'M2']
    const r = programOperations(lines, null, programTimeline(lines, timing()))
    expect(r).toEqual([
      { index: 0, label: WHOLE_PROGRAM, first: 1, last: 5, seconds: expect.any(Number) },
    ])
  })
})

describe('currentOperation', () => {
  const at = (line: number | undefined, pace = 1) => currentOperation(ops, timeline, line, pace)
  const pocket = ops[1]!

  it('before the first estimate and in the header: the first operation is next', () => {
    for (const line of [undefined, 5]) {
      const r = at(line)
      expect(r.operation).toMatchObject({ index: 0, id: 'p-facing', phase: 'next', progress: 0 })
      expect(r.operation!.secondsLeft).toBeCloseTo(ops[0]!.seconds, 6)
    }
    expect(at(undefined).secondsLeft).toBeCloseTo(total, 6)
  })

  it('inside an operation: progress by estimated time, time left of it and of the program', () => {
    const mid = Math.round((pocket.first + pocket.last) / 2)
    const r = at(mid)
    const done = secondsOf(timeline, pocket.first, mid)
    expect(r.operation).toMatchObject({ index: 1, label: 'op-pocket1', phase: 'running' })
    expect(r.operation!.tool).toMatchObject({ n: 2 })
    expect(r.operation!.progress).toBeCloseTo(done / pocket.seconds, 9)
    expect(r.operation!.secondsLeft).toBeCloseTo(pocket.seconds - done, 6)
    expect(r.secondsLeft).toBeCloseTo(total - timeline[mid - 1]!, 6)
    // at its last line: done; the pace scales the time left
    expect(at(pocket.last).operation!.progress).toBeCloseTo(1, 9)
    expect(at(mid, 1.5).operation!.secondsLeft).toBeCloseTo((pocket.seconds - done) * 1.5, 6)
  })

  it('progress follows time, not lines', () => {
    // a long line after many short ones: half the lines, a sliver of the time
    const lines = [
      'G21 G90',
      'G0 X0 Y0 Z0',
      ...Array.from({ length: 9 }, (_, i) => `G1 X${i + 1} F600`),
      'G1 X1000',
    ]
    const t = programTimeline(lines, timing())
    const o: RunOperation[] = [
      {
        index: 0,
        label: 'a',
        first: 2,
        last: lines.length,
        seconds: secondsOf(t, 2, lines.length),
      },
    ]
    const r = currentOperation(o, t, 7)
    expect(r.operation!.progress).toBeLessThan(0.01)
  })

  it('after the last operation: none, the footer left', () => {
    const r = at(e.lines.length)
    expect(r.operation).toBeUndefined()
    expect(r.secondsLeft).toBe(0)
  })
})

describe('operationStatuses (DF226 RO2)', () => {
  const ops = [
    { index: 0, label: 'A', first: 2, last: 10, seconds: 5 },
    { index: 1, label: 'B', first: 12, last: 20, seconds: 5 },
    { index: 2, label: 'C', first: 21, last: 30, seconds: 5 },
  ]
  it('pending before, running inside (the lines between count to none), done only past the last line', () => {
    expect(operationStatuses(ops, undefined)).toEqual(['pending', 'pending', 'pending'])
    expect(operationStatuses(ops, 1)).toEqual(['pending', 'pending', 'pending'])
    expect(operationStatuses(ops, 2)).toEqual(['running', 'pending', 'pending'])
    expect(operationStatuses(ops, 10)).toEqual(['running', 'pending', 'pending'])
    expect(operationStatuses(ops, 11)).toEqual(['done', 'pending', 'pending'])
    expect(operationStatuses(ops, 21)).toEqual(['done', 'done', 'running'])
    expect(operationStatuses(ops, 31)).toEqual(['done', 'done', 'done'])
  })
  it('a job that ended done: every operation done', () => {
    expect(operationStatuses(ops, 15, true)).toEqual(['done', 'done', 'done'])
  })
})

describe('runPace', () => {
  it(`the estimate alone before ${PACE_AFTER_SECONDS} s, then streaming over estimate, clamped`, () => {
    expect(runPace(50, 29)).toBe(1)
    expect(runPace(45, 30)).toBe(1.5)
    expect(runPace(300, 30)).toBe(2)
    expect(runPace(1, 30)).toBe(0.5)
    expect(runPace(0, 100)).toBe(1)
  })
})

// @module-tag heavy
// Spec: docs/modes/run-operations.md#passes-cut-in-turns-df247 (hardening DF247, user bug
// 2026-12-07): a clone group cuts each instance's passes in turn (Clearing, Walls, Clearing, …);
// Run's rows stay its passes, each with its spans of lines, and the current pass, its progress
// and statuses follow the executing line; "Stop after" ends after both.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { planSetup } from '../plan/plan.fixture'
import { endRecord, liveRecord, startRecord } from './operation-record'
import {
  currentOperation,
  operationAt,
  operationEndAt,
  operationProgress,
  operationStatuses,
  programOperations,
  type RunOperation,
} from './operations'

const region2d = nodeRegion2d()

/** A pocket with Clearing and Walls and `count` clones of it (one plan operation, DF146), exported. */
async function clonedPocket(count: number) {
  const services = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['15', '15'], length: '12', width: '10' },
    depth: '2',
  })
  if (count > 0)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'offset', count, du: '30', dv: '0' }],
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return expectOk(await exportPlan(s.d.doc, planId, services))
}

/** The export's line map as the run job carries it (`job.ts`). */
const mapOf = (e: Awaited<ReturnType<typeof clonedPocket>>) => ({
  lineOps: e.lineOps,
  linePasses: e.linePasses,
  passes: e.passes.map((p) => ({
    id: p.id,
    planOperationId: p.planOperationId ?? '',
    label: p.label,
  })),
})

/** One second per line: line n ends at n s. */
const perLine = (n: number) => Float64Array.from({ length: n }, (_, i) => i + 1)

describe('passes cut in turns (DF247)', () => {
  it('a clone group: one row per pass with its spans; the current pass follows the line', async () => {
    const e = await clonedPocket(2)
    const timeline = perLine(e.lines.length)
    const ops = programOperations(e.lines, mapOf(e), timeline)
    expect(ops.map((o) => o.label)).toEqual(['Pocket 1 × 3 · Clearing', 'Pocket 1 × 3 · Walls'])
    const [clear, walls] = ops as [RunOperation, RunOperation]
    expect(clear.spans).toHaveLength(3)
    expect(walls.spans).toHaveLength(3)
    // the spans are the pass's lines, every one of them, and only those
    for (const o of ops) {
      const k = e.passes.findIndex((p) => p.id === o.passId)
      const lines = o.spans!.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))
      expect(lines.every((l) => e.linePasses[l - 1] === k)).toBe(true)
      expect(lines.length).toBe([...e.linePasses].filter((x) => x === k).length)
      expect(o.seconds).toBe(lines.length)
    }
    // in the first instance's walls: Walls runs, Clearing has its first instance done
    const [w0a, w0b] = walls.spans![0]!
    const mid = Math.floor((w0a + w0b) / 2)
    const now = currentOperation(ops, timeline, mid).operation!
    expect(now).toMatchObject({ passId: walls.passId, phase: 'running' })
    expect(now.progress).toBeCloseTo((mid - w0a + 1) / walls.seconds, 9)
    expect(now.secondsLeft).toBeCloseTo(walls.seconds - (mid - w0a + 1), 9)
    const c0 = clear.spans![0]!
    expect(operationProgress(clear, timeline, mid)).toBeCloseTo(
      (c0[1] - c0[0] + 1) / clear.seconds,
      9,
    )
    // the second instance's clearing: Clearing again; both passes started, neither pending
    const c1 = clear.spans![1]![0]
    expect(currentOperation(ops, timeline, c1).operation).toMatchObject({
      passId: clear.passId,
      phase: 'running',
    })
    expect(operationStatuses(ops, c1)).toEqual(['running', 'running'])
    expect(operationStatuses(ops, e.lines.length)).toEqual(['done', 'done'])
    // before the first: Clearing is next
    expect(operationAt(ops, 1)).toEqual({ op: clear, holds: false })
    // "Stop after" from either pass ends after both
    const map = mapOf(e)
    expect(operationEndAt(e.lines, map, mid)).toBe(walls.last)
    expect(operationEndAt(e.lines, map, c1)).toBe(walls.last)
  })

  it('a pocket on its own keeps one run per pass (no spans)', async () => {
    const e = await clonedPocket(0)
    const ops = programOperations(e.lines, mapOf(e), perLine(e.lines.length))
    expect(ops.map((o) => [o.label, o.spans])).toEqual([
      ['Pocket 1 · Clearing', undefined],
      ['Pocket 1 · Walls', undefined],
    ])
    expect(ops[0]!.last + 1).toBe(ops[1]!.first)
  })

  it('the record: both passes running with their own progress; a stop marks both', () => {
    const ops: RunOperation[] = [
      {
        index: 0,
        id: 'p',
        passId: 'p.clear',
        label: 'C',
        first: 2,
        last: 7,
        spans: [
          [2, 3],
          [6, 7],
        ],
        seconds: 4,
      },
      {
        index: 1,
        id: 'p',
        passId: 'p.walls',
        label: 'W',
        first: 4,
        last: 9,
        spans: [
          [4, 5],
          [8, 9],
        ],
        seconds: 4,
      },
    ]
    const timeline = perLine(10)
    const job = { jobId: 'j', ops, frame: { kind: 'full' as const }, timeline }
    const start = startRecord(undefined, 'plan:p:s:', 'j', ops, job.frame)
    const live = liveRecord(start, job, 5)
    expect(live.operations.map((o) => [o.status, o.progress])).toEqual([
      ['running', 0.5],
      ['running', 0.5],
    ])
    const end = endRecord(start, job, {
      outcome: 'stopped',
      by: 'user',
      executing: 6,
      acknowledged: 6,
      atToolChange: false,
    })
    expect(end.operations.map((o) => [o.status, o.progress, o.stopLine])).toEqual([
      ['stopped', 0.75, 6],
      ['stopped', 0.5, 6],
    ])
  })
})

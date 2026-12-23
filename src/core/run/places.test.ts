// @module-tag heavy
// Spec: docs/modes/run-operations.md#levels-on-the-card-df248 and
// docs/modes/run-recovery.md#start-at-and-resume-name-the-place-hardening-df248 (hardening DF248,
// the user's feedback after a real run, 2026-12-07): a line's place (pass, operation, Clones
// copy) for Start at and the resume dialog, the resume's mapping after a plan change, and the run
// card's levels (operation, copy or feature) with their progress by estimated time.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { planSetup } from '../plan/plan.fixture'
import { programOperations, secondsOf, type RunOperation } from './operations'
import {
  copyAt,
  linePlace,
  planFeatures,
  programCopies,
  resumeLineMapping,
  resumeMapping,
  runLevels,
} from './places'

const region2d = nodeRegion2d()

const services = () => ({
  region2d,
  toolpaths: createToolpathCache(),
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
})

/** A pocket with Clearing and Walls and `count` clones of it (one plan operation, DF146), exported. */
async function clonedPocket(count: number) {
  const sv = services()
  const s = await planSetup({ part: false, services: sv })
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
  const e = expectOk(await exportPlan(s.d.doc, planId, sv))
  const map = {
    lineOps: e.lineOps,
    linePasses: e.linePasses,
    passes: e.passes.map((p) => ({
      id: p.id,
      planOperationId: p.planOperationId ?? '',
      label: p.label,
    })),
  }
  return { e, map, s, planId }
}

/** One second per line: line n ends at n s. */
const perLine = (n: number) => Float64Array.from({ length: n }, (_, i) => i + 1)

describe('places of a run program (DF248)', () => {
  it('a clone group: its copies from the position comments, each line in one copy', async () => {
    const { e, map } = await clonedPocket(2)
    const copies = programCopies(e.lines, e.lineOps)
    expect(copies.map((c) => [c.name, e.lines[c.line - 1]])).toEqual([
      ['Pocket 1 clones', '(Pocket 1 clones #1)'],
      ['Pocket 1 clones', '(Pocket 1 clones #2)'],
      ['Pocket 1 clones', '(Pocket 1 clones #3)'],
    ])
    const ops = programOperations(e.lines, map, perLine(e.lines.length))
    const [clear, walls] = ops as [RunOperation, RunOperation]
    // each instance's clearing and walls are in its copy
    for (let k = 0; k < 3; k++) {
      for (const line of [clear.spans![k]![0], walls.spans![k]![1]])
        expect(copyAt(copies, e.lineOps, line)).toMatchObject({ n: k + 1, count: 3 })
    }
    // the copies cover the operation's lines without a gap
    const all = [1, 2, 3].map((n) => copyAt(copies, e.lineOps, copies[n - 1]!.line)!)
    expect(all[0]!.last + 1).toBe(all[1]!.first)
    expect(all[1]!.last + 1).toBe(all[2]!.first)
    expect(all[2]!.last).toBe(walls.last)
    // outside the operation (the header) there is no copy
    expect(copyAt(copies, e.lineOps, 1)).toBeUndefined()
  })

  it('a pocket on its own has no copies; its places name the pass only', async () => {
    const { e, map } = await clonedPocket(0)
    expect(programCopies(e.lines, e.lineOps)).toEqual([])
    const ops = programOperations(e.lines, map, perLine(e.lines.length))
    expect(linePlace(map, [], ops[1]!.first)).toEqual({
      passId: ops[1]!.passId,
      planOperationId: ops[1]!.id,
      pass: 'Pocket 1 · Walls',
    })
    // a program without a line map has no place
    expect(linePlace({}, [], 5)).toEqual({})
  })

  it('a line in a copy names its pass and its copy (Start at, the resume dialog)', async () => {
    const { e, map } = await clonedPocket(2)
    const copies = programCopies(e.lines, e.lineOps)
    const ops = programOperations(e.lines, map, perLine(e.lines.length))
    const walls = ops[1]!
    expect(linePlace(map, copies, walls.spans![1]![0])).toEqual({
      passId: walls.passId,
      planOperationId: walls.id,
      pass: 'Pocket 1 × 3 · Walls',
      copy: { name: 'Pocket 1 clones', n: 2, count: 3 },
    })
    // a comment line (the copy's own) looks ahead to the pass it starts
    expect(linePlace(map, copies, copies[1]!.line).pass).toMatch(/· Clearing$/)
  })

  it('the card: the operation over both passes, the copy, each with progress by time', async () => {
    const { e, map } = await clonedPocket(2)
    const copies = programCopies(e.lines, e.lineOps)
    const timeline = perLine(e.lines.length)
    const ops = programOperations(e.lines, map, timeline)
    const [clear, walls] = ops as [RunOperation, RunOperation]
    // in the second copy's walls
    const [a, b] = walls.spans![1]!
    const line = Math.floor((a + b) / 2)
    const levels = runLevels(ops, timeline, line, { lineOps: e.lineOps, copies, pace: 2 })
    // the operation: both passes' spans, here every line from the first clearing to the line
    const total = clear.seconds + walls.seconds
    const done = secondsOf(timeline, clear.first, line) - gaps(ops, clear.first, line)
    expect(levels.operation).toMatchObject({ label: 'Pocket 1 × 3' })
    expect(levels.operation!.progress).toBeCloseTo(done / total, 9)
    expect(levels.operation!.secondsLeft).toBeCloseTo((total - done) * 2, 9)
    // the copy: its lines from its comment to the next one
    const c = copyAt(copies, e.lineOps, line)!
    expect(levels.feature).toMatchObject({ kind: 'copy', label: 'Pocket 1 clones', n: 2, count: 3 })
    expect(levels.feature!.progress).toBeCloseTo((line - c.first + 1) / (c.last - c.first + 1), 9)
    // between the passes' lines (the header): no copy
    expect(runLevels(ops, timeline, 1, { lineOps: e.lineOps, copies }).feature).toBeUndefined()
  })

  it('a lone pocket has no operation level (its pass is the operation unless it has two)', () => {
    const one: RunOperation[] = [
      {
        index: 0,
        id: 'p',
        passId: 'p.c',
        label: 'Pocket 1 · Clearing',
        first: 2,
        last: 5,
        seconds: 4,
      },
    ]
    expect(runLevels(one, perLine(6), 3)).toEqual({})
    const two: RunOperation[] = [
      ...one,
      {
        index: 1,
        id: 'p',
        passId: 'p.w',
        label: 'Pocket 1 · Walls',
        first: 6,
        last: 9,
        seconds: 4,
      },
    ]
    expect(runLevels(two, perLine(10), 6).operation).toEqual({
      label: 'Pocket 1',
      progress: 5 / 8,
      secondsLeft: 3,
    })
  })

  it('a design feature: its plan operations together, from JobAbout.features', () => {
    const ops: RunOperation[] = [
      { index: 0, id: 'a', label: 'Counterbore', first: 2, last: 5, seconds: 4 },
      { index: 1, id: 'b', label: 'Drill', first: 6, last: 9, seconds: 4 },
      { index: 2, id: 'c', label: 'Profile', first: 10, last: 11, seconds: 2 },
    ]
    const features = [
      { planOperationId: 'a', id: 'hole1', label: 'Bolt hole 1' },
      { planOperationId: 'b', id: 'hole1', label: 'Bolt hole 1' },
    ]
    const levels = runLevels(ops, perLine(12), 7, { features })
    expect(levels.feature).toEqual({
      kind: 'feature',
      label: 'Bolt hole 1',
      progress: 6 / 8,
      secondsLeft: 2,
    })
    expect(runLevels(ops, perLine(12), 10, { features }).feature).toBeUndefined()
  })

  it('planFeatures: a plan operation of one feature names it; plain operations and Clones none', async () => {
    const { s, planId } = await clonedPocket(2)
    const plan = s.plan(planId)
    // the pocket's Clones is the copies' level (from the program), not a feature
    expect(planFeatures(plan, plan.setups[0]!.id)).toEqual([])
  })

  it('planFeatures: a counterbored hole names its feature on each of its plan operations', async () => {
    const sv = services()
    const s = await planSetup({ part: false, services: sv })
    await s.run('design.hole.add', {
      partId: s.partId,
      center: ['30', '30'],
      fastener: 'M5',
      type: 'counterbore',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = s.plan(planId)
    const setup = plan.setups[0]!
    const features = planFeatures(plan, setup.id)
    expect(features.length).toBe(setup.operations.length)
    expect(new Set(features.map((f) => f.id))).toEqual(new Set(['hole1']))
    expect(features[0]!.label).toBe(s.d.doc.parts[s.partId]!.features![0]!.name)
  })
})

/** Seconds of lines between `from` and `to` in no row (the comments between spans). */
function gaps(ops: readonly RunOperation[], from: number, to: number): number {
  let n = 0
  for (let l = from; l <= to; l++)
    if (!ops.some((o) => (o.spans ?? [[o.first, o.last]]).some(([a, b]) => a <= l && l <= b)))
      n += 1
  return n
}

describe('the resume after a stop (DF248)', () => {
  const points = [
    { line: 10, planOperationId: 'op1', passId: 'op1.clear', pass: 'Pocket 1 × 3 · Clearing' },
    { line: 40, planOperationId: 'op1', passId: 'op1.walls', pass: 'Pocket 1 × 3 · Walls' },
    { line: 90, planOperationId: 'op2' },
  ]

  it('an unchanged plan: the same program, at the pass start', () => {
    expect(
      resumeMapping({ planOperationId: 'op1', passId: 'op1.walls' }, points, {
        changed: false,
        stopGone: false,
      }),
    ).toEqual({
      kind: 'same',
      line: 40,
      place: { planOperationId: 'op1', passId: 'op1.walls', pass: 'Pocket 1 × 3 · Walls' },
    })
  })

  it('DF1222: a line of the same program: the place of the point before it', () => {
    expect(resumeLineMapping(47, points)).toEqual({
      kind: 'same',
      line: 47,
      place: { planOperationId: 'op1', passId: 'op1.walls', pass: 'Pocket 1 × 3 · Walls' },
    })
    expect(resumeLineMapping(47, undefined)).toEqual({ kind: 'same', line: 47 })
  })

  it('a changed plan: by operation and pass, at its first line in the new program', () => {
    expect(
      resumeMapping({ planOperationId: 'op2' }, points, { changed: true, stopGone: false }),
    ).toEqual({ kind: 'operation', line: 90, place: { planOperationId: 'op2' } })
    // a pass the new program does not have: its operation's first point
    expect(
      resumeMapping({ planOperationId: 'op1', passId: 'op1.floor' }, points, {
        changed: true,
        stopGone: false,
      }),
    ).toMatchObject({ kind: 'operation', line: 10 })
    // the program not read yet: the mapping without a line
    expect(
      resumeMapping({ planOperationId: 'op2' }, undefined, { changed: true, stopGone: false }),
    ).toEqual({ kind: 'operation' })
  })

  it('the stopped operation removed and no start chosen: nothing maps', () => {
    expect(
      resumeMapping({ planOperationId: 'op1' }, points, { changed: true, stopGone: true }),
    ).toEqual({ kind: 'none' })
    expect(resumeMapping(undefined, points, { changed: false, stopGone: false })).toEqual({
      kind: 'none',
    })
  })
})

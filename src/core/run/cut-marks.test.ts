// Marks from Run (hardening DF135 C2, docs/modes/cut-state.md#marking): which plan operations a
// run finished from its record (each operation's first line, where it stopped), what a resumed
// run keeps, which design units that cuts in full, and what Run does: mark a real `done` run,
// offer a stopped one, nothing on the virtual machine, a changed plan or while a resume waits.
// The runs themselves (loopback and virtual machine) are in commands.test.ts.
import { describe, expect, it } from 'vitest'
import { machiningDTO } from '../plan/passes/roughing'
import { addRoughPass, planSetup } from '../plan/plan.fixture'
import type { PlanDTO } from '../plan/plan.dto'
import { marksCutAfterRun } from '../project/document'
import {
  carriedFinished,
  completedStoppedOperations,
  finishedOperations,
  finishedUnits,
  foldRoughing,
  runCutMarks,
} from './cut-marks'
import type { OperationRecord, RecordStatus } from './operation-record'
import { runPlanHash } from './plan-hash'
import type { LastRun } from './service'

const START = [
  { planOperationId: 'b', fromLine: 40 },
  { planOperationId: 'a', fromLine: 10 },
  { planOperationId: 'c', fromLine: 90 },
]

describe('finishedOperations', () => {
  it('a done run finished every streamed operation, in program order', () => {
    expect(finishedOperations(START, 'done', undefined)).toEqual(['a', 'b', 'c'])
  })

  it('a stopped run finished those before the operation in progress, never that one (Q197)', () => {
    expect(finishedOperations(START, 'stopped', 'b')).toEqual(['a'])
    expect(finishedOperations(START, 'failed', 'c')).toEqual(['a', 'b'])
    expect(finishedOperations(START, 'stopped', 'a')).toEqual([])
    expect(finishedOperations(START, 'stopped', undefined)).toEqual([])
  })
})

describe('carriedFinished', () => {
  const before: LastRun = {
    jobId: 'j1',
    planId: 'p',
    setupId: 's',
    outcome: 'failed',
    planHash: 'h',
    finished: ['a', 'b'],
  }
  const same = { planId: 'p', setupId: 's', planHash: 'h', real: false }

  it('a resume keeps what the run before finished and it does not stream', () => {
    expect(carriedFinished(before, same, START.slice(0, 1))).toEqual(['a'])
    expect(carriedFinished(before, same, [{ planOperationId: 'c', fromLine: 1 }])).toEqual([
      'a',
      'b',
    ])
  })

  it('a run from the beginning, another setup or a changed program keeps nothing', () => {
    expect(carriedFinished(before, same, START)).toEqual([])
    expect(carriedFinished(before, { ...same, setupId: 't' }, [])).toEqual([])
    expect(carriedFinished(before, { ...same, planHash: 'x' }, [])).toEqual([])
    expect(carriedFinished(undefined, same, [])).toEqual([])
  })

  it('DF703: nothing between a simulation and a real machine, either way', () => {
    const rest = START.slice(0, 1)
    const real: LastRun = { ...before, real: true }
    expect(carriedFinished(before, { ...same, real: true }, rest)).toEqual([])
    expect(carriedFinished(real, same, rest)).toEqual([])
    expect(carriedFinished(real, { ...same, real: true }, rest)).toEqual(['a'])
  })
})

describe('finishedUnits and runCutMarks', () => {
  /** A facing and a pocket with roughing: one setup. */
  async function plan() {
    const s = await planSetup({ part: false })
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'facing1.floor',
      shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '24' },
      depth: '4',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    // PW8: the pocket's roughing pass, run as its own plan operation (the machining view)
    await addRoughPass(s, planId, [
      s.plan(planId).setups[0]!.operations.find((o) => o.designOperationIds.includes('pocket1'))!
        .id,
    ])
    // Run reads the stored plan (its hash, the marks); the program's ids are the machining view's
    const p = s.plan(planId)
    const opOf = (d: string) =>
      machiningDTO(p).setups[0]!.operations.find((o) => o.designOperationIds.includes(d))!.id
    return { p, part: s.d.doc.parts[s.partId]!, opOf }
  }
  const lastRun = (p: PlanDTO, over: Partial<LastRun>): LastRun => ({
    jobId: 'j',
    planId: p.id,
    setupId: p.setups[0]!.id,
    outcome: 'done',
    planHash: runPlanHash(p, p.setups[0]!.id),
    finished: machiningDTO(p).setups[0]!.operations.map((o) => o.id),
    real: true,
    ...over,
  })

  it('a real done run of an unchanged program marks every unit it cut', async () => {
    const { p, part } = await plan()
    expect(runCutMarks(lastRun(p, {}), p, part)).toEqual({
      kind: 'mark',
      planId: p.id,
      units: ['facing1', 'pocket1'],
    })
  })

  it("DF248: a project that does not mark after a run offers them instead, as 'done'", async () => {
    const { p, part } = await plan()
    expect(runCutMarks(lastRun(p, {}), p, part, undefined, false)).toEqual({
      kind: 'offer',
      planId: p.id,
      units: ['facing1', 'pocket1'],
      done: true,
    })
    // a stop offers as before, whatever the setting
    const stopped = lastRun(p, { outcome: 'stopped', finished: [] })
    expect(runCutMarks(stopped, p, part, undefined, false)).toEqual(
      runCutMarks(stopped, p, part, undefined, true),
    )
  })

  it('DF248: the project setting, off when absent; project.settings.update sets and clears it', async () => {
    const s = await planSetup()
    expect(marksCutAfterRun(s.d.doc)).toBe(false)
    await s.run('project.settings.update', { markCutAfterRun: true })
    expect(s.d.doc.settings).toEqual({ markCutAfterRun: true })
    expect(marksCutAfterRun(s.d.doc)).toBe(true)
    await s.run('project.settings.update', { markCutAfterRun: null })
    expect(s.d.doc.settings).toBeUndefined()
    expect(marksCutAfterRun(s.d.doc)).toBe(false)
  })

  it('a partly cut unit is not marked: the roughing pass alone does not cut the pocket', async () => {
    const { p, part, opOf } = await plan()
    const partly = [opOf('facing1'), opOf('pocket1_roughing')]
    expect(finishedUnits(p, partly, part)).toEqual(['facing1'])
    const stopped = lastRun(p, {
      outcome: 'stopped',
      planOperationId: opOf('pocket1'),
      finished: partly,
    })
    expect(runCutMarks(stopped, p, part)).toEqual({
      kind: 'offer',
      planId: p.id,
      units: ['facing1'],
    })
  })

  it('the virtual machine, a changed plan, a pending resume or nothing new mark nothing', async () => {
    const { p, part } = await plan()
    const { real: _real, ...virtual } = lastRun(p, {})
    expect(runCutMarks(virtual, p, part)).toEqual({ kind: 'none', reason: 'notReal' })
    expect(runCutMarks(lastRun(p, { planHash: 'old' }), p, part)).toEqual({
      kind: 'none',
      reason: 'changed',
    })
    const interrupted = lastRun(p, {
      outcome: 'failed',
      interruption: {} as NonNullable<LastRun['interruption']>,
    })
    expect(runCutMarks(interrupted, p, part)).toEqual({ kind: 'none', reason: 'resumePending' })
    expect(runCutMarks(lastRun(p, { finished: [] }), p, part)).toEqual({
      kind: 'none',
      reason: 'nothing',
    })
    const marked = { ...part, alreadyCut: ['facing1', 'pocket1'] }
    expect(runCutMarks(lastRun(p, {}), p, marked)).toEqual({ kind: 'none', reason: 'nothing' })
    expect(runCutMarks(undefined, p, part)).toEqual({ kind: 'none', reason: 'notPlan' })
  })
})

describe('completed (stopped) in the offer (DF226 RO6, OQ8)', () => {
  async function plan() {
    const s = await planSetup({ part: false })
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'facing1.floor',
      shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '24' },
      depth: '4',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    // PW8: the pocket's roughing pass, run as its own plan operation (the machining view)
    await addRoughPass(s, planId, [
      s.plan(planId).setups[0]!.operations.find((o) => o.designOperationIds.includes('pocket1'))!
        .id,
    ])
    const p = s.plan(planId)
    const ops = machiningDTO(p).setups[0]!.operations
    const opOf = (d: string) => ops.find((o) => o.designOperationIds.includes(d))!.id
    return { p, part: s.d.doc.parts[s.partId]!, opOf }
  }
  const run = (p: PlanDTO, over: Partial<LastRun>): LastRun => ({
    jobId: 'j',
    planId: p.id,
    setupId: p.setups[0]!.id,
    outcome: 'stopped',
    planHash: runPlanHash(p, p.setups[0]!.id),
    real: true,
    ...over,
  })
  /** The run's record with `statuses` by plan operation id (others pending). */
  const record = (
    p: PlanDTO,
    statuses: Record<string, [RecordStatus, number]>,
    key = `plan:${p.id}:${p.setups[0]!.id}:${runPlanHash(p, p.setups[0]!.id)}`,
  ): OperationRecord => ({
    key,
    jobId: 'j',
    operations: machiningDTO(p).setups[0]!.operations.map((o, index) => ({
      index,
      id: o.id,
      label: o.id,
      status: statuses[o.id]?.[0] ?? 'pending',
      progress: statuses[o.id]?.[1] ?? 0,
    })),
  })

  it('reads the completed (stopped) operations of the run’s own record only', async () => {
    const { p, opOf } = await plan()
    const rec = record(p, {
      [opOf('facing1')]: ['done', 1],
      [opOf('pocket1_roughing')]: ['completedStopped', 0.943],
      [opOf('pocket1')]: ['stopped', 0.5],
    })
    expect([...completedStoppedOperations(run(p, {}), rec)]).toEqual([
      [opOf('pocket1_roughing'), 0.943],
    ])
    expect(completedStoppedOperations(run(p, {}), record(p, {}, 'plan:other')).size).toBe(0)
    expect(completedStoppedOperations(run(p, {}), undefined).size).toBe(0)
  })

  it('a stop above 90 % offers its unit unticked with its percentage, beside the finished ones', async () => {
    const { p, part, opOf } = await plan()
    const finished = [opOf('facing1'), opOf('pocket1_roughing')]
    const rec = record(p, {
      [opOf('facing1')]: ['done', 1],
      [opOf('pocket1_roughing')]: ['done', 1],
      [opOf('pocket1')]: ['completedStopped', 0.94],
    })
    const stopped = run(p, { planOperationId: opOf('pocket1'), finished })
    expect(runCutMarks(stopped, p, part, rec)).toEqual({
      kind: 'offer',
      planId: p.id,
      units: ['facing1'],
      partial: [{ unit: 'pocket1', progress: 0.94 }],
    })
  })

  it('a stop at or below 90 % is never offered (Q197)', async () => {
    const { p, part, opOf } = await plan()
    const finished = [opOf('facing1'), opOf('pocket1_roughing')]
    const rec = record(p, { [opOf('pocket1')]: ['stopped', 0.9] })
    expect(runCutMarks(run(p, { finished }), p, part, rec)).toEqual({
      kind: 'offer',
      planId: p.id,
      units: ['facing1'],
    })
  })

  it('a unit that still needs an unfinished operation is not offered', async () => {
    const { p, part, opOf } = await plan()
    // the roughing pass stopped above 90 %, the pocket's finish never ran
    const rec = record(p, { [opOf('pocket1_roughing')]: ['completedStopped', 0.95] })
    expect(runCutMarks(run(p, { finished: [opOf('facing1')] }), p, part, rec)).toEqual({
      kind: 'offer',
      planId: p.id,
      units: ['facing1'],
    })
  })

  it('only a completed (stopped) unit: offered alone; lowest percentage of its operations', async () => {
    const { p, part, opOf } = await plan()
    const marked = { ...part, alreadyCut: ['facing1'] }
    const rec = record(p, {
      [opOf('pocket1_roughing')]: ['completedStopped', 0.97],
      [opOf('pocket1')]: ['completedStopped', 0.92],
    })
    expect(runCutMarks(run(p, {}), p, marked, rec)).toEqual({
      kind: 'offer',
      planId: p.id,
      units: [],
      partial: [{ unit: 'pocket1', progress: 0.92 }],
    })
  })

  it('a done job after a skip offers instead of marking when the record holds one', async () => {
    const { p, part, opOf } = await plan()
    // "Stop and start next" left the facing completed (stopped); the next job ran to the end
    const finished = [opOf('pocket1_roughing'), opOf('pocket1')]
    const rec = record(p, {
      [opOf('facing1')]: ['completedStopped', 0.96],
      [opOf('pocket1_roughing')]: ['done', 1],
      [opOf('pocket1')]: ['done', 1],
    })
    const done = run(p, { outcome: 'done', finished })
    expect(runCutMarks(done, p, part, rec)).toEqual({
      kind: 'offer',
      planId: p.id,
      units: ['pocket1'],
      partial: [{ unit: 'facing1', progress: 0.96 }],
    })
    // without the record (or once it is done) the run marks as C2 did
    expect(runCutMarks(done, p, part)).toEqual({ kind: 'mark', planId: p.id, units: ['pocket1'] })
  })

  it('PW8: a rough pass counts toward its operation: finished with it, stopped at the lower progress', async () => {
    const { p, part, opOf } = await plan()
    const rough = opOf('pocket1_roughing')
    const pocket = opOf('pocket1')
    expect(rough).toBe(`${pocket}_rough`)
    // the pocket finished but its roughing stopped above 90 %: offered at the roughing's percentage
    const rec = record(p, {
      [opOf('facing1')]: ['done', 1],
      [rough]: ['completedStopped', 0.91],
      [pocket]: ['done', 1],
    })
    const done = run(p, { outcome: 'done', finished: [opOf('facing1'), pocket] })
    expect(runCutMarks(done, p, part, rec)).toEqual({
      kind: 'offer',
      planId: p.id,
      units: ['facing1'],
      partial: [{ unit: 'pocket1', progress: 0.91 }],
    })
    // the fold itself: the rough id is gone; the pocket finishes only with its roughing
    expect(foldRoughing(p, [rough, pocket], new Map())).toEqual({
      finished: [pocket],
      stopped: new Map(),
      skins: [],
    })
    expect(foldRoughing(p, [pocket], new Map())).toEqual({
      finished: [],
      stopped: new Map(),
      skins: [],
    })
    expect(foldRoughing(p, [rough], new Map([[pocket, 0.95]]))).toEqual({
      finished: [],
      stopped: new Map([[pocket, 0.95]]),
      skins: [],
    })
    // the machining view as the plan reads the same
    expect(foldRoughing(machiningDTO(p), [pocket], new Map([[rough, 0.93]]))).toEqual({
      finished: [],
      stopped: new Map([[pocket, 0.93]]),
      skins: [],
    })
  })
})

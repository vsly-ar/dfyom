// @module-tag heavy
// The already-cut marks over a crash (hardening DF1688): the journal as it is on disk, a restart,
// the resume, its end. What finished before and after the crash is marked, nothing else is.
// Doc: docs/modes/cut-state.md#over-a-crash-df1688
import { afterEach, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import {
  begin,
  connect,
  finish,
  kept,
  part,
  run,
  waits,
  zRight,
  type Run,
  type T,
  type Target,
} from './commands.run.fixture'
import { runCutMarks, runMarkUpdate } from './cut-marks'
import { PLANNER_BLOCKS } from './grbl/emulator/planner'
import type { RunJournal } from './journal'
import { launchRecord } from './launch'

afterEach(closeClients)

type Kept = ReturnType<typeof kept>
const live = (t: T) => t.d.doc.parts[t.s.partId]!
const decide = (t: T) =>
  runCutMarks(
    t.status().lastRun,
    t.d.doc.plans[t.planId],
    live(t),
    t.status().operationRecord,
    true,
    t.d.doc.parts,
  )
/** What Run's window does at the end of a run it started. */
async function mark(t: T) {
  const m = decide(t)
  if (m.kind !== 'mark') return m
  const update = runMarkUpdate(live(t), m.units, m.skins)
  expectOk(
    await t.run('design.part.update', { partId: t.s.partId, ...update, cutByRun: t.planId }, ui),
  )
  return m
}
const byHand = async (t: T, alreadyCut: readonly string[]) =>
  void expectOk(await t.run('design.part.update', { partId: t.s.partId, alreadyCut }, ui))
const marked = (t: T) => [...(live(t).alreadyCut ?? [])].sort()

const status = (j: RunJournal | undefined, id: string) =>
  j?.operations?.operations.find((e) => e.id === id)?.status

/** Runs until the journal on disk shows `id` started and a full planner past it. */
const until = (t: T, k: Kept, r: Run, id: string) =>
  onDisk(t, k, r, (j) => {
    const from = j.job.plan?.operations.find((o) => o.planOperationId === id)?.fromLine
    return (
      from !== undefined &&
      j.progress.acknowledged > from + PLANNER_BLOCKS + 1 &&
      status(j, id) === 'running'
    )
  })
/** Runs until the journal on disk shows the tool change after `id`. */
const toChange = (t: T, k: Kept, r: Run, id: string) =>
  onDisk(t, k, r, (j) => j.waiting?.kind === 'toolChange' && status(j, id) === 'done')

async function onDisk(t: T, k: Kept, r: Run, is: (j: RunJournal) => boolean): Promise<RunJournal> {
  const there = () => {
    const j = k.journal.at(-1)
    return j?.job.jobId === r.jobId && is(j)
  }
  for (;;) {
    expect(await waitFor(() => there() || waits(t) || r.over())).toBe(true)
    if (there()) return structuredClone(k.journal.at(-1)!)
    expect(r.over()).toBe(false)
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    await waitFor(() => !waits(t))
  }
}
/** The app opened again after it died with `disk` as its journal; what ran is gone. */
async function crash(t: T, r: Run, disk: RunJournal) {
  expect(disk.state).toBe('running')
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  await r.result
  expect(await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')).toBe(
    true,
  )
  reopen(t, { ...disk, state: 'interrupted', reason: 'appCrashed' })
}
function reopen(t: T, journal: RunJournal) {
  Object.assign(t.client, {
    lastRun: undefined,
    record: undefined,
    opRecord: undefined,
    planRecords: {},
    onDisk: undefined,
    lastAbout: undefined,
    lastProgram: undefined,
  })
  t.client.restoreLaunch(launchRecord({ journal })!)
}

/** Facing, pocket, drilling; crashed in the pocket. */
async function crashed(target: Target = 'serial') {
  const k = kept()
  const t = await part(k, true)
  await connect(t, target)
  const plan = t.s.plan(t.planId).setups.at(-1)!.operations
  const [facing, pocket, drilling] = plan.map((o) => o.id) as [string, string, string]
  const [f, p, d] = plan.map((o) => o.designOperationIds[0]!) as [string, string, string]
  const r = await begin(t, {})
  const disk = await until(t, k, r, pocket)
  await crash(t, r, disk)
  return { t, k, disk, facing, pocket, drilling, units: { f, p, d } }
}
const same = (from: string) => ({ from, piece: 'same' })

describe('the marks of a run that crashed and was resumed (DF1688)', () => {
  it('what finished before the crash and after it is marked, nothing before the end', async () => {
    const { t, facing, pocket, units } = await crashed()
    expect(t.status().lastRun).toMatchObject({ finished: [facing], real: true })
    expect(decide(t)).toEqual({ kind: 'none', reason: 'resumePending' })
    expectOk((await run(t, same(pocket))) as never)
    expect((await mark(t)).kind).toBe('mark')
    expect(marked(t)).toEqual([units.f, units.p, units.d].sort())
  })

  it('a second crash, at the resume’s next tool change', async () => {
    const { t, k, pocket, drilling, facing, units } = await crashed()
    const r = await begin(t, same(pocket))
    await crash(t, r, await toChange(t, k, r, pocket))
    expect(t.status().lastRun?.finished).toEqual([facing, pocket])
    expectOk((await run(t, same(drilling))) as never)
    await mark(t)
    expect(marked(t)).toEqual([units.f, units.p, units.d].sort())
  })

  it('a resume at a later operation: the one it crashed in is not marked', async () => {
    const { t, drilling, units } = await crashed()
    expectOk((await run(t, { from: drilling, piece: 'cut' })) as never)
    await mark(t)
    expect(marked(t)).toEqual([units.f, units.d].sort())
  })

  it('not resumed: nothing by itself; after Dismiss what had finished is offered', async () => {
    const { t, units } = await crashed()
    t.client.dismissInterruption()
    expect(await mark(t)).toMatchObject({ kind: 'offer', units: [units.f] })
    expect(marked(t)).toEqual([])
  })

  it('without the facts in the journal, only what the resume cut', async () => {
    const { t, disk, drilling, units } = await crashed()
    const { operations: _o, ...old } = disk
    reopen(t, { ...old, state: 'interrupted', reason: 'appCrashed' })
    expect(t.status().lastRun).not.toHaveProperty('finished')
    expectOk((await run(t, { from: drilling, piece: 'cut' })) as never)
    await mark(t)
    expect(marked(t)).toEqual([units.d])
  })

  it('the virtual machine’s are never marks of a real run', async () => {
    const { t, disk, drilling, units } = await crashed()
    reopen(t, {
      ...disk,
      machine: { ...disk.machine, target: 'virtual' },
      state: 'interrupted',
      reason: 'appCrashed',
    })
    expect(t.status().lastRun).not.toHaveProperty('real')
    expectOk((await run(t, { from: drilling, piece: 'cut' })) as never)
    await mark(t)
    expect(marked(t)).toEqual([units.d])
  })

  it('another program since: nothing of the old one is taken over', async () => {
    const { t, disk, drilling, units } = await crashed()
    const plan = { ...disk.job.plan!, planHash: 'older' }
    const key = disk.operations!.key.replace(/[^:]*$/, 'older')
    reopen(t, {
      ...disk,
      job: { ...disk.job, plan },
      operations: { ...disk.operations!, key },
      state: 'interrupted',
      reason: 'appCrashed',
    })
    t.client.dismissInterruption()
    expect(decide(t)).toEqual({ kind: 'none', reason: 'changed' })
    expectOk((await run(t, { from: drilling, piece: 'cut' })) as never)
    await mark(t)
    expect(marked(t)).toEqual([units.d])
  })

  describe('a mark taken back after its operation was cut', () => {
    it('after the crash: the resume does not set it again', async () => {
      const { t, pocket, units } = await crashed()
      await byHand(t, [units.f])
      await byHand(t, [])
      expectOk((await run(t, same(pocket))) as never)
      await mark(t)
      expect(marked(t)).toEqual([units.p, units.d].sort())
    })

    it('nor over a second crash, before the resume or in it', async () => {
      const { t, k, pocket, drilling, units } = await crashed()
      await byHand(t, [units.f])
      await byHand(t, [])
      reopen(t, structuredClone(k.journal.at(-1)!))
      const r = await begin(t, same(pocket))
      await crash(t, r, await toChange(t, k, r, pocket))
      expectOk((await run(t, same(drilling))) as never)
      await mark(t)
      expect(marked(t)).toEqual([units.p, units.d].sort())
    })

    it('while the resume runs; what the resume is still to cut is marked', async () => {
      const { t, k, pocket, drilling, units } = await crashed()
      await byHand(t, [units.f, units.d])
      const r = await begin(t, { ...same(pocket), markedCut: true })
      await until(t, k, r, pocket)
      await byHand(t, [])
      expectOk((await finish(t, r)) as never)
      expect(t.status().lastRun?.finished).toEqual([pocket, drilling])
      await mark(t)
      expect(marked(t)).toEqual([units.p, units.d].sort())
    })

    it('after Dismiss it is not offered, and the discarded journal does not come back', async () => {
      const { t, k, units } = await crashed()
      t.client.dismissInterruption()
      const saves = k.journal.length
      await byHand(t, [units.f])
      await byHand(t, [])
      expect(decide(t)).toEqual({ kind: 'none', reason: 'nothing' })
      expect(k.journal).toHaveLength(saves)
    })

    it('cut again after it, it is marked', async () => {
      const { t, facing, units } = await crashed()
      await byHand(t, [units.f])
      await byHand(t, [])
      expectOk((await run(t, { piece: 'same' })) as never)
      expect(t.status().lastRun?.finished).toContain(facing)
      await mark(t)
      expect(marked(t)).toEqual([units.f, units.p, units.d].sort())
    })

    it('Clear marks of others leaves what the crashed run had finished', async () => {
      const { t, pocket, units } = await crashed()
      await byHand(t, [units.d])
      await byHand(t, [])
      expectOk((await run(t, same(pocket))) as never)
      await mark(t)
      expect(marked(t)).toEqual([units.f, units.p, units.d].sort())
    })
  })

  it('closed after the resume’s end: the last run still has what the crashed one finished', async () => {
    const { t, k, facing, pocket, drilling } = await crashed()
    expectOk((await run(t, same(pocket))) as never)
    const j = k.journal.at(-1)!
    expect(j.state).toBe('done')
    reopen(t, j)
    expect(t.status().lastRun?.finished).toEqual([facing, pocket, drilling])
  })
})

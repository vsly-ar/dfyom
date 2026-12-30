// @module-tag heavy
// What the last run cut in the clamped piece, whatever ran or changed since (hardening DF1692): a
// practice run, a file or a restart does not lose it, and a wait names a place on the stock top
// only where the record says it is uncut, or on a new piece. Loopback serial connection.
// Doc: docs/modes/run-operations.md#what-else-ran-df1692
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, setup, ui, waitFor } from './commands.fixture'
import {
  begin,
  check,
  connect,
  connectAgain,
  kept,
  part,
  run,
  stopInPocket,
  waits,
  zRight,
  type Run,
  type T,
} from './commands.run.fixture'
import type { ToolChangeInfo } from './grbl/sender'
import { JOURNAL_FORMAT, RunJournalSchema, type RunJournal } from './journal'
import { launchRecord } from './launch'

afterEach(closeClients)

const FILE = '/jobs/clean-up.nc'
const files = new Map([
  [FILE, 'G21 G90 G94 G17\nG54\nM3 S3000\nG0 Z5\nG0 X10 Y10\nG1 Z1 F300\nG0 Z5\nM5\nM30\n'],
])

type Between = 'nothing' | 'practice' | 'file' | 'restart'

const made = async (bottom = false) => {
  const k = kept()
  const t = await part(k, true, bottom, false, files)
  await connect(t, 'serial')
  return { t, k }
}
const ops = (t: T, planId = t.planId) =>
  t.d.doc.plans[planId]!.setups.at(-1)!.operations.map((o) => o.id)

/** The app closed and opened again: only the journal is left. */
function restart(t: T, journal: RunJournal) {
  Object.assign(t.client, {
    lastRun: undefined,
    record: undefined,
    opRecord: undefined,
    planRecords: {},
    onDisk: undefined,
    lastAbout: undefined,
    lastProgram: undefined,
  })
  const read = RunJournalSchema.parse(JSON.parse(JSON.stringify(journal)))
  t.client.restoreLaunch(launchRecord({ journal: read })!)
}

async function between(t: T, k: ReturnType<typeof kept>, how: Between) {
  if (how === 'file' || how === 'restart') expectOk((await run(t, { file: FILE })) as never)
  if (how === 'restart') restart(t, k.journal.at(-1)!)
  if (how !== 'practice') return
  const close = async () => {
    expectOk(await t.run('run.connection.close', {}, ui))
    await waitFor(() => t.status().connection.state !== 'open')
  }
  await close()
  expectOk(await t.open({ prepare: true, timeScale: 50 }))
  expectOk((await run(t, { setupId: t.s.plan(t.planId).setups[0]!.id, piece: 'new' })) as never)
  await close()
  await connectAgain(t)
}

type Change = 'narrowed' | 'moved' | 'deleted'
/** The facing changed, or the pocket in its floor deleted, in a copy of the plan, as an in-use plan is edited. */
async function changed(t: T, how: Change) {
  const { partId } = t.s
  const operationId = t.d.doc.parts[partId]!.operations[how === 'deleted' ? 1 : 0]!.id
  if (how === 'deleted')
    expectOk(await t.run('design.operation.remove', { partId, operationId }, ui))
  else
    expectOk(
      await t.run(
        'design.facing.update',
        {
          partId,
          operationId,
          region: { band: { edge: how === 'narrowed' ? 'front' : 'left', width: '12' } },
        },
        ui,
      ),
    )
  expectOk(await t.run('project.apply', {}, ui))
  const { planId } = expectOk(await t.run('plan.duplicate', { planId: t.planId }, ui)) as {
    planId: string
  }
  expectOk(await t.run('plan.rebuild', { planId }, ui))
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId, status }, ui))
  return { planId, setupId: t.d.doc.plans[planId]!.setups.at(-1)!.id }
}

async function stop(t: T, r: Run) {
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  await r.result
  await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')
}
/** What each wait of the start says of the place, to its end. */
async function places(t: T, args: object): Promise<ToolChangeInfo[]> {
  const out: ToolChangeInfo[] = []
  const r = await begin(t, args)
  for (;;) {
    await waitFor(() => r.over() || waits(t))
    if (r.over()) break
    const { toolChange } = t.status().job!
    if (toolChange !== undefined) out.push(structuredClone(toolChange))
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    await waitFor(() => r.over() || !waits(t))
  }
  expectOk((await r.result) as never)
  await waitFor(() => t.status().job === undefined)
  return out
}
const noSpot = (tc: ToolChangeInfo) => {
  expect(tc.at).toBeUndefined()
  expect(tc.spot).toBeUndefined()
  if (tc.surface !== undefined) return
  expect(tc.place?.at).toBeUndefined()
  expect(tc.place?.uncut).toBeUndefined()
  expect(tc.place?.faced?.label).toBeTruthy()
}
async function asks(t: T, args: object, rule: string) {
  const checked = expectErrOrWarning(await check(t, args), rule)
  expect(checked).toBe(true)
  const r = await begin(t, args)
  await waitFor(() => r.over() || waits(t))
  const over = r.over()
  if (!over) await stop(t, r)
  expect(over).toBe(true)
  const e = expectErrCode((await r.result) as never, 'run.state')
  expect(e.issues[0]).toMatchObject({ path: ['piece'], rule })
}
/** `run.job.check` says it as a refusal or as a warning. */
const expectErrOrWarning = (r: Awaited<ReturnType<typeof check>>, rule: string): boolean =>
  r.isErr()
    ? r.unwrapErr().issues.some((i) => i.rule === rule)
    : ((r.unwrap() as { warnings?: { rule?: string }[] }).warnings ?? []).some(
        (w) => w.rule === rule,
      )

describe('the last plan run stays known (DF1692)', () => {
  it.each<Between>(['practice', 'file', 'restart'])(
    '%s between: the record of the real plan run is the same, and says what cut since',
    async (how) => {
      const { t, k } = await made()
      expectOk((await run(t)) as never)
      const was = t.status().operationRecord!
      await between(t, k, how)
      const { planRecord, operationRecord } = t.status()
      const now = planRecord ?? operationRecord!
      expect(now.operations).toEqual(was.operations)
      expect(now.since).toEqual(how === 'practice' ? undefined : ['clean-up.nc'])
    },
    120_000,
  )

  it.each<Between>(['nothing', 'practice', 'file', 'restart'])(
    '%s between, the facing narrowed: a start past it asks, and names no uncut stock top',
    async (how) => {
      const { t, k } = await made()
      expectOk((await run(t)) as never)
      await between(t, k, how)
      const at = await changed(t, 'narrowed')
      const [, pocket] = ops(t, at.planId)
      await asks(t, { ...at, from: pocket }, 'cutEdited')
      const said = await places(t, { ...at, from: pocket, piece: 'cut' })
      expect(said.length).toBeGreaterThan(0)
      said.forEach(noSpot)
    },
    120_000,
  )

  it.each<Change>(['narrowed', 'moved', 'deleted'])(
    'an operation %s: a run from the beginning asks for the piece first',
    async (how) => {
      const { t } = await made()
      expectOk((await run(t)) as never)
      const at = await changed(t, how)
      await asks(t, at, 'pieceUnknown')
      for (const tc of await places(t, { ...at, piece: 'same' })) noSpot(tc)
      // it is known after that run too, though its own list has the new facing
      await asks(t, at, 'pieceUnknown')
      const fresh = await places(t, { ...at, piece: 'new' })
      expect(fresh.some((tc) => tc.place?.uncut === true && tc.spot !== undefined)).toBe(true)
    },
    120_000,
  )

  it('a repeat of a finished run on the same piece names no faced spot as uncut', async () => {
    const { t } = await made()
    const first = await places(t, {})
    expect(first[0]?.place?.uncut).toBe(true)
    await asks(t, {}, 'pieceUnknown')
    for (const tc of await places(t, { piece: 'same' })) expect(tc.place?.uncut).toBeUndefined()
    expect(await places(t, { piece: 'new' })).toEqual(first)
  }, 120_000)

  it('setup 2 after a practice run asks for the piece', async () => {
    const { t, k } = await made(true)
    const setups = t.s.plan(t.planId).setups
    expectOk((await run(t, { setupId: setups[0]!.id })) as never)
    const next = { setupId: setups[1]!.id }
    await asks(t, next, 'pieceUnknown')
    await between(t, k, 'practice')
    await asks(t, next, 'pieceUnknown')
  }, 120_000)

  it('a start at a line and a resume with the facing narrowed', async () => {
    const { t, k } = await made()
    await stopInPocket(t)
    // the same plan: the stop line still counts after a practice run
    await between(t, k, 'practice')
    const entry = t.status().planRecord?.operations.find((e) => e.stopLine !== undefined)
    const { stopLine } = entry ?? t.status().operationRecord!.operations.find((e) => e.stopLine)!
    const at = await changed(t, 'narrowed')
    const v = expectOk(await check(t, { ...at, program: true, piece: 'cut' })) as {
      program: { points: { kind: string; line: number }[] }
    }
    const lines = v.program.points.filter((p) => p.kind === 'operation').map((p) => p.line)
    const line = { ...at, fromLine: lines[1]! }
    await asks(t, line, 'cutEdited')
    for (const tc of await places(t, { ...line, piece: 'cut' })) noSpot(tc)
    // the plan that ran resumes at its line
    expect(stopLine).toBeGreaterThan(0)
  }, 120_000)

  it('Resume at the stop line after a practice run goes on with the piece', async () => {
    const { t, k } = await made()
    await stopInPocket(t)
    const line = t.status().operationRecord!.operations.find((e) => e.stopLine)!.stopLine!
    await between(t, k, 'practice')
    const setupId = t.s.plan(t.planId).setups.at(-1)!.id
    await asks(t, { setupId, fromLine: line }, 'pieceUnknown')
    const said = await places(t, { setupId, fromLine: line, piece: 'same' })
    for (const tc of said) expect(tc.place?.uncut).toBeUndefined()
  }, 120_000)

  it('a crash in the pocket, then the facing narrowed', async () => {
    const { t, k } = await made()
    await stopInPocket(t)
    const disk = k.journal.findLast((j) => j.state === 'running')!
    restart(t, { ...disk, state: 'interrupted', reason: 'appCrashed' })
    const at = await changed(t, 'narrowed')
    await asks(t, at, 'pieceUnknown')
    for (const tc of await places(t, { ...at, piece: 'same' })) noSpot(tc)
  }, 120_000)

  it('a crash in a file run, before its first line cuts, keeps the plan run', async () => {
    const { t, k } = await made()
    expectOk((await run(t)) as never)
    const was = t.status().operationRecord!.operations
    expectOk((await run(t, { file: FILE })) as never)
    const disk = k.journal.find((j) => j.job.kind === 'file')!
    restart(t, { ...disk, state: 'interrupted', reason: 'appCrashed' })
    expect(t.status().planRecord?.operations).toEqual(was)
  }, 120_000)

  it('a journal of before loads, its record without the new fields', async () => {
    const { t, k } = await made()
    expectOk((await run(t)) as never)
    const { planRecord: _p, ...old } = k.journal.at(-1)!
    expect(old).toMatchObject({ format: JOURNAL_FORMAT, state: 'done' })
    expect(old.operations?.since).toBeUndefined()
    restart(t, old)
    const at = await changed(t, 'narrowed')
    await asks(t, at, 'pieceUnknown')
  }, 120_000)
})

it('a tilted setup: windows say no height below cuts the plan has changed since', async () => {
  const t = await setup({
    region2d: true,
    client: kept().client,
    serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
    part: async (s) => {
      const { partId } = s
      await s.run('design.facing.add', { partId, on: 'stock.top', depth: '1' })
      await s.run('design.plane.set', { partId, angle: '10°' })
      await s.run('design.pocket.add', {
        partId,
        on: 'plane1',
        shape: { kind: 'rectangle', center: ['70', '30'], length: '16', width: '16' },
        depth: '2',
      })
    },
  })
  await connect(t, 'serial')
  const setups = t.s.plan(t.planId).setups
  const top = setups.find((x) => x.plane === undefined)!
  const tilted = setups.find((x) => x.plane !== undefined)!
  const below = async (planId: string) =>
    (
      expectOk(await t.d.queryAsync('plan.warning.list', { planId }, ui)).value as {
        zRefs: { setupId: string; onPlane?: { below?: number } }[]
      }
    ).zRefs.find((r) => r.setupId === tilted.id)?.onPlane
  expect((await below(t.planId))?.below).toBeGreaterThan(0)
  expectOk((await run(t, { setupId: top.id })) as never)
  expect((await below(t.planId))?.below).toBeGreaterThan(0)
  const { planId } = await changed(t, 'narrowed')
  expect(await below(planId)).toEqual({})
}, 120_000)

// @module-tag heavy
// What the last run cut in the clamped piece, whatever ran or changed since (hardening DF1692): a
// practice run, a file or a restart does not lose it, and a wait names a place on the stock top
// only where the record says it is uncut, or on a new piece. Loopback serial connection.
// Doc: docs/modes/run-operations.md#what-else-ran-df1692
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { deg, len, libraryInput, machineValues, num } from '../library/library.fixture'
import { closeClients, setup, ui, waitFor } from './commands.fixture'
import {
  begin,
  check,
  connect,
  connectAgain,
  finish,
  home,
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
import { CutLedgerSchema, NO_CUTS, type CutLedger } from './cut-ledger'
import { launchRecord } from './launch'

afterEach(closeClients)

const FILE = '/jobs/clean-up.nc'
const files = new Map([
  [FILE, 'G21 G90 G94 G17\nG54\nM3 S3000\nG0 Z5\nG0 X10 Y10\nG1 Z1 F300\nG0 Z5\nM5\nM30\n'],
])

const LINE = {
  kind: 'line',
  from: [2, 2],
  to: [42, 2],
  depth: 0.1,
  stepdown: 0.1,
  tool: { diameter: 6 },
  spindleSpeed: 3000,
  feedRate: 300,
  plungeRate: 200,
  safeZ: 5,
}

type Between = 'nothing' | 'practice' | 'file' | 'restart'

const made = async (bottom = false) => {
  const k = kept()
  const t = await part(k, true, bottom, false, files)
  await connect(t, 'serial')
  return { t, k }
}
/** A drilling beside a faced band: it counts on nothing before it. */
async function beside() {
  const t = await setup({
    region2d: true,
    client: kept().client,
    serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
    part: async ({ partId, run: add }) => {
      const region = { band: { edge: 'front', width: '20' } }
      await add('design.facing.add', { partId, on: 'stock.top', depth: '1', region })
      const hole = { center: ['85', '45'], diameter: '10', bottom: 'flat', depth: '4' }
      await add('design.drilling.add', { partId, ...hole })
    },
  })
  await connect(t, 'serial')
  return t
}
const ops = (t: T, planId = t.planId) =>
  t.d.doc.plans[planId]!.setups.at(-1)!.operations.map((o) => o.id)

/**
 * The app closed and opened again: only what is on disk is left, the ledger and the run journal
 * (none: dismissed). `ledger` undefined: an older version ran.
 */
function restart(t: T, journal: RunJournal | undefined, ledger: CutLedger | undefined = disk(t)) {
  Object.assign(t.client, {
    lastRun: undefined,
    record: undefined,
    opRecord: undefined,
    ledgers: {
      serial:
        ledger === undefined ? NO_CUTS : CutLedgerSchema.parse(JSON.parse(JSON.stringify(ledger))),
      virtual: NO_CUTS,
    },
    onDisk: undefined,
    lastAbout: undefined,
    lastProgram: undefined,
  })
  if (journal === undefined) return
  const read = RunJournalSchema.parse(JSON.parse(JSON.stringify(journal)))
  const found = launchRecord({ journal: read })
  if (found !== undefined) t.client.restoreLaunch(found)
}
const disk = (t: T): CutLedger => t.client.cutLedger()
const recordOf = (t: T, planId = t.planId) =>
  t.client.cutLedger().records.find((x) => x.plan?.planId === planId)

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

type Change = 'narrowed' | 'moved' | 'deleted' | 'kept' | 'unfaced' | 'retooled'
/** The facing changed, or the pocket in its floor deleted, in a copy of the plan, as an in-use plan is edited. */
async function changed(t: T, how: Change, marked = false) {
  const { partId } = t.s
  const operationId = t.d.doc.parts[partId]!.operations[how === 'deleted' ? 1 : 0]!.id
  if (how === 'deleted' || how === 'unfaced')
    expectOk(await t.run('design.operation.remove', { partId, operationId }, ui))
  else if (how === 'retooled')
    expectOk(
      await t.run(
        'design.operation.tool.set',
        { partId, operationId, tool: { kind: 'specific', toolLibraryItemId: t.s.tools.flat4 } },
        ui,
      ),
    )
  else if (how !== 'kept')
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
  if (marked) expectOk(await t.run('design.part.update', { partId, alreadyCut: [operationId] }, ui))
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
  expect(tc.place?.cutSince).toBeDefined()
}
/** A spot with no word that it is uncut: the operator looks. */
const looks = (tc: ToolChangeInfo) => {
  expect(tc.place?.uncut).toBeUndefined()
  expect(tc.place?.ifUncut).toBe(true)
}
/** Another plan of the same part, run once on the same machine. */
async function runsB(t: T): Promise<string> {
  const { machineId: machineLibraryItemId, partId } = t.s
  const { planId } = expectOk(await t.run('plan.create', { partId, machineLibraryItemId }, ui)) as {
    planId: string
  }
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId, status }, ui))
  expectOk((await run(t, { planId })) as never)
  return planId
}

/** `checked` false: with arguments the check does not take. */
async function asks(t: T, args: object, rule: string, checked = true) {
  if (checked) expect(expectErrOrWarning(await check(t, args), rule)).toBe(true)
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
      const now = recordOf(t)!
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
      // after that run the plan is as it ran, so the next is likely a new blank: nothing is asked
      for (const tc of await places(t, at)) expect(tc.place?.uncut).toBeUndefined()
      // but a start past the beginning goes on with a piece, and what cut it is still known
      const last = ops(t, at.planId).at(-1)
      await home(t)
      for (const tc of await places(t, { ...at, from: last, piece: 'cut' })) noSpot(tc)
      const fresh = await places(t, { ...at, piece: 'new' })
      expect(fresh.some((tc) => tc.place?.uncut === true && tc.spot !== undefined)).toBe(true)
    },
    120_000,
  )

  it('the same part again: nothing is asked, and the wait says to look', async () => {
    const { t } = await made()
    expectOk((await run(t, { piece: 'new' })) as never)
    const first = await places(t, {})
    const top = first.filter((tc) => tc.place?.at !== undefined)
    expect(top.length).toBeGreaterThan(0)
    top.forEach(looks)
    expectOk(await check(t))
    expect(await places(t, {})).toEqual(first)
    for (const tc of await places(t, { piece: 'same' })) expect(tc.place?.uncut).toBeUndefined()
    const fresh = await places(t, { piece: 'new' })
    expect(fresh.some((tc) => tc.place?.uncut === true)).toBe(true)
    expect(fresh.map((tc) => tc.place?.at)).toEqual(first.map((tc) => tc.place?.at))
  }, 120_000)

  it('stopped, then from the beginning: asks', async () => {
    const { t } = await made()
    await stopInPocket(t)
    await asks(t, { toolChangeFirst: true }, 'pieceUnknown', false)
  }, 120_000)

  it.each<Change>(['narrowed', 'moved'])(
    'another plan ran between, the facing %s: asks at the drilling and from the beginning',
    async (how) => {
      const { t } = await made()
      expectOk((await run(t, { piece: 'new' })) as never)
      const b = await runsB(t)
      expect(recordOf(t)?.since).toHaveLength(1)
      expect(recordOf(t, b)?.since).toBeUndefined()
      const at = await changed(t, how)
      const drilling = ops(t, at.planId).at(-1)
      await asks(t, at, 'pieceUnknown')
      const past = { ...at, from: drilling }
      expect(expectErrOrWarning(await check(t, past), 'cutEdited')).toBe(true)
      expect((await (await begin(t, past)).result).isErr()).toBe(true)
      await home(t)
      for (const tc of await places(t, { ...past, piece: 'cut' })) noSpot(tc)
    },
    120_000,
  )

  it('another project ran between: the plan’s record is there still, and says so', async () => {
    const { t } = await made()
    expectOk((await run(t, { piece: 'new' })) as never)
    const was = recordOf(t)!.operations
    const next = await part(kept(), true, false, false, files, undefined, t.client)
    const b = await runsB(next)
    expect(b).not.toBe(t.planId)
    expect(recordOf(t)?.operations).toEqual(was)
    const at = await changed(t, 'narrowed')
    await asks(t, at, 'pieceUnknown')
    // a plan that never ran here, past its beginning
    const c = expectOk(
      await next.run(
        'plan.create',
        { partId: next.s.partId, machineLibraryItemId: next.s.machineId },
        ui,
      ),
    ) as { planId: string }
    for (const status of ['settledDesign', 'finalized'])
      expectOk(await next.run('plan.status.set', { planId: c.planId, status }, ui))
    await home(next)
    const past = { planId: c.planId, from: ops(next, c.planId).at(-1) }
    expect((await check(next, past)).isErr()).toBe(true)
    for (const tc of await places(next, { ...past, piece: 'cut' })) noSpot(tc)
  }, 120_000)

  it('new piece: spots are uncut in that run, and in no later one', async () => {
    const t = await part(kept(), 'band', false, false, files)
    await connect(t, 'serial')
    const known = await places(t, { piece: 'new' })
    expect(known.some((tc) => tc.place?.uncut === true)).toBe(true)
    // the zero is where it was, so the plan's spots are named still
    for (const args of [{}, { piece: 'same' }]) {
      const after = await places(t, args)
      after.filter((tc) => tc.place?.at !== undefined).forEach(looks)
      expect(after.map((tc) => tc.place?.at)).toEqual(known.map((tc) => tc.place?.at))
    }
  }, 120_000)

  it.each([{ piece: 'same' }, {}])(
    'the X/Y zero moved after the run (%o): no spot, and "same" says that it moved',
    async (args) => {
      const { t } = await made()
      expectOk((await run(t, { piece: 'new' })) as never)
      const x = t.status().mpos[0] - t.status().workZero[0]
      expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [x - 2, 0, 0] }, ui))
      const v = expectOk(await check(t, args)) as { zeroMoved?: { x?: number } }
      if ('piece' in args) expect(v.zeroMoved?.x).toBeCloseTo(2)
      else expect(v.zeroMoved).toBeUndefined()
      const said = await places(t, { ...args, toolChangeFirst: true })
      expect(said.length).toBeGreaterThan(0)
      said.filter((tc) => tc.surface === undefined).forEach(noSpot)
    },
    120_000,
  )

  it('the X/Y zero moved at a wait of a new piece’s run: that wait names no spot', async () => {
    const { t } = await made()
    const r = await begin(t, { piece: 'new', toolChangeFirst: true })
    expect(await waitFor(() => waits(t))).toBe(true)
    const place = () => t.status().job?.toolChange?.place
    expect(place()?.uncut).toBe(true)
    const x = t.status().mpos[0] - t.status().workZero[0]
    expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [x - 2, 0, 0] }, ui))
    expect(await waitFor(() => place()?.cutSince !== undefined)).toBe(true)
    expect(place()?.at).toBeUndefined()
    expect(place()?.uncut).toBeUndefined()
    await stop(t, r)
  }, 120_000)

  it('past the beginning after a finished run: asks, and calls nothing uncut', async () => {
    const t = await beside()
    expectOk((await run(t, { piece: 'new' })) as never)
    await asks(t, { from: ops(t).at(-1) }, 'pieceUnknown')
    const e = expectErrCode(await check(t, { from: ops(t).at(-1) }), 'run.state')
    expect(e.issues[0]?.params).toMatchObject({ ended: true })
    for (const tc of await places(t, { from: ops(t).at(-1), piece: 'same' }))
      expect(tc.place?.uncut).toBeUndefined()
  }, 120_000)

  it('a hard limit, reset and homed again: nothing is called uncut', async () => {
    const t = await beside()
    const r = await begin(t, { piece: 'new', toolChangeFirst: true })
    expect(await waitFor(() => waits(t))).toBe(true)
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    expect(await waitFor(() => (t.status().job?.line ?? 0) > 10)).toBe(true)
    t.serial!.opened.at(-1)!.emulator.triggerHardLimit()
    expect((await r.result).isErr()).toBe(true)
    expectOk(await t.run('run.machine.reset', {}, ui))
    await home(t)
    await asks(t, { from: ops(t).at(-1) }, 'pieceUnknown')
    const e = expectErrCode(await check(t, { from: ops(t).at(-1) }), 'run.state')
    expect(e.issues[0]?.params).toMatchObject({ ended: true })
    for (const tc of await places(t, { piece: 'same', toolChangeFirst: true }))
      expect(tc.place?.uncut).toBeUndefined()
  }, 120_000)

  it('a setup change: the same piece is chosen at first, only right after the setup before', async () => {
    const { t, k } = await made(true)
    const [first, second] = t.s.plan(t.planId).setups.map((x) => ({ setupId: x.id }))
    /** Whether the question comes with neither piece chosen. */
    const neither = async (args: object) => {
      const [issue] = expectErrCode(await check(t, args), 'run.state').issues
      expect(issue).toMatchObject({ rule: 'pieceUnknown' })
      return issue!.params?.['ended'] === true
    }
    expectOk((await run(t, { ...first, piece: 'new' })) as never)
    expect(await neither(second!)).toBe(false)
    // the machine connected again, a file since, and the app started again
    expectOk(await t.run('run.connection.close', {}, ui))
    await waitFor(() => t.status().connection.state !== 'open')
    await connectAgain(t)
    expect(await neither(second!)).toBe(true)
    expectOk((await run(t, { ...first, piece: 'new' })) as never)
    expect(await neither(second!)).toBe(false)
    await between(t, k, 'file')
    expect(await neither(second!)).toBe(true)
  }, 120_000)

  it('nothing known of the plan: no spot from the beginning, but on a new piece', async () => {
    const { t } = await made()
    expectOk((await run(t, { piece: 'new' })) as never)
    restart(t, undefined, NO_CUTS)
    const first = { toolChangeFirst: true }
    const [wait] = await places(t, first)
    noSpot(wait!)
    expect(wait!.place?.cutSince).toEqual([])
    const [fresh] = await places(t, { ...first, piece: 'new' })
    expect(fresh!.place).toMatchObject({ uncut: true })
  }, 120_000)

  it('the facing deleted: asks, and names no spot', async () => {
    const t = await setup({
      region2d: true,
      client: kept().client,
      serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
      part: async ({ partId, run: add }) => {
        await add('design.facing.add', { partId, on: 'stock.top', depth: '1' })
        await add('design.pocket.add', {
          partId,
          on: 'stock.top',
          shape: { kind: 'rectangle', center: ['50', '30'], length: '30', width: '24' },
          depth: '3',
        })
      },
    })
    await connect(t, 'serial')
    expectOk((await run(t)) as never)
    const at = await changed(t, 'unfaced')
    expectOk(await check(t, { ...at, piece: 'new' }))
    await asks(t, { ...at, toolChangeFirst: true }, 'pieceUnknown', false)
    const said = await places(t, { ...at, piece: 'same', toolChangeFirst: true })
    expect(said.length).toBeGreaterThan(0)
    said.forEach(noSpot)
  }, 120_000)

  it('a file run crashes, Dismiss, the app again: the plan run is known', async () => {
    const { t, k } = await made()
    expectOk((await run(t)) as never)
    const was = recordOf(t)!.operations
    expectOk((await run(t, { file: FILE })) as never)
    const file = k.journal.findLast((j) => j.job.kind === 'file')!
    restart(t, { ...file, state: 'interrupted', reason: 'appCrashed' })
    t.client.dismissInterruption()
    restart(t, undefined)
    expect(recordOf(t)?.operations).toEqual(was)
    const at = await changed(t, 'narrowed')
    await asks(t, at, 'pieceUnknown')
    for (const tc of await places(t, { ...at, piece: 'same' })) noSpot(tc)
  }, 120_000)

  it.each(['stopped at its first wait', 'refused'])(
    'a new piece, %s: the old one is over, and "same" is the new one',
    async (how) => {
      const { t, k } = await made()
      expectOk((await run(t)) as never)
      const old = k.journal.at(-1)!
      if (how === 'refused') {
        // the zero far out of the travel
        expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [500, 0, 0] }, ui))
        expect((await run(t, { piece: 'new' })).isErr()).toBe(true)
      } else {
        const r = await begin(t, { piece: 'new', toolChangeFirst: true })
        expect(await waitFor(() => waits(t))).toBe(true)
        await stop(t, r)
      }
      expect(recordOf(t)).toBeUndefined()
      await home(t)
      // nothing is known to be cut: not past the facing
      const drilling = { from: ops(t).at(-1), piece: 'same' }
      expect((await run(t, drilling)).isErr()).toBe(true)
      // the old run's journal, still there after a refused start, brings it back in no way
      if (how === 'refused') restart(t, old)
      expect(recordOf(t)).toBeUndefined()
      expect((await run(t, drilling)).isErr()).toBe(true)
    },
    120_000,
  )

  it('power lost in the pocket: the plan’s next start asks, and nothing is called uncut', async () => {
    const { t } = await made()
    await stopInPocket(t)
    expectOk(await t.client.markMachinePowerLost())
    await home(t)
    await asks(t, { toolChangeFirst: true }, 'pieceUnknown', false)
    const at = { ...(await changed(t, 'narrowed')), toolChangeFirst: true }
    await asks(t, at, 'pieceUnknown', false)
    for (const tc of await places(t, { ...at, piece: 'same' })) noSpot(tc)
  }, 120_000)

  it('a quick cut between says so in the record', async () => {
    const { t } = await made()
    expectOk((await run(t, { piece: 'new' })) as never)
    await home(t)
    const { jobId } = expectOk(await t.run('run.quickCut.start', { cut: LINE }, ui)) as {
      jobId: string
    }
    const { result } = t.d.job(jobId).unwrap()
    let over = false
    void result.then(() => (over = true))
    expectOk((await finish(t, { jobId, result, over: () => over })) as never)
    expect(recordOf(t)?.since).toEqual(['a quick or calibration cut'])
    for (const tc of await places(t, { piece: 'same' })) noSpot(tc)
  }, 120_000)

  it('the facing cut with another tool now: asks, and names no spot', async () => {
    const { t } = await made()
    expectOk((await run(t)) as never)
    const at = await changed(t, 'retooled')
    const toolOf = (planId: string) => t.d.doc.plans[planId]!.setups.at(-1)!.operations[0]!.tool
    expect(toolOf(at.planId)).not.toBe(toolOf(t.planId))
    await asks(t, at, 'pieceUnknown')
    await home(t)
    for (const tc of await places(t, { ...at, piece: 'same' })) noSpot(tc)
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

  it.each(['other', 'same'] as const)(
    'both sides cut, the facing of one narrowed before the %s one ran: that side again names no spot',
    async (which) => {
      const { t } = await made(true)
      const side = (planId: string, facing: 0 | 1) => {
        const setups = t.d.doc.plans[planId]!.setups
        const i = setups.findIndex((s) => s.operations.length === (facing === 0 ? 3 : 1))
        return { planId, setupId: setups[i]!.id }
      }
      expect(
        t.s
          .plan(t.planId)
          .setups.map((s) => s.operations.length)
          .toSorted(),
      ).toEqual([1, 3])
      expectOk((await run(t, { ...side(t.planId, 0), piece: 'new' })) as never)
      if (which === 'same')
        expectOk((await run(t, { ...side(t.planId, 1), piece: 'cut' })) as never)
      const { planId } = await changed(t, 'narrowed')
      if (which === 'other') expectOk((await run(t, { ...side(planId, 1), piece: 'cut' })) as never)
      await asks(t, side(planId, 0), 'pieceUnknown')
      for (const tc of await places(t, { ...side(planId, 0), piece: 'same' })) noSpot(tc)
    },
    120_000,
  )

  it('marked as cut by hand and changed since: asks, and names no spot', async () => {
    const { t } = await made()
    expectOk((await run(t)) as never)
    const at = { ...(await changed(t, 'narrowed', true)), markedCut: true }
    await asks(t, at, 'pieceUnknown', false)
    for (const tc of await places(t, { ...at, piece: 'same' })) noSpot(tc)
  }, 120_000)

  it('a start at a line and a resume with the facing narrowed', async () => {
    const { t, k } = await made()
    await stopInPocket(t)
    // the same plan: the stop line still counts after a practice run
    await between(t, k, 'practice')
    const { stopLine } = recordOf(t)!.operations.find((e) => e.stopLine !== undefined)!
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
    expect(recordOf(t)?.operations).toEqual(was)
  }, 120_000)

  it('a journal of an older version loads without a ledger, and has nothing an older one refuses', async () => {
    const { t, k } = await made()
    expectOk((await run(t)) as never)
    expectOk((await run(t, { file: FILE })) as never)
    expectOk((await run(t, { piece: 'same' })) as never)
    expect(recordOf(t)?.since).toContain('clean-up.nc')
    const old = k.journal.at(-1)!
    expect(old).toMatchObject({ format: JOURNAL_FORMAT, state: 'done' })
    expect(old).not.toHaveProperty('planRecord')
    expect(old.operations).toBeDefined()
    expect(old.operations).not.toHaveProperty('since')
    restart(t, old, undefined)
    expect(recordOf(t)?.operations).toEqual(old.operations!.operations)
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

/** For the tiles' marks. */
const vbit = (angle = '90') => ({
  name: `V-bit ${angle}`,
  type: 'chamferMill' as const,
  diameter: len('6'),
  angle: deg(angle),
  fluteLength: len('8'),
  overallLength: len('50'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
})

it('a tiled setup: the second tile claims nothing, and a changed facing leaves no spot', async () => {
  const t = await setup({
    region2d: true,
    client: kept().client,
    serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
    part: async (s) => {
      const { partId } = s
      const travel = { x: '90', y: '800', z: '100' }
      const values = { ...libraryInput(machineValues()), travel }
      await s.run('library.machine.update', { id: s.machineId, revision: 1, values })
      await s.run('library.tool.add', { values: libraryInput(vbit()) })
      const band = { edge: 'front', width: '30' }
      await s.run('design.facing.add', { partId, on: 'stock.top', depth: '1', region: { band } })
      await s.run('design.drilling.add', {
        partId,
        center: ['15', '45'],
        diameter: '6',
        bottom: 'flat',
        depth: '4',
      })
    },
  })
  const args = { planId: t.planId, setupId: t.s.plan(t.planId).setups[0]!.id }
  expectOk(await t.run('plan.setup.update', { ...args, tiling: { axis: 'x', overlap: '30' } }, ui))
  const tiles = t.d.doc.plans[t.planId]!.setups
  expect(tiles.length).toBeGreaterThan(1)
  /** The zero further right: the first tile's marks lie left of the stock's corner. */
  const zeroed = async (by = 12) => {
    await home(t)
    const { mpos, workZero } = t.status()
    const values = [mpos[0] - workZero[0] - by, 0, 0]
    expectOk(await t.run('run.workZero.set', { axes: ['x'], values }, ui))
  }
  await connect(t, 'serial')
  await zeroed()
  expectOk((await run(t, { setupId: tiles[0]!.id })) as never)
  await zeroed(20)
  const second = { planId: t.planId, setupId: tiles[1]!.id }
  expectOk(await t.run('run.align.skip', second, ui))
  for (const tc of await places(t, { ...second, piece: 'same' }))
    expect(tc.place?.uncut).toBeUndefined()
  const { planId } = await changed(t, 'narrowed')
  const again = { planId, setupId: t.d.doc.plans[planId]!.setups[0]!.id, toolChangeFirst: true }
  await zeroed()
  await asks(t, again, 'pieceUnknown', false)
  for (const tc of await places(t, { ...again, piece: 'same' })) noSpot(tc)
}, 120_000)

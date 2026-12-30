// @module-tag heavy
// The X/Y zero moved once a run has cut (hardening DF1692), also when it was moved back: from then on
// neither that run nor a later one on the same piece names coordinates or calls a spot uncut, in
// any field. Loopback serial connection.
// Doc: docs/modes/run-operations.md#what-else-ran-df1692
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import {
  begin,
  check,
  connect,
  finish,
  home,
  kept,
  part,
  waits,
  zRight,
  type Run,
  type T,
} from './commands.run.fixture'
import { CutLedgerSchema, NO_CUTS } from './cut-ledger'
import { RunJournalSchema, type RunJournal } from './journal'
import { launchRecord } from './launch'

afterEach(closeClients)

const wait = (t: T) => t.status().job!.toolChange!
/** The next wait for a tool of the run; false: it is over. */
async function next(t: T, r: Run): Promise<boolean> {
  for (;;) {
    expect(await waitFor(() => r.over() || waits(t))).toBe(true)
    if (r.over()) return false
    if (t.status().job?.phase === 'toolChange') return true
    await goOn(t, r)
  }
}
async function goOn(t: T, r: Run) {
  expectOk(await t.run('run.job.continue', zRight(t), ui))
  await waitFor(() => r.over() || !waits(t))
}
/** The zero `by` mm further along Y, as the operator sets it at a wait. */
async function shift(t: T, by: number) {
  const { mpos, workZero } = t.status()
  const values = [0, mpos[1] - workZero[1] - by, 0]
  expectOk(await t.run('run.workZero.set', { axes: ['y'], values }, ui))
  expect(await waitFor(() => Math.abs(t.status().workZero[1] - workZero[1] - by) < 0.01)).toBe(true)
}
/** No coordinates and no "uncut", in any field of the wait and in no text made of it. */
const silent = (t: T) => {
  const tc = wait(t)
  expect(tc.at).toBeUndefined()
  expect(tc.spot).toBeUndefined()
  expect(tc.place?.at).toBeUndefined()
  expect(tc.place?.uncut).toBeUndefined()
  expect(tc.place?.ifUncut).toBeUndefined()
  expect(JSON.stringify(tc)).not.toMatch(/X-?\d|Y-?\d/)
}

/** Says to find a spot when it is on the stock top. */
const toFind = (t: T) => {
  silent(t)
  if (wait(t).surface === undefined) expect(wait(t).place?.cutSince).toBeDefined()
}
const ran = async (r: Run) => expectOk((await r.result) as never)
const recordOf = (t: T) => t.client.cutLedger().records.find((x) => x.plan?.planId === t.planId)

/** A faced band at the front, and drillings behind it and in it; at its first wait. */
async function banded() {
  const k = kept()
  const t = await part(k, 'band')
  await connect(t, 'serial')
  const r = await begin(t, { piece: 'new', toolChangeFirst: true })
  expect(await next(t, r)).toBe(true)
  expect(wait(t).place?.uncut).toBe(true)
  return { t, k, r }
}
/** Cut with the zero moved at the first wait and back at the second. */
async function movedAndBack() {
  const { t, k, r } = await banded()
  await shift(t, 25)
  await goOn(t, r)
  expect(await next(t, r)).toBe(true)
  await shift(t, -25)
  return { t, k, r }
}

/** The run to its end; the coordinates each of its waits has. */
async function spots(t: T, r: Run) {
  const out: (readonly number[] | undefined)[] = []
  while (await next(t, r)) {
    out.push(wait(t).at)
    await goOn(t, r)
  }
  await ran(r)
  return out
}
const same = { piece: 'same', toolChangeFirst: true }
const movedBefore = async (t: T) =>
  (expectOk(await check(t, { piece: 'same' })) as { zeroMoved?: { inRun?: true } }).zeroMoved

describe('the X/Y zero before the first cut of a run (DF1692)', () => {
  it('set at the first wait: it is the run’s zero, and nobody is warned later', async () => {
    const { t, r } = await banded()
    const { at } = wait(t)
    await shift(t, 5)
    expect(wait(t)).toMatchObject({ at, place: { uncut: true } })
    const said = await spots(t, r)
    expect(said.length).toBeGreaterThan(1)
    expect(said.every((x) => x !== undefined)).toBe(true)
    expect(recordOf(t)?.zeroMoved).toBeUndefined()
    expectOk(await check(t, {}))
    expect(await movedBefore(t)).toBeUndefined()
    expect(await spots(t, await begin(t, same))).toEqual(said)
  }, 120_000)

  it('the same piece, set at the first wait elsewhere than it was cut: moved', async () => {
    const { t, r } = await banded()
    await finish(t, r)
    await ran(r)
    const again = await begin(t, same)
    expect(await next(t, again)).toBe(true)
    expect(wait(t).at).toBeDefined()
    await shift(t, 5)
    toFind(t)
    expect((await spots(t, again)).every((x) => x === undefined)).toBe(true)
    expect(recordOf(t)?.zeroMoved).toBe(true)
    expect((await movedBefore(t))?.inRun).toBe(true)
  }, 120_000)

  it('the same piece, set back at the first wait before anything cuts: not moved', async () => {
    const { t, r } = await banded()
    await finish(t, r)
    await ran(r)
    const again = await begin(t, same)
    expect(await next(t, again)).toBe(true)
    await shift(t, 5)
    await shift(t, -5)
    expect((await spots(t, again)).every((x) => x !== undefined)).toBe(true)
    expect(recordOf(t)?.zeroMoved).toBeUndefined()
    expect(await movedBefore(t)).toBeUndefined()
  }, 120_000)
})

describe('the X/Y zero moved during a run (DF1692)', () => {
  it('moved at a wait and back at the next: the rest of the run names no spot', async () => {
    const { t, r } = await movedAndBack()
    do {
      toFind(t)
      await goOn(t, r)
    } while (await next(t, r))
    await ran(r)
  }, 120_000)

  it('moved at the second wait: every field goes, not only the place', async () => {
    const { t, r } = await banded()
    await goOn(t, r)
    expect(await next(t, r)).toBe(true)
    expect(wait(t).at).toBeDefined()
    await shift(t, -25)
    toFind(t)
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
  }, 120_000)

  it.each(['in this session', 'over a restart', 'over a crash'])(
    'the next runs on the piece, %s: the piece is asked, a warning, and no spot',
    async (how) => {
      const { t, k, r } = await movedAndBack()
      const crashed = structuredClone(k.journal.at(-1)!)
      const ledger = structuredClone(t.client.cutLedger())
      await finish(t, r)
      await ran(r)
      expect(k.journal.at(-1)!.operations).not.toHaveProperty('zeroMoved')
      if (how !== 'in this session') {
        const crash = how === 'over a crash'
        relaunch(t, crash ? ledger : t.client.cutLedger(), crash ? crashed : k.journal.at(-1)!)
      }
      expect(recordOf(t)?.zeroMoved).toBe(true)
      const e = expectErrCode(await check(t, {}), 'run.state')
      expect(e.issues[0]?.rule).toBe('pieceUnknown')
      // twice: the run in between did not move it, but it went on with the same piece
      for (let i = 0; i < 2; i++) {
        const v = expectOk(await check(t, { piece: 'same' })) as { zeroMoved?: { inRun?: true } }
        expect(v.zeroMoved?.inRun).toBe(true)
        const again = await begin(t, { piece: 'same', toolChangeFirst: true })
        let n = 0
        for (; await next(t, again); n++) {
          toFind(t)
          await goOn(t, again)
        }
        await ran(again)
        expect(n).toBeGreaterThan(1)
        await home(t)
      }
      const v = expectOk(await check(t, { piece: 'new' })) as { zeroMoved?: unknown }
      expect(v.zeroMoved).toBeUndefined()
      const fresh = await begin(t, { piece: 'new', toolChangeFirst: true })
      expect(await next(t, fresh)).toBe(true)
      expect(wait(t).place?.uncut).toBe(true)
      expectOk(await t.run('job.abort', { jobId: fresh.jobId }, ui))
      await fresh.result
    },
    180_000,
  )

  it('a window before a start names no coordinates either', async () => {
    const { t, r } = await movedAndBack()
    await finish(t, r)
    await ran(r)
    const { zRefs } = expectOk(await t.d.queryAsync('plan.warning.list', { planId: t.planId }, ui))
      .value as { zRefs: { noSpot?: true; place?: { at?: unknown } }[] }
    expect(zRefs.length).toBeGreaterThan(0)
    for (const z of zRefs) {
      expect(z.noSpot).toBe(true)
      expect(z.place?.at).toBeUndefined()
    }
  }, 120_000)

  it('a file: its own comments are not read back, nor written in a resume', async () => {
    const path = '/files/part.nc'
    const tool = (n: number, at: string) => [
      `(Touch off Z here, ${at}: the stock top, if uncut)`,
      `(T${n} = Mill ${n})`,
      `T${n} M6`,
      'S12000 M3',
    ]
    const cut = ['G0 X10 Y10 Z5', 'G1 Z-1 F300', 'X40', 'Y30', 'X10', 'Y10', 'G0 Z5']
    const lines = [
      ...['G90 G94 G17 G21', ...tool(1, 'X50 Y40'), ...cut],
      ...[...tool(2, 'X60 Y45'), ...cut, 'M30'],
    ]
    const t = await part(kept(), false, false, true, new Map([[path, `${lines.join('\n')}\n`]]))
    await connect(t, 'serial')
    const r = await begin(t, { file: path })
    expect(await next(t, r)).toBe(true)
    expect(wait(t)).toMatchObject({ spot: 'X50 Y40', at: [50, 40] })
    await shift(t, 5)
    expect(wait(t).at).toEqual([50, 40])
    await goOn(t, r)
    expect(await next(t, r)).toBe(true)
    expect(wait(t).at).toEqual([60, 45])
    await shift(t, -5)
    toFind(t)
    await goOn(t, r)
    expect(await waitFor(() => (t.status().job?.line ?? 0) > lines.length - 6)).toBe(true)
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
    const idle = () => t.status().job === undefined && t.status().state === 'Idle'
    expect(await waitFor(idle)).toBe(true)
    const at = { file: path, fromLine: lines.length - 7 }
    const v = expectOk(await check(t, { ...at, piece: 'cut' })) as {
      zeroMoved?: { inRun?: true }
      resume: { leadIn: string[] }
    }
    expect(v.zeroMoved?.inRun).toBe(true)
    expect(v.resume.leadIn.join('\n')).not.toContain('Touch off Z here')
    const again = await begin(t, { ...at, piece: 'cut' })
    expect(await next(t, again)).toBe(true)
    silent(t)
    await finish(t, again)
    await ran(again)
  }, 120_000)
})

/** The app closed and opened with what is on disk; a running journal: it crashed. */
function relaunch(t: T, ledger: unknown, saved: RunJournal) {
  const read = <X>(x: X): unknown => JSON.parse(JSON.stringify(x))
  Object.assign(t.client, {
    ...{ lastRun: undefined, record: undefined, opRecord: undefined, onDisk: undefined },
    ...{ lastAbout: undefined, lastProgram: undefined },
    ledgers: { serial: CutLedgerSchema.parse(read(ledger)), virtual: NO_CUTS },
  })
  const crashed = { state: 'interrupted', reason: 'appCrashed' } as const
  const journal = saved.state === 'running' ? { ...saved, ...crashed } : saved
  const found = launchRecord({ journal: RunJournalSchema.parse(read(journal)) })
  if (found !== undefined) t.client.restoreLaunch(found)
}

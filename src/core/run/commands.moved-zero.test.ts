// @module-tag heavy
// The X/Y zero moved once a run has cut (hardening DF1692), also when it was moved back: from then on
// that run names no coordinates and calls no spot uncut, in any field, and a later start on the piece
// warns. Which waits name a spot at all: commands.spots.test.ts. Loopback serial connection.
// Doc: docs/modes/run-operations.md#what-else-ran-df1692
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import {
  begin,
  check,
  connect,
  finish,
  goOn,
  home,
  kept,
  next,
  noSpot,
  part,
  restart,
  shift,
  type Run,
  type T,
} from './commands.run.fixture'

afterEach(closeClients)

const wait = (t: T) => t.status().job!.toolChange!
/** No coordinates and no "uncut", in any field of the wait. */
const silent = (t: T) => noSpot(wait(t))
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
  }, 120_000)

  it('the same piece, set at the first wait elsewhere than it was cut: moved', async () => {
    const { t, r } = await banded()
    await finish(t, r)
    await ran(r)
    const again = await begin(t, same)
    expect(await next(t, again)).toBe(true)
    await shift(t, 5)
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
    await spots(t, again)
    expect(recordOf(t)?.zeroMoved).toBeUndefined()
    expect(await movedBefore(t)).toBeUndefined()
  }, 120_000)
})

describe('the X/Y zero moved during a run (DF1692)', () => {
  it('moved at a wait and back at the next: the rest of the run names no spot', async () => {
    const { t, r } = await movedAndBack()
    do {
      silent(t)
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
    silent(t)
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
        restart(t, crash ? crashed : k.journal.at(-1)!, crash ? ledger : undefined)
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
          silent(t)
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
      .value as { zRefs: { place?: { at?: unknown; uncut?: true } }[] }
    expect(zRefs.length).toBeGreaterThan(0)
    for (const z of zRefs) {
      expect(z.place?.at).toBeUndefined()
      expect(z.place?.uncut).toBeUndefined()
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
    silent(t)
    await shift(t, 5)
    silent(t)
    await goOn(t, r)
    expect(await next(t, r)).toBe(true)
    silent(t)
    await shift(t, -5)
    silent(t)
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

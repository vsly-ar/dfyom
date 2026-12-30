// @module-tag heavy
// Where a wait names a spot for touching off Z (hardening DF1692): only in a run whose own start said
// "New piece", from the beginning, while its X/Y zero is where its first cut had it. Every other
// start, whatever ran before, gives no coordinates in any field, or is refused. Loopback serial
// connection.
// Doc: docs/modes/run-operations.md#where-a-wait-names-a-spot
import { afterEach, describe, expect, it } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { agent, closeClients, ui, waitFor } from './commands.fixture'
import {
  AIR,
  begin,
  check,
  connect,
  connectAgain,
  goOn,
  home,
  kept,
  next,
  noSpot,
  part,
  restart,
  run,
  runsB,
  shift,
  stop,
  type Run,
  type T,
} from './commands.run.fixture'
import { NO_CUTS } from './cut-ledger'

afterEach(closeClients)

const FILE = '/files/part.nc'
const CUT = ['G0 X10 Y10 Z5', 'G1 Z-1 F300', 'X40', 'Y30', 'X10', 'Y10', 'G0 Z5']
const tool = (n: number, at: string) => [
  `(Touch off Z here, ${at}: the stock top, if uncut)`,
  `(T${n} = Mill ${n})`,
  `T${n} M6`,
  'S12000 M3',
]
const LINES = [
  ...['G90 G94 G17 G21', ...tool(1, 'X50 Y40'), ...CUT],
  ...[...tool(2, 'X60 Y45'), ...CUT, 'M30'],
]
const files = new Map([[FILE, `${LINES.join('\n')}\n`]])

const wait = (t: T) => t.status().job!.toolChange!
/** As the document has it now. */
const planOf = (t: T) => t.d.doc.plans[t.planId]!
const ops = (t: T) => planOf(t).setups[0]!.operations.map((o) => o.id)
/** A faced band at the front, a drilling in it and one behind it; `bottom`: a second setup. */
async function banded(bottom = false) {
  const k = kept()
  const t = await part(k, 'band', bottom, false, files)
  const { planId } = t
  const setupId = planOf(t).setups.find((s) => s.operations.length > 1)!.id
  // (the band's setup, with two tools, is the first)
  if (bottom) expectOk(await t.run('plan.setup.move', { planId, setupId, toIndex: 0 }, ui))
  await connect(t, 'serial')
  return { t, k }
}
type Start = Record<string, unknown>
const FIRST = { toolChangeFirst: true }

/** Every wait of the start, `at` each what `then` does, to its end: none names a spot. */
async function never(t: T, args: Start, then: (n: number) => Promise<void> = async () => {}) {
  const r = await begin(t, args)
  let n = 0
  while (await next(t, r)) {
    noSpot(wait(t))
    await then(++n)
    noSpot(wait(t))
    await goOn(t, r)
  }
  const done = await r.result
  await waitFor(() => t.status().job === undefined)
  return { n, done }
}
/** Such a start that runs to its end, with a wait at least. */
async function silent(t: T, args: Start, then?: (n: number) => Promise<void>) {
  const { n, done } = await never(t, args, then)
  expectOk(done as never)
  expect(n).toBeGreaterThan(0)
}
const refusal = (r: AppResult<unknown>): string => {
  expect(r.isErr()).toBe(true)
  return r.unwrapErr().message
}

describe('what earlier runs of the piece never give (DF1692)', () => {
  it.each(['moved', 'moved and back'])(
    '1: finished, zero %s: a drilling in the faced band is refused with "Same"',
    async (how) => {
      const { t } = await banded()
      expectOk((await run(t, { piece: 'new' })) as never)
      await shift(t, 25)
      if (how !== 'moved') await shift(t, -25)
      for (const from of ops(t).slice(1)) {
        const args = { planId: t.planId, from, piece: 'same' }
        const inBand = from === ops(t)[1]
        for (const source of [ui, agent]) {
          const said = await t.run('run.job.check', args, source)
          if (!inBand) continue
          expect(refusal(said)).toMatch(/not known to be cut on this piece, at this X\/Y zero/)
          expect(refusal(said)).toContain('tick “Everything before this start is cut”')
        }
        if (!inBand) continue
        // (an agent may only check: it starts nothing on a real machine)
        const started = await (await begin(t, { from, piece: 'same' })).result
        expect(refusal(started)).toMatch(/not known to be cut on this piece/)
        // ticked: the user's word, and still no spot
        expectOk(await check(t, { from, piece: 'cut' }))
        await silent(t, { from, piece: 'cut', ...FIRST })
      }
    },
    120_000,
  )

  it('2: an air pass, then "Same" with the zero moved at the first wait', async () => {
    const { t } = await banded()
    expectOk((await run(t, { piece: 'new' })) as never)
    await never(t, { ...AIR, ...FIRST, piece: 'new' })
    await silent(t, { piece: 'same', ...FIRST }, (n) =>
      n === 1 ? shift(t, -25) : Promise.resolve(),
    )
  }, 120_000)

  it('3: a file, moved and back, a crash after the second cut, resumed', async () => {
    const { t, k } = await banded()
    const r = await begin(t, { file: FILE })
    expect(await next(t, r)).toBe(true)
    noSpot(wait(t))
    await goOn(t, r)
    expect(await next(t, r)).toBe(true)
    await shift(t, 5)
    await shift(t, -5)
    noSpot(wait(t))
    await goOn(t, r)
    const late = () => (t.status().job?.line ?? 0) > LINES.length - 6
    expect(await waitFor(() => r.over() || late())).toBe(true)
    const crashed = structuredClone(k.journal.findLast((j) => j.state === 'running')!)
    await (r.over() ? r.result : stop(t, r))
    await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')
    restart(t, crashed)
    const at = { file: FILE, fromLine: LINES.length - 7, piece: 'cut' }
    const v = expectOk(await check(t, at)) as { resume: { leadIn: string[] } }
    expect(v.resume.leadIn.join('\n')).not.toContain('Touch off Z here')
    await silent(t, at)
  }, 120_000)

  it('4: from the beginning, the piece not said, moved at the first wait', async () => {
    const { t } = await banded()
    await silent(t, FIRST, (n) => (n === 1 ? shift(t, 25) : Promise.resolve()))
  }, 120_000)

  it('5: setup 1 again after setup 2 with another zero', async () => {
    const { t } = await banded(true)
    const [one, two] = planOf(t).setups.map((s) => s.id)
    expectOk((await run(t, { setupId: one, piece: 'new' })) as never)
    // a new piece or not: a second setup of its own goes on with what another run cut
    await silent(t, { setupId: two, piece: 'same', ...FIRST })
    await home(t)
    await silent(t, { setupId: two, piece: 'cut', ...FIRST }, (n) =>
      n === 1 ? shift(t, 12) : Promise.resolve(),
    )
    for (const piece of ['same', 'cut']) await silent(t, { setupId: one, piece, ...FIRST })
  }, 180_000)

  it('6: the ledger lost', async () => {
    const { t } = await banded()
    expectOk((await run(t, { piece: 'new' })) as never)
    restart(t, undefined, NO_CUTS)
    await shift(t, 25)
    for (const piece of [undefined, 'same', 'cut'])
      await silent(t, { ...(piece === undefined ? {} : { piece }), ...FIRST })
  }, 120_000)

  it.each(['file', 'plan'])(
    '7: after another %s ran',
    async (what) => {
      const { t } = await banded()
      expectOk((await run(t, { piece: 'new' })) as never)
      if (what === 'file') expectOk((await run(t, { file: FILE })) as never)
      else await runsB(t)
      for (const piece of ['same', 'cut']) await silent(t, { piece, ...FIRST })
    },
    120_000,
  )

  it('8: setup 1 done twice', async () => {
    const { t } = await banded()
    expectOk((await run(t, { piece: 'new' })) as never)
    expectOk((await run(t, { piece: 'new' })) as never)
    for (const piece of ['same', 'cut']) await silent(t, { piece, ...FIRST })
  }, 120_000)
})

// Each row: what ran before, then with the zero as it was, moved, and moved back since: every kind
// of start with every word about the piece. In the run itself, once it has cut: the zero as it was,
// moved, and moved back.
const PIECES = [undefined, 'new', 'same', 'cut'] as const
const KINDS = ['beginning', 'operation', 'line', 'setup 2', 'air pass', 'file'] as const
const BEFORE = [
  'nothing',
  'finished',
  'stopped',
  'file',
  'another plan',
  'air pass',
  'crash',
] as const
type Kind = (typeof KINDS)[number]

const startOf = (t: T, kind: Kind): Start => {
  const [one, two] = planOf(t).setups.map((s) => s.id)
  switch (kind) {
    case 'beginning':
      return { setupId: one, ...FIRST }
    case 'operation':
      return { setupId: one, from: ops(t)[1], ...FIRST }
    case 'line':
      return { setupId: one, fromLine: 60 }
    case 'setup 2':
      return { setupId: two, ...FIRST }
    case 'air pass':
      return { setupId: one, ...AIR, ...FIRST }
    case 'file':
      return { file: FILE }
  }
}

async function before(t: T, k: ReturnType<typeof kept>, what: (typeof BEFORE)[number]) {
  const setupId = planOf(t).setups[0]!.id
  const stopped = async (): Promise<Run> => {
    const r = await begin(t, { setupId, piece: 'new', ...FIRST })
    expect(await next(t, r)).toBe(true)
    await goOn(t, r)
    expect(await next(t, r)).toBe(true)
    return r
  }
  if (what === 'finished') expectOk((await run(t, { setupId, piece: 'new' })) as never)
  if (what === 'stopped') await stop(t, await stopped())
  if (what === 'file') expectOk((await run(t, { file: FILE })) as never)
  if (what === 'another plan') {
    expectOk((await run(t, { setupId, piece: 'new' })) as never)
    await runsB(t, true)
  }
  if (what === 'air pass') expectOk((await run(t, { setupId, ...AIR })) as never)
  if (what === 'crash') {
    const r = await stopped()
    const crashed = structuredClone(k.journal.findLast((j) => j.state === 'running')!)
    await stop(t, r)
    restart(t, crashed)
  }
  if (t.status().connection.state !== 'open') await connectAgain(t)
}

describe.each(BEFORE)('a place appears only in the run of a new piece: %s before', (what) => {
  it.each(['as it was', 'moved', 'moved back'])(
    'the zero %s',
    async (zero) => {
      const { t, k } = await banded(true)
      await before(t, k, what)
      if (zero !== 'as it was') await shift(t, 5)
      if (zero === 'moved back') await shift(t, -5)
      const named: string[] = []
      const waited = new Set<Kind>()
      let silentOnes = 0
      for (const kind of KINDS)
        for (const piece of PIECES) {
          const cell = `${kind}, ${piece ?? 'not said'}`
          const args = { ...startOf(t, kind), ...(piece === undefined ? {} : { piece }) }
          // before a start nothing has a spot, whatever is said
          const said = await check(t, args)
          expect(JSON.stringify(said.isOk() ? said.unwrap() : said.unwrapErr().issues)).not.toMatch(
            /Touch off Z here|"uncut":true/,
          )
          const r = await begin(t, args)
          const look = () => {
            if (wait(t).place?.uncut === true && wait(t).at !== undefined) return true
            noSpot(wait(t))
            return false
          }
          const seen: boolean[] = []
          if (await next(t, r)) {
            waited.add(kind)
            seen.push(look())
            // the first cut of a new piece, then the zero moved, and back
            if (kind === 'beginning' && piece === 'new') {
              await goOn(t, r)
              expect(await next(t, r)).toBe(true)
              seen.push(look())
              await shift(t, 5)
              seen.push(look())
              await shift(t, -5)
              seen.push(look())
            }
          }
          if (!r.over()) await stop(t, r)
          if (seen.some((x) => x)) named.push(`${cell}: ${seen.join()}`)
          else silentOnes++
        }
      expect(named).toEqual(['beginning, new: true,true,false,false'])
      // every kind of start came to a wait with one of the words: it is not all refused
      expect([...waited]).toEqual([...KINDS])
      expect(silentOnes).toBe(KINDS.length * PIECES.length - 1)
    },
    300_000,
  )
})

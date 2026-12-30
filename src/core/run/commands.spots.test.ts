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
  finish,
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
  waits,
  type T,
} from './commands.run.fixture'
import { NO_CUTS } from './cut-ledger'
import { programHash } from './recovery'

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

/** On the file's first long cut. */
const inCut = (t: T) => {
  const { wpos } = t.status()
  return wpos !== undefined && wpos[2] < -0.9 && wpos[0] > 12
}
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
  const at = sentTo(t).length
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
  expect(goesToSpot(sentTo(t).slice(at))).toBe(false)
  return { n, done }
}
/** Such a start that runs to its end, with a wait at least. */
async function silent(t: T, args: Start, then?: (n: number) => Promise<void>) {
  const { n, done } = await never(t, args, then)
  expectOk(done as never)
  expect(n).toBeGreaterThan(0)
}
/** Every line the machine got on this connection. */
const sentTo = (t: T) => t.serial!.opened.at(-1)!.emulator.trace.lines.map((l) => l.text)
/** Whether a wait among `lines` is said a place, or driven to one. */
const goesToSpot = (lines: readonly string[]): boolean =>
  lines.some(
    (l, i) =>
      l.startsWith('(Touch off Z here') ||
      (l === 'G53 G0 Z-1' && /^(G0 )?[XY]/.test(lines[i - 1] ?? '')),
  )
const refusal = (r: AppResult<unknown>): string => {
  expect(r.isErr()).toBe(true)
  return r.unwrapErr().message
}

describe('what earlier runs of the piece never give (DF1692)', () => {
  it('1: finished, zero moved and back: a drilling in the faced band is refused with "Same"', async () => {
    const { t } = await banded()
    expectOk((await run(t, { piece: 'new' })) as never)
    await shift(t, 25)
    await shift(t, -25)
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
  }, 120_000)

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

  it('7: after another plan ran', async () => {
    const { t } = await banded()
    expectOk((await run(t, { piece: 'new' })) as never)
    await runsB(t)
    for (const piece of ['same', 'cut']) await silent(t, { piece, ...FIRST })
  }, 120_000)

  it('8: setup 1 done twice', async () => {
    const { t } = await banded()
    expectOk((await run(t, { piece: 'new' })) as never)
    expectOk((await run(t, { piece: 'new' })) as never)
    for (const piece of ['same', 'cut']) await silent(t, { piece, ...FIRST })
  }, 120_000)
})

describe('what a stopped run cut, with "Same" (DF1692)', () => {
  const stopped = async () => {
    const { t, setupId } = await session(false)
    const r = await begin(t, { setupId, piece: 'new', ...FIRST })
    expect(await next(t, r)).toBe(true)
    await goOn(t, r)
    expect(await next(t, r)).toBe(true)
    await stop(t, r)
    return { t, setupId, planId: t.planId, from: ops(t)[1] }
  }
  it.each([
    ['moved', /The X\/Y zero was moved since it was cut/],
    ['moved and back', /The X\/Y zero was moved since it was cut/],
    ['as it was, a file run', /part\.nc ran since/],
  ])(
    'the zero %s: the drilling in the band is refused, and why',
    async (how, why) => {
      const { t, setupId, planId, from } = await stopped()
      const args = { planId, setupId, from, piece: 'same' }
      expectOk(await t.run('run.job.check', args, ui))
      if (how.startsWith('moved')) await shift(t, 25)
      else expectOk((await run(t, { file: FILE })) as never)
      if (how === 'moved and back') await shift(t, -25)
      const started = await (await begin(t, args)).result
      for (const said of [
        started,
        await t.run('run.job.check', args, ui),
        await t.run('run.job.check', args, agent),
      ]) {
        expect(refusal(said)).toMatch(/would cut 1\.6 mm deep \(planned 0\.6 mm\)/)
        expect(refusal(said)).toContain('tick “Everything before this start is cut”')
        expect(refusal(said)).toMatch(why)
      }
      await silent(t, { ...args, piece: 'cut', ...FIRST })
    },
    120_000,
  )

  it.each(['plan', 'file'])(
    'a line at the stop of a %s: once the zero moved it is asked, with the reason',
    async (what) => {
      const { t, setupId } = await session(false)
      const own: Start = what === 'file' ? { file: FILE } : { planId: t.planId, setupId }
      const r = await begin(t, { ...own, piece: 'new' })
      // well inside the first cut
      const there = () => (what === 'file' ? inCut(t) : (t.status().job?.line ?? 0) >= 45)
      while (!r.over() && !there()) {
        if (waits(t)) await goOn(t, r)
        else await waitFor(() => r.over() || waits(t) || there())
      }
      expect(r.over()).toBe(false)
      await stop(t, r)
      const entry = t.status().operationRecord!.operations.find((o) => o.stopLine !== undefined)
      const args = { ...own, fromLine: entry!.stopLine, piece: 'same' }
      type Said = { uncut?: { since?: string } }
      expect((expectOk(await t.run('run.job.check', args, ui)) as Said).uncut).toBeUndefined()
      await shift(t, 5)
      await shift(t, -5)
      const since = 'The X/Y zero was moved since it was cut'
      const { uncut } = expectOk(await t.run('run.job.check', args, agent)) as Said
      expect(uncut?.since).toBe(since)
      const refused = await (await begin(t, args)).result
      expect(refused.unwrapErr().issues[0]?.rule).toBe('uncutUnknown')
      expect(refusal(refused)).toContain(since)
    },
    120_000,
  )
})

describe('the program of a new piece (DF1692)', () => {
  it.each(['stands', 'moved', 'moved and back'])(
    'the zero %s after the second wait',
    async (how) => {
      const { t, setupId } = await session(false)
      const at = sentTo(t).length
      const r = await begin(t, { setupId, piece: 'new', ...FIRST })
      expect(await next(t, r)).toBe(true)
      await goOn(t, r)
      expect(await next(t, r)).toBe(true)
      const second = sentTo(t).length
      expect(goesToSpot(sentTo(t).slice(at))).toBe(true)
      if (how !== 'stands') await shift(t, 5)
      if (how === 'moved and back') await shift(t, -5)
      await goOn(t, r)
      expect(await next(t, r)).toBe(true)
      expect(goesToSpot(sentTo(t).slice(second))).toBe(how === 'stands')
      await stop(t, r)
    },
    120_000,
  )
})

// Each cell in a session of its own: what ran before, the zero as it was, moved, or moved and back
// since, then one start. It comes to its wait, or is refused by the rule named here.
const PIECES = [undefined, 'new', 'same', 'cut'] as const
const BEFORE = ['nothing', 'finished', 'stopped', 'stopped, a file', 'crash'] as const
const ZEROS = ['as it was', 'moved', 'moved back'] as const
type Kind =
  | 'beginning'
  | 'marked'
  | 'operation'
  | 'free operation'
  | 'line'
  | 'setup 2'
  | 'air pass'
  | 'file'
  | 'file line'
interface Cell {
  readonly before: (typeof BEFORE)[number]
  readonly zero: (typeof ZEROS)[number]
  readonly kind: Kind
  readonly piece: (typeof PIECES)[number]
}

/** Facing, a drilling in its band with another tool, one behind it with the facing's. */
async function session(marked: boolean) {
  const k = kept()
  const t = await part(k, 'band', true, false, files)
  const { planId, s } = t
  const setupId = planOf(t).setups.find((x) => x.operations.length > 1)!.id
  expectOk(await t.run('plan.setup.move', { planId, setupId, toIndex: 0 }, ui))
  const design = t.d.doc.parts[s.partId]!.operations
  const [facing, inBand, behind] = design.map((o) => o.id)
  const own = (id: string | undefined) =>
    planOf(t).setups[0]!.operations.find((o) => o.designOperationIds.includes(id!))!.id
  const planOperationId = own(behind)
  expectOk(await t.run('plan.operation.move', { planId, planOperationId, toIndex: 2 }, ui))
  expect(ops(t)).toEqual([own(facing), own(inBand), own(behind)])
  if (marked) {
    const args = { partId: s.partId, alreadyCut: [behind!] }
    expectOk(await t.run('design.part.update', args, ui))
    expectOk(await t.run('project.apply', {}, ui))
  }
  await connect(t, 'serial')
  return { t, k, setupId }
}

async function startOf(t: T, kind: Kind): Promise<Start> {
  const [one, two] = planOf(t).setups.map((s) => s.id)
  const [, inBand, behind] = ops(t)
  switch (kind) {
    case 'beginning':
      return { setupId: one, ...FIRST }
    case 'marked':
      return { setupId: one, markedCut: true, ...FIRST }
    case 'operation':
      return { setupId: one, from: inBand, ...FIRST }
    case 'free operation':
      return { setupId: one, from: behind, ...FIRST }
    case 'line': {
      const { program } = expectOk(
        await check(t, { setupId: one, program: true, piece: 'new' }),
      ) as {
        program: {
          lines: string[]
          sections: { fromLine: number }[]
          points: { line: number }[]
        }
      }
      const { fromLine } = program.sections.at(-1)!
      return {
        setupId: one,
        // (as the app does: the line of this very program, whether it waits at its first tool or not)
        programHash: await programHash(program.lines),
        fromLine: program.points.find((p) => p.line >= fromLine)!.line,
      }
    }
    case 'setup 2':
      return { setupId: two, ...FIRST }
    case 'air pass':
      return { setupId: one, ...AIR, ...FIRST }
    case 'file':
      return { file: FILE }
    case 'file line':
      return { file: FILE, fromLine: LINES.length - 7 }
  }
}

async function cell({ before, zero, kind, piece }: Cell): Promise<string> {
  const { t, k, setupId } = await session(kind === 'marked')
  if (before !== 'nothing') {
    const r = await begin(t, { setupId, piece: 'new', markedCut: true, ...FIRST })
    expect(await next(t, r)).toBe(true)
    await goOn(t, r)
    expect(await next(t, r)).toBe(true)
    if (before === 'finished') expectOk((await finish(t, r)) as never)
    else {
      const crashed = structuredClone(k.journal.findLast((j) => j.state === 'running')!)
      await stop(t, r)
      if (before === 'crash') restart(t, crashed)
      if (before === 'stopped, a file') expectOk((await run(t, { file: FILE })) as never)
    }
  }
  if (zero !== 'as it was') await shift(t, 5)
  if (zero === 'moved back') await shift(t, -5)
  const start = { ...(await startOf(t, kind)), ...(piece === undefined ? {} : { piece }) }
  // (which knows fewer arguments, and would be refused for one)
  const { toolChangeFirst: _, markedCut: _m, programHash: _h, ...asked } = start as Start
  // the check says what the start does, whoever asks, and has no place in it
  const { planId } = t
  const said = await t.run('run.job.check', 'file' in asked ? asked : { planId, ...asked }, agent)
  expect(JSON.stringify(said.isOk() ? said.unwrap() : said.unwrapErr().issues)).not.toMatch(
    /Touch off Z here|"uncut":true/,
  )
  const at = sentTo(t).length
  const r = await begin(t, start)
  if (!(await next(t, r))) {
    const error = ((await r.result) as AppResult<never>).unwrapErr()
    expect(
      sentTo(t)
        .slice(at)
        .filter((l) => /^G[01]|^[XYZ]/.test(l)),
    ).toEqual([])
    if (said.isErr()) expect(said.unwrapErr().message).toBe(error.message)
    return error.issues[0]?.rule ?? error.code
  }
  expect(said.isOk()).toBe(true)
  const tc = wait(t)
  const named = tc.place?.uncut === true && tc.at !== undefined
  if (!named) noSpot(tc)
  if (kind !== 'file') expect(goesToSpot(sentTo(t).slice(at))).toBe(named)
  await stop(t, r)
  return named ? 'a spot' : 'no spot'
}

/** What the rules say; `docs/modes/run-operations.md#where-a-wait-names-a-spot` and the next ones. */
function expected({ before, zero, kind, piece }: Cell): string {
  const early = before !== 'nothing' && before !== 'finished'
  switch (kind) {
    case 'beginning':
    case 'marked':
      if (piece === undefined && early) return 'pieceUnknown'
      return kind === 'beginning' && piece === 'new' ? 'a spot' : 'no spot'
    case 'operation': {
      if (piece === 'cut') return 'no spot'
      const counts = early && before !== 'stopped, a file' && zero === 'as it was'
      if (piece === 'new' || !counts) return 'earlierUnfinished'
      return piece === 'same' ? 'no spot' : 'pieceUnknown'
    }
    case 'free operation':
    case 'line':
      return piece === undefined ? 'pieceUnknown' : 'no spot'
    case 'setup 2':
      return piece === undefined && before !== 'nothing' ? 'pieceUnknown' : 'no spot'
    default:
      return 'no spot'
  }
}

describe('a place appears only in the run of a new piece (DF1692)', () => {
  // the rule's cells: every piece where it decides, once where it doesn't (a file, an air pass)
  const cellsOf: readonly (readonly [Kind, readonly Cell['piece'][]])[] = [
    ['beginning', PIECES],
    ['operation', PIECES],
    ['setup 2', PIECES],
    ['marked', ['new']],
    ['free operation', ['new']],
    ['line', ['new', 'same']],
    ['air pass', ['new']],
    ['file', ['new']],
    ['file line', ['new']],
  ]
  // (a moved zero is told apart only by what was cut before)
  const rows = BEFORE.flatMap((b) =>
    ZEROS.filter((z) => z === 'as it was' || b === 'finished' || b === 'stopped').map(
      (z) => [b, z] as const,
    ),
  )
  it.each(rows)(
    '%s before, the zero %s',
    async (before, zero) => {
      const cells = cellsOf.flatMap(([kind, pieces]) =>
        pieces.map((piece): Cell => ({ before, zero, kind, piece })),
      )
      const name = (c: Cell) => `${c.kind}, ${c.piece ?? 'not said'}`
      const got: Record<string, string> = {}
      // (they wait for the machine most of the time; more at once, and a connection times out)
      const todo = [...cells]
      const work = async () => {
        for (let c = todo.shift(); c !== undefined; c = todo.shift())
          got[name(c)] = await cell(c).catch(String)
      }
      await Promise.all(Array.from({ length: 16 }, work))
      const want = Object.fromEntries(cells.map((c) => [name(c), expected(c)]))
      expect(got).toEqual(want)
    },
    600_000,
  )
})

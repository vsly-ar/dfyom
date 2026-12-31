// @module-tag heavy
// Where a wait touches off on a floor that the run has cut itself (hardening DF1692): every start,
// with the Z0 a probe gives on the simulated stock where the tool really waits, not only the words.
// Doc: docs/modes/run-operations.md#a-floor-the-run-has-cut
import { afterEach, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import {
  AIR,
  begin,
  check,
  connect,
  goOn,
  kept,
  next,
  noSpot,
  part,
  run,
  shift,
  stop,
  type Run,
  type T,
} from './commands.run.fixture'
import { programHash } from './recovery'

afterEach(closeClients)

const FIRST = { toolChangeFirst: true }
const planOf = (t: T) => t.d.doc.plans[t.planId]!
const wait = (t: T) => t.status().job!.toolChange!

/** Facing 1 (1 mm), a pocket 3 mm below its floor with its tool, then a drilling with another on the floor. */
async function faced(target: 'virtual' | 'serial' = 'virtual') {
  const t = await part(kept(), true)
  await connect(t, target)
  const setup = planOf(t).setups[0]!
  const own = (k: number) => {
    const design = t.d.doc.parts[t.s.partId]!.operations[k]!.id
    return setup.operations.find((o) => o.designOperationIds.includes(design))!.id
  }
  const [facing, pocket, drilling] = [own(0), own(1), own(2)]
  // the facing's tool cuts the pocket last: the drill's change comes over the pocket
  expect(setup.operations.map((o) => o.id)).toEqual([facing, pocket, drilling])
  return { t, facing, pocket, drilling }
}

/** The wait for the drill, or the only one there is. */
async function atDrill(t: T, r: Run): Promise<void> {
  const n = new Set<number>()
  while (await next(t, r)) {
    n.add(wait(t).n)
    if (wait(t).surface !== undefined && t.status().job!.line > 20) return
    await goOn(t, r)
  }
  throw new Error(`no wait for the drill (${[...n].join()})`)
}

async function probe(t: T, args: object = {}) {
  const said = await t.run('run.machine.probeZ', { plateThickness: 5, feed: 900, ...args }, ui)
  const { jobId } = expectOk(said) as { jobId: string }
  const r = await t.d.job(jobId).unwrap().result
  return r.map((v) => (v as { workZero: number[] }).workZero[2]!)
}
const jogTo = async (t: T, x: number, y: number, up = 0) => {
  const { wpos } = t.status()
  expectOk(await t.run('run.machine.jog', { by: [x - wpos[0], y - wpos[1], up], feed: 3000 }, ui))
  expect(
    await waitFor(() => {
      const s = t.status()
      return s.state === 'Idle' && Math.hypot(s.wpos[0] - x, s.wpos[1] - y) < 0.01
    }),
  ).toBe(true)
}

type Row = readonly [string, (o: Awaited<ReturnType<typeof faced>>) => Promise<object>, boolean]
const ROWS: readonly Row[] = [
  ['the piece not said', async () => ({}), true],
  ['a new piece', async () => ({ piece: 'new' }), true],
  ['the same piece, cut before', async ({ t }) => (await cutOnce(t), { piece: 'same' }), true],
  ['everything cut', async () => ({ piece: 'cut' }), true],
  ['from the facing', async ({ facing }) => ({ from: facing, piece: 'cut' }), true],
  [
    'from the pocket',
    async ({ t, pocket }) => (await cutOnce(t), { from: pocket, piece: 'cut' }),
    false,
  ],
  ['at a line in the facing', async ({ t }) => atLine(t), false],
]
const cutOnce = async (t: T) => expectOk((await run(t, { piece: 'new' })) as never)
async function atLine(t: T): Promise<object> {
  const { program } = expectOk(await check(t, { program: true, piece: 'new' })) as {
    program: { lines: string[]; points: { line: number }[] }
  }
  return {
    fromLine: program.points.find((p) => p.line > 20)!.line,
    programHash: await programHash(program.lines),
    piece: 'cut',
  }
}

describe('the Z0 of the drill after the facing and the pocket (DF1692)', () => {
  it.each(ROWS)(
    'started with %s',
    async (_name, args, named) => {
      const o = await faced()
      const { t } = o
      const start = await args(o)
      const top = t.status().workZero[2]
      const r = await begin(t, { ...start, ...FIRST })
      await atDrill(t, r)
      const tc = wait(t)
      expect(tc.surface).toMatch(/^Facing 1 floor/)
      if (named) {
        expect(tc).toMatchObject({ floor: true, level: -1 })
        expect(tc.away).toBeUndefined()
        // there may be other cuts, unless the start said that the piece is new
        const fresh = (start as { piece?: string }).piece === 'new'
        expect(tc.unsure).toBe(fresh ? undefined : true)
        if (!fresh)
          expect((await probe(t)).unwrapErr().message).toMatch(/earlier cuts may be there/)
        const { wpos } = t.status()
        expect(Math.hypot(wpos[0] - tc.at![0], wpos[1] - tc.at![1])).toBeLessThan(0.01)
        const over = fresh ? {} : { overSurface: true }
        expect(expectOk(await probe(t, over))).toBeCloseTo(top - 1, 2)
      } else {
        noSpot(tc)
        // over the pocket: probed there the drill goes 3 mm too deep, so it asks first
        expect(tc.away).toBe(true)
        const refused = await probe(t)
        expect(refused.unwrapErr().message).toMatch(/not known to be over Facing 1 floor/)
        expect(t.status().workZero[2]).toBeCloseTo(top, 3)
        expect(expectOk(await probe(t, { overSurface: true }))).toBeCloseTo(top - 4, 2)
        // (the floor is higher: up first)
        await jogTo(t, 85, 50, 20)
        // (nor does it know that this is the floor)
        expect(wait(t).away).toBe(true)
        expect(expectOk(await probe(t, { overSurface: true }))).toBeCloseTo(top - 1, 2)
      }
      await stop(t, r)
    },
    120_000,
  )

  it('no place once the X/Y zero moved after the facing', async () => {
    const { t } = await faced()
    const r = await begin(t, { ...FIRST, piece: 'cut' })
    await atDrill(t, r)
    expect(wait(t).at).toBeDefined()
    await shift(t, 5)
    noSpot(wait(t))
    await shift(t, -5)
    noSpot(wait(t))
    await stop(t, r)
  }, 120_000)

  it('no place in an air pass, which cuts no floor', async () => {
    const { t } = await faced()
    const r = await begin(t, { ...AIR, ...FIRST })
    await atDrill(t, r)
    noSpot(wait(t))
    expect(wait(t).away).toBe(true)
    await stop(t, r)
  }, 120_000)

  it('jogged off the spot it asks, also before the next report; back on it, it goes down', async () => {
    const { t } = await faced()
    const r = await begin(t, { piece: 'new', ...FIRST })
    await atDrill(t, r)
    const { at } = wait(t)
    const top = t.status().workZero[2]
    const { wpos } = t.status()
    const by = [50 - wpos[0], 30 - wpos[1], 0]
    expectOk(await t.run('run.machine.jog', { by, feed: 3000 }, ui))
    // at once, over the pocket: refused by whoever knows first where the tool is
    expect((await probe(t).catch(() => undefined))?.isOk()).not.toBe(true)
    expect(await waitFor(() => wait(t).away === true && t.status().state === 'Idle')).toBe(true)
    expect(t.status().workZero[2]).toBeCloseTo(top, 3)
    await jogTo(t, at![0], at![1])
    expect(wait(t).away).toBeUndefined()
    expect(expectOk(await probe(t))).toBeCloseTo(top - 1, 2)
    await stop(t, r)
  }, 120_000)

  it('after a stop, the next start of the piece waits over that cut and says so', async () => {
    const { t, facing } = await faced()
    const r = await begin(t, { piece: 'new', ...FIRST })
    await atDrill(t, r)
    await stop(t, r)
    const again = await begin(t, { from: facing, piece: 'same', ...FIRST })
    expect(await next(t, again)).toBe(true)
    noSpot(wait(t))
    expect(wait(t).away).toBe(true)
    await stop(t, again)
  }, 120_000)
})

describe('a floor on a real machine, by what the piece is known to have (DF1692)', () => {
  it('the plan changed since the piece was cut, or its zero moved: no place', async () => {
    const { t, pocket } = await faced('serial')
    await cutOnce(t)
    const named = async (args: object) => {
      const r = await begin(t, { ...args, ...FIRST })
      await atDrill(t, r)
      const { at, away } = wait(t)
      await stop(t, r)
      expect(at === undefined).toBe(away === true)
      return at !== undefined
    }
    expect(await named({ piece: 'same' })).toBe(true)
    // (what the stopped run had not cut is no cut otherwise than the plan's)
    expect(await named({ piece: 'same' })).toBe(true)
    await shift(t, 5)
    expect(await named({ piece: 'cut' })).toBe(false)
    expect(await named({ piece: 'new' })).toBe(true)
    expect(pocket).toBeDefined()
  }, 180_000)
})

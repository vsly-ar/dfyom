// @module-tag heavy
// DF1558: a run that ends with a tool zeroed on a lower surface leaves G54 Z there. Over a new
// connection and an app restart DFYOM still knows the stock top, or says that it does not.
// Spec: docs/modes/z-reference.md#the-zero-level-over-connections-df1558
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { pointerMoves } from './alignment'
import { sightZ } from './check-alignment'
import { closeClients, setup, ui, waitFor } from './commands.fixture'
import { begin, connect, finish, part, PATH, run, waits, type T } from './commands.run.fixture'
import { notStarted } from './not-started'
import { goToSafeZ, machineTopZ } from './goto'
import { traceZ } from './outline-trace'
import { virtualStockBox } from './xy-zero'
import {
  startZero,
  startZeroOther,
  zeroLevelFrom,
  zeroRightFor,
  type KeptZeroLevel,
  type NeededZero,
  type ZeroLevelSource,
} from './zero-level'

afterEach(closeClients)

const FILE = '/files/part.nc'
const FLOOR = -3
const LINES = [
  ...['G90 G94', 'G17', 'G21', 'G54', '(DFYOM TOOL CHANGE 1: Flat 6)', 'G0 Z10', 'S1000 M3'],
  ...['G0 X10 Y10', 'G1 Z-3 F300', 'G0 Z10'],
  '(Z0 for tool 2: Pocket 1 floor, 3.00 below the stock top)',
  ...['(DFYOM TOOL CHANGE 2: Flat 3)', 'M0 ;Install T2', 'G0 Z13', 'S1000 M3'],
  ...['G0 X20 Y10', 'G1 Z-1 F300', 'G0 Z13', 'M30'],
]
/** The machine Z of the stock top. */
const TOP = -50

/** What outlives the app: the controller's G54 and the file in the app data. */
interface World {
  g54: [number, number, number]
  disk: readonly KeptZeroLevel[]
  /** This copy's file was damaged. */
  lost?: true
  /** The other copies' files (DF1571). */
  others: ZeroLevelSource[]
}
const world = (): World => ({ g54: [-300, -200, TOP], disk: [], others: [] })

/** The app started on that world; not connected. */
const launch = (w: World) =>
  setup({
    gcodeSpindle: true,
    region2d: true,
    files: new Map([[FILE, `${LINES.join('\n')}\n`]]),
    client: {
      zeroLevel: {
        recall: async () =>
          structuredClone([
            { machines: w.disk, ...(w.lost === undefined ? {} : { lost: w.lost }) },
            ...w.others,
          ]),
        save: (k) => {
          w.disk = structuredClone(k)
        },
      },
    },
    serial: (settings) => ({
      // read at every open: the controller keeps G54
      emulator: {
        settings,
        trace: true,
        get workOffset() {
          return [...w.g54] as [number, number, number]
        },
      },
      timeScale: 50,
    }),
  })

/** Connected and homed, G54 as the controller has it. */
async function open(t: T) {
  expectOk(
    await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
  )
  const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
  expectOk(await t.d.job(jobId).unwrap().result)
  expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
}
const close = async (t: T) => void expectOk(await t.run('run.connection.close', {}, ui))

/** Z0 of the tool in the spindle at machine `z`. */
const zeroAt = async (t: T, z: number) =>
  expectOk(
    await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, t.status().mpos[2] - z] }, ui),
  )

/** Runs the file; tool 2 is zeroed on the floor 3 mm below the stock top. */
async function runOntoFloor(t: T, w: World) {
  const r = await begin(t, { file: FILE })
  for (;;) {
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    const n = t.status().job!.toolChange!.n
    await zeroAt(t, n === 2 ? TOP + FLOOR : TOP)
    if (n === 2) break
    expectOk(await t.run('run.job.continue', {}, ui))
    expect(await waitFor(() => t.status().job?.toolChange?.n !== n)).toBe(true)
  }
  expectOk(await finish(t, r))
  expect(t.status().zeroLevel).toBe(FLOOR)
  w.g54 = [...t.status().workZero] as World['g54']
  expect(w.g54[2]).toBeCloseTo(TOP + FLOOR, 3)
}

/** Every height the app counts from the stock top, as its distance above the real one. */
const heights = (t: T) => {
  const s = t.status()
  const at = { wcoZ: s.workZero[2], zeroLevel: s.zeroLevel, envelope: s.envelope }
  const low = { ...s, mpos: [s.mpos[0], s.mpos[1], TOP - 20] as const }
  const above = (z: number) => Math.round((z - TOP) * 1000) / 1000
  return {
    goTo: above(goToSafeZ({ ...at, clearance: 5 })),
    trace: above(traceZ({ ...at, height: 5, top: machineTopZ(s.envelope) })),
    checkAlignment: above(sightZ({ ...at, height: 5 })),
    alignmentPoints: above(pointerMoves(low, [500, 0], 5)[0]!.to[2]),
    scratchTop: above(s.workZero[2] - (s.zeroLevel ?? 0) + 5),
    virtualStock: above(
      virtualStockBox({ length: 100, width: 60, thickness: 10, zero: [0, 0] } as never, {
        workZero: [...s.workZero],
        mpos: [...s.mpos],
        ...(s.zeroLevel === undefined ? {} : { zeroLevel: s.zeroLevel }),
      }).max[2] + 5,
    ),
  }
}
const FIVE = {
  goTo: 5,
  trace: 5,
  checkAlignment: 5,
  alignmentPoints: 5,
  scratchTop: 5,
  virtualStock: 5,
}

const DRILL = {
  ...{ kind: 'drill', tool: { diameter: 6, name: 'Flat 6' }, spindleSpeed: 12000 },
  ...{ feedRate: 1500, plungeRate: 400, at: [10, 10], depth: 2, method: 'peck', peck: 1 },
}
const PROBE = { feed: 300, slowFeed: 50, retract: 2 }

describe('a Z zero left on a surface 3 mm below the stock top (DF1558)', () => {
  /** Runs start to a wait or their end, and what the tool did. */
  const starts = (t: T) => {
    const samples = () => t.serial!.opened.at(-1)!.emulator.trace.samples
    return async (args: object) => {
      const from = samples().length
      const r = await begin(t, args)
      expect(await waitFor(() => r.over() || waits(t))).toBe(true)
      const zs = samples()
        .slice(from)
        .map((x) => x.mpos[2])
      return { r, moved: zs.length > 0, low: Math.min(...zs) }
    }
  }

  it('keeps the stock top over a new connection and a restart', async () => {
    const w = world()
    const t = await launch(w)
    await open(t)
    await runOntoFloor(t, w)
    expect(heights(t)).toEqual(FIVE)
    expect(w.disk).toMatchObject([{ workZeroZ: w.g54[2], level: FLOOR }])

    await close(t)
    await open(t)
    expect(heights(t), 'a new connection').toEqual(FIVE)

    const next = await launch(w)
    await open(next)
    expect(heights(next), 'a restart').toEqual(FIVE)
    // a zero set by hand is one on the stock top
    await zeroAt(next, TOP)
    expect(next.status().zeroLevel).toBeUndefined()
    expect(w.disk).toMatchObject([{ workZeroZ: TOP, level: 0 }])
    expect(w.disk[0]!.surface).toBeUndefined()
    expect(heights(next)).toEqual(FIVE)
  })

  it('does not know the stock top when G54 Z is another one after a restart', async () => {
    const w = world()
    const first = await launch(w)
    await open(first)
    await runOntoFloor(first, w)
    w.g54 = [w.g54[0], w.g54[1], w.g54[2] + 2]

    for (const again of [1, 2]) {
      const t = await launch(w)
      await open(t)
      expect(t.status(), `start ${again}`).toMatchObject({ zeroLevelUnknown: true })
      expect(t.status().zeroLevel).toBeUndefined()
      expect(w.disk).toHaveLength(1)
      const { jobId } = expectOk(
        await t.run('run.quickCut.start', { cut: DRILL, stockThickness: 10 }, ui),
      ) as { jobId: string }
      const e = expectErrCode(await t.d.job(jobId).unwrap().result, 'run.state')
      expect(e.issues[0]).toMatchObject({ rule: 'zeroLevelUnknown' })
      const setter = await t.client.machine({
        ...{ kind: 'probeSetter', step: 'measure', ...PROBE },
        spot: [t.status().mpos[0], t.status().mpos[1]],
      } as never)
      expect(expectErrCode(setter, 'run.state').issues[0]).toMatchObject({
        rule: 'zeroLevelUnknown',
      })
      if (again === 1) continue
      await zeroAt(t, TOP)
      expect(t.status().zeroLevelUnknown).toBeUndefined()
      expect(w.disk).toMatchObject([{ workZeroZ: TOP, level: 0 }])
    }
  })

  // DF1571: DFYOM and DFYSM on one machine, each with its own file
  it('a floor left by another copy of the app; a zero set here overrules it', async () => {
    const w = world()
    const other = await launch(w)
    await open(other)
    await runOntoFloor(other, w)
    // this copy last set Z zero on the stock top, before that run, by a clock that was ahead
    const theirs = w.disk[0]!
    const later = new Date(Date.parse(theirs.at) + 3_600_000).toISOString()
    w.others = [{ machines: [{ ...theirs, at: later }] }]
    w.disk = [{ ...theirs, level: 0, workZeroZ: TOP, at: '2026-01-01T00:00:00.000Z' }]

    const t = await launch(w)
    await open(t)
    expect(t.status().zeroLevel).toBe(FLOOR)
    expect(heights(t)).toEqual(FIVE)
    const { r } = await starts(t)({ file: FILE })
    expect(expectErrCode(await r.result, 'run.state').issues[0]?.rule).toBe('zeroLevelOther')

    // the stock top at the very G54 Z of the floor (another stock): their record is out of date
    await zeroAt(t, TOP + FLOOR)
    expect(t.status().zeroLevel).toBeUndefined()
    expect(Date.parse(w.disk[0]!.at)).toBeGreaterThan(Date.parse(later))
    await close(t)
    await open(t)
    expect(t.status().zeroLevel).toBeUndefined()
    expect(t.status().zeroLevelUnknown).toBeUndefined()

    // and the other way round: that copy leaves a floor there again, while this one is open
    await close(t)
    const after = new Date(Date.parse(w.disk[0]!.at) + 1).toISOString()
    w.others = [{ machines: [{ ...theirs, at: after }] }]
    await open(t)
    expect(t.status().zeroLevel).toBe(FLOOR)
  })

  it('damaged records: not known until Z zero is set once', async () => {
    const w = { ...world(), lost: true as const }
    const t = await launch(w)
    await open(t)
    expect(t.status().zeroLevelUnknown).toBe(true)
    await close(t)
    await open(t)
    expect(t.status().zeroLevelUnknown, 'again').toBe(true)
    await zeroAt(t, TOP)
    w.g54 = [...t.status().workZero] as World['g54']
    await close(t)
    await open(t)
    expect(t.status().zeroLevelUnknown).toBeUndefined()
  })

  it('which record counts, newest first', () => {
    const at = (level: number, workZeroZ: number) => ({ level, workZeroZ })
    const from = (lost: boolean, ...records: ReturnType<typeof at>[]) =>
      zeroLevelFrom(records, lost, -53)?.level
    expect(from(false), 'a first use').toBe(0)
    expect(from(true)).toBeUndefined()
    expect(from(true, at(-3, -53))).toBe(-3)
    expect(from(false, at(0, -53), at(-3, -53))).toBe(0)
    expect(from(false, at(-3, -53), at(0, -53))).toBe(-3)
    // G54 Z set by something else since the newest
    expect(from(false, at(-3, -50), at(0, -53))).toBeUndefined()
    expect(from(false, at(0, -50))).toBe(0)
    expect(from(false, at(0, -50), at(-3, -60))).toBe(0)
    expect(from(false, at(0, -50), at(-3, -53)), 'in doubt').toBeUndefined()
    expect(from(true, at(0, -50))).toBeUndefined()
  })

  it('nor when a pendant sets it in the same connection', async () => {
    const w = world()
    const t = await launch(w)
    await open(t)
    await runOntoFloor(t, w)
    t.serial!.opened.at(-1)!.pendant('G10 L2 P1 Z-20')
    expect(await waitFor(() => t.status().zeroLevelUnknown === true)).toBe(true)
    // it stays so once the offsets are read again
    expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [0, 0, 0] }, ui))
    expect(t.status().workZero[2]).toBe(-20)
    expect(t.status().zeroLevelUnknown).toBe(true)
  })

  const stop = async (t: T, jobId: string) => {
    expectOk(await t.run('job.abort', { jobId }, ui))
    expect(await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')).toBe(
      true,
    )
  }
  const NEEDS = 'the stock top'
  const FLOOR_NAME = 'Pocket 1 floor, 3.00 below the stock top'

  it('the same file again: refused on the floor, starts on the stock top', async () => {
    const w = world()
    const t = await launch(w)
    await open(t)
    await runOntoFloor(t, w)
    const start = starts(t)
    /** DF1572: what the pre-flight says of the start. */
    const shown = async (args: object) => {
      const { zeroNeeded } = expectOk(
        await t.run('run.job.check', { file: FILE, ...args }, ui),
      ) as { zeroNeeded?: NeededZero }
      return startZeroOther(zeroNeeded, t.status())
    }
    for (const args of [{}, { airPass: {} }]) {
      expect(await shown(args)).toEqual({
        refused: true,
        other: { level: FLOOR, surface: FLOOR_NAME, needed: 0, neededSurface: NEEDS },
      })
      const { r, moved } = await start({ file: FILE, ...args })
      const e = expectErrCode(await r.result, 'run.state')
      expect(notStarted(e.toJSON())).toBe(true)
      expect(e.issues[0]).toMatchObject({
        rule: 'zeroLevelOther',
        params: { deeper: 3, on: FLOOR_NAME, needed: NEEDS },
      })
      expect(moved).toBe(false)
    }
    // a start at a line waits at the tool: nothing to say, nothing refused
    const plunge = LINES.findIndex((l) => l.startsWith('G1 Z-3')) + 1
    expect(await shown({ fromLine: plunge })).toBeUndefined()
    await zeroAt(t, TOP)
    expect(await shown({})).toBeUndefined()
    const { r, low } = await start({ file: FILE })
    expect(r.over()).toBe(false)
    expect(low, 'tool 1 cuts 3 mm deep').toBeCloseTo(TOP - 3, 2)
    await stop(t, r.jobId)
  })

  it('after a restart too, with the name of the floor; not where the zero is not known', async () => {
    const w = world()
    const first = await launch(w)
    await open(first)
    await runOntoFloor(first, w)
    const next = await launch(w)
    await open(next)
    const known = await starts(next)({ file: FILE })
    expect(expectErrCode(await known.r.result, 'run.state').issues[0]?.params).toMatchObject({
      on: FLOOR_NAME,
    })
    w.g54 = [w.g54[0], w.g54[1], w.g54[2] + 2]
    const other = await launch(w)
    await open(other)
    const unknown = await starts(other)({ file: FILE })
    expect(expectErrCode(await unknown.r.result, 'run.state').issues[0]?.rule).toBe(
      'zeroLevelUnknown',
    )
  })

  it('a start at a line and the resume of a stopped run wait at the tool for its zero', async () => {
    const w = world()
    const t = await launch(w)
    await open(t)
    await runOntoFloor(t, w)
    const start = starts(t)
    const plunge = LINES.findIndex((l) => l.startsWith('G1 Z-3')) + 1
    const at = async () => {
      const { r, low } = await start({ file: FILE, fromLine: plunge })
      expect(r.over()).toBe(false)
      expect(t.status().job).toMatchObject({ phase: 'toolChange', zUnset: 'start' })
      expect(low, 'only lifted').toBeGreaterThan(TOP)
      expectErrCode(await t.run('run.job.continue', {}, ui), 'run.state')
      return r
    }
    const stopped = await at()
    await stop(t, stopped.jobId)
    // the resume of that one: the same start
    const again = await at()
    await zeroAt(t, TOP)
    expectOk(await t.run('run.job.continue', {}, ui))
    expect(await waitFor(() => t.status().job?.toolChange?.n === 2)).toBe(true)
    expect(t.status().zeroLevel).toBeUndefined()
    await stop(t, again.jobId)
  })

  it('a quick cut: refused on the floor, cuts from the stock top', async () => {
    const w = world()
    const t = await launch(w)
    await open(t)
    await runOntoFloor(t, w)
    const cut = async () => {
      const { jobId } = expectOk(
        await t.run('run.quickCut.start', { cut: DRILL, stockThickness: 10 }, ui),
      ) as { jobId: string }
      return t.d.job(jobId).unwrap().result
    }
    expect(expectErrCode(await cut(), 'run.state').issues[0]).toMatchObject({
      rule: 'zeroLevelOther',
      params: { on: FLOOR_NAME, needed: NEEDS },
    })
    await zeroAt(t, TOP)
    expectOk(await cut())
  })

  it('a plan again whose tool is still in the spindle, whole and from an operation', async () => {
    const t = await part()
    await connect(t, 'serial')
    expectOk(await run(t))
    const start = starts(t)
    const op = t.s.plan(t.planId).setups.at(-1)!.operations[0]!.id
    const both = [{}, { from: op, keepTool: true }]
    // the zero is on the stock top: they start at once and run
    for (const args of both) {
      const { r } = await start({ ...args, piece: 'new' })
      // the hand-switched spindle's pause, no wait for the tool
      expect(t.status().job?.phase, JSON.stringify(args)).toBe('programPause')
      expectOk(await finish(t, r))
    }
    // DF1572: the check gives what the host goes by
    const needed = async () =>
      (
        expectOk(await t.run('run.job.check', { planId: t.planId, piece: 'new' }, ui)) as {
          zeroNeeded?: NeededZero
        }
      ).zeroNeeded
    expect(startZeroOther(await needed(), t.status())).toBeUndefined()
    // the zero a later tool left on a floor
    const records = [{ workZeroZ: t.status().workZero[2], level: FLOOR }]
    const kept = { kind: 'keptZeroLevel', records, lost: false }
    expectOk(await t.client.machine(kept as never))
    expect(startZeroOther(await needed(), t.status())).toMatchObject({
      refused: true,
      other: { level: FLOOR, needed: 0 },
    })
    for (const args of both) {
      const { r, moved } = await start({ ...args, piece: 'new' })
      const e = expectErrCode(await r.result, 'run.state')
      expect(e.issues[0]).toMatchObject({
        rule: 'zeroLevelOther',
        params: { deeper: 3, on: 'a surface 3.00 mm below the stock top', needed: NEEDS },
      })
      expect(moved).toBe(false)
    }
    // DF1570: at a wait for that same tool its zero is certainly wrong, whatever is said
    const { r } = await start({ toolChangeFirst: true, piece: 'new' })
    const zeroOther = { level: FLOOR, needed: 0, neededSurface: NEEDS, sameTool: true }
    expect(t.status().job).toMatchObject({ phase: 'toolChange', zUnset: 'start', zeroOther })
    const zAnyway = { level: FLOOR, needed: 0 }
    const said = await t.run('run.job.continue', { zIsRight: true, zAnyway }, ui)
    expect(expectErrCode(said, 'run.state').issues[0]?.rule).toBe('zeroLevelOther')
    await zeroAt(t, t.status().workZero[2] - FLOOR)
    expect(t.status().job?.zeroOther).toBeUndefined()
    expectOk(await finish(t, r))
  })

  it('at a wait with a zero not known: right only by a word that says so (DF1570)', async () => {
    const w = { ...world(), lost: true as const }
    const t = await launch(w)
    await open(t)
    const plunge = LINES.findIndex((l) => l.startsWith('G1 Z-3')) + 1
    const { r } = await starts(t)({ file: FILE, fromLine: plunge })
    const zeroOther = { needed: 0, neededSurface: NEEDS }
    expect(t.status().job).toMatchObject({ phase: 'toolChange', zeroOther })
    const say = (args: object) => t.run('run.job.continue', { zIsRight: true, ...args }, ui)
    expect(expectErrCode(await say({}), 'run.state').issues[0]?.rule).toBe('zAnyway')
    expectErrCode(await say({ zAnyway: { level: 0, needed: 0 } }), 'run.state')
    expectOk(await say({ zAnyway: { needed: 0 } }))
    expect(await waitFor(() => t.status().job?.toolChange?.n === 2)).toBe(true)
    expect(t.status().zeroLevelUnknown, 'now it was said').toBeUndefined()
    await stop(t, r.jobId)
  })

  it('what a start needs: the surface of its first tool, when it does not wait for it', () => {
    const floor = '(Z0 for tool 1: Pocket 1 floor, 3.00 below the stock top)'
    const marker = '(DFYOM TOOL CHANGE 1: Flat 6)'
    const on = (...lines: string[]) => startZero({ lines: ['G21', ...lines, 'G0 Z10'] })
    expect(on()).toBeUndefined()
    expect(on(marker, 'M0 ;Install T1')).toBeUndefined()
    expect(on(marker)).toEqual({ level: 0, surface: NEEDS })
    expect(on('(Tilt: Bevel, 15 deg about the front edge)', marker)).toEqual({
      level: 0,
      surface: 'the plane',
    })
    // DF1573: a floor of a tilted setup lies below its plane
    expect(on('(Tilt: Bevel, 15 deg about the front edge)', floor, marker)).toEqual({
      level: FLOOR,
      surface: 'Pocket 1 floor, 3.00 below the plane',
    })
    const same = on(floor, marker)
    expect(same).toEqual({ level: FLOOR, surface: FLOOR_NAME })
    // the same surface, a higher one (nothing gets deeper), a lower one
    for (const zeroLevel of [FLOOR, 0]) expectOk(zeroRightFor(same, { zeroLevel }, 'test'))
    expectErrCode(zeroRightFor(same, { zeroLevel: FLOOR - 1 }, 'test'), 'run.state')
    expectOk(zeroRightFor(undefined, { zeroLevelUnknown: true }, 'test'))
    // DF1572: what the pre-flight shows is refused exactly where the host refuses
    expect(startZeroOther(undefined, { zeroLevelUnknown: true })).toBeUndefined()
    for (const needed of [on(marker), same])
      for (const now of [
        {},
        ...[0, FLOOR, FLOOR - 1].map((zeroLevel) => ({ zeroLevel })),
        { zeroLevelUnknown: true as const },
      ])
        expect(startZeroOther(needed, now)?.refused ?? false).toBe(
          zeroRightFor(needed, now, 'test').isErr(),
        )
    expect(startZeroOther(same, {})).toMatchObject({ refused: false, other: { level: 0 } })
  })

  it('a console line: a zero at the tool is on the stock top, a typed number on no known surface', async () => {
    const w = world()
    const t = await launch(w)
    await open(t)
    await runOntoFloor(t, w)
    /** Refused first, naming what the line does; then confirmed. */
    const send = async (line: string) => {
      const e = expectErrCode(await t.run('run.console.send', { line }, ui), 'run.state')
      const effects = e.frames[0]?.data?.['effects']
      expectOk(await t.run('run.console.send', { line, effects }, ui))
    }
    await send('G10 L2 P1 Z-40')
    expect(await waitFor(() => t.status().zeroLevelUnknown === true)).toBe(true)
    expect(t.status().workZero[2]).toBe(-40)
    await send(`G10 L20 P1 Z${t.status().mpos[2] - TOP}`)
    expect(await waitFor(() => t.status().zeroLevelUnknown === undefined)).toBe(true)
    expect(t.status().workZero[2]).toBeCloseTo(TOP, 3)
    expect(heights(t)).toEqual(FIVE)
    expect(w.disk).toMatchObject([{ workZeroZ: TOP, level: 0 }])
  })

  it('a machine it knows nothing about: Z0 is the stock top, as before', async () => {
    const w = world()
    const t = await launch(w)
    await open(t)
    expect(t.status().zeroLevel).toBeUndefined()
    expect(t.status().zeroLevelUnknown).toBeUndefined()
    expect(heights(t)).toEqual(FIVE)
    expect(w.disk).toMatchObject([{ workZeroZ: t.status().workZero[2], level: 0 }])
  })
})

// @module-tag heavy
// Over the point: Spindle | Beam, and Zero at beam (DF1230 LS2) on an emulated controller behind a
// loopback serial line. The signs in a closed loop: a wrong stored offset, the beam put on a spot,
// the zero set there, then the real program of a setup that mills and marks: the beam's strokes lie
// where the design says, the milled pocket is off by the offset's error. Then the ways a move is
// refused or stopped. Spec: docs/modes/run-laser.md#over-the-point
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { len } from '../../library/library.fixture'
import { laserPlan, plateEtch, type LaserPlan } from '../../plan/laser-marks.fixture'
import { createInProcessWorkers } from '../../commands/jobs'
import { beamOf } from '../../post/laser-check.fixture'
import { exportPlan } from '../../post/plan-export'
import { createToolpathCache } from '../../toolpath/cache'
import type { EmulatorOptions } from '../grbl/emulator/emulator'
import type { MotionSegment } from '../grbl/emulator/motion-tap'
import type { Vec3 } from '../goto'
import {
  aimAfter,
  aimMove,
  beamAt,
  beamZeroValues,
  SPINDLE_AIM,
  type LaserAim,
  type LaserSide,
  type XY,
} from '../laser-aim'
import { laserStretches, laserWay, movesOf } from '../laser-stretch'
import type { LaserMove } from './protocol'
import type { AppResult } from '../../../shared/result'
import { burns, rig, rule, SETTINGS, waitFor } from './laser-steps.fixture'

/** Where the beam really is, and what the library says: off by `ERROR` (stored − true). */
const TRUTH: XY = [0, -42.5]
const ERROR: XY = [1.5, -2]
const STORED: XY = [TRUTH[0] + ERROR[0], TRUTH[1] + ERROR[1]]
const FEED = { xy: 3000, z: 600 }
const SPINDLE = [24000, 2400, 0]

/** On a machine of 800 × 600 × 100 mm, the spindle over [-300, -300, -60], Z0 set there. */
async function open(timeScale = 60, emulator: EmulatorOptions = {}, at: XY = STORED) {
  const offset = { x: len(String(at[0])), y: len(String(at[1])) }
  const t = await rig(
    timeScale,
    { settings: { ...SETTINGS, 130: 800, 131: 600, 132: 100 }, ...emulator },
    { offset },
  )
  const { client } = t
  await t.jog([-240, -250, -30])
  expectOk(await client.machine({ kind: 'setWorkZero', axes: ['x', 'y', 'z'] }))
  let seen = t.port().written.length
  /** The lines (no real-time bytes) written since the last call. */
  const sent = () => {
    const bytes = t.port().written.slice(seen)
    seen += bytes.length
    const text = String.fromCharCode(...bytes.filter((b) => b < 0x80 && b !== 0x18))
    return text.replace(/[?!~]/g, '').split('\n').filter(Boolean)
  }
  let aim: LaserAim = SPINDLE_AIM
  const plan = (to: LaserSide) => {
    const s = client.status()
    return expectOk(
      aimMove({
        aim,
        to,
        offset: s.laser!.offset!,
        from: s.mpos,
        wco: s.workZero,
        envelope: s.envelope,
      }),
    )
  }
  const send = (from: Vec3, steps: readonly { to: Vec3 }[]) =>
    client.machine({
      kind: 'laserMove',
      from: [...from],
      steps: steps.map((s, i) => ({
        to: [...s.to],
        feed: i === 0 && steps.length > 1 ? FEED.z : FEED.xy,
      })),
    } as never)
  /** As the window does it: plan, move, then the side from where the machine stands. */
  const over = async (to: LaserSide) => {
    const from = client.status().mpos
    const move = plan(to)
    if (move === undefined) return aim
    const r = expectOk(await send(from, move.steps)) as { at?: Vec3 }
    aim = aimAfter(aim, move, from, r.at)
    return aim
  }
  /** Starts it without waiting for its end. */
  const begin = (to: LaserSide) => {
    const from = client.status().mpos
    const move = plan(to)!
    return { move, from, end: send(from, move.steps) }
  }
  t.tap.length = 0
  return { ...t, sent, over, begin, send, plan, aim: () => aim }
}
type T = Awaited<ReturnType<typeof open>>

/** The program of a setup that mills a pocket and marks a line, from the laser offset `at`. */
async function etchLines(at: XY): Promise<readonly string[]> {
  const offset = { x: len(String(at[0])), y: len(String(at[1])) }
  const p = await plateEtch({ after: true, keep: true, laser: { offset }, stickout: '45' })
  return linesOf(p, p.etchId)
}

/** A plan's cross marks at the corners of a part of 100 × 60 mm: a rectangle that has an area. */
async function crossLines(at: XY): Promise<readonly string[]> {
  const offset = { x: len(String(at[0])), y: len(String(at[1])) }
  const p = await laserPlan({ laser: { offset } })
  return linesOf(p, p.setupId)
}

async function linesOf(p: Pick<LaserPlan, 's' | 'planId'>, setupId: string) {
  const services = { workers: createInProcessWorkers(), toolpaths: createToolpathCache() }
  return expectOk(await exportPlan(p.s.d.doc, p.planId, services as never, { setupId })).lines
}

/** Starts the program and goes on until it waits for the head change. */
async function runToConfirm(t: T, lines: readonly string[]) {
  const run = expectOk(await t.start(lines))
  // the M0 waits for the spindle speed set by hand
  const ready = () => t.head()?.stage === 'confirm' || run.result !== undefined
  const pause = () => t.client.status().job?.pause
  for (let n = 1; n < 9 && !ready(); n++) {
    expect(await waitFor(() => ready() || pause() === n)).toBe(true)
    if (!ready()) expectOk(await t.client.controlJob('job', 'continue', { pause: n }))
  }
  expect(run.result).toBeUndefined()
  return run
}

const partOf = (lines: readonly string[]) => expectOk(laserStretches(lines)).at(-1)!

/** Frame or Focus check before a run, as the window and main do it (LS3). */
function partMove(t: T, lines: readonly string[], step: 'frame' | 'focus') {
  const part = partOf(lines)
  const { mpos, workZero } = t.client.status()
  const way = laserWay(step, { ...part, first: part.first?.at }, mpos, workZero)!
  const floor = {
    workZero,
    travelZ: part.travelZ!,
    ...(step === 'focus' ? { focusZ: part.focusZ! } : {}),
  }
  return { from: mpos, steps: movesOf(way, mpos).map((to) => ({ to, feed: FEED.xy })), floor }
}
type PartMove = ReturnType<typeof partMove>
const sendPart = (t: T, move: PartMove) =>
  t.client.machine({ kind: 'laserMove', ...move } as never) as Promise<AppResult<LaserMove>>
const showPart = (t: T, lines: readonly string[], step: 'frame' | 'focus') =>
  sendPart(t, partMove(t, lines, step))

/** Where the machine's moves ended (MPos). */
const ends = (tap: readonly MotionSegment[]) =>
  tap
    .filter((s) => !s.partial)
    .map((s) => s.to.map((v) => Number(v.toFixed(2))))
    .filter((v, i, all) => String(v) !== String(all[i - 1]))

const xy = (v: readonly number[]) => [v[0]!, v[1]!].map((n) => Number(n.toFixed(2)))
const G54 = (t: { client: { status(): { workZero: Vec3 } } }) => t.client.status().workZero

describe('the signs, in a closed loop', () => {
  it('zeroed at the beam with a wrong offset: the marks are right, the milled cut is off by the error', async () => {
    const t = await open()
    const z0 = G54(t)[2]
    // the operator: spindle over the spot, Beam, then jogs until the cross burns on the spot
    const spot = xy(t.client.status().mpos)
    expect(await t.over('beam')).toEqual({ at: 'beam', offset: STORED })
    const beam = () => beamAt(t.client.status().mpos, TRUTH)
    expect(xy(beam())).toEqual([spot[0]! - ERROR[0], spot[1]! - ERROR[1]])
    await t.jog([ERROR[0], ERROR[1], 0])
    expect(xy(beam())).toEqual(spot)
    const [x, y] = beamZeroValues(STORED)
    expectOk(await t.client.machine({ kind: 'setWorkZero', axes: ['x', 'y'], values: [x, y, 0] }))
    expect(G54(t)[2]).toBe(z0)

    // the program of a setup that mills a pocket and marks a line, from the stored offset
    const lines = await etchLines(STORED)
    expect(beamOf(lines).strokes.length).toBeGreaterThan(0)
    // LS3: Frame before the run
    t.tap.length = 0
    expect(expectOk(await showPart(t, lines, 'frame')).arrived).toBe(true)
    const frame = [...t.tap]
    const run = await runToConfirm(t, lines)
    const milled = t.tap.filter((s) => s.kind === 'feed' && s.to[2] < z0 - 1)
    t.tap.length = 0
    expectOk(await t.go(1, { powerOff: true }))
    expect(await waitFor(() => t.head()?.stage === 'laser')).toBe(true)
    expectOk(await t.go(1, { start: true }))
    await t.finish()
    expectOk(await run.ended)

    const box = (tap: readonly MotionSegment[], add: XY) => {
      const all = tap.flatMap((s) => [s.from, s.to]).map((v) => beamAt(v, add))
      const of = (i: 0 | 1) => all.map((v) => v[i] - spot[i]!)
      return [0, 1].map((i) => [Math.min(...of(i as 0)), Math.max(...of(i as 0))])
    }
    // the real beam from the spot: the design's line, (20, 30) to (80, 30)
    const marks = box(burns(t.tap), TRUTH)
    expect(marks[0]![0]).toBeCloseTo(20, 1)
    expect(marks[0]![1]).toBeCloseTo(80, 1)
    expect(marks[1]![0]).toBeCloseTo(30, 1)
    expect(marks[1]![1]).toBeCloseTo(30, 1)
    // and Frame went around just these, the stored offset wrong as it is: along the line and back
    const framed = ends(frame)
      .slice(-3)
      .map((v) => beamAt(v, TRUTH))
    for (const i of [0, 1] as const) {
      const of = framed.map((v) => v[i] - spot[i]!)
      expect(Math.min(...of)).toBeCloseTo(marks[i]![0]!, 1)
      expect(Math.max(...of)).toBeCloseTo(marks[i]![1]!, 1)
    }
    // the pocket's centre, (50, 15) in the design: off by stored − true
    const pocket = box(milled, [0, 0]).map(([a, b]) => (a! + b!) / 2)
    expect(pocket[0]).toBeCloseTo(50 + ERROR[0], 1)
    expect(pocket[1]).toBeCloseTo(15 + ERROR[1], 1)
  })

  it('back with Spindle: over the point the beam was put on, by the stored offset', async () => {
    const t = await open()
    const at = xy(t.client.status().mpos)
    await t.over('beam')
    await t.jog([5, 3, -2])
    expect(await t.over('spindle')).toEqual(SPINDLE_AIM)
    expect(xy(t.client.status().mpos)).toEqual([at[0]! + 5, at[1]! + 3])
  })
})

const JOG = /^\$J=/

describe('the move', () => {
  it('proves the output off, goes up, then across, stays up; the same side again sends nothing', async () => {
    const t = await open()
    // a modal M3 of a pendant without a speed: no report shows it
    t.port().pendant('M3 S0')
    const from = t.client.status().mpos
    t.sent()
    await t.over('beam')
    const lines = t.sent()
    const first = lines.findIndex((l) => JOG.test(l))
    expect(lines.filter((l) => JOG.test(l))).toHaveLength(2)
    expect(lines.slice(0, first)).toEqual(expect.arrayContaining(['M5 S0', '$G']))
    expect(lines.indexOf('M5 S0')).toBeLessThan(lines.lastIndexOf('$G', first))
    // spindle mode stays, and no setting is written
    expect(lines.filter((l) => /^\$\d+=/.test(l))).toEqual([])
    expect(t.eeprom()).toEqual(SPINDLE)

    const up = t.tap.filter((s) => s.to[2] !== s.from[2])
    const across = t.tap.filter((s) => s.to[0] !== s.from[0] || s.to[1] !== s.from[1])
    expect(up.length).toBeGreaterThan(0)
    expect(up.every((s) => s.to[2] > s.from[2])).toBe(true)
    expect(t.tap.lastIndexOf(up.at(-1)!)).toBeLessThan(t.tap.indexOf(across[0]!))
    // 5 mm over the stock top, and no way down
    expect(t.client.status().mpos[2]).toBeCloseTo(from[2] + 5)

    t.tap.length = 0
    const at = t.client.status().mpos
    expect(await t.over('beam')).toEqual({ at: 'beam', offset: STORED })
    expect(t.sent().filter((l) => JOG.test(l))).toEqual([])
    expect(t.client.status().mpos).toEqual(at)
  })

  it('stopped while it goes up: the side it had; stopped on the way: neither, and either finishes', async () => {
    const t = await open()
    const point = xy(t.client.status().mpos)
    t.port().setTimeScale(1)
    const lift = t.begin('beam')
    expect(await waitFor(() => t.tap.length > 0 || t.client.status().state === 'Jog')).toBe(true)
    expectOk(await t.client.machine({ kind: 'jogCancel' }))
    const a = expectOk(await lift.end) as { at?: Vec3 }
    expect(a.at).toEqual(t.client.status().mpos)
    expect(xy(a.at!)).toEqual(point)
    expect(aimAfter(SPINDLE_AIM, lift.move, lift.from, a.at)).toEqual(SPINDLE_AIM)
    // nothing runs on after the stop
    await new Promise((r) => setTimeout(r, 100))
    expect(t.client.status().mpos).toEqual(a.at)

    t.port().setTimeScale(5)
    const way = t.begin('beam')
    expect(await waitFor(() => t.client.status().mpos[1] > point[1]! + 5)).toBe(true)
    expectOk(await t.client.machine({ kind: 'jogCancel' }))
    const b = expectOk(await way.end) as { at?: Vec3 }
    expect(b.at![1]).toBeLessThan(way.move.target[1] - 1)
    const between = aimAfter(SPINDLE_AIM, way.move, way.from, b.at)
    expect(between).toEqual({ at: 'between', point })
    // from there both sides go for the same point
    const s = t.client.status()
    for (const to of ['beam', 'spindle'] as const) {
      const m = expectOk(
        aimMove({
          aim: between,
          to,
          offset: STORED,
          from: s.mpos,
          wco: s.workZero,
          envelope: s.envelope,
        }),
      )!
      expect(xy(m.target)).toEqual(
        to === 'spindle' ? point : [point[0]! - STORED[0], point[1]! - STORED[1]],
      )
    }
  })

  it('an alarm on the way: refused with data.moved, or no place; never an arrival', async () => {
    const t = await open()
    t.port().setTimeScale(2)
    const { move, from, end } = t.begin('beam')
    expect(await waitFor(() => t.client.status().state === 'Jog')).toBe(true)
    expectOk(await t.client.machine({ kind: 'reset' }))
    const r = await end
    const at = r.isOk() ? (r.unwrap() as { at?: Vec3 }).at : undefined
    if (r.isErr()) expect(r.unwrapErr().frames.some((f) => f.data?.['moved'] === true)).toBe(true)
    expect(aimAfter(SPINDLE_AIM, move, from, at).at).not.toBe('beam')
  })
})

describe('refused, and nothing has moved', () => {
  const nothing = async (t: Awaited<ReturnType<typeof open>>, what: string, from?: Vec3) => {
    const s = t.client.status()
    t.tap.length = 0
    t.sent()
    const steps = [{ to: [s.mpos[0], s.mpos[1] + 40, s.mpos[2]] as const }]
    const r = await t.send(from ?? s.mpos, steps)
    expect(r.isErr() ? (rule(r) ?? r.unwrapErr().code) : 'moved').toBe(what)
    expect(t.tap).toEqual([])
    expect(t.sent().filter((l) => JOG.test(l))).toEqual([])
  }

  it('the spindle on by a pendant or by DFYOM, not homed, moved since, a run', async () => {
    const t = await open()
    const s = t.client.status().mpos
    await nothing(t, 'positionChanged', [s[0] + 1, s[1], s[2]])
    // on a shared signal this would be a burning laser
    t.port().pendant('M3 S8000')
    await nothing(t, 'spindleOn')
    t.port().pendant('M5')
    expect(await waitFor(() => t.client.status().spindle === 0)).toBe(true)
    expectOk(await t.client.machine({ kind: 'forgetHoming' }))
    await nothing(t, 'notHomed')
    expectOk(await t.client.machine({ kind: 'home' }))
    expectOk(await t.start(['G21 G90', 'M3 S12000', 'G1 X1 F10', 'M5']))
    await nothing(t, 'run.state')
  })

  it('$G does not say M5: the output is not proven off', async () => {
    const t = await open()
    t.port().answer = (l) =>
      l === '$G' ? ['[GC:G0 G54 G17 G21 G90 G94 M3 M9 T0 F0 S0]', 'ok'] : undefined
    await nothing(t, 'laserOn')
  })

  it('laser mode', async () => {
    const t = await rig(60, { settings: { ...SETTINGS, 32: 1 } })
    const { mpos } = t.client.status()
    t.tap.length = 0
    const r = await t.client.machine({
      kind: 'laserMove',
      from: mpos,
      steps: [{ to: [mpos[0], mpos[1] + 5, mpos[2]], feed: 600 }],
    })
    expect(rule(r)).toBe('laserMode')
    expect(t.tap).toEqual([])
  })

  it('a later step outside the travel, or down: the first one is not sent either', async () => {
    const t = await open()
    const [x, y, z] = t.client.status().mpos
    t.sent()
    const far = await t.send([x, y, z], [{ to: [x, y, z + 5] }, { to: [x, 40, z + 5] }])
    expectErrCode(far, 'run.travel')
    const down = await t.send([x, y, z], [{ to: [x, y + 5, z] }, { to: [x, y + 5, z - 5] }])
    expectErrCode(down, 'input.malformed')
    expect(t.sent().filter((l) => JOG.test(l) || l.startsWith('M5'))).toEqual([])
    expect(t.client.status().mpos).toEqual([x, y, z])
  })

  it('a stop while the output is proven off: no jog is sent', async () => {
    const t = await open()
    const { end } = t.begin('beam')
    t.sent()
    void t.client.machine({ kind: 'jogCancel' })
    expectErrCode(await end, 'op.aborted')
    expect(t.sent().filter((l) => JOG.test(l))).toEqual([])
  })
})

/** docs/modes/run-laser.md#frame-and-focus-check-before-a-run */
describe('Frame and Focus check before a run (LS3)', () => {
  it.each<[string, XY]>([
    ['in Y only, negative', [0, -42.5]],
    ['in both axes', [-45, 12]],
  ])('the same corners and heights as the run’s own steps, offset %s', async (_, at) => {
    const t = await open(200, {}, at)
    const lines = await crossLines(at)
    const part = partOf(lines)
    const z0 = G54(t)
    const own = async (step: 'frame' | 'focus') => {
      t.tap.length = 0
      t.sent()
      expect(expectOk(await showPart(t, lines, step)).arrived).toBe(true)
      const sent = t.sent()
      expect(sent.indexOf('M5 S0')).toBeLessThan(sent.findIndex((l) => JOG.test(l)))
      expect(burns(t.tap)).toEqual([])
      expect(t.tap.every((s) => !s.spindleOn)).toBe(true)
      expect(t.eeprom()).toEqual(SPINDLE)
      return [...t.tap]
    }
    const frame = await own('frame')
    const focus = await own('focus')
    // the beam goes around the marks of the design, and ends where it began
    const corners = ends(frame).slice(-5)
    const beam = corners.map((v) => xy(beamAt(v, at).map((c, i) => c - z0[i]!)))
    // (the second mark lies further in, so that the board turned round shows, DF1603)
    expect(beam).toEqual([
      [10, 0],
      [80, 0],
      [80, 60],
      [10, 60],
      [10, 0],
    ])

    await runToConfirm(t, lines)
    expectOk(await t.go(1, { powerOff: true }))
    expect(await waitFor(() => t.head()?.stage === 'laser')).toBe(true)
    const theirs = async (step: 'frame' | 'focus') => {
      t.tap.length = 0
      expectOk(await t.step(step))
      expect(await t.standing()).toBe(true)
      return [...t.tap]
    }
    const runFrame = await theirs('frame')
    expect(corners).toEqual(ends(runFrame).slice(-5))
    const runFocus = await theirs('focus')
    expect(ends(focus).at(-1)).toEqual(ends(runFocus).at(-1))
    expect(ends(focus).at(-1)![2]).toBeCloseTo(z0[2] + part.focusZ!, 2)
    // Frame comes no lower than the travel height; Focus check goes below it over the mark only
    const low = (tap: readonly MotionSegment[]) => Math.min(...tap.map((s) => s.to[2]))
    expect(low(frame.slice(-3))).toBeCloseTo(z0[2] + part.travelZ!, 2)
    const mark = ends(focus).at(-1)!
    for (const s of focus)
      if (s.to[2] < z0[2] + part.travelZ! - 0.01) {
        expect(xy(s.from)).toEqual(xy(mark))
        expect(xy(s.to)).toEqual(xy(mark))
      }
  })

  it('from above: across first, then down in place; a step at a time', async () => {
    const t = await open()
    const lines = await etchLines(STORED)
    await t.jog([0, 0, 25])
    t.tap.length = 0
    for (const step of ['frame', 'focus'] as const) {
      expect(expectOk(await showPart(t, lines, step)).arrived).toBe(true)
      for (const s of t.tap) if (s.to[2] < s.from[2] - 1e-6) expect(xy(s.to)).toEqual(xy(s.from))
      await t.jog([10, 10, 15])
      t.tap.length = 0
    }
  })

  /** Refused with `what`, and no jog was sent. */
  const refused = async (t: T, move: PartMove, what: string) => {
    t.tap.length = 0
    t.sent()
    const r = await sendPart(t, move)
    expect(r.isErr() ? (rule(r) ?? r.unwrapErr().code) : 'moved').toBe(what)
    expect(t.tap).toEqual([])
    expect(t.sent().filter((l) => JOG.test(l))).toEqual([])
  }

  it('the host checks the heights itself: nothing below them, nothing down on the way', async () => {
    const t = await open()
    const lines = await etchLines(STORED)
    const frame = partMove(t, lines, 'frame')
    const focus = partMove(t, lines, 'focus')
    const lower = (m: PartMove, i: number, dz: number): PartMove => ({
      ...m,
      steps: m.steps.map((s, k) =>
        k === i ? { ...s, to: [s.to[0], s.to[1], s.to[2] - dz] as const } : s,
      ),
    })
    const last = focus.steps.length - 1
    // one corner lower; the first mark's focus passed; across lower than the travel height
    await refused(t, lower(frame, frame.steps.length - 1, 0.05), 'input.malformed')
    await refused(t, lower(focus, last, 0.05), 'input.malformed')
    await refused(t, lower(focus, 0, 1), 'input.malformed')
    // straight to the focus, without the way over the mark first
    await refused(t, { ...focus, steps: [focus.steps[last]!] }, 'input.malformed')
    // the focus is for Focus check's last step only
    await refused(
      t,
      { ...focus, steps: [...focus.steps, focus.steps[last]!, frame.steps[1]!] },
      'input.malformed',
    )
    const { focusZ: _, ...travel } = focus.floor
    await refused(t, { ...focus, floor: travel }, 'input.malformed')
    // the zero they were read with is not the controller's any more
    const [x, y, z] = focus.floor.workZero
    await refused(
      t,
      { ...focus, floor: { ...focus.floor, workZero: [x, y, z + 1] } },
      'positionChanged',
    )
  })

  it('a corner outside the travel: not even the first step', async () => {
    const t = await open()
    const lines = await etchLines(STORED)
    // the zero near the right end: the line reaches past it
    const x = t.client.status().mpos[0] + 30
    expectOk(await t.client.machine({ kind: 'setWorkZero', axes: ['x'], values: [x, 0, 0] }))
    expect(G54(t)[0]).toBe(-30)
    await refused(t, partMove(t, lines, 'frame'), 'run.travel')
  })

  it('a pendant’s spindle, not homed, a run', async () => {
    const t = await open()
    const lines = await etchLines(STORED)
    const move = partMove(t, lines, 'frame')
    t.port().pendant('M3 S8000')
    await refused(t, move, 'spindleOn')
    t.port().pendant('M5')
    expect(await waitFor(() => t.client.status().spindle === 0)).toBe(true)
    expectOk(await t.client.machine({ kind: 'forgetHoming' }))
    await refused(t, move, 'notHomed')
  })

  it('Stop on the way: it stands there, no step follows, and nothing says it arrived', async () => {
    const t = await open()
    const lines = await etchLines(STORED)
    const move = partMove(t, lines, 'focus')
    t.port().setTimeScale(3)
    t.tap.length = 0
    const end = sendPart(t, move)
    const [x, y] = move.from
    expect(
      await waitFor(
        () => Math.hypot(t.client.status().mpos[0] - x, t.client.status().mpos[1] - y) > 3,
      ),
    ).toBe(true)
    // meanwhile nothing else may move it
    expect(
      expectErrCode(await t.client.machine({ kind: 'jog', by: [1, 0, 0], feed: 600 }), 'run.busy'),
    ).toBeDefined()
    expectOk(await t.client.machine({ kind: 'jogCancel' }))
    const r = expectOk(await end)
    expect(r.arrived).toBeUndefined()
    expect(r.at).toEqual(t.client.status().mpos)
    await new Promise((f) => setTimeout(f, 150))
    expect(t.client.status().mpos).toEqual(r.at)
    expect(Math.min(...t.tap.map((s) => s.to[2]))).toBeGreaterThan(G54(t)[2] - 0.01)
    // and it can be jogged and shown again
    t.port().setTimeScale(60)
    await t.jog([1, 0, 0])
    expect(expectOk(await showPart(t, lines, 'focus')).arrived).toBe(true)
  })

  it('the connection lost on the way across: it never comes down', async () => {
    const t = await open()
    const lines = await etchLines(STORED)
    const move = partMove(t, lines, 'focus')
    t.port().setTimeScale(3)
    t.tap.length = 0
    const end = sendPart(t, move)
    const [x, y] = move.from
    expect(
      await waitFor(
        () => Math.hypot(t.client.status().mpos[0] - x, t.client.status().mpos[1] - y) > 3,
      ),
    ).toBe(true)
    t.port().unplug()
    const r = await end
    expect(r.isErr() || r.unwrap().arrived === undefined).toBe(true)
    await new Promise((f) => setTimeout(f, 300))
    // the controller ends the jog it has, dark and level
    const down = t.tap.filter((s) => s.to[2] < s.from[2] - 1e-6)
    expect(down).toEqual([])
    expect(burns(t.tap)).toEqual([])
  })
})

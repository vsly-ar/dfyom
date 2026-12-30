// DF1658: how far work area calibration drives an axis past a switch when the link or the computer
// is slow: late, lost and missing reports, a lost `ok`, a stall, a pulled cable. Through the real
// sender, on a virtual clock. Spec: docs/modes/run.md#how-far-past-a-switch-df1658
import { describe, expect, it } from 'vitest'
import { fail, Ok, type AppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { clockTimers, VirtualClock } from './clock'
import { GrblEmulator } from './grbl/emulator/emulator'
import { GrblSender, REALTIME } from './grbl/sender'
import { drive, SlowLink } from './grbl/sender.fixture'
import { VirtualGrblTransport } from './grbl/virtual-transport'
import {
  SEEK_PAST_MAX_MM,
  seekFarFeed,
  seekFeeds,
  seekLeashMm,
  type WorkAreaAxis,
} from './work-area'
import { runWorkAreaSeek, seekErrorFlags, type SeekOutcome, type SeekPort } from './work-area-seek'

/** `$25` at the fastest the fast seek takes (1000 mm/min); `accel` is `$120`. */
const settingsOf = (accel: number, mask = 0): Record<string, number> => ({
  '20': 1,
  '21': 1,
  '22': 1,
  '23': mask,
  '25': 1000,
  '27': 1,
  '110': 6000,
  '111': 6000,
  '112': 3000,
  '120': accel,
  '121': accel,
  '122': 200,
  '130': 400,
  '131': 300,
  '132': 80,
})

interface Rig {
  readonly link: SlowLink
  readonly clock: VirtualClock
  readonly emu: GrblEmulator
  /** Called every ms with where X is. */
  watch: (x: number) => void
  /** Furthest X went past its switches (mm): toward − and toward +. */
  readonly past: { min: number; max: number }
  /** The same for Y. */
  readonly pastY: { min: number; max: number }
  run(): Promise<AppResult<SeekOutcome>>
  seconds(): number
}

/** X between switches at `min` and `max` on a link with `lagMs` a round trip. */
async function rig(
  o: {
    min?: number
    max?: number
    /** Y's far switch. */
    yMin?: number
    accel?: number
    lagMs?: number
    mask?: number
    axes?: readonly WorkAreaAxis[]
  } = {},
): Promise<Rig> {
  const { min = -402, max = 0, accel = 200, lagMs = 10, mask = 0, yMin = -301, axes = ['x'] } = o
  const settings = settingsOf(accel, mask)
  const emu = expectOk(
    GrblEmulator.create({
      settings,
      homing: true,
      trace: false,
      position: [-200, -150, -40],
      limitSwitches: { x: { min, max }, y: { min: yMin, max: 0 }, z: { max: 0 } },
    }),
  )
  const clock = new VirtualClock()
  const link = new SlowLink(new VirtualGrblTransport(emu, clock), clock)
  const sender = new GrblSender(link, clock, { timers: clockTimers(clock) })
  expectOk(await drive(clock, sender.connect()))
  expectOk(await drive(clock, sender.command('$H')))
  link.lagMs = lagMs
  const past = { min: 0, max: 0 }
  const pastY = { min: 0, max: 0 }
  let started = 0
  const r: Rig = {
    link,
    clock,
    emu,
    past,
    pastY,
    watch: () => {},
    seconds: () => (clock.now() - started) / 1000,
    run: async () => {
      started = clock.now()
      let done = false
      const tick = () => {
        if (done) return
        let [x, y] = [0, 0]
        link.inner.controllerSide((e) => ([x, y] = e.status().mpos))
        pastY.min = Math.max(pastY.min, yMin - y)
        pastY.max = Math.max(pastY.max, y)
        past.min = Math.max(past.min, min - x)
        past.max = Math.max(past.max, x - max)
        r.watch(x)
        clock.schedule(clock.now() + 1, tick)
      }
      tick()
      const port: SeekPort = {
        status: async () => {
          const s = await sender.freshStatus()
          if (s === undefined) return fail('machine.connection', 'no status', { where: 'test' })
          return Ok({ state: s.state, mpos: s.mpos, ...(s.pins ? { pins: s.pins } : {}) })
        },
        command: (line) => sender.command(line, { jog: line.startsWith('$J=') }),
        jogCancel: () => sender.realtime(REALTIME.jogCancel),
        resetCritical: () => Promise.resolve(Ok(undefined)),
        onAlarm: (f) => sender.onEvent((e) => e.kind === 'alarm' && f(e.code)),
        pause: (ms) => new Promise((res) => clock.schedule(clock.now() + ms, res)),
        now: () => clock.now(),
      }
      const out = await drive(
        clock,
        runWorkAreaSeek(port, {
          axes,
          envelope: { travel: [400, 300, 80], homingMask: mask, pullOff: 1 },
          settings,
        }),
      )
      done = true
      return out
    },
  }
  return r
}

const leashes = (accel: number) => {
  const s = settingsOf(accel)
  return {
    fast: seekLeashMm(s, 0, seekFeeds(s, 0).fast),
    out: seekLeashMm(s, 0, seekFarFeed(s, 0)),
  }
}
/** GRBL reports to 0.001 mm. */
const ROUNDING = 0.002

function expectMeasured(out: AppResult<SeekOutcome>, travel: number): void {
  const x = expectOk(out).axes[0]!
  expect(x.lostSteps).toBe(false)
  expect(Math.abs(x.travel - travel)).toBeLessThan(0.21)
}

describe('how far past a switch the calibration goes (DF1658)', () => {
  it.each([
    [200, 0],
    [200, 10],
    [200, 25],
    [200, 100],
    [10, 10],
  ])('acceleration %i, round trip %i ms: measured, within the leash', async (accel, lagMs) => {
    const r = await rig({ accel, lagMs })
    expectMeasured(await r.run(), 402)
    expect(r.past.min).toBeLessThanOrEqual(leashes(accel).fast + ROUNDING)
    expect(r.past.max).toBeLessThanOrEqual(leashes(accel).fast + ROUNDING)
    expect(r.link.mostOpen).toBe(1)
  })

  it('homing toward − (the far switch at +): the same', async () => {
    const r = await rig({ mask: 1, min: -400, max: 2 })
    expectMeasured(await r.run(), 402)
    expect(Math.max(r.past.min, r.past.max)).toBeLessThanOrEqual(leashes(200).fast + ROUNDING)
  })

  it('wherever the switch closes between the ends of two jogs', async () => {
    const { fast } = leashes(200)
    for (let k = 0; k < 20; k++) {
      const min = -402 - (k * fast) / 20
      const r = await rig({ min })
      expectMeasured(await r.run(), -min)
      expect(r.past.min).toBeLessThanOrEqual(fast + ROUNDING)
    }
  })

  // the computer stands still from just before the switch closes, both ends, at the fast feed and
  // on the first seek (the switch far nearer than $130 says)
  const cases = [
    { name: 'far switch, fast feed', min: -402, end: 'min', feed: 'fast' },
    { name: 'far switch on the first seek', min: -250, end: 'min', feed: 'out' },
    { name: 'home switch again', min: -402, end: 'max', feed: 'fast' },
  ] as const
  for (const c of cases)
    it.each([150, 400, 3000, Infinity])(`${c.name}: a stall of %d ms`, async (ms) => {
      const r = await rig({ min: c.min })
      let far = false
      let stalled = false
      r.watch = (x) => {
        if (x <= c.min) far = true
        const near = c.end === 'min' ? x <= c.min + 0.5 : far && x >= -0.5
        if (stalled || !near) return
        stalled = true
        r.link.stall(ms)
      }
      const out = await r.run()
      expect(stalled).toBe(true)
      const past = c.end === 'min' ? r.past.min : r.past.max
      expect(past).toBeLessThanOrEqual(leashes(200)[c.feed] + ROUNDING)
      // a shorter one costs time only; a longer one ends the calibration
      if (ms < 1000) expectMeasured(out, -c.min)
      else expect(out.isErr()).toBe(true)
      if (ms === Infinity) expect(seekErrorFlags(out.unwrapErr()).restored).toBe(false)
    })

  it.each([
    ['the report that shows the switch', /^<Jog.*MPos:-40[2-9].*Pn:X/],
    ['a report on the way there', /^<Jog.*MPos:-2/],
    ['the report of a stop', /^<Idle.*MPos:-40[2-9]/],
  ])('%s is lost: asked again, measured', async (_, lost) => {
    const r = await rig()
    let n = 0
    r.link.keep = (l) => !(n === 0 && lost.test(l) && ++n === 1)
    expectMeasured(await r.run(), 402)
    expect(n).toBe(1)
    expect(r.past.min).toBeLessThanOrEqual(leashes(200).fast + ROUNDING)
  })

  it('the `ok` of a jog is lost (DF1660): the axis stands, then goes on', async () => {
    const r = await rig()
    let lost = false
    let x = 0
    r.watch = (at) => (x = at)
    r.link.keep = (l) => lost || l !== 'ok' || x > -100 || !(lost = true)
    expectMeasured(await r.run(), 402)
    expect(lost).toBe(true)
    expect(r.past.min).toBeLessThanOrEqual(leashes(200).fast + ROUNDING)
  })
})

describe('a far switch much nearer than $130 says (DF1681)', () => {
  // both homing directions, 250 mm between the switches where $130 says 400
  const sides = [
    { mask: 0, min: -250, max: 0 },
    { mask: 1, min: -400, max: -150 },
  ]
  for (const accel of [200, 10])
    for (const { mask, min, max } of sides)
      it.each(['nothing fails', 'a stall', 'a lost report'] as const)(
        `$120=${accel}, $23=${mask}, %s: at most 3 mm past it`,
        async (what) => {
          const r = await rig({ accel, mask, min, max })
          const near = (x: number) => (mask === 0 ? x <= min + 0.5 : x >= max - 0.5)
          let happened = 0
          if (what === 'a stall')
            r.watch = (x) => {
              if (happened === 0 && near(x)) r.link.stall(400 * ++happened)
            }
          if (what === 'a lost report')
            r.link.keep = (l) => {
              const x = /^<Jog.*MPos:([-.\d]+).*Pn:X/.exec(l)?.[1]
              return x === undefined || !near(Number(x)) || ++happened > 1
            }
          expectMeasured(await r.run(), 250)
          expect(happened > 0).toBe(what !== 'nothing fails')
          const [far, home] = mask === 0 ? [r.past.min, r.past.max] : [r.past.max, r.past.min]
          expect(far).toBeGreaterThan(0.5)
          expect(far).toBeLessThanOrEqual(SEEK_PAST_MAX_MM + ROUNDING)
          expect(home).toBeLessThan(0.2)
          expect(r.seconds()).toBeLessThan(accel === 200 ? 30 : 75)
        },
      )

  it.each([200, 10])('$12n=%i: Y met while X goes home at its rapid', async (accel) => {
    const r = await rig({ accel, yMin: -120, axes: ['x', 'y'] })
    const { axes } = expectOk(await r.run())
    expect(axes[1]!.travel).toBeCloseTo(120, 0)
    expect(axes.some((a) => a.lostSteps)).toBe(false)
    expect(r.past.min).toBeLessThanOrEqual(SEEK_PAST_MAX_MM + ROUNDING)
    expect(r.pastY.min).toBeLessThanOrEqual(SEEK_PAST_MAX_MM + ROUNDING)
  })

  it('an axis too slow to stop within 3 mm: 100 mm/min, past it by that leash, measured', async () => {
    const r = await rig({ accel: 0.3, min: -250 })
    expectMeasured(await r.run(), 250)
    expect(r.past.min).toBeLessThanOrEqual(leashes(0.3).out + ROUNDING)
    expect(leashes(0.3).out).toBeCloseTo(4.8, 1)
  })
})

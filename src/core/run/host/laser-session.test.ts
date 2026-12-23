// @module-tag heavy
// The Laser tab's session (DF1230 LS1) on an emulated controller behind a loopback serial line:
// test fires without a run, and every way the beam could stay on that the design names. The motion
// tap says when the beam was on, the emulator whether the output still is.
// Spec: docs/modes/run-laser.md#how-the-beam-could-be-on
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { testFireLines } from '../laser-stretch'
import type { MotionSegment } from '../grbl/emulator/motion-tap'
import type { TimeScale } from '../clock'
import type { EmulatorOptions } from '../grbl/emulator/emulator'
import { burns, length, rig, rule, session, SETTINGS, waitFor } from './laser-steps.fixture'

const FIRE = { power: 0.5, feed: 600 }
/** 8 s of burn: time to interrupt it. */
const SLOW = { power: 0.5, feed: 30 }
const SPINDLE = [24000, 2400, 0]

/** Waiting in the laser stage, the controller's clock then at `timeScale`. */
async function open(timeScale: TimeScale = 60, emulator: EmulatorOptions = {}) {
  const t = await rig(60, emulator)
  const run = await t.switched(session(), 'fire')
  t.port().setTimeScale(timeScale)
  const output = () => t.port().emulator.status().spindleSpeed
  /** The output is off and stays off with nothing sent. */
  const dark = async () => {
    expect(await waitFor(() => output() === 0)).toBe(true)
    const n = t.tap.length
    await new Promise((r) => setTimeout(r, 60))
    expect(burns(t.tap.slice(n))).toEqual([])
    expect(output()).toBe(0)
  }
  const burning = () => waitFor(() => output() > 0)
  const powered = () => waitFor(() => t.head()?.stage === 'power')
  return { ...t, run, output, dark, burning, powered }
}
/** One cross, no stroke longer than it is, only in feed moves. */
const oneCross = (tap: readonly MotionSegment[]) => {
  expect(burns(tap).every((s) => s.kind === 'feed')).toBe(true)
  expect(length(burns(tap))).toBeCloseTo(4)
}

describe('a session', () => {
  it('fires, jogs, fires and finishes; nothing moves at Start and at Finish', async () => {
    const t = await rig()
    const at = t.client.status().mpos
    const run = await t.switched(session(), 'fire')
    expect(t.client.status().mpos).toEqual(at)
    expect(t.steps()).toEqual({ frame: false, focus: false, testFire: true, test: 'fire' })
    expect(t.eeprom()).toEqual([1000, 0, 1])
    expect(t.records).toHaveLength(1)
    expectOk(await t.step('testFire', FIRE))
    oneCross(t.tap)
    expect(burns(t.tap).every((s) => s.laser!.s === 500)).toBe(true)
    t.tap.length = 0
    await t.jog([5, 3, 1])
    expect(burns(t.tap)).toEqual([])
    t.tap.length = 0
    expectOk(await t.step('testFire', FIRE))
    oneCross(t.tap)
    await t.idle()
    const there = t.client.status().mpos
    t.tap.length = 0
    expectOk(await t.go(1, { start: true }))
    expect(await waitFor(() => t.head()?.stage === 'power')).toBe(true)
    // the spindle's settings are back before anything is asked
    expect(t.eeprom()).toEqual(SPINDLE)
    expect(rule(await t.go(2, {}))).toBe('powerOff')
    expectOk(await t.go(2, { powerOff: true }))
    expectOk(await run.ended)
    expect(t.tap).toEqual([])
    expect(t.client.status().mpos).toEqual(there)
    expect(t.records).toEqual([])
  })

  it('takes the window’s power inside the laser’s range, and nothing a program would say', async () => {
    const t = await open()
    expect(rule(await t.step('testFire'))).toBe('laserCalibration')
    expect(rule(await t.step('testFire', { power: 0.0001, feed: 600 }))).toBe('laserRange')
    expect(rule(await t.step('testFire', { power: 0.5, feed: 20 }))).toBe('testFireTooLong')
    expect(rule(await t.step('measure'))).toBe('laserCalibration')
    expect(rule(await t.step('focusHere'))).toBe('laserCalibration')
    expect(rule(await t.step('frame'))).toBe('laserSteps')
    expect(rule(await t.step('focus'))).toBe('laserSteps')
    expect(t.tap).toEqual([])
  })
})

describe('no tick, no beam', () => {
  it('without the safety list nothing starts, without the supply tick nothing is written', async () => {
    const t = await rig()
    expect(rule(await t.start(session(), false, 'fire'))).toBe('laserSafety')
    expectOk(await t.start(session(), true, 'fire'))
    expect(await waitFor(() => t.head()?.stage === 'confirm')).toBe(true)
    expect(rule(await t.go(1, {}))).toBe('powerOff')
    expect(rule(await t.go(1, { powerOff: true, start: true }))).toBe('laserStart')
    expect(rule(await t.step('testFire', FIRE))).toBe('notWaiting')
    expect(t.eeprom()).toEqual(SPINDLE)
    expect(t.tap).toEqual([])
  })

  it('double clicks: one switch, one cross, one way back', async () => {
    const t = await rig()
    const run = expectOk(await t.start(session(), true, 'fire'))
    expect(await waitFor(() => t.head()?.stage === 'confirm')).toBe(true)
    const twice = await Promise.all([t.go(1, { powerOff: true }), t.go(1, { powerOff: true })])
    expect(twice.filter((r) => r.isOk())).toHaveLength(1)
    expect(await waitFor(() => t.head()?.stage === 'laser')).toBe(true)
    t.tap.length = 0
    const shots = await Promise.all([t.step('testFire', FIRE), t.step('testFire', FIRE)])
    expect(shots.map((r) => (r.isOk() ? 'fired' : rule(r)))).toEqual(['fired', 'laserBusy'])
    oneCross(t.tap)
    // Finish while a shot burns waits for its end
    const shot = t.step('testFire', FIRE)
    expect(rule(await t.go(1, { start: true }))).toBe('laserBusy')
    expectOk(await shot)
    const ends = await Promise.all([t.go(1, { start: true }), t.go(1, { start: true })])
    expect(ends.some((r) => r.isOk())).toBe(true)
    await t.finish()
    expectOk(await run.ended)
    expect(t.eeprom()).toEqual(SPINDLE)
  })
})

describe('a shot that is interrupted ends dark, with the spindle’s settings back', () => {
  it.each(['stop', 'hold'] as const)('by %s', async (how) => {
    const t = await open(2)
    const shot = t.step('testFire', SLOW)
    expect(await t.burning()).toBe(true)
    expectOk(await t.client.controlJob('job', how))
    expectErrCode(await t.run.ended, 'op.aborted')
    expect((await shot).isErr()).toBe(true)
    expect(length(burns(t.tap))).toBeLessThan(2)
    await t.dark()
    expect(t.eeprom()).toEqual(SPINDLE)
    expect(t.records).toEqual([])
  })

  it('by an alarm (a hard limit)', async () => {
    const t = await open(2, { settings: { ...SETTINGS, 21: 1 } })
    const shot = t.step('testFire', SLOW)
    expect(await t.burning()).toBe(true)
    t.port().limitPin('x', true)
    expectErrCode(await t.run.ended, 'machine.alarm')
    expect((await shot).isErr()).toBe(true)
    await t.dark()
    expect(t.eeprom()).toEqual(SPINDLE)
  })

  it('by the machine’s own hold button: dark while it holds, and Stop ends it', async () => {
    const t = await open(2)
    const shot = t.step('testFire', SLOW)
    expect(await t.burning()).toBe(true)
    t.port().press('feedHold')
    expect(await waitFor(() => t.client.status().state === 'Hold:0')).toBe(true)
    await t.dark()
    expectOk(await t.client.controlJob('job', 'stop'))
    expect((await shot).isErr()).toBe(true)
    expectErrCode(await t.run.ended, 'op.aborted')
    await t.dark()
    expect(t.eeprom()).toEqual(SPINDLE)
  })

  it('by quitting the app', async () => {
    const t = await open(2)
    void t.step('testFire', SLOW)
    expect(await t.burning()).toBe(true)
    await t.client.shutdown(10_000)
    expect(length(burns(t.tap))).toBeLessThan(2)
    expect(t.output()).toBe(0)
    expect(t.eeprom()).toEqual(SPINDLE)
  })

  it('by a lost connection: the controller ends the cross alone; the next connect restores', async () => {
    const t = await open(20)
    void t.step('testFire', SLOW)
    expect(await t.burning()).toBe(true)
    t.port().unplug()
    expectErrCode(await t.run.ended, 'machine.connection')
    // it has the whole cross and runs on without anybody
    t.port().emulator.advance(20_000)
    expect(t.port().emulator.status().state).toBe('Idle')
    await t.dark()
    expect(length(burns(t.tap))).toBeCloseTo(4)
    expect(t.records).toHaveLength(1)
    t.port().replug()
    expect((await t.connect()).headRestored).toEqual(['$32=0', '$30=24000', '$31=2400'])
    expect(t.eeprom()).toEqual(SPINDLE)
    expect(await waitFor(() => t.records.length === 0)).toBe(true)
  })
})

describe('the cable fails after any byte of the cross', () => {
  const text = testFireLines({
    n: 1,
    from: 0,
    to: 0,
    metric: true,
    feed: 0,
    first: { at: [0, 0], s: 500, feed: 600 },
  })
    .map((l) => `${l}\n`)
    .join('')

  it('the beam is dark at the end, whatever the controller got', async () => {
    // inside GRBL's receive buffer: all of it is there before the first stroke
    expect(text.length).toBeLessThan(100)
    const cut = async (bytes: number) => {
      const t = await open()
      const { port } = t
      // from the cross's first byte on
      port().cutAtLine('G91G21G94', bytes)
      expect((await t.step('testFire', FIRE)).isErr()).toBe(true)
      expectErrCode(await t.run.ended, 'machine.connection')
      port().emulator.advance(5000)
      expect(port().emulator.status().state).toBe('Idle')
      const n = t.tap.length
      port().emulator.advance(5000)
      return {
        output: t.output(),
        after: burns(t.tap.slice(n)).length,
        burnt: length(burns(t.tap)),
        feed: burns(t.tap).every((s) => s.kind === 'feed'),
        record: t.records.length,
      }
    }
    const strokes: number[] = []
    for (let from = 1; from < text.length; from += 16) {
      const batch = Array.from({ length: Math.min(16, text.length - from) }, (_, i) => from + i)
      const ends = await Promise.all(batch.map(cut))
      for (const [i, e] of ends.entries()) {
        expect({ bytes: batch[i], ...e }).toMatchObject({
          output: 0,
          after: 0,
          feed: true,
          record: 1,
        })
        expect(e.burnt).toBeLessThan(4.01)
        strokes.push(Math.round(e.burnt))
      }
    }
    // cut before, between and after the two strokes
    expect(new Set(strokes)).toEqual(new Set([0, 2, 4]))
  }, 120_000)
})

describe('a controller that lies', () => {
  it.each([
    ['takes no laser mode', '$32=1', ['ok']],
    ['refuses its range', '$30=1000', ['error:9']],
  ])('%s: no shot is possible, the spindle’s settings are back', async (_n, line, answer) => {
    const t = await rig()
    const run = expectOk(await t.start(session(), true, 'fire'))
    expect(await waitFor(() => t.head()?.stage === 'confirm')).toBe(true)
    t.port().answer = (l) => (l === line ? answer : undefined)
    expectErrCode(await t.go(1, { powerOff: true }), 'run.settings')
    expect((await t.step('testFire', FIRE)).isErr()).toBe(true)
    expectErrCode(await run.ended, 'run.settings')
    expect(t.eeprom()).toEqual(SPINDLE)
    expect(burns(t.tap)).toEqual([])
  })

  it('does not say M5 after a shot: the session ends by a reset', async () => {
    const t = await open()
    let shot = false
    t.port().answer = (l) => {
      if (l.startsWith('G1Y')) shot = true
      return l === '$G' && shot ? ['[GC:G1 G54 G17 G21 G90 G94 M4 M9 T0 F0 S500]', 'ok'] : undefined
    }
    expect(rule(await t.step('testFire', FIRE))).toBe('laserOn')
    expectErrCode(await t.run.ended, 'run.state')
    expect(t.port().written).toContain(0x18)
    await t.dark()
  })

  it('keeps laser mode at Finish: the record stays and is offered, no session starts', async () => {
    const t = await open()
    t.port().answer = (l) => (l === '$32=0' ? ['ok'] : undefined)
    expectOk(await t.go(1, { start: true }))
    expectErrCode(await t.run.ended, 'run.settings')
    expect(t.records).toHaveLength(1)
    expect(t.client.status().pendingHeadRestore?.lines).toContain('$32=0')
    expect((await t.start(session(), true, 'fire')).isErr()).toBe(true)
    t.port().answer = undefined
    expectOk(await t.client.headRestore(true))
    expect(t.eeprom()).toEqual(SPINDLE)
  })
})

describe('the watch: an output nobody asked for', () => {
  const caught = async (t: Awaited<ReturnType<typeof rig>>, ended: Promise<unknown>) => {
    const failed = expectErrCode((await ended) as never, 'run.state') as {
      issues: readonly { rule: string }[]
    }
    expect(failed.issues[0]?.rule).toBe('laserWatch')
    expect(t.port().written).toContain(0x18)
    expect(t.port().emulator.status().spindleSpeed).toBe(0)
    expect(t.eeprom()).toEqual(SPINDLE)
  }

  it('between two shots: the controlled stop, and the spindle’s settings back', async () => {
    const t = await open()
    expectOk(await t.step('testFire', FIRE))
    // `M3` in a feed mode burns at a standstill in laser mode too
    t.port().pendant('G1 F600 M3 S500')
    expect(t.output()).toBe(500)
    await caught(t, t.run.ended)
  })

  it('before the switch and at the way back too: a shared signal lights the laser there', async () => {
    const before = await rig()
    const run = expectOk(await before.start(session(), true, 'fire'))
    expect(await waitFor(() => before.head()?.stage === 'confirm')).toBe(true)
    before.port().pendant('M3 S12000')
    await caught(before, run.ended)
    const t = await open()
    expectOk(await t.go(1, { start: true }))
    expect(await t.powered()).toBe(true)
    t.port().pendant('M3 S12000')
    await caught(t, t.run.ended)
  })

  it.each([0, 60])(
    'a report of the shot itself that comes %s ms late never trips it',
    async (lag) => {
      const t = await open()
      t.port().lagMs = lag
      for (let i = 0; i < 4; i++) {
        t.tap.length = 0
        expectOk(await t.step('testFire', { power: 1, feed: 600 }))
        oneCross(t.tap)
      }
      await new Promise((r) => setTimeout(r, 2 * lag + 50))
      expect(t.head()?.stage).toBe('laser')
      expectOk(await t.go(1, { start: true }))
      expect(await t.powered()).toBe(true)
      expectOk(await t.go(2, { powerOff: true }))
      expectOk(await t.run.ended)
    },
  )
})

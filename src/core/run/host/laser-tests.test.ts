// @module-tag heavy
// The Offset test at the machine host (DF234 LZ5) on an emulated controller behind a loopback
// serial line: what `measure` reads and against what, the test fire's own power and its bounds, and
// that the beam is off after a stop, a hold and a lost line. Spec: docs/modes/run-laser-calibration.md
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { burns, length, marks, rig, rule, waitFor } from './laser-steps.fixture'

const OFFSET = [
  'G90 G94 G17 G21',
  'G54',
  'G0 Z25',
  'M5',
  '(DFYOM HEAD CHANGE 1: laser IR 2 W)',
  'G90 G94 G17 G21',
  'G54',
  'G0 Z25',
  'M4 S0',
  'M5',
  '(DFYOM HEAD CHANGE 2: spindle)',
  'G0 Z25',
  'M5',
]
const FIRE = { power: 0.5, feed: 600 }
/** Where the run starts: the work zero of the rig (machine). */
const TIP = [-60, -50, -30]

describe('measure', () => {
  it('counts from where the run began, and says whether a test fire was made there', async () => {
    const t = await rig()
    const run = await t.switched(OFFSET, 'offset')
    expect(t.steps()).toEqual({ frame: false, focus: false, testFire: true, test: 'offset' })
    await t.jog([20, 4, -10])
    const read = expectOk(await t.step('measure'))!
    expect(read.tip).toEqual(TIP)
    expect(read.beam).toEqual([-40, -46, -15])
    expect(read.fired).toBe(false)
    expectOk(await t.step('testFire', FIRE))
    expect(expectOk(await t.step('measure'))!.fired).toBe(true)
    await t.jog([0.2, 0, 0])
    expect(expectOk(await t.step('measure'))!.fired).toBe(false)
    expect(burns(t.tap).every((s) => s.kind === 'feed' && s.laser!.s === 500)).toBe(true)
    t.tap.length = 0
    expectOk(await t.go(1, { start: true }))
    await t.finish()
    expectOk(await run.ended)
    expect(burns(t.tap)).toEqual([])
    expect(t.eeprom()).toEqual([24000, 2400, 0])
  })

  it('is the Offset test’s alone; a program of marks fires with its own power', async () => {
    const t = await rig()
    await t.switched()
    expect(rule(await t.step('measure'))).toBe('laserCalibration')
    expect(rule(await t.step('testFire', FIRE))).toBe('laserCalibration')
    expect(burns(t.tap)).toEqual([])
  })

  it('a Focus or Grid test keeps its heights', async () => {
    const t = await rig()
    await t.switched(marks(), 'focus')
    expectOk(await t.step('focus'))
    await t.standing()
    expect(rule(await t.step('focusHere'))).toBe('laserCalibration')
    expect(t.steps()?.focusShift).toBeUndefined()
  })
})

describe('the Offset test’s own fire', () => {
  it('needs a power, inside the laser’s range, for 10 s at most', async () => {
    const t = await rig()
    await t.switched(OFFSET, 'offset')
    expect(rule(await t.step('testFire'))).toBe('laserCalibration')
    expect(rule(await t.step('testFire', { power: 0.0001, feed: 600 }))).toBe('laserRange')
    expect(rule(await t.step('testFire', { power: 1, feed: 20 }))).toBe('testFireTooLong')
    expectErrCode(await t.step('testFire', { power: 1.2, feed: 600 }), 'input.malformed')
    expect(burns(t.tap)).toEqual([])
  })

  it('its time counts the feed override GRBL has now, which stays while it fires (DF1227)', async () => {
    const t = await rig()
    await t.switched(OFFSET, 'offset')
    const feed = (percent: number) =>
      t.client.machine({ kind: 'overrideTo', which: 'feed', percent })
    // 8 s as programmed, 16 s at half the feed
    expectOk(await feed(50))
    expect(rule(await t.step('testFire', { power: 0.5, feed: 30 }))).toBe('testFireTooLong')
    // changed behind the host (a pendant), before any report said it
    expectOk(await feed(100))
    t.port().emulator.receive(new Uint8Array(4).fill(0x92))
    expect(rule(await t.step('testFire', { power: 0.5, feed: 30 }))).toBe('testFireTooLong')
    // faster is not counted on: it can be turned back
    expectOk(await feed(200))
    expect(rule(await t.step('testFire', { power: 0.5, feed: 20 }))).toBe('testFireTooLong')
    expect(burns(t.tap)).toEqual([])

    expectOk(await feed(100))
    t.port().setTimeScale(4)
    const fired = t.step('testFire', { power: 0.5, feed: 60 })
    expect(await waitFor(() => t.client.status().state === 'Run')).toBe(true)
    expect(rule(await feed(10))).toBe('laserBusy')
    expect(rule(await t.client.machine({ kind: 'override', which: 'feed', action: '-10' }))).toBe(
      'laserBusy',
    )
    expectOk(await fired)
    expect(t.port().emulator.overrides.feed).toBe(100)
    expectOk(await feed(50))
  })

  for (const action of ['stop', 'hold'] as const)
    it(`${action} during it: the beam goes off and the spindle has its settings back`, async () => {
      const t = await rig(2)
      const run = await t.switched(OFFSET, 'offset')
      void t.step('testFire', { power: 0.5, feed: 30 })
      expect(await waitFor(() => t.client.status().state === 'Run')).toBe(true)
      expectOk(await t.client.controlJob('job', action))
      expectErrCode(await run.ended, 'op.aborted')
      expect(length(burns(t.tap))).toBeLessThan(1.9)
      expect(t.eeprom()).toEqual([24000, 2400, 0])
      const n = t.tap.length
      await new Promise((r) => setTimeout(r, 100))
      expect(burns(t.tap.slice(n))).toEqual([])
    })

  it('a line lost during it: the cross ends by itself, with M5', async () => {
    const t = await rig(20)
    await t.switched(OFFSET, 'offset')
    void t.step('testFire', { power: 0.5, feed: 60 })
    expect(await waitFor(() => t.client.status().state === 'Run')).toBe(true)
    // the whole cross is in the controller, its M5 too, before the first stroke ends
    expect(String.fromCharCode(...t.port().written)).toMatch(/G1Y2S500\s+G0Y-1S0\s+M5S0/)
    t.port().unplug({ controllerRuns: true })
    expect(await waitFor(() => t.client.status().connection.state !== 'open')).toBe(true)
    // the controller runs on without us (the fixture steps it only when asked)
    const { emulator } = t.port()
    emulator.advanceTo(emulator.time + 60_000)
    expect(length(burns(t.tap))).toBeCloseTo(4)
    expect(emulator.nextEventAt()).toBeUndefined()
  })
})

describe('a jog made while a run waits (hardening DF820)', () => {
  it('is no start for the checks of a jog after the run', async () => {
    const t = await rig()
    const run = await t.switched()
    // near the top: a jog up from there would leave the travel
    await t.jog([0, 0, -2 - t.client.status().mpos[2]!])
    expectOk(await t.go(1, { start: true }))
    await t.finish()
    expectOk(await run.ended)
    await t.idle()
    expect(t.client.status().mpos[2]).toBeLessThan(-10)
    await t.jog([0, 0, 5])
  })
})

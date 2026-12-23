// @module-tag heavy
// The steps before Start laser (DF234 LZ4) on an emulated controller behind a loopback serial
// line: the safety list, Frame, Focus check and Focus here, Test fire, Start laser, and how each
// ends. The motion tap says when the beam was on. Spec: docs/modes/run-laser.md#laser-steps
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { burns, length, marks, rig, rule, waitFor, work } from './laser-steps.fixture'

describe('the safety list', () => {
  it('a real laser run without it never starts: nothing is sent', async () => {
    const t = await rig()
    expect(rule(await t.start(marks(), false))).toBe('laserSafety')
    expect(t.client.status().job).toBeUndefined()
    expect(t.tap).toEqual([])
    // a spindle program asks nothing
    const plain = expectOk(await t.start(['G21 G90', 'M3 S12000', 'G1 X1 F3000', 'M5'], false))
    expectOk(await plain.ended)
  })
})

describe('a controller without a variable spindle', () => {
  it('refuses the run before anything moves: its output cannot dim a laser', async () => {
    const t = await rig(60, { build: { letters: 'HZ', blocks: 15, rx: 128 } })
    expect(rule(await t.start(marks()))).toBe('noVariableSpindle')
    expect(t.tap).toEqual([])
    expect(t.eeprom()).toEqual([24000, 2400, 0])
  })
})

describe('Start laser', () => {
  it('is a click of its own after the switch; until then the beam is off and nothing is sent', async () => {
    const t = await rig()
    const run = await t.switched()
    expect(t.eeprom()).toEqual([1000, 0, 1])
    expect(t.steps()).toEqual({ frame: true, focus: true, testFire: true })
    expect(rule(await t.go(1, { powerOff: true }))).toBe('laserStart')
    await new Promise((r) => setTimeout(r, 50))
    expect(t.tap).toEqual([])
    expectOk(await t.go(1, { start: true }))
    await t.finish()
    expectOk(await run.ended)
    expect(length(burns(t.tap))).toBeCloseTo(10)
    expect(burns(t.tap).every((s) => s.kind === 'feed' && s.laser!.peak <= 500)).toBe(true)
    expect(t.eeprom()).toEqual([24000, 2400, 0])
  })

  it('a real laser is never switched and started in one', async () => {
    const t = await rig()
    expectOk(await t.start(marks()))
    expect(await waitFor(() => t.head()?.stage === 'confirm')).toBe(true)
    expect(rule(await t.go(1, { powerOff: true, start: true }))).toBe('laserStart')
    expect(t.eeprom()).toEqual([24000, 2400, 0])
    expect(rule(await t.step('testFire'))).toBe('notWaiting')
  })
})

describe('the work zero over the wait (DF1226)', () => {
  it('changed before the switch: refused at every click and nothing is written; put back, it goes on', async () => {
    const t = await rig()
    const run = expectOk(await t.start(marks()))
    expect(await waitFor(() => t.head()?.stage === 'confirm')).toBe(true)
    t.pendantZero(-28)
    for (let i = 0; i < 2; i++) {
      expect(rule(await t.go(1, { powerOff: true }))).toBe('workZeroChanged')
      expect(t.head()?.stage).toBe('confirm')
    }
    expect(t.eeprom()).toEqual([24000, 2400, 0])
    t.pendantZero(-30)
    expectOk(await t.go(1, { powerOff: true }))
    expectOk(await t.go(1, { start: true }))
    await t.finish()
    expectOk(await run.ended)
  })

  it('changed before Start laser: refused, the beam stays off', async () => {
    const t = await rig()
    const run = await t.switched()
    t.pendantZero(-28)
    expect(rule(await t.go(1, { start: true }))).toBe('workZeroChanged')
    expect(t.head()?.stage).toBe('laser')
    expect(burns(t.tap)).toEqual([])
    expectOk(await t.client.controlJob('job', 'stop'))
    expectErrCode(await run.ended, 'op.aborted')
    expect(t.eeprom()).toEqual([24000, 2400, 0])
  })

  it('changed before the spindle goes on: refused until it is back', async () => {
    const t = await rig()
    const run = await t.switched()
    expectOk(await t.go(1, { start: true }))
    expect(await waitFor(() => t.head()?.stage === 'power')).toBe(true)
    t.pendantZero(-28)
    expect(rule(await t.go(2, { powerOff: true }))).toBe('workZeroChanged')
    expect(t.head()?.stage).toBe('power')
    t.pendantZero(-30)
    await t.finish()
    expectOk(await run.ended)
  })

  it('without the power tick the way back asks nothing, unless the zero changed', async () => {
    const t = await rig(60, {}, { wiring: 'ownOutput', separateSignalConfirmed: true })
    const run = await t.switched()
    expectOk(await t.go(1, { start: true }))
    expect(await waitFor(() => burns(t.tap).length > 0)).toBe(true)
    t.pendantZero(-28)
    expect(await waitFor(() => t.head()?.stage === 'power')).toBe(true)
    expect(rule(await t.go(2, {}))).toBe('workZeroChanged')
    t.pendantZero(-30)
    expectOk(await t.go(2, {}))
    expectOk(await run.ended)
  })

  it('a program that ends in the laser head moves nothing more: its end asks nothing', async () => {
    const t = await rig()
    const lines = marks()
    const run = await t.switched(lines.slice(0, lines.indexOf('(DFYOM HEAD CHANGE 2: spindle)')))
    expectOk(await t.go(1, { start: true }))
    expect(await waitFor(() => t.head()?.stage === 'power')).toBe(true)
    t.pendantZero(-28)
    await t.finish()
    expectOk(await run.ended)
  })

  it('a leftover offset: refused until Clear, which works at the wait', async () => {
    const t = await rig()
    const run = await t.switched()
    t.port().setOffsets({ g92: [0, 0, -3.2] })
    expect(rule(await t.go(1, { start: true }))).toBe('workOffsetActive')
    expect(t.client.status().workOffset).toEqual({ g92: [0, 0, -3.2] })
    expectOk(await t.client.machine({ kind: 'clearWorkOffset' }))
    expect(t.client.status().workOffset).toBeUndefined()
    // while it burns nothing is sent
    t.port().setTimeScale(1)
    expectOk(await t.go(1, { start: true }))
    expect(await waitFor(() => t.client.status().state === 'Run')).toBe(true)
    expectErrCode(await t.client.machine({ kind: 'clearWorkOffset' }), 'run.state')
    t.port().setTimeScale(60)
    await t.finish()
    expectOk(await run.ended)
  })
})

describe('Frame', () => {
  it('goes round the marks at the travel height, dark', async () => {
    const t = await rig()
    await t.switched()
    expectOk(await t.step('frame'))
    expect(t.steps()?.running).toBe('frame')
    expect(rule(await t.step('testFire'))).toBe('laserBusy')
    expect(rule(await t.go(1, { start: true }))).toBe('laserBusy')
    expect(await t.standing()).toBe(true)
    expect(burns(t.tap)).toEqual([])
    expect(t.tap.every((s) => !s.spindleOn)).toBe(true)
    const at = t.tap.map((s) => work(s.to))
    for (const corner of [
      [10, 5, 12],
      [24, 5, 12],
      [24, 15, 12],
      [10, 15, 12],
    ])
      expect(at).toContainEqual(corner)
    expect(Math.min(...at.map((p) => p[2]!))).toBe(12)
  })

  it('Stop ends it and the run waits on', async () => {
    const t = await rig(4)
    await t.switched()
    expectOk(await t.step('frame'))
    expect(await waitFor(() => t.client.status().state.startsWith('Jog'))).toBe(true)
    expectOk(await t.client.machine({ kind: 'jogCancel' }))
    expect(await t.standing()).toBe(true)
    expect(t.head()?.stage).toBe('laser')
    expect(t.tap.map((s) => work(s.to))).not.toContainEqual([10, 15, 12])
    expect(burns(t.tap)).toEqual([])
  })
})

describe('Focus', () => {
  it('Focus here moves every mark, not the travel height', async () => {
    const t = await rig()
    const run = await t.switched()
    expectOk(await t.step('focus'))
    expect(await t.standing()).toBe(true)
    expect(work(t.client.status().mpos)).toEqual([10, 5, 4])
    await t.jog([0, 0, -1])
    expectOk(await t.step('focusHere'))
    expect(t.steps()?.focusShift).toBe(-1)
    // again from the same place: not added twice
    expectOk(await t.step('focusHere'))
    expect(t.steps()?.focusShift).toBe(-1)
    expect(burns(t.tap)).toEqual([])
    t.tap.length = 0
    expectOk(await t.go(1, { start: true }))
    await t.finish()
    expectOk(await run.ended)
    expect([...new Set(burns(t.tap).map((s) => work(s.to)[2]))]).toEqual([3])
    expect(Math.max(...t.tap.map((s) => work(s.to)[2]!))).toBe(12)
  })

  it('a height the tool was not checked for is refused', async () => {
    const t = await rig()
    await t.switched()
    expectOk(await t.step('focus'))
    await t.standing()
    await t.jog([0, 0, -2])
    expect(rule(await t.step('focusHere'))).toBe('focusRange')
    await t.jog([0, 0, 11])
    expect(rule(await t.step('focusHere'))).toBe('focusRange')
    expect(t.steps()?.focusShift).toBeUndefined()
  })

  it('without a travel height in the program there is no focus check', async () => {
    const t = await rig()
    await t.switched(marks().map((l) => (l === 'Z4' ? 'Z12' : l)))
    expect(t.steps()).toEqual({ frame: true, focus: false, testFire: true })
    expect(rule(await t.step('focus'))).toBe('laserSteps')
    expect(rule(await t.step('focusHere'))).toBe('laserSteps')
  })
})

describe('Test fire', () => {
  it('burns one cross at the marks’ power and ends confirmed off where it began', async () => {
    const t = await rig()
    const run = await t.switched()
    await t.jog([5, 5, 0])
    const at = t.client.status().mpos
    t.tap.length = 0
    expectOk(await t.step('testFire'))
    expect(length(burns(t.tap))).toBeCloseTo(4)
    expect(burns(t.tap).every((s) => s.kind === 'feed' && s.laser!.s === 500)).toBe(true)
    await t.idle()
    expect(t.client.status().mpos).toEqual(at)
    expect(t.tap.every((s) => s.to[2] === at[2])).toBe(true)
    expect(t.head()?.stage).toBe('laser')
    // the program goes on as it would have
    t.tap.length = 0
    expectOk(await t.go(1, { start: true }))
    await t.finish()
    expectOk(await run.ended)
    expect(length(burns(t.tap))).toBeCloseTo(10)
  })

  it('Stop during it holds, resets and gives the spindle its settings back', async () => {
    const t = await rig(2)
    const run = await t.switched(marks(30))
    const fired = t.step('testFire')
    expect(await waitFor(() => burns(t.tap).length > 0 || t.client.status().state === 'Run')).toBe(
      true,
    )
    // a jog cancel stops no feed move: the stop must hold it
    expectOk(await t.client.controlJob('job', 'stop'))
    expectErrCode(await run.ended, 'op.aborted')
    expect((await fired).isErr()).toBe(true)
    // 4 mm would be the whole cross
    expect(length(burns(t.tap))).toBeLessThan(1.9)
    expect(t.eeprom()).toEqual([24000, 2400, 0])
    expect(t.client.status().alarm?.code).toBeUndefined()
    const n = t.tap.length
    await new Promise((r) => setTimeout(r, 100))
    expect(burns(t.tap.slice(n))).toEqual([])
  })

  it('Pause during it ends the run too', async () => {
    const t = await rig(2)
    const run = await t.switched(marks(30))
    void t.step('testFire')
    expect(await waitFor(() => t.client.status().state === 'Run')).toBe(true)
    expectOk(await t.client.controlJob('job', 'hold'))
    expectErrCode(await run.ended, 'op.aborted')
    expect(length(burns(t.tap))).toBeLessThan(1.9)
  })

  it('is refused at the edge of the travel and when it would burn too long', async () => {
    const t = await rig()
    await t.switched(marks(20))
    expect(rule(await t.step('testFire'))).toBe('testFireTooLong')
    expectOk(await t.client.controlJob('job', 'stop'))
    const edge = await rig()
    await edge.switched()
    expectOk(await edge.client.machine({ kind: 'jog', to: [-0.5, -50, -18], feed: 6000 }))
    expect(await waitFor(() => edge.client.status().mpos[0] === -0.5)).toBe(true)
    await edge.idle()
    edge.tap.length = 0
    expectErrCode(await edge.step('testFire'), 'run.travel')
    expect(edge.tap).toEqual([])
  })
})

describe('while the laser waits', () => {
  it('only jogs move, dark; no work zero, no spindle', async () => {
    const t = await rig()
    await t.switched()
    await t.jog([3, 0, 0])
    expect(burns(t.tap)).toEqual([])
    expectErrCode(await t.client.machine({ kind: 'setWorkZero', axes: ['z'] }), 'run.state')
    expectErrCode(await t.client.machine({ kind: 'spindle', on: true, rpm: 12000 }), 'run.state')
  })

  it('Frame puts the output off first, whatever is modal', async () => {
    const t = await rig()
    await t.switched()
    let on = true
    t.port().answer = (l) => {
      if (l.startsWith('M5')) on = false
      return l === '$G' && on ? ['[GC:G0 G54 G17 G21 G90 G94 M4 M9 T0 F0 S500]', 'ok'] : undefined
    }
    const from = t.port().written.length
    expectOk(await t.step('frame'))
    const text = String.fromCharCode(...t.port().written.slice(from))
    expect(text.indexOf('M5')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('M5')).toBeLessThan(text.indexOf('$J='))
    expect(await t.standing()).toBe(true)
    // not confirmed off: no move
    t.port().answer = (l) =>
      l === '$G' ? ['[GC:G0 G54 G17 G21 G90 G94 M4 M9 T0 F0 S500]', 'ok'] : undefined
    const again = t.port().written.length
    expect(rule(await t.step('frame'))).toBe('laserOn')
    expect(String.fromCharCode(...t.port().written.slice(again))).not.toContain('$J=')
  })

  it('a paused run takes no step', async () => {
    const t = await rig()
    await t.switched()
    expectOk(await t.client.controlJob('job', 'hold'))
    expect(rule(await t.step('testFire'))).toBe('paused')
    expect(rule(await t.step('frame'))).toBe('paused')
    expect((await t.go(1, { start: true })).isErr()).toBe(true)
    expect(t.tap).toEqual([])
  })

  it('the power starts at 100 % at each head change and goes no higher', async () => {
    const t = await rig()
    expectOk(await t.start(marks()))
    expect(await waitFor(() => t.head()?.stage === 'confirm')).toBe(true)
    expectOk(await t.client.machine({ kind: 'override', which: 'spindle', action: '+10' }))
    expect(await waitFor(() => t.client.status().overrides?.spindle === 110)).toBe(true)
    expectOk(await t.go(1, { powerOff: true }))
    expect(await waitFor(() => t.client.status().overrides?.spindle === 100)).toBe(true)
    const up = { kind: 'override', which: 'spindle', action: '+10' } as const
    expect(rule(await t.client.machine(up))).toBe('laserPower')
    expect(
      rule(await t.client.machine({ kind: 'overrideTo', which: 'spindle', percent: 120 })),
    ).toBe('laserPower')
    expectOk(await t.client.machine({ kind: 'overrideTo', which: 'spindle', percent: 50 }))
    expect(await waitFor(() => t.client.status().overrides?.spindle === 50)).toBe(true)
    t.tap.length = 0
    expectOk(await t.go(1, { start: true }))
    expect(await waitFor(() => t.head()?.stage === 'power')).toBe(true)
    expect(Math.max(...burns(t.tap).map((s) => s.laser!.peak))).toBeLessThanOrEqual(250)
    // the spindle's own speed again
    expect(await waitFor(() => t.client.status().overrides?.spindle === 100)).toBe(true)
  })

  it('power changes sent at once wait for each other and go by what GRBL has now', async () => {
    const t = await rig()
    await t.switched()
    const up = (action: '+10' | '+1') =>
      t.client.machine({ kind: 'override', which: 'spindle', action })
    const to = (percent: number) =>
      t.client.machine({ kind: 'overrideTo', which: 'spindle', percent })
    const power = () => t.port().emulator.overrides.spindle
    for (let i = 0; i < 4; i++) {
      expectOk(await to(90))
      expect(power()).toBe(90)
      const [a, b] = await Promise.all([up('+10'), up('+10')])
      expectOk(a)
      expect(rule(b)).toBe('laserPower')
      expect(power()).toBe(100)
      // targets and steps mixed
      const mixed = await Promise.all([to(50), up('+10'), to(94), up('+10'), up('+1')])
      expect(mixed.map((r) => r.isOk())).toEqual([true, true, true, false, true])
      expect(power()).toBe(95)
    }
  })

  it('a power step goes by what GRBL has, not by the last report', async () => {
    const t = await rig()
    await t.switched()
    const up = { kind: 'override', which: 'spindle', action: '+10' } as const
    const { emulator } = t.port()
    for (let i = 0; i < 4; i++) {
      expectOk(await t.client.machine({ kind: 'overrideTo', which: 'spindle', percent: 90 }))
      expect(await waitFor(() => t.client.status().overrides?.spindle === 90)).toBe(true)
      // raised behind the host (an offline pendant): no report has said it yet
      emulator.receive(Uint8Array.of(0x9a))
      expect(emulator.overrides.spindle).toBe(100)
      expect(rule(await t.client.machine(up))).toBe('laserPower')
      expect(emulator.overrides.spindle).toBe(100)
    }
  })

  it('a target never passes 100 % on its way', async () => {
    const t = await rig()
    await t.switched()
    const emulator = t.port().emulator
    const written = t.port().written
    let from = written.length
    let v = 100
    for (const p of [94, 100, 91, 99]) {
      expectOk(await t.client.machine({ kind: 'overrideTo', which: 'spindle', percent: p }))
      expect(emulator.overrides.spindle).toBe(p)
      // the bytes, one by one: 0x99 reset, then +10, −10, +1, −1
      for (const b of written.slice(from)) {
        if (b < 0x99 || b > 0x9d) continue
        v = b === 0x99 ? 100 : v + [10, -10, 1, -1][b - 0x9a]!
        expect(v).toBeLessThanOrEqual(100)
      }
      from = written.length
    }
    expect(v).toBe(99)
  })
})

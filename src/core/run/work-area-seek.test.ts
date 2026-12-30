// Work area calibration's seek (hardening DF221) on the GRBL emulator with stop switches at both
// ends (a port straight onto it, each `?` answered at once): both axes measured and the settings
// back; no `Pn:` → refused before the far seek; a missing far switch → the bound; an alarm, a
// Stop, a lost connection; lost steps; the pending restore's lines.
// Spec: docs/modes/run.md#work-area-calibration-df221
import { describe, expect, it } from 'vitest'
import { fail, Ok, type AppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { bytes, outLines, settle } from './grbl/emulator.fixture'
import { REALTIME } from './grbl/sender'
import { connected, drive } from './grbl/sender.fixture'
import { GrblEmulator, type LimitSwitches } from './grbl/emulator/emulator'
import {
  restoreNeeded,
  runWorkAreaSeek,
  seekErrorFlags,
  settingLines,
  type SeekPort,
  type SeekProgress,
} from './work-area-seek'
import type { Vec3 } from '../toolpath/model'
import { seekLeashMm } from './work-area'

const SETTINGS = {
  20: 1,
  21: 1,
  22: 1,
  23: 0,
  25: 500,
  27: 1,
  110: 6000,
  111: 6000,
  112: 3000,
  120: 200,
  121: 200,
  122: 200,
  130: 400,
  131: 300,
  132: 80,
}
/** Switches 2 mm beyond X's far travel end, 1 mm beyond Y's; the home switches at MPos 0. */
const BOTH_ENDS: LimitSwitches = {
  x: { min: -402, max: 0 },
  y: { min: -301, max: 0 },
  z: { max: 0 },
}
/** A number as the seek writes it in a jog. */
const fmt = (n: number) => n.toFixed(3).replace(/\.?0+$/, '')
function expectErr<T>(r: AppResult<T>) {
  expect(r.isErr()).toBe(true)
  return r.unwrapErr()
}

const envelope = { travel: [400, 300, 80] as Vec3, homingMask: 0, pullOff: 1 }

/** A homed emulator at its homed position (−pull-off on each axis). */
function homed(switches?: LimitSwitches): GrblEmulator {
  const emu = expectOk(
    GrblEmulator.create({
      settings: SETTINGS,
      homing: true,
      trace: false,
      position: [-200, -150, -40],
      ...(switches === undefined ? {} : { limitSwitches: switches }),
    }),
  )
  outLines(emu)
  emu.receive(bytes('$H\n'))
  settle(emu)
  outLines(emu)
  return emu
}

/** A seek port straight onto the emulator; `unplug()` makes every call fail as a lost port. */
function port(emu: GrblEmulator) {
  const sent: string[] = []
  const realtime: number[] = []
  const listeners = new Set<(code: number) => void>()
  let connected = true
  const read = () => {
    const out = outLines(emu)
    for (const l of out) {
      const m = /^ALARM:(\d+)$/.exec(l)
      if (m) for (const f of listeners) f(Number(m[1]))
    }
    return out
  }
  const lost = () => fail('machine.connection', 'port closed', { where: 'test' })
  const p: SeekPort = {
    status: () => {
      if (!connected) return Promise.resolve(lost())
      emu.receive(bytes('?'))
      const s = read().find((l) => l.startsWith('<'))
      if (s === undefined) return Promise.resolve(lost())
      const fields = s.slice(1, -1).split('|')
      const mpos = fields
        .find((f) => f.startsWith('MPos:'))!
        .slice(5)
        .split(',')
        .map(Number) as unknown as Vec3
      const pins = fields.find((f) => f.startsWith('Pn:'))?.slice(3)
      return Promise.resolve(
        Ok({ state: fields[0]!, mpos, ...(pins === undefined ? {} : { pins }) }),
      )
    },
    command: (line) => {
      if (!connected) return Promise.resolve(lost())
      sent.push(line)
      emu.receive(bytes(`${line}\n`))
      const out = read()
      for (let k = 0; k < 1000 && !out.some((l) => l === 'ok' || l.startsWith('error')); k++) {
        emu.advance(5)
        out.push(...read())
      }
      const err = out.find((l) => l.startsWith('error'))
      if (err !== undefined) return Promise.resolve(fail('machine.error', err, { where: 'test' }))
      if (!out.includes('ok')) return Promise.resolve(lost())
      return Promise.resolve(Ok(out))
    },
    jogCancel: () => {
      realtime.push(0x85)
      if (connected) {
        emu.receive(Uint8Array.of(0x85))
        read()
      }
      return Ok(undefined)
    },
    resetCritical: () => {
      realtime.push(0x18)
      emu.receive(Uint8Array.of(0x18))
      read()
      return Promise.resolve(Ok(undefined))
    },
    onAlarm: (f) => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    pause: (ms) => {
      emu.advance(ms)
      read()
      return Promise.resolve()
    },
    now: () => emu.time,
  }
  return {
    port: p,
    sent,
    realtime,
    unplug: () => (connected = false),
    /** `$$` as the controller has it now. */
    settings: () => {
      emu.receive(bytes('$$\n'))
      const out = outLines(emu)
      const get = (n: number) =>
        Number(out.find((l) => l.startsWith(`$${n}=`))?.split('=')[1] ?? NaN)
      return { 20: get(20), 21: get(21) }
    },
  }
}

const spec = (
  axes: ('x' | 'y' | 'z')[],
  extra: Partial<Parameters<typeof runWorkAreaSeek>[1]> = {},
) => ({
  axes,
  envelope,
  settings: Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v])),
  ...extra,
})

/** The jog lines, and what they say (a move is many jogs since DF1658). */
const jogs = (sent: readonly string[]) => sent.filter((l) => l.startsWith('$J='))
const feedOf = (l: string) => Number(/F([\d.]+)$/.exec(l)?.[1])
const xOf = (l: string) => Number(/X(-?[\d.]+)/.exec(l)?.[1])

describe('runWorkAreaSeek (DF221)', () => {
  it('measures X and Y between their switches and puts $20/$21 back', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    const steps: SeekProgress[] = []
    const r = expectOk(
      await runWorkAreaSeek(t.port, spec(['y', 'x'], { progress: (p) => steps.push(p) })),
    )
    expect(r.positionUnverified).toBe(false)
    expect(r.axes.map((a) => a.axis)).toEqual(['x', 'y'])
    const [x, y] = r.axes
    // the slow pass reads within one 20 ms poll at 60 mm/min (0.02 mm)
    expect(x!.home).toBeGreaterThanOrEqual(0)
    expect(x!.home).toBeLessThan(0.03)
    expect(x!.far).toBeLessThanOrEqual(-402)
    expect(x!.far).toBeGreaterThan(-402.03)
    expect(x!.travel).toBeCloseTo(402, 1)
    expect(x!.lostSteps).toBe(false)
    expect(Math.abs(x!.shift)).toBeLessThan(0.05)
    expect(y!.travel).toBeCloseTo(301, 1)
    // hard and soft limits off first, back in the same order, nothing else written
    const writes = t.sent.filter((l) => /^\$\d+=/.test(l))
    expect(writes).toEqual(['$20=0', '$21=0', '$20=1', '$21=1'])
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
    // the far seek runs at the fast feed (500: $25), never sent further than its leash (DF1658)
    const furthest = Math.min(
      ...jogs(t.sent)
        .filter((l) => l.includes('X'))
        .map(xOf),
    )
    expect(furthest).toBeLessThan(-402)
    expect(furthest).toBeGreaterThanOrEqual(-402 - seekLeashMm(spec(['x']).settings, 0, 500))
    expect(steps.map((s) => `${s.step}${s.axis ?? ''}`)).toEqual([
      'settings',
      'raise',
      'homex',
      'homey',
      'farx',
      'backx',
      'fary',
      'backy',
      'restore',
    ])
    // ends near the homed position, Idle, no alarm, no switch pressed
    const s = expectOk(await t.port.status())
    expect(s.state).toBe('Idle')
    expect(s.pins).toBeUndefined()
    expect(s.mpos[0]).toBeCloseTo(-1, 0)
  })

  // DF237 follow-up: at stock GRBL acceleration ($120=10) the fast far seek ($25=500) stops
  // ≈ 3.6 mm past the far switch's closing point; a 1 mm pull-off once allowed 3 mm of back-off
  for (const pull of [1, 3]) {
    it(`backs off the fast seek's stopping distance at stock acceleration ($27=${pull})`, async () => {
      const stock = { ...SETTINGS, 27: pull, 120: 10, 121: 10, 122: 10 }
      const emu = expectOk(
        GrblEmulator.create({
          settings: stock,
          homing: true,
          trace: false,
          position: [-200, -150, -40],
          limitSwitches: { x: { min: -403, max: 0 }, y: { min: -303, max: 0 }, z: { max: 0 } },
        }),
      )
      outLines(emu)
      emu.receive(bytes('$H\n'))
      settle(emu)
      outLines(emu)
      const t = port(emu)
      const r = expectOk(
        await runWorkAreaSeek(t.port, {
          axes: ['x'],
          envelope: { ...envelope, pullOff: pull },
          settings: Object.fromEntries(Object.entries(stock)),
        }),
      )
      expect(r.positionUnverified).toBe(false)
      expect(r.axes[0]!.travel).toBeCloseTo(403, 1)
      expect(t.settings()).toEqual({ 20: 1, 21: 1 })
    })
  }

  // ── DF267: rapids, the margin, the estimate too large or too small, the next axis along ──

  it('rapids to the margin short of the expected far switch, then seeks at the homing feed (DF267)', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    const r = expectOk(await runWorkAreaSeek(t.port, spec(['x'])))
    expect(r.axes[0]!.travel).toBeCloseTo(402, 1)
    const home = r.axes[0]!.home
    // margin max(10, 10 % of 400) = 40: the rapid ends 360 mm from the home touch
    const rapid = jogs(t.sent).find((l) => l.includes(`X${fmt(home - 360)} `))
    expect(rapid).toBeDefined()
    // its stop takes at most half the margin: v²/2a + v·0.1 s ≤ 20 mm at $120=200 (≈ 4299 mm/min)
    const v = feedOf(rapid!) / 60
    expect((v * v) / (2 * 200) + v * 0.1).toBeLessThanOrEqual(20.001)
    expect(feedOf(rapid!)).toBeGreaterThan(500)
    expect(feedOf(rapid!)).toBeLessThanOrEqual(6000)
    // then the seek at $25
    const beyond = jogs(t.sent).filter((l) => xOf(l) < home - 360 && feedOf(l) > 60)
    expect(new Set(beyond.map(feedOf).slice(0, 5))).toEqual(new Set([500]))
    // back: a rapid to the margin short of the home switch
    expect(jogs(t.sent).some((l) => l.includes(`X${fmt(home - 40)} `) && feedOf(l) > 500)).toBe(
      true,
    )
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('the estimate too large: the switch met on the rapid, measured slowly (DF267)', async () => {
    // $130=400, the far switch at 250 mm: the rapid to 360 mm meets it
    const emu = homed({ x: { min: -250, max: 0 }, y: { min: -301, max: 0 }, z: { max: 0 } })
    const t = port(emu)
    const r = expectOk(await runWorkAreaSeek(t.port, spec(['x'])))
    expect(r.positionUnverified).toBe(false)
    expect(r.axes[0]!.travel).toBeCloseTo(250, 1)
    expect(r.axes[0]!.lostSteps).toBe(false)
    // no seek at the homing feed toward the bound: the rapid found it
    expect(
      t.sent.some((l) => l.endsWith(' F500') && l.includes(`X${fmt(r.axes[0]!.home - 450)}`)),
    ).toBe(false)
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('the estimate too small: the library travel aims short, the bound reaches past $130 (DF267)', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    // the library says 300 mm: the rapid aims at the smaller (300 − 30), the bound at the larger
    const r = expectOk(
      await runWorkAreaSeek(t.port, spec(['x'], { libraryTravel: [300, 300, 80] })),
    )
    const home = r.axes[0]!.home
    expect(r.axes[0]!.travel).toBeCloseTo(402, 1)
    expect(jogs(t.sent).some((l) => l.includes(`X${fmt(home - 270)} `))).toBe(true)
    const beyond = jogs(t.sent).filter((l) => xOf(l) < home - 270 && feedOf(l) > 60)
    expect(new Set(beyond.map(feedOf).slice(0, 5))).toEqual(new Set([500]))
    // a library travel larger than $130 widens the bound
    const emu2 = homed({ x: { min: -480, max: 0 }, y: { min: -301, max: 0 }, z: { max: 0 } })
    const t2 = port(emu2)
    const r2 = expectOk(
      await runWorkAreaSeek(t2.port, spec(['x'], { libraryTravel: [450, 300, 80] })),
    )
    expect(r2.axes[0]!.travel).toBeCloseTo(480, 1)
  })

  it('every home switch first, then Y rides along on X’s rapid home (DF267)', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    const steps: SeekProgress[] = []
    const r = expectOk(
      await runWorkAreaSeek(t.port, spec(['x', 'y'], { progress: (p) => steps.push(p) })),
    )
    expect(steps.map((s) => `${s.step}${s.axis ?? ''}`)).toEqual([
      'settings',
      'raise',
      'homex',
      'homey',
      'farx',
      'backx',
      'fary',
      'backy',
      'restore',
    ])
    const [x, y] = r.axes
    expect(x!.travel).toBeCloseTo(402, 1)
    expect(y!.travel).toBeCloseTo(301, 1)
    expect(x!.lostSteps || y!.lostSteps).toBe(false)
    // one move takes X home and Y toward its far switch (300 − 30 mm out); no rapid of Y alone
    const both = jogs(t.sent).filter((l) => /X-?[\d.]+ Y-?[\d.]+/.test(l))
    expect(both.at(-1)).toContain(`X${fmt(x!.home - 40)} Y${fmt(y!.home - 270)}`)
    const last = t.sent.indexOf(both.at(-1)!)
    expect(jogs(t.sent.slice(0, last)).some((l) => /G53 Y-[1-9]\d/.test(l))).toBe(false)
    // Z never moves with them
    expect(jogs(t.sent).some((l) => /Z/.test(l) && /[XY]/.test(l))).toBe(false)
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('the next axis meets its far switch on the shared rapid: off it, both measured (DF267)', async () => {
    // Y's switch at 120 mm, well short of the 270 mm rapid
    const emu = homed({ x: { min: -402, max: 0 }, y: { min: -120, max: 0 }, z: { max: 0 } })
    const t = port(emu)
    const r = expectOk(await runWorkAreaSeek(t.port, spec(['x', 'y'])))
    const [x, y] = r.axes
    expect(r.positionUnverified).toBe(false)
    expect(x!.travel).toBeCloseTo(402, 1)
    expect(x!.lostSteps).toBe(false)
    expect(y!.travel).toBeCloseTo(120, 1)
    expect(y!.lostSteps).toBe(false)
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('with Z: Z alone first, X and Y after it is back at the top (DF267)', async () => {
    const emu = homed({
      x: { min: -402, max: 0 },
      y: { min: -301, max: 0 },
      z: { min: -81, max: 0 },
    })
    const t = port(emu)
    const r = expectOk(await runWorkAreaSeek(t.port, spec(['x', 'y', 'z'])))
    expect(r.axes.map((a) => a.axis)).toEqual(['z', 'x', 'y'])
    expect(r.axes[0]!.travel).toBeCloseTo(81, 1)
    // no jog moves Z with another axis
    expect(jogs(t.sent).some((l) => /Z/.test(l) && /[XY]-?\d/.test(l))).toBe(false)
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('refuses when the controller never reports Pn:, before any long move', async () => {
    const emu = homed()
    const t = port(emu)
    const e = expectErr(await runWorkAreaSeek(t.port, spec(['x'])))
    expect(e.issues[0]?.rule).toBe('noLimitPins')
    expect(e.message).toMatch(/did not report the X limit switch/)
    expect(seekErrorFlags(e)).toEqual({ restored: true, positionUnverified: false })
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
    // never further than the home search from the homed position
    const jogs = t.sent.filter((l) => l.startsWith('$J='))
    expect(jogs.every((l) => !/X-[1-9]\d/.test(l))).toBe(true)
  })

  it('stops at the bound without a far switch: unverified, settings back', async () => {
    const emu = homed({ x: { max: 0 } })
    const t = port(emu)
    const e = expectErr(await runWorkAreaSeek(t.port, spec(['x'])))
    expect(e.issues[0]?.rule).toBe('noFarSwitch')
    expect(e.message).toMatch(/No X switch within 450 mm/)
    expect(seekErrorFlags(e)).toEqual({ restored: true, positionUnverified: true })
    expect(emu.status().mpos[0]).toBeCloseTo(-450, 0)
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('a Stop (reset) mid-way: alarm, settings back in Alarm', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    const r = await runWorkAreaSeek(
      t.port,
      spec(['x'], {
        // the user's Stop (a reset) while the far seek runs: ALARM:3
        cancelled: () => {
          if (emu.status().state === 'Jog' && emu.status().mpos[0] < -50)
            emu.receive(Uint8Array.of(0x18))
          return false
        },
      }),
    )
    const e = expectErr(r)
    expect(e.code).toBe('machine.alarm')
    expect(seekErrorFlags(e).restored).toBe(true)
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('a critical alarm mid-way: reset first, then the settings back', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    let fired = false
    const e = expectErr(
      await runWorkAreaSeek(
        t.port,
        spec(['x'], {
          cancelled: () => {
            if (!fired && emu.status().mpos[0] < -100) {
              fired = true
              emu.triggerHardLimit()
            }
            return false
          },
        }),
      ),
    )
    expect(e.code).toBe('machine.alarm')
    expect(t.realtime).toContain(0x18)
    expect(seekErrorFlags(e).restored).toBe(true)
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('Stop calibration (cancelled): a jog cancel, settings back, position kept', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    const e = expectErr(
      await runWorkAreaSeek(t.port, spec(['x'], { cancelled: () => emu.status().mpos[0] < -100 })),
    )
    expect(e.code).toBe('op.aborted')
    expect(t.realtime).toContain(0x85)
    expect(seekErrorFlags(e)).toEqual({ restored: true, positionUnverified: false })
    expect(emu.status().state).toBe('Idle')
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('a lost connection mid-way: not restored (the pending restore stays)', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    const e = expectErr(
      await runWorkAreaSeek(
        t.port,
        spec(['x'], {
          progress: (p) => {
            if (p.step === 'far') t.unplug()
          },
        }),
      ),
    )
    expect(e.code).toBe('machine.connection')
    expect(seekErrorFlags(e).restored).toBe(false)
    // the controller still has them off: the next connect writes them back
    const pending = { format: 1 as const, machineKey: 'm', settings: { '20': 1, '21': 1 }, at: '' }
    const need = restoreNeeded(pending, { '20': 0, '21': 0, '130': 400 })
    expect(settingLines(need)).toEqual(['$20=1', '$21=1'])
    expect(restoreNeeded(pending, { '20': 1, '21': 1 })).toEqual({})
  })

  it('a status reply lost on the link mid-way: asked again, ends and restores (DF237)', async () => {
    // the user's report (2026-12-06): "connection lost" at the end of a calibration over a real
    // sender, `$21` left off. Here through the GrblSender, its status watchdog and real timing
    const emu = expectOk(
      GrblEmulator.create({
        settings: { ...SETTINGS, 20: 0 },
        homing: true,
        trace: false,
        position: [-200, -150, -40],
        limitSwitches: BOTH_ENDS,
      }),
    )
    const r = await connected(emu)
    expectOk(await drive(r.clock, r.sender.command('$H')))
    const lost: string[] = []
    r.sender.onEvent((e) => e.kind === 'connectionLost' && lost.push(e.reason))
    const sender = r.sender
    const seekPort: SeekPort = {
      status: async () => {
        const st = await sender.freshStatus()
        if (st === undefined) return fail('machine.connection', 'no status', { where: 'test' })
        return Ok({
          state: st.state,
          mpos: st.mpos,
          ...(st.pins === undefined ? {} : { pins: st.pins }),
        })
      },
      command: (line) => sender.command(line),
      jogCancel: () => sender.realtime(REALTIME.jogCancel),
      resetCritical: () => Promise.resolve(Ok(undefined)),
      onAlarm: (f) => sender.onEvent((e) => e.kind === 'alarm' && f(e.code)),
      pause: (ms) => new Promise((res) => r.clock.schedule(r.clock.now() + ms, res)),
      now: () => r.clock.now(),
    }
    const run = runWorkAreaSeek(seekPort, {
      axes: ['y'],
      envelope,
      settings: { ...spec(['y']).settings, '20': 0 },
      progress: (p) => {
        // a reply garbled on the way while Y travels back home, the last stretch before the restore
        if (p.step === 'back') emu.loseStatusReplies(1)
      },
    })
    const out = await drive(r.clock, run)
    expect(lost).toEqual([])
    expect(sender.isConnected).toBe(true)
    expectOk(out)
    const settings = expectOk(await drive(r.clock, sender.readSettings()))
    expect(settings['21']).toBe(1)
    expect(settings['20']).toBe(0)
  })

  it('lost steps between the two home touches: flagged, unverified', async () => {
    const emu = homed(BOTH_ENDS)
    const t = port(emu)
    const r = expectOk(
      await runWorkAreaSeek(
        t.port,
        spec(['x'], {
          progress: (p) => {
            // the motor slips 0.8 mm on the way back
            if (p.step === 'back') emu.loseSteps('x', 0.8)
          },
        }),
      ),
    )
    expect(r.positionUnverified).toBe(true)
    const x = r.axes[0]!
    expect(x.lostSteps).toBe(true)
    expect(x.shift).toBeCloseTo(-0.8, 1)
    expect(t.settings()).toEqual({ 20: 1, 21: 1 })
  })

  it('refuses with a limit switch pressed or not Idle', async () => {
    const emu = homed(BOTH_ENDS)
    emu.setLimitPin('y', true)
    // the pin change raised a hard limit ($21=1); after the reset GRBL is locked: not Idle
    emu.receive(Uint8Array.of(0x18))
    const t = port(emu)
    const e = expectErr(await runWorkAreaSeek(t.port, spec(['x'])))
    expect(e.issues[0]?.rule).toBe('notIdle')
    // unlocked with the switch still pressed: jog off it first
    emu.receive(bytes('$X\n'))
    outLines(emu)
    const pressed = expectErr(await runWorkAreaSeek(t.port, spec(['x'])))
    expect(pressed.issues[0]?.rule).toBe('limitPressed')
    expect(t.sent).toEqual([])
  })
})

// Hardening DF239: the developer's Grbl 1.1f.20250929 board (its `$$` and build as captured,
// the switches 3 mm beyond the homed position and just past the travel's far end). It prints its
// banner after `$H`, arms its hard limits at every start whatever `$21` reads, and restarts by
// itself ≈ 0.6 s after `ALARM:1` (the logs of 2026-12-06).
const BOARD = {
  10: 1,
  20: 0,
  21: 0,
  22: 1,
  23: 0,
  24: 25,
  25: 500,
  27: 3,
  110: 3000,
  111: 3000,
  112: 1000,
  120: 150,
  121: 150,
  122: 100,
  130: 303.3,
  131: 200,
  132: 80,
}

function board(settings: Record<number, number>) {
  const emu = expectOk(
    GrblEmulator.create({
      settings,
      homing: true,
      trace: false,
      position: [-150, -100, -40],
      build: { letters: 'VMZHL', blocks: 35, rx: 254 },
      bannerAfterHoming: true,
      hardLimitsArmedAtStart: true,
      restartAfterHardLimit: 630,
    }),
  )
  outLines(emu)
  emu.receive(bytes('$H\n'))
  settle(emu)
  const afterHoming = outLines(emu)
  const [x, y, z] = emu.status().mpos
  emu.setLimitSwitches({
    x: { min: x - 302, max: x + 3 },
    y: { min: y - 199, max: y + 3 },
    z: { max: z + 3 },
  })
  return { emu, afterHoming }
}

const boardSpec = (settings: Record<number, number>, axes: ('x' | 'y')[] = ['x', 'y']) => ({
  axes,
  envelope: { travel: [303.3, 200, 80] as Vec3, homingMask: 0, pullOff: 3, forcedOrigin: true },
  settings: Object.fromEntries(Object.entries(settings)),
})

describe('runWorkAreaSeek on a board whose hard limits are armed at start (DF239)', () => {
  it('the emulator option: ALARM:1 at a switch with $21=0, none after a live $21=0', () => {
    const { emu, afterHoming } = board(BOARD)
    expect(afterHoming.some((l) => l.startsWith('Grbl '))).toBe(true)
    emu.receive(bytes('$J=G21 G91 X5 F300\n'))
    settle(emu)
    emu.receive(bytes('?'))
    expect(outLines(emu)).toContain('ALARM:1')
    // it restarts by itself: the banner, in Alarm
    emu.advance(1000)
    expect(outLines(emu).some((l) => l.startsWith('Grbl '))).toBe(true)
    expect(emu.status().state).toBe('Alarm')

    const b = board(BOARD).emu
    b.receive(bytes('$21=0\n'))
    b.receive(bytes('$J=G21 G91 X5 F300\n'))
    settle(b)
    b.receive(bytes('?'))
    expect(outLines(b)).not.toContain('ALARM:1')
  })

  it("the user's log of 21:57Z: $$ reads $21=0, the switches alarm anyway: $21=0 written live first, the calibration ends, $20=0 $21=0 stay", async () => {
    const { emu } = board(BOARD)
    const t = port(emu)
    const r = expectOk(await runWorkAreaSeek(t.port, boardSpec(BOARD)))
    expect(r.positionUnverified).toBe(false)
    expect(r.axes.map((a) => a.travel.toFixed(0))).toEqual(['305', '202'])
    const writes = t.sent.filter((l) => /^\$\d+=/.test(l))
    expect(writes).toEqual(['$20=0', '$21=0', '$20=0', '$21=0'])
    expect(t.settings()).toEqual({ 20: 0, 21: 0 })
    expect(emu.status().state).toBe('Idle')
  })

  it("the user's first calibration (18:58Z log, $21=1 before): ends and puts $21=1 back", async () => {
    const settings = { ...BOARD, 21: 1 }
    const { emu } = board(settings)
    const t = port(emu)
    expectOk(await runWorkAreaSeek(t.port, boardSpec(settings)))
    expect(t.settings()).toEqual({ 20: 0, 21: 1 })
    expect(emu.status().state).toBe('Idle')
  })

  it('an alarm mid-way: the board restarts by itself, the settings go back in Alarm', async () => {
    const settings = { ...BOARD, 21: 1 }
    const { emu } = board(settings)
    const t = port(emu)
    let fired = false
    const e = expectErr(
      await runWorkAreaSeek(t.port, {
        ...boardSpec(settings, ['x']),
        cancelled: () => {
          if (!fired && emu.status().mpos[0] < -100) {
            fired = true
            emu.triggerHardLimit()
          }
          return false
        },
      }),
    )
    expect(e.code).toBe('machine.alarm')
    expect(seekErrorFlags(e).restored).toBe(true)
    expect(t.settings()).toEqual({ 20: 0, 21: 1 })
  })

  // through the GrblSender: its banner check (the board's own restart, "position lost") and
  // timing; the reset the host sends after a critical alarm crosses the board's own restart
  for (const ownReset of [false, true]) {
    it(`an alarm mid-way through the sender: $21=1 back after the board's restart${ownReset ? ' and our reset' : ''}`, async () => {
      const settings = { ...BOARD, 21: 1 }
      const emu = expectOk(
        GrblEmulator.create({
          settings,
          homing: true,
          trace: false,
          position: [-150, -100, -40],
          build: { letters: 'VMZHL', blocks: 35, rx: 254 },
          bannerAfterHoming: true,
          hardLimitsArmedAtStart: true,
          restartAfterHardLimit: 630,
        }),
      )
      const r = await connected(emu)
      expectOk(await drive(r.clock, r.sender.command('$H')))
      await drive(r.clock, r.sender.bannerChecked())
      const [x, y, z] = emu.status().mpos
      emu.setLimitSwitches({
        x: { min: x - 302, max: x + 3 },
        y: { min: y - 199, max: y + 3 },
        z: { max: z + 3 },
      })
      const sender = r.sender
      let fired = false
      const seekPort: SeekPort = {
        status: async () => {
          const st = await sender.freshStatus()
          if (st === undefined) return fail('machine.connection', 'no status', { where: 'test' })
          return Ok({
            state: st.state,
            mpos: st.mpos,
            ...(st.pins === undefined ? {} : { pins: st.pins }),
          })
        },
        command: (line) => sender.command(line),
        jogCancel: () => sender.realtime(REALTIME.jogCancel),
        resetCritical: async () => {
          if (ownReset) sender.realtime(REALTIME.reset)
          await new Promise<void>((res) => r.clock.schedule(r.clock.now() + 1000, res))
          return Ok(undefined)
        },
        onAlarm: (f) => sender.onEvent((e) => e.kind === 'alarm' && f(e.code)),
        pause: (ms) => new Promise((res) => r.clock.schedule(r.clock.now() + ms, res)),
        now: () => r.clock.now(),
      }
      const run = runWorkAreaSeek(seekPort, {
        ...boardSpec(settings, ['x']),
        cancelled: () => {
          if (!fired && emu.status().mpos[0] < x - 100) {
            fired = true
            emu.triggerHardLimit()
          }
          return false
        },
      })
      const e = expectErr(await drive(r.clock, run))
      expect(e.code).toBe('machine.alarm')
      expect(seekErrorFlags(e).restored).toBe(true)
      expect(sender.isConnected).toBe(true)
      const now = expectOk(await drive(r.clock, sender.readSettings()))
      expect([now['20'], now['21']]).toEqual([0, 1])
    })
  }
})

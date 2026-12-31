// @module-tag heavy
// The machine host on a serial target, over loopback ports (a GRBL emulator behind a USB-like byte
// stream) with fake wall timers. Spec: docs/modes/run-machine.md#testing, docs/modes/run.md#safety
import { describe, expect, it } from 'vitest'
import { sortPorts } from '../serial'
import { fromWire, type AppResult } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { parseWith } from '../../../shared/parse'
import { FakeTimers } from '../clock.fixture'
import { loopbackSerialPorts, type LoopbackOptions } from '../grbl/loopback.fixture'
import { runMachineHost } from './host'
import { JOG_LEASE_MS } from './jog-leases'
import { longZeroLines } from './long-zero.fixture'
import { HostMessage, PROTOCOL_VERSION, type ConnectedInfo } from './protocol'

const PATH = '/dev/cu.usbmodem1101'
const FAST = { 110: 6000, 111: 6000, 112: 6000, 120: 500, 121: 500, 122: 500 }

function harness(opts: LoopbackOptions = {}) {
  const w = new FakeTimers()
  const ports = loopbackSerialPorts(w, { ...opts, emulator: { settings: FAST, ...opts.emulator } })
  const out: HostMessage[] = []
  let toHost: (m: unknown) => void = () => {}
  runMachineHost(
    {
      post: (m) => {
        const message = expectOk(parseWith(HostMessage, structuredClone(m), 'test'))
        out.push(message)
        // DF1731: main lets a checked program begin
        if (message.type === 'jobReady')
          toHost({ type: 'jobGo', requestId: 'go', jobId: message.jobId, go: true })
      },
      onMessage: (l) => (toHost = l),
    },
    { timers: w, proc: 'worker', serial: ports },
  )
  toHost({ type: 'init', protocol: PROTOCOL_VERSION, logLevel: 'warn' })
  let seq = 0
  const pump = async (done: () => boolean, maxMs = 600_000) => {
    for (let t = 0; t <= maxMs; t += 10) {
      await new Promise((r) => setImmediate(r))
      if (done()) return true
      w.advance(10)
    }
    return false
  }
  const request = async (m: Record<string, unknown>): Promise<AppResult<unknown>> => {
    const requestId = `q${++seq}`
    toHost(structuredClone({ ...m, requestId }))
    const found = () => out.find((x) => x.type === 'reply' && x.requestId === requestId)
    expect(await pump(() => found() !== undefined)).toBe(true)
    const r = found()
    if (r?.type !== 'reply') throw new Error('no reply')
    return fromWire(r.result)
  }
  const connect = (path = PATH) =>
    request({
      type: 'connect',
      target: { kind: 'serial', path, baud: 115_200, machineKey: 'k' },
    })
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((m): m is Extract<HostMessage, { type: T }> => m.type === type)
  return { w, out, ports, pump, request, connect, of }
}

describe('sortPorts', () => {
  it('USB ports first, then by the number in the path', () => {
    const port = (path: string, usb = false) => ({ path, usb })
    const listed = [port('/dev/ttyS10'), port('/dev/ttyS2'), port('/dev/ttyUSB1', true)]
    expect(sortPorts(listed).map((p) => p.path)).toEqual([
      '/dev/ttyUSB1',
      '/dev/ttyS2',
      '/dev/ttyS10',
    ])
  })
})

describe('machine host: serial target (loopback)', () => {
  it('lists ports USB first', async () => {
    const h = harness()
    const ports = expectOk(await h.request({ type: 'listPorts' })) as { path: string }[]
    expect(ports.map((p) => p.path)).toEqual([PATH, '/dev/tty.Bluetooth-Incoming-Port'])
  })

  it('handshakes on the banner, reads $$, starts unhomed and real time', async () => {
    const h = harness({ bannerDelayMs: 1500 })
    const info = expectOk(await h.connect()) as ConnectedInfo
    expect(info).toMatchObject({ target: 'serial', port: { path: PATH, baud: 115_200 } })
    expect(info.homed).toBe(false)
    expect(info.settings['22']).toBe(1)
    expect(info.settings['110']).toBe(6000)
    // the time scale is the virtual machine's only
    const r = await h.request({ type: 'timeScale', scale: 'max' })
    expectErrCode(r, 'run.state')
    expect(r.unwrapErr().issues.map((i) => i.rule)).toContain('virtualOnly')
  })

  it('a board that does not reset on open answers after one 0x18', async () => {
    const h = harness({ silentUntilReset: true })
    expectOk(await h.connect())
    expect(h.ports.opened[0]!.written[0]).toBe(0x18)
  })

  it('refuses an unknown port and a busy one; nothing stays open', async () => {
    expectErrCode(await harness().connect('/dev/nope'), 'machine.connection')
    const h = harness({ openError: 'Resource busy' })
    const r = await h.connect()
    expectErrCode(r, 'machine.connection')
    expect(r.unwrapErr().message).toContain('Resource busy')
    // the host is free for another attempt
    expectErrCode(await h.connect(), 'machine.connection')
  })

  it('homes although GRBL is silent during $H (no watchdog loss)', async () => {
    const h = harness()
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(h.of('event').filter((e) => e.kind === 'connectionLost')).toEqual([])
    expect(h.of('status').at(-1)?.status).toMatchObject({ state: 'Idle', homed: true })
  })

  // DF167: the stored work zero across sessions (docs/modes/run.md#work-zero-across-sessions-df167)
  it('connect and homing read the stored G54 and never write it', async () => {
    const h = harness({
      emulator: { position: [-150, -100, -40], workOffset: [-312.5, -201, -61.25] },
    })
    expectOk(await h.connect())
    const statuses = () => h.of('status').map((m) => m.status)
    // before homing: the controller's G54, reported as it is (valid once homed)
    expect(await h.pump(() => statuses().length > 0)).toBe(true)
    expect(statuses().at(-1)).toMatchObject({ homed: false, workZero: [-312.5, -201, -61.25] })
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(statuses().at(-1)).toMatchObject({ homed: true, workZero: [-312.5, -201, -61.25] })
    const sent = new TextDecoder().decode(new Uint8Array(h.ports.opened[0]!.written))
    expect(sent).toContain('$H')
    expect(sent).not.toMatch(/G10|G92/)
  })

  for (const silentHoming of [true, 'drop'] as const)
    it(`a real-length silent homing (about 1 min): Homing, then homed with the position (DF87, ${String(silentHoming)})`, async () => {
      // GRBL defaults for the homing rates, from the middle of the travel: ~1 min with no report
      const h = harness({
        emulator: {
          settings: { ...FAST, 24: 25, 25: 200, 27: 3 },
          position: [-150, -100, -40],
          silentHoming,
        },
      })
      expectOk(await h.connect())
      const t0 = h.w.now()
      const statuses = () => h.of('status').map((m) => m.status)
      const home = h.request({ type: 'machine', action: { kind: 'home' } })
      // the badge's state while $H is out: Home, not the Idle of the last report
      expect(await h.pump(() => statuses().at(-1)?.state === 'Home')).toBe(true)
      expect(statuses().at(-1)?.homed).toBe(false)
      expectOk(await home)
      expect(h.w.now() - t0).toBeGreaterThan(40_000)
      expect(h.of('event').filter((e) => e.kind === 'connectionLost')).toEqual([])
      const last = statuses().at(-1)!
      expect(last).toMatchObject({ state: 'Idle', homed: true })
      expect(last.mpos).toEqual([-3, -3, -3])
      // still connected and polling seconds later
      await h.pump(() => false, 5000)
      expect(h.of('event').filter((e) => e.kind === 'connectionLost')).toEqual([])
      expectOk(
        await h.request({ type: 'machine', action: { kind: 'jog', by: [-1, 0, 0], feed: 500 } }),
      )
    })

  it('a controller that resets on its own while idle keeps homed: GRBL kept the position (M2, DF87 follow-up)', async () => {
    const h = harness()
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(h.of('status').at(-1)?.status.homed).toBe(true)
    // a reset DFYOM did not send, while Idle: the banner, then Idle
    h.ports.opened[0]!.emulator.receive(Uint8Array.of(0x18))
    expect(
      await h.pump(() =>
        h
          .of('event')
          .some(
            (e) =>
              e.kind === 'reset' &&
              e.data['expected'] === false &&
              e.data['positionLost'] === false,
          ),
      ),
    ).toBe(true)
    expect(h.of('status').at(-1)?.status.homed).toBe(true)
  })

  it('a controller that resets on its own during motion is no longer homed (M2)', async () => {
    const h = harness()
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', by: [-1, 0, 0], feed: 500, continuous: true },
      }),
    )
    const emu = h.ports.opened[0]!.emulator
    expect(await h.pump(() => emu.status().state === 'Jog')).toBe(true)
    // ALARM:3, Alarm, then the banner
    emu.receive(Uint8Array.of(0x18))
    expect(
      await h.pump(
        () =>
          h.of('event').some((e) => e.kind === 'reset' && e.data['positionLost'] === true) &&
          h.of('status').at(-1)?.status.homed === false,
      ),
    ).toBe(true)
  })

  it('a fork that prints its banner when $H ends: homed, with the position (DF87 follow-up)', async () => {
    const h = harness({ emulator: { bannerAfterHoming: true, settings: { ...FAST, 27: 3 } } })
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(await h.pump(() => h.of('event').some((e) => e.kind === 'reset'))).toBe(true)
    expect(h.of('event').find((e) => e.kind === 'reset')?.data).toEqual({
      expected: false,
      positionLost: false,
    })
    await h.pump(() => false, 500)
    const last = h.of('status').at(-1)!.status
    expect(last).toMatchObject({ state: 'Idle', homed: true })
    expect(last.mpos).toEqual([-3, -3, -3])
    expect(h.of('event').filter((e) => e.kind === 'connectionLost')).toEqual([])
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [-1, 0, 0], feed: 500 } }),
    )
  })

  it('a banner after $H followed by Alarm: machine.reset, not homed (DF87 follow-up)', async () => {
    const h = harness({ emulator: { bannerAfterHoming: 'alarm' } })
    expectOk(await h.connect())
    const r = await h.request({ type: 'machine', action: { kind: 'home' } })
    expectErrCode(r, 'machine.reset')
    expect(h.of('event').find((e) => e.kind === 'reset')?.data).toEqual({
      expected: false,
      positionLost: true,
    })
    expect(await h.pump(() => h.of('status').at(-1)?.status.homed === false)).toBe(true)
  })

  it('a continuous jog goes to the travel edge until cancelled (M3)', async () => {
    const h = harness()
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const port = h.ports.opened[0]!
    const jog = (by: number[]) =>
      h.request({ type: 'machine', action: { kind: 'jog', by, feed: 2000, continuous: true } })
    // one axis only
    const two = await jog([1, 1, 0])
    expectErrCode(two, 'input.malformed')
    expect(two.unwrapErr().issues[0]?.rule).toBe('oneAxis')
    // -X: to -travel ($130), an absolute machine move
    const before = port.written.length
    expectOk(await jog([-1, 0, 0]))
    const sent = String.fromCharCode(...port.written.slice(before))
    expect(sent).toMatch(/\$J=G21 G53 G90 X-\d+(\.\d+)? F2000/)
    const x0 = h.of('status').at(-1)!.status.mpos[0]
    expect(await h.pump(() => (h.of('status').at(-1)?.status.mpos[0] ?? 0) < x0 - 5)).toBe(true)
    expectOk(await h.request({ type: 'machine', action: { kind: 'jogCancel' } }))
    expect(await h.pump(() => h.of('status').at(-1)?.status.state === 'Idle')).toBe(true)
    // +X runs to 0, then +X again is at the edge
    expectOk(await jog([1, 0, 0]))
    expect(
      await h.pump(() => {
        const s = h.of('status').at(-1)?.status
        return s?.state === 'Idle' && Math.abs(s.mpos[0]) < 1e-3
      }),
    ).toBe(true)
    const edge = await jog([1, 0, 0])
    expectErrCode(edge, 'run.travel')
    expect(edge.unwrapErr().frames[0]?.data).toMatchObject({ axis: 'x', atEdge: true, max: 0 })
  })

  it('a jog without an answer fails alone; homed, G54 and the position stand (DF1660)', async () => {
    const h = harness({ emulator: { workOffset: [-312.5, -201, -61.25] } })
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const port = h.ports.opened[0]!
    const act = (action: object) => h.request({ type: 'machine', action })
    const jogs = () => String.fromCharCode(...port.written).split('$J=').length - 1
    const mpos = () => h.of('status').at(-1)!.status.mpos
    const down = { kind: 'jog', by: [0, 0, -0.1], feed: 1000 }
    const before = mpos()
    port.answer = (line) => (line.startsWith('$J=') ? [] : undefined)
    for (const jog of [down, { kind: 'jog', by: [0, -1, 0], feed: 2700, continuous: true }]) {
      const sent = jogs()
      const lost = await act(jog)
      expectErrCode(lost, 'run.state')
      expect(lost.unwrapErr().issues[0]?.rule).toBe('jogUnconfirmed')
      // the next click comes before anyone can have read it
      expect((await act(down)).unwrapErr().issues[0]?.rule).toBe('jogUnconfirmed')
      expect(jogs()).toBe(sent + 1)
      await h.pump(() => false, 1100)
    }
    expect(h.of('event').filter((e) => e.kind === 'connectionLost')).toEqual([])
    expect(h.of('status').at(-1)!.status).toMatchObject({
      state: 'Idle',
      homed: true,
      mpos: before,
      workZero: [-312.5, -201, -61.25],
    })
    port.answer = undefined
    expectOk(await act(down))
    expect(await h.pump(() => Math.abs(mpos()[2] - before[2] + 0.1) < 1e-6, 2000)).toBe(true)
  })

  describe('a held jog goes on only while its lease lives (DF1514)', () => {
    const CANCEL = 0x85
    async function homed() {
      const h = harness()
      expectOk(await h.connect())
      expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
      const port = h.ports.opened[0]!
      const cancels = () => port.written.filter((b) => b === CANCEL).length
      const lease = (step: string, id = '1:a') =>
        h.request({ type: 'jogLease', lease: id, step }).then(expectOk)
      const hold = (id = '1:a') =>
        h.request({
          type: 'machine',
          action: { kind: 'jog', by: [-1, 0, 0], feed: 600, continuous: true, lease: id },
        })
      const state = () => h.of('status').at(-1)?.status.state
      return { ...h, port, cancels, lease, hold, state }
    }

    it('no renewal: the host cancels it itself; the next hold goes', async () => {
      const h = await homed()
      await h.lease('start')
      expectOk(await h.hold())
      const t0 = h.w.t
      expect(await h.pump(() => h.cancels() === 1, 5_000)).toBe(true)
      expect(h.w.t - t0).toBeLessThanOrEqual(JOG_LEASE_MS + 100)
      expect(await h.pump(() => h.state() === 'Idle', 5_000)).toBe(true)
      expect(await h.lease('renew')).toBe(false)
      await h.lease('start', '1:b')
      expectOk(await h.hold('1:b'))
      expect(await h.pump(() => h.state() === 'Jog', 5_000)).toBe(true)
    })

    it('a slow but living window keeps it; its release or end cancels at once', async () => {
      const h = await homed()
      await h.lease('start')
      expectOk(await h.hold())
      for (let i = 0; i < 6; i++) {
        const next = h.w.t + JOG_LEASE_MS - 200
        await h.pump(() => h.w.t >= next)
        expect(await h.lease('renew')).toBe(true)
      }
      expect(h.cancels()).toBe(0)
      expect(h.state()).toBe('Jog')
      await h.lease('end')
      expect(h.cancels()).toBe(1)
    })

    it('another window’s lease says nothing about this hold', async () => {
      const h = await homed()
      await h.lease('start')
      await h.lease('start', '2:a')
      expectOk(await h.hold())
      await h.lease('end', '2:a')
      expect(h.cancels()).toBe(0)
      // and its renewals do not keep it
      await h.lease('start', '2:b')
      for (let i = 0; i < 8; i++) {
        const next = h.w.t + 250
        await h.pump(() => h.w.t >= next)
        await h.lease('renew', '2:b')
      }
      expect(h.cancels()).toBe(1)
    })

    it('a jog that comes after its lease ended is never sent', async () => {
      const h = await homed()
      const before = h.port.written.length
      expectErrCode(await h.hold(), 'op.aborted')
      await h.lease('start')
      await h.lease('end')
      expectErrCode(await h.hold(), 'op.aborted')
      const sent = String.fromCharCode(...h.port.written.slice(before))
      expect(sent).not.toContain('$J')
    })

    it('ended while GRBL takes the line: cancelled again once it is accepted', async () => {
      const h = await homed()
      await h.lease('start')
      const sent = h.hold()
      await h.lease('end')
      await sent
      expect(h.cancels()).toBe(2)
      expect(await h.pump(() => h.state() === 'Idle', 5_000)).toBe(true)
    })

    it('a jog without a lease runs to its end', async () => {
      const h = await homed()
      const jog = { kind: 'jog', by: [-40, 0, 0], feed: 600 }
      expectOk(await h.request({ type: 'machine', action: jog }))
      expect(await h.pump(() => h.state() === 'Jog', 5_000)).toBe(true)
      expect(await h.pump(() => h.state() === 'Idle', 10_000)).toBe(true)
      expect(h.cancels()).toBe(0)
    })
  })

  it('a jog of some axes leaves the others out of its line and where they are (DF1479)', async () => {
    const h = harness()
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const jog = (axes: string[], to: number[]) =>
      h.request({ type: 'machine', action: { kind: 'jog', to, axes, feed: 2000 } })
    const port = h.ports.opened[0]!
    const from = [...h.of('status').at(-1)!.status.mpos]
    const before = port.written.length
    // the Z given for a left-out axis is not read, so it is not checked against the travel either
    expectOk(await jog(['x', 'y'], [-20, -30, 9999]))
    const sent = String.fromCharCode(...port.written.slice(before))
    expect(sent).toContain('$J=G21 G53 G90 X-20 Y-30 F2000')
    const at = () => h.of('status').at(-1)?.status
    expect(await h.pump(() => at()?.state === 'Idle' && at()?.mpos[1] === -30)).toBe(true)
    expect(at()?.mpos).toEqual([-20, -30, from[2]])
    // an axis named is checked as ever
    expectErrCode(await jog(['x'], [9999, -30, 0]), 'run.travel')
    expectErrCode(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', by: [1, 0, 0], axes: ['x'], feed: 2000 },
      }),
      'input.malformed',
    )
  })

  it('a pulled cable is a lost connection', async () => {
    const h = harness()
    expectOk(await h.connect())
    h.ports.opened[0]!.unplug()
    expect(await h.pump(() => h.of('event').some((e) => e.kind === 'connectionLost'))).toBe(true)
    const lost = h.of('event').find((e) => e.kind === 'connectionLost')
    expect(JSON.stringify(lost?.data)).toContain('device disconnected')
  })

  it('disconnect resets the controller (0x18) and closes the port', async () => {
    const h = harness()
    expectOk(await h.connect())
    const port = h.ports.opened[0]!
    const before = port.written.length
    expectOk(await h.request({ type: 'disconnect' }))
    expect(port.written.slice(before)).toContain(0x18)
    expect(port.isClosed).toBe(true)
  })
})

describe('machine host: probing and overrides (M4, M6)', () => {
  const probe = { kind: 'probeZ', plateThickness: 5, maxTravel: 25, feed: 300, retract: 2 }
  const sentText = (h: ReturnType<typeof harness>, from = 0) =>
    String.fromCharCode(...h.ports.opened[0]!.written.slice(from))

  it('probes Z: G38.2, G54 Z = contact − plate, retract, modal state back', async () => {
    const h = harness({ emulator: { probePlate: -10 } })
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const before = h.ports.opened[0]!.written.length
    const r = expectOk(await h.request({ type: 'machine', action: probe })) as {
      workZero: number[]
      contact: number[]
    }
    expect(r.contact[2]).toBeCloseTo(-10, 3)
    expect(r.workZero[2]).toBeCloseTo(-15, 3)
    const sent = sentText(h, before)
    expect(sent).toMatch(/G21 G90 G38\.2 Z-26(\.0+)? F300/)
    expect(sent).toContain('G21 G10 L2 P1 Z-15')
    expect(sent).toContain('G21 G53 G0 Z-8')
    expect(sent).toContain('G21 G90 G0\n')
    const s = h.of('status').at(-1)!.status
    expect(s).toMatchObject({ state: 'Idle', homed: true })
    expect(s.mpos[2]).toBeCloseTo(-8, 3)
    expect(s.workZero[2]).toBeCloseTo(-15, 3)
  })

  it('a miss is ALARM:5 (homed kept); unlock puts the modal state back', async () => {
    const h = harness()
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const r = await h.request({ type: 'machine', action: probe })
    expectErrCode(r, 'machine.alarm')
    expect(r.unwrapErr().frames[0]?.data).toMatchObject({ code: 5 })
    expect(h.of('status').at(-1)!.status).toMatchObject({ homed: true, alarm: { code: 5 } })
    // GRBL refuses gCode in Alarm: nothing else moves
    expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [0, 0, 1], feed: 500 } }),
      'run.state',
    )
    const before = h.ports.opened[0]!.written.length
    expectOk(await h.request({ type: 'machine', action: { kind: 'unlock' } }))
    expect(sentText(h, before)).toMatch(/\$X\nG21 G90 G0\n/)
    expect(await h.pump(() => h.of('status').at(-1)?.status.alarm === undefined)).toBe(true)
  })

  it('the probe never targets below the travel', async () => {
    const h = harness({ emulator: { settings: { ...FAST, 132: 20 } } })
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const before = h.ports.opened[0]!.written.length
    // from Z −1 with 20 mm travel: at most 18.99 mm down, a miss without a soft-limit alarm
    const r = await h.request({ type: 'machine', action: probe })
    expect(r.unwrapErr().frames[0]?.data).toMatchObject({ code: 5 })
    expect(sentText(h, before)).toMatch(/G38\.2 Z-19\.99/)
  })

  // DF170: Probe Z from the tool-change height (the top of Z), more than 25 mm above the plate
  const fromTop = { kind: 'probeZ', plateThickness: 5, feed: 150, retract: 2 }

  it('DF170: from the tool-change height the seek goes down to the plate, then a slow probe', async () => {
    const h = harness({ emulator: { probePlate: -80, settings: { ...FAST, 132: 100 } } })
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(h.of('status').at(-1)!.status.mpos[2]).toBeCloseTo(-1, 3)
    const before = h.ports.opened[0]!.written.length
    const r = expectOk(await h.request({ type: 'machine', action: fromTop })) as {
      workZero: number[]
      contact: number[]
    }
    const sent = sentText(h, before)
    // the seek is bounded by the bottom of the travel (−100, 0.01 mm inside), not 25 mm
    expect(sent).toMatch(/G21 G90 G38\.2 Z-99\.99 F150\n/)
    // back off 2 mm, the slow probe toward 2 mm past the seek's contact
    expect(sent).toContain('G21 G53 G0 Z-78\n')
    expect(sent).toMatch(/G21 G90 G38\.2 Z-82 F25\n/)
    expect(r.contact[2]).toBeCloseTo(-80, 3)
    expect(r.workZero[2]).toBeCloseTo(-85, 3)
    expect(h.of('status').at(-1)!.status.mpos[2]).toBeCloseTo(-78, 3)
  })

  it('DF170: no plate: the seek stops at the bottom of the travel (ALARM:5, homed kept), or 1 mm above a known bed', async () => {
    const h = harness({ emulator: { settings: { ...FAST, 132: 100 } } })
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const r = await h.request({ type: 'machine', action: fromTop })
    expectErrCode(r, 'machine.alarm')
    expect(r.unwrapErr().frames[0]?.data).toMatchObject({ code: 5 })
    // the alarm comes at the end of the probe move: at the bound, never past it
    expect(await h.pump(() => (h.of('status').at(-1)?.status.mpos[2] ?? 0) < -99.98, 5_000)).toBe(
      true,
    )
    const s = h.of('status').at(-1)!.status
    expect(s).toMatchObject({ homed: true, alarm: { code: 5 } })
    expect(s.mpos[2]).toBeGreaterThanOrEqual(-99.99 - 1e-6)
    // unlock, back up; a bed known 70 mm down: the seek stops 1 mm above it
    expectOk(await h.request({ type: 'machine', action: { kind: 'unlock' } }))
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', to: [-1, -1, -1], feed: 6000 } }),
    )
    await h.pump(() => {
      const st = h.of('status').at(-1)?.status
      return st?.state === 'Idle' && Math.abs(st.mpos[2] + 1) < 1e-3
    })
    expectOk(await h.request({ type: 'machine', action: { kind: 'floor', floor: { plane: -70 } } }))
    const before = h.ports.opened[0]!.written.length
    const again = await h.request({ type: 'machine', action: fromTop })
    expect(again.unwrapErr().frames[0]?.data).toMatchObject({ code: 5 })
    expect(sentText(h, before)).toMatch(/G38\.2 Z-69 F150/)
    expect(await h.pump(() => (h.of('status').at(-1)?.status.mpos[2] ?? 0) < -68.99, 5_000)).toBe(
      true,
    )
    expect(h.of('status').at(-1)!.status.mpos[2]).toBeGreaterThanOrEqual(-69 - 1e-6)
  })

  it('DF170: not homed the position is unknown: the seek keeps the 25 mm default', async () => {
    const h = harness()
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'unlock' } }))
    const before = h.ports.opened[0]!.written.length
    const r = await h.request({ type: 'machine', action: fromTop })
    expect(r.unwrapErr().frames[0]?.data).toMatchObject({ code: 5 })
    expect(sentText(h, before)).toMatch(/G38\.2 Z-25 F150/)
  })

  it('overrides send one real-time byte and report Ov; a reset puts them at 100 %', async () => {
    const h = harness()
    expectOk(await h.connect())
    const port = h.ports.opened[0]!
    const ov = (which: string, action: string) =>
      h.request({ type: 'machine', action: { kind: 'override', which, action } })
    expect(expectOk(await ov('feed', '+10'))).toMatchObject({ overrides: { feed: 110 } })
    expect(port.written).toContain(0x91)
    expect(expectOk(await ov('rapid', '25'))).toMatchObject({ overrides: { rapid: 25 } })
    expect(expectOk(await ov('spindle', '-10'))).toMatchObject({
      overrides: { feed: 110, rapid: 25, spindle: 90 },
    })
    expectErrCode(await ov('rapid', '+10'), 'input.malformed')
    expectOk(await h.request({ type: 'machine', action: { kind: 'reset' } }))
    expect(await h.pump(() => h.of('status').at(-1)?.status.overrides?.feed === 100)).toBe(true)
    expect(h.of('status').at(-1)!.status.overrides).toEqual({
      feed: 100,
      rapid: 100,
      spindle: 100,
    })
  })
})

// Hardening DF172 R2: docs/modes/run-tool-setter-outline.md#tests-plan (Host, emulator)
describe('machine host: the tool setter (DF172 R2)', () => {
  const spot = [-280, -20] as const
  // an 18 mm stock with its top at machine Z −50 (tool 1), a 10 mm plate on the spoilboard at the
  // setter spot: its top 8 mm below the stock top
  const plate = (top: number) => ({
    kind: 'box' as const,
    min: [spot[0] - 15, spot[1] - 15, top - 10] as const,
    max: [spot[0] + 15, spot[1] + 15, top] as const,
  })
  const settings = { ...FAST, 130: 300, 131: 200, 132: 100 }
  const setter = (step: string) => ({
    type: 'machine',
    action: { kind: 'probeSetter', step, spot, feed: 300, slowFeed: 50, retract: 2 },
  })
  const sentText = (h: ReturnType<typeof harness>, from = 0) =>
    String.fromCharCode(...h.ports.opened[0]!.written.slice(from))

  async function ready() {
    const h = harness({ emulator: { settings, probeScene: { targets: [plate(-58)] } } })
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    // Z zeroed on the stock top with tool 1: from MPos Z −1, WPos Z 49 → G54 Z −50
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'setWorkZero', axes: ['z'], values: [0, 0, 49] },
      }),
    )
    const jogTo = async (to: readonly [number, number, number]) => {
      // a probe's retract may still be moving when its reply comes
      await h.pump(() => h.of('status').at(-1)?.status.state === 'Idle')
      expectOk(await h.request({ type: 'machine', action: { kind: 'jog', to, feed: 6000 } }))
      expect(
        await h.pump(() => {
          const s = h.of('status').at(-1)?.status
          return (
            s?.state === 'Idle' &&
            Math.hypot(s.mpos[0] - to[0], s.mpos[1] - to[1], s.mpos[2] - to[2]) < 1e-3
          )
        }),
      ).toBe(true)
    }
    await jogTo([spot[0], spot[1], -1])
    return { h, jogTo }
  }

  it('measure, tool swap, re-zero: the new tool’s Z 0 lands on the stock top', async () => {
    const { h, jogTo } = await ready()
    const m = expectOk(await h.request(setter('measure'))) as { contact: number; height: number }
    expect(m.contact).toBeCloseTo(-58, 3)
    expect(m.height).toBeCloseTo(-8, 3)
    // nothing written by the measure
    expect(h.of('status').at(-1)!.status.workZero[2]).toBeCloseTo(-50, 3)
    expect(h.of('status').at(-1)!.status.toolSetter).toMatchObject({
      height: expect.closeTo(-8, 3),
      lowestContact: expect.closeTo(-58, 3),
    })
    // the operator changes to a bit reaching 3 mm further down, back at the top
    await jogTo([spot[0], spot[1], -1])
    h.ports.opened[0]!.emulator.setToolLength(3)
    const before = h.ports.opened[0]!.written.length
    const r = expectOk(await h.request(setter('rezero'))) as {
      contact: number
      workZero: number[]
    }
    expect(r.contact).toBeCloseTo(-55, 3)
    // the seek is bounded 30 mm below the lowest contact (−58): down to machine Z −88, not the
    // travel; G38.2 targets work coordinates (G54 Z −50): Z −38
    expect(sentText(h, before)).toMatch(/G21 G90 G38\.2 Z-38 F300\n/)
    expect(sentText(h, before)).toContain('G21 G10 L2 P1 Z-47\n')
    // the new tool's tip, physically 3 mm below the reported Z, is at the stock top (−50) at Z 0
    expect(r.workZero[2]! - 3).toBeCloseTo(-50, 3)
    const s = h.of('status').at(-1)!.status
    expect(s.toolSetter?.stale).toBeUndefined()
    expect(s).toMatchObject({ state: 'Idle', homed: true })
    // a Check with the same tool reads the same height: refreshed
    await jogTo([spot[0], spot[1], -1])
    const c = expectOk(await h.request(setter('check'))) as { drift: number; stale?: string }
    expect(c.drift).toBeLessThan(0.002)
    expect(c.stale).toBeUndefined()
  })

  it('refuses off the spot, unhomed and without a valid reference', async () => {
    const { h, jogTo } = await ready()
    const none = expectErrCode(await h.request(setter('rezero')), 'run.state')
    expect(none.issues[0]?.rule).toBe('noSetterReference')
    expectOk(await h.request(setter('measure')))
    await jogTo([spot[0] + 1, spot[1], -1])
    const off = expectErrCode(await h.request(setter('rezero')), 'run.state')
    expect(off.issues[0]?.rule).toBe('notAtSetter')
    // Set Z zero after the measure: the reference is stale, the re-zero refused
    await jogTo([spot[0], spot[1], -1])
    expectOk(await h.request({ type: 'machine', action: { kind: 'setWorkZero', axes: ['z'] } }))
    expect(
      await h.pump(() => h.of('status').at(-1)?.status.toolSetter?.stale === 'zeroChanged'),
    ).toBe(true)
    const stale = expectErrCode(await h.request(setter('rezero')), 'run.state')
    expect(stale.issues[0]).toMatchObject({ rule: 'staleSetterReference', message: 'zeroChanged' })
    expect(stale.message).toContain('Z zero changed after the setter reference was measured')
    // clear forgets it
    expectOk(await h.request(setter('clear')))
    expect(await h.pump(() => h.of('status').at(-1)?.status.toolSetter === undefined)).toBe(true)
    // not homed: refused before anything moves
    expectOk(await h.request({ type: 'machine', action: { kind: 'forgetHoming' } }))
    const unhomed = expectErrCode(await h.request(setter('measure')), 'run.state')
    expect(unhomed.issues[0]?.rule).toBe('notHomed')
  })

  it('a check that reads the setter 0.43 mm off marks the reference stale (the plate moved)', async () => {
    const { h, jogTo } = await ready()
    expectOk(await h.request(setter('measure')))
    h.ports.opened[0]!.emulator.setProbeScene({ targets: [plate(-57.57)] })
    await jogTo([spot[0], spot[1], -1])
    const c = expectOk(await h.request(setter('check'))) as { drift: number; stale?: string }
    expect(c.drift).toBeCloseTo(0.43, 3)
    expect(c.stale).toBe('drift')
    expect(h.of('status').at(-1)!.status.toolSetter?.stale).toBe('drift')
    expectErrCode(await h.request(setter('rezero')), 'run.state')
  })

  it('at a run’s tool change onto a faced floor: a miss keeps the run waiting; the re-zero sets Z on the floor', async () => {
    const { h, jogTo } = await ready()
    expectOk(await h.request(setter('measure')))
    const lines = [
      'G21 G90 G54',
      'G0 Z5',
      'G0 X-150 Y-100',
      'G1 Z-1 F300',
      'G0 Z10',
      '(Z0 for tool 2: Facing 1 floor, 0.50 below the stock top)',
      '(DFYOM TOOL CHANGE 2: 3 mm flat)',
      'M0 ;Install T2 3 mm flat, then zero Z on Facing 1 floor',
      'G90 G94 G17 G21',
      'G0 Z5',
      'M30',
    ]
    const workZero = h.of('status').at(-1)!.status.workZero
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: { lines, sections: [] },
        expect: { workZero, machineKey: 'k', target: 'serial' },
      }),
    )
    expect(await h.pump(() => h.of('status').at(-1)?.status.job?.phase === 'toolChange')).toBe(true)
    // the plate knocked off the setter: the probe misses, the run keeps waiting, nothing written
    const emu = h.ports.opened[0]!.emulator
    emu.setProbeScene({ targets: [] })
    emu.setToolLength(3)
    await jogTo([spot[0], spot[1], -1])
    expectErrCode(await h.request(setter('rezero')), 'machine.alarm')
    let s = h.of('status').at(-1)!.status
    expect(s.job?.phase).toBe('toolChange')
    expect(s.workZero[2]).toBeCloseTo(-50, 3)
    // unlock, the plate back, the re-zero: Z 0 on the faced floor (level −0.5) for tool 2
    expectOk(await h.request({ type: 'machine', action: { kind: 'unlock' } }))
    emu.setProbeScene({ targets: [plate(-58)] })
    await jogTo([spot[0], spot[1], -1])
    const r = expectOk(await h.request(setter('rezero'))) as { workZero: number[] }
    expect(r.workZero[2]! - 3).toBeCloseTo(-50.5, 3)
    expect(await h.pump(() => h.of('status').at(-1)?.status.zeroLevel === -0.5)).toBe(true)
    s = h.of('status').at(-1)!.status
    expect(s.job?.phase).toBe('toolChange')
    expect(s.toolSetter?.stale).toBeUndefined()
    await jogTo([spot[0], spot[1], -1])
    expectOk(
      await h.request({
        type: 'jobControl',
        jobId: 'j1',
        action: 'continue',
        expect: { toolChange: 2 },
      }),
    )
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    expectOk(fromWire(h.of('jobEnd')[0]!.result))
  })

  // docs/modes/z-reference.md#a-long-surface-name-df1552
  describe('surfaces whose names fill the line (DF1552)', () => {
    /** Starts the program; at each tool change `at(n)`; to its end. */
    async function through(
      { h, jogTo }: Awaited<ReturnType<typeof ready>>,
      levels: readonly number[],
      at: (n: number) => Promise<void>,
    ) {
      const { workZero } = h.of('status').at(-1)!.status
      expectOk(
        await h.request({
          type: 'jobStart',
          jobId: 'j1',
          program: { lines: longZeroLines(levels, [-150, -100]), sections: [] },
          expect: { workZero, machineKey: 'k', target: 'serial' },
        }),
      )
      for (let n = 2; n <= levels.length; n++) {
        const waits = () => h.of('status').at(-1)?.status.job
        expect(
          await h.pump(() => waits()?.phase === 'toolChange' && waits()?.toolChange?.n === n),
        ).toBe(true)
        await at(n)
        await jogTo([spot[0], spot[1], -1])
        expectOk(
          await h.request({
            type: 'jobControl',
            jobId: 'j1',
            action: 'continue',
            expect: { toolChange: n },
          }),
        )
      }
      expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
      expectOk(fromWire(h.of('jobEnd')[0]!.result))
    }

    it('the setter re-zero puts Z 0 on the surface, not on the stock top above it', async () => {
      const r = await ready()
      expectOk(await r.h.request(setter('measure')))
      await through(r, [0, -3], async () => {
        await r.jogTo([spot[0], spot[1], -1])
        const z = expectOk(await r.h.request(setter('rezero'))) as { workZero: number[] }
        expect(z.workZero[2]).toBeCloseTo(-53, 3)
      })
    })

    it('a reference measured on a zero touched off by hand there: the next tool’s Z 0 is not lower', async () => {
      const r = await ready()
      await through(r, [0, -3, 0], async (n) => {
        if (n === 2) {
          // the bit on the surface, 3 mm below the stock top (MPos Z −50)
          await r.jogTo([-150, -100, -53])
          expectOk(
            await r.h.request({
              type: 'machine',
              action: { kind: 'setWorkZero', axes: ['z'], values: [0, 0, 0] },
            }),
          )
          await r.jogTo([spot[0], spot[1], -1])
          expectOk(await r.h.request(setter('measure')))
          return
        }
        await r.jogTo([spot[0], spot[1], -1])
        const z = expectOk(await r.h.request(setter('rezero'))) as { workZero: number[] }
        expect(z.workZero[2]).toBeCloseTo(-50, 3)
      })
    })

    it('the zero says which surface it is on: the stock top is where the app counts from', async () => {
      const r = await ready()
      await through(r, [0, -3], async () => {
        await r.jogTo([-150, -100, -53])
        expectOk(
          await r.h.request({
            type: 'machine',
            action: { kind: 'setWorkZero', axes: ['z'], values: [0, 0, 0] },
          }),
        )
      })
      // Go to, the outline trace and quick cuts take G54 Z − this for the stock top
      const s = r.h.of('status').at(-1)!.status
      expect(s.workZero[2] - (s.zeroLevel ?? 0)).toBeCloseTo(-50, 3)
    })
  })

  // Hardening DF172 TS3: docs/modes/run-tool-setter-outline.md#implementation-notes-ts3
  it('TS3: restore takes a kept reference (G54 Z unchanged) and its bound; then a new bit re-zeroes on it', async () => {
    const { h, jogTo } = await ready()
    const restore = (kept?: object) => ({
      type: 'machine',
      action: { ...setter('restore').action, ...(kept === undefined ? {} : { kept }) },
    })
    const kept = { height: -8, measuredAt: 1000, lowestContact: -58, workZeroZ: -50 }
    expectErrCode(await h.request(restore()), 'input.malformed')
    const moved = expectErrCode(await h.request(restore({ ...kept, workZeroZ: -49 })), 'run.state')
    expect(moved.issues[0]?.rule).toBe('zeroChanged')
    expect(h.of('status').at(-1)!.status.toolSetter).toBeUndefined()
    const before = h.ports.opened[0]!.written.length
    expect(expectOk(await h.request(restore(kept)))).toEqual({ height: -8 })
    // nothing sent to the controller: no motion, no write
    expect(sentText(h, before).replaceAll('?', '')).toBe('')
    expect(
      await h.pump(() => h.of('status').at(-1)?.status.toolSetter?.lowestContact === -58),
    ).toBe(true)
    expect(h.of('status').at(-1)!.status.toolSetter).toMatchObject({ height: -8, measuredAt: 1000 })
    expect(h.of('status').at(-1)!.status.toolSetter?.stale).toBeUndefined()
    const twice = expectErrCode(await h.request(restore(kept)), 'run.state')
    expect(twice.issues[0]?.rule).toBe('hasSetterReference')
    // a bit 3 mm longer: re-zeroed on the restored reference, the seek bound from its contact
    h.ports.opened[0]!.emulator.setToolLength(3)
    await jogTo([spot[0], spot[1], -1])
    const from = h.ports.opened[0]!.written.length
    const r = expectOk(await h.request(setter('rezero'))) as { workZero: number[] }
    expect(sentText(h, from)).toMatch(/G21 G90 G38\.2 Z-38 F300\n/)
    expect(r.workZero[2]! - 3).toBeCloseTo(-50, 3)
  })

  it('a miss is ALARM:5 at the bound: nothing written, homed kept; an implausible contact is refused', async () => {
    const { h, jogTo } = await ready()
    expectOk(await h.request(setter('measure')))
    // the plate taken away: the seek stops 30 mm below the lowest contact
    h.ports.opened[0]!.emulator.setProbeScene({ targets: [] })
    await jogTo([spot[0], spot[1], -1])
    const before = h.ports.opened[0]!.written.length
    const r = await h.request(setter('rezero'))
    expectErrCode(r, 'machine.alarm')
    expect(r.unwrapErr().frames[0]?.data).toMatchObject({ code: 5 })
    expect(sentText(h, before)).not.toContain('G10')
    expect(await h.pump(() => (h.of('status').at(-1)?.status.mpos[2] ?? 0) < -87.99, 5_000)).toBe(
      true,
    )
    const s = h.of('status').at(-1)!.status
    expect(s).toMatchObject({ homed: true, alarm: { code: 5 } })
    expect(s.mpos[2]).toBeGreaterThanOrEqual(-88 - 1e-6)
    expect(s.workZero[2]).toBeCloseTo(-50, 3)
    // unlock; something 40 mm above the lowest contact (an offset probe hanging below the bit)
    expectOk(await h.request({ type: 'machine', action: { kind: 'unlock' } }))
    h.ports.opened[0]!.emulator.setProbeScene({ targets: [plate(-18)] })
    await jogTo([spot[0], spot[1], -1])
    const high = expectErrCode(await h.request(setter('rezero')), 'run.state')
    expect(high.issues[0]?.rule).toBe('implausibleContact')
    expect(h.of('status').at(-1)!.status.workZero[2]).toBeCloseTo(-50, 3)
  })
})

// Spec: docs/modes/run.md#a-pause-that-meets-a-program-pause-df683
describe('job control at an M0 no report has said yet (DF683)', () => {
  /** The machine at the `M0`, its status reports lost since the motion before it. */
  async function atPause() {
    const h = harness()
    expectOk(await h.connect())
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(await h.pump(() => h.of('status').at(-1)?.status.homed === true)).toBe(true)
    const { mpos, workZero } = h.of('status').at(-1)!.status
    const x = (mpos[0] ?? 0) - workZero[0]
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: {
          lines: ['G21 G90 G54', `G1 X${x - 10} F1200`, 'M0 ;Set spindle', `G1 X${x - 20}`, 'M30'],
          sections: [],
        },
        expect: { workZero, machineKey: 'k', target: 'serial' },
      }),
    )
    const port = h.ports.opened[0]!
    expect(await h.pump(() => port.emulator.status().state === 'Run')).toBe(true)
    port.emulator.loseStatusReplies(1000)
    expect(await h.pump(() => port.emulator.status().state === 'Hold:0')).toBe(true)
    port.emulator.loseStatusReplies(0)
    expect(h.of('status').at(-1)!.status.job?.phase).toBe('streaming')
    const control = (action: string, expected?: object) =>
      h.request({
        type: 'jobControl',
        jobId: 'j1',
        action,
        ...(expected === undefined ? {} : { expect: expected }),
      })
    const phase = () => h.of('status').at(-1)!.status.job?.phase
    const cycleStarts = () => port.written.filter((b) => b === 0x7e).length
    return { h, port, control, phase, cycleStarts }
  }

  it('hold answers at the prompt; resume sends nothing; continue goes on', async () => {
    const { h, control, phase, cycleStarts } = await atPause()
    expectOk(await control('hold'))
    expect(await h.pump(() => phase() === 'programPause')).toBe(true)
    expectOk(await control('resume'))
    expect(phase()).toBe('programPause')
    expect(cycleStarts()).toBe(0)
    expectOk(await control('continue', { pause: 1 }))
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    expectOk(fromWire(h.of('jobEnd')[0]!.result))
    expect(cycleStarts()).toBe(1)
  })

  it('a door there: resume shows the prompt, continue waits for the door to close', async () => {
    const { h, port, control, phase, cycleStarts } = await atPause()
    port.door(true)
    expect(await h.pump(() => phase() === 'held')).toBe(true)
    expectErrCode(await control('resume'), 'run.state')
    port.door(false)
    expectOk(await control('resume'))
    expect(await h.pump(() => phase() === 'programPause')).toBe(true)
    port.door(true)
    const refused = expectErrCode(await control('continue', { pause: 1 }), 'run.state')
    expect(refused.issues[0]?.rule).toBe('doorOpen')
    expect(cycleStarts()).toBe(0)
    port.door(false)
    expectOk(await control('continue', { pause: 1 }))
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    expectOk(fromWire(h.of('jobEnd')[0]!.result))
  })
})

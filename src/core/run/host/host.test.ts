// The machine host over in-memory endpoints with fake wall timers, and the protocol schemas.
// Spec: docs/modes/run-v0.1.md#machine-host-and-protocol, #testing (Host and protocol)
import { describe, expect, it } from 'vitest'
import { fromWire, type AppResult } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { parseWith } from '../../../shared/parse'
import { FakeTimers } from '../clock.fixture'
import { FAST } from '../grbl/emulator.fixture'
import { heightAt } from '../grbl/emulator/probe-scene'
import { virtualBed } from '../bed-map'
import { seekErrorFlags } from '../work-area-seek'
import { runMachineHost } from './host'
import { fail } from '../../../shared/result'
import type { SerialPorts } from '../serial'
import { longZeroLines } from './long-zero.fixture'
import { HostMessage, MainMessage, PROTOCOL_VERSION, type ConnectedInfo } from './protocol'

const KEY = 'machine-key-1'
const SETTINGS = Object.fromEntries(Object.entries(FAST).map(([k, v]) => [k, v]))

/**
 * `loaded`: a loaded machine: promises settle after each wall timer (as in a real event loop), not
 * only after each 10 ms of them, and a clock slice ends after each of its timers
 * (`FakeTimers.loadMs`): a reply that runs ahead of a report already due is seen.
 */
function harness(throttleMs = 100, serial?: SerialPorts, opts: { loaded?: boolean } = {}) {
  const w = new FakeTimers()
  if (opts.loaded === true) w.loadMs = 10
  const out: HostMessage[] = []
  let toHost: (m: unknown) => void = () => {}
  let disconnected = 0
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
    {
      timers: w,
      proc: 'worker',
      throttleMs,
      onDisconnected: () => disconnected++,
      ...(serial === undefined ? {} : { serial }),
    },
  )
  let seq = 0
  const send = (m: Record<string, unknown>) => toHost(structuredClone(m))
  /** Runs fake wall time in 10 ms steps (letting promises settle) until `done()`. */
  const pump = async (done: () => boolean, maxMs = 600_000) => {
    for (let t = 0; t <= maxMs; t += 10) {
      await new Promise((r) => setImmediate(r))
      if (done()) return true
      if (opts.loaded !== true) w.advance(10)
      else
        for (const end = w.now() + 10; w.step(end - w.now());) {
          await new Promise((r) => setImmediate(r))
          if (done()) return true
        }
    }
    return false
  }
  const request = async (m: Record<string, unknown>): Promise<AppResult<unknown>> => {
    const requestId = `q${++seq}`
    // a job start checks what main checked: the G54 it exported with, the machine copy, the target
    const last = out.filter((x) => x.type === 'status').at(-1)
    const expected =
      m['type'] === 'jobStart' && m['expect'] === undefined
        ? {
            expect: {
              workZero: last?.type === 'status' ? last.status.workZero : [0, 0, 0],
              machineKey: KEY,
              target: 'virtual',
            },
          }
        : {}
    send({ ...m, ...expected, requestId })
    const found = () => out.find((x) => x.type === 'reply' && x.requestId === requestId)
    expect(await pump(() => found() !== undefined)).toBe(true)
    const r = found()
    if (r?.type !== 'reply') throw new Error('no reply')
    return fromWire(r.result)
  }
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((m): m is Extract<HostMessage, { type: T }> => m.type === type)
  return { w, out, send, pump, request, of, disconnected: () => disconnected }
}

type Harness = ReturnType<typeof harness>

async function connectedHost(
  h: Harness,
  target: Record<string, unknown> = {},
): Promise<ConnectedInfo> {
  h.send({ type: 'init', protocol: PROTOCOL_VERSION, logLevel: 'info' })
  const r = await h.request({
    type: 'connect',
    target: {
      kind: 'virtual',
      settings: SETTINGS,
      homing: true,
      timeScale: 'max',
      machineKey: KEY,
      ...target,
    },
  })
  return expectOk(r) as ConnectedInfo
}

const lastStatus = (h: Harness) => h.of('status').at(-1)?.status

describe('protocol schemas', () => {
  it('accepts each message and rejects malformed ones', () => {
    const ok = [
      { type: 'init', protocol: 1, logLevel: 'info' },
      {
        type: 'connect',
        requestId: 'a',
        target: {
          kind: 'virtual',
          settings: { '110': 5000 },
          homing: true,
          timeScale: 1,
          machineKey: 'k',
        },
      },
      { type: 'disconnect', requestId: 'a' },
      { type: 'machine', requestId: 'a', action: { kind: 'jog', by: [1, 0, 0], feed: 500 } },
      { type: 'machine', requestId: 'a', action: { kind: 'setWorkZero', axes: ['z'] } },
      {
        type: 'jobStart',
        requestId: 'a',
        jobId: 'j',
        program: { lines: ['G0 X1'], sections: [] },
        expect: { workZero: [0, 0, 0], machineKey: 'k', target: 'virtual' },
      },
      {
        type: 'jobControl',
        requestId: 'a',
        jobId: 'j',
        action: 'continue',
        expect: { toolChange: 2 },
      },
      { type: 'timeScale', requestId: 'a', scale: 'max' },
    ]
    for (const m of ok) expectOk(parseWith(MainMessage, m, 'test'))
    const bad = [
      { type: 'timeScale', requestId: 'a', scale: 101 },
      { type: 'timeScale', requestId: 'a', scale: 0.5 },
      { type: 'machine', requestId: 'a', action: { kind: 'jog', by: [1, 0], feed: 500 } },
      { type: 'machine', requestId: 'a', action: { kind: 'jog', by: [1, 0, 0], feed: 0 } },
      { type: 'machine', requestId: 'a', action: { kind: 'setWorkZero', axes: [] } },
      { type: 'machine', requestId: 'a', action: { kind: 'raw', line: '$H' } },
      { type: 'jobControl', requestId: 'a', jobId: 'j', action: 'pause' },
      {
        type: 'connect',
        requestId: 'a',
        target: { kind: 'serial', settings: {}, homing: true, timeScale: 1 },
      },
      { type: 'connect', target: { kind: 'virtual', settings: {}, homing: true, timeScale: 1 } },
    ]
    for (const m of bad) expectErrCode(parseWith(MainMessage, m, 'test'), 'input.malformed')
    expectOk(parseWith(HostMessage, { type: 'event', kind: 'alarm', data: { code: 2 } }, 't'))
    expectErrCode(
      parseWith(HostMessage, { type: 'status', status: { state: 'Idle' } }, 't'),
      'input.malformed',
    )
  })
})

describe('machine host', () => {
  it('answers init with ready and forwards its log', async () => {
    const h = harness()
    h.send({ type: 'init', protocol: PROTOCOL_VERSION, logLevel: 'info' })
    expect(h.out[0]).toEqual({ type: 'ready', protocol: PROTOCOL_VERSION })
    await h.pump(() => h.of('log').length > 0, 1000)
    const records = h.of('log').flatMap((m) => m.batch) as { msg: string; proc: string }[]
    expect(records[0]).toMatchObject({ msg: 'machine host started', proc: 'worker' })
  })

  it('survives malformed messages and answers them when the request id is readable', async () => {
    const h = harness()
    h.send({ type: 'init', protocol: PROTOCOL_VERSION, logLevel: 'info' })
    h.send({ type: 'machine', requestId: 'x1', action: { kind: 'raw', line: 'G0 X1' } })
    h.send({ nonsense: true })
    const bad = h.of('reply').find((m) => m.requestId === 'x1')
    expectErrCode(fromWire(bad!.result), 'input.malformed')
    expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'home' } }),
      'run.notConnected',
    )
  })

  it('connects in Alarm, refuses a second connect, homes, jogs and sets the work zero', async () => {
    const h = harness()
    const info = await connectedHost(h)
    expect(info).toMatchObject({ version: '1.1h.20190830', homed: false, workZero: [0, 0, 0] })
    expectErrCode(
      await h.request({
        type: 'connect',
        target: { kind: 'virtual', settings: {}, homing: true, timeScale: 1, machineKey: KEY },
      }),
      'run.busy',
    )
    // not homed: no jog and no job
    const jog = await h.request({
      type: 'machine',
      action: { kind: 'jog', by: [-10, 0, 0], feed: 3000 },
    })
    expect(expectErrCode(jog, 'run.state').toJSON().frames[0]?.data).toMatchObject({
      state: 'Alarm',
    })
    expectErrCode(
      await h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: { lines: ['G0 X-1'], sections: [] },
      }),
      'run.state',
    )
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(lastStatus(h)).toMatchObject({ homed: true, state: 'Idle', mpos: [-1, -1, -1] })
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', to: [-100, -200, -10], feed: 3000 },
      }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle' && lastStatus(h)?.mpos[1] === -200)
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [0, 0, -5], feed: 600 } }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle' && lastStatus(h)?.mpos[2] === -15)
    const g54 = expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'setWorkZero', axes: ['x', 'y', 'z'], values: [0, 0, 5] },
      }),
    )
    expect(g54).toEqual([-100, -200, -20])
    expect(lastStatus(h)?.workZero).toEqual([-100, -200, -20])
    await h.pump(() => lastStatus(h)?.wpos[2] === 5)
  })

  it('v0.5 RV4/RV5: a corner probe on the virtual stock with the XYZ plate; the touch readout', async () => {
    const h = harness()
    await connectedHost(h)
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    // the virtual operator's stock: X −200…−100, Y −300…−250, top at Z −50
    const stock = { min: [-200, -300, -70], max: [-100, -250, -50] }
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'virtualStock', stock, touch: false } }),
    )
    // above the plate on the X−/Y− corner (plate 10 thick, 40 square, walls 5 and 4 out)
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', to: [-190, -290, -30], feed: 3000 },
      }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle' && lastStatus(h)?.mpos[2] === -30)
    const r = expectOk(
      await h.request({
        type: 'machine',
        action: {
          kind: 'probeRoutine',
          routine: { cycle: 'corner', corner: [-1, -1] },
          probe: { kind: 'xyzPlate', tipDiameter: 6, plateThickness: 10, wallOffset: [5, 4] },
          reach: 40,
          zDistance: 30,
          depth: 3,
          clearance: 2,
          fastFeed: 300,
          slowFeed: 50,
          moveFeed: 600,
          plateSize: 40,
        },
      }),
    ) as { top: { value: number }; x: { value: number }; y: { value: number } }
    expect(r.top.value).toBeCloseTo(-50, 2)
    expect(r.x.value).toBeCloseTo(-200, 2)
    expect(r.y.value).toBeCloseTo(-300, 2)
    // nothing written; the plate is taken away
    expect(lastStatus(h)?.workZero).toEqual([0, 0, 0])
    // the touch readout: with touch on, the bit's tip (a point) in the stock reads as touching
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'virtualStock', stock, touch: true } }),
    )
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', to: [-150, -280, -55], feed: 3000 },
      }),
    )
    await h.pump(
      () => lastStatus(h)?.state === 'Idle' && lastStatus(h)?.pins?.includes('P') === true,
    )
    expect(lastStatus(h)?.pins).toContain('P')
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'virtualStock', stock, touch: false } }),
    )
    await h.pump(() => lastStatus(h)?.pins?.includes('P') !== true)
    expect(lastStatus(h)?.pins ?? '').not.toContain('P')
  })

  it('v0.5 RV10: surface map points on the virtual stock top, tilted about G54', async () => {
    const h = harness()
    await connectedHost(h)
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const stock = { min: [-200, -300, -70], max: [-100, -250, -50] }
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'virtualStock', stock, touch: false } }),
    )
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', to: [-190, -290, -40], feed: 3000 },
      }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle' && lastStatus(h)?.mpos[2] === -40)
    const point = async (at: [number, number], travelZ: number) =>
      expectOk(
        await h.request({
          type: 'machine',
          action: {
            kind: 'surfacePoint',
            at,
            travelZ,
            zDistance: 25,
            retract: 2,
            fastFeed: 300,
            slowFeed: 50,
            moveFeed: 1000,
          },
        }),
      ) as { z: number }
    const a = await point([-190, -290], -40)
    // G54 is 0 0 0: the tilt is about the machine origin, the top at the stock's (−50)
    expect(a.z).toBeCloseTo(-50 + 0.004 * -190 - 0.002 * -290, 2)
    const b = await point([-150, -290], a.z + 2)
    expect(b.z - a.z).toBeCloseTo(0.004 * 40, 2)
    expect(lastStatus(h)).toMatchObject({ state: 'Idle', workZero: [0, 0, 0] })
    expect(lastStatus(h)?.mpos[2]).toBeCloseTo(b.z + 2, 2)
  })

  it('v0.5 RV11: bed points on the warped virtual bed; the floor then bounds Probe Z', async () => {
    const h = harness()
    await connectedHost(h)
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const stock = { min: [-200, -300, -70], max: [-100, -250, -50] }
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'virtualStock', stock, touch: false } }),
    )
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', to: [-150, -280, -60], feed: 3000 },
      }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle' && lastStatus(h)?.mpos[2] === -60)
    const bed = virtualBed(lastStatus(h)!.envelope!.travel, -70)
    const field = { kind: 'heightField' as const, ...bed }
    const point = expectOk(
      await h.request({
        type: 'machine',
        action: {
          kind: 'surfacePoint',
          at: [-150, -280],
          travelZ: -60,
          zDistance: 25,
          retract: 2,
          fastFeed: 300,
          slowFeed: 50,
          moveFeed: 1000,
          bed: true,
        },
      }),
    ) as { z: number }
    // the bed lies under the virtual stock (its bottom), warped
    expect(point.z).toBeCloseTo(heightAt(field, -150, -280), 2)
    // the floor 3 mm under the tool: Probe Z is refused before it moves (homed)
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'floor', floor: { plane: lastStatus(h)!.mpos[2] - 1.5 } },
      }),
    )
    const refused = expectErrCode(
      await h.request({
        type: 'machine',
        action: { kind: 'probeZ', plateThickness: 5, maxTravel: 25, feed: 300, retract: 2 },
      }),
      'run.travel',
    )
    expect(refused.issues[0]?.rule).toBe('floor')
    // the floor cleared: Probe Z probes again
    expectOk(await h.request({ type: 'machine', action: { kind: 'floor' } }))
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'probeZ', plateThickness: 5, maxTravel: 25, feed: 300, retract: 2 },
      }),
    )
  })

  it('machine frame: envelope, power-up position, queued jogs checked against the travel (DF33, DF34)', async () => {
    const h = harness()
    await connectedHost(h, {
      settings: { ...SETTINGS, '20': 1, '23': 2, '27': 2 },
      position: [-500, -500, -500],
      timeScale: 'max',
    })
    expect(lastStatus(h)).toMatchObject({
      mpos: [-500, -500, -500],
      envelope: { travel: [1000, 1000, 1000], homingMask: 2, pullOff: 2, softLimits: true },
    })
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    // front homing on Y: −travel + pull-off; X and Z: −pull-off
    expect(lastStatus(h)).toMatchObject({ state: 'Idle', mpos: [-2, -998, -2] })
    // three +X 0.8 mm steps sent at once: each checked from where the queued ones end
    const step = { type: 'machine', action: { kind: 'jog', by: [0.8, 0, 0], feed: 100 } }
    expectOk(await h.request(step))
    expectOk(await h.request(step))
    const refused = expectErrCode(await h.request(step), 'run.travel')
    expect(refused.message).toBe('X would leave the travel: max 0 mm, the jog would end at 0.4 mm')
    expect(refused.toJSON().frames[0]?.data).toMatchObject({
      axis: 'x',
      target: expect.closeTo(0.4, 6),
      min: -1000,
      max: 0,
    })
    await h.pump(() => lastStatus(h)?.state === 'Idle')
    expect(lastStatus(h)?.mpos[0]).toBeCloseTo(-0.4, 6)
    // the other end, in words too
    const low = expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [0, -3, 0], feed: 100 } }),
      'run.travel',
    )
    expect(low.message).toContain('Y would leave the travel: min -1000 mm')
  })

  it('v0.5 RV7: the work area bounds jogs while homed; the switch side is the travel (DF171)', async () => {
    const h = harness()
    await connectedHost(h, { settings: { ...SETTINGS, '20': 1, '27': 2 }, timeScale: 'max' })
    const area = { marks: { x: { min: -800, max: -10 } }, margin: 2 }
    expectOk(await h.request({ type: 'machine', action: { kind: 'workArea', area } }))
    // not homed: no inner bound reported
    expect(lastStatus(h)?.envelope?.workArea).toBeUndefined()
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(lastStatus(h)?.envelope?.workArea).toEqual({
      min: [-798, -1000, -1000],
      max: [0, 0, 0],
    })
    // DF171: X homes to +, so the X max mark (−10) is the switch's side and bounds nothing: from
    // the homed X −2 a +1 jog goes toward machine 0; past 0 is the travel (soft limits)
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [1, 0, 0], feed: 500 } }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle')
    const out = expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [2, 0, 0], feed: 500 } }),
      'run.travel',
    )
    expect(out.toJSON().frames[0]?.data).toMatchObject({ axis: 'x', max: 0 })
    expect(out.toJSON().frames[0]?.data?.['workArea']).toBeUndefined()
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [-20, 0, 0], feed: 3000 } }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle')
    // a jog that would end past the area's min less the margin is refused
    const far = expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [-790, 0, 0], feed: 3000 } }),
      'run.travel',
    )
    expect(far.toJSON().frames[0]?.data).toMatchObject({ axis: 'x', min: -798, workArea: true })
    // a continuous jog stops at the area's bound, not the travel
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', by: [-1, 0, 0], feed: 6000, continuous: true },
      }),
    )
    expect(
      await h.pump(() => {
        const st = lastStatus(h)
        return st?.state === 'Idle' && Math.abs(st.mpos[0] + 798) < 1e-3
      }),
    ).toBe(true)
    const edge = expectErrCode(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', by: [-1, 0, 0], feed: 6000, continuous: true },
      }),
      'run.travel',
    )
    expect(edge.toJSON().frames[0]?.data).toMatchObject({ atEdge: true, workArea: true })
    // cleared: the travel again
    expectOk(await h.request({ type: 'machine', action: { kind: 'workArea' } }))
    expect(lastStatus(h)?.envelope?.workArea).toBeUndefined()
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [-1, 0, 0], feed: 500 } }),
    )
  })

  it('DF174: a forced-origin build reports its $I, homes to 0 and jogs within [0, travel] homing to −', async () => {
    const h = harness()
    const build = { letters: 'VMZHL', blocks: 35, rx: 254 }
    const info = await connectedHost(h, {
      settings: { ...SETTINGS, '20': 1, '23': 3, '27': 2 },
      build,
    })
    expect(info).toMatchObject({ version: '1.1h.20190830', build })
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(lastStatus(h)).toMatchObject({
      mpos: [0, 0, 0],
      envelope: { forcedOrigin: true, homingMask: 3 },
    })
    // X homes to −: +X moves into the travel, −X leaves it at machine 0
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [5, 0, 0], feed: 500 } }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle')
    const out = expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [-6, 0, 0], feed: 500 } }),
      'run.travel',
    )
    expect(out.toJSON().frames[0]?.data).toMatchObject({ axis: 'x', min: 0, max: 1000 })
  })

  // the emulator reports during homing: the last report before `$HX`'s `ok` is mid-cycle (Home);
  // on a loaded machine the reply ran ahead of the report asked for after it (flaky commands test)
  it('DF173 G6: after one axis homes, the reply and the next action see Idle at the homed position', async () => {
    const h = harness(100, undefined, { loaded: true })
    await connectedHost(h, { timeScale: 1, build: { letters: 'VMZHL', blocks: 35, rx: 254 } })
    const homed: string[] = []
    for (const [axis, i] of [
      ['Z', 2],
      ['X', 0],
      ['Y', 1],
    ] as const) {
      // each at once after the last reply, with no poll in between
      expectOk(await h.request({ type: 'machine', action: { kind: 'home', axis } }))
      homed.push(axis)
      const status = lastStatus(h)
      expect(status?.state).toBe('Idle')
      expect(status?.mpos[i]).toBeCloseTo(0, 3)
      if (homed.length < 3) expect(status?.homedAxes).toEqual([...homed].sort())
    }
    expect(lastStatus(h)).toMatchObject({ homed: true })
  })

  it('prepare: homes at max speed and places G54', async () => {
    const h = harness()
    const info = await connectedHost(h, { timeScale: 1, prepare: { workZero: [-400, -400, -20] } })
    expect(info).toMatchObject({ homed: true, workZero: [-400, -400, -20] })
    // homing takes 9.6 s at 1×; at max it took (almost) no wall time
    expect(h.w.now()).toBeLessThan(2000)
    expect(lastStatus(h)?.timeScale).toBe(1)
  })

  it('an idle connection keeps polling but posts no unchanged status (P7, idle cost)', async () => {
    const h = harness()
    await connectedHost(h, { timeScale: 1, homing: false })
    await h.pump(() => false, 2000)
    const before = h.of('status').length
    // 10 s of wall time idle: 50 polls at 5 Hz, the same report every time
    await h.pump(() => false, 10_000)
    expect(h.of('status').length).toBe(before)
    // a change is posted at once
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [1, 0, 0], feed: 500 } }),
    )
    expect(await h.pump(() => h.of('status').length > before)).toBe(true)
  })

  it('runs a job: progress, phases, a tool change and throttled status', async () => {
    const h = harness()
    await connectedHost(h, { timeScale: 1, prepare: { workZero: [-500, -500, -50] } })
    const lines = ['G21 G90 G54', 'G0 Z5', 'G1 X50 F3000', 'G0 Z10']
    for (let i = 0; i < 40; i++) lines.push(`G1 X${50 + (i % 2) * 10} Y${i} F3000`)
    lines.push(
      '(DFYOM TOOL CHANGE 2: 3 mm flat, stickout 13 mm exact)',
      'M0',
      'G90 G94 G17 G21',
      'G0 X0 Y0',
      'M30',
    )
    const sections = [
      { fromLine: 1, label: 'pocket1' },
      { fromLine: 45, label: 'tool 2' },
    ]
    const before = h.out.length
    const wallStart = h.w.now()
    expectOk(await h.request({ type: 'jobStart', jobId: 'j1', program: { lines, sections } }))
    expectErrCode(
      await h.request({ type: 'jobStart', jobId: 'j2', program: { lines, sections } }),
      'run.busy',
    )
    expect(await h.pump(() => h.of('phase').some((p) => p.phase === 'toolChange'))).toBe(true)
    expect(h.of('phase').at(-1)).toEqual({
      type: 'phase',
      jobId: 'j1',
      phase: 'toolChange',
      toolChange: { n: 2, name: '3 mm flat', stickout: 13, exact: true },
    })
    // DF945: what the dialog shows reaches the app through the message's schema
    expect(HostMessage.parse(h.of('phase').at(-1))).toEqual(h.of('phase').at(-1))
    expect(lastStatus(h)?.job).toMatchObject({ jobId: 'j1', phase: 'toolChange' })
    // DF138 F10 (X3): the progress before the phase message already names the wait (not the
    // last section's label, throttled behind it)
    const seen = h.out.slice(before) as { type: string; phase?: string; label?: string }[]
    const at = seen.findIndex((m) => m.type === 'phase' && m.phase === 'toolChange')
    expect(
      seen
        .slice(0, at)
        .filter((m) => m.type === 'progress')
        .at(-1)?.label,
    ).toBe('Tool change 2: 3 mm flat')
    // jog and zero while the tool change waits; not while streaming
    const z0 = lastStatus(h)!.mpos[2]
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [0, 0, -3], feed: 600 } }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle' && lastStatus(h)?.mpos[2] === z0 - 3)
    expectOk(await h.request({ type: 'machine', action: { kind: 'setWorkZero', axes: ['z'] } }))
    expectErrCode(
      await h.request({ type: 'jobControl', jobId: 'j1', action: 'resume' }),
      'run.state',
    )
    expectErrCode(
      await h.request({
        type: 'jobControl',
        jobId: 'j1',
        action: 'continue',
        expect: { toolChange: 3 },
      }),
      'run.state',
    )
    expectOk(
      await h.request({
        type: 'jobControl',
        jobId: 'j1',
        action: 'continue',
        expect: { toolChange: 2 },
      }),
    )
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    const end = h.of('jobEnd')[0]!
    expect(expectOk(fromWire(end.result))).toMatchObject({ lines: lines.length, toolChanges: 1 })
    const progress = h.of('progress')
    expect(progress.at(-1)).toMatchObject({ done: lines.length, total: lines.length })
    expect(new Set(progress.map((p) => p.label))).toContain('pocket1')
    expect(h.of('phase').map((p) => p.phase)).toEqual([
      'streaming',
      'toolChange',
      'streaming',
      'done',
    ])
    // throttling: per 100 ms of wall time at most one status and one progress, plus state changes
    const wallSeconds = (h.w.now() - wallStart) / 1000
    const statuses = h.out.slice(before).filter((m) => m.type === 'status')
    const changes = new Set(statuses.map((m) => m.status.state)).size + 8
    expect(statuses.length).toBeLessThanOrEqual(wallSeconds * 10 + changes * 2)
    expect(progress.length).toBeLessThanOrEqual(wallSeconds * 10 + 2)
    expect(lastStatus(h)?.job).toBeUndefined()
  })

  // docs/modes/z-reference.md#dfyom-run (DF69 with M4)
  it('a tool change onto a faced floor: the virtual plate lies on it, the zero level follows', async () => {
    const h = harness()
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    const lines = [
      'G21 G90 G54',
      'G0 Z5',
      'G1 X50 F3000',
      'M5',
      'G0 Z10',
      'X50 Y30',
      '(Z0 for tool 2: Facing 1 floor, 0.50 below the stock top)',
      '(Touch off Z here, X50 Y30: set Z0 on that surface)',
      '(DFYOM TOOL CHANGE 2: 3 mm flat)',
      'M0 ;Install T2 3 mm flat, then zero Z on Facing 1 floor',
      'G90 G94 G17 G21',
      'G0 X0 Y0',
      'M30',
    ]
    expectOk(await h.request({ type: 'jobStart', jobId: 'j1', program: { lines, sections: [] } }))
    expect(await h.pump(() => lastStatus(h)?.job?.phase === 'toolChange')).toBe(true)
    expect(lastStatus(h)?.job?.toolChange).toMatchObject({ n: 2, level: -0.5, at: [50, 30] })
    expect(lastStatus(h)?.zeroLevel).toBeUndefined()
    // the plate (5 mm) on the faced floor: G54 Z moves down by the floor's level
    const probed = expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'probeZ', plateThickness: 5, maxTravel: 25, feed: 300, retract: 2 },
      }),
    ) as { workZero: number[] }
    expect(probed.workZero[2]).toBeCloseTo(-50.5, 3)
    await h.pump(() => lastStatus(h)?.zeroLevel !== undefined)
    expect(lastStatus(h)?.zeroLevel).toBe(-0.5)
    expectOk(
      await h.request({
        type: 'jobControl',
        jobId: 'j1',
        action: 'continue',
        expect: { toolChange: 2 },
      }),
    )
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    // G54 Z stays on the floor after the run; a zero outside a run is on the stock top again
    expect(lastStatus(h)?.zeroLevel).toBe(-0.5)
    expectOk(await h.request({ type: 'machine', action: { kind: 'setWorkZero', axes: ['z'] } }))
    await h.pump(() => lastStatus(h)?.zeroLevel === undefined)
    expect(lastStatus(h)?.zeroLevel).toBeUndefined()
  })

  // docs/modes/z-reference.md#a-long-surface-name-df1552
  it('the virtual plate lies on a surface whose name fills the line', async () => {
    const h = harness()
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    const lines = longZeroLines([0, -3], [50, 30])
    expectOk(await h.request({ type: 'jobStart', jobId: 'j1', program: { lines, sections: [] } }))
    expect(await h.pump(() => lastStatus(h)?.job?.phase === 'toolChange')).toBe(true)
    const probed = expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'probeZ', plateThickness: 5, maxTravel: 60, feed: 300, retract: 2 },
      }),
    ) as { workZero: number[] }
    expect(probed.workZero[2]).toBeCloseTo(-53, 3)
  })

  it('a depth that cannot be read refuses the start; a plan says it itself', async () => {
    const h = harness()
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    // as versions before DF1552 wrote it
    const lines = longZeroLines([0, -3], [50, 30]).map((l) =>
      l.replace(/^(\(Z0 for tool 2: .*?),? 3\.00 below the stock top\)$/, '$1)'),
    )
    const start = (toolChanges?: object[]) =>
      h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: { lines, sections: [], ...(toolChanges === undefined ? {} : { toolChanges }) },
      })
    const e = expectErrCode(await start(), 'run.program')
    const line = lines.findIndex((l) => l.startsWith('(Z0 for tool 2')) + 1
    expect(e.issues).toEqual([
      expect.objectContaining({ path: ['lines', line - 1], rule: 'zeroLevel' }),
    ])
    expect(e.message).toContain('export the program again')
    expect(lastStatus(h)?.job).toBeUndefined()
    const marker = lines.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE 2')) + 1
    expectOk(await start([{ line: marker, n: 2, name: 'Flat 2', pauses: true, level: -3 }]))
    expect(await h.pump(() => lastStatus(h)?.job?.phase === 'toolChange')).toBe(true)
    expect(lastStatus(h)?.job?.toolChange?.level).toBe(-3)
  })

  it('pre-flight, hold/resume, stop and the time scale', async () => {
    const h = harness()
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    expectErrCode(
      await h.request({
        type: 'jobStart',
        jobId: 'j0',
        program: { lines: ['G0 X1 (ok?)'], sections: [] },
      }),
      'run.program',
    )
    expectOk(await h.request({ type: 'timeScale', scale: 1 }))
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: { lines: ['G21 G91', 'G1 X-200 F3000', 'G1 X200'], sections: [] },
      }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Run')
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'hold' }))
    await h.pump(() => lastStatus(h)?.state === 'Hold:0')
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'resume' }))
    expectOk(await h.request({ type: 'timeScale', scale: 50 }))
    expect(lastStatus(h)?.timeScale).toBe(50)
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'stop' }))
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    expectErrCode(fromWire(h.of('jobEnd')[0]!.result), 'op.aborted')
    expect(h.of('event').filter((e) => e.kind === 'alarm')).toEqual([])
    expect(lastStatus(h)).toMatchObject({ homed: true })
    expectErrCode(await h.request({ type: 'jobControl', jobId: 'j1', action: 'stop' }), 'run.state')
  })

  it('a reset during motion raises ALARM:3 and clears homed', async () => {
    const h = harness()
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: { lines: ['G21 G91', 'G1 X-300 F3000'], sections: [] },
      }),
    )
    expectOk(await h.request({ type: 'timeScale', scale: 1 }))
    await h.pump(() => lastStatus(h)?.state === 'Run')
    expectOk(await h.request({ type: 'machine', action: { kind: 'reset' } }))
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    expectErrCode(fromWire(h.of('jobEnd')[0]!.result), 'machine.alarm')
    await h.pump(() => lastStatus(h)?.alarm?.code === 3 && lastStatus(h)?.state === 'Alarm')
    expect(lastStatus(h)).toMatchObject({ homed: false, state: 'Alarm' })
  })

  it('refuses the work zero outside Idle: Jog, Hold, Door, Run and Alarm send no G10 (DF424)', async () => {
    // the host's state gate is the only one (agents and MCP skip the renderer's buttons); a G10
    // L20 in Hold or Door would land on the parser's position, not where the tool stopped
    const h = harness()
    await connectedHost(h, { timeScale: 1, prepare: { workZero: [-500, -500, -50] } })
    const g54 = lastStatus(h)!.workZero
    const refused = async (state: RegExp) => {
      const e = expectErrCode(
        await h.request({
          type: 'machine',
          action: { kind: 'setWorkZero', axes: ['x', 'y', 'z'] },
        }),
        'run.state',
      )
      expect(e.message).toMatch(/cannot set the work zero in state|not while a run/)
      expect(e.toJSON().frames[0]?.data).toMatchObject({ state: expect.stringMatching(state) })
      expect(lastStatus(h)?.workZero).toEqual(g54)
    }
    // Jog: at once after the jog's ok (the last report still says Idle), then while it moves
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [-200, 0, 0], feed: 600 } }),
    )
    await refused(/^Jog$/)
    expect(await h.pump(() => lastStatus(h)?.state === 'Jog')).toBe(true)
    await refused(/^Jog$/)
    expectOk(await h.request({ type: 'machine', action: { kind: 'jogCancel' } }))
    expect(await h.pump(() => lastStatus(h)?.state === 'Idle')).toBe(true)
    // Hold (a manual feed hold outside a run)
    expectOk(await h.request({ type: 'machine', action: { kind: 'feedHold' } }))
    expect(lastStatus(h)?.state).toBe('Hold:0')
    await refused(/^Hold/)
    expectOk(await h.request({ type: 'machine', action: { kind: 'cycleStart' } }))
    expect(await h.pump(() => lastStatus(h)?.state === 'Idle')).toBe(true)
    // Door (the safety door ajar)
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'simulateInput', input: 'door', pressed: true },
      }),
    )
    expect(await h.pump(() => lastStatus(h)?.state.startsWith('Door') === true)).toBe(true)
    await refused(/^Door/)
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'simulateInput', input: 'door', pressed: false },
      }),
    )
    expectOk(await h.request({ type: 'machine', action: { kind: 'cycleStart' } }))
    expect(await h.pump(() => lastStatus(h)?.state === 'Idle')).toBe(true)
    expect(lastStatus(h)?.workZero).toEqual(g54)
    // Run
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: { lines: ['G21 G91', 'G1 X-100 F600'], sections: [] },
      }),
    )
    expect(await h.pump(() => lastStatus(h)?.state === 'Run')).toBe(true)
    await refused(/^Run$/)
    // Alarm (a reset during motion)
    expectOk(await h.request({ type: 'machine', action: { kind: 'reset' } }))
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    expect(await h.pump(() => lastStatus(h)?.state === 'Alarm')).toBe(true)
    await refused(/^Alarm$/)
  })

  it('disconnects and lets the process exit', async () => {
    const h = harness()
    await connectedHost(h)
    expectOk(await h.request({ type: 'disconnect' }))
    expect(h.disconnected()).toBe(1)
    expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'home' } }),
      'run.notConnected',
    )
    const pending = h.w.pending
    h.w.advance(10_000)
    expect(h.w.pending).toBeLessThanOrEqual(pending)
  })

  it('a job start re-checks the G54, the machine copy and the target', async () => {
    const h = harness()
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    const program = { lines: ['G21 G90', 'G0 X1'], sections: [] }
    const start = (expect: Record<string, unknown>) =>
      h.request({
        type: 'jobStart',
        jobId: 'j1',
        program,
        expect: { workZero: [-500, -500, -50], machineKey: KEY, target: 'virtual', ...expect },
      })
    const moved = expectErrCode(await start({ workZero: [-500, -500, 100] }), 'run.state')
    expect(moved.issues[0]?.rule).toBe('workZeroChanged')
    const other = expectErrCode(await start({ machineKey: 'another' }), 'run.state')
    expect(other.issues[0]?.rule).toBe('machineMismatch')
    expectOk(await start({}))
  })

  it('a stop or disconnect while the start checks makes the start refuse (op.aborted), never stream', async () => {
    const h = harness()
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    const workZero = lastStatus(h)!.workZero
    const program = { lines: ['G21 G91', 'G1 X-10 F3000'], sections: [] }
    const expect_ = { workZero, machineKey: KEY, target: 'virtual' }
    const reply = (id: string) => {
      const r = h.out.find((x) => x.type === 'reply' && x.requestId === id)
      return r?.type === 'reply' ? fromWire(r.result) : undefined
    }
    // job.abort in the same tick as the start: the host is still checking (fresh report, $#)
    h.send({ type: 'jobStart', requestId: 's1', jobId: 'j1', program, expect: expect_ })
    h.send({ type: 'jobControl', requestId: 'x1', jobId: 'j1', action: 'stop' })
    expect(await h.pump(() => reply('s1') !== undefined && reply('x1') !== undefined)).toBe(true)
    expectOk(reply('x1')!)
    expectErrCode(reply('s1')!, 'op.aborted')
    expect(h.of('phase')).toEqual([])
    expect(lastStatus(h)?.job).toBeUndefined()
    // disconnect (app quit) in the same tick: the start refuses before the sender closes
    h.send({ type: 'jobStart', requestId: 's2', jobId: 'j2', program, expect: expect_ })
    h.send({ type: 'disconnect', requestId: 'd1' })
    expect(await h.pump(() => reply('s2') !== undefined && reply('d1') !== undefined)).toBe(true)
    expectOk(reply('d1')!)
    expectErrCode(reply('s2')!, 'op.aborted')
    expect(h.of('jobEnd')).toEqual([])
  })

  it('a job start right after a jog sees the jog (no stale Idle)', async () => {
    const h = harness()
    await connectedHost(h, { timeScale: 1, prepare: { workZero: [-500, -500, -50] } })
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [-10, 0, 0], feed: 600 } }),
    )
    const r = await h.request({
      type: 'jobStart',
      jobId: 'j1',
      program: { lines: ['G0 X-1'], sections: [] },
    })
    expectErrCode(r, 'run.state')
  })

  it('after a critical alarm commands fail at once and the reset gets through', async () => {
    const h = harness()
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: { lines: ['G53 G0 X10'], sections: [] },
      }),
    )
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    expectErrCode(fromWire(h.of('jobEnd')[0]!.result), 'machine.alarm')
    const set = await h.request({ type: 'machine', action: { kind: 'setWorkZero', axes: ['z'] } })
    expectErrCode(set, 'run.state')
    expectOk(await h.request({ type: 'machine', action: { kind: 'reset' } }))
    await h.pump(() => lastStatus(h)?.state === 'Alarm' && lastStatus(h)?.alarm?.code === 2)
    expectOk(await h.request({ type: 'machine', action: { kind: 'unlock' } }))
  })

  it('reports its true target', async () => {
    const h = harness()
    const info = (await connectedHost(h)) as ConnectedInfo & { target?: string }
    expect(info.target).toBe('virtual')
  })
})

// DF227 SM1: docs/modes/run-simulation.md#safety (never a serial port)
describe('simulation: the never-serial invariant (hardening DF227 SM1)', () => {
  /** The serial port factory and lister, recording every call (none may come while simulating). */
  function serialSpy() {
    const calls = { list: 0, open: 0 }
    const ports: SerialPorts = {
      list: async () => {
        calls.list++
        return fail('machine.connection', 'spy: no ports', { where: 'spy' })
      },
      open: async () => {
        calls.open++
        return fail('machine.connection', 'spy: no port', { where: 'spy' })
      },
    }
    return { calls, ports }
  }

  it('a whole simulated plan run (tool change, the next setup) never lists or opens a port', async () => {
    const spy = serialSpy()
    const h = harness(100, spy.ports)
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] } })
    // setup 1: a tool change waits, then continues
    const top = ['G21 G90 G54', 'G0 Z5', 'G1 X20 F3000', 'G0 Z10']
    top.push('(DFYOM TOOL CHANGE 2: 3 mm flat)', 'M0', 'G90 G94 G17 G21', 'G0 X0 Y0', 'M30')
    expectOk(
      await h.request({ type: 'jobStart', jobId: 's1', program: { lines: top, sections: [] } }),
    )
    expect(await h.pump(() => lastStatus(h)?.job?.phase === 'toolChange')).toBe(true)
    expectOk(
      await h.request({
        type: 'jobControl',
        jobId: 's1',
        action: 'continue',
        expect: { toolChange: 2 },
      }),
    )
    expect(await h.pump(() => h.of('jobEnd').length === 1)).toBe(true)
    // the setup change is the gap between two run jobs: jog and zero, then setup 2
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [5, 0, 0], feed: 600 } }),
    )
    await h.pump(() => lastStatus(h)?.state === 'Idle')
    expectOk(await h.request({ type: 'machine', action: { kind: 'setWorkZero', axes: ['x'] } }))
    const bottom = ['G21 G90 G54', 'G0 Z5', 'G1 Y20 F3000', 'G0 Z10', 'M30']
    expectOk(
      await h.request({ type: 'jobStart', jobId: 's2', program: { lines: bottom, sections: [] } }),
    )
    expect(await h.pump(() => h.of('jobEnd').length === 2)).toBe(true)
    // a port listing asked for while simulating is refused before the factory
    expectErrCode(await h.request({ type: 'listPorts' }), 'internal.unexpected')
    expect(spy.calls).toEqual({ list: 0, open: 0 })
    // once the simulation is closed the ports are the user's again
    expectOk(await h.request({ type: 'disconnect' }))
    await h.request({ type: 'listPorts' })
    expect(spy.calls).toEqual({ list: 1, open: 0 })
  })

  it('a refused virtual connect leaves no simulation behind, and opens no port either', async () => {
    const spy = serialSpy()
    const h = harness(100, spy.ports)
    h.send({ type: 'init', protocol: PROTOCOL_VERSION, logLevel: 'info' })
    const r = await h.request({
      type: 'connect',
      target: {
        kind: 'virtual',
        settings: { 110: -1 },
        homing: true,
        timeScale: 'max',
        machineKey: KEY,
      },
    })
    expect(r.isErr()).toBe(true)
    expect(spy.calls).toEqual({ list: 0, open: 0 })
    await h.request({ type: 'listPorts' })
    expect(spy.calls.list).toBe(1)
  })
})

describe('Work area calibration (hardening DF221)', () => {
  const CAL = { ...SETTINGS, 20: 1, 21: 1, 22: 1, 25: 800, 27: 1, 130: 400, 131: 300, 132: 80 }

  it('seeks the virtual switches, refuses other moves meanwhile, restores $20/$21', async () => {
    const h = harness()
    await connectedHost(h, { settings: CAL, limitSwitches: 'travelEnds' })
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const requestId = 'cal'
    h.send({ type: 'machine', requestId, action: { kind: 'workAreaCalibrate', axes: ['x', 'y'] } })
    expect(await h.pump(() => lastStatus(h)?.calibration?.step === 'far')).toBe(true)
    // other moves wait while it runs
    expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [1, 0, 0], feed: 500 } }),
      'run.busy',
    )
    const found = () => h.out.find((x) => x.type === 'reply' && x.requestId === requestId)
    expect(await h.pump(() => found() !== undefined)).toBe(true)
    const r = found()
    if (r?.type !== 'reply') throw new Error('no reply')
    const v = expectOk(fromWire(r.result)) as {
      axes: { axis: string; travel: number; lostSteps: boolean }[]
      positionUnverified: boolean
    }
    // the switches lie 3 mm beyond each end of the travel: 406 and 306 mm between them
    expect(v.axes.map((a) => a.axis)).toEqual(['x', 'y'])
    expect(v.axes[0]!.travel).toBeCloseTo(406, 0)
    expect(v.axes[1]!.travel).toBeCloseTo(306, 0)
    expect(v.axes.every((a) => !a.lostSteps)).toBe(true)
    expect(v.positionUnverified).toBe(false)
    const s = lastStatus(h)
    expect(s?.calibration).toBeUndefined()
    expect(s?.positionUnverified ?? false).toBe(false)
    expect(s?.state).toBe('Idle')
    // moves again
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [-1, 0, 0], feed: 500 } }),
    )
  })

  it("Run's Stop (a reset) ends it, settings written back", async () => {
    const h = harness()
    await connectedHost(h, { settings: CAL, limitSwitches: 'travelEnds' })
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    const requestId = 'cal'
    h.send({ type: 'machine', requestId, action: { kind: 'workAreaCalibrate', axes: ['x'] } })
    expect(await h.pump(() => lastStatus(h)?.calibration?.step === 'far')).toBe(true)
    expectOk(await h.request({ type: 'machine', action: { kind: 'reset' } }))
    const found = () => h.out.find((x) => x.type === 'reply' && x.requestId === requestId)
    expect(await h.pump(() => found() !== undefined)).toBe(true)
    const r = found()
    if (r?.type !== 'reply') throw new Error('no reply')
    const e = fromWire(r.result)
    expect(e.isErr()).toBe(true)
    expect(seekErrorFlags(e.unwrapErr()).restored).toBe(true)
    expect(lastStatus(h)?.calibration).toBeUndefined()
  })

  it('a lost connection posts its log lines before the event main ends the host on (DF237)', async () => {
    const h = harness()
    await connectedHost(h, { settings: CAL, limitSwitches: 'travelEnds' })
    expectOk(await h.request({ type: 'machine', action: { kind: 'simulateLostConnection' } }))
    expect(
      await h.pump(() => h.out.some((m) => m.type === 'event' && m.kind === 'connectionLost')),
    ).toBe(true)
    const at = h.out.findIndex((m) => m.type === 'event' && m.kind === 'connectionLost')
    const before = h.out
      .slice(0, at)
      .flatMap((m) => (m.type === 'log' ? m.batch.map((r) => (r as { msg?: string }).msg) : []))
    expect(before).toContain('connection lost')
  })

  it('refuses unhomed; restoreSettings writes only $20/$21 and reports them', async () => {
    const h = harness()
    await connectedHost(h, { settings: { ...CAL, 20: 0, 21: 0 }, limitSwitches: 'travelEnds' })
    const e = expectErrCode(
      await h.request({ type: 'machine', action: { kind: 'workAreaCalibrate', axes: ['x'] } }),
      'run.state',
    )
    expect(e.issues[0]?.rule).toBe('notHomed')
    // in Alarm (homing on, not homed): GRBL takes `$` writes
    expect(
      expectOk(
        await h.request({
          type: 'machine',
          action: { kind: 'restoreSettings', settings: { '20': 1, '21': 1 } },
        }),
      ),
    ).toEqual({ lines: ['$20=1', '$21=1'] })
    expect(lastStatus(h)?.settingsRestored).toEqual(['$20=1', '$21=1'])
    expect(lastStatus(h)?.envelope?.softLimits).toBe(true)
  })
})

describe('spindle stop during a feed hold (hardening DF243)', () => {
  const PROGRAM = { lines: ['G21 G91', 'M3 S1000', 'G1 X-300 F3000', 'G1 X300'], sections: [] }
  const stopSpindle = (h: Harness, stop: boolean) =>
    h.request({ type: 'machine', action: { kind: 'holdSpindle', stop } })
  const rule = (r: AppResult<unknown>) => expectErrCode(r, 'run.state').issues[0]?.rule

  async function heldRun(h: Harness, target: Record<string, unknown> = {}): Promise<void> {
    await connectedHost(h, { prepare: { workZero: [-500, -500, -50] }, ...target })
    expectOk(await h.request({ type: 'jobStart', jobId: 'j1', program: PROGRAM }))
    expectOk(await h.request({ type: 'timeScale', scale: 1 }))
    await h.pump(() => lastStatus(h)?.state === 'Run' && (lastStatus(h)?.spindle ?? 0) > 0)
  }

  it('stops the spindle in Hold:0; Resume turns it on and spins it up before motion', async () => {
    const h = harness()
    await heldRun(h)
    // refused while the run moves
    expect(rule(await stopSpindle(h, true))).toBe('notHeld')
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'hold' }))
    expect(lastStatus(h)?.state).toBe('Hold:0')
    expect(expectOk(await stopSpindle(h, true))).toEqual({ holdSpindle: 'stopped' })
    await h.pump(() => lastStatus(h)?.holdSpindle === 'stopped')
    expect(lastStatus(h)).toMatchObject({ state: 'Hold:0', spindle: 0 })
    // idempotent: a second stop (another window's automatic stop) sends nothing
    expect(expectOk(await stopSpindle(h, true))).toEqual({ holdSpindle: 'stopped' })
    expect(lastStatus(h)?.spindle).toBe(0)
    const from = h.out.length
    const t0 = h.w.now()
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'resume' }))
    // the spin-up (3 s machine time at 1×) passed before the cycle start
    expect(h.w.now() - t0).toBeGreaterThanOrEqual(3000)
    await h.pump(() => lastStatus(h)?.state === 'Run')
    const seen = h.out
      .slice(from)
      .flatMap((m) => (m.type === 'status' ? [m.status] : []))
      .map((s) => ({ state: s.state, spindle: s.spindle, holdSpindle: s.holdSpindle }))
    const firstRun = seen.findIndex((s) => s.state === 'Run')
    const firstTurning = seen.findIndex((s) => s.spindle > 0)
    expect(firstTurning).toBeGreaterThanOrEqual(0)
    expect(firstTurning).toBeLessThan(firstRun)
    expect(seen[firstTurning]).toMatchObject({ state: 'Hold:0', holdSpindle: 'starting' })
    expect(seen.slice(firstRun).every((s) => s.spindle > 0)).toBe(true)
    expect(lastStatus(h)?.holdSpindle).toBeUndefined()
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'stop' }))
  })

  it('refuses while the hold still decelerates (Hold:1); a start in the hold turns it on again', async () => {
    const h = harness()
    // slow X acceleration: the hold decelerates for seconds
    await heldRun(h, { settings: { ...SETTINGS, 120: 5 } })
    await h.pump(() => (lastStatus(h)?.feed ?? 0) > 1000)
    h.send({ type: 'jobControl', jobId: 'j1', action: 'hold', requestId: 'hold1' })
    expect(rule(await stopSpindle(h, true))).toBe('holding')
    await h.pump(() => lastStatus(h)?.state === 'Hold:0')
    expectOk(await stopSpindle(h, true))
    const t0 = h.w.now()
    expectOk(await stopSpindle(h, false))
    expect(h.w.now() - t0).toBeGreaterThanOrEqual(3000)
    expect(lastStatus(h)).toMatchObject({ state: 'Hold:0' })
    expect(lastStatus(h)?.spindle).toBeGreaterThan(0)
    expect(lastStatus(h)?.holdSpindle).toBeUndefined()
    // nothing stopped: a start is a no-op, Resume is a plain cycle start
    expect(expectOk(await stopSpindle(h, false))).toEqual({})
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'resume' }))
    await h.pump(() => lastStatus(h)?.state === 'Run')
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'stop' }))
  })

  it('Stop ends it: the flag clears once the state leaves Hold', async () => {
    const h = harness()
    await heldRun(h)
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'hold' }))
    expectOk(await stopSpindle(h, true))
    expectOk(await h.request({ type: 'jobControl', jobId: 'j1', action: 'stop' }))
    expect(await h.pump(() => h.of('jobEnd').length > 0)).toBe(true)
    await h.pump(() => lastStatus(h)?.state === 'Idle')
    expect(lastStatus(h)?.holdSpindle).toBeUndefined()
    expect(rule(await stopSpindle(h, true))).toBe('notHeld')
  })

  // in laser mode: head-switch.test.ts (a hold in a laser stretch)
})

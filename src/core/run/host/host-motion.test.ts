// The machine host's motion tap on the virtual machine (hardening DF227 SM2), over in-memory
// endpoints with fake wall timers. Spec: docs/modes/run-simulation.md#implementation-sm2
import { describe, expect, it } from 'vitest'
import { fromWire, type AppResult } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { parseWith } from '../../../shared/parse'
import { FakeTimers } from '../clock.fixture'
import { FAST } from '../grbl/emulator.fixture'
import type { MotionSegment } from '../grbl/emulator/motion-tap'
import type { Vec3 } from '../grbl/emulator/planner'
import { runMachineHost } from './host'
import { HostMessage, PROTOCOL_VERSION } from './protocol'

const KEY = 'machine-key-1'
const SETTINGS = Object.fromEntries(Object.entries(FAST).map(([k, v]) => [k, v]))

function harness() {
  const w = new FakeTimers()
  const out: HostMessage[] = []
  let toHost: (m: unknown) => void = () => {}
  const host = runMachineHost(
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
    { timers: w, proc: 'worker' },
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
  const status = () => {
    const s = out.filter((x) => x.type === 'status').at(-1)
    return s?.type === 'status' ? s.status : undefined
  }
  const request = async (m: Record<string, unknown>): Promise<AppResult<unknown>> => {
    const requestId = `q${++seq}`
    const expected =
      m['type'] === 'jobStart'
        ? {
            expect: {
              workZero: status()?.workZero ?? [0, 0, 0],
              machineKey: KEY,
              target: 'virtual',
            },
          }
        : {}
    toHost(structuredClone({ ...m, ...expected, requestId }))
    const found = () => out.find((x) => x.type === 'reply' && x.requestId === requestId)
    expect(await pump(() => found() !== undefined)).toBe(true)
    const r = found()
    if (r?.type !== 'reply') throw new Error('no reply')
    return fromWire(r.result)
  }
  const connect = async (target: Record<string, unknown> = {}) =>
    expectOk(
      await request({
        type: 'connect',
        target: {
          kind: 'virtual',
          settings: SETTINGS,
          homing: true,
          timeScale: 'max',
          machineKey: KEY,
          position: [-500, -400, -100],
          ...target,
        },
      }),
    )
  const jobEnds = () => out.filter((x) => x.type === 'jobEnd').length
  return { host, out, pump, request, connect, status, jobEnds }
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/**
 * The tapped motion per block: the live pieces the status reports flushed (`partial`, same kind)
 * joined to the piece that ends their block.
 */
function blocks(segments: readonly MotionSegment[]): MotionSegment[] {
  const out: MotionSegment[] = []
  for (const s of segments) {
    const prev = out.at(-1)
    if (prev?.partial === true && prev.kind === s.kind && dist(prev.to, s.from) < 1e-9)
      out[out.length - 1] = { ...s, from: prev.from, t0: prev.t0 }
    else out.push(s)
  }
  return out
}

describe('machine host: the motion tap (hardening DF227 SM2)', () => {
  it('taps homing, jogs and a plan run with its tool change, rapids and spindle flagged', async () => {
    const h = harness()
    const segments: MotionSegment[] = []
    h.host.onMotion((s) => segments.push(s))
    await h.connect()
    expectOk(await h.request({ type: 'machine', action: { kind: 'home' } }))
    expect(segments.length).toBeGreaterThan(0)
    expect(segments.every((s) => s.kind === 'homing')).toBe(true)
    expect(segments[0]!.from).toEqual([-500, -400, -100])
    const homed = segments.length
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'jog', by: [-20, -30, -30], feed: 3000 },
      }),
    )
    await h.pump(() => h.status()?.state === 'Idle' && segments.length > homed)
    expect(blocks(segments.slice(homed))).toMatchObject([{ kind: 'jog', from: [-1, -1, -1] }])
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'setWorkZero', axes: ['x', 'y', 'z'] } }),
    )
    // a setup's job: the spindle, rapids and cuts, a tool change (a jog meanwhile), the second tool
    const lines = [
      'G21 G90 G54',
      'M3 S800',
      'G0 X-10 Y-10',
      'G1 Z-2 F600',
      'G1 X-30',
      'G0 Z5',
      'M5',
      '(DFYOM TOOL CHANGE 2: 3 mm flat)',
      'M0',
      'G90 G94 G17 G21',
      'M3 S900',
      'G0 X0 Y0',
      'G1 Z-1 F300',
      'G0 Z5',
      'M30',
    ]
    const before = segments.length
    expectOk(await h.request({ type: 'jobStart', jobId: 'j1', program: { lines, sections: [] } }))
    expect(await h.pump(() => h.status()?.job?.phase === 'toolChange')).toBe(true)
    const first = blocks(segments.slice(before))
    expect(first.map((s) => [s.kind, s.spindleOn])).toEqual([
      ['rapid', true],
      ['feed', true],
      ['feed', true],
      ['rapid', true],
    ])
    expect(first.map((s) => s.rapid)).toEqual([true, false, false, true])
    // the tool change: the operator jogs up (the spindle is off)
    const atChange = segments.length
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [0, 0, 10], feed: 3000 } }),
    )
    await h.pump(() => h.status()?.state === 'Idle' && segments.length > atChange)
    expect(blocks(segments.slice(atChange))).toMatchObject([{ kind: 'jog', spindleOn: false }])
    const afterJog = segments.length
    expectOk(
      await h.request({
        type: 'jobControl',
        jobId: 'j1',
        action: 'continue',
        expect: { toolChange: 2 },
      }),
    )
    expect(await h.pump(() => h.jobEnds() === 1)).toBe(true)
    const second = blocks(segments.slice(afterJog))
    expect(second.map((s) => [s.kind, s.spindleOn, s.spindleRpm])).toEqual([
      ['rapid', true, 900],
      ['feed', true, 900],
      ['rapid', true, 900],
    ])
    // the segments chain from the homed position to where the machine stands
    for (let i = homed + 1; i < segments.length; i++)
      expect(dist(segments[i]!.from, segments[i - 1]!.to)).toBeLessThan(1e-9)
    await h.pump(() => h.status()?.state === 'Idle')
    const end = segments.at(-1)!.to
    h.status()!.mpos.forEach((v, i) => expect(v).toBeCloseTo(end[i]!, 3))
  })

  it('follows a long block live (partial segments at the status reports) and stops when unsubscribed', async () => {
    const h = harness()
    const segments: MotionSegment[] = []
    const off = h.host.onMotion((s) => segments.push(s))
    await h.connect({ timeScale: 1, homing: false, position: [-500, -400, -100] })
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j1',
        program: { lines: ['G1 X-480 F120'], sections: [] },
      }),
    )
    // 20 mm at 2 mm/s: partial segments come while it runs
    expect(await h.pump(() => segments.length >= 3)).toBe(true)
    expect(h.jobEnds()).toBe(0)
    expect(segments.every((s) => s.partial && s.kind === 'feed')).toBe(true)
    expect(await h.pump(() => h.jobEnds() === 1)).toBe(true)
    expect(segments.at(-1)).toMatchObject({ partial: false, to: [-480, -400, -100] })
    off()
    const n = segments.length
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [5, 0, 0], feed: 3000 } }),
    )
    await h.pump(() => h.status()?.state === 'Idle' && h.status()!.mpos[0] > -476)
    expect(segments).toHaveLength(n)
  })

  it('a listener stays across a restart of the simulation (the next connection is tapped too)', async () => {
    const h = harness()
    const segments: MotionSegment[] = []
    h.host.onMotion((s) => segments.push(s))
    await h.connect({ homing: false })
    expectOk(await h.request({ type: 'disconnect' }))
    await h.connect({ homing: false, position: [-200, -200, -50] })
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'jog', by: [0, 0, 5], feed: 3000 } }),
    )
    await h.pump(() => segments.length > 0 && h.status()?.state === 'Idle')
    expect(blocks(segments)).toMatchObject([
      { kind: 'jog', from: [-200, -200, -50], to: [-200, -200, -45] },
    ])
  })
})

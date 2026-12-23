// DF1220: GRBL acknowledges a move once it is planned, so a line that waits for it (`G38.x`, `G4`)
// needs a reply limit that counts the travel still running. Every probing routine on a machine
// slow enough that one travel outlasts the 10 s a command gets: none may lose the connection.
// Doc: docs/architecture/grbl.md#reply-limits-and-travel-df1220
import { afterEach, describe, expect, it } from 'vitest'
import { fail, Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import { connect, kept as laid, part } from './commands.run.fixture'
import { connected, drive, HOUR, machine, type Rig } from './grbl/sender.fixture'
import type { EmulatorOptions } from './grbl/emulator/emulator'
import { runTargetProbe } from './homing-repeatability'
import { runProbeCycle, type ProbePort } from './probe-cycle'
import { runProbeRoutine } from './probe-routines'
import { probeSurfacePoint } from './surface-probe'
import { QueuedTravel, travelMs } from './travel-time'

afterEach(closeClients)

/** mm/min: 1 mm/s, so 11 mm already take longer than a command's 10 s. */
const SLOW = { 110: 60, 111: 60, 112: 60 }

async function slow(options: EmulatorOptions = {}): Promise<{ r: Rig; port: ProbePort }> {
  const settings = { ...SLOW, ...options.settings }
  const r = await connected(machine({ ...options, settings }))
  const port: ProbePort = {
    status: async () => {
      const s = await r.sender.freshStatus()
      return s === undefined ? fail('machine.connection', 'no status', { where: 'test' }) : Ok(s)
    },
    command: (line, opts) => r.sender.command(line, opts),
    travelMs: (move) => travelMs(move, { ...SLOW }, r.sender.status?.overrides),
    onAlarm: (f) => r.sender.onEvent((e) => void (e.kind === 'alarm' && f(e.code))),
    unlock: async () => (await r.sender.command('$X')).map(() => undefined),
  }
  return { r, port }
}
const kept = (r: Rig) => expect(r.events.filter((e) => e.kind === 'connectionLost')).toEqual([])
const run = <T>(r: Rig, p: Promise<T>) => drive(r.clock, p, HOUR)

describe('travelMs', () => {
  const m = { 110: 6000, 111: 3000, 112: 600, 120: 100, 121: 100, 122: 50 }
  it('a rapid: the slowest axis for its share of the way, with one ramp up and down', () => {
    expect(travelMs({ from: [0, 0, 0], to: [100, 0, 0] }, m)).toBeCloseTo(1000 + 1000, 6)
    expect(travelMs({ from: [0, 0, 0], to: [0, 0, -30] }, m)).toBeCloseTo(3000 + 200, 6)
    // 45° in X/Y: Y's 3000 along the diagonal
    const d = travelMs({ from: [0, 0, 0], to: [50, 50, 0] }, m)
    expect(d).toBeGreaterThan(1000)
    expect(travelMs({ from: [1, 2, 3], to: [1, 2, 3] }, m)).toBe(0)
  })
  it('a feed: never above the axis rates; overrides count but for G38 and $J', () => {
    const z = { from: [0, 0, 0], to: [0, 0, -30], feed: 6000 } as const
    expect(travelMs(z, m)).toBeCloseTo(3200, 6)
    const low = { feed: 10, rapid: 25 }
    const x = { from: [0, 0, 0], to: [100, 0, 0], feed: 600 } as const
    expect(travelMs(x, m, low)).toBeGreaterThan(100_000)
    expect(travelMs({ ...x, noOverride: true }, m, low)).toBeLessThan(11_000)
    expect(travelMs({ from: x.from, to: x.to }, m, low)).toBeGreaterThan(4000)
  })
  it('the limits: a planned move is owed until a line has waited for it', () => {
    const q = new QueuedTravel(({ from, to }) => Math.abs(to[2] - from[2]) * 1000, [0, 0, 0])
    expect(q.planned([0, 0, -20])).toBe(30_000)
    expect(q.planned([0, 0, 0])).toBe(50_000)
    expect(q.awaited({ to: [0, 0, -5], feed: 1 })).toBe(55_000)
    expect(q.awaited()).toBe(10_000)
  })
})

describe('probing on a slow machine at real time (DF1220)', () => {
  it('the cycle: a long retract, and the way back up after a miss', async () => {
    const { r, port } = await slow({ probePlate: -30, position: [0, 0, -5] })
    const spec = { axis: 'z', direction: -1, maxDistance: 40, fastFeed: 60 } as const
    const c = expectOk(await run(r, runProbeCycle(port, { ...spec, retract: 28 })))
    expect(c.value).toBeCloseTo(-30, 3)
    kept(r)
    const miss = runProbeCycle(port, { ...spec, maxDistance: 20, retract: 1 })
    expectErrCode(await run(r, miss), 'machine.alarm')
    kept(r)
  })

  it('a G38 whose feed is above the axis rate', async () => {
    const { r, port } = await slow({ probePlate: -40 })
    const spec = { axis: 'z', direction: -1, maxDistance: 45, fastFeed: 600, retract: 0 } as const
    expectOk(await run(r, runProbeCycle(port, spec)))
    kept(r)
  })

  it('a surface map point: the lift before the way across, with and without a way', async () => {
    const { r, port } = await slow({ probePlate: -50, position: [-50, -50, -45] })
    const spec = { travelZ: -20, zDistance: 40, retract: 1, fastFeed: 60, slowFeed: 30 }
    for (const at of [
      [-50, -50],
      [-30, -50],
    ] as const) {
      const p = probeSurfacePoint(port, { ...spec, at, moveFeed: 600 })
      expect(expectOk(await run(r, p)).z).toBeCloseTo(-50, 2)
    }
    kept(r)
  })

  it('the repeatability target: the way back up from a deep contact', async () => {
    const { r, port } = await slow({ probePlate: -45, position: [-10, -10, -1] })
    const probe = runTargetProbe(port, {
      at: [-30, -10, -20],
      probe: { kind: 'zPlate', tipDiameter: 0 },
      corner: [-1, -1],
      zDistance: 30,
      reach: 10,
      depth: 3,
      clearance: 2,
      fastFeed: 60,
      slowFeed: 25,
      moveFeed: 600,
      travelFeed: 3000,
    })
    expect(expectOk(await run(r, probe)).z).toBeCloseTo(-45, 2)
    kept(r)
  })

  it('an X/Y routine that misses: home along the whole path', async () => {
    const { r, port } = await slow({ position: [-60, -60, -20] })
    r.emu.setProbeScene({
      targets: [{ kind: 'box', min: [-75, -200, -60], max: [0, 0, -30] }],
    })
    r.emu.setProbeTip({ shape: 'cylinder', radius: 1 })
    const probe = runProbeRoutine(port, {
      routine: { cycle: 'edge', axis: 'x', side: -1 },
      probe: { kind: '3d', tipDiameter: 2 },
      reach: 20,
      zDistance: 30,
      depth: 3,
      clearance: 12,
      fastFeed: 60,
      slowFeed: 30,
      moveFeed: 600,
    })
    const v = expectOk(await run(r, probe))
    expect(v.x!.value).toBeCloseTo(-75, 1)
    kept(r)
  })
})

describe('jogs queued on a full planner (DF1220)', () => {
  it('the one that waits for a slow jog to end keeps the connection', async () => {
    // the simulation at 50×: 12 mm at 60 mm/min are 12 s of the machine, a jog waits for one
    const t = await part(laid(), false, false, true)
    await connect(t, 'virtual')
    expectOk(await t.run('run.machine.home', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().homed)).toBe(true)
    for (let i = 0; i < 20; i++)
      expectOk(await t.run('run.machine.jog', { by: [i % 2 === 0 ? -12 : 12, 0, 0], feed: 60 }, ui))
    expect(t.status().state).toBe('Jog')
    expect(t.status().connection.state).toBe('open')
    expectOk(await t.run('run.machine.jogCancel', {}, ui))
  }, 60_000)
})

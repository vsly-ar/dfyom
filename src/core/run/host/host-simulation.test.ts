// The machine host's simulated stock on the virtual machine (hardening DF227 SM3), over in-memory
// endpoints with fake wall timers. Spec: docs/modes/run-simulation.md#implementation-sm3
import { describe, expect, it } from 'vitest'
import { fromWire, type AppResult } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { parseWith } from '../../../shared/parse'
import { endMill } from '../../toolpath/testing/fixtures'
import { FakeTimers } from '../clock.fixture'
import { FAST } from '../grbl/emulator.fixture'
import type { Vec3 } from '../grbl/emulator/planner'
import type { SimulationSetup } from '../sim/stock-simulation'
import { runMachineHost } from './host'
import { HostMessage, PROTOCOL_VERSION } from './protocol'

const KEY = 'machine-key-1'
const SETTINGS = Object.fromEntries(Object.entries(FAST).map(([k, v]) => [k, v]))
/** Where the virtual operator laid the stock (the up face's front-left corner, MPos). */
const CORNER: Vec3 = [-300, -200, -40]
const SIMULATION: SimulationSetup = {
  stock: { length: 100, width: 60, thickness: 12 },
  direction: '+z',
  rotation: 0,
  corner: CORNER,
  cell: 0.5,
  tools: [
    { n: 1, tool: endMill(6) },
    { n: 2, tool: endMill(3) },
  ],
  spindle: 1,
}

function harness() {
  const w = new FakeTimers()
  const out: HostMessage[] = []
  let toHost: (m: unknown) => void = () => {}
  const host = runMachineHost(
    {
      post: (m) => out.push(expectOk(parseWith(HostMessage, structuredClone(m), 'test'))),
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
  /** A simulation: homed at once with G54 exactly on the laid stock's corner (`prepare`). */
  const connect = async (target: Record<string, unknown> = {}, simulate = true) =>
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
          prepare: { workZero: CORNER },
          ...(simulate ? { simulation: SIMULATION } : {}),
          ...target,
        },
      }),
    )
  /** Jogs the tool to `to` in work coordinates. */
  const jogTo = async (to: Vec3) => {
    const w = status()!.wpos
    const by = [to[0] - w[0], to[1] - w[1], to[2] - w[2]]
    expectOk(await request({ type: 'machine', action: { kind: 'jog', by, feed: 3000 } }))
    await pump(() => status()?.state === 'Idle')
  }
  const jobEnds = () => out.filter((x) => x.type === 'jobEnd').length
  const simulation = () => status()?.simulation
  /** DF227 SM4: the tile messages so far. */
  const tiles = () => out.flatMap((x) => (x.type === 'simTiles' ? [x.tiles] : []))
  return { host, out, pump, request, connect, status, jogTo, jobEnds, simulation, tiles }
}

/** A setup's job: a slot with tool 1, a rapid into the stock (line 8), a tool change, a slot with tool 2. */
const PROGRAM = [
  'G21 G90 G54',
  'M3 S800',
  'G0 X10 Y10 Z5',
  'G1 Z-2 F600',
  'G1 X40',
  'G0 Z5',
  'G0 X20 Y30',
  'G0 Z-1',
  'G0 Z5',
  'M5',
  '(DFYOM TOOL CHANGE 2: 3 mm flat)',
  'M0',
  'M3 S900',
  'G0 X60 Y30',
  'G1 Z-1 F300',
  'G1 X80',
  'G0 Z5',
  'M30',
]

describe('machine host: the simulated stock (hardening DF227 SM3)', () => {
  it('a run cuts the stock with the tool in the spindle; the tool change installs the next', async () => {
    const h = harness()
    await h.connect()
    expect(h.status()?.workZero).toEqual(CORNER)
    expect(h.simulation()).toMatchObject({ cell: 0.5, removedVolume: 0, tool: 1, findings: [] })
    expectOk(
      await h.request({ type: 'jobStart', jobId: 'j1', program: { lines: PROGRAM, sections: [] } }),
    )
    expect(await h.pump(() => h.status()?.job?.phase === 'toolChange')).toBe(true)
    const atChange = h.simulation()!
    // the slot (Ø6, 30 × 2 mm) and the rapid's plunge: ≈ (30·6 + 9π)·2 + 9π·1 mm³
    expect(atChange.removedVolume).toBeGreaterThan(400)
    expect(atChange.tool).toBe(1)
    expect(atChange.findings).toEqual([
      { kind: 'rapidInMaterial', motion: 'rapid', line: 8, at: [20, 30, -1], tool: 1, depth: 1 },
    ])
    expectOk(
      await h.request({
        type: 'jobControl',
        jobId: 'j1',
        action: 'continue',
        expect: { toolChange: 2 },
      }),
    )
    expect(h.simulation()?.tool).toBe(2)
    expect(await h.pump(() => h.jobEnds() === 1)).toBe(true)
    await h.pump(() => h.status()?.state === 'Idle')
    const done = h.simulation()!
    // the second slot (Ø3, 20 × 1 mm) is in, no new finding
    expect(done.removedVolume - atChange.removedVolume).toBeGreaterThan(20 * 3 * 0.9)
    expect(done.removedVolume - atChange.removedVolume).toBeLessThan((20 * 3 + 3) * 1.1)
    expect(done.findings).toHaveLength(1)
    expect(done.revision).toBeGreaterThan(atChange.revision)
  })

  it('a jog into the stock with the spindle off is a spindleOff finding without a line', async () => {
    const h = harness()
    await h.connect()
    await h.jogTo([20, 20, 5])
    await h.jogTo([20, 20, -1.5])
    const f = h.simulation()!.findings
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ kind: 'spindleOff', motion: 'jog', tool: 1 })
    expect(f[0]!.line).toBeUndefined()
    expect(f[0]!.depth).toBeCloseTo(1.5, 3)
  })

  it('Restart simulation (a new connection) lays the stock raw again', async () => {
    const h = harness()
    await h.connect()
    await h.jogTo([20, 20, -1])
    expect(h.simulation()!.removedVolume).toBeGreaterThan(0)
    expectOk(await h.request({ type: 'disconnect' }))
    // another plan's stock (the plan change restarts the simulation)
    await h.connect({
      simulation: { ...SIMULATION, stock: { length: 80, width: 50, thickness: 9 } },
    })
    expect(h.simulation()).toMatchObject({ removedVolume: 0, findings: [], tool: 1 })
  })

  it('without a stock there is no simulation (and no tap)', async () => {
    const h = harness()
    await h.connect({ kind: 'virtual' }, false)
    await h.jogTo([20, 20, -5])
    expect(h.simulation()).toBeUndefined()
  })

  it('DF227 SM4: tile messages: the laid stock in full, then the changed tiles; reset, preset, snapshot', async () => {
    const h = harness()
    await h.connect()
    await h.pump(() => h.tiles().length > 0)
    const laid = h.tiles()[0]!
    // 100 × 60 mm at 0.5 mm: 200 × 120 cells, 4 × 2 tiles, all raw
    expect(laid.full).toBe(true)
    expect(laid.header).toMatchObject({
      nu: 200,
      nv: 120,
      cell: 0.5,
      preset: 'balanced',
      fromBelow: false,
    })
    expect(laid.header.stock).toEqual(SIMULATION.stock)
    // the pose: a top setup unturned, the stock frame's top at the corner's Z
    expect(laid.header.pose).toEqual([1, 0, 0, -300, 0, 1, 0, -200, 0, 0, 1, -52])
    expect(laid.tiles).toHaveLength(8)
    expect(laid.tiles.every((t) => t.top.every((v) => v === 12))).toBe(true)
    const n = h.tiles().length
    await h.jogTo([20, 20, 5])
    await h.jogTo([20, 20, -1.5])
    // the last message brings the window to the stock's revision
    await h.pump(
      () => h.tiles().at(-1)?.revision === h.simulation()!.revision && h.tiles().length > n,
    )
    const cut = h.tiles().slice(n)
    expect(cut.every((m) => !m.full && m.header.id === laid.header.id)).toBe(true)
    // the plunge at (20, 20) mm is in tile 0 only (cells 34–46)
    expect([...new Set(cut.flatMap((m) => m.tiles.map((t) => t.index)))]).toEqual([0])
    const t0 = cut.at(-1)!.tiles[0]!
    expect(t0.top[40 * 64 + 40]).toBeCloseTo(12 - 1.5, 3)
    expect(t0.tool[40 * 64 + 40]).toBe(1)

    // Reset stock: raw again, in full, same stock
    const r = h.tiles().length
    expectOk(await h.request({ type: 'machine', action: { kind: 'simStock', reset: true } }))
    await h.pump(() => h.tiles().length > r)
    const reset = h.tiles().at(-1)!
    expect(reset).toMatchObject({ full: true, header: { id: laid.header.id } })
    expect(reset.tiles[0]!.top.every((v) => v === 12)).toBe(true)
    expect(h.simulation()).toMatchObject({ removedVolume: 0, findings: [] })

    // another preset: a new grid with a new id
    const p = h.tiles().length
    expectOk(await h.request({ type: 'machine', action: { kind: 'simStock', preset: 'fast' } }))
    await h.pump(() => h.tiles().length > p)
    const fast = h.tiles().at(-1)!
    expect(fast.full).toBe(true)
    expect(fast.header.id).not.toBe(laid.header.id)
    expect(fast.header.preset).toBe('fast')
    expect(h.simulation()!.cell).toBe(fast.header.cell)

    // a window's snapshot: every tile again
    const q = h.tiles().length
    expectOk(await h.request({ type: 'machine', action: { kind: 'simStock', snapshot: true } }))
    await h.pump(() => h.tiles().length > q)
    expect(h.tiles().at(-1)).toMatchObject({ full: true, header: { id: fast.header.id } })
  })

  it('DF227 SM4: without a stock there are no tiles and simStock is refused', async () => {
    const h = harness()
    await h.connect({ kind: 'virtual' }, false)
    await h.jogTo([20, 20, -5])
    expect(h.tiles()).toHaveLength(0)
    const r = await h.request({ type: 'machine', action: { kind: 'simStock', reset: true } })
    expect(r.isErr() && r.unwrapErr().code).toBe('run.state')
  })
})

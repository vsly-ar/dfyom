// The machine host's simulated stock on the virtual machine (hardening DF227 SM3), over in-memory
// endpoints with fake wall timers. Spec: docs/modes/run-simulation.md#implementation-sm3
import { describe, expect, it } from 'vitest'
import { fromWire, type AppResult } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { parseWith } from '../../../shared/parse'
import { TOOL_OUT_PAUSE } from '../../post/export'
import { endMill } from '../../toolpath/testing/fixtures'
import { FakeTimers } from '../clock.fixture'
import { FAST } from '../grbl/emulator.fixture'
import type { Vec3 } from '../grbl/emulator/planner'
import type { SimulationSetup } from '../sim/stock-simulation'
import { tileRange } from '../sim/tiles'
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
  it('a run cuts the stock with the tool in the spindle; the tool change installs the next as its wait begins', async () => {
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
    // DF227 SM8: the operator put T2 in as the wait began (a touch-off now measures it)
    expect(atChange.tool).toBe(2)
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

  it('the stop before the laser takes the tool out of the simulated spindle (DF234 LZ4)', async () => {
    const h = harness()
    await h.connect()
    const lines = ['G21 G90 G54', 'G0 Z5', `(${TOOL_OUT_PAUSE})`, `M0 ;${TOOL_OUT_PAUSE}`, 'G0 Z6']
    expectOk(await h.request({ type: 'jobStart', jobId: 'j1', program: { lines, sections: [] } }))
    expect(await h.pump(() => h.status()?.job?.phase === 'programPause')).toBe(true)
    expect(h.simulation()).toMatchObject({ removedVolume: 0, findings: [] })
    expect(h.simulation()?.tool).toBeUndefined()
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

/** A 46 × 26 × 4 mm pocket (X 17…63, Y 17…43) and a Ø6 through hole at X 85 Y 30, tool 1. */
const POCKET_AND_HOLE = [
  'G21 G90 G54',
  'M3 S800',
  'G0 X20 Y20 Z5',
  'G1 Z-4 F600',
  ...[20, 25, 30, 35, 40].flatMap((y) => [`G1 X20 Y${y}`, `G1 X60 Y${y}`]),
  'G0 Z5',
  'G0 X85 Y30',
  'G1 Z-13 F300',
  'G0 Z5',
  'M5',
  'M30',
]

describe('machine host: probing the simulated stock as cut (hardening DF227 SM5)', () => {
  const probeZ = { kind: 'probeZ', plateThickness: 5, maxTravel: 30, feed: 300, retract: 2 }
  /** A simulation with the pocket and the hole cut. */
  async function cut() {
    const h = harness()
    await h.connect()
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'cut',
        program: { lines: POCKET_AND_HOLE, sections: [] },
      }),
    )
    expect(await h.pump(() => h.jobEnds() === 1)).toBe(true)
    await h.pump(() => h.status()?.state === 'Idle')
    expect(h.simulation()!.removedVolume).toBeGreaterThan(46 * 26 * 4 * 0.9)
    return h
  }
  const probeZAt = async (h: ReturnType<typeof harness>, at: Vec3) => {
    await h.jogTo(at)
    const r = await h.request({ type: 'machine', action: probeZ })
    await h.pump(() => h.status()?.state !== 'Run')
    return r
  }

  it('Probe Z on a pocket floor reads the floor; on the raw top the top', async () => {
    const h = await cut()
    const floor = expectOk(await probeZAt(h, [40, 30, 10])) as { workZero: Vec3; contact: Vec3 }
    expect(floor.workZero[2]).toBeCloseTo(CORNER[2] - 4, 2)
    expect(floor.contact[2]).toBeCloseTo(CORNER[2] - 4 + 5, 2)
    // the Z zero moved to the floor: the tool sits 2 mm above the plate after its retract
    const top = expectOk(await probeZAt(h, [80, 10, 20])) as { workZero: Vec3 }
    expect(top.workZero[2]).toBeCloseTo(CORNER[2], 2)
  })

  it('SM5b: Probe Z over the through hole or beside the stock: the plate lies on the bed', async () => {
    const h = await cut()
    // the bed is the laid stock's bottom: Z zero on the spoilboard, as for a through cut
    const bed = CORNER[2] - SIMULATION.stock.thickness
    const hole = expectOk(await probeZAt(h, [85, 30, 10])) as { workZero: Vec3; contact: Vec3 }
    expect(hole.workZero[2]).toBeCloseTo(bed, 2)
    expect(hole.contact[2]).toBeCloseTo(bed + 5, 2)
    expect(h.status()?.state).toBe('Idle')
    // Z 0 is now the bed, the stock's top 12 mm above it: up before moving across
    await h.jogTo([85, 30, 20])
    // beside the stock (left of it, wholly off its edge): the bed too
    const beside = expectOk(await probeZAt(h, [-20, 30, 20])) as { workZero: Vec3 }
    expect(beside.workZero[2]).toBeCloseTo(bed, 2)
    // half over the edge: the plate lies on the stock (the highest material under the tool)
    await h.jogTo([-20, 30, 20])
    const edge = expectOk(await probeZAt(h, [-1, 30, 20])) as { workZero: Vec3 }
    expect(edge.workZero[2]).toBeCloseTo(CORNER[2], 2)
    // probing touched nothing: no cut, no finding
    expect(h.simulation()!.findings).toEqual([])
  })

  it('a hole centre routine with the bit finds the pocket walls (within a cell)', async () => {
    const h = await cut()
    await h.jogTo([40, 30, 5])
    await h.jogTo([40, 30, -2])
    const r = expectOk(
      await h.request({
        type: 'machine',
        action: {
          kind: 'probeRoutine',
          routine: { cycle: 'centre', feature: 'hole', diameter: 60 },
          probe: { kind: 'tool', tipDiameter: 6 },
          reach: 10,
          zDistance: 10,
          depth: 2,
          clearance: 2,
          fastFeed: 300,
          slowFeed: 50,
          moveFeed: 600,
        },
      }),
    ) as { centre: { x: { value: number }; y: { value: number } } }
    // the walls read up to one cell (0.5 mm) beyond the true ones: the centre within half of it
    expect(Math.abs(r.centre.x.value - (CORNER[0] + 40))).toBeLessThanOrEqual(0.25 + 1e-3)
    expect(Math.abs(r.centre.y.value - (CORNER[1] + 30))).toBeLessThanOrEqual(0.25 + 1e-3)
  })

  it("a corner routine with the bit: the raw stock's top and edges exactly", async () => {
    const h = harness()
    await h.connect()
    await h.jogTo([4, 4, 8])
    const r = expectOk(
      await h.request({
        type: 'machine',
        action: {
          kind: 'probeRoutine',
          routine: { cycle: 'corner', corner: [-1, -1] },
          probe: { kind: 'tool', tipDiameter: 6 },
          reach: 12,
          zDistance: 20,
          depth: 3,
          clearance: 2,
          fastFeed: 300,
          slowFeed: 50,
          moveFeed: 600,
        },
      }),
    ) as { top: { value: number }; x: { value: number }; y: { value: number } }
    expect(r.top.value).toBeCloseTo(CORNER[2], 2)
    expect(r.x.value).toBeCloseTo(CORNER[0], 2)
    expect(r.y.value).toBeCloseTo(CORNER[1], 2)
    // the seeks' overtravel is absorbed, not cut: nothing removed, no finding
    expect(h.simulation()).toMatchObject({ removedVolume: 0, findings: [] })
  })

  // Hardening DF227 (after SM5): the e2e's Set X/Y zero and Check alignment assumed in a
  // simulation the box the dialogs lay 3.2/−1.7 mm off G54; the bit then sat inside the laid
  // stock ("The probe reads as touching") or probed it at the wrong place
  it("a routine probes the laid stock, not run.virtual.stock's box; without a simulation the box", async () => {
    // the dialogs' box: 3.2/−1.7 mm off the laid stock's corner, its top 1 mm lower
    const box = {
      min: [CORNER[0] + 3.2, CORNER[1] - 1.7, CORNER[2] - 13],
      max: [CORNER[0] + 103.2, CORNER[1] + 58.3, CORNER[2] - 1],
    }
    for (const simulate of [true, false]) {
      const h = harness()
      await h.connect({}, simulate)
      expectOk(
        await h.request({
          type: 'machine',
          action: { kind: 'virtualStock', stock: box, touch: false },
        }),
      )
      await h.jogTo([8, 4, 8])
      const r = expectOk(
        await h.request({
          type: 'machine',
          action: {
            kind: 'probeRoutine',
            routine: { cycle: 'corner', corner: [-1, -1] },
            probe: { kind: 'tool', tipDiameter: 6 },
            reach: 12,
            zDistance: 20,
            depth: 3,
            clearance: 2,
            fastFeed: 300,
            slowFeed: 50,
            moveFeed: 600,
          },
        }),
      ) as { top: { value: number }; x: { value: number }; y: { value: number } }
      const want = simulate ? CORNER : [box.min[0]!, box.min[1]!, box.max[2]!]
      expect(r.x.value).toBeCloseTo(want[0]!, 2)
      expect(r.y.value).toBeCloseTo(want[1]!, 2)
      expect(r.top.value).toBeCloseTo(want[2]!, 2)
    }
  })

  it("the touch readout sees the stock as cut, not run.virtual.stock's box", async () => {
    const h = await cut()
    // a box the dialog laid elsewhere is not what the bit touches in a simulation
    const elsewhere = { min: [-700, -500, -90], max: [-600, -450, -80] }
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'virtualStock', stock: elsewhere, touch: true, toolDiameter: 6 },
      }),
    )
    await h.jogTo([40, 30, 1])
    await h.jogTo([40, 30, -3.9])
    expect(h.status()?.pins ?? '').not.toContain('P')
    await h.jogTo([40, 30, -4])
    await h.pump(() => h.status()?.pins?.includes('P') === true)
    expect(h.status()?.pins).toContain('P')
    expectOk(await h.request({ type: 'machine', action: { kind: 'virtualStock', touch: false } }))
    await h.pump(() => h.status()?.pins?.includes('P') !== true)
    expect(h.status()?.pins ?? '').not.toContain('P')
  })

  it('SM5b: the touch readout feels the bed through the through hole and beside the stock', async () => {
    const h = await cut()
    expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'virtualStock', touch: true, toolDiameter: 6 },
      }),
    )
    // the bed: 12 mm (the stock's thickness) below the up face's Z 0
    for (const [x, y] of [
      [85, 30],
      [-20, 30],
    ] as const) {
      await h.jogTo([x, y, 2])
      await h.jogTo([x, y, -11.9])
      expect(h.status()?.pins ?? '').not.toContain('P')
      await h.jogTo([x, y, -12])
      await h.pump(() => h.status()?.pins?.includes('P') === true)
      expect(h.status()?.pins).toContain('P')
      await h.jogTo([x, y, 2])
      await h.pump(() => h.status()?.pins?.includes('P') !== true)
    }
  })

  it('the tool setter is unaffected: its plate on the spoilboard, not the stock', async () => {
    const h = harness()
    await h.connect()
    const spot = [CORNER[0] - 40, CORNER[1] + 30] as const
    await h.jogTo([-40, 30, 5])
    const r = expectOk(
      await h.request({
        type: 'machine',
        action: { kind: 'probeSetter', step: 'measure', spot, feed: 300, slowFeed: 50, retract: 2 },
      }),
    ) as { contact: number }
    // RV's virtual setter: 8 mm below the work zero's stock top
    expect(r.contact).toBeCloseTo(CORNER[2] - 8, 2)
  })
})

/** A 16 × 6 mm pocket 7 mm deep about the stock's centre (X 50 Y 30), tool 1 (Ø6). */
const CENTRE_POCKET = [
  'G21 G90 G54',
  'M3 S800',
  'G0 X50 Y30 Z5',
  'G1 Z-7 F600',
  'G1 X45',
  'G1 X55',
  'G0 Z5',
  'M5',
  'M30',
]

describe('machine host: setup changes carry the stock (hardening DF227 SM6)', () => {
  /** The bottom setup's layout: unplaced, so it is turned in place (its X/Y here don't count). */
  const BOTTOM = {
    setupId: 'bottom',
    direction: '-z',
    rotation: 0,
    corner: [0, 0, CORNER[2]],
    tools: [{ n: 1, tool: endMill(6) }],
    spindle: 1,
    workZero: [0, 0, CORNER[2]],
  }
  /** The cell (mm, stock frame) of the latest full tiles plus what followed them: empty? */
  function emptyAt(h: ReturnType<typeof harness>, x: number, y: number): boolean {
    const all = h.tiles()
    const id = all.at(-1)!.header.id
    const { nu, nv, cell } = all.at(-1)!.header
    const i = Math.floor(x / cell)
    const j = Math.floor(y / cell)
    let top = NaN
    let under = 0
    for (const m of all.filter((t) => t.header.id === id))
      for (const t of m.tiles) {
        const r = tileRange(nu, nv, t.index)
        if (i < r.i0 || i >= r.i1 || j < r.j0 || j >= r.j1) continue
        const k = (j - r.j0) * (r.i1 - r.i0) + (i - r.i0)
        top = t.top[k]!
        under = t.under?.[k] ?? 0
      }
    // under = −bottom: empty when top ≤ bottom
    return top + under <= 0
  }

  it('two setups: the bottom setup turned in place finishes the top pocket through', async () => {
    const h = harness()
    await h.connect()
    const run = async (jobId: string) => {
      const ends = h.jobEnds()
      expectOk(
        await h.request({
          type: 'jobStart',
          jobId,
          program: { lines: CENTRE_POCKET, sections: [] },
        }),
      )
      expect(await h.pump(() => h.jobEnds() === ends + 1)).toBe(true)
      await h.pump(() => h.status()?.state === 'Idle')
    }
    await run('top')
    await h.pump(() => h.tiles().at(-1)?.revision === h.simulation()!.revision)
    expect(emptyAt(h, 50, 30)).toBe(false)
    const laid = h.tiles().at(-1)!.header
    // the setup change: the virtual operator turns the stock over for the bottom setup
    const n = h.tiles().length
    expectOk(await h.request({ type: 'machine', action: { kind: 'simStock', lay: BOTTOM } }))
    await h.pump(() => h.tiles().length > n)
    const turned = h.tiles().at(-1)!
    // the whole stock again under a new id, with the turned pose and its work zero
    expect(turned.full).toBe(true)
    expect(turned.header.id).not.toBe(laid.id)
    expect(turned.header.fromBelow).toBe(true)
    expect(turned.header.pose).not.toEqual(laid.pose)
    expect(turned.header.workZero).toEqual(CORNER)
    expect(h.simulation()!.findings).toEqual([])
    // the same setup again: nothing new
    const again = h.tiles().length
    expectOk(await h.request({ type: 'machine', action: { kind: 'simStock', lay: BOTTOM } }))
    await h.pump(() => false, 300)
    expect(h.tiles().length).toBe(again)
    // G54 on the bottom's corner (here the same MPos: turned in place, unrotated)
    expect(h.status()?.workZero).toEqual(CORNER)
    await run('bottom')
    await h.pump(() => h.tiles().at(-1)?.revision === h.simulation()!.revision)
    expect(emptyAt(h, 50, 30)).toBe(true)
    expect(emptyAt(h, 20, 30)).toBe(false)
    expect(h.simulation()!.findings).toEqual([])
  })

  it('never during a run; a hand turn (a side setup) lays the stock over in full', async () => {
    const h = harness()
    await h.connect()
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j',
        program: { lines: [...CENTRE_POCKET.slice(0, -2), 'M0', 'M5', 'M30'], sections: [] },
      }),
    )
    expect(await h.pump(() => h.status()?.job?.phase === 'programPause')).toBe(true)
    const r = await h.request({ type: 'machine', action: { kind: 'simStock', lay: BOTTOM } })
    expect(r.isErr() && r.unwrapErr().code).toBe('run.state')
    const t = await h.request({ type: 'machine', action: { kind: 'simStock', turn: 'leftRight' } })
    expect(t.isErr() && t.unwrapErr().code).toBe('run.state')
    expectOk(await h.request({ type: 'jobControl', jobId: 'j', action: 'stop' }))
    expect(await h.pump(() => h.jobEnds() === 1)).toBe(true)
    await h.pump(() => h.status()?.state === 'Idle')
    const n = h.tiles().length
    expectOk(await h.request({ type: 'machine', action: { kind: 'simStock', turn: 'frontBack' } }))
    await h.pump(() => h.tiles().length > n)
    const turned = h.tiles().at(-1)!
    expect(turned).toMatchObject({ full: true, header: { fromBelow: true } })
    // the work zero on a hand-turned stock is unknown: no Zero at stock corner
    expect(turned.header.workZero).toBeUndefined()
  })
})

describe('machine host: practice errors and start state (hardening DF227 SM8)', () => {
  const probeZ = { kind: 'probeZ', plateThickness: 5, maxTravel: 40, feed: 300, retract: 2 }
  const simStock = (h: ReturnType<typeof harness>, action: Record<string, unknown>) =>
    h.request({ type: 'machine', action: { kind: 'simStock', ...action } })
  const lastHeader = (h: ReturnType<typeof harness>) => h.tiles().at(-1)!.header
  /** The laid stock's up-face front-left corner (MPos) from the last tile header's pose. */
  const laidCorner = (h: ReturnType<typeof harness>): Vec3 => {
    const p = lastHeader(h).pose
    const s: Vec3 = [0, 0, SIMULATION.stock.thickness]
    const at = (i: number) =>
      p[4 * i]! * s[0] + p[4 * i + 1]! * s[1] + p[4 * i + 2]! * s[2] + p[4 * i + 3]!
    return [at(0), at(1), at(2)]
  }

  it('connects with practice errors: the stock lies misplaced, the header says so, seeded', async () => {
    const a = harness()
    await a.connect({ simulation: { ...SIMULATION, workZero: CORNER, practice: { seed: 7 } } })
    await a.pump(() => a.tiles().length > 0)
    const b = harness()
    await b.connect({ simulation: { ...SIMULATION, workZero: CORNER, practice: { seed: 7 } } })
    await b.pump(() => b.tiles().length > 0)
    expect(lastHeader(a)).toMatchObject({ practice: true })
    expect(lastHeader(a).pose).toEqual(lastHeader(b).pose)
    const c = laidCorner(a)
    expect(Math.abs(c[0] - CORNER[0])).toBeGreaterThan(0.5)
    // Zero at stock corner's target is the stock's real corner
    const wz = lastHeader(a).workZero!
    expect(wz[0]).toBeCloseTo(c[0], 6)
    expect(wz[1]).toBeCloseTo(c[1], 6)
  })

  it('a tool change: the next tool goes in as the wait begins with its own length; Probe Z measures it', async () => {
    const h = harness()
    await h.connect({ simulation: { ...SIMULATION, practice: { seed: 7 } } })
    expectOk(
      await h.request({ type: 'jobStart', jobId: 'j1', program: { lines: PROGRAM, sections: [] } }),
    )
    expect(await h.pump(() => h.status()?.job?.phase === 'toolChange')).toBe(true)
    expect(h.simulation()?.tool).toBe(2)
    // the raw top far from the first cuts, in work coordinates: G54 Z was the up face with T1
    await h.jogTo([90, 50, 20])
    const r = expectOk(await h.request({ type: 'machine', action: probeZ })) as { workZero: Vec3 }
    await h.pump(() => h.status()?.state === 'Idle')
    // T2 reaches further down (or less far) by its practice length: G54 Z moves by it
    const moved = CORNER[2] - r.workZero[2]
    expect(Math.abs(moved)).toBeGreaterThanOrEqual(2 - 0.01)
    expect(Math.abs(moved)).toBeLessThanOrEqual(10 + 0.01)
  })

  it('switched on and off, and Lay stock at work zero: laid again under a new tile id; never during a run', async () => {
    const h = harness()
    await h.connect({ simulation: { ...SIMULATION, workZero: CORNER } })
    await h.pump(() => h.tiles().length > 0)
    const id = lastHeader(h).id
    expect(lastHeader(h).practice).toBeUndefined()
    expectOk(await simStock(h, { practice: { seed: 3 } }))
    await h.pump(() => lastHeader(h).id !== id)
    expect(lastHeader(h)).toMatchObject({ practice: true })
    expect(Math.abs(laidCorner(h)[0] - CORNER[0])).toBeGreaterThan(0.5)
    // G54 elsewhere: the operator moves the stock under it, square
    await h.jogTo([-20, 15, 20])
    expectOk(
      await h.request({ type: 'machine', action: { kind: 'setWorkZero', axes: ['x', 'y'] } }),
    )
    await h.pump(() => h.status()!.workZero[0] !== CORNER[0])
    const g54 = h.status()!.workZero
    const before = lastHeader(h).id
    expectOk(await simStock(h, { layAtZero: true }))
    await h.pump(() => lastHeader(h).id !== before)
    const c = laidCorner(h)
    expect(c[0]).toBeCloseTo(g54[0], 6)
    expect(c[1]).toBeCloseTo(g54[1], 6)
    expect(c[2]).toBeCloseTo(CORNER[2], 6)
    expectOk(await simStock(h, { practice: false }))
    expect(await h.pump(() => lastHeader(h).practice === undefined)).toBe(true)
    expect(laidCorner(h)[0]).toBeCloseTo(g54[0], 6)
    // never during a run
    expectOk(
      await h.request({
        type: 'jobStart',
        jobId: 'j',
        program: { lines: ['G21 G90', 'M0', 'M30'], sections: [] },
      }),
    )
    expect(await h.pump(() => h.status()?.job?.phase === 'programPause')).toBe(true)
    for (const a of [{ practice: false }, { layAtZero: true }, { start: false }]) {
      const r = await simStock(h, a)
      expect(r.isErr() && r.unwrapErr().code).toBe('run.state')
    }
  })

  it('the start state: laid at once, and again by Reset stock; another grid refused', async () => {
    const h = harness()
    await h.connect()
    await h.pump(() => h.tiles().length > 0)
    const { nu, nv } = lastHeader(h)
    const top = new Float32Array(nu * nv).fill(SIMULATION.stock.thickness - 1)
    const under = new Float32Array(nu * nv)
    const wrong = await simStock(h, { start: { top: new Float32Array(4), under } })
    expect(wrong.isErr() && wrong.unwrapErr().code).toBe('input.malformed')
    const id = lastHeader(h).id
    expectOk(await simStock(h, { start: { top, under } }))
    await h.pump(() => lastHeader(h).id !== id && h.tiles().at(-1)!.full)
    expect(lastHeader(h)).toMatchObject({ asCut: true })
    expect(h.tiles().at(-1)!.tiles[0]!.top[0]).toBe(11)
    expect(h.simulation()).toMatchObject({ removedVolume: 0, findings: [] })
    expectOk(await simStock(h, { reset: true }))
    await h.pump(() => h.tiles().at(-1)!.full && h.tiles().at(-1)!.revision > 0)
    expect(h.tiles().at(-1)!.tiles[0]!.top[0]).toBe(11)
    expectOk(await simStock(h, { start: false }))
    await h.pump(() => lastHeader(h).asCut === undefined)
    expect(h.tiles().at(-1)!.tiles[0]!.top[0]).toBe(12)
  })

  it('one bed: a bed map reads it flat without practice errors, warped with them, as Probe Z off the stock', async () => {
    const point = {
      kind: 'surfacePoint',
      travelZ: CORNER[2] + 20,
      zDistance: 40,
      retract: 2,
      fastFeed: 300,
      slowFeed: 50,
      moveFeed: 1000,
      bed: true,
    }
    const bed = CORNER[2] - SIMULATION.stock.thickness
    // beside the stock, left of it (G54 is the laid corner: work −30, 30)
    const at = (h: ReturnType<typeof harness>) =>
      h.request({ type: 'machine', action: { ...point, at: [CORNER[0] - 30, CORNER[1] + 30] } })
    const flat = harness()
    await flat.connect()
    await flat.jogTo([-30, 30, 20])
    const a = expectOk(await at(flat)) as { z: number }
    expect(a.z).toBeCloseTo(bed, 2)
    const warped = harness()
    await warped.connect({ simulation: { ...SIMULATION, practice: { seed: 5 } } })
    await warped.jogTo([-30, 30, 20])
    const b = expectOk(await at(warped)) as { z: number }
    expect(Math.abs(b.z - bed)).toBeGreaterThan(0.001)
    // Probe Z at the same spot, beside the stock: the plate lies on that same bed
    await warped.jogTo([-30, 30, 20])
    const r = expectOk(await warped.request({ type: 'machine', action: probeZ })) as {
      workZero: Vec3
    }
    expect(r.workZero[2]).toBeCloseTo(b.z, 2)
  })
})

describe('machine host: a lost connection keeps the simulated stock (hardening DF342)', () => {
  it('the reconnect with keepSimulation finds the cuts, the pose and the findings; a plain connect lays it raw', async () => {
    const h = harness()
    /** A plain connect: handshake and reads, never prepared (auto-reconnect's). */
    const plain = async (target: Record<string, unknown>) =>
      expectOk(
        await h.request({
          type: 'connect',
          target: {
            kind: 'virtual',
            settings: SETTINGS,
            homing: true,
            timeScale: 'max',
            machineKey: KEY,
            ...target,
          },
        }),
      )
    await h.connect({ simulation: { ...SIMULATION, practice: { seed: 7 } } })
    expectOk(
      await h.request({ type: 'jobStart', jobId: 'j1', program: { lines: PROGRAM, sections: [] } }),
    )
    expect(await h.pump(() => h.status()?.job?.phase === 'toolChange')).toBe(true)
    const before = h.simulation()!
    expect(before.removedVolume).toBeGreaterThan(0)
    expect(before.findings.length).toBeGreaterThan(0)
    await h.pump(() => h.tiles().length > 0)
    const pose = h.tiles().at(-1)!.header.pose
    expectOk(await h.request({ type: 'machine', action: { kind: 'simulateLostConnection' } }))
    expect(
      await h.pump(() => h.out.some((m) => m.type === 'event' && m.kind === 'connectionLost')),
    ).toBe(true)
    await h.pump(() => h.jobEnds() === 1)

    // auto-reconnect: powers up where it stopped, never prepared, the stock kept
    const n = h.tiles().length
    await plain({ simulation: { ...SIMULATION, practice: { seed: 99 } }, keepSimulation: true })
    await h.pump(() => h.tiles().length > n)
    const after = h.simulation()!
    expect(after.removedVolume).toBe(before.removedVolume)
    expect(after.findings).toEqual(before.findings)
    expect(after.tool).toBe(2)
    const kept = h.tiles().at(-1)!
    expect(kept.full).toBe(true)
    expect(kept.header.pose).toEqual(pose)

    // a plain connect (Restart simulation, the user's Connect) lays the stock raw again
    expectOk(await h.request({ type: 'disconnect' }))
    await plain({ simulation: SIMULATION })
    expect(h.simulation()).toMatchObject({ removedVolume: 0, findings: [] })
  })
})

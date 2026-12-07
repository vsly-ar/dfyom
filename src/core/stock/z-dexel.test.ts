// Stock model SM-5 (docs/architecture/stock-model.md#the-z-dexel-kernel-sm-5): the Z-dexel
// kernel's intervals and sweeps, one grid for ±z, byte-equality of its ±z maps with the offline
// cut maps (every tool profile, lines, arcs, helices, drill cycles, both sides, turned and zeroed
// setups, as-cut stamps), its stock frames (Run's column map) answering as its face frames, the
// carve of a ray in the middle, and snapshots.
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { rectangle } from '../geometry/through-depth'
import type { Vec3 } from '../geometry/model'
import { ColumnMap } from '../run/sim/column-map'
import { columnsOf } from '../run/sim/columns'
import type { Move, Toolpath, ToolpathTool } from '../toolpath/model'
import {
  CutGrid,
  simulateHeightmap,
  type SimulateInput,
  type SimulateSetup,
} from '../toolpath/simulate'
import { NO_CLASS_STATS } from '../toolpath/stats'
import { bullNose, chamferMill, drill, endMill, taperedBall } from '../toolpath/testing/fixtures'
import { toolProfile } from '../toolpath/tool-profile'
import { faceSetupFrame, type StockQuery } from './query'
import { simulateStock } from './simulate-stock'
import { legacyCutMapsStock, legacyStampAsCut } from './testing/legacy-cut-maps'
import { belowOrigin, ZDexel, type ZStamp } from './z-dexel'

const STOCK = { length: 30, width: 20, thickness: 10 }
const CELL = 0.5
const T = STOCK.thickness
const W = STOCK.width
const sample = { mode: 'sample' } as const
const ball = (d: number): ToolpathTool => ({ ...bullNose(d, d / 2), type: 'ballEndMill' })

const tp = (moves: Move[], id = 'op'): Toolpath => ({
  planOperationId: id,
  tool: 't',
  spindleSpeed: 0,
  passes: [{ kind: 'rough', moves }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
const arc = (to: Vec3, center: [number, number], cw = false): Move => ({
  kind: 'arc',
  to,
  center,
  cw,
  feed: 1000,
  role: 'cut',
})

/** A slot from above (stock frame) and a pocket from below, each a few straight moves. */
const FROM_ABOVE: readonly (readonly [Vec3, Vec3])[] = [
  [
    [5, 5, T - 2],
    [25, 5, T - 2],
  ],
  [
    [25, 5, T - 2],
    [25, 15, T - 3.5],
  ],
]
const FROM_BELOW: readonly (readonly [Vec3, Vec3])[] = [
  [
    [8, 12, 1.5],
    [20, 12, 1.5],
  ],
]
const flat = toolProfile(endMill(4))
const bull = toolProfile(bullNose(6, 1))

/** The cut in the kernel's face frames: from below u = x, v = W − y, w = −z. */
function faceModel(stock = STOCK, cell = CELL): ZDexel {
  const m = new ZDexel(stock, cell)
  const top = faceSetupFrame('+z', stock)
  const bottom = faceSetupFrame('-z', stock)
  const T = stock.thickness
  for (const [a, b] of FROM_ABOVE)
    expectOk(m.sweep(top, flat, [a[0], a[1], a[2] - T], [line([b[0], b[1], b[2] - T])]))
  for (const [a, b] of FROM_BELOW)
    expectOk(
      m.sweep(
        bottom,
        bull,
        [a[0], stock.width - a[1], -a[2]],
        [line([b[0], stock.width - b[1], -b[2]])],
      ),
    )
  return m
}

/** The same cut as Run's column map sweeps it (stock frames). */
function columnMap(stock = STOCK, cell = CELL): ColumnMap {
  const map = new ColumnMap(stock, cell)
  for (const [a, b] of FROM_ABOVE) map.sweep(a, b, false, flat, 1, 0)
  for (const [a, b] of FROM_BELOW) map.sweep(a, b, true, bull, 2, 0)
  return map
}

function expectSameStock(a: StockQuery, b: StockQuery, tol: number): void {
  expect(a.families).toEqual(b.families)
  const { nu, nv } = a.families[0]!
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const p = a.intervals('z', i, j)
      const q = b.intervals('z', i, j)
      expect(q.length, `ray ${i},${j}`).toBe(p.length)
      p.forEach((s, k) => {
        expect(Math.abs(s[0] - q[k]![0]), `ray ${i},${j} enter`).toBeLessThan(tol)
        expect(Math.abs(s[1] - q[k]![1]), `ray ${i},${j} exit`).toBeLessThan(tol)
      })
    }
  expect(Math.abs(a.volume() - b.volume())).toBeLessThan(tol * STOCK.length * STOCK.width)
}

describe('the Z-dexel kernel: intervals and sweeps', () => {
  it('raw: whole rays, raw fields, the box volume', () => {
    const q = new ZDexel(STOCK, CELL)
    expect(q.families).toEqual([{ axis: 'z', cell: CELL, nu: 60, nv: 40 }])
    expect(q.intervals('z', 0, 0)).toEqual([[0, T]])
    expect(q.heightField(faceSetupFrame('+z', STOCK), sample)!.raw).toBe(true)
    expect(q.heightField(faceSetupFrame('-z', STOCK), sample)!.raw).toBe(true)
    expect(q.volume()).toBeCloseTo(30 * 20 * 10, 9)
    expect(q.key).toBeUndefined()
  })

  it('a sweep from above lowers the top, one from below raises the bottom, on the same ray', () => {
    const q = faceModel()
    const at = (x: number, y: number) => q.materialAlong([x, y, 0], [0, 0, 1])!
    // the slot from above at (10, 5): 2 mm deep; the pocket from below at (10, 12): 1.5 mm up
    expect(at(10.1, 5.1)).toEqual([[0, T - 2]])
    expect(at(10.1, 12.1)).toEqual([[1.5, T]])
    expect(at(2.1, 2.1)).toEqual([[0, T]])
    expect(at(-1, 2)).toEqual([])
    expect(q.materialAlong([10, 5, 0], [0, 0, -1])).toEqual(at(10.1, 5.1))
    expect(q.used).toEqual(['+z', '-z'])
    // the ±z fields: the surfaces in the face frames (the bottom's rows mirrored)
    const top = q.heightField(faceSetupFrame('+z', STOCK), sample)!
    const bottom = q.heightField(faceSetupFrame('-z', STOCK), sample)!
    expect(top.h[Math.floor(5.1 / CELL) * 60 + Math.floor(10.1 / CELL)]).toBe(-2)
    expect(bottom.h[Math.floor((W - 12.1) / CELL) * 60 + Math.floor(10.1 / CELL)]).toBe(-1.5)
    expect(bottom.origin).toEqual([0, 0])
  })

  it('every tool profile cuts as the cut map does (the same `CutGrid` numbers)', () => {
    for (const tool of [
      endMill(6),
      bullNose(6, 1),
      ball(6),
      drill(5),
      chamferMill(10),
      taperedBall(6, 1, 10),
    ]) {
      const p = toolProfile(tool)
      const m = new ZDexel(STOCK, CELL)
      const g = new CutGrid(STOCK.length, STOCK.width, CELL)
      const moves = [
        line([25, 6, -3]),
        arc([25, 14, -3], [25, 10]),
        arc([5, 14, -4], [15, 14], true),
      ]
      expectOk(m.sweep(faceSetupFrame('+z', STOCK), p, [5, 6, -1], moves))
      g.cut(p, [5, 6, -1], moves)
      const field = m.heightField(faceSetupFrame('+z', STOCK), sample)!
      const old = Float32Array.from(g.h, (v) => Math.max(-T, v))
      expect(Buffer.from(field.h.buffer).equals(Buffer.from(old.buffer)), tool.type).toBe(true)
    }
  })

  it('an emptied ray has no interval; its fields keep the surfaces (clamped at the far face)', () => {
    const m = new ZDexel(STOCK, CELL)
    m.use('+z')
    m.above.h[0] = -T - 3
    expect(m.intervals('z', 0, 0)).toEqual([])
    expect(m.heightField(faceSetupFrame('+z', STOCK), sample)!.h[0]).toBe(-T)
    expect(m.volume()).toBeCloseTo(30 * 20 * 10 - CELL * CELL * T, 9)
  })

  it('only the Z family and the ±z face frames in SM-5', () => {
    const q = faceModel()
    expect(q.materialAlong([1, 1, 1], [1, 0, 0])).toBeUndefined()
    expect(q.intervals('x', 0, 0)).toEqual([])
    expect(q.heightField(faceSetupFrame('+x', STOCK), sample)).toBeUndefined()
    expect(q.heightField(faceSetupFrame('+z', STOCK), { mode: 'upper' })).toBeUndefined()
    expectErrCode(
      q.sweep(faceSetupFrame('+x', STOCK), flat, [0, 0, 0], [line([1, 0, -1])]),
      'input.malformed',
    )
  })
})

describe('the Z-dexel kernel: carving a ray in the middle (multi-interval, for SM-6)', () => {
  it('splits a ray, merges nothing, and the ±z sweeps still clip its ends', () => {
    const m = new ZDexel(STOCK, CELL)
    expect(m.carve(4, 4, 3, 5)).toBeCloseTo(2, 9)
    expect(m.intervals('z', 4, 4)).toEqual([
      [0, 3],
      [5, T],
    ])
    expect(m.carve(4, 4, 6, 7)).toBeCloseTo(1, 9)
    expect(m.carve(4, 4, 3.5, 4.5)).toBe(0) // already air
    expect(m.intervals('z', 4, 4)).toEqual([
      [0, 3],
      [5, 6],
      [7, T],
    ])
    // a cut from above to 2 below the top (z 8): the top interval shortens
    m.use('+z')
    m.above.h[4 * m.nu + 4] = -2
    expect(m.intervals('z', 4, 4)).toEqual([
      [0, 3],
      [5, 6],
      [7, 8],
    ])
    // from above below 6.5 (z 3.5): only [0, 3] is left; the volume counts the intervals
    m.above.h[4 * m.nu + 4] = -6.5
    expect(m.intervals('z', 4, 4)).toEqual([[0, 3]])
    expect(m.volume()).toBeCloseTo(30 * 20 * 10 - CELL * CELL * 7, 6)
    // a carve beside the stock or of a ray's air removes nothing
    expect(m.carve(-1, 0, 0, T)).toBe(0)
    expect(m.carve(4, 4, 4, 9)).toBe(0)
  })

  it('keeps many rays with many intervals through moves and compaction', () => {
    const m = new ZDexel(STOCK, CELL)
    for (let k = 0; k < 600; k++) {
      const i = k % 60
      const j = (k * 7) % 40
      for (let s = 0; s < 4; s++) {
        const lo = 1 + 2 * s + (k % 3) * 0.25
        m.carve(i, j, lo, lo + 0.5)
      }
    }
    for (let k = 0; k < 600; k++) {
      const i = k % 60
      const j = (k * 7) % 40
      const r = m.intervals('z', i, j)
      expect(r).toHaveLength(5)
      const len = r.reduce((s, [a, b]) => s + b - a, 0)
      expect(len).toBeCloseTo(T - 2, 5)
    }
    // the snapshot keeps the carved rays: a model laid from it answers the same
    const again = ZDexel.from(m.snapshot())
    expectSameStock(m, again, 1e-12)
  })
})

describe('the Z-dexel kernel: one grid for ±z', () => {
  it('its stock frames (the column map) answer as its face frames for the same cut', () => {
    expectSameStock(faceModel(), columnMap().model, 1e-4)
  })

  it('columnsOf lays the column map from its fields and reads back the same', () => {
    const q = faceModel()
    const start = columnsOf(q, 60, 40, T)!
    const map = new ColumnMap(STOCK, CELL)
    map.reset(start)
    expectSameStock(q, map.model, 1e-5)
    for (const side of ['+z', '-z'] as const) {
      const a = q.heightField(faceSetupFrame(side, STOCK), sample)!
      const b = map.model.heightField(faceSetupFrame(side, STOCK), sample)!
      expect(b.raw).toBe(false)
      for (let k = 0; k < a.h.length; k++) expect(Math.abs(a.h[k]! - b.h[k]!)).toBeLessThan(1e-5)
    }
  })

  it('a raw column map: raw fields, whole rays', () => {
    const q = new ColumnMap(STOCK, CELL).model
    expect(q.heightField(faceSetupFrame('+z', STOCK), sample)!.raw).toBe(true)
    expect(q.heightField(faceSetupFrame('-z', STOCK), sample)!.raw).toBe(true)
    expect(q.intervals('z', 59, 39)).toEqual([[0, T]])
    expect(q.volume()).toBeCloseTo(30 * 20 * 10, 6)
  })

  it('a width that is not a whole number of cells: the −z cells sit on the rays (the SM-4 limit fixed)', () => {
    const stock = { length: 30, width: 20.3, thickness: 10 }
    const o = belowOrigin(stock.width, CELL, 41)
    expect(o).toBeCloseTo(20.3 - 41 * 0.5, 12) // −0.2: the −z grid shifted onto the rays
    expect(belowOrigin(20, CELL, 40)).toBe(0)
    const kernel = faceModel(stock)
    // the column map sweeps the bottom in the stock frame on the rays themselves
    expectSameStock(kernel, columnMap(stock).model, 1e-4)
    // the old offline map lies 0.2 mm off: read with its rows mirrored it pairs other cells
    const bottom = new CutGrid(stock.length, stock.width, CELL)
    for (const [a, b] of FROM_BELOW)
      bottom.segment(bull, [a[0], stock.width - a[1], -a[2]], [b[0], stock.width - b[1], -b[2]])
    const old = legacyCutMapsStock(
      [
        {
          direction: '+z',
          cell: CELL,
          nu: 60,
          nv: 41,
          h: new Float32Array(60 * 41),
          by: new Uint16Array(60 * 41),
        },
        {
          direction: '-z',
          cell: CELL,
          nu: 60,
          nv: 41,
          h: Float32Array.from(bottom.h, (v) => Math.max(-10, v)),
          by: new Uint16Array(60 * 41),
        },
      ],
      stock,
    )
    let differ = 0
    for (let j = 0; j < 41; j++)
      for (let i = 0; i < 60; i++)
        if (old.intervals('z', i, j)[0]![0] !== kernel.intervals('z', i, j)[0]![0]) differ++
    expect(differ).toBeGreaterThan(0) // the pocket's walls from below, a row off
  })
})

// ── byte-equality with the offline cut maps ──────────────────────────────────────────────────

const LOOP: Move[] = [
  rapid([6, 6, 5]),
  line([6, 6, -2]),
  line([30, 6, -2]),
  arc([34, 10, -2], [30, 10]),
  line([34, 20, -2.5]),
  arc([24, 24, -3], [29, 22], false), // a helix
  line([6, 20, -1]), // sloped
  line([6, 6, -2]),
]

/** A corpus of moves over both sides and every profile, in turned and zeroed setups. */
function corpus(
  stock: { length: number; width: number; thickness: number },
  cell: number,
): SimulateInput {
  const drillMove: Move = {
    kind: 'drill',
    at: [20, 15],
    top: 0,
    bottom: -6,
    cycle: 'peck',
    peck: 2,
    retract: 2,
    feed: 300,
  }
  const setups: SimulateSetup[] = [
    {
      direction: '+z',
      rotation: 0,
      toolpaths: [
        { tool: endMill(6), toolpath: tp(LOOP, 'a') },
        {
          tool: ball(4),
          toolpath: tp([rapid([8, 8, 3]), line([8, 8, -1]), line([32, 22, -4])], 'b'),
        },
        { tool: drill(5), toolpath: tp([drillMove], 'c') },
      ],
    },
    {
      direction: '+z',
      rotation: 90,
      zero: [1.5, -2],
      toolpaths: [
        {
          tool: chamferMill(10),
          toolpath: tp([rapid([10, 10, 1]), line([10, 10, -1]), line([20, 12, -1])], 'd'),
        },
      ],
    },
    {
      direction: '+x',
      rotation: 0,
      toolpaths: [
        {
          tool: endMill(3),
          toolpath: tp([rapid([2, 2, 1]), line([2, 2, -1]), line([8, 2, -1])], 'side'),
        },
      ],
    },
    {
      direction: '-z',
      rotation: 0,
      toolpaths: [
        { tool: bullNose(6, 1), toolpath: tp(LOOP, 'e') },
        {
          tool: taperedBall(4, 1, 10),
          toolpath: tp([rapid([12, 12, 1]), line([12, 12, -2]), line([28, 18, -5])], 'f'),
        },
      ],
    },
  ]
  return { stock, cell, setups }
}

const STAMPS: ZStamp[] = [
  { direction: '+z', region: rectangle(18, 12), floor: -4.5 },
  { direction: '-z', region: 'face', floor: -0.75 },
]

function bytes(a: ArrayBufferView): Buffer {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength)
}

describe('the Z-dexel kernel: byte-equal ±z maps (the SM-5 guard)', () => {
  for (const [name, stock, cell] of [
    ['whole cells', { length: 40, width: 30, thickness: 10 }, 0.25],
    ['0.1 mm cells', { length: 40, width: 30, thickness: 10 }, 0.1],
    ['a length not a whole number of cells', { length: 40.3, width: 30, thickness: 10 }, 0.25],
  ] as const)
    it(`equals simulateHeightmap with the stamps (${name})`, () => {
      const input = corpus(stock, cell)
      const old = legacyStampAsCut(expectOk(simulateHeightmap(input)), STAMPS, stock)
      const sim = expectOk(simulateStock(input, { stamps: STAMPS, families: 'z' }))
      expect(sim.sides).toBe(true)
      const maps = sim.model.faceMaps()
      expect(maps.map((m) => m.direction)).toEqual(['+z', '-z'])
      for (const m of maps) {
        const o = old.find((x) => x.direction === m.direction)!
        expect([m.nu, m.nv]).toEqual([o.nu, o.nv])
        expect(bytes(m.h).equals(bytes(o.h)), `${m.direction} h`).toBe(true)
        expect(bytes(m.by).equals(bytes(o.by)), `${m.direction} by`).toBe(true)
      }
    })

  it('a width not a whole number of cells: +z byte-equal; −z on the rays, not on the face grid', () => {
    const stock = { length: 40, width: 30.3, thickness: 10 }
    const input = corpus(stock, 0.25)
    const old = expectOk(simulateHeightmap(input))
    const sim = expectOk(simulateStock(input, { families: 'z' }))
    const [top, bottom] = sim.model.faceMaps()
    expect(bytes(top!.h).equals(bytes(old[0]!.h))).toBe(true)
    expect(bottom!.origin[1]).toBeCloseTo(30.3 - 122 * 0.25, 12)
    // the −z map equals the cut map swept on the shifted grid (the rays seen from below)
    const shifted = new CutGrid(stock.length, stock.width, 0.25, { origin: [0, bottom!.origin[1]] })
    const s = input.setups[3]!
    for (const { tool, toolpath } of s.toolpaths)
      shifted.cut(toolProfile(tool), undefined, toolpath.passes[0]!.moves)
    const want = Float32Array.from(shifted.h, (v) => Math.max(-10, v))
    expect(bytes(bottom!.h).equals(bytes(want))).toBe(true)
    expect(bytes(bottom!.h).equals(bytes(old.find((m) => m.direction === '-z')!.h))).toBe(false)
  })
})

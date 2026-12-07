import { describe, expect, it } from 'vitest'
import { NO_CLASS_STATS } from '../../toolpath/stats'
import type { Move, ToolpathTool, Vec3 } from '../../toolpath/model'
import { simulateHeightmap, Z_STEP, type CutMap } from '../../toolpath/simulate'
import { toolProfile } from '../../toolpath/tool-profile'
import { bullNose, chamferMill, endMill } from '../../toolpath/testing/fixtures'
import {
  ColumnMap,
  MARK_RAPID,
  MARK_SPINDLE_OFF,
  SIM_TILE,
  simulationCell,
  type StockBox,
} from './column-map'

const ball = (d: number): ToolpathTool => ({ ...bullNose(d, d / 2), type: 'ballEndMill' })
const STOCK: StockBox = { length: 40, width: 30, thickness: 10 }
const CELL = 0.5

/** The offline cut map of `moves` (face frame of `direction`, rapids skipped) for one tool. */
function offline(tool: ToolpathTool, moves: Move[], direction: '+z' | '-z' = '+z'): CutMap {
  const toolpath = {
    planOperationId: 'op',
    tool: tool.id,
    spindleSpeed: 0,
    passes: [{ kind: 'rough' as const, moves }],
    stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
  }
  return simulateHeightmap({
    stock: STOCK,
    cell: CELL,
    setups: [{ direction, rotation: 0, toolpaths: [{ tool, toolpath }] }],
  }).unwrap()[0]!
}

const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 600, role: 'cut' })
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })

/** A path in the face frame (`+z`, z ≤ 0 into the stock): its straight pieces, start first. */
const PATH: Vec3[] = [
  [5, 5, 2],
  [5, 5, -1.5],
  [30, 8, -1.5],
  [30, 8, -3],
  [12, 24, -0.4],
  [36, 26, -2.2],
]

/** The path swept segment by segment, from above, in the stock frame (z + thickness). */
function sweepAbove(map: ColumnMap, tool: ToolpathTool, path: Vec3[], mark = 0): void {
  const p = toolProfile(tool)
  const T = STOCK.thickness
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1]!
    const b = path[k]!
    map.sweep([a[0], a[1], a[2] + T], [b[0], b[1], b[2] + T], false, p, 1, mark)
  }
}

describe('ColumnMap (DF227 SM3, run-simulation.md#the-sweep)', () => {
  it.each([
    ['flat', endMill(6)],
    ['ball', ball(6)],
    ['V-bit', chamferMill(12, 90)],
  ])('cuts from above as the offline cut map, %s (one kernel, CutGrid)', (_name, tool) => {
    const map = new ColumnMap(STOCK, CELL)
    sweepAbove(map, tool, PATH)
    const ref = offline(tool, [rapid(PATH[0]!), ...PATH.slice(1).map(line)])
    expect([map.nu, map.nv]).toEqual([ref.nu, ref.nv])
    let cut = 0
    for (let k = 0; k < ref.h.length; k++) {
      // float32 heights; a long move's pieces restart a shaped tool's slope slices, each map
      // within Z_STEP above the exact sweep
      expect(Math.abs(map.top[k]! - STOCK.thickness - ref.h[k]!)).toBeLessThanOrEqual(Z_STEP)
      if (ref.h[k]! < 0) cut++
    }
    expect(cut).toBeGreaterThan(100)
    expect(map.removedVolume).toBeGreaterThan(0)
  })

  it('cuts rapids too, and marks their cells (a feed leaves the bit clear)', () => {
    const map = new ColumnMap(STOCK, CELL)
    const p = toolProfile(endMill(4))
    map.sweep([5, 5, 9], [15, 5, 9], false, p, 1, MARK_RAPID)
    map.sweep([5, 20, 9], [15, 20, 9], false, p, 2, 0)
    const at = (x: number, y: number) => Math.floor(y / CELL) * map.nu + Math.floor(x / CELL)
    expect(map.top[at(10, 5)]).toBeCloseTo(9, 6)
    expect(map.top[at(10, 20)]).toBeCloseTo(9, 6)
    expect(map.flags[at(10, 5)]).toBe(MARK_RAPID)
    expect(map.flags[at(10, 20)]).toBe(0)
    expect(map.tool[at(10, 5)]).toBe(1)
    expect(map.tool[at(10, 20)]).toBe(2)
  })

  it('a segment in partial pieces cuts exactly as the whole one (the tap flushes live)', () => {
    const whole = new ColumnMap(STOCK, CELL)
    const parts = new ColumnMap(STOCK, CELL)
    const p = toolProfile(ball(6))
    const a: Vec3 = [4, 4, 9]
    const b: Vec3 = [36, 25, 7]
    whole.sweep(a, b, false, p, 1, 0)
    const at = (t: number): Vec3 => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ]
    for (const [s, e] of [
      [0, 0.17],
      [0.17, 0.6],
      [0.6, 1],
    ] as const)
      parts.sweep(at(s), at(e), false, p, 1, 0)
    let worst = 0
    for (let k = 0; k < whole.top.length; k++)
      worst = Math.max(worst, Math.abs(whole.top[k]! - parts.top[k]!))
    // a shaped tool's slope is cut in Z_STEP pieces from each piece's start: ≤ Z_STEP apart
    expect(worst).toBeLessThan(0.011)
    expect(parts.removedVolume).toBeCloseTo(whole.removedVolume, 0)
  })

  it.each([
    ['flat', endMill(4), 1e-4],
    ['ball', ball(4), 0.02],
  ])('arcs as $12 chords cut as the exact arc, %s', (_name, tool, tol) => {
    const centre = [20, 15] as const
    const r = 8
    const z = -1.2
    const ref = offline(tool, [
      rapid([centre[0] + r, centre[1], z]),
      {
        kind: 'arc',
        to: [centre[0] - r, centre[1], z],
        center: [centre[0], centre[1]],
        cw: false,
        feed: 600,
        role: 'cut',
      },
    ])
    // GRBL's mc_arc: chords with a sagitta of at most $12 = 0.002 mm
    const step = 2 * Math.acos(1 - 0.002 / r)
    const n = Math.ceil(Math.PI / step)
    const chords: Vec3[] = []
    for (let k = 0; k <= n; k++) {
      const t = (Math.PI * k) / n
      chords.push([centre[0] + r * Math.cos(t), centre[1] + r * Math.sin(t), z])
    }
    const map = new ColumnMap(STOCK, CELL)
    sweepAbove(map, tool, chords)
    let cells = 0
    let off = 0
    for (let k = 0; k < ref.h.length; k++) {
      if (ref.h[k]! >= 0 && map.top[k]! >= STOCK.thickness) continue
      cells++
      if (Math.abs(map.top[k]! - STOCK.thickness - ref.h[k]!) > tol) off++
    }
    expect(cells).toBeGreaterThan(200)
    // a cell centre within the chords' 0.002 mm band of the reach differs (and a ball's steep rim)
    expect(off / cells).toBeLessThan(0.01)
  })

  it('cuts from below as the offline bottom map, raising the material bottom', () => {
    const tool = ball(6)
    // the bottom face frame: u = x, v = W − y, w = −z (z the stock frame)
    const W = STOCK.width
    const face = PATH
    const ref = offline(tool, [rapid(face[0]!), ...face.slice(1).map(line)], '-z')
    const map = new ColumnMap(STOCK, CELL)
    const p = toolProfile(tool)
    const stockOf = (q: Vec3): Vec3 => [q[0], W - q[1], -q[2]]
    for (let k = 1; k < face.length; k++)
      map.sweep(stockOf(face[k - 1]!), stockOf(face[k]!), true, p, 1, 0)
    for (let j = 0; j < ref.nv; j++)
      for (let i = 0; i < ref.nu; i++) {
        const bot = map.bot((map.nv - 1 - j) * map.nu + i)
        expect(Math.abs(-bot - ref.h[j * ref.nu + i]!)).toBeLessThanOrEqual(Z_STEP)
      }
    // the top is untouched
    expect(map.top.every((t) => t === STOCK.thickness)).toBe(true)
  })

  it('a through cut empties the column; removal stops at the other surface', () => {
    const map = new ColumnMap(STOCK, CELL)
    const p = toolProfile(endMill(4))
    // from above down to z 6, then from below up to z 7: nothing is left in the slot
    map.sweep([10, 15, 6], [30, 15, 6], false, p, 1, 0)
    const r = map.sweep([10, 15, 7], [30, 15, 7], true, p, 2, MARK_SPINDLE_OFF)
    const k = Math.floor(15 / CELL) * map.nu + Math.floor(20 / CELL)
    expect(map.top[k]! <= map.bot(k)).toBe(true)
    // the bottom pass found 6 mm of material in the slot (0 to 6), not 7
    expect(r.depth).toBeCloseTo(6, 5)
    expect(map.tool[k]).toBe(2)
    expect(map.flags[k]).toBe(MARK_SPINDLE_OFF)
    // a third pass through the empty slot removes nothing
    const again = map.sweep([10, 15, 5], [30, 15, 5], false, p, 3, MARK_RAPID)
    expect(again.removed).toBe(0)
    expect(map.flags[k]).toBe(MARK_SPINDLE_OFF)
  })

  it('reports how far past the far face the tip went, and the overlap', () => {
    const map = new ColumnMap(STOCK, CELL)
    const p = toolProfile(endMill(4))
    expect(map.sweep([10, 10, -0.5], [20, 10, -0.5], false, p, 1, 0).pastFar).toBeCloseTo(0.5, 6)
    expect(map.sweep([10, 10, 10.8], [20, 10, 10.8], true, p, 1, 0).pastFar).toBeCloseTo(0.8, 6)
    const beside = map.sweep([-10, 10, 5], [-5, 10, 5], false, p, 1, 0)
    expect(beside.overlap).toBe(false)
    expect(beside.removed).toBe(0)
  })

  it('a segment above the stock or beside it changes nothing (no revision)', () => {
    const map = new ColumnMap(STOCK, CELL)
    map.takeDirtyTiles()
    const rev = map.revision
    const p = toolProfile(endMill(6))
    map.sweep([0, 0, 10], [40, 30, 10.5], false, p, 1, 0)
    map.sweep([0, 0, 0], [40, 30, 0], true, p, 1, 0)
    map.sweep([50, 0, 5], [60, 30, 5], false, p, 1, 0)
    expect(map.revision).toBe(rev)
    expect(map.takeDirtyTiles()).toEqual([])
  })

  it('keeps the changed 64 × 64-cell tiles until taken; a reset dirties all', () => {
    const stock = { length: 100, width: 70, thickness: 10 }
    const map = new ColumnMap(stock, CELL)
    expect([map.tilesU, map.tilesV]).toEqual([Math.ceil(200 / SIM_TILE), Math.ceil(140 / SIM_TILE)])
    expect(map.takeDirtyTiles()).toHaveLength(map.tilesU * map.tilesV)
    const p = toolProfile(endMill(3))
    // x 5 mm (tile 0) to x 40 mm (cell 80, tile 1); y 10 mm (tile 0)
    map.sweep([5, 10, 9], [40, 10, 9], false, p, 1, 0)
    expect(map.takeDirtyTiles().sort()).toEqual([0, 1])
    expect(map.takeDirtyTiles()).toEqual([])
    map.reset()
    expect(map.takeDirtyTiles()).toHaveLength(map.tilesU * map.tilesV)
    expect(map.removedVolume).toBe(0)
  })

  it('counts the removed volume (a flat slot: width × length × depth)', () => {
    const map = new ColumnMap({ length: 40, width: 30, thickness: 10 }, 0.25)
    const p = toolProfile(endMill(4))
    map.sweep([10, 15, 8], [30, 15, 8], false, p, 1, 0)
    // a 20 mm slot 4 mm wide with round ends, 2 mm deep
    const exact = (20 * 4 + Math.PI * 4) * 2
    expect(map.removedVolume).toBeGreaterThan(exact * 0.95)
    expect(map.removedVolume).toBeLessThan(exact * 1.05)
  })
})

describe('simulationCell (SMQ4)', () => {
  it('takes the preset cell, coarser when the footprint passes the budget', () => {
    expect(simulationCell({ length: 300, width: 200, thickness: 18 })).toBe(0.25)
    const big = simulationCell({ length: 800, width: 400, thickness: 18 })
    expect(big).toBeGreaterThan(0.56)
    expect(big).toBeLessThan(0.58)
    expect(Math.ceil(800 / big) * Math.ceil(400 / big)).toBeLessThanOrEqual(1_000_000)
    expect(simulationCell({ length: 200, width: 150, thickness: 18 }, 'fine')).toBe(0.1)
    expect(simulationCell({ length: 300, width: 200, thickness: 18 }, 'fast')).toBe(0.5)
  })
})

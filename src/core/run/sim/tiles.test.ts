// The simulated stock's tile messages (hardening DF227 SM4): tiles copied out of the column map,
// the byte budget with the rest left owed, full snapshots, and the pose and preset of the
// simulation. Spec: docs/modes/run-simulation.md#implementation-sm4
import { describe, expect, it } from 'vitest'
import { toolProfile } from '../../toolpath/tool-profile'
import { endMill } from '../../toolpath/testing/fixtures'
import { ColumnMap, SIM_TILE, simulationCell } from './column-map'
import { StockSimulation, type SimulationSetup } from './stock-simulation'
import {
  SimTilesSchema,
  takeTiles,
  tileBytes,
  tileOf,
  tileRange,
  type SimTilesHeader,
} from './tiles'

const STOCK = { length: 100, width: 40, thickness: 10 }
const header = (map: ColumnMap): SimTilesHeader => ({
  id: 1,
  nu: map.nu,
  nv: map.nv,
  cell: map.cell,
  preset: 'balanced',
  stock: STOCK,
  pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
  fromBelow: false,
})

describe('simulated stock tiles (DF227 SM4)', () => {
  it('a tile is its cells row by row; the last column of tiles is narrower', () => {
    // 100 × 40 mm at 0.5 mm: 200 × 80 cells, 4 × 2 tiles
    const map = new ColumnMap(STOCK, 0.5)
    expect([map.tilesU, map.tilesV]).toEqual([4, 2])
    expect(tileRange(map.nu, map.nv, 3)).toEqual({ i0: 192, i1: 200, j0: 0, j1: 64 })
    expect(tileRange(map.nu, map.nv, 4)).toEqual({ i0: 0, i1: 64, j0: 64, j1: 80 })
    map.sweep([10, 10, 5], [20, 10, 5], false, toolProfile(endMill(4)), 3, 0)
    const t = tileOf(map, 0)
    expect(t.top).toHaveLength(SIM_TILE * SIM_TILE)
    // cell (30, 20) = (15.25, 10.25) mm is under the slot: cut to 5 mm by T3
    expect(t.top[20 * SIM_TILE + 30]).toBeCloseTo(5, 5)
    expect(t.tool[20 * SIM_TILE + 30]).toBe(3)
    expect(t.top[0]).toBe(10)
    // nothing cut from below: no `under` on the wire
    expect(t.under).toBeUndefined()
    expect(tileBytes(t)).toBe(SIM_TILE * SIM_TILE * 5)
    expect(tileOf(map, 3).top).toHaveLength(8 * 64)
    // from below: `under` goes too
    map.sweep([50, 30, 2], [60, 30, 2], true, toolProfile(endMill(4)), 1, 0)
    const below = tileOf(map, 0)
    expect(below.under).toBeUndefined()
    const t1 = tileOf(map, 1)
    expect(t1.under?.some((v) => v < 0)).toBe(true)
  })

  it('takes the oldest dirty tiles within the budget and leaves the rest owed', () => {
    const map = new ColumnMap(STOCK, 0.5)
    // the fresh map is all dirty (8 tiles of ≤ 20 KB each)
    const first = takeTiles(map, header(map), false, 30_000)!
    expect(first.full).toBe(false)
    expect(first.tiles.map((t) => t.index)).toEqual([0, 1])
    expect(map.hasDirtyTiles()).toBe(true)
    const second = takeTiles(map, header(map), false, 1)!
    // at least one per message
    expect(second.tiles.map((t) => t.index)).toEqual([2])
    const rest = takeTiles(map, header(map), false, 1e9)!
    expect(rest.tiles.map((t) => t.index)).toEqual([3, 4, 5, 6, 7])
    expect(takeTiles(map, header(map), false, 1e9)).toBeUndefined()
    // a cut dirties its tiles only
    map.sweep([1, 1, 5], [2, 1, 5], false, toolProfile(endMill(2)), 1, 0)
    expect(takeTiles(map, header(map), false, 1e9)!.tiles.map((t) => t.index)).toEqual([0])
  })

  it('a full snapshot is every tile, whatever was owed; it parses as the message', () => {
    const map = new ColumnMap(STOCK, 0.5)
    takeTiles(map, header(map), false, 1e9)
    const full = takeTiles(map, header(map), true, 1)!
    expect(full.full).toBe(true)
    expect(full.tiles).toHaveLength(8)
    expect(full.revision).toBe(map.revision)
    expect(map.hasDirtyTiles()).toBe(false)
    expect(SimTilesSchema.safeParse(structuredClone(full)).success).toBe(true)
  })
})

describe('the simulation for the view (DF227 SM4)', () => {
  const setup: SimulationSetup = {
    stock: { length: 120, width: 80, thickness: 15 },
    direction: '-z',
    rotation: 90,
    corner: [-300, -200, -40],
    cell: 0.5,
    tools: [{ n: 1, tool: endMill(6) }],
    spindle: 1,
  }

  it('the pose is the inverse of `toStock`', () => {
    const sim = new StockSimulation(setup)
    const p = sim.pose()
    for (const s of [
      [0, 0, 0],
      [120, 80, 15],
      [30, 10, 5],
    ] as const) {
      const m = [0, 1, 2].map(
        (i) => p[4 * i]! * s[0] + p[4 * i + 1]! * s[1] + p[4 * i + 2]! * s[2] + p[4 * i + 3]!,
      )
      const back = sim.toStock([m[0]!, m[1]!, m[2]!])
      back.forEach((v, i) => expect(v).toBeCloseTo(s[i]!, 9))
    }
  })

  it('another preset lays a new grid raw; the revision keeps counting', () => {
    const sim = new StockSimulation(setup)
    sim.map.sweep([10, 10, 5], [20, 10, 5], true, toolProfile(endMill(4)), 1, 0)
    const before = sim.map.revision
    expect(sim.preset).toBe('balanced')
    sim.setPreset('fast')
    expect(sim.preset).toBe('fast')
    expect(sim.cell).toBe(simulationCell(setup.stock, 'fast'))
    expect(sim.map.removedVolume).toBe(0)
    expect(sim.map.revision).toBeGreaterThan(before)
    expect(sim.summary().cell).toBe(sim.cell)
  })
})

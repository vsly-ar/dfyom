// The simulated stock's surface data (hardening DF227 SM4): tile messages applied to the
// window's copy, what the GPU owes (whole texture or tile rectangles), the patch and wall
// geometry, the Material colours and the pose in work coordinates.
// Spec: docs/modes/run-simulation.md#implementation-sm4
import { describe, expect, it } from 'vitest'
import { ColumnMap, SIM_TILE } from '../../../core/run/sim/column-map'
import { takeTiles, type SimTiles, type SimTilesHeader } from '../../../core/run/sim/tiles'
import { toolProfile } from '../../../core/toolpath/tool-profile'
import { endMill } from '../../../core/toolpath/testing/fixtures'
import {
  creaseShade,
  applySimTiles,
  isSoftwareRenderer,
  patchGeometry,
  patchStride,
  SOFTWARE_SURFACE_VERTICES,
  simStockBox,
  simStockMatrix,
  takePending,
  tileOrigins,
  wallGeometry,
} from './sim-surface'

const STOCK = { length: 100, width: 40, thickness: 10 }

function setup(id = 1) {
  const map = new ColumnMap(STOCK, 0.5)
  const header: SimTilesHeader = {
    id,
    nu: map.nu,
    nv: map.nv,
    cell: 0.5,
    preset: 'balanced',
    stock: STOCK,
    pose: [1, 0, 0, -300, 0, 1, 0, -200, 0, 0, 1, -50],
    fromBelow: false,
  }
  const take = (full = false): SimTiles => takeTiles(map, header, full, 1e9)!
  return { map, header, take }
}

describe('simulated stock surface data (DF227 SM4)', () => {
  it('a full message lays the copy and owes the whole texture; tiles then owe their rectangles', () => {
    const s = setup()
    const d = applySimTiles(undefined, s.take(true))
    expect(d.heights).toHaveLength(2 * 200 * 80)
    expect(d.heights[0]).toBe(10)
    expect(d.heights[1]).toBe(0)
    expect(takePending(d)).toEqual({ whole: true })
    expect(takePending(d)).toEqual({ whole: false, rects: [] })
    // a slot from above (tile 0) and a cut from below (tile 1)
    s.map.sweep([10, 10, 5], [20, 10, 5], false, toolProfile(endMill(4)), 2, 0)
    s.map.sweep([50, 30, 3], [60, 30, 3], true, toolProfile(endMill(4)), 1, 0)
    const same = applySimTiles(d, s.take())
    expect(same).toBe(d)
    const k = 20 * 200 + 30
    expect(d.heights[2 * k]).toBeCloseTo(5, 5)
    expect(d.tool[k]).toBe(2)
    const kb = 60 * 200 + 110
    expect(d.heights[2 * kb + 1]).toBeCloseTo(-3, 5)
    expect(d.revision).toBe(s.map.revision)
    expect(takePending(d)).toEqual({
      whole: false,
      rects: [
        { x: 0, y: 0, width: SIM_TILE, height: SIM_TILE },
        { x: SIM_TILE, y: 0, width: SIM_TILE, height: SIM_TILE },
      ],
    })
  })

  it('Reset stock (a full message) owes the whole texture again; another stock starts a new copy', () => {
    const s = setup()
    const d = applySimTiles(undefined, s.take(true))
    takePending(d)
    s.map.sweep([10, 10, 5], [20, 10, 5], false, toolProfile(endMill(4)), 1, 0)
    applySimTiles(d, s.take())
    s.map.reset()
    applySimTiles(d, s.take(true))
    expect(d.heights[2 * (20 * 200 + 30)]).toBe(10)
    expect(takePending(d)).toEqual({ whole: true })
    // another laid stock (Restart, another preset): a new copy
    const other = setup(2)
    const e = applySimTiles(d, other.take(true))
    expect(e).not.toBe(d)
    expect(e.header.id).toBe(2)
  })

  it('shades the edges of a shallow cut, not slopes or scallops (DF1595)', () => {
    const cell = 0.25
    /** The darkest cell of a profile along X. */
    const darkest = (z: (x: number) => number, at = 0) =>
      Math.min(
        ...Array.from({ length: 41 }, (_, i) => {
          const x = (i - 20) * cell + at
          return creaseShade(z(x), [z(x - cell), z(x + cell), z(x), z(x)])
        }),
      )
    // a 60° V-bit 0.5 mm deep, wherever the cells lie on it
    const groove = (x: number) => Math.min(0, -0.5 + Math.abs(x) / Math.tan(Math.PI / 6))
    for (const at of [0, 0.06, 0.125]) expect(darkest(groove, at)).toBeLessThan(0.6)
    // a step of 0.3 mm
    expect(darkest((x) => (x < 0 ? 0 : -0.3))).toBeLessThan(0.5)
    // flat, an even 45° slope, 0.02 mm scallops of a finish pass
    expect(darkest(() => -7)).toBe(1)
    expect(darkest((x) => x)).toBeCloseTo(1)
    expect(darkest((x) => 0.02 * Math.abs(Math.sin(x * 6)))).toBeCloseTo(1)
  })

  it('a software renderer draws a coarser patch, within its vertex budget (DF444)', () => {
    expect(isSoftwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))')).toBe(
      true,
    )
    expect(isSoftwareRenderer('llvmpipe (LLVM 19.1.1, 256 bits)')).toBe(true)
    expect(isSoftwareRenderer('ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro)')).toBe(false)
    expect(isSoftwareRenderer(undefined)).toBe(false)
    expect(patchStride({ nu: 4000, nv: 250 }, false)).toBe(1)
    expect(patchStride({ nu: 100, nv: 100 }, true)).toBe(1)
    const s = patchStride({ nu: 1000, nv: 1000 }, true)
    expect(s).toBe(8)
    expect((1000 / s) ** 2).toBeLessThanOrEqual(SOFTWARE_SURFACE_VERTICES)
    // the coarse patch spans the same tile: its corners at 0 and 64, its quads `stride` wide
    const p = patchGeometry(s)
    expect(p.positions).toHaveLength(9 * 9 * 3)
    expect(p.index).toHaveLength(8 * 8 * 6)
    expect(Math.max(...p.positions)).toBe(64)
    expect([p.positions[3], p.positions[4]]).toEqual([8, 0])
  })

  it('the patch is (64 + 1)² vertices and two triangles a cell; tiles are instanced by origin', () => {
    const p = patchGeometry()
    expect(p.positions).toHaveLength(65 * 65 * 3)
    expect(p.index).toHaveLength(64 * 64 * 6)
    expect(Math.max(...p.index)).toBe(65 * 65 - 1)
    // the first cell's triangles turn counter-clockwise seen from above
    const v = (i: number) => [p.positions[3 * i]!, p.positions[3 * i + 1]!]
    for (let t = 0; t < 4; t++) {
      const [a, b, c] = [0, 1, 2].map((q) => v(p.index[3 * t + q]!))
      const cross = (b![0]! - a![0]!) * (c![1]! - a![1]!) - (b![1]! - a![1]!) * (c![0]! - a![0]!)
      expect(cross).toBeGreaterThan(0)
    }
    expect([...tileOrigins({ nu: 200, nv: 80 })]).toEqual([
      0, 0, 64, 0, 128, 0, 192, 0, 0, 64, 64, 64, 128, 64, 192, 64,
    ])
  })

  it('the walls: a bottom and a top vertex per border cell, normals outward', () => {
    const w = wallGeometry({ nu: 4, nv: 3 })
    // 2 × (4 + 4 + 3 + 3) vertices, 2 triangles per gap
    expect(w.positions).toHaveLength(2 * 14 * 3)
    expect(w.index).toHaveLength(6 * (3 + 3 + 2 + 2))
    const normals = new Set<string>()
    for (let i = 0; i < w.normals.length; i += 3)
      normals.add([w.normals[i], w.normals[i + 1], w.normals[i + 2]].join(','))
    expect([...normals].sort()).toEqual(['-1,0,0', '0,-1,0', '0,1,0', '1,0,0'])
  })

  it('the stock box in work coordinates: the pose turned and moved by the offset (SM4b)', () => {
    // a quarter turn: stock X along machine Y
    const pose = [0, -1, 0, -100, 1, 0, 0, -200, 0, 0, 1, -50]
    const box = simStockBox(
      { pose, stock: { length: 40, width: 20, thickness: 10 } },
      [300, 200, 49],
    )
    expect(box.min).toEqual([180, 0, -1])
    expect(box.max).toEqual([200, 40, 9])
  })

  it('the pose moves into work coordinates by the offset (column-major for three.js)', () => {
    const m = simStockMatrix([0, -1, 0, -100, 1, 0, 0, -200, 0, 0, 1, -50], [300, 200, 49])
    expect(m).toEqual([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 200, 0, -1, 1])
  })
})

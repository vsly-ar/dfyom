// Stock model SM-10f: the truth's surface (`dexelMesh`), closed and outward, from any model:
// the box exact, a tilted floor flat, an undercut drawn under its roof, the Z family alone as
// close to its volume as the tri-dexel.
// Doc: docs/architecture/stock-model.md#sm-10f-implemented
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Move, Vec3 } from '../toolpath/model'
import { endMill } from '../toolpath/testing/fixtures'
import { toolProfile } from '../toolpath/tool-profile'
import { dexelMesh, type DexelMeshStats } from './dexel-mesh'
import { toFrame, turnFrame } from './frames'
import { meshVolume, type InProcessStockMesh } from './mesh'
import { faceSetupFrame } from './query'
import { TriDexel } from './tri-dexel'
import { ZDexel } from './z-dexel'

const STOCK = { length: 40, width: 30, thickness: 16 }
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })

/** Every edge used once each way: closed, every triangle wound the same way round. */
function closed(m: InProcessStockMesh): boolean {
  const seen = new Map<string, number>()
  // weld positions (snapped vertices of neighbouring cells may coincide)
  const at = (v: number) =>
    `${m.positions[3 * v]},${m.positions[3 * v + 1]},${m.positions[3 * v + 2]}`
  for (let t = 0; t < m.indices.length; t += 3) {
    const vs = [m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!].map(at)
    if (vs[0] === vs[1] || vs[1] === vs[2] || vs[0] === vs[2]) continue
    for (let e = 0; e < 3; e++) {
      const k = `${vs[e]}|${vs[(e + 1) % 3]}`
      seen.set(k, (seen.get(k) ?? 0) + 1)
    }
  }
  for (const [k, n] of seen) {
    const [a, b] = k.split('|')
    if ((seen.get(`${b}|${a}`) ?? 0) !== n) return false
  }
  return true
}

/** A zigzag of level passes over the rectangle at depth w (frame coordinates). */
function zigzag(u0: number, u1: number, v0: number, v1: number, step: number, w: number): Move[] {
  const moves: Move[] = [rapid([u0, v0, 3]), line([u0, v0, w])]
  for (let v = v0, k = 0; v <= v1 + 1e-9; v += step, k++) {
    moves.push(line([k % 2 ? u0 : u1, v, w]))
    if (v + step <= v1 + 1e-9) moves.push(line([k % 2 ? u0 : u1, v + step, w]))
  }
  return moves
}

describe('the truth surface (SM-10f)', () => {
  it('draws the uncut box exactly, closed, from the Z family alone or all three', () => {
    for (const m of [new ZDexel(STOCK, 0.5), new TriDexel(STOCK, 0.5, { families: 'xyz' })]) {
      const mesh = dexelMesh(m)
      expect(meshVolume(mesh)).toBeCloseTo(40 * 30 * 16, 2)
      expect(closed(mesh)).toBe(true)
      const zs = [...mesh.positions].filter((_, k) => k % 3 === 2)
      expect(Math.max(...zs)).toBe(0)
      expect(Math.min(...zs)).toBe(-16)
    }
    // a size that is no whole number of cells
    const odd = { length: 10.3, width: 7.7, thickness: 5.1 }
    expect(meshVolume(dexelMesh(new TriDexel(odd, 0.5, { families: 'xyz' })))).toBeCloseTo(
      10.3 * 7.7 * 5.1,
      2,
    )
  })

  it('draws flat floors and straight walls whole (SM-10g): closed, the same volume, few triangles', () => {
    for (const families of ['z', 'xyz'] as const) {
      const m = new TriDexel(STOCK, 0.25, { families })
      // a square-cornered pocket 4 deep: level passes of a 6 mm end mill, then its outline
      const moves = zigzag(10, 30, 10, 20, 2, -4)
      moves.push(line([10, 20, -4]), line([10, 10, -4]), line([30, 10, -4]))
      expectOk(m.sweep(faceSetupFrame('+z', STOCK), toolProfile(endMill(6)), undefined, moves))
      const stats: DexelMeshStats = { vertices: 0, triangles: 0, exact: 0, edges: 0, merged: 0 }
      const mesh = dexelMesh(m, stats)
      expect(closed(mesh)).toBe(true)
      expect(Math.abs(meshVolume(mesh) - m.volume()) / (40 * 30 * 16 - m.volume())).toBeLessThan(
        0.01,
      )
      // one quad per crossing edge would be two triangles each: the faces, floor and walls merge
      expect(stats.merged).toBeGreaterThan(0)
      expect(stats.triangles).toBeLessThan(stats.edges / 2)
      // every triangle wound outward: the mesh's volume is positive and the box's top stays at 0
      const zs = [...mesh.positions].filter((_, k) => k % 3 === 2)
      expect(Math.max(...zs)).toBe(0)
    }
  })

  it('lays a tilted floor flat and meets its volume, closed', () => {
    const face = faceSetupFrame('+z', STOCK)
    const frame = turnFrame(face, face.u, (-20 * Math.PI) / 180, face.origin)
    const m = new TriDexel(STOCK, 0.25, { families: 'xyz' })
    expectOk(m.sweep(frame, toolProfile(endMill(6)), undefined, zigzag(8, 32, 8, 20, 3, -3)))
    const stats: DexelMeshStats = { vertices: 0, triangles: 0, exact: 0, edges: 0, merged: 0 }
    const mesh = dexelMesh(m, stats)
    expect(closed(mesh)).toBe(true)
    const box = 40 * 30 * 16
    expect(Math.abs(meshVolume(mesh) - m.volume()) / (box - m.volume())).toBeLessThan(0.02)
    // the floor's vertices (well inside the pocket) lie on the frame's w = −3 within float32
    let floor = 0
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const p: Vec3 = [
        mesh.positions[3 * v]!,
        mesh.positions[3 * v + 1]!,
        mesh.positions[3 * v + 2]! + 16,
      ]
      const [u, vv, w] = toFrame(frame, p)
      if (u < 13 || u > 27 || vv < 12 || vv > 18 || w > -2 || w < -4) continue
      floor++
      expect(Math.abs(w + 3)).toBeLessThan(1e-3)
    }
    expect(floor).toBeGreaterThan(100)
    // most wall crossings read their own X or Y ray
    expect(stats.exact).toBeGreaterThan(0)
  })

  it('draws an undercut under its roof (a −y slot under a +z pocket floor)', () => {
    const m = new TriDexel(STOCK, 0.25, { families: 'xyz' })
    // a +z pocket 4 deep, then from the front (−y) a slot 3 mm high at z 6..9 (stock frame), 8 deep
    expectOk(
      m.sweep(faceSetupFrame('+z', STOCK), toolProfile(endMill(6)), undefined, [
        rapid([10, 15, 2]),
        line([10, 15, -4]),
        line([30, 15, -4]),
      ]),
    )
    const front = faceSetupFrame('-y', STOCK)
    // the −y face frame: u along x, v along z (up from the bottom), w into the stock along +y
    const slot = [rapid([10, 7.5, 2]), line([10, 7.5, -8]), line([30, 7.5, -8])]
    expectOk(m.sweep(front, toolProfile(endMill(3)), undefined, slot))
    const mesh = dexelMesh(m)
    expect(closed(mesh)).toBe(true)
    // a downward face of the slot's roof inside the stock (z ≈ 9 stock, −7 part), y < 8
    let roof = 0
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((e) => 3 * mesh.indices[t + e]!) as [number, number, number]
      const p = mesh.positions
      const nz =
        (p[b]! - p[a]!) * (p[c + 1]! - p[a + 1]!) - (p[b + 1]! - p[a + 1]!) * (p[c]! - p[a]!)
      const cz = (p[a + 2]! + p[b + 2]! + p[c + 2]!) / 3
      const cy = (p[a + 1]! + p[b + 1]! + p[c + 1]!) / 3
      if (nz < 0 && cz > -7.5 && cz < -6.5 && cy > 1 && cy < 7) roof++
    }
    expect(roof).toBeGreaterThan(50)
    expect(Math.abs(meshVolume(mesh) - m.volume()) / (40 * 30 * 16 - m.volume())).toBeLessThan(0.03)
  })
})

// Stock model SM-6 (docs/architecture/stock-model.md#the-tri-dexel-sm-6): the tri-dexel's three
// ray families – the choice of families, a side setup swept into all three, the ±z fields reading
// the side cuts, the conservative view, snapshots resumed from the cache, the display mesh, the
// tool's section, the interval pool's in-place cuts and the cuts across the rays batched (SM-6b).
// The geometry against an exact solid: the Manifold oracle (tri-dexel.oracle.test.ts).
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Direction } from '../geometry/face'
import { columnsOf } from '../run/sim/columns'
import type { Move, Toolpath, ToolpathTool, Vec3 } from '../toolpath/model'
import type { SimulateInput } from '../toolpath/simulate'
import { NO_CLASS_STATS } from '../toolpath/stats'
import { bullNose, endMill } from '../toolpath/testing/fixtures'
import { toolProfile } from '../toolpath/tool-profile'
import { CrossBatch, faceAxes, sectionRadius, type CrossTarget } from './cross-sweep'
import { dexelMesh } from './dexel-mesh'
import { IntervalPool } from './intervals'
import { meshVolume } from './mesh'
import { faceSetupFrame } from './query'
import { SnapshotCache, simulateStock } from './simulate-stock'
import { TriDexel } from './tri-dexel'

const STOCK = { length: 40, width: 30, thickness: 10 }
const FACES: readonly Direction[] = ['+z', '-z', '+x', '-x', '+y', '-y']

const tp = (moves: Move[], id: string): Toolpath => ({
  planOperationId: id,
  tool: 't',
  spindleSpeed: 0,
  passes: [{ kind: 'rough', moves }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
const slot = (y: number, z: number, id: string, tool: ToolpathTool = endMill(6)) => ({
  tool,
  toolpath: tp([rapid([4, y, 2]), line([4, y, z]), line([36, y, z])], id),
})
/** Zigzag passes over a face frame's whole square [−5, 45]² at depth z: the face's slab gone. */
const facing = (z: number, id: string) => {
  const moves: Move[] = [rapid([-5, -5, 2]), line([-5, -5, z])]
  for (let v = -5, k = 0; v <= 45; v += 4, k++) {
    moves.push(line([k % 2 ? -5 : 45, v, z]))
    moves.push(line([k % 2 ? -5 : 45, v + 4, z]))
  }
  return { tool: endMill(6), toolpath: tp(moves, id) }
}

const topBottom = (): SimulateInput => ({
  stock: STOCK,
  cell: 0.25,
  setups: [
    { direction: '+z', rotation: 0, toolpaths: [slot(8, -2, 'a')] },
    { direction: '-z', rotation: 0, toolpaths: [slot(20, -3, 'b', bullNose(6, 1))] },
  ],
})
const withSide = (): SimulateInput => ({
  ...topBottom(),
  setups: [
    ...topBottom().setups,
    {
      direction: '+x',
      rotation: 0,
      toolpaths: [slot(5, -2, 'c'), slot(5, -2, 'c2', bullNose(6, 3))],
    },
  ],
})

describe('the families', () => {
  it('a top-and-bottom plan keeps the Z family alone (SM-5); a side setup brings all three', () => {
    const zOnly = expectOk(simulateStock(topBottom()))
    const forced = expectOk(simulateStock(topBottom(), { families: 'z' }))
    expect(zOnly.model.families.map((f) => f.axis)).toEqual(['z'])
    expect(zOnly.keys).toEqual(forced.keys)
    expect(zOnly.sides).toBe(false)
    const tri = expectOk(simulateStock(withSide()))
    expect(tri.sides).toBe(true)
    expect(tri.model.families.map((f) => f.axis)).toEqual(['z', 'x', 'y'])
    // the base key names the families: no key of a three-family sweep is a Z-only one's
    const triOfTopBottom = expectOk(simulateStock(topBottom(), { families: 'xyz' }))
    for (const k of triOfTopBottom.keys) expect(zOnly.keys).not.toContain(k)
  })

  it('a Z-only model refuses a side setup; the forced Z family skips it', () => {
    const m = new TriDexel(STOCK, 0.25)
    const r = m.sweep(faceSetupFrame('+x', STOCK), toolProfile(endMill(6)), undefined, [])
    expect(r.isErr()).toBe(true)
  })

  it('every family sees the same solid (volumes within 1 %), equal to the plan swept from the top', () => {
    const m = expectOk(simulateStock(withSide())).model
    const vs = [m.z.volume(), m.x!.volume(), m.y!.volume()]
    for (const v of vs) expect(Math.abs(v - m.volume()) / m.volume()).toBeLessThan(0.01)
    // a ±z plan swept as three families: the Z family's volume unchanged by the cross families
    const a = expectOk(simulateStock(topBottom(), { families: 'xyz' })).model
    const b = expectOk(simulateStock(topBottom(), { families: 'z' })).model
    expect(a.z.volume()).toBeCloseTo(b.z.volume(), 6)
    expect(Math.abs(a.volume() - b.volume()) / b.volume()).toBeLessThan(0.01)
  })
})

describe('a side setup in the Z family', () => {
  it('lowers the ±z fields only where a side cut carved a ray, never raises them', () => {
    const xyz = expectOk(simulateStock(withSide())).model
    const z = expectOk(simulateStock(withSide(), { families: 'z' })).model
    for (const d of ['+z', '-z'] as const) {
      const f = faceSetupFrame(d, STOCK)
      const a = xyz.heightField(f, { mode: 'sample' })!
      const b = z.heightField(f, { mode: 'sample' })!
      let lower = 0
      for (let k = 0; k < a.h.length; k++) {
        expect(a.h[k]!).toBeLessThanOrEqual(b.h[k]! + 1e-6)
        if (a.h[k]! < b.h[k]! - 1e-6) lower++
      }
      // the +x slots at 2 mm deep run under the top and over the bottom only near x = 40
      if (d === '+z') expect(lower).toBeGreaterThan(0)
    }
  })

  it("Run's columns show a side facing that opens the top (the +x slab gone)", () => {
    const input: SimulateInput = {
      stock: STOCK,
      cell: 0.25,
      setups: [{ direction: '+x', rotation: 0, toolpaths: [facing(-2, 'f')] }],
    }
    const m = expectOk(simulateStock(input)).model
    const nu = m.z.nu
    const nv = m.z.nv
    const cols = columnsOf(m, nu, nv, STOCK.thickness)!
    const at = (x: number, y: number) => Math.floor(y / 0.25) * nu + Math.floor(x / 0.25)
    // empty: the top down at the bottom (0), the bottom raised to the top (`under` the depth cut)
    expect(cols.top[at(39, 15)]).toBe(0)
    expect(cols.under[at(39, 15)]).toBe(-STOCK.thickness)
    expect(cols.top[at(20, 15)]).toBe(STOCK.thickness)
    expect(m.materialAlong([39, 15, 5], [0, 0, 1])).toEqual([])
    expect(m.materialAlong([37, 15, 5], [0, 0, 1])).toEqual([[0, 10]])
    const [[lo, hi]] = m.materialAlong([20, 15, 5], [1, 0, 0])! as [[number, number]]
    expect(lo).toBe(0)
    expect(hi).toBeCloseTo(38, 6)
  })
})

describe('the conservative view (T1 semantics)', () => {
  it('is never below the truth on any face, and pins an emptied ray at the face', () => {
    const m = expectOk(simulateStock(withSide())).model
    for (const d of FACES) {
      const f = faceSetupFrame(d, STOCK)
      const s = m.heightField(f, { mode: 'sample' })!
      const u = m.heightField(f, { mode: 'upper' })!
      expect([u.nu, u.nv]).toEqual([s.nu, s.nv])
      for (let k = 0; k < s.h.length; k++) expect(u.h[k]!).toBeGreaterThanOrEqual(s.h[k]! - 1e-6)
    }
    const facedX = expectOk(
      simulateStock({
        stock: STOCK,
        cell: 0.25,
        setups: [{ direction: '+x', rotation: 0, toolpaths: [facing(-2, 'f')] }],
      }),
    ).model
    const top = facedX.heightField(faceSetupFrame('+z', STOCK), { mode: 'upper' })!
    const sample = facedX.heightField(faceSetupFrame('+z', STOCK), { mode: 'sample' })!
    const k = Math.floor(15 / 0.25) * top.nu + Math.floor(39 / 0.25)
    expect(sample.h[k]).toBe(-STOCK.thickness)
    expect(top.h[k]).toBe(0)
  })
})

describe('snapshots with three families', () => {
  it('a run resumed from the cache equals a full sweep, ray for ray', () => {
    const cache = new SnapshotCache()
    const full = expectOk(simulateStock(withSide(), { cache }))
    expect(full.resumed).toBe(0)
    const again = expectOk(simulateStock(withSide(), { cache }))
    expect(again.resumed).toBeGreaterThan(0)
    expect(again.keys).toEqual(full.keys)
    for (const f of full.model.families)
      for (let j = 0; j < f.nv; j += 7)
        for (let i = 0; i < f.nu; i += 5)
          expect(again.model.intervals(f.axis, i, j)).toEqual(full.model.intervals(f.axis, i, j))
    const restored = TriDexel.from(full.model.snapshot())
    expect(restored.volume()).toBe(full.model.volume())
  })
})

describe('the display mesh', () => {
  it('draws the uncut box closed and outward (its volume the stock), and a cut stock smaller', () => {
    const m = new TriDexel(STOCK, 0.25, { families: 'xyz' })
    const box = dexelMesh(m)
    expect(meshVolume(box)).toBeCloseTo(40 * 30 * 10, 3)
    const cut = dexelMesh(expectOk(simulateStock(withSide())).model)
    expect(cut.indices.length).toBeGreaterThan(box.indices.length)
  })
})

describe('the tool section', () => {
  it('is the radius at the height above the tip: flat at once, a ball by its circle', () => {
    const flat = toolProfile(endMill(6))
    expect(sectionRadius(flat, -0.01)).toBe(-1)
    expect(sectionRadius(flat, 0)).toBe(3)
    const ball = toolProfile(bullNose(6, 3))
    expect(sectionRadius(ball, 0)).toBeCloseTo(0, 6)
    expect(sectionRadius(ball, 1.5)).toBeCloseTo(Math.sqrt(9 - 2.25), 6)
    expect(sectionRadius(ball, 5)).toBe(3)
  })
})

describe('the interval pool, cut in place', () => {
  const cuts = (seq: readonly [number, number][]) => {
    const p = new IntervalPool(1, 0, 10)
    for (const [lo, hi] of seq) p.subtract(0, lo, hi)
    return p.get(0)
  }
  it('trims, splits, drops and skips as a copy would', () => {
    expect(cuts([[2, 3]])).toEqual([
      [0, 2],
      [3, 10],
    ])
    expect(
      cuts([
        [2, 3],
        [5, 6],
        [2.5, 5.5],
      ]),
    ).toEqual([
      [0, 2],
      [6, 10],
    ])
    expect(
      cuts([
        [2, 3],
        [1, 2.5],
      ]),
    ).toEqual([
      [0, 1],
      [3, 10],
    ])
    expect(
      cuts([
        [2, 3],
        [-1, 11],
      ]),
    ).toEqual([])
    expect(
      cuts([
        [2, 3],
        [2.2, 2.8],
      ]),
    ).toEqual([
      [0, 2],
      [3, 10],
    ])
    expect(cuts([[-2, -1]])).toEqual([[0, 10]])
  })
  it('returns the length removed', () => {
    const p = new IntervalPool(1, 0, 10)
    expect(p.subtract(0, 2, 3)).toBe(1)
    expect(p.subtract(0, 1, 4)).toBe(2)
    expect(p.subtract(0, 1, 4)).toBe(0)
    expect(p.subtract(0, 0, 10)).toBe(7)
  })
})

/** A deterministic generator (no `Math.random`). */
function lcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

/** Cut bounds that often meet within a float32 step (the rounding SM-6b's batching must keep). */
const nearCut = (rnd: () => number): [number, number] => {
  const at = (x: number) => Math.round(x) / 4 + (rnd() < 0.5 ? (rnd() - 0.5) * 4e-6 : 0)
  const lo = at(rnd() * 40 - 1)
  return [lo, lo + (rnd() < 0.1 ? rnd() * 1e-6 : at(rnd() * 12))]
}

describe('cuts across the rays, batched (SM-6b)', () => {
  it('commute: any order leaves the same intervals, bit for bit, none of zero length', () => {
    const rnd = lcg(7)
    for (let trial = 0; trial < 200; trial++) {
      const cuts = Array.from({ length: 12 }, () => nearCut(rnd))
      const a = new IntervalPool(1, 0, 10)
      const b = new IntervalPool(1, 0, 10)
      for (const [lo, hi] of cuts) a.subtract(0, lo, hi)
      for (const [lo, hi] of [...cuts].reverse()) b.subtract(0, lo, hi)
      expect(b.get(0)).toEqual(a.get(0))
      expect(b.state().count).toEqual(a.state().count)
      for (const [lo, hi] of a.get(0)) expect(hi).toBeGreaterThan(lo)
    }
  })

  it('remove from every ray what the cuts one by one remove, bit for bit', () => {
    const stock = { length: 40, width: 12, thickness: 6 }
    const ny = 12
    const nz = 6
    const pool = (): IntervalPool & CrossTarget => {
      const p = new IntervalPool(ny * nz, 0, 40) as IntervalPool & CrossTarget
      return Object.assign(p, {
        axis: 'x' as const,
        nu: ny,
        nv: nz,
        remove: (i: number, j: number, lo: number, hi: number) => p.subtract(j * ny + i, lo, hi),
        removeAt: (k: number, lo: number, hi: number) => p.subtract(k, lo, hi),
      })
    }
    const rnd = lcg(11)
    // x rays across a +z setup: lines along y (kc), heights along z (kw), ray kw · ny + kc
    const f = faceAxes('+z', stock)
    for (let trial = 0; trial < 20; trial++) {
      const one = pool()
      const all = pool()
      const batch = new CrossBatch(all)
      batch.begin(f)
      for (let c = 0; c < 400; c++) {
        const kc = Math.floor(rnd() * ny)
        const a = Math.floor(rnd() * nz)
        const b = rnd() < 0.5 ? nz - 1 : a + Math.floor(rnd() * (nz - a))
        const [lo, hi] = nearCut(rnd)
        for (let kw = a; kw <= b; kw++) one.removeAt(kw * ny + kc, lo, hi)
        batch.column(kc, a, b, lo, hi)
        if (rnd() < 0.01) batch.begin(f) // a sweep ends: its cuts applied
      }
      batch.flush()
      for (let k = 0; k < ny * nz; k++) expect(all.get(k)).toEqual(one.get(k))
    }
  })
})

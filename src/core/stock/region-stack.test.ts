// Stock model SM-7 (docs/architecture/stock-model.md#the-region-stack-sm-7): the region stack's
// truth side – cell contours, the one-cell shrink, the truth's region at a depth against the swept
// cut, claims confirmed and refuted, the rework margin on what runs cut – and the air-feed metric.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { regionArea, type Region } from '../geometry/2d/model'
import { regionContains } from '../geometry/2d/measure'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Vec3 } from '../geometry/model'
import { rectangle } from '../geometry/through-depth'
import type { Move } from '../toolpath/model'
import { CutGrid } from '../toolpath/simulate'
import { endMill } from '../toolpath/testing/fixtures'
import { toolProfile } from '../toolpath/tool-profile'
import { addAirFeed, airFeed, cuttingAir, NO_AIR_FEED } from './air-feed'
import { faceSetupFrame } from './query'
import {
  clearedMask,
  confirmsClaim,
  erodeMask,
  maskLoops,
  maskRegion,
  truthRegion,
  truthStackSource,
} from './region-stack'
import { ZDexel } from './z-dexel'

const port = nodeRegion2d()
const STOCK = { length: 30, width: 20, thickness: 10 }
const CELL = 0.25
const flat = toolProfile(endMill(4))
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
const rect = (x0: number, y0: number, x1: number, y1: number): Region => {
  const r = rectangle(x1 - x0, y1 - y0)
  return {
    pieces: r.pieces.map((p) => ({
      holes: [],
      outer: {
        elements: p.outer.elements.map((e) =>
          e.kind === 'line'
            ? { ...e, a: [e.a[0] + x0, e.a[1] + y0], b: [e.b[0] + x0, e.b[1] + y0] }
            : e,
        ),
      },
    })),
  }
}

const mask = (rows: string[]): { m: Uint8Array; nu: number; nv: number } => {
  // rows top to bottom as drawn; j = 0 is the last row
  const nv = rows.length
  const nu = rows[0]!.length
  const m = new Uint8Array(nu * nv)
  rows.forEach((r, k) => {
    for (let i = 0; i < nu; i++) if (r[i] === '#') m[(nv - 1 - k) * nu + i] = 1
  })
  return { m, nu, nv }
}

const areaOf = (rows: string[]) => {
  const { m, nu, nv } = mask(rows)
  return regionArea(expectOk(port.normalise(maskLoops(m, nu, nv, 1, [0, 0]))))
}

/** A 10 × 6 pocket 3 deep cleared by a 4 mm flat mill: centre lines from (12, 9) to (18, 11). */
function pocketModel(depth = 3): ZDexel {
  const m = new ZDexel(STOCK, CELL)
  const top = faceSetupFrame('+z', STOCK)
  const z = -depth
  const moves = [
    line([18, 9, z]),
    line([18, 11, z]),
    line([12, 11, z]),
    line([12, 9, z]),
    line([15, 10, z]),
  ]
  expectOk(m.sweep(top, flat, [12, 9, z], moves))
  return m
}

describe('region stack: cell contours', () => {
  it('loops around set cells: one, an L, a ring with its hole, two cells meeting at a corner', () => {
    expect(areaOf(['#'])).toBeCloseTo(1, 9)
    expect(areaOf(['#.', '##'])).toBeCloseTo(3, 9)
    expect(areaOf(['###', '#.#', '###'])).toBeCloseTo(8, 9)
    expect(areaOf(['.#', '#.'])).toBeCloseTo(2, 9)
    const { m, nu, nv } = mask(['.#', '#.'])
    expect(maskLoops(m, nu, nv, 1, [0, 0])).toHaveLength(2)
    // counter-clockwise around material-free cells, merged along straight runs
    const [l] = maskLoops(
      ...(Object.values(mask(['##'])) as [Uint8Array, number, number]),
      1,
      [0, 0],
    )
    expect(l!.elements).toHaveLength(4)
  })

  it('shrinks by one cell; outside the grid counts as air', () => {
    const { m, nu, nv } = mask(['####', '####', '####'])
    expect([...erodeMask(m, nu, nv)].every((x) => x === 1)).toBe(true)
    const h = mask(['####', '##.#', '####'])
    const e = erodeMask(h.m, h.nu, h.nv)
    // every cell next to the hole goes, the far column stays
    expect(e.reduce((a, b) => a + b, 0)).toBe(12 - 9)
  })
})

describe('region stack: the truth at a depth', () => {
  it('the region cleared to the pocket floor lies inside the swept cut and covers its core', () => {
    const m = pocketModel()
    const field = m.heightField(faceSetupFrame('+z', STOCK), { mode: 'sample' })!
    const r = truthRegion(port, field, 3, [30, 20])!
    // the swept cut is 10 × 6 with R2 corners: within it, at most one cell short of it
    const swept = 10 * 6 - (4 - Math.PI) * 4
    const area = regionArea(r)
    expect(area).toBeLessThan(swept)
    expect(area).toBeGreaterThan(swept - 2 * CELL * (10 + 6) - 4 * CELL * CELL * 4)
    expect(regionContains(r, [15, 10])).toBe(true)
    expect(regionContains(r, [10.1, 10])).toBe(false)
    // nothing is cleared deeper than the floor
    expect(regionArea(truthRegion(port, field, 3.1, [30, 20])!)).toBe(0)
    expect(clearedMask(field, 3).some((x) => x === 1)).toBe(true)
  })

  it('confirms a claim within the cut, refutes one deeper or wider', () => {
    const field = pocketModel().heightField(faceSetupFrame('+z', STOCK), { mode: 'sample' })!
    const inside = rect(11, 8.5, 19, 11.5)
    expect(confirmsClaim(port, field, inside, 3, [30, 20])).toBe(true)
    expect(confirmsClaim(port, field, inside, 3.5, [30, 20])).toBe(false)
    expect(confirmsClaim(port, field, rect(9, 7, 21, 13), 3, [30, 20])).toBe(false)
    // a claim along the walls, within one cell of the cut: the tolerance
    expect(confirmsClaim(port, field, rect(12, 7.1, 18, 12.9), 3, [30, 20])).toBe(true)
    expect(confirmsClaim(port, field, 'face', 3, [30, 20])).toBe(false)
  })

  it('a run’s cut counts down to its floor less the rework margin; the plan’s own to its floor', () => {
    const run = pocketModel(5)
    const pocket = { id: 'p', direction: '+z' } as never
    const source = truthStackSource({ port, stock: STOCK, truth: () => ({ runs: run }) })
    const got = source(pocket, [], [4.5, 5])!
    const at = (d: number) => got.layers.find((l) => l.bottom === d)!
    expect(at(4.5).asCut).toBe(true)
    const r45 = (at(4.5).region as () => Region)()!
    const r5 = (at(5).region as () => Region)()!
    expect(regionArea(r45)).toBeGreaterThan(40)
    expect(regionArea(r5)).toBe(0)
    const own = truthStackSource({ port, stock: STOCK, truth: () => ({ plan: run }) })
    const mine = own(pocket, [], [5])!
    expect(regionArea((mine.layers[0]!.region as () => Region)()!)).toBeGreaterThan(40)
    expect(mine.layers[0]!.asCut).toBeUndefined()
  })

  it('refutes claims the truth contradicts and tells who listens', () => {
    const plan = pocketModel()
    const heard: string[] = []
    const source = truthStackSource({
      port,
      stock: STOCK,
      truth: () => ({ plan }),
      refuted: (_, c) => heard.push(c),
    })
    const claim = (id: string, region: Region, bottom: number) => ({
      id,
      top: 0,
      bottom,
      region: () => region,
    })
    const got = source(
      { id: 'q', direction: '+z' } as never,
      [claim('ok', rect(11, 8.5, 19, 11.5), 3), claim('deep', rect(11, 8.5, 19, 11.5), 4)],
      [3, 4],
    )!
    expect([...got.refuted]).toEqual(['deep'])
    expect(heard).toEqual(['deep'])
  })

  it('maskRegion clips to the face', () => {
    const { m, nu, nv } = mask(['###'])
    const r = maskRegion(port, m, { nu, nv, cell: 1, origin: [0, 0] }, [2.5, 1])!
    expect(regionArea(r)).toBeCloseTo(2.5, 9)
  })
})

describe('the air-feed metric', () => {
  it('books a cutting move as feed, the same move again as air; rapids are no feed', () => {
    const grid = new CutGrid(30, 20, CELL)
    const moves: Move[] = [
      { kind: 'rapid', to: [5, 10, 1], role: 'traverse' },
      line([5, 10, -2]),
      line([25, 10, -2]),
      line([5, 10, -2]),
    ]
    const a = airFeed(grid, flat, undefined, moves)
    expect(a.feed).toBeCloseTo(3 + 20 + 20, 9)
    // the plunge and the first pass remove material, the way back none
    expect(a.air).toBeCloseTo(20, 9)
    expect(a.removed).toBeGreaterThan(20 * 4 * 2 * 0.9)
    const again = airFeed(grid, flat, [5, 10, -2], [line([25, 10, -2])])
    expect(again.air).toBeCloseTo(again.feed, 9)
  })

  it('DF261: books the air per role; a stay-down link is not air at cutting feed', () => {
    const grid = new CutGrid(30, 20, CELL)
    const moves: Move[] = [
      { kind: 'rapid', to: [5, 10, 1], role: 'traverse' },
      line([5, 10, -2]),
      line([25, 10, -2]),
      { kind: 'line', to: [5, 10, -1.8], feed: 5000, role: 'link' },
      line([25, 10, -2]),
    ]
    const a = airFeed(grid, flat, undefined, moves)
    // the way back (a link) and the pass again (a cut), each 20 mm out and 0.2 mm down
    const d = Math.hypot(20, 0.2)
    expect(a.byRole.link).toBeCloseTo(d, 9)
    expect(a.byRole.cut).toBeCloseTo(d, 9)
    expect(cuttingAir(a)).toBeCloseTo(d, 9)
    const sum = addAirFeed(addAirFeed(NO_AIR_FEED, a), a)
    expect(sum.byRole.cut).toBeCloseTo(2 * d, 9)
    expect(cuttingAir(sum)).toBeCloseTo(2 * d, 9)
  })
})

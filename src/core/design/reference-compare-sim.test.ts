// The simulated stock against the design (hardening DF227 SM7): the design columns on the
// simulated stock's grid, the window's design texture (domain and edge band), and the compare of
// a stock cut by the simulation: on size, over-cut, material left, from the top and the bottom.
// Doc: docs/modes/run-simulation.md#implementation-sm7
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../geometry/model'
import type { Vec3 } from '../toolpath/model'
import { endMill } from '../toolpath/testing/fixtures'
import type { MotionSegment } from '../run/grbl/emulator/motion-tap'
import { StockSimulation, type SimulationSetup } from '../run/sim/stock-simulation'
import { comparePlanMaps, type PlannedAid } from './reference-compare-plan'
import {
  DESIGN_BAND,
  DESIGN_EMPTY,
  DESIGN_OUTSIDE,
  designColumns,
  designTexture,
  simulationCompareMaps,
  type SimulatedColumns,
} from './reference-compare-sim'

const STOCK = { length: 100, width: 60, thickness: 12 }
const CELL = 0.5
const CORNER: Vec3 = [-250, -200, -30]

/**
 * A part as two height fields (part frame, stock top at z 0): one quad per cell of `CELL`, so a
 * cell centre reads exactly `top(x, y)` / `bottom(x, y)`; undefined: no part over that cell.
 */
function partMesh(
  top: (x: number, y: number) => number | undefined,
  bottom: (x: number, y: number) => number,
): { positions: Float32Array; indices: Uint32Array } {
  const p: number[] = []
  const ix: number[] = []
  const quad = (x0: number, y0: number, z: number) => {
    const v = p.length / 3
    p.push(x0, y0, z, x0 + CELL, y0, z, x0 + CELL, y0 + CELL, z, x0, y0 + CELL, z)
    ix.push(v, v + 1, v + 2, v, v + 2, v + 3)
  }
  for (let y0 = 0; y0 < STOCK.width - 1e-9; y0 += CELL)
    for (let x0 = 0; x0 < STOCK.length - 1e-9; x0 += CELL) {
      const t = top(x0 + CELL / 2, y0 + CELL / 2)
      if (t === undefined) continue
      quad(x0, y0, t)
      quad(x0, y0, bottom(x0 + CELL / 2, y0 + CELL / 2))
    }
  return { positions: Float32Array.from(p), indices: Uint32Array.from(ix) }
}

const disc = (cx: number, cy: number, r: number) => (x: number, y: number) =>
  Math.hypot(x - cx, y - cy) <= r

/** Three Ø 6 holes in the top, 4, 2 and 5 mm deep, the part over the whole stock. */
const holes = (x: number, y: number) =>
  disc(30, 30, 3)(x, y) ? -4 : disc(50, 30, 3)(x, y) ? -2 : disc(70, 30, 3)(x, y) ? -5 : 0

const setup = (over: Partial<SimulationSetup> = {}): SimulationSetup => ({
  stock: STOCK,
  direction: '+z',
  rotation: 0,
  corner: CORNER,
  cell: CELL,
  tools: [{ n: 1, tool: endMill(6) }],
  spindle: 1,
  ...over,
})

/** A plunge at (x, y) of the setup frame to `z` (Z 0 on the up face). */
function plunge(s: StockSimulation, x: number, y: number, z: number): void {
  const at = (q: Vec3): Vec3 => [q[0] + CORNER[0], q[1] + CORNER[1], q[2] + CORNER[2]]
  const segment: MotionSegment = {
    from: at([x, y, 5]),
    to: at([x, y, z]),
    t0: 0,
    t1: 1,
    kind: 'feed',
    rapid: false,
    spindleOn: true,
    spindleRpm: 18000,
    tool: 1,
    tipOffset: [0, 0, 0],
    partial: false,
  }
  s.segment(segment, CORNER)
}

const columnsOf = (s: StockSimulation): SimulatedColumns => ({
  stock: STOCK,
  cell: s.map.cell,
  nu: s.map.nu,
  nv: s.map.nv,
  top: s.map.top,
  under: s.map.under,
  tool: s.map.tool,
})

const cellAt = (nu: number, x: number, y: number) =>
  Math.floor(y / CELL) * nu + Math.floor(x / CELL)

describe('the simulated stock against the design (DF227 SM7)', () => {
  it('maps the design on the stock grid: top and −bottom per column, NaN off the part', () => {
    const m = partMesh(
      (x, y) => (x < 10 || x > 90 ? undefined : holes(x, y)),
      () => -12,
    )
    const d = designColumns(m.positions, m.indices, STOCK, CELL)
    expect([d.nu, d.nv]).toEqual([200, 120])
    expect(d.top[cellAt(d.nu, 30, 30)]).toBeCloseTo(8, 6)
    expect(d.top[cellAt(d.nu, 40, 30)]).toBeCloseTo(12, 6)
    expect(d.under[cellAt(d.nu, 40, 30)]).toBeCloseTo(0, 6)
    expect(d.top[cellAt(d.nu, 5, 30)]).toBeNaN()
    expect(d.under[cellAt(d.nu, 5, 30)]).toBeNaN()
  })

  it("leaves out what deviation.md leaves out: outside the part's columns (grown 1 mm), the edge band", () => {
    const m = partMesh(
      (x, y) => (x < 10 || x > 90 ? undefined : holes(x, y)),
      () => -12,
    )
    const d = designColumns(m.positions, m.indices, STOCK, CELL)
    const t = designTexture(d, 0.1)
    const top = (x: number, y: number) => t[2 * cellAt(d.nu, x, y)]
    const under = (x: number, y: number) => t[2 * cellAt(d.nu, x, y) + 1]
    expect(top(5, 30)).toBe(DESIGN_OUTSIDE)
    // within the 1 mm the domain grows by: off the part, nothing should stand (or its band)
    expect(top(8.75, 30)).toBe(DESIGN_OUTSIDE)
    expect(top(9.25, 30)).toBe(DESIGN_EMPTY)
    expect(under(9.25, 30)).toBe(DESIGN_EMPTY)
    // DF1608: less the height a tab may stand there
    expect(designTexture(d, 0.1, { tabHeight: 2, aids: [] })[2 * cellAt(d.nu, 9.25, 30)]).toBe(
      DESIGN_EMPTY - 2,
    )
    expect(top(9.75, 30)).toBe(DESIGN_BAND)
    // the hole's floor and the raw top: their heights; its rim: the band
    expect(top(30, 30)).toBeCloseTo(8, 6)
    expect(top(40, 30)).toBeCloseTo(12, 6)
    expect(top(32.75, 30)).toBe(DESIGN_BAND)
    // the bottom is flat under the hole: compared there
    expect(under(30, 30)).toBeCloseTo(0, 6)
    expect(under(10.25, 30)).toBe(DESIGN_BAND)
  })

  it('compares the cut stock: on size, over-cut and material left, as deviation.md regions', () => {
    const m = partMesh(holes, () => -12)
    const d = designColumns(m.positions, m.indices, STOCK, CELL)
    const s = new StockSimulation(setup())
    plunge(s, 30, 30, -4) // on size
    plunge(s, 50, 30, -3) // 1 mm too deep
    plunge(s, 70, 30, -4) // 1 mm short
    const sim = columnsOf(s)
    const maps = simulationCompareMaps(sim, d, ['+z'])
    const at = (x: number, y: number) => {
      const c = cellAt(d.nu, x, y)
      return maps.cut[0]!.h[c]! - maps.reference[0]!.h[c]!
    }
    expect(at(30, 30)).toBeCloseTo(0, 5)
    expect(at(50, 30)).toBeCloseTo(-1, 5)
    expect(at(70, 30)).toBeCloseTo(1, 5)
    expect(maps.cut[0]!.by[cellAt(d.nu, 30, 30)]).toBe(1)
    const r = comparePlanMaps({
      stock: STOCK,
      threshold: 0.1,
      reference: maps.reference,
      cut: maps.cut,
      owners: [{ toolRadius: 3, tabs: false }],
      through: false,
    })
    expect(r.stats.overcutMax).toBeCloseTo(1, 3)
    expect(r.stats.undercutMax).toBeCloseTo(1, 3)
    expect(r.excluded.outsidePart).toBe(0)
    expect(r.regions).toHaveLength(2)
    const over = r.regions.find((g) => g.sign === 'overcut')!
    const under = r.regions.find((g) => g.sign === 'undercut')!
    expect(over).toMatchObject({ face: 'stock.top', maxDev: 1 })
    expect(over.bounds[0][0]).toBeGreaterThan(47)
    expect(over.bounds[1][0]).toBeLessThan(53)
    expect(under).toMatchObject({ face: 'stock.top', maxDev: 1 })
    expect(under.bounds[0][0]).toBeGreaterThan(67)
    // no operation: the map knows the tool, not the operation
    expect(over.operationId).toBeUndefined()
  })

  it('DF1608: an alignment aid is no over-cut as deep as planned, deeper it is one', () => {
    // nothing designed there: a Ø 6 mark 1 mm deep at (30, 20) from below, the part's (30, 40)
    const m = partMesh(
      () => 0,
      () => -12,
    )
    const d = designColumns(m.positions, m.indices, STOCK, CELL)
    const aid = {
      direction: '-z' as const,
      a: [30, 40] as Vec2,
      b: [30, 40] as Vec2,
      r: 3,
      depth: 1,
    }
    const s = new StockSimulation(setup({ direction: '-z' }))
    const compared = (aids: PlannedAid[]) => {
      const maps = simulationCompareMaps(columnsOf(s), d, ['+z', '-z'])
      return comparePlanMaps({
        stock: STOCK,
        threshold: 0.1,
        reference: maps.reference,
        cut: maps.cut,
        owners: [{ toolRadius: 3, tabs: false }],
        aids,
        through: false,
      })
    }
    plunge(s, 30, 20, -1)
    expect(compared([]).stats.overcutMax).toBe(1)
    const planned = compared([aid])
    expect(planned.stats).toMatchObject({ overcutMax: 0, areaOver: 0 })
    expect(planned).toMatchObject({ planned: 1, unexplained: 0 })
    expect(planned.regions).toMatchObject([{ face: 'stock.bottom', cause: 'aid' }])
    // seen from the top, or elsewhere, it explains nothing
    expect(compared([{ ...aid, direction: '+z' }]).stats.overcutMax).toBe(1)
    expect(compared([{ ...aid, a: [30, 20], b: [30, 20] }]).stats.overcutMax).toBe(1)
    plunge(s, 30, 20, -2)
    expect(compared([aid]).stats.overcutMax).toBe(2)
    // the colours: its cells are left out on its own face
    const t = designTexture(d, 0.1, { tabHeight: 0, aids: [aid] })
    const c = cellAt(d.nu, 30, 40)
    expect(t[2 * c + 1]).toBe(DESIGN_BAND)
    expect(t[2 * c]).toBeCloseTo(12, 6)
  })

  it('compares from below: the rows of the −z face frame, the bottom as −bottom', () => {
    // a Ø 6 hole 2 mm into the bottom at the stock frame's (30, 40)
    const m = partMesh(
      () => 0,
      (x, y) => (disc(30, 40, 3)(x, y) ? -10 : -12),
    )
    const d = designColumns(m.positions, m.indices, STOCK, CELL)
    expect(d.under[cellAt(d.nu, 30, 40)]).toBeCloseTo(-2, 6)
    // the bottom up: setup (30, 20) is the stock frame's (30, 40)
    const s = new StockSimulation(setup({ direction: '-z' }))
    plunge(s, 30, 20, -2)
    const sim = columnsOf(s)
    expect(sim.under[cellAt(d.nu, 30, 40)]).toBeCloseTo(-2, 4)
    const maps = simulationCompareMaps(sim, d, ['+z', '-z'])
    expect(maps.cut.map((c) => c.direction)).toEqual(['+z', '-z'])
    const r = comparePlanMaps({
      stock: STOCK,
      threshold: 0.1,
      reference: maps.reference,
      cut: maps.cut,
      owners: [{ toolRadius: 3, tabs: false }],
      through: false,
    })
    expect(r.stats.max).toBeLessThan(1e-3)
    expect(r.regions).toEqual([])
    // too deep from below: an over-cut on the bottom face, where the face frame puts it
    plunge(s, 30, 20, -3)
    const again = simulationCompareMaps(columnsOf(s), d, ['-z'])
    const deeper = comparePlanMaps({
      stock: STOCK,
      threshold: 0.1,
      reference: again.reference,
      cut: again.cut,
      owners: [{ toolRadius: 3, tabs: false }],
      through: false,
    })
    expect(deeper.regions).toHaveLength(1)
    expect(deeper.regions[0]).toMatchObject({ face: 'stock.bottom', sign: 'overcut', maxDev: 1 })
    // −z face frame: v from the stock's back, so the stock frame's y 40 is v 20
    const [[, v0], [, v1]] = deeper.regions[0]!.bounds
    expect((v0 + v1) / 2).toBeCloseTo(20, 0)
  })

  it('reads an empty column (a through cut) as the far face from both sides', () => {
    const m = partMesh(
      (x, y) => (disc(30, 30, 3)(x, y) ? undefined : 0),
      () => -12,
    )
    const d = designColumns(m.positions, m.indices, STOCK, CELL)
    const s = new StockSimulation(setup())
    plunge(s, 30, 30, -13)
    const maps = simulationCompareMaps(columnsOf(s), d, ['+z', '-z'])
    const c = cellAt(d.nu, 30, 30)
    expect(maps.cut[0]!.h[c]).toBe(-12)
    expect(maps.cut[1]!.h[(d.nv - 1 - Math.floor(30 / CELL)) * d.nu + Math.floor(30 / CELL)]).toBe(
      -12,
    )
  })
})

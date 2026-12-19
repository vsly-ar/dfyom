// @module-tag heavy
// DF950: a bevel in levels with a tip offset is cut by the cone's side alone: swept on a heightmap
// of what the edge's cut and the flat end mill's terraces left, the V-bit's point never stands in
// material, nothing above its flutes does either, and the surface is the bevel (no gouge, nothing
// left): a slotted and a round countersink, an edge chamfer, one beside a recess's wall.
// Doc: docs/modes/edge-chamfers.md#the-point-off-the-metal-df950
import { describe, expect, it } from 'vitest'
import {
  flankPositions,
  fluteAboveCone,
  roundBevel,
  terraceFloors,
} from '../geometry/chamfer-recess'
import { numberRegion } from '../geometry/2d/place'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { regionLoops, type Region } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import { roundedRectLoop } from '../geometry/testing/shape-regions'
import { chamferLevels, generateChamfer } from './chamfer'
import {
  bevelRoughPasses,
  edgeChamferPasses,
  generateEdgeChamfer,
  type BevelRough,
  type EdgeChamferInput,
  type EdgeChamferOperation,
} from './edge-chamfer'
import type { Toolpath, ToolpathTool } from './model'
import { chamferInput, chamferMill, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { Heightmap, samples, steps } from './testing/oracles'
import { violations } from './testing/rules'

const port = nodeRegion2d()
const CELL = 0.1
const stock = { length: 46, width: 30, thickness: 12 }

/** An M6 hole slotted to 6.6 × 24.6, its countersink 3.62 × 45°. */
const SLOT: Region = numberRegion({
  pieces: [{ outer: roundedRectLoop(10.7, 11.7, 35.3, 18.3, 3.3), holes: [] }],
})
/** A 26 × 14 part with R2 corners, profiled outside. */
const PART: Region = numberRegion({
  pieces: [{ outer: roundedRectLoop(10, 8, 36, 22, 2), holes: [] }],
})
const QUARTER: ToolpathTool = chamferMill(6.35, 90, 0)
/** The same with flutes that end 0.5 mm above its cone. */
const SHORT: ToolpathTool = { ...QUARTER, fluteLength: 5 }
const FLAT = endMill(6.22)
const RULES = {
  clearanceZ: HEIGHTS.clearanceHeight,
  retractZ: HEIGHTS.retractHeight,
  plungeRate: 200,
  feedRate: 800,
  contains: () => true,
}

const deepest = (tp: Toolpath): number =>
  Math.min(...tp.passes.flatMap((p) => p.moves.flatMap((m) => ('to' in m ? [m.to[2]] : []))))

const op = (
  region: Region,
  side: 'inside' | 'outside',
  over: Partial<EdgeChamferOperation> = {},
): EdgeChamferOperation => ({
  kind: 'chamfer',
  id: 'chamfer1',
  onZ: 0,
  edgeOf: side === 'inside' ? 'pocket1' : 'profile1',
  edge: { shape: { center: [0, 0], contour: { kind: 'region', region } }, side },
  width: 3.62,
  angle: 90,
  ...over,
})

const generate = (
  operation: EdgeChamferOperation,
  tool: ToolpathTool,
  strategy: Partial<EdgeChamferInput['strategy']>,
): Toolpath => {
  const tp = generateEdgeChamfer(
    {
      planOperationId: 'op-chamfer1',
      tool,
      cutting: { spindleSpeed: 16000, feedRate: 800, plungeRate: 200 },
      heights: HEIGHTS,
      stock,
      operation,
      strategy: { direction: 'climb', ...strategy },
      maxFeedRate: RATES,
    },
    port,
  ).unwrap()
  expect(violations(tp, { ...RULES, targetZ: deepest(tp) })).toEqual([])
  return tp
}

interface Part {
  /** Distance into the material from the edge (mm); negative in the air beside it. */
  readonly into: (p: Vec2) => number
  readonly width: number
}

const region = (r: Region, side: 'inside' | 'outside', width = 3.62): Part => ({
  width,
  into: (p) => {
    const d = port.distance(regionLoops(r), p)!.distance
    return port.contains(r, p) === (side === 'outside') ? d : -d
  },
})

/**
 * Cuts `paths` one after the other from the edge's cut on, and follows the last one's tool: how
 * far its point stands in material at worst, how much stands above its flutes, the volume it cut,
 * and the surface against the 45° bevel (least and most above it).
 */
function follow(part: Part, paths: readonly (readonly [Toolpath, ToolpathTool])[]) {
  const map = new Heightmap(stock.length, stock.width, CELL)
  const into = new Float64Array(map.nx * map.ny)
  for (let b = 0; b < map.ny; b++)
    for (let a = 0; a < map.nx; a++) {
      const k = b * map.nx + a
      into[k] = part.into(map.center(a, b))
      map.z[k] = into[k]! < 0 ? -stock.thickness : 0
    }
  for (const [tp, tool] of paths.slice(0, -1)) map.sweep(tool, tp, 0.05)
  const volume = () => map.z.reduce((s, z) => s + z, 0) * CELL * CELL
  const start = volume()
  const [last, tool] = paths.at(-1)!
  const R = tool.diameter / 2
  const fluted = R / Math.tan((tool.angle! * Math.PI) / 360) + fluteAboveCone(tool, 90)
  let point = -Infinity
  let body = -Infinity
  // what stood before this ring (or the way in to it): a sample's own neighbours do not hide it
  let role: string | undefined
  let stood = map.z
  for (const s of steps(last)) {
    if (s.move.role !== role) stood = map.z.slice()
    role = s.move.role
    if (s.move.kind === 'rapid') continue
    for (const p of samples(s, 0.05)) {
      const a = Math.floor(p[0] / CELL)
      const b = Math.floor(p[1] / CELL)
      point = Math.max(point, stood[b * map.nx + a]! - p[2])
      const n = Math.ceil(R / CELL)
      for (let j = Math.max(0, b - n); j <= Math.min(map.ny - 1, b + n); j++)
        for (let i = Math.max(0, a - n); i <= Math.min(map.nx - 1, a + n); i++) {
          const c = map.center(i, j)
          if (Math.hypot(c[0] - p[0], c[1] - p[1]) < R - CELL)
            body = Math.max(body, map.z[j * map.nx + i]! - p[2] - fluted)
        }
      map.stamp(tool, p)
    }
  }
  let least = Infinity
  let most = -Infinity
  for (let k = 0; k < into.length; k++) {
    const d = into[k]!
    if (d < 0 || d > part.width + 1) continue
    const above = map.z[k]! - Math.min(0, d - part.width)
    least = Math.min(least, above)
    most = Math.max(most, above)
  }
  return { point, body, cut: start - volume(), least, most }
}

/** The surface is the bevel, the point off the metal, nothing above the flutes. */
function expectBySide(r: ReturnType<typeof follow>) {
  // the point may lie on the finished bevel: within a cell of it
  expect(r.point).toBeLessThan(CELL)
  expect(r.body).toBeLessThan(CELL)
  expect(r.least).toBeGreaterThan(-0.01)
  expect(r.most).toBeLessThan(CELL)
}

/** The terraces the plan asks for before `tool`: steps of a tenth of the end mill's Ø. */
const terraces = (o: EdgeChamferOperation, tool: ToolpathTool, tipOffset: number): BevelRough => ({
  stepdown: 0.1 * FLAT.diameter,
  stepover: 0.4 * FLAT.diameter,
  leave: 0.2,
  floors: terraceFloors(o, flankPositions(o, tool, tipOffset, { leave: 0.2 })!, 0.2),
})

describe("a bevel in levels cut by the cone's side alone (DF950)", () => {
  it('a slotted M6 countersink: roughed in terraces, then two wall positions, bottom first', () => {
    const o = op(SLOT, 'inside')
    const rough = terraces(o, SHORT, 0.7)
    const rings = edgeChamferPasses(o, SHORT, 0.7, { leave: 0.2 }).flat()
    expect(rings.map((r) => [r.offset, r.depth].map((v) => Math.round(v * 1e3) / 1e3))).toEqual([
      [0.7, 4.32],
      [-0.763, 2.858],
    ])
    const roughing = generate(o, FLAT, { rough })
    const roughed = { ...rough, diameter: FLAT.diameter }
    const part = region(SLOT, 'inside')
    const after = generate(o, SHORT, { roughed, tipOffset: 0.7 })
    const r = follow(part, [
      [roughing, FLAT],
      [after, SHORT],
    ])
    expectBySide(r)
    // one loop: neither lifts between its rings
    const lifts = (tp: Toolpath) =>
      tp.passes.flatMap((p) => p.moves).filter((m) => m.kind === 'rapid' && m.role === 'retract')
    expect([lifts(roughing).length, lifts(after).length]).toEqual([1, 1])
    // under a third of the bevel (its section along its centre line) is left for the V-bit
    const whole = (3.62 ** 2 / 2) * (2 * 18 + 2 * Math.PI * (3.3 + 3.62 / 3))
    expect(r.cut / whole).toBeLessThan(1 / 3)
    // the levels without the tip offset stand on metal: the oracle sees it
    const usual = follow(part, [
      [roughing, FLAT],
      [generate(o, SHORT, { roughed }), SHORT],
    ])
    expect(usual.point).toBeGreaterThan(0.25)
  })

  it('a round M6 countersink without a roughing: layers down in the hole, then up the cone', () => {
    const input = chamferInput(
      stock,
      {
        kind: 'chamfer',
        id: 'c',
        onZ: 0,
        center: [23, 15],
        edgeOf: 'h',
        edgeDiameter: 6.6,
        diameter: 13.84,
        angle: 90,
      },
      QUARTER,
      { tipOffset: 0.7 },
    )
    const levels = chamferLevels(input.operation, QUARTER, 0.7)
    expect(levels.flat().filter((r) => r.bevel)).toHaveLength(2)
    const tp = generateChamfer(input).unwrap()
    expect(
      violations(tp, { ...RULES, ...input.cutting, rampAngle: 3, targetZ: deepest(tp) }),
    ).toEqual([])
    const part: Part = { width: 3.62, into: (p) => Math.hypot(p[0] - 23, p[1] - 15) - 3.3 }
    expectBySide(follow(part, [[tp, QUARTER]]))
    // flutes that end near the cone would rub on the uncut metal beside it: the usual levels
    expect(chamferLevels(input.operation, SHORT, 0.7)).toHaveLength(3)
    expect(flankPositions(roundBevel(input.operation), SHORT, 0.7)).toBeUndefined()
  })

  it('an outside edge, roughed and not', () => {
    const o = op(PART, 'outside')
    const part = region(PART, 'outside')
    expectBySide(follow(part, [[generate(o, QUARTER, { tipOffset: 0.5 }), QUARTER]]))
    const rough = terraces(o, SHORT, 0.5)
    const roughed = { ...rough, diameter: FLAT.diameter }
    const r = follow(part, [
      [generate(o, FLAT, { rough }), FLAT],
      [generate(o, SHORT, { roughed, tipOffset: 0.5 }), SHORT],
    ])
    expectBySide(r)
  })

  it('beside a recess’s wall: the same where the cone clears it, else the usual levels', () => {
    const recess = { clearance: 5, height: 3 }
    const o = op(SLOT, 'inside', { recess } as Partial<EdgeChamferOperation>)
    expect(flankPositions(o, QUARTER, 0.7)).toBeDefined()
    const tp = generate(o, QUARTER, { tipOffset: 0.7 })
    expectBySide(follow(region(SLOT, 'inside'), [[tp, QUARTER]]))
    // no position's body reaches the wall
    for (const r of edgeChamferPasses(o, QUARTER, 0.7).flat())
      expect(QUARTER.diameter / 2 - r.offset).toBeLessThanOrEqual(recess.clearance)
    // a wall the widest part would meet with the cone on the bevel at the face
    const near = { ...o, recess: { ...recess, clearance: 3.6 } } as EdgeChamferOperation
    expect(flankPositions(near, QUARTER, 0.7)).toBeUndefined()
  })

  it('keeps the usual levels without a tip offset, and where the roughing left more', () => {
    const o = op(SLOT, 'inside')
    const usual = edgeChamferPasses(o, SHORT)
    expect(usual).toHaveLength(3)
    expect(edgeChamferPasses(o, SHORT, 0, { leave: 0.2 })).toEqual(usual)
    // a roughing without the floor the widest part needs: the bottom level's point only is in air
    const coarse: BevelRough = { stepdown: 3, stepover: 2.4, leave: 0.2 }
    const depths = (tp: Toolpath) =>
      new Set(
        tp.passes.flatMap((p) =>
          p.moves.flatMap((m) => ('to' in m && m.to[2] < 0 ? [m.to[2].toFixed(2)] : [])),
        ),
      )
    const tp = generate(o, SHORT, { roughed: { ...coarse, diameter: 6.22 }, tipOffset: 0.7 })
    expect([...depths(tp)]).toEqual(['-1.21', '-2.41', '-4.32'])
  })

  it('a terrace at every floor asked, the steps between at most the stepdown', () => {
    const o = op(SLOT, 'inside')
    const rough = terraces(o, SHORT, 0.7)
    const z = bevelRoughPasses(o, FLAT.diameter / 2, rough).map((l) => l[0]!.depth)
    expect(rough.floors).toHaveLength(1)
    expect(z.some((d) => Math.abs(d - rough.floors![0]!) < 1e-9)).toBe(true)
    for (const [i, d] of z.entries()) expect(d - (z[i - 1] ?? 0)).toBeLessThanOrEqual(0.622 + 1e-9)
  })
})

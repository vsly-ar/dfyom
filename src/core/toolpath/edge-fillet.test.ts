// @module-tag heavy
// EB6 fillet toolpaths: a corner rounding end mill's one ring (pilot on the wall, R deep), a ball
// end mill's constant-Z rings within the scallop, the DF601 terraces on the round, the refusals
// (wrong tool type, radius off by more than 0.02 mm), the fit rules and the library tool type.
// Heightmaps: the round on a pocket's rim within tolerance after each tool.
// Doc: docs/plans/proposal-edge-finishes.md#implementation-eb6
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { numberRegion } from '../geometry/2d/place'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { regionLoops, type Region } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import { roundedRectLoop } from '../geometry/testing/shape-regions'
import { chamferFit } from '../geometry/tool-fit'
import { flatEndMillValues, len } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import type { ToolpathTool } from './model'
import {
  bevelRoughPasses,
  FILLET_SCALLOP,
  filletBallPasses,
  filletRoundingPasses,
  generateEdgeChamfer,
  type EdgeChamferInput,
  type EdgeChamferOperation,
} from './edge-chamfer'
import { GeneratorRequestSchema } from './request'
import {
  ballEndMill,
  chamferMill,
  cornerRoundingMill,
  endMill,
  HEIGHTS,
  RATES,
} from './testing/fixtures'
import { Heightmap } from './testing/oracles'

const port = nodeRegion2d()
const stock = { length: 70, width: 50, thickness: 20 }
const R = 2

/** A 44 × 30 R4 pocket at (13..57, 10..40), 6 deep: its rim rounded R 2. */
const POCKET: Region = numberRegion({
  pieces: [{ outer: roundedRectLoop(13, 10, 57, 40, 4), holes: [] }],
})

const op = (radius = R): EdgeChamferOperation => ({
  kind: 'chamfer',
  id: 'chamfer1',
  onZ: 0,
  edgeOf: 'pocket1',
  edge: {
    shape: { center: [0, 0], contour: { kind: 'region', region: POCKET } },
    side: 'inside',
    depth: 6,
  },
  width: radius,
  angle: 90,
  radius,
})

const input = (
  tool: ToolpathTool,
  strategy: Partial<EdgeChamferInput['strategy']> = {},
): EdgeChamferInput => ({
  planOperationId: 'op-chamfer1',
  tool,
  cutting: { spindleSpeed: 16000, feedRate: 800, plungeRate: 200 },
  heights: HEIGHTS,
  stock,
  operation: op(),
  strategy: { direction: 'climb', ...strategy },
  maxFeedRate: RATES,
})

/** The round's depth at `s` from the edge into the material. */
const roundDepth = (s: number) => (s >= R ? 0 : R - Math.sqrt(R * R - (R - s) ** 2))

/** The largest error against the round, in the material within 3 mm of the rim (past 0.25 mm). */
function roundError(tool: ToolpathTool, tp: ReturnType<typeof generateEdgeChamfer>): number {
  // coarse enough to stay quick (a ball's many rings), fine enough for 0.03 mm on the round
  const map = new Heightmap(stock.length, stock.width, 0.1)
  map.sweep(tool, tp.unwrap(), 0.1)
  const loops = regionLoops(POCKET)
  let worst = 0
  for (let j = 0; j < map.ny; j++)
    for (let i = 0; i < map.nx; i++) {
      const p: Vec2 = map.center(i, j)
      if (port.contains(POCKET, p)) continue
      const s = port.distance(loops, p)!.distance
      if (s < 0.25 || s > 3) continue
      worst = Math.max(worst, Math.abs(map.z[j * map.nx + i]! + roundDepth(s)))
    }
  return worst
}

describe('fillet passes (EB6)', () => {
  it('a corner rounding end mill: one ring, the pilot on the wall, R deep', () => {
    expect(filletRoundingPasses(2, 6)).toEqual([[{ offset: 3, depth: 2, bevel: true }]])
  })

  it('a ball end mill: rings on the offset arc, down to the wall, within the scallop', () => {
    const rb = 3
    const levels = filletBallPasses(R, rb, FILLET_SCALLOP)
    expect(levels.length).toBeGreaterThan(3)
    const last = levels.at(-1)![0]!
    // the last ring (θ = π/2): the ball against the wall, its tip R + rb deep
    expect(last.offset).toBeCloseTo(rb, 9)
    expect(last.depth).toBeCloseTo(R + rb, 9)
    // between two rings the ball centres are Δθ apart on the arc ρ = R + rb: scallop ≤ h
    const rho = R + rb
    const step = Math.PI / 2 / levels.length
    const cusp = rho * Math.cos(step / 2) - Math.sqrt(rb * rb - (rho * Math.sin(step / 2)) ** 2)
    expect(cusp - R).toBeLessThanOrEqual(FILLET_SCALLOP + 1e-9)
    // a floor 2 mm below the face stops the rings there
    expect(filletBallPasses(R, rb, FILLET_SCALLOP, 2).every((l) => l[0]!.depth <= 2)).toBe(true)
  })

  it('DF601 terraces follow the round, the leave kept off it', () => {
    const levels = bevelRoughPasses({ width: 4, angle: 90, radius: 4 }, 3, {
      stepdown: 1,
      stepover: 2.4,
      leave: 0.2,
    })
    expect(levels.length).toBeGreaterThan(1)
    for (const l of levels) {
      const z = l[0]!.depth
      const reach = 4 - Math.sqrt(4.2 ** 2 - (4 - z) ** 2)
      expect(l.at(-1)!.offset).toBeCloseTo(3 - reach, 9)
    }
  })
})

describe('generateEdgeChamfer with a fillet (EB6)', () => {
  it('the corner rounding end mill leaves the round within 0.02 mm', () => {
    const tool = cornerRoundingMill(12, R, 6)
    const tp = generateEdgeChamfer(input(tool), port)
    expect(roundError(tool, tp)).toBeLessThan(0.03)
  })

  it('a ball end mill leaves the round within its scallop', () => {
    const tool = ballEndMill(6)
    const tp = generateEdgeChamfer(input(tool), port)
    expect(roundError(tool, tp)).toBeLessThan(FILLET_SCALLOP + 0.03)
  })

  it('refuses a chamfer mill, a flat end mill and a corner rounding end mill of another radius', () => {
    const rules = (t: ToolpathTool) =>
      generateEdgeChamfer(input(t), port)
        .unwrapErr()
        .issues.map((x) => x.rule)
    expect(rules(chamferMill(12, 90))).toContain('toolType')
    expect(rules(endMill(6))).toContain('toolType')
    expect(rules(cornerRoundingMill(12, 2.5, 6))).toContain('radius')
    expect(generateEdgeChamfer(input(cornerRoundingMill(12, 2.015, 6)), port).isOk()).toBe(true)
  })

  it('goes through the request schema (radius and scallop kept)', () => {
    const i = input(ballEndMill(6), { scallop: 0.05 })
    const parsed = GeneratorRequestSchema.parse({ kind: 'edgeChamfer', inputs: [i] })
    expect(parsed).toEqual({ kind: 'edgeChamfer', inputs: [i] })
  })
})

describe('fillet tool fit and the corner rounding end mill (EB6)', () => {
  const fillet = { width: 2, angle: 90, radius: 2 }
  it('a corner rounding end mill of the radius (± 0.02), any ball; not a chamfer mill', () => {
    const cr = (r: number) => ({
      type: 'cornerRoundingMill' as const,
      diameter: 12,
      cornerRadius: r,
    })
    expect(chamferFit(cr(2), fillet)).toBeUndefined()
    expect(chamferFit(cr(2.02), fillet)).toBeUndefined()
    expect(chamferFit(cr(2.5), fillet)?.rule).toBe('radius')
    expect(chamferFit({ type: 'ballEndMill', diameter: 6 }, fillet)).toBeUndefined()
    expect(chamferFit({ type: 'chamferMill', diameter: 12, angle: 90 }, fillet)?.rule).toBe('type')
  })

  const load = (raw: unknown) =>
    parseWith(ToolValuesDtoSchema, raw, 'test').andThen((dto) => Tool.fromDTO(dto))
  const rounding = () => ({
    ...flatEndMillValues(),
    name: 'Round-over R2',
    type: 'cornerRoundingMill',
    diameter: len('12'),
    cornerRadius: len('2'),
    tipDiameter: len('6'),
  })

  it('a corner rounding end mill: radius required and within DC, pilot stored, round-trips', () => {
    const t = expectOk(load(rounding()))
    expect(t.type).toBe('cornerRoundingMill')
    expect(t.tipDiameterMm).toBe(6)
    expect(t.toDTO()).toEqual(rounding())
    const issues = (raw: unknown) =>
      expectErrCode(load(raw), 'model.invariant').issues.map((i) => [i.path.join('.'), i.rule])
    expect(issues({ ...rounding(), cornerRadius: undefined })).toEqual([
      ['cornerRadius', 'required'],
    ])
    expect(issues({ ...rounding(), cornerRadius: len('3.5') })).toEqual([['cornerRadius', 'range']])
  })
})

// @module-tag heavy
// The edge chamfer generator (edge-chamfers.md E1): one ring per loop of the edge's air region
// (the rim and each island), at the bevel's tip Z, swept over a heightmap with the cone tip and
// compared with the bevel (no gouge past it, nothing left on it); path rules, refusals, the
// request round trip and a golden file. Doc: docs/modes/edge-chamfers.md#implementation-e1
import { describe, expect, it } from 'vitest'
import { numberRegion } from '../geometry/2d/place'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { line, regionLoops, type Region } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import { Ok } from '../../shared/result'
import { circleLoop, roundedRectLoop } from '../geometry/testing/shape-regions'
import type { Toolpath, ToolpathTool } from './model'
import {
  DRAPE_STEP,
  drapePasses,
  edgeChamferPasses,
  edgeChamferTipZ,
  generateEdgeChamfer,
  NearestStarts,
  bevelRoughPasses,
  terracesBesideAsCut,
  withoutAsCut,
  type EdgeChamferInput,
  type EdgeChamferOperation,
} from './edge-chamfer'
import { asCutLevel } from './chamfer'
import { tipOffsetOf } from '../geometry/chamfer-recess'
import { openingRadius } from '../plan/tip-room'
import { generateRequest, GeneratorRequestSchema } from './request'
import { chamferMill, HEIGHTS, RATES } from './testing/fixtures'
import { Heightmap, samples, steps } from './testing/oracles'
import { reachSurface, toolProfile } from './tool-profile'
import { expectToolpathGolden } from './testing/golden'
import { violations } from './testing/rules'

const port = nodeRegion2d()
const stock = { length: 60, width: 40, thickness: 10 }

/** A 40 × 24 R3 pocket at (10..50, 8..32) with a Ø 8 island at its centre. */
const AIR: Region = numberRegion({
  pieces: [{ outer: roundedRectLoop(10, 8, 50, 32, 3), holes: [circleLoop([30, 20], 4, false)] }],
})

const op = (over: Partial<EdgeChamferOperation> = {}): EdgeChamferOperation => ({
  kind: 'chamfer',
  id: 'chamfer1',
  onZ: 0,
  edgeOf: 'pocket1',
  edge: { shape: { center: [0, 0], contour: { kind: 'region', region: AIR } }, side: 'inside' },
  width: 1,
  angle: 90,
  ...over,
})

const input = (
  tool: ToolpathTool = chamferMill(6, 90, 0),
  over: Partial<EdgeChamferOperation> = {},
  direction: 'climb' | 'conventional' = 'climb',
): EdgeChamferInput => ({
  planOperationId: 'op-chamfer1',
  tool,
  cutting: { spindleSpeed: 16000, feedRate: 800, plungeRate: 200 },
  heights: HEIGHTS,
  stock,
  operation: op(over),
  strategy: { direction },
  maxFeedRate: RATES,
})

const edgeDistance = (p: Vec2, air: Region = AIR): number =>
  port.distance(regionLoops(air), p)!.distance

/**
 * The heightmap after the toolpath vs the bevel: depth below the face = (w − d) / tan(α/2).
 * `air`: the edge's air (default `AIR`); `clean` false returns the surface's faults instead.
 */
function checkSurface(i: EdgeChamferInput, tol: number, air: Region = AIR, clean = true): string[] {
  const o = i.operation
  const tp = generateEdgeChamfer(i, port).unwrap()
  // DF886: the tip offset's ring runs that much·tan(α/2) further into the air, that much deeper
  const drop = i.strategy.tipOffset ?? 0
  const tipR = (i.tool.tipDiameter ?? 0) / 2 + drop * Math.tan((o.angle * Math.PI) / 360)
  const broken = violations(tp, {
    feedRate: i.cutting.feedRate,
    plungeRate: i.cutting.plungeRate,
    verticalAtMostPlunge: true,
    retractZ: o.onZ + i.heights.retractHeight,
    clearanceZ: i.heights.clearanceHeight,
    targetZ: edgeChamferTipZ(o) - drop,
    // the tip stays in the air, a tip radius from the edge
    contains: (p) =>
      p[2] > o.onZ ||
      (port.contains(air, [p[0], p[1]]) && edgeDistance([p[0], p[1]], air) >= tipR - 1e-6),
  })
  if (clean) expect(broken).toEqual([])
  const map = new Heightmap(stock.length, stock.width, 0.08)
  map.z.fill(o.onZ)
  map.sweep(i.tool, tp, 0.04)
  const tan = Math.tan((o.angle * Math.PI) / 360)
  const wrong: string[] = []
  for (let a = 0; a < map.nx; a++)
    for (let b = 0; b < map.ny; b++) {
      const [x, y] = map.center(a, b)
      if (port.contains(air, [x, y])) continue
      const d = edgeDistance([x, y], air)
      const h = map.z[b * map.nx + a]!
      const bevel = d >= o.width ? o.onZ : o.onZ - (o.width - d) / tan
      if (h < bevel - 1e-6) wrong.push(`gouge at ${x},${y}: ${h} < ${bevel}`)
      if (h > bevel + tol) wrong.push(`left at ${x},${y}: ${h} > ${bevel}`)
    }
  if (clean) expect(wrong.slice(0, 3)).toEqual([])
  return wrong
}

describe('generateEdgeChamfer', () => {
  it('a pointed 90° bit: the rim and the island, the bevel within a cell', () => {
    checkSurface(input(), 0.12)
  })

  it('a 60° bit with a 0.4 tip, conventional', () => {
    checkSurface(input(chamferMill(8, 60, 0.4), { angle: 60, width: 0.8 }, 'conventional'), 0.2)
  })

  it('DF886: a tip offset keeps the bevel, runs 0.5 deeper and 0.5·tan(α/2) further into the air', () => {
    const tipped = { ...input(), strategy: { direction: 'climb' as const, tipOffset: 0.5 } }
    checkSurface(tipped, 0.12)
    const v60 = input(chamferMill(8, 60, 0.4), { angle: 60, width: 0.8 })
    checkSurface({ ...v60, strategy: { direction: 'climb', tipOffset: 0.3 } }, 0.2)
    const lowest = (i: EdgeChamferInput) =>
      Math.min(
        ...generateEdgeChamfer(i, port)
          .unwrap()
          .passes.flatMap((p) => p.moves.flatMap((m) => ('to' in m ? [m.to[2]] : []))),
      )
    expect(lowest(input())).toBeCloseTo(-1, 9)
    expect(lowest(tipped)).toBeCloseTo(-1.5, 9)
  })

  it('DF886: across a narrow slot the far side runs parallel to the other bevel; too far, it fails', () => {
    // a 3 mm slot with R1.5 ends, both sides bevelled 1 × 45° (one loop): o = 0.5 keeps the bevel
    const slot = (width: number): Region =>
      numberRegion({
        pieces: [
          {
            outer: roundedRectLoop(10, 20 - width / 2, 50, 20 + width / 2, width / 2),
            holes: [],
          },
        ],
      })
    const inSlot = (width: number, tipOffset: number): EdgeChamferInput => {
      const i = input(chamferMill(6, 90, 0), {
        edge: {
          shape: { center: [0, 0], contour: { kind: 'region', region: slot(width) } },
          side: 'inside',
        },
      })
      return { ...i, strategy: { direction: 'climb', tipOffset } }
    }
    checkSurface(inSlot(3, 0.5), 0.12, slot(3))
    // a 0.8 mm slot: its opening radius 0.4 leaves o · tan 45° ≤ 0.4 − 0.1
    const narrow = openingRadius(port, slot(0.8))
    expect(narrow).toBeCloseTo(0.4, 2)
    const used = tipOffsetOf({ width: 1, angle: 90 }, chamferMill(6, 90, 0), 0.5, {
      air: 10,
      narrow,
    })
    expect(used.limit).toBe('narrow')
    expect(used.offset).toBeCloseTo(0.3, 2)
    checkSurface(inSlot(0.8, used.offset), 0.12, slot(0.8))
    // the 0.5 asked would not fit across: the ring is lost and the bevel left uncut
    expect(checkSurface(inSlot(0.8, 0.5), 0.12, slot(0.8), false).length).toBeGreaterThan(0)
  })

  it('DF886: in levels only the last ring (on the edge) moves', () => {
    const plain = edgeChamferPasses({ width: 3.5, angle: 90 }, { diameter: 6, tipDiameter: 0 })
    const tipped = edgeChamferPasses(
      { width: 3.5, angle: 90 },
      { diameter: 6, tipDiameter: 0 },
      0.4,
    )
    expect(tipped.slice(0, -1)).toEqual(plain.slice(0, -1))
    expect(plain.at(-1)).toHaveLength(1)
    expect(plain.at(-1)![0]!.depth).toBeCloseTo(3.5, 9)
    expect(tipped.at(-1)![0]!.offset).toBeCloseTo(0.4, 9)
    expect(tipped.at(-1)![0]!.depth).toBeCloseTo(3.9, 9)
    // the one ring of a narrow bevel moves along the bevel's line
    const one = edgeChamferPasses({ width: 1, angle: 60 }, { diameter: 6, tipDiameter: 0.2 }, 0.5)
    expect(one[0]![0]!.offset).toBeCloseTo(0.1 + 0.5 * Math.tan(Math.PI / 6), 9)
    expect(one[0]![0]!.depth).toBeCloseTo(1 / Math.tan(Math.PI / 6) + 0.5, 9)
    expect(one[0]![0]!.drop).toBeCloseTo(0.5, 9)
  })

  it('one ring per loop, one finish pass, at tip Z = face − w / tan(α/2)', () => {
    const tp = generateEdgeChamfer(input(), port).unwrap()
    expect(tp.passes.map((p) => p.kind)).toEqual(['finish'])
    const moves = tp.passes[0]!.moves
    const plunges = moves.flatMap((m, k) =>
      m.kind === 'line' && moves[k - 1]?.kind === 'rapid' ? [m.to[2]] : [],
    )
    expect(plunges).toHaveLength(2)
    for (const z of plunges) expect(z).toBeCloseTo(-1, 9)
  })

  it('refuses a drill, a wrong angle and a tool without a cutting edge', () => {
    const rules = (i: EdgeChamferInput) =>
      generateEdgeChamfer(i, port)
        .unwrapErr()
        .issues.map((x) => x.rule)
    expect(rules(input({ ...chamferMill(6), type: 'drill' }))).toContain('toolType')
    expect(rules(input(chamferMill(6, 60)))).toContain('angle')
    // E4a: a bevel wider than the cutting edge is cut in levels; no cutting edge at all is refused
    expect(rules(input(chamferMill(6, 90, 6)))).toContain('slant')
    expect(generateEdgeChamfer(input(chamferMill(6, 90, 0), { width: 3.5 }), port).isOk()).toBe(
      true,
    )
  })

  it('goes through the request schema and the generator switch', () => {
    const request = GeneratorRequestSchema.parse({ kind: 'edgeChamfer', inputs: [input()] })
    expect(generateRequest(request, undefined, () => Ok(port)).unwrap().passes).toHaveLength(1)
  })

  it('golden: a pocket with an island, 1 × 45°', async () => {
    await expectToolpathGolden(
      generateEdgeChamfer(input(), port).unwrap(),
      '__golden__/edge-chamfer-island.txt',
    )
  })
})

// ── E2: outside edges (docs/modes/edge-chamfers.md#implementation-e2) ─────────────────────────

/** A 30 × 20 R2 part at (15..45, 10..30), profiled outside. */
const PART: Region = numberRegion({
  pieces: [{ outer: roundedRectLoop(15, 10, 45, 30, 2), holes: [] }],
})

const outside = (
  over: Partial<EdgeChamferOperation['edge']> = {},
): Partial<EdgeChamferOperation> => ({
  edgeOf: 'profile1',
  edge: {
    shape: { center: [0, 0], contour: { kind: 'region', region: PART } },
    side: 'outside',
    ...over,
  },
})

const partDistance = (p: Vec2): number => port.distance(regionLoops(PART), p)!.distance

/** The cut points (feed moves) of a toolpath. */
const cutPoints = (i: EdgeChamferInput) =>
  generateEdgeChamfer(i, port)
    .unwrap()
    .passes.flatMap((p) => p.moves.filter((m) => m.kind === 'line' || m.kind === 'arc'))

describe('generateEdgeChamfer (E2, outside edges)', () => {
  it('the bevel round the part, the tip in the air, within a cell of the heightmap', () => {
    const i = input(chamferMill(6, 90, 0.2), { ...outside(), width: 1.2 })
    const o = i.operation
    const tp = generateEdgeChamfer(i, port).unwrap()
    expect(
      violations(tp, {
        feedRate: i.cutting.feedRate,
        plungeRate: i.cutting.plungeRate,
        verticalAtMostPlunge: true,
        retractZ: o.onZ + i.heights.retractHeight,
        clearanceZ: i.heights.clearanceHeight,
        targetZ: edgeChamferTipZ(o),
        contains: (p) =>
          p[2] > o.onZ ||
          (!port.contains(PART, [p[0], p[1]]) && partDistance([p[0], p[1]]) >= 0.1 - 1e-6),
      }),
    ).toEqual([])
    const map = new Heightmap(stock.length, stock.width, 0.08)
    map.z.fill(o.onZ)
    map.sweep(i.tool, tp, 0.04)
    const wrong: string[] = []
    for (let a = 0; a < map.nx; a++)
      for (let b = 0; b < map.ny; b++) {
        const [x, y] = map.center(a, b)
        if (!port.contains(PART, [x, y])) continue
        const d = partDistance([x, y])
        const h = map.z[b * map.nx + a]!
        const bevel = d >= o.width ? o.onZ : o.onZ - (o.width - d)
        if (h < bevel - 1e-6) wrong.push(`gouge at ${x},${y}: ${h} < ${bevel}`)
        if (h > bevel + 0.12) wrong.push(`left at ${x},${y}: ${h} > ${bevel}`)
      }
    expect(wrong.slice(0, 3)).toEqual([])
  })

  it('climb runs clockwise round the part, conventional counter-clockwise', () => {
    const turn = (direction: 'climb' | 'conventional') => {
      const pts = cutPoints(input(undefined, outside(), direction))
        .slice(1)
        .map((m) => m.to)
      let a = 0
      for (let k = 0; k < pts.length; k++) {
        const p = pts[k]!
        const q = pts[(k + 1) % pts.length]!
        a += p[0] * q[1] - q[0] * p[1]
      }
      return Math.sign(a)
    }
    expect(turn('climb')).toBe(-1)
    expect(turn('conventional')).toBe(1)
  })

  it('a split piece (`within`): open runs along the real edges only, past the cell by the reach', () => {
    const i = input(chamferMill(6, 90, 0), outside({ within: { min: [0, 0], max: [30, 40] } }))
    const tp = generateEdgeChamfer(i, port).unwrap()
    const moves = tp.passes[0]!.moves
    // one open run: the front, the left edge and the back up to x = 30 + reach (one plunge)
    const plunges = moves.filter((m, k) => m.kind === 'line' && moves[k - 1]?.kind === 'rapid')
    expect(plunges).toHaveLength(1)
    const xs = moves.flatMap((m) => (m.kind === 'line' || m.kind === 'arc' ? [m.to[0]] : []))
    expect(Math.max(...xs)).toBeCloseTo(30 + 1, 6)
    // a pointed tip runs on the part's left edge itself
    expect(Math.min(...xs)).toBeCloseTo(15, 6)
  })

  it('golden: a part outline, 1 × 45°, climb', async () => {
    await expectToolpathGolden(
      generateEdgeChamfer(input(undefined, outside()), port).unwrap(),
      '__golden__/edge-chamfer-outside.txt',
    )
  })
})

// ── E4a: several passes, corner lift, chosen loops (docs/modes/edge-chamfers.md#implementation-e4a)

/** A sharp 40 × 24 pocket at (10..50, 8..32) with a Ø 8 island at its centre. */
const SHARP: Region = numberRegion({
  pieces: [
    {
      outer: {
        elements: [
          line([10, 8], [50, 8]),
          line([50, 8], [50, 32]),
          line([50, 32], [10, 32]),
          line([10, 32], [10, 8]),
        ],
      },
      holes: [circleLoop([30, 20], 4, false)],
    },
  ],
})

const sharp = (
  over: Partial<EdgeChamferOperation['edge']> = {},
): Partial<EdgeChamferOperation> => ({
  edge: {
    shape: { center: [0, 0], contour: { kind: 'region', region: SHARP } },
    side: 'inside',
    ...over,
  },
})

/** Material beyond the rim: its distance outside the rectangle, Euclidean or (mitre) Chebyshev. */
function rimDistance(p: Vec2, mitre: boolean): number {
  const dx = Math.max(0, 10 - p[0], p[0] - 50)
  const dy = Math.max(0, 8 - p[1], p[1] - 32)
  return mitre ? Math.max(dx, dy) : Math.hypot(dx, dy)
}

/**
 * The heightmap after `tp` (tip and cone, no shank) against a bevel given by the material
 * distance `d` of a cell (undefined = air or not checked): gouges and material left over `tol`.
 * With `shank`, also every cell under the tool above its cutting edge (the shank would rub it).
 */
function bevelErrors(
  i: EdgeChamferInput,
  tp: Toolpath,
  d: (p: Vec2) => number | undefined,
  tol: number,
): string[] {
  const o = i.operation
  const map = new Heightmap(stock.length, stock.width, 0.08)
  map.z.fill(o.onZ)
  const tan = Math.tan((o.angle * Math.PI) / 360)
  const R = i.tool.diameter / 2
  const edge = (i.tool.diameter - (i.tool.tipDiameter ?? 0)) / 2 / tan
  const wrong: string[] = []
  // The shank check and the stamp in one pass over the cells under the tool, row by row and
  // without an array per cell: the same numbers as `map.center` and `map.stamp`
  // (this oracle was the whole test time; docs/conventions/testing.md#load-stable-tests).
  const { cell, nx, z } = map
  const shankReach = R - cell
  const surface = reachSurface(toolProfile(i.tool))
  for (const s of steps(tp)) {
    if (s.move.kind === 'rapid') continue
    for (const p of samples(s, 0.04)) {
      const a0 = Math.max(0, Math.floor((p[0] - R) / cell))
      const a1 = Math.min(nx - 1, Math.ceil((p[0] + R) / cell))
      const b0 = Math.max(0, Math.floor((p[1] - R) / cell))
      const b1 = Math.min(map.ny - 1, Math.ceil((p[1] + R) / cell))
      const rub = p[2] + edge + 0.05
      for (let b = b0; b <= b1; b++) {
        const y = (b + 0.5) * cell
        const dy2 = (y - p[1]) ** 2
        const row = b * nx
        for (let a = a0; a <= a1; a++) {
          const x = (a + 0.5) * cell
          const rho = Math.sqrt((x - p[0]) ** 2 + dy2)
          // the shank: nothing above the cutting edge within DC (before this sample cuts)
          if (rho <= shankReach && z[row + a]! > rub && wrong.length < 3)
            wrong.push(`shank at ${x},${y} over ${p.join(',')}`)
          const h = p[2] + surface(rho)
          if (h < z[row + a]!) z[row + a] = h
        }
      }
    }
  }
  for (let a = 0; a < map.nx; a++)
    for (let b = 0; b < map.ny; b++) {
      const [x, y] = map.center(a, b)
      const dist = d([x, y])
      if (dist === undefined) continue
      const h = map.z[b * map.nx + a]!
      const bevel = dist >= o.width ? o.onZ : o.onZ - (o.width - dist) / tan
      if (h < bevel - 1e-6) wrong.push(`gouge at ${x},${y}: ${h} < ${bevel}`)
      if (h > bevel + tol) wrong.push(`left at ${x},${y}: ${h} > ${bevel}`)
    }
  return wrong.slice(0, 3)
}

describe('generateEdgeChamfer (E4a)', () => {
  it('edgeChamferPasses: one ring when the cutting edge covers the bevel, else levels', () => {
    const r3 = (x: number) => Math.round(x * 1e9) / 1e9 + 0
    const view = (ls: ReturnType<typeof edgeChamferPasses>) =>
      ls.map((l) => l.map((r) => [r3(r.offset), r3(r.depth), r.bevel]))
    expect(view(edgeChamferPasses({ width: 3, angle: 90 }, { diameter: 6 }))).toEqual([
      [[0, 3, true]],
    ])
    // c = 2, cusp 1, Δ = 1: three levels, each from the edge out to the bevel ring; the rings close
    // enough that their cusps leave the body of the next level room (DF1343)
    expect(view(edgeChamferPasses({ width: 3, angle: 90 }, { diameter: 4 }))).toEqual([
      [
        [0, 1, false],
        [-1, 1, false],
        [-2, 1, true],
      ],
      [
        [0, 2, false],
        [-1, 2, true],
      ],
      [[0, 3, true]],
    ])
    // a tip: the edge ring dt/2 in the air, the last level the E1 ring
    const tipped = edgeChamferPasses({ width: 2, angle: 90 }, { diameter: 3, tipDiameter: 0.4 })
    expect(view([tipped.at(-1)!])).toEqual([[[0.2, 2, true]]])
    for (const l of tipped) {
      expect(l[0]!.offset).toBe(0.2)
      for (let j = 1; j < l.length; j++)
        expect(l[j - 1]!.offset - l[j]!.offset).toBeLessThanOrEqual(1.3 + 1e-9)
    }
    expect(edgeChamferPasses({ width: 1, angle: 90 }, { diameter: 2, tipDiameter: 2 })).toEqual([])
  })

  it('a 3 mm bevel with a Ø 4 V-bit: three levels, rough and finish, the bevel exact, no shank rub', () => {
    const i = input(chamferMill(4, 90, 0), { width: 3 })
    const tp = generateEdgeChamfer(i, port).unwrap()
    // per level the edge ring (rough), then the bevel ring (finish); the last level one ring
    expect(tp.passes.map((p) => p.kind)).toEqual(['rough', 'finish', 'rough', 'finish'])
    const zs = tp.passes.flatMap((p) => p.moves.map((m) => (m.kind === 'drill' ? 0 : m.to[2])))
    expect(Math.min(...zs)).toBeCloseTo(-3, 9)
    const d = (p: Vec2) => (port.contains(AIR, p) ? undefined : edgeDistance(p))
    expect(bevelErrors(i, tp, d, 0.15)).toEqual([])
  })

  it('a tipped 60° bit in levels, conventional: the bevel exact, no shank rub', () => {
    const i = input(chamferMill(3, 60, 0.4), { angle: 60, width: 1.6 }, 'conventional')
    const tp = generateEdgeChamfer(i, port).unwrap()
    const d = (p: Vec2) => (port.contains(AIR, p) ? undefined : edgeDistance(p))
    expect(bevelErrors(i, tp, d, 0.2)).toEqual([])
  })

  it('corner lift: the sharp corners meet in a mitre; without it the cone stays', () => {
    const rim = (p: Vec2) =>
      Math.hypot(p[0] - 30, p[1] - 20) < 4 + 1.2 || port.contains(SHARP, p)
        ? undefined
        : rimDistance(p, true)
    const lifted = input(chamferMill(6, 90, 0), { ...sharp(), cornerLift: true })
    const tp = generateEdgeChamfer(lifted, port).unwrap()
    expect(bevelErrors(lifted, tp, rim, 0.12)).toEqual([])
    // four lifts up to the face on the rim, none round the island
    const tops = tp.passes.flatMap((p) =>
      p.moves.flatMap((m) => (m.kind === 'line' && m.to[2] === 0 ? [m] : [])),
    )
    expect(tops).toHaveLength(4)
    expect(tops.map((m) => m.to.slice(0, 2))).toContainEqual([9, 7])
    const plain = input(chamferMill(6, 90, 0), sharp())
    const left = bevelErrors(plain, generateEdgeChamfer(plain, port).unwrap(), rim, 0.12)
    expect(left.some((e) => e.startsWith('left'))).toBe(true)
  })

  it('corner lift in levels with a tip: the mitre exact, no shank rub', () => {
    const i = input(chamferMill(3, 90, 0.4), { ...sharp(), width: 2, cornerLift: true })
    const tp = generateEdgeChamfer(i, port).unwrap()
    const rim = (p: Vec2) =>
      Math.hypot(p[0] - 30, p[1] - 20) < 4 + 2.5 || port.contains(SHARP, p)
        ? undefined
        : rimDistance(p, true)
    expect(bevelErrors(i, tp, rim, 0.15)).toEqual([])
  })

  it('chosen loops: the rim only leaves the island sharp, the island only the rim', () => {
    const island = (p: Vec2) => Math.hypot(p[0] - 30, p[1] - 20) <= 4
    const rimOnly = input(chamferMill(6, 90, 0), sharp({ loops: [0] }))
    const tp = generateEdgeChamfer(rimOnly, port).unwrap()
    const map = new Heightmap(stock.length, stock.width, 0.08)
    map.sweep(rimOnly.tool, tp, 0.04)
    let islandCut = 0
    for (let a = 0; a < map.nx; a++)
      for (let b = 0; b < map.ny; b++)
        if (island(map.center(a, b)) && map.z[b * map.nx + a]! < -1e-9) islandCut++
    expect(islandCut).toBe(0)
    expect(
      bevelErrors(
        rimOnly,
        tp,
        (p) => (port.contains(SHARP, p) || island(p) ? undefined : rimDistance(p, false)),
        0.12,
      ),
    ).toEqual([])
    const islandOnly = generateEdgeChamfer(
      input(chamferMill(6, 90, 0), sharp({ loops: [1] })),
      port,
    )
    const xs = islandOnly
      .unwrap()
      .passes.flatMap((p) => p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to[0]])))
    expect(Math.min(...xs)).toBeGreaterThan(25)
    expect(Math.max(...xs)).toBeLessThan(35)
  })

  it('golden: several passes, corner lift, the rim of a pocket with an island', async () => {
    const i = input(chamferMill(4, 90, 0), { ...sharp({ loops: [0] }), width: 3, cornerLift: true })
    await expectToolpathGolden(
      generateEdgeChamfer(i, port).unwrap(),
      '__golden__/edge-chamfer-passes.txt',
    )
  })
})

// ── E4b: bottom edges, the step-in (docs/modes/edge-chamfers.md#implementation-e4b) ───────────

describe('generateEdgeChamfer (E4b)', () => {
  /** Plunges: feed moves straight down from a rapid. */
  const plunges = (tp: Toolpath) =>
    tp.passes.flatMap((p) =>
      p.moves.flatMap((m, k) => {
        const prev = p.moves[k - 1]
        if (m.kind !== 'line' || prev?.kind !== 'rapid') return []
        return m.to[0] === prev.to[0] && m.to[1] === prev.to[1] ? [m] : []
      }),
    )

  it('levels: every ring is entered by a plunge in the air, then a step in at depth', () => {
    for (const i of [
      input(chamferMill(4, 90, 0), { width: 3 }),
      input(chamferMill(3, 90, 0.4), { ...sharp(), width: 2, cornerLift: true }),
    ]) {
      const tp = generateEdgeChamfer(i, port).unwrap()
      const air = (i.operation.edge.shape.contour as { region: Region }).region
      const r0 = (i.tool.tipDiameter ?? 0) / 2
      const ps = plunges(tp)
      expect(ps.length).toBeGreaterThan(2)
      for (const m of ps) {
        const p: Vec2 = [m.to[0], m.to[1]]
        expect(port.contains(air, p), p.join(',')).toBe(true)
        expect(port.distance(regionLoops(air), p)!.distance).toBeGreaterThan(r0 - 1e-6)
      }
    }
  })

  it('tabs: the rings lift over each tab, open runs plunged beside it', () => {
    const tabs = [
      { at: [30, 10] as const, width: 6 },
      { at: [30, 30] as const, width: 6 },
    ]
    const i = input(chamferMill(6, 90, 0.2), { ...outside({ tabs }), width: 1 })
    const tp = generateEdgeChamfer(i, port).unwrap()
    const gap = 3 + 1 + 0.1 + 1
    const cuts = tp.passes.flatMap((p) =>
      p.moves.filter((m) => m.kind === 'line' || m.kind === 'arc').map((m) => m.to),
    )
    // along the front and back walls nothing within the gap of a tab centre
    for (const p of cuts.filter((q) => q[2] < -1e-9 && q[0] > 17 && q[0] < 43))
      for (const t of tabs)
        if (Math.abs(p[1] - t.at[1]) < 1)
          expect(Math.abs(p[0] - t.at[0]), p.join(',')).toBeGreaterThan(gap - 1e-6)
    // two runs, the right half and the left half, each plunged beside a tab
    const ps = plunges(tp)
    expect(ps).toHaveLength(2)
    for (const m of ps) expect(Math.abs(Math.abs(m.to[0] - 30) - gap)).toBeLessThan(1e-6)
  })
})

describe('NearestStarts (patterns P3)', () => {
  it('takes the same nearest-neighbour order as a linear scan', () => {
    // a jittered lattice, from a tool far outside it; ties to the lower index
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
    const points: Vec2[] = []
    for (let i = 0; i < 30; i++)
      for (let j = 0; j < 20; j++) points.push([i * 4 + rnd() * 0.5, j * 3.5 + rnd() * 0.5])
    points.push([8, 7], [8, 7])
    const index = new NearestStarts(points)
    const left = points.map((_, i) => i)
    const d = (k: number, p: Vec2) => Math.hypot(points[k]![0] - p[0], points[k]![1] - p[1])
    let here: Vec2 = [-50, 200]
    for (let n = 0; n < points.length; n++) {
      let best = 0
      left.forEach((k, i) => {
        if (d(k, here) < d(left[best]!, here)) best = i
      })
      const want = left.splice(best, 1)[0]!
      expect(index.take(here)).toBe(want)
      here = points[want]!
    }
    expect(index.take(here)).toBe(-1)
  })
})

describe('a recut chamfer from its as-cut bevel (DF135 C4 follow-up)', () => {
  it('drops the rough rings whose cone lies in the old bevel, keeps every bevel ring', () => {
    const op = { onZ: 0, width: 2.5, angle: 90 }
    const all = edgeChamferPasses(op, { diameter: 6, tipDiameter: 4 })
    // 3 levels (z 0.83, 1.67, 2.5): 3, 2 and 1 rings from the air ring out to the bevel
    expect(all.map((l) => l.length)).toEqual([3, 2, 1])
    expect(withoutAsCut(all, op, undefined, 4, 90)).toBe(all)
    // the old bevel 1 mm wide (1 mm deep): only level 1's air ring (reach 0.83 mm) lies in it
    const kept = withoutAsCut(all, op, -1, 4, 90)
    expect(kept.map((l) => l.length)).toEqual([2, 2, 1])
    expect(kept.flat().filter((r) => r.bevel)).toEqual(all.flat().filter((r) => r.bevel))
    // an edit inside the old bevel keeps the bevel rings only
    expect(
      withoutAsCut(all, op, -3, 4, 90)
        .flat()
        .every((r) => r.bevel),
    ).toBe(true)
    // DF1123: a roughing's terraces of a Ø 6 end mill, 0.2 mm left: with the old bevel 1 mm wide
    // none of a 2.5 mm bevel's walls lies in it; a bevel 0.2 mm wider than the old one is within
    // what the roughing leaves, so one level stays (a recut keeps a pass)
    const rough = { stepdown: 0.5, stepover: 3, leave: 0.2 }
    const terraces = bevelRoughPasses(op, 3, rough)
    const walls = (levels: typeof terraces) => levels.map((l) => l.at(-1))
    expect(walls(terracesBesideAsCut(terraces, op, -1, 6))).toEqual(walls(terraces))
    expect(terracesBesideAsCut(terraces, op, undefined, 6)).toEqual(terraces)
    expect(terraces.length).toBeGreaterThan(2)
    expect(terracesBesideAsCut(terraces, op, -2.3, 6)).toEqual(terraces.slice(-1))
    // a contour ring goes down to the old depth, less when the tool's cone is wider
    expect(asCutLevel({ onZ: -0.5, angle: 90 }, -1.5, 90)).toBeCloseTo(-1.5, 12)
    expect(asCutLevel({ onZ: -0.5, angle: 90 }, -1.5, 90.5)).toBeGreaterThan(-1.5)
    expect(asCutLevel({ onZ: -0.5, angle: 90 }, -1.5, 89.5)).toBeCloseTo(-1.5, 12)
    expect(asCutLevel({ onZ: -0.5, angle: 90 }, undefined, 90)).toBe(-0.5)
  })
})

describe('drapePasses (DF668)', () => {
  // an edge along v at u = 0, falling 0.1 mm per mm of v
  const top = {
    chains: [
      [
        [0, 0, 0],
        [0, 10, -1],
      ] as [number, number, number][],
    ],
  }
  it('lowers every fed point by the edge height beside it; rapids stay', () => {
    const passes = drapePasses(
      [
        {
          kind: 'finish',
          moves: [
            { kind: 'rapid', to: [0, 0, 5], role: 'approach' },
            { kind: 'line', to: [0, 0, -1], feed: 100, role: 'plunge' },
            { kind: 'line', to: [0, 10, -1], feed: 300, role: 'cut' },
            { kind: 'rapid', to: [0, 10, 5], role: 'retract' },
          ],
        },
      ],
      top,
      0,
    )
    const moves = passes[0]!.moves
    expect(moves[0]).toEqual({ kind: 'rapid', to: [0, 0, 5], role: 'approach' })
    const cut = moves.filter((m) => m.kind === 'line' && m.role === 'cut')
    expect(cut).toHaveLength(Math.ceil(10 / DRAPE_STEP))
    for (const m of cut) if (m.kind === 'line') expect(m.to[2]).toBeCloseTo(-1 - 0.1 * m.to[1], 9)
    expect(moves.at(-1)).toEqual({ kind: 'rapid', to: [0, 10, 5], role: 'retract' })
  })

  it('DF714: stays above the least height, between two points too; rapids stay', () => {
    // a ridge across the way, 0.5 mm wide at its foot: no point of the 0.5 mm steps lies on it
    const least = ([, y]: readonly [number, number]) => -1 + Math.max(0, 1 - 4 * Math.abs(y - 5.25))
    const passes = drapePasses(
      [
        {
          kind: 'finish',
          moves: [
            { kind: 'rapid', to: [0, 0, 5], role: 'approach' },
            { kind: 'line', to: [0, 0, -2], feed: 100, role: 'plunge' },
            { kind: 'line', to: [0, 10, -2], feed: 300, role: 'cut' },
          ],
        },
      ],
      undefined,
      0,
      least,
    )
    const pts = passes[0]!.moves.flatMap((m) => ('to' in m ? [m.to] : []))
    expect(pts[0]).toEqual([0, 0, 5])
    expect(pts[1]![2]).toBe(-1)
    expect(Math.max(...pts.slice(1).map((p) => p[2]))).toBeCloseTo(0, 1)
    for (let i = 2; i < pts.length; i++)
      for (let t = 0; t <= 1; t += 0.1) {
        const [a, b] = [pts[i - 1]!, pts[i]!]
        const at = (k: 0 | 1 | 2) => a[k] + (b[k] - a[k]) * t
        expect(at(2)).toBeGreaterThan(least([0, at(1)]) - 0.02)
      }
  })

  it('an arc becomes chords on the arc, each draped', () => {
    const passes = drapePasses(
      [
        {
          kind: 'finish',
          moves: [
            { kind: 'rapid', to: [5, 5, -1], role: 'approach' },
            { kind: 'arc', to: [-5, 5, -1], center: [0, 5], cw: false, feed: 300, role: 'cut' },
          ],
        },
      ],
      top,
      0,
    )
    const chords = passes[0]!.moves.slice(1)
    expect(chords.length).toBeGreaterThan(20)
    for (const m of chords) {
      expect(m.kind).toBe('line')
      if (m.kind !== 'line') continue
      expect(Math.hypot(m.to[0], m.to[1] - 5)).toBeCloseTo(5, 9)
      expect(m.to[1]).toBeGreaterThanOrEqual(5 - 1e-9)
      expect(m.to[2]).toBeCloseTo(-1 - 0.1 * m.to[1], 9)
    }
  })
})

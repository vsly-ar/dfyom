/**
 * Surface maps (v0.5 RV10): interpolation, filling, the compensation's properties (segment length,
 * arcs split into helical sub-arcs with the error oracle against chords (DF220 A4), rapids above the clearance untouched, dz = 0 at the touch-off spot), the
 * refusals, and a golden of a followed engraving. Doc: docs/modes/run-surface.md
 */
import { NO_CLASS_STATS } from '../toolpath/stats'
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { arcSweep } from '../toolpath/stats'
import { endMill } from '../toolpath/testing/fixtures'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import { exportProgram } from './export'
import {
  applyHeightMap,
  arcPieces,
  filledHeights,
  HEIGHT_MAP_DEFAULTS,
  mapHeight,
  mapProgress,
  mapRange,
  maxSegmentOf,
  maxSlope,
  type HeightMap,
} from './height-map'
import { exportInput, operation, OPTS } from './post.fixture'
import { roleOfCode, type Block, type MachiningProgram, type ProgramZRef } from './program'

/** A tilted plane with a twist (bilinear-exact): h = 0.004 x − 0.002 y + 0.00002 x y. */
const surf = (x: number, y: number) => 0.004 * x - 0.002 * y + 0.00002 * x * y

function gridMap(
  cols = 4,
  rows = 3,
  spacing: readonly [number, number] = [20, 20],
  f = surf,
  over: Partial<HeightMap> = {},
): HeightMap {
  const z: number[] = []
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) z.push(f(c * spacing[0], r * spacing[1]))
  return { origin: [0, 0], spacing, cols, rows, z, workZero: [-400, -300], ...over }
}

const SPOT: ProgramZRef = { label: 'the top face', level: 0, at: [5, 5], top: true }
const TOOL = { name: '3 mm flat end mill', diameter: 3, type: 'flatEndMill' as const }

/** An engraving: a rectangle with a round end at Z −0.3, clearance 10, retract 2. */
function engraving(): Block[] {
  return [
    { kind: 'toolChange', number: 1, tool: TOOL, zRef: SPOT },
    { kind: 'spindle', rpm: 18000 },
    { kind: 'rapid', to: [10, 10, 10], role: 'traverse', op: 0 },
    { kind: 'rapid', to: [10, 10, 2], role: 'traverse', op: 0 },
    { kind: 'feed', to: [10, 10, -0.3], feed: 300, role: 'cut', op: 0 },
    { kind: 'feed', to: [60, 10, -0.3], feed: 1000, role: 'cut', op: 0 },
    { kind: 'arc', to: [60, 30, -0.3], i: 0, j: 10, cw: false, feed: 1000, role: 'cut', op: 0 },
    { kind: 'feed', to: [10, 30, -0.3], feed: 1000, role: 'cut', op: 0 },
    { kind: 'feed', to: [10, 10, -0.3], feed: 1000, role: 'cut', op: 0 },
    { kind: 'rapid', to: [10, 10, 10], role: 'traverse', op: 0 },
    { kind: 'rapid', to: [40, 20, 10], role: 'traverse', op: 0 },
  ]
}

function program(blocks: Block[] = engraving()): MachiningProgram {
  return {
    name: 'Plan 1',
    setupName: 'Setup 1',
    units: 'mm',
    spindleControl: 'gcode',
    clearanceZ: 10,
    blocks,
  }
}

/** The motion blocks' end points in order, with the position they start from. */
type Motion = Extract<Block, { kind: 'rapid' | 'feed' | 'arc' }>
function motions(blocks: readonly Block[]): { from: Vec3 | undefined; b: Motion }[] {
  const out: { from: Vec3 | undefined; b: Motion }[] = []
  let pos: Vec3 | undefined
  for (const b of blocks) {
    if (b.kind === 'toolChange') pos = undefined
    if (b.kind !== 'rapid' && b.kind !== 'feed' && b.kind !== 'arc') continue
    out.push({ from: pos, b })
    pos = b.to
  }
  return out
}

it('a dwell stays where it was, between its plunge and the way up (DF1359)', () => {
  const blocks = engraving()
  blocks.splice(5, 0, { kind: 'dwell', seconds: 0.3, op: 0 })
  const out = expectOk(applyHeightMap(program(blocks), gridMap(), HEIGHT_MAP_DEFAULTS)).program
  const at = out.blocks.findIndex((b) => b.kind === 'dwell')
  expect(out.blocks[at]).toEqual({ kind: 'dwell', seconds: 0.3, op: 0 })
  expect(out.blocks[at - 1]).toMatchObject({ kind: 'feed', to: [10, 10, expect.any(Number)] })
  expect(out.blocks.filter((b) => b.kind === 'dwell')).toHaveLength(1)
})

describe('the map', () => {
  it('interpolates bilinearly and extrapolates one cell beyond the grid', () => {
    const map = gridMap()
    const h = mapHeight(map, expectOk(filledHeights(map)))
    for (const [x, y] of [
      [0, 0],
      [60, 40],
      [13.7, 29.1],
      [-20, -20],
      [80, 60],
      [70, 5],
    ] as const)
      expect(h(x, y)).toBeCloseTo(surf(x, y), 9)
    expect(h(-20.1, 0)).toBeUndefined()
    expect(h(0, 60.1)).toBeUndefined()
  })

  it('fills skipped points from their measured neighbours', () => {
    const base = gridMap(3, 3, [10, 10], () => 0)
    const z = [1, 2, 3, 4, null, 6, 7, 8, null]
    const map = { ...base, z, skipped: [4, 8] }
    expect(mapProgress(map)).toEqual({ measured: 7, needed: 7 })
    const f = expectOk(filledHeights(map))
    // both in the first ring: the mean of their measured neighbours (the centre's 7, the corner's 2)
    expect(f[4]).toBeCloseTo((1 + 2 + 3 + 4 + 6 + 7 + 8) / 7, 12)
    expect(f[8]).toBeCloseTo((6 + 8) / 2, 12)
    // a point with no measured neighbour waits for the next ring
    const ring = expectOk(
      filledHeights({
        ...gridMap(4, 2, [10, 10]),
        z: [2, null, null, null, 2, null, null, 4],
        skipped: [1, 2, 3, 5, 6],
      }),
    )
    // ring 1: 1 ← (2, 2), 5 ← (2, 2), 2 ← (4), 3 ← (4), 6 ← (4); nothing waits here
    expect(ring).toEqual([2, 2, 4, 4, 2, 2, 4, 4])
    const later = expectOk(
      filledHeights({
        ...gridMap(4, 2, [10, 10]),
        z: [2, null, null, null, 2, null, null, null],
        skipped: [1, 2, 3, 5, 6, 7],
      }),
    )
    // 2, 3, 6, 7 have no measured neighbour in ring 1: filled from 1 and 5 in ring 2 and on
    expect(later).toEqual([2, 2, 2, 2, 2, 2, 2, 2])
    expect(mapRange(map)).toEqual({ min: 1, max: 8, range: 7 })
  })

  it('refuses an incomplete map, and a map whose points are all skipped', () => {
    const base = gridMap(2, 2, [10, 10])
    const e = expectErrCode(filledHeights({ ...base, z: [0, null, 0, 0] }), 'run.surfaceMap')
    expect(e.issues[0]?.rule).toBe('incomplete')
    expect(e.message).toContain('3 of 4')
    expectErrCode(
      filledHeights({ ...base, z: [null, null, null, null], skipped: [0, 1, 2, 3] }),
      'run.surfaceMap',
    )
    expectErrCode(filledHeights({ ...base, cols: 1 }), 'input.malformed')
  })

  it('splits at half the smaller spacing, at most 2 mm', () => {
    expect(maxSegmentOf(gridMap(4, 3, [20, 20]))).toBe(2)
    expect(maxSegmentOf(gridMap(4, 3, [3, 8]))).toBe(1.5)
  })
})

describe('following the map', () => {
  const map = gridMap()
  const heights = expectOk(filledHeights(map))
  const h = mapHeight(map, heights)
  const anchor = h(SPOT.at![0], SPOT.at![1])!

  it('splits every move below the clearance, arcs into helical sub-arcs, keeps rapids above it', () => {
    const p = program()
    const r = expectOk(applyHeightMap(p, map))
    const seg = maxSegmentOf(map)
    const ms = motions(r.program.blocks)
    let arcs = 0
    for (const { from, b } of ms) {
      if (from === undefined || (from[2] >= 10 && b.to[2] >= 10)) continue
      if (b.kind === 'arc') {
        arcs++
        // on the original circle (centre 60 20, r 10), ≤ seg along it, a quarter turn at most
        expect(from[0] + b.i).toBeCloseTo(60, 9)
        expect(from[1] + b.j).toBeCloseTo(20, 9)
        expect(Math.hypot(b.to[0] - 60, b.to[1] - 20)).toBeCloseTo(10, 9)
        const s = Math.abs(arcSweep(from, { to: b.to, center: [60, 20], cw: b.cw }))
        expect(s * 10).toBeLessThanOrEqual(seg + 1e-9)
        expect(s).toBeLessThanOrEqual(Math.PI / 2 + 1e-12)
      } else
        expect(Math.hypot(b.to[0] - from[0], b.to[1] - from[1])).toBeLessThanOrEqual(seg + 1e-9)
    }
    // the half circle (≈ 31.4 mm) in 2 mm pieces: 16 sub-arcs, not ≈ 80 chords
    expect(arcs).toBe(16)
    // the rapids at the clearance are the same blocks, untouched
    const above = (bs: readonly Block[]) =>
      bs.filter((b) => b.kind === 'rapid' && b.to[2] >= 10).map((b) => JSON.stringify(b))
    expect(above(r.program.blocks)).toEqual(above(p.blocks))
    expect(r.surface.split).toBeGreaterThan(0)
    expect(r.surface.range).toBeCloseTo(Math.max(...heights) - Math.min(...heights), 12)
  })

  it('offsets each point by the map relative to the touch-off spot', () => {
    const r = expectOk(applyHeightMap(program(), map))
    let maxDz = 0
    for (const { b } of motions(r.program.blocks)) {
      if (b.to[2] >= 10) continue
      // the cut stays 0.3 below the surface as the map sees it, relative to the spot
      const dz = h(b.to[0], b.to[1])! - anchor
      maxDz = Math.max(maxDz, Math.abs(dz))
      if (b.kind === 'feed' && b.feed === 1000) expect(b.to[2]).toBeCloseTo(-0.3 + dz, 9)
    }
    expect(r.surface.maxDz).toBeCloseTo(maxDz, 9)
  })

  it('leaves Z exact at the touch-off spot (dz = 0)', () => {
    const blocks: Block[] = [
      { kind: 'toolChange', number: 1, tool: TOOL, zRef: SPOT },
      { kind: 'spindle', rpm: 18000 },
      { kind: 'rapid', to: [5, 5, 10], role: 'traverse', op: 0 },
      { kind: 'feed', to: [5, 5, -1], feed: 300, role: 'cut', op: 0 },
      { kind: 'rapid', to: [5, 5, 10], role: 'traverse', op: 0 },
    ]
    const r = expectOk(applyHeightMap(program(blocks), map))
    const plunge = r.program.blocks.find((b) => b.kind === 'feed')
    expect(plunge?.kind === 'feed' && plunge.to).toEqual([5, 5, -1])
  })

  it('anchors each tool run at its own touch-off spot', () => {
    const other: ProgramZRef = { label: 'Facing 1 floor', level: -0.5, at: [50, 30], top: false }
    const blocks: Block[] = [
      ...engraving(),
      { kind: 'toolChange', number: 2, tool: TOOL, zRef: other },
      { kind: 'spindle', rpm: 18000 },
      { kind: 'rapid', to: [50, 30, 10], role: 'traverse', op: 0 },
      { kind: 'feed', to: [50, 30, -1], feed: 300, role: 'cut', op: 0 },
      { kind: 'feed', to: [20, 30, -1], feed: 300, role: 'cut', op: 0 },
    ]
    const r = expectOk(applyHeightMap(program(blocks), map))
    const last = r.program.blocks.slice(-1)[0]!
    expect(last.kind === 'feed' && last.to[2]).toBeCloseTo(-1 + h(20, 30)! - h(50, 30)!, 9)
    const plunge = r.program.blocks.findLast(
      (b) => b.kind === 'feed' && b.to[0] === 50 && b.to[1] === 30,
    )
    expect(plunge?.kind === 'feed' && plunge.to[2]).toBe(-1)
  })

  it('follows seeded random moves within the segment length and the offset', () => {
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) as number
    for (let n = 0; n < 20; n++) {
      const blocks: Block[] = [
        { kind: 'toolChange', number: 1, tool: TOOL, zRef: SPOT },
        { kind: 'spindle', rpm: 10000 },
        { kind: 'rapid', to: [rnd() * 60, rnd() * 40, 10], role: 'traverse', op: 0 },
      ]
      for (let k = 0; k < 6; k++)
        blocks.push({
          kind: 'feed',
          to: [rnd() * 60, rnd() * 40, -rnd() * 2],
          feed: 500,
          role: 'cut',
          op: 0,
        })
      const r = expectOk(applyHeightMap(program(blocks), map))
      for (const { from, b } of motions(r.program.blocks)) {
        if (from === undefined || b.to[2] >= 10) continue
        expect(Math.hypot(b.to[0] - from[0], b.to[1] - from[1])).toBeLessThanOrEqual(2 + 1e-9)
      }
    }
  })
})

describe('arcs on the map (DF220 A4)', () => {
  /** A steep twisted map: tilt 0.02 / −0.015 plus a twist of 0.0004 per mm². */
  const steep = (x: number, y: number) => 0.02 * x - 0.015 * y + 0.0004 * (x - 30) * (y - 20)
  const map = gridMap(4, 3, [20, 20], steep)
  const heights = expectOk(filledHeights(map))
  const h = mapHeight(map, heights)
  const anchor = h(SPOT.at![0], SPOT.at![1])!

  /**
   * The oracle: the largest distance in Z from the bilinear surface along the cutting moves of
   * `blocks` (arcs sampled along their sweep with Z linear, lines along their length). Each piece's
   * nominal Z is linear between its ends (its ends minus their offset), as the program's own
   * moves and helices are, so the error is how far `z − (h − h(spot))` strays from that line.
   */
  function maxError(blocks: readonly Block[]): number {
    const dz = (p: Vec3) => h(p[0], p[1])! - anchor
    let worst = 0
    for (const { from, b } of motions(blocks)) {
      if (from === undefined || from[2] >= 10 || b.to[2] >= 10) continue
      const at = (t: number): Vec3 => {
        if (b.kind !== 'arc')
          return [
            from[0] + (b.to[0] - from[0]) * t,
            from[1] + (b.to[1] - from[1]) * t,
            from[2] + (b.to[2] - from[2]) * t,
          ]
        const c: [number, number] = [from[0] + b.i, from[1] + b.j]
        const s = arcSweep(from, { to: b.to, center: c, cw: b.cw })
        const a = Math.atan2(from[1] - c[1], from[0] - c[0]) + s * t
        const r = Math.hypot(b.i, b.j)
        return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), from[2] + (b.to[2] - from[2]) * t]
      }
      const w0 = from[2] - dz(from)
      const w1 = b.to[2] - dz(b.to)
      for (let k = 0; k <= 64; k++) {
        const t = k / 64
        const p = at(t)
        worst = Math.max(worst, Math.abs(p[2] - dz(p) - (w0 + (w1 - w0) * t)))
      }
    }
    return worst
  }

  /** Today's reference before A4: arcs as chords of ≤ 0.002 mm sagitta, then lines split. */
  function chorded(blocks: readonly Block[]): Block[] {
    const out: Block[] = []
    let pos: Vec3 | undefined
    for (const b of blocks) {
      if (b.kind === 'arc' && pos !== undefined) {
        const c: [number, number] = [pos[0] + b.i, pos[1] + b.j]
        const r = Math.hypot(b.i, b.j)
        const total = arcSweep(pos, { to: b.to, center: c, cw: b.cw })
        const per = Math.min(2 * Math.acos(1 - 0.002 / r), Math.PI / 4)
        const n = Math.max(1, Math.ceil(Math.abs(total) / per - 1e-9))
        const a0 = Math.atan2(pos[1] - c[1], pos[0] - c[0])
        for (let k = 1; k <= n; k++) {
          const a = a0 + (total * k) / n
          const to: Vec3 =
            k === n
              ? b.to
              : [
                  c[0] + r * Math.cos(a),
                  c[1] + r * Math.sin(a),
                  pos[2] + ((b.to[2] - pos[2]) * k) / n,
                ]
          out.push({ kind: 'feed', to, feed: b.feed, role: b.role, op: b.op })
        }
      } else out.push(b)
      if ('to' in b) pos = b.to
      if (b.kind === 'toolChange') pos = undefined
    }
    return out
  }

  /** Circles and helices of radius 0.4–25 mm over the map, CW and CCW, level and descending. */
  function circles(): Block[] {
    const blocks: Block[] = [
      { kind: 'toolChange', number: 1, tool: TOOL, zRef: SPOT },
      { kind: 'spindle', rpm: 18000 },
    ]
    for (const [cx, cy, r, cw, dz] of [
      [30, 20, 25, false, 0],
      [30, 20, 12, true, -1],
      [10, 30, 3, false, -0.5],
      [50, 10, 1, true, 0],
      [45, 35, 0.4, false, -0.2],
    ] as const) {
      blocks.push(
        { kind: 'rapid', to: [cx + r, cy, 10], role: 'traverse', op: 0 },
        { kind: 'feed', to: [cx + r, cy, -0.3], feed: 300, role: 'plunge', op: 0 },
        // a full turn, then a half turn
        {
          kind: 'arc',
          to: [cx + r, cy, -0.3 + dz],
          i: -r,
          j: 0,
          cw,
          feed: 900,
          role: 'cut',
          op: 0,
        },
        {
          kind: 'arc',
          to: [cx - r, cy, -0.3 + 2 * dz],
          i: -r,
          j: 0,
          cw,
          feed: 900,
          role: 'cut',
          op: 0,
        },
        { kind: 'rapid', to: [cx - r, cy, 10], role: 'traverse', op: 0 },
      )
    }
    return blocks
  }

  it('keeps the error from the bilinear surface within 0.002 mm of chords', () => {
    const blocks = circles()
    const chords = expectOk(applyHeightMap(program(chorded(blocks)), map, { maxRange: 3 }))
    const arcs = expectOk(applyHeightMap(program(blocks), map, { maxRange: 3 }))
    expect(arcs.program.blocks.some((b) => b.kind === 'arc')).toBe(true)
    const eArcs = maxError(arcs.program.blocks)
    const eChords = maxError(chords.program.blocks)
    expect(eArcs).toBeLessThanOrEqual(eChords + HEIGHT_MAP_DEFAULTS.arcTolerance)
    // and fewer lines: helical sub-arcs instead of chords
    expect(arcs.program.blocks.length * 3).toBeLessThan(chords.program.blocks.length)
  })

  it('caps each piece’s sagitta by the steepest slope', () => {
    expect(maxSlope(map, heights)).toBeGreaterThan(0.02)
    const flat = gridMap(4, 3, [20, 20], () => 0.1)
    expect(maxSlope(flat, expectOk(filledHeights(flat)))).toBe(0)
    // a gentle map: only the length and the quarter turn decide
    expect(arcPieces(Math.PI, 10, 2, 0.005)).toBe(Math.ceil((Math.PI * 10) / 2))
    expect(arcPieces(2 * Math.PI, 0.3, 2, 0.005)).toBe(4)
    // a slope of 1: sagitta ≤ 0.002 mm, as chords
    const n = arcPieces(Math.PI, 25, 2, 1)
    expect(25 * (1 - Math.cos(Math.PI / n / 2))).toBeLessThanOrEqual(0.002 + 1e-12)
  })
})

describe('refusals', () => {
  const rule = (r: ReturnType<typeof applyHeightMap>) =>
    expectErrCode(r, 'run.surfaceMap').issues[0]?.rule

  it('a range over the follow limit', () => {
    const steep = gridMap(4, 3, [20, 20], (x) => 0.03 * x)
    expect(rule(applyHeightMap(program(), steep))).toBe('range')
    expectOk(applyHeightMap(program(), steep, { maxRange: 2 }))
  })

  it('a program that leaves the mapped area', () => {
    const small = { ...gridMap(2, 2, [20, 20]), origin: [5, 5] as const }
    // the grid spans X 5–25: one cell beyond is X 45; the first segment past it is refused
    const e = expectErrCode(applyHeightMap(program(), small), 'run.surfaceMap')
    expect(e.issues[0]?.rule).toBe('outside')
    expect(e.message).toContain('X 46.0 Y 10.0')
  })

  it('a touch-off spot outside the map (X0 Y0 without one)', () => {
    const far = { ...gridMap(), origin: [40, 40] as const }
    expect(rule(applyHeightMap(program(), far))).toBe('anchor')
    const noSpot = engraving().map((b): Block => {
      if (b.kind !== 'toolChange') return b
      const { zRef: _z, ...rest } = b
      return rest
    })
    // without a spot the run touches off at X0 Y0: inside this map, outside the far one
    expectOk(applyHeightMap(program(noSpot), gridMap()))
    expect(rule(applyHeightMap(program(noSpot), far))).toBe('anchor')
  })

  it('a rise reaching the clearance height', () => {
    const tall = gridMap(4, 3, [20, 20], (x) => (x >= 40 ? 12 : 0))
    expect(rule(applyHeightMap(program(), tall, { maxRange: 20 }))).toBe('clearance')
  })
})

describe('export with a surface map', () => {
  /** The engraving as a toolpath of one plan operation, its run touching off at (5, 5). */
  function engravingOp() {
    const tool = endMill(3)
    const moves: Move[] = [
      { kind: 'rapid', to: [10, 10, 10], role: 'traverse' },
      { kind: 'rapid', to: [10, 10, 2], role: 'approach' },
      { kind: 'line', to: [10, 10, -0.3], feed: 300, role: 'plunge' },
      { kind: 'line', to: [60, 10, -0.3], feed: 1000, role: 'cut' },
      { kind: 'arc', to: [60, 30, -0.3], center: [60, 20], cw: false, feed: 1000, role: 'cut' },
      { kind: 'line', to: [10, 30, -0.3], feed: 1000, role: 'cut' },
      { kind: 'line', to: [10, 10, -0.3], feed: 1000, role: 'cut' },
      { kind: 'rapid', to: [10, 10, 10], role: 'retract' },
    ]
    const tp: Toolpath = {
      planOperationId: 'engraving1',
      tool: tool.id,
      spindleSpeed: 18000,
      passes: [{ kind: 'finish', moves }],
      stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
    }
    return { ...operation(tp, tool, 'Engraving 1'), zRef: SPOT }
  }

  it('writes the followed engraving (golden)', async () => {
    const input = exportInput([engravingOp()])
    const plain = expectOk(exportProgram(input, OPTS))
    const e = expectOk(exportProgram({ ...input, heightMap: { map: gridMap() } }, OPTS))
    expect(plain.surface).toBeUndefined()
    expect(e.surface?.maxDz).toBeGreaterThan(0.1)
    expect(e.lines.length).toBeGreaterThan(plain.lines.length + 40)
    // the half circle as helical sub-arcs (DF220 A4)
    expect(e.lines.filter((l) => / I-?[\d.]+ J/.test(l))).toHaveLength(16)
    await expect(e.text).toMatchFileSnapshot('__golden__/height-map-engraving.nc')
  })

  it('keeps each move’s role and operation on its pieces (DF225 R2)', () => {
    const input = exportInput([engravingOp()])
    const plain = expectOk(exportProgram(input, OPTS))
    const e = expectOk(exportProgram({ ...input, heightMap: { map: gridMap() } }, OPTS))
    /** The motion blocks' roles, runs of one role as one. */
    const runs = (blocks: readonly Block[]) =>
      blocks.flatMap((b) => ('role' in b ? [b.role] : [])).filter((r, k, a) => r !== a[k - 1])
    expect(runs(e.program.blocks)).toEqual(runs(plain.program.blocks))
    expect(runs(plain.program.blocks)).toContain('cut')
    for (const b of e.program.blocks) if ('role' in b) expect(b.op).toBe(0)
    // and the line map gives the split lines their block's role
    e.lines.forEach((_, i) => {
      const b = e.program.blocks[e.lineBlocks[i]!]
      if (b !== undefined && 'role' in b) expect(roleOfCode(e.lineRoles[i]!)).toBe(b.role)
    })
  })

  it('refuses through the export', () => {
    const input = exportInput([engravingOp()])
    const far = { ...gridMap(), origin: [40, 40] as const }
    expectErrCode(exportProgram({ ...input, heightMap: { map: far } }, OPTS), 'run.surfaceMap')
  })
})

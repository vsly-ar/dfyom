// Scratch outline SO1: the groove width per tool type, the stock loop (plan and plan-less
// corners, the start corner, counter-clockwise, too narrow), the part loops (offset outward,
// merged, clipped to the stock, already-cut profiles), the feed cap.
// Spec: docs/plans/proposal-scratch-outline.md (§ The outline, § Tool, § Feeds and speed)
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { trappingRegion2d } from '../geometry/2d/testing/trapping'
import { isRegion2dTrap } from '../geometry/2d/traps'
import { toolGrooveWidth, type QuickCutTool } from './quick-cuts'
import {
  partScratchLoops,
  SCRATCH,
  scratchDepth,
  scratchEngagement,
  scratchFeeds,
  scratchGrooveEdges,
  scratchLoops,
  stockScratchLoop,
  type PartProfile,
  type ScratchLoop,
  type XY,
} from './scratch-outline'

const port = nodeRegion2d()
const vbit90: QuickCutTool = { diameter: 6, type: 'chamferMill', angle: 90 }
const flat6: QuickCutTool = { diameter: 6 }

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps
const area = (pts: readonly XY[]) =>
  pts.reduce((s, p, i) => {
    const q = pts[(i + 1) % pts.length]!
    return s + (p[0] * q[1] - q[0] * p[1]) / 2
  }, 0)

const rule = (r: { isErr(): boolean }) =>
  expectErrCode(r as never, 'input.malformed').issues[0]?.rule

describe('groove width at the depth', () => {
  const w = (t: QuickCutTool, d = 0.1) => expectOk(toolGrooveWidth(t, d))
  it('per tool type (the proposal table)', () => {
    expect(near(w(vbit90), 0.2)).toBe(true)
    expect(near(w({ ...vbit90, angle: 60 }), 2 * 0.1 * Math.tan(Math.PI / 6))).toBe(true)
    expect(near(w({ ...vbit90, tipDiameter: 0.5 }), 0.7)).toBe(true)
    expect(near(w({ diameter: 6, type: 'ballEndMill' }), 2 * Math.sqrt(0.1 * 5.9))).toBe(true)
    expect(w(flat6)).toBe(6)
    // bull nose: its flat plus the corner's chord; without a radius: the whole Ø
    const bull = w({ diameter: 6, type: 'bullNoseEndMill', cornerRadius: 1 })
    expect(near(bull, 4 + 2 * Math.sqrt(0.1 * 1.9))).toBe(true)
    expect(w({ diameter: 6, type: 'bullNoseEndMill' })).toBe(6)
    const tb = w({ diameter: 6, type: 'taperedBallEndMill', tipDiameter: 1, taperAngle: 5 })
    expect(near(tb, 2 * Math.sqrt(0.1 * 0.9))).toBe(true)
  })
  it('refuses a drill and a V-bit without its angle', () => {
    expect(rule(toolGrooveWidth({ diameter: 6, type: 'drill' }, 0.1))).toBe('notEndMill')
    expect(rule(toolGrooveWidth({ diameter: 6, type: 'chamferMill' }, 0.1))).toBe('toolShape')
  })
})

describe('the depth', () => {
  it('0.1 mm, or 0.004 in in an inch Run unit', () => {
    expect(scratchDepth('mm')).toBe(0.1)
    expect(scratchDepth('inch')).toBe(0.1016)
  })
})

describe('the stock loop', () => {
  const stock = { length: 250, width: 100, zero: [0, 0] as XY }
  const loop = (o: Partial<Parameters<typeof stockScratchLoop>[1]> = {}, s = stock) =>
    expectOk(stockScratchLoop(s, { gap: 1, groove: 0.2, ...o }))

  it('the groove 1 mm inside every edge: the centre gap + w/2 in, sharp corners, CCW', () => {
    const l = loop()
    expect(l.closed).toBe(true)
    expect(l.points).toEqual([
      [1.1, 1.1],
      [248.9, 1.1],
      [248.9, 98.9],
      [1.1, 98.9],
    ])
    expect(area(l.points)).toBeGreaterThan(0)
    // a flat 6: the centre 4 mm in
    expect(loop({ groove: 6 }).points[0]).toEqual([4, 4])
  })

  it('starts at the corner nearest the spindle, ties to the zero corner', () => {
    expect(loop({ spindle: [240, 95] }).points[0]).toEqual([248.9, 98.9])
    expect(loop({ spindle: [3, 90] }).points[0]).toEqual([1.1, 98.9])
    // the middle of the stock: all four tie, the work zero's corner wins
    expect(loop({ spindle: [125, 50] }).points[0]).toEqual([1.1, 1.1])
    // CCW order kept after the rotation
    const l = loop({ spindle: [240, 95] })
    expect(l.points[1]).toEqual([1.1, 98.9])
  })

  it('plan-less corners: the zero at each corner of the stock', () => {
    for (const [zero, first] of [
      [
        [250, 0],
        [-1.1, 1.1],
      ],
      [
        [250, 100],
        [-1.1, -1.1],
      ],
      [
        [0, 100],
        [1.1, -1.1],
      ],
    ] as const) {
      const l = loop({}, { ...stock, zero })
      expect(l.points[0]).toEqual(first)
      const xs = l.points.map((p) => p[0])
      expect(Math.min(...xs)).toBeCloseTo(-zero[0] + 1.1, 9)
      expect(Math.max(...xs)).toBeCloseTo(250 - zero[0] - 1.1, 9)
    }
  })

  it('refuses a stock too small for the line', () => {
    expect(rule(stockScratchLoop({ ...stock, width: 8.5 }, { gap: 1, groove: 6 }))).toBe(
      'tooNarrow',
    )
    expect(stockScratchLoop({ ...stock, width: 9 }, { gap: 1, groove: 6 }).isOk()).toBe(true)
  })
})

/** A square profile [x0, x0 + size]² (setup frame), clockwise to check the orientation fix. */
const square = (x0: number, y0: number, size: number, o: Partial<PartProfile> = {}) =>
  ({
    operationId: `p${x0}`,
    label: `Profile ${x0}`,
    points: [
      [x0, y0],
      [x0, y0 + size],
      [x0 + size, y0 + size],
      [x0 + size, y0],
    ],
    cut: false,
    ...o,
  }) satisfies PartProfile

/** The distance from `p` to the square's boundary (outside it). */
function toSquare(p: XY, x0: number, y0: number, size: number): number {
  const dx = Math.max(x0 - p[0], 0, p[0] - (x0 + size))
  const dy = Math.max(y0 - p[1], 0, p[1] - (y0 + size))
  return Math.hypot(dx, dy)
}

describe('the part loops', () => {
  const stock = { length: 100, width: 80, zero: [0, 0] as XY }
  const o = { gap: 1, groove: 0.2 }
  const loops = (profiles: PartProfile[], s = stock, opts: object = {}) =>
    expectOk(partScratchLoops(profiles, s, { ...o, ...opts }, port))

  it('offset outward: the groove centre gap + w/2 outside the part, CCW, closed', () => {
    const { loops: ls, notes } = loops([square(20, 20, 40)])
    expect(notes).toEqual([])
    expect(ls).toHaveLength(1)
    const l = ls[0]!
    expect(l.closed).toBe(true)
    expect(area(l.points)).toBeGreaterThan(0)
    for (const p of l.points) expect(toSquare(p, 20, 20, 40)).toBeCloseTo(1.1, 1)
  })

  it('in work coordinates: the work zero subtracted', () => {
    const l = loops([square(20, 20, 40)], { ...stock, zero: [50, 40] }).loops[0]!
    const xs = l.points.map((p) => p[0])
    expect(Math.min(...xs)).toBeCloseTo(20 - 50 - 1.1, 2)
  })

  it('two parts closer than 2·gap + w merge into one loop; far apart, two', () => {
    expect(loops([square(10, 20, 30), square(41, 20, 30)]).loops).toHaveLength(1)
    expect(loops([square(10, 20, 30), square(45, 20, 30)]).loops).toHaveLength(2)
  })

  it('starts at the vertex nearest the spindle', () => {
    const l = loops([square(20, 20, 40)], stock, { spindle: [70, 70] }).loops[0]!
    expect(toSquare(l.points[0]!, 60, 60, 0)).toBeLessThan(1.2)
  })

  it('clipped where the groove would leave the stock top: open runs, a note', () => {
    // a part at the stock's left edge: the offset's left side is off the stock
    const r = loops([square(0, 20, 40)])
    expect(r.loops.every((l: ScratchLoop) => !l.closed)).toBe(true)
    for (const l of r.loops)
      for (const p of l.points) expect(p[0]).toBeGreaterThanOrEqual(1.1 - 1e-9)
    expect(r.notes.map((n) => n.rule)).toEqual(['offStock'])
    // a part filling the stock: nothing left on the top
    expect(rule(partScratchLoops([square(0, 0, 80)], { ...stock, length: 80 }, o, port))).toBe(
      'offStock',
    )
  })

  it('a profile already cut is left out with a note; all cut is refused', () => {
    const r = loops([square(10, 20, 30, { cut: true }), square(50, 20, 30)])
    expect(r.loops).toHaveLength(1)
    expect(r.notes).toMatchObject([
      { rule: 'outlineCut', message: 'Profile 10 is already cut: its edge shows the part' },
    ])
    expect(rule(partScratchLoops([square(10, 20, 30, { cut: true })], stock, o, port))).toBe(
      'outlineCut',
    )
    expect(rule(partScratchLoops([], stock, o, port))).toBe('noPartOutline')
  })

  it("the profile's kerf takes a line inside it", () => {
    const r = loops([square(20, 20, 40, { toolDiameter: 6 })])
    expect(r.notes.map((n) => n.rule)).toEqual(['inKerf'])
    expect(loops([square(20, 20, 40, { toolDiameter: 1 })]).notes).toEqual([])
  })
})

describe('scratchLoops', () => {
  const stock = { length: 100, width: 80, zero: [0, 0] as XY }
  it('both: the stock loop first, then the part loops; the groove of the tool', () => {
    const s = expectOk(
      scratchLoops({ outline: 'both', stock, profiles: [square(20, 20, 40)], tool: vbit90 }, port),
    )
    expect(s.loops.map((l) => l.source)).toEqual(['stock', 'part'])
    expect(near(s.groove, 0.2)).toBe(true)
    expect(s.depth).toBe(SCRATCH.depth)
    expect(s.gap).toBe(SCRATCH.gap)
  })
  it('stock only needs no profiles; part refuses without them', () => {
    expect(scratchLoops({ outline: 'stock', stock, tool: flat6 }, port).isOk()).toBe(true)
    expect(rule(scratchLoops({ outline: 'part', stock, tool: flat6 }, port))).toBe('noPartOutline')
  })
  it('refuses a drill, a depth out of range', () => {
    expect(
      rule(scratchLoops({ outline: 'stock', stock, tool: { diameter: 3, type: 'drill' } }, port)),
    ).toBe('notEndMill')
    expect(rule(scratchLoops({ outline: 'stock', stock, tool: flat6, depth: 2 }, port))).toBe(
      'depth',
    )
  })
})

describe('feeds', () => {
  const preset = { spindleSpeed: 18000, feedRate: 500, plungeRate: 200 }
  it("the calculator's feed capped at the preset's; the preset's speed and plunge", () => {
    const suggested = { spindleSpeed: 24000, feedRate: 3000, plungeRate: 900 }
    expect(scratchFeeds({ preset, suggested })).toEqual(preset)
    expect(scratchFeeds({ preset, suggested: { ...suggested, feedRate: 400 } })).toEqual({
      ...preset,
      feedRate: 400,
    })
    expect(scratchFeeds({ suggested })).toEqual(suggested)
    expect(scratchFeeds({ preset })).toEqual(preset)
    expect(scratchFeeds({})).toBeUndefined()
  })
  it("the calculator's cut: a V-bit's chamfer, a slot the depth deep", () => {
    expect(scratchEngagement(vbit90, 0.1)).toEqual({ engagement: { kind: 'chamfer', depth: 0.1 } })
    expect(scratchEngagement(flat6, 0.1)).toEqual({
      engagement: { kind: 'slot' },
      locked: { stepdown: 0.1 },
    })
  })
})

describe('the groove edges (SO5 preview)', () => {
  const bounds = (pts: readonly XY[]) => [
    Math.min(...pts.map((p) => p[0])),
    Math.min(...pts.map((p) => p[1])),
    Math.max(...pts.map((p) => p[0])),
    Math.max(...pts.map((p) => p[1])),
  ]
  it('a closed loop: its outer and inner edge, half the groove out and in', () => {
    const loop: XY[] = [
      [4, 4],
      [96, 4],
      [96, 56],
      [4, 56],
    ]
    const edges = expectOk(scratchGrooveEdges([{ points: loop, closed: true }], 6, port))
    expect(edges).toHaveLength(2)
    const [outer, inner] = [...edges].sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))
    bounds(outer!).forEach((v, i) => expect(v).toBeCloseTo([1, 1, 99, 59][i]!, 6))
    bounds(inner!).forEach((v, i) => expect(v).toBeCloseTo([7, 7, 93, 53][i]!, 6))
  })
  it('an open run: its band with round ends; no groove: nothing', () => {
    const run: XY[] = [
      [10, 10],
      [30, 10],
    ]
    const edges = expectOk(scratchGrooveEdges([{ points: run, closed: false }], 2, port))
    expect(edges).toHaveLength(1)
    bounds(edges[0]!).forEach((v, i) => expect(v).toBeCloseTo([9, 9, 31, 11][i]!, 2))
    expect(expectOk(scratchGrooveEdges([{ points: run, closed: false }], 0, port))).toEqual([])
  })
  it('DF630: a 2D-library trap fails the preview rather than leave an edge out', () => {
    const t = trappingRegion2d()
    const loop: XY[] = [
      [4, 4],
      [96, 4],
      [96, 56],
      [4, 56],
    ]
    // every library call after the first traps: no preview of one edge alone
    t.trapIf((c) => c >= 1)
    const err = expectErrCode(
      scratchGrooveEdges([{ points: loop, closed: true }], 6, t.port),
      'geometry.evaluation',
    )
    expect(isRegion2dTrap(err)).toBe(true)
  })
})

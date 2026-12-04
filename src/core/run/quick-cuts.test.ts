// Quick cuts (hardening DF219): the generators' geometry, passes, helix arcs, peck cycle, safe Z
// clamp, bounds, refusals and warnings; one golden program per cut.
// Spec: docs/modes/run-quick-cuts.md
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { toolEnvelope } from '../plan/workholding/envelope'
import type { Prism } from '../plan/workholding/obstacles'
import type { Vec3 } from '../toolpath/model'
import { prepareGcodeFile } from './gcode-file'
import {
  passLevels,
  pathPieces,
  quickCutGuard,
  quickCutProgram,
  type QuickCutContext,
  type QuickCutProgram,
  type QuickCutSegment,
  type QuickCutSpecInput,
} from './quick-cuts'

const CTX: QuickCutContext = { generator: 'DFYOM test' }
const feeds = { spindleSpeed: 18000, feedRate: 1200, plungeRate: 300 }
const tool6 = { diameter: 6 }

const surfaceSpec = (o: Partial<Extract<QuickCutSpecInput, { kind: 'surface' }>> = {}) =>
  ({
    kind: 'surface',
    tool: tool6,
    ...feeds,
    corners: [
      [0, 0],
      [40, 20],
    ],
    depth: 1,
    stepdown: 0.5,
    stepover: 50,
    pattern: 'x',
    direction: 'climb',
    ...o,
  }) as const satisfies QuickCutSpecInput

const drillSpec = (o: Partial<Extract<QuickCutSpecInput, { kind: 'drill' }>> = {}) =>
  ({
    kind: 'drill',
    tool: tool6,
    ...feeds,
    at: [10, 10],
    depth: 7,
    method: 'peck',
    peck: 3,
    ...o,
  }) as const satisfies QuickCutSpecInput

const lineSpec = (o: Partial<Extract<QuickCutSpecInput, { kind: 'line' }>> = {}) =>
  ({
    kind: 'line',
    tool: tool6,
    ...feeds,
    from: [0, 0],
    to: [30, 0],
    depth: 2,
    stepdown: 1,
    ...o,
  }) as const satisfies QuickCutSpecInput

const build = (spec: QuickCutSpecInput, ctx: Partial<QuickCutContext> = {}): QuickCutProgram =>
  expectOk(quickCutProgram(spec, { ...CTX, ...ctx }))

const ruleOf = (spec: QuickCutSpecInput, ctx: Partial<QuickCutContext> = {}) =>
  expectErrCode(quickCutProgram(spec, { ...CTX, ...ctx }), 'input.malformed').issues[0]?.rule

const cuts = (p: QuickCutProgram) => p.path.filter((s) => s.kind !== 'rapid')
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9

/** Every point of the path's feeds and arcs (arcs as chords). */
function feedPoints(p: QuickCutProgram): Vec3[] {
  return pathPieces(cuts(p)).flatMap((s) => [s.from, s.to])
}

describe('passLevels', () => {
  it('steps down evenly with the last level at the depth', () => {
    expect(passLevels(1, 0.5)).toEqual([-0.5, -1])
    expect(passLevels(1.2, 0.5)).toEqual([-0.5, -1, -1.2])
    expect(passLevels(0.3, 1)).toEqual([-0.3])
  })
})

describe('surface', () => {
  it('covers the rectangle exactly: the centre path inset by the radius, rows to the far edge', () => {
    const p = build(surfaceSpec())
    const pts = feedPoints(p)
    const xs = pts.map((q) => q[0])
    const ys = pts.map((q) => q[1])
    expect(Math.min(...xs)).toBeCloseTo(3)
    expect(Math.max(...xs)).toBeCloseTo(37)
    expect(Math.min(...ys)).toBeCloseTo(3)
    expect(Math.max(...ys)).toBeCloseTo(17)
    // rows at most the stepover (3 mm) apart: 3, 5.8, 8.6, 11.4, 14.2, 17
    const rows = [...new Set(pts.filter((q) => near(q[2], -1)).map((q) => q[1].toFixed(6)))]
    expect(rows.map(Number)).toEqual([3, 5.8, 8.6, 11.4, 14.2, 17].map((v) => Number(v.toFixed(6))))
    expect(p.summary).toMatchObject({
      kind: 'surface',
      title: 'surface 40 x 20 mm',
      extent: { x: [0, 40], y: [0, 20] },
      bottom: -1,
      passes: 2,
      safeZ: 5,
    })
    // two levels, the last at the depth
    expect([...new Set(pts.map((q) => q[2]).filter((z) => z < 0))].sort((a, b) => a - b)).toEqual([
      -1, -0.5,
    ])
  })

  it('climb rows go −X (X raster) and +Y (Y raster); conventional the other way', () => {
    const rowDirs = (spec: QuickCutSpecInput, axis: 0 | 1) =>
      new Set(
        cuts(build(spec))
          .filter((s) => s.kind === 'feed' && near(s.from[2], s.to[2]))
          .filter((s) => near(s.from[1 - axis]!, s.to[1 - axis]!))
          .map((s) => Math.sign(s.to[axis] - s.from[axis])),
      )
    expect(rowDirs(surfaceSpec(), 0)).toEqual(new Set([-1]))
    expect(rowDirs(surfaceSpec({ direction: 'conventional' }), 0)).toEqual(new Set([1]))
    expect(rowDirs(surfaceSpec({ pattern: 'y' }), 1)).toEqual(new Set([1]))
    expect(rowDirs(surfaceSpec({ pattern: 'y', direction: 'conventional' }), 1)).toEqual(
      new Set([-1]),
    )
    expect(rowDirs(surfaceSpec({ direction: 'both' }), 0)).toEqual(new Set([-1, 1]))
  })

  it('returns one-way rows above the uncut material (the pass top + 1 mm), plunging at the plunge rate', () => {
    const p = build(surfaceSpec())
    // second level (top −0.5): the returns at Z 0.5
    const returns = p.path.filter((s) => s.kind === 'rapid' && near(s.from[2], s.to[2]))
    expect(returns.some((s) => near(s.to[2], 0.5))).toBe(true)
    expect(returns.every((s) => s.to[2] >= 0.5 - 1e-9)).toBe(true)
    const plunges = cuts(p).filter((s) => s.from[0] === s.to[0] && s.from[1] === s.to[1])
    expect(plunges.every((s) => s.feed === 300)).toBe(true)
    // nothing rapids below the level above it + 1 mm
    expect(p.path.filter((s) => s.kind === 'rapid').every((s) => s.to[2] >= 0.5 - 1e-9)).toBe(true)
  })

  it('spirals outside in: closed loops clockwise for climb, then the centre line', () => {
    const p = build(surfaceSpec({ pattern: 'spiral', depth: 0.5 }))
    const pts = feedPoints(p)
    expect(Math.min(...pts.map((q) => q[0]))).toBeCloseTo(3)
    expect(Math.max(...pts.map((q) => q[1]))).toBeCloseTo(17)
    // the first loop's first side goes up the left side (+Y): clockwise
    const first = cuts(p).find((s) => near(s.from[2], s.to[2]))!
    expect(first.to[1]).toBeGreaterThan(first.from[1])
    expect(first.to[0]).toBeCloseTo(first.from[0])
    const ccw = cuts(
      build(surfaceSpec({ pattern: 'spiral', depth: 0.5, direction: 'conventional' })),
    )
    const side = ccw.find((s) => near(s.from[2], s.to[2]))!
    expect(side.to[0]).toBeGreaterThan(side.from[0])
    // the last move is the centre line at Y 10
    const last = cuts(p).at(-1)!
    expect(last.from[1]).toBeCloseTo(10)
    expect(last.to[1]).toBeCloseTo(10)
  })

  it('refuses an area narrower than the tool', () => {
    expect(
      ruleOf(
        surfaceSpec({
          corners: [
            [0, 0],
            [5, 20],
          ],
        }),
      ),
    ).toBe('tooNarrow')
    // exactly the tool's width: one row
    const one = build(
      surfaceSpec({
        corners: [
          [0, 0],
          [40, 6],
        ],
        depth: 0.5,
      }),
    )
    expect(new Set(feedPoints(one).map((q) => q[1]))).toEqual(new Set([3]))
  })

  it('refuses a program over the line limit', () => {
    expect(
      ruleOf(
        surfaceSpec({
          tool: { diameter: 0.1 },
          corners: [
            [0, 0],
            [5000, 5000],
          ],
          stepover: 10,
        }),
      ),
    ).toBe('tooLong')
  })
})

describe('drill', () => {
  it('pecks: feeds one peck, rapids to the R plane and back to 0.5 mm above the last depth', () => {
    const p = build(drillSpec())
    const zs = p.path.map((s) => [s.kind, Number(s.to[2].toFixed(6))] as const)
    // from the safe height: R 1, peck to −3, R, −2.5, −6, R, −5.5, −7, up
    expect(zs.filter(([, z]) => z <= 1)).toEqual([
      ['rapid', 1],
      ['feed', -3],
      ['rapid', 1],
      ['rapid', -2.5],
      ['feed', -6],
      ['rapid', 1],
      ['rapid', -5.5],
      ['feed', -7],
    ])
    expect(cuts(p).every((s) => s.feed === 300)).toBe(true)
    expect(p.path.every((s) => s.to[0] === 10 && s.to[1] === 10)).toBe(true)
    expect(p.summary).toMatchObject({
      title: 'hole dia 6 mm, 7 mm deep, peck',
      passes: 3,
      extent: { x: [7, 13], y: [7, 13] },
    })
  })

  it('bores a helix: half-circle arcs descending by the pitch, a full circle at the depth', () => {
    const p = build(
      drillSpec({ method: 'helix', holeDiameter: 10, pitch: 1, depth: 2.5, peck: undefined }),
    )
    const arcs = p.path.filter((s) => s.kind === 'arc')
    // 2.5 / 0.5 per half turn = 5 half turns, then 2 at the depth
    expect(arcs).toHaveLength(7)
    expect(arcs.every((a) => a.cw === false)).toBe(true)
    expect(arcs.every((a) => a.center![0] === 10 && a.center![1] === 10)).toBe(true)
    for (const a of arcs) expect(Math.hypot(a.to[0] - 10, a.to[1] - 10)).toBeCloseTo(2) // (10 − 6) / 2
    const zs = arcs.map((a) => a.to[2])
    expect(zs.slice(0, 5)).toEqual([-0.5, -1, -1.5, -2, -2.5])
    expect(zs.slice(5)).toEqual([-2.5, -2.5])
    // the centre feed: the edge feed scaled by r_helix / (r_helix + r_tool) = 1200 × 2 / 5
    expect(arcs[0]!.feed).toBeCloseTo(480)
    // conventional: clockwise
    const conv = build(
      drillSpec({ method: 'helix', holeDiameter: 10, direction: 'conventional', peck: undefined }),
    )
    expect(conv.path.filter((s) => s.kind === 'arc').every((a) => a.cw === true)).toBe(true)
    // G3 in the program, the arcs' I/J from the start
    expect(p.lines.some((l) => l.startsWith('G3 '))).toBe(true)
    expect(p.summary.extent).toEqual({ x: [5, 15], y: [5, 15] })
  })

  it('floors the helix feed at the lower of the feed and the plunge rate', () => {
    const p = build(drillSpec({ method: 'helix', holeDiameter: 6.2, peck: undefined }))
    expect(p.path.find((s) => s.kind === 'arc')!.feed).toBe(300)
  })

  it('warns of a core and refuses what cannot be bored', () => {
    const cored = build(drillSpec({ method: 'helix', holeDiameter: 20, peck: undefined }))
    expect(cored.warnings.map((w) => w.rule)).toEqual(['core'])
    expect(ruleOf(drillSpec({ method: 'helix', holeDiameter: 6.05 }))).toBe('holeTooSmall')
    expect(ruleOf(drillSpec({ method: 'helix' }))).toBe('holeTooSmall')
    expect(ruleOf(drillSpec({ method: 'helix', holeDiameter: 10, pitch: 4 }))).toBe('pitch')
    expect(
      ruleOf(
        drillSpec({ method: 'helix', holeDiameter: 10, tool: { diameter: 6, type: 'drill' } }),
      ),
    ).toBe('notEndMill')
    expect(ruleOf(drillSpec({ tool: { diameter: 6, fluteLength: 5 } }))).toBe('fluteLength')
  })
})

describe('line', () => {
  it('plunges and cuts each level one way, alternating ends', () => {
    const p = build(lineSpec())
    const moves = cuts(p).map((s) => [s.to[0], s.to[2], s.feed])
    expect(moves).toEqual([
      [0, -1, 300],
      [30, -1, 1200],
      [30, -2, 300],
      [0, -2, 1200],
    ])
    expect(p.summary).toMatchObject({
      title: 'line 30 mm',
      passes: 2,
      extent: { x: [-3, 33], y: [-3, 3] },
    })
  })

  it('ramps each level along the line, then one flat pass back at the depth', () => {
    const p = build(lineSpec({ ramp: true }))
    const moves = cuts(p).map((s) => [s.to[0], s.to[2], s.feed])
    // a ramp of 1 mm over 30 mm (1:30) goes at the feed
    expect(moves).toEqual([
      [0, 0, 300],
      [30, -1, 1200],
      [0, -2, 1200],
      [30, -2, 1200],
    ])
    // a steeper ramp (2 mm over 10 mm) at the plunge rate
    const steep = build(lineSpec({ ramp: true, to: [10, 0], stepdown: 2, depth: 2 }))
    expect(cuts(steep).map((s) => s.feed)).toEqual([300, 300, 1200])
  })

  it('refuses a zero-length line and a ramp shorter than the tool', () => {
    expect(ruleOf(lineSpec({ to: [0, 0] }))).toBe('zeroLength')
    expect(ruleOf(lineSpec({ to: [4, 0], ramp: true }))).toBe('tooShortToRamp')
  })
})

describe('the program', () => {
  it('clamps the safe height to the machine top, refuses below 1 mm', () => {
    const p = build(surfaceSpec(), { topZ: 3.2 })
    expect(p.summary.safeZ).toBe(3.2)
    expect(p.warnings.map((w) => w.rule)).toEqual(['safeZClamped'])
    expect(Math.max(...p.path.map((s) => s.to[2]))).toBe(3.2)
    expect(p.lines).toContain('G0 Z3.2')
    expect(p.lines.some((l) => /Z5(\.|$|\s)/.test(l))).toBe(false)
    expect(ruleOf(surfaceSpec(), { topZ: 0.6 })).toBe('noClearance')
    // the R plane follows a lowered safe height
    const d = build(drillSpec({ retract: 3 }), { topZ: 2 })
    expect(Math.max(...d.path.map((s) => s.to[2]))).toBe(2)
  })

  it('validates every number', () => {
    expect(ruleOf({ ...surfaceSpec(), stepover: 5 })).toBe('range')
    expect(ruleOf({ ...surfaceSpec(), feedRate: 0 })).toBe('range')
    expect(ruleOf({ ...surfaceSpec(), tool: { diameter: Number.NaN } })).toBe('range')
    expect(
      expectErrCode(quickCutProgram({ ...lineSpec(), depth: -1 }, CTX), 'input.malformed').issues[0]
        ?.path,
    ).toEqual(['depth'])
  })

  it('warns when the cut goes through the stock', () => {
    const p = build(drillSpec(), { stockThickness: 6 })
    expect(p.warnings).toEqual([
      expect.objectContaining({ rule: 'throughStock', params: { into: 1, stock: 6 } }),
    ])
  })

  it('times the feeds, the rapids at the max rates and the spin-up dwell', () => {
    const p = build(lineSpec())
    // feeds: from the R plane 2/300, 30/1200, 1/300, 30/1200 min, plus 3 s spin-up
    expect(p.summary.seconds).toBeCloseTo((3 / 300 + 60 / 1200) * 60 + 3)
    const timed = build(lineSpec(), { maxFeedRate: [6000, 6000, 600] })
    expect(timed.summary.seconds).toBeGreaterThan(p.summary.seconds)
    const manual = build(lineSpec(), { spindleControl: 'manual' })
    expect(manual.summary.seconds).toBeCloseTo((3 / 300 + 60 / 1200) * 60)
    expect(manual.lines.some((l) => l.startsWith('M0 ;Set spindle to 18000'))).toBe(true)
  })

  it('posts a program GRBL runs: the tool in the spindle, M3 and dwell, retract, M5, M30', () => {
    for (const spec of [
      surfaceSpec(),
      surfaceSpec({ pattern: 'spiral' }),
      drillSpec(),
      drillSpec({ method: 'helix', holeDiameter: 10 }),
      lineSpec({ ramp: true }),
    ]) {
      const p = build(spec)
      const prepared = prepareGcodeFile(p.lines.join('\n'))
      expect(prepared.refusalCount, spec.kind).toBe(0)
      expect(p.lines.some((l) => l.startsWith('M0'))).toBe(false)
      expect(p.lines).toContain('M3 S18000')
      expect(p.lines.slice(-3)).toEqual(['G0 Z5', 'M5', 'M30'])
      expect(p.lines[0]).toMatch(/^\(Program: Quick cut: /)
    }
  })

  it('gives every move the role its geometry says (DF225 R2)', () => {
    for (const spec of [
      surfaceSpec(),
      surfaceSpec({ pattern: 'spiral', direction: 'both' }),
      drillSpec(),
      drillSpec({ method: 'helix', holeDiameter: 10, depth: 3 }),
      lineSpec(),
      lineSpec({ ramp: true }),
    ]) {
      let from: Vec3 | undefined
      const roles = new Set<string>()
      for (const b of build(spec).program.blocks) {
        if (b.kind !== 'rapid' && b.kind !== 'feed' && b.kind !== 'arc') continue
        expect(b.op).toBe(0)
        roles.add(b.role)
        if (from !== undefined) {
          const xy = !near(b.to[0], from[0]) || !near(b.to[1], from[1])
          const dz = b.to[2] - from[2]
          if (b.role === 'traverse') expect([xy, near(dz, 0)], spec.kind).toEqual([true, true])
          if (b.role === 'retract') expect([xy, dz > 0], spec.kind).toEqual([false, true])
          if (b.role === 'plunge') expect([xy, dz < 0], spec.kind).toEqual([false, true])
          if (b.role === 'cut' || b.role === 'link') expect(near(dz, 0), spec.kind).toBe(true)
          if (b.role === 'ramp') expect(dz < 0, spec.kind).toBe(true)
        }
        from = b.to
      }
      expect(
        [...roles].some((r) => r === 'cut' || r === 'drill'),
        spec.kind,
      ).toBe(true)
    }
  })

  it('matches the golden programs', async () => {
    await expect(build(surfaceSpec()).lines.join('\n') + '\n').toMatchFileSnapshot(
      '__golden__/quick-cut-surface.nc',
    )
    await expect(
      build(drillSpec({ method: 'helix', holeDiameter: 10, depth: 3 })).lines.join('\n') + '\n',
    ).toMatchFileSnapshot('__golden__/quick-cut-helix.nc')
    await expect(build(drillSpec()).lines.join('\n') + '\n').toMatchFileSnapshot(
      '__golden__/quick-cut-peck.nc',
    )
    await expect(build(lineSpec({ ramp: true })).lines.join('\n') + '\n').toMatchFileSnapshot(
      '__golden__/quick-cut-line.nc',
    )
  })
})

describe('quickCutGuard', () => {
  // a block 10 × 10, 15 high, right of the line's end (setup frame = work + 5 in X)
  const block: Prism = {
    itemId: 'wh1',
    footprint: {
      kind: 'polygon',
      points: [
        [45, -5],
        [55, -5],
        [55, 5],
        [45, 5],
      ],
    },
    zMin: -20,
    zMax: 15,
  }
  const envelope = toolEnvelope({ diameter: 6 }, undefined, undefined)

  it('finds the first contact of the path with an item, in work coordinates', () => {
    const p = build(lineSpec({ to: [45, 0] }))
    const hit = quickCutGuard(p.path, { envelope, prisms: [block], margin: 2 }, [5, 0, 0])
    expect(hit?.itemId).toBe('wh1')
    expect(hit!.work[0]).toBeLessThan(45)
    const clear = quickCutGuard(
      build(lineSpec()).path,
      { envelope, prisms: [block], margin: 2 },
      [5, 0, 0],
    )
    expect(clear).toBeUndefined()
  })

  it('checks arcs as chords', () => {
    const s: QuickCutSegment = {
      kind: 'arc',
      from: [2, 0, 0],
      to: [-2, 0, -1],
      center: [0, 0],
      cw: false,
      feed: 100,
    }
    const pieces = pathPieces([s])
    expect(pieces.length).toBeGreaterThan(3)
    for (const q of pieces) expect(Math.hypot(q.to[0], q.to[1])).toBeCloseTo(2)
    expect(pieces.at(-1)!.to).toEqual([-2, 0, -1])
    // counter-clockwise from +X: through +Y
    expect(Math.max(...pieces.map((q) => q.to[1]))).toBeCloseTo(2, 2)
  })
})

import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../../toolpath/model'
import { toolProfile } from '../../toolpath/tool-profile'
import { brush, bullNose, chamferMill, drill, endMill } from '../../toolpath/testing/fixtures'
import { firstChange } from '../grbl/emulator/probe-scene'
import type { MotionKind, MotionSegment } from '../grbl/emulator/motion-tap'
import { MARK_RAPID, MARK_SPINDLE_OFF } from './column-map'
import { stockEnvelope } from '../../plan/workholding/envelope'
import {
  FINDINGS_LISTED,
  SimulationSetupSchema,
  StockSimulation,
  type SimulationLayout,
  type SimulationSetup,
} from './stock-simulation'

const STOCK = { length: 100, width: 60, thickness: 12 }
/** The up face's front-left corner in MPos. */
const CORNER: Vec3 = [-250, -200, -30]

const setup = (over: Partial<SimulationSetup> = {}): SimulationSetup => ({
  stock: STOCK,
  direction: '+z',
  rotation: 0,
  corner: CORNER,
  cell: 0.5,
  tools: [
    { n: 1, tool: endMill(6) },
    { n: 2, tool: endMill(2) },
  ],
  spindle: 1,
  ...over,
})

/** A segment in setup coordinates (relative to the corner, Z 0 on the up face). */
function seg(
  from: Vec3,
  to: Vec3,
  over: Partial<MotionSegment> & { kind?: MotionKind } = {},
): MotionSegment {
  const m = (p: Vec3): Vec3 => [p[0] + CORNER[0], p[1] + CORNER[1], p[2] + CORNER[2]]
  const kind = over.kind ?? 'feed'
  return {
    from: m(from),
    to: m(to),
    t0: 0,
    t1: 1,
    kind,
    rapid: kind === 'rapid',
    spindleOn: true,
    spindleRpm: 18000,
    tool: 1,
    tipOffset: [0, 0, 0],
    partial: false,
    ...over,
  }
}

const WCO: Vec3 = [CORNER[0], CORNER[1], CORNER[2]]
const cellAt = (s: StockSimulation, x: number, y: number) =>
  Math.floor(y / s.setup.cell) * s.map.nu + Math.floor(x / s.setup.cell)

describe('StockSimulation (DF227 SM3, run-simulation.md#model)', () => {
  it('validates its setup (the cell budget)', () => {
    expect(SimulationSetupSchema.safeParse(setup()).success).toBe(true)
    const huge = setup({ stock: { length: 5000, width: 5000, thickness: 10 }, cell: 0.1 })
    expect(SimulationSetupSchema.safeParse(huge).success).toBe(false)
  })

  it('lays a top setup: the corner on the up face, Z down into the stock', () => {
    const s = new StockSimulation(setup())
    expect(s.fromBelow).toBe(false)
    expect(s.toStock(CORNER)).toEqual([0, 0, 12])
    expect(s.toStock([CORNER[0] + 10, CORNER[1] + 5, CORNER[2] - 2])).toEqual([10, 5, 10])
  })

  it('lays a bottom setup turned over: the tool comes from below in the stock frame', () => {
    const s = new StockSimulation(setup({ direction: '-z' }))
    expect(s.fromBelow).toBe(true)
    // the bottom up: its front-left corner is the stock's back-left-bottom corner
    const p = s.toStock([CORNER[0] + 10, CORNER[1] + 5, CORNER[2] - 2])
    expect(p[0]).toBeCloseTo(10, 9)
    expect(p[1]).toBeCloseTo(55, 9)
    expect(p[2]).toBeCloseTo(2, 9)
    s.segment(seg([10, 5, 5], [30, 5, -2]), WCO)
    const k = cellAt(s, 30, 55)
    expect(s.map.bot(k)).toBeCloseTo(2, 4)
    expect(s.map.top[k]).toBe(12)
  })

  it('lays a quarter-turned setup with its X along the stock width', () => {
    const s = new StockSimulation(setup({ rotation: 90 }))
    // the turned up face is 60 (X) × 100 (Y): its corners are the stock footprint's
    const a = s.toStock(CORNER)
    const b = s.toStock([CORNER[0] + 60, CORNER[1] + 100, CORNER[2]])
    const corners = [
      [0, 0],
      [100, 0],
      [0, 60],
      [100, 60],
    ].map((c) => c.join(','))
    expect(corners).toContain(`${a[0]},${a[1]}`)
    expect(corners).toContain(`${b[0]},${b[1]}`)
    expect(Math.abs(a[0] - b[0])).toBe(100)
  })

  it('cuts at the physical tip: the tip offset (slip, tool length) moves the cut', () => {
    const s = new StockSimulation(setup())
    s.segment(seg([10, 10, -1], [40, 10, -1], { tipOffset: [0, 0, -1.5] }), WCO)
    expect(s.map.top[cellAt(s, 25, 10)]).toBeCloseTo(12 - 2.5, 5)
  })

  it('cuts with the tool in the spindle; a tool change installs the asked tool', () => {
    const s = new StockSimulation(setup())
    expect(s.spindleTool).toBe(1)
    s.segment(seg([10, 30, -1], [40, 30, -1]), WCO)
    // Ø6: 2.5 mm off the line is cut
    expect(s.map.top[cellAt(s, 25, 32.6)]).toBeLessThan(12)
    expect(s.install(2)).toBe(true)
    expect(s.spindleTool).toBe(2)
    s.segment(seg([10, 50, -1], [40, 50, -1]), WCO)
    // Ø2: 2.5 mm off the line stays
    expect(s.map.top[cellAt(s, 25, 52.6)]).toBe(12)
    expect(s.map.tool[cellAt(s, 25, 50)]).toBe(2)
    // an unknown tool leaves the spindle as it was
    expect(s.install(7)).toBe(false)
    expect(s.summary().tool).toBe(2)
  })

  it('cuts nothing without a known tool in the spindle', () => {
    const { spindle, ...none } = setup()
    expect(spindle).toBe(1)
    const s = new StockSimulation(none)
    s.segment(seg([10, 10, 5], [40, 10, -3]), WCO)
    expect(s.summary().removedVolume).toBe(0)
    expect(s.summary().tool).toBeUndefined()
  })

  it('a rapid into material is rapidInMaterial, with its line and position', () => {
    const s = new StockSimulation(setup())
    s.segment(seg([10, 10, 5], [10, 10, -2], { kind: 'rapid' }), WCO, () => 42)
    const f = s.summary().findings
    expect(f).toEqual([
      { kind: 'rapidInMaterial', motion: 'rapid', line: 42, at: [10, 10, -2], tool: 1, depth: 2 },
    ])
    expect(s.map.flags[cellAt(s, 10, 10)]).toBe(MARK_RAPID)
  })

  it('a feed in material is no finding; neither is a rapid above the stock', () => {
    const s = new StockSimulation(setup())
    s.segment(seg([10, 10, 5], [50, 10, 5], { kind: 'rapid' }), WCO, () => 1)
    s.segment(seg([50, 10, 5], [50, 10, -2]), WCO, () => 2)
    s.segment(seg([50, 10, -2], [80, 40, -2]), WCO, () => 3)
    expect(s.summary().findings).toEqual([])
    expect(s.summary().removedVolume).toBeGreaterThan(0)
  })

  it('a jog into the stock with the spindle off is one spindleOff finding, without a line', () => {
    const s = new StockSimulation(setup())
    const lineOf = () => 99
    s.segment(seg([10, 20, 2], [10, 20, -1], { kind: 'jog', spindleOn: false }), WCO, lineOf)
    s.segment(seg([10, 20, -1], [20, 20, -1.5], { kind: 'jog', spindleOn: false }), WCO, lineOf)
    const f = s.summary().findings
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ kind: 'spindleOff', motion: 'jog', at: [20, 20, -1.5] })
    expect(f[0]!.line).toBeUndefined()
    expect(f[0]!.depth).toBeCloseTo(1.5, 5)
    expect(s.map.flags[cellAt(s, 15, 20)]).toBe(MARK_SPINDLE_OFF)
    // a later jog into the stock is a finding of its own
    s.segment(seg([20, 20, -1.5], [20, 20, 3], { kind: 'jog', spindleOn: false }), WCO)
    s.segment(seg([60, 20, 3], [60, 20, -1], { kind: 'jog', spindleOn: false }), WCO)
    expect(s.summary().findings).toHaveLength(2)
  })

  it('a brush takes nothing off with its bristles, spindle off or not; its ferrule is a finding', () => {
    const s = new StockSimulation(setup({ tools: [{ n: 1, tool: brush(12, 20) }] }))
    const before = Float32Array.from(s.map.top)
    const drag = { spindleOn: false, spindleRpm: 0 }
    s.segment(seg([-8, 30, -2], [108, 30, -2], drag), WCO)
    expect(s.map.top).toEqual(before)
    expect(s.summary().findings).toEqual([])
    // the same stroke with an end mill is one
    const mill = new StockSimulation(setup())
    mill.segment(seg([-8, 30, -2], [108, 30, -2], drag), WCO)
    expect(mill.summary().findings.map((f) => f.kind)).toContain('spindleOff')
    // 1 mm deeper than the bristles are long
    s.segment(seg([-8, 30, -21], [50, 30, -21], drag), WCO)
    expect(s.summary().findings.map((f) => f.kind)).toContain('spindleOff')
  })

  it('in laser mode the tool cuts nothing: touching the stock is a crash, and no tool none (LZ4)', () => {
    const laser = { mode: 'M4' as const, s: 600, mean: 600, peak: 600 }
    const s = new StockSimulation(setup())
    // a mark at its focus height: the beam takes no material
    s.segment(seg([10, 20, 5], [20, 20, 5], { laser }), WCO)
    expect(s.summary()).toMatchObject({ findings: [], removedVolume: 0 })
    s.segment(seg([10, 20, -1], [20, 20, -1], { laser }), WCO, () => 9)
    expect(s.summary().findings).toMatchObject([{ kind: 'spindleOff', line: 9, depth: 1 }])
    const out = new StockSimulation(setup())
    out.takeOut()
    out.segment(seg([10, 20, -1], [20, 20, -1], { laser }), WCO)
    expect(out.summary()).toMatchObject({ findings: [], removedVolume: 0 })
    expect(out.install(2)).toBe(true)
  })

  it("a probe's overtravel is no finding (it touches by design)", () => {
    const s = new StockSimulation(setup())
    s.segment(seg([10, 10, 5], [10, 10, -0.005], { kind: 'probe', spindleOn: false }), WCO)
    s.segment(seg([20, 10, 5], [20, 10, -0.5], { kind: 'probe', spindleOn: false }), WCO)
    expect(s.summary().findings).toEqual([])
  })

  it('a feed below the top beside the stock is outsideStock (a wrong X/Y zero)', () => {
    const s = new StockSimulation(setup())
    s.segment(seg([-20, 10, -3], [-20, 50, -3]), WCO, () => 7)
    expect(s.summary().findings).toEqual([
      { kind: 'outsideStock', motion: 'feed', line: 7, at: [-20, 50, -3], tool: 1, depth: 3 },
    ])
    // above the top beside the stock: no finding
    const t = new StockSimulation(setup())
    t.segment(seg([-20, 10, 2], [-20, 50, 2]), WCO, () => 7)
    expect(t.summary().findings).toEqual([])
  })

  it("with a known work zero the program's own air beside the stock is no finding; a G54 off is", () => {
    // DF1003: a One way facing row enters at depth R + 1.5 mm past the stock's side and runs off the
    // far side; the plan expects air there
    const row = (s: StockSimulation, wco: Vec3) => {
      s.segment(seg([104.5, 10, -0.5], [103.5, 10, -0.5]), wco, () => 5)
      s.segment(seg([103.5, 10, -0.5], [60, 10, -0.5]), wco, () => 5)
      s.segment(seg([-3.5, 10, -0.5], [-4.5, 10, -0.5]), wco, () => 6)
    }
    const exact = new StockSimulation(setup({ workZero: CORNER }))
    row(exact, WCO)
    expect(exact.summary().findings).toEqual([])
    // G54 3 mm too far left: a feed the program put over the stock's edge (work X −0.5 → −3.5)
    // runs beside it, an air cut where material should be
    const off = new StockSimulation(setup({ workZero: CORNER }))
    off.segment(seg([-3.5, 10, -0.5], [-6.5, 10, -0.5]), [WCO[0] - 3, WCO[1], WCO[2]], () => 6)
    expect(off.summary().findings).toMatchObject([{ kind: 'outsideStock', line: 6, depth: 0.5 }])
    // unknown zero: every feed beside the stock counts
    const unknown = new StockSimulation(setup())
    row(unknown, WCO)
    expect(unknown.summary().findings.map((f) => [f.kind, f.line])).toEqual([
      ['outsideStock', 5],
      ['outsideStock', 6],
    ])
  })

  it('past the bottom by more than a breakthrough is throughBottom', () => {
    const s = new StockSimulation(setup())
    // a through profile's 0.5 mm breakthrough: fine
    s.segment(seg([10, 10, 2], [10, 10, -12.5]), WCO, () => 3)
    expect(s.summary().findings).toEqual([])
    s.segment(seg([30, 10, 2], [30, 10, -14]), WCO, () => 4)
    expect(s.summary().findings).toEqual([
      { kind: 'throughBottom', motion: 'feed', line: 4, at: [30, 10, -14], tool: 1, depth: 2 },
    ])
  })

  it("a drill's point may go deeper; a retract from a deep point is no finding", () => {
    const s = new StockSimulation(setup({ tools: [{ n: 1, tool: drill(6, 118) }] }))
    // the point is 3 / tan 59° ≈ 1.8 mm long: 0.5 mm breakthrough + the point
    s.segment(seg([10, 10, 2], [10, 10, -14.3]), WCO, () => 3)
    s.segment(seg([10, 10, -14.3], [10, 10, 5], { kind: 'rapid' }), WCO, () => 4)
    expect(s.summary().findings).toEqual([])
    s.segment(seg([30, 10, 2], [30, 10, -16]), WCO, () => 5)
    expect(s.summary().findings).toMatchObject([{ kind: 'throughBottom', line: 5, depth: 4 }])
  })

  it('a rapid plunge flushed in pieces counts its whole depth into material', () => {
    const s = new StockSimulation(setup())
    const rapid = { kind: 'rapid' as const, partial: true }
    s.segment(seg([10, 10, 5], [10, 10, -0.4], rapid), WCO, () => 8)
    s.segment(seg([10, 10, -0.4], [10, 10, -1], { ...rapid, partial: false }), WCO, () => 8)
    expect(s.summary().findings).toMatchObject([{ kind: 'rapidInMaterial', line: 8, depth: 1 }])
  })

  it(`lists the first ${FINDINGS_LISTED} findings and counts the rest; a reset clears them`, () => {
    const s = new StockSimulation(setup())
    for (let i = 0; i < 25; i++) {
      const x = 3 + i * 3.8
      s.segment(seg([x, 30, 3], [x, 30, -1], { kind: 'rapid' }), WCO, () => i + 1)
    }
    const sum = s.summary()
    expect(sum.findings).toHaveLength(FINDINGS_LISTED)
    expect(sum.findings[0]!.line).toBe(1)
    expect(sum.more).toBe(5)
    const rev = sum.revision
    s.reset()
    expect(s.summary()).toMatchObject({ findings: [], removedVolume: 0 })
    expect(s.summary().more).toBeUndefined()
    expect(s.summary().revision).toBeGreaterThan(rev)
    expect(s.map.top.every((t) => t === 12)).toBe(true)
  })
})

describe('StockSimulation: probing the cut stock (DF227 SM5, run-simulation.md#implementation-sm5)', () => {
  /** A physical point from setup coordinates (relative to the corner, Z 0 on the up face). */
  const P = (x: number, y: number, z: number): Vec3 => [CORNER[0] + x, CORNER[1] + y, CORNER[2] + z]
  const flat6 = toolProfile(endMill(6))
  /** Sweeps a feed path (setup coordinates) with tool 1. */
  const cut = (s: StockSimulation, path: Vec3[]) => {
    for (let k = 1; k < path.length; k++) s.segment(seg(path[k - 1]!, path[k]!), WCO)
  }
  /** A 46 × 26 × 4 mm pocket, X 17…63, Y 17…43 (rows 5 mm apart with the 6 mm tool). */
  const pocket = (s: StockSimulation) => {
    const path: Vec3[] = [[20, 20, 5]]
    for (const y of [20, 25, 30, 35, 40]) path.push([20, y, -4], [60, y, -4])
    cut(s, path)
  }

  it('raw stock: the top and the edges are exact; the box and the surface under a tool', () => {
    const s = new StockSimulation(setup())
    expect(s.touches(flat6, P(50, 30, 0.001))).toBe(false)
    expect(s.touches(flat6, P(50, 30, 0))).toBe(true)
    // the tool's side at each edge
    expect(s.touches(flat6, P(-3.001, 30, -5))).toBe(false)
    expect(s.touches(flat6, P(-2.999, 30, -5))).toBe(true)
    expect(s.touches(flat6, P(103.001, 30, -5))).toBe(false)
    expect(s.touches(flat6, P(102.999, 30, -5))).toBe(true)
    expect(s.touches(flat6, P(50, -3.001, -5))).toBe(false)
    expect(s.touches(flat6, P(50, 63.001, -5))).toBe(false)
    expect(s.touches(flat6, P(50, 62.999, -5))).toBe(true)
    // the body stands above the tip: beside the stock below its bottom still touches its side
    expect(s.touches(flat6, P(-2.999, 30, -20))).toBe(true)
    // a corner: the distance to the corner point
    const d = 3 / Math.SQRT2
    expect(s.touches(flat6, P(-d - 0.001, -d - 0.001, -5))).toBe(false)
    expect(s.touches(flat6, P(-d + 0.001, -d + 0.001, -5))).toBe(true)
    expect(s.box()).toEqual({ min: [-250, -200, -42], max: [-150, -140, -30] })
    expect(s.surfaceUnder(P(50, 30, 5), 3)).toBe(-30)
    expect(s.surfaceUnder(P(-1, 30, 5), 3)).toBe(-30)
    expect(s.surfaceUnder(P(-10, 30, 5), 3)).toBeUndefined()
    // SM5b: a plate laid there rests on the bed, the stock's bottom; on the stock unchanged
    expect(s.bed).toBe(-42)
    expect(s.restUnder(P(-10, 30, 5), 3)).toBe(-42)
    expect(s.restUnder(P(50, 30, 5), 3)).toBe(-30)
    expect(s.restUnder(P(-1, 30, 5), 3)).toBe(-30)
  })

  it('a pocket: the floor reads the floor, the wall within a cell, nothing cut away touches', () => {
    const s = new StockSimulation(setup())
    pocket(s)
    expect(s.surfaceUnder(P(40, 30, 5), 3)).toBeCloseTo(-34, 4)
    // SM5b: the plate on the floor, not the bed
    expect(s.restUnder(P(40, 30, 5), 3)).toBeCloseTo(-34, 4)
    expect(s.touches(flat6, P(40, 30, -3.99))).toBe(false)
    expect(s.touches(flat6, P(40, 30, -4))).toBe(true)
    // where the tool cut it does not touch the walls it left (the sweep's own reach)
    expect(s.touches(flat6, P(60, 40, -3.5))).toBe(false)
    expect(s.touches(flat6, P(20, 20, -3.5))).toBe(false)
    // probing the X+ wall (at 63) from inside: within one cell beyond it
    const scene = { targets: [{ kind: 'stockMap' as const, map: s, tool: flat6 }] }
    const tip = { shape: 'cylinder' as const, radius: 0 }
    const hit = firstChange(scene, tip, P(40, 30, -2), P(70, 30, -2), true)!
    const wall = hit[0] - CORNER[0] + 3
    expect(wall).toBeGreaterThanOrEqual(63 - 1e-6)
    expect(wall).toBeLessThanOrEqual(63 + 0.5)
    // above the rim the same move touches nothing
    expect(firstChange(scene, tip, P(40, 30, 0.5), P(70, 30, 0.5), true)).toBeUndefined()
  })

  it('a through hole: nothing under it and nothing to touch, as on the machine', () => {
    const s = new StockSimulation(setup())
    cut(s, [
      [50, 30, 5],
      [50, 30, -13],
    ])
    expect(s.surfaceUnder(P(50, 30, 5), 2)).toBeUndefined()
    // SM5b: a plate laid over it rests on the bed under the stock
    expect(s.restUnder(P(50, 30, 5), 2)).toBe(-42)
    expect(s.touches(toolProfile(endMill(4)), P(50, 30, -20))).toBe(false)
    expect(s.touches(flat6, P(50, 30, -20))).toBe(false)
    expect(s.touches(flat6, P(50, 30.5, -6))).toBe(true)
    // a seek down through it misses
    const scene = { targets: [{ kind: 'stockMap' as const, map: s }] }
    const point = { shape: 'cylinder' as const, radius: 0 }
    expect(firstChange(scene, point, P(50, 30, 5), P(50, 30, -30), true)).toBeUndefined()
  })

  it("a probe's overtravel and the way back out along it are not cut; a drag out of it is", () => {
    const s = new StockSimulation(setup())
    const probe = { kind: 'probe' as const, spindleOn: false }
    s.segment(seg([50, 30, 3], [50, 30, 0], probe), WCO)
    s.segment(seg([50, 30, 0], [50, 30, -0.1], { ...probe, overtravel: true }), WCO)
    s.segment(seg([50, 30, -0.1], [50, 30, -0.15], { ...probe, overtravel: true }), WCO)
    // backing off in two pieces, the first still inside the dent
    s.segment(seg([50, 30, -0.15], [50, 30, -0.05], probe), WCO)
    s.segment(seg([50, 30, -0.05], [50, 30, 1], probe), WCO)
    expect(s.map.removedVolume).toBe(0)
    expect(s.touches(flat6, P(50, 30, 0))).toBe(true)
    expect(s.touches(flat6, P(50, 30, 0.001))).toBe(false)
    // pressed in again, then moved sideways: that cuts
    s.segment(seg([50, 30, 1], [50, 30, 0], probe), WCO)
    s.segment(seg([50, 30, 0], [50, 30, -0.2], { ...probe, overtravel: true }), WCO)
    s.segment(seg([50, 30, -0.2], [60, 30, -0.2], { kind: 'jog', spindleOn: false }), WCO)
    expect(s.map.removedVolume).toBeGreaterThan(0)
  })

  it("the tool's shape: a ball and a V-bit touch with their surface", () => {
    const s = new StockSimulation(setup())
    const ball = toolProfile({ ...bullNose(6, 3), type: 'ballEndMill' })
    const vee = toolProfile(chamferMill(6, 90))
    // the axis 1 mm beside the X− edge: a ball's surface there is 3 − √8 above its tip
    const rise = 3 - Math.sqrt(8)
    expect(s.touches(ball, P(-1, 30, -rise + 0.001))).toBe(false)
    expect(s.touches(ball, P(-1, 30, -rise - 0.001))).toBe(true)
    expect(s.touches(flat6, P(-1, 30, -rise + 0.001))).toBe(true)
    // a 90° V-bit: its cone rises 1 mm at 1 mm
    expect(s.touches(vee, P(-1, 30, -0.999))).toBe(false)
    expect(s.touches(vee, P(-1, 30, -1.001))).toBe(true)
    // its point over a cell centre touches the top; between centres it reads by the centres (as
    // the sweep cuts), here 0.25 mm away: the cone 0.25 mm up
    expect(s.touches(vee, P(50.25, 30.25, 0))).toBe(true)
    expect(s.touches(vee, P(50, 30.25, -0.249))).toBe(false)
    expect(s.touches(vee, P(50, 30.25, -0.251))).toBe(true)
  })

  it('a bottom setup: the same physical surfaces, swept from below in the stock frame', () => {
    const s = new StockSimulation(setup({ direction: '-z' }))
    expect(s.touches(flat6, P(50, 30, 0.001))).toBe(false)
    expect(s.touches(flat6, P(50, 30, 0))).toBe(true)
    expect(s.touches(flat6, P(-3.001, 30, -5))).toBe(false)
    expect(s.touches(flat6, P(-2.999, 30, -5))).toBe(true)
    expect(s.box()).toEqual({ min: [-250, -200, -42], max: [-150, -140, -30] })
    pocket(s)
    expect(s.surfaceUnder(P(40, 30, 5), 3)).toBeCloseTo(-34, 4)
    expect(s.touches(flat6, P(40, 30, -3.99))).toBe(false)
    expect(s.touches(flat6, P(40, 30, -4))).toBe(true)
    // SM5b: the bed under the turned stock is still its physical bottom
    expect(s.bed).toBe(-42)
    expect(s.restUnder(P(40, 30, 5), 3)).toBeCloseTo(-34, 4)
    expect(s.restUnder(P(-10, 30, 5), 3)).toBe(-42)
  })
})

describe('StockSimulation: setup changes carry the stock (DF227 SM6, run-simulation.md#implementation-sm6)', () => {
  /** A segment in the setup coordinates of a setup laid at `corner`. */
  const segAt = (corner: Vec3, from: Vec3, to: Vec3, over: Partial<MotionSegment> = {}) => {
    const m = (p: Vec3): Vec3 => [p[0] + corner[0], p[1] + corner[1], p[2] + corner[2]]
    return seg([0, 0, 0], [0, 0, 0], { from: m(from), to: m(to), ...over })
  }
  /** A 10 × 6 mm pocket `depth` deep about the stock's centre (50, 30), Ø6 flat. */
  const pocketAt = (s: StockSimulation, depth: number) => {
    const c = s.setup.corner
    s.segment(segAt(c, [50, 30, 5], [50, 30, -depth]), c)
    s.segment(segAt(c, [50, 30, -depth], [45, 30, -depth]), c)
    s.segment(segAt(c, [45, 30, -depth], [55, 30, -depth]), c)
  }
  const empty = (s: StockSimulation, x: number, y: number) => {
    const k = cellAt(s, x, y)
    return s.map.top[k]! <= s.map.bot(k)
  }
  const bottom = (over: Partial<SimulationLayout> = {}): SimulationLayout => ({
    setupId: 'bottom',
    direction: '-z',
    rotation: 0,
    // X/Y deliberately elsewhere: an unplaced setup turns in place
    corner: [0, 0, -30],
    tools: [{ n: 1, tool: endMill(6) }],
    spindle: 1,
    workZero: [0, 0, -30],
    ...over,
  })

  it('a bottom setup turned in place: through where both pockets meet, the footprint kept', () => {
    const s = new StockSimulation(setup({ setupId: 'top' }))
    pocketAt(s, 7)
    expect(empty(s, 50, 30)).toBe(false)
    const before = s.box()
    const revision = s.map.revision
    expect(s.lay(bottom())).toBe(true)
    expect(s.fromBelow).toBe(true)
    expect(s.setup.setupId).toBe('bottom')
    // turned about its centre: the same footprint, on the same bed
    expect(s.box()).toEqual(before)
    expect(s.setup.corner).toEqual(CORNER)
    // the work zero moved with the corner
    expect(s.setup.workZero).toEqual(CORNER)
    expect(s.map.revision).toBeGreaterThan(revision)
    // the cut is kept: setup 1's pocket is seen from the other side
    expect(s.map.top[cellAt(s, 50, 30)]).toBeCloseTo(5, 4)
    pocketAt(s, 7)
    expect(empty(s, 50, 30)).toBe(true)
    expect(empty(s, 20, 30)).toBe(false)
    expect(s.map.top[cellAt(s, 20, 30)]).toBe(12)
    expect(s.map.bot(cellAt(s, 20, 30))).toBe(0)
    // laying the same setup again changes nothing
    expect(s.lay(bottom())).toBe(false)
  })

  // Hardening DF551 (UX audit 3 M6, verified): after setup 1 (bottom up) faced 2 mm off the whole
  // up face, the stock turned for the top setup has its top, the face the plan's Z0 is on, where
  // the laid work zero is: the faced side lies down, so the top is uncut and Z0 on it is right.
  it('faced 2 mm from below, then turned: the top is where the work zero is (M6)', () => {
    const down = new StockSimulation(setup({ setupId: 'bottom', direction: '-z' }))
    const c = down.setup.corner
    // face the whole up face (the stock's bottom) 2 mm deep, rows 5 mm apart with the Ø6 tool
    down.segment(segAt(c, [-4, -3, 5], [-4, -3, -2]), c)
    for (let y = -3; y <= 63; y += 5) {
      down.segment(segAt(c, [-4, y, -2], [104, y, -2]), c)
      down.segment(segAt(c, [104, y, -2], [104, y + 5, -2]), c)
      down.segment(segAt(c, [104, y + 5, -2], [-4, y + 5, -2]), c)
    }
    // the up face is 2 mm lower everywhere
    expect(down.surfaceUnder([c[0] + 50, c[1] + 30, c[2] + 5], 3)).toBeCloseTo(c[2] - 2, 4)
    expect(down.surfaceUnder([c[0] + 1, c[1] + 1, c[2] + 5], 0.5)).toBeCloseTo(c[2] - 2, 4)
    const top: SimulationLayout = {
      setupId: 'top',
      direction: '+z',
      rotation: 0,
      // the plan lays every flat setup with its up face at the same machine Z
      corner: c,
      tools: [{ n: 1, tool: endMill(6) }],
      spindle: 1,
      workZero: c,
    }
    expect(down.lay(top)).toBe(true)
    const z0 = down.setup.workZero![2]
    // the top is uncut and at Z0, over the whole stock (the facing is underneath now)
    for (const [x, y] of [
      [50, 30],
      [1, 1],
      [99, 59],
    ] as const)
      expect(down.surfaceUnder([c[0] + x, c[1] + y, z0 + 5], 0.5)).toBeCloseTo(z0, 4)
    // 10 mm of material under it, not 12: the nominal box still spans 12 (the bed under it)
    const k = cellAt(down, 50, 30)
    expect(down.map.top[k]! - down.map.bot(k)).toBeCloseTo(10, 4)
    expect(down.box().max[2] - down.box().min[2]).toBe(12)
  })

  it('a placed setup lies at its placement; a quarter turn in place keeps the centre', () => {
    const s = new StockSimulation(setup({ setupId: 'top' }))
    expect(s.lay(bottom({ placed: true, corner: [-400, -300, -32] }))).toBe(true)
    expect(s.setup.corner).toEqual([-400, -300, -32])
    expect(s.box()).toEqual({ min: [-400, -300, -44], max: [-300, -240, -32] })
    const t = new StockSimulation(setup({ setupId: 'top' }))
    const centre = (b: { min: Vec3; max: Vec3 }) => [
      (b.min[0] + b.max[0]) / 2,
      (b.min[1] + b.max[1]) / 2,
    ]
    const was = centre(t.box())
    t.lay(bottom({ rotation: 90 }))
    const b = t.box()
    expect(centre(b)).toEqual(was)
    // turned: 60 along X, 100 along Y
    expect([b.max[0] - b.min[0], b.max[1] - b.min[1]]).toEqual([60, 100])
  })

  it('the next tile of a group is the stock pushed by its step, not turned', () => {
    const tile = { group: 'g', axis: 'x' as const, step: 240 }
    const s = new StockSimulation(setup({ setupId: 't1', tile: { ...tile, index: 0 } }))
    expect(
      s.lay({
        setupId: 't2',
        direction: '+z',
        rotation: 0,
        corner: [0, 0, -30],
        tile: { ...tile, index: 1 },
        tools: [{ n: 1, tool: endMill(6) }],
        workZero: [10, 20, -30],
      }),
    ).toBe(true)
    expect(s.fromBelow).toBe(false)
    expect(s.setup.corner).toEqual([CORNER[0] - 240, CORNER[1], -30])
    expect(s.setup.workZero).toEqual([10 + CORNER[0] - 240, 20 + CORNER[1], -30])
  })

  it("each setup's own tool table: the tool in the spindle stays, under the new setup's T", () => {
    const s = new StockSimulation(setup({ setupId: 'top' }))
    s.segment(seg([10, 10, 5], [10, 10, -1]), WCO)
    expect(s.map.tool[cellAt(s, 10, 10)]).toBe(1)
    // setup 2 numbers its tools in its own order: the 2 mm first, the 6 mm (in the spindle) second
    s.lay(
      bottom({
        tools: [
          { n: 1, tool: endMill(2) },
          { n: 2, tool: endMill(6) },
        ],
      }),
    )
    expect(s.spindleTool).toBe(2)
    expect(s.summary().tool).toBe(2)
    expect(s.install(1)).toBe(true)
    s.segment(segAt(s.setup.corner, [80, 30, 5], [80, 30, -1]), s.setup.corner)
    // the map's tool byte is plan-wide: the 6 mm stays 1, the 2 mm (setup 1's T2) is 2
    expect(s.map.tool[cellAt(s, 80, 30)]).toBe(2)
    expect(s.map.tool[cellAt(s, 10, 10)]).toBe(1)
  })

  it('a tool the next setup does not list stays in the spindle and still cuts (T unknown)', () => {
    const s = new StockSimulation(setup({ setupId: 'top' }))
    s.lay(bottom({ tools: [{ n: 1, tool: endMill(3) }] }))
    expect(s.spindleTool).toBeUndefined()
    expect(s.summary().tool).toBeUndefined()
    expect(s.spindleProfile?.radius).toBe(3)
    const c = s.setup.corner
    s.segment(segAt(c, [30, 30, 5], [30, 30, -1], { rapid: true, kind: 'rapid' }), c)
    expect(s.summary().removedVolume).toBeGreaterThan(0)
    expect(s.summary().findings[0]).toMatchObject({ kind: 'rapidInMaterial', tool: 0 })
    // a new tool gets the next plan-wide index
    expect(s.install(1)).toBe(true)
    s.segment(segAt(c, [80, 30, 5], [80, 30, -1]), c)
    expect(s.map.tool[cellAt(s, 80, 30)]).toBe(3)
  })

  it('without a tool in the spindle the next setup gets its first one', () => {
    const { spindle: _, ...none } = setup({ setupId: 'top' })
    const s = new StockSimulation(none)
    s.lay(bottom())
    expect(s.spindleTool).toBe(1)
  })

  it('turned over by hand (a side setup): left–right or front–back, on the same bed', () => {
    const s = new StockSimulation(setup({ setupId: 'top', workZero: CORNER }))
    pocketAt(s, 4)
    const before = s.box()
    s.turnOver('leftRight')
    expect(s.fromBelow).toBe(true)
    expect(s.box()).toEqual(before)
    // the stock's left end lies right now: stock x 0 at the box's max X
    expect(s.fromStock([0, 0, 0])[0]).toBeCloseTo(before.max[0], 9)
    expect(s.fromStock([0, 0, 0])[1]).toBeCloseTo(before.min[1], 9)
    // the work zero on it is unknown; any setup lays next
    expect(s.setup.workZero).toBeUndefined()
    expect(s.setup.setupId).toBeUndefined()
    s.turnOver('frontBack')
    expect(s.fromBelow).toBe(false)
    expect(s.fromStock([0, 0, 0])[1]).toBeCloseTo(before.max[1], 9)
    expect(s.box()).toEqual(before)
    // the pocket kept through both turns
    expect(s.map.top[cellAt(s, 50, 30)]).toBeCloseTo(8, 4)
  })
})

describe('StockSimulation: practice errors and start state (DF227 SM8, run-simulation.md#implementation-sm8)', () => {
  const practised = (seed: number, over: Partial<SimulationSetup> = {}) =>
    new StockSimulation(setup({ setupId: 'top', workZero: CORNER, practice: { seed }, ...over }))
  /** The laid stock's front-left corner of its up face (stock x 0, y 0, top), MPos. */
  const corner = (s: StockSimulation) => s.fromStock([0, 0, STOCK.thickness])
  /** The stock's twist about Z (rad): the direction of its X edge. */
  const twist = (s: StockSimulation) => {
    const a = s.fromStock([0, 0, 0])
    const b = s.fromStock([STOCK.length, 0, 0])
    return Math.atan2(b[1] - a[1], b[0] - a[0])
  }
  const bottomLayout: SimulationLayout = {
    setupId: 'bottom',
    direction: '-z',
    rotation: 0,
    corner: CORNER,
    tools: [{ n: 1, tool: endMill(6) }],
    spindle: 1,
    workZero: CORNER,
  }

  it('off: the stock lies exactly where the setup says, every tool the same length', () => {
    const s = new StockSimulation(setup({ workZero: CORNER }))
    expect(s.practice).toBe(false)
    expect(corner(s)).toEqual(CORNER)
    expect(s.workZero).toEqual(CORNER)
    s.install(2)
    expect(s.toolLength).toBe(0)
  })

  it('misplacement: a few mm and a small twist, the same for the same seed, other for another', () => {
    const a = practised(7)
    const b = practised(7)
    const c = practised(8)
    expect(a.practice).toBe(true)
    expect(a.pose()).toEqual(b.pose())
    expect(a.pose()).not.toEqual(c.pose())
    for (const seed of [1, 2, 3, 7, 8, 1234, 0xffffffff]) {
      const s = practised(seed)
      // the centre moves by the shift (1–3 mm per axis); the twist turns it about the centre
      const centre = s.fromStock([STOCK.length / 2, STOCK.width / 2, 0])
      const dx = centre[0] - (CORNER[0] + STOCK.length / 2)
      const dy = centre[1] - (CORNER[1] + STOCK.width / 2)
      for (const d of [dx, dy]) {
        expect(Math.abs(d)).toBeGreaterThanOrEqual(1 - 1e-9)
        expect(Math.abs(d)).toBeLessThanOrEqual(3 + 1e-9)
      }
      expect(Math.abs(twist(s))).toBeLessThanOrEqual((0.5 * Math.PI) / 180 + 1e-12)
      // still on the bed, flat: the up face where the setup says in Z
      expect(corner(s)[2]).toBeCloseTo(CORNER[2], 9)
      expect(s.bed).toBeCloseTo(CORNER[2] - STOCK.thickness, 9)
      // the setup's work zero moves with the stock (Zero at stock corner finds the real corner)
      const wz = s.workZero!
      expect(wz[0]).toBeCloseTo(corner(s)[0], 9)
      expect(wz[1]).toBeCloseTo(corner(s)[1], 9)
      // the nominal setup is unchanged
      expect(s.setup.corner).toEqual(CORNER)
    }
  })

  it('the misplaced stock is cut where it really lies, and probing reads it there', () => {
    const s = practised(7)
    const exact = new StockSimulation(setup())
    // a plunge at the nominal corner + (20, 20): in the stock frame elsewhere than without errors
    s.segment(seg([20, 20, 5], [20, 20, -2]), WCO)
    exact.segment(seg([20, 20, 5], [20, 20, -2]), WCO)
    const p = s.toStock([CORNER[0] + 20, CORNER[1] + 20, CORNER[2] - 2])
    expect(s.map.top[cellAt(s, p[0], p[1])]).toBeCloseTo(10, 4)
    // the plunge lies 1–3 mm off where it would on an exactly laid stock
    expect(Math.abs(p[0] - 20)).toBeGreaterThan(0.9)
    expect(Math.abs(p[1] - 20)).toBeGreaterThan(0.9)
    expect(exact.map.top[cellAt(exact, 20, 20)]).toBeCloseTo(10, 4)
    // the raw corner reads at the real corner: just inside it touches, outside not
    const c = corner(s)
    const tip = toolProfile(endMill(0.2))
    expect(s.touches(tip, s.fromStock([0.5, 0.5, STOCK.thickness - 0.01]))).toBe(true)
    expect(s.touches(tip, s.fromStock([-0.5, -0.5, STOCK.thickness - 0.01]))).toBe(false)
    expect(s.touches(tip, [c[0] + 0.5, c[1] + 0.5, c[2] + 0.01])).toBe(false)
  })

  it('tool lengths: the first tool is the reference, each other one seeded within 2–10 mm', () => {
    const s = practised(7)
    expect(s.toolLength).toBe(0)
    s.install(2)
    const l = s.toolLength
    expect(Math.abs(l)).toBeGreaterThanOrEqual(2)
    expect(Math.abs(l)).toBeLessThanOrEqual(10)
    expect(practised(7, { spindle: 2 }).toolLength).toBe(l)
    // the same tool back in the spindle: the same length
    s.install(1)
    expect(s.toolLength).toBe(0)
    s.install(2)
    expect(s.toolLength).toBe(l)
    const lengths = new Set(
      [1, 2, 3, 4, 5, 6].map((seed) => practised(seed, { spindle: 2 }).toolLength),
    )
    expect(lengths.size).toBeGreaterThan(1)
  })

  it('switched on and off while simulating: laid again, the cut kept', () => {
    const s = new StockSimulation(setup({ setupId: 'top', workZero: CORNER }))
    s.segment(seg([20, 20, 5], [20, 20, -2]), WCO)
    const removed = s.map.removedVolume
    const rev = s.map.revision
    s.setPractice(7)
    expect(s.pose()).toEqual(practised(7).pose())
    expect(s.map.removedVolume).toBe(removed)
    expect(s.map.top[cellAt(s, 20, 20)]).toBeCloseTo(10, 4)
    expect(s.map.revision).toBeGreaterThan(rev)
    s.setPractice(undefined)
    expect(corner(s)).toEqual(CORNER)
  })

  it('a setup change lays it with a new error, the same for the same seed', () => {
    const s = practised(7)
    const first = s.pose()
    s.lay(bottomLayout)
    expect(s.fromBelow).toBe(true)
    expect(s.pose()).not.toEqual(first)
    const again = practised(7)
    again.lay(bottomLayout)
    expect(again.pose()).toEqual(s.pose())
  })

  it('Lay stock at work zero: square and exact under G54 in X/Y, on the bed, the cut kept', () => {
    const s = practised(7)
    s.segment(seg([20, 20, 5], [20, 20, -2]), WCO)
    const removed = s.map.removedVolume
    const g54: Vec3 = [-240, -190, -10]
    expect(s.layAtZero(g54)).toBe(true)
    const wz = s.workZero!
    expect(wz[0]).toBeCloseTo(-240, 9)
    expect(wz[1]).toBeCloseTo(-190, 9)
    expect(wz[2]).toBeCloseTo(CORNER[2], 9)
    expect(twist(s)).toBeCloseTo(0, 12)
    expect(corner(s)[0]).toBeCloseTo(-240, 9)
    expect(corner(s)[1]).toBeCloseTo(-190, 9)
    expect(s.bed).toBeCloseTo(CORNER[2] - STOCK.thickness, 9)
    expect(s.map.removedVolume).toBe(removed)
    // without a known work zero (turned by hand) it cannot
    s.turnOver('leftRight')
    expect(s.layAtZero(g54)).toBe(false)
  })

  it('start state: Reset stock lays it; a preset change or a wrong grid drops it', () => {
    const s = new StockSimulation(setup())
    const n = s.map.nu * s.map.nv
    const top = new Float32Array(n).fill(STOCK.thickness)
    const under = new Float32Array(n)
    top[cellAt(s, 50, 30)] = 4
    expect(s.setStart({ top: new Float32Array(3), under: new Float32Array(3) })).toBe(false)
    expect(s.asCut).toBe(false)
    expect(s.setStart({ top, under })).toBe(true)
    expect(s.asCut).toBe(true)
    expect(s.map.top[cellAt(s, 50, 30)]).toBe(4)
    expect(s.map.removedVolume).toBe(0)
    s.segment(seg([20, 20, 5], [20, 20, -2]), WCO)
    s.reset()
    expect(s.map.top[cellAt(s, 20, 20)]).toBe(STOCK.thickness)
    expect(s.map.top[cellAt(s, 50, 30)]).toBe(4)
    s.setPreset('fast')
    expect(s.asCut).toBe(false)
    expect(s.map.top.every((h) => h === STOCK.thickness)).toBe(true)
    expect(s.setStart(undefined)).toBe(true)
  })
})

describe('StockSimulation: holder and shank against the simulated stock (stock model SM-9)', () => {
  // a Ø6 set 8 mm out in an ER11 (nut Ø19 × 12, body Ø52): the stock is 12 thick
  const envelope = stockEnvelope({ diameter: 6, fluteLength: 25 }, 8, {
    nutDiameter: 19,
    nutLength: 12,
    bodyDiameter: 52,
  })
  const held = (over: Partial<SimulationSetup> = {}) =>
    setup({ tools: [{ n: 1, tool: endMill(6), envelope }], ...over })
  /** A 40 × 40 cavity (X30–70, Y10–50 cut by the tool's centre at X33–67, Y13–47) to Z−6. */
  const cavity = (s: StockSimulation) => {
    for (let z = -2; z >= -6; z -= 2)
      for (let y = 13; y <= 47; y += 4) s.segment(seg([33, y, z], [67, y, z]), WCO)
  }

  it('the nut dips into a wide cavity: no finding; beside its wall: `holder`, the nut', () => {
    const s = new StockSimulation(held())
    expect(SimulationSetupSchema.safeParse(held()).success).toBe(true)
    cavity(s)
    expect(s.summary().findings).toEqual([])
    // in the middle, 4 mm deeper: the nut at Z−2 is 15 mm from every wall
    s.segment(seg([50, 30, -6], [50, 30, -10]), WCO)
    expect(s.summary().findings).toEqual([])
    // along the wall at Z−10: the nut (Z−2) meets the stock beside it
    s.segment(seg([50, 30, -10], [34, 30, -10]), WCO, () => 42)
    expect(s.summary().findings).toEqual([
      expect.objectContaining({ kind: 'holder', part: 'nut', line: 42, depth: 2, tool: 1 }),
    ])
  })

  it('a bottom setup reads its own side (from below)', () => {
    const s = new StockSimulation(held({ direction: '-z' }))
    // a plunge 10 deep into the uncut bottom: the nut is 2 mm in material
    s.segment(seg([50, 30, 2], [50, 30, -10]), WCO)
    expect(s.summary().findings).toEqual([
      expect.objectContaining({ kind: 'holder', part: 'nut', depth: 2 }),
    ])
  })

  it('a tool without an envelope is not checked (the plane rule is the plan’s)', () => {
    const s = new StockSimulation(setup())
    s.segment(seg([50, 30, 2], [50, 30, -10]), WCO)
    expect(s.summary().findings).toEqual([])
  })
})

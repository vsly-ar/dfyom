// The cone of a chamfer mill against the wall of the recess around a chamfer (hardening DF429):
// how far it reaches, how far the contour ring moves into the hole, the fit rule `recess` and the
// generator's refusal. Spec:
// docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429
import { describe, expect, it } from 'vitest'
import { generateChamfer } from '../toolpath/chamfer'
import type { ChamferOperation } from '../toolpath/model'
import { chamferInput, chamferMill } from '../toolpath/testing/fixtures'
import { expectOk } from '../../shared/testing/result'
import {
  contourHit,
  levelDepths,
  plungeHit,
  recessShift,
  type ChamferRecess,
  type Cone,
  type RecessedBevel,
} from './chamfer-recess'
import { filletHit, type FilletTool } from './fillet-tool'
import { chamferFit, toolFit } from './tool-fit'
import type { DfmTool } from './dfm'

// M4: hole Ø4.5, countersink Ø9.36, recess Ø10.36 × 2 deep
const recess: ChamferRecess = { clearance: 2.93, height: 2, room: 2.25 }
const m4 = { edgeDiameter: 4.5, diameter: 9.36, angle: 90, recess }
const bevel = (r: Partial<ChamferRecess> = {}) => ({
  width: 2.43,
  angle: 90,
  recess: { ...recess, ...r },
})
const vbit = (diameter: number, over: Partial<DfmTool> = {}): DfmTool => ({
  type: 'chamferMill',
  diameter,
  angle: 90,
  tipDiameter: 0,
  ...over,
})

describe('recessShift', () => {
  it('0 without a recess, and when the usual ring clears the wall', () => {
    expect(recessShift({ width: 2.43, angle: 90 }, { diameter: 12 })).toBe(0)
    expect(recessShift(bevel(), { diameter: 5.8 })).toBe(0)
    // a shallow recess: the cone is still within the wall where it leaves the recess
    expect(recessShift(bevel({ height: 0.4 }), { diameter: 12 })).toBe(0)
    expect(contourHit(bevel({ height: 0.4 }), { diameter: 12 })).toBeUndefined()
    expect(contourHit(bevel({ height: 0.6 }), { diameter: 12 })?.reach).toBeCloseTo(3.03, 9)
  })

  it('moves the ring so DC just meets the wall', () => {
    expect(recessShift(bevel(), { diameter: 6.35 })).toBeCloseTo(3.175 - 2.93, 9)
    expect(recessShift(bevel(), { diameter: 8 })).toBeCloseTo(4 - 2.93, 9)
    // a tipped one: the cutting edge (DC − dt) / 2 reaches from the edge
    expect(recessShift(bevel(), { diameter: 8, tipDiameter: 1 })).toBeCloseTo(3.5 - 2.93, 9)
  })

  it('undefined when no ring clears it: too wide, no room, the bottom in the way', () => {
    expect(recessShift(bevel(), { diameter: 12 })).toBeUndefined()
    expect(recessShift({ ...bevel(), recess: { clearance: 2.93 } }, { diameter: 8 })).toBe(
      undefined,
    )
    // the tip goes to 2.43 + 1.07 = 3.5
    expect(recessShift(bevel({ bore: 3.5 }), { diameter: 8 })).toBeCloseTo(1.07, 9)
    expect(recessShift(bevel({ bore: 3.4 }), { diameter: 8 })).toBeUndefined()
    // cut in levels: no ring moves
    expect(recessShift(bevel(), { diameter: 4 })).toBe(0)
  })
})

describe('chamferFit, rule recess', () => {
  it('a plunged V-bit fits a recess at least its DC wide', () => {
    expect(plungeHit(m4, { diameter: 10 })).toBeUndefined()
    expect(plungeHit(m4, { diameter: 10.5 })?.reach).toBeCloseTo(3, 9)
    expect(chamferFit(vbit(10), m4)).toBeUndefined()
    expect(chamferFit(vbit(12), m4)).toMatchObject({
      rule: 'recess',
      values: { toolDiameter: 12, coneReach: 3.75, clearance: 2.93 },
    })
    expect(chamferFit(vbit(12), { ...m4, recess: { ...recess, height: 0.4 } })).toBeUndefined()
  })

  it("follows the plan's entry, and the hole's bottom", () => {
    // contoured, the Ø10 ring would move 2.07 into the 2.25 hole, its tip 4.5 deep
    expect(chamferFit(vbit(10), m4, 'contour')).toBeUndefined()
    const blind = { ...m4, recess: { ...recess, bore: 4 } }
    expect(chamferFit(vbit(10), blind)?.rule).toBe('recess')
    expect(chamferFit(vbit(8), blind)).toBeUndefined()
  })

  it('the reach rule counts the deeper tip', () => {
    const op = {
      kind: 'chamfer' as const,
      id: 'cs',
      onZ: -2,
      center: [0, 0] as const,
      edgeOf: 'hole',
      ...m4,
    }
    const stock = { length: 50, width: 50, thickness: 10 }
    expect(toolFit(vbit(8, { reach: 5.6 }), op, stock, 'metric')).toBeUndefined()
    expect(toolFit(vbit(8, { reach: 5.4 }), op, stock, 'metric')?.rule).toBe('reach')
  })
})

describe('levelDepths (DF680)', () => {
  // M6: bevel 3.72 wide, recess wall 4.22 from the hole's edge, 2 high; a 1/4" V-bit
  const tool = { diameter: 6.35 }
  const m6 = (r: Partial<ChamferRecess> = {}) => ({
    width: 3.72,
    angle: 90,
    recess: { clearance: 4.22, height: 2, ...r },
  })
  const depths = (op: RecessedBevel, t: Cone = tool) =>
    levelDepths(op, t)?.map((l) => [+l.depth.toFixed(4), l.bevel])

  it('equal levels without a wall, and when they keep off it', () => {
    const equal = [
      [1.24, true],
      [2.48, true],
      [3.72, true],
    ]
    expect(depths({ width: 3.72, angle: 90 })).toEqual(equal)
    expect(depths(m6({ clearance: 5.7 }))).toEqual(equal)
    expect(depths(m6({ height: 0.4 }))).toEqual(equal)
  })

  it("the first level on the bevel: the cone's widest part midway between rim and wall", () => {
    expect(depths(m6())).toEqual([
      [1.4625, false],
      [2.925, true],
      [3.72, true],
    ])
    // the recess as wide as the countersink: at the rim
    expect(depths(m6({ clearance: 3.72 }))?.find((l) => l[1])).toEqual([3.175, true])
    // a tip: the cutting edge is (DC − dt) / 2
    const tipped = { diameter: 6.35, tipDiameter: 0.4 }
    expect(depths(m6(), tipped)?.find((l) => l[1])).toEqual([2.725, true])
  })

  it('every level at most a step below the one before, for any angle and size', () => {
    for (const angle of [60, 82, 90, 120])
      for (const diameter of [2, 3, 6.35])
        for (const ledge of [0, 0.2, 0.5, 1]) {
          const levels = levelDepths(
            { width: 4, angle, recess: { clearance: 4 + ledge, height: 9 } },
            { diameter },
          )!
          const t = Math.tan((angle * Math.PI) / 360)
          const edge = diameter / 2 / t
          levels.forEach((l, i) =>
            expect(l.depth - (levels[i - 1]?.depth ?? 0)).toBeLessThanOrEqual(edge / 2 + 1e-9),
          )
          expect(levels.at(-1)!.depth).toBeCloseTo(4 / t, 9)
          // the first level on the bevel reaches the rim, its widest part short of the wall
          const first = levels.find((l) => l.bevel)!.depth
          expect(first).toBeLessThanOrEqual(edge + 1e-9)
          expect((edge - first) * t).toBeLessThanOrEqual(ledge + 1e-9)
        }
  })

  it('refused: the rim past the wall, a mitre at it, a wall across the air', () => {
    expect(levelDepths(m6({ clearance: 3.6 }), tool)).toBeUndefined()
    expect(recessShift(m6({ clearance: 3.6 }), tool)).toBeUndefined()
    expect(levelDepths(m6({ mitre: [{ clearance: 0.5, height: 2 }] }), tool)).toBeUndefined()
    const across = { clearance: 3, across: true as const }
    expect(levelDepths(m6({ more: [across] }), tool)).toBeUndefined()
  })
})

describe('more walls than one (DF679)', () => {
  it('each keeps the cone off at its own height', () => {
    // a low wall 2.93 away, 0.4 high; above it one 3.5 away
    const more = { height: 0.4, more: [{ clearance: 3.5 }] }
    expect(contourHit(bevel(more), { diameter: 6.9 })).toBeUndefined()
    expect(contourHit(bevel(more), { diameter: 8 })).toMatchObject({ clearance: 3.5 })
    expect(recessShift(bevel(more), { diameter: 8 })).toBeCloseTo(0.5, 9)
  })

  it('a floor fillet brings the wall nearer towards its foot', () => {
    const round = (clearance: number) => ({
      ...m4,
      recess: { clearance, height: 4, room: 2.25, fillet: { radius: 2, from: 0 } },
    })
    // the rim (2.43 from the edge) on the round's foot, and just off it
    expect(plungeHit(round(4.3), { diameter: 9.4 })).toMatchObject({
      reach: expect.closeTo(2.43, 9) as number,
    })
    expect(plungeHit(round(4.5), { diameter: 9.4 })).toBeUndefined()
    expect(recessShift(bevel(round(4.3).recess), { diameter: 9.4 })).toBeUndefined()
  })

  it('a wall across the air is nearer to a ring farther into it', () => {
    const across = bevel({ clearance: 3.5, across: true, room: 9 })
    expect(contourHit(across, { diameter: 6.9 })).toBeUndefined()
    expect(contourHit(across, { diameter: 6.9, tipDiameter: 1 })?.reach).toBeCloseTo(3.95, 9)
    expect(recessShift(across, { diameter: 8 })).toBeUndefined()
  })

  it("a fillet's tools: the shoulder of one, the first ring of the other", () => {
    const at = (clearance: number, height = 4): ChamferRecess => ({ clearance, height })
    const mill: FilletTool = { diameter: 10, tipDiameter: 4, shape: 'rounding' }
    expect(filletHit(at(3), 2, mill)).toBeUndefined()
    expect(filletHit(at(2.9), 2, mill)).toMatchObject({ reach: 3, clearance: 2.9 })
    const ball: FilletTool = { diameter: 6, shape: 'ball' }
    expect(filletHit(at(5), 2, ball)).toBeUndefined()
    expect(filletHit(at(3), 2, ball)!.reach).toBeGreaterThan(4)
    // under the ball's middle: only its round reaches a low wall
    expect(filletHit(at(3, 0.1), 2, ball)).toBeUndefined()
  })
})

describe('the tip limit of a through hole', () => {
  const plain = { edgeDiameter: 4.5, diameter: 9.36, angle: 90 }
  // the Ø8 ring's tip goes 3.5 below the face (2.43 unmoved)
  const at = (tipLimit: number) => ({
    ...m4,
    recess,
    tipLimit,
  })

  it('the moved ring keeps to it', () => {
    expect(recessShift({ width: 2.43, ...at(3.5) }, vbit(8))).toBeCloseTo(1.07, 9)
    expect(recessShift({ width: 2.43, ...at(3.4) }, vbit(8))).toBeUndefined()
    expect(chamferFit(vbit(8), at(3.5), 'contour')).toBeUndefined()
    expect(chamferFit(vbit(8), at(3.4), 'contour')?.rule).toBe('recess')
  })

  it('a ring that stays in place: no shift, its depth the fit rule’s (DF678)', () => {
    expect(recessShift({ width: 2.43, ...at(1) }, vbit(5.8))).toBe(0)
    expect(chamferFit(vbit(5.8), at(2.43), 'contour')).toBeUndefined()
    expect(chamferFit(vbit(5.8), at(2.4), 'contour')?.rule).toBe('through')
  })

  it('a plunge beyond it is judged as a contour; a plain countersink too (DF678)', () => {
    // plunged 4.68 deep; the Ø10 ring that clears the wall 4.5; without a recess the ring 2.43
    expect(chamferFit(vbit(10), at(4.68))).toBeUndefined()
    expect(chamferFit(vbit(10), at(4.6))).toBeUndefined()
    expect(chamferFit(vbit(10), at(4.4))?.rule).toBe('recess')
    for (const entry of [undefined, 'plunge', 'contour'] as const) {
      expect(chamferFit(vbit(10), { ...plain, tipLimit: 2.5 }, entry)).toBeUndefined()
      expect(chamferFit(vbit(10), { ...plain, tipLimit: 2.4 }, entry)?.rule).toBe('through')
    }
  })

  it('the reach rule reads the contour that replaces a plunge (DF678)', () => {
    const op = {
      kind: 'chamfer' as const,
      id: 'cs',
      onZ: 0,
      center: [0, 0] as const,
      edgeOf: 'hole',
      ...plain,
    }
    const stock = { length: 50, width: 50, thickness: 3 }
    const short = vbit(10, { reach: 4 })
    expect(toolFit(short, { ...op, tipLimit: 3.5 }, stock, 'metric')).toBeUndefined()
    expect(toolFit(short, { ...op, tipLimit: 5 }, stock, 'metric')?.rule).toBe('reach')
  })

  it('the generator refuses the same ring', () => {
    const op: ChamferOperation = {
      kind: 'chamfer',
      id: 'cs',
      onZ: -2,
      center: [15, 15],
      edgeOf: 'hole',
      edgeDiameter: 4.5,
      diameter: 9.36,
      angle: 90,
    }
    const run = (tipLimit: number) =>
      generateChamfer(
        chamferInput(
          { length: 30, width: 30, thickness: 5 },
          { ...op, recess, tipLimit },
          chamferMill(8),
          { entry: 'contour' },
        ),
      )
    expect(run(3.5).isOk()).toBe(true)
    expect(
      run(3.4)
        .unwrapErr()
        .issues.map((i) => i.rule),
    ).toEqual(['recess'])
  })
})

describe('generateChamfer in a through hole (DF678)', () => {
  const run = (entry: 'plunge' | 'contour', tipLimit?: number) =>
    generateChamfer(
      chamferInput(
        { length: 30, width: 30, thickness: 3 },
        {
          kind: 'chamfer',
          id: 'cs',
          onZ: 0,
          center: [15, 15],
          edgeOf: 'hole',
          edgeDiameter: 4.5,
          diameter: 9.36,
          angle: 90,
          ...(tipLimit === undefined ? {} : { tipLimit }),
        },
        chamferMill(10),
        { entry },
      ),
    )
  it('refuses a plunge and a ring below the limit, else cuts as without one', () => {
    for (const [entry, depth, rule] of [
      ['plunge', 4.68, 'plungeThrough'],
      ['contour', 2.43, 'through'],
    ] as const) {
      expect(expectOk(run(entry, depth)).passes).toEqual(expectOk(run(entry)).passes)
      expect(
        run(entry, depth - 0.01)
          .unwrapErr()
          .issues.map((i) => i.rule),
      ).toEqual([rule])
    }
  })
})

describe('generateChamfer on a recess floor', () => {
  const stock = { length: 30, width: 30, thickness: 10 }
  const op = (over: Partial<ChamferOperation> = {}): ChamferOperation => ({
    kind: 'chamfer',
    id: 'cs',
    onZ: -2,
    center: [15, 15],
    edgeOf: 'hole',
    edgeDiameter: 4.5,
    diameter: 9.36,
    angle: 90,
    ...over,
  })

  it('a tool that fits: the same moves as without a recess', () => {
    for (const [d, entry] of [
      [10, 'plunge'],
      [5.8, 'contour'],
    ] as const) {
      const run = (o: ChamferOperation) =>
        expectOk(generateChamfer(chamferInput(stock, o, chamferMill(d), { entry }))).passes
      expect(run(op({ recess }))).toEqual(run(op()))
    }
  })

  it('refuses a cone that would cut the wall, plunged and contoured', () => {
    for (const entry of ['plunge', 'contour'] as const) {
      const r = generateChamfer(chamferInput(stock, op({ recess }), chamferMill(12), { entry }))
      expect(r.unwrapErr().issues.map((i) => i.rule)).toEqual(['recess'])
    }
  })
})

// DF709, by hand: a 1 × 45° bevel, its wall 2 high. The Ø8 V-bit with a flat tip Ø2 runs 1 into the
// air and 1 deep: its radius is 2 at the edge's height and 4 at the wall's top
describe('walls at the end of a run', () => {
  const at = (w: Partial<ChamferRecess>) =>
    contourHit(
      { width: 1, angle: 90, recess: { clearance: 0, height: 2, ...w } },
      { diameter: 8, tipDiameter: 2 },
    )

  it('a wall ahead gets no credit for the axis beside the edge', () => {
    // as far as the radius, whatever lies beside: 4
    const hit = at({ ahead: { along: 3.98, from: -10, to: 10 } })!
    expect(hit.reach).toBeCloseTo(4, 9)
    expect(hit.clearance).toBeCloseTo(3.98, 9)
    expect(at({ ahead: { along: 4, from: -10, to: 10 } })).toBeUndefined()
    // beside the edge 3 is clear: the axis is 1 off
    expect(at({ clearance: 3 })).toBeUndefined()
    // it starts 1 beyond the edge, 2 from the axis
    expect(at({ ahead: { along: 3.5, from: 1, to: 10 } })).toBeUndefined()
    expect(at({ ahead: { along: 3, from: 1, to: 10 } })?.clearance).toBeCloseTo(Math.hypot(3, 2), 9)
  })

  it('past a convex corner the tool runs on by DC / 2 + width + 1', () => {
    const runOut = true as const
    expect(at({ ahead: { along: 9.98, from: -10, to: 10, runOut } })?.clearance).toBeCloseTo(
      3.98,
      9,
    )
    expect(at({ ahead: { along: 10, from: -10, to: 10, runOut } })).toBeUndefined()
  })

  it('up a ramp the tool is narrower, and off the edge after four times its depth', () => {
    const wallAt = { clearance: 0.5, height: 0 }
    // at the face it reaches 1 − along / 4 over the edge
    expect(at({ ...wallAt, ramp: { along: 1.9, turn: 0 } })?.reach).toBeCloseTo(0.525, 9)
    expect(at({ ...wallAt, ramp: { along: 2, turn: 0 } })).toBeUndefined()
    // round a corner that turns into the air the axis has the shorter way: 1 · 0.5 less
    expect(at({ ...wallAt, ramp: { along: 2.4, turn: 0.5 } })).toBeDefined()
    expect(at({ ...wallAt, ramp: { along: 2.5, turn: 0.5 } })).toBeUndefined()
    expect(at({ clearance: -9, height: 0, ramp: { along: 3.9, turn: 0 } })).toBeDefined()
    expect(at({ clearance: -9, height: 0, ramp: { along: 4.01, turn: 0 } })).toBeUndefined()
  })

  it("a level's ring within the material goes that much further at an inside corner", () => {
    // 3 wide with the sharp Ø4: the first of three levels 1 deep, its axis 2 inside the edge, radius 2
    const levels = (along: number) =>
      contourHit(
        {
          width: 3,
          angle: 90,
          recess: { clearance: 0, height: 2, ahead: { along, from: -9, to: 9 } },
        },
        { diameter: 4 },
      )
    expect(levels(3.9)?.clearance).toBeCloseTo(1.9, 9)
    expect(levels(4)).toBeUndefined()
  })

  it('a ring cannot move into the material past an open end', () => {
    expect(
      recessShift(
        {
          width: 2.43,
          angle: 90,
          recess: { ...recess, more: [{ clearance: 9, ahead: { along: 9, from: 0, to: 1 } }] },
        },
        { diameter: 12 },
      ),
    ).toBeUndefined()
  })
})

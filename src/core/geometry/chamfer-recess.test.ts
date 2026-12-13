// The cone of a chamfer mill against the wall of the recess around a chamfer (hardening DF429):
// how far it reaches, how far the contour ring moves into the hole, the fit rule `recess` and the
// generator's refusal. Spec:
// docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429
import { describe, expect, it } from 'vitest'
import { generateChamfer } from '../toolpath/chamfer'
import type { ChamferOperation } from '../toolpath/model'
import { chamferInput, chamferMill } from '../toolpath/testing/fixtures'
import { expectOk } from '../../shared/testing/result'
import { contourReach, plungeReach, recessShift, type ChamferRecess } from './chamfer-recess'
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
    expect(contourReach(bevel({ height: 0.4 }), { diameter: 12 })).toBeCloseTo(2.83, 9)
  })

  it('moves the ring so DC just meets the wall', () => {
    expect(recessShift(bevel(), { diameter: 6.35 })).toBeCloseTo(3.175 - 2.93, 9)
    expect(recessShift(bevel(), { diameter: 8 })).toBeCloseTo(4 - 2.93, 9)
    // a tipped one: the cutting edge (DC − dt) / 2 reaches from the edge
    expect(recessShift(bevel(), { diameter: 8, tipDiameter: 1 })).toBeCloseTo(3.5 - 2.93, 9)
  })

  it('undefined when no ring clears it: too wide, no room, the bottom in the way, levels', () => {
    expect(recessShift(bevel(), { diameter: 12 })).toBeUndefined()
    expect(recessShift({ ...bevel(), recess: { clearance: 2.93 } }, { diameter: 8 })).toBe(
      undefined,
    )
    // the tip goes to 2.43 + 1.07 = 3.5
    expect(recessShift(bevel({ bore: 3.5 }), { diameter: 8 })).toBeCloseTo(1.07, 9)
    expect(recessShift(bevel({ bore: 3.4 }), { diameter: 8 })).toBeUndefined()
    expect(recessShift(bevel(), { diameter: 4 })).toBeUndefined()
  })
})

describe('chamferFit, rule recess', () => {
  it('a plunged V-bit fits a recess at least its DC wide', () => {
    expect(plungeReach(m4, { diameter: 10 })).toBeCloseTo(2.75, 9)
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

describe('the tip limit of a through hole', () => {
  // the Ø8 ring's tip goes 3.5 below the face (2.43 unmoved)
  const at = (tipLimit: number) => ({
    ...m4,
    recess: { ...recess, tipLimit },
  })

  it('the moved ring keeps to it', () => {
    expect(recessShift({ width: 2.43, ...at(3.5) }, vbit(8))).toBeCloseTo(1.07, 9)
    expect(recessShift({ width: 2.43, ...at(3.4) }, vbit(8))).toBeUndefined()
    expect(chamferFit(vbit(8), at(3.5), 'contour')).toBeUndefined()
    expect(chamferFit(vbit(8), at(3.4), 'contour')?.rule).toBe('recess')
  })

  it('a ring that stays in place and a plunge do not read it', () => {
    expect(recessShift({ width: 2.43, ...at(1) }, vbit(5.8))).toBe(0)
    expect(chamferFit(vbit(5.8), at(1), 'contour')).toBeUndefined()
    expect(chamferFit(vbit(10), at(1))).toBeUndefined()
    expect(chamferFit(vbit(10), at(1), 'plunge')).toBeUndefined()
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
          { ...op, recess: { ...recess, tipLimit } },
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

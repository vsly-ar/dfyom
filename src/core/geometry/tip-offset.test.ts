// A chamfer's tip offset (hardening DF886): the V-bit's point below the bevel, in air already cut,
// clamped by each limit in turn. Spec: docs/modes/edge-chamfers.md#tip-offset-df886
import { describe, expect, it } from 'vitest'
import { tipFloorGap, tipOffsetOf, type Cone, type TipRoom } from './chamfer-recess'

// a 1 mm × 90° bevel (1 mm deep) with a pointed 90° V-bit Ø6.35 (cutting edge 3.175 mm)
const bevel = { width: 1, angle: 90 }
const vbit: Cone = { diameter: 6.35, tipDiameter: 0, angle: 90 }
const open: TipRoom = { air: 10 }

describe('tipOffsetOf', () => {
  it('takes the offset asked where the air, the cutting edge and the corners allow it', () => {
    expect(tipOffsetOf(bevel, vbit, 0.5, open)).toEqual({ offset: 0.5 })
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, corner: 3 })).toEqual({ offset: 0.5 })
  })

  it('none asked, none known or no room: 0', () => {
    expect(tipOffsetOf(bevel, vbit, 0, open)).toEqual({ offset: 0 })
    expect(tipOffsetOf(bevel, vbit, 0.5, undefined)).toEqual({ offset: 0, limit: 'air' })
  })

  it('air ending 0.2 mm under the bevel gives 0.2 mm; at the bevel 0', () => {
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 1.2 }).offset).toBeCloseTo(0.2, 9)
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 1.2 }).limit).toBe('air')
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 1 })).toEqual({ offset: 0, limit: 'air' })
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 0.5 })).toEqual({ offset: 0, limit: 'air' })
  })

  it('a blind floor: the tip stays 0.2 mm above it, or halfway where the bevel leaves less', () => {
    const over = (air: number) => tipOffsetOf(bevel, vbit, 0.5, { air, floor: true })
    expect(over(1.7)).toEqual({ offset: 0.5 })
    // 0.5 mm under the bevel, as the offset asked: it stood on the floor
    expect(over(1.5).offset).toBeCloseTo(0.3, 9)
    expect(over(1.5).limit).toBe('air')
    expect(over(1.2).offset).toBeCloseTo(0.1, 9)
    // a bevel down to the floor itself
    expect(over(1)).toEqual({ offset: 0, limit: 'air' })
  })

  it('the gap over a finished floor: 0.2 mm, or half of what the cut leaves (DF1683)', () => {
    expect([1, 0.4, 0.3, 0, -1].map(tipFloorGap)).toEqual([0.2, 0.2, 0.15, 0, 0])
  })

  it('air: a through hole keeps its breakthrough limit (DF678)', () => {
    const r = tipOffsetOf({ ...bevel, tipLimit: 1.3 }, vbit, 0.5, open)
    expect(r.offset).toBeCloseTo(0.3, 9)
    expect(r.limit).toBe('air')
  })

  it('edge: the cutting edge still reaches the face, (DC − dt)/2 ≥ width + o·t', () => {
    // Ø3: cutting edge 1.5 mm, a 1 mm bevel leaves 0.5 mm
    const small: Cone = { diameter: 3, tipDiameter: 0, angle: 90 }
    expect(tipOffsetOf(bevel, small, 1, open).offset).toBeCloseTo(0.5, 9)
    expect(tipOffsetOf(bevel, small, 1, open).limit).toBe('edge')
    // a flat tip shortens it: (3 − 0.4)/2 − 1 = 0.3
    const flat: Cone = { diameter: 3, tipDiameter: 0.4, angle: 90 }
    expect(tipOffsetOf(bevel, flat, 1, open).offset).toBeCloseTo(0.3, 9)
  })

  it('edge: in levels, the last ring still reaches the level above', () => {
    // a 4 mm bevel with Ø6.35 (c 3.175, step c/t − cusp = 1.5875): three levels at 4/3, 8/3 and
    // 4 mm; the last ring's edge reaches c/t − 4/3 = 1.842 above its own level
    const r = tipOffsetOf({ width: 4, angle: 90 }, vbit, 3, open)
    expect(r.offset).toBeCloseTo(3.175 - 4 / 3, 9)
    expect(r.limit).toBe('edge')
    expect(tipOffsetOf({ width: 4, angle: 90 }, vbit, 0.5, open)).toEqual({ offset: 0.5 })
  })

  it('corner: dt/2 + o·t ≤ R − 0.1 mm; a sharp corner keeps 0', () => {
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, corner: 0.4 }).offset).toBeCloseTo(0.3, 9)
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, corner: 0.4 }).limit).toBe('corner')
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, corner: 0 })).toEqual({
      offset: 0,
      limit: 'corner',
    })
  })

  it('narrow: across the air the far side moves 2·o·t; against a plain wall w more', () => {
    // a 3 mm slot bevelled both sides (opening radius 1.5): the far side parallel to the other
    // bevel, dt + 2·o·t ≤ 3 − 0.2: 0.5 kept
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, narrow: 1.5 })).toEqual({ offset: 0.5 })
    // a 0.8 mm one: 0.4 − 0.1 = 0.3
    const r = tipOffsetOf(bevel, vbit, 0.5, { air: 10, narrow: 0.4 })
    expect(r.offset).toBeCloseTo(0.3, 9)
    expect(r.limit).toBe('narrow')
    // against a sharp island (chosen loops): 0.8 − 0.1 − w / 2 = 0.2
    const f = tipOffsetOf(bevel, vbit, 0.5, { air: 10, narrow: 0.8, facing: true })
    expect(f.offset).toBeCloseTo(0.2, 9)
    // unknown (no 2D port): 0
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, narrow: 0 })).toEqual({
      offset: 0,
      limit: 'narrow',
    })
  })

  it('slot: the cone’s far side stays in a profile’s slot', () => {
    // dt + w + 2·o·t ≤ slot: (1.6 − 1) / 2 = 0.3
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, slot: 1.6 }).offset).toBeCloseTo(0.3, 9)
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, slot: 1.6 }).limit).toBe('slot')
    // a slot already narrower than the cone at the face: no offset
    expect(tipOffsetOf(bevel, vbit, 0.5, { air: 10, slot: 0.8 })).toEqual({
      offset: 0,
      limit: 'slot',
    })
  })

  it('tabs: a bottom chamfer keeps half its tab clearance, o·t ≤ 0.5 mm', () => {
    expect(tipOffsetOf(bevel, vbit, 1, { air: 10, tabs: true }).offset).toBeCloseTo(0.5, 9)
    expect(tipOffsetOf(bevel, vbit, 1, { air: 10, tabs: true }).limit).toBe('tabs')
    // 60°: t = 0.577, so 0.866 mm deeper
    const v60: Cone = { diameter: 6.35, tipDiameter: 0, angle: 60 }
    const deep = tipOffsetOf({ width: 1, angle: 60 }, v60, 2, { air: 10, tabs: true })
    expect(deep.offset).toBeCloseTo(0.5 / Math.tan(Math.PI / 6), 9)
  })

  it('walls: the ring keeps off a wall across the air; a recess drop stays', () => {
    // an outside edge with a wall 1.5 mm across the slot, as high as the face: the cone there
    // reaches w + 2·o·t from the edge into the air, 1.5 mm at o = 0.25
    const across = { ...bevel, recess: { clearance: 1.5, height: 0, across: true as const } }
    const r = tipOffsetOf(across, vbit, 0.5, open)
    expect(r.limit).toBe('walls')
    // within the walls' 0.01 mm tolerance
    expect(r.offset).toBeCloseTo(0.255, 2)
  })
})

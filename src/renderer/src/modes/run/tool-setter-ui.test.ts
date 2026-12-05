// Hardening DF172 TS2: what the Run UI reads for the tool setter (pure).
// Doc: docs/modes/run-tool-setter-outline.md#implementation-notes-ts2
import { describe, expect, it } from 'vitest'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { qdto } from '../../library/form'
import {
  keptOffer,
  machineToolSetter,
  plateOnStock,
  referenceStale,
  setterPlan,
  toolSetterOfValues,
  zFloor,
} from './tool-setter-ui'

const len = (source: string) => qdto('length', source, 'mm')

describe('machineToolSetter', () => {
  const lib = {
    id: 'm1',
    toolSetter: { x: len('-280'), y: len('-20') },
    toolChange: { z: len('-2') },
    probePlateSize: len('30'),
    workArea: { z: { min: len('-90') } },
  }
  it('reads the library machine (the shop’s) with the tool-change Z, plate and Z mark', () => {
    expect(machineToolSetter(undefined, [lib], 'm1')).toEqual({
      spot: [-280, -20],
      toolChangeZ: -2,
      plateSize: 30,
      zCalibrated: true,
    })
  })
  it('falls back to the plan’s copy; none without a spot', () => {
    const plan = {
      machine: 'snap',
      snapshots: [{ id: 'snap', libraryItemId: 'gone', values: { toolSetter: lib.toolSetter } }],
    } as unknown as PlanDTO
    expect(machineToolSetter(plan, [], undefined)).toEqual({
      spot: [-280, -20],
      zCalibrated: false,
    })
    expect(machineToolSetter(undefined, [{ id: 'm1' }], 'm1')).toBeUndefined()
    expect(toolSetterOfValues({ toolSetter: { x: len('-1') } })).toBeUndefined()
  })
})

describe('setterPlan', () => {
  const envelope = { travel: [300, 200, 80] as const, homingMask: 0, pullOff: 1 }
  it('rises first, then X/Y at the tool-change height; the probe column to the travel', () => {
    const r = setterPlan({
      from: [-100, -100, -40],
      spot: [-280, -20],
      toolChangeZ: -5,
      envelope,
      lowestContact: undefined,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.to).toEqual([
      { to: [-100, -100, -5], axis: 'z' },
      { to: [-280, -20, -5], axis: 'xy' },
    ])
    expect(r.plan.bottom).toBe(-80)
    expect(r.plan.column).toEqual({ to: [-280, -20, -80], axis: 'z' })
    expect(r.plan.back).toEqual([-100, -100])
  })
  it('later probes stop 30 mm below the lowest contact; the work area cuts the floor', () => {
    const r = setterPlan({
      from: [-280, -20, -1],
      spot: [-280, -20],
      toolChangeZ: undefined,
      envelope: { ...envelope, workArea: { min: [-300, -200, -70], max: [0, 0, 0] } },
      lowestContact: -30,
    })
    expect(r.ok && r.plan.to).toEqual([])
    expect(r.ok && r.plan.bottom).toBe(-60)
    expect(zFloor({ ...envelope, workArea: { min: [-300, -200, -70], max: [0, 0, 0] } })).toBe(-70)
  })
  it('without an envelope or a contact the bound is unknown (the host bounds it)', () => {
    const r = setterPlan({
      from: [-1, -1, -1],
      spot: [-280, -20],
      toolChangeZ: undefined,
      envelope: undefined,
      lowestContact: undefined,
    })
    expect(r.ok && r.plan.bottom).toBeUndefined()
    expect(r.ok && r.plan.column).toBeUndefined()
  })
  it('refuses a spot outside the travel', () => {
    const r = setterPlan({
      from: [-1, -1, -1],
      spot: [-400, -20],
      toolChangeZ: undefined,
      envelope,
      lowestContact: undefined,
    })
    expect(r.ok).toBe(false)
  })
})

describe('referenceStale and plateOnStock', () => {
  it('another setup’s run makes the reference stale; the host’s reasons pass through', () => {
    const ref = { height: -8, measuredAt: 0, setupId: 's1' }
    expect(referenceStale({ toolSetter: ref })).toBeUndefined()
    const job = { plan: { setupId: 's2' } } as never
    expect(referenceStale({ toolSetter: ref, job })).toBe('setupChanged')
    expect(referenceStale({ toolSetter: { ...ref, stale: 'drift' } })).toBe('drift')
  })
  it('TS3: the kept reference is on offer without one on the connection, not in another setup’s run', () => {
    const kept = { height: -8, measuredAt: 0, setupId: 's1', workZeroZ: -50 }
    expect(keptOffer({ keptToolSetter: kept })).toEqual(kept)
    expect(keptOffer({ keptToolSetter: kept, toolSetter: kept })).toBeUndefined()
    const job = { plan: { setupId: 's2' } } as never
    expect(keptOffer({ keptToolSetter: kept, job })).toBeUndefined()
    expect(keptOffer({})).toBeUndefined()
  })
  it('the plate on the stock at the live zero (G54 X/Y set) is a finding', () => {
    const stock = { length: 100, width: 50, thickness: 18, zero: [0, 0] as const }
    const status = { workZero: [-150, -100, -40] as const, workZeroSet: true as const }
    expect(plateOnStock({ spot: [-120, -80], plateSize: 30, stock, status })).toBe(true)
    expect(plateOnStock({ spot: [-280, -20], plateSize: 30, stock, status })).toBe(false)
    // just off the edge, the plate's radius reaches over it
    expect(plateOnStock({ spot: [-160, -80], plateSize: 30, stock, status })).toBe(true)
    // G54 never set: nothing to compare with
    expect(
      plateOnStock({ spot: [-120, -80], plateSize: 30, stock, status: { workZero: [0, 0, 0] } }),
    ).toBe(false)
  })
})

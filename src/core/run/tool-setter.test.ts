// Tool setter re-zero (hardening DF172 R2): the setter height, the re-zero, stale rules, the seek
// bound and the moves. Spec: docs/modes/run-tool-setter-outline.md#tests-plan (Core, pure)
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import {
  atSetter,
  keepSetter,
  keptOffered,
  restoredSetter,
  setterCheck,
  setterContactPlausible,
  setterHeight,
  setterMoves,
  setterOnStock,
  setterRezeroZ,
  setterSeekBottom,
  setterSeekDistance,
  setterStale,
  setterUnusable,
  zeroKeyOf,
  type KeptSetter,
  type SetterReference,
} from './tool-setter'

// The doc's worked example: an 18 mm stock and a 10 mm plate on the spoilboard; tool 1 zeroed on
// the stock top at machine Z −50 (ℓ = 0): its setter contact is 8 mm lower, at −58.
const stockTop = -50
const measured = setterHeight({ contact: -58, workZeroZ: stockTop, zeroLevel: 0 })

describe('setter height and re-zero', () => {
  it('h is the contact in the setup frame: −8 below the stock top', () => {
    expect(measured).toBeCloseTo(-8, 9)
    // measured with Z zeroed on a faced floor 0.5 below the top (ℓ = −0.5): the same h
    expect(setterHeight({ contact: -58, workZeroZ: -50.5, zeroLevel: -0.5 })).toBeCloseTo(-8, 9)
  })

  it('re-zero at the stock top (s = 0) and on a faced floor (s < 0) equals Probe Z there', () => {
    // tool 2 is 3 mm longer: its tip touches the setter 3 mm higher in machine Z
    const contact = -55
    const top = setterRezeroZ({ contact, height: measured, level: 0 })
    // Probe Z on the stock top with tool 2 would touch at −50 + 3 = −47
    expect(top).toBeCloseTo(-47, 9)
    const floor = setterRezeroZ({ contact, height: measured, level: -0.5 })
    expect(floor).toBeCloseTo(-47.5, 9)
  })

  it('a Z frame shift between measure and re-zero (re-homing, lost steps) cancels out', () => {
    // the machine frame moves up by 0.7 mm (lost Z steps, then a homing): every physical point
    // reads 0.7 mm lower; G54 Z keeps its number (−50) but the stock top now reads −50.7
    const shift = -0.7
    const contact = -55 + shift
    expect(setterRezeroZ({ contact, height: measured, level: 0 })).toBeCloseTo(-47 + shift, 9)
  })

  it('is independent of the plate thickness and the tool (both are in c and g alike)', () => {
    // a 20 mm plate: contact 10 mm higher, h −(−8 + 10)
    const h = setterHeight({ contact: -48, workZeroZ: stockTop, zeroLevel: 0 })
    expect(setterRezeroZ({ contact: -45, height: h, level: 0 })).toBeCloseTo(-47, 9)
  })
})

describe('stale rules', () => {
  const ref: SetterReference = {
    height: measured,
    zeroKey: zeroKeyOf(stockTop, 0),
    setupId: 's1',
    measuredAt: 0,
  }
  const now = { workZeroZ: stockTop, zeroLevel: 0, setupId: 's1' }

  it('usable while the work zero and the setup are unchanged', () => {
    expect(setterStale(ref, now)).toBeUndefined()
    // a reference measured outside a run belongs to the connection
    expect(setterStale({ ...ref, setupId: undefined }, now)).toBeUndefined()
    // no run now: any setup's reference
    expect(setterStale(ref, { ...now, setupId: undefined })).toBeUndefined()
  })

  it('G54 Z written by anything else: zeroChanged; the same stock top on another level is not', () => {
    expect(setterStale(ref, { ...now, workZeroZ: -50.2 })).toBe('zeroChanged')
    expect(setterStale(ref, { ...now, workZeroZ: -50.5, zeroLevel: -0.5 })).toBeUndefined()
  })

  it('a setup change: setupChanged; a failed check stays stale', () => {
    expect(setterStale(ref, { ...now, setupId: 's2' })).toBe('setupChanged')
    expect(setterStale({ ...ref, stale: 'drift' }, now)).toBe('drift')
  })

  it('check: within 0.05 mm it refreshes, beyond it warns', () => {
    expect(setterCheck(ref, measured + 0.012)).toEqual({
      drift: expect.closeTo(0.012, 9),
      ok: true,
    })
    expect(setterCheck(ref, measured - 0.05).ok).toBe(true)
    expect(setterCheck(ref, measured + 0.43)).toEqual({ drift: expect.closeTo(0.43, 9), ok: false })
  })

  it('refusals name the reason', () => {
    expect(setterUnusable(ref, undefined)).toBeUndefined()
    const none = expectErrCode(setterUnusable(undefined, undefined)!, 'run.state')
    expect(none.issues[0]?.rule).toBe('noSetterReference')
    const zero = expectErrCode(setterUnusable(ref, 'zeroChanged')!, 'run.state')
    expect(zero.message).toContain('Z zero changed after the setter reference was measured')
    expect(zero.issues[0]).toMatchObject({ rule: 'staleSetterReference', message: 'zeroChanged' })
  })
})

describe('the seek bound (RQ4 a)', () => {
  it('first contact: DF170 bound (the bottom of the travel, cut by the runner further)', () => {
    expect(setterSeekDistance({ z: -1, bound: 98.99 })).toBeCloseTo(98.99, 9)
  })

  it('later contacts: at most 30 mm below the lowest one, never more than the bound', () => {
    // from −1, the lowest contact −32: down to −62 (61 mm), as the confirmation says
    expect(setterSeekDistance({ z: -1, bound: 98.99, lowestContact: -32 })).toBeCloseTo(61, 9)
    expect(setterSeekBottom({ z: -1, bound: 98.99, lowestContact: -32 })).toBeCloseTo(-62, 9)
    // the bound is tighter (work area, bed): it wins
    expect(setterSeekDistance({ z: -1, bound: 40, lowestContact: -32 })).toBeCloseTo(40, 9)
    // already below the bound's bottom: no room
    expect(setterSeekDistance({ z: -70, bound: 20, lowestContact: -32 })).toBe(0)
  })

  it('a contact more than 30 mm above the lowest is implausible (another probe)', () => {
    expect(setterContactPlausible(-40, undefined)).toBe(true)
    expect(setterContactPlausible(-40, -60)).toBe(true)
    expect(setterContactPlausible(-29.9, -60)).toBe(false)
  })
})

describe('at the setter, off the stock', () => {
  it('within 0.5 mm of the spot', () => {
    expect(atSetter([-280.3, -20.3, -1], [-280, -20])).toBe(true)
    expect(atSetter([-280.4, -20.4, -1], [-280, -20])).toBe(false)
  })

  it('the plate around the spot overlapping the stock footprint is on the stock', () => {
    const stock = { min: [-200, -150] as const, max: [-100, -50] as const }
    expect(setterOnStock({ spot: [-280, -20], plateSize: 30, stock })).toBe(false)
    expect(setterOnStock({ spot: [-210, -100], plateSize: 30, stock })).toBe(true)
    expect(setterOnStock({ spot: [-210, -100], stock })).toBe(false)
  })
})

describe('setterMoves', () => {
  // the default frame: travel 300 × 200 × 80, pull-off 1: the top is Z −1
  const envelope = { travel: [300, 200, 80] as const, pullOff: 1 }

  it('up first to the tool-change height, then X/Y at that height', () => {
    const steps = expectOk(
      setterMoves({ from: [-150, -100, -60], to: [-280, -20], toolChangeZ: -5, envelope }),
    )
    expect(steps).toEqual([
      { to: [-150, -100, -5], axis: 'z' },
      { to: [-280, -20, -5], axis: 'xy' },
    ])
  })

  it('never above the top: −pull-off on the default build, 0 on a forced-origin one', () => {
    const def = expectOk(
      setterMoves({ from: [-150, -100, -60], to: [-280, -20], toolChangeZ: 0, envelope }),
    )
    expect(def[0]!.to[2]).toBeCloseTo(-1, 9)
    // forced origin, homing towards +: MPos 0 at the pulled-off home, the top is 0
    const forced = { ...envelope, forcedOrigin: true }
    const f = expectOk(
      setterMoves({ from: [-150, -100, -60], to: [-280, -20], toolChangeZ: 0, envelope: forced }),
    )
    expect(f[0]!.to[2]).toBeCloseTo(0, 9)
  })

  it('above the tool-change height already: X/Y there, Z never down', () => {
    const steps = expectOk(
      setterMoves({ from: [-150, -100, -2], to: [-280, -20], toolChangeZ: -5, envelope }),
    )
    expect(steps).toEqual([{ to: [-280, -20, -2], axis: 'xy' }])
  })

  it('the return: up to the tool-change height after the retract, then X/Y back', () => {
    const steps = expectOk(
      setterMoves({ from: [-280, -20, -56], to: [-150, -100], toolChangeZ: -5, envelope }),
    )
    expect(steps).toEqual([
      { to: [-280, -20, -5], axis: 'z' },
      { to: [-150, -100, -5], axis: 'xy' },
    ])
  })

  it('a spot outside the work area is refused with Go to’s travel data', () => {
    const area = { ...envelope, workArea: { min: [-250, -190, -79], max: [-1, -1, -1] } as const }
    const e = expectErrCode(
      setterMoves({ from: [-150, -100, -60], to: [-280, -20], toolChangeZ: -5, envelope: area }),
      'run.travel',
    )
    expect(e.message).toContain('X would leave the work area')
  })
})

// Hardening DF172 TS3: docs/modes/run-tool-setter-outline.md#implementation-notes-ts3
describe('the kept reference (TS3, RQ5 (a))', () => {
  const host = { height: -8, setupId: 's1', measuredAt: 1000, lowestContact: -58 }
  const kept: KeptSetter = { ...host, workZeroZ: -50 }

  it('follows the host’s usable reference with the G54 Z it agrees with', () => {
    expect(keepSetter(undefined, { toolSetter: host, workZero: [0, 0, -50] }, true)).toEqual(kept)
    // a re-zero for tool 2 on a faced floor moved G54 Z: kept with the new zero
    expect(keepSetter(kept, { toolSetter: host, workZero: [0, 0, -47.5] }, true)).toEqual({
      ...kept,
      workZeroZ: -47.5,
    })
  })

  it('drops a stale one, and one cleared on a connection that had it; a new connection keeps it', () => {
    const stale = {
      toolSetter: { ...host, stale: 'zeroChanged' as const },
      workZero: [0, 0, -40] as const,
    }
    expect(keepSetter(kept, stale, true)).toBeUndefined()
    expect(keepSetter(kept, { workZero: [0, 0, -50] }, true)).toBeUndefined()
    expect(keepSetter(kept, { workZero: [0, 0, -50] }, false)).toBe(kept)
  })

  it('is offered only without a host reference and with the same G54 Z', () => {
    expect(keptOffered(kept, { workZero: [1, 2, -50] })).toBe(true)
    expect(keptOffered(kept, { workZero: [1, 2, -50.001] })).toBe(false)
    expect(keptOffered(kept, { toolSetter: host, workZero: [1, 2, -50] })).toBe(false)
    expect(keptOffered(undefined, { workZero: [1, 2, -50] })).toBe(false)
  })

  it('restores re-keyed to the zero now, which re-zeroes like the original; a changed zero is refused', () => {
    // kept after tool 2 was re-zeroed on a floor at −0.5 (G54 Z −50.5); the new connection knows
    // no zero level (0): the re-key still agrees with the same G54 Z
    const ref = expectOk(
      restoredSetter({ ...kept, workZeroZ: -50.5 }, { workZeroZ: -50.5, zeroLevel: 0 }),
    )
    expect(ref).toEqual({ height: -8, zeroKey: -50.5, setupId: 's1', measuredAt: 1000 })
    expect(setterStale(ref, { workZeroZ: -50.5, zeroLevel: 0 })).toBeUndefined()
    // a new bit after re-homing (the frame shifted 0.02 mm): Z 0 on the stock top for it
    expect(setterRezeroZ({ contact: -55.02, height: ref.height, level: 0 })).toBeCloseTo(-47.02, 9)
    const e = expectErrCode(restoredSetter(kept, { workZeroZ: -49, zeroLevel: 0 }), 'run.state')
    expect(e.issues[0]?.rule).toBe('zeroChanged')
  })
})

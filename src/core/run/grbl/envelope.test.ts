// Machine coordinates of the default build and of a HOMING_FORCE_SET_ORIGIN build (hardening
// DF174). Spec: docs/architecture/grbl.md#build-options-df174
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { goToMoves, machineTopZ } from '../goto'
import { limitViolation, travelSuggestions, workAreaBounds } from '../work-area'
import { fileSoftLimits } from '../gcode-file'
import { emulator, send, settle } from './emulator.fixture'
import {
  envelopeOf,
  homedInset,
  homedPosition,
  switchAt,
  travelBox,
  travelRange,
  travelViolation,
} from './envelope'
import { parseBuildOptions } from './status'

const TRAVEL = [300, 200, 60] as const
/** The developer's controller. */
const OPT = parseBuildOptions('VMZHL,35,254')
/** `$23=3`: X and Y home to − (front left), Z up. */
const FRONT_LEFT = 3

describe('envelope with HOMING_FORCE_SET_ORIGIN (DF174)', () => {
  it('reads the Z letter from $I; without it the default frame stays', () => {
    const settings = { '130': 300, '131': 200, '132': 60, '23': FRONT_LEFT, '27': 3, '20': 1 }
    expect(envelopeOf(settings, OPT)).toMatchObject({ forcedOrigin: true, pullOff: 3 })
    expect(envelopeOf(settings, parseBuildOptions('V,15,128'))?.forcedOrigin).toBeUndefined()
    expect(envelopeOf(settings)?.forcedOrigin).toBeUndefined()
  })

  it('an axis homing to − spans [0, travel], one homing to + keeps [−travel, 0]', () => {
    const forced = { travel: TRAVEL, homingMask: FRONT_LEFT, forcedOrigin: true }
    expect(travelRange(forced, 0)).toEqual([0, 300])
    expect(travelRange(forced, 1)).toEqual([0, 200])
    expect(travelRange(forced, 2)).toEqual([-60, 0])
    expect(travelBox(forced)).toEqual({ min: [0, 0, -60], max: [300, 200, 0] })
    // the default build: [−travel, 0] whatever the homing direction
    expect(travelBox({ travel: TRAVEL, homingMask: FRONT_LEFT })).toEqual({
      min: [-300, -200, -60],
      max: [0, 0, 0],
    })
    expect(travelViolation(forced, [150, 100, -10])).toBeUndefined()
    expect(travelViolation(forced, [-1, 100, -10])).toMatchObject({ axis: 'x', min: 0, max: 300 })
    expect(travelViolation({ travel: TRAVEL, homingMask: FRONT_LEFT }, [150, 0, 0])).toMatchObject({
      axis: 'x',
      max: 0,
    })
  })

  it('homes to 0 with the switch a pull-off beyond the travel', () => {
    const e = { travel: TRAVEL, homingMask: FRONT_LEFT, pullOff: 3, forcedOrigin: true }
    expect(homedPosition(e)).toEqual([0, 0, 0])
    expect(homedPosition({ ...e, forcedOrigin: false })).toEqual([-297, -197, -3])
    expect([0, 1, 2].map((i) => switchAt(e, i))).toEqual([-3, -3, 3])
    expect(homedInset(e)).toBe(0)
    expect(homedInset({ pullOff: 3 })).toBe(3)
  })

  it('the work area, the jog check, the Z top and the $13x suggestion follow the frame', () => {
    const env = { travel: TRAVEL, homingMask: FRONT_LEFT, pullOff: 3, forcedOrigin: true }
    // X homes to −: its far side (max) is marked at 290, margin 1
    const area = workAreaBounds(TRAVEL, { marks: { x: { max: 290 } }, margin: 1 }, FRONT_LEFT, true)
    expect(area).toEqual({ min: [0, 0, -60], max: [289, 200, 0] })
    expect(limitViolation({ ...env, workArea: area }, [0, 0, 0])).toBeUndefined()
    expect(limitViolation({ ...env, workArea: area }, [295, 0, 0])).toMatchObject({
      workArea: true,
    })
    expect(limitViolation(env, [-0.5, 0, 0])).toMatchObject({ axis: 'x', min: 0, max: 300 })
    expect(machineTopZ(env)).toBe(0)
    expect(machineTopZ({ ...env, forcedOrigin: false })).toBe(-3)
    expect(travelSuggestions(env, { x: { max: 280 } })).toMatchObject([
      { axis: 'x', reach: 280, line: '$130=280.000', kind: 'lower' },
    ])
    // a go-to into the [0, travel] side is allowed, out of it refused
    const p = {
      from: [0, 0, 0] as const,
      wco: [0, 0, 0] as const,
      frame: 'machine' as const,
      mode: 'absolute' as const,
      safeZ: 0,
      lift: 'safe' as const,
      envelope: env,
    }
    expect(expectOk(goToMoves({ ...p, target: [100, 50, -5] }))).toHaveLength(2)
    expect(goToMoves({ ...p, target: [-10, 50, -5] }).isErr()).toBe(true)
  })

  it('the file soft-limit check uses the frame', () => {
    const lines = ['G90 G21', 'G0 X10 Y10', 'G1 Z-2 F300', 'G0 Z5']
    const at = { workZero: [50, 50, -30] as const, mpos: [0, 0, 0] as const, travel: TRAVEL }
    expect(fileSoftLimits(lines, { ...at, homingMask: FRONT_LEFT, forcedOrigin: true })).toEqual([])
    expect(fileSoftLimits(lines, at).map((w) => w.params?.['axis'])).toEqual(['x', 'y'])
  })
})

describe('the virtual machine as a forced-origin build (DF174)', () => {
  it('homes to MPos 0 and enforces [0, travel] on the axes homing to −', () => {
    const e = emulator({
      homing: true,
      build: OPT,
      settings: { 130: 300, 131: 200, 132: 60, 23: FRONT_LEFT, 27: 3, 20: 1 },
      position: [150, 100, -30],
    })
    send(e, '$H\n')
    settle(e)
    expect(e.status()).toMatchObject({ state: 'Idle', mpos: [0, 0, 0] })
    // inside [0, 300]: runs; below 0 on X: soft-limit alarm
    expect(send(e, 'G0 X100 Y50 Z-10\n')).toContain('ok')
    settle(e)
    expect(e.status().mpos).toEqual([100, 50, -10])
    expect(send(e, '$J=G53 G90 X-5 F1000\n')).toContain('error:15')
  })
})

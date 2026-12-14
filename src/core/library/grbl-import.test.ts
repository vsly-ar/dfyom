import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { parseSettingsText } from '../run/grbl/settings'
import { GRBL_11H_DEFAULTS } from '../run/grbl/settings.fixture'
import { homingMaskOf } from '../run/grbl/envelope'
import { applySettingsChanges, machineSettingsDiff, quantityWithUnit } from './grbl-import'
import { feed, len, machineValues, num, qty, rpm, watt } from './library.fixture'
import { Machine } from './machine'
import { HOMING_CORNERS, type MachineValuesDTO } from './machine.dto'

const settings = (o: Record<number, number>) =>
  new Map(Object.entries(o).map(([k, v]) => [Number(k), v]))
const gcode = (): MachineValuesDTO => ({
  ...machineValues(),
  spindle: { control: 'gcode', maxSpeed: rpm('24000') },
})
/** A quantity entered in an inch item (bare number = in, in/min). */
const inch = <K extends 'length' | 'feedRate'>(kind: K, s: string) =>
  expectOk(
    Quantity.parse(s, { kind, defaultUnit: kind === 'length' ? 'in' : 'in/min' }),
  ).toDTO() as QuantityDTO & {
    kind: K
  }

/** The user's `$$` of 2026-12-07 as pasted (hardening DF263). */
const USER_DUMP = `$0=10 (Step pulse time, microseconds)
$1=25 (Step idle delay, milliseconds)
$2=0 (Step pulse invert, mask)
$3=0 (Step direction invert, mask)
$4=0 (Invert step enable pin, boolean)
$5=0 (Invert limit pins, boolean)
$6=0 (Invert probe pin, boolean)
$10=1 (Status report options, mask)
$11=0.010 (Junction deviation, millimeters)
$12=0.002 (Arc tolerance, millimeters)
$13=0 (Report in inches, boolean)
$20=0 (Soft limits enable, boolean)
$21=0 (Hard limits enable, boolean)
$22=1 (Homing cycle enable, boolean)
$23=0 (Homing direction invert, mask)
$24=25.000 (Homing locate feed rate, mm/min)
$25=500.000 (Homing search seek rate, mm/min)
$26=250 (Homing switch debounce delay, milliseconds)
$27=3.000 (Homing switch pull-off distance, millimeters)
$30=1000 (Maximum spindle speed, RPM)
$31=0 (Minimum spindle speed, RPM)
$32=0 (Laser-mode enable, boolean)
$33=0
$100=788.640 (X-axis travel resolution, step/mm)
$101=800.000 (Y-axis travel resolution, step/mm)
$102=800.000 (Z-axis travel resolution, step/mm)
$110=3000.000 (X-axis maximum rate, mm/min)
$111=3000.000 (Y-axis maximum rate, mm/min)
$112=1000.000 (Z-axis maximum rate, mm/min)
$120=150.000 (X-axis acceleration, mm/sec^2)
$121=150.000 (Y-axis acceleration, mm/sec^2)
$122=100.000 (Z-axis acceleration, mm/sec^2)
$130=304.300 (X-axis maximum travel, millimeters)
$131=201.741 (Y-axis maximum travel, millimeters)
$132=80.000 (Z-axis maximum travel, millimeters)
ok`

describe('machineSettingsDiff', () => {
  it('maps rates, travel with soft limits, $11/$12, spindle and steps/mm of a real dump', () => {
    const dump = parseSettingsText(
      GRBL_11H_DEFAULTS.replace('$20=0', '$20=1').replace('$110=500.000', '$110=5000.000'),
    ).settings
    const d = machineSettingsDiff(gcode(), dump)
    expect(d.read).toBe(34)
    expect(d.changes.map((c) => [c.setting, c.from, c.to])).toEqual([
      ['$111', '5000 mm/min', '500 mm/min'],
      ['$112', '1000 mm/min', '500 mm/min'],
      ['$120', null, '10 mm/s²'],
      ['$121', null, '10 mm/s²'],
      ['$122', null, '10 mm/s²'],
      ['$11', null, '0.01 mm'],
      ['$12', null, '0.002 mm'],
      ['$27', null, '1 mm'],
      ['$130', '800 mm', '200 mm'],
      ['$131', '800 mm', '200 mm'],
      ['$132', '100 mm', '200 mm'],
      ['$30', '24000 rpm', '1000 rpm'],
      ['$100', null, '250 steps/mm'],
      ['$101', null, '250 steps/mm'],
      ['$102', null, '250 steps/mm'],
    ])
    expect(d.changes.find((c) => c.setting === '$120')?.together).toEqual(['$120', '$121', '$122'])
    expect(d.changes.find((c) => c.setting === '$111')?.together).toBeUndefined()
    // $110 equals the stored 5000 mm/min
    expect(d.unchanged).toEqual(['$110', '$20', '$23'])
    expect(d.skipped).toEqual([
      { setting: '$31', field: 'spindle.minSpeed', value: 0, rule: 'notPositive' },
    ])
    expect(d.ignored).toEqual([0, 1, 2, 3, 4, 5, 6, 10, 13, 21, 22, 24, 25, 26, 32])
  })

  it('with $32=1 the laser range never reaches the spindle: skipped, with the hint (DF234)', () => {
    const d = machineSettingsDiff(gcode(), settings({ 30: 1000, 31: 0, 32: 1 }))
    expect(d.changes).toEqual([])
    expect(d.skipped).toEqual([
      { setting: '$30', field: 'spindle.maxSpeed', value: 1000, rule: 'laserMode' },
      { setting: '$31', field: 'spindle.minSpeed', value: 0, rule: 'laserMode' },
      { setting: '$32', field: 'laser', value: 1, rule: 'laserMode' },
    ])
    expect(d.ignored).toEqual([])
    // off: as without the setting
    const off = machineSettingsDiff(gcode(), settings({ 30: 1000, 32: 0 }))
    expect(off.changes.map((c) => c.setting)).toEqual(['$30'])
    expect(off.ignored).toEqual([32])
  })

  it('with $32=1 and a laser head, $30/$31 are its S range (DF234)', () => {
    const machine = {
      ...gcode(),
      laser: {
        name: 'IR',
        power: watt('2'),
        wavelength: num('1064'),
        control: { maxS: num('1000'), minS: num('10') },
      },
    }
    const d = machineSettingsDiff(machine, settings({ 30: 255, 31: 0, 32: 1 }))
    expect(d.changes.map((c) => [c.setting, c.field, c.from, c.to])).toEqual([
      ['$30', 'laser.control.maxS', '1000', '255'],
      ['$31', 'laser.control.minS', '10', '0'],
    ])
    expect(d.skipped).toEqual([])
    const next = expectOk(applySettingsChanges(machine, d, ['$30', '$31']))
    const stored = expectOk(Machine.fromDTO(next)).toDTO()
    expect(stored.laser?.control).toEqual({ maxS: num('255'), minS: num('0') })
    expect(stored.spindle).toEqual(machine.spindle)
    // in spindle mode the laser is not looked at
    const spindle = machineSettingsDiff(machine, settings({ 30: 24000, 32: 0 }))
    expect(spindle.unchanged).toEqual(['$30'])
  })

  it("DF782: with $32=1 the spindle's own $30/$31 are never offered as the laser's range", () => {
    const at = (control: { maxS: string; minS: string }, s: Record<number, number>) => {
      const machine: MachineValuesDTO = {
        ...gcode(),
        spindle: {
          ...gcode().spindle,
          controllerMaxSpeed: rpm('24000'),
          controllerMinSpeed: rpm('6000'),
        },
        laser: {
          name: 'IR',
          power: watt('2'),
          wavelength: num('1064'),
          control: { maxS: num(control.maxS), minS: num(control.minS) },
        },
      }
      const d = machineSettingsDiff(machine, settings({ ...s, 32: 1 }))
      return {
        changes: d.changes.map((c) => c.setting),
        left: d.skipped.filter((x) => x.rule === 'spindleRange').map((x) => [x.setting, x.field]),
        unchanged: d.unchanged,
      }
    }
    const ir = { maxS: '1000', minS: '0' }
    const [max, min] = [
      ['$30', 'spindle.controllerMaxSpeed'],
      ['$31', 'spindle.controllerMinSpeed'],
    ]
    // $32=1 set by hand
    expect(at(ir, { 30: 24000, 31: 6000 })).toEqual({
      changes: [],
      left: [max, min],
      unchanged: [],
    })
    // $30 says whose range it is, also with a $31 of nobody
    expect(at(ir, { 30: 24000, 31: 100 })).toEqual({ changes: [], left: [max, min], unchanged: [] })
    // half switched: the laser's maximum, still the spindle's minimum
    expect(at(ir, { 30: 1000, 31: 6000 })).toEqual({ changes: [], left: [min], unchanged: ['$30'] })
    // the laser's own values are the laser's, also when the maximum is the spindle's too
    const same = { maxS: '24000', minS: '0' }
    expect(at(same, { 30: 24000, 31: 0 }).unchanged).toEqual(['$30', '$31'])
    expect(at(same, { 30: 24000, 31: 10 }).changes).toEqual(['$31'])
    // another range is still a laser's
    expect(at(ir, { 30: 255, 31: 0 })).toEqual({ changes: ['$30'], left: [], unchanged: ['$31'] })
  })

  it('maps travel without soft limits too, skips the spindle range of a manual spindle', () => {
    // hardening DF263: travel used to be skipped (`softLimitsOff`) with `$20=0`
    const d = machineSettingsDiff(
      machineValues(),
      settings({ 130: 300, 131: 300, 30: 10000, 31: 100 }),
    )
    expect(d.changes.map((c) => [c.setting, c.from, c.to])).toEqual([
      ['$130', '800 mm', '300 mm'],
      ['$131', '800 mm', '300 mm'],
    ])
    expect(d.skipped.map((s) => [s.setting, s.rule])).toEqual([
      ['$30', 'manualSpindle'],
      ['$31', 'manualSpindle'],
    ])
  })

  it('DF263: the user’s pasted $$ after a work area calibration lands $130/$131 and $20 off', () => {
    // the dump of 2026-12-07 (GRBL 1.1 with "(description)" suffixes, some lines without)
    const dump = parseSettingsText(USER_DUMP).settings
    const m: MachineValuesDTO = {
      ...machineValues(),
      travel: { x: len('300'), y: len('200'), z: len('80') },
    }
    const d = machineSettingsDiff(m, dump)
    // only the manual spindle's speeds; travel is no longer skipped
    expect(d.skipped.map((s) => s.setting)).toEqual(['$30', '$31'])
    expect(d.changes.map((c) => [c.setting, c.from, c.to])).toEqual(
      expect.arrayContaining([
        ['$130', '300 mm', '304.3 mm'],
        ['$131', '200 mm', '201.741 mm'],
        // the machine leaves soft limits unset: DFYOM's default is on (shown as "not set (on)")
        ['$20', null, 'off'],
      ]),
    )
    expect(d.unchanged).toContain('$132')
    const next = expectOk(
      applySettingsChanges(
        m,
        d,
        d.changes.filter((c) => c.together === undefined).map((c) => c.setting),
      ),
    )
    expect(next.travel.x.source).toBe('304.3')
    expect(next.travel.y.source).toBe('201.741')
    expect(next.softLimits).toBe(false)
  })

  it('skips non-positive values and a partial new group, keeps one axis of an existing group', () => {
    const d = machineSettingsDiff(machineValues(), settings({ 110: 0, 120: 50, 121: -1, 100: 80 }))
    expect(d.skipped.map((s) => [s.setting, s.rule])).toEqual([
      ['$110', 'notPositive'],
      ['$121', 'notPositive'],
      ['$120', 'allAxes'],
      ['$100', 'allAxes'],
    ])
    const withAcc = {
      ...machineValues(),
      acceleration: { x: num('10'), y: num('10'), z: num('5') },
    }
    const d2 = machineSettingsDiff(withAcc, settings({ 120: 50 }))
    expect(d2.changes.map((c) => [c.setting, c.from, c.to, c.together])).toEqual([
      ['$120', '10 mm/s²', '50 mm/s²', undefined],
    ])
  })

  it('counts values equal within GRBL’s printed precision as unchanged', () => {
    const m: MachineValuesDTO = {
      ...machineValues(),
      travel: { x: qty('length', '16 in'), y: len('800'), z: len('100') },
    }
    const d = machineSettingsDiff(m, settings({ 20: 1, 130: 406.4, 131: 800.0004, 132: 100.001 }))
    expect(d.unchanged).toEqual(['$130', '$131', '$20'])
    expect(d.changes.map((c) => c.setting)).toEqual(['$132'])
  })

  it('writes the GRBL unit out in an inch machine, never converting', () => {
    const m: MachineValuesDTO = {
      ...machineValues(),
      travel: { x: inch('length', '30'), y: inch('length', '30'), z: inch('length', '4') },
      maxFeedRate: {
        x: inch('feedRate', '200'),
        y: inch('feedRate', '200'),
        z: inch('feedRate', '40'),
      },
    }
    const d = machineSettingsDiff(m, settings({ 110: 5000, 11: 0.02, 100: 40, 101: 40, 102: 400 }))
    const c = d.changes.find((x) => x.setting === '$110')!
    expect([c.from, c.to]).toEqual(['200 in/min', '5000 mm/min'])
    expect(c.stored).toMatchObject({ source: '5000 mm/min', defaultUnit: 'in/min' })
    expect(d.changes.find((x) => x.setting === '$11')!.stored).toMatchObject({ source: '0.02 mm' })
    expect(d.changes.find((x) => x.setting === '$100')!.stored).toMatchObject({ source: '40' })
  })
})

describe('applySettingsChanges', () => {
  const dump = settings({ 20: 1, 110: 6000, 120: 400, 121: 400, 122: 100, 130: 750, 11: 0.02 })

  it('applies only the accepted changes; the machine model accepts the result', () => {
    const d = machineSettingsDiff(machineValues(), dump)
    const next = expectOk(
      applySettingsChanges(machineValues(), d, ['$110', '$11', '$120', '$121', '$122']),
    )
    expect(next.maxFeedRate.x).toEqual(feed('6000'))
    expect(next.travel.x).toEqual(len('800'))
    expect(next.junctionDeviation).toEqual(len('0.02'))
    expect(next.acceleration).toEqual({ x: num('400'), y: num('400'), z: num('100') })
    const m = expectOk(Machine.fromDTO(next))
    expect(m.junctionDeviation.unwrap().canonical).toBe(0.02)
  })

  it('rejects settings that are not changes and part of a new group', () => {
    const d = machineSettingsDiff(machineValues(), dump)
    const e = expectErrCode(
      applySettingsChanges(machineValues(), d, ['$999', '$120']),
      'input.malformed',
    )
    expect(e.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([
      ['accept.0', 'notAChange'],
      ['accept', 'allAxes'],
    ])
  })
})

describe('quantityWithUnit', () => {
  it('writes the bare-number unit, keeps a written one', () => {
    expect(quantityWithUnit(len('6'))).toBe('6 mm')
    expect(quantityWithUnit(qty('length', '1/4 in'))).toBe('1/4 in')
    expect(quantityWithUnit(num('40'), 'steps/mm')).toBe('40 steps/mm')
    expect(quantityWithUnit(num('40'))).toBe('40')
  })
})

describe('$20 and $23 (hardening M1)', () => {
  it('maps $20 to softLimits and $23 bits 0–1 to the homing corner; defaults count as unchanged', () => {
    const d = machineSettingsDiff(machineValues(), settings({ 20: 1, 23: 0 }))
    expect(d.unchanged).toEqual(expect.arrayContaining(['$20', '$23']))
    expect(d.changes).toEqual([])
    expect(d.ignored).toEqual([])
    const off = machineSettingsDiff(machineValues(), settings({ 20: 0, 23: 3 }))
    expect(off.changes.map((c) => [c.setting, c.field, c.from, c.to, c.stored])).toEqual([
      ['$20', 'softLimits', null, 'off', false],
      ['$23', 'homingCorner', null, 'frontLeft', 'frontLeft'],
    ])
  })

  it('compares with the stored values and skips Z homing down', () => {
    const m = { ...machineValues(), softLimits: false, homingCorner: 'backLeft' as const }
    const d = machineSettingsDiff(m, settings({ 20: 1, 23: 6 }))
    expect(d.changes.map((c) => [c.setting, c.from, c.to])).toEqual([['$20', 'off', 'on']])
    expect(d.skipped).toEqual([
      { setting: '$23', field: 'homingCorner', value: 6, rule: 'zHomesDown' },
    ])
    expect(machineSettingsDiff(m, settings({ 23: 1 })).unchanged).toEqual(['$23'])
  })

  it('applies accepted flag changes', () => {
    const d = machineSettingsDiff(machineValues(), settings({ 20: 0, 23: 2 }))
    const r = applySettingsChanges(machineValues(), d, ['$20', '$23']).unwrap()
    expect([r.softLimits, r.homingCorner]).toEqual([false, 'frontRight'])
  })
})

describe('$23 masks and $20 values (hardening DF33)', () => {
  // GRBL 1.1 `$23` homing dir invert: bit 0 X, bit 1 Y, bit 2 Z; a set bit homes that axis
  // towards − (left, front, down). Unset = + (right, back, up).
  it.each([
    [0, 'backRight'],
    [1, 'backLeft'],
    [2, 'frontRight'],
    [3, 'frontLeft'],
    [4, null],
    [5, null],
    [6, null],
    [7, null],
  ] as const)('mask %i → %s (null: skipped, Z homes down)', (mask, corner) => {
    const other = corner === 'frontLeft' ? 'backRight' : 'frontLeft'
    const stored = { ...machineValues(), homingCorner: other } as const
    const d = machineSettingsDiff(stored, settings({ 23: mask }))
    if (corner === null) {
      expect(d.changes).toEqual([])
      expect(d.skipped).toEqual([
        { setting: '$23', field: 'homingCorner', value: mask, rule: 'zHomesDown' },
      ])
      return
    }
    expect(d.changes).toEqual([
      {
        setting: '$23',
        field: 'homingCorner',
        value: mask,
        from: other,
        to: corner,
        stored: corner,
      },
    ])
    // the import and the virtual machine's `$23` agree
    expect(homingMaskOf(corner)).toBe(mask)
    const applied = applySettingsChanges(stored, d, ['$23']).unwrap()
    expect(applied.homingCorner).toBe(corner)
    expect(expectOk(Machine.fromDTO(applied)).homingCorner.unwrap()).toBe(corner)
  })

  it('round-trips every homing corner through its mask', () => {
    for (const corner of HOMING_CORNERS) {
      const d = machineSettingsDiff(
        { ...machineValues(), homingCorner: corner },
        settings({ 23: homingMaskOf(corner) }),
      )
      expect(d.unchanged).toEqual(['$23'])
    }
  })

  it.each([
    [0, undefined, null, 'off'],
    [0, true, 'on', 'off'],
    [0, false, undefined, undefined],
    [1, undefined, undefined, undefined],
    [1, true, undefined, undefined],
    [1, false, 'off', 'on'],
  ] as const)('soft limits %i with stored %s: from %s to %s', (value, stored, from, to) => {
    const m: MachineValuesDTO =
      stored === undefined ? machineValues() : { ...machineValues(), softLimits: stored }
    const d = machineSettingsDiff(m, settings({ 20: value }))
    if (to === undefined) {
      expect(d.changes).toEqual([])
      expect(d.unchanged).toEqual(['$20'])
      return
    }
    expect(d.changes).toEqual([
      { setting: '$20', field: 'softLimits', value, from, to, stored: value === 1 },
    ])
    expect(applySettingsChanges(m, d, ['$20']).unwrap().softLimits).toBe(value === 1)
  })

  it('leaves soft limits and the homing corner alone when $20 and $23 are missing', () => {
    const m = { ...machineValues(), softLimits: false, homingCorner: 'frontLeft' as const }
    const d = machineSettingsDiff(m, settings({ 110: 5000 }))
    for (const list of [d.changes, d.skipped]) {
      expect(list.map((c) => c.setting)).not.toEqual(expect.arrayContaining(['$20']))
      expect(list.map((c) => c.setting)).not.toEqual(expect.arrayContaining(['$23']))
    }
    expect(d.unchanged).toEqual(['$110'])
    const r = applySettingsChanges(m, d, []).unwrap()
    expect([r.softLimits, r.homingCorner]).toEqual([false, 'frontLeft'])
  })
})

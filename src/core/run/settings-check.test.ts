/**
 * The settings check's spindle range: `$30`/`$31` against the usable speeds, or against the
 * controller PWM range when the machine sets one. Spec: docs/modes/run-machine.md#settings-check
 */
import { describe, expect, it } from 'vitest'
import { len, machineValues, num, rpm, watt } from '../library/library.fixture'
import type { MachineValuesDTO } from '../library/machine.dto'
import { settingsCheck } from './settings-check'

const machine = (spindle: Partial<MachineValuesDTO['spindle']> = {}): MachineValuesDTO => ({
  ...machineValues(),
  spindle: { control: 'gcode', maxSpeed: rpm('24000'), minSpeed: rpm('6200'), ...spindle },
})
const controller = { '22': 1, '30': 24000, '31': 2930 }

describe('settingsCheck: spindle range', () => {
  it('compares $31 with minSpeed when no controller range is set', () => {
    const c = settingsCheck(machine(), controller, 'machine')
    expect(c.matches).toBe(false)
    expect(c.differences).toEqual([
      { setting: '$31', field: 'spindle.minSpeed', controller: '2930 rpm', machine: '6200 rpm' },
    ])
  })

  it('compares $31/$30 with controllerMinSpeed/controllerMaxSpeed when set', () => {
    const ok = settingsCheck(machine({ controllerMinSpeed: rpm('2930') }), controller, 'machine')
    expect(ok.matches).toBe(true)
    expect(ok.differences).toEqual([])
    const off = settingsCheck(
      machine({ controllerMinSpeed: rpm('3000'), controllerMaxSpeed: rpm('25000') }),
      controller,
      'machine',
    )
    expect(off.differences.map((d) => [d.setting, d.field])).toEqual([
      ['$30', 'spindle.controllerMaxSpeed'],
      ['$31', 'spindle.controllerMinSpeed'],
    ])
  })
})

describe('settingsCheck: travel (hardening DF263)', () => {
  const m = (): MachineValuesDTO => ({
    ...machineValues(),
    travel: { x: len('300'), y: len('200'), z: len('80') },
  })
  const dump = { '22': 1, '130': 304.3, '131': 201.741, '132': 80 }

  it('does not refuse runs for a travel difference with soft limits off', () => {
    const c = settingsCheck(m(), { ...dump, '20': 0 }, 'machine')
    expect(c.differences).toEqual([])
    expect(c.matches).toBe(true)
  })

  it('refuses runs for a travel difference with soft limits on', () => {
    const c = settingsCheck(m(), { ...dump, '20': 1 }, 'machine')
    expect(c.differences.map((d) => d.setting)).toEqual(['$130', '$131'])
    expect(c.matches).toBe(false)
  })
})

describe('settingsCheck: laser mode (DF234 LZ1)', () => {
  const ok = { '22': 1, '30': 24000, '31': 6200 }

  it('never matches with $32=1, even when everything else does', () => {
    expect(settingsCheck(machine(), { ...ok, '32': 0 }, 'plan')).toMatchObject({
      mode: 'spindle',
      matches: true,
      differences: [],
    })
    const c = settingsCheck(machine(), { ...ok, '32': 1 }, 'plan')
    expect(c.mode).toBe('laser')
    expect(c.matches).toBe(false)
    expect(c.differences).toEqual([
      { setting: '$32', field: 'laserMode', controller: 'on', machine: 'off' },
    ])
  })

  it("does not hold the laser's $30/$31 against the spindle", () => {
    const c = settingsCheck(machine(), { '22': 1, '30': 1000, '31': 0, '32': 1 }, 'machine')
    expect(c.differences.map((d) => d.setting)).toEqual(['$32'])
  })

  it("compares $30/$31 with a laser head's S range", () => {
    const laser = { name: 'IR', power: watt('2'), wavelength: num('1064') }
    const m = {
      ...machine(),
      laser: { ...laser, control: { maxS: num('1000'), minS: num('0') } },
    }
    const at = (s30: number) =>
      settingsCheck(m, { '22': 1, '30': s30, '31': 0, '32': 1 }, 'plan').differences
    expect(at(1000).map((d) => d.setting)).toEqual(['$32'])
    expect(at(255)).toEqual([
      { setting: '$32', field: 'laserMode', controller: 'on', machine: 'off' },
      { setting: '$30', field: 'laser.control.maxS', controller: '255', machine: '1000' },
    ])
  })

  it("DF782: the spindle's range left in laser mode: refused for $32 alone", () => {
    const laser = { name: 'IR', power: watt('2'), wavelength: num('1064') }
    const m = { ...machine(), laser: { ...laser, control: { maxS: num('1000'), minS: num('0') } } }
    const c = settingsCheck(m, { ...ok, '32': 1 }, 'plan')
    expect(c.matches).toBe(false)
    expect(c.differences.map((d) => d.setting)).toEqual(['$32'])
  })

  it('a $$ without $32 is spindle mode, as before', () => {
    expect(settingsCheck(machine(), ok, 'machine')).toMatchObject({
      mode: 'spindle',
      matches: true,
    })
  })
})

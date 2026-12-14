// The machine's laser head (DF234 LZ2). Doc: docs/architecture/library.md#laser-head
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { deg, feed, len, machineValues, num, watt } from './library.fixture'
import { laserNeedsPowerCheck } from './laser'
import type { LaserDTO, LaserPresetDTO } from './laser.dto'
import { Machine } from './machine'
import { MachineValuesDtoSchema, type MachineValuesDTO } from './machine.dto'

const preset = (over: Partial<LaserPresetDTO> = {}): LaserPresetDTO => ({
  name: 'Anodised mark',
  power: num('30%'),
  speed: feed('1200'),
  passes: 1,
  ...over,
})
const laser = (over: Partial<LaserDTO> = {}): LaserDTO => ({
  name: 'IR 2 W',
  power: watt('2'),
  wavelength: num('1064'),
  ...over,
})
const machine = (l?: LaserDTO): MachineValuesDTO =>
  ({ ...machineValues(), ...(l === undefined ? {} : { laser: l }) }) as MachineValuesDTO
const load = (l: LaserDTO) => Machine.fromDTO(machine(l))
/** `path: rule` of every issue. */
const issues = (l: LaserDTO): string[] => {
  const r = load(l)
  return r.isOk() ? [] : r.unwrapErr().issues.map((i) => `${i.path.join('.')}: ${i.rule}`)
}

describe('laser head', () => {
  it('a machine without one is stored as before, byte for byte', () => {
    const dto = machine()
    const out = Machine.fromDTO(dto).unwrap().toDTO()
    expect('laser' in out).toBe(false)
    expect(JSON.stringify(Machine.fromDTO(out).unwrap().toDTO())).toBe(JSON.stringify(out))
  })

  it('fills the S range, the wiring and the presets when left out; unset stays unset', () => {
    const out = load(laser()).unwrap().toDTO().laser!
    expect(out).toEqual({
      ...laser(),
      control: { maxS: num('1000'), minS: num('0') },
      wiring: 'sharedPwm',
      presets: [],
    })
    // never measured is not 0
    for (const k of ['offset', 'focusBelowNose', 'focusDistance', 'separateSignalConfirmed'])
      expect(k in out, k).toBe(false)
    const zero = load(laser({ offset: { x: len('0'), y: len('0') }, focusBelowNose: len('0') }))
    const l = zero.unwrap().laser.unwrap()
    expect(l.offset.unwrap().x.canonical).toBe(0)
    expect(l.focusBelowNose.unwrap().canonical).toBe(0)
  })

  it('round-trips every field through the stored shape', () => {
    const all = laser({
      spotSize: len('0.03'),
      offset: { x: len('-42.5'), y: len('3') },
      focusBelowNose: len('-12'),
      focusDistance: len('23'),
      control: { maxS: num('255'), minS: num('1') },
      wiring: 'ownOutput',
      separateSignalConfirmed: true,
      airAssist: 'M8',
      pointer: true,
      presets: [
        preset({
          materialClass: 'aluminum',
          finish: 'anodised',
          lineInterval: len('0.05'),
          angle: deg('45'),
          zStepPerPass: len('0'),
          airAssist: true,
        }),
        preset({ name: 'Second' }),
      ],
    })
    expect(issues(all)).toEqual([])
    const out = load(all).unwrap().toDTO()
    expect(out.laser).toEqual(all)
    expect(parseWith(MachineValuesDtoSchema, out, 'test').unwrap()).toEqual(out)
  })

  it('checks every field below laser', () => {
    expect(issues(laser({ name: '' }))).toEqual(['laser.name: length'])
    expect(issues(laser({ power: watt('0') }))).toEqual(['laser.power: positive'])
    expect(issues(laser({ wavelength: num('1.064') }))).toEqual([
      'laser.wavelength: wavelengthRange',
    ])
    expect(issues(laser({ wavelength: num('10600') }))).toEqual([])
    expect(issues(laser({ spotSize: len('0'), focusDistance: len('-1') }))).toEqual([
      'laser.spotSize: positive',
      'laser.focusDistance: positive',
    ])
    expect(issues(laser({ control: { maxS: num('0') } }))).toContain('laser.control.maxS: positive')
    expect(issues(laser({ control: { minS: num('-1') } }))).toEqual([
      'laser.control.minS: nonNegative',
    ])
    expect(issues(laser({ control: { maxS: num('255'), minS: num('255') } }))).toEqual([
      'laser.control.minS: lessThanMaxS',
    ])
  })

  it('checks the presets: share of full power, passes, unique names, air assist', () => {
    const bad = (p: Partial<LaserPresetDTO>, l: Partial<LaserDTO> = {}) =>
      issues(laser({ ...l, presets: [preset(p)] }))
    expect(bad({})).toEqual([])
    expect(bad({ power: num('100%') })).toEqual([])
    // a bare 30 is 3000 %: refused, never read as 0.3 %
    expect(bad({ power: num('30') })).toEqual(['laser.presets.0.power: atMostFull'])
    expect(bad({ power: num('0%') })).toEqual(['laser.presets.0.power: positive'])
    expect(bad({ speed: feed('0') })).toEqual(['laser.presets.0.speed: positive'])
    for (const passes of [0, 1.5, 101])
      expect(bad({ passes }), String(passes)).toEqual(['laser.presets.0.passes: passCount'])
    expect(bad({ lineInterval: len('0'), zStepPerPass: len('-0.1') })).toEqual([
      'laser.presets.0.lineInterval: positive',
      'laser.presets.0.zStepPerPass: nonNegative',
    ])
    expect(bad({ airAssist: true })).toEqual(['laser.presets.0.airAssist: airNeedsOutput'])
    expect(bad({ airAssist: true }, { airAssist: 'M7' })).toEqual([])
    expect(issues(laser({ presets: [preset(), preset()] }))).toEqual([
      'laser.presets.1.name: uniqueName',
    ])
  })

  it('drops the power check only for a measured separate signal', () => {
    const needs = (l: Partial<LaserDTO>) =>
      laserNeedsPowerCheck(load(laser(l)).unwrap().laser.unwrap())
    expect(needs({})).toBe(true)
    expect(needs({ wiring: 'sharedPwm' })).toBe(true)
    // choosing its own output is not the measurement
    expect(needs({ wiring: 'ownOutput' })).toBe(true)
    expect(needs({ wiring: 'ownOutput', separateSignalConfirmed: false })).toBe(true)
    expect(needs({ wiring: 'ownOutput', separateSignalConfirmed: true })).toBe(false)
    expect(issues(laser({ separateSignalConfirmed: true }))).toEqual([
      'laser.separateSignalConfirmed: signalNeedsOwnOutput',
    ])
  })
})

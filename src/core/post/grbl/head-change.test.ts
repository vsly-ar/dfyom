// The head-change marker and the program check. Doc: docs/modes/run-laser.md#the-marker
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import {
  headChangeLine,
  headChanges,
  looksLikeLaserFile,
  parseHeadChange,
  type HeadChange,
} from './head-change'

const LASER = '(DFYOM HEAD CHANGE 1: laser IR 2 W)'
const SPINDLE = '(DFYOM HEAD CHANGE 2: spindle)'
const rules = (lines: string[]) =>
  expectErrCode(headChanges(lines), 'run.program').issues.map(
    (i) => `${i.params?.['line']} ${i.rule}`,
  )

describe('the marker', () => {
  it('is written and read by the same file', () => {
    const all: HeadChange[] = [
      { n: 1, to: 'laser', name: 'IR 2 W' },
      { n: 2, to: 'spindle' },
      { n: 3, to: 'laser' },
    ]
    expect(all.map(headChangeLine)).toEqual([LASER, SPINDLE, '(DFYOM HEAD CHANGE 3: laser)'])
    expect(all.map((c) => parseHeadChange(headChangeLine(c)))).toEqual(all)
  })

  it('any laser name gives a line GRBL takes: ASCII, no real-time characters, under 80 bytes', () => {
    const line = headChangeLine({ n: 9999, to: 'laser', name: `(a)?!~ é\n${'x'.repeat(200)}` })
    expect(line).toMatch(/^[\x20-\x7e]+$/)
    expect(line.slice(1, -1)).not.toMatch(/[()?!~]/)
    expect(line.length).toBeLessThan(80)
    expect(parseHeadChange(line)?.to).toBe('laser')
  })
})

describe('headChanges', () => {
  it('finds them with their lines; a program may end in the laser head', () => {
    const lines = ['M3 S18000', 'M5', LASER, 'M4 S300', 'G1 X1', 'M5', SPINDLE, 'M3 S18000']
    expect(expectOk(headChanges(lines)).map((c) => [c.n, c.to, c.line])).toEqual([
      [1, 'laser', 3],
      [2, 'spindle', 7],
    ])
    expect(expectOk(headChanges(lines.slice(0, 6)))).toHaveLength(1)
    expect(expectOk(headChanges(['G0 X1', 'M3 S1000']))).toEqual([])
  })

  it('refuses a marker that does not read, instead of streaming it as a comment', () => {
    expect(rules(['(DFYOM HEAD CHANGE 1: plasma)'])).toEqual(['1 headMarker'])
    expect(rules(['(dfyom head change 1: laser)'])).toEqual(['1 headMarker'])
    expect(rules([`${LASER} M5`])).toEqual(['1 headMarker'])
  })

  it('refuses a program cut off inside a laser stretch, and two changes to the same head', () => {
    expect(rules(['M4 S300', 'M5', SPINDLE])).toEqual(['3 headOrder'])
    expect(rules([LASER, LASER])).toEqual(['2 headOrder'])
  })

  it('refuses M3 or a tool change in the laser stretch, and a head change with the output on', () => {
    expect(rules([LASER, 'M3 S300'])).toEqual(['2 headConstantPower'])
    expect(rules([LASER, '(DFYOM TOOL CHANGE 2: x)'])).toEqual(['2 headTool'])
    expect(rules(['M3 S1', LASER])).toEqual(['2 headOff'])
    expect(rules([LASER, 'M4 S3', SPINDLE, 'M3 S1'])).toEqual(['3 headOff'])
  })

  it('refuses a spindle start without S after the laser: the modal S is its power', () => {
    expect(rules([LASER, 'M4 S3', 'M5', SPINDLE, 'M3'])).toEqual(['5 headSpeed'])
    expectOk(headChanges([LASER, 'M4 S3', 'M5', SPINDLE, 'S18000', 'M3']))
    // M30 is not M3
    expectOk(headChanges([LASER, 'M30']))
  })
})

describe('looksLikeLaserFile', () => {
  it('M4, or S changing inside feed moves; not a spindle program', () => {
    expect(looksLikeLaserFile(['M4 S0', 'G1 X1 S300'])).toBe(true)
    expect(looksLikeLaserFile(['M3', 'G1 X1 S1', 'X2 S2', 'X3 S3', 'X4 S4'])).toBe(true)
    expect(looksLikeLaserFile(['M3 S18000', 'G1 X1 F500', 'X2', 'M5', 'M3 S12000'])).toBe(false)
    expect(looksLikeLaserFile(['(M4)', 'G1 X1'])).toBe(false)
    // left-hand tapping or a reversed tool of a tool-changing program
    expect(looksLikeLaserFile(['M6 T1', 'M4 S500'])).toBe(false)
  })
})

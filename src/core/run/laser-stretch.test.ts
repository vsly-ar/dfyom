// What the steps before Start laser read from the program's text (DF234 LZ4), and the text they
// write. Doc: docs/modes/run-laser.md#laser-steps
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import {
  focusedLines,
  focusRange,
  laserStretches,
  testFireLimitMs,
  testFireSeconds,
  testFireLines,
} from './laser-stretch'

const PROGRAM = [
  'G90 G94 G17 G21',
  'M3 S18000',
  'G53 G0 Z-5',
  'G0 X1 Y1',
  'G1 Z-2 F500',
  'M5',
  '(DFYOM HEAD CHANGE 1: laser IR 2 W)',
  'G90 G94 G17 G21',
  'G54',
  'G0 Z25',
  'M4 S0',
  'X55 Y2',
  'Z14.5',
  'G1 Y-2 F300 S600',
  'G0 Z25 S0',
  'X73 Y8',
  'Z14.4',
  'G1 X77 F600 S250',
  'G0 Z25 S0',
  'M5',
  '(DFYOM HEAD CHANGE 2: spindle)',
  'M3 S12000',
  'G1 X200',
]
const stretch = (lines: readonly string[]) => expectOk(laserStretches(lines))[0]!

describe('laserStretches', () => {
  it('reads the marks, the first one, its focus and the travel height', () => {
    expect(expectOk(laserStretches(PROGRAM))).toEqual([
      {
        n: 1,
        from: 7,
        to: 20,
        metric: true,
        feed: 500,
        first: { at: [55, 2], s: 600, feed: 300 },
        rect: [
          [55, -2],
          [77, -2],
          [77, 8],
          [55, 8],
        ],
        focusZ: 14.5,
        travelZ: 25,
        lowZ: 14.4,
        highZ: 14.5,
      },
    ])
    expect(expectOk(laserStretches(['G90', 'M3 S1000', 'G1 X1 F100']))).toEqual([])
  })

  it('offers no place it was not told: X and Y, and a travel height above the marks', () => {
    const head = ['G21 G90', '(DFYOM HEAD CHANGE 1: laser A)', 'M4 S300']
    const noY = stretch([...head, 'G0 X5 Z9', 'Z3', 'G1 X8 F600', 'G0 Z9'])
    expect(noY.rect).toBeUndefined()
    expect(noY.focusZ).toBe(3)
    const flat = stretch([...head, 'G0 X5 Y5 Z3', 'G1 X8 F600'])
    expect(flat.rect).toHaveLength(2)
    expect(flat.focusZ).toBeUndefined()
    // a machine move before it: the work position is not the program's to say any more
    const moved = stretch(['G21 G90 G0 X1 Y1', 'G53 G0 X-10 Y-10', ...head, 'G0 X5', 'G1 X8 F600'])
    expect(moved.rect).toBeUndefined()
  })

  it.each(['G91', 'G53 G0 X1', 'G55', 'G10 L2 P1 X0', 'G92 X0', 'G28', 'G18', 'G43.1 Z1'])(
    'refuses %s in a stretch',
    (bad) => {
      const lines = ['G21 G90', '(DFYOM HEAD CHANGE 1: laser A)', 'M4 S300', bad, 'G1 X8 F600']
      const r = laserStretches(lines)
      expect(r.unwrapErr().issues[0]).toMatchObject({ rule: 'laserStretch', params: { line: 4 } })
    },
  )
})

describe('focusedLines', () => {
  it('moves the marks, not the travel height, and always from the program as it was', () => {
    const s = stretch(PROGRAM)
    const z = (lines: readonly string[]) => lines.filter((l) => l.includes('Z'))
    expect(z(expectOk(focusedLines(PROGRAM, s, -1.25)))).toEqual([
      'G0 Z25',
      'Z13.25',
      'G0 Z25 S0',
      'Z13.15',
      'G0 Z25 S0',
    ])
    expect(expectOk(focusedLines(PROGRAM, s, 0))).toEqual(PROGRAM.slice(7, 20))
    expect(focusRange(s)).toEqual({ min: -1.5, max: 10.5 })
  })

  it('in inches', () => {
    const lines = [
      'G20 G90',
      '(DFYOM HEAD CHANGE 1: laser A)',
      'M4 S0',
      'G0 X1 Y1 Z1',
      'Z0.5',
      'G1 X2 F10 S300',
      'G0 Z1 S0',
    ]
    const s = stretch(lines)
    expect(s.focusZ).toBeCloseTo(12.7)
    expect(expectOk(focusedLines(lines, s, 2.54))).toContain('Z0.6')
  })

  const burn = (...heights: string[]) => [
    'G21 G90 G0 X0 Y0',
    '(DFYOM HEAD CHANGE 1: laser A)',
    'M4 S0',
    'G0 X1 Y1 Z25',
    ...heights.flatMap((h) => [h, 'G1 X2 F300 S300', 'G0 X1 S0']),
    'G0 Z25',
  ]
  it.each([
    ['G0 Z 14.5', 'G0Z15.5'],
    ['G0 Z+14.5', 'G0Z15.5'],
    ['g0 z1 4.5', 'G0Z15.5'],
    ['G0 Z14.', 'G0Z15'],
    ['G0 Z .5', 'G0Z1.5'],
    ['G0 Z-0.5', 'G0Z0.5'],
    ['/G0 Z14.5', 'G0Z15.5'],
    ['(was Z3) G0 Z14.5 ; not Z9', 'G0Z15.5'],
    ['(was Z3)G0(Z4)Z(5)14.5(Z6)', 'G0Z15.5'],
  ])('%s is read as GRBL reads it: every height moves', (line, moved) => {
    const lines = burn(line, 'G0 Z14.4')
    const s = stretch(lines)
    const out = expectOk(focusedLines(lines, s, 1))
    expect(out.slice(2, 3)).toEqual([moved])
    expect(out.filter((l) => l.includes('Z'))).toEqual(['G0 X1 Y1 Z25', moved, 'G0Z15.4', 'G0 Z25'])
    // what the program says now: all its marks higher by the same
    const now = stretch([...lines.slice(0, s.from), ...out])
    expect(now.focusZ).toBeCloseTo(s.focusZ! + 1)
    expect(now.lowZ).toBeCloseTo(s.lowZ! + 1)
    expect(now.highZ).toBeCloseTo(s.highZ! + 1)
    expect(now.travelZ).toBe(s.travelZ)
  })

  it('a Z in a comment only is no height', () => {
    const lines = burn('G0 Z14.5 (to Z3)', 'M4 (Z9)', '; Z14.5')
    const out = expectOk(focusedLines(lines, stretch(lines), 1))
    expect(out).toContain('M4 (Z9)')
    expect(out).toContain('; Z14.5')
  })

  it('a Z it cannot read refuses the whole shift', () => {
    const lines = burn('G0 Z14.5')
    const s = stretch(lines)
    const broken = lines.map((l) => (l === 'G0 X1 S0' ? 'G0 Z1.2.3' : l))
    expect(focusedLines(broken, s, 1).unwrapErr().issues[0]?.rule).toBe('laserFocus')
  })

  it('a first mark at a height from before the stretch offers no focus: it could not move', () => {
    const lines = [
      'G21 G90 G0 X0 Y0 Z3',
      '(DFYOM HEAD CHANGE 1: laser A)',
      'M4 S0',
      'G1 X2 F300 S300',
      'G0 Z9',
      'Z3',
      'G1 X4 S300',
      'G0 Z9',
    ]
    expect(stretch(lines).focusZ).toBeUndefined()
  })
})

describe('testFireLines', () => {
  it('DF1220: the reply limit covers the strokes at the feed override', () => {
    // 4 mm at 30 mm/min: 8 s, at 10 % 80 s (one fixed limit of 20 s closed the connection)
    expect([30, 24].map((f) => testFireSeconds(f))).toEqual([8, 10])
    expect(testFireSeconds(30, 50)).toBe(16)
    expect(testFireLimitMs(30)).toBe(18_000)
    expect(testFireLimitMs(30, 10)).toBe(90_000)
    expect(testFireLimitMs(30, 200)).toBe(18_000)
  })

  it('burns only its two strokes, ends off and gives the modes back', () => {
    const lines = testFireLines(stretch(PROGRAM))
    expect(lines).toEqual([
      'G91G21G94',
      'M4S0',
      'G0X-1',
      'G1X2F300S600',
      'G0X-1Y-1S0',
      'G1Y2S600',
      'G0Y-1S0',
      'M5S0',
      'G21G90F500',
    ])
    // one buffer: a cable that fails after it leaves nothing on
    expect(lines.reduce((n, l) => n + l.length + 1, 0)).toBeLessThan(128)
  })
})

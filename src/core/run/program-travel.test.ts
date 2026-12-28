// The travel after a tool change (hardening DF1216), pure: the survey of a program's stretches and
// what the live zero leaves outside. The check before a run is in gcode-file.test.ts.
// Doc: docs/modes/run.md#the-travel-after-a-tool-change-df1216
import { describe, expect, it } from 'vitest'
import {
  fileSoftLimits,
  hasToolWait,
  surveyTravel,
  zeroMisses,
  zeroMissText,
  type TravelAt,
} from './program-travel'

const CHANGE = (n: number) => [`(DFYOM TOOL CHANGE ${n}: bit)`, 'M0']
/** Tool 2 goes down to −3, then −10.2; tool 3 to −1. */
const PROGRAM = [
  'G21 G90',
  'G53 G0 Z-1',
  'G0 X10 Y10',
  'G0 Z5',
  'G1 Z-2 F100',
  'G53 G0 Z-1',
  ...CHANGE(2),
  'G0 X20',
  'G0 Z5',
  'G1 Z-3',
  'G1 Z-10.2',
  'G53 G0 Z-1',
  ...CHANGE(3),
  'G0 X30 Y30',
  'G0 Z8',
  'G1 Z-1',
  'G53 G0 Z-1',
]
const at = (z: number, over: Partial<TravelAt> = {}): TravelAt => ({
  workZero: [-200, -150, z],
  mpos: [-100, -100, -1],
  travel: [300, 200, 80],
  ...over,
})
const misses = (line: number, where: TravelAt, lines: readonly string[] = PROGRAM) =>
  zeroMisses(surveyTravel(lines), line, where)

describe('zeroMisses (DF1216)', () => {
  it('the deepest point of the whole stretch against the end of the Z travel', () => {
    const [m, ...more] = misses(7, at(-73.93))
    expect(more).toEqual([])
    expect(m).toMatchObject({ axis: 'z', end: 'low', at: -10.2 })
    expect(m!.by).toBeCloseTo(4.13, 9)
    expect(zeroMissText(m!)).toBe(
      'With this tool the program goes down to Z -10.2 mm, 4.13 mm past the bottom of the Z travel. The tool sticks out too little: pull it out by at least 4.13 mm, touch off again, then continue.',
    )
    // by what it says it fits
    expect(misses(7, at(-73.93 + 4.13))).toEqual([])
  })

  it('each tool change for itself: the next tool gets another zero', () => {
    expect(misses(14, at(-73.93))).toEqual([])
    expect(misses(14, at(-79.5))).toMatchObject([{ axis: 'z', end: 'low', at: -1 }])
  })

  it('the top end, and a stretch longer than the travel', () => {
    const [m] = misses(14, at(-5))
    expect(m).toMatchObject({ axis: 'z', end: 'high', at: 8, by: 3 })
    expect(zeroMissText(m!)).toContain('push it in by at least 3 mm')
    const long = [...CHANGE(2), 'G0 Z50', 'G1 Z-40 F100']
    expect(misses(1, at(-45), long)).toMatchObject([{ axis: 'z', end: 'both', by: 10 }])
  })

  it('X and Y to the end of the program, also past the next tool change', () => {
    const [m] = misses(7, at(-60, { workZero: [-25, -150, -60] }))
    expect(m).toMatchObject({ axis: 'x', end: 'high', at: 30, by: 5 })
    expect(zeroMissText(m!)).toContain('move the X zero 5 mm to the left')
  })

  it('the marked work area binds where it is inside the travel', () => {
    const workArea = { min: [-300, -200, -70], max: [0, 0, 0] } as const
    const [m] = misses(7, at(-62, { workArea }))
    expect(m).toMatchObject({ axis: 'z', end: 'low', workArea: true })
    expect(m!.by).toBeCloseTo(2.2, 9)
    // touched off outside the area (a tool setter): only where the program goes counts
    expect(misses(7, at(-50, { workArea, mpos: [-100, -100, -75] }))).toEqual([])
    const aside = { min: [-190, -145, -80], max: [-110, -110, 0] } as const
    const xy = { workZero: [-200, -150, -50] as const, workArea: aside }
    expect(misses(7, at(-50, { ...xy, mpos: [-5, -5, -30] }))).toEqual([])
  })

  it('relative moves count from where the machine stands, inches as inches', () => {
    const relative = [...CHANGE(2), 'G21 G91', 'G1 Z-10 F100', 'G1 Z-10']
    const down = { mpos: [-100, -100, -65] as const }
    expect(misses(1, at(-20, down), relative)).toMatchObject([{ axis: 'z', end: 'low', by: 5 }])
    const inch = ['G20 G90', ...CHANGE(2), 'G1 Z-1 F10']
    expect(misses(2, at(-60), inch)[0]?.by).toBeCloseTo(5.4, 9)
  })

  it('a helix and an arc count their bulge', () => {
    const arc = [...CHANGE(2), 'G21 G90', 'G0 X0 Y0 Z1', 'G2 X0 Y0 I10 J0 Z-4 F100']
    const [x, z] = misses(1, at(-77, { workZero: [-15, -100, -77] }), arc)
    expect(x).toMatchObject({ axis: 'x', end: 'high' })
    expect(x!.by).toBeCloseTo(5, 1)
    expect(z).toMatchObject({ axis: 'z', at: -4, by: 1 })
  })

  it('knows a program that waits at no tool change', () => {
    expect(hasToolWait(PROGRAM)).toBe(true)
    // the tool that is in already: a marker without its M0
    expect(hasToolWait(['(DFYOM TOOL CHANGE 1: bit)', 'G0 Z5'])).toBe(false)
  })
})

describe('fileSoftLimits', () => {
  it('DF1587: refuses a later tool that needs more than the whole Z travel, at any zero', () => {
    const file = (deep: string) => [
      'G21 G90',
      'G0 Z5',
      'G1 Z-1 F300',
      'G0 Z5',
      ...CHANGE(2),
      'G0 Z5',
      `G1 Z${deep} F300`,
      'G0 Z5',
    ]
    const where = { ...at(-40), mpos: [-100, -100, -30] as const }
    expect(fileSoftLimits(file('-76'), where)).toMatchObject([
      { rule: 'softLimit', params: { axis: 'z', span: 81 } },
    ])
    expect(fileSoftLimits(file('-76'), where)[0]!.params).not.toHaveProperty('shift')
    // deeper than this zero allows, but its own zero may be another: checked at the change
    expect(fileSoftLimits(file('-60'), where)).toEqual([])
  })
})

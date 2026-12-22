// DF1205: the active offsets of a `$#` reply. Doc: docs/modes/run-machine.md#leftover-offsets-df1205
import { describe, expect, it } from 'vitest'
import { parseLine, parseParameters } from './grbl/status'
import { activeOffset, clearLines, noWorkOffset } from './work-offset'

const read = (...lines: string[]) => activeOffset(parseParameters(lines.map(parseLine), false))

describe('activeOffset', () => {
  it('none when both are zero, or not reported at all', () => {
    expect(read('[G54:-10.000,0.000,0.000]', '[G92:0.000,0.000,0.000]', '[TLO:0.000]')).toBe(
      undefined,
    )
    expect(read('[G54:-10.000,0.000,0.000]')).toBe(undefined)
  })

  it('G92 and the tool length, as one number (GRBL) or three (grblHAL)', () => {
    expect(read('[G92:5.000,0.000,0.000]', '[TLO:0.000]')).toEqual({ g92: [5, 0, 0] })
    expect(read('[G92:0.000,0.000,0.000]', '[TLO:-3.200]')).toEqual({ toolLength: [0, 0, -3.2] })
    expect(read('[TLO:0.000,0.000,1.500]')).toEqual({ toolLength: [0, 0, 1.5] })
  })

  it('is cleared by the lines of what is active, and the refusal names it', () => {
    const both = { g92: [5, 0, -1], toolLength: [0, 0, -3.2] } as const
    expect(clearLines(both)).toEqual(['G92.1', 'G49'])
    expect(clearLines({ toolLength: [0, 0, 1] })).toEqual(['G49'])
    expect(noWorkOffset(undefined, 'Idle', 'test').isOk()).toBe(true)
    const e = noWorkOffset(both, 'Idle', 'test').unwrapErr()
    expect(e.message).toBe(
      'the controller has a leftover offset: G92 (X 5.000 Z -1.000 mm) and tool length (Z -3.200 mm); clear it first',
    )
    expect(e.issues[0]).toMatchObject({
      rule: 'workOffsetActive',
      message: 'run.workOffset.clear clears it',
    })
  })
})

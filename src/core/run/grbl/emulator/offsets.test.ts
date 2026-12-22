// DF1205: `G92`, `G92.1`, `G43.1` and `G49` in the emulator, as GRBL 1.1 takes and reports them.
// Doc: docs/architecture/grbl.md#protocol-subset
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../../shared/testing/result'
import { initialParserState, parseBlock, STATUS } from './gcode'
import { GrblEmulator, type EmulatorOptions } from './emulator'

const emulator = (o: EmulatorOptions = {}) => {
  const e = expectOk(GrblEmulator.create({ homing: false, ...o }))
  e.readOutput()
  return e
}
const send = (e: GrblEmulator, text: string): string[] => {
  e.receive(Uint8Array.from(text, (c) => c.charCodeAt(0)))
  e.advanceTo(e.time + 60_000)
  return e
    .readOutput()
    .split('\r\n')
    .filter((l) => l !== '')
}
const line = (e: GrblEmulator, tag: string) => send(e, '$#\n').find((l) => l.startsWith(`[${tag}:`))
const report = (e: GrblEmulator) => send(e, '?').join('')

describe('offsets on top of G54', () => {
  it('G92 shifts where the work coordinates lie, not the machine', () => {
    const e = emulator()
    send(e, 'G10 L2 P1 X10 Y0 Z0\nG0 X5\n')
    expect(e.status().mpos[0]).toBeCloseTo(15, 3)
    expect(send(e, 'G92 X2\n')).toEqual(['ok'])
    expect(e.status().mpos[0]).toBeCloseTo(15, 3)
    expect(line(e, 'G54')).toBe('[G54:10.000,0.000,0.000]')
    expect(line(e, 'G92')).toBe('[G92:3.000,0.000,0.000]')
    expect(e.workCoordinateOffset).toEqual([13, 0, 0])
    expect(report(e)).toContain('WCO:13.000,0.000,0.000')
    send(e, 'G0 X0\n')
    expect(e.status().mpos[0]).toBeCloseTo(13, 3)
    send(e, 'G92.1\nG0 X0\n')
    expect(line(e, 'G92')).toBe('[G92:0.000,0.000,0.000]')
    expect(e.status().mpos[0]).toBeCloseTo(10, 3)
  })

  it('G43.1 adds to Z; G10 L20 makes the position read the value all the same', () => {
    const e = emulator()
    send(e, 'G43.1 Z-3.2\n')
    expect(line(e, 'TLO')).toBe('[TLO:-3.200]')
    send(e, 'G10 L20 P1 Z0\n')
    expect(line(e, 'G54')).toBe('[G54:0.000,0.000,3.200]')
    expect(e.workCoordinateOffset[2]).toBeCloseTo(0, 9)
    send(e, 'G49\n')
    expect(line(e, 'TLO')).toBe('[TLO:0.000]')
  })

  it('stay after a program ends, and go with a reset unless the controller keeps G92', () => {
    const e = emulator()
    send(e, 'G92 X-1\nG43.1 Z1\nM30\n')
    expect(e.workCoordinateOffset).toEqual([1, 0, 1])
    send(e, '\x18')
    expect(e.workCoordinateOffset).toEqual([0, 0, 0])
    const hal = emulator({ keptG92: [0, 0, -3] })
    send(hal, '\x18')
    expect(line(hal, 'G92')).toBe('[G92:0.000,0.000,-3.000]')
    send(hal, 'G92.1\n\x18')
    expect(line(hal, 'G92')).toBe('[G92:0.000,0.000,0.000]')
  })

  it('are still refused in a program file', () => {
    const state = initialParserState([0, 0, 0], [0, 0, 0])
    for (const l of ['G92X0', 'G92.1', 'G43.1Z1'])
      expect(parseBlock(l, state, { arcTolerance: 0.002 }).unwrapErr()).toBe(
        STATUS.unsupportedCommand,
      )
  })
})

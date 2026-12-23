// DF1205: G54–G59, G10 for each, the planes, the coolant and `$N` in the emulator, as GRBL 1.1 takes
// and reports them. Doc: docs/architecture/grbl.md#protocol-subset
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../../shared/testing/result'
import { GrblEmulator } from './emulator'
import { initialParserState, parseBlock, STATUS } from './gcode'

const emulator = () => {
  const e = expectOk(GrblEmulator.create({ homing: false }))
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
const modes = (e: GrblEmulator) => send(e, '$G\n')[0]
const line = (e: GrblEmulator, tag: string) => send(e, '$#\n').find((l) => l.startsWith(`[${tag}:`))

describe('work systems', () => {
  it('each has its own zero; the chosen one places the work coordinates', () => {
    const e = emulator()
    send(e, 'G10 L2 P1 X10\nG10 L2 P2 X100 Z-5\n')
    expect(line(e, 'G54')).toBe('[G54:10.000,0.000,0.000]')
    expect(line(e, 'G55')).toBe('[G55:100.000,0.000,-5.000]')
    expect(e.workCoordinateOffset).toEqual([10, 0, 0])
    expect(send(e, 'G55\n')).toEqual(['ok'])
    expect(modes(e)).toContain(' G55 G17 ')
    expect(send(e, '?').join('')).toContain('WCO:100.000,0.000,-5.000')
    // chosen and used in one line
    send(e, 'G54 G0 X1\n')
    expect(e.status().mpos[0]).toBeCloseTo(11, 3)
    send(e, 'G59 G0 X1\n')
    expect(e.status().mpos[0]).toBeCloseTo(1, 3)
  })

  it('G10 P0 writes the active one, L20 at the position; a reset goes back to G54 and keeps them', () => {
    const e = emulator()
    send(e, 'G0 X20\nG56\nG10 L20 P0 X5\n')
    expect(line(e, 'G56')).toBe('[G56:15.000,0.000,0.000]')
    expect(line(e, 'G54')).toBe('[G54:0.000,0.000,0.000]')
    send(e, '\x18')
    expect(modes(e)).toContain(' G54 ')
    expect(e.workCoordinateOffset).toEqual([0, 0, 0])
    expect(line(e, 'G56')).toBe('[G56:15.000,0.000,0.000]')
    expect(send(e, 'G10 L2 P7 X1\n')).toEqual([`error:${STATUS.unsupportedCommand}`])
  })

  it('M30 goes back to G54, G17, G90 and M9', () => {
    const e = emulator()
    send(e, 'G55 G18 G91 M8\n')
    expect(modes(e)).toMatch(/G55 G18 G21 G91 G94 M5 M8/)
    send(e, 'M30\n')
    expect(modes(e)).toMatch(/G54 G17 G21 G90 G94 M5 M9/)
    expect(e.workCoordinateOffset).toEqual([0, 0, 0])
  })

  it('an arc runs in the chosen plane', () => {
    const e = emulator()
    // a half circle over X in the X/Z plane: up to the radius at its middle
    send(e, 'G0 X0 Z0\n')
    e.receive(Uint8Array.from('G18 G2 X20 Z0 I10 K0 F6000\n', (c) => c.charCodeAt(0)))
    let top = -Infinity
    for (let i = 0; i < 500; i++) {
      e.advanceTo(e.time + 10)
      top = Math.max(top, Math.abs(e.status().mpos[2]))
      expect(e.status().mpos[1]).toBeCloseTo(0, 6)
    }
    expect(top).toBeCloseTo(10, 1)
    expect(e.status().mpos[0]).toBeCloseTo(20, 3)
  })

  it('$N lists no start-up line', () => {
    expect(send(emulator(), '$N\n')).toEqual(['$N0=', '$N1=', 'ok'])
  })

  it('a program file still may not choose another system or plane', () => {
    const state = initialParserState([0, 0, 0], [0, 0, 0])
    for (const l of ['G55', 'G59', 'G18', 'G19', 'G10L2P2X0'])
      expect(parseBlock(l, state, { arcTolerance: 0.002 }).unwrapErr(), l).toBe(
        STATUS.unsupportedCommand,
      )
  })
})

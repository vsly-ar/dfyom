// DF1205 CO2: every class of the Console and every way around it, as a table.
// Doc: docs/modes/run-console.md#classes, #ways-around-the-classes
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { classifyConsoleLine, consoleClasses } from './console-line'

const sent = (text: string) => {
  const l = expectOk(classifyConsoleLine(text))
  return [l.line, consoleClasses(l).join(' ')]
}
const rule = (text: string) => classifyConsoleLine(text).unwrapErr().issues[0]?.rule

describe('what a line is, and what goes out', () => {
  it.each([
    // reads
    ['$', '$', 'read'],
    ['$$', '$$', 'read'],
    ['$#', '$#', 'read'],
    ['$g', '$G', 'read'],
    [' $ i ', '$I', 'read'],
    ['$N', '$N', 'read'],
    ['?', '?', 'read'],
    // modes
    ['g91', 'G91', 'modes'],
    ['G17 G21 G90 G94 G54', 'G17G21G90G94G54', 'modes'],
    ['G55', 'G55', 'modes'],
    ['F500', 'F500', 'modes'],
    ['S8000', 'S8000', 'modes'],
    ['G4 P2.5', 'G4P2.5', 'modes'],
    ['G4 P60', 'G4P60', 'modes'],
    ['M30', 'M30', 'modes'],
    ['G80 G40 G61', 'G80G40G61', 'modes'],
    // motion
    ['G0 X10', 'G0X10', 'motion'],
    ['x-.5', 'X-.5', 'motion'],
    ['G2 X1 Y1 I0.5', 'G2X1Y1I0.5', 'motion'],
    ['G53 G0 Z0', 'G53G0Z0', 'motion'],
    ['$J=G91 X5 F500', '$J=G91X5F500', 'motion'],
    // the word alone changes the mode a later bare axis word moves in
    ['G1', 'G1', 'motion'],
    // zero
    ['G10 L20 P1 Z0', 'G10L20P1Z0', 'zero'],
    ['G10 L2 P1 X1 Y2', 'G10L2P1X1Y2', 'zero'],
    ['G92 X0', 'G92X0', 'zero'],
    ['G92.1', 'G92.1', 'zero'],
    ['G92.2', 'G92.2', 'zero'],
    ['G43.1 Z-3', 'G43.1Z-3', 'zero'],
    ['G49', 'G49', 'zero'],
    // spindle and coolant
    ['M3 S8000', 'M3S8000', 'modes spindle'],
    ['M5', 'M5', 'spindle'],
    ['M8', 'M8', 'spindle'],
    // settings and the app's own
    ['$110=2000', '$110=2000', 'settings'],
    ['$H', '$H', 'own'],
    ['$hx', '$HX', 'own'],
    ['$X', '$X', 'own'],
    ['!', '!', 'realTime'],
    [' ~ ', '~', 'realTime'],
    // every class a line has
    ['G91 G0 X10 M3 S8000', 'G91G0X10M3S8000', 'modes motion spindle'],
  ])('%s', (text, line, classes) => {
    expect(sent(text)).toEqual([line, classes])
  })
})

describe('refused, each with its reason', () => {
  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['(only a comment)', 'empty'],
    ['N10', 'empty'],
    ['$RST=*', 'restoreDefaults'],
    ['$rst=$', 'restoreDefaults'],
    ['$N0=G0X10', 'startupLine'],
    ['$N1=', 'startupLine'],
    ['$I=name', 'buildInfo'],
    ['$C', 'checkMode'],
    ['$SLP', 'sleep'],
    ['G28', 'storedPosition'],
    ['G28.1', 'storedPosition'],
    ['G30', 'storedPosition'],
    ['G30.1', 'storedPosition'],
    ['G38.2 Z-10 F100', 'probing'],
    ['M0', 'programPause'],
    ['M1', 'programPause'],
    ['M6', 'toolChange'],
    ['T2', 'toolChange'],
    ['T2 M6', 'toolChange'],
    ['G4 P61', 'dwell'],
    ['G4 P-1', 'dwell'],
    ['G92.1 X5', 'zeroWithMotion'],
    ['G49 G0 Z0', 'zeroWithMotion'],
    ['G93', 'unknown'],
    ['G91.1', 'unknown'],
    ['G59.1', 'unknown'],
    ['G5.4', 'unknown'],
    ['G-1', 'unknown'],
    ['M62 P1', 'unknown'],
    ['A10', 'unknown'],
    ['P5', 'unknown'],
    ['HELLO', 'number'],
    ['$', undefined],
    ['$HA', 'unknown'],
    ['$110=', 'unknown'],
    ['$110=1e3', 'unknown'],
    ['$=1', 'unknown'],
  ])('%s: %s', (text, expected) => {
    if (expected === undefined) expect(classifyConsoleLine(text).isOk()).toBe(true)
    else expect(rule(text)).toBe(expected)
  })
})

describe('ways around the classes', () => {
  it.each([
    // several lines in one text
    ['$G\nG0 X100', 'severalLines'],
    ['$G\rG0 X100', 'severalLines'],
    ['G91\r\n', 'severalLines'],
    ['$G\u2028G0 X100', 'severalLines'],
    // real-time characters act wherever they stand, also inside a comment
    ['G91 ~', 'realTimeInLine'],
    ['G91 (what?)', 'realTimeInLine'],
    ['G91 ;!', 'realTimeInLine'],
    ['??', 'realTimeInLine'],
    ['!~', 'realTimeInLine'],
    // the bytes GRBL takes as commands, and letters that look like ours
    ['\x18', 'characters'],
    ['G0 X1\x18', 'characters'],
    ['G91\x00', 'characters'],
    ['\x84', 'characters'],
    ['G91\t', 'characters'],
    ['X\u22125', 'characters'],
    ['\u042510', 'characters'],
    ['$\u200bG', 'characters'],
    // block delete: GRBL drops the character and runs the line
    ['/G0 X10', 'blockDelete'],
    // comments that hide or only seem to hide a word
    ['(a) $RST=*', 'restoreDefaults'],
    ['$R(x)ST=*', 'restoreDefaults'],
    ['G2(x)8', 'storedPosition'],
    ['(G91', 'comment'],
    ['G91) G0 X10', 'comment'],
    ['(a (b) G28) X1', 'comment'],
    // spaces and leading zeros inside a word
    ['G 2 8', 'storedPosition'],
    ['G028', 'storedPosition'],
    ['M 0 0', 'programPause'],
    ['$ S L P', 'sleep'],
    // a line number before a system command
    ['N5 $H', 'unknown'],
    // a jog with a word that is no jog's
    ['$J=G91 X5 F500 M3', 'unknown'],
    ['$J=', 'number'],
    // numbers GRBL would read differently
    ['X1.2.3', 'number'],
    ['X1e3', 'unknown'],
    ['X', 'number'],
    ['X--5', 'number'],
    ['X123456789', 'number'],
    // over-long lines
    [`G1 X${'0'.repeat(90)}1`, 'tooLong'],
    ['G91 '.repeat(200), 'tooLong'],
  ])('%j: %s', (text, expected) => {
    expect(rule(text)).toBe(expected)
  })

  it.each([
    // what is classified is what goes out: no comment, number or space can say otherwise
    ['G0 (G91) X10', 'G0X10', 'motion'],
    ['G91 ; G0 X10', 'G91', 'modes'],
    ['N10 G0 X10', 'G0X10', 'motion'],
    ['g 0 x 1 0', 'G0X10', 'motion'],
    ['G91G0X10', 'G91G0X10', 'modes motion'],
    ['$ h', '$H', 'own'],
    ['$ 1 1 0 = 5', '$110=5', 'settings'],
  ])('%s goes out as %s', (text, line, classes) => {
    expect(sent(text)).toEqual([line, classes])
  })
})

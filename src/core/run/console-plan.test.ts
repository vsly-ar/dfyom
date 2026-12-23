// DF1205: what a console line does, worked out on the machine's modes, offsets and position.
// Doc: docs/modes/run-console.md#classes, #edge-cases-and-tests
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { classifyConsoleLine } from './console-line'
import {
  consolePlan,
  consoleReplyMs,
  leftoverModes,
  modesLine,
  type ConsoleMachine,
} from './console-plan'

const machine = (over: Partial<ConsoleMachine> & { g?: string } = {}): ConsoleMachine => {
  const { g = 'G0 G54 G17 G21 G90 G94 M5 M9 T0 F0 S0', ...rest } = over
  return {
    modes: g.split(' '),
    mpos: [-100, -50, -10],
    workZero: [-120, -60, -30],
    homed: true,
    ...rest,
  }
}
const plan = (line: string, m = machine()) => {
  const l = expectOk(classifyConsoleLine(line))
  if (l.kind !== 'gcode' && l.kind !== 'jog') throw new Error(l.kind)
  return consolePlan(l, m)
}
const effects = (line: string, m?: ConsoleMachine) => expectOk(plan(line, m)).effects
const refused = (line: string, m?: ConsoleMachine) =>
  expectErrCode(plan(line, m), 'run.state').issues[0]?.rule
const move = (line: string, m?: ConsoleMachine) => {
  const e = effects(line, m).find((x) => x.kind === 'move')
  if (e?.kind !== 'move') throw new Error(`no move: ${line}`)
  return e
}

describe('consolePlan: moves', () => {
  it('ends where the modes say: absolute, incremental, inches, machine coordinates', () => {
    expect(move('G0 X10')).toMatchObject({
      code: 'G0',
      from: [-100, -50, -10],
      to: [-110, -50, -10],
    })
    expect(move('X10', machine({ g: 'G1 G54 G17 G21 G91 G94 M5 M9 T0 F300 S0' }))).toMatchObject({
      code: 'G1',
      to: [-90, -50, -10],
      feed: 300,
      spindleOff: true,
    })
    expect(move('G20 G0 X1').to[0]).toBeCloseTo(-120 + 25.4, 3)
    expect(move('X1', machine({ g: 'G0 G54 G17 G20 G90 G94 M5 M9 T0 F0 S0' })).to[0]).toBeCloseTo(
      -94.6,
      3,
    )
    expect(move('G53 G0 X-5 Z0').to).toEqual([-5, -50, 0])
  })

  it('counts the active work system, G92 and the tool length', () => {
    const m = machine({
      g: 'G0 G55 G17 G21 G90 G94 M5 M9 T0 F0 S0',
      workSystems: { G55: [-200, 0, 0] },
      workOffset: { g92: [3, 0, 0], toolLength: [0, 0, -2] },
    })
    expect(move('G0 X0 Z0', m)).toMatchObject({ to: [-197, -50, -2], offset: [-197, 0, -2] })
    // the system chosen by the line counts for the line
    expect(move('G54 G0 X0', m).to[0]).toBe(-117)
  })

  it('a jog keeps its own modes and feed', () => {
    expect(move('$J=G91 X5 F600', machine({ g: 'G1 G54 G17 G21 G90 G94 M5 M9 T0 F0 S0' }))).toEqual(
      {
        kind: 'move',
        code: 'jog',
        from: [-100, -50, -10],
        to: [-95, -50, -10],
        offset: [-120, -60, -30],
        feed: 600,
      },
    )
  })

  it('refuses what GRBL would refuse, and what the console leaves out', () => {
    expect(refused('G1 X5')).toBe('consoleError') // no feed yet
    expect(refused('X5', machine({ g: 'G38.2 G54 G17 G21 G90 G94 M5 M9 T0 F100 S0' }))).toBe(
      'consoleProbing',
    )
    expect(refused('X5', machine({ g: 'G1 G54 G17 G21 G90 G93 M5 M9 T0 F100 S0' }))).toBe(
      'consoleInverseTime',
    )
    expect(refused('G0 X5 M30')).toBe('consoleEndWithMotion')
    const lost = machine({ homed: false })
    expect(refused('G0 X5', lost)).toBe('consoleNotHomed')
    expect(refused('G91 G53 G0 X5', lost)).toBe('consoleNotHomed')
    expect(refused('$J=G90 X5 F100', lost)).toBe('consoleNotHomed')
    expect(move('G91 G0 X5', lost).to[0]).toBe(-95)
  })
})

describe('consolePlan: zero, offsets, spindle, coolant', () => {
  it('names the old and the new value', () => {
    expect(effects('G10 L20 P1 Z0')).toEqual([
      { kind: 'zero', system: 'G54', from: [-120, -60, -30], to: [-120, -60, -10] },
    ])
    expect(effects('G10 L2 P2 X1')).toEqual([
      { kind: 'zero', system: 'G55', from: [0, 0, 0], to: [1, 0, 0] },
    ])
    expect(effects('G92 X0')).toEqual([
      { kind: 'offset', which: 'g92', from: [0, 0, 0], to: [20, 0, 0] },
    ])
    const left = machine({ workOffset: { g92: [20, 0, 0], toolLength: [0, 0, 1] } })
    expect(effects('G92.1', left)).toEqual([
      { kind: 'offset', which: 'g92', from: [20, 0, 0], to: [0, 0, 0] },
    ])
    expect(effects('G49', left)).toEqual([
      { kind: 'offset', which: 'toolLength', from: [0, 0, 1], to: [0, 0, 0] },
    ])
  })

  it('P0 is the active system, also one chosen in the line', () => {
    expect(effects('G55 G10 L2 P0 X1')).toMatchObject([{ kind: 'zero', system: 'G55' }])
  })

  it('the spindle: on with its speed, another speed, off; every word of a line is named', () => {
    expect(effects('M3 S8000')).toEqual([{ kind: 'spindle', turn: 'cw', rpm: 8000 }])
    expect(effects('G91 G0 X10 M3 S8000').map((e) => e.kind)).toEqual(['move', 'spindle'])
    const on = machine({ g: 'G0 G54 G17 G21 G90 G94 M3 M8 T0 F0 S8000' })
    expect(effects('S9000', on)).toEqual([{ kind: 'spindle', turn: 'cw', rpm: 9000 }])
    expect(effects('S9000')).toEqual([])
    expect(effects('M5', on)).toEqual([{ kind: 'spindle', turn: 'off', rpm: 0 }])
    expect(effects('M2', on)).toEqual([{ kind: 'spindle', turn: 'off', rpm: 0 }])
    expect(effects('M9', on)).toEqual([{ kind: 'coolant', code: 'M9' }])
    expect(refused('M4', on)).toBe('consoleReverse')
    expect(refused('M3')).toBe('consoleNoSpeed')
    expect(refused('M3 S100', machine({ laserMode: true }))).toBe('laserMode')
    expect(refused('S100', { ...on, laserMode: true })).toBe('laserMode')
  })

  it('modes alone have no effect to confirm', () => {
    for (const l of ['G91', 'G20', 'G55', 'G18', 'F500', 'S100', 'G4 P1', 'M30', 'G80'])
      expect(effects(l), l).toEqual([])
  })
})

describe('leftovers', () => {
  it('are the modes DFYOM does not run in, and one line puts them back', () => {
    expect(leftoverModes('G1 G55 G18 G20 G91 G94 M3 M8 T1 F1 S1'.split(' '))).toEqual([
      'G55',
      'G18',
      'G20',
      'G91',
    ])
    expect(modesLine(['G1', 'G55', 'G18', 'G20', 'G91', 'G93'])).toBe('G54 G17 G21 G90 G94')
    expect(modesLine(machine().modes)).toBeUndefined()
  })
})

describe('the reply limit', () => {
  it('counts the dwell, and the travel at the slowest override', () => {
    const at = machine().mpos
    const s = { '110': 3000, '111': 3000, '112': 1000 }
    expect(consoleReplyMs(expectOk(plan('G4 P60')), at, s)).toBe(70_000)
    // 100 mm at 600 mm/min: 10 s, 100 s at 10 % and 0.1 s to speed up
    expect(consoleReplyMs(expectOk(plan('G91 G1 X100 F600')), at, s)).toBe(110_100)
  })
})

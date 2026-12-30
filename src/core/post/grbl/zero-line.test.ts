// The "Z0 for tool" line: written with its depth whole, read back for certain or not at all.
// Spec: docs/modes/z-reference.md#a-long-surface-name-df1552
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import {
  toolChangeOnLine,
  touchOffLines,
  unreadZeroLevels,
  zeroLevelAt,
} from '../../run/grbl/sender'
import type { Block, MachiningProgram } from '../program'
import { commentLine } from './format'
import { postGrblLines } from './post'

const NAMES = [
  'Facing 1 floor',
  'Pocket for the bearing seat floor',
  'Pocket for the bearing seat 6202, 35.00 deep, left side floor',
  'Rim, 2.00 below the stock top edge of the lid, 3.5 wide floor',
  'Näöüß çédille øØ ° ″ · × 日本語 Tasche für das Lager floor',
  'Lager (links) [M6] {x}; what?! ~50 % of the whole length floor',
  'x'.repeat(90),
  'a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s, t floor',
]

function program(
  changes: readonly { name: string; level: number; tool?: string }[],
  units: 'mm' | 'in' = 'mm',
): MachiningProgram {
  const blocks = changes.flatMap(({ name, level, tool = 'Flat 6' }, i): Block[] => [
    {
      kind: 'toolChange',
      number: i + 1,
      tool: { name: tool, diameter: 6, type: 'flatEndMill', stickout: 25.5 },
      zRef: { label: name, level, at: [-1234.567, -1234.567], top: level === 0 },
    },
    { kind: 'spindle', rpm: 10_000 },
    { kind: 'rapid', to: [1, 2, 10], role: 'traverse', op: 0 },
    { kind: 'feed', to: [1, 2, level], role: 'plunge', op: 0, feed: 100 },
  ])
  return {
    name: 'P',
    setupName: 'S',
    units,
    spindleControl: 'gcode',
    clearanceZ: 10,
    blocks,
  }
}
const post = (p: MachiningProgram) => expectOk(postGrblLines(p, { generator: 'T' }))
const markerOf = (lines: readonly string[], n: number) =>
  lines.findIndex((l) => l.startsWith(`(DFYOM TOOL CHANGE ${n}:`)) + 1
/** The program as versions before DF1552 wrote it. */
const older = (lines: readonly string[], names: readonly string[], depths: readonly string[]) =>
  lines.map((l) => {
    const n = Number(/^\(Z0 for tool (\d+): /.exec(l)?.[1] ?? 0)
    return n === 0
      ? l
      : commentLine(`Z0 for tool ${n}: ${names[n - 1]}, ${depths[n - 1]} below the stock top`)
  })

describe('the post never cuts the depth', () => {
  it.each(NAMES)('%s', (name) => {
    for (const [units, text] of [
      ['mm', '12.50'],
      ['in', '0.4921'],
    ] as const) {
      const lines = post(program([{ name, level: -12.5 }], units))
      expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(70)
      const line = lines.find((l) => l.startsWith('(Z0 for tool 1: '))!
      expect(line).toMatch(/^[ -~]+$/)
      expect(line.endsWith(`, ${text} below the stock top)`)).toBe(true)
      const tc = toolChangeOnLine(lines, markerOf(lines, 1))!
      expect(tc.level).toBeCloseTo(-12.5, 2)
      expect(tc.spot).toBeDefined()
      expect(unreadZeroLevels({ lines })).toEqual([])
    }
  })

  it('a name that fits is written as before, at every length', () => {
    for (let n = 1; n <= 60; n++) {
      const name = `${'Seat, 4 '.repeat(8).slice(0, n - 1)}x`
      const before = commentLine(`Z0 for tool 1: ${name}, 2.00 below the stock top`)
      const now = post(program([{ name, level: -2 }])).find((l) => l.startsWith('(Z0 for tool 1:'))
      if (before.endsWith(' below the stock top)')) expect(now).toBe(before)
      else expect(now).toMatch(/^\(Z0 for tool 1: Seat.*, 2\.00 below the stock top\)$/)
    }
  })

  it('nor the header’s diameter and where to look for the first Z0', () => {
    const tool = 'Wexme quarter inch single flute upcut extra long reach end mill'
    const p = program([{ name: NAMES[2]!, level: -2, tool }])
    const lines = expectOk(
      postGrblLines(
        {
          ...p,
          blocks: p.blocks.map((b) =>
            b.kind === 'toolChange'
              ? { ...b, tool: { name: tool, diameter: 6.35, type: 'flatEndMill' } }
              : b,
          ),
        },
        { generator: 'T' },
      ),
    )
    expect(lines.find((l) => l.startsWith('(Tool 1: '))).toMatch(/, dia 6\.35 mm\)$/)
    const { zRef: _z, ...plain } = p.blocks[0] as Extract<Block, { kind: 'toolChange' }>
    const bare = post({
      ...p,
      blocks: [{ ...plain, tool: { name: tool, diameter: 6.35, type: 'flatEndMill' } }],
    })
    expect(bare.find((l) => l.startsWith('(Tool 1: '))).toMatch(/, dia 6\.35 mm\)$/)
  })
})

describe('a program of an earlier version', () => {
  it('a cut line is read where the number is whole and its surface named elsewhere, else unread', () => {
    let read = 0
    let unread = 0
    for (let n = 1; n <= 60; n++)
      for (const depth of ['2.00', '12.50', '100.00']) {
        const name = `${'Bearing seat, 4.00 wide '.repeat(4).slice(0, n - 1)}x`
        const lines = older(post(program([{ name, level: -Number(depth) }])), [name], [depth])
        const marker = markerOf(lines, 1)
        const { level } = toolChangeOnLine(lines, marker)!
        const cut = !lines.some((l) => l.endsWith(' below the stock top)'))
        if (level === undefined) {
          expect(cut).toBe(true)
          expect(unreadZeroLevels({ lines })).toEqual([
            { line: lines.findIndex((l) => l.startsWith('(Z0 for tool 1:')) + 1, tool: 1 },
          ])
          unread++
          continue
        }
        // whatever is read is right
        expect(level).toBe(-Number(depth))
        expect(unreadZeroLevels({ lines })).toEqual([])
        if (!cut) continue
        read++
        // a lead-in repeats it whole, without the spot (DF1692)
        const again = touchOffLines(lines, marker)
        expect(again[0]).toMatch(new RegExp(`, ${depth} below the stock top\\)$`))
        expect(again.join()).not.toContain('Touch off Z here')
      }
    expect(read).toBeGreaterThan(20)
    expect(unread).toBeGreaterThan(20)
  })

  it('a name that reads like a depth is not taken for one', () => {
    // the whole name: its own ", 2.00 below the" is no depth
    const name = 'Outer rim of the round lid number 5, 2.00 below the stock line'
    const lines = older(post(program([{ name, level: -7 }])), [name], ['7.00'])
    expect(lines).toContain('(Z0 for tool 1: Outer rim of the round lid number 5, 2.00 below the)')
    expect(toolChangeOnLine(lines, markerOf(lines, 1))!.level).toBeUndefined()
    expect(unreadZeroLevels({ lines })).toHaveLength(1)
  })

  it('the plan’s own level goes before the text', () => {
    const [name] = [NAMES[2]!]
    const lines = older(post(program([{ name, level: -3 }])), [name], ['3.00'])
    const line = markerOf(lines, 1)
    const toolChanges = [{ line, n: 1, name: 'Flat 6', pauses: true, level: -3.004 }]
    expect(unreadZeroLevels({ lines })).toHaveLength(1)
    expect(unreadZeroLevels({ lines, toolChanges })).toEqual([])
    expect(zeroLevelAt({ lines, toolChanges }, line)).toBe(-3.004)
  })

  it('a line that is not its marker’s own is not passed over', () => {
    const zero = '(Z0 for tool 2: Floor, 0.50 below the stock top)'
    const marker = '(DFYOM TOOL CHANGE 2: 3 mm flat)'
    expect(unreadZeroLevels({ lines: [zero, marker, 'M0'] })).toEqual([])
    // too far before it, and another tool's
    const far = [zero, ...Array<string>(7).fill('G4 P1'), marker, 'M0']
    expect(unreadZeroLevels({ lines: far })).toEqual([{ line: 1, tool: 2 }])
    const other = [zero, '(DFYOM TOOL CHANGE 3: 3 mm flat)', 'M0']
    expect(unreadZeroLevels({ lines: other })).toEqual([{ line: 1, tool: 2 }])
    // "Stop after": the program ends before the marker
    expect(unreadZeroLevels({ lines: [marker, 'M0', 'G0 Z5', zero, 'M30'] })).toEqual([])
    // no such line: the stock top, as ever
    expect(unreadZeroLevels({ lines: [marker, 'M0'] })).toEqual([])
    expect(zeroLevelAt({ lines: [marker, 'M0'] }, 1)).toBe(0)
  })
})

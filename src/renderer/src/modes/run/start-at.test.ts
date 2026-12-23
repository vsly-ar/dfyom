// The pre-flight's "Start at" pure parts (DF129 RC3): options, snap, the lead-in read back as
// steps (from core's own lead-in), and the 3D view's skipped segments.
// Doc: docs/modes/run-recovery.md#implementation-rc3
import { describe, expect, it } from 'vitest'
import { resumePoints, resumeProgram, scanProgram } from '../../../../core/run/recovery'
import { fileMoves } from '../../../../core/run/gcode-file'
import type { ToolpathLines } from '../../viewport'
import { airPassLines } from './useRunScene'
import { leadInSteps, skippedSegments, snapToPoint, startAtOptions, stepText } from './start-at'

/** Two passes of one operation; the second enters on a ramp (lines 15–16). */
const TWO_PASSES = [
  '(Pocket 1)',
  '(DFYOM TOOL CHANGE 1: Flat 6)',
  'M0',
  'G90 G94 G17 G21',
  'G54',
  'M3 S18000',
  'G4 P3',
  'G0 Z5',
  'G0 X10 Y10',
  'G1 Z-1 F150',
  'G1 X20 F600',
  'G1 Y20',
  'G0 Z5',
  'G0 X10 Y10',
  'G1 X12 Z-1.5 F300',
  'G1 X14 Z-2',
  'G1 X20',
  'G1 Y20',
  'G0 Z5',
  'M5',
]

const lead = { topZ: -1, spinUpSeconds: 3, spindleControl: 'gcode' as const }

describe('Start at (DF129 RC3)', () => {
  it('lists the resume points by operation, passes counted, between Beginning and Choose a line…', () => {
    const points = resumePoints(scanProgram(TWO_PASSES))
    expect(points.map((p) => [p.line, p.kind])).toEqual([
      [10, 'operation'],
      [15, 'pass'],
    ])
    expect(startAtOptions(points)).toEqual([
      { value: 'beginning', label: 'Beginning' },
      // DF248: each option names its operation too (the closed select shows only the option)
      {
        value: 'p:10',
        label: 'Pocket 1 · Operation start · line 10',
        group: 'Pocket 1 · tool 1: Flat 6',
      },
      { value: 'p:15', label: 'Pocket 1 · Pass 2 · line 15', group: 'Pocket 1 · tool 1: Flat 6' },
      { value: 'line', label: 'Choose a line…' },
    ])
    // DF1222: near a stop, before the operations
    expect(startAtOptions(points, [12]).slice(0, 3)).toEqual([
      { value: 'beginning', label: 'Beginning' },
      { value: 'p:12', label: 'Near where it stopped · line 12' },
      expect.objectContaining({ value: 'p:10' }),
    ])
    // DF248: a plan program's points name their pass row and Clones copy
    const placed = [
      {
        line: 10,
        kind: 'operation' as const,
        label: 'Pocket 1 × 48',
        pass: 'Pocket 1 × 48 · Clearing',
        copy: { name: 'Clones 1', n: 1, count: 48 },
      },
      {
        line: 1234,
        kind: 'pass' as const,
        pass: 'Pocket 1 × 48 · Walls',
        copy: { name: 'Clones 1', n: 12, count: 48 },
      },
    ]
    expect(startAtOptions(placed).map((o) => o.label)).toEqual([
      'Beginning',
      'Pocket 1 × 48 · Clearing · copy 1/48 · Operation start · line 10',
      'Pocket 1 × 48 · Walls · copy 12/48 · Pass 2 · line 1,234',
      'Choose a line…',
    ])
    expect(snapToPoint(points, 17)?.line).toBe(15)
    expect(snapToPoint(points, 9)).toBeUndefined()
  })

  it("reads core's lead-in back as steps: retract, the tool wait, spindle and dwell, XY, down", () => {
    const r = resumeProgram({ lines: TWO_PASSES, sections: [] }, 15, lead).unwrap()
    const { steps, unit } = leadInSteps(r.leadIn)
    expect(unit).toBe('mm')
    expect(steps.map((s) => stepText(s, unit))).toEqual([
      'Spindle and coolant off, then straight up to the tool-change height.',
      'Waits at tool 1 (the tool-change dialog).',
      'Spindle on at 18,000 rpm, then waits 3 s for it to spin up.',
      'Rapid to X 10 Y 10 mm at the top.',
      'Rapid down to Z 5 mm.',
    ])
    // a line in the cut: down to the rapid height, then the plunge at the program's plunge feed
    const deep = resumeProgram({ lines: TWO_PASSES, sections: [] }, 11, lead).unwrap()
    expect(leadInSteps(deep.leadIn).steps.slice(-2)).toEqual([
      { kind: 'approach', z: '5' },
      { kind: 'plunge', z: '-1', feed: '150' },
    ])
    // a hand-switched spindle pauses instead; an inch program says so
    const manual = resumeProgram({ lines: TWO_PASSES, sections: [] }, 15, {
      ...lead,
      spindleControl: 'manual',
    }).unwrap()
    expect(leadInSteps(manual.leadIn).steps.map((s) => s.kind)).toContain('spindleManual')
    const inch = TWO_PASSES.map((l) => l.replace('G21', 'G20'))
    const r2 = resumeProgram({ lines: inch, sections: [] }, 15, lead).unwrap()
    expect(leadInSteps(r2.leadIn).unit).toBe('in')
  })

  it('names the surface and spot to zero on at the tool wait (DF718)', () => {
    const marker = TWO_PASSES.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE'))
    /** The tool wait of a start at the last pass, with `touchOff` before the tool's marker. */
    const wait = (...touchOff: string[]) => {
      const lines = TWO_PASSES.toSpliced(marker, 0, ...touchOff)
      const at = resumePoints(scanProgram(lines)).at(-1)!.line
      const r = resumeProgram({ lines, sections: [] }, at, lead).unwrap()
      const { steps, unit } = leadInSteps(r.leadIn)
      const step = steps.find((s) => s.kind === 'toolWait')!
      return { step, text: stepText(step, unit) }
    }
    const floor = wait(
      '(Z0 for tool 1: Facing 1 floor, 0.50 below the stock top)',
      '(Touch off Z here, X20 Y15: set Z0 on that surface)',
    )
    expect(floor.step).toMatchObject({
      surface: 'Facing 1 floor, 0.50 below the stock top',
      spot: 'X20 Y15',
    })
    expect(floor.text).toBe(
      'Waits at tool 1 (the tool-change dialog): set Z zero on Facing 1 floor, 0.50 below the stock top, at X20 Y15.',
    )
    const top = wait('(Touch off Z here, X20 Y15: set Z0 on the stock top)')
    expect(top.text).toBe(
      'Waits at tool 1 (the tool-change dialog): set Z zero on the stock top at X20 Y15.',
    )
  })

  it('dims the moves the program makes before the start line', () => {
    const moves = fileMoves(TWO_PASSES)
    const lines: ToolpathLines = {
      positions: moves.positions.subarray(0, moves.segments * 6),
      kind: new Uint8Array(moves.segments),
      segments: moves.segments,
      starts: new Uint32Array([0]),
    }
    // the moves of lines 8–14 (two rapids, the plunge, two cuts, up, across) come before line 15
    const before = fileMoves(TWO_PASSES.slice(0, 14)).segments
    expect(skippedSegments(lines, TWO_PASSES, 15)).toBe(before)
    expect(skippedSegments(lines, TWO_PASSES, 1)).toBe(0)
  })
})

describe('an air pass in the view (docs/modes/run-air-pass.md#ui-ap2)', () => {
  const moves = fileMoves(TWO_PASSES)
  const lines: ToolpathLines = {
    positions: moves.positions.subarray(0, moves.segments * 6),
    kind: new Uint8Array(moves.segments),
    segments: moves.segments,
    starts: new Uint32Array([0]),
  }
  const zs = (l: ToolpathLines, from: number, to: number) =>
    Array.from(l.positions.subarray(6 * from, 6 * to)).filter((_, i) => i % 3 === 2)

  it('draws the original first, then the same raised, no higher than the Z top', () => {
    const n = lines.segments
    const air = airPassLines(lines, 10, 12)
    expect(air).toMatchObject({ from: n, paths: 1 })
    expect(air.lines.segments).toBe(2 * n)
    expect([...air.lines.starts]).toEqual([0, n])
    expect(zs(air.lines, 0, n)).toEqual(zs(lines, 0, n))
    expect(zs(air.lines, n, 2 * n)).toEqual(
      zs(lines, 0, n).map((z) => expect.closeTo(Math.max(z, Math.min(z + 10, 12)), 4)),
    )
    // X and Y stay
    expect(air.lines.positions[6 * n]).toBe(lines.positions[0])
    // a kept tool on a higher zero runs that much higher
    expect(zs(airPassLines(lines, 10, 12, 1).lines, n, n + 1)[0]).toBeCloseTo(
      zs(air.lines, n, n + 1)[0]! + 1,
      4,
    )
  })

  it('a start at a line dims the raised moves before it, and every original one', () => {
    const before = fileMoves(TWO_PASSES.slice(0, 14)).segments
    const air = airPassLines(lines, 10)
    const raised = TWO_PASSES.map((l) =>
      l.replace(/Z(-?[\d.]+)/, (_, z: string) => `Z${Number(z) + 10}`),
    )
    expect(skippedSegments(air.lines, raised, 15, 0, air.from)).toBe(air.from + before)
  })
})

// Bed hole pattern (hardening DF198 BH1): grids to holes, labels, invariants, the machine field.
// Spec: docs/modes/bed-hole-pattern.md#tests
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { bedHolesMm, bedLines, columnLetters, type BedPatternMm } from './bed'
import type { BedDTO } from './bed.dto'
import { len, machineValues } from './library.fixture'
import { Machine } from './machine'
import { MachineValuesDtoSchema } from './machine.dto'

const load = (raw: unknown) =>
  parseWith(MachineValuesDtoSchema, raw, 'test').andThen((dto) => Machine.fromDTO(dto))
const issues = (raw: unknown) =>
  expectErrCode(load(raw), 'model.invariant').issues.map((i) => [i.path.join('.'), i.rule])

const grid = (at: [string, string], pitch: [string, string], count: [number, number]) => ({
  at: [len(at[0]), len(at[1])] as [ReturnType<typeof len>, ReturnType<typeof len>],
  pitch: [len(pitch[0]), len(pitch[1])] as [ReturnType<typeof len>, ReturnType<typeof len>],
  count,
})

/** The doc's worked example: 20 × 20 grid, 15 × 10 holes, first hole at X 16.8, Y 10. */
const exampleBed = (patch: Partial<BedDTO> = {}): BedDTO =>
  ({
    grids: [grid(['16.8', '10'], ['20', '20'], [15, 10])],
    holeDiameter: len('6.5'),
    thread: 'M6',
    bolt: { headDiameter: len('10'), headHeight: len('8') },
    ...patch,
  }) as BedDTO

const withBed = (bed: unknown) => ({ ...machineValues(), bed })

const one = (at: [number, number], pitch: [number, number], count: [number, number]) => ({
  at,
  pitch,
  count,
})

describe('bed hole labels', () => {
  it('letters columns A…Z, AA, AB, … and numbers rows from 1', () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetters)).toEqual([
      'A',
      'B',
      'Z',
      'AA',
      'AB',
      'AZ',
      'BA',
      'ZZ',
      'AAA',
    ])
  })

  it('the user example: B2 at X 36.8 Y 30, column O at X 296.8, 150 holes front row first', () => {
    const holes = bedHolesMm({ grids: [one([16.8, 10], [20, 20], [15, 10])] })
    expect(holes).toHaveLength(150)
    expect(holes[0]).toEqual({ label: 'A1', x: 16.8, y: 10 })
    expect(holes[1]?.label).toBe('B1')
    expect(holes.find((h) => h.label === 'B2')).toEqual({ label: 'B2', x: 36.8, y: 30 })
    expect(holes.find((h) => h.label === 'O10')).toEqual({ label: 'O10', x: 296.8, y: 190 })
    expect(holes.some((h) => h.label === 'P1')).toBe(false)
  })

  it('a 30-column grid reaches AD; positions within 0.05 mm share a column', () => {
    const wide = bedHolesMm({ grids: [one([0, 0], [10, 10], [30, 1])] })
    expect(wide.at(-1)?.label).toBe('AD1')
    const near = bedHolesMm({ grids: [one([0, 0], [20, 20], [2, 1])], extra: [[20.04, 40]] })
    expect(near.map((h) => h.label)).toEqual(['A1', 'B1', 'B2'])
  })

  it('two grids staggered: one lettering over their union, some pairs empty', () => {
    const p: BedPatternMm = {
      grids: [one([0, 0], [40, 40], [3, 2]), one([20, 20], [40, 40], [2, 2])],
    }
    const labels = bedHolesMm(p).map((h) => h.label)
    expect(labels).toEqual(['A1', 'C1', 'E1', 'B2', 'D2', 'A3', 'C3', 'E3', 'B4', 'D4'])
  })

  it('extra holes join the lettering; a hole on two grids is one hole', () => {
    const p: BedPatternMm = {
      grids: [one([0, 0], [20, 20], [2, 2]), one([20, 0], [20, 20], [2, 1])],
      extra: [[10, 50]],
    }
    expect(bedHolesMm(p).map((h) => `${h.label}@${h.x},${h.y}`)).toEqual([
      'A1@0,0',
      'C1@20,0',
      'D1@40,0',
      'A2@0,20',
      'C2@20,20',
      'B3@10,50',
    ])
  })

  it('left-out holes are gone; labels stay where they were', () => {
    const holes = bedHolesMm({ grids: [one([0, 0], [20, 20], [3, 1])], omit: ['B1'] })
    expect(holes.map((h) => h.label)).toEqual(['A1', 'C1'])
  })

  it('BH2: columns and rows of the holes, ascending, a staggered grid and extra holes joining', () => {
    const p: BedPatternMm = {
      grids: [one([0, 0], [20, 20], [2, 2]), one([10, 10], [20, 20], [1, 1])],
      extra: [[50.02, 0]],
    }
    expect(bedLines(bedHolesMm(p))).toEqual({ columns: [0, 10, 20, 50.02], rows: [0, 10, 20] })
    expect(bedLines([])).toEqual({ columns: [], rows: [] })
  })
})

describe('machine bed field', () => {
  it('round-trips and derives the holes; no bed = no holes', () => {
    const m = expectOk(load(withBed(exampleBed({ omit: ['B2'], extra: [[len('5'), len('5')]] }))))
    expect(m.toDTO()).toEqual(withBed(exampleBed({ omit: ['B2'], extra: [[len('5'), len('5')]] })))
    expect(m.bedHoles()).toHaveLength(150)
    expect(m.bedHoles()[0]).toEqual({ label: 'A1', x: 5, y: 5 })
    expect(expectOk(load(machineValues())).bedHoles()).toEqual([])
    expect(expectOk(load(machineValues())).toDTO()).not.toHaveProperty('bed')
  })

  it('a hole may lie outside the travel (negative or past it)', () => {
    expectOk(load(withBed(exampleBed({ grids: [grid(['-10', '-5'], ['400', '20'], [3, 2])] }))))
  })

  it('pitch > 0, count 1–100 whole, sizes > 0, thread ≤ 20 characters', () => {
    expect(
      issues(
        withBed(
          exampleBed({
            grids: [grid(['0', '0'], ['0', '-1'], [0, 101])],
            holeDiameter: len('0'),
            thread: 'x'.repeat(21),
            bolt: { headDiameter: len('-1'), headHeight: len('0') },
          }),
        ),
      ),
    ).toEqual([
      ['bed.grids.0.pitch.0', 'positive'],
      ['bed.grids.0.count.0', 'count'],
      ['bed.grids.0.pitch.1', 'positive'],
      ['bed.grids.0.count.1', 'count'],
      ['bed.holeDiameter', 'positive'],
      ['bed.bolt.headDiameter', 'positive'],
      ['bed.bolt.headHeight', 'positive'],
      ['bed.thread', 'length'],
      ['bed.grids', 'noHoles'],
    ])
    // a fractional count is a shape error
    expectErrCode(
      load(withBed(exampleBed({ grids: [grid(['0', '0'], ['1', '1'], [2.5, 1])] }))),
      'input.malformed',
    )
  })

  it('at most 4 grids, 200 extra holes, 2,000 holes in all', () => {
    const g = grid(['0', '0'], ['10', '10'], [10, 10])
    expect(issues(withBed(exampleBed({ grids: [g, g, g, g, g] })))).toEqual([
      ['bed.grids', 'maxGrids'],
    ])
    const big = grid(['0', '0'], ['10', '10'], [100, 20])
    expect(issues(withBed(exampleBed({ grids: [big], extra: [[len('1'), len('1')]] })))).toEqual([
      ['bed.grids', 'maxHoles'],
    ])
    const extra = Array.from({ length: 201 }, (_, i) => [len(String(i)), len('500')])
    expect(issues(withBed(exampleBed({ extra } as Partial<BedDTO>)))).toEqual([
      ['bed.extra', 'maxExtra'],
    ])
  })

  it('extra holes alone are a pattern; no grid and no hole is not', () => {
    const m = expectOk(load(withBed(exampleBed({ grids: [], extra: [[len('5'), len('7')]] }))))
    expect(m.bedHoles()).toEqual([{ label: 'A1', x: 5, y: 7 }])
    expect(issues(withBed(exampleBed({ grids: [] })))).toEqual([['bed.grids', 'noHoles']])
  })

  it('omit names grid holes only', () => {
    expect(
      issues(withBed(exampleBed({ omit: ['B2', 'P1', 'Z99'], extra: [[len('400'), len('5')]] }))),
    ).toEqual([
      ['bed.omit.1', 'unknownHole'],
      ['bed.omit.2', 'unknownHole'],
    ])
  })

  it('shape: count is a pair of whole numbers, points are pairs', () => {
    expectErrCode(
      load(withBed({ ...exampleBed(), grids: [{ at: [len('1')] }] })),
      'input.malformed',
    )
  })
})

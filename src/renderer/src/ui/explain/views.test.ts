// Adopted from cnc-code `src/ui/explain/views.test.ts` (as-is).
import { describe, expect, it } from 'vitest'
import { animFrame } from './Anim'
import { describeMarks } from './Chart'

describe('animation timeline', () => {
  it('loops, then stops on the last frame', () => {
    expect(animFrame(0, 2, 3)).toEqual({ t: 0, done: false })
    expect(animFrame(1, 2, 3)).toEqual({ t: 0.5, done: false })
    expect(animFrame(3, 2, 3)).toEqual({ t: 0.5, done: false })
    expect(animFrame(6, 2, 3)).toEqual({ t: 1, done: true })
    expect(animFrame(60, 2, 3)).toEqual({ t: 1, done: true })
  })
})

describe('chart text alternative', () => {
  it('says the numbers it draws, with the unit', () => {
    expect(
      describeMarks(
        [
          { kind: 'band', from: 0.4, to: 0.8, label: 'recommended' },
          { kind: 'marker', at: 1, label: 'most' },
          { kind: 'marker', at: 0.5, label: 'now' },
        ],
        'mm',
      ),
    ).toBe('recommended 0.4–0.8 mm; most: 1 mm; now: 0.5 mm')
  })

  it('gives a band across y without the x unit', () => {
    expect(
      describeMarks([{ kind: 'band', axis: 'y', from: 0, to: 1000, label: 'steppers' }], 'mm'),
    ).toBe('steppers 0–1000')
  })

  it('lists bars and names lines', () => {
    expect(
      describeMarks([
        { kind: 'bars', bars: [{ label: 'Oak', from: 0.02, to: 0.05 }] },
        { kind: 'line', points: [[0, 0]], label: 'depth curve' },
      ]),
    ).toBe('Oak 0.02–0.05; depth curve')
  })

  it('names columns (a histogram) by their label', () => {
    expect(
      describeMarks([
        { kind: 'columns', from: 0, step: 1, values: [0.5, 1], label: 'image brightness' },
      ]),
    ).toBe('image brightness')
  })
})

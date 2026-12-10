// DF515 (UX report C17): identical shape warnings at the Shape field are one line with a count.
// Doc: docs/conventions/ui.md#warnings-and-dfm
import { describe, expect, it } from 'vitest'
import { mergeSame } from './ShapePicker'

describe('mergeSame (DF515)', () => {
  it('merges identical fix-less warnings into one with the count; keeps others', () => {
    const sharp = {
      severity: 'hard',
      title: 'Sharp inside corner',
      text: 'A sharp corner.',
    } as const
    const fix = { label: 'Round corners to ≥ 3 mm', onApply: () => {} }
    const out = mergeSame([
      { id: 'a', ...sharp },
      { id: 'b', ...sharp },
      { id: 'c', ...sharp, fix },
      { id: 'd', severity: 'hard', title: 'No tool fits', text: 'No tool.' },
    ])
    expect(out.map((m) => [m.id, m.title])).toEqual([
      ['a', 'Sharp inside corner ×2'],
      ['c', 'Sharp inside corner'],
      ['d', 'No tool fits'],
    ])
  })
})

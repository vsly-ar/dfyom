// The Stock list's size column: the unit is written once, so a narrow column still shows the
// thickness. Doc: docs/conventions/ui-library-window.md#layout
import { describe, expect, it } from 'vitest'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import { sizeOf } from './ItemTable'

/** What the text reads of a quantity. */
const length = (source: string, defaultUnit: 'mm' | 'in' = 'mm') =>
  ({ kind: 'length', source, defaultUnit }) as QuantityDTO

describe('stock sizes in the list', () => {
  it('writes a shared unit once', () => {
    expect(sizeOf([length('600'), length('400'), length('12')])).toBe('600 × 400 × 12 mm')
    expect(sizeOf(['24', '12', '1/2'].map((s) => length(s, 'in')))).toMatch(
      /^24 × 12 × 1\/2\S*( in)?$/,
    )
  })
  it('keeps every unit when they differ', () => {
    expect(sizeOf([length('600'), length('400'), length('1/2 in')])).toBe(
      '600 mm × 400 mm × 1/2 in',
    )
  })
})

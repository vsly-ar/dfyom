import { describe, expect, it } from 'vitest'
import { importMessages } from './import'

describe('import messages', () => {
  it('the coverage says 100 % only when next to nothing is left (DF1385)', () => {
    const { coverage } = importMessages.recreate
    expect(coverage(1000, 1000)).toBe('Covers 100 %')
    expect(coverage(996, 1000)).toBe('Covers 99 %')
    expect(coverage(904, 1000)).toBe('Covers 90 %')
    expect(coverage(0, 0)).toBe('Nothing to remove')
  })
})

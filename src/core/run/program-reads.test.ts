// Doc: docs/architecture/grbl.md#a-program-is-made-once-alpha-pf3
import { describe, expect, it, vi } from 'vitest'
import { readOnce } from './program-reads'

describe('a reading of a program', () => {
  it('is made once per frozen lines, name and key', () => {
    const lines = Object.freeze(['G0 X1'])
    const read = vi.fn(() => ({}))
    const first = readOnce(lines, 'outline', 'a', read)
    expect(readOnce(lines, 'outline', 'a', read)).toBe(first)
    expect(read).toHaveBeenCalledTimes(1)
    expect(readOnce(lines, 'outline', 'b', read)).not.toBe(first)
    expect(readOnce(lines, 'points', 'b', read)).not.toBe(first)
    // equal text is not enough: another program
    expect(readOnce(Object.freeze(['G0 X1']), 'outline', 'b', read)).not.toBe(first)
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('is made every time for lines that can still change', () => {
    const lines = ['G0 X1']
    const read = () => lines[0]
    expect(readOnce(lines, 'x', '', read)).toBe('G0 X1')
    lines[0] = 'G0 X2'
    expect(readOnce(lines, 'x', '', read)).toBe('G0 X2')
  })
})

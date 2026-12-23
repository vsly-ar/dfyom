import { describe, expect, it } from 'vitest'
import { maxOf, minOf, pushAll } from './long-arrays'

const long = Array.from({ length: 1_000_000 }, (_, i) => i % 1000)

describe('long arrays (DF1321)', () => {
  it('reads and joins a million entries', () => {
    expect([minOf(long), maxOf(long)]).toEqual([0, 999])
    const out = [-1]
    pushAll(out, long)
    expect([out.length, out[0], out.at(-1)]).toEqual([1_000_001, -1, 999])
  })

  it('answers as Math.min and Math.max do', () => {
    for (const v of [[], [3], [3, -2, 7], [1, NaN, 2], [0, -0]]) {
      expect(minOf(v)).toBe(Math.min(...v))
      expect(maxOf(v)).toBe(Math.max(...v))
      expect(minOf(v, 1)).toBe(Math.min(1, ...v))
      expect(maxOf(v, 1)).toBe(Math.max(1, ...v))
    }
    expect(maxOf(new Float32Array([1, 4, 2]))).toBe(4)
  })

  it('an array joined to itself doubles', () => {
    const a = [1, 2]
    pushAll(a, a)
    expect(a).toEqual([1, 2, 1, 2])
  })
})

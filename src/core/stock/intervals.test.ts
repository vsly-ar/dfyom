// Stock model SM-5 (docs/architecture/stock-model.md#the-z-dexel-kernel-sm-5): the pooled
// material intervals per ray against a plain list-of-intervals oracle (random carves), whole rays
// free, slots moved and compacted deterministically, the state round trip.
import { describe, expect, it } from 'vitest'
import { IntervalPool } from './intervals'

/** The oracle: sorted disjoint intervals, `[lo, hi]` removed. */
function subtract(list: [number, number][], lo: number, hi: number): [number, number][] {
  const out: [number, number][] = []
  for (const [a, b] of list) {
    if (b <= lo || a >= hi) out.push([a, b])
    else {
      if (a < lo) out.push([a, Math.fround(lo)])
      if (b > hi) out.push([Math.fround(hi), b])
    }
  }
  return out
}

/** A deterministic generator (no `Math.random`). */
function lcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

describe('IntervalPool', () => {
  it('a ray nobody carved is whole and costs nothing', () => {
    const p = new IntervalPool(1000, 0, 12)
    expect(p.get(7)).toEqual([[0, 12]])
    expect(p.get(7, 2, 5)).toEqual([[2, 5]])
    expect(p.get(7, 13, 20)).toEqual([])
    expect(p.length(7)).toBe(12)
    expect(p.carved).toBe(false)
    expect(p.bytes).toBe(0)
  })

  it('cuts a hole, a top, a bottom, nothing; returns the length removed', () => {
    const p = new IntervalPool(4, 0, 10)
    expect(p.subtract(1, 4, 6)).toBe(2)
    expect(p.get(1)).toEqual([
      [0, 4],
      [6, 10],
    ])
    expect(p.subtract(1, 9, 20)).toBe(1)
    expect(p.subtract(1, -5, 1)).toBe(1)
    expect(p.subtract(1, 4.5, 5.5)).toBe(0)
    expect(p.subtract(1, 3, 3)).toBe(0)
    expect(p.get(1)).toEqual([
      [1, 4],
      [6, 9],
    ])
    expect(p.subtract(1, 0, 10)).toBe(6)
    expect(p.get(1)).toEqual([])
    expect(p.get(0)).toEqual([[0, 10]]) // the others untouched
  })

  it('matches the oracle over random carves of many rays (slots moved, the pool compacted)', () => {
    const n = 200
    const p = new IntervalPool(n, 0, 50)
    const oracle: [number, number][][] = Array.from({ length: n }, () => [[0, 50]])
    const rnd = lcg(42)
    for (let step = 0; step < 6000; step++) {
      const k = Math.floor(rnd() * n)
      const lo = rnd() * 52 - 1
      const hi = lo + rnd() * 3
      const want = subtract(oracle[k]!, lo, hi)
      const before = oracle[k]!.reduce((s, [a, b]) => s + b - a, 0)
      const after = want.reduce((s, [a, b]) => s + b - a, 0)
      expect(p.subtract(k, lo, hi)).toBeCloseTo(before - after, 4)
      oracle[k] = want
    }
    for (let k = 0; k < n; k++) {
      const got = p.get(k)
      expect(got.length).toBe(oracle[k]!.length)
      got.forEach(([a, b], q) => {
        expect(a).toBeCloseTo(oracle[k]![q]![0], 5)
        expect(b).toBeCloseTo(oracle[k]![q]![1], 5)
      })
    }
    // the state round trip answers the same, and so does the same sequence again (determinism)
    const again = IntervalPool.from(p.state())
    for (let k = 0; k < n; k++) expect(again.get(k)).toEqual(p.get(k))
    const q = new IntervalPool(n, 0, 50)
    const rnd2 = lcg(42)
    for (let step = 0; step < 6000; step++) {
      const k = Math.floor(rnd2() * n)
      const lo = rnd2() * 52 - 1
      q.subtract(k, lo, lo + rnd2() * 3)
    }
    expect(Buffer.from(q.state().data.buffer).equals(Buffer.from(p.state().data.buffer))).toBe(true)
  })

  it('answers byte for byte however its slots lie: reused, compacted or laid from a state', () => {
    // rays split until their slots move (rooms left behind and taken again), a pool laid from a
    // state halfway and carved on, against one carved straight through
    const n = 300
    const cuts: [number, number, number][] = []
    const rnd = lcg(7)
    for (let step = 0; step < 20000; step++) {
      const k = Math.floor(rnd() * n)
      const lo = rnd() * 40
      cuts.push([k, lo, lo + 0.05 + rnd() * (step % 7 === 0 ? 6 : 0.3)])
    }
    const straight = new IntervalPool(n, 0, 40)
    for (const [k, lo, hi] of cuts) straight.subtract(k, lo, hi)
    let resumed = new IntervalPool(n, 0, 40)
    cuts.forEach(([k, lo, hi], i) => {
      if (i === 10000) resumed = IntervalPool.from(resumed.state())
      resumed.subtract(k, lo, hi)
    })
    const a = straight.state()
    const b = resumed.state()
    expect(Buffer.from(b.data.buffer).equals(Buffer.from(a.data.buffer))).toBe(true)
    expect(Buffer.from(b.count!.buffer).equals(Buffer.from(a.count!.buffer))).toBe(true)
    expect(Buffer.from(b.start!.buffer).equals(Buffer.from(a.start!.buffer))).toBe(true)
    expect(Math.max(...a.count!)).toBeGreaterThan(8) // slots grew several times
  })
})

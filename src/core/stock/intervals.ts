/**
 * Material intervals per ray (stock model SM-5): a pooled store of sorted, disjoint
 * `[enter, exit]` intervals (float32) for `n` rays of one family. A ray nobody carved holds the
 * whole `[lo, hi]` and costs nothing; a carved ray gets a slot in one shared array, moved to its
 * end with half as much room again when it outgrows it (the pool compacts once a quarter of it is
 * left behind; a snapshot's state is compacted). Growth by halves keeps a model with every ray in
 * three intervals within its 64 MB at 300 × 200 × 50 mm, 0.25 mm (z-dexel.perf.ts).
 * Doc: docs/architecture/stock-model.md#the-z-dexel-kernel-sm-5
 *
 * Pure, headless.
 */
import type { Interval } from './query'

/** A ray nobody carved: the whole `[lo, hi]`. */
const WHOLE = -1
/** Room of a ray's first slot (intervals). */
const FIRST_ROOM = 2

/** The store's arrays, copied by `snapshot` and laid again by `IntervalPool.from`. */
export interface IntervalPoolState {
  readonly n: number
  readonly lo: number
  readonly hi: number
  /** Per ray: the first float of its slot (`WHOLE`: not carved); empty until the first carve. */
  readonly start: Int32Array<ArrayBuffer> | undefined
  /** Per ray: its intervals (pairs of floats in `data`). */
  readonly count: Uint16Array<ArrayBuffer> | undefined
  /** Per ray: its slot's room (intervals). */
  readonly room: Uint16Array<ArrayBuffer> | undefined
  /** The slots, `used` floats of them. */
  readonly data: Float32Array<ArrayBuffer>
  readonly used: number
}

export class IntervalPool {
  private start: Int32Array<ArrayBuffer> | undefined
  private count: Uint16Array<ArrayBuffer> | undefined
  private room: Uint16Array<ArrayBuffer> | undefined
  private data: Float32Array<ArrayBuffer>
  private used: number
  /** Floats of slots left behind by moved rays. */
  private waste = 0

  /** `n` rays, each the whole `[lo, hi]` (stock-frame coordinates along the family's axis). */
  constructor(
    readonly n: number,
    readonly lo: number,
    readonly hi: number,
  ) {
    this.data = new Float32Array(0)
    this.used = 0
  }

  /** A pool laid from a snapshot's state (its arrays copied). */
  static from(s: IntervalPoolState): IntervalPool {
    const p = new IntervalPool(s.n, s.lo, s.hi)
    p.start = s.start?.slice()
    p.count = s.count?.slice()
    p.room = s.room?.slice()
    p.data = s.data.slice()
    p.used = s.used
    return p
  }

  /** Some ray was carved. */
  get carved(): boolean {
    return this.start !== undefined
  }

  /** Ray k was carved (its intervals are not the whole `[lo, hi]`). */
  carvedRay(k: number): boolean {
    return (this.start?.[k] ?? WHOLE) !== WHOLE
  }

  /** Bytes held. */
  get bytes(): number {
    return (
      this.data.byteLength +
      (this.start?.byteLength ?? 0) +
      (this.count?.byteLength ?? 0) +
      (this.room?.byteLength ?? 0)
    )
  }

  /** A copy of the arrays (the slots compacted to what is used). */
  state(): IntervalPoolState {
    if (this.start === undefined)
      return {
        n: this.n,
        lo: this.lo,
        hi: this.hi,
        start: undefined,
        count: undefined,
        room: undefined,
        data: new Float32Array(0),
        used: 0,
      }
    // compacted: each carved ray's intervals only, in ray order, its room its count
    const count = this.count!.slice()
    let total = 0
    for (let k = 0; k < this.n; k++) if (this.start[k] !== WHOLE) total += 2 * count[k]!
    const start = new Int32Array(this.n).fill(WHOLE)
    const room = new Uint16Array(this.n)
    const data = new Float32Array(total)
    let at = 0
    for (let k = 0; k < this.n; k++) {
      const s = this.start[k]!
      if (s === WHOLE) continue
      const n = count[k]!
      data.set(this.data.subarray(s, s + 2 * n), at)
      start[k] = at
      room[k] = n
      at += 2 * n
    }
    return { n: this.n, lo: this.lo, hi: this.hi, start, count, room, data, used: at }
  }

  /** Ray k's intervals clipped to `[lo, hi]`: disjoint, ascending, none empty. */
  get(k: number, lo = -Infinity, hi = Infinity): Interval[] {
    const s = this.start?.[k] ?? WHOLE
    if (s === WHOLE) {
      const a = Math.max(this.lo, lo)
      const b = Math.min(this.hi, hi)
      return b > a ? [[a, b]] : []
    }
    const out: Interval[] = []
    const n = this.count![k]!
    for (let q = 0; q < n; q++) {
      const a = Math.max(this.data[s + 2 * q]!, lo)
      const b = Math.min(this.data[s + 2 * q + 1]!, hi)
      if (b > a) out.push([a, b])
    }
    return out
  }

  /** The total length of ray k's intervals within `[lo, hi]`. */
  length(k: number, lo = -Infinity, hi = Infinity): number {
    const s = this.start?.[k] ?? WHOLE
    if (s === WHOLE) return Math.max(0, Math.min(this.hi, hi) - Math.max(this.lo, lo))
    let sum = 0
    const n = this.count![k]!
    for (let q = 0; q < n; q++) {
      const a = Math.max(this.data[s + 2 * q]!, lo)
      const b = Math.min(this.data[s + 2 * q + 1]!, hi)
      if (b > a) sum += b - a
    }
    return sum
  }

  /**
   * Removes `[lo, hi]` from ray k (an interval cut in two keeps both pieces). The bounds are
   * rounded to float32 first, so a cut takes away exactly the open interval (f(lo), f(hi)) and no
   * piece of zero length is kept: cuts commute, and a union of overlapping cuts removes what they
   * remove one by one (SM-6b batches them, `CrossBatch`). Returns the length removed (0: nothing
   * there).
   */
  subtract(k: number, lo: number, hi: number): number {
    lo = Math.fround(lo)
    hi = Math.fround(hi)
    if (!(hi > lo)) return 0
    const s = this.start?.[k] ?? WHOLE
    if (s === WHOLE) {
      const L = Math.fround(this.lo)
      const H = Math.fround(this.hi)
      if (hi <= L || lo >= H) return 0
      const after: number[] = []
      if (L < lo) after.push(L, lo)
      if (H > hi) after.push(hi, H)
      this.write(k, after)
      return Math.min(H, hi) - Math.max(L, lo)
    }
    // SM-6 cuts rays from the side millions of times: in place, without copies
    const d = this.data
    const count = this.count!
    const n = count[k]!
    let q = 0
    while (q < n && d[s + 2 * q + 1]! <= lo) q++
    if (q === n || d[s + 2 * q]! >= hi) return 0
    const a = d[s + 2 * q]!
    const b = d[s + 2 * q + 1]!
    if (a < lo && b > hi) {
      // one interval cut in two: one more interval (moved to a larger slot when it does not fit)
      if (n < this.room![k]!) {
        d.copyWithin(s + 2 * q + 4, s + 2 * q + 2, s + 2 * n)
        d[s + 2 * q + 1] = lo
        d[s + 2 * q + 2] = hi
        d[s + 2 * q + 3] = b
        count[k] = n + 1
      } else {
        const after: number[] = []
        for (let p = 0; p < n; p++)
          if (p === q) after.push(a, lo, hi, b)
          else after.push(d[s + 2 * p]!, d[s + 2 * p + 1]!)
        this.write(k, after)
      }
      return hi - lo
    }
    let removed = 0
    // the first interval keeps its start below lo
    let first = q
    if (a < lo) {
      removed += b - lo
      d[s + 2 * q + 1] = lo
      first = ++q
    }
    // the intervals wholly inside go
    while (q < n && d[s + 2 * q + 1]! <= hi) {
      removed += d[s + 2 * q + 1]! - Math.max(d[s + 2 * q]!, lo)
      q++
    }
    // the last keeps its end above hi
    if (q < n && d[s + 2 * q]! < hi) {
      removed += hi - Math.max(d[s + 2 * q]!, lo)
      d[s + 2 * q] = hi
    }
    if (q > first) {
      d.copyWithin(s + 2 * first, s + 2 * q, s + 2 * n)
      count[k] = n - (q - first)
    }
    return removed
  }

  /** Writes ray k's intervals (flat pairs), moving it to a larger slot when they do not fit. */
  private write(k: number, flat: readonly number[]): void {
    if (this.start === undefined) {
      this.start = new Int32Array(this.n).fill(WHOLE)
      this.count = new Uint16Array(this.n)
      this.room = new Uint16Array(this.n)
    }
    const start = this.start
    const count = this.count!
    const room = this.room!
    const need = flat.length / 2
    let s = start[k]!
    if (s === WHOLE || need > room[k]!) {
      if (s !== WHOLE) this.waste += 2 * room[k]!
      const r = Math.max(FIRST_ROOM, s === WHOLE ? need : room[k]! + (room[k]! >> 1), need)
      s = this.allocate(2 * r)
      start[k] = s
      room[k] = r
    }
    for (let q = 0; q < flat.length; q++) this.data[s + q] = flat[q]!
    count[k] = need
    if (this.waste > this.used / 4 && this.used > 1024) this.compact()
  }

  /** `floats` more at the end of the pool; returns where they start. */
  private allocate(floats: number): number {
    if (this.used + floats > this.data.length) {
      const need = this.used + floats
      const grown = new Float32Array(Math.max(1024, need + (need >> 1)))
      grown.set(this.data.subarray(0, this.used))
      this.data = grown
    }
    const at = this.used
    this.used += floats
    return at
  }

  /** Moves every carved ray's slot to the front, in ray order (deterministic). */
  private compact(): void {
    const start = this.start!
    const room = this.room!
    let total = 0
    for (let k = 0; k < this.n; k++) if (start[k] !== WHOLE) total += 2 * room[k]!
    const data = new Float32Array(Math.max(1024, total + (total >> 2)))
    let at = 0
    for (let k = 0; k < this.n; k++) {
      const s = start[k]!
      if (s === WHOLE) continue
      data.set(this.data.subarray(s, s + 2 * room[k]!), at)
      start[k] = at
      at += 2 * room[k]!
    }
    this.data = data
    this.used = at
    this.waste = 0
  }
}

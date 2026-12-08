/**
 * Material intervals per ray (stock model SM-5): a pooled store of sorted, disjoint
 * `[enter, exit]` intervals (float32) for `n` rays of one family. A ray nobody carved holds the
 * whole `[lo, hi]` and costs nothing; a carved ray gets a slot in one shared array, moved to a
 * slot with half as much room again when it outgrows it. A slot left behind is taken again by the
 * next ray needing that room (a free list per room, linked through the slots themselves); the pool
 * compacts once a quarter of it is left behind all the same, and a snapshot's state is compacted,
 * so the layout never shows in a state or an answer. Growth by halves keeps a model with every ray in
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
  /** Per room (intervals): the first slot left behind of that room, linked through `links`. */
  private free: number[] = []
  /** `data`'s buffer read as int32: a free slot's first float holds the next free slot. */
  private links = new Int32Array(0)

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
    p.links = new Int32Array(p.data.buffer)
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
      // the ray's first slot, written in place (no temporary array: SM-10a's transfer carves
      // about a million rays for the first time)
      const at = this.firstSlot(k)
      const d = this.data
      let m = 0
      if (L < lo) {
        d[at] = L
        d[at + 1] = lo
        m = 1
      }
      if (H > hi) {
        d[at + 2 * m] = hi
        d[at + 2 * m + 1] = H
        m++
      }
      this.count![k] = m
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
      } else this.split(k, q, lo, hi)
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

  /** Ray k's first slot (`FIRST_ROOM` intervals, none yet); returns where it starts. */
  private firstSlot(k: number): number {
    if (this.start === undefined) {
      this.start = new Int32Array(this.n).fill(WHOLE)
      this.count = new Uint16Array(this.n)
      this.room = new Uint16Array(this.n)
    }
    const s = this.take(FIRST_ROOM)
    this.start[k] = s
    this.room![k] = FIRST_ROOM
    return s
  }

  /**
   * Ray k's interval q cut in two by `(lo, hi)` when its slot is full: the ray moves to a slot
   * with half as much room again, copied with the cut in place (no temporary array).
   */
  private split(k: number, q: number, lo: number, hi: number): void {
    const start = this.start!
    const count = this.count!
    const room = this.room!
    const n = count[k]!
    const old = room[k]!
    const r = Math.max(FIRST_ROOM, old + (old >> 1), n + 1)
    const t = this.take(r) // may lay the pool anew: read `data` after it
    const d = this.data
    const s = start[k]!
    for (let p = 0; p < 2 * q + 1; p++) d[t + p] = d[s + p]!
    d[t + 2 * q + 1] = lo
    d[t + 2 * q + 2] = hi
    for (let p = 2 * q + 1; p < 2 * n; p++) d[t + p + 2] = d[s + p]!
    start[k] = t
    room[k] = r
    count[k] = n + 1
    this.release(s, old)
    if (this.waste > this.used / 4 && this.used > 1024) this.compact()
  }

  /** A slot of `room` intervals: one left behind of that room, else at the end of the pool. */
  private take(room: number): number {
    const at = this.free[room] ?? WHOLE
    if (at === WHOLE) return this.allocate(2 * room)
    this.free[room] = this.links[at]!
    this.waste -= 2 * room
    return at
  }

  /** The slot at `at` of `room` intervals left behind (taken again by the next ray needing it). */
  private release(at: number, room: number): void {
    this.links[at] = this.free[room] ?? WHOLE
    this.free[room] = at
    this.waste += 2 * room
  }

  /** `floats` more at the end of the pool; returns where they start. */
  private allocate(floats: number): number {
    if (this.used + floats > this.data.length) {
      const need = this.used + floats
      const grown = new Float32Array(Math.max(1024, need + (need >> 2)))
      grown.set(this.data.subarray(0, this.used))
      this.data = grown
      this.links = new Int32Array(grown.buffer)
    }
    const at = this.used
    this.used += floats
    return at
  }

  /**
   * Moves every carved ray's intervals to the front, in ray order (deterministic), each slot
   * keeping its room. Only the intervals are copied, element by element (a view per ray cost more
   * than the copy).
   */
  private compact(): void {
    const start = this.start!
    const count = this.count!
    const room = this.room!
    const from = this.data
    let total = 0
    for (let k = 0; k < this.n; k++) if (start[k] !== WHOLE) total += 2 * room[k]!
    const data = new Float32Array(Math.max(1024, total + (total >> 2)))
    let at = 0
    for (let k = 0; k < this.n; k++) {
      const s = start[k]!
      if (s === WHOLE) continue
      const e = 2 * count[k]!
      for (let p = 0; p < e; p++) data[at + p] = from[s + p]!
      start[k] = at
      at += 2 * room[k]!
    }
    this.data = data
    this.links = new Int32Array(data.buffer)
    this.used = at
    this.waste = 0
    this.free = []
  }
}

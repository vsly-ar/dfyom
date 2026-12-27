/**
 * Content keys of stock snapshots (stock model SM-5): a snapshot's key is chained over the
 * machining order, `key(k) = hash(key(k−1), toolpath k's content, its tool, its setup frame)`, so
 * equal keys mean equal material and an upstream change changes every key after it.
 * Doc: docs/architecture/stock-model.md#snapshots-and-their-keys
 *
 * Pure, headless, deterministic (no time, no randomness, no iteration order of hash maps).
 */
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import { snapshotKey, type SnapshotKey, type StockBox } from './query'

const F64 = new Float64Array(1)
const U32 = new Uint32Array(F64.buffer)

/** Two 32-bit lanes (FNV-1a and a multiply-xorshift) over numbers' bits and strings' code units. */
export class ContentHash {
  private a = 0x811c9dc5
  private b = 0x9e3779b9

  private word(w: number): void {
    this.a = Math.imul(this.a ^ w, 0x01000193)
    this.b = Math.imul(this.b ^ ((w >>> 16) | (w << 16)), 0x5bd1e995)
    this.b ^= this.b >>> 15
  }

  /** Feeds a number by its float64 bits (−0 as 0, so equal values hash equal). */
  number(x: number): this {
    F64[0] = x === 0 ? 0 : x
    this.word(U32[0]!)
    this.word(U32[1]!)
    return this
  }

  /** Feeds a string (its length first, so concatenations differ). */
  string(s: string): this {
    this.word(s.length)
    for (let i = 0; i < s.length; i++) this.word(s.charCodeAt(i))
    return this
  }

  /** 16 hex digits. */
  digest(): string {
    const hex = (x: number) => (x >>> 0).toString(16).padStart(8, '0')
    return `${hex(this.a)}${hex(this.b)}`
  }
}

/**
 * A toolpath's geometry (every position of every move; not feeds or roles, which cut nothing)
 * and its tool (`JSON` of the tool, sorted keys).
 */
export function toolpathContent(h: ContentHash, tool: ToolpathTool, toolpath: Toolpath): void {
  h.string(stableText(tool))
  h.number(toolpath.passes.length)
  for (const pass of toolpath.passes) {
    h.number(pass.moves.length)
    for (const m of pass.moves) {
      h.string(m.kind)
      switch (m.kind) {
        case 'rapid':
        case 'line':
        case 'dwell':
          h.number(m.to[0]).number(m.to[1]).number(m.to[2])
          break
        case 'arc':
          h.number(m.to[0]).number(m.to[1]).number(m.to[2])
          h.number(m.center[0])
            .number(m.center[1])
            .number(m.cw ? 1 : 0)
          break
        case 'drill':
          h.string(stableText({ ...m, feed: undefined }))
      }
    }
  }
}

/** Feeds a stock's box to `h`, and its shape when it is not a block (its keys stay as they were). */
export function hashStock(h: ContentHash, stock: StockBox): ContentHash {
  h.number(stock.length).number(stock.width).number(stock.thickness)
  return stock.shape === undefined ? h : h.string(stock.shape)
}

/** The base key: an uncut stock at a cell in a model's sweep frames. */
export function baseKey(stock: StockBox, cell: number, frames: string): SnapshotKey {
  const h = new ContentHash().string('z-dexel').string(frames)
  hashStock(h, stock).number(cell)
  return snapshotKey(h.digest())
}

/** The key after `step` (fed to the hash) on the material of `prev`. */
export function chainKey(prev: SnapshotKey, step: (h: ContentHash) => void): SnapshotKey {
  const h = new ContentHash().string(prev)
  step(h)
  return snapshotKey(h.digest())
}

/** JSON with sorted object keys (a stable text of small records). */
function stableText(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  )
}

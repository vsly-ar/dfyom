/**
 * What the plan statistics keep between two sweeps (DF1504): per toolpath the sums after it and the
 * face's heights after it, both by content. After an edit only the changed toolpath and those after
 * it on its face are measured again, from the heights before it; a changed feed cuts the same, so
 * the later ones keep their sums too. In memory only, in the worker that measures.
 * Doc: docs/architecture/stock-model.md#kept-per-operation-df1504
 *
 * Pure, headless.
 */
import { CutGrid } from '../toolpath/simulate'
import type { AirFeed } from './air-feed'

/** Sums of one operation while it is swept (it may be cut in several sections). */
export interface Tally {
  readonly air: AirFeed
  readonly seconds: number
  /** Σ t, Σ r·t, Σ r²·t over the loaded moves (t minutes, r mm³/min). */
  readonly t: number
  readonly rt: number
  readonly rrt: number
}

/** Bytes of heights kept at most: about eight of the largest grids that share nothing. */
export const KEPT_HEIGHTS_BYTES = 96 * 1024 * 1024
/** Sums kept at most: small, many plans' worth. */
const KEPT_TALLIES = 5000

/** Heights are kept in blocks of this many cells; one no cut changed is shared with the state before. */
const BLOCK = 512
const UNCUT = new Float64Array(BLOCK)

/** A grid's heights: its shape and blocks. */
export interface GridState {
  readonly length: number
  readonly width: number
  readonly cell: number
  readonly origin: readonly [number, number]
  readonly blocks: readonly Float64Array[]
}

/** `grid`'s heights now; unchanged blocks are `before`'s own. */
export function gridState(grid: CutGrid, before: GridState | undefined): GridState {
  const blocks: Float64Array[] = []
  for (let from = 0, b = 0; from < grid.h.length; from += BLOCK, b++) {
    const till = Math.min(grid.h.length, from + BLOCK)
    const known = before?.blocks[b] ?? UNCUT
    let k = from
    while (k < till && grid.h[k] === known[k - from]) k++
    blocks.push(k === till ? known : Float64Array.from(grid.h.subarray(from, till)))
  }
  const { length, width, cell } = grid
  return { length, width, cell, origin: [grid.ou, grid.ov], blocks }
}

/** A grid of its own at `s`. */
export function gridAt(s: GridState): CutGrid {
  const grid = new CutGrid(s.length, s.width, s.cell, { origin: s.origin })
  s.blocks.forEach((b, k) => {
    const from = k * BLOCK
    grid.h.set(b.length > grid.h.length - from ? b.subarray(0, grid.h.length - from) : b, from)
  })
  return grid
}

/** The kept sums and heights, the least recently used out first. Equal keys hold equal values. */
export class MetricsKept {
  private readonly tallies = new Map<string, Tally | null>()
  private readonly states = new Map<string, GridState>()
  /** How many states hold a block: one is counted once. */
  private readonly holders = new Map<Float64Array, number>()
  private held = 0

  constructor(readonly budget = KEPT_HEIGHTS_BYTES) {}

  /** The sums after a toolpath; null: it could not be measured; undefined: not kept. */
  tally(key: string): Tally | null | undefined {
    return touched(this.tallies, key)
  }

  keepTally(key: string, t: Tally | null): void {
    this.tallies.delete(key)
    this.tallies.set(key, t)
    if (this.tallies.size > KEPT_TALLIES) this.tallies.delete(this.tallies.keys().next().value!)
  }

  state(key: string): GridState | undefined {
    return touched(this.states, key)
  }

  has(key: string): boolean {
    return this.states.has(key)
  }

  keepState(key: string, s: GridState): void {
    if (this.states.has(key)) return
    this.states.set(key, s)
    for (const b of s.blocks) {
      const n = this.holders.get(b) ?? 0
      if (n === 0) this.held += b.byteLength
      this.holders.set(b, n + 1)
    }
    while (this.held > this.budget && this.states.size > 0)
      this.drop(this.states.keys().next().value!)
  }

  /** Bytes of heights held. */
  get bytes(): number {
    return this.held
  }

  private drop(key: string): void {
    for (const b of this.states.get(key)!.blocks) {
      const n = this.holders.get(b)! - 1
      if (n > 0) this.holders.set(b, n)
      else {
        this.holders.delete(b)
        this.held -= b.byteLength
      }
    }
    this.states.delete(key)
  }
}

/** `map`'s value, now its most recently used. */
function touched<T>(map: Map<string, T>, key: string): T | undefined {
  const v = map.get(key)
  if (v === undefined) return undefined
  map.delete(key)
  map.set(key, v)
  return v
}

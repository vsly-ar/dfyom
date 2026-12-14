/**
 * Parallel lines over an area (DF234 LZ6): what a laser fill draws. Pure geometry on flattened
 * rings (even-odd: holes stay free), mm. Doc: docs/modes/laser-passes.md#the-hatch
 */
import type { Vec2 } from './model'

export interface HatchOptions {
  /** Distance between the lines, > 0. */
  readonly interval: number
  /** Direction of the lines from X, degrees. */
  readonly angle: number
  /** Every second line runs back. */
  readonly bothWays: boolean
}

export type Segment = readonly [Vec2, Vec2]

/** A piece shorter than this is no line (mm). */
const SHORTEST = 0.01
/** A row this close to the area's edge is moved inside it, where the edge has one clear crossing. */
const INSIDE = 1e-6

/** How many rows the hatch of `rings` has: what it costs before it is made. */
export function hatchRows(rings: readonly (readonly Vec2[])[], o: HatchOptions): number {
  const [lo, hi] = extent(rings, o.angle)
  return lo > hi ? 0 : Math.floor((hi - lo) / o.interval + 1e-9) + 1
}

/**
 * The lines over `rings`, in drawing order: the rows are centred on the area (one row through its
 * middle when the interval is larger than the area), cut at every edge, and drawn row after row in
 * one column of the area before the next column is started, so the dark ways stay short.
 */
export function hatch(rings: readonly (readonly Vec2[])[], o: HatchOptions): Segment[] {
  const n = hatchRows(rings, o)
  if (n === 0) return []
  const [lo, hi] = extent(rings, o.angle)
  const first = (lo + hi) / 2 - ((n - 1) / 2) * o.interval
  const { turn, back } = rotation(o.angle)
  const edges = rings
    .flatMap((r) => {
      const t = r.map(turn)
      return t.map((a, i) => [a, t[(i + 1) % t.length]!] as const)
    })
    .filter(([a, b]) => a[1] !== b[1])
    .map(([a, b]) => (a[1] < b[1] ? ([a, b] as const) : ([b, a] as const)))
    .sort((p, q) => p[0][1] - q[0][1])
  const rows: { y: number; parts: [number, number][] }[] = []
  let next = 0
  let active: (readonly [Vec2, Vec2])[] = []
  for (let k = 0; k < n; k++) {
    const y = Math.min(hi - INSIDE, Math.max(lo + INSIDE, first + k * o.interval))
    while (next < edges.length && edges[next]![0][1] <= y) active.push(edges[next++]!)
    // an edge holds its lower end and not its upper one: a row through a corner crosses once
    active = active.filter(([, b]) => b[1] > y)
    const xs = active
      .map(([a, b]) => a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]))
      .sort((p, q) => p - q)
    const parts: [number, number][] = []
    for (let i = 0; i + 1 < xs.length; i += 2)
      if (xs[i + 1]! - xs[i]! >= SHORTEST) parts.push([xs[i]!, xs[i + 1]!])
    rows.push({ y, parts })
  }
  return drawn(columns(rows), o.bothWays).map(([a, b]) => [back(a), back(b)])
}

/** Parts of neighbouring rows one above the other, as columns. */
function columns(rows: readonly { y: number; parts: [number, number][] }[]): Segment[][] {
  const out: Segment[][] = []
  let open: { last: [number, number]; column: Segment[] }[] = []
  for (const { y, parts } of rows) {
    const free = new Set(open)
    open = parts.map((p) => {
      const line: Segment = [
        [p[0], y],
        [p[1], y],
      ]
      for (const c of free)
        if (c.last[0] < p[1] && c.last[1] > p[0]) {
          free.delete(c)
          c.column.push(line)
          return { last: p, column: c.column }
        }
      const column = [line]
      out.push(column)
      return { last: p, column }
    })
  }
  return out
}

/** The columns one after the other, each from its end nearest to where the last one stopped. */
function drawn(all: readonly Segment[][], bothWays: boolean): Segment[] {
  const left = new Set(all)
  const out: Segment[] = []
  let at: Vec2 | undefined
  while (left.size > 0) {
    let best: { column: Segment[]; reversed: boolean; d: number } | undefined
    for (const column of left) {
      for (const reversed of [false, true]) {
        const line = reversed ? column.at(-1)! : column[0]!
        const ends = bothWays ? line : [line[0]]
        const from = at
        const d = from === undefined ? 0 : Math.min(...ends.map((e) => distance(from, e)))
        if (best === undefined || d < best.d - 1e-9) best = { column, reversed, d }
      }
      if (at === undefined) break
    }
    const { column, reversed } = best!
    left.delete(column)
    for (const line of reversed ? column.toReversed() : column) {
      const flip = bothWays && at !== undefined && distance(at, line[1]) < distance(at, line[0])
      const [a, b] = flip ? [line[1], line[0]] : line
      out.push([a, b])
      at = b
    }
  }
  return out
}

const distance = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1])

function rotation(angle: number): { turn: (p: Vec2) => Vec2; back: (p: Vec2) => Vec2 } {
  const t = (angle * Math.PI) / 180
  const [c, s] = [Math.cos(t), Math.sin(t)]
  return {
    turn: (p) => [p[0] * c + p[1] * s, p[1] * c - p[0] * s],
    back: (p) => [p[0] * c - p[1] * s, p[1] * c + p[0] * s],
  }
}

/** The area across the lines: [low, high]; low > high without one. */
function extent(rings: readonly (readonly Vec2[])[], angle: number): [number, number] {
  const { turn } = rotation(angle)
  let lo = Infinity
  let hi = -Infinity
  for (const r of rings)
    for (const p of r) {
      const y = turn(p)[1]
      lo = Math.min(lo, y)
      hi = Math.max(hi, y)
    }
  return hi - lo < 2 * INSIDE ? [Infinity, -Infinity] : [lo, hi]
}

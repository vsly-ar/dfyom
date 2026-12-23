/**
 * Which stretches of a chamfer's edges a run cut (DF1167): as lengths along the edge runs (the
 * toolpath's `cutEdges`), as polylines (the run's record and the run mark), and what of the edges as
 * they are now they do not cover. A place counts as cut only where a stretch proves it.
 * Doc: docs/modes/cut-state.md#which-edges-a-run-cut-df1167
 *
 * Pure float64, headless.
 */
import type { Vec3 } from './model'

/** From where to where along a run, in plan view (mm). */
export type Along = readonly [from: number, to: number]

/** The cut stretches of one chamfer's edges, in the face frame of its direction. */
export interface CutStretches {
  readonly runs: readonly (readonly Vec3[])[]
  /** Nothing of the edges stayed sharp or was left out. */
  readonly whole?: true | undefined
}

/** Edges as they are now are asked this often (mm). */
const STEP = 0.25
/** A place is on an old stretch within this (mm): two meshes of one arc have different chords. */
const ON = 0.03
/** Edges that miss no more than this in all are whole (mm). */
const WHOLE = 0.1
/** Coordinates are kept to 1 / this (mm). */
const GRAINS = 1e3

const flat = (a: Vec3, b: Vec3): number => Math.hypot(b[0] - a[0], b[1] - a[1])
const at = (a: Vec3, b: Vec3, u: number): Vec3 => [
  a[0] + (b[0] - a[0]) * u,
  a[1] + (b[1] - a[1]) * u,
  a[2] + (b[2] - a[2]) * u,
]
const rounded = (p: Vec3): Vec3 => [
  Math.round(p[0] * GRAINS) / GRAINS,
  Math.round(p[1] * GRAINS) / GRAINS,
  Math.round(p[2] * GRAINS) / GRAINS,
]

/** A run's length in plan view (mm). */
export const flatLength = (run: readonly Vec3[]): number =>
  run.slice(1).reduce((n, p, i) => n + flat(run[i]!, p), 0)

/** The part of `run` between two lengths along it. */
function slice(run: readonly Vec3[], [from, to]: Along): Vec3[] {
  const out: Vec3[] = []
  let s = 0
  for (let i = 0; i + 1 < run.length; i++) {
    const [a, b] = [run[i]!, run[i + 1]!]
    const l = flat(a, b)
    const [u, v] = l < 1e-9 ? [0, 1] : [(from - s) / l, (to - s) / l]
    if (v > 0 && u < 1) {
      if (out.length === 0) out.push(at(a, b, Math.max(0, u)))
      out.push(at(a, b, Math.min(1, v)))
    }
    s += l
  }
  return out
}

/** The stretches `along` (per run) of `runs` as polylines. */
export function cutStretches(
  runs: readonly (readonly Vec3[])[],
  along: readonly (readonly Along[])[],
): CutStretches {
  const missing = runs.reduce(
    (n, r, i) => n + flatLength(r) - (along[i] ?? []).reduce((l, [a, b]) => l + b - a, 0),
    0,
  )
  return {
    runs: runs
      .flatMap((r, i) => (along[i] ?? []).map((x) => slice(r, x).map(rounded)))
      .filter((r) => r.length > 1),
    ...(missing <= WHOLE ? { whole: true as const } : {}),
  }
}

/** All of `runs`, cut whole. */
export const wholeStretches = (runs: readonly (readonly Vec3[])[]): CutStretches =>
  cutStretches(
    runs,
    runs.map((r) => [[0, flatLength(r)]]),
  )

/** The old stretches near a place, by a grid of their segments in plan view. */
class Old {
  private static readonly CELL = 2
  private readonly cells = new Map<string, (readonly [stretch: number, a: Vec3, b: Vec3])[]>()

  constructor(old: CutStretches) {
    const cell = (v: number) => Math.floor(v / Old.CELL)
    old.runs.forEach((r, k) => {
      for (let i = 0; i + 1 < r.length; i++) {
        const [a, b] = [r[i]!, r[i + 1]!]
        // in pieces no longer than a cell, so a long diagonal does not fill its box
        const n = Math.max(1, Math.ceil(flat(a, b) / Old.CELL))
        for (let j = 0; j < n; j++) {
          const [p, q] = [at(a, b, j / n), at(a, b, (j + 1) / n)]
          for (let x = cell(Math.min(p[0], q[0]) - ON); x <= cell(Math.max(p[0], q[0]) + ON); x++)
            for (
              let y = cell(Math.min(p[1], q[1]) - ON);
              y <= cell(Math.max(p[1], q[1]) + ON);
              y++
            ) {
              const key = `${x},${y}`
              const list = this.cells.get(key)
              if (list === undefined) this.cells.set(key, [[k, p, q]])
              else list.push([k, p, q])
            }
        }
      }
    })
  }

  /** The stretches `p` lies on. */
  on(p: Vec3): ReadonlySet<number> {
    const out = new Set<number>()
    const key = `${Math.floor(p[0] / Old.CELL)},${Math.floor(p[1] / Old.CELL)}`
    for (const [k, a, b] of this.cells.get(key) ?? []) {
      if (out.has(k)) continue
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const
      const l2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2
      const t =
        l2 < 1e-18 ? 0 : ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / l2
      const q = at(a, b, Math.max(0, Math.min(1, t)))
      if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= ON) out.add(k)
    }
    return out
  }
}

/** Per run of `runs`, the stretches that `old` does not cover: metal may still stand there. */
export function uncovered(
  runs: readonly (readonly Vec3[])[],
  old: CutStretches | undefined,
): Along[][] {
  if (old === undefined) return runs.map((r) => [[0, flatLength(r)]])
  const known = new Old(old)
  return runs.map((run) => {
    const out: [number, number][] = []
    let s = 0
    let before = run[0] === undefined ? new Set<number>() : known.on(run[0])
    for (let i = 0; i + 1 < run.length; i++) {
      const [a, b] = [run[i]!, run[i + 1]!]
      const l = flat(a, b)
      const n = Math.max(1, Math.ceil(l / STEP))
      for (let k = 1; k <= n; k++) {
        const now = known.on(at(a, b, k / n))
        // both ends on one stretch: so is the way between them
        if (![...now].some((x) => before.has(x))) {
          const [from, to] = [s + (l * (k - 1)) / n, s + (l * k) / n]
          const last = out.at(-1)
          if (last !== undefined && from - last[1] < 1e-9) last[1] = to
          else out.push([from, to])
        }
        before = now
      }
      s += l
    }
    return out
  })
}

/** Where both `a` and `b` are. */
export const overlap = (a: readonly Along[], b: readonly Along[]): Along[] =>
  a.flatMap(([p, q]) =>
    b.flatMap(([r, s]): Along[] => {
      const [from, to] = [Math.max(p, r), Math.min(q, s)]
      return to - from > 1e-6 ? [[from, to]] : []
    }),
  )

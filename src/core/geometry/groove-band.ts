/**
 * What a Line's grooves take off a level surface (hardening DF1620): each line's swept width where
 * the tool passes that height, a V-bit's or a ball's wider the deeper it goes. A few plain lines
 * give their exact bands; dense or ramped work (a pattern, a text) is stamped on cells instead,
 * which is never less than the grooves and leaves out islands no tool could touch off on: the 2D
 * library takes seconds to unite hundreds of crossing bands.
 * Pure; needs the 2D port. Doc: docs/modes/z-reference.md#grooves-df1620
 */
import type { Region2dPort } from './2d/port'
import { line, regionLoops, type Loop, type Region, type RegionPiece } from './2d/model'
import { flattenLine, grooveWidth, lineChains, type ResolvedLine } from './line'
import { EPSILON, type LineGeometry, type Vec2 } from './model'

/** Exact bands up to so many lines and elements: some 40 ms at most. */
const EXACT_LINES = 16
const EXACT_ELEMENTS = 400
/** Cells of the stamped band: their least size (mm), and how many cover the lines' box at most. */
const CELL = 0.4
const CELLS_MAX = 250_000
/** Chord error of a flattened arc (mm), added to the band. */
const CHORD = 0.02
/** A ramp is drawn in steps of this half width (mm), so many at most. */
const RAMP = 0.1
const RAMP_STEPS = 64
/** Each side of the square that fits into the free disc of a touch-off (1 mm around it at least). */
const FREE_SQUARE = Math.SQRT2

/** A stretch of a groove: the tool's centre from `a` to `b`, `r` its half width at the level. */
export interface Stretch {
  readonly a: Vec2
  readonly b: Vec2
  readonly r: number
}

/** The groove's width at height `z` (the frame of `op`) where the line is `depth` deep; 0: below. */
function widthAt(op: LineGeometry, depth: number, z: number): number {
  if (op.through === true) return op.cutter.diameter
  const above = z - (op.onZ - depth)
  return above < -EPSILON ? 0 : grooveWidth(op.cutter, Math.max(0, above))
}

/** The widest a Line's groove gets at height `z` (mm). */
export const widestGroove = (op: LineGeometry, z: number): number =>
  lineChains(op).lines.reduce(
    (w, l) => l.profile.d.reduce((m, d) => Math.max(m, widthAt(op, d, z)), w),
    0,
  )

/** The region of the surface at height `z` (the frame of `op`) that the grooves of `op` take. */
export function grooveBand(op: LineGeometry, z: number, port: Region2dPort): Region {
  const { lines } = lineChains(op)
  return exactBand(op, lines, z, port) ?? stampedBand(stretchesOf(op, lines, z))
}

/** The bands as the port draws them; undefined: too many, ramped, or the library failed. */
function exactBand(
  op: LineGeometry,
  lines: readonly ResolvedLine[],
  z: number,
  port: Region2dPort,
): Region | undefined {
  if (lines.length > EXACT_LINES) return undefined
  if (lines.reduce((n, l) => n + l.elements.length, 0) > EXACT_ELEMENTS) return undefined
  const loops: Loop[] = []
  for (const l of lines) {
    const first = l.profile.d[0]!
    if (l.profile.d.some((d) => Math.abs(d - first) > EPSILON)) return undefined
    const r = widthAt(op, first, z) / 2
    if (r <= EPSILON) continue
    const band = port.offsetPath({ elements: [...l.elements] }, r)
    if (band.isErr()) return undefined
    loops.push(...regionLoops(band.unwrap()))
  }
  if (loops.length === 0) return { pieces: [] }
  return port.normalise(loops).mapOr<Region | undefined>(undefined, (r) => r)
}

function stretchesOf(op: LineGeometry, lines: readonly ResolvedLine[], z: number): Stretch[] {
  return lines.flatMap((l) => {
    const points = flattenLine(l, CHORD)
    return points.slice(1).flatMap((b, i): Stretch[] => {
      const a = points[i]!
      // a ramp in steps, each as wide as its deeper end
      const half = (t: number) => widthAt(op, a[2] + t * (b[2] - a[2]), z) / 2
      const at = (t: number): Vec2 => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
      const n = Math.max(1, Math.min(RAMP_STEPS, Math.ceil(Math.abs(half(1) - half(0)) / RAMP)))
      return Array.from({ length: n }, (_, k): Stretch => {
        const r = Math.max(half(k / n), half((k + 1) / n))
        return { a: at(k / n), b: at((k + 1) / n), r: r <= EPSILON ? 0 : r + CHORD }
      }).filter((s) => s.r > 0)
    })
  })
}

/**
 * The stretches' area on square cells: every cell one of them touches, and the free places between
 * them that are too small for any touch-off. Never less than the stretches cover.
 */
export function stampedBand(stretches: readonly Stretch[]): Region {
  if (stretches.length === 0) return { pieces: [] }
  const lo = [Infinity, Infinity]
  const hi = [-Infinity, -Infinity]
  for (const { a, b, r } of stretches)
    for (const k of [0, 1] as const) {
      lo[k] = Math.min(lo[k]!, a[k] - r, b[k] - r)
      hi[k] = Math.max(hi[k]!, a[k] + r, b[k] + r)
    }
  const area = (hi[0]! - lo[0]!) * (hi[1]! - lo[1]!)
  const cell = Math.max(CELL, Math.sqrt(area / CELLS_MAX))
  const block = Math.max(1, Math.floor(FREE_SQUARE / cell) - 1)
  // free cells all round: the border is traced between a cut cell and a free one
  const pad = block + 2
  const nx = Math.ceil((hi[0]! - lo[0]!) / cell) + 2 * pad
  const ny = Math.ceil((hi[1]! - lo[1]!) / cell) + 2 * pad
  const x0 = lo[0]! - pad * cell
  const y0 = lo[1]! - pad * cell
  const cut = new Uint8Array(nx * ny)
  for (const s of stretches) stamp(cut, nx, ny, [x0, y0], cell, s)
  fillNarrow(cut, nx, ny, block)
  joinCorners(cut, nx, ny)
  return traced(cut, nx, ny, (i, j) => [x0 + i * cell, y0 + j * cell])
}

/** Marks every cell of which some part lies within `r` of the stretch. */
function stamp(
  cut: Uint8Array,
  nx: number,
  ny: number,
  origin: Vec2,
  cell: number,
  { a, b, r }: Stretch,
): void {
  const reach = r + cell * Math.SQRT1_2
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  // short pieces: the box of a long diagonal line is mostly empty
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (12 * cell)))
  const [px, py] = [dx / n, dy / n]
  const l2 = px * px + py * py
  for (let k = 0; k < n; k++) {
    const ax = a[0] + k * px - origin[0]
    const ay = a[1] + k * py - origin[1]
    const i0 = Math.max(0, Math.floor((Math.min(ax, ax + px) - reach) / cell))
    const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, ax + px) + reach) / cell))
    const j0 = Math.max(0, Math.floor((Math.min(ay, ay + py) - reach) / cell))
    const j1 = Math.min(ny - 1, Math.floor((Math.max(ay, ay + py) + reach) / cell))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * cell - ax
        const y = (j + 0.5) * cell - ay
        const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, (x * px + y * py) / l2))
        if ((x - t * px) ** 2 + (y - t * py) ** 2 <= reach * reach) cut[j * nx + i] = 1
      }
  }
}

/** Free cells that no free square of `block` × `block` cells covers become cut. */
function fillNarrow(cut: Uint8Array, nx: number, ny: number, block: number): void {
  if (block < 2) return
  const wide = new Uint8Array(cut.length)
  for (let j = 0; j + block <= ny; j++)
    for (let i = 0; i + block <= nx; i++) {
      let free = true
      for (let v = 0; v < block && free; v++)
        for (let u = 0; u < block && free; u++) free = cut[(j + v) * nx + i + u] === 0
      if (!free) continue
      for (let v = 0; v < block; v++) wide.fill(1, (j + v) * nx + i, (j + v) * nx + i + block)
    }
  // (the last columns and rows are free all round: covered by the squares at their edge)
  for (let k = 0; k < cut.length; k++) if (wide[k] === 0) cut[k] = 1
}

/** No two cut cells that only touch at a corner: loops through one point are no region. */
function joinCorners(cut: Uint8Array, nx: number, ny: number): void {
  for (let again = true; again;) {
    again = false
    for (let j = 0; j + 1 < ny; j++)
      for (let i = 0; i + 1 < nx; i++) {
        const k = j * nx + i
        const [a, b, c, d] = [cut[k], cut[k + 1], cut[k + nx], cut[k + nx + 1]]
        if (a !== d || b !== c || a === b) continue
        cut[a === 1 ? k + 1 : k] = 1
        again = true
      }
  }
}

/** The cut cells as a region: per connected area its outer loop and its holes. */
function traced(
  cut: Uint8Array,
  nx: number,
  ny: number,
  at: (i: number, j: number) => Vec2,
): Region {
  // the connected area of every cut cell, from 1
  const areaOf = new Int32Array(cut.length)
  let areas = 0
  const stack: number[] = []
  for (let k = 0; k < cut.length; k++) {
    if (cut[k] === 0 || areaOf[k] !== 0) continue
    areaOf[k] = ++areas
    stack.push(k)
    while (stack.length > 0) {
      const c = stack.pop()!
      for (const n of [c - 1, c + 1, c - nx, c + nx])
        if (cut[n] === 1 && areaOf[n] === 0) {
          areaOf[n] = areas
          stack.push(n)
        }
    }
  }
  // border edges from corner to corner, the cut cell on their left
  const w = nx + 1
  const next = new Int32Array(w * (ny + 1)).fill(-1)
  const side = new Int32Array(w * (ny + 1))
  const edge = (from: number, to: number, k: number) => {
    next[from] = to
    side[from] = areaOf[k]!
  }
  for (let j = 1; j + 1 < ny; j++)
    for (let i = 1; i + 1 < nx; i++) {
      const k = j * nx + i
      if (cut[k] === 0) continue
      const c = j * w + i
      if (cut[k - nx] === 0) edge(c, c + 1, k)
      if (cut[k + 1] === 0) edge(c + 1, c + 1 + w, k)
      if (cut[k + nx] === 0) edge(c + 1 + w, c + w, k)
      if (cut[k - 1] === 0) edge(c + w, c, k)
    }
  const pieces: { outer?: Loop; holes: Loop[] }[] = Array.from({ length: areas }, () => ({
    holes: [],
  }))
  for (let s = 0; s < next.length; s++) {
    if (next[s] === -1) continue
    const area = side[s]!
    const corners: number[] = []
    for (let p = s; next[p] !== -1;) {
      const q = next[p]!
      next[p] = -1
      corners.push(p)
      p = q
    }
    const n = corners.length
    // only where the border turns
    const turns = corners.filter(
      (c, i) => c - corners[(i + n - 1) % n]! !== corners[(i + 1) % n]! - c,
    )
    const points = turns.map((c) => at(c % w, Math.floor(c / w)))
    const loop: Loop = {
      elements: points.map((p, i) => line(p, points[(i + 1) % points.length]!)),
    }
    // the first corner met is an area's lowest: its outer loop leaves it to the right
    const piece = pieces[area - 1]!
    if (piece.outer === undefined) piece.outer = loop
    else piece.holes.push(loop)
  }
  return {
    pieces: pieces.flatMap((p): RegionPiece[] =>
      p.outer === undefined ? [] : [{ outer: p.outer, holes: p.holes }],
    ),
  }
}

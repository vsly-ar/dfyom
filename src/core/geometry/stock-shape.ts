/**
 * The solid of a stock that does not fill its bounding box (DF1532): a round bar lying along X.
 * One place knows the shape; the part's solid, the simulated stock and the checks ask it. Frames
 * and sizes stay the box's (part frame: x ∈ [0, L], y ∈ [0, W], z ∈ [−T, 0]), the bar's axis at
 * y = R, z = −R.
 * Doc: docs/architecture/library.md#shape-df1532, docs/plans/proposal-stock-shapes.md
 *
 * Pure, headless.
 */
import { arcSegments } from './contour'
import { localStock, type Direction, type StockSize } from './face'
import type { LabelledMesh } from './loft'
import { CHORD_TOLERANCE, FACE_TILE, type StockGeometry } from './model'
import type { BoxFace } from './prism'

/** Whether the box holds a round bar. */
export const isBar = (stock: StockSize): boolean => stock.shape === 'roundBar'

/** The stock's volume (mm³). */
export const stockVolume = (s: StockSize): number =>
  isBar(s) ? Math.PI * (s.width / 2) ** 2 * s.length : s.length * s.width * s.thickness

/**
 * How far the bar's surface lies behind its box's face (≥ 0), `off` from the axis across the
 * bar: R − √(R² − off²); R at the widest line and beyond it.
 */
export function barDrop(radius: number, off: number): number {
  const o = Math.abs(off)
  return o >= radius ? radius : radius - Math.sqrt(radius * radius - o * o)
}

/** A cell grid over a face's rectangle, in its face frame. */
interface FaceCells {
  readonly nu: number
  readonly nv: number
  readonly cell: number
  readonly ou: number
  readonly ov: number
}

/**
 * The raw surface under each cell centre of a face's grid (its face frame: 0 the box's face, down
 * to −extent where the box holds nothing), written into `h`. A block's is 0 everywhere: untouched.
 */
export function seedRawSurface(
  d: Direction,
  stock: StockSize,
  g: FaceCells,
  h: Float64Array | Float32Array,
): void {
  if (!isBar(stock)) return
  const local = localStock(d, stock)
  const R = stock.width / 2
  for (let j = 0; j < g.nv; j++)
    for (let i = 0; i < g.nu; i++) {
      const u = (i + 0.5) * g.cell + g.ou - local.length / 2
      const v = (j + 0.5) * g.cell + g.ov - local.width / 2
      // (u runs along the bar on ±z and ±y, v across it)
      h[j * g.nu + i] = d[1] !== 'x' ? -barDrop(R, v) : Math.hypot(u, v) < R ? 0 : -local.thickness
    }
}

/**
 * The bar's solid: facets within the chord tolerance, corner points exactly on the four lines the
 * bar shares with its box. Each facet is its own face, named after the box's face it looks to
 * most; the ends are the box's ends. `face` as in `tiledBox`.
 */
export function barMesh(stock: StockGeometry, face: (f: BoxFace) => number): LabelledMesh {
  const R = stock.width / 2
  const n = 8 * Math.ceil(arcSegments(R, 2 * Math.PI, CHORD_TOLERANCE) / 8)
  const quarter = n / 4
  const nx = Math.max(1, Math.ceil(stock.length / FACE_TILE - 1e-9))
  const at = (k: number): readonly [number, number] => {
    // from the crown towards +y; exact on the four lines
    if (k % quarter === 0)
      return (
        [
          [R, 0],
          [2 * R, -R],
          [R, -2 * R],
          [0, -R],
        ] as const
      )[(k / quarter) % 4]!
    const a = (2 * Math.PI * k) / n
    return [R + R * Math.sin(a), -R + R * Math.cos(a)]
  }
  const pos: number[] = []
  for (let i = 0; i <= nx; i++) {
    const x = i === nx ? stock.length : (stock.length * i) / nx
    for (let k = 0; k < n; k++) pos.push(x, ...at(k))
  }
  const tris: number[] = []
  const faces: number[] = []
  const NAMES: readonly BoxFace[] = ['top', 'side[2]', 'bottom', 'side[0]']
  for (let i = 0; i < nx; i++)
    for (let k = 0; k < n; k++) {
      const label = face(NAMES[Math.floor((k + 0.5) / quarter + 0.5) % 4]!)
      const next = (k + 1) % n
      const [p, q, r, s] = [i * n + k, (i + 1) * n + k, (i + 1) * n + next, i * n + next]
      tris.push(p, q, r, p, r, s)
      faces.push(label, label)
    }
  // the ends: fans round the axis
  const left = pos.length / 3
  pos.push(0, R, -R, stock.length, R, -R)
  const [lo, hi] = [face('side[3]'), face('side[1]')]
  for (let k = 0; k < n; k++) {
    const next = (k + 1) % n
    tris.push(left, k, next, left + 1, nx * n + next, nx * n + k)
    faces.push(lo, hi)
  }
  return {
    positions: Float64Array.from(pos),
    triangles: Uint32Array.from(tris),
    faces: Uint32Array.from(faces),
  }
}

/**
 * The stock truth's surface (stock model SM-10f): a closed mesh of the material the ray families
 * hold, with no axis or setup assumed. Surface nets on the lattice of ray centres: lattice node
 * (i, j, k) sits at ((i + ½)·c, (j + ½)·c, (k + ½)·c), so every lattice edge along an axis lies on
 * a ray of that axis' family. A node is inside where the Z ray through it holds material there;
 * an edge whose two nodes differ crosses the surface where its own ray's interval ends (the Z
 * family's ends exact; an X or Y edge reads its X or Y ray, the edge's midpoint where the model
 * has no such family or the ray disagrees); each lattice cell the surface passes through gets one
 * vertex, the mean of its edges' crossings, and each crossing edge one quad of the four cells
 * around it. A cell with a crossing on a stock face puts its vertex on that face, so the box keeps
 * its sharp edges. Floors and walls at any angle lie flat (the mean of points on a plane is on it); an
 * overhang or undercut is drawn as the rays hold it; edges round off within a cell.
 * Doc: docs/architecture/stock-model.md#sm-10f-implemented
 *
 * Pure, headless.
 */
import type { InProcessStockMesh } from './mesh'
import type { Interval, RayAxis, StockQuery } from './query'

/** A crossing this close to a stock face lies on it (mm). */
const FACE_EPS = 1e-5

/** Node runs per Z ray: `[k0, k1)` inside, entered at `lo`, left at `hi` (stock z). */
interface ZRuns {
  /** Per ray (j·nx + i): the first run's index; `start[n]` ends the last ray's. */
  readonly start: Int32Array
  /** Four numbers per run: k0, k1, lo, hi. */
  readonly runs: Float64Array
}

/** A cross family's intervals, flat: ray (i, j) holds `data[start[r]..start[r + 1])` (pairs). */
interface Flat {
  readonly nu: number
  readonly nv: number
  readonly start: Int32Array
  readonly data: Float32Array
}

/** A growable float array. */
class Grow {
  a: Float64Array
  n = 0
  constructor(size: number) {
    this.a = new Float64Array(Math.max(16, size))
  }
  push(x: number): void {
    if (this.n === this.a.length) {
      const b = new Float64Array(this.a.length * 2)
      b.set(this.a)
      this.a = b
    }
    this.a[this.n++] = x
  }
}

/** Counts of a meshing (the perf test reports them). */
export interface DexelMeshStats {
  vertices: number
  triangles: number
  /** Crossing edges read from their own X or Y ray (the rest at their midpoint). */
  exact: number
  edges: number
}

/**
 * The truth's surface as a closed, outward-wound triangle mesh in the part frame (the stock top
 * at z = 0). Any model whose Z family is held; X and Y families sharpen the walls.
 */
export function dexelMesh(q: StockQuery, stats?: DexelMeshStats): InProcessStockMesh {
  const c = q.cell
  const { length: L, width: W, thickness: T } = q.stock
  const zf = q.families.find((f) => f.axis === 'z')
  const nx = zf?.nu ?? Math.max(1, Math.ceil(L / c - 1e-9))
  const ny = zf?.nv ?? Math.max(1, Math.ceil(W / c - 1e-9))
  const nz = Math.max(1, Math.ceil(T / c - 1e-9))
  const z = zRuns(q, nx, ny, nz)
  const fx = flat(q, 'x')
  const fy = flat(q, 'y')

  // the cells' vertices: one per cell the surface passes, keyed by the cell's index
  const NX = nx + 1
  const NXY = NX * (ny + 1)
  const key = (ci: number, cj: number, ck: number) => (ck + 1) * NXY + (cj + 1) * NX + (ci + 1)
  const b = new Builder(L, W, T)
  let exact = 0

  // Z edges: each run's ends; cells (x, y): (−1, −1), (0, −1), (0, 0), (−1, 0) about the edge
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const r = j * nx + i
      const x = (i + 0.5) * c
      const y = (j + 0.5) * c
      for (let t = z.start[r]!; t < z.start[r + 1]!; t++) {
        const k0 = z.runs[4 * t]!
        const k1 = z.runs[4 * t + 1]!
        const lo = key(i - 1, j - 1, k0 - 1)
        b.quad(lo, lo + 1, lo + 1 + NX, lo + NX, x, y, z.runs[4 * t + 2]!, false, 2)
        const hi = key(i - 1, j - 1, k1 - 1)
        b.quad(hi, hi + 1, hi + 1 + NX, hi + NX, x, y, z.runs[4 * t + 3]!, true, 2)
      }
    }

  // X edges: between Z rays (i, j) and (i + 1, j), where one holds the node and the other not;
  // cells (y, z): (−1, −1), (0, −1), (0, 0), (−1, 0)
  for (let j = 0; j < ny; j++)
    for (let i = -1; i < nx; i++) {
      const y = (j + 0.5) * c
      const lo = (i + 0.5) * c
      const each = (k: number, lowIn: boolean) => {
        let x = crossing(fx, j, k, lo, c, lowIn)
        if (Number.isNaN(x)) x = lo + c / 2
        else exact++
        const o = key(i, j - 1, k - 1)
        b.quad(o, o + NX, o + NX + NXY, o + NXY, x, y, (k + 0.5) * c, lowIn, 0)
      }
      differ(z, nx, ny, i, j, i + 1, j, each)
    }

  // Y edges: between Z rays (i, j) and (i, j + 1); cells (z, x): (−1, −1), (0, −1), (0, 0), (−1, 0)
  for (let j = -1; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * c
      const lo = (j + 0.5) * c
      const each = (k: number, lowIn: boolean) => {
        let y = crossing(fy, k, i, lo, c, lowIn)
        if (Number.isNaN(y)) y = lo + c / 2
        else exact++
        const o = key(i - 1, j, k - 1)
        b.quad(o, o + NXY, o + NXY + 1, o + 1, x, y, (k + 0.5) * c, lowIn, 1)
      }
      differ(z, nx, ny, i, j, i, j + 1, each)
    }

  // the vertices: their crossings' mean, on a stock face where a crossing of the cell lies on it
  const nv = b.n
  const positions = new Float32Array(3 * nv)
  const snap = (f: number, a: number, mean: number, size: number) =>
    f & (1 << (2 * a)) ? 0 : f & (2 << (2 * a)) ? size : Math.min(size, Math.max(0, mean))
  for (let v = 0; v < nv; v++) {
    const n = b.count[v]!
    const f = b.onFace[v]!
    const x = snap(f, 0, b.sum[3 * v]! / n, L)
    const y = snap(f, 1, b.sum[3 * v + 1]! / n, W)
    const zz = snap(f, 2, b.sum[3 * v + 2]! / n, T)
    positions[3 * v] = x
    positions[3 * v + 1] = y
    positions[3 * v + 2] = zz - T
  }
  const indices = b.tris.slice(0, b.nt)
  if (stats !== undefined) {
    stats.vertices = nv
    stats.triangles = b.nt / 3
    stats.exact = exact
    stats.edges = b.nt / 6
  }
  return { positions, indices }
}

/**
 * The mesh being built: the cells' vertices (an open-addressing table from cell key to vertex,
 * the crossings' sums) and the triangles.
 */
class Builder {
  private keys = new Int32Array(1 << 16).fill(-1)
  private ids = new Int32Array(1 << 16)
  private mask = (1 << 16) - 1
  n = 0
  sum = new Float64Array(3 * 4096)
  count = new Uint8Array(4096)
  /** Per vertex: which stock faces a crossing of its cell lies on (bits x0 xL y0 yW z0 zT). */
  onFace = new Uint8Array(4096)
  tris = new Uint32Array(6 * 4096)
  nt = 0

  constructor(
    private readonly L: number,
    private readonly W: number,
    private readonly T: number,
  ) {}

  /**
   * A crossing at (x, y, z) shared by four cells (keys counter-clockwise seen from +axis), outward
   * `up`; `a` the edge's axis (0 x, 1 y, 2 z).
   */
  quad(
    c0: number,
    c1: number,
    c2: number,
    c3: number,
    x: number,
    y: number,
    z: number,
    up: boolean,
    a: number,
  ): void {
    const at = a === 0 ? x : a === 1 ? y : z
    const size = a === 0 ? this.L : a === 1 ? this.W : this.T
    const face =
      Math.abs(at) < FACE_EPS ? 1 << (2 * a) : Math.abs(at - size) < FACE_EPS ? 2 << (2 * a) : 0
    const v0 = this.vertex(c0, x, y, z, face)
    const v1 = this.vertex(c1, x, y, z, face)
    const v2 = this.vertex(c2, x, y, z, face)
    const v3 = this.vertex(c3, x, y, z, face)
    if (this.nt + 6 > this.tris.length) {
      const t = new Uint32Array(this.tris.length * 2)
      t.set(this.tris)
      this.tris = t
    }
    const t = this.tris
    const k = this.nt
    t[k] = v0
    t[k + 3] = v0
    if (up) {
      t[k + 1] = v1
      t[k + 2] = v2
      t[k + 4] = v2
      t[k + 5] = v3
    } else {
      t[k + 1] = v2
      t[k + 2] = v1
      t[k + 4] = v3
      t[k + 5] = v2
    }
    this.nt = k + 6
  }

  private vertex(cell: number, x: number, y: number, z: number, face: number): number {
    let h = Math.imul(cell, 0x9e3779b1) & this.mask
    let id: number
    for (;;) {
      const k = this.keys[h]!
      if (k === cell) {
        id = this.ids[h]!
        break
      }
      if (k === -1) {
        id = this.insert(h, cell)
        break
      }
      h = (h + 1) & this.mask
    }
    this.onFace[id] = this.onFace[id]! | face
    const s = this.sum
    s[3 * id] = s[3 * id]! + x
    s[3 * id + 1] = s[3 * id + 1]! + y
    s[3 * id + 2] = s[3 * id + 2]! + z
    this.count[id] = this.count[id]! + 1
    return id
  }

  private insert(h: number, cell: number): number {
    const id = this.n++
    this.keys[h] = cell
    this.ids[h] = id
    if (id >= this.count.length) {
      const grow = <A extends Float64Array | Uint8Array>(a: A, size: number): A => {
        const b = new (a.constructor as new (n: number) => A)(size)
        b.set(a)
        return b
      }
      this.sum = grow(this.sum, 6 * this.count.length)
      this.onFace = grow(this.onFace, 2 * this.count.length)
      this.count = grow(this.count, 2 * this.count.length)
    }
    // at half full, the table doubles
    if (2 * this.n > this.mask) this.rehash()
    return id
  }

  private rehash(): void {
    const keys = this.keys
    const ids = this.ids
    const size = 2 * keys.length
    this.keys = new Int32Array(size).fill(-1)
    this.ids = new Int32Array(size)
    this.mask = size - 1
    for (let s = 0; s < keys.length; s++) {
      const k = keys[s]!
      if (k === -1) continue
      let h = Math.imul(k, 0x9e3779b1) & this.mask
      while (this.keys[h] !== -1) h = (h + 1) & this.mask
      this.keys[h] = k
      this.ids[h] = ids[s]!
    }
  }
}

/** The Z family's rays as node runs (a node inside where its ray holds material at its height). */
function zRuns(q: StockQuery, nx: number, ny: number, nz: number): ZRuns {
  const c = q.cell
  const start = new Int32Array(nx * ny + 1)
  const runs = new Grow(4 * nx * ny)
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const r = j * nx + i
      start[r] = runs.n / 4
      let open = false
      for (const [e0, e1] of q.intervals('z', i, j)) {
        const k0 = Math.max(0, Math.ceil(e0 / c - 0.5))
        const k1 = Math.min(nz, Math.floor(e1 / c - 0.5) + 1)
        if (k0 >= k1) continue
        // a gap with no node between two intervals joins them
        if (open && runs.a[runs.n - 3] === k0) {
          runs.a[runs.n - 3] = k1
          runs.a[runs.n - 1] = e1
          continue
        }
        runs.push(k0)
        runs.push(k1)
        runs.push(e0)
        runs.push(e1)
        open = true
      }
    }
  start[nx * ny] = runs.n / 4
  return { start, runs: runs.a }
}

/** Calls `each(k, lowIn)` for every node k held by exactly one of rays a and b (outside: none). */
function differ(
  z: ZRuns,
  nx: number,
  ny: number,
  ai: number,
  aj: number,
  bi: number,
  bj: number,
  each: (k: number, lowIn: boolean) => void,
): void {
  const range = (i: number, j: number): [number, number] => {
    if (i < 0 || j < 0 || i >= nx || j >= ny) return [0, 0]
    const r = j * nx + i
    return [z.start[r]!, z.start[r + 1]!]
  }
  const [a0, a1] = range(ai, aj)
  const [b0, b1] = range(bi, bj)
  minus(z.runs, a0, a1, b0, b1, (k) => each(k, true))
  minus(z.runs, b0, b1, a0, a1, (k) => each(k, false))
}

/** Every node of runs [a0, a1) not in runs [b0, b1) (both ascending). */
function minus(
  runs: Float64Array,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  each: (k: number) => void,
): void {
  let b = b0
  for (let a = a0; a < a1; a++) {
    let k = runs[4 * a]!
    const end = runs[4 * a + 1]!
    while (k < end) {
      while (b < b1 && runs[4 * b + 1]! <= k) b++
      const bs = b < b1 ? runs[4 * b]! : Infinity
      const stop = Math.min(end, bs)
      for (; k < stop; k++) each(k)
      if (k < end) k = Math.min(end, runs[4 * b + 1]!)
    }
  }
}

/** A cross family read once, flat (undefined where the model has none). */
function flat(q: StockQuery, axis: RayAxis): Flat | undefined {
  const f = q.families.find((g) => g.axis === axis)
  if (f === undefined) return undefined
  const start = new Int32Array(f.nu * f.nv + 1)
  const parts: (readonly Interval[])[] = []
  let n = 0
  for (let j = 0; j < f.nv; j++)
    for (let i = 0; i < f.nu; i++) {
      const ivs = q.intervals(axis, i, j)
      start[j * f.nu + i] = n
      parts.push(ivs)
      n += 2 * ivs.length
    }
  start[f.nu * f.nv] = n
  const data = new Float32Array(n)
  let at = 0
  for (const ivs of parts)
    for (const [e0, e1] of ivs) {
      data[at++] = e0
      data[at++] = e1
    }
  return { nu: f.nu, nv: f.nv, start, data }
}

/**
 * Where ray (i, j) of a cross family leaves (`lowIn`) or enters material between `lo` and
 * `lo + c`: the end of that kind in the span (the one nearest its middle); NaN where none.
 */
function crossing(
  f: Flat | undefined,
  i: number,
  j: number,
  lo: number,
  c: number,
  lowIn: boolean,
): number {
  if (f === undefined || i < 0 || j < 0 || i >= f.nu || j >= f.nv) return NaN
  const r = j * f.nu + i
  const mid = lo + c / 2
  let best = NaN
  for (let t = f.start[r]! + (lowIn ? 1 : 0); t < f.start[r + 1]!; t += 2) {
    const e = f.data[t]!
    if (e < lo - 1e-6 || e > lo + c + 1e-6) continue
    if (Number.isNaN(best) || Math.abs(e - mid) < Math.abs(best - mid)) best = e
  }
  return Number.isNaN(best) ? NaN : Math.min(lo + c, Math.max(lo, best))
}

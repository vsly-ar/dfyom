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
 *
 * Flat floors and faces and straight vertical walls (most of an axis setup's surface) are drawn
 * whole: rectangles of flat Z quads as a fan, runs of straight X or Y quads as one strip, their
 * inner vertices never made; the drawn surface is the same (each merged piece is one plane), still
 * closed, with no T-junction.
 * Doc: docs/architecture/stock-model.md#sm-10f-implemented, #mesh-weight-sm-10g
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
  /** Flat rectangles and wall strips drawn whole instead of quad by quad. */
  merged: number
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
  const e = new Edges(z.runs.length + 1024)
  let exact = 0

  // Z edges: each run's two ends, at node boundary k (between nodes k − 1 and k)
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const r = j * nx + i
      for (let t = z.start[r]!; t < z.start[r + 1]!; t++) {
        e.push(2, i, j, z.runs[4 * t]!, false, z.runs[4 * t + 2]!)
        e.push(2, i, j, z.runs[4 * t + 1]!, true, z.runs[4 * t + 3]!)
      }
    }
  const zEdges = e.n

  // X edges: between Z rays (i, j) and (i + 1, j), where one holds node k and the other not
  const nodes = new Scratch()
  for (let j = 0; j < ny; j++)
    for (let i = -1; i < nx; i++) {
      const lo = (i + 0.5) * c
      const n = differ(z, nx, ny, i, j, i + 1, j, nodes)
      for (let s = 0; s < n; s++) {
        const k = nodes.a[s]! >> 1
        const lowIn = (nodes.a[s]! & 1) === 1
        let x = crossing(fx, j, k, lo, c, lowIn)
        if (Number.isNaN(x)) x = lo + c / 2
        else exact++
        e.push(0, i, j, k, lowIn, x)
      }
    }

  // Y edges: between Z rays (i, j) and (i, j + 1)
  for (let j = -1; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const lo = (j + 0.5) * c
      const n = differ(z, nx, ny, i, j, i, j + 1, nodes)
      for (let s = 0; s < n; s++) {
        const k = nodes.a[s]! >> 1
        const lowIn = (nodes.a[s]! & 1) === 1
        let y = crossing(fy, k, i, lo, c, lowIn)
        if (Number.isNaN(y)) y = lo + c / 2
        else exact++
        e.push(1, i, j, k, lowIn, y)
      }
    }

  // the quads, layer by layer (two cell layers live at a time); flat Z rectangles and straight
  // walls whole
  const walls = new Walls(e, zEdges, nx, ny, nz)
  const b = new Builder(nx, ny, nz, c, L, W, T, e.n, walls)
  b.build(e)

  // the vertices: their crossings' mean, on a stock face where a crossing of the cell lies on it
  const nv = b.n
  const positions = new Float32Array(3 * nv)
  for (let v = 0; v < nv; v++) {
    const n = b.count[v]!
    const f = b.onFace[v]!
    positions[3 * v] = f & 1 ? 0 : f & 2 ? L : Math.min(L, Math.max(0, b.sum[3 * v]! / n))
    positions[3 * v + 1] = f & 4 ? 0 : f & 8 ? W : Math.min(W, Math.max(0, b.sum[3 * v + 1]! / n))
    positions[3 * v + 2] =
      (f & 16 ? 0 : f & 32 ? T : Math.min(T, Math.max(0, b.sum[3 * v + 2]! / n))) - T
  }
  const mesh = assemble(b, positions)
  if (stats !== undefined) {
    stats.vertices = mesh.positions.length / 3
    stats.triangles = mesh.indices.length / 3
    stats.exact = exact
    stats.edges = e.n
    stats.merged = mesh.merged
  }
  return { positions: mesh.positions, indices: mesh.indices }
}

/** The crossing edges: axis, ray (i, j), node or boundary k, outward along +axis, where. */
class Edges {
  n = 0
  meta: Uint8Array
  i: Int32Array
  j: Int32Array
  k: Int32Array
  at: Float64Array
  constructor(size: number) {
    this.meta = new Uint8Array(size)
    this.i = new Int32Array(size)
    this.j = new Int32Array(size)
    this.k = new Int32Array(size)
    this.at = new Float64Array(size)
  }
  push(a: number, i: number, j: number, k: number, up: boolean, at: number): void {
    if (this.n === this.meta.length) {
      const size = 2 * this.n
      this.meta = grow(this.meta, size)
      this.i = grow(this.i, size)
      this.j = grow(this.j, size)
      this.k = grow(this.k, size)
      this.at = grow(this.at, size)
    }
    const n = this.n++
    this.meta[n] = a | (up ? 4 : 0)
    this.i[n] = i
    this.j[n] = j
    this.k[n] = k
    this.at[n] = at
  }
}

type Typed = Float64Array | Float32Array | Int32Array | Uint32Array | Uint8Array

/** A typed array grown to `size`, its contents kept. */
function grow<A extends Typed>(a: A, size: number): A {
  const b = new (a.constructor as new (n: number) => A)(size)
  b.set(a)
  return b
}

/** A growable int list. */
class Scratch {
  a = new Int32Array(256)
  n = 0
  push(n: number, x: number): void {
    if (n === this.a.length) this.a = grow(this.a, 2 * n)
    this.a[n] = x
  }
  add(x: number): void {
    this.push(this.n, x)
    this.n++
  }
}

/**
 * Where the walls run straight up (bits per column cell and node boundary): a **break** at
 * boundary k of column cell C where its crossings change between nodes k − 1 and k (a Z crossing
 * on one of its four rays, an X or Y run on one of its four sides starting or ending, or its
 * crossing moving). Without breaks at k and k + 1, cell layers k − 1 and k of C have their
 * vertices one above the other; a vertex with no break at its boundaries m … m + 2, nor in the
 * four columns beside it, lies on a straight vertical line between its neighbours above and
 * below, and every quad about it is a flat vertical rectangle: it is not needed (`gone`).
 */
class Walls {
  /** Columns with a margin of two: cell (ci, cj) at (cj + 2)·NXm + ci + 2. */
  readonly NXm: number
  /** 32-bit words per column; bit p is boundary p − 1. */
  readonly words: number
  readonly breaks: Uint32Array
  readonly gone: Uint32Array

  constructor(e: Edges, zEdges: number, nx: number, ny: number, nz: number) {
    const NXm = (this.NXm = nx + 3)
    const cols = NXm * (ny + 3)
    const words = (this.words = (nz + 4 + 31) >>> 5)
    const B = (this.breaks = new Uint32Array(cols * words))
    const mark = (ci: number, cj: number, k: number) => {
      const p = k + 1
      B[((cj + 2) * NXm + ci + 2) * words + (p >>> 5)]! |= 1 << (p & 31)
    }
    for (let t = 0; t < zEdges; t++) {
      const i = e.i[t]!
      const j = e.j[t]!
      const k = e.k[t]!
      mark(i - 1, j - 1, k)
      mark(i, j - 1, k)
      mark(i - 1, j, k)
      mark(i, j, k)
    }
    // the X and Y runs: listed upward per edge, one way at a time
    const sides = (t: number, k: number) => {
      const i = e.i[t]!
      const j = e.j[t]!
      if ((e.meta[t]! & 3) === 0) mark(i, j - 1, k)
      else mark(i - 1, j, k)
      mark(i, j, k)
    }
    for (let t = zEdges; t < e.n; t++) {
      const on =
        t > zEdges &&
        e.meta[t] === e.meta[t - 1] &&
        e.i[t] === e.i[t - 1] &&
        e.j[t] === e.j[t - 1] &&
        e.k[t] === e.k[t - 1]! + 1 &&
        e.at[t] === e.at[t - 1]
      if (on) continue
      sides(t, e.k[t]!)
      if (t > zEdges) sides(t - 1, e.k[t - 1]! + 1)
    }
    if (e.n > zEdges) sides(e.n - 1, e.k[e.n - 1]! + 1)
    // three boundaries from p on: p, p + 1, p + 2
    const three = new Uint32Array(cols * words)
    for (let col = 0; col < cols; col++)
      for (let w = 0; w < words; w++) {
        const b0 = B[col * words + w]!
        const b1 = w + 1 < words ? B[col * words + w + 1]! : 0
        three[col * words + w] = b0 | (b0 >>> 1) | (b1 << 31) | (b0 >>> 2) | (b1 << 30)
      }
    const G = (this.gone = new Uint32Array(cols * words))
    for (let cj = -1; cj < ny; cj++)
      for (let ci = -1; ci < nx; ci++) {
        const col = (cj + 2) * NXm + ci + 2
        for (let w = 0; w < words; w++) {
          const at = col * words + w
          G[at] = ~(
            three[at]! |
            three[at - words]! |
            three[at + words]! |
            three[at - NXm * words]! |
            three[at + NXm * words]!
          )
        }
      }
  }
}

/**
 * The mesh being built: the cells' vertices (their crossings' sums) and one quad per crossing
 * edge, but for flat Z rectangles and straight walls. The edges go by node layer, so only two
 * cell layers are live: each a dense slice from the cell to its vertex, an entry valid when its
 * vertex is no older than the layer's first use.
 *
 * A Z quad is flat when the 3 × 3 rays about it end at its boundary the same way at the same
 * height: its four cells then hold only these Z crossings, their vertices lie on that plane at
 * the cells' centres and only these quads use them. Rectangles of flat quads (greedy: a row, then
 * rows while whole) are drawn as a fan about their centre through every vertex on their border
 * (so the neighbours' edges still meet: closed, no T-junction); the cells inside get no vertex.
 *
 * An X or Y quad is straight when neither of its columns breaks at its node nor the one above
 * (`Walls`): it is a vertical rectangle. Runs of straight quads up one edge are one rectangle,
 * drawn as a zig-zag between the vertices kept on its two sides; the vertices gone are never made.
 */
class Builder {
  n = 0
  sum: Float64Array
  count: Uint8Array
  /** Per vertex: which stock faces a crossing of its cell lies on (bits x0 xL y0 yW z0 zT). */
  onFace: Uint8Array
  readonly tris: Uint32Array
  nq = 0
  /** The flat rectangles: per rectangle its border's length, outward, then the border's vertices. */
  readonly fans = new Scratch()
  rects = 0
  /** The wall strips: per strip its edge's meta; per kept vertex its strip, side (P 0, Q 1). */
  readonly stripMeta = new Scratch()
  readonly stripOf = new Scratch()
  readonly stripV = new Scratch()
  private readonly slices: [Int32Array, Int32Array]
  /** Per cell layer + 1: the first vertex that layer's slice may hold. */
  private readonly from: Int32Array
  private readonly NX: number
  /** Per Z ray, for the step: its end (stamp, outward) and where; flat; in a rectangle. */
  private readonly zStamp: Int32Array
  private readonly zAt: Float64Array
  private readonly flatStamp: Int32Array
  private readonly usedStamp: Int32Array
  /** Per X and Y edge: its open strip and the node of its last quad. */
  private readonly openStrip: Int32Array
  private readonly openLast: Int32Array

  constructor(
    private readonly nx: number,
    private readonly ny: number,
    private readonly nz: number,
    private readonly c: number,
    private readonly L: number,
    private readonly W: number,
    private readonly T: number,
    edges: number,
    private readonly walls: Walls,
  ) {
    this.NX = nx + 1
    const size = this.NX * (ny + 1)
    this.slices = [new Int32Array(size).fill(-1), new Int32Array(size).fill(-1)]
    this.from = new Int32Array(nz + 2)
    const nv = (edges >> 1) + 1024
    this.sum = new Float64Array(3 * nv)
    this.count = new Uint8Array(nv)
    this.onFace = new Uint8Array(nv)
    this.tris = new Uint32Array(6 * edges)
    this.zStamp = new Int32Array(nx * ny)
    this.zAt = new Float64Array(nx * ny)
    this.flatStamp = new Int32Array(nx * ny)
    this.usedStamp = new Int32Array(nx * ny)
    const sides = (nx + 1) * ny + nx * (ny + 1)
    this.openStrip = new Int32Array(sides)
    this.openLast = new Int32Array(sides).fill(-9)
  }

  /** Every edge's quad, by layer: Z edges at boundary k and X, Y edges at node k in step k. */
  build(e: Edges): void {
    const steps = this.nz + 1
    const head = new Int32Array(steps + 1)
    for (let t = 0; t < e.n; t++) head[e.k[t]! + 1]!++
    for (let s = 0; s < steps; s++) head[s + 1]! += head[s]!
    const order = new Int32Array(e.n)
    const fill = head.slice(0, steps)
    for (let t = 0; t < e.n; t++) order[fill[e.k[t]!]!++] = t
    const { c, nx, NX } = this
    const { NXm, words, breaks: B, gone: G } = this.walls
    // column cell (ci, cj): its breaks' (and gone bits') first word
    const colOf = (ci: number, cj: number) => ((cj + 2) * NXm + ci + 2) * words
    const bit = (A: Uint32Array, col: number, p: number) => (A[col + (p >>> 5)]! >>> (p & 31)) & 1
    for (let s = 0; s < steps; s++) {
      // cell layer s is first used now (layer −1 at step 0, from vertex 0)
      this.from[s + 1] = this.n
      this.flats(e, order, head[s]!, head[s + 1]!, s)
      const stamp = s + 1
      // cell layers s − 1 (lo) and s (hi): their slices and first vertices
      const lo = s & 1 ? this.slices[1] : this.slices[0]
      const hi = s & 1 ? this.slices[0] : this.slices[1]
      const fLo = this.from[s]!
      const fHi = this.from[s + 1]!
      for (let o = head[s]!; o < head[s + 1]!; o++) {
        const t = order[o]!
        const m = e.meta[t]!
        const a = m & 3
        const i = e.i[t]!
        const j = e.j[t]!
        if (a === 2 && this.usedStamp[j * nx + i] === stamp) continue
        const up = m >> 2 === 1
        const at = e.at[t]!
        const size = a === 0 ? this.L : a === 1 ? this.W : this.T
        const face =
          Math.abs(at) < FACE_EPS ? 1 << (2 * a) : Math.abs(at - size) < FACE_EPS ? 2 << (2 * a) : 0
        let v0: number, v1: number, v2: number, v3: number
        if (a === 2) {
          // cells (x, y) about the edge: (−1, −1), (0, −1), (0, 0), (−1, 0), all in layer s − 1
          const x = (i + 0.5) * c
          const y = (j + 0.5) * c
          const r0 = j * NX + i
          v0 = this.at(lo, fLo, r0, x, y, at, face)
          v1 = this.at(lo, fLo, r0 + 1, x, y, at, face)
          v2 = this.at(lo, fLo, r0 + NX + 1, x, y, at, face)
          v3 = this.at(lo, fLo, r0 + NX, x, y, at, face)
        } else {
          // X: P (i, j − 1), Q (i, j); cells (y, z) about the edge (−1, −1), (0, −1), (0, 0),
          // (−1, 0) are P lower, Q lower, Q upper, P upper. Y: P (i − 1, j), Q (i, j); cells
          // (z, x) are P lower, P upper, Q upper, Q lower
          const pc = a === 0 ? colOf(i, j - 1) : colOf(i - 1, j)
          const qc = colOf(i, j)
          const straight =
            (bit(B, pc, s + 1) | bit(B, pc, s + 2) | bit(B, qc, s + 1) | bit(B, qc, s + 2)) === 0
          const x = a === 0 ? at : (i + 0.5) * c
          const y = a === 0 ? (j + 0.5) * c : at
          const zz = (s + 0.5) * c
          const pi = a === 0 ? j * NX + i + 1 : (j + 1) * NX + i
          const qi = (j + 1) * NX + i + 1
          if (straight) {
            // the vertices below (layer s − 1) and above (layer s); gone ones not made
            const pl = bit(G, pc, s) ? -1 : this.at(lo, fLo, pi, x, y, zz, face)
            const ql = bit(G, qc, s) ? -1 : this.at(lo, fLo, qi, x, y, zz, face)
            const pu = bit(G, pc, s + 1) ? -1 : this.at(hi, fHi, pi, x, y, zz, face)
            const qu = bit(G, qc, s + 1) ? -1 : this.at(hi, fHi, qi, x, y, zz, face)
            const edge = a === 0 ? j * (nx + 1) + i + 1 : (nx + 1) * this.ny + (j + 1) * nx + i
            let strip: number
            if (this.openLast[edge] === s - 1) strip = this.openStrip[edge]!
            else {
              strip = this.stripMeta.n
              this.stripMeta.add(m)
              this.openStrip[edge] = strip
              this.kept(strip, 0, pl)
              this.kept(strip, 1, ql)
            }
            this.openLast[edge] = s
            if (pu >= 0) this.kept(strip, 0, pu)
            if (qu >= 0) this.kept(strip, 1, qu)
            continue
          }
          const pl = this.at(lo, fLo, pi, x, y, zz, face)
          const ql = this.at(lo, fLo, qi, x, y, zz, face)
          const pu = this.at(hi, fHi, pi, x, y, zz, face)
          const qu = this.at(hi, fHi, qi, x, y, zz, face)
          v0 = pl
          if (a === 0) {
            v1 = ql
            v2 = qu
            v3 = pu
          } else {
            v1 = pu
            v2 = qu
            v3 = ql
          }
        }
        const tr = this.tris
        const k = 6 * this.nq++
        tr[k] = v0
        tr[k + 3] = v0
        if (up) {
          tr[k + 1] = v1
          tr[k + 2] = v2
          tr[k + 4] = v2
          tr[k + 5] = v3
        } else {
          tr[k + 1] = v2
          tr[k + 2] = v1
          tr[k + 4] = v3
          tr[k + 5] = v2
        }
      }
    }
  }

  /** A kept vertex of strip `strip`'s side (P 0, Q 1), upward. */
  private kept(strip: number, side: number, v: number): void {
    this.stripOf.add(2 * strip + side)
    this.stripV.add(v)
  }

  /** Step s's flat Z rectangles: found, their border's vertices made, their fans kept. */
  private flats(e: Edges, order: Int32Array, o0: number, o1: number, s: number): void {
    const { nx, ny, zStamp, zAt, flatStamp, usedStamp } = this
    const stamp = s + 1
    // the step's Z edges come first in its bucket, row by row; per ray: 2·stamp + outward, where
    let o = o0
    for (; o < o1 && (e.meta[order[o]!]! & 3) === 2; o++) {
      const t = order[o]!
      const r = e.j[t]! * nx + e.i[t]!
      zStamp[r] = 2 * stamp + (e.meta[t]! >> 2)
      zAt[r] = e.at[t]!
    }
    const oz = o
    if (oz - o0 < 9) return
    for (o = o0; o < oz; o++) {
      const t = order[o]!
      const i = e.i[t]!
      const j = e.j[t]!
      if (i < 1 || j < 1 || i > nx - 2 || j > ny - 2) continue
      const r = j * nx + i
      const m = zStamp[r]!
      const at = zAt[r]!
      let ok = true
      for (let d = r - nx - 1; ok && d <= r + nx - 1; d += nx)
        ok =
          zStamp[d] === m &&
          zStamp[d + 1] === m &&
          zStamp[d + 2] === m &&
          zAt[d] === at &&
          zAt[d + 1] === at &&
          zAt[d + 2] === at
      if (ok) flatStamp[r] = stamp
    }
    const free = (r: number) => flatStamp[r] === stamp && usedStamp[r] !== stamp
    for (o = o0; o < oz; o++) {
      const t = order[o]!
      const i0 = e.i[t]!
      const j0 = e.j[t]!
      const r0 = j0 * nx + i0
      if (!free(r0)) continue
      let w = 1
      while (free(r0 + w)) w++
      // a single column never pays (its fan is no smaller); nor does the rest of this row
      if (w === 1) continue
      let h = 1
      rows: for (;;) {
        const rr = r0 + h * nx
        for (let x = 0; x < w; x++) if (!free(rr + x)) break rows
        h++
      }
      if (w * h <= w + h) {
        // the row's next w − 1 edges follow in the bucket: not started again
        o += w - 1
        continue
      }
      for (let y = 0; y < h; y++) usedStamp.fill(stamp, r0 + y * nx, r0 + y * nx + w)
      this.rect(e.meta[t]!, e.at[t]!, i0, j0, i0 + w - 1, j0 + h - 1, s)
    }
  }

  /** A flat rectangle of rays [i0, i1] × [j0, j1] ending at boundary s: its border and fan. */
  private rect(
    m: number,
    at: number,
    i0: number,
    j0: number,
    i1: number,
    j1: number,
    s: number,
  ): void {
    const c = this.c
    const face = Math.abs(at) < FACE_EPS ? 16 : Math.abs(at - this.T) < FACE_EPS ? 32 : 0
    // the border cells take the crossings of the rectangle's quads about them
    const add = (ci: number, cj: number) => {
      for (let dj = 0; dj < 2; dj++)
        for (let di = 0; di < 2; di++) {
          const i = ci + di
          const j = cj + dj
          if (i < i0 || i > i1 || j < j0 || j > j1) continue
          this.vertex(ci, cj, s - 1, (i + 0.5) * c, (j + 0.5) * c, at, face)
        }
    }
    const fans = this.fans
    const begin = fans.n
    fans.add(0)
    fans.add(m >> 2)
    const id = (ci: number, cj: number) => {
      add(ci, cj)
      fans.add(this.cell(ci, cj, s - 1))
    }
    // counter-clockwise seen from +z: bottom, right, top, left
    for (let ci = i0 - 1; ci <= i1; ci++) id(ci, j0 - 1)
    for (let cj = j0; cj <= j1; cj++) id(i1, cj)
    for (let ci = i1 - 1; ci >= i0 - 1; ci--) id(ci, j1)
    for (let cj = j1 - 1; cj >= j0; cj--) id(i0 - 1, cj)
    fans.a[begin] = fans.n - begin - 2
    this.rects++
  }

  /** Cell (ci, cj, ck)'s vertex, made. */
  private cell(ci: number, cj: number, ck: number): number {
    const slice = (ck + 1) & 1 ? this.slices[1] : this.slices[0]
    return slice[(cj + 1) * this.NX + ci + 1]!
  }

  /** Cell (ci, cj, ck)'s vertex, a crossing at (x, y, z) added. */
  private vertex(
    ci: number,
    cj: number,
    ck: number,
    x: number,
    y: number,
    z: number,
    face: number,
  ): number {
    const slice = (ck + 1) & 1 ? this.slices[1] : this.slices[0]
    return this.at(slice, this.from[ck + 1]!, (cj + 1) * this.NX + ci + 1, x, y, z, face)
  }

  /** The vertex at `idx` of a layer's slice (valid from vertex `from`), a crossing added. */
  private at(
    slice: Int32Array,
    from: number,
    idx: number,
    x: number,
    y: number,
    z: number,
    face: number,
  ): number {
    let id = slice[idx]!
    if (id < from) {
      id = this.n++
      slice[idx] = id
      if (id >= this.count.length) this.grow(2 * this.count.length)
    }
    this.onFace[id]! |= face
    const s = this.sum
    s[3 * id] = s[3 * id]! + x
    s[3 * id + 1] = s[3 * id + 1]! + y
    s[3 * id + 2] = s[3 * id + 2]! + z
    this.count[id]!++
    return id
  }

  private grow(size: number): void {
    this.sum = grow(this.sum, 3 * size)
    this.count = grow(this.count, size)
    this.onFace = grow(this.onFace, size)
  }
}

/**
 * The triangles: the quads, the flat rectangles' fans (about a centre made for each) and the wall
 * strips (a zig-zag up their two sides, oriented as the edge's quads).
 */
function assemble(
  b: Builder,
  positions: Float32Array,
): { positions: Float32Array; indices: Uint32Array; merged: number } {
  const nq = b.nq
  const nv = b.n
  const F = b.fans.a
  let rectTris = 0
  for (let f = 0; f < b.fans.n; f += 2 + F[f]!) rectTris += F[f]!
  // the strips' kept vertices by strip and side, upward (a stable counting sort)
  const strips = b.stripMeta.n
  const kept = b.stripOf.n
  const head = new Int32Array(2 * strips + 1)
  for (let x = 0; x < kept; x++) head[b.stripOf.a[x]! + 1]!++
  for (let x = 0; x < 2 * strips; x++) head[x + 1]! += head[x]!
  const fill = head.slice(0, 2 * strips)
  const chain = new Int32Array(kept)
  for (let x = 0; x < kept; x++) chain[fill[b.stripOf.a[x]!]!++] = b.stripV.a[x]!
  const stripTris = kept - 2 * strips

  const out = new Float32Array(3 * (nv + b.rects))
  out.set(positions.subarray(0, 3 * nv))
  const indices = new Uint32Array(6 * nq + 3 * (rectTris + stripTris))
  indices.set(b.tris.subarray(0, 6 * nq))
  let k = 6 * nq
  // the fans: the centre halfway between the border's first corner and the opposite one
  for (let f = 0, r = 0; f < b.fans.n; r++) {
    const n = F[f]!
    const up = F[f + 1] === 1
    const p = f + 2
    // the border starts at the bottom-left corner; the top-right is half way round
    const a = F[p]!
    const cc = F[p + n / 2]!
    const centre = nv + r
    for (let x = 0; x < 3; x++) out[3 * centre + x] = (out[3 * a + x]! + out[3 * cc + x]!) / 2
    for (let s = 0; s < n; s++) {
      const v0 = F[p + s]!
      const v1 = F[p + ((s + 1) % n)]!
      indices[k++] = centre
      indices[k++] = up ? v0 : v1
      indices[k++] = up ? v1 : v0
    }
    f = p + n
  }
  // the strips: X outward +x draws P lower, Q lower, Q upper as its quads do; Y outward +y the
  // other way round
  for (let s = 0; s < strips; s++) {
    const m = b.stripMeta.a[s]!
    const flip = (m & 3) === 0 ? (m & 4) === 0 : (m & 4) !== 0
    const p0 = head[2 * s]!
    const nP = head[2 * s + 1]! - p0
    const q0 = head[2 * s + 1]!
    const nQ = head[2 * s + 2]! - q0
    let i = 0
    let j = 0
    while (i < nP - 1 || j < nQ - 1) {
      // advance the side whose next vertex is lower
      const pz = i < nP - 1 ? out[3 * chain[p0 + i + 1]! + 2]! : Infinity
      const qz = j < nQ - 1 ? out[3 * chain[q0 + j + 1]! + 2]! : Infinity
      const u = chain[p0 + i]!
      const v = chain[q0 + j]!
      const w = qz <= pz ? chain[q0 + ++j]! : chain[p0 + ++i]!
      indices[k++] = u
      indices[k++] = flip ? w : v
      indices[k++] = flip ? v : w
    }
  }
  return { positions: out, indices, merged: b.rects + strips }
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

/**
 * The nodes held by exactly one of rays a and b (outside the stock: none) into `out`: `2k + 1`
 * where a holds node k (the edge's low side in), `2k` where b does; returns their number.
 */
function differ(
  z: ZRuns,
  nx: number,
  ny: number,
  ai: number,
  aj: number,
  bi: number,
  bj: number,
  out: Scratch,
): number {
  let a0 = 0
  let a1 = 0
  let b0 = 0
  let b1 = 0
  if (ai >= 0 && aj >= 0 && ai < nx && aj < ny) {
    a0 = z.start[aj * nx + ai]!
    a1 = z.start[aj * nx + ai + 1]!
  }
  if (bi >= 0 && bj >= 0 && bi < nx && bj < ny) {
    b0 = z.start[bj * nx + bi]!
    b1 = z.start[bj * nx + bi + 1]!
  }
  const n = minus(z.runs, a0, a1, b0, b1, 1, out, 0)
  return minus(z.runs, b0, b1, a0, a1, 0, out, n)
}

/** Every node of runs [a0, a1) not in runs [b0, b1) (both ascending) into `out` from `n`. */
function minus(
  runs: Float64Array,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  tag: number,
  out: Scratch,
  n: number,
): number {
  let b = b0
  for (let a = a0; a < a1; a++) {
    let k = runs[4 * a]!
    const end = runs[4 * a + 1]!
    while (k < end) {
      while (b < b1 && runs[4 * b + 1]! <= k) b++
      const bs = b < b1 ? runs[4 * b]! : Infinity
      const stop = Math.min(end, bs)
      for (; k < stop; k++) out.push(n++, 2 * k + tag)
      if (k < end) k = Math.min(end, runs[4 * b + 1]!)
    }
  }
  return n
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

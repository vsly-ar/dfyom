/**
 * The tri-dexel truth (stock model SM-6): the material as intervals along three families of rays
 * in the stock frame, Z (the Z-dexel kernel of SM-5, `ZDexel`), X and Y (`SideFamily`). A move
 * of any face setup (±x, ±y, ±z) is an ordinary 3-axis move in its face frame: it lowers its own
 * family's surface on that face (`CutGrid`, the exact per-ray kernel) and cuts the two families
 * across its tool axis (`crossSweep`). Each family alone describes the solid; walls stand exactly
 * on the rays across them, floors on the rays along the tool axis.
 *
 * Across a move, a ray is cut only up to the highest surface its own face's family leaves over
 * the move's footprint (dilated by a cell): no material lies above it but a feature thinner than a
 * cell between that family's rays, which stays (the safe side). A model with only the Z family
 * (`families: 'z'`, every plan without a side setup) is the SM-5 kernel, its numbers unchanged.
 *
 * SM-10a: a move from any other rigid frame (a tilted setup) is resampled into the families
 * through a grid in its frame (`frame-sweep.ts`); the reads answer in any frame and direction.
 * Doc: docs/architecture/stock-model.md#the-tri-dexel-sm-6, #the-stock-truth-in-any-frame-sm-10a
 *
 * Pure, headless.
 */
import { isBar } from '../geometry/stock-shape'
import { Ok, type AppResult } from '../../shared/result'
import { DIRECTIONS, type Direction } from '../geometry/face'
import type { Move, Vec3 } from '../toolpath/model'
import type { CutGrid } from '../toolpath/simulate'
import type { ToolProfile } from '../toolpath/tool-profile'
import {
  CROSS_AXES,
  crossLayout,
  CrossBatch,
  crossSweep,
  directionAxis,
  faceAxes,
  feedPieces,
  piecesBounds,
  type CrossTarget,
  type FrameAxes,
  type LineTops,
  type Piece,
} from './cross-sweep'
import {
  alignedSource,
  frameHeightField,
  materialOnLine,
  FrameGrid,
  type FrameSource,
  type FrameSweepStats,
  type FrameTarget,
} from './frame-sweep'
import { isRigid, rigidFrame } from './frames'
import {
  faceSetupFrame,
  sameFrame,
  type HeightField,
  type HeightFieldOptions,
  type Interval,
  type RayAxis,
  type RayFamily,
  type SetupFrame,
  type SnapshotKey,
  type StockBox,
  type StockModel,
  type StockSnapshot,
} from './query'
import { SideFamily, type SideFamilySnapshot } from './side-family'
import { ZDexel, type ZDexelSnapshot, type ZFaceMap, type ZStamp } from './z-dexel'

/** The families a model holds: Z alone (SM-5), or all three (SM-6). */
export type Families = 'z' | 'xyz'

/** The tri-dexel's state at an operation boundary. */
export interface TriDexelSnapshot extends StockSnapshot {
  readonly families: Families
  readonly z: ZDexelSnapshot
  readonly x: SideFamilySnapshot | undefined
  readonly y: SideFamilySnapshot | undefined
}

const AXES: readonly RayAxis[] = ['x', 'y', 'z']

/** The Z family's carve as a cross target (stock z along its rays). */
class ZTarget implements CrossTarget, FrameTarget {
  readonly axis = 'z' as const
  constructor(readonly z: ZDexel) {}
  get size(): number {
    return this.z.stock.thickness
  }
  get nu(): number {
    return this.z.nu
  }
  get nv(): number {
    return this.z.nv
  }
  remove(i: number, j: number, lo: number, hi: number): void {
    this.z.remove(i, j, lo, hi)
  }
  removeAt(k: number, lo: number, hi: number): void {
    this.z.removeAt(k, lo, hi)
  }
}

export class TriDexel implements StockModel {
  readonly z: ZDexel
  readonly x: SideFamily | undefined
  readonly y: SideFamily | undefined
  readonly families: readonly RayFamily[]
  readonly kind: Families
  private readonly zTarget: ZTarget
  private readonly axesOf = new Map<Direction, FrameAxes>()
  private readonly frames = new Map<Direction, SetupFrame>()
  /** Per family across a sweep: its cuts, gathered (SM-6b). */
  private readonly batches = new Map<RayAxis, CrossBatch>()
  /** Scratch for a move's pieces. */
  private readonly pieces: Piece[] = []
  /** The last tilted frame's grid (SM-10a), its cuts carried by `flush`. */
  private frameGrid: FrameGrid | undefined

  constructor(
    readonly stock: StockBox,
    readonly cell: number,
    opts: { readonly families?: Families; readonly key?: SnapshotKey } = {},
  ) {
    this.kind = opts.families ?? 'z'
    this.z = new ZDexel(stock, cell, opts.key === undefined ? {} : { key: opts.key })
    this.zTarget = new ZTarget(this.z)
    if (this.kind === 'xyz') {
      this.x = new SideFamily('x', stock, cell)
      this.y = new SideFamily('y', stock, cell)
    }
    this.families = [
      ...this.z.families,
      ...[this.x, this.y]
        .filter((f) => f !== undefined)
        .map((f) => ({ axis: f.axis, cell, nu: f.nu, nv: f.nv })),
    ]
    for (const d of DIRECTIONS) {
      this.frames.set(d, faceSetupFrame(d, stock))
      this.axesOf.set(d, faceAxes(d, stock))
    }
  }

  get key(): SnapshotKey | undefined {
    return this.z.key
  }

  set key(k: SnapshotKey | undefined) {
    this.z.key = k
  }

  /** A model laid from a snapshot. */
  static from(s: TriDexelSnapshot): TriDexel {
    const m = new TriDexel(s.stock, s.cell, {
      families: s.families,
      ...(s.key === undefined ? {} : { key: s.key }),
    })
    m.restore(s)
    return m
  }

  restore(s: TriDexelSnapshot): void {
    this.frameGrid = undefined
    this.z.restore(s.z)
    if (s.x !== undefined) this.x?.restore(s.x)
    if (s.y !== undefined) this.y?.restore(s.y)
  }

  snapshot(): TriDexelSnapshot {
    this.flush()
    const z = this.z.snapshot()
    const x = this.x?.snapshot()
    const y = this.y?.snapshot()
    const side = (f: SideFamilySnapshot | undefined) =>
      f === undefined ? 0 : SideFamily.bytesOf(f)
    return {
      key: this.key,
      stock: this.stock,
      cell: this.cell,
      bytes: z.bytes + side(x) + side(y),
      families: this.kind,
      z,
      x,
      y,
    }
  }

  /** Bytes the model holds. */
  get bytes(): number {
    return this.z.bytes + (this.x?.bytes ?? 0) + (this.y?.bytes ?? 0)
  }

  /** The face setup frame `frame` is, if any. */
  directionOf(frame: SetupFrame): Direction | undefined {
    for (const d of DIRECTIONS) if (sameFrame(frame, this.frames.get(d)!)) return d
    return undefined
  }

  /** The family of an axis (undefined: not held). */
  private sideFamily(axis: RayAxis): SideFamily | undefined {
    return axis === 'x' ? this.x : axis === 'y' ? this.y : undefined
  }

  /** The surface a face's setups lower (its family's `CutGrid` in the face frame). */
  grid(d: Direction): CutGrid | undefined {
    if (d === '+z' || d === '-z') return this.z.grid(d)
    return this.sideFamily(directionAxis(d))?.faceOf(d).grid
  }

  /** Marks a face used (a setup there, even one that cuts nothing). */
  use(d: Direction): void {
    if (d === '+z' || d === '-z') this.z.use(d)
    else this.sideFamily(directionAxis(d))?.use(d)
  }

  sweep(
    frame: SetupFrame,
    profile: ToolProfile,
    from: Vec3 | undefined,
    moves: readonly Move[],
  ): AppResult<Vec3 | undefined> {
    const d = this.directionOf(frame)
    if (d === undefined) return this.sweepFrame(frame, profile, from, moves)
    this.flush()
    if (this.kind === 'z') return this.z.sweep(frame, profile, from, moves)
    this.use(d)
    const own = directionAxis(d)
    const grid = this.grid(d)!
    const axes = this.axesOf.get(d)!
    const across = AXES.filter((a) => a !== own).map((a) => {
      let batch = this.batches.get(a)
      if (batch === undefined) {
        batch = new CrossBatch(a === 'z' ? this.zTarget : this.sideFamily(a)!)
        this.batches.set(a, batch)
      }
      return batch
    })
    for (const t of across) t.begin(axes)
    const targets = across.map((t) => t.target)
    const reach = profile.radius + this.cell
    const pieces = this.pieces
    let at = from
    for (const m of moves) {
      pieces.length = 0
      feedPieces(profile, at, m, pieces)
      const b = piecesBounds(pieces)
      if (b !== undefined) {
        // per line of rays across the move, the highest surface over the footprint along it: no
        // material lies above it (but features thinner than a cell)
        const box = [b.u0 - reach, b.u1 + reach, b.v0 - reach, b.v1 + reach] as const
        const tops = this.lineTops(grid, axes, targets, box)
        for (let q = 0; q < across.length; q++)
          if (tops[q]!.max >= b.w0)
            crossSweep(across[q]!, axes, this.cell, profile, pieces, tops[q]!)
      }
      at = grid.cut(profile, at, [m])
    }
    for (const t of across) t.flush()
    return Ok(at)
  }

  /**
   * SM-10a: a sweep from a rigid frame that is no stock face (a tilted setup), resampled into
   * every held family through a grid in that frame (`FrameGrid`). A frame that is not rigid is
   * refused (`frameNotRigid`). `defer`: the cut stays in the frame's grid until `flush` (every
   * read, snapshot and sweep from another frame flushes first), so a toolpath swept in chunks is
   * carried into the families once; otherwise it is carried at once.
   */
  sweepFrame(
    frame: SetupFrame,
    profile: ToolProfile,
    from: Vec3 | undefined,
    moves: readonly Move[],
    opts: { readonly defer?: boolean; readonly stats?: FrameSweepStats } = {},
  ): AppResult<Vec3 | undefined> {
    return rigidFrame(frame, 'TriDexel.sweep').map((f) => {
      if (this.frameGrid !== undefined && !sameFrame(this.frameGrid.frame, f)) this.flush()
      if (this.frameGrid === undefined || !sameFrame(this.frameGrid.frame, f))
        this.frameGrid = new FrameGrid(f, this.stock, this.cell)
      const end = this.frameGrid.cut(profile, from, moves)
      if (opts.defer !== true) this.flush(opts.stats)
      return end
    })
  }

  /**
   * Carries a deferred frame sweep into the families (SM-10a). The model's reads call it; a
   * caller reading `z`, `x` or `y` directly after a deferred sweep calls it first.
   */
  flush(stats?: FrameSweepStats): void {
    const g = this.frameGrid
    if (g === undefined || !g.pending) return
    const targets: FrameTarget[] = [this.zTarget]
    if (this.x !== undefined) targets.push(this.x)
    if (this.y !== undefined) targets.push(this.y)
    g.flush(targets, stats)
  }

  /** The held families as the reads in any frame walk them. */
  private sources(): FrameSource[] {
    const out: FrameSource[] = [
      { axis: 'z', nu: this.z.nu, nv: this.z.nv, intervals: (i, j) => this.z.intervals('z', i, j) },
    ]
    for (const f of [this.x, this.y])
      if (f !== undefined)
        out.push({ axis: f.axis, nu: f.nu, nv: f.nv, intervals: (i, j) => f.intervals(i, j) })
    return out
  }

  /**
   * The highest surface of a face grid along each line of the targets' rays over a frame box:
   * line kc's top is the grid's highest cell on its own line and the two beside it, within the
   * box along the rays. The two targets across a face run along its u and v: one pass over the
   * box's cells serves both (SM-6b).
   */
  private lineTops(
    g: CutGrid,
    f: FrameAxes,
    targets: readonly CrossTarget[],
    box: readonly [number, number, number, number],
  ): LineTops[] {
    const c = this.cell
    const plans = targets.map((t) => {
      const { fs, fc, wFirst } = crossLayout(t.axis, f)
      const nc = wFirst ? t.nv : t.nu
      const ac = f.axis[fc]!
      const o = f.origin[ac]!
      const sc = f.sign[fc]!
      const c0 = fc === 0 ? box[0] : box[2]
      const c1 = fc === 0 ? box[1] : box[3]
      const s0 = fs === 0 ? box[0] : box[2]
      const s1 = fs === 0 ? box[1] : box[3]
      // the lines across the box (ray indices), then their cells in the grid
      const x0 = o + sc * c0
      const x1 = o + sc * c1
      const k0 = Math.max(0, Math.ceil(Math.min(x0, x1) / c - 0.5))
      const k1 = Math.min(nc - 1, Math.floor(Math.max(x0, x1) / c - 0.5))
      const gn = fc === 0 ? g.nu : g.nv
      const gm = fc === 0 ? g.nv : g.nu
      const go = fc === 0 ? g.ou : g.ov
      const gs = fc === 0 ? g.ov : g.ou
      const m0 = Math.max(0, Math.ceil((s0 - gs) / c - 0.5))
      const m1 = Math.min(gm - 1, Math.floor((s1 - gs) / c - 0.5))
      const la = Math.round((sc * ((k0 + 0.5) * c - o) - go) / c - 0.5)
      const lb = Math.round((sc * ((k1 + 0.5) * c - o) - go) / c - 0.5)
      const g0 = Math.max(0, Math.min(la, lb) - 1)
      const g1 = Math.min(gn - 1, Math.max(la, lb) + 1)
      const lines = new Float64Array(Math.max(0, g1 - g0 + 1)).fill(-Infinity)
      return { fc, k0, k1, m0, m1, g0, g1, lines, sc, o, go, live: k1 >= k0 }
    })
    // lines across u (columns: fc 0, over rows m0..m1) and across v (rows: fc 1, over m0..m1)
    const col = plans.find((p) => p.fc === 0 && p.live)
    const row = plans.find((p) => p.fc === 1 && p.live)
    const h = g.h
    const nu = g.nu
    const v0 = Math.min(col?.m0 ?? Infinity, row?.g0 ?? Infinity)
    const v1 = Math.max(col?.m1 ?? -Infinity, row?.g1 ?? -Infinity)
    for (let v = v0; v <= v1; v++) {
      const base = v * nu
      const inCol = col !== undefined && v >= col.m0 && v <= col.m1
      const inRow = row !== undefined && v >= row.g0 && v <= row.g1
      if (inCol && inRow) {
        // both at once where their cells meet, then each one's rest
        const cl = col.lines
        const g0 = col.g0
        const a = Math.max(col.g0, row.m0)
        const b = Math.min(col.g1, row.m1)
        let m = -Infinity
        for (let u = a; u <= b; u++) {
          const x = h[base + u]!
          if (x > m) m = x
          if (x > cl[u - g0]!) cl[u - g0] = x
        }
        for (let u = row.m0; u <= row.m1; u++) {
          if (u === a && a <= b) u = b
          else {
            const x = h[base + u]!
            if (x > m) m = x
          }
        }
        row.lines[v - row.g0] = m
        for (let u = col.g0; u <= col.g1; u++) {
          if (u === a && a <= b) u = b
          else {
            const x = h[base + u]!
            if (x > cl[u - g0]!) cl[u - g0] = x
          }
        }
        continue
      }
      if (inRow) {
        let m = -Infinity
        for (let u = row.m0; u <= row.m1; u++) {
          const x = h[base + u]!
          if (x > m) m = x
        }
        row.lines[v - row.g0] = m
      }
      if (inCol) {
        const cl = col.lines
        const g0 = col.g0
        for (let u = col.g0; u <= col.g1; u++) {
          const x = h[base + u]!
          if (x > cl[u - g0]!) cl[u - g0] = x
        }
      }
    }
    const out: LineTops[] = []
    for (const { k0, k1, g0, lines, sc, o, go } of plans) {
      const top = new Float64Array(Math.max(0, k1 - k0 + 1))
      const n = lines.length
      let max = -Infinity
      for (let kc = k0; kc <= k1; kc++) {
        const l = Math.round((sc * ((kc + 0.5) * c - o) - go) / c - 0.5) - g0
        let m = -Infinity
        if (l >= 1 && l <= n) m = lines[l - 1]!
        if (l >= 0 && l < n && lines[l]! > m) m = lines[l]!
        if (l >= -1 && l < n - 1 && lines[l + 1]! > m) m = lines[l + 1]!
        top[kc - k0] = m
        if (m > max) max = m
      }
      out.push({ k0, top, max })
    }
    return out
  }

  /**
   * C4's as-cut stamp: the Z family's surface lowered (`ZDexel.stamp`), and the X and Y rays
   * above the floor cut across the stamped Z rays, centre to centre of each run (never wider
   * than the stamp's cells).
   */
  stamp(st: ZStamp): void {
    this.flush()
    const z = this.z
    const { nu, nv } = z
    const above = st.direction === '+z'
    const before = new Float64Array(nu * nv)
    for (let k = 0; k < before.length; k++) before[k] = above ? z.top(k) : z.bottom(k)
    z.stamp(st)
    if (this.x === undefined || this.y === undefined) return
    const c = this.cell
    const T = this.stock.thickness
    const hit = new Uint8Array(nu * nv)
    for (let k = 0; k < hit.length; k++) {
      const now = above ? z.top(k) : z.bottom(k)
      if (above ? now < before[k]! : now > before[k]!) hit[k] = 1
    }
    // the stamped z range: above T + floor from the top, below −floor from the bottom
    const level = above ? T + st.floor : -st.floor
    const nz = this.x.nv
    const zs: number[] = []
    for (let kz = 0; kz < nz; kz++) {
      const zc = (kz + 0.5) * c
      if (above ? zc > level : zc < level) zs.push(kz)
    }
    // x rays (over y, z) along each row of z rays; y rays (over z, x) along each column
    for (let j = 0; j < nv; j++)
      runs(
        nu,
        (i) => hit[j * nu + i] === 1,
        (i0, i1) => {
          for (const kz of zs) this.x!.remove(j, kz, (i0 + 0.5) * c, (i1 + 0.5) * c)
        },
      )
    for (let i = 0; i < nu; i++)
      runs(
        nv,
        (j) => hit[j * nu + i] === 1,
        (j0, j1) => {
          for (const kz of zs) this.y!.remove(kz, i, (j0 + 0.5) * c, (j1 + 0.5) * c)
        },
      )
  }

  intervals(axis: RayAxis, i: number, j: number): readonly Interval[] {
    this.flush()
    if (axis === 'z') return this.z.intervals('z', i, j)
    return this.sideFamily(axis)?.intervals(i, j) ?? []
  }

  /**
   * Along an axis: the family's ray whose cell holds `origin` (stock coordinates along the axis).
   * Along any other direction (SM-10a): the line walked through the columns of the family most
   * aligned with `dir`, as distances along the unit `dir` from `origin`.
   */
  materialAlong(origin: Vec3, dir: Vec3): readonly Interval[] | undefined {
    this.flush()
    const a = dir.findIndex((c) => c !== 0)
    if (a < 0) return undefined
    if (dir.some((c, k) => k !== a && c !== 0)) {
      const len = Math.hypot(dir[0], dir[1], dir[2])
      if (!Number.isFinite(len)) return undefined
      const unit: Vec3 = [dir[0] / len, dir[1] / len, dir[2] / len]
      const src = alignedSource(this.sources(), unit)
      return materialOnLine(src, this.stock, this.cell, origin, unit)
    }
    const axis = AXES[a]!
    if (axis !== 'z' && this.sideFamily(axis) === undefined) return undefined
    const [p, q] = CROSS_AXES[axis]
    return this.intervals(
      axis,
      Math.floor(origin[p]! / this.cell),
      Math.floor(origin[q]! / this.cell),
    )
  }

  /**
   * A face frame's height field. `sample`: the ±z fields of the Z family (`ZDexel.heightField`);
   * a side face's from its family, per ray the material's end the face sees (the far face when
   * the ray is empty), raw while nothing cut it. `upper` (T1's view): see `upperField`.
   */
  heightField(frame: SetupFrame, opts: HeightFieldOptions): HeightField | undefined {
    this.flush()
    const d = this.directionOf(frame)
    if (d === undefined) {
      // SM-10a: any rigid frame, through the family most aligned with its axis
      if (!isRigid(frame)) return undefined
      const src = alignedSource(this.sources(), frame.n)
      return frameHeightField(src, this.stock, this.cell, frame, opts.mode)
    }
    if (opts.mode === 'upper') return this.upperField(d, opts.pinEmptied ?? true)
    if (d === '+z' || d === '-z') return this.z.heightField(frame, opts)
    return this.sideSample(d)
  }

  private sideSample(d: Direction): HeightField | undefined {
    const f = this.sideFamily(directionAxis(d))
    if (f === undefined) return undefined
    const face = f.faceOf(d)
    const g = face.grid
    const raw = !isBar(this.stock) && !f.used.includes(d) && !f.carved
    const h = new Float32Array(g.nu * g.nv)
    if (!raw)
      for (let k = 0; k < f.nu * f.nv; k++) {
        const ivs = f.intervals(k % f.nu, Math.floor(k / f.nu))
        const v = ivs.length === 0 ? -f.size : d[0] === '+' ? ivs.at(-1)![1] - f.size : -ivs[0]![0]
        h[face.cellOf[k]!] = Math.max(-f.size, v)
      }
    return {
      frame: this.frames.get(d)!,
      cell: this.cell,
      nu: g.nu,
      nv: g.nv,
      origin: [g.ou, g.ov],
      h,
      raw,
    }
  }

  /**
   * The conservative view (T1's semantics, SM-6) along a face's axis, on its grid: per cell the
   * highest material its own family's rays show within one cell (the cell's ray and its eight
   * neighbours), a ray emptied through counting at the face unless `pin` is false (its freed piece may still lie there,
   * T1's pinning), and every ray across the axis whose material passes within a cell of the
   * cell's square, at its height plus half a cell. Never below `sample`.
   */
  private upperField(d: Direction, pin: boolean): HeightField | undefined {
    const frame = this.frames.get(d)!
    const s =
      d === '+z' || d === '-z' ? this.z.heightField(frame, { mode: 'sample' }) : this.sideSample(d)
    if (s === undefined) return undefined
    const { nu, nv, cell: c } = s
    const h = new Float32Array(nu * nv)
    if (s.raw) return { ...s, h, raw: true }
    const extent = d[1] === 'z' ? this.stock.thickness : this.sideFamily(directionAxis(d))!.size
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        let m = -Infinity
        for (let b = Math.max(0, j - 1); b <= Math.min(nv - 1, j + 1); b++)
          for (let a = Math.max(0, i - 1); a <= Math.min(nu - 1, i + 1); a++) {
            const v = s.h[b * nu + a]!
            if (v > m) m = v
          }
        // an emptied ray: pinned at the face
        if (pin && s.h[j * nu + i]! <= -extent) m = 0
        h[j * nu + i] = m
      }
    // the rays across the axis: walls exactly where they stand
    const f = this.axesOf.get(d)!
    const own = directionAxis(d)
    const [ou, ov] = s.origin
    for (const axis of AXES) {
      if (axis === own) continue
      const fam: { nu: number; nv: number } | undefined =
        axis === 'z' ? this.z : this.sideFamily(axis)
      if (fam === undefined) continue
      const b = AXES.indexOf(axis)
      const fs = f.axis[0] === b ? 0 : 1
      const fc = 1 - fs
      const [pa] = CROSS_AXES[axis]
      const wFirst = pa === f.axis[2]
      const o = f.origin
      const toFrame = (g: number, x: number) => f.sign[g]! * (x - o[f.axis[g]!]!)
      const [ns, nc] = fs === 0 ? [nu, nv] : [nv, nu]
      const [os, oc] = fs === 0 ? [ou, ov] : [ov, ou]
      // the rays from the highest down: a cell takes the first (highest) ray over it and is then
      // skipped (`next`: per row, the first cell at or after a not yet taken, path-compressed),
      // so each cell is written once per family, not once per ray over it
      const [nw, nk] = wFirst ? [fam.nu, fam.nv] : [fam.nv, fam.nu]
      const wOf = (kw: number) => Math.min(0, toFrame(2, (kw + 0.5) * c) + c / 2)
      const order = Array.from({ length: nw }, (_, kw) => kw).sort((p, q) => wOf(q) - wOf(p))
      const next = new Int32Array(nc * (ns + 1))
      for (let g = 0; g < nc; g++) for (let a = 0; a <= ns; a++) next[g * (ns + 1) + a] = a
      const find = (row: number, a: number): number => {
        let r = a
        while (next[row + r]! !== r) r = next[row + r]!
        while (next[row + a]! !== r) {
          const up = next[row + a]!
          next[row + a] = r
          a = up
        }
        return r
      }
      for (const kw of order) {
        const w = wOf(kw)
        for (let kc = 0; kc < nk; kc++) {
          const ivs = wFirst ? this.intervals(axis, kw, kc) : this.intervals(axis, kc, kw)
          if (ivs.length === 0) continue
          const cc = toFrame(fc, (kc + 0.5) * c)
          const gc = Math.round((cc - oc) / c - 0.5)
          for (const [lo, hi] of ivs) {
            const s0 = toFrame(fs, lo)
            const s1 = toFrame(fs, hi)
            const a0 = Math.max(0, Math.ceil((Math.min(s0, s1) - c - os) / c - 0.5))
            const a1 = Math.min(ns - 1, Math.floor((Math.max(s0, s1) + c - os) / c - 0.5))
            for (let g = Math.max(0, gc - 1); g <= Math.min(nc - 1, gc + 1); g++) {
              const row = g * (ns + 1)
              for (let a = find(row, a0); a <= a1; a = find(row, a + 1)) {
                const k = fs === 0 ? g * nu + a : a * nu + g
                if (w > h[k]!) h[k] = w
                next[row + a] = a + 1
              }
            }
          }
        }
      }
    }
    return { ...s, h, raw: false }
  }

  /** The material's volume: the mean of the families' (each describes the whole solid). */
  volume(): number {
    this.flush()
    const vs = [this.z.volume()]
    if (this.x !== undefined) vs.push(this.x.volume())
    if (this.y !== undefined) vs.push(this.y.volume())
    return vs.reduce((a, b) => a + b, 0) / vs.length
  }

  /** The Z family's ±z maps (`ZDexel.faceMaps`). */
  faceMaps(): ZFaceMap[] {
    this.flush()
    return this.z.faceMaps()
  }

  /** The faces used so far (each family's, Z first). */
  get used(): readonly Direction[] {
    return [...this.z.used, ...(this.x?.used ?? []), ...(this.y?.used ?? [])]
  }
}

/** Calls `run(a, b)` for each maximal run a..b of indices < n where `on` holds. */
function runs(n: number, on: (k: number) => boolean, run: (a: number, b: number) => void): void {
  let a = -1
  for (let k = 0; k <= n; k++) {
    if (k < n && on(k)) {
      if (a < 0) a = k
    } else if (a >= 0) {
      run(a, k - 1)
      a = -1
    }
  }
}

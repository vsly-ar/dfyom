/**
 * PW14b: a decorative pass's relief, the look of its pattern before simulating: its toolpath's
 * feeds stamped with the tool's profile every half cell over a fine local grid of the strokes'
 * bounds only, starting flat at the decorated surface (a preview, not the simulation: a stamp
 * sits on the nearest cell), then shaded by its normals (a hillshade lit from the upper left).
 * The drawing lays it under the toolpath; the cell is as fine as `budget` cells allow (at least
 * `RELIEF_CELL_MIN`): a 60 × 40 mm floor at about 0.13 mm, finer than the simulation's column
 * map (0.25 mm). Pure and headless.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14b
 */
import { DECOR_LIFT } from './decorative'
import type { Move, Toolpath, ToolpathTool, Vec3 } from './model'
import { toolProfile, type ToolProfile } from './tool-profile'

/** The relief's finest cell (mm). */
export const RELIEF_CELL_MIN = 0.05
/** PW15: a cut within this of a cell's depth (mm) leaves its tool marks there. */
const MARK_TOL = 2e-3
/** PW15: the stamp's centre is placed to 1/`SUB` of a cell. */
const SUB = 4
/** PW15: how much the tool marks' sheen changes a cell's shade (± half of it). */
export const SHEEN = 0.3

/**
 * PW15b: a relief shallower than this (mm) is shaded stronger, up to `SHALLOW_MAX` × (its slopes
 * and, by the root of that, its sheen): perlée at 0.1 mm reads as well as a 0.3 mm raster.
 */
const SHALLOW = 0.3
const SHALLOW_MAX = 3

/** PW15b: how much stronger a shallow relief is shaded (1 at `SHALLOW` and deeper). */
export function shallowBoost(r: Pick<DecorRelief, 'deepest'>): number {
  return Math.min(SHALLOW_MAX, Math.max(1, SHALLOW / Math.max(r.deepest, 1e-3)))
}

/** The relief's cell budget: 0.6 MB of heights and of pixels; about 50 ms for a 60 × 40 mm floor. */
export const RELIEF_BUDGET = 150_000

/** A relief: depths below the decorated surface on a grid (row 0 at `y0`). */
export interface DecorRelief {
  /** The grid's lower-left corner in the toolpath's frame (mm). */
  readonly x0: number
  readonly y0: number
  readonly cell: number
  readonly nu: number
  readonly nv: number
  /** The decorated surface's z (the toolpath's frame). */
  readonly surface: number
  /** Per cell the depth cut below the surface (mm, ≥ 0), row by row from `y0`. */
  readonly depth: Float32Array
  /** The deepest cut (mm). */
  readonly deepest: number
  /**
   * PW15: per cell the sheen of its tool marks, 0–1: how square to the light's azimuth the marks
   * of the last cut at its final depth run (a rotating cutter's marks are arcs about its axis), so
   * a turned spot shows its bright bow tie and the spot cut last lies over its neighbours.
   */
  readonly sheen: Float32Array
}

/**
 * The relief of a decorative pass's toolpath cut by `tool`; undefined without a cut. The surface
 * is where its strokes are entered (the lowest end of an approach feed, `generateDecor`), or what
 * a toolpath cut to a tile says it is (`decorated`, DF1374).
 */
export function decorRelief(
  tp: Pick<Toolpath, 'passes' | 'decorated'>,
  tool: ToolpathTool,
  budget: number = RELIEF_BUDGET,
): DecorRelief | undefined {
  const moves = tp.passes.flatMap((p) => p.moves)
  if (tool.type === 'brush') return grain(moves, tool.diameter / 2, budget)
  let surface = tp.decorated ?? Infinity
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const m of moves) {
    if (m.kind !== 'line') continue
    if (m.role === 'approach' && tp.decorated === undefined) surface = Math.min(surface, m.to[2])
    if (m.role === 'cut' || m.role === 'plunge') {
      x0 = Math.min(x0, m.to[0])
      y0 = Math.min(y0, m.to[1])
      x1 = Math.max(x1, m.to[0])
      y1 = Math.max(y1, m.to[1])
    }
  }
  if (!(x1 >= x0) || !Number.isFinite(surface)) return undefined
  const profile = toolProfile(tool)
  // the tool reaches out only as far as its profile is above the deepest tip (the kernel)
  const reach = contactReach(profile, surface - minZ(moves))
  x0 -= reach
  y0 -= reach
  x1 += reach
  y1 += reach
  const length = x1 - x0
  const width = y1 - y0
  let cell = Math.max(RELIEF_CELL_MIN, Math.sqrt((length * width) / budget) * 1.001)
  while (Math.ceil(length / cell) * Math.ceil(width / cell) > budget) cell *= 1.01
  const nu = Math.max(1, Math.ceil(length / cell))
  const nv = Math.max(1, Math.ceil(width / cell))
  const h = new Float32Array(nu * nv).fill(surface)
  const sheen = new Float32Array(nu * nv).fill(0.5)
  const k = Math.ceil(reach / cell) + 1
  const lx = LIGHT[0] / Math.hypot(LIGHT[0], LIGHT[1])
  const ly = LIGHT[1] / Math.hypot(LIGHT[0], LIGHT[1])
  // PW15: kernels for `SUB` × `SUB` positions of the stamp's centre within its cell (no staircase
  // on a V-bit's slopes): per cell offset the profile's height above the tip and the sheen of the
  // marks there (they run square to the radius: bright where the radius lies along the light)
  const kernels: Float32Array[] = []
  for (let sj = 0; sj < SUB; sj++)
    for (let si = 0; si < SUB; si++) {
      const fx = (si + 0.5) / SUB - 0.5
      const fy = (sj + 0.5) / SUB - 0.5
      const kernel: number[] = []
      for (let dj = -k; dj <= k; dj++)
        for (let di = -k; di <= k; di++) {
          const dx = (di - fx) * cell
          const dy = (dj - fy) * cell
          const rho = Math.hypot(dx, dy)
          if (rho > reach) continue
          const c = rho < 1e-9 ? Math.SQRT1_2 : (dx * lx + dy * ly) / rho
          kernel.push(di, dj, profile.flat ? 0 : profile.surface(rho), c * c)
        }
      kernels.push(Float32Array.from(kernel))
    }
  // a cut reaching a cell's depth again (within `MARK_TOL`) leaves its marks there
  const stamp = (x: number, y: number, z: number) => {
    const fi = (x - x0) / cell - 0.5
    const fj = (y - y0) / cell - 0.5
    const ci = Math.round(fi)
    const cj = Math.round(fj)
    const si = Math.min(SUB - 1, Math.floor((fi - ci + 0.5) * SUB))
    const sj = Math.min(SUB - 1, Math.floor((fj - cj + 0.5) * SUB))
    const kernel = kernels[sj * SUB + si]!
    for (let q = 0; q < kernel.length; q += 4) {
      const i = ci + kernel[q]!
      const j = cj + kernel[q + 1]!
      if (i < 0 || j < 0 || i >= nu || j >= nv) continue
      const v = z + kernel[q + 2]!
      const o = j * nu + i
      if (v > h[o]! + MARK_TOL) continue
      if (v < h[o]!) h[o] = v
      sheen[o] = kernel[q + 3]!
    }
  }
  // each feed below the surface, stamped every half cell (a scallop of well under a micron); a
  // flat end every cell (its bottom leaves no scallop)
  const spacing = profile.flat ? cell : cell / 2
  let at: Vec3 | undefined
  for (const m of moves) {
    if (m.kind !== 'line' || at === undefined) {
      at = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
      continue
    }
    const a = at
    const b = m.to
    at = b
    if (a[2] >= surface && b[2] >= surface) continue
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / spacing))
    for (let t = 0; t <= n; t++) {
      const f = t / n
      const z = a[2] + (b[2] - a[2]) * f
      if (z < surface) stamp(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, z)
    }
  }
  const depth = new Float32Array(nu * nv)
  let deepest = 0
  for (let o = 0; o < depth.length; o++) {
    const d = surface - h[o]!
    depth[o] = d
    if (d > deepest) deepest = d
  }
  return { x0, y0, cell, nu, nv, surface, depth, deepest, sheen }
}

/** A brushed grain's scratches (mm): how wide, how long at least, how deep; for the eye only. */
const SCRATCH = { width: 0.25, length: 9, depth: 0.04 } as const

/** A number in 0–1 that stays the same for `a` and `b`. */
function scratchNoise(a: number, b: number): number {
  const h = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
  return h - Math.floor(h)
}

/**
 * DF1360: the grain a brush leaves: scratches along each row, as wide as the brush, within the
 * bounds of the rows. A picture, not a depth: the face stays where it is.
 * Doc: docs/modes/surface-finish.md#what-the-simulation-shows
 */
function grain(moves: readonly Move[], radius: number, budget: number): DecorRelief | undefined {
  let lift = Infinity
  let at: Vec3 | undefined
  const rows: (readonly [Vec3, Vec3])[] = []
  for (const m of moves) {
    if (m.kind === 'drill') continue
    // the worker's moves keep no rapid's role: the lowest one ends just over the face
    if (m.kind === 'rapid') lift = Math.min(lift, m.to[2])
    if (m.kind === 'line' && m.role === 'cut' && at !== undefined) rows.push([at, m.to])
    at = m.to
  }
  if (rows.length === 0 || !Number.isFinite(lift)) return undefined
  const xs = rows.flatMap(([a, b]) => [a[0], b[0]])
  const ys = rows.flatMap(([a, b]) => [a[1], b[1]])
  // a single row is as wide as the brush
  const pad = (lo: number, hi: number) => (hi - lo < radius ? radius : 0)
  const px = pad(Math.min(...xs), Math.max(...xs))
  const py = pad(Math.min(...ys), Math.max(...ys))
  const x0 = Math.min(...xs) - px
  const y0 = Math.min(...ys) - py
  const length = Math.max(...xs) + px - x0
  const width = Math.max(...ys) + py - y0
  let cell = Math.max(RELIEF_CELL_MIN, Math.sqrt((length * width) / budget) * 1.001)
  while (Math.ceil(length / cell) * Math.ceil(width / cell) > budget) cell *= 1.01
  const nu = Math.max(1, Math.ceil(length / cell))
  const nv = Math.max(1, Math.ceil(width / cell))
  const depth = new Float32Array(nu * nv)
  const scratch = Math.max(SCRATCH.width, 1.2 * cell)
  let deepest = 0
  for (const [a, b] of rows) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (l < 1e-9) continue
    const ux = (b[0] - a[0]) / l
    const uy = (b[1] - a[1]) / l
    const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - radius - x0) / cell))
    const i1 = Math.min(nu - 1, Math.ceil((Math.max(a[0], b[0]) + radius - x0) / cell))
    const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - radius - y0) / cell))
    const j1 = Math.min(nv - 1, Math.ceil((Math.max(a[1], b[1]) + radius - y0) / cell))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * cell
        const y = y0 + (j + 0.5) * cell
        const along = (x - a[0]) * ux + (y - a[1]) * uy
        const across = (y - a[1]) * ux - (x - a[0]) * uy
        if (along < -cell || along > l + cell || Math.abs(across) > radius) continue
        // by the place on the face, whichever way the row runs, so rows blend
        const flip = ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0) ? -1 : 1
        const line = Math.floor((flip * (y * ux - x * uy)) / scratch)
        const run = flip * (x * ux + y * uy) + 100 * scratchNoise(line, 0)
        const d =
          SCRATCH.depth * (0.15 + 0.85 * scratchNoise(line, Math.floor(run / SCRATCH.length)))
        const o = j * nu + i
        if (d > depth[o]!) depth[o] = d
        if (d > deepest) deepest = d
      }
  }
  const sheen = new Float32Array(nu * nv).fill(0.5)
  return { x0, y0, cell, nu, nv, surface: lift - DECOR_LIFT, depth, deepest, sheen }
}

/** The lowest z of the feed moves' ends. */
function minZ(moves: readonly Move[]): number {
  let z = Infinity
  for (const m of moves) if (m.kind === 'line') z = Math.min(z, m.to[2])
  return z
}

/** The radius at which the profile rises `depth` above its tip (its radius beyond). */
function contactReach(p: ToolProfile, depth: number): number {
  if (p.flat || depth <= 0) return p.radius
  if (p.surface(p.radius) <= depth) return p.radius
  let lo = 0
  let hi = p.radius
  for (let k = 0; k < 50; k++) {
    const mid = (lo + hi) / 2
    if (p.surface(mid) <= depth) lo = mid
    else hi = mid
  }
  return hi
}

/** The light the relief is shaded by: from the upper left, 45° up (unit vector). */
const LIGHT: Vec3 = (() => {
  const l: Vec3 = [-1, 1, Math.SQRT2]
  const n = Math.hypot(...l)
  return [l[0] / n, l[1] / n, l[2] / n]
})()

/**
 * The relief as RGBA pixels (`nu` × `nv`, the first row the top, at `y0 + nv·cell`): a grey
 * from its normals (central differences, lit by `LIGHT`), `exaggerate` × the slopes (PW15b: × the
 * shallow boost) so a shallow
 * pattern still reads; cells not cut are transparent.
 */
export function reliefPixels(r: DecorRelief, exaggerate = 2 * shallowBoost(r)): Uint8ClampedArray {
  const sheen = SHEEN * Math.sqrt(shallowBoost(r))
  const { nu, nv, cell, depth } = r
  const out = new Uint8ClampedArray(nu * nv * 4)
  const at = (i: number, j: number) =>
    depth[Math.min(nv - 1, Math.max(0, j)) * nu + Math.min(nu - 1, Math.max(0, i))]!
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const d = depth[j * nu + i]!
      const o = ((nv - 1 - j) * nu + i) * 4
      if (d < 1e-3) continue
      // the surface z = −depth: its slopes
      const dx = (-(at(i + 1, j) - at(i - 1, j)) / (2 * cell)) * exaggerate
      const dy = (-(at(i, j + 1) - at(i, j - 1)) / (2 * cell)) * exaggerate
      const lit = (-dx * LIGHT[0] - dy * LIGHT[1] + LIGHT[2]) / Math.hypot(dx, dy, 1)
      const mark = 1 + sheen * (r.sheen[j * nu + i]! - 0.5)
      const g = Math.round(255 * Math.min(1, (0.18 + 0.78 * Math.max(0, lit)) * mark))
      out[o] = g
      out[o + 1] = g
      out[o + 2] = g
      out[o + 3] = 255
    }
  return out
}

/**
 * The relief as an RGBA texture to multiply over a shaded surface (the simulation's and the 3D
 * view's overlay), row 0 at `y0`: white where it is lit as a flat floor or more (no change),
 * down to `shadow` where it faces away, `exaggerate` × the slopes (PW15b: × the shallow boost);
 * cells not cut white.
 */
export function reliefMultiply(
  r: DecorRelief,
  exaggerate = 2 * shallowBoost(r),
  shadow = 0.35,
): Uint8ClampedArray {
  const sheen = SHEEN * Math.sqrt(shallowBoost(r))
  const { nu, nv, cell, depth } = r
  const out = new Uint8ClampedArray(nu * nv * 4).fill(255)
  const at = (i: number, j: number) =>
    depth[Math.min(nv - 1, Math.max(0, j)) * nu + Math.min(nu - 1, Math.max(0, i))]!
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      if (depth[j * nu + i]! < 1e-3) continue
      const dx = (-(at(i + 1, j) - at(i - 1, j)) / (2 * cell)) * exaggerate
      const dy = (-(at(i, j + 1) - at(i, j - 1)) / (2 * cell)) * exaggerate
      const lit = (-dx * LIGHT[0] - dy * LIGHT[1] + LIGHT[2]) / Math.hypot(dx, dy, 1)
      // a flat floor is lit LIGHT[2]: it keeps its shade
      const mark = 1 + sheen * (r.sheen[j * nu + i]! - 0.5)
      const f = Math.min(1, (shadow + ((1 - shadow) * Math.max(0, lit)) / LIGHT[2]) * mark)
      const o = (j * nu + i) * 4
      out[o] = out[o + 1] = out[o + 2] = Math.round(255 * f)
    }
  return out
}

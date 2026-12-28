// The simulated stock's surface data (hardening DF227 SM4): the host's tile messages applied to
// the window's copy of the column map (top and −bottom interleaved per cell, as the height
// texture holds them, plus the last tool), the tiles still owed to the GPU, the patch and wall
// geometry the vertex shader displaces, and the stock's box for framing (SM4b; the Material
// looks are `sim-looks.ts`). Pure: no three.js, no DOM. Ideas from the user's cnc-code Render view (raw vs machined, the machined
// share widened to the rim, normals by central differences; docs/render-preview.md there),
// written anew for a height texture. Doc: docs/modes/run-simulation.md#implementation-sm4
import { SIM_TILE } from '../../../core/run/sim/column-map'
import { tileRange, type SimTiles, type SimTilesHeader } from '../../../core/run/sim/tiles'
import type { InProcessStockMesh } from '../../../core/stock/mesh'

/** The window's copy of the simulated stock's column map. */
export interface SimSurfaceData {
  /** The latest message's header (the grid and pose are fixed per `id`). */
  header: SimTilesHeader
  /** Per cell (`j · nu + i`) its top and its −bottom (`under`): the RG height texture's data. */
  readonly heights: Float32Array
  /** The tool that last cut each cell (0 = raw; SM7's Tool colours). */
  readonly tool: Uint8Array
  /** Tiles changed since the GPU last took them (row-major tile indices). */
  readonly pending: Set<number>
  /** The whole texture is owed (a new map, a snapshot). */
  whole: boolean
  /** The host's revision the copy reached. */
  revision: number
  /**
   * STQ10: a tilted stock's surface (`header.tilted`, the truth's mesh in the part frame); absent
   * while the column map is drawn.
   */
  mesh?: InProcessStockMesh | undefined
}

const sameGrid = (a: SimTilesHeader, b: SimTilesHeader): boolean =>
  a.id === b.id && a.nu === b.nu && a.nv === b.nv

/**
 * Applies a tile message to `data` (in place), or to a new copy when the message is for another
 * laid stock (a new id or grid): each tile's cells written, its index owed to the GPU.
 */
export function applySimTiles(data: SimSurfaceData | undefined, m: SimTiles): SimSurfaceData {
  const h = m.header
  let d = data
  if (d === undefined || !sameGrid(d.header, h)) {
    const n = h.nu * h.nv
    d = {
      header: h,
      heights: new Float32Array(2 * n),
      tool: new Uint8Array(n),
      pending: new Set(),
      whole: true,
      revision: m.revision,
    }
    // raw until the tiles say otherwise
    for (let k = 0; k < n; k++) d.heights[2 * k] = h.stock.thickness
  } else d.header = h
  for (const t of m.tiles) {
    const { i0, i1, j0, j1 } = tileRange(h.nu, h.nv, t.index)
    const w = i1 - i0
    for (let j = j0; j < j1; j++) {
      const row = (j - j0) * w
      for (let i = i0; i < i1; i++) {
        const k = j * h.nu + i
        const q = row + i - i0
        d.heights[2 * k] = t.top[q] ?? h.stock.thickness
        d.heights[2 * k + 1] = t.under?.[q] ?? 0
        d.tool[k] = t.tool[q] ?? 0
      }
    }
    if (!d.whole) d.pending.add(t.index)
  }
  if (m.full) {
    d.whole = true
    d.pending.clear()
  }
  // STQ10: a tilted stock arrives as its surface; a flat one drops it
  d.mesh = h.tilted === true ? (m.mesh ?? d.mesh) : undefined
  d.revision = Math.max(d.revision, m.revision)
  return d
}

/** A pending tile's texel rectangle: `x`, `y`, `width`, `height` (cells). */
export function tileRect(
  header: Pick<SimTilesHeader, 'nu' | 'nv'>,
  index: number,
): { x: number; y: number; width: number; height: number } {
  const { i0, i1, j0, j1 } = tileRange(header.nu, header.nv, index)
  return { x: i0, y: j0, width: i1 - i0, height: j1 - j0 }
}

/**
 * Takes what the GPU owes: `whole` (upload the whole texture) or the pending tiles' rectangles;
 * clears both. Called once per rendered frame, so tile messages between frames coalesce.
 */
export function takePending(
  d: SimSurfaceData,
): { whole: true } | { whole: false; rects: ReturnType<typeof tileRect>[] } {
  if (d.whole) {
    d.whole = false
    d.pending.clear()
    return { whole: true }
  }
  const rects = [...d.pending].map((t) => tileRect(d.header, t))
  d.pending.clear()
  return { whole: false, rects }
}

/**
 * The patch every tile draws (instanced): (SIM_TILE / stride + 1)² vertices at cell offsets
 * `stride` apart, two triangles a quad. `stride` 1 is a vertex per cell; a software renderer draws
 * a coarser one (`patchStride`).
 */
export function patchGeometry(stride = 1): { positions: Float32Array; index: Uint32Array } {
  const m = SIM_TILE / stride
  const n = m + 1
  const positions = new Float32Array(n * n * 3)
  for (let b = 0; b < n; b++)
    for (let a = 0; a < n; a++) {
      const k = 3 * (b * n + a)
      positions[k] = a * stride
      positions[k + 1] = b * stride
    }
  const index = new Uint32Array(m * m * 6)
  let q = 0
  for (let b = 0; b < m; b++)
    for (let a = 0; a < m; a++) {
      const p = b * n + a
      // counter-clockwise from above; the diagonal alternates per cell (no grain along one axis)
      if ((a + b) % 2 === 0) index.set([p, p + 1, p + n + 1, p, p + n + 1, p + n], q)
      else index.set([p, p + 1, p + n, p + 1, p + n + 1, p + n], q)
      q += 6
    }
  return { positions, index }
}

/** A WebGL renderer without a GPU (`UNMASKED_RENDERER_WEBGL`): SwiftShader, llvmpipe, softpipe. */
export function isSoftwareRenderer(name: string | undefined): boolean {
  return name !== undefined && /swiftshader|llvmpipe|softpipe|software/i.test(name)
}

/** Vertices a software renderer is given for the surface (each samples ≈ 25 texels). */
export const SOFTWARE_SURFACE_VERTICES = 40_000

/**
 * The patch's stride for a grid: 1 on a GPU; on a software renderer the smallest power of two
 * that keeps the surface within `SOFTWARE_SURFACE_VERTICES`. A vertex per cell there (up to
 * 2 × 10⁶ vertex shader runs a frame, top and bottom) took seconds a frame and starved the
 * window (hardening DF444). Doc: docs/modes/run-simulation.md#implementation-sm4
 */
export function patchStride(header: Pick<SimTilesHeader, 'nu' | 'nv'>, software: boolean): number {
  if (!software) return 1
  let s = 1
  while (s < SIM_TILE && (header.nu / s) * (header.nv / s) > SOFTWARE_SURFACE_VERTICES) s *= 2
  return s
}

/** Each tile's first cell (i0, j0): the patch's instanced offset. */
export function tileOrigins(header: Pick<SimTilesHeader, 'nu' | 'nv'>): Float32Array {
  const tu = Math.ceil(header.nu / SIM_TILE)
  const tv = Math.ceil(header.nv / SIM_TILE)
  const out = new Float32Array(tu * tv * 2)
  for (let v = 0; v < tv; v++)
    for (let u = 0; u < tu; u++) {
      const k = 2 * (v * tu + u)
      out[k] = u * SIM_TILE
      out[k + 1] = v * SIM_TILE
    }
  return out
}

/** DF1595: a bend of the up face below this (mm, over one cell) draws no edge: scallops, slopes. */
export const SIM_CREASE_FROM = 0.05
/** The bend from which an edge is drawn at full strength (mm). */
export const SIM_CREASE_FULL = 0.25
/** The brightness of a full edge (1 = unshaded). */
export const SIM_CREASE_SHADE = 0.42

/**
 * DF1595: how bright an edge leaves a cell of the up face, `z` beside its four neighbours: the
 * bend (second difference), so an even slope stays unshaded and a groove a cell or two wide or a
 * low step reads as a line. The vertex shader's `simCrease` is this, with the same constants.
 */
export function creaseShade(
  z: number,
  [left, right, down, up]: readonly [number, number, number, number],
): number {
  const bend = Math.max(Math.abs(left + right - 2 * z), Math.abs(down + up - 2 * z))
  const t = (bend - SIM_CREASE_FROM) / (SIM_CREASE_FULL - SIM_CREASE_FROM)
  const u = Math.min(1, Math.max(0, t))
  return 1 - (1 - SIM_CREASE_SHADE) * u * u * (3 - 2 * u)
}

/**
 * The four side walls: per border cell a vertex at the bottom and one at the top (position =
 * cell i, j and 0 = bottom / 1 = top), with the side's outward normal, faces outward.
 */
export function wallGeometry(header: Pick<SimTilesHeader, 'nu' | 'nv'>): {
  positions: Float32Array
  normals: Float32Array
  index: Uint32Array
} {
  const { nu, nv } = header
  const pos: number[] = []
  const nor: number[] = []
  const idx: number[] = []
  const side = (
    cells: [number, number][],
    normal: [number, number, number],
    flip: boolean,
  ): void => {
    const base = pos.length / 3
    for (const [i, j] of cells) {
      pos.push(i, j, 0, i, j, 1)
      nor.push(...normal, ...normal)
    }
    for (let k = 0; k + 1 < cells.length; k++) {
      const a = base + 2 * k
      // a bottom, a + 1 top, a + 2 next bottom, a + 3 next top
      if (flip) idx.push(a, a + 3, a + 2, a, a + 1, a + 3)
      else idx.push(a, a + 2, a + 3, a, a + 3, a + 1)
    }
  }
  const along = (n: number): number[] => Array.from({ length: n }, (_, k) => k)
  // front (y = 0, −Y) and back (+Y) run along +X; left (−X) and right (+X) along +Y
  side(
    along(nu).map((i) => [i, 0]),
    [0, -1, 0],
    false,
  )
  side(
    along(nu).map((i) => [i, nv - 1]),
    [0, 1, 0],
    true,
  )
  side(
    along(nv).map((j) => [0, j]),
    [-1, 0, 0],
    true,
  )
  side(
    along(nv).map((j) => [nu - 1, j]),
    [1, 0, 0],
    false,
  )
  return {
    positions: Float32Array.from(pos),
    normals: Float32Array.from(nor),
    index: Uint32Array.from(idx),
  }
}

/**
 * The pose (stock → MPos, 3 × 4 row by row) moved into the run scene's work coordinates (`−wco`
 * and the zero level added back, as the tool marker), as a column-major 4 × 4 (three.js).
 */
export function simStockMatrix(
  pose: readonly number[],
  offset: readonly [number, number, number],
): number[] {
  const r = (i: number, j: number): number => pose[4 * i + j] ?? 0
  return [
    r(0, 0),
    r(1, 0),
    r(2, 0),
    0,
    r(0, 1),
    r(1, 1),
    r(2, 1),
    0,
    r(0, 2),
    r(1, 2),
    r(2, 2),
    0,
    r(0, 3) + offset[0],
    r(1, 3) + offset[1],
    r(2, 3) + offset[2],
    1,
  ]
}

/**
 * DF227 SM4b: the simulated stock's box in the run scene's work coordinates (the pose's eight
 * corners plus `offset`, as `simStockMatrix` places it): what Fit and the first view frame while
 * a simulated stock exists, instead of the whole travel.
 */
export function simStockBox(
  header: Pick<SimTilesHeader, 'pose' | 'stock'>,
  offset: readonly [number, number, number],
): { min: [number, number, number]; max: [number, number, number] } {
  const p = (i: number, j: number): number => header.pose[4 * i + j] ?? 0
  const { length, width, thickness } = header.stock
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const x of [0, length])
    for (const y of [0, width])
      for (const z of [0, thickness])
        for (let i = 0; i < 3; i++) {
          const v = p(i, 0) * x + p(i, 1) * y + p(i, 2) * z + p(i, 3) + offset[i]!
          min[i] = Math.min(min[i]!, v)
          max[i] = Math.max(max[i]!, v)
        }
  return { min, max }
}

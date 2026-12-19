/**
 * The simulated stock's tile messages (hardening DF227 SM4): the host sends the column map's
 * changed 64 × 64-cell tiles (`top`, `under`, `tool`) to the windows, at most 10 Hz and about
 * 1 MB/s, with a full snapshot when the stock is laid, reset, re-gridded or a window asks for one.
 * Each message carries the map's header (grid, stock, pose), so a window that missed the start
 * still draws the stock right. Doc: docs/modes/run-simulation.md#where-it-runs,
 * #implementation-sm4
 *
 * Pure and headless: the host builds the message, the renderer applies it.
 */
import { z } from 'zod'
import { PART_CORNERS } from '../../plan/alignment.dto'
import { type ColumnMap, SIM_PRESETS, SIM_TILE, type SimPreset } from './column-map'

/**
 * Hardening DF915: what a laid setup's work zero is on, as the plan resolves it
 * (`setupAlignment`): the stock corner (the up face's front-left one, the default zero), a corner
 * of the part frame (PF4, as the up face lies on the machine), or elsewhere (an X/Y offset or an
 * alignment point). The simulation's "Zero at …" action is labelled by it, so its label and the
 * G54 it sets come from one resolution (docs/modes/run-simulation.md#implementation-sm4b).
 */
export const SIM_ZERO_ON = ['stockCorner', ...PART_CORNERS, 'planned'] as const
export type SimZeroOn = (typeof SIM_ZERO_ON)[number]

/** The tile stream's byte budget per second (docs/modes/run-simulation.md#performance-budget). */
export const SIM_TILE_BYTES_PER_S = 1_000_000
/**
 * STQ10: a tilted stock's surface goes to the windows at most this often (ms) while it is cut:
 * meshing the truth takes tens of ms on the machine host's thread.
 */
export const SIM_MESH_MS = 500
/** Bytes a tile costs on the wire per cell: `top` 4, `tool` 1, `under` 4 when not all zero. */
const TOP_BYTES = 5
const UNDER_BYTES = 4

export const SIM_PRESET_NAMES = Object.keys(SIM_PRESETS) as SimPreset[]

const Num = z.number().refine(Number.isFinite, 'must be finite')

export const SimTileSchema = z.object({
  /** Row-major tile index (`v · tilesU + u`). */
  index: z.number().int().nonnegative(),
  /** The tile's cells row by row (its own width: ≤ `SIM_TILE`, the last column of tiles less). */
  top: z.instanceof(Float32Array),
  /** −bottom per cell; absent: all 0 (nothing cut from below in this tile). */
  under: z.instanceof(Float32Array).exactOptional(),
  /** The tool that last cut each cell (0 = raw). */
  tool: z.instanceof(Uint8Array),
})
export type SimTile = z.output<typeof SimTileSchema>

export const SimTilesHeaderSchema = z.object({
  /** One id per laid stock (a new connection, a preset change): the renderer starts over. */
  id: z.number().int(),
  nu: z.number().int().positive(),
  nv: z.number().int().positive(),
  cell: Num,
  preset: z.enum(SIM_PRESET_NAMES as [SimPreset, ...SimPreset[]]),
  stock: z.object({ length: Num, width: Num, thickness: Num }),
  /**
   * The pose: stock frame → physical machine frame (MPos, mm), a 3 × 4 matrix row by row
   * (`p = R · s + t`).
   */
  pose: z.array(Num).length(12),
  /** The tool cuts from below in the stock frame (a bottom setup). */
  fromBelow: z.boolean(),
  /**
   * DF227 SM4b: the setup's work zero on the laid stock (MPos, mm; `SimulationSetup.workZero`),
   * for "Zero at …"; absent: unknown.
   */
  workZero: z.tuple([Num, Num, Num]).exactOptional(),
  /** Hardening DF915: what `workZero` is on; the action's label names it. */
  zeroOn: z.enum(SIM_ZERO_ON).exactOptional(),
  /**
   * DF227 SM7: the tool ids by the `tool` byte (index 0 is byte 1, plan-wide), for the Tool
   * colours' legend; absent: none cut yet.
   */
  tools: z.array(z.string().max(200)).max(255).exactOptional(),
  /** DF227 SM7: the plan simulated (its part is the Deviation colours' design). */
  planId: z.string().max(200).exactOptional(),
  /** DF227 SM8: practice errors are on (the stock lies misplaced, each tool has a length). */
  practice: z.literal(true).exactOptional(),
  /** DF227 SM8: Reset stock lays the stock as cut so far (the start state). */
  asCut: z.literal(true).exactOptional(),
  /**
   * STQ10: a tilted setup is laid on its fixture: the message carries the stock's surface
   * (`mesh`) instead of tiles, and `pose` is the posed stock's (the lay and the fixture's turn).
   */
  tilted: z.literal(true).exactOptional(),
})
export type SimTilesHeader = z.output<typeof SimTilesHeaderSchema>

export const SimTilesSchema = z.object({
  header: SimTilesHeaderSchema,
  /** The map's revision these tiles bring the window to (or past, while tiles are still owed). */
  revision: z.number().int(),
  /** Every tile of the map is in this message (the window may drop what it had). */
  full: z.boolean(),
  tiles: z.array(SimTileSchema),
  /**
   * STQ10: a tilted stock's surface (`header.tilted`): the truth's closed mesh in the part frame
   * (the stock top at z = 0), drawn through `pose`.
   */
  mesh: z
    .object({
      positions: z.custom<Float32Array>((v) => v instanceof Float32Array),
      indices: z.custom<Uint32Array>((v) => v instanceof Uint32Array),
    })
    .exactOptional(),
})
export type SimTiles = z.output<typeof SimTilesSchema>

/** The cell range of tile `index`: `[i0, i1)` × `[j0, j1)`. */
export function tileRange(
  nu: number,
  nv: number,
  index: number,
): { i0: number; i1: number; j0: number; j1: number } {
  const tilesU = Math.ceil(nu / SIM_TILE)
  const u = index % tilesU
  const v = Math.floor(index / tilesU)
  const i0 = u * SIM_TILE
  const j0 = v * SIM_TILE
  return { i0, i1: Math.min(nu, i0 + SIM_TILE), j0, j1: Math.min(nv, j0 + SIM_TILE) }
}

/** Copies tile `index` of `map` out (its own arrays: they cross a process as they are). */
export function tileOf(map: ColumnMap, index: number): SimTile {
  const { i0, i1, j0, j1 } = tileRange(map.nu, map.nv, index)
  const w = i1 - i0
  const n = w * (j1 - j0)
  const top = new Float32Array(n)
  const under = new Float32Array(n)
  const tool = new Uint8Array(n)
  let cut = false
  for (let j = j0; j < j1; j++) {
    const from = j * map.nu + i0
    const at = (j - j0) * w
    top.set(map.top.subarray(from, from + w), at)
    under.set(map.under.subarray(from, from + w), at)
    tool.set(map.tool.subarray(from, from + w), at)
  }
  for (let k = 0; k < n && !cut; k++) cut = under[k] !== 0
  return { index, top, ...(cut ? { under } : {}), tool }
}

/** A tile's size on the wire (bytes). */
export function tileBytes(t: SimTile): number {
  return t.top.length * TOP_BYTES + (t.under === undefined ? 0 : t.under.length * UNDER_BYTES)
}

/**
 * The tiles to send now: every dirty one when `full` (a snapshot: every tile of the map), else
 * the oldest dirty ones within `budget` bytes (at least one); the rest stay dirty for the next
 * message. Undefined: nothing to send.
 */
export function takeTiles(
  map: ColumnMap,
  header: SimTilesHeader,
  full: boolean,
  budget: number,
): SimTiles | undefined {
  if (full) {
    map.takeDirtyTiles()
    const all = map.tilesU * map.tilesV
    const tiles: SimTile[] = []
    for (let t = 0; t < all; t++) tiles.push(tileOf(map, t))
    return { header, revision: map.revision, full: true, tiles }
  }
  const dirty = map.takeDirtyTiles()
  if (dirty.length === 0) return undefined
  const tiles: SimTile[] = []
  let bytes = 0
  let k = 0
  for (; k < dirty.length; k++) {
    if (tiles.length > 0 && bytes >= budget) break
    const t = tileOf(map, dirty[k]!)
    bytes += tileBytes(t)
    tiles.push(t)
  }
  // the ones left over stay owed, oldest first
  map.markDirty(dirty.slice(k))
  return { header, revision: map.revision, full: false, tiles }
}

/**
 * DF227 SM7: the whole column map for `design.reference.compare { source: simulation }` (the
 * machine host's `simStock { map }` reply; never in a command result, deviation.md DV-C).
 */
export const SimStockMapSchema = z.object({
  planId: z.string().max(200).exactOptional(),
  stock: z.object({ length: Num, width: Num, thickness: Num }),
  cell: Num,
  nu: z.number().int().positive(),
  nv: z.number().int().positive(),
  top: z.instanceof(Float32Array),
  under: z.instanceof(Float32Array),
  tool: z.instanceof(Uint8Array),
  /** The tool ids by the `tool` byte (index 0 is byte 1). */
  tools: z.array(z.string()),
  revision: z.number().int(),
})
export type SimStockMap = z.output<typeof SimStockMapSchema>

/** A copy of `map` for the compare (its own arrays: the simulation goes on cutting). */
export function simStockMapOf(
  map: ColumnMap,
  stock: SimStockMap['stock'],
  tools: readonly string[],
  planId: string | undefined,
): SimStockMap {
  return {
    ...(planId === undefined ? {} : { planId }),
    stock: { ...stock },
    cell: map.cell,
    nu: map.nu,
    nv: map.nv,
    top: map.top.slice(),
    under: map.under.slice(),
    tool: map.tool.slice(),
    tools: [...tools],
    revision: map.revision,
  }
}

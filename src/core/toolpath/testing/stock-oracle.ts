/**
 * The stock oracle (test-only, headless): programs cut "before" a recut, then the recut program
 * "after", against a reference (what the stock must look like at the end), on the test heightmap
 * (`Heightmap`, 0.05–0.1 mm). It reports the area cut deeper than the reference (gouge), the area
 * left higher (leftover), the rapids that would remove material and, per feed move, how much of
 * it removes nothing (the air feed). One helper for the cut-state tests (C4, DF246, DF250) and the
 * claim-vs-simulation corpus check (`plan/stock-consistency*.test.ts`).
 * Doc: docs/conventions/testing.md#stock-oracle
 */
import type { Vec3 } from '../../geometry/model'
import type { Move, Toolpath, ToolpathTool } from '../model'
import { parseGcode } from './gcode'
import { Heightmap, samples, steps } from './oracles'

/** One tool's moves in stock coordinates (Z0 = the raw top), as `heightDifference` takes them. */
export interface Sweep {
  readonly tool: ToolpathTool
  readonly tp: Toolpath
}

export interface StockOracleOptions {
  /** The heightmap's extent from the origin (mm). */
  readonly size: { readonly length: number; readonly width: number }
  /** Heightmap cell and sample spacing (mm); default 0.05. */
  readonly cell?: number
  /**
   * Height difference (mm) that counts as a gouge or leftover, and the depth a rapid may touch
   * before it counts as in material; default 0.01.
   */
  readonly tolerance?: number
  /**
   * How much smaller (mm, on the diameter) the probing tool is than the cutting one: a sliver at
   * the disc's edge is the sampling's, not material; default 2 × `tolerance`.
   */
  readonly slim?: number
  /** A feed sample removing at most this much (mm) is in the air; default `tolerance`. */
  readonly airDepth?: number
  /** The tools whose air feed `air` sums (default: every tool; `feeds` keeps them all). */
  readonly airTools?: (tool: ToolpathTool) => boolean
}

/** One feed move of the "after" program as the oracle replayed it. */
export interface FeedStep {
  readonly tool: ToolpathTool
  /** First and last sample (for an arc: its ends). */
  readonly from: Vec3
  readonly to: Vec3
  /** The most the probing tool removes at any sample (mm; 0: the whole move is in the air). */
  readonly most: number
  /** Length along the samples (mm, 3D). */
  readonly length: number
  /** Of `length`, the pieces ending at a sample that removes at most `airDepth` (mm, 3D). */
  readonly air: number
}

export interface Replay {
  /** Rapid moves that would remove material. */
  readonly rapidsInMaterial: number
  /** Every feed move, in program order. */
  readonly feeds: readonly FeedStep[]
  /** Feed length (mm, 3D) that removes nothing, over `airTools`. */
  readonly air: number
  /** Feed length (mm, 3D) over `airTools`. */
  readonly feed: number
}

export interface StockOracle extends Replay {
  /** Area (mm²) cut deeper than the reference. */
  readonly gouge: number
  /** Area (mm²) left higher than the reference (material left over). */
  readonly left: number
}

const defaults = (o: StockOracleOptions) => {
  const tolerance = o.tolerance ?? 0.01
  return {
    cell: o.cell ?? 0.05,
    tolerance,
    slim: o.slim ?? 2 * tolerance,
    airDepth: o.airDepth ?? tolerance,
    airTools: o.airTools ?? (() => true),
  }
}

/** A heightmap of `size` with every sweep's feed moves cut in, in order. */
export function sweptStock(sweeps: readonly Sweep[], options: StockOracleOptions): Heightmap {
  const { cell } = defaults(options)
  const hm = new Heightmap(options.size.length, options.size.width, cell)
  for (const s of sweeps) hm.sweep(s.tool, s.tp, cell)
  return hm
}

/**
 * Replays `after` over `hm` move by move (changing it): a rapid is checked against the stock as
 * it is, a feed move probes each sample (before cutting it) and then cuts it.
 */
export function replay(
  hm: Heightmap,
  after: readonly Sweep[],
  options: StockOracleOptions,
): Replay {
  const { cell, tolerance, slim: narrower, airDepth, airTools } = defaults(options)
  let rapidsInMaterial = 0
  let air = 0
  let feed = 0
  const feeds: FeedStep[] = []
  for (const p of after) {
    const slim = { ...p.tool, diameter: p.tool.diameter - narrower }
    const counted = airTools(p.tool)
    for (const st of steps(p.tp)) {
      const pts = samples(st, cell)
      if (st.move.kind === 'rapid') {
        if (pts.some((q) => hm.probe(slim, q) > tolerance)) rapidsInMaterial++
        continue
      }
      let most = 0
      let length = 0
      let inAir = 0
      for (let k = 0; k < pts.length; k++) {
        const q = pts[k]!
        const d = hm.probe(slim, q)
        most = Math.max(most, d)
        if (k > 0) {
          const a = pts[k - 1]!
          const l = Math.hypot(q[0] - a[0], q[1] - a[1], q[2] - a[2])
          length += l
          if (d <= airDepth) inAir += l
        }
        hm.stamp(p.tool, q)
      }
      feeds.push({ tool: p.tool, from: pts[0]!, to: pts.at(-1)!, most, length, air: inAir })
      if (counted) {
        air += inAir
        feed += length
      }
    }
  }
  return { rapidsInMaterial, feeds, air, feed }
}

/**
 * `before` (cut in order), then `after` replayed (`replay`), against `reference` swept on the raw
 * stock: gouge and leftover areas, rapids in material, the air feed. A reference that should keep
 * what the earlier runs cut beyond the edited design lists those runs first.
 */
export function stockOracle(
  before: readonly Sweep[],
  after: readonly Sweep[],
  reference: readonly Sweep[],
  options: StockOracleOptions,
): StockOracle {
  const { cell, tolerance } = defaults(options)
  const hm = sweptStock(before, options)
  const r = replay(hm, after, options)
  const ref = sweptStock(reference, options)
  let gouge = 0
  let left = 0
  for (let i = 0; i < hm.z.length; i++) {
    if (hm.z[i]! < ref.z[i]! - tolerance) gouge++
    if (hm.z[i]! > ref.z[i]! + tolerance) left++
  }
  return { ...r, gouge: gouge * cell * cell, left: left * cell * cell }
}

/** A program's tools and moves as the G-code reader gives them (one sweep per tool change). */
export const gcodeSweeps = (text: string): Sweep[] =>
  parseGcode(text).map((p) => ({ tool: p.tool, tp: p.toolpath }))

/**
 * A program's moves per tool change in stock coordinates: each one's Z shifted by the "Z0 … below
 * the stock top" line before it (a tool loaded twice may be zeroed on two surfaces); `cones` gives the real tool by its name (the G-code
 * reader takes every tool for a flat end mill or a drill).
 */
export function programCuts(
  text: string,
  cones: Readonly<Record<string, ToolpathTool>> = {},
): Sweep[] {
  const below: number[] = []
  let said = 0
  for (const [line, z] of text.matchAll(
    /^\((?:DFYOM TOOL CHANGE \d+:.*|Z0 for tool \d+: .*?([\d.]+) below the(?: stock top)?\))$/gm,
  ))
    if (line.startsWith('(Z0')) said = Number(z)
    else {
      below.push(said)
      said = 0
    }
  const names = new Map<string, string>()
  for (const m of text.matchAll(/^\(Tool (\d+): (.*?), dia /gm)) names.set(`T${m[1]}`, m[2]!)
  return parseGcode(text).map((p, k) => {
    const dz = below[k] ?? 0
    const cone = cones[names.get(p.tool.id) ?? '']
    const shift = (m: Move): Move =>
      m.kind === 'drill' ? m : { ...m, to: [m.to[0], m.to[1], m.to[2] - dz] }
    return {
      tool: cone === undefined ? p.tool : { ...cone, id: p.tool.id },
      tp: {
        ...p.toolpath,
        passes: p.toolpath.passes.map((x) => ({ ...x, moves: x.moves.map(shift) })),
      },
    }
  })
}

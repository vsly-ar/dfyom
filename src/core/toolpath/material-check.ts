/**
 * The material check (hardening DF224): a setup's program, move by move in machining order, over
 * its in-process stock (the setup's own cuts so far, earlier setups of the same face, other tiles
 * included). A **travel** move (a rapid) must stay `TRAVEL_MARGIN` above the material under the
 * tool; the rapid that ends a descent onto the cut that follows it (the approach) only above it. A
 * **cutting** move (feed, ramp, plunge, drill cycle) must not meet material above the tool's
 * cutting height (a V-bit's cone, an end mill's flutes): there the shank or the holder would hit
 * it, as a V-bit did that re-entered a chamfer under the next tile's uncut ledge (TG #614).
 * Pure, headless, float64. Doc: docs/modes/safe-links.md#material-check-df224
 *
 * The field is `StockHeights`: an upper bound of the material's top per 0.5 mm cell. The check
 * reads it `FOOTPRINT_INSET` inside the tool's radius, so a wall the tool passes at its radius
 * (a cell straddling it keeps the wall's height) is not taken for material under the tool.
 */
import type { Move, Toolpath, ToolpathTool, Vec3 } from './model'
import {
  feedPieces,
  STOCK_CELL,
  StockHeights,
  toolSurface,
  type FieldExtent,
} from './stock-heights'

/** Travel (rapids) stays this far above the material under the tool (mm; TG #616). */
export const TRAVEL_MARGIN = 1
/** The check reads the field this far inside the tool's radius (mm; two field cells). */
export const FOOTPRINT_INSET = 2 * STOCK_CELL
/** Float and field slack (mm). */
const SLACK = 0.05

/** One toolpath of the setup in machining order, in the setup's WCS. */
export interface MaterialOperation {
  readonly tool: ToolpathTool
  readonly toolpath: Toolpath
  /** Already cut (DF135) or not in the program: it lowers the field, it is not checked. */
  readonly skip?: boolean
}

export interface MaterialHit {
  /** Index into the checked operations. */
  readonly index: number
  readonly kind: 'travel' | 'cut'
  /** Where the tool tip is (WCS, mm). */
  readonly at: Vec3
  /** The material's top there (mm). */
  readonly material: number
  /** The lowest the material may be: the tip + the margin (travel) or + the cutting height. */
  readonly limit: number
}

/**
 * How high above its tip a tool cuts (mm): a chamfer mill's cone, else its flutes (unknown or 0:
 * no limit).
 */
export function cuttingHeight(tool: ToolpathTool): number {
  if (tool.type === 'chamferMill') {
    const half = ((tool.angle ?? 90) * Math.PI) / 360
    const cone = (tool.diameter / 2 - (tool.tipDiameter ?? 0) / 2) / Math.tan(half)
    return tool.fluteLength > 0 ? Math.min(cone, tool.fluteLength) : cone
  }
  return tool.fluteLength > 0 ? tool.fluteLength : Infinity
}

/** Every move of a toolpath in order. */
const flat = (tp: Toolpath): Move[] => tp.passes.flatMap((p) => p.moves)

function extentOf(tps: readonly Toolpath[], grow: number, size: readonly [number, number]) {
  let minX = 0
  let minY = 0
  let maxX = size[0]
  let maxY = size[1]
  for (const tp of tps)
    for (const m of flat(tp)) {
      const p = m.kind === 'drill' ? m.at : m.to
      minX = Math.min(minX, p[0])
      minY = Math.min(minY, p[1])
      maxX = Math.max(maxX, p[0])
      maxY = Math.max(maxY, p[1])
    }
  return { minX: minX - grow, minY: minY - grow, maxX: maxX + grow, maxY: maxY + grow }
}

/**
 * The highest material within `radius` of the XY segment a–b, less the tool's lower surface at
 * its distance (`under`: a V-bit's cone clears the material beside its tip); −∞ when none.
 */
function highest(
  f: StockHeights,
  a: Vec3,
  b: Vec3,
  radius: number,
  under: (rho: number) => number = () => 0,
): number {
  if (!(radius > 0)) return -Infinity
  const c = f.cell
  const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - radius) / c) - f.i0)
  const i1 = Math.min(f.nx - 1, Math.floor((Math.max(a[0], b[0]) + radius) / c) - f.i0)
  const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - radius) / c) - f.j0)
  const j1 = Math.min(f.ny - 1, Math.floor((Math.max(a[1], b[1]) + radius) / c) - f.j0)
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  const r2 = radius * radius
  let top = -Infinity
  for (let j = j0; j <= j1; j++) {
    const py = (f.j0 + j + 0.5) * c - a[1]
    for (let i = i0; i <= i1; i++) {
      const k = j * f.nx + i
      const h = f.top[k]!
      if (h <= top) continue
      const px = (f.i0 + i + 0.5) * c - a[0]
      let t = l2 > 0 ? (px * dx + py * dy) / l2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const ex = px - t * dx
      const ey = py - t * dy
      const d2 = ex * ex + ey * ey
      // the field holds a cell at its farthest corner: the tool is read there too
      if (d2 <= r2) top = Math.max(top, h - under(Math.sqrt(d2) + c * Math.SQRT2))
    }
  }
  return top
}

/** The field of a setup: the stock's top at Z0 over `size` from `origin` (−zero), in the WCS. */
export function materialField(
  size: readonly [number, number],
  origin: readonly [number, number],
  tps: readonly Toolpath[],
  radius: number,
): StockHeights {
  const extent: FieldExtent = extentOf(tps, radius + 2 * STOCK_CELL, size)
  return new StockHeights([size[0], size[1]], extent, STOCK_CELL, [origin[0], origin[1]])
}

/** Lowers the field by a toolpath (an earlier setup's, or a skipped operation's). */
export function cutField(f: StockHeights, tool: ToolpathTool, tp: Toolpath): void {
  // no pinning: a freed piece is not material in the way of a later move
  f.cut(tool, undefined, flat(tp), -Infinity)
}

/**
 * The first travel hit and the first cutting hit of each checked operation, cutting the field as
 * the program goes.
 */
export function materialHits(f: StockHeights, ops: readonly MaterialOperation[]): MaterialHit[] {
  const hits: MaterialHit[] = []
  ops.forEach((op, index) => {
    const moves = flat(op.toolpath)
    if (op.skip === true) {
      f.cut(op.tool, undefined, moves, -Infinity)
      return
    }
    const R = op.tool.diameter / 2 - FOOTPRINT_INSET
    const height = cuttingHeight(op.tool)
    const under = (rho: number) => toolSurface(op.tool, rho)
    let travel: MaterialHit | undefined
    let cutting: MaterialHit | undefined
    let at: Vec3 | undefined
    for (let n = 0; n < moves.length; n++) {
      const m = moves[n]!
      if (m.kind === 'rapid') {
        const vertical =
          at !== undefined && Math.abs(m.to[0] - at[0]) < 1e-9 && Math.abs(m.to[1] - at[1]) < 1e-9
        // a retract straight up leaves the material: nothing to check
        if (at !== undefined && travel === undefined && !(vertical && m.to[2] >= at[2])) {
          // the approach: a descent onto the cut that follows may end just above the material
          const next = moves[n + 1]
          const approach = vertical && next !== undefined && next.kind !== 'rapid'
          const margin = approach ? 0 : TRAVEL_MARGIN
          const low: Vec3 = m.to[2] <= at[2] ? m.to : at
          // a horizontal move from a cut's end: its start is where the tool already is
          const top = vertical ? highest(f, m.to, m.to, R, under) : highest(f, at, m.to, R, under)
          if (top > low[2] - margin + SLACK)
            travel = { index, kind: 'travel', at: low, material: top, limit: low[2] - margin }
        }
        at = m.to
        continue
      }
      if (cutting === undefined && Number.isFinite(height)) {
        const pieces: Parameters<typeof feedPieces>[2] = []
        feedPieces(at, m, pieces)
        for (const p of pieces) {
          const top = highest(f, [p.ax, p.ay, p.zMin], [p.bx, p.by, p.zMin], R)
          if (top > p.zMin + height + SLACK) {
            cutting = {
              index,
              kind: 'cut',
              at: [p.ax, p.ay, p.zMin],
              material: top,
              limit: p.zMin + height,
            }
            break
          }
        }
      }
      at = f.cut(op.tool, at, [m], -Infinity) ?? at
    }
    if (travel !== undefined) hits.push(travel)
    if (cutting !== undefined) hits.push(cutting)
  })
  return hits
}

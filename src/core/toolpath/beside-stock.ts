/**
 * DF987: a descent beside standing stock. A tool coming down past the stock's edge passes the
 * stock's whole side, whose place is known no better than the stock lies in its clamps and to its
 * nominal size: at rapid it stays `TRAVEL_MARGIN` (1 mm) clear of it sideways, or goes down at the
 * plunge feed. The one rule of the generators (`besideStock`) and the material check
 * (`StockSides.standing`): the stock is read as if it reached up to 1 mm past its nominal edge, as
 * high as it stands there, less what the program's own fed moves already cut through that strip
 * (so a low entry into a column a feed has cleared stays a rapid). A wall the program cut inside
 * the stock is no stock side: its place is known.
 * Doc: docs/modes/safe-links.md#beside-the-stock-df987
 *
 * Pure, headless.
 */
import type { Vec2 } from '../geometry/model'
import type { LineMove, Move, Pass, ToolpathTool, Vec3 } from './model'
import { moveEnd } from './stats'
import { feedPieces } from './stock-heights'
import { reachSurface, toolProfile } from './tool-profile'

/** A rapid descent past the stock's edge keeps this far from its side (mm): `TRAVEL_MARGIN`. */
export const BESIDE_MARGIN = 1
/** How far over the stock's top the rapid part of a descent beside it ends (mm): `APPROACH_MARGIN`. */
const OVER_TOP = 0.5
/** The strip past the edge is read at points this far apart (mm). */
const STEP = 0.25
/** Less contact than this (mm) is none: float and rounding to the program's decimals. */
const SLACK = 0.05
/** The stock's height at its edge is read this far inside (mm). */
const INSIDE = 1e-6

/** The stock's rectangle in the frame of the moves. */
export interface StockRect {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

type Piece = Parameters<typeof feedPieces>[2][number]
interface Cut {
  readonly piece: Piece
  readonly radius: number
  readonly surface: (rho: number) => number
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/** Distance from (x, y) to a piece's segment. */
function distance(p: Piece, x: number, y: number): number {
  const dx = p.bx - p.ax
  const dy = p.by - p.ay
  const l2 = dx * dx + dy * dy
  const t = l2 > 0 ? clamp(((x - p.ax) * dx + (y - p.ay) * dy) / l2, 0, 1) : 0
  return Math.hypot(x - p.ax - t * dx, y - p.ay - t * dy)
}

/** The strip past the stock's edge as a program goes: what its fed moves have cut through it. */
export class StockSides {
  private readonly cuts: Cut[] = []
  constructor(readonly rect: StockRect) {}

  /** Records a fed move (from `from`); a rapid cuts nothing. */
  cut(tool: ToolpathTool, from: Vec3 | undefined, m: Move): void {
    const pieces: Piece[] = []
    feedPieces(from, m, pieces)
    if (pieces.length === 0) return
    const { radius, surface } = toolProfile(tool)
    const { x0, y0, x1, y1 } = this.rect
    for (const p of pieces)
      if (
        Math.min(p.ax, p.bx) - radius < x0 ||
        Math.max(p.ax, p.bx) + radius > x1 ||
        Math.min(p.ay, p.by) - radius < y0 ||
        Math.max(p.ay, p.by) + radius > y1
      )
        this.cuts.push({ piece: p, radius, surface })
  }

  /**
   * The highest stock side (mm) a tool going down at `at` to `z` comes closer to than
   * `BESIDE_MARGIN`, undefined when none: `top(x, y)` is the material's height just inside the
   * stock's edge.
   */
  standing(
    tool: ToolpathTool,
    at: Vec2,
    z: number,
    top: (x: number, y: number) => number,
  ): number | undefined {
    const { x0, y0, x1, y1 } = this.rect
    const R = tool.diameter / 2
    const [x, y] = at
    if (x - R >= x0 && x + R <= x1 && y - R >= y0 && y + R <= y1) return undefined
    if (x - R >= x1 + BESIDE_MARGIN || x + R <= x0 - BESIDE_MARGIN) return undefined
    if (y - R >= y1 + BESIDE_MARGIN || y + R <= y0 - BESIDE_MARGIN) return undefined
    const under = reachSurface(toolProfile(tool))
    const near = this.cuts.filter(
      ({ piece: p, radius }) => distance(p, x, y) < radius + R + p.extra,
    )
    let highest: number | undefined
    // rings from the tool's edge in, the directions square to the stock's sides among their points
    for (let rho = R - SLACK; rho > 0; rho -= STEP) {
      const lowest = z + under(rho) + SLACK
      const n = 4 * Math.ceil((Math.PI * rho) / 2 / STEP)
      for (let k = 0; k < n; k++) {
        const px = x + rho * Math.cos((2 * Math.PI * k) / n)
        const py = y + rho * Math.sin((2 * Math.PI * k) / n)
        const out = Math.hypot(px - clamp(px, x0, x1), py - clamp(py, y0, y1))
        // on the stock: the height under the tool is the material check's own
        if (out < 1e-9 || out >= BESIDE_MARGIN) continue
        const stands = top(clamp(px, x0 + INSIDE, x1 - INSIDE), clamp(py, y0 + INSIDE, y1 - INSIDE))
        if (stands <= lowest || (highest !== undefined && stands <= highest)) continue
        const cut = near.some(({ piece: p, radius, surface }) => {
          const d = distance(p, px, py) + p.extra
          return d <= radius + 1e-6 && p.z + surface(Math.min(d, radius)) <= lowest
        })
        if (!cut) highest = stands
      }
    }
    return highest
  }
}

/**
 * The passes with every rapid descent that comes too close to the stock's side going down at the
 * plunge feed from `OVER_TOP` over the stock's `top`: the generators' side of the rule, over their
 * finished moves, whatever made them. They know the nominal stock only, so a side counts as
 * standing full height. The same array when nothing changed.
 */
export function besideStock(
  passes: readonly Pass[],
  tool: ToolpathTool,
  stock: { readonly rect: StockRect; readonly top: number },
  plungeRate: number,
): readonly Pass[] {
  const sides = new StockSides(stock.rect)
  const over = stock.top + OVER_TOP
  let at: Vec3 | undefined
  let changed = false
  const out = passes.map((pass) => {
    const moves: Move[] = []
    for (const m of pass.moves) {
      const down =
        m.kind === 'rapid' &&
        at !== undefined &&
        m.to[2] < Math.min(at[2], stock.top - SLACK) &&
        Math.hypot(m.to[0] - at[0], m.to[1] - at[1]) < 1e-6 &&
        sides.standing(tool, [m.to[0], m.to[1]], m.to[2], () => stock.top) !== undefined
      if (down && at !== undefined) {
        changed = true
        if (at[2] > over + 1e-9) moves.push({ ...m, to: [m.to[0], m.to[1], over] })
        const fed: LineMove = { kind: 'line', to: m.to, feed: plungeRate, role: 'approach' }
        moves.push(fed)
        sides.cut(tool, at, fed)
      } else {
        moves.push(m)
        sides.cut(tool, at, m)
      }
      at = moveEnd(m)
    }
    return { ...pass, moves }
  })
  return changed ? out : passes
}

/** How far over the stock's bottom level a rapid descent ends (mm): the bed is there. */
export const OVER_BOTTOM = 0.5

/**
 * DF1157: in a trusted setup the fed straight descents outside the stock, the tool at least
 * `BESIDE_MARGIN` clear of its sides, go at rapid to `OVER_BOTTOM` over the stock's bottom level;
 * what is left below is fed as before. The same array when nothing changed.
 * Doc: docs/modes/safe-links.md#nothing-but-the-setup-df1157
 */
export function freeDescents(
  passes: readonly Pass[],
  tool: ToolpathTool,
  stock: { readonly rect: StockRect; readonly bottom: number },
): readonly Pass[] {
  const { x0, y0, x1, y1 } = stock.rect
  const clearOf = tool.diameter / 2 + BESIDE_MARGIN - 1e-6
  let at: Vec3 | undefined
  let changed = false
  const out = passes.map((pass) => {
    const moves: Move[] = []
    for (const m of pass.moves) {
      const [x, y, z] = moveEnd(m)
      const free = Math.max(z, stock.bottom + OVER_BOTTOM)
      if (
        m.kind === 'line' &&
        at !== undefined &&
        Math.hypot(x - at[0], y - at[1]) < 1e-9 &&
        free < at[2] - 1e-9 &&
        Math.hypot(x - clamp(x, x0, x1), y - clamp(y, y0, y1)) >= clearOf
      ) {
        changed = true
        moves.push({ kind: 'rapid', to: [x, y, free], role: 'approach' })
        if (z < free - 1e-9) moves.push(m)
      } else moves.push(m)
      at = [x, y, z]
    }
    return { ...pass, moves }
  })
  return changed ? out : passes
}

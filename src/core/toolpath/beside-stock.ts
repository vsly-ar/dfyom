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

/** DF1158: a way round 1 mm clear of the stock's side is worth this many seconds of rapids. */
const ROUND_COST = 0.5

/** A box in the frame of the moves: its least and its greatest corner. */
export type Box = readonly [Vec2, Vec2]

/** Whether the segment from `a` to `b` stays out of the box (its bounds: rather too much). */
const misses = ([lo, hi]: Box, a: Vec2, b: Vec2): boolean =>
  [0, 1].some((i) => Math.max(a[i]!, b[i]!) < lo[i]! || Math.min(a[i]!, b[i]!) > hi[i]!)

/**
 * DF1157: in a trusted setup the fed straight descents outside the stock, the tool at least
 * `BESIDE_MARGIN` clear of its sides, go at rapid to `OVER_BOTTOM` over the stock's bottom level;
 * what is left below is fed as before. DF1158: nearer to a side, but wholly beside it, they go
 * down at rapid straight out from it, `BESIDE_MARGIN` clear, and in at `round.feed`, from over the
 * stock's top alone, where that is quicker and never through a box of `round.blocked`. Without
 * `round` they stay fed. The same array when nothing changed.
 * Doc: docs/modes/safe-links.md#nothing-but-the-setup-df1157
 */
export function freeDescents(
  passes: readonly Pass[],
  tool: ToolpathTool,
  stock: { readonly rect: StockRect; readonly top: number; readonly bottom: number },
  round?: { readonly feed: number; readonly blocked: readonly Box[] },
): readonly Pass[] {
  const { x0, y0, x1, y1 } = stock.rect
  const R = tool.diameter / 2
  /** DF1158: where the tool goes down beside its entry (x, y). */
  const beside = (x: number, y: number): Vec2 | undefined => {
    const dx = x - clamp(x, x0, x1)
    const dy = y - clamp(y, y0, y1)
    const d = Math.hypot(dx, dy)
    if (round === undefined || d < R - 1e-6) return undefined
    const k = (R + BESIDE_MARGIN + SLACK) / d - 1
    const q: Vec2 = [x + dx * k, y + dy * k]
    return round.blocked.every((b) => misses(b, [x, y], q)) ? q : undefined
  }
  const clearOf = R + BESIDE_MARGIN - 1e-6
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
        free < at[2] - 1e-9
      ) {
        const clear = Math.hypot(x - clamp(x, x0, x1), y - clamp(y, y0, y1)) >= clearOf
        const q = clear || at[2] < stock.top - 1e-9 ? undefined : beside(x, y)
        if (clear) {
          changed = true
          moves.push({ kind: 'rapid', to: [x, y, free], role: 'approach' })
          if (z < free - 1e-9) moves.push(m)
        } else if (
          round !== undefined &&
          q !== undefined &&
          ((at[2] - free) / m.feed - Math.hypot(q[0] - x, q[1] - y) / round.feed) * 60 > ROUND_COST
        ) {
          changed = true
          moves.push({ kind: 'rapid', to: [q[0], q[1], at[2]], role: 'traverse' })
          moves.push({ kind: 'rapid', to: [q[0], q[1], free], role: 'approach' })
          moves.push({ kind: 'line', to: [x, y, free], feed: round.feed, role: 'approach' })
          if (z < free - 1e-9) moves.push(m)
        } else moves.push(m)
      } else moves.push(m)
      at = [x, y, z]
    }
    return { ...pass, moves }
  })
  return changed ? out : passes
}

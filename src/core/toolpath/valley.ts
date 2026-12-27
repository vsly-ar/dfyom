/**
 * The valley two floors meet in (SL10): each is cleared by itself and leaves its last step at the
 * shared line, so a fin stands along it that the slope finish takes in one go. `ValleyMeter` reads
 * how deep it cuts there off the setup's stock, along the moves. Pure, headless, float64.
 * Doc: docs/modes/sloped-floor.md#the-valley-of-two-slopes-sl10
 */
import type { ToolpathTool, Vec2 } from './model'
import { STANDING_SLACK, type MaterialStanding } from './standing-material'
import { feedPieces, type StockHeights } from './stock-heights'
import { toolProfile } from './tool-profile'

/** Points along a valley's line are this far apart (mm). */
export const VALLEY_STEP = 0.5

export interface Valley {
  /** The shared line as points `VALLEY_STEP` apart (WCS). */
  readonly at: readonly Vec2[]
  /** Where the line ends (WCS). */
  readonly ends: readonly Vec2[]
  /** How far from the line (mm) counts. */
  readonly reach: number
  /** The most the finish may take there (mm): a clearing's step and what it leaves. */
  readonly bite: number
}

/** The least area (mm²) at an end of the line that is told: more than a stray cell of the field. */
const END_AREA = 1

/** The cells of `f` within `reach` of the line (1). */
function valleyCells(f: StockHeights, at: readonly Vec2[], reach: number): Uint8Array {
  const cells = new Uint8Array(f.nx * f.ny)
  const c = f.cell
  const n = Math.ceil(reach / c)
  for (const [x, y] of at) {
    const i0 = Math.floor(x / c) - f.i0
    const j0 = Math.floor(y / c) - f.j0
    for (let j = Math.max(0, j0 - n); j <= Math.min(f.ny - 1, j0 + n); j++)
      for (let i = Math.max(0, i0 - n); i <= Math.min(f.nx - 1, i0 + n); i++) {
        const dx = (f.i0 + i + 0.5) * c - x
        const dy = (f.j0 + j + 0.5) * c - y
        if (dx * dx + dy * dy <= reach * reach) cells[j * f.nx + i] = 1
      }
  }
  return cells
}

/** How deep a tool cuts into what stands along a valley, in the field as it is before each move. */
export class ValleyMeter {
  private readonly line: Uint8Array
  private readonly near: Uint8Array
  private readonly disc: readonly { readonly di: number; readonly dj: number; readonly s: number }[]
  /** Per cell cut deeper than the bite: how deep, and its top then. */
  private readonly over = new Map<number, readonly [depth: number, top: number]>()

  constructor(
    private readonly f: StockHeights,
    tool: ToolpathTool,
    private readonly valley: Valley,
    private readonly within: (x: number, y: number) => boolean,
  ) {
    const p = toolProfile(tool)
    this.line = valleyCells(f, valley.at, valley.reach)
    this.near = valleyCells(f, valley.at, valley.reach + p.radius)
    const n = Math.floor(p.radius / f.cell)
    const disc: { di: number; dj: number; s: number }[] = []
    for (let dj = -n; dj <= n; dj++)
      for (let di = -n; di <= n; di++) {
        const rho = Math.hypot(di, dj) * f.cell
        if (rho <= p.radius) disc.push({ di, dj, s: p.surface(rho) })
      }
    this.disc = disc
  }

  /** Reads a fed move before the field takes it. */
  cut(
    from: readonly [number, number, number] | undefined,
    m: Parameters<typeof feedPieces>[1],
  ): void {
    const { f } = this
    const pieces: Parameters<typeof feedPieces>[2] = []
    feedPieces(from, m, pieces)
    for (const p of pieces) {
      const length = Math.hypot(p.bx - p.ax, p.by - p.ay)
      const n = Math.max(1, Math.ceil(length / f.cell))
      for (let k = 0; k <= n; k++) {
        const x = p.ax + ((p.bx - p.ax) * k) / n
        const y = p.ay + ((p.by - p.ay) * k) / n
        const here = f.cellAt(x, y)
        if (here < 0 || this.near[here] === 0) continue
        const i = here % f.nx
        const j = (here - i) / f.nx
        for (const d of this.disc) {
          const a = i + d.di
          const b = j + d.dj
          if (a < 0 || b < 0 || a >= f.nx || b >= f.ny) continue
          const cell = b * f.nx + a
          if (this.line[cell] === 0) continue
          // the piece's highest tip: the least it cuts here
          const depth = f.top[cell]! - p.z - d.s
          if (depth > this.valley.bite && depth > (this.over.get(cell)?.[0] ?? 0))
            this.over.set(cell, [depth, f.top[cell]!])
        }
      }
    }
  }

  /**
   * The depth the finish cuts to over `least` mm² or more, and where it cuts deeper than that at an
   * end of the line (`end`, DF1485): the clearing leaves a post there, small but the full height.
   * Only the end's when nothing else is deep enough; undefined: neither.
   */
  found(least: number): Omit<MaterialStanding, 'index'> | undefined {
    const { f } = this
    const c = f.cell
    const mid = (k: number): Vec2 => {
      const i = k % f.nx
      return [(f.i0 + i + 0.5) * c, (f.j0 + (k - i) / f.nx + 0.5) * c]
    }
    const cells = [...this.over]
      .filter(([k]) => this.within(...mid(k)))
      .sort(([, a], [, b]) => b[0] - a[0])
    const over = (of: typeof cells, area: number) => of[Math.ceil(area / (c * c)) - 1]
    const { ends, reach } = this.valley
    const line = over(cells, least)
    const end = over(
      cells.filter(([k]) => {
        const [x, y] = mid(k)
        return ends.some((e) => Math.hypot(e[0] - x, e[1] - y) <= reach)
      }),
      END_AREA,
    )
    const deepest = line ?? end
    if (deepest === undefined) return undefined
    const deeper =
      end !== undefined && (line === undefined || end[1][0] > line[1][0] + STANDING_SLACK)
    const place = ([k, [, top]]: typeof deepest) => [...mid(k), top] as const
    const lo: [number, number] = [Infinity, Infinity]
    const hi: [number, number] = [-Infinity, -Infinity]
    for (const [k] of cells) {
      const [x, y] = mid(k)
      lo[0] = Math.min(lo[0], x - c / 2)
      lo[1] = Math.min(lo[1], y - c / 2)
      hi[0] = Math.max(hi[0], x + c / 2)
      hi[1] = Math.max(hi[1], y + c / 2)
    }
    const height = deepest[1][0]
    return {
      kind: 'valley',
      blocks: false,
      height,
      at: place(deepest),
      ...(deeper ? { end: { height: end[1][0], at: place(end) } } : {}),
      excess: height - this.valley.bite,
      area: cells.length * c * c,
      box: [lo, hi],
      patches: [[lo, hi]],
    }
  }
}

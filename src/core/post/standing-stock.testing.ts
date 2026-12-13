/**
 * Test-only: exported gCode walked over a height grid of the stock as it really stands (hardening
 * DF691): where a fast move enters material, and how deep a cutting move cuts. Its own reading of
 * the program, not the app's material check.
 */
const CELL = 0.25
/** Points of 0.2 mm: more than the largest tool's radius. */
const LAG = 20
/** The fixture machine's X/Y maximum feed: the links' feed (SM-13). */
const LINK_FEED = 5000

/** The tops of a 100 × 60 stock, cut by programs; `fast` = the fast moves that entered material. */
export class Stock {
  readonly nx: number
  readonly ny: number
  readonly top: Float64Array
  constructor(
    size: readonly [number, number] = [100, 60],
    top: (x: number, y: number) => number = () => 0,
  ) {
    this.nx = size[0] / CELL
    this.ny = size[1] / CELL
    this.top = Float64Array.from({ length: this.nx * this.ny }, (_, k) =>
      top((k % this.nx) * CELL, Math.floor(k / this.nx) * CELL),
    )
    this.behind = this.top.slice()
  }
  private readonly behind: Float64Array
  private recent: { z: number; cells: number[] }[] = []
  /** The most material over the tip on a cutting move (mm). */
  deepest = 0
  /**
   * The most solid material one feed straight down takes at the tool's axis (mm): a drill's first
   * peck, each later peck, a whole simple cycle.
   */
  plunged = 0

  /** Walks `lines`; returns where a rapid or link feed entered material (more than 0.05 mm). */
  run(lines: readonly string[], radius: number): string[] {
    const hits: string[] = []
    let at: [number, number, number] = [0, 0, 50]
    let g = 0
    let feed = 0
    // DF69: a tool zeroed on a floor runs in that floor's Z
    let zero = 0
    for (const [n, line] of lines.entries()) {
      const ref = /^\(Z0 for tool \d+: .*?(?:, ([\d.]+) below the stock top)?\)$/.exec(line)
      if (ref !== null && !line.includes('see the first tool change')) zero = -Number(ref[1] ?? 0)
      const code = line.replace(/\(.*?\)|;.*$/g, '').trim()
      if (code === '' || code.includes('G53') || /^(M|G90|G54)/.test(code)) {
        if (code.includes('G53')) at = [at[0], at[1], 50]
        continue
      }
      const w = new Map([...code.matchAll(/([A-Z])(-?[\d.]+)/g)].map((m) => [m[1]!, Number(m[2])]))
      if (w.has('G')) g = w.get('G')!
      feed = w.get('F') ?? feed
      const to: [number, number, number] = [
        w.get('X') ?? at[0],
        w.get('Y') ?? at[1],
        w.has('Z') ? w.get('Z')! + zero : at[2],
      ]
      const fast = g === 0 || feed >= LINK_FEED - 1e-6
      if (!fast && to[0] === at[0] && to[1] === at[1] && to[2] < at[2])
        this.plunged = Math.max(this.plunged, this.cut(to, CELL * 2, false))
      for (const p of points(at, to, g, w.get('I') ?? 0, w.get('J') ?? 0)) {
        this.measure(p, radius, !fast)
        const depth = this.cut(p, radius, !fast)
        if (fast && depth > 0.05 && hits.length < 20)
          hits.push(`line ${n + 1} ${line}: ${depth.toFixed(2)} mm deep`)
      }
      at = to
    }
    return [...new Set(hits)]
  }

  /**
   * The material over the tip at `p`, read a cell inside the tool (a cell it only touches does not
   * count); removed over the whole tool when `remove`.
   */
  private cut(p: readonly number[], radius: number, remove: boolean): number {
    let depth = 0
    for (let j = Math.ceil((p[1]! - radius) / CELL); j <= (p[1]! + radius) / CELL; j++)
      for (let i = Math.ceil((p[0]! - radius) / CELL); i <= (p[0]! + radius) / CELL; i++) {
        if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) continue
        const d = Math.hypot(i * CELL - p[0]!, j * CELL - p[1]!)
        if (d > radius) continue
        const k = j * this.nx + i
        const over = this.top[k]! - p[2]!
        if (d <= radius - CELL) depth = Math.max(depth, over)
        if (!remove) continue
        this.top[k] = Math.min(this.top[k]!, p[2]!)
      }
    return depth
  }

  /**
   * `deepest`: read at the tool's axis (a finishing ring takes the stock on a wall and in a corner
   * at full depth as planned), in the stock as it was `LAG` points before (only the tool's edge
   * meets new material).
   */
  private measure(p: readonly number[], radius: number, cuts: boolean): void {
    const over = (r: number, f: (k: number) => void) => {
      for (let j = Math.ceil((p[1]! - r) / CELL); j <= (p[1]! + r) / CELL; j++)
        for (let i = Math.ceil((p[0]! - r) / CELL); i <= (p[0]! + r) / CELL; i++)
          if (i >= 0 && j >= 0 && i < this.nx && j < this.ny)
            if (Math.hypot(i * CELL - p[0]!, j * CELL - p[1]!) <= r) f(j * this.nx + i)
    }
    if (cuts) over(CELL, (k) => (this.deepest = Math.max(this.deepest, this.behind[k]! - p[2]!)))
    const cells: number[] = []
    if (cuts) over(radius, (k) => cells.push(k))
    this.recent.push({ z: p[2]!, cells })
    if (this.recent.length <= LAG) return
    const q = this.recent.shift()!
    for (const k of q.cells) this.behind[k] = Math.min(this.behind[k]!, q.z)
  }
}

function points(
  a: readonly number[],
  b: readonly number[],
  g: number,
  i: number,
  j: number,
): number[][] {
  const line = g !== 2 && g !== 3
  const c = [a[0]! + i, a[1]! + j]
  const r = Math.hypot(i, j)
  const a0 = Math.atan2(a[1]! - c[1]!, a[0]! - c[0]!)
  let sweep = line ? 0 : Math.atan2(b[1]! - c[1]!, b[0]! - c[0]!) - a0
  if (g === 3 && sweep <= 1e-9) sweep += 2 * Math.PI
  if (g === 2 && sweep >= -1e-9) sweep -= 2 * Math.PI
  const length = line
    ? Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!)
    : Math.hypot(r * sweep, b[2]! - a[2]!)
  const n = Math.max(1, Math.ceil(length / 0.2))
  return Array.from({ length: n }, (_, k) => {
    const t = (k + 1) / n
    const z = a[2]! + (b[2]! - a[2]!) * t
    if (line) return [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t, z]
    return [c[0]! + r * Math.cos(a0 + sweep * t), c[1]! + r * Math.sin(a0 + sweep * t), z]
  })
}

// Test-only: an independent oracle for the laser module beside the spindle while milling
// (docs/modes/module-clearance.md). It parses an exported GRBL program, walks every move in small
// steps along true lines and arcs, cuts a flat tool into a column map of its own, and takes at each
// step how far the stock, the base and the boxes under the module's disc rise over the nozzle. It
// shares no code with module-clearance.ts, the truth's grid or the workholding check. Not app code.
import type { OracleBox } from './workholding/gcode-oracle.testing'

export interface ModuleOracleInput {
  readonly text: string
  /** First line (1-based) of each operation. */
  readonly operations: readonly { readonly planOperationId: string; readonly fromLine: number }[]
  /** The stock in the WCS (top Z0) and its thickness. */
  readonly stock: { readonly x: readonly [number, number]; readonly y: readonly [number, number] }
  readonly thickness: number
  readonly boxes: readonly OracleBox[]
  readonly toolRadius: number
  readonly module: { readonly x: number; readonly y: number; readonly radius: number }
  /** The nozzle over the tool's tip (mm). */
  readonly above: number
}

/**
 * The highest rise over the nozzle (mm; negative: clear by that) of the stock or base and of the
 * boxes. `low`: sampled point by point, never more than the truth; `high`: every move at its
 * lowest, the disc 1 mm wider, over the material before the move: never less.
 */
export interface ModuleRise {
  readonly stock: { low: number; high: number }
  readonly boxes: { low: number; high: number }
}

const STEP = 0.5
const COLUMN = 1

export function moduleOracle(i: ModuleOracleInput): Map<string, ModuleRise> {
  const nx = Math.ceil((i.stock.x[1] - i.stock.x[0]) / COLUMN)
  const ny = Math.ceil((i.stock.y[1] - i.stock.y[0]) / COLUMN)
  const tops = new Float64Array(nx * ny)
  const columns = (x: number, y: number, r: number, f: (k: number) => void) => {
    for (let b = 0; b < ny; b++) {
      const dy = i.stock.y[0] + (b + 0.5) * COLUMN - y
      if (Math.abs(dy) > r) continue
      for (let a = 0; a < nx; a++) {
        const dx = i.stock.x[0] + (a + 0.5) * COLUMN - x
        if (dx * dx + dy * dy <= r * r) f(b * nx + a)
      }
    }
  }
  const out = new Map<string, ModuleRise>()
  let rise: ModuleRise | undefined
  const look = (side: 'low' | 'high', x: number, y: number, tip: number) => {
    if (rise === undefined) return
    const nozzle = tip + i.above
    const r = i.module.radius + (side === 'high' ? 1 : 0)
    const [mx, my] = [x + i.module.x, y + i.module.y]
    let top = -i.thickness
    columns(mx, my, r, (k) => (top = Math.max(top, tops[k]!)))
    rise.stock[side] = Math.max(rise.stock[side], top - nozzle)
    for (const b of i.boxes) {
      const dx = Math.max(b.x[0] - mx, 0, mx - b.x[1])
      const dy = Math.max(b.y[0] - my, 0, my - b.y[1])
      if (Math.hypot(dx, dy) < r) rise.boxes[side] = Math.max(rise.boxes[side], b.top - nozzle)
    }
  }
  let scale = 1
  let mode = 0
  let pos: [number, number, number] | undefined
  let z = 0
  i.text.split('\n').forEach((raw, n) => {
    const op = i.operations.findLast((o) => o.fromLine <= n + 1)
    if (op !== undefined && !out.has(op.planOperationId))
      out.set(op.planOperationId, {
        stock: { low: -Infinity, high: -Infinity },
        boxes: { low: -Infinity, high: -Infinity },
      })
    rise = op === undefined ? undefined : out.get(op.planOperationId)
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '')
    if (line.includes('G53')) return
    const words = [...line.matchAll(/([A-Z])\s*(-?[0-9.]+)/g)].map(
      (m) => [m[1]!, Number(m[2])] as const,
    )
    for (const [k, v] of words) {
      if (k === 'G' && v === 20) scale = 25.4
      if (k === 'G' && v === 21) scale = 1
      if (k === 'G' && v >= 0 && v <= 3) mode = v
      if (k === 'M' && v === 0) pos = undefined
    }
    const val = (k: string) => {
      const w = words.find((x) => x[0] === k)
      return w === undefined ? undefined : w[1] * scale
    }
    const [X, Y, Z] = [val('X'), val('Y'), val('Z')]
    if (X === undefined && Y === undefined && Z === undefined) return
    if (pos === undefined && (X === undefined || Y === undefined)) {
      z = Z ?? z
      return
    }
    const from: [number, number, number] = pos ?? [X!, Y!, Z ?? z]
    const to: [number, number, number] = [X ?? from[0], Y ?? from[1], Z ?? from[2]]
    const path: [number, number, number][] = []
    if (mode >= 2) {
      const cx = from[0] + (val('I') ?? 0)
      const cy = from[1] + (val('J') ?? 0)
      const r = Math.hypot(from[0] - cx, from[1] - cy)
      const a0 = Math.atan2(from[1] - cy, from[0] - cx)
      let sweep = Math.atan2(to[1] - cy, to[0] - cx) - a0
      if (mode === 2 && sweep >= -1e-9) sweep -= 2 * Math.PI
      if (mode === 3 && sweep <= 1e-9) sweep += 2 * Math.PI
      const steps = Math.max(1, Math.ceil((Math.abs(sweep) * r) / STEP))
      for (let k = 0; k <= steps; k++) {
        const a = a0 + (sweep * k) / steps
        path.push([
          cx + r * Math.cos(a),
          cy + r * Math.sin(a),
          from[2] + ((to[2] - from[2]) * k) / steps,
        ])
      }
    } else {
      const d = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2])
      const steps = Math.max(1, Math.ceil(d / STEP))
      for (let k = 0; k <= steps; k++)
        path.push([0, 1, 2].map((c) => from[c]! + ((to[c]! - from[c]!) * k) / steps) as never)
    }
    const lowest = Math.min(...path.map((p) => p[2]))
    for (const [x, y] of path) look('high', x, y, lowest)
    for (const [x, y, tip] of path) {
      look('low', x, y, tip)
      columns(x, y, i.toolRadius, (k) => (tops[k] = Math.min(tops[k]!, tip)))
    }
    pos = to
    z = to[2]
  })
  return out
}

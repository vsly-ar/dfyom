// `mayHoldAir` as it was before DF1503: every step of every earlier move marked, none left out. The
// answers and the cells of the faster one must equal it (air-trim.test.ts). Not used by the app.
import type { ArcMove, LineMove, Toolpath, Vec3 } from '../../toolpath/model'
import { arcSweep, feedLength, moveEnd } from '../../toolpath/stats'
import {
  TRIM_MIN,
  TRIM_STEP,
  trimmablePass,
  type EarlierReach,
  type EarlierReading,
  type TrimBox,
} from '../air-trim'
import type { SetupFrame, StockBox } from '../query'

const REACH_CELL = 1
const REACH_STEP = 4
const REACH_SLACK = 0.6
const REACH_SLACK_Z = 0.1
const TRIMMABLE: ReadonlySet<string> = new Set(['cut', 'link', 'ramp', 'plunge'])

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

/** The point at fraction `t` of a move from `from`. */
function pointAt(from: Vec3, m: LineMove | ArcMove, t: number): Vec3 {
  if (m.kind === 'line') return lerp(from, m.to, t)
  const s = arcSweep(from, m)
  const r = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
  const a = Math.atan2(from[1] - m.center[1], from[0] - m.center[0]) + s * t
  return [
    m.center[0] + r * Math.cos(a),
    m.center[1] + r * Math.sin(a),
    from[2] + (m.to[2] - from[2]) * t,
  ]
}

const descends = (from: Vec3, m: LineMove | ArcMove): boolean => {
  if (m.role === 'plunge') return true
  // along X/Y: an arc by its length (a helix)
  const along =
    m.kind === 'line'
      ? Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
      : Math.hypot(from[0] - m.center[0], from[1] - m.center[1]) * Math.abs(arcSweep(from, m))
  return from[2] - m.to[2] > along
}

/** `seen`: what each reading's cuts opened per cell. */
export function mayHoldAirPlain(
  tp: Toolpath,
  toolRadius: number,
  readings: readonly EarlierReading[],
  to: SetupFrame,
  stock: StockBox,
  region: TrimBox,
  opts: {
    /** Any single point of the path, not a span: whether the readings can prove a chord either. */
    readonly point?: boolean
    /** Asked per earlier toolpath: whether to give up (an aborted task); the answer is then `true`. */
    readonly stop?: () => boolean
  } = {},
  seen?: (r: EarlierReach) => void,
): boolean {
  const size = [stock.length, stock.width, stock.thickness]
  const axes = [to.u, to.v, to.n]
  // the stock box in `to`
  const lo = [0, 0, 0]
  const hi = [0, 0, 0]
  axes.forEach((e, a) => {
    const o = to.origin[0] * e[0] + to.origin[1] * e[1] + to.origin[2] * e[2]
    lo[a] = -o
    hi[a] = -o
    size.forEach((s, k) => {
      lo[a]! += Math.min(0, s * e[k]!)
      hi[a]! += Math.max(0, s * e[k]!)
    })
  })
  // a tilted frame's rays leave the stock at different heights: every cut there counts as from above,
  // and the stock's own slanted top can leave air
  const straight = Math.abs(Math.abs(to.n[2]) - 1) < 1e-9
  const top = hi[2]!
  const ou = Math.max(lo[0]!, region.lo[0])
  const ov = Math.max(lo[1]!, region.lo[1])
  const nu = Math.ceil((Math.min(hi[0]!, region.hi[0]) - ou) / REACH_CELL)
  const nv = Math.ceil((Math.min(hi[1]!, region.hi[1]) - ov) / REACH_CELL)
  if (!(nu > 0 && nv > 0)) return false
  // the stock's own top per cell, at or below the truth's: over a convex box a ray's exit is concave
  // across the cell, so its least is at a corner; a corner off the box says nothing (open)
  const own = new Float64Array(nu * nv).fill(top)
  if (!straight) {
    const exit = (x: number, y: number): number => {
      let from = Number.NEGATIVE_INFINITY
      let till = Number.POSITIVE_INFINITY
      for (let k = 0; k < 3; k++) {
        const at = to.origin[k]! + x * to.u[k]! + y * to.v[k]!
        const n = to.n[k]!
        if (Math.abs(n) < 1e-9) {
          if (at < 0 || at > size[k]!) return Number.NEGATIVE_INFINITY
          continue
        }
        from = Math.max(from, Math.min(-at / n, (size[k]! - at) / n))
        till = Math.min(till, Math.max(-at / n, (size[k]! - at) / n))
      }
      return from <= till ? till : Number.NEGATIVE_INFINITY
    }
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const [x, y] = [ou + i * REACH_CELL, ov + j * REACH_CELL]
        own[j * nu + i] =
          Math.min(
            exit(x, y),
            exit(x + REACH_CELL, y),
            exit(x, y + REACH_CELL),
            exit(x + REACH_CELL, y + REACH_CELL),
          ) - REACH_SLACK_Z
      }
  }
  let stopped = false
  const airs = readings.map(({ cuts, margin }) => {
    // per cell: how far down cuts from above reach, how far up those from below, and the others' hull
    const down = own.slice()
    const up = new Float64Array(nu * nv).fill(lo[2]!)
    const low = new Float64Array(nu * nv).fill(Number.POSITIVE_INFINITY)
    const high = new Float64Array(nu * nv).fill(Number.NEGATIVE_INFINITY)
    const L = Math.hypot(stock.length, stock.width, stock.thickness)
    for (const { toolpath, radius, frame: f } of cuts) {
      stopped ||= opts.stop?.() === true
      if (stopped) break
      const point = (p: Vec3): number[] => {
        const d = [0, 1, 2].map(
          (a) => f.origin[a]! + p[0] * f.u[a]! + p[1] * f.v[a]! + p[2] * f.n[a]! - to.origin[a]!,
        )
        return axes.map((e) => d[0]! * e[0] + d[1]! * e[1] + d[2]! * e[2])
      }
      // the body reaches out of the stock along its axis
      const out = axes.map((e) => L * (f.n[0] * e[0] + f.n[1] * e[1] + f.n[2] * e[2]))
      // across the axis by the radius, along it by the height steps only
      const grow = out.map(
        (o) => (radius + REACH_SLACK) * Math.sqrt(Math.max(0, 1 - (o / L) ** 2)) + REACH_SLACK_Z,
      )
      const mark = (p: readonly number[], q: readonly number[]) => {
        const from = (a: number) => Math.min(p[a]!, q[a]!) + Math.min(0, out[a]!) - grow[a]!
        const till = (a: number) => Math.max(p[a]!, q[a]!) + Math.max(0, out[a]!) + grow[a]!
        const z0 = from(2)
        const z1 = till(2)
        if (z1 < region.lo[2]) return
        const i1 = Math.min(nu - 1, Math.floor((till(0) - ou) / REACH_CELL))
        const j1 = Math.min(nv - 1, Math.floor((till(1) - ov) / REACH_CELL))
        for (let j = Math.max(0, Math.floor((from(1) - ov) / REACH_CELL)); j <= j1; j++)
          for (let i = Math.max(0, Math.floor((from(0) - ou) / REACH_CELL)); i <= i1; i++) {
            const k = j * nu + i
            if (!straight || z1 >= top) down[k] = Math.min(down[k]!, z0)
            else if (z0 <= lo[2]!) up[k] = Math.max(up[k]!, z1)
            else {
              low[k] = Math.min(low[k]!, z0)
              high[k] = Math.max(high[k]!, z1)
            }
          }
      }
      let pos: Vec3 | undefined
      for (const p of toolpath.passes)
        for (const m of p.moves) {
          if (m.kind === 'drill') {
            mark(point([m.at[0], m.at[1], m.bottom]), point([m.at[0], m.at[1], m.top]))
          } else if (pos !== undefined && m.kind !== 'rapid' && m.kind !== 'dwell') {
            // an arc in steps of at most 0.2 rad and 4 mm: its sagitta (≤ 0.005 r and ≤ 2 / r mm)
            // stays within the slack
            const turn = m.kind === 'arc' ? Math.abs(arcSweep(pos, m)) / 0.2 : 1
            const n = Math.max(1, Math.ceil(Math.max(feedLength(pos, m) / REACH_STEP, turn)))
            let a = point(pos)
            for (let k = 1; k <= n; k++) {
              const b = point(k === n ? m.to : pointAt(pos, m, k / n))
              mark(a, b)
              a = b
            }
          }
          pos = moveEnd(m)
        }
    }
    seen?.({ down, up, low, high })
    const open = (x: number, y: number, z: number, inside: boolean): boolean => {
      const out = x < lo[0]! || y < lo[1]! || x > hi[0]! || y > hi[1]!
      if (out) return !inside
      const i = Math.min(nu - 1, Math.max(0, Math.floor((x - ou) / REACH_CELL)))
      const j = Math.min(nv - 1, Math.max(0, Math.floor((y - ov) / REACH_CELL)))
      // the column open from the stock's top down
      const k = j * nu + i
      let open = down[k]!
      if (high[k]! >= open) open = Math.min(open, low[k]!)
      if (up[k]! >= open) open = Number.NEGATIVE_INFINITY
      return open <= z - margin.z
    }
    const reach = toolRadius + margin.xy
    const round = Array.from({ length: 16 }, (_, k) => [
      reach * Math.cos((k * Math.PI) / 8),
      reach * Math.sin((k * Math.PI) / 8),
    ])
    return ([x, y, z]: Vec3): boolean =>
      open(x, y, z, true) && round.every(([dx, dy]) => open(x + dx!, y + dy!, z, false))
  })
  if (stopped) return true
  const air = (p: Vec3): boolean => airs.some((a) => a(p))
  const least = Math.max(TRIM_MIN, toolRadius) - 1e-6
  let pos: Vec3 | undefined
  for (const p of tp.passes) {
    let run = 0
    for (const m of p.moves) {
      const from = pos
      pos = moveEnd(m)
      if (!trimmablePass(p)) continue
      const len =
        from === undefined || (m.kind !== 'line' && m.kind !== 'arc') ? 0 : feedLength(from, m)
      if (
        from === undefined ||
        (m.kind !== 'line' && m.kind !== 'arc') ||
        !TRIMMABLE.has(m.role) ||
        !(len > 1e-9) ||
        descends(from, m)
      ) {
        run = 0
        continue
      }
      // `split`'s pieces
      const n = Math.max(1, Math.ceil(len / TRIM_STEP - 1e-9))
      if (opts.point === true) {
        for (let k = 0; k <= n; k++) if (air(pointAt(from, m, k / n))) return true
        continue
      }
      for (let k = 0; k < n; k++) {
        const [x, y] = pointAt(from, m, (k + 0.5) / n)
        // (a piece is read at its lower end)
        const z = Math.min(pointAt(from, m, k / n)[2], pointAt(from, m, (k + 1) / n)[2])
        if (air([x, y, z])) {
          run += len / n
          if (run >= least) return true
        } else run = 0
      }
    }
  }
  return false
}

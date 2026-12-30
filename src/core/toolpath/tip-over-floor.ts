/**
 * The point of a tool over the level floors of a finished part (hardening DF1683): where a
 * program's moves bring a pointed tip nearer than `TIP_NEAR` to a floor that is not the cut's own.
 * Doc: docs/modes/edge-chamfers.md#the-warning-point-on-a-finished-floor
 *
 * Pure, headless, float64.
 */
import { unapplyPlacement, type Placement } from '../geometry/model'
import type { LabelledPart } from '../geometry/part-edges'
import { surfaceParts } from '../geometry/surface-shape'
import type { Move, Toolpath, ToolpathTool, Vec2, Vec3 } from './model'
import { chords } from './rim-check'
import { expandDrill, moveEnd } from './stats'

/** A point nearer to a floor than this (mm) can mark it: a machine's Z is no better. */
export const TIP_NEAR = 0.05
/** Heights within this (mm) are one level. */
const SAME_LEVEL = 0.02
/** A face is level when its normal is within about 0.06° of the axis. */
const LEVEL = 1 - 5e-7
const EPS = 1e-6
/** A tip this near beside a floor (mm) is over it: a mesh has its corners in single precision. */
const BORDER = 1e-3

type Triangle = readonly [Vec3, Vec3, Vec3]

interface Floor {
  readonly at: Triangle
  readonly owner: string
  /** Least and largest X and Y. */
  readonly box: readonly [number, number, number, number]
}

/** The level floors at one height. */
interface FloorLevel {
  readonly z: number
  readonly floors: readonly Floor[]
}

/** A part's level floors in a setup's WCS, and every operation's triangles. */
export interface FinishedFloors {
  readonly levels: readonly FloorLevel[]
  readonly byOwner: ReadonlyMap<string, readonly Triangle[]>
}

export interface TipHit {
  /** The tip there (WCS, mm). */
  readonly at: Vec3
  /** How far above the floor (mm); negative: in it. */
  readonly gap: number
  /** The operation the floor belongs to. */
  readonly floor: string
  /** How far the tip runs below the lowest place of the drawn cut near it (mm); 0 without one. */
  readonly below: number
}

/** What `tipOverFloor` reads. */
export interface TipOverFloor {
  readonly floors: FinishedFloors
  readonly toolpath: Pick<Toolpath, 'passes'>
  /** The cutting radius of its tool (mm). */
  readonly radius: number
  /** The design operations it cuts. */
  readonly own: ReadonlySet<string>
  /** Floors of these are none: cut later, or not to be asked for this cut. */
  readonly skip: ReadonlySet<string>
  /** A Line: only the face it is cut into is its own, not a floor it ends on. */
  readonly line: boolean
  /** Whether a place (WCS) lies in the waste. */
  readonly waste: (p: Vec2) => boolean
}

/** Whether a tool ends in a point: its tip draws a line in what it touches. */
export const isPointed = (tool: Pick<ToolpathTool, 'type'>): boolean =>
  tool.type === 'chamferMill' || tool.type === 'ballEndMill' || tool.type === 'taperedBallEndMill'

/** The level floors of `part` seen in `frame` (a setup's WCS in the part frame). */
export function finishedFloors(part: LabelledPart, frame: Placement): FinishedFloors {
  const { positions, indices, triangleSurface, surfaces } = part
  const local: Vec3[] = []
  for (let i = 0; i < positions.length; i += 3)
    local.push(unapplyPlacement(frame, [positions[i]!, positions[i + 1]!, positions[i + 2]!]))
  const names = surfaces.map(surfaceParts)
  const byOwner = new Map<string, Triangle[]>()
  const found: Floor[] = []
  for (let t = 0; 3 * t < indices.length; t++) {
    const { owner, role } = names[triangleSurface[t]!]!
    if (owner === 'stock') continue
    const at: Triangle = [
      local[indices[3 * t]!]!,
      local[indices[3 * t + 1]!]!,
      local[indices[3 * t + 2]!]!,
    ]
    const own = byOwner.get(owner)
    if (own === undefined) byOwner.set(owner, [at])
    else own.push(at)
    if (looksUp(at) && role !== 'skin' && role !== 'offcut' && !/^tab\[/.test(role))
      found.push({ at, owner, box: boxOf(at) })
  }
  found.sort((a, b) => a.at[0][2] - b.at[0][2])
  const levels: { z: number; floors: Floor[] }[] = []
  for (const f of found) {
    const last = levels.at(-1)
    if (last !== undefined && f.at[0][2] - last.z <= 1e-4) last.floors.push(f)
    else levels.push({ z: f.at[0][2], floors: [f] })
  }
  return { levels, byOwner }
}

function looksUp([a, b, c]: Triangle): boolean {
  const [p, q] = [
    [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const,
    [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const,
  ]
  const n = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
  const l = Math.hypot(n[0]!, n[1]!, n[2]!)
  return l > 1e-9 && n[2]! / l >= LEVEL
}

/** The place where the tip comes nearest to a finished floor that is not the cut's own, if nearer than `TIP_NEAR`. */
export function tipOverFloor(x: TipOverFloor): TipHit | undefined {
  let best: Omit<TipHit, 'below'> | undefined
  const contacts = new Map<FloorLevel, (p: Vec2) => boolean>()
  /** Whether the drawn cut meets the floors of a level near `p`. */
  const meets = (level: FloorLevel, p: Vec2): boolean => {
    let near = contacts.get(level)
    if (near === undefined) contacts.set(level, (near = contactOf(x, level.z)))
    return near(p)
  }
  const levels = x.floors.levels.flatMap((level) => {
    const floors = level.floors.filter((f) => !x.own.has(f.owner) && !x.skip.has(f.owner))
    return floors.length === 0 ? [] : [{ level, floors }]
  })
  const segment = (a: Vec3, b: Vec3): void => {
    const [low, high] = [Math.min(a[2], b[2]), Math.max(a[2], b[2])]
    for (const { level, floors } of levels) {
      const [from, to] = [level.z - TIP_NEAR + EPS, level.z + TIP_NEAR - EPS]
      if (high < from || low > to) continue
      const band = within(a[2], b[2], from, to)
      if (band === undefined) continue
      const box = boxOf([along(a, b, band[0]), along(a, b, band[1])])
      for (const f of floors) {
        if (apart(box, f.box)) continue
        const over = clip(a, b, f.at, band)
        if (over === undefined) continue
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]) * (over[1] - over[0])
        const n = Math.ceil(length / x.radius)
        for (let k = 0; k <= n; k++) {
          const at = along(a, b, over[0] + ((over[1] - over[0]) * k) / Math.max(1, n))
          const gap = at[2] - level.z
          if (best !== undefined && best.gap <= gap + EPS) continue
          const p: Vec2 = [at[0], at[1]]
          if (meets(level, p) || x.waste(p)) continue
          best = { at, gap, floor: f.owner }
        }
      }
    }
  }
  let at: Vec3 | undefined
  const step = (m: Exclude<Move, { kind: 'drill' }>): void => {
    if (at !== undefined)
      if (m.kind === 'rapid') segment(at, m.to)
      else for (const [a, b] of chords(at, m)) segment(a, b)
    at = moveEnd(m)
  }
  for (const pass of x.toolpath.passes)
    for (const m of pass.moves)
      if (m.kind === 'drill')
        for (const e of expandDrill(m)) step(e as Exclude<Move, { kind: 'drill' }>)
      else step(m)
  return best === undefined ? undefined : { ...best, below: belowCut(x, best.at) }
}

/** A tip moved off a wall stands at most its tool's diameter from the cut it makes. */
function belowCut(x: TipOverFloor, at: Vec3): number {
  let low = Infinity
  for (const id of x.own)
    for (const [a, b, c] of x.floors.byOwner.get(id) ?? [])
      for (const [p, q] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const)
        if (Math.min(p[2], q[2]) < low && fromSegment(p, q, [at[0], at[1]]) <= 2 * x.radius)
          low = Math.min(p[2], q[2])
  return low === Infinity ? 0 : Math.max(0, low - at[2])
}

const along = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

/** The part of a move (0 to 1) whose height, from `a` to `b`, lies in `from`..`to`. */
function within(a: number, b: number, from: number, to: number): [number, number] | undefined {
  if (Math.abs(b - a) < 1e-12) return a >= from && a <= to ? [0, 1] : undefined
  const [s, t] = [(from - a) / (b - a), (to - a) / (b - a)]
  const [lo, hi] = [Math.max(0, Math.min(s, t)), Math.min(1, Math.max(s, t))]
  return lo <= hi ? [lo, hi] : undefined
}

/** The part of `band` of the move a→b that lies over a triangle that runs counter-clockwise. */
function clip(
  a: Vec3,
  b: Vec3,
  tri: Triangle,
  band: readonly [number, number],
): [number, number] | undefined {
  let [lo, hi] = band
  for (let i = 0; i < 3; i++) {
    const [p, q] = [tri[i]!, tri[(i + 1) % 3]!]
    const [ex, ey] = [q[0] - p[0], q[1] - p[1]]
    const l = Math.hypot(ex, ey)
    // how far left of the side each end lies, the border with it
    const side = (v: Vec3) => (ex * (v[1] - p[1]) - ey * (v[0] - p[0])) / l + BORDER
    const [s, t] = [side(a), side(b)]
    if (Math.abs(t - s) < 1e-12) {
      if (s < 0) return undefined
      continue
    }
    const cross = -s / (t - s)
    if (t > s) lo = Math.max(lo, cross)
    else hi = Math.min(hi, cross)
    if (lo > hi + EPS) return undefined
  }
  return [lo, Math.max(lo, hi)]
}

const boxOf = (points: readonly Vec3[]): Floor['box'] => {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])]
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}
const apart = (a: Floor['box'], b: Floor['box']): boolean =>
  a[0] > b[2] + BORDER || b[0] > a[2] + BORDER || a[1] > b[3] + BORDER || b[1] > a[3] + BORDER

/** Where the drawn cut has an edge at height `z`: whether a place is within the tool's radius of it. */
function contactOf(x: TipOverFloor, z: number): (p: Vec2) => boolean {
  const sides: (readonly [Vec3, Vec3])[] = []
  for (const id of x.own)
    for (const t of x.floors.byOwner.get(id) ?? []) {
      const at = t.filter((p) => Math.abs(p[2] - z) <= SAME_LEVEL)
      if (at.length === 0) continue
      // a Line that lies above the level crosses it by chance; one that goes below is cut into it
      if (x.line && !t.some((p) => p[2] < z - SAME_LEVEL)) continue
      sides.push([at[0]!, at.at(-1)!])
      if (at.length === 3) sides.push([at[0]!, at[1]!], [at[1]!, at[2]!])
    }
  // the next place mostly lies by the same edge
  let last: readonly [Vec3, Vec3] | undefined
  return (p) => {
    const near = ([a, b]: readonly [Vec3, Vec3]) => fromSegment(a, b, p) <= x.radius + EPS
    if (last === undefined || !near(last)) last = sides.find(near)
    return last !== undefined
  }
}

function fromSegment(a: Vec3, b: Vec3, p: Vec2): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const l2 = dx * dx + dy * dy
  const t = l2 < 1e-18 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2
  const u = Math.min(1, Math.max(0, t))
  return Math.hypot(a[0] + dx * u - p[0], a[1] + dy * u - p[1])
}

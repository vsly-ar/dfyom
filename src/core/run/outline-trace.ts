/**
 * Trace outline (hardening DF172 R3): the program's XY outline, traced with the spindle off at a
 * height above the stock top so the operator sees where the job lands on the real stock before it
 * cuts. The outline is the convex hull (or the bounding rectangle) of the XY of every feed move
 * (`G1`/`G2`/`G3`, arcs sampled within 0.05 mm; rapids left out), tool centre, work coordinates;
 * the hull is simplified to at most 64 vertices. The trace: Go to's safe order to the vertex
 * nearest the spindle (`goToMoves`: Z up first, never down before X/Y), then each edge as one jog
 * at the trace height, counter-clockwise seen from above (as Check alignment's perimeter walk),
 * back to the start vertex. Every step is an absolute machine target for `run.machine.jog { to }`,
 * checked against the travel and the work area; nothing lifts above the machine top. Pure.
 * Doc: docs/modes/run-tool-setter-outline.md#r3--trace-outline-in-the-pre-flight
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { initialParserState, parseBlock } from './grbl/emulator/gcode'
import { normalize } from './gcode-file'
import {
  DEFAULT_GOTO_CLEARANCE_MM,
  goToMoves,
  GOTO_EPS_MM,
  stepsViolation,
  type GoToStep,
  type MoveLimits,
  type Vec3,
} from './goto'

/** A point in the work XY plane (mm). */
export type XY = readonly [number, number]

export const OUTLINE_TRACE = {
  /** Arcs are sampled within this (mm): the hull lies at most this far inside a true arc. */
  arcTolerance: 0.05,
  /** The simplified hull keeps at most this many vertices. */
  maxVertices: 64,
  /** A vertex is dropped when the boundary moves inward by at most this (mm). */
  tolerance: 0.5,
  /** The trace never runs lower than this above the stock top (mm, RQ8). */
  minHeight: 2,
} as const

/** The outline `run.job.check` returns (work coordinates, mm); empty: no feed moves. */
export interface ProgramOutline {
  /** The convex hull, counter-clockwise seen from above, simplified. */
  readonly hull: readonly XY[]
  /** The bounding rectangle, counter-clockwise from its X− Y− corner. */
  readonly rect: readonly XY[]
}

/**
 * The XY of every feed move of a program (both ends, arcs sampled), work coordinates (mm). Parsed
 * from the machine position `mpos` at the work zero `workZero` (machine, mm) so `G53` moves keep
 * the position right; `G53` targets themselves are rapids in GRBL programs and never cut.
 */
export function feedMovePoints(
  lines: readonly string[],
  at: { readonly mpos: Vec3; readonly workZero: Vec3 } = {
    mpos: [0, 0, 0],
    workZero: [0, 0, 0],
  },
): XY[] {
  const out: XY[] = []
  const [wx, wy] = at.workZero
  let state = initialParserState([...at.mpos], [...at.workZero])
  for (const line of lines) {
    const code = normalize(line)
    if (code === '' || code.startsWith('$')) continue
    const parsed = parseBlock(code, state, { arcTolerance: OUTLINE_TRACE.arcTolerance })
    if (parsed.isErr()) continue
    const block = parsed.unwrap()
    let pos = state.position
    for (const a of block.actions) {
      if (a.kind !== 'move') continue
      if (!a.rapid) {
        if (out.length === 0 || pos[0] - wx !== out.at(-1)![0] || pos[1] - wy !== out.at(-1)![1])
          out.push([pos[0] - wx, pos[1] - wy])
        out.push([a.target[0] - wx, a.target[1] - wy])
      }
      pos = a.target
    }
    state = block.state
  }
  return out
}

const cross = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

/** The convex hull (Andrew's monotone chain), counter-clockwise, without collinear vertices. */
export function convexHull(points: readonly XY[]): XY[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const uniq = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1]![0] || p[1] !== pts[i - 1]![1])
  if (uniq.length < 3) return uniq
  const half = (list: readonly XY[]): XY[] => {
    const h: XY[] = []
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, p) <= 1e-12) h.pop()
      h.push(p)
    }
    h.pop()
    return h
  }
  const hull = [...half(uniq), ...half([...uniq].reverse())]
  return hull.length === 0 ? [uniq[0]!] : hull
}

/** Distance (mm) from `p` to the line through `a` and `b`. */
function toLine(p: XY, a: XY, b: XY): number {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1])
  return len < 1e-12 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs(cross(a, b, p)) / len
}

/**
 * A convex hull with vertices dropped while the boundary moves inward by at most `tolerance`
 * (measured against the original hull), then, above `maxVertices`, the cheapest ones until it
 * fits (a 64-gon is within 0.2 mm of a 300 mm circle). The order is kept.
 */
export function simplifyHull(
  hull: readonly XY[],
  maxVertices: number = OUTLINE_TRACE.maxVertices,
  tolerance: number = OUTLINE_TRACE.tolerance,
): XY[] {
  const n = hull.length
  if (n <= 3) return [...hull]
  const prev = hull.map((_, i) => (i - 1 + n) % n)
  const next = hull.map((_, i) => (i + 1) % n)
  const alive = hull.map(() => true)
  /** The inward move of dropping `k`: the farthest original vertex between its neighbours. */
  const cost = (k: number): number => {
    const a = hull[prev[k]!]!
    const b = hull[next[k]!]!
    let worst = 0
    for (let i = (prev[k]! + 1) % n; i !== next[k]; i = (i + 1) % n)
      worst = Math.max(worst, toLine(hull[i]!, a, b))
    return worst
  }
  const costs = hull.map((_, k) => cost(k))
  let count = n
  while (count > 3) {
    let best = -1
    for (let k = 0; k < n; k++) if (alive[k] && (best < 0 || costs[k]! < costs[best]!)) best = k
    if (costs[best]! > tolerance && count <= maxVertices) break
    alive[best] = false
    const p = prev[best]!
    const q = next[best]!
    next[p] = q
    prev[q] = p
    count--
    costs[p] = cost(p)
    costs[q] = cost(q)
  }
  return hull.filter((_, i) => alive[i])
}

/** The bounding rectangle, counter-clockwise from its X− Y− corner (fewer corners when flat). */
export function boundingRect(points: readonly XY[]): XY[] {
  if (points.length === 0) return []
  let [x0, y0] = points[0]!
  let [x1, y1] = points[0]!
  for (const [x, y] of points) {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }
  const corners: XY[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ]
  return corners.filter((c, i) => corners.findIndex((d) => d[0] === c[0] && d[1] === c[1]) === i)
}

/** The program's outline: hull and rectangle of its feed moves (both empty without any). */
export function programOutline(
  lines: readonly string[],
  at?: { readonly mpos: Vec3; readonly workZero: Vec3 },
): ProgramOutline {
  const pts = feedMovePoints(lines, at)
  return { hull: simplifyHull(convexHull(pts)), rect: boundingRect(pts) }
}

/** The default trace height above the stock top (mm): the setup's clearance, else 5, at least 2. */
export function defaultTraceHeight(clearance: number | undefined): number {
  return Math.max(OUTLINE_TRACE.minHeight, clearance ?? DEFAULT_GOTO_CLEARANCE_MM)
}

/** The trace height (machine Z, mm): `height` above the stock top of the work zero, capped at `top`. */
export function traceZ(p: {
  readonly wcoZ: number
  readonly zeroLevel?: number | undefined
  readonly height: number
  readonly top: number
}): number {
  return Math.min(p.wcoZ - (p.zeroLevel ?? 0) + p.height, p.top)
}

/** The vertex nearest `at` (work XY): where the trace starts. */
export function traceStart(outline: readonly XY[], at: XY): number {
  let best = 0
  outline.forEach((v, i) => {
    const b = outline[best]!
    if (Math.hypot(v[0] - at[0], v[1] - at[1]) < Math.hypot(b[0] - at[0], b[1] - at[1])) best = i
  })
  return best
}

/** The length (mm) of the closed outline. */
export function outlineLength(outline: readonly XY[]): number {
  if (outline.length < 2) return 0
  return outline.reduce((t, v, i) => {
    const w = outline[(i + 1) % outline.length]!
    return t + Math.hypot(w[0] - v[0], w[1] - v[1])
  }, 0)
}

/**
 * One jog of the trace: Go to's approach (`approach`), an edge of the outline (`around`), or (a
 * scratch's Trace first, SO6) the move at the trace height from one path's end to the next's start
 * (`link`).
 */
export interface TraceStep extends GoToStep {
  readonly leg: 'approach' | 'around' | 'link'
}

export interface OutlineTraceInput {
  /** The outline, counter-clockwise, work coordinates (mm). */
  readonly outline: readonly XY[]
  /** The machine position (MPos), mm. */
  readonly from: Vec3
  /** MPos − WPos of the last status, mm. */
  readonly wco: Vec3
  /** The Z reference surface's level (DF69); the stock top is WCO Z − it. */
  readonly zeroLevel?: number | undefined
  /** Above the stock top (mm), at least `OUTLINE_TRACE.minHeight`. */
  readonly height: number
  /** The machine top (machine Z, mm, `machineTopZ`): the trace is capped there. */
  readonly top: number
  readonly envelope?: MoveLimits | undefined
}

/**
 * The trace's jogs: to the vertex nearest the spindle in Go to's safe order, ending at the trace
 * height, then around the outline counter-clockwise back to it. `Err(input.malformed)` for an
 * empty outline (rule `noCuts`) or a height below the minimum (`traceHeight`); `Err(run.travel)`
 * for the first step outside the travel or the work area (Go to's `data`).
 */
export function outlineTraceMoves(p: OutlineTraceInput): AppResult<TraceStep[]> {
  const where = 'outlineTraceMoves'
  if (p.outline.length === 0)
    return fail('input.malformed', 'the program has no cutting moves', {
      where,
      issues: [{ path: ['outline'], rule: 'noCuts', message: 'the program has no cutting moves' }],
    })
  if (!(p.height >= OUTLINE_TRACE.minHeight - GOTO_EPS_MM))
    return fail(
      'input.malformed',
      `the trace runs at least ${OUTLINE_TRACE.minHeight} mm above the stock top`,
      {
        where,
        data: { height: p.height, min: OUTLINE_TRACE.minHeight },
        issues: [{ path: ['height'], rule: 'traceHeight', message: 'too low' }],
      },
    )
  const z = traceZ({ wcoZ: p.wco[2], zeroLevel: p.zeroLevel, height: p.height, top: p.top })
  const [wx, wy] = p.wco
  const k = traceStart(p.outline, [p.from[0] - wx, p.from[1] - wy])
  const n = p.outline.length
  const ordered = [...p.outline.slice(k), ...p.outline.slice(0, k)]
  const s0 = ordered[0]!
  const approach = goToMoves({
    from: p.from,
    wco: p.wco,
    target: [s0[0] + wx, s0[1] + wy, z],
    frame: 'machine',
    mode: 'absolute',
    safeZ: z,
    lift: 'safe',
    top: p.top,
    envelope: p.envelope,
  })
  if (approach.isErr()) return approach
  const steps: TraceStep[] = approach.unwrap().map((s) => ({ ...s, leg: 'approach' as const }))
  if (n > 1)
    for (let i = 1; i <= n; i++) {
      const v = ordered[i % n]!
      steps.push({ to: [v[0] + wx, v[1] + wy, z], axis: 'xy', leg: 'around' })
    }
  const outside = stepsViolation(p.from, steps, p.envelope, where, 'the trace')
  return outside === undefined ? Ok(steps) : outside
}

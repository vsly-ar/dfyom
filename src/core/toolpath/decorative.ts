/**
 * Decorative finishes (Plan workbench PW14, PQ6 (1); PW14b retuned): `texture` (overlapping
 * scoops laid like bricks, the "hand-tooled" look), `raster` (parallel rows, the "scalloped"
 * look, depth jittered between the min and max depth) and `crosshatch` (a raster at two angles)
 * on a pocket floor or a faced area.
 * The generator cuts below the target's surface (`surface`, the floor's z in the face frame) and
 * never deeper than `depthMax` below it; every stroke stays inside `area`, the tool-centre region
 * the request gives (the floor inset by the tool radius and the boundary offset). Deterministic:
 * the same input (its `seed` included) gives the same toolpath, byte for byte.
 * Doc: docs/plans/proposal-plan-workbench.md#decorative-finishes,
 * docs/plans/proposal-plan-workbench.md#implementation-pw14
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import { arcSweep, isFullCircle, type Element, type Region } from '../geometry/2d/model'
import { noSteps, type Steps } from '../workers/steps'
import { commonIssues, toolpath } from './common'
import type { CuttingParams, GeneratorInput, Toolpath, ToolpathTool, Vec2, Vec3 } from './model'
import { MoveBuilder } from './path'
import { toolProfile } from './tool-profile'

export const DECOR_PATTERNS = ['texture', 'raster', 'crosshatch'] as const
export type DecorPattern = (typeof DECOR_PATTERNS)[number]

/** What a decorative pass cuts: the surface it decorates and where the tool centre may go. */
export interface DecorOperation {
  readonly id: string
  /** z of the decorated surface in the face frame (≤ 0): a pocket's floor, a facing's face. */
  readonly surface: number
  /** The tool-centre region: the surface inset by the tool radius and the boundary offset. */
  readonly area: Region
}

/** A decorative pass's resolved params (mm, degrees, fractions 0–1). */
export interface DecorStrategy {
  readonly pattern: DecorPattern
  /** Deepest cut below the surface (mm). */
  readonly depthMax: number
  /** Shallowest cut, as a share of `depthMax` (0–1); 1 = every cut at `depthMax`. */
  readonly depthMin: number
  /** Distance between rows (mm). */
  readonly pitch: number
  /** Row direction (degrees from +X); crosshatch's second pass at `angle2`. */
  readonly angle: number
  readonly angle2?: number
  /** Texture: the longest stroke (mm) and the shortest as a share of it (0–1). */
  readonly strokeLength?: number
  readonly strokeMin?: number
  /** Texture: how much consecutive strokes of a row overlap (0–0.9). */
  readonly overlap?: number
  /** Texture: random variation of a stroke's angle and position (0–1). */
  readonly variation?: number
  /** The random sequence's seed (a non-negative integer). */
  readonly seed: number
}

export type DecorCutting = Pick<CuttingParams, 'spindleSpeed' | 'feedRate' | 'plungeRate'>
export type DecorInput = GeneratorInput<DecorOperation, DecorStrategy, DecorCutting>

/** The height above the surface links between strokes travel at (mm). */
export const DECOR_LIFT = 0.5
/** Chord tolerance of arcs flattened for clipping (mm). */
const CHORD = 0.01
/** Longest move of a jittered row (mm): the depth is sampled at least this often. */
const ROW_SAMPLE = 1
/** Moves of one whole texture stroke (its scoop profile). */
const STROKE_SEGMENTS = 12
/** Largest angle variation of a texture stroke at variation 1 (degrees). */
const MAX_TURN = 20
/** A clipped texture stroke shorter than this is left out (mm). */
const MIN_PIECE = 0.3
const EPS = 1e-9
/** How far a row's ends stay inside the area (mm). */
const TRIM = 1e-3

// ── shared helpers (drawing, (i) sketch, generator) ────────────────────────────────────────────

/**
 * The scallop (cusp) height between two parallel cuts `stepover` apart with a ball of radius `R`:
 * h = R − √(R² − (s/2)²); `R` when the cuts are 2R or more apart (they don't meet).
 */
export function scallopHeight(R: number, stepover: number): number {
  const half = stepover / 2
  return half >= R ? R : R - Math.sqrt(R * R - half * half)
}

/** The stepover that leaves a scallop of height `h` with a ball of radius `R` (inverse). */
export function stepoverForScallop(R: number, h: number): number {
  const c = Math.min(h, R)
  return 2 * Math.sqrt(Math.max(0, 2 * R * c - c * c))
}

/**
 * The radius a tool cuts at the surface when its tip is `depth` below it: the largest ρ whose
 * profile height is ≤ depth (the tool's radius when the whole end is in).
 */
export function contactRadius(tool: ToolpathTool, depth: number): number {
  const p = toolProfile(tool)
  if (p.flat) return p.radius
  if (depth <= 0) return 0
  if (p.surface(p.radius) <= depth) return p.radius
  let lo = 0
  let hi = p.radius
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2
    if (p.surface(mid) <= depth) lo = mid
    else hi = mid
  }
  return lo
}

/** The tool's scallop height between cuts `stepover` apart (its profile at half the stepover). */
export function toolScallop(tool: ToolpathTool, stepover: number): number {
  const p = toolProfile(tool)
  const half = stepover / 2
  if (p.flat) return 0
  return half >= p.radius ? p.surface(p.radius) : p.surface(half)
}

/** A seeded pseudo-random sequence in [0, 1) (mulberry32): the same seed, the same numbers. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A pass's default seed: an integer from its id (FNV-1a), so recalculating reproduces it. */
export function seedOf(id: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h % 1_000_000
}

// ── clipping ──────────────────────────────────────────────────────────────────────────────────

/** The region's loops as closed polylines (arcs as chords within `CHORD`). */
export function flattenRegion(region: Region): Vec2[][] {
  const loops: Vec2[][] = []
  for (const piece of region.pieces)
    for (const loop of [piece.outer, ...piece.holes]) {
      const pts: Vec2[] = []
      for (const e of loop.elements) pts.push(...elementPoints(e))
      if (pts.length >= 3) loops.push(pts)
    }
  return loops
}

/** An element's points from its start (its end is the next element's start). */
function elementPoints(e: Element): Vec2[] {
  if (e.kind === 'line') return [e.a]
  const r = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
  const sweep = isFullCircle(e) ? (e.ccw ? 2 * Math.PI : -2 * Math.PI) : arcSweep(e)
  const step = r <= CHORD ? Math.PI / 2 : 2 * Math.acos(Math.max(-1, 1 - CHORD / r))
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / Math.max(step, 1e-3)))
  const a0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
  const out: Vec2[] = []
  for (let k = 0; k < n; k++) {
    const a = a0 + (sweep * k) / n
    out.push([e.centre[0] + r * Math.cos(a), e.centre[1] + r * Math.sin(a)])
  }
  return out
}

/**
 * The parameter intervals [t0, t1] of the line p + t·d inside `loops` (even-odd over every loop:
 * holes and islands included), ascending.
 */
export function clipLine(loops: readonly Vec2[][], p: Vec2, d: Vec2): [number, number][] {
  const ts: number[] = []
  for (const loop of loops)
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!
      const b = loop[(i + 1) % loop.length]!
      const e: Vec2 = [b[0] - a[0], b[1] - a[1]]
      const den = d[0] * e[1] - d[1] * e[0]
      if (Math.abs(den) < 1e-15) continue
      const w: Vec2 = [a[0] - p[0], a[1] - p[1]]
      const t = (w[0] * e[1] - w[1] * e[0]) / den
      const u = (w[0] * d[1] - w[1] * d[0]) / den
      // half-open on the edge so a vertex on the line counts once
      if (u >= 0 && u < 1) ts.push(t)
    }
  ts.sort((x, y) => x - y)
  const out: [number, number][] = []
  for (let k = 0; k + 1 < ts.length; k += 2)
    if (ts[k + 1]! - ts[k]! > EPS) out.push([ts[k]!, ts[k + 1]!])
  return out
}

/** Whether `q` lies inside `loops` (even-odd). */
export function insideLoops(loops: readonly Vec2[][], q: Vec2): boolean {
  let inside = false
  for (const loop of loops)
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const a = loop[i]!
      const b = loop[j]!
      if (a[1] > q[1] !== b[1] > q[1]) {
        const x = ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]
        if (q[0] < x) inside = !inside
      }
    }
  return inside
}

/** Whether the segment a→b lies inside `loops` (one clip interval covers it). */
function segmentInside(loops: readonly Vec2[][], a: Vec2, b: Vec2): boolean {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
  const len = Math.hypot(d[0], d[1])
  if (len < EPS) return true
  return clipLine(loops, a, d).some(([t0, t1]) => t0 <= 1e-6 && t1 >= 1 - 1e-6)
}

// ── strokes ───────────────────────────────────────────────────────────────────────────────────

/** A cut: its points (x, y, z in the face frame), entered at the first and left at the last. */
type Stroke = Vec3[]

const dir = (deg: number): Vec2 => [
  Math.cos((deg * Math.PI) / 180),
  Math.sin((deg * Math.PI) / 180),
]

/** The rows across `loops` at `angle`, `pitch` apart, centred on the bounds: per row its spans. */
function rows(loops: readonly Vec2[][], angle: number, pitch: number): [Vec2, Vec2][][] {
  const u = dir(angle)
  const n: Vec2 = [-u[1], u[0]]
  let lo = Infinity
  let hi = -Infinity
  for (const l of loops)
    for (const q of l) {
      const s = q[0] * n[0] + q[1] * n[1]
      lo = Math.min(lo, s)
      hi = Math.max(hi, s)
    }
  if (!(hi > lo)) return []
  // centred, half a pitch at most from each side: no row runs along the boundary
  const count = Math.max(1, Math.ceil((hi - lo) / pitch - EPS))
  const start = (lo + hi) / 2 - ((count - 1) * pitch) / 2
  const out: [Vec2, Vec2][][] = []
  for (let k = 0; k < count; k++) {
    const s = start + k * pitch
    const p: Vec2 = [n[0] * s, n[1] * s]
    // ends pulled in by `TRIM`: a link along the boundary then lies inside the area
    const spans = clipLine(loops, p, u)
      .filter(([t0, t1]) => t1 - t0 > 2 * TRIM)
      .map(([t0, t1]): [Vec2, Vec2] => [
        [p[0] + u[0] * (t0 + TRIM), p[1] + u[1] * (t0 + TRIM)],
        [p[0] + u[0] * (t1 - TRIM), p[1] + u[1] * (t1 - TRIM)],
      ])
    if (spans.length > 0) out.push(spans)
  }
  return out
}

/**
 * A depth along a row: value noise between `min` and `max` with knots `spacing` apart (smooth,
 * cosine-interpolated), from the sequence `rnd`.
 */
function noise(rnd: () => number, min: number, max: number, spacing: number) {
  const knots: number[] = []
  const at = (k: number): number => {
    while (knots.length <= k) knots.push(min + (max - min) * rnd())
    return knots[k]!
  }
  return (s: number): number => {
    if (max - min < EPS) return max
    const x = Math.max(0, s) / spacing
    const k = Math.floor(x)
    const f = (1 - Math.cos((x - k) * Math.PI)) / 2
    return at(k) * (1 - f) + at(k + 1) * f
  }
}

/** Raster strokes at `angle`: each span a cut, rows alternating direction (zigzag). */
function rasterStrokes(
  loops: readonly Vec2[][],
  s: DecorStrategy,
  angle: number,
  surface: number,
  rnd: () => number,
): Stroke[] {
  const out: Stroke[] = []
  const min = s.depthMax * s.depthMin
  rows(loops, angle, s.pitch).forEach((spans, k) => {
    const ordered = k % 2 === 0 ? spans : [...spans].reverse().map(([a, b]): [Vec2, Vec2] => [b, a])
    for (const [a, b] of ordered) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      const depth = noise(rnd, min, s.depthMax, 4 * s.pitch)
      const n = min === s.depthMax ? 1 : Math.max(1, Math.ceil(len / ROW_SAMPLE))
      const stroke: Stroke = []
      for (let i = 0; i <= n; i++) {
        const t = i / n
        stroke.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, surface - depth(t * len)])
      }
      out.push(stroke)
    }
  })
  return out
}

/**
 * The scoop profile of a texture stroke, 0 at both ends and 1 at a third of its length:
 * g(t) = 27/4 · t · (1 − t)². A gouge's cut: it bites in steeply and sweeps out tangentially,
 * so every scoop has a short dark entry and a long shallow tail lit the same way.
 */
export const scoopProfile = (t: number): number => 6.75 * t * (1 - t) * (1 - t)

interface ScoopPiece {
  readonly lo: number
  readonly hi: number
}

/** A scoop's line (start `p`, vector `d`) centred at `c` along `u`, `off` along `n`, clipped. */
function scoop(
  loops: readonly Vec2[][],
  u: Vec2,
  n: Vec2,
  c: number,
  off: number,
  angle: number,
  length: number,
): { p: Vec2; d: Vec2; pieces: ScoopPiece[] } {
  const m: Vec2 = [u[0] * c + n[0] * off, u[1] * c + n[1] * off]
  const t = dir(angle)
  const p: Vec2 = [m[0] - (t[0] * length) / 2, m[1] - (t[1] * length) / 2]
  const d: Vec2 = [t[0] * length, t[1] * length]
  const pieces = clipLine(loops, p, d)
    .map(([t0, t1]) => ({ lo: Math.max(0, t0), hi: Math.min(1, t1) }))
    .filter((q) => q.hi - q.lo > EPS)
  return { p, d, pieces }
}

/**
 * Texture strokes, the hand-tooled (adzed) look: overlapping scoops laid like bricks. Rows at
 * `angle`, `pitch` apart; along each row a scoop every (1 − `overlap`) × `strokeLength`, the odd
 * rows shifted half a step, so the scoops' tails meet the next rows' deepest parts and no flat
 * floor stays between them. Each scoop's length (`strokeMin`–1 × `strokeLength`), depth
 * (`depthMin`–1 × `depthMax`, profile `scoopProfile`), turn (± `variation` × `MAX_TURN`) and
 * position (± `variation` × a quarter of the step and of the pitch) come from the seeded
 * sequence; all are cut the same way (as a carver pulls the gouge), the rows visited in a zigzag.
 * Clipped to the area: a scoop crossing the boundary is cut up to it.
 */
function textureStrokes(
  loops: readonly Vec2[][],
  s: DecorStrategy,
  surface: number,
  rnd: () => number,
): Stroke[] {
  const L = s.strokeLength ?? 4 * s.pitch
  const minL = s.strokeMin ?? 0.7
  const step = Math.max(L * (1 - (s.overlap ?? 0.4)), s.pitch / 4)
  const v = s.variation ?? 0.3
  const u = dir(s.angle)
  const n: Vec2 = [-u[1], u[0]]
  let nlo = Infinity
  let nhi = -Infinity
  let ulo = Infinity
  let uhi = -Infinity
  for (const l of loops)
    for (const q of l) {
      const a = q[0] * u[0] + q[1] * u[1]
      const b = q[0] * n[0] + q[1] * n[1]
      ulo = Math.min(ulo, a)
      uhi = Math.max(uhi, a)
      nlo = Math.min(nlo, b)
      nhi = Math.max(nhi, b)
    }
  if (!(nhi > nlo) || !(uhi > ulo)) return []
  const count = Math.max(1, Math.ceil((nhi - nlo) / s.pitch - EPS))
  const first = (nlo + nhi) / 2 - ((count - 1) * s.pitch) / 2
  // scoops centred from half a scoop before the area to half a scoop after it
  const from = ulo - L / 2
  const across = Math.ceil((uhi - ulo + L) / step) + 1
  const out: Stroke[] = []
  for (let k = 0; k < count; k++) {
    const off = first + k * s.pitch
    const shift = k % 2 === 1 ? step / 2 : 0
    // every scoop of the row draws its numbers in the same order, whichever way it is visited
    const row: Stroke[][] = []
    for (let j = 0; j < across; j++) {
      const length = L * (minL + (1 - minL) * rnd())
      const depth = s.depthMax * (s.depthMin + (1 - s.depthMin) * rnd())
      const turn = (rnd() * 2 - 1) * v * MAX_TURN
      const dAcross = (rnd() * 2 - 1) * v * s.pitch * 0.25
      const dAlong = (rnd() * 2 - 1) * v * step * 0.25
      const c = from + shift + j * step + dAlong
      // a scoop the boundary cuts short is laid on its row, unturned, when that keeps more of it
      // (the edge rows stay whole: a turned scoop there would leave the area)
      const jittered = scoop(loops, u, n, c, off + dAcross, s.angle + turn, length)
      const kept = (x: ScoopPiece[]) => x.reduce((sum, q) => sum + q.hi - q.lo, 0)
      let lay = jittered
      if (kept(jittered.pieces) < 1 - EPS) {
        const plain = scoop(loops, u, n, c, off, s.angle, length)
        if (kept(plain.pieces) > kept(jittered.pieces) + EPS) lay = plain
      }
      const { p, d } = lay
      const pieces: Stroke[] = []
      for (const { lo, hi } of lay.pieces) {
        if ((hi - lo) * length < MIN_PIECE) continue
        const segments = Math.max(2, Math.ceil(STROKE_SEGMENTS * (hi - lo)))
        const stroke: Stroke = []
        for (let i = 0; i <= segments; i++) {
          const f = lo + ((hi - lo) * i) / segments
          stroke.push([p[0] + d[0] * f, p[1] + d[1] * f, surface - depth * scoopProfile(f)])
        }
        pieces.push(stroke)
      }
      row.push(pieces)
    }
    const visit = k % 2 === 1 ? [...row].reverse() : row
    for (const pieces of visit) out.push(...pieces)
  }
  return out
}

// ── generator ─────────────────────────────────────────────────────────────────────────────────

/**
 * The decorative pass's toolpath: its strokes in order, each entered from `DECOR_LIFT` above the
 * surface (fed down at the plunge rate, a texture stroke starts at the surface) and left the same
 * way; between strokes a traverse at that height where the straight link stays inside the area,
 * else up to the retract height. One `finish` pass.
 */
export function generateDecor(input: DecorInput, steps: Steps = noSteps): AppResult<Toolpath> {
  const issues = commonIssues(input)
  const s = input.strategy
  issues.positive('strategy.depthMax', s.depthMax)
  issues.positive('strategy.pitch', s.pitch)
  const checked = issues.result('generateDecor', input.planOperationId)
  if (checked.isErr()) return Err(checked.unwrapErr())
  const step = steps.step({ done: 0, total: 1, label: s.pattern })
  if (step.isErr()) return Err(step.unwrapErr())
  const { surface, area } = input.operation
  const loops = flattenRegion(area)
  const rnd = seededRandom(s.seed)
  const strokes =
    s.pattern === 'texture'
      ? textureStrokes(loops, s, surface, rnd)
      : [
          ...rasterStrokes(loops, s, s.angle, surface, rnd),
          ...(s.pattern === 'crosshatch'
            ? rasterStrokes(loops, s, s.angle2 ?? s.angle + 90, surface, rnd)
            : []),
        ]
  const { feedRate, plungeRate } = input.cutting
  const { clearanceHeight, retractHeight } = input.heights
  const lift = surface + DECOR_LIFT
  const b = new MoveBuilder()
  b.pass('finish')
  let last: Vec3 | undefined
  for (const stroke of strokes) {
    const first = stroke[0]!
    const xy: Vec2 = [first[0], first[1]]
    if (last === undefined) {
      b.rapid([xy[0], xy[1], clearanceHeight], 'traverse')
      b.rapid([xy[0], xy[1], retractHeight], 'approach')
      b.line([xy[0], xy[1], lift], plungeRate, 'approach')
    } else if (segmentInside(loops, [last[0], last[1]], xy)) {
      b.rapid([last[0], last[1], lift], 'retract')
      b.rapid([xy[0], xy[1], lift], 'traverse')
    } else {
      b.rapid([last[0], last[1], retractHeight], 'retract')
      b.rapid([xy[0], xy[1], retractHeight], 'traverse')
      b.line([xy[0], xy[1], lift], plungeRate, 'approach')
    }
    // down from the lift: through air to the surface, then into the floor
    if (first[2] < surface - EPS) {
      b.line([xy[0], xy[1], surface], plungeRate, 'approach')
      b.line(first, plungeRate, 'plunge')
    } else b.line(first, plungeRate, 'approach')
    for (const q of stroke.slice(1)) b.line(q, feedRate, 'cut')
    last = stroke.at(-1)!
  }
  if (last !== undefined) b.rapid([last[0], last[1], clearanceHeight], 'retract')
  return Ok(toolpath(input, b.build()))
}

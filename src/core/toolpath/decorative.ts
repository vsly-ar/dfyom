/**
 * Decorative finishes (Plan workbench PW14, PQ6 (1); PW14b retuned): `texture` (overlapping
 * scoops laid like bricks, the "hand-tooled" look), `raster` (parallel rows, the "scalloped"
 * look, depth jittered between the min and max depth) and `crosshatch` (a raster at two angles)
 * on a pocket floor or a faced area; PW15 adds `spiral`, `radial`, `perlee` and `flute`
 * (`decor-patterns.ts`).
 * The generator cuts below the target's surface (`surface`, the floor's z in the face frame) and
 * never deeper than `depthMax` below it; every stroke stays inside `area`, the tool-centre region
 * the request gives (the floor inset by the tool radius and the boundary offset). Deterministic:
 * the same input (its `seed` included) gives the same toolpath, byte for byte.
 * Doc: docs/plans/proposal-plan-workbench.md#decorative-finishes,
 * docs/plans/proposal-plan-workbench.md#implementation-pw14,
 * docs/plans/proposal-plan-workbench.md#implementation-pw15
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import type { Region } from '../geometry/2d/model'
import { generateBrush, type BrushWork } from './brush'
import { noSteps, type Steps } from '../workers/steps'
import { commonIssues, toolpath } from './common'
import {
  clipLine,
  dir,
  EPS,
  flattenRegion,
  noise,
  rows,
  segmentInside,
  type Stroke,
} from './decor-geometry'
import { decorPatternStrokes } from './decor-patterns'
import type { CuttingParams, GeneratorInput, Toolpath, ToolpathTool, Vec2, Vec3 } from './model'
import { MoveBuilder } from './path'
import { toolProfile } from './tool-profile'
import type { SlopeFloor } from '../geometry/slope'
import { generateSlopeFinish, type MarginSide, type SlopeRow } from './slope-finish'
import { pushAll } from '../../shared/long-arrays'

export const DECOR_PATTERNS = [
  'texture',
  'raster',
  'crosshatch',
  // PW15
  'spiral',
  'radial',
  'perlee',
  'flute',
  // DF280: the slope finish (slope-finish.ts)
  'slope',
  // DF1360: a brush dragged over the face (brush.ts)
  'brush',
] as const
export type DecorPattern = (typeof DECOR_PATTERNS)[number]

/** What a decorative pass cuts: the surface it decorates and where the tool centre may go. */
export interface DecorOperation {
  readonly id: string
  /** z of the decorated surface in the face frame (≤ 0): a pocket's floor, a facing's face. */
  readonly surface: number
  /** The tool-centre region: the surface inset by the tool radius and the boundary offset. */
  readonly area: Region
  /**
   * DF1359: the setup has clamps or other workholding: a link that leaves the area crosses at the
   * clearance height, which stands above them, not at the retract height. Absent: none.
   */
  readonly clamped?: true
  /** DF280: the slope finish's sloped floor (face frame); `surface` its shallowest z. */
  readonly slope?: SlopeFloor
  /**
   * DF891: the box of the tool-centre region before it was cut down to the material (face frame:
   * min u, min v, max u, max v), the sides a pass margin is measured from; absent without one.
   */
  readonly bounds?: readonly [number, number, number, number]
  /**
   * DF982: the slope finish's rows (`slopeRows` of this operation) with the entries the truth
   * before the pass allows; absent: the generator makes them, entered from the retract height.
   * Doc: docs/modes/sloped-floor.md#one-way-climb-df982
   */
  readonly rows?: readonly SlopeRow[]
  /**
   * DF904: the slope finish's step layers, highest first: before its finishing rows the pass
   * runs its rows again `lift` above them, so no row meets more than its cutting height. Absent:
   * none.
   * Doc: docs/modes/sloped-floor.md#taking-the-steps-df904
   */
  readonly layers?: readonly SlopeLayer[]
  /** DF1360: where a brush may go beside the finished area. */
  readonly brush?: BrushWork
}

/** DF904: one step layer of the slope finish (`DecorOperation.layers`). */
export interface SlopeLayer {
  /** How far above the finishing rows its rows run (mm, vertical). */
  readonly lift: number
  /** The runs it cuts, in cutting order. */
  readonly rows: readonly SlopeRow[]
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
  /**
   * Row direction (degrees from the face frame's +X; the request turns the user's machine angle,
   * DF671); crosshatch's second pass at `angle2`.
   */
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
  /**
   * PW15 spiral, radial: the centre's offset from the area's centre (its bounds' middle) along the
   * face's X and Y (mm).
   */
  readonly centreX?: number
  readonly centreY?: number
  /** PW15 spiral: depth waves per turn (0: none; the depth then jitters by the seed). */
  readonly waves?: number
  /** PW15 radial: the radius the longest rays start at (mm). */
  readonly hub?: number
  /** PW15 perlée: a spot's Ø (mm). */
  readonly spot?: number
  /**
   * DF1359 perlée: each spot is one touch (straight down, a dwell, up), no swirl; `dwell` s long.
   * Doc: docs/modes/surface-finish.md#touch-spots
   */
  readonly spotMotion?: 'touch'
  readonly dwell?: number
  /** PW15 flute: how long a flute ramps in and out at its ends (mm). */
  readonly ramp?: number
  /** DF280 slope: the target cusp normal to the slope (mm). */
  readonly scallop?: number
  /** DF280 slope: the stock the clearing left on the slope (normal, mm). */
  readonly stockAxial?: number
  /**
   * DF891 slope: how far short of the region's chosen sides (`marginSides`, face frame) the tool
   * centre stops (mm, horizontal); absent or 0: none.
   */
  readonly margin?: number
  readonly marginSides?: readonly MarginSide[]
  /** DF1360 brush: rows there and back; absent: one way. */
  readonly bothWays?: true
  /** DF1360 brush: a test strip, one short row per press (mm), rising, in place of the face. */
  readonly strip?: readonly number[]
}

export type DecorCutting = Pick<CuttingParams, 'spindleSpeed' | 'feedRate' | 'plungeRate'>
export type DecorInput = GeneratorInput<DecorOperation, DecorStrategy, DecorCutting>

/** The height above the surface links between strokes travel at (mm). */
export const DECOR_LIFT = 0.5
/** Longest move of a jittered row (mm): the depth is sampled at least this often. */
const ROW_SAMPLE = 1
/** Moves of one whole texture stroke (its scoop profile). */
const STROKE_SEGMENTS = 12
/** Largest angle variation of a texture stroke at variation 1 (degrees). */
const MAX_TURN = 20
/** A clipped texture stroke shorter than this is left out (mm). */
const MIN_PIECE = 0.3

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

/** The clipping helpers, re-exported (PW14's API; they live in `decor-geometry.ts` since PW15). */
export { clipLine, contactRadius, flattenRegion, insideLoops } from './decor-geometry'

// ── strokes ───────────────────────────────────────────────────────────────────────────────────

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
    for (const pieces of visit) pushAll(out, pieces)
  }
  return out
}

// ── generator ─────────────────────────────────────────────────────────────────────────────────

/**
 * The decorative pass's toolpath: its strokes in order, each entered from `DECOR_LIFT` above the
 * surface (fed down at the plunge rate, a texture stroke starts at the surface) and left the same
 * way; between strokes a traverse at that height where the straight link stays inside the area,
 * else up to the retract height (over workholding to the clearance height). One `finish` pass.
 * DF1359: a touch spot goes down from the lift in one plunge and dwells at its depth.
 */
export function generateDecor(input: DecorInput, steps: Steps = noSteps): AppResult<Toolpath> {
  if (input.strategy.pattern === 'slope') return generateSlopeFinish(input, steps)
  if (input.strategy.pattern === 'brush') return generateBrush(input, steps)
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
      : s.pattern === 'raster' || s.pattern === 'crosshatch'
        ? [
            ...rasterStrokes(loops, s, s.angle, surface, rnd),
            ...(s.pattern === 'crosshatch'
              ? rasterStrokes(loops, s, s.angle2 ?? s.angle + 90, surface, rnd)
              : []),
          ]
        : decorPatternStrokes(loops, s, input.tool, surface, rnd)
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
      const over = input.operation.clamped === true ? clearanceHeight : retractHeight
      b.rapid([last[0], last[1], over], 'retract')
      b.rapid([xy[0], xy[1], over], 'traverse')
      if (over !== retractHeight) b.rapid([xy[0], xy[1], retractHeight], 'approach')
      b.line([xy[0], xy[1], lift], plungeRate, 'approach')
    }
    // down from the lift: through air to the surface, then into the floor
    if (s.spotMotion === 'touch') {
      b.line(first, plungeRate, 'plunge')
      b.dwell(s.dwell ?? 0)
    } else if (first[2] < surface - EPS) {
      b.line([xy[0], xy[1], surface], plungeRate, 'approach')
      b.line(first, plungeRate, 'plunge')
    } else b.line(first, plungeRate, 'approach')
    for (const q of stroke.slice(1)) b.line(q, feedRate, 'cut')
    last = stroke.at(-1)!
  }
  if (last !== undefined) b.rapid([last[0], last[1], clearanceHeight], 'retract')
  return Ok(toolpath(input, b.build()))
}

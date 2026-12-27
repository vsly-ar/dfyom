// The Plan operation drawing as a pure model (v0.7 PW9): a pass's toolpath moves as flat
// segments with their role groups (arcs and helices as short chords, drill cycles as marks with
// their peck schedule), the views they are drawn in (plan: setup WCS X, Y from the top; section:
// X, Z, the moves projected), the dimensions of each pass type with their anchors found in the
// moves, measured values and edit targets, and where a dimension sits: at the rule offset (at its
// feature, short extension lines; a small one with its value beside it), or at its stored offset
// (model mm from its anchor, `PlanOperation.drawing`); the section's own Z scale. No DOM, no React.
// Doc: docs/plans/proposal-plan-workbench.md#2d-drawing-view, #implementation-pw9
import type { PassType } from '../../../../../../core/plan/passes/model'
import type { FeedField } from '../../../../../../core/plan/plan.dto'
import type { StrategyKey } from '../../../../../../core/plan/passes/fields'
import type { MoveRole, Pass, Toolpath, Vec3 } from '../../../../../../core/toolpath/model'
import { peckDepths } from '../../../../../../core/toolpath/stats'
import { segmentGroupOfRole, type RoleGroup } from '../../../../viewport/toolpath-lines'
import { maxOf, minOf } from '../../../../../../shared/long-arrays'

export type Pt = readonly [number, number]

/** One straight piece of a move (arcs are cut in chords of at most `ARC_STEP`). */
export interface DrawSegment {
  readonly a: Vec3
  readonly b: Vec3
  readonly role: MoveRole
  readonly group: RoleGroup
  readonly rapid: boolean
  /** AC6: the engagement measured along the move (degrees, adaptive cutting moves only). */
  readonly engagement?: number
}

/** A drill cycle: its hole, top, bottom, retract level and each peck's bottom (Z, mm). */
export interface DrillMark {
  readonly at: Pt
  readonly top: number
  readonly bottom: number
  readonly retract: number
  readonly pecks: readonly number[]
  /** The cycle's peck decrement and least peck (PW6), when it has them. */
  readonly decrement?: number
  readonly minPeck?: number
}

/** The first helix of a pass (its entry): centre and radius of the tool centre's circle. */
export interface Helix {
  readonly centre: Pt
  readonly radius: number
}

/** A pass's moves, flat. */
export interface PassMoves {
  readonly segments: readonly DrawSegment[]
  readonly drills: readonly DrillMark[]
  readonly helix: Helix | undefined
  /** Where its first entry (plunge, ramp or drill) starts, plan view. */
  readonly entry: Pt | undefined
  /** AC6: the largest engagement limit of its passes (degrees), when they measured any. */
  readonly engagementLimit?: number
}

export interface Box2 {
  readonly min: Pt
  readonly max: Pt
}

/** The largest angle (rad) of one chord of an arc. */
const ARC_STEP = (8 * Math.PI) / 180
const EPS = 1e-6
/** Levels and intersections closer than this (mm) are one. */
const SAME = 1e-3

/** The moves of the toolpath's passes that `keep` accepts, flat (positions carry on between passes). */
export function passMoves(toolpath: Toolpath, keep: (p: Pass) => boolean): PassMoves {
  const segments: DrawSegment[] = []
  const drills: DrillMark[] = []
  let helix: Helix | undefined
  let entry: Pt | undefined
  let pos: Vec3 | undefined
  let limit: number | undefined
  const push = (
    a: Vec3,
    b: Vec3,
    role: MoveRole,
    rapid: boolean,
    kept: boolean,
    engagement?: number,
  ) => {
    if (!kept) return
    if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < EPS) return
    segments.push({
      a,
      b,
      role,
      group: segmentGroupOfRole(role),
      rapid,
      ...(engagement === undefined ? {} : { engagement }),
    })
    if (entry === undefined && (role === 'plunge' || role === 'ramp')) entry = [a[0], a[1]]
  }
  for (const pass of toolpath.passes) {
    const kept = keep(pass)
    if (kept && pass.engagement !== undefined) limit = Math.max(limit ?? 0, pass.engagement.limit)
    for (const m of pass.moves) {
      if (m.kind === 'drill') {
        const pecks =
          m.cycle === 'simple' || m.peck === undefined || m.peck <= 0
            ? [m.bottom]
            : peckDepths(m.top, m.bottom, m.peck, m.decrement, m.minPeck)
        if (kept) {
          drills.push({
            at: m.at,
            top: m.top,
            bottom: m.bottom,
            retract: m.retract,
            pecks,
            ...(pecks.length > 1 && m.decrement !== undefined && m.decrement > 0
              ? {
                  decrement: m.decrement,
                  ...(m.minPeck !== undefined ? { minPeck: m.minPeck } : {}),
                }
              : {}),
          })
          entry ??= [m.at[0], m.at[1]]
        }
        pos = [m.at[0], m.at[1], m.retract]
        continue
      }
      const from = pos
      pos = m.to
      if (from === undefined) continue
      if (m.kind === 'arc') {
        const c = m.center
        const r0 = Math.hypot(from[0] - c[0], from[1] - c[1])
        const a0 = Math.atan2(from[1] - c[1], from[0] - c[0])
        const a1 = Math.atan2(m.to[1] - c[1], m.to[0] - c[0])
        let sweep = m.cw ? a0 - a1 : a1 - a0
        while (sweep <= EPS) sweep += 2 * Math.PI
        if (kept && helix === undefined && m.role === 'ramp' && r0 > EPS)
          helix = { centre: [c[0], c[1]], radius: r0 }
        const n = Math.max(1, Math.ceil(sweep / ARC_STEP))
        const r1 = Math.hypot(m.to[0] - c[0], m.to[1] - c[1])
        let prev: Vec3 = from
        for (let i = 1; i <= n; i++) {
          const t = i / n
          const ang = a0 + (m.cw ? -1 : 1) * sweep * t
          const r = r0 + (r1 - r0) * t
          const p: Vec3 =
            i === n
              ? m.to
              : [
                  c[0] + r * Math.cos(ang),
                  c[1] + r * Math.sin(ang),
                  from[2] + (m.to[2] - from[2]) * t,
                ]
          push(prev, p, m.role, false, kept, m.engagement)
          prev = p
        }
        continue
      }
      push(
        from,
        m.to,
        m.role,
        m.kind === 'rapid',
        kept,
        m.kind === 'line' ? m.engagement : undefined,
      )
    }
  }
  return {
    segments,
    drills,
    helix,
    entry,
    ...(limit === undefined ? {} : { engagementLimit: limit }),
  }
}

/**
 * A `keep` for `passMoves`: the toolpath passes cut by the plan pass of `type` (a toolpath pass's
 * `passId` is the pass type, `tagPasses`; an untagged one follows the pass before it, as
 * `sectionToolpath`); `others` keeps the rest instead. Call once per `passMoves`.
 */
export function ofPassType(type: string, others = false): (p: Pass) => boolean {
  let previous = false
  return (p) => {
    const mine = p.passId === undefined ? previous : p.passId === type
    previous = mine
    return mine !== others
  }
}

/** Segments kept with the toolpaths drawn last (about 100 bytes each). */
const KEPT_SEGMENTS = 1_000_000

interface Kept {
  readonly parts: Map<string, PassMoves>
  segments: number
}

const keptMoves = new WeakMap<Toolpath, Kept>()
/** Whose moves are kept, the one made last at the end. */
let drawnLast: WeakRef<Toolpath>[] = []

/**
 * `make`'s moves of a toolpath, kept while it is one of the last drawn (alpha PF2: the drawing and
 * the pass's (i) ask on each render). A toolpath is never changed in place; a new one is another
 * object.
 */
function movesOf(toolpath: Toolpath, part: string, make: () => PassMoves): PassMoves {
  let kept = keptMoves.get(toolpath)
  const known = kept?.parts.get(part)
  if (known !== undefined) return known
  if (kept === undefined) keptMoves.set(toolpath, (kept = { parts: new Map(), segments: 0 }))
  const made = make()
  kept.parts.set(part, made)
  kept.segments += made.segments.length
  const others = drawnLast.filter((r) => r.deref() !== toolpath)
  let total = kept.segments
  drawnLast = []
  for (const r of others.reverse()) {
    const t = r.deref()
    const k = t === undefined ? undefined : keptMoves.get(t)
    if (t === undefined || k === undefined) continue
    total += k.segments
    if (total > KEPT_SEGMENTS) keptMoves.delete(t)
    else drawnLast.unshift(r)
  }
  drawnLast.push(new WeakRef(toolpath))
  return made
}

/** The moves of the plan pass of `type`, or the whole toolpath (undefined). */
export const movesOfPass = (toolpath: Toolpath, type: string | undefined): PassMoves =>
  type === undefined
    ? movesOf(toolpath, 'all', () => passMoves(toolpath, () => true))
    : movesOf(toolpath, `pass ${type}`, () => passMoves(toolpath, ofPassType(type)))

/** The moves of every other pass than the plan pass of `type`. */
export const movesBeside = (toolpath: Toolpath, type: string): PassMoves =>
  movesOf(toolpath, `beside ${type}`, () => passMoves(toolpath, ofPassType(type, true)))

/** What a walls pass's dimensions measure: its laps, not the levels it cuts through (DF1213). */
export const wallMoves = (toolpath: Toolpath): PassMoves =>
  movesOf(toolpath, 'laps', () => {
    const walls = ofPassType('walls')
    return passMoves(toolpath, (p) => walls(p) && p.kind !== 'through')
  })

/** `make`, asked once per moves: they are kept (`movesOfPass`), so what is read of them is too. */
export function oncePer<T>(make: (moves: PassMoves) => T): (moves: PassMoves) => T {
  const kept = new WeakMap<PassMoves, { readonly made: T }>()
  return (moves) => {
    let k = kept.get(moves)
    if (k === undefined) kept.set(moves, (k = { made: make(moves) }))
    return k.made
  }
}

const isCutting = (s: DrawSegment): boolean => s.group === 'cut'
const level = (s: DrawSegment): boolean => isCutting(s) && Math.abs(s.a[2] - s.b[2]) < EPS

/** The Z levels of the pass's horizontal cutting moves, highest first (one per `SAME` band). */
export const cutLevels = oncePer((moves): readonly number[] => {
  const zs = moves.segments.filter(level).map((s) => s.a[2])
  for (const d of moves.drills) zs.push(d.bottom)
  zs.sort((a, b) => b - a)
  const out: number[] = []
  for (const z of zs) if (out.length === 0 || out[out.length - 1]! - z > SAME) out.push(z)
  return out
})

/** The box of a path's coordinates. */
function boxOf(us: readonly number[], vs: readonly number[]): Box2 | undefined {
  if (us.length === 0) return undefined
  return { min: [minOf(us), minOf(vs)], max: [maxOf(us), maxOf(vs)] }
}

/** The plan-view box of the moves that touch material (cutting, entry, leads; drill holes). */
export const planBox = oncePer((moves): Box2 | undefined => {
  const xs: number[] = []
  const ys: number[] = []
  for (const s of moves.segments)
    if (s.group !== 'nonCutting') {
      xs.push(s.a[0], s.b[0])
      ys.push(s.a[1], s.b[1])
    }
  for (const d of moves.drills) {
    xs.push(d.at[0])
    ys.push(d.at[1])
  }
  return boxOf(xs, ys)
})

/** The section box (X, Z) of the same moves, with the stock top Z0 and the drills' retracts. */
export const sectionBox = oncePer((moves): Box2 | undefined => {
  const xs: number[] = []
  const zs: number[] = [0]
  for (const s of moves.segments)
    if (s.group !== 'nonCutting') {
      xs.push(s.a[0], s.b[0])
      zs.push(s.a[2], s.b[2])
    }
  for (const d of moves.drills) {
    xs.push(d.at[0])
    zs.push(d.bottom, d.retract)
  }
  return boxOf(xs, zs)
})

export function unionBox(boxes: readonly (Box2 | undefined)[]): Box2 | undefined {
  const bs = boxes.filter((b): b is Box2 => b !== undefined)
  if (bs.length === 0) return undefined
  return {
    min: [Math.min(...bs.map((b) => b.min[0])), Math.min(...bs.map((b) => b.min[1]))],
    max: [Math.max(...bs.map((b) => b.max[0])), Math.max(...bs.map((b) => b.max[1]))],
  }
}

/**
 * Where the cutting moves at `z` (any Z when undefined) cross the probe line through `at` across
 * `axis` (0: a line of constant Y, crossings are X values; 1: constant X, Y values), sorted.
 */
export function crossings(
  moves: PassMoves,
  axis: 0 | 1,
  at: number,
  z: number | undefined,
): number[] {
  const o = axis === 0 ? 1 : 0
  const out: number[] = []
  for (const s of moves.segments) {
    if (!isCutting(s)) continue
    if (z !== undefined && !(Math.abs(s.a[2] - z) < SAME && Math.abs(s.b[2] - z) < SAME)) continue
    const da = s.a[o] - at
    const db = s.b[o] - at
    if (da * db > 0 || (Math.abs(da) < EPS && Math.abs(db) < EPS)) continue
    const t = Math.abs(da - db) < EPS ? 0 : da / (da - db)
    out.push(s.a[axis] + (s.b[axis] - s.a[axis]) * t)
  }
  out.sort((a, b) => a - b)
  const merged: number[] = []
  for (const v of out)
    if (merged.length === 0 || v - merged[merged.length - 1]! > SAME) merged.push(v)
  return merged
}

/** The probe line through the centre of the moves' box: across X when it crosses ≥ 2 moves, else Y. */
function probe(
  moves: PassMoves,
  z: number | undefined,
): { axis: 0 | 1; at: number; hits: number[] } | undefined {
  const box = planBox(moves)
  if (box === undefined) return undefined
  const cy = (box.min[1] + box.max[1]) / 2
  const cx = (box.min[0] + box.max[0]) / 2
  const x = crossings(moves, 0, cy, z)
  if (x.length >= 2) return { axis: 0, at: cy, hits: x }
  const y = crossings(moves, 1, cx, z)
  if (y.length >= 2) return { axis: 1, at: cx, hits: y }
  return x.length > 0
    ? { axis: 0, at: cy, hits: x }
    : y.length > 0
      ? { axis: 1, at: cx, hits: y }
      : undefined
}

const onProbe = (axis: 0 | 1, along: number, at: number): Pt =>
  axis === 0 ? [along, at] : [at, along]

// ── dimensions ──────────────────────────────────────────────────────────────────────────────

/** The dimensions a pass type may show (proposal § 2D drawing view, as built in PW9). */
export const DIM_KEYS = [
  'stepover',
  'stockRadial',
  'helixD',
  'allowance',
  'stepdown',
  'stockAxial',
  'finishStepdown',
  'depth',
  'firstPeck',
  'decrement',
  'minPeck',
  'retract',
  // PW14: a decorative pass's row pitch and max depth
  'pitch',
  'depthMax',
  // DF1360: a brush pass's row spacing and press
  'spacing',
  'press',
] as const
export type DimKey = (typeof DIM_KEYS)[number]

/** What double-clicking the value edits: a pass param, or a feeds field of the pass. */
export type EditTarget =
  | { readonly kind: 'param'; readonly key: StrategyKey }
  | { readonly kind: 'feed'; readonly field: Extract<FeedField, 'stepover' | 'stepdown'> }

export type DrawingView = 'plan' | 'section'

export interface Dimension {
  /** `<pass id>.<dimension key>`: the key of its stored offset. */
  readonly key: string
  readonly dim: DimKey
  readonly view: DrawingView
  /** The measured feature's two ends (plan: X, Y; section: X, Z; mm). */
  readonly a: Pt
  readonly b: Pt
  /** Measured length, mm. */
  readonly value: number
  /** The side its rule position is on (a unit vector across the measured direction). */
  readonly side: Pt
  /**
   * Where the rule puts it: `onFeature` – the dimension line on the measured points themselves
   * (the walls or rings it measures are its extension lines: none drawn); `beside` – off to
   * `side`, the rule gap past `clear` mm from its anchor (a drill's radius), stepped per side.
   */
  readonly rule: 'onFeature' | 'beside'
  readonly clear?: number
  /** Absent: read-only (a design value, or no field). */
  readonly edit?: EditTarget
}

/** What the dimensions are measured from. */
export interface DimensionInput {
  readonly passId: string
  readonly type: PassType
  /**
   * The shown pass's moves (a roughing pass: its machining operation's toolpath); a walls pass's
   * without its through levels (`wallMoves`).
   */
  readonly moves: PassMoves
  /** Every pass of the operation (for a finishing pass's cut wall, a floor's clearing level). */
  readonly operation: PassMoves
  /** The operation's cutting pass (its clearing or profile) alone. */
  readonly cutting: PassMoves | undefined
  /** Tool radius of the shown pass and of the operation's own tool (mm). */
  readonly radius: number
  readonly operationRadius: number
}

const LEFT: Pt = [-1, 0]
const RIGHT: Pt = [1, 0]
const DOWN: Pt = [0, -1]

const span = (a: Pt, b: Pt): number => Math.hypot(b[0] - a[0], b[1] - a[1])

/** The stepover on the probe line at the pass's lowest level, between its first two crossings. */
function stepoverDim(input: DimensionInput, key: string, edit: EditTarget): Dimension | undefined {
  const lv = cutLevels(input.moves)
  const p = probe(input.moves, lv[lv.length - 1])
  if (p === undefined || p.hits.length < 2) return undefined
  const a = onProbe(p.axis, p.hits[0]!, p.at)
  const b = onProbe(p.axis, p.hits[1]!, p.at)
  return {
    key,
    dim: 'stepover',
    view: 'plan',
    a,
    b,
    value: span(a, b),
    side: p.axis === 0 ? DOWN : LEFT,
    rule: 'onFeature',
    edit,
  }
}

/**
 * The stock between the cut wall of `cut` (tool radius `rc`) and the finished wall of `fin`
 * (radius `rf`) on the probe line through `fin`, on its low side: each wall is the tool centre's
 * first crossing ∓ the radius, on the side away from the cut.
 */
function wallStock(
  cut: PassMoves,
  rc: number,
  fin: PassMoves,
  rf: number,
): { a: Pt; b: Pt; axis: 0 | 1 } | undefined {
  const p = probe(fin, undefined)
  if (p === undefined) return undefined
  const c = crossings(cut, p.axis, p.at, undefined)
  if (c.length === 0) return undefined
  const xf = p.hits[0]!
  const xc = c[0]!
  if (Math.abs(xc - xf) < SAME) return undefined
  const s = Math.sign(xc - xf)
  return {
    a: onProbe(p.axis, xf - s * rf, p.at),
    b: onProbe(p.axis, xc - s * rc, p.at),
    axis: p.axis,
  }
}

/** A vertical section dimension between Z `z0` and `z1` at X `x` (left of the moves). */
function zDim(
  key: string,
  dim: DimKey,
  x: number,
  z0: number,
  z1: number,
  edit?: EditTarget,
  place: { side?: Pt; clear?: number } = {},
): Dimension | undefined {
  if (!(Math.abs(z0 - z1) > SAME)) return undefined
  const a: Pt = [x, Math.max(z0, z1)]
  const b: Pt = [x, Math.min(z0, z1)]
  return {
    key,
    dim,
    view: 'section',
    a,
    b,
    value: a[1] - b[1],
    side: place.side ?? LEFT,
    rule: 'beside',
    ...(place.clear !== undefined && place.clear > 0 ? { clear: place.clear } : {}),
    ...(edit ? { edit } : {}),
  }
}

const PARAM = (key: StrategyKey): EditTarget => ({ kind: 'param', key })

/**
 * A drill cycle's dimensions on its hole: the peck schedule on the right (first peck; the
 * decrement as the difference between a full second peck and the drawn one; the first peck cut
 * to the least peck), retract and depth on the left; each the drill's radius clear of the axis.
 */
function drillDims(
  d: DrillMark,
  k: (d: DimKey) => string,
  radius: number,
): (Dimension | undefined)[] {
  const x = d.at[0]
  const right = { side: RIGHT, clear: radius }
  const left = { clear: radius }
  const out: (Dimension | undefined)[] = []
  const p = d.pecks
  if (p.length > 1) {
    const first = d.top - p[0]!
    out.push(zDim(k('firstPeck'), 'firstPeck', x, d.top, p[0]!, PARAM('peckDepth'), right))
    const dec = d.decrement
    // the second peck as the decrement made it (not cut short by the bottom or the least peck)
    if (dec !== undefined && p.length > 2 && Math.abs(p[0]! - p[1]! - (first - dec)) < SAME)
      out.push(
        zDim(k('decrement'), 'decrement', x, p[0]! - first, p[1]!, PARAM('peckDecrement'), right),
      )
    const least = d.minPeck
    if (dec !== undefined && least !== undefined) {
      // the first peck held at the least peck, the last only when it is a whole one
      for (let i = 1; i < p.length; i++) {
        const len = p[i - 1]! - p[i]!
        if (Math.abs(len - least) < SAME && first - i * dec < least - SAME) {
          out.push(zDim(k('minPeck'), 'minPeck', x, p[i - 1]!, p[i]!, PARAM('minPeck'), right))
          break
        }
      }
    }
  }
  out.push(zDim(k('retract'), 'retract', x, d.retract, d.top, undefined, left))
  out.push(zDim(k('depth'), 'depth', x, d.top, d.bottom, undefined, left))
  return out
}
const FEED = (field: 'stepover' | 'stepdown'): EditTarget => ({ kind: 'feed', field })

/**
 * PW14: a raster's or crosshatch's (PW15: fluting's) pitch: from the middle of its longest row square to the
 * nearest row parallel to it (plan view); undefined with fewer than two parallel rows.
 */
function pitchDim(
  moves: PassMoves,
  key: string,
  dim: 'pitch' | 'spacing' = 'pitch',
): Dimension | undefined {
  const cuts = moves.segments.filter(isCutting)
  const len = (s: DrawSegment) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])
  const long = cuts.reduce<DrawSegment | undefined>(
    (m, s) => (m === undefined || len(s) > len(m) ? s : m),
    undefined,
  )
  if (long === undefined || len(long) < SAME) return undefined
  const l = len(long)
  const u: Pt = [(long.b[0] - long.a[0]) / l, (long.b[1] - long.a[1]) / l]
  const n: Pt = [-u[1], u[0]]
  const mid: Pt = [(long.a[0] + long.b[0]) / 2, (long.a[1] + long.b[1]) / 2]
  let best: number | undefined
  for (const s of cuts) {
    const sl = len(s)
    if (sl < SAME) continue
    const cross = Math.abs(u[0] * (s.b[1] - s.a[1]) - u[1] * (s.b[0] - s.a[0])) / sl
    if (cross > 1e-3) continue
    const d = (s.a[0] - mid[0]) * n[0] + (s.a[1] - mid[1]) * n[1]
    if (d > SAME && (best === undefined || d < best)) best = d
  }
  if (best === undefined) return undefined
  const b: Pt = [mid[0] + n[0] * best, mid[1] + n[1] * best]
  return {
    key,
    dim,
    view: 'plan',
    a: mid,
    b,
    value: best,
    side: u,
    rule: 'onFeature',
    edit: PARAM(dim),
  }
}

/**
 * The dimensions of the shown pass (proposal § 2D drawing view; the table in § Implementation
 * (PW9)): each only where its anchor exists in the moves.
 */
export function passDimensions(input: DimensionInput): Dimension[] {
  const { passId, type, moves } = input
  const k = (d: DimKey) => `${passId}.${d}`
  const out: (Dimension | undefined)[] = []
  const levels = cutLevels(moves)
  const sec = sectionBox(moves)
  const x = sec?.min[0] ?? 0
  const lowest = levels[levels.length - 1]
  const stepdown = (edit: EditTarget, dim: DimKey = 'stepdown') =>
    levels.length >= 2 ? zDim(k(dim), dim, x, levels[0]!, levels[1]!, edit) : undefined
  const helix = (edit: EditTarget): Dimension | undefined => {
    const h = moves.helix
    if (h === undefined) return undefined
    const a: Pt = [h.centre[0] - h.radius, h.centre[1]]
    const b: Pt = [h.centre[0] + h.radius, h.centre[1]]
    return {
      key: k('helixD'),
      dim: 'helixD',
      view: 'plan',
      a,
      b,
      value: 2 * h.radius,
      side: [0, 1],
      rule: 'onFeature',
      edit,
    }
  }
  const opBottom = cutLevels(input.operation).at(-1) ?? lowest
  const depth = () => (lowest === undefined ? undefined : zDim(k('depth'), 'depth', x, 0, lowest))
  switch (type) {
    case 'rough': {
      out.push(stepoverDim(input, k('stepover'), FEED('stepover')))
      // the finished wall: the operation's outermost ring (its walls pass, else its clearing)
      const w = wallStock(moves, input.radius, input.operation, input.operationRadius)
      if (w !== undefined)
        out.push({
          key: k('stockRadial'),
          dim: 'stockRadial',
          view: 'plan',
          a: w.a,
          b: w.b,
          value: span(w.a, w.b),
          side: w.axis === 0 ? [0, 1] : [1, 0],
          rule: 'onFeature',
          edit: PARAM('stockRadial'),
        })
      out.push(helix(PARAM('helixDiameter')))
      out.push(stepdown(FEED('stepdown')))
      const opLow = cutLevels(input.operation).at(-1)
      if (opLow !== undefined && lowest !== undefined)
        out.push(zDim(k('stockAxial'), 'stockAxial', x, lowest, opLow, PARAM('stockAxial')))
      break
    }
    case 'clear':
      out.push(stepoverDim(input, k('stepover'), FEED('stepover')))
      out.push(helix(PARAM('helixDiameter')))
      out.push(stepdown(FEED('stepdown')))
      out.push(depth())
      break
    case 'walls': {
      const cut = input.cutting
      const w =
        cut === undefined ? undefined : wallStock(cut, input.operationRadius, moves, input.radius)
      if (w !== undefined)
        out.push({
          key: k('allowance'),
          dim: 'allowance',
          view: 'plan',
          a: w.a,
          b: w.b,
          value: span(w.a, w.b),
          side: w.axis === 0 ? [0, 1] : [1, 0],
          rule: 'onFeature',
          edit: PARAM('finishAllowance'),
        })
      out.push(stepdown(PARAM('finishStepdown'), 'finishStepdown'))
      break
    }
    case 'floor': {
      out.push(stepoverDim(input, k('stepover'), FEED('stepover')))
      const clearLow = input.cutting === undefined ? undefined : cutLevels(input.cutting).at(-1)
      if (clearLow !== undefined && lowest !== undefined)
        out.push(zDim(k('allowance'), 'allowance', x, clearLow, lowest, PARAM('floorAllowance')))
      break
    }
    // one level, down through the skin
    case 'skin':
      out.push(depth())
      break
    case 'profile':
      out.push(stepdown(FEED('stepdown')))
      // to the operation's bottom: the walls pass may cut the last level (DF1213)
      if (opBottom !== undefined) out.push(zDim(k('depth'), 'depth', x, 0, opBottom))
      break
    case 'drill': {
      const d = moves.drills[0]
      if (d !== undefined) out.push(...drillDims(d, k, input.radius))
      break
    }
    // PW14: the decorative passes: rows' pitch (not a texture's strokes) and the max depth below
    // the surface (the operation's own lowest level: the floor or the faced level)
    // (PW15: fluting's pitch too; a spiral's, a radial's and perlée's depth only)
    case 'raster':
    case 'crosshatch':
    case 'texture':
    case 'flute':
    case 'spiral':
    case 'radial':
    case 'perlee': {
      if (type === 'raster' || type === 'crosshatch' || type === 'flute')
        out.push(pitchDim(moves, k('pitch')))
      const surface = cutLevels(input.operation).at(-1)
      if (surface !== undefined && sec !== undefined)
        out.push(zDim(k('depthMax'), 'depthMax', x, surface, sec.min[1], PARAM('depthMax')))
      break
    }
    // DF1360: how far the bristles are pressed below the face
    case 'brush': {
      out.push(pitchDim(moves, k('spacing'), 'spacing'))
      const surface = cutLevels(input.operation).at(-1) ?? 0
      if (sec !== undefined)
        out.push(zDim(k('press'), 'press', x, surface, sec.min[1], PARAM('press')))
      break
    }
    default:
      out.push(depth())
  }
  return out.filter((d): d is Dimension => d !== undefined)
}

// ── placement ───────────────────────────────────────────────────────────────────────────────

/** A `beside` dimension's rule gap from its feature, px (the sheet's 8 mm at 1:1 screen scale). */
export const RULE_GAP_PX = 24
/** Each further `beside` dimension on the same side of the same view steps out by this, px. */
export const RULE_STEP_PX = 22
/** Extension lines (ISO 129-1): a small gap from the feature, an overrun past the line, px. */
export const EXT_GAP_PX = 2
export const EXT_OVERRUN_PX = 6
/** The arrowhead's length (the explain diagrams' `HEAD`), px; outside arrows get a tail. */
export const HEAD_PX = 5
const TAIL_PX = HEAD_PX + 4
/** Air between the value and an arrowhead or tail, px; half the value box's height. */
const TEXT_AIR_PX = 4
const TEXT_HALF_H_PX = 8

/** Screen px per model mm along each axis of a view (the section has its own Z scale). */
export type ViewScales = Readonly<Record<DrawingView, Pt>>

export interface PlacedDimension {
  readonly dimension: Dimension
  /** The offset of the dimension line from its anchor (mm, the view's axes). */
  readonly offset: Pt
  /** Whether `offset` is the stored one (dragged), not the rule's. */
  readonly stored: boolean
  /** The dimension line's ends (on the extension lines). */
  readonly line: readonly [Pt, Pt]
  /** Where the value sits: its rule spot plus the offset's part along the line. */
  readonly text: Pt
  /**
   * `inside`: the value between the arrowheads; `outside`: the line too short for it, the value
   * beside the line past its outer end (ISO 129-1 small dimensions; the arrowheads go outside too
   * when even they do not fit, `dimHeads`).
   */
  readonly fit: 'inside' | 'outside'
}

const dot = (a: Pt, b: Pt): number => a[0] * b[0] + a[1] * b[1]
/** The screen length (px) of the model vector `v` in a view of scales `s`. */
const pxLen = (v: Pt, s: Pt): number => Math.hypot(v[0] * s[0], v[1] * s[1])

/**
 * The rule offsets of `dims`: an `onFeature` dimension on its measured points ([0, 0]); a
 * `beside` one off to its side, the rule gap past its `clear` from the anchor, one step further
 * per earlier `beside` dimension on that side of that view (no collision solver). Never measured
 * from the view's box: extension lines stay short wherever the feature is.
 */
export function ruleOffsets(dims: readonly Dimension[], scales: ViewScales): Map<string, Pt> {
  const count = new Map<string, number>()
  const out = new Map<string, Pt>()
  for (const d of dims) {
    if (d.rule === 'onFeature') {
      out.set(d.key, [0, 0])
      continue
    }
    const sideKey = `${d.view}:${d.side[0]},${d.side[1]}`
    const n = count.get(sideKey) ?? 0
    count.set(sideKey, n + 1)
    const perMm = pxLen(d.side, scales[d.view]) || 1
    const dist = (d.clear ?? 0) + (RULE_GAP_PX + n * RULE_STEP_PX) / perMm
    out.set(d.key, [d.side[0] * dist, d.side[1] * dist])
  }
  return out
}

export interface PlaceOptions {
  readonly scales: ViewScales
  /** The views' boxes: a small dimension's value goes past the end farther from its centre. */
  readonly boxes: Readonly<Record<DrawingView, Box2 | undefined>>
  /** The value's width on screen, px. */
  readonly textPx: (d: Dimension) => number
}

/**
 * Where each dimension is drawn: at its stored offset when the drawing map has one for its key,
 * else at the rule's. The line runs parallel to the measured span, moved by the offset's part
 * across it; the value sits in the line's middle, or past its outer end when the line is too
 * short for it, moved by the offset's part along the line.
 */
export function placeDimensions(
  dims: readonly Dimension[],
  stored: Readonly<Record<string, readonly [number, number]>> | undefined,
  rule: ReadonlyMap<string, Pt>,
  opts: PlaceOptions,
): PlacedDimension[] {
  return dims.map((d) => {
    const own = stored?.[d.key]
    const offset: Pt = own ?? rule.get(d.key) ?? [0, 0]
    return { dimension: d, offset, stored: own !== undefined, ...lineOf(d, offset, opts) }
  })
}

/** The line, value position and fit of `d` at `offset`. */
export function lineOf(
  d: Dimension,
  offset: Pt,
  opts: PlaceOptions,
): { line: readonly [Pt, Pt]; text: Pt; fit: 'inside' | 'outside' } {
  const len = span(d.a, d.b) || 1
  const u: Pt = [(d.b[0] - d.a[0]) / len, (d.b[1] - d.a[1]) / len]
  const along = dot(offset, u)
  const across: Pt = [offset[0] - u[0] * along, offset[1] - u[1] * along]
  const line: [Pt, Pt] = [
    [d.a[0] + across[0], d.a[1] + across[1]],
    [d.b[0] + across[0], d.b[1] + across[1]],
  ]
  const s = opts.scales[d.view]
  const lenPx = pxLen([d.b[0] - d.a[0], d.b[1] - d.a[1]], s)
  const w = opts.textPx(d)
  if (lenPx >= w + 2 * HEAD_PX + 2 * TEXT_AIR_PX) {
    const mid: Pt = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2]
    return { line, text: [mid[0] + offset[0], mid[1] + offset[1]], fit: 'inside' }
  }
  // the line's direction on screen (Y down does not change the extents)
  const perMm = pxLen(u, s) || 1
  const sx = (u[0] * s[0]) / perMm
  const sy = (u[1] * s[1]) / perMm
  if (Math.abs(sy) > Math.abs(sx)) {
    // an upright line: the (level) value beside its middle, on its side, clear of the levels
    const mid: Pt = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2]
    const off = (TEXT_AIR_PX + w / 2) / (pxLen(d.side, s) || 1)
    return {
      line,
      text: [mid[0] + d.side[0] * off + offset[0], mid[1] + d.side[1] * off + offset[1]],
      fit: 'outside',
    }
  }
  // a level line: the value past its outer end, the one farther from the view's centre (b on
  // a tie)
  const box = opts.boxes[d.view]
  const c: Pt =
    box === undefined
      ? [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2]
      : [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2]
  const outA = span(d.a, c) > span(d.b, c) + SAME
  const end = outA ? d.a : d.b
  const dir: Pt = outA ? [-u[0], -u[1]] : u
  const headsOutside = lenPx < 2 * HEAD_PX + 2
  const awayPx =
    (headsOutside ? TAIL_PX : 0) +
    TEXT_AIR_PX +
    (Math.abs(sx) * w) / 2 +
    Math.abs(sy) * TEXT_HALF_H_PX
  const away = awayPx / perMm
  return {
    line,
    text: [end[0] + dir[0] * away + offset[0], end[1] + dir[1] * away + offset[1]],
    fit: 'outside',
  }
}

/** The offset after dragging a dimension by `delta` (model mm) from `from`. */
export const draggedOffset = (from: Pt, delta: Pt): Pt => [from[0] + delta[0], from[1] + delta[1]]

/** A screen drag (px, Y down) as model mm in a view of scales `s` (Y or Z up). */
export const dragDelta = (dx: number, dy: number, s: Pt): Pt => [dx / s[0], -dy / s[1]]

/** How far the section's Z may be stretched past the plan view's scale (a shallow pass). */
export const SECTION_STRETCH_MAX = 4

/**
 * The section's own Z scale (px per mm): the strip's height fits its depth (every target, the
 * stock top and retracts), up to `SECTION_STRETCH_MAX` times the plan view's scale for a shallow
 * pass. `ratio` is Z : plan (1 when the same), shown as the section's scale label when not 1.
 */
export function sectionScale(
  planScale: number,
  depthMm: number,
  stripPx: number,
  padPx: number,
): { scale: number; ratio: number } {
  if (!(depthMm > SAME) || !(planScale > 0)) return { scale: planScale, ratio: 1 }
  const fit = Math.max(8, stripPx - 2 * padPx) / depthMm
  const scale = Math.min(planScale * SECTION_STRETCH_MAX, fit)
  return { scale, ratio: scale / planScale }
}

/** What a reset of a dragged dimension writes (`plan.operation.update { drawing }`, undoable). */
export const resetPosition = (key: string): Record<string, null> => ({ [key]: null })

// ---------------------------------------------------------------- engagement overlay (AC6)

/**
 * AC6: the engagement overlay's bands, as shares of the pass's limit: light (≤ 50 %), under
 * (≤ 85 %), at the limit (≤ 100 % plus the generator's 1° step), over. Upper bounds; the last is
 * open.
 */
export const ENGAGEMENT_BANDS = ['light', 'under', 'atLimit', 'over'] as const
export type EngagementBand = (typeof ENGAGEMENT_BANDS)[number]
const BAND_TOP: Readonly<Record<Exclude<EngagementBand, 'over'>, number>> = {
  light: 0.5,
  under: 0.85,
  atLimit: 1,
}
/** Degrees over the limit still read as at it (the raster's 1° probe step, AC0). */
export const ENGAGEMENT_SLACK_DEG = 1

/** The band of an engagement `deg` against `limit` (degrees). */
export function engagementBand(deg: number, limit: number): EngagementBand {
  if (!(limit > 0)) return 'over'
  if (deg > limit + ENGAGEMENT_SLACK_DEG) return 'over'
  const r = deg / limit
  return r <= BAND_TOP.light ? 'light' : r <= BAND_TOP.under ? 'under' : 'atLimit'
}

/** The upper bound of each band in degrees for a limit (the legend's ticks). */
export const bandTops = (
  limit: number,
): Readonly<Record<Exclude<EngagementBand, 'over'>, number>> => ({
  light: BAND_TOP.light * limit,
  under: BAND_TOP.under * limit,
  atLimit: limit + ENGAGEMENT_SLACK_DEG,
})

/** The cutting length (mm, in XY) of each band among the measured segments. */
export function engagementShares(
  moves: PassMoves,
): Readonly<Record<EngagementBand, number>> | undefined {
  const limit = moves.engagementLimit
  if (limit === undefined) return undefined
  const out: Record<EngagementBand, number> = { light: 0, under: 0, atLimit: 0, over: 0 }
  for (const s of moves.segments) {
    if (s.engagement === undefined) continue
    out[engagementBand(s.engagement, limit)] += Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])
  }
  return out
}

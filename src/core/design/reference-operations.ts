/**
 * Recognition (v0.6 IM8): a reference model read as 2.5D operations. The existing finders
 * (levels, sections, holes; reference-tools.md) are chained: the levels from both faces cut the
 * body into bands, and what each band's section lacks inside the body's silhouette, as far as a
 * tool from a face reaches it, is a void with a floor (reference-voids.ts): an opening, a pocket
 * (islands included) or a step open at the outline, a void in another's floor starting on it;
 * round voids the holes finder explains are its hole suggestions. Then the account: in every band
 * the silhouette less the section less what the suggestions remove there must leave nothing, and
 * the mesh's own volume must agree; whatever is left is a finding with its volume and place, so
 * nothing is missed silently. Walls are checked near each
 * band's ends: a 45° slope at the face is an edge chamfer suggestion, anything else (a round-over,
 * a bevel through the thickness) a finding; a local dent at a band's end that the rest of the loop
 * does not share (a finger notch swept with a tapered ball) is a `notch` finding with its place and
 * size. Floors nobody sees are undercuts.
 * The finders run through `RecognitionIO`, so this file has no worker or document access.
 * Doc: docs/modes/import.md#recognition-from-a-model-to-operations
 */
import type { ExistingOperation } from './reference-existing'
import { Err, Ok, type AsyncAppResult } from '../../shared/result'
import { closestOnChains, elementPointAt } from '../geometry/2d/measure'
import {
  arc,
  elementLength,
  regionArea,
  type Bounds2,
  type Loop,
  type Region,
  type RegionPiece,
} from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { quarterPoints } from '../geometry/2d/circle'
import type { Direction } from '../geometry/face'
import type { PlaneHinge } from '../geometry/plane'
import type { MeshLevel } from './mesh-levels'
import type { MeshSlab } from './mesh-slabs'
import type { UserPlaneDTO } from './part.dto'
import { flattenRegion } from '../geometry/prism'
import {
  CUT_INTO_MIN_MM3,
  type CutPrism,
  type Overcuts,
  type SuggestedCut,
} from './reference-overcut'
import { grooveSlab, type Groove } from './reference-grooves'
import type { FittedLoop } from './reference-section'
import {
  mirroredRegion,
  slopeCorners,
  slopeSuggestion,
  type BodySlope,
  type FilledBody,
  type SlopeSides,
} from './reference-slopes'
import {
  boundsOfRegion,
  breakpoints,
  discOf,
  LEVEL_MERGE,
  readBands,
  Regions,
  shadowsOf,
  silhouetteOf,
  voidCorners,
  voidNodes,
  voidShape,
  type Band,
  type VoidNode,
} from './reference-voids'
import { maxOf, minOf } from '../../shared/long-arrays'

type P2 = readonly [number, number]
type Bounds = readonly [P2, P2]

/** What recognition reads: the face's levels (both sides), sections and hole groups. */
export interface RecognitionIO {
  /** Closed and open loops at `depth` below `face` (`opposite`: below the opposite face). */
  section(face: 'face' | 'opposite', depth: number): AsyncAppResult<readonly FittedLoop[]>
  /** The body's exact volume above each depth below the face, and its section area there. */
  slabs(depths: readonly number[]): AsyncAppResult<readonly MeshSlab[]>
  /** What each cut would take of the whole body (reference-overcut.ts). */
  overcuts(cuts: readonly SuggestedCut[]): AsyncAppResult<Overcuts>
  readonly port: Region2dPort
}

/** A hole group as `find { kind: 'holes' }` gives it (the parts recognition reads). */
export interface HoleGroupIn {
  /** No tool of the library bores it (`tooWideToBore`). */
  readonly tooWide?: boolean
  readonly holes: readonly P2[]
  readonly size: {
    readonly diameter: number
    /** The mouth's depth below the face (mm). */
    readonly top?: number | undefined
    /** From the face: the floor, or where a cone starts (mm). */
    readonly depth?: number | undefined
    readonly bottom?: 'through' | 'flat' | 'cone' | undefined
    readonly coneAngle?: number | undefined
    readonly mouth?:
      | {
          readonly type: 'countersink' | 'counterbore'
          readonly diameter: number
          readonly angle?: number | undefined
          /** From the face (mm). */
          readonly depth?: number | undefined
        }
      | undefined
    readonly steps?: readonly { readonly diameter: number; readonly depth: number }[] | undefined
  }
  readonly suggest: {
    readonly command: string
    readonly args: Record<string, unknown>
    readonly also?: readonly Record<string, unknown>[] | undefined
    readonly clones?: { readonly rows: readonly Record<string, unknown>[] } | undefined
    /** `belowFace`: the mouth is below the face, the depths are from the surface there. */
    readonly note?: 'belowFace' | undefined
  }
}

/** DF1616: ", counterbore Ø 10 × 3 mm", ", countersink Ø 10, 90°", or nothing for a plain hole. */
function mouthText({ mouth, top = 0 }: HoleGroupIn['size']): string {
  if (mouth === undefined) return ''
  const r2 = (v: number) => Math.round(v * 100) / 100
  const size =
    mouth.type === 'countersink'
      ? mouth.angle === undefined
        ? ''
        : `, ${r2(mouth.angle)}°`
      : mouth.depth === undefined
        ? ''
        : ` × ${r2(mouth.depth - top)} mm`
  return `, ${mouth.type} Ø ${r2(mouth.diameter)}${size}`
}

export interface RecognitionInput {
  /** The project's: a suggested length is a bare number only where that means mm. */
  readonly units: 'mm' | 'inch'
  readonly face: string
  readonly opposite: string
  /** Stock extent along the face normal (mm). */
  readonly thickness: number
  /** The body's depth range below the face (mm). */
  readonly body: { readonly top: number; readonly bottom: number }
  readonly levels: readonly MeshLevel[]
  readonly holes: readonly HoleGroupIn[]
  /** Face-frame point of `face` in the opposite face's frame (a mirror). */
  readonly toOpposite: (p: P2) => P2
  /** The body's sloped floors (`readBody`), each a row; the finders read the body filled. */
  readonly slopes: {
    readonly cut: readonly BodySlope[]
    readonly sides: SlopeSides
    readonly filled: FilledBody
  }
  /** The two faces as a plane's record names them. */
  readonly directions: { readonly face: Direction; readonly opposite: Direction }
  /** The part's own planes: a slope parallel to one is cut on it. */
  readonly planes: readonly UserPlaneDTO[]
  /** Section fit tolerance (mm). */
  readonly tolerance: number
  /** Loops smaller than this are ignored (mm²). */
  readonly minArea: number
}

export type OperationKind = 'profile' | 'pocket' | 'hole' | 'chamfer' | 'facing'
export type OperationRole =
  'outline' | 'opening' | 'pocket' | 'step' | 'slope' | 'holes' | 'edge' | 'facing'

export interface ShapeSummary {
  readonly bounds: Bounds
  readonly area: number
  readonly minInsideRadius?: number
  readonly sharpCount: number
  readonly circle?: { readonly center: P2; readonly diameter: number }
}

/**
 * A suggested operation. Placeholders in `args`: `$from` (the id of the shape `from` makes,
 * `shapeIds[0]` of its result), `$placeAt` (that call's `section.shapes[0].placeAt.center`),
 * `$plane` (the id of the plane `plane` makes, one per equal plane) and `$op:<n>` (the id of the operation made for row n).
 */
export interface RecognisedOperation {
  readonly kind: OperationKind
  readonly role: OperationRole
  readonly face: string
  /** Below `face` (mm), or below row `onRow`'s floor when that is set; absent: through. */
  readonly depth?: number
  /**
   * The row (a facing, a pocket or a step of the same face) whose floor `depth` is measured from:
   * the pocket's `on` is `$op:<onRow>.floor`, so its depth reads as a drawing gives it (DF188)
   * and nothing is cut twice (DF1376).
   */
  readonly onRow?: number
  readonly shape?: ShapeSummary
  readonly suggest: {
    readonly command: string
    readonly args: Record<string, unknown>
    /** `design.shape.import { from }` to send first; its shape is `$from`. */
    readonly from?: Record<string, unknown>
    /** `design.plane.set`, for a slope no plane of the part is parallel to; its id is `$plane`. */
    readonly plane?: {
      readonly face: Direction
      readonly hinge: PlaneHinge
      readonly angle: string
    }
    /** Holes: the same command for the other holes, or `design.clones.add` rows (as `find holes`). */
    readonly also?: readonly Record<string, unknown>[]
    readonly clones?: { readonly rows: readonly Record<string, unknown>[] }
  }
  /**
   * It would cut this out of the model itself (mm³, and where): not to be sent as it is. Absent:
   * checked against the whole model, and it leaves it alone.
   */
  readonly overcut?: { readonly volume: number; readonly bounds: Bounds }
  readonly note?: string
  /**
   * What `existingOperations` compares, never in an answer: the cutter's outline where it is not
   * `shape` (a slope, an open step), and the holes of a hole row.
   */
  readonly cut?: { readonly bounds: Bounds; readonly area: number }
  readonly holes?: { readonly at: readonly P2[]; readonly size: HoleGroupIn['size'] }
  /** DF1612: what the part has of it already. */
  readonly existing?: ExistingOperation
}

export type FindingKind =
  'nonVerticalWall' | 'curvedWall' | 'groove' | 'undercut' | 'roundOver' | 'notch' | 'unrecognised'

export interface Finding {
  readonly kind: FindingKind
  readonly face: string
  readonly depth?: number
  /** Where it ends, below the same face (mm). */
  readonly to?: number
  readonly bounds: Bounds
  /** Of a round groove or a round-over, about (mm). */
  readonly radius?: number
  /** Of a wall, from upright; between the walls of a V groove (degrees). */
  readonly angle?: number
  /** mm³: what the suggestions leave there. */
  readonly volume?: number
  readonly note: string
}

export interface Recognition {
  readonly operations: readonly RecognisedOperation[]
  readonly findings: readonly Finding[]
  /**
   * mm³ inside the outline: what the model lacks (its sections and the mesh's own volume), and how
   * much of it the suggestions take away; the rest is `unaccountedVolume`, each place a finding.
   */
  readonly coverage: {
    readonly removedVolume: number
    readonly recognisedVolume: number
    readonly unaccountedVolume: number
  }
}

// ── helpers ───────────────────────────────────────────────────────────────────────────────

const r3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000
  return r === 0 ? 0 : r
}
/** A length (mm) as a command reads it in a project of these units (DF1382). */
export const lengthText = (v: number, units: 'mm' | 'inch') =>
  `${r3(v)}${units === 'inch' ? ' mm' : ''}`
const rb = (b: Bounds): Bounds => [
  [r3(b[0][0]), r3(b[0][1])],
  [r3(b[1][0]), r3(b[1][1])],
]
const boundsOf = (l: FittedLoop): Bounds => [
  [l.bounds.min[0], l.bounds.min[1]],
  [l.bounds.max[0], l.bounds.max[1]],
]
const sameBounds = (a: Bounds, b: Bounds, tol: number) =>
  Math.abs(a[0][0] - b[0][0]) <= tol &&
  Math.abs(a[0][1] - b[0][1]) <= tol &&
  Math.abs(a[1][0] - b[1][0]) <= tol &&
  Math.abs(a[1][1] - b[1][1]) <= tol
const toBounds = (b: Bounds2): Bounds => [
  [b.min[0], b.min[1]],
  [b.max[0], b.max[1]],
]
const circleLoop = (centre: P2, r: number): Loop => {
  const q = quarterPoints(centre, r)
  return { elements: q.map((p, k) => arc(p, q[(k + 1) % 4]!, centre, true)) }
}
const centreOf = (b: Bounds): P2 => [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2]
/** Signed growth of `edge` over `mid` per side (minU, minV, maxU, maxV); > 0: `edge` is bigger. */
const growth = (edge: Bounds, mid: Bounds) => [
  mid[0][0] - edge[0][0],
  mid[0][1] - edge[0][1],
  edge[1][0] - mid[1][0],
  edge[1][1] - mid[1][1],
]
const SIDES = ['−U side', '−V side', '+U side', '+V side'] as const

/** The bounds of `b` in the opposite face's frame (mirrored, so min and max re-sorted). */
function mirrored(b: Bounds, to: (p: P2) => P2): Bounds {
  const p = to(b[0])
  const q = to(b[1])
  return [
    [Math.min(p[0], q[0]), Math.min(p[1], q[1])],
    [Math.max(p[0], q[0]), Math.max(p[1], q[1])],
  ]
}

function summary(l: FittedLoop): ShapeSummary {
  return {
    bounds: rb(boundsOf(l)),
    area: r3(Math.abs(l.area)),
    ...(l.minInsideRadius === undefined ? {} : { minInsideRadius: r3(l.minInsideRadius) }),
    sharpCount: l.sharp.length,
    ...(l.circle === undefined
      ? {}
      : {
          circle: {
            center: [r3(l.circle.centre[0]), r3(l.circle.centre[1])] as P2,
            diameter: r3(l.circle.diameter),
          },
        }),
  }
}

/** A profile's default slot (mm): a rebate all round no wider than this is a blind profile. */
const REBATE_SLOT = 6
/** Round openings below this (mm) are cleared whole: a profile's core would be under 12 mm. */
const SMALL_OPENING = 4 * REBATE_SLOT

const WALL_OFFSET = 0.02
/** Offsets from a band's end (mm) where walls are searched for notches (up to half the band). */
const NOTCH_LADDER = [WALL_OFFSET, 0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32]
/** A wall point is in a dent when farther from the mid loop than both of these (mm, × the median). */
const DENT_MIN = 0.25
const DENT_RATIO = 1.5
/** A dent shorter than this along the loop (mm) is a corner of a uniform inset, not a notch. */
const DENT_MIN_LENGTH = 1
/** Sample spacing along a loop (mm), and the most samples per loop. */
const DENT_STEP = 0.25
const DENT_MAX_SAMPLES = 4000

interface Dent {
  bounds: Bounds
  /** Largest distance into the wall beyond the loop's uniform inset (mm). */
  width: number
}

/**
 * Stretches of `edge` (a loop near a band's end) farther from `mid` than the rest of the loop: the
 * median distance is the uniform inset (a round-over, a chamfer: zero for a vertical wall), a
 * point is in a dent beyond `DENT_RATIO` × it and `DENT_MIN` more; runs of such points at least
 * `DENT_MIN_LENGTH` long and at most half the loop are dents.
 */
export function dentsOf(edge: FittedLoop, mid: FittedLoop): Dent[] {
  const els = edge.loop.elements
  const perimeter = els.reduce((t, e) => t + elementLength(e), 0)
  if (perimeter === 0) return []
  const step = Math.max(DENT_STEP, perimeter / DENT_MAX_SAMPLES)
  const pts: P2[] = []
  for (const e of els) {
    const n = Math.max(1, Math.ceil(elementLength(e) / step))
    for (let k = 0; k < n; k++) pts.push(elementPointAt(e, k / n).point)
  }
  const d = pts.map((p) => closestOnChains([mid.loop], p)?.distance ?? 0)
  const median = [...d].sort((x, y) => x - y)[d.length >> 1]!
  const limit = Math.max(median + DENT_MIN, DENT_RATIO * median)
  const inDent = d.map((x) => x > limit)
  if (inDent.every((x) => x) || !inDent.some((x) => x)) return []
  // runs of dent points, starting after a point outside any dent so a run never wraps apart
  const start = inDent.findIndex((x) => !x)
  const out: Dent[] = []
  let run: number[] = []
  const close = () => {
    const length = run.length * step
    if (run.length > 0 && length >= DENT_MIN_LENGTH && length <= perimeter / 2) {
      const us = run.map((i) => pts[i]![0])
      const vs = run.map((i) => pts[i]![1])
      out.push({
        bounds: [
          [minOf(us), minOf(vs)],
          [maxOf(us), maxOf(vs)],
        ],
        width: maxOf(run.map((i) => d[i]! - median)),
      })
    }
    run = []
  }
  for (let k = 1; k <= pts.length; k++) {
    const i = (start + k) % pts.length
    if (inDent[i]) run.push(i)
    else close()
  }
  close()
  return out
}

const overlap = (a: Bounds, b: Bounds, grow: number) =>
  a[0][0] <= b[1][0] + grow &&
  b[0][0] <= a[1][0] + grow &&
  a[0][1] <= b[1][1] + grow &&
  b[0][1] <= a[1][1] + grow
const union = (a: Bounds, b: Bounds): Bounds => [
  [Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1])],
  [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1])],
]

// ── recognition ───────────────────────────────────────────────────────────────────────────

/** Volumes below this (mm³) are measuring noise, not material left (the mesh's, the fits'). */
const LEFT_MIN_MM3 = 1

/** Depths per band at which the mesh's section area is compared with the middle's. */
const SLOPE_SAMPLES = 8

/** What one suggestion takes away at a depth below the face; holes `slack` wider in radius. */
type Removal = (depth: number, slack: number) => Region | undefined

/** A constant part of a suggestion's cut: the region between two depths below the face. */
interface CutSlab {
  readonly region: Region
  readonly a: number
  readonly b: number
}

/** A cut whose region changes with the depth (a cone, a chamfer) is read in steps this high (mm). */
const CUT_STEP = 0.1
const CUT_STEPS_MAX = 24

/** `a`–`b` in steps; each takes the region at the end where the cut is narrower. */
function steppedSlabs(
  a: number,
  b: number,
  regionAt: (depth: number) => Region | undefined,
): CutSlab[] {
  const n = Math.max(1, Math.min(CUT_STEPS_MAX, Math.ceil((b - a) / CUT_STEP)))
  return Array.from({ length: n }, (_, k): CutSlab | undefined => {
    const to = a + ((k + 1) * (b - a)) / n
    const region = regionAt(to)
    return region && { region, a: a + (k * (b - a)) / n, b: to }
  }).filter((s) => s !== undefined)
}

/** What a slope's pocket takes between `a` and `b` below the reading face, never more. */
function slopeSlabs(filled: FilledBody, s: BodySlope, shape: Region, a: number, b: number) {
  const n = Math.max(1, Math.min(CUT_STEPS_MAX, Math.ceil((b - a) / CUT_STEP)))
  return Array.from({ length: n }, (_, k): CutSlab => {
    const [from, to] = [a + (k * (b - a)) / n, a + ((k + 1) * (b - a)) / n]
    // the narrower end is the deeper one, seen from the face it is cut from
    return { region: filled.at(s, shape, s.side === 'face' ? to : from), a: from, b: to }
  }).filter((x) => x.region.pieces.length > 0)
}

/** A hole's radius at a depth below the face, as its suggestion drills it (0: not there). */
function holeRadius(size: HoleGroupIn['size'], z: number): number {
  const r = size.diameter / 2
  const top = size.top ?? 0
  const m = size.mouth
  if (m?.type === 'countersink' && m.angle !== undefined) {
    const at = m.diameter / 2 - Math.max(0, z - top) * Math.tan((m.angle * Math.PI) / 360)
    if (at > r) return at
  }
  if (m?.type === 'counterbore' && m.depth !== undefined && z <= m.depth) return m.diameter / 2
  for (const s of size.steps ?? []) if (z <= s.depth) return s.diameter / 2
  if (size.bottom === 'through' || size.depth === undefined || z <= size.depth) return r
  if (size.bottom !== 'cone') return 0
  const slope = Math.tan(((size.coneAngle ?? 118) * Math.PI) / 360)
  return Math.max(0, r - (z - size.depth) * slope)
}

/** What a hole group's suggestion bores, from its mouth down (`thickness`: the stock's). */
function holeSlabs(g: HoleGroupIn, thickness: number): CutSlab[] {
  const { size } = g
  const top = size.top ?? 0
  const end = size.bottom === 'through' || size.depth === undefined ? thickness : size.depth
  const m = size.mouth
  const r = size.diameter / 2
  const discs = (radius: number): Region | undefined =>
    radius <= 0
      ? undefined
      : { pieces: g.holes.map((p) => ({ outer: circleLoop(p, radius), holes: [] })) }
  // depths where the bore changes: a countersink's end, a counterbore's and the steps' floors
  const sunk =
    m?.type === 'countersink' && m.angle !== undefined
      ? top + (m.diameter / 2 - r) / Math.tan((m.angle * Math.PI) / 360)
      : top
  const at = [
    top,
    sunk,
    ...(m?.type === 'counterbore' && m.depth !== undefined ? [m.depth] : []),
    ...(size.steps ?? []).map((s) => s.depth),
    end,
  ]
    .filter((d) => d >= top && d <= end)
    .sort((x, y) => x - y)
  const out: CutSlab[] = []
  for (let i = 0; i + 1 < at.length; i++) {
    const [a, b] = [at[i]!, at[i + 1]!]
    if (b - a <= 1e-6) continue
    if (b <= sunk) out.push(...steppedSlabs(a, b, (z) => discs(holeRadius(size, z))))
    else {
      const region = discs(holeRadius(size, (a + b) / 2))
      if (region !== undefined) out.push({ region, a, b })
    }
  }
  if (size.bottom === 'cone') {
    const tip = end + r / Math.tan(((size.coneAngle ?? 118) * Math.PI) / 360)
    out.push(...steppedSlabs(end, tip, (z) => discs(holeRadius(size, z))))
  }
  return out
}

/**
 * Writes on each row what it would cut out of the model (docs/modes/import.md#cuts-into-the-model):
 * the whole mesh as a solid, or for an open mesh the sections at `SLOPE_SAMPLES` depths per band.
 */
async function markOvercuts(
  input: RecognitionInput,
  operations: RecognisedOperation[],
  cuts: readonly { readonly row: number; readonly slabs: readonly CutSlab[] }[],
  bands: readonly Band[],
  rg: Regions,
  io: RecognitionIO,
  limit: number,
): AsyncAppResult<void> {
  const prisms = (slabs: readonly CutSlab[]): CutPrism[] =>
    slabs.map(({ region, a, b }) => ({
      rings: flattenRegion(region, 'shrink').map((r) => r.points),
      a,
      b,
    }))
  /** Smaller by the limit at the walls and at both ends. */
  const tightOf = (slabs: readonly CutSlab[]): CutSlab[] => {
    const from = minOf(slabs.map((s) => s.a)) + limit
    const to = maxOf(slabs.map((s) => s.b)) - limit
    return slabs
      .map((s) => ({ ...s, a: Math.max(s.a, from), b: Math.min(s.b, to) }))
      .filter((s) => s.b > s.a)
      .map((s) => ({ ...s, region: rg.offset(s.region, limit) }))
      .filter((s) => s.region.pieces.length > 0)
  }
  const tight = cuts.map((c) => (c.slabs.length === 0 ? [] : tightOf(c.slabs)))
  const ready = rg.done(undefined, 'markOvercuts')
  if (ready.isErr()) return ready
  const read = await io.overcuts(tight.map(prisms))
  if (read.isErr()) return Err(read.unwrapErr())
  const found = read.unwrap()
  const mark = (row: number, volume: number, at: Bounds) => {
    // like the row's own shape, in the frame of the face it is cut from
    const bounds = operations[row]!.face === input.face ? at : mirrored(at, input.toOpposite)
    operations[row] = {
      ...operations[row]!,
      overcut: { volume: Math.max(0.1, Math.round(volume * 10) / 10), bounds: rb(bounds) },
    }
  }
  if (found.kind === 'solid') {
    for (const [i, c] of cuts.entries()) {
      const into = found.cuts[i]
      if (into) mark(c.row, into.volume, into.bounds)
    }
    return Ok(undefined)
  }
  const into = cuts.map(() => ({ volume: 0, pieces: [] as RegionPiece[] }))
  for (const band of bands) {
    const h = (band.b - band.a) / SLOPE_SAMPLES
    for (let k = 0; k < SLOPE_SAMPLES; k++) {
      const z = band.a + (k + 0.5) * h
      if (!tight.some((slabs) => slabs.some((s) => z >= s.a && z <= s.b))) continue
      const loops = await io.section('face', z)
      if (loops.isErr()) return Err(loops.unwrapErr())
      const material = rg.material(loops.unwrap())
      for (const [i, slabs] of tight.entries())
        for (const s of slabs) {
          if (z < s.a || z > s.b) continue
          const hit = rg.real(rg.and(s.region, material))
          into[i]!.volume += regionArea(hit) * h
          into[i]!.pieces.push(...hit.pieces)
        }
    }
  }
  for (const [i, x] of into.entries())
    if (x.volume >= CUT_INTO_MIN_MM3)
      mark(cuts[i]!.row, x.volume, toBounds(boundsOfRegion({ pieces: x.pieces })))
  return rg.done(undefined, 'markOvercuts')
}

export async function recogniseOperations(
  input: RecognitionInput,
  mesh: RecognitionIO,
): AsyncAppResult<Recognition> {
  const { filled, cut: slopes, sides } = input.slopes
  /** The body with its slopes filled: what the voids, the walls and the account are read from. */
  const io: RecognitionIO = {
    ...mesh,
    section: async (face, depth) => {
      const s = await mesh.section(face, depth)
      return s.isErr() || face === 'opposite' ? s : Ok(filled.loops(s.unwrap(), depth))
    },
    slabs: async (depths) => {
      const s = await mesh.slabs(depths)
      return s.isErr() ? s : Ok(filled.slabs(s.unwrap(), depths))
    },
  }
  const where = 'recogniseOperations'
  const tolB = Math.max(0.05, 5 * input.tolerance)
  const len = (v: number) => lengthText(v, input.units)
  const { top, bottom } = input.body
  const T = input.thickness
  const near = (x: number, y: number) => Math.abs(x - y) <= LEVEL_MERGE
  const rg = new Regions(io.port, input.tolerance)

  // bands, the silhouette and what each side reaches
  const cuts = breakpoints(input.body, input.levels)
  const read = await readBands(cuts, rg, (depth) => io.section('face', depth), where)
  if (read.isErr()) return Err(read.unwrapErr())
  const bands = read.unwrap()
  const silhouette = silhouetteOf(rg, bands)
  const n = bands.length
  const down = shadowsOf(rg, bands)
  const up = shadowsOf(rg, [...bands].reverse()).reverse()
  const fromFace = voidNodes(rg, silhouette, down, input.minArea)
  const fromBack = voidNodes(rg, silhouette, [...up].reverse(), input.minArea)
  const ok = rg.done(undefined, where)
  if (ok.isErr()) return ok

  const operations: RecognisedOperation[] = []
  const findings: Finding[] = []
  const removals: Removal[] = []
  /** What each row removes, for the check against the whole model (a facing only takes air). */
  const rowCuts: { row: number; slabs: CutSlab[] }[] = []
  if (silhouette.pieces.length === 0)
    return Ok({
      operations,
      findings,
      coverage: { removedVolume: 0, recognisedVolume: 0, unaccountedVolume: 0 },
    })

  // facings when the body is thinner than the stock; pockets from a faced side are measured from
  // the facing's floor (DF188)
  let topFacing: number | undefined
  let bottomFacing: number | undefined
  if (top > LEVEL_MERGE) {
    topFacing = operations.length
    operations.push({
      kind: 'facing',
      role: 'facing',
      face: input.face,
      depth: r3(top),
      suggest: { command: 'design.facing.add', args: { depth: len(top) } },
    })
  }
  if (bottom < T - LEVEL_MERGE) {
    bottomFacing = operations.length
    operations.push({
      kind: 'facing',
      role: 'facing',
      face: input.opposite,
      depth: r3(T - bottom),
      suggest: {
        command: 'design.facing.add',
        args: { on: input.opposite, depth: len(T - bottom) },
      },
    })
  }

  const named = { kind: 'named', shapeId: '$from', center: '$placeAt' }
  const anchor = { u: 'min', v: 'min' }
  const fromArgs = (
    side: 'face' | 'opposite',
    depth: number,
    loops: 'outer' | 'holes' | 'void' | 'outline' | 'slope',
    bounds: Bounds,
  ) => ({
    face: side === 'face' ? input.face : input.opposite,
    depth: len(side === 'face' ? depth : T - depth),
    loops,
    match: rb(side === 'face' ? bounds : mirrored(bounds, input.toOpposite)),
  })
  const midOf = (band: Band) => (band.a + band.b) / 2
  const loopRegion = (l: FittedLoop): Region => rg.enclosed(l)

  // the outline profiles, through: one per body; a section's own loop when one band shows the
  // whole silhouette (the middle of the bands that do), else the silhouette itself
  const outlines: { row: number; bounds: Bounds }[] = []
  for (const piece of silhouette.pieces) {
    const region: Region = { pieces: [piece] }
    const bounds = toBounds(boundsOfRegion(region))
    const loops = bands.map((band) =>
      band.loops.find((l) => l.role === 'outer' && rg.same(loopRegion(l), region)),
    )
    const first = loops.findIndex((l) => l !== undefined)
    let last = first
    while (first >= 0 && loops[last + 1] !== undefined) last++
    const depth = first < 0 ? 0 : (bands[first]!.a + bands[last]!.b) / 2
    // the model's own section has the loop only where no slope is filled
    const loop = filled.fillsAt(depth) ? undefined : loops[first]
    outlines.push({ row: operations.length, bounds })
    const slot = rg.minus(rg.offset(region, -REBATE_SLOT), region)
    rowCuts.push({ row: operations.length, slabs: [{ region: slot, a: 0, b: T }] })
    operations.push({
      kind: 'profile',
      role: 'outline',
      face: input.face,
      shape:
        loop !== undefined
          ? summary(loop)
          : { bounds: rb(bounds), area: r3(regionArea(region)), sharpCount: 0 },
      suggest: {
        command: 'design.profile.add',
        args: { side: 'outside', shape: named, anchor },
        from:
          loop === undefined
            ? fromArgs('face', midOf(bands[0]!), 'outline', bounds)
            : fromArgs('face', depth, 'outer', boundsOf(loop)),
      },
    })
  }

  // holes the finder explains; one whose mouth is a pocket's floor waits for that pocket's row
  const holeRow = (g: HoleGroupIn, on: string | undefined): RecognisedOperation => ({
    kind: 'hole',
    role: 'holes',
    face: input.face,
    shape: {
      bounds: rb([
        [minOf(g.holes.map((h) => h[0])), minOf(g.holes.map((h) => h[1]))],
        [maxOf(g.holes.map((h) => h[0])), maxOf(g.holes.map((h) => h[1]))],
      ]),
      area: r3((Math.PI * g.size.diameter ** 2) / 4),
      sharpCount: 0,
    },
    suggest: {
      command: g.suggest.command,
      args: on === undefined ? { ...g.suggest.args } : { ...g.suggest.args, on },
      ...(g.suggest.also === undefined ? {} : { also: g.suggest.also.map((a) => ({ ...a })) }),
      ...(g.suggest.clones === undefined
        ? {}
        : { clones: { rows: g.suggest.clones.rows.map((x) => ({ ...x })) } }),
    },
    holes: { at: g.holes, size: g.size },
    note: `${g.holes.length} × Ø ${r3(g.size.diameter)}${mouthText(g.size)}${g.tooWide === true ? '; no tool in the library bores this' : ''}`,
  })
  const addHoles = (g: HoleGroupIn, on: string | undefined) => {
    rowCuts.push({ row: operations.length, slabs: holeSlabs(g, T) })
    operations.push(holeRow(g, on))
  }
  const waiting: HoleGroupIn[] = []
  for (const g of input.holes) {
    const below = g.suggest.note === 'belowFace' && g.size.top !== undefined
    // a Bolt hole whose mouth is the top facing's floor goes on it (its depths are from there)
    if (below && topFacing !== undefined && Math.abs(g.size.top! - top) <= tolB)
      addHoles(g, `$op:${topFacing}.floor`)
    else if (below) waiting.push(g)
    else addHoles(g, undefined)
    removals.push((z, slack) => {
      const r = holeRadius(g.size, z)
      return r <= 0 || r + slack <= 0
        ? undefined
        : { pieces: g.holes.map((p) => ({ outer: circleLoop(p, r + slack), holes: [] })) }
    })
  }
  const byHoleFinder = (region: Region) => {
    const disc = discOf(region)
    if (disc === undefined) return false
    return input.holes.some(
      (g) =>
        g.holes.some((p) => Math.hypot(p[0] - disc.centre[0], p[1] - disc.centre[1]) <= tolB) &&
        [
          g.size.diameter,
          ...(g.size.mouth === undefined ? [] : [g.size.mouth.diameter]),
          ...(g.size.steps ?? []).map((s) => s.diameter),
        ].some((d) => Math.abs(d - disc.diameter) <= 2 * tolB),
    )
  }

  // the voids, each side's outer ones first, so a void in another's floor starts on it
  const rowOf = new Map<VoidNode, number>()
  /** Rows by the region whose wall they cut: an edge chamfer's `edgeOf`. */
  const walls: { readonly region: Region; readonly row: number }[] = []
  const add = (node: VoidNode, op: RecognisedOperation) => {
    rowOf.set(node, operations.length)
    walls.push({ region: node.region, row: operations.length })
    operations.push(op)
  }
  const emit = (side: 'face' | 'opposite', node: VoidNode) => {
    // bands as the body has them; the tool meets them the other way round from the opposite face
    const at = (i: number) => (side === 'face' ? i : n - 1 - i)
    const firstBand = bands[at(node.first)]!
    const lastBand = bands[at(node.last)]!
    const from = midOf(firstBand)
    const shadow = (side === 'face' ? down : up)[at(node.first)]!
    const bounds = toBounds(node.bounds)
    const cut = (region: Region): Removal =>
      side === 'face'
        ? (z) => (z <= lastBand.b ? region : undefined)
        : (z) => (z >= lastBand.a ? region : undefined)
    /** The next row removes `region` over `height` above `floor` (from the face it is cut from). */
    const removes = (region: Region, floor: number, height: number) => {
      const [a, b] = side === 'face' ? [floor - height, floor] : [T - floor, T - floor + height]
      rowCuts.push({ row: operations.length, slabs: [{ region, a, b }] })
    }
    const piece = node.region.pieces[0]!
    const loop =
      piece.holes.length > 0
        ? undefined
        : firstBand.loops.find(
            (l) => l.role === 'hole' && filled.has(l) && rg.same(loopRegion(l), node.region),
          )

    const own = loop === undefined ? bounds : boundsOf(loop)
    const seen = side === 'face' ? own : mirrored(own, input.toOpposite)
    const source = fromArgs(side, from, loop === undefined ? 'void' : 'holes', own)
    const shapeOf = (cutter: Region): ShapeSummary =>
      loop !== undefined
        ? { ...summary(loop), bounds: rb(seen) }
        : {
            bounds: rb(seen),
            area: r3(regionArea(rg.and(cutter, silhouette))),
            ...voidCorners(cutter, node.region, io.port),
          }

    if (side === 'face' && node.last === n - 1) {
      // through: a closed opening (a body standing free inside one is left to the account)
      if (piece.holes.length > 0) return
      removals.push(cut(node.region))
      const disc = discOf(node.region)
      if (disc !== undefined && disc.diameter < SMALL_OPENING) {
        // DF1379: a profile's slot would leave a thin loose core: cleared whole
        const p = pocketOn(side, node, bottom)
        removes(node.region, bottom, p.depth)
        add(node, {
          kind: 'pocket',
          role: 'opening',
          face: input.face,
          ...(p.onRow === undefined ? {} : { onRow: p.onRow }),
          shape: shapeOf(node.region),
          suggest: {
            command: 'design.pocket.add',
            args: { shape: named, anchor, ...p.args, through: true },
            from: source,
          },
          note: `Ø ${r3(disc.diameter)} through, no hole a tool in the library bores`,
        })
        return
      }
      removes(node.region, bottom, bottom)
      add(node, {
        kind: 'profile',
        role: 'opening',
        face: input.face,
        shape: shapeOf(node.region),
        suggest: {
          command: 'design.profile.add',
          args: { side: 'inside', shape: named, anchor },
          from: source,
        },
      })
      return
    }

    const floor = side === 'face' ? lastBand.b : T - lastBand.a
    const on = side === 'face' ? undefined : input.opposite
    const face = side === 'face' ? input.face : input.opposite

    // a rebate all round, no wider than a profile's slot: the profile follows its wall
    const inner =
      piece.holes.length === 1 ? { pieces: [{ outer: piece.holes[0]!, holes: [] }] } : undefined
    if (
      inner !== undefined &&
      node.open &&
      rg.within(rg.shrunk(silhouette), rg.union(node.region, inner)) &&
      rg.within(silhouette, rg.offset(inner, -REBATE_SLOT))
    ) {
      const outer = firstBand.loops.find(
        (l) => l.role === 'outer' && filled.has(l) && rg.same(loopRegion(l), inner),
      )
      if (outer !== undefined) {
        const slot = rg.minus(rg.offset(inner, -REBATE_SLOT), inner)
        removals.push(cut(slot))
        removes(slot, floor, floor)
        walls.push({ region: inner, row: operations.length })
        operations.push({
          kind: 'profile',
          role: 'step',
          face,
          depth: r3(floor),
          shape: {
            ...summary(outer),
            bounds: rb(
              side === 'face' ? boundsOf(outer) : mirrored(boundsOf(outer), input.toOpposite),
            ),
          },
          suggest: {
            command: 'design.profile.add',
            args: {
              ...(on === undefined ? {} : { on }),
              side: 'outside',
              shape: named,
              anchor,
              depth: len(floor),
            },
            from: fromArgs(side, from, 'outer', boundsOf(outer)),
          },
        })
        return
      }
    }

    const shape = voidShape(rg, silhouette, shadow, node.region, node.open)
    removals.push(cut(shape))
    const p = pocketOn(side, node, floor, on)
    removes(shape, floor, p.depth)
    add(node, {
      kind: 'pocket',
      role: node.open ? 'step' : 'pocket',
      face,
      depth: p.depth,
      ...(p.onRow === undefined ? {} : { onRow: p.onRow }),
      shape: shapeOf(shape),
      ...(loop === undefined ? { cut: cutterOf(side, shape) } : {}),
      suggest: {
        command: 'design.pocket.add',
        args: { shape: named, anchor, ...p.args },
        from: source,
      },
      ...(p.note === undefined ? {} : { note: p.note }),
    })
  }
  /** The outline a cutter follows, in its own face frame (an open void's runs past the body). */
  const cutterOf = (side: 'face' | 'opposite', region: Region) => {
    const bounds = toBounds(boundsOfRegion(region))
    return {
      bounds: side === 'face' ? bounds : mirrored(bounds, input.toOpposite),
      area: regionArea(region),
    }
  }
  /** A pocket to `floor` below its face: from the floor it starts on when a row makes one. */
  const pocketOn = (side: 'face' | 'opposite', node: VoidNode, floor: number, on?: string) => {
    let row: number | undefined
    let start = 0
    let what = 'pocket'
    for (let up = node.parent; up !== undefined && row === undefined; up = up.parent) {
      row = rowOf.get(up)
      const last = bands[side === 'face' ? up.last : n - 1 - up.last]!
      start = side === 'face' ? last.b : T - last.a
      what = up.open ? 'step' : 'pocket'
    }
    if (row === undefined) {
      row = side === 'face' ? topFacing : bottomFacing
      start = side === 'face' ? top : T - bottom
      what = 'facing'
    }
    if (row === undefined) {
      const d = len(floor)
      return {
        args: { ...(on === undefined ? {} : { on }), depth: d },
        depth: r3(floor),
        onRow: undefined,
        note: undefined,
      }
    }
    const d = r3(floor - start)
    return {
      args: { on: `$op:${row}.floor`, depth: len(d) },
      depth: d,
      onRow: row,
      note: `From the ${what}'s floor (row ${row + 1}); ${r3(floor)} mm below the stock face`,
    }
  }
  const reached = (region: Region, shadow: Region) =>
    rg.real(rg.minus(region, shadow)).pieces.length > 0
  for (const node of fromFace) if (!byHoleFinder(node.region)) emit('face', node)
  for (const node of fromBack)
    // what the face's tool reaches as well is cut from there
    if (
      !byHoleFinder(node.region) &&
      rg.real(rg.and(node.region, down[n - 1 - node.first]!)).pieces.length > 0
    )
      emit('opposite', node)
  // the slopes, after the voids whose floors they start on
  for (const s of slopes) {
    const own = s.side === 'face'
    const face = own ? input.face : input.opposite
    const seen = own ? silhouette : mirroredRegion(silhouette, input.toOpposite)
    const { cutter, angle, args, from, plane } = slopeSuggestion(rg, s, {
      silhouette: seen,
      solid: filled.solidAt(s, bands, input.toOpposite),
      side: sides[s.side],
      face,
      direction: input.directions[s.side],
      planes: input.planes,
      len,
    })
    const on = [...rowOf].find(
      ([node]) =>
        operations[rowOf.get(node)!]!.face === face &&
        near(own ? bands[node.last]!.b : T - bands[n - 1 - node.last]!.a, s.start) &&
        rg.within(s.region, own ? node.region : mirroredRegion(node.region, input.toOpposite)),
    )?.[1]
    const row = on ?? (own ? topFacing : bottomFacing)
    const start = row === undefined ? 0 : on === undefined ? sides[s.side].top : s.start
    const depth = Math.max(0, r3(cutter.depth - start))
    const [a, b] = own ? [s.start, s.bottom] : [T - s.bottom, T - s.start]
    rowCuts.push({ row: operations.length, slabs: slopeSlabs(filled, s, cutter.shape, a, b) })
    operations.push({
      kind: 'pocket',
      role: 'slope',
      face,
      depth,
      ...(row === undefined ? {} : { onRow: row }),
      shape: {
        bounds: rb(toBounds(s.bounds)),
        area: r3(regionArea(s.region)),
        ...slopeCorners(rg, seen, s),
      },
      cut: {
        bounds: toBounds(boundsOfRegion(cutter.shape)),
        area: regionArea(cutter.shape),
      },
      suggest: {
        command: 'design.pocket.add',
        args: {
          ...args,
          ...(row !== undefined ? { on: `$op:${row}.floor` } : own ? {} : { on: input.opposite }),
          depth: len(depth),
        },
        from,
        ...(plane === undefined ? {} : { plane }),
      },
      note: `${angle}°, ${r3(s.top)} to ${r3(s.bottom)} mm deep`,
    })
  }
  for (const g of waiting) {
    const floor = [...rowOf].find(
      ([node]) =>
        fromFace.includes(node) &&
        Math.abs(bands[node.last]!.b - g.size.top!) <= tolB &&
        g.holes.every((p) => io.port.contains(node.region, p)),
    )
    addHoles(g, floor === undefined ? undefined : `$op:${floor[1]}.floor`)
  }

  // floors no face sees
  for (const l of input.levels)
    if (l.visibleArea < Math.max(input.minArea, 0.01 * l.area))
      findings.push({
        kind: 'undercut',
        face: l.facing === 'face' ? input.face : input.opposite,
        depth: r3(l.depth),
        bounds: rb(l.bounds),
        note: `A flat floor at ${r3(l.depth)} mm that no face sees`,
      })

  // walls
  const opOf = (l: FittedLoop): number | undefined => {
    const b = boundsOf(l)
    if (l.role === 'outer') {
      const hit = outlines.find((o) => sameBounds(o.bounds, b, tolB))
      if (hit !== undefined && rg.within(silhouette, loopRegion(l))) return hit.row
    }
    return walls.find((w) => rg.same(w.region, loopRegion(l)))?.row
  }
  // grooves without a floor (DF1614); the walls beside them are read with them filled
  for (const g of filled.grooves) findings.push(grooveFinding(input, g))
  const wallFindings = new Map<Finding, number>()
  const checked = await checkWalls(input, io, bands, opOf, tolB)
  if (checked.isErr()) return Err(checked.unwrapErr())
  const chamfers: { band: number; size: number; length: number }[] = []
  for (const w of checked.unwrap()) {
    if (w.kind === 'chamfer') {
      const wall = rg.enclosed(w.loop)
      const edge = (z: number) => {
        const inset = w.size - (z - top)
        if (inset <= 0) return undefined
        return w.loop.role === 'outer'
          ? rg.minus(wall, rg.offset(wall, inset))
          : rg.minus(rg.offset(wall, -inset), wall)
      }
      rowCuts.push({ row: operations.length, slabs: steppedSlabs(top, top + w.size, edge) })
      operations.push(w.op)
      chamfers.push(w)
    } else {
      wallFindings.set(w.finding, w.band)
      findings.push(w.finding)
    }
  }

  const marked = await markOvercuts(input, operations, rowCuts, bands, rg, mesh, tolB)
  if (marked.isErr()) return Err(marked.unwrapErr())

  // the account: what the body lacks against what the suggestions take away, band by band
  const samples = (band: Band) =>
    Array.from(
      { length: SLOPE_SAMPLES },
      (_, k) => band.a + ((k + 0.5) / SLOPE_SAMPLES) * (band.b - band.a),
    )
  const slabs = await io.slabs(bands.flatMap((b) => [b.a, midOf(b), b.b, ...samples(b)]))
  if (slabs.isErr()) return Err(slabs.unwrapErr())
  const slab = slabs.unwrap()
  const inside = rg.shrunk(silhouette)
  type Left = { region: Region; a: number; b: number; volume: number; seen: boolean }
  const left: Left[] = []
  let removed = filled.volume
  let unaccounted = filled.grooves.reduce((t, g) => t + grooveSlab(g, Infinity).volume, 0)
  const silhouetteArea = regionArea(silhouette)
  for (const [i, band] of bands.entries()) {
    const h = band.b - band.a
    const z = (band.a + band.b) / 2
    removed += (silhouetteArea - regionArea(band.material)) * h
    let rest = rg.minus(inside, band.material)
    for (const cut of removals) {
      const region = cut(z, tolB)
      if (region !== undefined) rest = rg.minus(rest, region)
    }
    for (const p of rg.real(rest).pieces) {
      const region: Region = { pieces: [p] }
      const volume = regionArea(region) * h
      const seen = reached(region, down[i]!) || reached(region, up[i]!)
      const above = left.find(
        (l) => near(l.b, band.a) && l.seen === seen && rg.same(l.region, region),
      )
      if (above === undefined) left.push({ region, a: band.a, b: band.b, volume, seen })
      else {
        above.b = band.b
        above.volume += volume
      }
    }
  }
  let specks = 0
  for (const l of left) {
    unaccounted += l.volume
    if (l.volume < LEFT_MIN_MM3) {
      specks += l.volume
      continue
    }
    findings.push({
      kind: l.seen ? 'unrecognised' : 'undercut',
      face: input.face,
      depth: r3(l.a),
      to: r3(l.b),
      bounds: rb(toBounds(boundsOfRegion(l.region))),
      volume: Math.round(l.volume),
      note: l.seen
        ? `No suggestion cuts this: ${Math.round(l.volume)} mm³ from ${r3(l.a)} to ${r3(l.b)} mm`
        : `A void from ${r3(l.a)} to ${r3(l.b)} mm (${Math.round(l.volume)} mm³): not reachable from either face`,
    })
  }
  if (specks >= LEFT_MIN_MM3)
    findings.push({
      kind: 'unrecognised',
      face: input.face,
      bounds: rb(toBounds(boundsOfRegion(silhouette))),
      volume: Math.round(specks),
      note: `No suggestion cuts several small places, ${Math.round(specks)} mm³ together`,
    })

  // what a mid section cannot show (a slope, a cone, a feature within a band): the mesh's volume
  // and its area at other depths (a straight slope leaves the volume as the mid section has it)
  const per = 3 + SLOPE_SAMPLES
  for (const [i, band] of bands.entries()) {
    const h = band.b - band.a
    const mid = midOf(band)
    const [a, m, b] = [slab[per * i]!, slab[per * i + 1]!, slab[per * i + 2]!]
    /** What the suggestions' cones and chamfers take at `z` beyond the mid section (mm²). */
    const known = (z: number) => {
      let area = 0
      for (const g of input.holes)
        area +=
          Math.PI * (holeRadius(g.size, z) ** 2 - holeRadius(g.size, mid) ** 2) * g.holes.length
      for (const c of chamfers)
        if (c.band === i) area += c.length * Math.max(0, c.size - (z - band.a))
      return area
    }
    const fine = 200
    let explained = 0
    let size = 0
    for (let k = 0; k < fine; k++) {
      const v = (known(band.a + ((k + 0.5) / fine) * h) * h) / fine
      explained += v
      size += Math.abs(v)
    }
    // a groove is known by its section at three depths, the mesh by its facets: 5 % of it is no
    // finding, and where it closes at the middle that area says little, so the mean stands for it
    const grooved = filled.grooves.reduce(
      (t, g) => t + grooveSlab(g, band.b).volume - grooveSlab(g, band.a).volume,
      0,
    )
    const plain = grooved > 0 ? (b.volume - a.volume) / h : m.area
    const byVolume = Math.abs(plain * h - (b.volume - a.volume) - explained)
    const byArea = samples(band).reduce(
      (t, z, k) =>
        t + (Math.abs(plain - slab[per * i + 3 + k]!.area - known(z)) * h) / SLOPE_SAMPLES,
      0,
    )
    const over = Math.max(byVolume, byArea)
    removed += explained
    if (over < Math.max(LEFT_MIN_MM3, 0.1 * size, 0.05 * grooved)) continue
    removed += over
    unaccounted += over
    // the walls have said what and where: the volume goes to the first of them
    const told = findings.findIndex((x) => wallFindings.get(x) === i)
    if (told >= 0) {
      findings[told] = { ...findings[told]!, volume: Math.round(over) }
      continue
    }
    const place = await changesIn(rg, io, band)
    if (place.isErr()) return Err(place.unwrapErr())
    findings.push({
      kind: 'unrecognised',
      face: input.face,
      depth: r3(band.a),
      to: r3(band.b),
      bounds: rb(toBounds(place.unwrap() ?? boundsOfRegion(silhouette))),
      volume: Math.round(over),
      note: `The body changes between ${r3(band.a)} and ${r3(band.b)} mm without a flat floor (a slope, a cone or a small feature): ${Math.round(over)} mm³ that no suggestion accounts for`,
    })
  }

  removed = Math.max(0, removed)
  return rg.done(
    {
      operations,
      findings: joinedUndercuts(findings, input),
      coverage: {
        removedVolume: Math.round(removed),
        recognisedVolume: Math.round(Math.max(0, removed - unaccounted)),
        unaccountedVolume: Math.round(unaccounted),
      },
    },
    where,
  )
}

/**
 * One undercut for a hollow (DF1614): the floor or ceiling no face sees and the voids beside its
 * opening were one finding each, so a T-slot gave three.
 */
function joinedUndercuts(
  findings: readonly Finding[],
  input: Pick<RecognitionInput, 'face' | 'thickness'>,
): Finding[] {
  const hollow = (f: Finding) => f.kind === 'undercut' && f.volume !== undefined
  const taken = new Set<Finding>()
  const out = findings.map((flat): Finding => {
    if (flat.kind !== 'undercut' || flat.volume !== undefined) return flat
    const level = flat.face === input.face ? flat.depth! : input.thickness - flat.depth!
    const [[u0, v0], [u1, v1]] = flat.bounds
    const parts = findings.filter(
      (f) =>
        hollow(f) &&
        !taken.has(f) &&
        level > f.depth! - 0.05 &&
        level < f.to! + 0.05 &&
        f.bounds[0][0] > u0 - 0.1 &&
        f.bounds[0][1] > v0 - 0.1 &&
        f.bounds[1][0] < u1 + 0.1 &&
        f.bounds[1][1] < v1 + 0.1,
    )
    if (parts.length === 0) return flat
    for (const p of parts) taken.add(p)
    const [a, b] = [minOf(parts.map((p) => p.depth!)), maxOf(parts.map((p) => p.to!))]
    const volume = parts.reduce((t, p) => t + p.volume!, 0)
    return {
      kind: 'undercut',
      face: input.face,
      depth: a,
      to: b,
      bounds: flat.bounds,
      volume,
      note: `A hollow under an edge from ${a} to ${b} mm (${volume} mm³), seen from neither face: a T-slot or dovetail cutter, or a setup from the side`,
    }
  })
  return out.filter((f) => !taken.has(f))
}

/** A groove as a finding, with the way to cut it by hand. */
function grooveFinding(
  input: Pick<RecognitionInput, 'face' | 'opposite' | 'thickness' | 'toOpposite'>,
  g: Groove,
): Finding {
  const own = g.side === 'face'
  const [from, to] = own ? [g.from, g.to] : [input.thickness - g.to, input.thickness - g.from]
  const bounds = toBounds(boundsOfRegion(g.mouth))
  const r1 = (v: number) => Math.round(10 * v) / 10
  const size = `${r1(g.width)} × ${r1(g.length)} mm, ${r1(from)} to ${r1(to)} mm deep`
  const line = 'a Line along its middle with'
  const how =
    g.radius !== undefined
      ? `a round groove of R ≈ ${r1(g.radius)} mm, ${size}: ${line} a ball end mill of that radius or less`
      : g.angle !== undefined
        ? `a V groove of ${r1(g.angle)}°, ${size}: ${line} a V-bit of that angle`
        : `a groove whose walls lean in, ${size}, no flat floor: ${line} a cutter of its shape`
  return {
    kind: 'groove',
    face: own ? input.face : input.opposite,
    depth: r3(from),
    to: r3(to),
    bounds: rb(own ? bounds : mirrored(bounds, input.toOpposite)),
    volume: Math.round(grooveSlab(g, Infinity).volume),
    ...(g.radius === undefined ? {} : { radius: r3(g.radius) }),
    ...(g.angle === undefined ? {} : { angle: r3(g.angle) }),
    note: how,
  }
}

/** Where a band's sections near its ends and at its quarters differ from its middle. */
async function changesIn(
  rg: Regions,
  io: RecognitionIO,
  band: Band,
): AsyncAppResult<Bounds2 | undefined> {
  const h = band.b - band.a
  const edge = Math.min(WALL_OFFSET, h / 8)
  const pieces: RegionPiece[] = []
  for (const z of [band.a + edge, band.a + h / 4, band.b - h / 4, band.b - edge]) {
    const s = await io.section('face', z)
    if (s.isErr()) return Err(s.unwrapErr())
    const m = rg.material(s.unwrap())
    pieces.push(...rg.real(rg.minus(m, band.material)).pieces)
    pieces.push(...rg.real(rg.minus(band.material, m)).pieces)
  }
  return Ok(pieces.length === 0 ? undefined : boundsOfRegion({ pieces }))
}

type Wall =
  | {
      readonly kind: 'chamfer'
      readonly op: RecognisedOperation
      readonly band: number
      readonly size: number
      /** Of its edge (mm). */
      readonly length: number
      /** The wall it breaks. */
      readonly loop: FittedLoop
    }
  | { readonly kind: 'finding'; readonly finding: Finding; readonly band: number }

/**
 * Compares each band's loops near its ends with its middle. A slope one way at the top and the
 * other at the bottom is a wall not vertical through the band; a change only near one end is an
 * edge feature, sized by bisection: linear at 45° at the body's top on a recognised loop is an
 * edge chamfer, a curve a round-over, the rest a non-vertical wall.
 */
async function checkWalls(
  input: RecognitionInput,
  io: RecognitionIO,
  bands: readonly Band[],
  opOf: (loop: FittedLoop) => number | undefined,
  tolB: number,
): AsyncAppResult<Wall[]> {
  const out: Wall[] = []
  const sections = new Map<number, readonly FittedLoop[]>()
  const at = async (depth: number): AsyncAppResult<readonly FittedLoop[]> => {
    const hit = sections.get(depth)
    if (hit !== undefined) return Ok(hit)
    const s = await io.section('face', depth)
    if (s.isErr()) return s
    const loops = s.unwrap().filter((l) => !l.open && Math.abs(l.area) >= input.minArea)
    sections.set(depth, loops)
    return Ok(loops)
  }
  /** The loop at `depth` matching `mid` (same role, nearest centre, overlapping). */
  const matchLoop = async (
    depth: number,
    mid: FittedLoop,
  ): AsyncAppResult<FittedLoop | undefined> => {
    const s = await at(depth)
    if (s.isErr()) return Err(s.unwrapErr())
    const mb = boundsOf(mid)
    const c = centreOf(mb)
    let best: FittedLoop | undefined
    let dist = Infinity
    for (const l of s.unwrap()) {
      if (l.role !== mid.role) continue
      const b = boundsOf(l)
      if (b[1][0] < mb[0][0] || b[0][0] > mb[1][0] || b[1][1] < mb[0][1] || b[0][1] > mb[1][1])
        continue
      const lc = centreOf(b)
      const d = Math.hypot(lc[0] - c[0], lc[1] - c[1])
      if (d < dist) [best, dist] = [l, d]
    }
    return Ok(best)
  }
  /** `match`'s growth of the loop at `depth` over `mid` per side (undefined: no loop there). */
  const match = async (depth: number, mid: FittedLoop): AsyncAppResult<number[] | undefined> => {
    const l = await matchLoop(depth, mid)
    if (l.isErr()) return Err(l.unwrapErr())
    const best = l.unwrap()
    return Ok(best === undefined ? undefined : growth(boundsOf(best), boundsOf(mid)))
  }
  /**
   * Notches at one end of the band: dents (`dentsOf`) on the ladder of offsets up to half the band,
   * those overlapping across consecutive offsets one notch; a notch seen at the first offset
   * is open there, its depth refined by bisection between the last offset that shows it and the
   * next.
   */
  const notches = async (
    band: Band,
    mid: FittedLoop,
    end: 'top' | 'bottom',
  ): AsyncAppResult<{ bounds: Bounds; width: number; depth: number }[]> => {
    const h = band.b - band.a
    const sign = end === 'top' ? 1 : -1
    const edge = end === 'top' ? band.a : band.b
    const dentsAt = async (off: number): AsyncAppResult<Dent[]> => {
      const l = await matchLoop(edge + sign * off, mid)
      if (l.isErr()) return Err(l.unwrapErr())
      const loop = l.unwrap()
      return Ok(loop === undefined ? [] : dentsOf(loop, mid))
    }
    type Notch = { bounds: Bounds; width: number; last: number; next: number }
    const found: Notch[] = []
    const ladder = NOTCH_LADDER.filter((o) => o < h / 2)
    for (const [k, off] of ladder.entries()) {
      const ds = await dentsAt(off)
      if (ds.isErr()) return Err(ds.unwrapErr())
      const next = ladder[k + 1] ?? h / 2
      for (const dt of ds.unwrap()) {
        const n = found.find((x) => x.last === ladder[k - 1] && overlap(x.bounds, dt.bounds, 1))
        if (n === undefined) {
          if (k === 0) found.push({ bounds: dt.bounds, width: dt.width, last: off, next })
        } else {
          n.bounds = union(n.bounds, dt.bounds)
          n.width = Math.max(n.width, dt.width)
          n.last = off
          n.next = next
        }
      }
      // only the first offset starts a notch: the rest matters while one goes on
      if (!found.some((x) => x.last === off)) break
    }
    const out: { bounds: Bounds; width: number; depth: number }[] = []
    for (const n of found) {
      let lo = n.last
      let hi = n.next
      for (let i = 0; i < 6; i++) {
        const m = (lo + hi) / 2
        const ds = await dentsAt(m)
        if (ds.isErr()) return Err(ds.unwrapErr())
        if (ds.unwrap().some((dt) => overlap(n.bounds, dt.bounds, 1))) lo = m
        else hi = m
      }
      out.push({ bounds: n.bounds, width: n.width, depth: (lo + hi) / 2 })
    }
    return Ok(out)
  }
  const big = (g: readonly number[] | undefined) =>
    g === undefined ? 0 : maxOf(g.map((x) => Math.abs(x)))

  for (const [index, band] of bands.entries()) {
    const h = band.b - band.a
    if (h <= 4 * WALL_OFFSET) continue
    for (const mid of band.loops) {
      if (Math.abs(mid.area) < input.minArea) continue
      const gTop = await match(band.a + WALL_OFFSET, mid)
      if (gTop.isErr()) return gTop
      const gBot = await match(band.b - WALL_OFFSET, mid)
      if (gBot.isErr()) return gBot
      const top = gTop.unwrap()
      const bot = gBot.unwrap()
      const b = rb(boundsOf(mid))
      const what =
        mid.role === 'outer'
          ? 'the outer wall'
          : mid.circle !== undefined
            ? 'a round hole'
            : 'a void'
      // a slope through the band: one side grows at one end and shrinks at the other
      const sloped =
        top !== undefined &&
        bot !== undefined &&
        top.some((t, k) => Math.abs(t) > tolB && Math.abs(bot[k]!) > tolB && t * bot[k]! < 0)
      // notches: local dents at an end (the bounds may not show them: a round-over on the same
      // side outweighs a notch, and a notch inside a side leaves the bounds as they are)
      if (!sloped && mid.circle === undefined)
        for (const end of ['top', 'bottom'] as const) {
          const ns = await notches(band, mid, end)
          if (ns.isErr()) return Err(ns.unwrapErr())
          const edge = end === 'top' ? band.a : band.b
          for (const n of ns.unwrap()) {
            const [[u0, v0], [u1, v1]] = n.bounds
            out.push({
              kind: 'finding',
              band: index,
              finding: {
                kind: 'notch',
                face: input.face,
                depth: r3(edge),
                to: r3(edge + (end === 'top' ? n.depth : -n.depth)),
                bounds: rb(n.bounds),
                note: `${what}, ${end} edge at ${r3(edge)} mm: a notch ${r3(u1 - u0)} × ${r3(v1 - v0)} mm round (${r3((u0 + u1) / 2)}, ${r3((v0 + v1) / 2)}), ${r3(n.width)} mm into the wall, ${r3(n.depth)} mm deep; not 2.5D (a swept tool shape, e.g. a tapered ball end mill): add it as a Line along its centre line with that tool (a drawing's centre-line layer gives the path)`,
              },
            })
          }
        }
      if (big(top) <= tolB && big(bot) <= tolB) continue
      if (sloped) {
        // one finding per sloped side (a divider bevelled at both ends gives two)
        for (const [k, t] of top!.entries()) {
          const u = bot![k]!
          if (!(Math.abs(t) > tolB && Math.abs(u) > tolB && t * u < 0)) continue
          const run = Math.abs(t - u)
          const angle = (Math.atan2(run, h - 2 * WALL_OFFSET) * 180) / Math.PI
          out.push({
            kind: 'finding',
            band: index,
            finding: {
              // a straight wall has gone as far at the middle as it will again
              kind:
                Math.max(Math.abs(t), Math.abs(u)) > 1.25 * Math.min(Math.abs(t), Math.abs(u)) &&
                Math.abs(Math.abs(t) - Math.abs(u)) > 2 * tolB
                  ? 'curvedWall'
                  : 'nonVerticalWall',
              face: input.face,
              depth: r3(band.a),
              to: r3(band.b),
              angle: r3(angle),
              bounds: b,
              note: `${what}, ${SIDES[k]}: sloped ${r3(angle)}° over the ${r3(h)} mm from ${r3(band.a)} to ${r3(band.b)} mm (${r3(run)} mm), not 2.5D`,
            },
          })
        }
        continue
      }
      for (const end of ['top', 'bottom'] as const) {
        const g = end === 'top' ? top : bot
        if (big(g) <= tolB) continue
        const sign = end === 'top' ? 1 : -1
        const edge = end === 'top' ? band.a : band.b
        // bisection for the feature's height: the last offset that still differs from mid
        let lo = WALL_OFFSET
        let hi = h / 2
        for (let i = 0; i < 8; i++) {
          const m = (lo + hi) / 2
          const gm = await match(edge + sign * m, mid)
          if (gm.isErr()) return gm
          if (big(gm.unwrap()) > tolB) lo = m
          else hi = m
        }
        const height = (lo + hi) / 2
        const half = await match(edge + (sign * height) / 2, mid)
        if (half.isErr()) return half
        const w0 = big(g)
        const width = (w0 * height) / Math.max(height - WALL_OFFSET, 1e-9)
        const ratio = big(half.unwrap()) / width
        const angle = (Math.atan2(width, height) * 180) / Math.PI
        const atFace = end === 'top' && Math.abs(edge - input.body.top) <= 0.01
        const opIndex = atFace ? opOf(mid) : undefined
        if (
          ratio >= 0.4 &&
          ratio <= 0.6 &&
          Math.abs(angle - 45) <= 5 &&
          atFace &&
          opIndex !== undefined
        ) {
          const size = r3((width + height) / 2)
          out.push({
            kind: 'chamfer',
            band: index,
            size,
            length: mid.loop.elements.reduce((t, e) => t + elementLength(e), 0),
            loop: mid,
            op: {
              kind: 'chamfer',
              role: 'edge',
              face: input.face,
              depth: size,
              suggest: {
                command: 'design.chamfer.add',
                args: { edgeOf: `$op:${opIndex}`, width: lengthText(size, input.units) },
              },
              note: `${what}: ${size} × 45° at the top edge`,
            },
          })
        } else if (ratio < 0.4) {
          // a quarter round at the edge: inset w at offset δ gives R = w + δ + √(2wδ)
          const radius = w0 + WALL_OFFSET + Math.sqrt(2 * w0 * WALL_OFFSET)
          out.push({
            kind: 'finding',
            band: index,
            finding: {
              kind: 'roundOver',
              face: input.face,
              depth: r3(edge),
              radius: r3(radius),
              bounds: b,
              note: `${what}, ${end} edge at ${r3(edge)} mm: rounded, R ≈ ${r3(radius)} mm (a round-over bit or 3D passes)`,
            },
          })
        } else
          out.push({
            kind: 'finding',
            band: index,
            finding: {
              kind: 'nonVerticalWall',
              face: input.face,
              depth: r3(edge),
              angle: r3(angle),
              bounds: b,
              note: `${what}, ${end} edge at ${r3(edge)} mm: ${r3(width)} mm inset over ${r3(height)} mm (${r3(angle)}°)`,
            },
          })
      }
    }
  }
  return Ok(out)
}

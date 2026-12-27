/**
 * The edge break feature kind (proposal-edge-finishes.md EB1): a named Chamfer with one set of
 * sizes and a list of target edges on one face, expanded to one ordinary owned chamfer per target
 * (`<id>_edge<n>`, n stable per target), so everything built for chamfers (tool fit, levels,
 * DF601 roughing, DFM, bottom edges) works unchanged.
 * Doc: docs/plans/proposal-edge-finishes.md#the-edge-break-feature,
 * docs/plans/proposal-edge-finishes.md#targets-and-staying-valid
 *
 * Only types come from feature.ts, which registers this kind as built in; the commands are in
 * edge-break-commands.ts, the follow (re-expansion on a target edit) in edge-break-follow.ts.
 */
import { z } from 'zod'
import type { Issue, IssuePath } from '../../shared/errors/app-error'
import { parseWith } from '../../shared/parse'
import { collect, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import { regionLoops } from '../geometry/2d/model'
import { loopChamferRegion } from '../geometry/outline'
import {
  isLoopChamfer,
  type ChamferGeometry,
  type DfmWarning,
  type EdgeRunAt,
  type LoopChamferGeometry,
} from '../geometry/model'
import { surfaceParts } from '../geometry/surface-shape'
import type { Region2dPort } from '../geometry/2d/port'
import { stockEdgeCutBy, stockEdgeLeft, stockPointCutBy } from '../geometry/stock-edge'
import type { Clones } from './clones/clones'
import { cloneCopies, copyFlips, copySideFlips, isMirrored, type CloneCopy } from './clones/copies'
import { flippedRole, flippedSides, tabShapes, type PickedSides } from './clones/mirror'
import type { Flip } from './clones/path'
import { quantityDto, quantityFromDTO } from '../library/item'
import { Quantity } from '../quantity/quantity'
import type {
  ExpandedOperation,
  ExpansionContext,
  FeatureBase,
  FeatureKindSpec,
  LoadedFeature,
  SpanGeometry,
} from './feature'
import { FeatureDtoSchema, type FeatureDTO } from './feature.dto'
import {
  CENTRE_ANCHOR,
  chamferEdgeKind,
  chamferEdgeKindOf,
  filletEdge,
  isStockEdgeId,
  STOCK_EDGE_FACES,
  type EdgeSide,
  type Operation,
} from './operation'
import { EdgeRunAtSchema, OperationIdSchema, SurfaceIdSchema } from './part.dto'
import type { ShapeDTO } from './shape.dto'
import { SurfaceTable } from './surfaces'
import type { Stock } from '../library/stock'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { Rational } from '../quantity/rational'
import { edgeBreakFaces } from './validate'

/** EB-B: the profile of the break: a bevel (EB1) or a round-over (EB6). */
export const EDGE_BREAK_FORMS = ['chamfer', 'fillet'] as const
export type EdgeBreakForm = (typeof EDGE_BREAK_FORMS)[number]

/**
 * One target edge (EB-D): an earlier operation's edge, narrowed to loops (E4a) or, for a groove,
 * to the wall that stays (DF147); or (EB3b) a stock face's outline (`edgeOf` `stock.top`,
 * `stock.bottom`), narrowed to single sides. `n` numbers its owned chamfer (`edge<n>`), stable
 * while the target stays, so its plan record and tool lock survive edits to the others.
 */
export interface EdgeBreakTarget {
  readonly n: number
  readonly edgeOf: string
  /** Loop indices of a general edge (0 = outline, then islands); None = every loop. */
  readonly loops: Option<readonly number[]>
  /** A groove's side that stays (a Line, a profile `on`); None for any other edge. */
  readonly edgeSide: Option<EdgeSide>
  /**
   * EB3b: a stock outline's sides (0–3: front, right, back, left); None = the whole outline.
   * EB3d: of a cut loop (`loops` one loop), its elements by index from the loop's start point, in
   * the shape's own order (`wall[i]` within that loop).
   */
  readonly sides: Option<readonly number[]>
  /**
   * EB3d: a cut loop's element count when its sides were picked: a shape edit that changes it
   * makes the target stale (`dfm.edgeBreakStale`), never re-pointed. None without cut-loop sides.
   */
  readonly sideCount: Option<number>
  /**
   * EB3c: the vertical stock corners (0–3: front-left, front-right, back-right, back-left) of a
   * `stock.top` target, each cut from the top by a through corner pocket; such a target has no
   * `sides` (no outline bevel of its own). None for every other target.
   */
  readonly corners: Option<readonly number[]>
  /**
   * DF669: the face its chamfer is cut from when it is not the edge break's `on`: an edge on
   * another face (a bottom edge, cut from the flipped setup; another floor). None = `on`.
   * Doc: docs/modes/edge-chamfers.md#edges-on-other-faces-df669
   */
  readonly on: Option<string>
  /**
   * RE3: only the run on this face, between these two end surfaces, where a wall has several.
   * Absent = every run. Doc: docs/plans/proposal-real-edges.md#storing-an-edge
   */
  readonly at?: EdgeRunAt
}

/** DF669: the face a target's chamfer is cut from: its own, else the edge break's. */
export const targetFace = (t: Pick<EdgeBreakTarget, 'on'>, on: string): string => t.on.unwrapOr(on)

export interface EdgeBreak extends FeatureBase {
  readonly kind: 'edgeBreak'
  readonly form: EdgeBreakForm
  /** The chamfer's width at the face (D45). */
  readonly width: Quantity
  /** Included angle. */
  readonly angle: Quantity
  /** E4a: lift the V-bit into sharp inside corners, on every loop target. */
  readonly cornerLift: boolean
  /**
   * EB6: the fillet's radius; required for the `fillet` form, kept (not used) by a chamfer, so a
   * switch back and forth keeps both sizes (EB-B).
   */
  readonly radius?: Quantity
  /**
   * DF668: On, the surface every bevel is measured from (each target of its direction); absent =
   * each edge's real height (edge-height.ts).
   * Doc: docs/modes/edge-chamfers.md#edge-height-df668
   */
  readonly levelFrom?: string
  readonly targets: readonly EdgeBreakTarget[]
}

// ── record ─────────────────────────────────────────────────────────────────────────────────

/** EB6: a fillet's bounding bevel angle (its owned chamfer's `angle`: depth = width = R). */
export const ROUND_ANGLE: Quantity = Quantity.parse('90°', {
  kind: 'angle',
  defaultUnit: 'deg',
}).unwrap()

/** An operation, or (EB3b) a stock face whose outline is the edge. */
export const EdgeOfSchema = z.union([OperationIdSchema, z.enum(STOCK_EDGE_FACES)])

/**
 * EB3b: a stock outline's sides (0–3), each once; EB3d: a cut loop's elements (indices into the
 * loop, below its `sideCount`).
 */
export const SidesSchema = z.array(z.number().int().min(0).max(9999)).min(1).max(500)

/** EB3d: a cut loop's element count when its sides were picked. */
export const SideCountSchema = z.number().int().min(1).max(10000)

/** EB3c: vertical stock corners 0–3 (front-left, front-right, back-right, back-left). */
export const CornersSchema = z.array(z.number().int().min(0).max(3)).min(1).max(4)

const TargetDtoSchema = z.object({
  n: z.number().int().min(1).max(9999),
  edgeOf: EdgeOfSchema,
  loops: z.array(z.number().int().nonnegative()).min(1).optional(),
  edgeSide: z.enum(['left', 'right']).optional(),
  sides: SidesSchema.optional(),
  sideCount: SideCountSchema.optional(),
  corners: CornersSchema.optional(),
  on: SurfaceIdSchema.optional(),
  at: EdgeRunAtSchema.optional(),
})

const EdgeBreakDtoSchema = FeatureDtoSchema.extend({
  kind: z.literal('edgeBreak'),
  form: z.enum(EDGE_BREAK_FORMS),
  width: quantityDto('length'),
  angle: quantityDto('angle'),
  cornerLift: z.literal(true).optional(),
  radius: quantityDto('length').optional(),
  levelFrom: SurfaceIdSchema.optional(),
  targets: z.array(TargetDtoSchema).max(500),
})

/** A parsed `at`, its absent ends left out. */
export const runAt = ({ face, ends }: z.output<typeof EdgeRunAtSchema>): EdgeRunAt =>
  ends === undefined ? { face } : { face, ends }

function edgeBreakFromDTO(raw: FeatureDTO): AppResult<EdgeBreak> {
  const parsed = parseWith(EdgeBreakDtoSchema, raw, 'edgeBreakFromDTO')
  if (parsed.isErr()) return parsed
  const d = parsed.unwrap()
  return collect([
    quantityFromDTO(d.width, 'width'),
    quantityFromDTO(d.angle, 'angle'),
    ...(d.radius === undefined ? [] : [quantityFromDTO(d.radius, 'radius')]),
  ]).map(([width, angle, radius]) => ({
    id: d.id,
    kind: 'edgeBreak',
    name: d.name,
    on: d.on,
    form: d.form,
    width: width!,
    angle: angle!,
    cornerLift: d.cornerLift === true,
    ...(radius === undefined ? {} : { radius }),
    ...(d.levelFrom === undefined ? {} : { levelFrom: d.levelFrom }),
    targets: d.targets.map((t) => ({
      n: t.n,
      edgeOf: t.edgeOf,
      loops: t.loops === undefined ? None : Some([...t.loops]),
      edgeSide: t.edgeSide === undefined ? None : Some(t.edgeSide),
      sides: t.sides === undefined ? None : Some([...t.sides]),
      sideCount: t.sideCount === undefined ? None : Some(t.sideCount),
      corners: t.corners === undefined ? None : Some([...t.corners]),
      on: t.on === undefined ? None : Some(t.on),
      ...(t.at === undefined ? {} : { at: runAt(t.at) }),
    })),
  }))
}

function edgeBreakToDTO(e: EdgeBreak): FeatureDTO {
  return {
    id: e.id,
    kind: 'edgeBreak',
    name: e.name,
    on: e.on,
    form: e.form,
    width: e.width.toDTO(),
    angle: e.angle.toDTO(),
    ...(e.cornerLift ? { cornerLift: true } : {}),
    ...(e.radius === undefined ? {} : { radius: e.radius.toDTO() }),
    ...(e.levelFrom === undefined ? {} : { levelFrom: e.levelFrom }),
    targets: e.targets.map((t) => ({
      n: t.n,
      edgeOf: t.edgeOf,
      ...(t.loops.isSome() ? { loops: [...t.loops.unwrap()] } : {}),
      ...(t.edgeSide.isSome() ? { edgeSide: t.edgeSide.unwrap() } : {}),
      ...(t.sides.isSome() ? { sides: [...t.sides.unwrap()] } : {}),
      ...(t.sideCount.isSome() ? { sideCount: t.sideCount.unwrap() } : {}),
      ...(t.corners.isSome() ? { corners: [...t.corners.unwrap()] } : {}),
      ...(t.on.isSome() ? { on: t.on.unwrap() } : {}),
      ...(t.at === undefined ? {} : { at: t.at }),
    })),
  }
}

// ── invariants ─────────────────────────────────────────────────────────────────────────────

/** The feature's own rules; the sizes' ranges are the owned chamfer's (validate.ts, `fieldOf`). */
function edgeBreakInvariants(e: EdgeBreak): Issue[] {
  const out: Issue[] = []
  // EB6: a fillet needs its radius
  if (e.form === 'fillet' && e.radius === undefined)
    out.push({ path: ['radius'], rule: 'required', message: 'a fillet needs a radius' })
  if (e.radius !== undefined && !(e.radius.canonical > 0))
    out.push({ path: ['radius'], rule: 'positive', message: 'must be greater than 0' })
  const ns = new Set<number>()
  e.targets.forEach((t, i) => {
    if (ns.has(t.n))
      out.push({ path: ['targets', i, 'n'], rule: 'unique', message: 'a target number twice' })
    ns.add(t.n)
    if (t.sides.isSome() && new Set(t.sides.unwrap()).size !== t.sides.unwrap().length)
      out.push({ path: ['targets', i, 'sides'], rule: 'unique', message: 'a side twice' })
    if (t.corners.isSome()) {
      if (new Set(t.corners.unwrap()).size !== t.corners.unwrap().length)
        out.push({ path: ['targets', i, 'corners'], rule: 'unique', message: 'a corner twice' })
      // EB3c: a corners target is the corners alone, of the stock top
      if (t.edgeOf !== 'stock.top' || t.sides.isSome() || t.loops.isSome() || t.edgeSide.isSome())
        out.push({
          path: ['targets', i, 'corners'],
          rule: 'edgeBreakCorners',
          message: 'vertical corners are a target of their own, on Stock top',
        })
    }
  })
  return out
}

// ── targets ────────────────────────────────────────────────────────────────────────────────

/** The role of a target's owned chamfer. */
export const edgeRole = (n: number): string => `edge${n}`

/**
 * Why a target expands to nothing now (rule `edgeBreakTarget`; at add / update the same reasons
 * refuse a new target): `missing` (no such operation before the edge break: removed, or moved
 * after it), `notEdge` (an operation without a chamfer edge: a facing, a chamfer), `side` (a
 * groove needs the side that stays, other edges have none), `face` (the edge is not on the edge
 * break's face, EB-C), `round` (EB6: a fillet of a drilling's mouth or a groove's wall: not
 * yet). Undefined: the target is broken. EB3b: a stock face's outline is on that face only,
 * without a groove side; its sides only there.
 */
export type TargetProblem = 'missing' | 'notEdge' | 'side' | 'face' | 'round' | 'corner'

export function targetProblem(
  t: Pick<EdgeBreakTarget, 'edgeOf' | 'edgeSide'> &
    Partial<Pick<EdgeBreakTarget, 'sides' | 'corners'>>,
  on: string,
  before: readonly Operation[],
  form: EdgeBreakForm = 'chamfer',
): TargetProblem | undefined {
  // EB3c: vertical corners are cut from the stock top (a through pocket each), either form
  if (t.corners?.isSome() === true)
    return t.edgeOf !== 'stock.top' || t.edgeSide.isSome() || t.sides?.isSome() === true
      ? 'corner'
      : on === t.edgeOf
        ? undefined
        : 'face'
  const problem = edgeProblem(t, on, before)
  // EB6: a fillet rounds a pocket's, a profile's or a stock face's edge (`filletEdge`)
  if (problem === undefined && form === 'fillet' && !filletEdge(t.edgeOf, before)) return 'round'
  return problem
}

function edgeProblem(
  t: Pick<EdgeBreakTarget, 'edgeOf' | 'edgeSide'> & Partial<Pick<EdgeBreakTarget, 'sides'>>,
  on: string,
  before: readonly Operation[],
): TargetProblem | undefined {
  if (isStockEdgeId(t.edgeOf)) {
    if (t.edgeSide.isSome()) return 'side'
    return on === t.edgeOf ? undefined : 'face'
  }
  const edge = before.find((o) => o.id === t.edgeOf)
  if (edge === undefined) return t.sides?.isSome() === true ? 'side' : 'missing'
  const kind = chamferEdgeKind(edge)
  if (kind === undefined) return 'notEdge'
  // EB3d: single sides of a cut loop (a pocket's rim, a profile's outline) only
  if (t.sides?.isSome() === true && kind !== 'loop') return 'side'
  if ((kind === 'wall') !== t.edgeSide.isSome()) return 'side'
  if (!edgeBreakFaces(edge, before).includes(on)) return 'face'
  return undefined
}

/**
 * EB5: what the owned chamfers of a copy need besides `before`: whether a copy is a mirror image
 * whose groove wall that stays turns into the other one (`clones.ts` does so for a one-sided
 * chamfer in a Clones source). Absent: no copy turns.
 */
export interface CopyContext {
  /** Whether a groove's walls swap on the copy. */
  readonly sideFlipped: (copy: CloneCopy) => boolean
  readonly flip: (copy: CloneCopy) => Flip
  /** DF1134: what is picked of `src`'s outline, on its copy. */
  readonly sides: (src: Operation, copy: CloneCopy, picked: PickedSides) => PickedSides
  /** DF1134: a wall's role (`wall[1]`) of `src` on its copy `moved`. */
  readonly role: (role: string, src: Operation, moved: Operation, copy: CloneCopy) => string
}

/**
 * The copy context of a part's features: one rule for every expansion (the follow, the commands
 * and the load's consistency check, DF1127: a block one of them writes must pass the others).
 * Without `port` (the load, which compares roles only) a named shape's sides keep their numbers.
 */
export const copyContextOf = (
  features: readonly LoadedFeature[],
  ops: readonly Operation[],
  shapes: readonly ShapeDTO[],
  port?: Region2dPort,
): CopyContext => {
  const clones = features
    .filter((lf) => lf.spec.kind === 'clones')
    .map((lf) => lf.feature as Clones)
  const flips = copyFlips(clones, ops, shapes)
  let loaded: ReturnType<typeof tabShapes> | undefined
  const env = () => ({ shapes: (loaded ??= tabShapes(ops, shapes)), port })
  const turned = (f: Flip) => f.u === true || f.v === true
  return {
    sideFlipped: copySideFlips(clones, ops, shapes),
    flip: (copy) => flips(copy.path),
    sides: (src, copy, picked) => {
      const f = flips(copy.path)
      return turned(f) ? (flippedSides(src, copy.op, f, picked, env()) ?? picked) : picked
    },
    role: (role, src, moved, copy) => {
      const f = flips(copy.path)
      return turned(f) ? flippedRole(role, src, moved, f, env()) : role
    },
  }
}

/** EB5: the role of a target's chamfer on a copy: `edge1_clones1n3`, `edge1_clones2n2_clones1n3`. */
export const copyRole = (n: number, copy: Pick<CloneCopy, 'path'>): string =>
  [edgeRole(n), ...copy.path.map(([c, k]) => `${c}n${k}`)].join('_')

/** The target number of an owned chamfer's role (`edge3`, `edge3_clones1n2`); undefined else. */
export const roleTarget = (role: string): number | undefined => {
  const m = /^edge([1-9]\d*)(_|$)/.exec(role)
  return m === null ? undefined : Number(m[1])
}

/**
 * EB5: a copy's face for the edge break's face `on`: the copy of a source operation's surface
 * (`pocket2.floor` → `clones1_3_pocket2.floor`) when the copy's Clones repeats that operation
 * too, else `on` (a stock face).
 */
export function copyFace(
  on: string,
  copy: CloneCopy,
  source: string,
  before: readonly Operation[],
): string {
  const dot = on.indexOf('.')
  const owner = dot < 0 ? on : on.slice(0, dot)
  const twin = copy.op.id.slice(0, copy.op.id.length - source.length) + owner
  return before.some((o) => o.id === twin) ? twin + on.slice(owner.length) : on
}

/**
 * The expansion (EB-A): target by target in list order, the chamfer a plain Chamfer of that edge
 * makes with the feature's sizes, on the feature's face; a target with a problem gives none. The
 * loops and the corner lift only for a general edge (a target whose edge turned circular keeps
 * its loops for when it turns back). EB5 (EBQ6): a Clones source operation's target is followed
 * by one chamfer per copy (design order, `copyRole`) on the copy's edge and face, a mirrored
 * copy's groove on the other wall; a copy whose edge is not eligible there gives none. Pure:
 * reads only `before` (and `copies` for mirror images).
 */
export function expandEdgeBreak(
  e: EdgeBreak,
  before: readonly Operation[],
  copies?: CopyContext,
  stock?: Stock,
): readonly ExpandedOperation[] {
  const out: ExpandedOperation[] = []
  // EB6: a fillet is a chamfer with its radius over its bounding bevel (width R at 90°)
  const radius = e.form === 'fillet' ? e.radius : undefined
  // EB3c: the corner pockets first, so a bevel along the clipped outline follows them
  if (stock !== undefined)
    for (const t of e.targets) {
      if (t.corners.isNone() || targetProblem(t, targetFace(t, e.on), before, e.form) !== undefined)
        continue
      out.push(...cornerPockets(e, t, before, stock))
    }
  for (const t of e.targets) {
    if (t.corners.isSome()) continue
    const face = targetFace(t, e.on)
    if (targetProblem(t, face, before, e.form) !== undefined) continue
    const kind = chamferEdgeKindOf(t.edgeOf, before)
    const chamfer = (
      edgeOf: string,
      on: string,
      edgeSide: Option<EdgeSide>,
      at: EdgeRunAt | undefined,
      picked: PickedSides = t,
    ) => ({
      kind: 'chamfer' as const,
      on,
      edgeOf,
      width: radius ?? e.width,
      angle: radius === undefined ? e.angle : ROUND_ANGLE,
      stepdown: None,
      sourceEdge: None,
      loops: kind === 'loop' || (radius !== undefined && kind === 'circle') ? picked.loops : None,
      cornerLift: kind === 'loop' && e.cornerLift && radius === undefined,
      edgeSide: kind === 'wall' ? edgeSide : None,
      // EB3b: a stock outline's sides; every corner of it is convex (no corner lift). EB3d: a
      // cut loop's sides with the element count they were picked at
      sides: kind === 'stock' || kind === 'loop' ? picked.sides : None,
      sideCount: kind === 'loop' ? picked.sideCount : None,
      ...(radius === undefined ? {} : { radius }),
      // DF668: On, every bevel measured from one surface (else each edge's real height)
      ...(e.levelFrom === undefined ? {} : { levelFrom: e.levelFrom }),
      ...(at === undefined ? {} : { at }),
    })
    const words = targetWords(t, before)
    out.push({ role: edgeRole(t.n), operation: chamfer(t.edgeOf, face, t.edgeSide, t.at), words })
    if (kind === 'stock') continue
    for (const copy of cloneCopies(t.edgeOf, before)) {
      const on = copyFace(face, copy, t.edgeOf, before)
      const side =
        t.edgeSide.isSome() && copies?.sideFlipped(copy) === true
          ? Some<EdgeSide>(t.edgeSide.unwrap() === 'left' ? 'right' : 'left')
          : t.edgeSide
      if (targetProblem({ edgeOf: copy.op.id, edgeSide: side }, on, before, e.form) !== undefined)
        continue
      // RE3: the picked run of the copy, on the copy's own face and between its own ends
      const own = (id: string) => copyFace(id, copy, t.edgeOf, before)
      // DF1134: an end of it is the wall on the mirror image
      const end = (id: string) => {
        const twin = own(id)
        const [src, moved] = [surfaceParts(id), surfaceParts(twin)]
        if (copies === undefined || src.owner === moved.owner) return twin
        const find = (owner: string) => before.find((o) => o.id === owner)
        const [a, b] = [find(src.owner), find(moved.owner)]
        return a === undefined || b === undefined
          ? twin
          : `${moved.owner}.${copies.role(src.role, a, b, copy)}`
      }
      const at: EdgeRunAt | undefined =
        t.at === undefined
          ? undefined
          : {
              face: own(t.at.face),
              ...(t.at.ends === undefined
                ? {}
                : { ends: [end(t.at.ends[0]), end(t.at.ends[1])] as const }),
            }
      // DF1134: a mirrored copy's outline has other numbers for the same loops and sides
      const edge = before.find((o) => o.id === t.edgeOf)
      const picked =
        kind === 'loop' && copies !== undefined && edge !== undefined
          ? copies.sides(edge, copy, t)
          : t
      out.push({
        role: copyRole(t.n, copy),
        // before DF1134 a mirrored copy got no bevel along single sides: a part saved then loads
        ...(kind === 'loop' &&
        t.sides.isSome() &&
        copies !== undefined &&
        isMirrored(copies.flip(copy))
          ? { mayLack: true as const }
          : {}),
        operation: chamfer(copy.op.id, on, side, at, picked),
        words: `${words} · copy ${copy.path.map(([, k]) => k).join(' · ')}`,
      })
    }
  }
  return out
}

const STOCK_SIDE_NAMES = ['front', 'right', 'back', 'left'] as const

/** EB3c: the vertical stock corners' names (0–3), and their owned pockets' role words. */
export const STOCK_CORNER_NAMES = ['front-left', 'front-right', 'back-right', 'back-left'] as const
const CORNER_ROLES = ['frontLeft', 'frontRight', 'backRight', 'backLeft'] as const

/** EB3c: the role of a corners target's pocket of corner `k`: `edge2_frontLeft`. */
export const cornerRole = (n: number, k: number): string => `${edgeRole(n)}_${CORNER_ROLES[k]}`

/**
 * EB3c: how far a corner pocket's region reaches into the air beyond the corner (mm): room for an
 * end mill up to Ø 10 mm round the corner (its outer corners rounded by half of it).
 */
export const CORNER_AIR = 10

/** EB3c: the edge break's owned shape of the corner wedge (`<id>_corner`, one for every corner). */
export const cornerShapeId = (featureId: string): string => `${featureId}_corner`

/** The setback of the edge break's corners: its width, a fillet's radius. */
const cornerSize = (e: EdgeBreak): Quantity =>
  e.form === 'fillet' && e.radius !== undefined ? e.radius : e.width

const lengthQ = (mm: Rational, like: Quantity): Quantity =>
  Quantity.create({
    kind: 'length',
    source: like.defaultUnit === 'in' ? `${mm.toNumber() / 25.4}"` : `${mm.toFixed(4)} mm`,
    defaultUnit: like.defaultUnit,
    exact: mm,
    tolerance: None,
  }).unwrap()

const angleQ = (deg: number): Quantity =>
  Quantity.create({
    kind: 'angle',
    source: `${deg}°`,
    defaultUnit: 'deg',
    exact: Rational.int(BigInt(deg)),
    tolerance: None,
  }).unwrap()

/**
 * EB3c: the owned shape of the corner wedge in the corner's own frame (the corner at the origin,
 * its two sides along +u and +v, the air at negative u or v): the wedge (a 45° cut of the setback
 * s, or a fillet's quarter arc of radius s) grown `CORNER_AIR` (A) into the air beyond the corner
 * and run on A along both stock faces, so the pocket's end mill clears the cut or arc to its ends
 * and only grazes the faces past them; its outer corners rounded A/2. Each corner pocket places it
 * turned to its corner. None without a corners target.
 */
function edgeBreakShapes(e: EdgeBreak): AppResult<readonly ShapeDTO[]> {
  if (!e.targets.some((t) => t.corners.isSome())) return Ok([])
  const size = cornerSize(e)
  const s = size.exact
  const A = Rational.int(BigInt(CORNER_AIR))
  const zero = Rational.ZERO
  const q = (x: Rational) => lengthQ(x, size).toDTO()
  const pt = (u: Rational, v: Rational): [QuantityDTO, QuantityDTO] => [q(u), q(v)]
  const far = s.add(A)
  const half = lengthQ(Rational.create(BigInt(CORNER_AIR), 2n).unwrap(), size).toDTO()
  return Ok([
    {
      id: cornerShapeId(e.id),
      name: `${e.name} · corner`,
      owner: e.id,
      items: [
        {
          kind: 'path',
          op: 'add',
          start: pt(far, zero),
          segments: [
            { kind: 'line', to: pt(far, A.neg()) },
            { kind: 'line', to: pt(A.neg(), A.neg()) },
            { kind: 'line', to: pt(A.neg(), far) },
            { kind: 'line', to: pt(zero, far) },
            { kind: 'line', to: pt(zero, s) },
            e.form === 'fillet'
              ? { kind: 'arc', to: pt(s, zero), radius: q(s), cw: false }
              : { kind: 'line', to: pt(s, zero) },
          ],
          closed: true,
          fillets: [0, 1, 2, 3, 4].map((vertex) => ({ vertex, radius: half })),
        },
      ],
    },
  ])
}

/**
 * EB3c: a corners target's owned pockets, one per corner (`cornerRole`): through pockets on the
 * stock top placing the corner shape turned 90° × k with its box's centre at the corner + the
 * turned (s/2, s/2), so its origin lies on the corner. `stockCorner` names the corner for the
 * geometry (a bevel follows the clip). Pure: reads the stock's size.
 */
function cornerPockets(
  e: EdgeBreak,
  t: EdgeBreakTarget,
  before: readonly Operation[],
  stock: Stock,
): ExpandedOperation[] {
  const size = cornerSize(e)
  const table = SurfaceTable.of(before, stock)
  const face = targetFace(t, e.on)
  const below = table
    .get(face)
    .mapOr(stock.thickness.exact, (x) => x.faceZ.add(table.extent(x.direction)))
  const L = stock.length.exact
  const W = stock.width.exact
  const half = size.exact.mul(Rational.create(1n, 2n).unwrap())
  const zero = Rational.ZERO
  // the corner and the box centre's offset from it, turned 90° × k (corner k starts side k)
  const at: readonly [Rational, Rational][] = [
    [zero, zero],
    [L, zero],
    [L, W],
    [zero, W],
  ]
  const turn = (k: number, u: Rational, v: Rational): [Rational, Rational] =>
    k === 0 ? [u, v] : k === 1 ? [v.neg(), u] : k === 2 ? [u.neg(), v.neg()] : [v, u.neg()]
  return [...new Set(t.corners.unwrap())]
    .sort((a, b) => a - b)
    .map((k): ExpandedOperation => {
      const [du, dv] = turn(k, half, half)
      const [cu, cv] = at[k]!
      return {
        role: cornerRole(t.n, k),
        operation: {
          kind: 'pocket',
          on: face,
          shape: {
            kind: 'named',
            center: [lengthQ(cu.add(du), size), lengthQ(cv.add(dv), size)],
            anchor: CENTRE_ANCHOR,
            shapeId: cornerShapeId(e.id),
            rotation: k === 0 ? None : Some(angleQ(90 * k)),
            mirror: false,
          },
          depth: lengthQ(below, size),
          floorRadius: lengthQ(zero, size),
          through: true,
          stockCorner: {
            corner: k,
            size: size.canonical,
            ...(e.form === 'fillet' ? { round: true as const } : {}),
          },
        },
        words: `Stock · ${STOCK_CORNER_NAMES[k]} corner`,
      }
    })
}

/**
 * DF641 (UX audit 2026-12-12 H1): the words a target's owned chamfer adds to the edge break's
 * name, the edge as the Edges list names it, never the role (`edge1`): "Pocket 1 · rim",
 * "Profile 1 · outline · side 2", "Line 1 · groove", "Bolt hole 1 · counterbore", "Stock top ·
 * front, right"; a Clones copy's adds " · copy 3" (`expandEdgeBreak`). Its owned chamfer is then
 * "Fillet 1 · Pocket 1 · rim" in every finding, toast and plan row.
 * Doc: docs/plans/proposal-edge-finishes.md#clones (Roles and names)
 */
export function targetWords(
  t: Pick<EdgeBreakTarget, 'edgeOf' | 'sides'> & Partial<Pick<EdgeBreakTarget, 'corners'>>,
  before: readonly Operation[],
): string {
  // EB3c: "Stock · front-left corner", "Stock · front-left, back-right corners", "Stock · 4 corners"
  if (t.corners?.isSome() === true) {
    const ks = [...t.corners.unwrap()].sort((a, b) => a - b)
    if (ks.length === 4) return 'Stock · 4 corners'
    const names = ks.map((k) => STOCK_CORNER_NAMES[k] ?? `corner ${k + 1}`).join(', ')
    return `Stock · ${names} ${ks.length === 1 ? 'corner' : 'corners'}`
  }
  const sides = t.sides.isSome() ? t.sides.unwrap() : undefined
  if (isStockEdgeId(t.edgeOf))
    return `${stockFaceName(t.edgeOf)} · ${
      sides === undefined || sides.length === 4
        ? 'outline'
        : sides.map((k) => STOCK_SIDE_NAMES[k] ?? `side ${k + 1}`).join(', ')
    }`
  const edge = before.find((o) => o.id === t.edgeOf)
  if (edge === undefined) return t.edgeOf
  const kind = chamferEdgeKind(edge)
  if (kind === 'wall')
    return `${edge.name} · ${edge.kind === 'line' && edge.depth.kind === 'through' ? 'cut-off' : 'groove'}`
  if (kind !== 'loop') return edge.name
  const loop = `${edge.name} · ${
    edge.kind === 'profile' ? (edge.side === 'outside' ? 'outline' : 'opening') : 'rim'
  }`
  if (sides === undefined) return loop
  return `${loop} · ${sides.length === 1 ? `side ${sides[0]! + 1}` : `sides ${sides.map((k) => k + 1).join(', ')}`}`
}

/** "Stock top" for `stock.top` (EB3b messages); the id for anything else. */
export function stockFaceName(id: string): string {
  return id === 'stock.top' ? 'Stock top' : id === 'stock.bottom' ? 'Stock bottom' : id
}

// ── issues and findings ────────────────────────────────────────────────────────────────────

/** Owned chamfer parameter → edge break field (features.md § Validation and DFM). */
function edgeBreakFieldOf(role: string, path: IssuePath, e?: EdgeBreak): IssuePath | undefined {
  const head = String(path[0])
  // EB6: a fillet's sizes are its radius
  if (e?.form === 'fillet' && (head === 'width' || head === 'depth' || head === 'radius'))
    return ['radius']
  if (['width', 'angle', 'cornerLift', 'on', 'levelFrom'].includes(head)) return [head]
  if (head === 'depth') return ['width']
  const n = roleTarget(role)
  const i = e?.targets.findIndex((t) => t.n === n) ?? -1
  if (i < 0) return undefined
  if (head === 'edgeOf' || head === 'loops' || head === 'edgeSide' || head === 'sides')
    return ['targets', i, head]
  // EB3c: a corner pocket's own findings (its tool, its reach) are its corners'
  if (e?.targets[i]?.corners.isSome() === true) return ['targets', i, 'corners']
  return undefined
}

const WHY: Readonly<Record<TargetProblem, string>> = {
  missing: 'it is not an earlier operation',
  notEdge: 'it has no edge to chamfer',
  side: 'pick the side that stays again (a stock outline has sides, no side that stays)',
  face: 'its edge is not on this face',
  round: "a fillet rounds a pocket's, a profile's or a stock face's edge",
  corner: 'vertical corners are cut from Stock top, as a target of their own',
}

/**
 * The edge break's own findings (EBQ4, § Targets and staying valid), `operation` = the feature
 * id: `dfm.edgeBreakEmpty` (info) without targets, `dfm.edgeBreakTarget` for a target that
 * expands to nothing, `dfm.edgeBreakStale` for chosen loops its edge no longer has.
 */
function edgeBreakWarnings(
  e: EdgeBreak,
  ops: readonly Operation[],
  _stock: unknown,
  _units: unknown,
  _shapes: unknown,
  geometry: SpanGeometry,
): readonly DfmWarning[] {
  if (e.targets.length === 0)
    return [
      {
        code: 'dfm.edgeBreakEmpty',
        severity: 'info',
        message: `${e.name} has no edges: pick the edges to break`,
        operation: e.id,
        parameter: 'targets',
        params: { name: e.name },
      },
    ]
  const ownedAt = ops.findIndex((o) => o.owner.isSome() && o.owner.unwrap().featureId === e.id)
  const before = ops.slice(0, ownedAt < 0 ? ops.length : ownedAt)
  const out: DfmWarning[] = []
  e.targets.forEach((t, i) => {
    const edge = ops.find((o) => o.id === t.edgeOf)
    const edgeName = edge?.name ?? stockFaceName(t.edgeOf)
    const problem = targetProblem(t, targetFace(t, e.on), before, e.form)
    if (problem !== undefined) {
      out.push({
        code: 'dfm.edgeBreakTarget',
        severity: 'warning',
        message: `${e.name}: ${edgeName}'s edge is not ${e.form === 'fillet' ? 'rounded' : 'chamfered'}: ${WHY[problem]}`,
        operation: e.id,
        parameter: `targets.${i}`,
        params: { name: e.name, edgeOf: t.edgeOf, edge: edgeName, reason: problem, target: i },
      })
      return
    }
    // EB3c: a corner the finished part cuts off otherwise (an outline profile's offcut, a pocket)
    if (t.corners.isSome()) {
      for (const k of t.corners.unwrap()) {
        const p = geometry.operations.find((o) => o.id === `${e.id}_${cornerRole(t.n, k)}`)
        if (p?.kind !== 'pocket' || p.stockCorner === undefined) continue
        const by = stockPointCutBy(p.stockCorner.cuts ?? [], p.stockCorner.probe)
        if (by === undefined) continue
        const cutter = ops.find((o) => o.id === by)
        const corner = STOCK_CORNER_NAMES[k] ?? `corner ${k + 1}`
        out.push({
          code: 'dfm.edgeBreakStale',
          severity: 'warning',
          message: `${e.name}: Stock top's ${corner} corner is cut away by ${cutter?.name ?? by}`,
          operation: e.id,
          parameter: `targets.${i}.corners`,
          params: {
            name: e.name,
            edgeOf: t.edgeOf,
            edge: 'Stock top',
            corner: k,
            by,
            cutter: cutter?.name ?? by,
            target: i,
          },
        })
      }
      return
    }
    const g = geometry.operations.find((o) => o.id === `${e.id}_${edgeRole(t.n)}`)
    // EB3b: a stock outline whose chosen sides survive nowhere in the finished part (an outline
    // profile cut the part out of it: its edge is in the offcut)
    if (isStockEdgeId(t.edgeOf)) {
      if (g?.kind !== 'chamfer' || !isLoopChamfer(g as ChamferGeometry)) return
      const left = stockEdgeLeft(g as LoopChamferGeometry)
      if (left.length > 0) return
      const by = stockEdgeCutBy(g as LoopChamferGeometry)
      const cutter = by === undefined ? undefined : ops.find((o) => o.id === by)
      out.push({
        code: 'dfm.edgeBreakStale',
        severity: 'warning',
        message: `${e.name}: ${edgeName}'s outline is in the offcut${cutter === undefined ? '' : ` of ${cutter.name}`}`,
        operation: e.id,
        parameter: `targets.${i}`,
        params: {
          name: e.name,
          edgeOf: t.edgeOf,
          edge: edgeName,
          offcut: true,
          ...(cutter === undefined ? {} : { by: cutter.id, cutter: cutter.name }),
          target: i,
        },
      })
      return
    }
    if (t.loops.isNone()) return
    if (g?.kind !== 'chamfer' || !isLoopChamfer(g as ChamferGeometry)) return
    const edgeLoops = regionLoops(loopChamferRegion(g as LoopChamferGeometry))
    const count = edgeLoops.length
    const gone = t.loops.unwrap().filter((k) => k >= count)
    // EB3d: single sides of a loop whose element count changed since they were picked: never
    // re-pointed, the loop is not cut
    const k = t.loops.unwrap()[0] ?? 0
    const now = edgeLoops[k]?.elements.length
    if (
      gone.length === 0 &&
      t.sides.isSome() &&
      t.sideCount.isSome() &&
      now !== t.sideCount.unwrap()
    )
      out.push({
        code: 'dfm.edgeBreakStale',
        severity: 'warning',
        message: `${e.name}: ${edgeName}'s loop has ${now ?? 0} sides now (${t.sideCount.unwrap()} when picked): pick its sides again`,
        operation: e.id,
        parameter: `targets.${i}.sides`,
        params: {
          name: e.name,
          edgeOf: t.edgeOf,
          edge: edgeName,
          sides: [...t.sides.unwrap()],
          sideCount: t.sideCount.unwrap(),
          count: now ?? 0,
          target: i,
        },
      })
    if (gone.length > 0)
      out.push({
        code: 'dfm.edgeBreakStale',
        severity: 'warning',
        message: `${e.name}: ${edgeName} has no loop ${gone.join(', ')} any more (it has ${count})`,
        operation: e.id,
        parameter: `targets.${i}.loops`,
        params: { name: e.name, edgeOf: t.edgeOf, edge: edgeName, loops: gone, count, target: i },
      })
  })
  return out
}

/** The sizes written as expressions, re-evaluated (feature-sync.ts, F3; EB2). */
function reevaluateEdgeBreak(
  e: EdgeBreak,
  at: (q: Quantity, path: string) => AppResult<Quantity>,
): AppResult<EdgeBreak> {
  return collect([
    at(e.width, 'width'),
    at(e.angle, 'angle'),
    ...(e.radius === undefined ? [] : [at(e.radius, 'radius')]),
  ]).map(([width, angle, radius]) => ({
    ...e,
    width: width!,
    angle: angle!,
    ...(radius === undefined ? {} : { radius }),
  }))
}

// ── the kind ───────────────────────────────────────────────────────────────────────────────

export const edgeBreakSpec: FeatureKindSpec<EdgeBreak> = {
  kind: 'edgeBreak',
  idPrefix: 'edgeBreak',
  label: 'Chamfer',
  schema: EdgeBreakDtoSchema,
  fromDTO: edgeBreakFromDTO,
  toDTO: edgeBreakToDTO,
  invariants: edgeBreakInvariants,
  expand: (e: EdgeBreak, ctx: ExpansionContext) =>
    Ok(
      expandEdgeBreak(
        e,
        ctx.before,
        copyContextOf(ctx.features ?? [], ctx.before, ctx.shapes, ctx.region2d),
        ctx.stock,
      ),
    ),
  ownedShapes: edgeBreakShapes,
  shapesOptional: true,
  reevaluate: reevaluateEdgeBreak,
  fieldOf: edgeBreakFieldOf,
  spanWarnings: edgeBreakWarnings,
  mayOwnNone: true,
  follows: true,
}

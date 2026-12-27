/**
 * Operations and parts with `Quantity` values (the DTOs in part.dto.ts, loaded), plus their
 * fields: field kinds, defaults and parameter paths.
 * Doc: docs/modes/design.md#operations-v01, docs/modes/design.md#implementation-task-25,
 * docs/modes/design-v0.2.md#face-targets-generalised-on
 */
import { collect, fail, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import { quantityFromDTO } from '../library/item'
import type { ParseContext } from '../quantity/parse'
import type { Quantity } from '../quantity/quantity'
import type { Rational } from '../quantity/rational'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { Tolerance } from '../quantity/tolerance'
import type { UnitSystem } from '../project/document'
import { BAND_EDGE_VALUES } from './part.dto'
import type {
  AnchorDTO,
  DrillBottomKind,
  FacingDTO,
  GeneralToleranceDTO,
  LinePathItemDTO,
  PointDTO,
  OperationDTO,
  OperationKind,
  PartDTO,
  OperationShapeDTO,
  ProfileSide,
} from './part.dto'
import { shapeFromDTO as namedShapeFromDTO, type NamedShape } from './shape'
import { designToolFromDTO, designToolToDTO, type DesignTool } from './tool'
import { deepEqual } from '../library/snapshot'
import { baseOf, isFrozenRecord } from './frozen-memo'
import { planesFromDTO, type UserPlane } from './plane'
import { reliefsFromDTO, reliefsToDTO, type Reliefs } from './reliefs'
import { oppositeDirection, STOCK_FACE, stockFaceDirection } from '../geometry/face'
import type { EdgeRunAt } from '../geometry/model'
import type { SlopeFlip } from '../geometry/slope'

export type Point = readonly [Quantity, Quantity]

/** Placement anchor: a point of the shape's bounding rectangle in the face frame (anchor.ts). */
export type Anchor = Readonly<AnchorDTO>

/** The default anchor, and the one of every v0.1 record. */
export const CENTRE_ANCHOR: Anchor = Object.freeze({ u: 'centre', v: 'centre' })

/**
 * `center` is the anchor point (`[u, v]` of `anchor`) of the placed bounding box, not
 * necessarily the geometric centre. A rectangle with a rotation and every `named` shape are
 * general shapes, placed through the 2D layer (placement.ts, design-v0.3.md#placing-a-shape-on-a-face).
 */
export type Shape =
  | {
      readonly kind: 'rectangle'
      readonly center: Point
      readonly anchor: Anchor
      readonly length: Quantity
      readonly width: Quantity
      readonly cornerRadius: Quantity
      /**
       * DF120 Round: `cornerRadius` is half the narrowest side, kept so by the commands (absent =
       * off; docs/modes/hole-slots-and-round-corners.md#model).
       */
      readonly round?: true
      /** Counter-clockwise about the anchor point; None = 0 (v0.1). */
      readonly rotation: Option<Quantity>
    }
  | {
      readonly kind: 'circle'
      readonly center: Point
      readonly anchor: Anchor
      readonly diameter: Quantity
    }
  | {
      readonly kind: 'named'
      readonly center: Point
      readonly anchor: Anchor
      /** A shape of the part (`Part.shapes`); a dangling id is `input.malformed` on load. */
      readonly shapeId: string
      /**
       * DF1364, a mark only: shapes drawn with `shapeId` as one, placed by their common box
       * (docs/modes/design-mark.md#several-shapes-df1364).
       */
      readonly moreShapeIds?: readonly string[]
      readonly rotation: Option<Quantity>
      /** Flips the shape frame's x before rotating. */
      readonly mirror: boolean
      /**
       * Uniform scale about the anchor point, before rotation and mirror; absent = 1 (a Line
       * path's E2, a pocket's or profile's D2: docs/modes/design-llm-first.md#placement-scale).
       */
      readonly scale?: number
    }

/** The named shapes a placement draws, the first one first (a mark may have several, DF1364). */
export const namedIds = (s: {
  readonly shapeId: string
  readonly moreShapeIds?: readonly string[] | undefined
}): readonly string[] =>
  s.moreShapeIds === undefined ? [s.shapeId] : [s.shapeId, ...s.moreShapeIds]

/** The rotation of a shape in degrees (0 for circles and absent rotations). */
export const shapeRotation = (s: Shape): number =>
  s.kind === 'circle' ? 0 : s.rotation.mapOr(0, (q) => q.canonical)

/**
 * A general shape goes through the 2D layer (placement.ts): every named shape and a rotated
 * rectangle. Rectangles at rotation 0 and circles keep the v0.1 analytic path (byte-identical
 * geometry inputs, design-v0.3.md#what-a-shape-is).
 */
export const isGeneralShape = (s: Shape): boolean =>
  s.kind === 'named' || (s.kind === 'rectangle' && shapeRotation(s) !== 0)

export interface GeneralTolerance {
  readonly length: Option<Quantity>
  readonly angle: Option<Quantity>
}

interface Common {
  readonly id: string
  readonly name: string
  readonly generalTolerance: GeneralTolerance
  /**
   * Face target: the surface id it starts from (a stock face for a facing or profile). Its
   * direction comes from the surface table; positions are `[u, v]` in its face frame.
   */
  readonly on: string
  /** Tool field (design-v0.2.md § Operation tool); None = auto, nothing chosen yet. */
  readonly tool: Option<DesignTool>
  /** Set by any user choice of the tool; false = auto. */
  readonly toolLocked: boolean
  /**
   * The feature that owns it (v0.4, features.md A1–A5): its geometry is edited only through the
   * feature; None = a plain operation.
   */
  readonly owner: Option<FeatureOwner>
}

/** An owned operation's feature and role; its id is `<featureId>_<role>` (feature.ts). */
export interface FeatureOwner {
  readonly featureId: string
  readonly role: string
}

/** `on` of a facing or profile whose record has none (v0.1). */
export const DEFAULT_STOCK_FACE = 'stock.top'

export interface Facing extends Common {
  readonly kind: 'facing'
  readonly depth: Quantity
  /**
   * DF145: the part of the face it faces; absent = the whole face (records stay unchanged).
   * Doc: docs/modes/design.md#facing-region-hardening-df145
   */
  readonly region?: FacingRegion | undefined
  /**
   * DF280: a sloped floor parallel to this user plane (its id); `depth` is read at the floor's
   * shallowest point. Absent = flat. Doc: docs/modes/sloped-floor.md#model
   */
  readonly slope?: string | undefined
}

/** The stock edges of a face a band runs along (face frame: front = lowest v, left = lowest u). */
export const BAND_EDGES = BAND_EDGE_VALUES
export type BandEdge = (typeof BAND_EDGES)[number]

/**
 * A facing's region (DF145): a band `width` deep from one stock edge across the whole face, or a
 * shape placed as a pocket's (clipped to the face).
 */
export type FacingRegion =
  | { readonly kind: 'band'; readonly edge: BandEdge; readonly width: Quantity }
  | { readonly kind: 'shape'; readonly shape: Shape }
export interface Pocket extends Common {
  readonly kind: 'pocket'
  readonly shape: Shape
  readonly depth: Quantity
  readonly floorRadius: Quantity
  /**
   * A through pocket (patterns P4, a pattern's `through`; since DF116 any pocket's, design.md#pocket): it clears its region down
   * through the opposite stock face (the plan adds `breakthrough`), so no slug is left; `depth`
   * is the material below `on` when the feature expanded (readers that matter read it fresh,
   * `throughPocketDepth`), and its floor is no face target. Absent = blind.
   * Doc: docs/modes/patterns.md#implementation-p4
   */
  readonly through?: boolean | undefined
  /**
   * A pattern's roughing pocket (DF108, set only by a pattern's `roughing`): its tool clears the
   * cells it fits, leaving the finishing allowance, with no finishing ring; the pattern's pocket
   * then cuts only the rest. It removes nothing of its own in the geometry (a subset of the
   * pattern's pocket), its floor is no face target and material bands ignore it. Absent = a pocket.
   * Doc: docs/modes/patterns.md#roughing-df108
   */
  readonly roughing?: boolean | undefined
  /**
   * DF122: a plain pocket's roughing setting: on, it owns the roughing pocket `<id>_roughing`
   * (kept in sync by the design commands, roughing.ts) with these margins; absent = off.
   * Doc: docs/modes/roughing.md#model
   */
  readonly roughingPass?: RoughingMargins | undefined
  /** DF122: a roughing pocket's owner (a plain pocket); a pattern's derives it from its role. */
  readonly roughingOf?: string | undefined
  /** DF122: a roughing pocket's stock to leave (its owner's margins); absent fields = defaults. */
  readonly leave?: RoughingMargins | undefined
  /** DF280: a sloped floor (as a facing's `slope`). Doc: docs/modes/sloped-floor.md#model */
  readonly slope?: string | undefined
  /**
   * DF1194: a Clones instance's slope mirrored in these face axes (its expansion's, never a
   * command's); the hinge it falls from is `slopeHinge` (plane.ts).
   * Doc: docs/modes/clones-mirror.md#slopes-and-the-flip-switch-df1194
   */
  readonly slopeFlip?: SlopeFlip | undefined
  /** Corner reliefs (docs/modes/corner-reliefs.md#model). */
  readonly reliefs?: Reliefs | undefined
  /**
   * EB3c: an edge break's corner pocket: the through pocket that breaks this vertical stock corner
   * (its shape the corner wedge grown into the air). Its rim is no chamfer edge; a stock outline's
   * bevel follows the clipped corner. Set only by an edge break's expansion; absent = a pocket.
   * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb3c
   */
  readonly stockCorner?: StockCorner | undefined
}

/**
 * EB3c: a vertical stock corner an edge break cuts from the top: `corner` 0–3 (front-left,
 * front-right, back-right, back-left in the face frame), `size` the setback along both sides (mm;
 * the chamfer's width or the fillet's radius), `round` a fillet's arc (absent: a 45° cut).
 */
export interface StockCorner {
  readonly corner: number
  readonly size: number
  readonly round?: true | undefined
}

/**
 * DF122: a roughing pass's stock to leave: `wall` radial (absent = the owner's finishing
 * allowance), `floor` axial (absent = 0). Doc: docs/modes/roughing.md#stock-to-leave-wall-and-floor
 */
export interface RoughingMargins {
  readonly wall?: Quantity | undefined
  readonly floor?: Quantity | undefined
}

/** The roughing pocket a plain pocket owns: `pocket1_roughing` (DF122). */
export const roughingOperationId = (ownerId: string): string => `${ownerId}_roughing`

/**
 * The id of the roughing pocket that roughs pocket `op` (DF122: a plain pocket with
 * `roughingPass`; DF108: a pattern's pocket, whose roughing is its feature's `roughing` role),
 * or undefined (no roughing, or not a pocket). The operation itself may not exist (a pattern
 * without roughing).
 */
export function roughingIdOf(op: Operation): string | undefined {
  // DF122 R4: an inside/outside profile's own roughing profile
  if (op.kind === 'profile')
    return op.roughing === true || op.roughingPass === undefined
      ? undefined
      : roughingOperationId(op.id)
  if (op.kind !== 'pocket' || op.roughing === true) return undefined
  // R5: a Clones instance keeps its source's `roughingPass`
  if (op.roughingPass !== undefined) return roughingOperationId(op.id)
  if (op.owner.isNone()) return undefined
  const { featureId, role } = op.owner.unwrap()
  if (role === 'pocket') return `${featureId}_roughing`
  // R5: a Clones instance (role `<n>_<id>`) of a pattern's pocket `<pattern>_pocket` is roughed
  // by the instance of `<pattern>_roughing` (at both Clones levels)
  return /^\d+_.+_pocket$/.test(role) ? op.id.replace(/_pocket$/, '_roughing') : undefined
}

/** The owner id of a roughing pocket (DF122 `roughingOf`, else a pattern's `<feature>_pocket`). */
export function roughingOwnerId(op: Operation): string | undefined {
  if (op.kind === 'profile') return op.roughing === true ? op.roughingOf : undefined
  if (op.kind !== 'pocket' || op.roughing !== true) return undefined
  if (op.roughingOf !== undefined) return op.roughingOf
  if (op.owner.isNone()) return undefined
  const { featureId, role } = op.owner.unwrap()
  return role === 'roughing' ? `${featureId}_pocket` : undefined
}

export interface Drilling extends Common {
  readonly kind: 'drilling'
  readonly center: Point
  readonly diameter: Quantity
  readonly bottom: DrillBottomKind
  /** None for a through hole and for a spot, whose size is its diameter at the surface. */
  readonly depth: Option<Quantity>
  readonly pointAngle: Option<Quantity>
}
/** docs/modes/onion-skin.md#model */
export interface ProfileSkin {
  readonly thickness: Quantity
  /** A skin pass cuts it at the end of the setup; false: the part is freed by hand. */
  readonly pass: boolean
  /** A program pause before the skin pass. */
  readonly pause: boolean
}
export interface Profile extends Common {
  readonly kind: 'profile'
  readonly shape: Shape
  readonly side: ProfileSide
  readonly slotWidth: Quantity
  /** A blind groove's (`on`) or step's (`outside`/`inside`, DF53) depth below `on`; None = through. */
  readonly depth: Option<Quantity>
  readonly tabs: {
    readonly count: Quantity
    readonly width: Quantity
    readonly thickness: Quantity
    /** Distances along the loop from its start point; Some replaces `count` (v0.3). */
    readonly positions: Option<readonly Quantity[]>
  }
  /** Corner reliefs; never with `side: on` (docs/modes/corner-reliefs.md#model). */
  readonly reliefs?: Reliefs | undefined
  /** Onion skin: holds the part instead of `tabs` (docs/modes/onion-skin.md#model). */
  readonly skin?: ProfileSkin | undefined
  /** Machining view only: the cut of profile `skinOf`'s onion skin (plan/passes/skin.ts). */
  readonly skinOf?: string | undefined
  /**
   * DF122 R4: an `inside`/`outside` profile's roughing setting (as a pocket's): on, it owns the
   * roughing profile `<id>_roughing` (roughing.ts). Doc: docs/modes/roughing.md#implementation-r4
   */
  readonly roughingPass?: RoughingMargins | undefined
  /** DF122 R4: a roughing profile (removes nothing of its own; no finishing pass, no tabs). */
  readonly roughing?: true | undefined
  /** DF122 R4: a roughing profile's owner. */
  readonly roughingOf?: string | undefined
  /** DF122 R4: a roughing profile's stock to leave (its owner's margins). */
  readonly leave?: RoughingMargins | undefined
}
/**
 * EB6: the edge a chamfer (or a fillet, `Chamfer.radius`) breaks, one type for both forms
 * (proposal-edge-finishes.md § Fillet): the operation or stock face, narrowed to loops, a
 * groove's wall or a stock outline's sides; on a split piece the source's edge. Eligibility
 * (`chamferEdgeKind`), the toolpath region (outline.ts), bottom edges and tab gaps (E4b), split
 * pieces and the Clones rules read only these fields and `on`.
 * Doc: docs/plans/proposal-edge-finishes.md#fillet
 */
export interface EdgeRef {
  /**
   * Id of the earlier drilling, pocket, profile or Line whose edge it breaks; (EB3b) or a stock
   * face whose outline it breaks.
   */
  readonly edgeOf: string
  /**
   * On a split piece only (edge-chamfers.md E2): the source's edge shape and the piece's cell, in
   * the piece's face frame; the bevel follows that shape within the cell. Written by the split.
   */
  readonly sourceEdge: Option<ChamferSourceEdge>
  /**
   * E4a: the chosen loops of a general edge, indices into its loops (per piece the outer loop,
   * then its islands); None = every loop. Doc: docs/modes/edge-chamfers.md#implementation-e4a
   */
  readonly loops: Option<readonly number[]>
  /**
   * DF147 SL4: along a groove (a Line, a profile `on`), the side that stays (left or right of the
   * path from its start to its end; of a closed loop taken counter-clockwise, left is inside):
   * only that wall is bevelled. Some exactly for a chamfer of such an edge (`chamferEdgeKind`
   * 'wall').
   * Doc: docs/modes/engraved-patterns.md#one-sided-chamfer-along-a-line
   */
  readonly edgeSide: Option<EdgeSide>
  /**
   * EB3b: of a stock face's outline (`edgeOf` a stock face, `chamferEdgeKindOf` 'stock'), the
   * chosen sides, 0–3 = front, right, back, left in the face frame (`STOCK_EDGE_SIDES`); None =
   * the whole outline. EB3d: of a cut loop (`loops` one loop of a pocket's or profile's edge, not a
   * bottom edge), its chosen elements by index from the loop's start point. None for any other
   * edge.
   * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb3b,
   * docs/plans/proposal-edge-finishes.md#implementation-eb3d
   */
  readonly sides: Option<readonly number[]>
  /**
   * EB3d: the cut loop's element count when `sides` were picked; another count now is stale (the
   * loop is not cut, `dfm.edgeBreakStale`). Some exactly with a cut loop's `sides`.
   */
  readonly sideCount: Option<number>
}

/**
 * v0.4: a conical bevel at the mouth of an earlier circular drilling, pocket or inside profile. `on` is always
 * the edge operation's `on` (recalculation keeps it so, surfaces.ts). EB6: with `radius`, a fillet
 * (a round-over) of that edge instead.
 * Doc: docs/modes/design-v0.4.md#chamfer-operation-v04-circular-edges
 */
export interface Chamfer extends Common, EdgeRef {
  readonly kind: 'chamfer'
  /**
   * The chamfer's size (D45): its horizontal leg at the face, from the edge to the chamfer's
   * outer rim (> 0); "1.5 × 45°" is width 1.5 at 90°. Stored rather than the diameter, so the
   * chamfer keeps its width when the edge's diameter changes; diameter = edge Ø + 2 × width
   * (`chamferDiameter`), depth = width / tan(angle / 2).
   */
  readonly width: Quantity
  /** Included angle. */
  readonly angle: Quantity
  /**
   * Some = stepped (F7, the stepped countersink): terraces of at most this height cut by a flat
   * end mill; None = a chamfer mill. Doc: docs/modes/design-v0.4.md#stepped-countersink-f7-d41
   */
  readonly stepdown: Option<Quantity>
  /** E4a: lift the V-bit into the sharp inside corners of a general edge (a mitre). */
  readonly cornerLift: boolean
  /**
   * EB6: present = a **fillet** (a convex round-over of this radius) instead of a bevel: the
   * profile w(z) = R − √(R² − (R − z)²). Its bounding bevel is the record's `width` = R and
   * `angle` = 90° (so depth = R), which every size rule reads unchanged (`filletInvariants`);
   * only general edges (`loop`, a circle pocket's or profile's, a stock outline), never stepped,
   * no corner lift. Written by an edge break of form `fillet`.
   * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb6
   */
  readonly radius?: Quantity
  /**
   * DF668: the surface whose height a general edge's bevel is measured from (an edge break's
   * **On**); absent = the edge's real height, read from the operations before it (edge-height.ts).
   * Doc: docs/modes/edge-chamfers.md#edge-height-df668
   */
  readonly levelFrom?: string
  /**
   * RE3: only the run of its edge on this face, between these two end surfaces.
   * Doc: docs/plans/proposal-real-edges.md#storing-an-edge
   */
  readonly at?: EdgeRunAt
}
/** The side of a path, from its start to its end (DF147 SL4 `edgeSide`). */
export type EdgeSide = 'left' | 'right'
export interface ChamferSourceEdge {
  readonly shape: Shape
  readonly within: { readonly min: Point; readonly max: Point }
}
/** A named shape placed on a face, as a Line's path (the `named` kind of `Shape`). */
export type NamedPlacement = Extract<Shape, { kind: 'named' }>

/**
 * DF147 SL2 (engraved-patterns.md § Simple Line): one inline element in the `on` face's frame, the
 * Line's only path: a straight segment, or an arc from `start` through `through` to `end`.
 */
export type InlineLinePath =
  | { readonly kind: 'segment'; readonly start: Point; readonly end: Point }
  | { readonly kind: 'arc'; readonly start: Point; readonly through: Point; readonly end: Point }

/**
 * A Line's path: a named placement, E2 `scale`d about its anchor point (absent = 1), or (DF147
 * SL2) an inline Straight / Arc.
 */
export type LinePath = NamedPlacement | InlineLinePath

/** True for an inline Straight / Arc path (DF147 SL2). */
export const isInlinePath = (p: LinePath): p is InlineLinePath => p.kind !== 'named'

/** An inline path's points with their parameter keys, in order (`start`, `through`, `end`). */
export function inlinePoints(p: InlineLinePath): [key: 'start' | 'through' | 'end', at: Point][] {
  return p.kind === 'segment'
    ? [
        ['start', p.start],
        ['end', p.end],
      ]
    : [
        ['start', p.start],
        ['through', p.through],
        ['end', p.end],
      ]
}

/** An inline path with every point mapped (a Clones copy, a split piece's frame). */
export function mapInlinePoints(p: InlineLinePath, f: (q: Point) => Point): InlineLinePath {
  return p.kind === 'segment'
    ? { kind: 'segment', start: f(p.start), end: f(p.end) }
    : { kind: 'arc', start: f(p.start), through: f(p.through), end: f(p.end) }
}

/**
 * A Line's depth below `on` (engraved-patterns.md E1, E2): constant, linear from `start` to `end`
 * along each line by arc length, or from the paths' levels (E2: level 0 → `min`, 1 → `max`).
 */
export type LineDepth =
  | { readonly kind: 'constant'; readonly depth: Quantity }
  | { readonly kind: 'ramp'; readonly start: Quantity; readonly end: Quantity }
  | { readonly kind: 'levels'; readonly min: Quantity; readonly max: Quantity }
  /**
   * DF147 SL3 (engraved-patterns.md § Cutting the part out along a line): through the stock, the
   * material below `on` (read fresh, as a through pocket's) plus the plan's `breakthrough`; a flat
   * end mill on one inline Straight / Arc.
   */
  | { readonly kind: 'through' }

/**
 * A Line (engraved-patterns.md EP-A, E1, E2): a groove cut on the centreline of every loop and
 * open path of its placed named shapes, at a depth that may change along the line. No slot width,
 * tabs or cut side; the tool (V-bit by default, ball or flat end mill) gives the groove's width.
 * `blend` (E2, None = 1 mm): a level step is blended over ±`blend` along the line.
 * Doc: docs/modes/engraved-patterns.md#line-operation
 */
export interface Line extends Common {
  readonly kind: 'line'
  readonly paths: readonly LinePath[]
  readonly depth: LineDepth
  /**
   * DF1198: the Line is cut, not engraved: a slot with straight walls, as wide as its flat end
   * mill. Absent = Engrave. A through Line is a Cut with or without it (`isCutLine`).
   * Doc: docs/modes/engraved-patterns.md#line-for-cutting-df1198
   */
  readonly cut?: true
  readonly blend: Option<Quantity>
  /**
   * On a split piece only (engraved-patterns.md § Split pieces): the piece's cell in its face
   * frame, grown by the groove's half width; the resolved lines are cut there. Written by the
   * split, None everywhere else.
   */
  readonly within: Option<{ readonly min: Point; readonly max: Point }>
  /**
   * DF185: the groove's V angle, set only by a layer joint's groove: only a V-bit (chamfer mill)
   * of this angle cuts it (tool fit rule `angle`). Absent = any Line tool.
   * Doc: docs/modes/layer-joints.md#decisions-proposed (LJ-F)
   */
  readonly angle?: Quantity | undefined
  /**
   * DF1198 LC4: what holds the pieces a through Cut along closed paths frees, `count` per loop, as
   * a profile's (rule `lineTabs`). Absent = none.
   */
  readonly tabs?: LineTabs
}

/** A Line's tabs: a profile's, always evenly spaced. */
export interface LineTabs {
  readonly count: Quantity
  readonly width: Quantity
  readonly thickness: Quantity
}

/**
 * A Line's depths for its geometry, canonical mm: at the start and end of each line (equal for a
 * constant depth), or the levels' `{ min, max }` (E2).
 */
export const lineDepths = (
  d: LineDepth,
  through = 0,
): { start: number; end: number } | { min: number; max: number } =>
  d.kind === 'constant'
    ? { start: d.depth.canonical, end: d.depth.canonical }
    : d.kind === 'ramp'
      ? { start: d.start.canonical, end: d.end.canonical }
      : d.kind === 'through'
        ? { start: through, end: through }
        : { min: d.min.canonical, max: d.max.canonical }

/**
 * A Line's deepest depth as entered (mm): with levels, `max` (levels never pass it); a through
 * Line (DF147 SL3) `through`, the material below its face as the caller reads it.
 */
export const lineDeepest = (d: LineDepth, through = 0): number => {
  const v = lineDepths(d, through)
  return 'min' in v ? v.max : Math.max(v.start, v.end)
}

/** A Line cut through the stock (DF147 SL3). */
export const isThroughLine = (op: Operation | undefined): op is Line =>
  op?.kind === 'line' && op.depth.kind === 'through'

/** DF1198: a Line that is cut (its slot as wide as a flat end mill), not engraved. */
export const isCutLine = (op: Operation | undefined): op is Line =>
  op?.kind === 'line' && (op.cut === true || op.depth.kind === 'through')

/** `isCutLine` of a record. */
export const isCutLineDTO = (op: OperationDTO | undefined): boolean =>
  op?.kind === 'line' && (op.cut === true || op.depth === 'through')

/**
 * A mark (DF234 LZ7): a shape drawn on a face by the machine's laser, removing nothing: its
 * outline (or open paths) traced, or (`fill`) its area hatched. No depth and no tool (`tool` stays
 * None); the plan's laser pass sets how the beam draws it.
 * Doc: docs/modes/design-mark.md#model
 */
export interface Mark extends Common {
  readonly kind: 'mark'
  readonly shape: Shape
  readonly fill: boolean
}

/**
 * A surface finish (DF1359): a look given to a flat face, on all of it or on a shape. The face's Z
 * stays; no tool (`tool` stays None): the plan's pass has its own.
 * Doc: docs/modes/surface-finish.md#model
 */
export type FinishLook =
  | { readonly kind: 'perlage' }
  /** DF1360: its grain's angle from the face's X. */
  | { readonly kind: 'brushed'; readonly angle: Quantity }

export interface SurfaceFinish extends Common {
  readonly kind: 'surfaceFinish'
  /** Absent: the whole face. */
  readonly shape?: Shape
  readonly finish: FinishLook
}

/** The kinds that remove nothing the solid shows: a mark, a surface finish. */
export const leavesSolid = (op: { readonly kind: string }): boolean =>
  op.kind === 'mark' || op.kind === 'surfaceFinish'

export type Operation = Facing | Pocket | Drilling | Profile | Chamfer | Line | Mark | SurfaceFinish

/**
 * The diameter of the circular edge a chamfer can bevel (design-v0.4.md rule `chamferEdge`): the
 * mouth of a drilling, a circle pocket or an `inside` profile of a circle (a through opening, X2);
 * undefined for any other operation.
 */
export function circularEdgeDiameter(op: Operation | undefined): Quantity | undefined {
  // a spot's mouth is the cone itself (DF1294)
  if (op?.kind === 'drilling') return op.bottom === 'spot' ? undefined : op.diameter
  if (
    (op?.kind === 'pocket' || (op?.kind === 'profile' && op.side === 'inside')) &&
    op.shape.kind === 'circle'
  )
    return op.shape.diameter
  return undefined
}

/**
 * A pocket's or facing's depth for readers that see a flat floor (mm): 0 when a sloped floor starts
 * above its surface (DF1196, ND2); the slope itself is read from the real depth.
 * Doc: docs/modes/sloped-floor.md#negative-depth-a-slope-that-runs-out-df1196
 */
export const flatDepth = (op: { readonly depth: Quantity }): number =>
  Math.max(0, op.depth.canonical)

/**
 * The edge a chamfer can bevel (design-v0.4.md rule `chamferEdge`, widened by edge-chamfers.md
 * E1/E2): `circle` for the circular mouths of v0.4 (exact cone, `circularEdgeDiameter`), `loop` for
 * the top edge of a pocket of any other shape, or an `inside` or `outside` profile of any other
 * shape (every loop, islands included); undefined for any other operation (facings, `on`
 * profiles, chamfers).
 */
export function chamferEdgeKind(op: Operation | undefined): 'circle' | 'loop' | 'wall' | undefined {
  if (circularEdgeDiameter(op) !== undefined) return 'circle'
  // EB3c: an edge break's corner pocket is no edge (its rim lies in the air)
  if (op?.kind === 'pocket' && op.stockCorner !== undefined) return undefined
  if (op?.kind === 'pocket' || (op?.kind === 'profile' && op.side !== 'on')) return 'loop'
  // DF147 SL4: one wall of a groove (`edgeSide`): a through Line's slot, a Line's groove with a
  // constant or start → end depth along one Straight / Arc, a profile `on`'s groove
  if (isWallEdgeLine(op) || (op?.kind === 'profile' && op.side === 'on')) return 'wall'
  return undefined
}

/**
 * DF147 SL4: a Line a one-sided chamfer can bevel: through, or with a constant or start → end
 * depth, along one inline Straight / Arc (Shape mode and levels: not yet).
 * Doc: docs/modes/engraved-patterns.md#implementation-sl3sl4
 */
export const isWallEdgeLine = (op: Operation | undefined): op is Line =>
  op?.kind === 'line' &&
  op.depth.kind !== 'levels' &&
  op.paths.length === 1 &&
  isInlinePath(op.paths[0]!)

/**
 * The stock face a bottom chamfer (edge-chamfers.md E4b) sits on: the face opposite a **through**
 * `outside` / `inside` profile's own (non-circular: a `loop` edge) stock face; undefined for any
 * other edge (circles, blind pockets, blind profiles, drillings keep the top edge only). Patterns
 * P5: a **through pocket** (a pattern's through cells) has one too. RE3: also a cut that starts on
 * the floor of an earlier one (`ops`: the part's operations), under the stock face that was cut.
 */
export function bottomEdgeFace(
  edge: Operation | undefined,
  ops: readonly Operation[],
): string | undefined {
  const through =
    edge?.kind === 'pocket'
      ? edge.through === true
      : edge?.kind === 'profile' && edge.depth.isNone() && chamferEdgeKind(edge) === 'loop'
  if (edge === undefined || !through) return undefined
  const d = stockFaceDirection(stockFaceUnder(edge.on, ops))
  return d === undefined ? undefined : STOCK_FACE[oppositeDirection(d)]
}

/**
 * DF1271: the stock face an edge break cuts the far edge of a pocket, a profile or a drilling from:
 * the one opposite its own, also of a blind cut, which has that edge where a cut from the other
 * side meets it. Whether it is there only the solid knows (face-edges.ts).
 * Doc: docs/modes/edge-chamfers.md#the-far-edge-of-a-blind-cut-df1271
 */
export function farEdgeFace(
  edge: Operation | undefined,
  ops: readonly Operation[],
): string | undefined {
  const kind = chamferEdgeKind(edge)
  if (edge === undefined || kind === undefined || kind === 'wall') return undefined
  const d = stockFaceDirection(stockFaceUnder(edge.on, ops))
  return d === undefined ? undefined : STOCK_FACE[oppositeDirection(d)]
}

/** RE3: the stock face a floor was cut from, through any floors between; other surfaces as given. */
export function stockFaceUnder(on: string, ops: readonly Operation[]): string {
  let face = on
  // each floor belongs to an earlier operation
  for (let i = 0; i < ops.length && face.endsWith('.floor'); i++) {
    const owner = ops.find((o) => `${o.id}.floor` === face)
    if (owner === undefined) break
    face = owner.on
  }
  return face
}

/** A chamfer of the far edge of its operation, from the opposite face (E4b, DF1271). */
export const isBottomChamfer = (
  op: Chamfer,
  edge: Operation | undefined,
  ops: readonly Operation[],
): boolean => edge !== undefined && op.on !== edge.on && op.on === farEdgeFace(edge, ops)

/**
 * EB3b: the stock faces whose outline a chamfer can break (`edgeOf`): the top and the bottom of a
 * box stock (a side face's horizontal edges from a side setup: later, EB8).
 * Doc: docs/plans/proposal-edge-finishes.md#stock-edges
 */
export const STOCK_EDGE_FACES = ['stock.top', 'stock.bottom'] as const
export type StockEdgeFace = (typeof STOCK_EDGE_FACES)[number]

/** True when `edgeOf` names a stock face's outline (EB3b), not an operation. */
export const isStockEdgeId = (edgeOf: string): edgeOf is StockEdgeFace =>
  (STOCK_EDGE_FACES as readonly string[]).includes(edgeOf)

/**
 * EB3b: the sides of a stock face's outline in the face frame, by index (stable: the stock always
 * has four): the lowest `v`, the highest `u`, the highest `v`, the lowest `u` (`adjacentStockFaces`'
 * order); from the top, front, right, back and left.
 */
export const STOCK_EDGE_SIDES = ['front', 'right', 'back', 'left'] as const

/**
 * `chamferEdgeKind` of a chamfer's `edgeOf` among `ops`, and (EB3b) `stock` for a stock face's
 * outline.
 */
export function chamferEdgeKindOf(
  edgeOf: string,
  ops: readonly Operation[],
): 'circle' | 'loop' | 'wall' | 'stock' | undefined {
  if (isStockEdgeId(edgeOf)) return 'stock'
  return chamferEdgeKind(ops.find((o) => o.id === edgeOf))
}

/**
 * A chamfer along a general edge (edge-chamfers.md E1): its `edgeOf` among `ops` is a `loop` edge,
 * or (DF147 SL4) a through Line's wall, or (EB3b) a stock face's outline: all are contoured along
 * the edge, never plunged.
 */
export const isLoopChamferOp = (op: Chamfer, ops: readonly Operation[]): boolean => {
  const kind = chamferEdgeKindOf(op.edgeOf, ops)
  // EB6: a fillet of a circle pocket's or profile's edge is contoured as a loop (no cone case)
  return (
    kind === 'loop' ||
    kind === 'wall' ||
    kind === 'stock' ||
    (op.radius !== undefined && filletEdge(op.edgeOf, ops))
  )
}

/** EB6: a fillet (round-over), not a bevel. */
export const isFillet = (op: Chamfer): op is Chamfer & { readonly radius: Quantity } =>
  op.radius !== undefined

/**
 * EB6: whether a fillet can round `edgeOf`'s edge among `ops`: a pocket's or an inside / outside
 * profile's (circular ones too, contoured as a loop) or a stock face's outline. Not yet a
 * drilling's mouth or a groove's wall (later).
 * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb6
 */
export function filletEdge(edgeOf: string, ops: readonly Operation[]): boolean {
  if (isStockEdgeId(edgeOf)) return true
  const edge = ops.find((o) => o.id === edgeOf)
  return edge?.kind === 'pocket' || (edge?.kind === 'profile' && edge.side !== 'on')
}

/**
 * A chamfer's diameter in the face plane, mm exact: the edge's Ø + 2 × `width` (D45,
 * design-v0.4.md § Chamfer operation); undefined when the edge is not a circular edge.
 */
export function chamferDiameter(c: Chamfer, edge: Operation | undefined): Rational | undefined {
  const edgeD = circularEdgeDiameter(edge)
  return edgeD?.exact.add(c.width.exact.add(c.width.exact))
}

/**
 * The part frame (PF1, workpiece.ts): size and the front-left corner in the stock (absent =
 * centred). Part zero is its front-left top corner.
 */
export interface PartFrame {
  readonly size: Point
  readonly at?: Point
}

export interface Part {
  readonly id: string
  readonly name: string
  /** Stock snapshot id. */
  readonly stock: string
  /** PF1: absent = the whole stock (positions are the stock's). */
  readonly frame?: PartFrame
  readonly generalTolerance: GeneralTolerance
  readonly operations: readonly Operation[]
  /**
   * The named shapes the operations place, by id (loaded lazily: only shapes an operation
   * references, shapes.md#implementation-k2); absent = none referenced.
   */
  readonly shapes?: ReadonlyMap<string, NamedShape>
  /**
   * User planes (SM-10b, docs/architecture/stock-model.md#the-user-plane-design): face targets
   * tilted from a stock face; absent = none.
   */
  readonly planes?: readonly UserPlane[]
}

/** Id prefix of an operation kind: `facing1`, `pocket1`, `drill1`, `profile1`. */
export const ID_PREFIX: Record<OperationKind, string> = {
  facing: 'facing',
  pocket: 'pocket',
  drilling: 'drill',
  profile: 'profile',
  chamfer: 'chamfer',
  line: 'line',
  mark: 'mark',
  surfaceFinish: 'finish',
}

/** Display name of an operation kind (default `name`, command titles). */
export const KIND_LABEL: Record<OperationKind, string> = {
  facing: 'Facing',
  pocket: 'Pocket',
  drilling: 'Drilling',
  profile: 'Profile',
  chamfer: 'Chamfer',
  line: 'Line',
  mark: 'Mark',
  surfaceFinish: 'Surface finish',
}

// ── fields ────────────────────────────────────────────────────────────────────────────────

export type FieldKind = 'length' | 'angle' | 'scalar'

/** Parse context of a field in a project with this unit system (bare numbers). */
export function fieldContext(kind: FieldKind, units: UnitSystem): ParseContext {
  if (kind === 'angle') return { kind, defaultUnit: 'deg' }
  if (kind === 'scalar') return { kind, defaultUnit: '1' }
  return { kind, defaultUnit: units === 'mm' ? 'mm' : 'in' }
}

/**
 * UXD-02: the tab thickness (mm) a new profile or Line starts with: the default, in stock under
 * 3 mm / 3/32" two thirds of it, rounded down. `extent`: the stock along the cut (mm).
 * Doc: docs/modes/design.md#profile-with-tabs
 */
export function defaultTabThickness(units: UnitSystem, extent: number): number {
  const [size, step] = units === 'inch' ? [25.4 / 16, 25.4 / 128] : [2, 0.1]
  const room = (extent * 2) / 3
  if (room > size - 1e-6) return size
  const n = Math.floor(room / step + 1e-6)
  // stock thinner than a step: unrounded, still less than all of it
  return n < 1 ? Number(room.toPrecision(3)) : units === 'inch' ? n * step : n / 10
}

/** design.md defaults: metric / inch source as entered. */
export const DEFAULTS = {
  facingDepth: { mm: '0.5 mm', inch: '1/64"' },
  cornerRadius: { mm: '3 mm', inch: '1/8"' },
  floorRadius: { mm: '0', inch: '0' },
  slotWidth: { mm: '6 mm', inch: '1/4"' },
  tabWidth: { mm: '6 mm', inch: '1/4"' },
  tabThickness: { mm: '2 mm', inch: '1/16"' },
  skinThickness: { mm: '0.3 mm', inch: '0.012"' },
  reliefClearance: { mm: '0.05 mm', inch: '0.002"' },
  tabCount: { mm: '4', inch: '4' },
  pointAngle: { mm: '118°', inch: '118°' },
  // hole feature (design-v0.4.md#parameters)
  holeDiameter: { mm: '6 mm', inch: '1/4"' },
  headSink: { mm: '0.2 mm', inch: '0.008"' },
  // recessed countersink (hole-slots-and-round-corners.md#recessed-countersink-type): the recess
  // is csDiameter + the ledge wide and this deep by default
  recessLedge: { mm: '1 mm', inch: '0.04"' },
  recessDepth: { mm: '2 mm', inch: '0.08"' },
  // stepped countersink terrace height (design-v0.4.md#stepped-countersink-f7-d41)
  csStepdown: { mm: '1 mm', inch: '1/32"' },
  // hex nut recess (hex-recess.md#parameters): the nut's s + this clearance across flats; the
  // corner radius a 1/16" end mill fits
  nutClearance: { mm: '0.2 mm', inch: '0.008"' },
  hexCornerRadius: { mm: '0.8 mm', inch: '1/32"' },
  // chamfer operation (design-v0.4.md#chamfer-operation-v04-circular-edges): width (D45)
  chamferAngle: { mm: '90°', inch: '90°' },
  chamferWidth: { mm: '0.5 mm', inch: '1/64"' },
  // DF1360: a brushed finish's grain (docs/modes/surface-finish.md#model)
  finishAngle: { mm: '0°', inch: '0°' },
  // EB6: an edge break's fillet radius (proposal-edge-finishes.md § The edge break feature)
  filletRadius: { mm: '1 mm', inch: '1/32"' },
  // layer joint DF185 (docs/modes/layer-joints.md#model)
  jointWidth: { mm: '4 mm', inch: '0.16"' },
  jointAngle: { mm: '90°', inch: '90°' },
  jointFlat: { mm: '1 mm', inch: '0.04"' },
  jointClearance: { mm: '0.2 mm', inch: '0.008"' },
  // patterns P1 (docs/modes/patterns.md#model)
  patternCell: { mm: '8 mm', inch: '5/16"' },
  patternGap: { mm: '2 mm', inch: '1/16"' },
  patternMargin: { mm: '5 mm', inch: '3/16"' },
  patternDepth: { mm: '1 mm', inch: '1/32"' },
  // Line (docs/modes/engraved-patterns.md#line-operation)
  lineDepth: { mm: '0.5 mm', inch: '0.02"' },
  // levels (E2): `{ min, max }` and the blend of a level step
  lineLevelMin: { mm: '0.2 mm', inch: '0.008"' },
  lineLevelMax: { mm: '1 mm', inch: '0.04"' },
  lineBlend: { mm: '1 mm', inch: '0.04"' },
  // engraved pattern (docs/modes/engraved-patterns.md#engraved-pattern-feature)
  engravingMargin: { mm: '3 mm', inch: '1/8"' },
  // text (docs/modes/text.md#parameters)
  textHeight: { mm: '10 mm', inch: '3/8"' },
  textLetterSpacing: { mm: '0 mm', inch: '0"' },
  textLineSpacing: { mm: '1.6', inch: '1.6' },
  textEngraveDepth: { mm: '0.5 mm', inch: '0.02"' },
  textPocketDepth: { mm: '1.5 mm', inch: '1/16"' },
} as const satisfies Record<string, Record<UnitSystem, string>>

/**
 * Every quantity parameter of an operation with its path (as in the command args), e.g.
 * `depth`, `shape.center.0`, `tabs.width`.
 */
export function quantityParams(op: Operation): { path: string; value: Quantity }[] {
  const out: { path: string; value: Quantity }[] = []
  const add = (path: string, value: Quantity) => out.push({ path, value })
  const addOpt = (path: string, o: Option<Quantity>) => {
    if (o.isSome()) add(path, o.unwrap())
  }
  const shape = (s: Shape) => {
    add('shape.center.0', s.center[0])
    add('shape.center.1', s.center[1])
    if (s.kind === 'rectangle') {
      add('shape.length', s.length)
      add('shape.width', s.width)
      add('shape.cornerRadius', s.cornerRadius)
    } else if (s.kind === 'circle') add('shape.diameter', s.diameter)
    if (s.kind !== 'circle') addOpt('shape.rotation', s.rotation)
  }
  switch (op.kind) {
    case 'facing':
      add('depth', op.depth)
      // DF145: a region's shape keeps the pocket's paths (a facing has no other shape)
      if (op.region?.kind === 'band') add('region.band.width', op.region.width)
      else if (op.region?.kind === 'shape') shape(op.region.shape)
      break
    case 'pocket':
      shape(op.shape)
      add('depth', op.depth)
      add('floorRadius', op.floorRadius)
      if (op.reliefs !== undefined) add('reliefs.clearance', op.reliefs.clearance)
      break
    case 'drilling':
      add('center.0', op.center[0])
      add('center.1', op.center[1])
      add('diameter', op.diameter)
      addOpt('depth', op.depth)
      addOpt('pointAngle', op.pointAngle)
      break
    case 'profile':
      shape(op.shape)
      add('slotWidth', op.slotWidth)
      addOpt('depth', op.depth)
      add('tabs.count', op.tabs.count)
      add('tabs.width', op.tabs.width)
      add('tabs.thickness', op.tabs.thickness)
      if (op.tabs.positions.isSome())
        op.tabs.positions.unwrap().forEach((p, i) => add(`tabs.positions.${i}`, p))
      if (op.skin !== undefined) add('skin.thickness', op.skin.thickness)
      if (op.reliefs !== undefined) add('reliefs.clearance', op.reliefs.clearance)
      break
    case 'chamfer':
      add('width', op.width)
      add('angle', op.angle)
      addOpt('stepdown', op.stepdown)
      if (op.radius !== undefined) add('radius', op.radius)
      break
    case 'line':
      op.paths.forEach((p, i) => {
        if (isInlinePath(p)) {
          for (const [k, at] of inlinePoints(p)) {
            add(`paths.${i}.${p.kind}.${k}.0`, at[0])
            add(`paths.${i}.${p.kind}.${k}.1`, at[1])
          }
          return
        }
        add(`paths.${i}.center.0`, p.center[0])
        add(`paths.${i}.center.1`, p.center[1])
        addOpt(`paths.${i}.rotation`, p.rotation)
      })
      if (op.depth.kind === 'constant') add('depth', op.depth.depth)
      else if (op.depth.kind === 'ramp') {
        add('depth.start', op.depth.start)
        add('depth.end', op.depth.end)
      } else if (op.depth.kind === 'levels') {
        add('depth.min', op.depth.min)
        add('depth.max', op.depth.max)
      }
      addOpt('blend', op.blend)
      if (op.tabs !== undefined) {
        add('tabs.count', op.tabs.count)
        add('tabs.width', op.tabs.width)
        add('tabs.thickness', op.tabs.thickness)
      }
      break
    case 'mark':
      shape(op.shape)
      break
    case 'surfaceFinish':
      if (op.shape !== undefined) shape(op.shape)
      if (op.finish.kind === 'brushed') add('finish.angle', op.finish.angle)
      break
  }
  return out
}

/** The operation with the quantity at `path` replaced (paths from `quantityParams`). */
export function withParam(op: Operation, path: string, value: Quantity): Operation {
  const [head, sub] = path.split('.') as [string, string | undefined]
  const point = (p: Point, i: string): Point => (i === '0' ? [value, p[1]] : [p[0], value])
  if (head === 'shape' && 'shape' in op) {
    const rest = path.slice('shape.'.length)
    const s = op.shape
    const shape: Shape = rest.startsWith('center.')
      ? { ...s, center: point(s.center, rest.slice('center.'.length)) }
      : rest === 'rotation'
        ? ({ ...s, rotation: Some(value) } as Shape)
        : ({ ...s, [rest]: value } as Shape)
    return { ...op, shape }
  }
  if (op.kind === 'drilling' && head === 'center')
    return { ...op, center: point(op.center, sub ?? '0') }
  if (op.kind === 'profile' && head === 'tabs' && sub === 'positions') {
    const i = Number(path.split('.')[2])
    const list = [...op.tabs.positions.unwrapOr([])]
    list[i] = value
    return { ...op, tabs: { ...op.tabs, positions: Some(list) } }
  }
  if (op.kind === 'profile' && head === 'tabs' && sub !== undefined)
    return { ...op, tabs: { ...op.tabs, [sub]: value } }
  if (op.kind === 'profile' && path === 'skin.thickness')
    return op.skin === undefined ? op : { ...op, skin: { ...op.skin, thickness: value } }
  if ((op.kind === 'pocket' || op.kind === 'profile') && path === 'reliefs.clearance')
    return op.reliefs === undefined ? op : { ...op, reliefs: { ...op.reliefs, clearance: value } }
  if ((op.kind === 'drilling' || op.kind === 'profile') && head === 'depth')
    return { ...op, depth: Some(value) }
  if (op.kind === 'drilling' && head === 'pointAngle') return { ...op, pointAngle: Some(value) }
  if (op.kind === 'chamfer' && head === 'stepdown') return { ...op, stepdown: Some(value) }
  if (op.kind === 'line') return lineWithParam(op, path, value)
  if (op.kind === 'surfaceFinish' && path === 'finish.angle')
    return { ...op, finish: { kind: 'brushed', angle: value } }
  return { ...op, [head]: value } as Operation
}

/** A Line with the quantity at `path` replaced (`depth`, `depth.start`, `paths.<i>.center.0`, …). */
function lineWithParam(op: Line, path: string, value: Quantity): Line {
  const parts = path.split('.')
  if (parts[0] === 'blend') return { ...op, blend: Some(value) }
  if (parts[0] === 'tabs')
    return op.tabs === undefined ? op : { ...op, tabs: { ...op.tabs, [parts[1]!]: value } }
  if (parts[0] === 'depth') {
    if (parts[1] === undefined) return { ...op, depth: { kind: 'constant', depth: value } }
    if (parts[1] === 'min' || parts[1] === 'max') {
      const d =
        op.depth.kind === 'levels'
          ? op.depth
          : op.depth.kind === 'ramp'
            ? { min: op.depth.start, max: op.depth.end }
            : op.depth.kind === 'through'
              ? { min: value, max: value }
              : { min: op.depth.depth, max: op.depth.depth }
      return {
        ...op,
        depth: { kind: 'levels', min: d.min, max: d.max, [parts[1]]: value } as LineDepth,
      }
    }
    const d =
      op.depth.kind === 'ramp'
        ? op.depth
        : op.depth.kind === 'levels'
          ? { start: op.depth.min, end: op.depth.max }
          : op.depth.kind === 'through'
            ? { start: value, end: value }
            : { start: op.depth.depth, end: op.depth.depth }
    return {
      ...op,
      depth: { kind: 'ramp', start: d.start, end: d.end, [parts[1]]: value } as LineDepth,
    }
  }
  if (parts[0] !== 'paths') return op
  const i = Number(parts[1])
  const paths = op.paths.map((p, k): LinePath => {
    if (k !== i) return p
    if (isInlinePath(p)) {
      const key = parts[3] as 'start' | 'through' | 'end'
      const at = (q: Point): Point => (parts[4] === '0' ? [value, q[1]] : [q[0], value])
      if (p.kind === 'segment')
        return key === 'start' ? { ...p, start: at(p.start) } : { ...p, end: at(p.end) }
      return { ...p, [key]: at(p[key]) }
    }
    if (parts[2] === 'rotation') return { ...p, rotation: Some(value) }
    return { ...p, center: parts[3] === '0' ? [value, p.center[1]] : [p.center[0], value] }
  })
  return { ...op, paths }
}

/**
 * Effective tolerance of a parameter (docs/architecture/quantities.md#tolerance): its explicit
 * tolerance, else the nearest general tolerance of its kind: operation → part (features and the
 * project scope come later). None = no tolerance set anywhere.
 */
export function effectiveTolerance(q: Quantity, op: Operation, part: Part): Option<Tolerance> {
  if (q.tolerance.isSome()) return q.tolerance
  if (q.kind !== 'length' && q.kind !== 'angle') return None
  const kind = q.kind
  const general = [op.generalTolerance[kind], part.generalTolerance[kind]].find((t) => t.isSome())
  if (general === undefined) return None
  const d = general.unwrap().exact
  return Tolerance.create({ notation: 'symmetric', upper: d, lower: d.neg() }).ok()
}

// ── DTO ↔ model ───────────────────────────────────────────────────────────────────────────

const q = (dto: QuantityDTO, ...path: (string | number)[]) => quantityFromDTO(dto, ...path)
const optQ = (
  dto: QuantityDTO | undefined,
  ...path: (string | number)[]
): AppResult<Option<Quantity>> =>
  dto === undefined ? Ok(None) : q(dto, ...path).map((v): Option<Quantity> => Some(v))

/** DF122: a roughing pass's margins (absent fields stay absent). */
export function marginsFromDTO(
  dto: { wall?: QuantityDTO | undefined; floor?: QuantityDTO | undefined },
  ...path: string[]
): AppResult<RoughingMargins> {
  return collect([optQ(dto.wall, ...path, 'wall'), optQ(dto.floor, ...path, 'floor')]).map(
    ([wall, floor]) => ({
      ...(wall!.isSome() ? { wall: wall!.unwrap() } : {}),
      ...(floor!.isSome() ? { floor: floor!.unwrap() } : {}),
    }),
  )
}

export function marginsToDTO(m: RoughingMargins): {
  wall?: QuantityDTO
  floor?: QuantityDTO
} {
  return {
    ...(m.wall === undefined ? {} : { wall: m.wall.toDTO() }),
    ...(m.floor === undefined ? {} : { floor: m.floor.toDTO() }),
  }
}

function pointFromDTO(p: readonly [QuantityDTO, QuantityDTO], ...path: string[]) {
  return collect([q(p[0], ...path, 0), q(p[1], ...path, 1)]).map(([x, y]): Point => [
    x as Quantity,
    y as Quantity,
  ])
}

function shapeFromDTO(s: OperationShapeDTO): AppResult<Shape> {
  const center = pointFromDTO(s.center, 'shape', 'center')
  const anchor: Anchor = s.anchor === undefined ? CENTRE_ANCHOR : { u: s.anchor.u, v: s.anchor.v }
  const rotation: AppResult<Option<Quantity>> =
    s.kind === 'circle' ? Ok(None) : optQ(s.rotation, 'shape', 'rotation')
  if (s.kind === 'named')
    return collect<unknown>([center, rotation]).map(() => ({
      kind: 'named',
      center: center.unwrap(),
      anchor,
      shapeId: s.shapeId,
      ...(s.moreShapeIds === undefined ? {} : { moreShapeIds: s.moreShapeIds }),
      rotation: rotation.unwrap(),
      mirror: s.mirror === true,
      ...(s.scale === undefined ? {} : { scale: s.scale }),
    }))
  if (s.kind === 'circle')
    return collect<unknown>([center, q(s.diameter, 'shape', 'diameter')]).map(() => ({
      kind: 'circle',
      center: center.unwrap(),
      anchor,
      diameter: q(s.diameter).unwrap(),
    }))
  const fields = [
    q(s.length, 'shape', 'length'),
    q(s.width, 'shape', 'width'),
    q(s.cornerRadius, 'shape', 'cornerRadius'),
  ]
  return collect<unknown>([center, rotation, ...fields]).map(() => {
    const [length, width, cornerRadius] = fields.map((f) => f.unwrap())
    return {
      kind: 'rectangle',
      center: center.unwrap(),
      anchor,
      length: length!,
      width: width!,
      cornerRadius: cornerRadius!,
      ...(s.round === true ? { round: true as const } : {}),
      rotation: rotation.unwrap(),
    }
  })
}

export function generalToleranceFromDTO(
  t: GeneralToleranceDTO | undefined,
): AppResult<GeneralTolerance> {
  const length = optQ(t?.length, 'generalTolerance', 'length')
  const angle = optQ(t?.angle, 'generalTolerance', 'angle')
  return collect<unknown>([length, angle]).map(() => ({
    length: length.unwrap(),
    angle: angle.unwrap(),
  }))
}

export function generalToleranceToDTO(t: GeneralTolerance): GeneralToleranceDTO | undefined {
  if (t.length.isNone() && t.angle.isNone()) return undefined
  return {
    ...(t.length.isSome() ? { length: t.length.unwrap().toDTO() } : {}),
    ...(t.angle.isSome() ? { angle: t.angle.unwrap().toDTO() } : {}),
  } as GeneralToleranceDTO
}

const parsedRecords = new WeakMap<object, AppResult<Operation>>()
const recordOfOperation = new WeakMap<Operation, OperationDTO>()

/**
 * Builds the operation from a shape-checked DTO; quantity issues carry parameter paths. Cached
 * per frozen record (frozen-memo.ts, hardening P5): an unchanged operation of a committed document
 * is parsed once, and loads to the same model object every time.
 */
export function operationFromDTO(dto: OperationDTO): AppResult<Operation> {
  const base = baseOf(dto)
  if (!isFrozenRecord(base)) return parseOperation(base)
  const hit = parsedRecords.get(base)
  if (hit !== undefined) return hit
  const r = parseOperation(base)
  parsedRecords.set(base, r)
  // a record that writes back as itself: writing the model back can keep the record
  if (r.isOk() && deepEqual(operationToDTO(r.unwrap()), base))
    recordOfOperation.set(r.unwrap(), base)
  return r
}

/**
 * The frozen record `op` was loaded from, if `operationToDTO(op)` equals it (`writeOperationList`
 * then keeps the record instead of converting and comparing).
 */
export const recordOf = (op: Operation): OperationDTO | undefined => recordOfOperation.get(op)

function parseOperation(dto: OperationDTO): AppResult<Operation> {
  const tol = generalToleranceFromDTO(dto.generalTolerance)
  if (tol.isErr()) return tol
  const tool =
    dto.tool === undefined
      ? Ok<Option<DesignTool>>(None)
      : designToolFromDTO(dto.tool)
          .map((t): Option<DesignTool> => Some(t))
          .mapErr((e) => e.prefixIssues('tool'))
  if (tool.isErr()) return tool
  if ((dto.featureId === undefined) !== (dto.featureRole === undefined))
    return fail('input.malformed', `${dto.id}: featureId and featureRole go together`, {
      issues: [
        {
          path: [dto.featureId === undefined ? 'featureId' : 'featureRole'],
          rule: 'featureOwner',
          message: 'an owned operation has both featureId and featureRole',
        },
      ],
    })
  const base = {
    id: dto.id,
    name: dto.name,
    generalTolerance: tol.unwrap(),
    tool: tool.unwrap(),
    toolLocked: dto.toolLocked === true,
    owner:
      dto.featureId === undefined || dto.featureRole === undefined
        ? None
        : Some<FeatureOwner>({ featureId: dto.featureId, role: dto.featureRole }),
  }
  switch (dto.kind) {
    case 'facing': {
      const region = facingRegionFromDTO(dto.region)
      return collect<unknown>([q(dto.depth, 'depth'), region]).map(() => ({
        ...base,
        kind: 'facing',
        on: dto.on ?? DEFAULT_STOCK_FACE,
        depth: q(dto.depth).unwrap(),
        ...(region.unwrap() === undefined ? {} : { region: region.unwrap() }),
        ...(dto.slope === undefined ? {} : { slope: dto.slope }),
      }))
    }
    case 'pocket': {
      const shape = shapeFromDTO(dto.shape)
      const depth = q(dto.depth, 'depth')
      const floorRadius = q(dto.floorRadius, 'floorRadius')
      const pass = dto.roughingPass && marginsFromDTO(dto.roughingPass, 'roughingPass')
      const leave = dto.leave && marginsFromDTO(dto.leave, 'leave')
      const reliefs = dto.reliefs && reliefsFromDTO(dto.reliefs)
      return collect<unknown>([
        shape,
        depth,
        floorRadius,
        ...(pass === undefined ? [] : [pass]),
        ...(leave === undefined ? [] : [leave]),
        ...(reliefs === undefined ? [] : [reliefs]),
      ]).map(() => ({
        ...base,
        kind: 'pocket',
        on: dto.on,
        shape: shape.unwrap(),
        depth: depth.unwrap(),
        floorRadius: floorRadius.unwrap(),
        ...(dto.through === true ? { through: true } : {}),
        ...(dto.roughing === true ? { roughing: true } : {}),
        ...(dto.roughingOf === undefined ? {} : { roughingOf: dto.roughingOf }),
        ...(pass === undefined ? {} : { roughingPass: pass.unwrap() }),
        ...(leave === undefined ? {} : { leave: leave.unwrap() }),
        ...(reliefs === undefined ? {} : { reliefs: reliefs.unwrap() }),
        ...(dto.slope === undefined ? {} : { slope: dto.slope }),
        ...(dto.slopeFlip === undefined ? {} : { slopeFlip: dto.slopeFlip }),
        ...(dto.stockCorner === undefined ? {} : { stockCorner: { ...dto.stockCorner } }),
      }))
    }
    case 'drilling': {
      const center = pointFromDTO(dto.center, 'center')
      const diameter = q(dto.diameter, 'diameter')
      const depth = optQ(dto.depth, 'depth')
      const pointAngle = optQ(dto.pointAngle, 'pointAngle')
      return collect<unknown>([center, diameter, depth, pointAngle]).map(() => ({
        ...base,
        kind: 'drilling',
        on: dto.on,
        center: center.unwrap(),
        diameter: diameter.unwrap(),
        bottom: dto.bottom,
        depth: depth.unwrap(),
        pointAngle: pointAngle.unwrap(),
      }))
    }
    case 'profile': {
      const shape = shapeFromDTO(dto.shape)
      const slotWidth = q(dto.slotWidth, 'slotWidth')
      const count = q(dto.tabs.count, 'tabs', 'count')
      const width = q(dto.tabs.width, 'tabs', 'width')
      const thickness = q(dto.tabs.thickness, 'tabs', 'thickness')
      const depth = optQ(dto.depth, 'depth')
      const given = dto.tabs.positions
      const positions =
        given === undefined
          ? Ok<Option<readonly Quantity[]>>(None)
          : collect(given.map((p, i) => q(p, 'tabs', 'positions', i))).map(
              (l): Option<readonly Quantity[]> => Some(l),
            )
      const pass = dto.roughingPass && marginsFromDTO(dto.roughingPass, 'roughingPass')
      const leave = dto.leave && marginsFromDTO(dto.leave, 'leave')
      const reliefs = dto.reliefs && reliefsFromDTO(dto.reliefs)
      const skin = dto.skin && q(dto.skin.thickness, 'skin', 'thickness')
      return collect<unknown>([
        shape,
        slotWidth,
        depth,
        ...(skin === undefined ? [] : [skin]),
        count,
        width,
        thickness,
        positions,
        ...(pass === undefined ? [] : [pass]),
        ...(leave === undefined ? [] : [leave]),
        ...(reliefs === undefined ? [] : [reliefs]),
      ]).map(() => ({
        ...base,
        kind: 'profile',
        on: dto.on ?? DEFAULT_STOCK_FACE,
        shape: shape.unwrap(),
        side: dto.side,
        slotWidth: slotWidth.unwrap(),
        depth: depth.unwrap(),
        tabs: {
          count: count.unwrap(),
          width: width.unwrap(),
          thickness: thickness.unwrap(),
          positions: positions.unwrap(),
        },
        ...(dto.skin === undefined || skin === undefined
          ? {}
          : {
              skin: { thickness: skin.unwrap(), pass: dto.skin.pass, pause: dto.skin.pause },
            }),
        ...(dto.skinOf === undefined ? {} : { skinOf: dto.skinOf }),
        ...(pass === undefined ? {} : { roughingPass: pass.unwrap() }),
        ...(dto.roughing === true ? { roughing: true as const } : {}),
        ...(dto.roughingOf === undefined ? {} : { roughingOf: dto.roughingOf }),
        ...(leave === undefined ? {} : { leave: leave.unwrap() }),
        ...(reliefs === undefined ? {} : { reliefs: reliefs.unwrap() }),
      }))
    }
    case 'chamfer': {
      const width = q(dto.width, 'width')
      const angle = q(dto.angle, 'angle')
      const stepdown = dto.stepdown === undefined ? Ok(undefined) : q(dto.stepdown, 'stepdown')
      const se = dto.sourceEdge
      const sourceEdge: AppResult<Option<ChamferSourceEdge>> =
        se === undefined
          ? Ok(None)
          : collect<unknown>([
              shapeFromDTO(se.shape),
              pointFromDTO(se.within.min, 'sourceEdge', 'within', 'min'),
              pointFromDTO(se.within.max, 'sourceEdge', 'within', 'max'),
            ]).map(([shape, min, max]) =>
              Some({ shape: shape as Shape, within: { min: min as Point, max: max as Point } }),
            )
      const radius = dto.radius === undefined ? Ok(undefined) : q(dto.radius, 'radius')
      return collect<unknown>([width, angle, stepdown, sourceEdge, radius]).map(
        ([w, a, s, e, r]) => ({
          ...base,
          kind: 'chamfer',
          on: dto.on,
          edgeOf: dto.edgeOf,
          width: w as Quantity,
          angle: a as Quantity,
          stepdown: s === undefined ? None : Some(s as Quantity),
          sourceEdge: e as Option<ChamferSourceEdge>,
          loops: dto.loops === undefined ? None : Some([...dto.loops]),
          cornerLift: dto.cornerLift === true,
          edgeSide: dto.edgeSide === undefined ? None : Some(dto.edgeSide),
          sides: dto.sides === undefined ? None : Some([...dto.sides]),
          sideCount: dto.sideCount === undefined ? None : Some(dto.sideCount),
          ...(r === undefined ? {} : { radius: r as Quantity }),
          ...(dto.levelFrom === undefined ? {} : { levelFrom: dto.levelFrom }),
          ...(dto.at === undefined
            ? {}
            : {
                at: {
                  face: dto.at.face,
                  ...(dto.at.ends === undefined ? {} : { ends: dto.at.ends }),
                },
              }),
        }),
      )
    }
    case 'line': {
      const paths = collect(
        dto.paths.map((p, i): AppResult<LinePath> => {
          const at = (x: readonly [QuantityDTO, QuantityDTO], kind: string, key: string) =>
            pointFromDTO(x, 'paths', String(i), kind, key)
          if ('segment' in p)
            return collect([
              at(p.segment.start, 'segment', 'start'),
              at(p.segment.end, 'segment', 'end'),
            ]).map(([start, end]): LinePath => ({ kind: 'segment', start: start!, end: end! }))
          if ('arc' in p)
            return collect([
              at(p.arc.start, 'arc', 'start'),
              at(p.arc.through, 'arc', 'through'),
              at(p.arc.end, 'arc', 'end'),
            ]).map(([start, through, end]): LinePath => ({
              kind: 'arc',
              start: start!,
              through: through!,
              end: end!,
            }))
          return shapeFromDTO(p)
            .map((s): LinePath => s as NamedPlacement)
            .mapErr((e) => e.prefixIssues('paths', i))
        }),
      )
      const d = dto.depth
      const depth: AppResult<LineDepth> =
        d === 'through'
          ? Ok({ kind: 'through' })
          : typeof d === 'object' && 'start' in d
            ? collect([q(d.start, 'depth', 'start'), q(d.end, 'depth', 'end')]).map(
                ([start, end]): LineDepth => ({ kind: 'ramp', start: start!, end: end! }),
              )
            : typeof d === 'object' && 'min' in d
              ? collect([q(d.min, 'depth', 'min'), q(d.max, 'depth', 'max')]).map(
                  ([min, max]): LineDepth => ({ kind: 'levels', min: min!, max: max! }),
                )
              : q(d, 'depth').map((v): LineDepth => ({ kind: 'constant', depth: v }))
      const blend = optQ(dto.blend, 'blend')
      const w = dto.within
      const within: AppResult<Option<{ min: Point; max: Point }>> =
        w === undefined
          ? Ok(None)
          : collect([
              pointFromDTO(w.min, 'within', 'min'),
              pointFromDTO(w.max, 'within', 'max'),
            ]).map(([min, max]) => Some({ min: min!, max: max! }))
      const angle = optQ(dto.angle, 'angle')
      const held = dto.tabs
      const tabs: AppResult<LineTabs | undefined> =
        held === undefined
          ? Ok(undefined)
          : collect([
              q(held.count, 'tabs', 'count'),
              q(held.width, 'tabs', 'width'),
              q(held.thickness, 'tabs', 'thickness'),
            ]).map(([count, width, thickness]) => ({
              count: count!,
              width: width!,
              thickness: thickness!,
            }))
      return collect<unknown>([paths, depth, blend, within, angle, tabs]).map(() => ({
        ...base,
        kind: 'line',
        on: dto.on,
        paths: paths.unwrap(),
        depth: depth.unwrap(),
        ...(dto.cut === true ? { cut: true as const } : {}),
        blend: blend.unwrap(),
        within: within.unwrap(),
        ...(angle.unwrap().isSome() ? { angle: angle.unwrap().unwrap() } : {}),
        ...(tabs.unwrap() === undefined ? {} : { tabs: tabs.unwrap()! }),
      }))
    }
    case 'mark':
      return shapeFromDTO(dto.shape).map((shape) => ({
        ...base,
        kind: 'mark',
        on: dto.on,
        shape,
        fill: dto.fill === true,
      }))
    case 'surfaceFinish': {
      const look: AppResult<FinishLook> =
        dto.finish.kind === 'brushed'
          ? q(dto.finish.angle, 'finish', 'angle').map((angle) => ({ kind: 'brushed', angle }))
          : Ok(dto.finish)
      return look.andThen((finish): AppResult<SurfaceFinish> => {
        const op = { ...base, kind: 'surfaceFinish' as const, on: dto.on, finish }
        return dto.shape === undefined
          ? Ok(op)
          : shapeFromDTO(dto.shape).map((shape) => ({ ...op, shape }))
      })
    }
  }
}

/** A Line path's record: a named placement as a shape's, an inline element as `{ segment }` / `{ arc }`. */
function linePathToDTO(p: LinePath): LinePathItemDTO {
  if (!isInlinePath(p)) return shapeToDTO(p) as LinePathItemDTO
  const pt = (q: Point) => [q[0].toDTO(), q[1].toDTO()] as PointDTO
  return p.kind === 'segment'
    ? { segment: { start: pt(p.start), end: pt(p.end) } }
    : { arc: { start: pt(p.start), through: pt(p.through), end: pt(p.end) } }
}

/** DF145: a facing's stored region (`band` or `shape`), absent = the whole face. */
function facingRegionFromDTO(r: FacingDTO['region']): AppResult<FacingRegion | undefined> {
  if (r === undefined) return Ok(undefined)
  if ('band' in r)
    return q(r.band.width, 'region', 'band', 'width').map((width) => ({
      kind: 'band',
      edge: r.band.edge,
      width,
    }))
  return shapeFromDTO(r.shape).map((shape) => ({ kind: 'shape', shape }))
}

function facingRegionToDTO(r: FacingRegion): NonNullable<FacingDTO['region']> {
  return r.kind === 'band'
    ? ({ band: { edge: r.edge, width: r.width.toDTO() } } as NonNullable<FacingDTO['region']>)
    : { shape: shapeToDTO(r.shape) }
}

function shapeToDTO(s: Shape): OperationShapeDTO {
  const center = [s.center[0].toDTO(), s.center[1].toDTO()]
  // left out at the centre, so v0.1 records stay byte-identical
  const anchor =
    s.anchor.u === 'centre' && s.anchor.v === 'centre'
      ? {}
      : { anchor: { u: s.anchor.u, v: s.anchor.v } }
  // left out when absent, so v0.1 records stay byte-identical
  const rotation =
    s.kind !== 'circle' && s.rotation.isSome() ? { rotation: s.rotation.unwrap().toDTO() } : {}
  if (s.kind === 'named')
    return {
      kind: 'named',
      shapeId: s.shapeId,
      ...(s.moreShapeIds === undefined ? {} : { moreShapeIds: [...s.moreShapeIds] }),
      center,
      ...anchor,
      ...rotation,
      ...(s.mirror ? { mirror: true } : {}),
      // left out when absent, so records without a scale stay byte-identical
      ...(s.scale === undefined ? {} : { scale: s.scale }),
    } as OperationShapeDTO
  return (
    s.kind === 'circle'
      ? { kind: 'circle', center, ...anchor, diameter: s.diameter.toDTO() }
      : {
          kind: 'rectangle',
          center,
          ...anchor,
          length: s.length.toDTO(),
          width: s.width.toDTO(),
          cornerRadius: s.cornerRadius.toDTO(),
          // DF120: left out when off, so records without Round stay byte-identical
          ...(s.round === true ? { round: true } : {}),
          ...rotation,
        }
  ) as OperationShapeDTO
}

/** A facing's or profile's `on`, left out when it is the default (records stay as in v0.1). */
const stockFaceOn = (op: Operation) => (op.on === DEFAULT_STOCK_FACE ? {} : { on: op.on })

/** Quantity kinds are guaranteed by the parameter's field, so the kind-specific DTO type holds. */
export function operationToDTO(op: Operation): OperationDTO {
  const tol = generalToleranceToDTO(op.generalTolerance)
  const base = {
    id: op.id,
    name: op.name,
    ...(tol === undefined ? {} : { generalTolerance: tol }),
    // left out while auto with nothing chosen, so v0.1 records stay byte-identical
    ...(op.tool.isSome() ? { tool: designToolToDTO(op.tool.unwrap()) } : {}),
    ...(op.toolLocked ? { toolLocked: true as const } : {}),
    // left out on plain operations, so earlier records stay byte-identical
    ...(op.owner.isSome()
      ? { featureId: op.owner.unwrap().featureId, featureRole: op.owner.unwrap().role }
      : {}),
  }
  switch (op.kind) {
    case 'facing':
      return {
        kind: 'facing',
        ...base,
        ...stockFaceOn(op),
        depth: op.depth.toDTO(),
        // DF145: left out for the whole face, so earlier records stay byte-identical
        ...(op.region === undefined ? {} : { region: facingRegionToDTO(op.region) }),
        // DF280: left out when flat
        ...(op.slope === undefined ? {} : { slope: op.slope }),
      } as OperationDTO
    case 'pocket':
      return {
        kind: 'pocket',
        ...base,
        on: op.on,
        shape: shapeToDTO(op.shape),
        depth: op.depth.toDTO(),
        floorRadius: op.floorRadius.toDTO(),
        ...(op.through === true ? { through: true } : {}),
        ...(op.roughing === true ? { roughing: true } : {}),
        ...(op.roughingPass === undefined ? {} : { roughingPass: marginsToDTO(op.roughingPass) }),
        ...(op.roughingOf === undefined ? {} : { roughingOf: op.roughingOf }),
        ...(op.leave === undefined ? {} : { leave: marginsToDTO(op.leave) }),
        ...(op.reliefs === undefined ? {} : { reliefs: reliefsToDTO(op.reliefs) }),
        ...(op.slope === undefined ? {} : { slope: op.slope }),
        ...(op.slopeFlip === undefined ? {} : { slopeFlip: op.slopeFlip }),
        ...(op.stockCorner === undefined ? {} : { stockCorner: { ...op.stockCorner } }),
      } as OperationDTO
    case 'drilling':
      return {
        kind: 'drilling',
        ...base,
        on: op.on,
        center: [op.center[0].toDTO(), op.center[1].toDTO()],
        diameter: op.diameter.toDTO(),
        bottom: op.bottom,
        ...(op.depth.isSome() ? { depth: op.depth.unwrap().toDTO() } : {}),
        ...(op.pointAngle.isSome() ? { pointAngle: op.pointAngle.unwrap().toDTO() } : {}),
      } as OperationDTO
    case 'profile':
      return {
        kind: 'profile',
        ...base,
        ...stockFaceOn(op),
        shape: shapeToDTO(op.shape),
        side: op.side,
        slotWidth: op.slotWidth.toDTO(),
        ...(op.depth.isSome() ? { depth: op.depth.unwrap().toDTO() } : {}),
        tabs: {
          count: op.tabs.count.toDTO(),
          width: op.tabs.width.toDTO(),
          thickness: op.tabs.thickness.toDTO(),
          ...(op.tabs.positions.isSome()
            ? { positions: op.tabs.positions.unwrap().map((p) => p.toDTO()) }
            : {}),
        },
        ...(op.skin === undefined
          ? {}
          : {
              skin: {
                thickness: op.skin.thickness.toDTO(),
                pass: op.skin.pass,
                pause: op.skin.pause,
              },
            }),
        ...(op.skinOf === undefined ? {} : { skinOf: op.skinOf }),
        ...(op.roughingPass === undefined ? {} : { roughingPass: marginsToDTO(op.roughingPass) }),
        ...(op.roughing === true ? { roughing: true } : {}),
        ...(op.roughingOf === undefined ? {} : { roughingOf: op.roughingOf }),
        ...(op.leave === undefined ? {} : { leave: marginsToDTO(op.leave) }),
        ...(op.reliefs === undefined ? {} : { reliefs: reliefsToDTO(op.reliefs) }),
      } as OperationDTO
    case 'chamfer':
      return {
        kind: 'chamfer',
        ...base,
        on: op.on,
        edgeOf: op.edgeOf,
        width: op.width.toDTO(),
        angle: op.angle.toDTO(),
        ...(op.stepdown.isSome() ? { stepdown: op.stepdown.unwrap().toDTO() } : {}),
        ...(op.sourceEdge.isSome()
          ? {
              sourceEdge: {
                shape: shapeToDTO(op.sourceEdge.unwrap().shape),
                within: {
                  min: op.sourceEdge.unwrap().within.min.map((x) => x.toDTO()),
                  max: op.sourceEdge.unwrap().within.max.map((x) => x.toDTO()),
                },
              },
            }
          : {}),
        ...(op.loops.isSome() ? { loops: [...op.loops.unwrap()] } : {}),
        ...(op.cornerLift ? { cornerLift: true } : {}),
        ...(op.edgeSide.isSome() ? { edgeSide: op.edgeSide.unwrap() } : {}),
        ...(op.sides.isSome() ? { sides: [...op.sides.unwrap()] } : {}),
        ...(op.sideCount.isSome() ? { sideCount: op.sideCount.unwrap() } : {}),
        ...(op.radius === undefined ? {} : { radius: op.radius.toDTO() }),
        ...(op.levelFrom === undefined ? {} : { levelFrom: op.levelFrom }),
        ...(op.at === undefined ? {} : { at: op.at }),
      } as OperationDTO
    case 'line':
      return {
        kind: 'line',
        ...base,
        on: op.on,
        paths: op.paths.map((p) => linePathToDTO(p)),
        depth:
          op.depth.kind === 'constant'
            ? op.depth.depth.toDTO()
            : op.depth.kind === 'ramp'
              ? { start: op.depth.start.toDTO(), end: op.depth.end.toDTO() }
              : op.depth.kind === 'through'
                ? 'through'
                : { min: op.depth.min.toDTO(), max: op.depth.max.toDTO() },
        ...(op.cut === true ? { cut: true } : {}),
        ...(op.blend.isSome() ? { blend: op.blend.unwrap().toDTO() } : {}),
        ...(op.angle !== undefined ? { angle: op.angle.toDTO() } : {}),
        ...(op.tabs === undefined
          ? {}
          : {
              tabs: {
                count: op.tabs.count.toDTO(),
                width: op.tabs.width.toDTO(),
                thickness: op.tabs.thickness.toDTO(),
              },
            }),
        ...(op.within.isSome()
          ? {
              within: {
                min: op.within.unwrap().min.map((x) => x.toDTO()),
                max: op.within.unwrap().max.map((x) => x.toDTO()),
              },
            }
          : {}),
      } as OperationDTO
    case 'mark':
      return {
        kind: 'mark',
        ...base,
        on: op.on,
        shape: shapeToDTO(op.shape),
        ...(op.fill ? { fill: true } : {}),
      } as OperationDTO
    case 'surfaceFinish':
      return {
        kind: 'surfaceFinish',
        ...base,
        on: op.on,
        ...(op.shape === undefined ? {} : { shape: shapeToDTO(op.shape) }),
        finish:
          op.finish.kind === 'brushed'
            ? { kind: 'brushed', angle: op.finish.angle.toDTO() }
            : op.finish,
      } as OperationDTO
  }
}

export function partFromDTO(dto: PartDTO): AppResult<Part> {
  const tol = generalToleranceFromDTO(dto.generalTolerance)
  const ops = collect(
    dto.operations.map((o, i) =>
      operationFromDTO(o).mapErr((e) => e.prefixIssues('operations', i)),
    ),
  )
  const shapes = referencedShapes(dto)
  const planes = planesFromDTO(dto.planes)
  const frame = frameFromDTO(dto.frame)
  return collect<unknown>([tol, ops, shapes, planes, frame]).map(() => ({
    id: dto.id,
    name: dto.name,
    stock: dto.stock,
    ...(frame.unwrap() === undefined ? {} : { frame: frame.unwrap()! }),
    generalTolerance: tol.unwrap(),
    operations: ops.unwrap(),
    ...(shapes.unwrap().size === 0 ? {} : { shapes: shapes.unwrap() }),
    ...(planes.unwrap().length === 0 ? {} : { planes: planes.unwrap() }),
  }))
}

/** PF1: the stored frame as quantities; undefined when there is none. */
export function frameFromDTO(dto: PartDTO['frame']): AppResult<PartFrame | undefined> {
  if (dto === undefined) return Ok(undefined)
  const size = pointFromDTO(dto.size, 'frame', 'size')
  const at: AppResult<Point | undefined> =
    dto.at === undefined ? Ok(undefined) : pointFromDTO(dto.at, 'frame', 'at')
  return collect<unknown>([size, at]).map(() => ({
    size: size.unwrap(),
    ...(at.unwrap() === undefined ? {} : { at: at.unwrap()! }),
  }))
}

/**
 * Where each shape is in the part's record, read once and only when asked: a mark may place
 * hundreds (DF1364), each looked up through a command's draft.
 */
function shapeIndex(dto: Pick<PartDTO, 'shapes'>): () => ReadonlyMap<string, number> {
  let index: Map<string, number> | undefined
  return () => (index ??= new Map((dto.shapes ?? []).map((s, k) => [s.id, k])))
}

/**
 * The named shapes the part's operations reference, loaded (design-v0.3.md#persistence): a
 * `named` shape whose `shapeId` does not exist makes the part `input.malformed` (corruption,
 * never repaired). Shapes nothing references are not loaded (shapes.md#implementation-k2).
 */
function referencedShapes(dto: PartDTO): AppResult<ReadonlyMap<string, NamedShape>> {
  const out = new Map<string, NamedShape>()
  const at = shapeIndex(dto)
  const results: AppResult<unknown>[] = []
  dto.operations.forEach((op, i) => {
    for (const { id, path } of placedShapeIds(op)) {
      if (out.has(id)) continue
      const k = at().get(id) ?? -1
      if (k < 0) {
        results.push(
          fail('input.malformed', `${op.id} places shape ${id}, which the part does not have`, {
            issues: [
              {
                path: ['operations', i, ...path],
                rule: 'unknownShape',
                message: 'no such shape in the part',
              },
            ],
            data: { operationId: op.id, shapeId: id },
          }),
        )
        continue
      }
      const s = namedShapeFromDTO(dto.shapes![k]!).mapErr((e) => e.prefixIssues('shapes', k))
      results.push(s)
      if (s.isOk()) out.set(id, s.unwrap())
    }
  })
  results.push(patternCells(out, dto))
  return collect(results).map(() => out)
}

/**
 * The named shapes the loaded shapes refer to, added to `out`: an offset item's source, an owned
 * pattern's cell (patterns P1), boundary and lower pattern, an engraving's motif and boundary; a
 * shape that does not exist is `input.malformed` (`unknownShape`). Re-anchoring an operation on
 * a named shape uses it too (commands.ts, X2).
 */
export function patternCells(
  out: Map<string, NamedShape>,
  dto: Pick<PartDTO, 'shapes'>,
): AppResult<void> {
  // a worklist: a stacked pattern's lower pattern (P4) brings its own cell and boundary
  const queue = [...out.values()]
  for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
    const p = s.pattern
    const e = s.engraving
    // the cell, (patterns P2) the boundary shape and (P4) the pattern below; an engraving's
    // motif shapes and boundary (engraved-patterns.md E3)
    const refs: [string, string][] = []
    // a named shape's offset sources (design-llm-first.md § Offset item), at items.<n>.shapeId
    s.items.forEach((item, n) => {
      if (item.kind === 'offset') refs.push([`items.${n}`, item.shapeId])
    })
    if (p !== undefined) {
      if ('shapeId' in p.cell) refs.push(['cell', p.cell.shapeId])
      if (p.area !== undefined) refs.push(['area', p.area.shapeId])
      if (p.floor !== undefined) refs.push(['floor', p.floor])
    }
    if (e !== undefined) {
      if ('shapeIds' in e.motif) for (const id of e.motif.shapeIds) refs.push(['motif', id])
      if (e.area !== undefined) refs.push(['area', e.area.shapeId])
      // DF1365: outlines on a pattern's floor
      if (e.cells?.floor !== undefined) refs.push(['floor', e.cells.floor])
    }
    for (const [field, id] of refs) {
      if (out.has(id)) continue
      const k = dto.shapes?.findIndex((x) => x.id === id) ?? -1
      if (k < 0)
        return fail(
          'input.malformed',
          `${s.id} takes shape ${id} as its ${field === 'area' ? 'boundary' : field.startsWith('items.') ? 'offset source' : field}, which the part does not have`,
          {
            issues: [
              {
                path: field.startsWith('items.')
                  ? ['shapes', s.id, 'items', Number(field.slice('items.'.length)), 'shapeId']
                  : ['shapes', s.id, p !== undefined ? 'pattern' : 'engraving', field, 'shapeId'],
                rule: 'unknownShape',
                message: 'no such shape in the part',
              },
            ],
            data: { shapeId: id },
          },
        )
      const c = namedShapeFromDTO(dto.shapes![k]!).mapErr((e) => e.prefixIssues('shapes', k))
      if (c.isErr()) return c
      out.set(id, c.unwrap())
      queue.push(c.unwrap())
    }
  }
  return Ok(undefined)
}

/**
 * The named shapes `ops` place, loaded from the part's `shapes` (commands: the operations after
 * an edit may place a shape the stored part did not). A `shapeId` the part does not have is
 * `input.malformed` (`unknownShape`, at `operations.<id>.shape.shapeId`).
 */
export function shapesOf(
  ops: readonly Operation[],
  dto: Pick<PartDTO, 'shapes'>,
): AppResult<ReadonlyMap<string, NamedShape>> {
  const out = new Map<string, NamedShape>()
  const at = shapeIndex(dto)
  for (const op of ops) {
    for (const { id, path } of placedShapeIds(op)) {
      if (out.has(id)) continue
      const k = at().get(id) ?? -1
      if (k < 0)
        return fail(
          'input.malformed',
          `${op.id} places shape ${id}, which the part does not have`,
          {
            issues: [
              {
                path: ['operations', op.id, ...path],
                rule: 'unknownShape',
                message: 'no such shape in the part',
              },
            ],
            data: { operationId: op.id, shapeId: id },
          },
        )
      const s = namedShapeFromDTO(dto.shapes![k]!).mapErr((e) => e.prefixIssues('shapes', k))
      if (s.isErr()) return s
      out.set(id, s.unwrap())
    }
  }
  return patternCells(out, dto).map(() => out)
}

/** The named shape of a chamfer's `sourceEdge` (model or record), by its id. */
function sourceEdgeShapeId(
  op: Extract<OperationDTO | Operation, { kind: 'chamfer' }>,
): string | undefined {
  const edge = op.sourceEdge
  if (edge === undefined) return undefined
  const shape = 'within' in edge ? edge.shape : edge.isSome() ? edge.unwrap().shape : undefined
  return shape?.kind === 'named' ? shape.shapeId : undefined
}

/**
 * The named shapes an operation (model or record) places, with the path of each `shapeId`: a
 * pocket's, profile's or mark's `named` shape (a mark's further ones too), every path of a Line (engraved-patterns.md E1),
 * the whole edge a chamfer of a split piece follows (`sourceEdge`, split-parts.md § Joints).
 */
export function placedShapeIds(
  op: OperationDTO | Operation,
): { id: string; path: (string | number)[] }[] {
  if (op.kind === 'line')
    return op.paths.flatMap((p, i) =>
      'shapeId' in p ? [{ id: p.shapeId, path: ['paths', i, 'shapeId'] }] : [],
    )
  // DF234 LZ7: a mark's too, all of them (DF1364)
  if (op.kind === 'mark' && op.shape.kind === 'named')
    return namedIds(op.shape).map((id, i) => ({
      id,
      path: i === 0 ? ['shape', 'shapeId'] : ['shape', 'moreShapeIds', i - 1],
    }))
  if (op.kind === 'chamfer') {
    const id = sourceEdgeShapeId(op)
    return id === undefined ? [] : [{ id, path: ['sourceEdge', 'shape', 'shapeId'] }]
  }
  if (
    (op.kind === 'pocket' || op.kind === 'profile' || op.kind === 'surfaceFinish') &&
    op.shape?.kind === 'named'
  )
    return [{ id: op.shape.shapeId, path: ['shape', 'shapeId'] }]
  // DF145: a facing's shape region
  const region = op.kind === 'facing' ? op.region : undefined
  if (region !== undefined && 'shape' in region && region.shape.kind === 'named')
    return [{ id: region.shape.shapeId, path: ['region', 'shape', 'shapeId'] }]
  return []
}

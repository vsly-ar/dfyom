/**
 * Geometry input model and constants for 2.5D part evaluation.
 * Doc: docs/architecture/geometry.md#25d-evaluation-v01
 *
 * Everything here is canonical float64: lengths in mm, angles in degrees
 * (docs/architecture/quantities.md#value). The design layer resolves quantities, expressions
 * and `on` references before evaluation, so geometry never sees `Quantity` objects.
 */
import type { Direction } from './face'
import type { Path, Region } from './2d/model'
import type { ChamferWall } from './wall-chamfer'
import type { EdgeTop } from './edge-top'
import type { EdgeBreakResult } from './edge-break-bevels'
import type { ChamferRecess } from './chamfer-recess'
import type { ReliefGeometry } from './relief'

/** Coincidence, collapse and zero-length threshold (mm). */
export const EPSILON = 1e-6
/** How far removals reach past the faces they cut (mm). */
export const OVERSHOOT = 1
/** Smallest volume that counts as a piece or an overlap (mm³). */
export const EPSILON_VOLUME = 1e-3
/** Maximum sagitta of every flattened arc and fillet step in v0.1 (mm). */
export const CHORD_TOLERANCE = 0.01
/**
 * Largest tile edge of planar faces that later cuts cross (the stock faces, facing floors), mm:
 * each tile has its own face id, so Manifold re-triangulates small polygons
 * (docs/architecture/shapes.md#geometry-for-shape-operations, spike S3).
 */
export const FACE_TILE = 15

export type Vec2 = readonly [number, number]
export type Vec3 = readonly [number, number, number]

/**
 * A rigid placement `p ↦ origin + u·p₀ + v·p₁ + n·p₂`: a rotation whose columns `u`, `v`, `n` are
 * unit vectors (`u × v = n`) plus a translation. A face frame is one with axis columns (entries
 * 0 or ±1), so placing is exact in float64 (docs/architecture/geometry.md#non-top-faces-v02); a
 * user plane's frame (SM-10b, `plane.ts`) turns them by a non-axis rotation, placed in float64.
 */
export interface Placement {
  readonly origin: Vec3
  readonly u: Vec3
  readonly v: Vec3
  readonly n: Vec3
}

/** The translation by `by` (no rotation). */
export function translation(by: Vec3): Placement {
  return { origin: by, u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] }
}

/** `p` placed by `t` (local → part frame). */
export function applyPlacement(t: Placement, p: Vec3): Vec3 {
  const at = (i: number) => t.origin[i]! + t.u[i]! * p[0] + t.v[i]! * p[1] + t.n[i]! * p[2]
  return [at(0), at(1), at(2)]
}

/** `p` taken back into the local frame of `t` (part → local; the inverse of `applyPlacement`). */
export function unapplyPlacement(t: Placement, p: Vec3): Vec3 {
  const d = [p[0] - t.origin[0], p[1] - t.origin[1], p[2] - t.origin[2]]
  const dot = (a: Vec3) => a[0] * d[0]! + a[1] * d[1]! + a[2] * d[2]!
  return [dot(t.u), dot(t.v), dot(t.n)]
}

/** `t` after a translation by `at` in its local frame (place a mesh built around `at`). */
export function placeAt(t: Placement, at: Vec3): Placement {
  return { ...t, origin: applyPlacement(t, at) }
}

/**
 * Surface id, `<operation id>.<role>`, e.g. `pocket1.floor`, `profile1.tab[0].top`.
 * Derived from the operation and role, never from computed topology.
 */
export type SurfaceId = string

/**
 * A closed, axis-aligned v0.1 contour in its local frame (centered on the origin),
 * counter-clockwise seen from above.
 */
export type Contour =
  | {
      readonly kind: 'rectangle'
      /** Size along X. */
      readonly length: number
      /** Size along Y. */
      readonly width: number
      readonly cornerRadius: number
    }
  | { readonly kind: 'circle'; readonly radius: number }
  /**
   * v0.3: a general shape (named, or a rotated rectangle) placed in the face frame (rotation and
   * mirror applied), relative to `Shape.center` = the centre of its placed bounding box. Loops
   * and pieces are in surface-numbering order (`wall[i]` / `corner[i]` = element i across all
   * loops; each loop from its start point, docs/modes/design-v0.3.md#surfaces). Builders take it
   * from G1 (geometry) and T1/T2 (toolpaths) through `outline.ts`.
   */
  | { readonly kind: 'region'; readonly region: Region }
  /** v0.3: an open path (profile `on` only), placed as `region` is. */
  | { readonly kind: 'path'; readonly path: Path }

/** The analytic v0.1 contours (contour.ts, the offset-loft). */
export type AnalyticContour = Extract<Contour, { kind: 'rectangle' | 'circle' }>

/** True for the v0.1 contours; false for v0.3 general ones (`region`, `path`). */
export const isAnalytic = (c: Contour): c is AnalyticContour =>
  c.kind === 'rectangle' || c.kind === 'circle'

/** A v0.1 shape: an analytic contour placed by its centre. */
export interface AnalyticShape {
  readonly center: Vec2
  readonly contour: AnalyticContour
}

/** A pocket or profile the v0.1/v0.2 builders and generators take. */
export type AnalyticOperation<K extends 'pocket' | 'profile'> = Extract<
  OperationGeometry,
  { kind: K }
> & { readonly shape: AnalyticShape }

/**
 * True if the v0.1/v0.2 builders and generators take this pocket or profile: an analytic contour
 * and (profiles) `outside` / `inside` through. General shapes and `on` grooves wait for G1
 * (solids) and T1/T2 (toolpaths); see docs/architecture/shapes.md#implementation-k3.
 */
export function isAnalyticOperation<O extends Extract<OperationGeometry, { shape: Shape }>>(
  op: O,
): op is O & { readonly shape: AnalyticShape } {
  if (!isAnalytic(op.shape.contour)) return false
  if (op.kind === 'pocket') return true
  return (
    op.side !== 'on' &&
    op.depth === undefined &&
    op.tabs.positions === undefined &&
    op.skin === undefined
  )
}

/**
 * Onion skin: a through profile, one its skin still holds (`skin`, blind to the skin's top)
 * included: what outlines the part, whoever frees it. docs/modes/onion-skin.md#geometry
 */
export const outlinesPart = (op: Extract<OperationGeometry, { kind: 'profile' }>): boolean =>
  op.depth === undefined || op.skin !== undefined

/** One level of an offset-loft: the contour offset by `offset` (> 0 = inward) at height `z`. */
export interface Level {
  readonly offset: number
  readonly z: number
}

/** A contour placed in the part frame. */
export interface Shape {
  readonly center: Vec2
  readonly contour: Contour
}

import type { SlopeFloor } from './slope'

export interface StockGeometry {
  readonly length: number
  readonly width: number
  readonly thickness: number
  /** DF1532: the box holds a round bar along X (geometry/stock-shape.ts); absent: it is full. */
  readonly shape?: 'roundBar'
}

export type DrillBottom =
  | { readonly kind: 'through' }
  | { readonly kind: 'flat'; readonly depth: number }
  /** `pointAngle` in degrees; 180 is a flat bottom. */
  | { readonly kind: 'drillPoint'; readonly depth: number; readonly pointAngle: number }

/**
 * Where an operation is in v0.2 (docs/architecture/geometry.md#non-top-faces-v02): every
 * position, `onZ` and the stock sizes are read in the face frame of `direction` (`u` → x, `v` → y,
 * `n` → z, the stock face of the direction at z = 0). Absent = `+z`, the v0.1 part frame.
 */
interface FacePlacement {
  readonly direction?: Direction
  /**
   * SM-10b: on a user plane (docs/architecture/stock-model.md#the-user-plane-design): positions
   * and `onZ` are read in the plane's frame (w = 0 on the plane) instead of the face frame of
   * `direction`, which stays the plane's base face. Absent = an axis face (inputs unchanged).
   * Axis-direction analyses (through depths, waste, flat patches) leave such operations out.
   */
  readonly plane?: OperationPlane
}

/** The user plane an operation stands on: its id and frame (part frame, float64, `planeFrame`). */
export interface OperationPlane {
  readonly id: string
  readonly frame: Placement
  /**
   * DF409: the raw stock above the plane over the operation's region (mm along n, > 0) that its
   * tool cuts through first: on the plane itself, the plane not faced before (`planeAbove`);
   * absent otherwise. Its flutes and stickout reach that much further (`reachDepth`).
   */
  readonly above?: number
  /**
   * DF409: a through cut's material below the plane over its region (mm along −n, the far skin's
   * deepest point, `SurfaceTable.extentThrough`); absent for a blind cut. Its tool reaches it.
   */
  readonly through?: number
}

/** True if the operation stands on an axis face (no user plane). */
export const onAxisFace = (op: { readonly plane?: OperationPlane }): boolean =>
  op.plane === undefined

/** v0.1 operations resolved to float64 mm (docs/modes/design.md#operations-v01). */
export type OperationGeometry = FacePlacement &
  (
    | {
        readonly kind: 'facing'
        readonly id: string
        readonly depth: number
        /**
         * DF145: the region it faces (face frame), absent = the whole face (inputs unchanged). A
         * band reaches `OVERSHOOT` past the stock on its three stock-edge sides, a shape is as
         * placed; either is clipped to the face by the stock.
         * Doc: docs/modes/design.md#facing-region-hardening-df145
         */
        readonly region?: Shape
        /**
         * DF280: a sloped floor (face frame); `depth` is the depth at its shallowest point, which
         * every reader that ignores the slope sees (the safe side). Absent = flat (inputs unchanged).
         * Doc: docs/modes/sloped-floor.md#model
         */
        readonly slope?: SlopeFloor
      }
    | {
        readonly kind: 'pocket'
        readonly id: string
        /** z of the `on` surface in the face frame (≤ 0), from the analytic model. */
        readonly onZ: number
        readonly shape: Shape
        /** A through pocket's: the material below `onZ` (patterns P4). */
        readonly depth: number
        readonly floorRadius: number
        /** Patterns P4: cleared through the opposite face (no floor); absent = blind. */
        readonly through?: true
        /**
         * The region is a text's letters: their inside corners keep the tool's radius, and a tool
         * fits by how much of the strokes it reaches (docs/modes/text.md#checks-dfm).
         */
        readonly letters?: true
        /**
         * DF1365: the region is a pattern's cells of a named shape, cut as far as the tool
         * reaches: any tool that enters it fits, and one finding says what stays uncut.
         * Doc: docs/modes/patterns.md#custom-shapes-df1365
         */
        readonly cells?: true
        /**
         * FT4: a pattern whose cells run past the stock edge by design (no `dfm.shapeOutsideFace`).
         * Doc: docs/modes/patterns.md#boundary-and-clipping
         */
        readonly runsOut?: true
        /** DF108: a roughing pocket (no removal of its own, no finishing ring). */
        readonly roughing?: true
        /** DF122: a roughing pocket's owner pocket (`dfm.roughingNoGain` compares their tools). */
        readonly roughingOf?: string
        /**
         * DF180: a roughing pocket's largest tool as a share of the region's narrowest width
         * (absent = `ROUGHING_SHARE`, 0.6; a hex recess's main tool 0.8, hex-recess.md HX-E).
         */
        readonly roughingShare?: number
        /**
         * A through pocket's depth below the stock face when an earlier setup already cleared
         * material under its whole region from the opposite face (DF50 for through pockets,
         * `throughDepths`); absent = the stock extent along the normal. The toolpath cuts
         * `throughDepth + onZ` below `on`; the removal solid still runs through.
         */
        readonly throughDepth?: number
        /** DF280: a sloped floor (as a facing's). Doc: docs/modes/sloped-floor.md#model */
        readonly slope?: SlopeFloor
        /**
         * EB3c: an edge break's corner pocket (open-sided into the air by design: no
         * `dfm.shapeOutsideFace`): the vertical stock corner it breaks and where the finished
         * part takes the corner off already (`cuts`, as a stock outline's: the stale finding).
         * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb3c
         */
        readonly stockCorner?: StockCornerPocket
        /** Corner reliefs: `shape` has them, this keeps it without. docs/modes/corner-reliefs.md */
        readonly relief?: ReliefGeometry
      }
    | {
        readonly kind: 'drilling'
        readonly id: string
        readonly onZ: number
        readonly center: Vec2
        readonly diameter: number
        readonly bottom: DrillBottom
        /**
         * A through hole's depth below the stock face when an earlier setup already cleared
         * material under the whole hole from the opposite face (DF61, `throughDepths`); absent =
         * the stock extent along the normal.
         */
        readonly throughDepth?: number
      }
    | {
        readonly kind: 'profile'
        readonly id: string
        readonly shape: Shape
        readonly side: 'outside' | 'inside' | 'on'
        readonly slotWidth: number
        /** A blind groove's (v0.3) or step's (DF53) depth below the stock face; absent = through. */
        readonly depth?: number
        /**
         * FR6: a blind profile that starts on an earlier floor: that floor's z in the face frame
         * (< 0). `depth` is still below the stock face; the slot band lies on the floor, so the
         * stock above it is gone already and the toolpath starts here. Absent = the stock face.
         * Doc: docs/modes/design-v0.3.md#outlines-and-floors-fr6
         */
        readonly onZ?: number
        /**
         * A through cut's depth below the stock face when an earlier setup already cleared
         * material under its whole slot from the opposite face (DF50, `throughDepths`); absent =
         * the stock extent along the normal. Tabs stand on this level.
         */
        readonly throughDepth?: number
        readonly tabs: ProfileTabs
        /**
         * DF122 R4: a roughing profile: removes nothing of its own, is no through cut (its skin
         * holds), cuts no tabs; its owner in `roughingOf`.
         */
        readonly roughing?: true
        readonly roughingOf?: string
        /**
         * A through profile held by an onion skin (no tabs are built). `pass` false: the skin
         * stays, so `depth` is set to its top and the profile reads as a blind one; true: a skin
         * pass removes it, the profile is through. docs/modes/onion-skin.md#geometry
         */
        readonly skin?: ProfileSkin
        /** Corner reliefs: `shape` has them, this keeps it without. docs/modes/corner-reliefs.md */
        readonly relief?: ReliefGeometry
        /**
         * DF1198 LC4: a through Line's cut along closed paths, held by tabs: a profile `on` them
         * whose slot is as wide as the flat end mill that cuts it (`slotWidth`: the design's).
         * Doc: docs/modes/engraved-patterns.md#implementation-lc-3
         */
        readonly line?: true
      }
    | CircleChamferFields
    | LoopChamferFields
    | WallChamferFields
    | LineFields
    | MarkFields
    | SurfaceFinishFields
  )

/** The tabs of a through profile (mm). docs/modes/design.md */
export interface ProfileTabs {
  readonly count: number
  readonly width: number
  readonly thickness: number
  /**
   * DF953: how far (mm) another setup cut the part's bottom up at a tab above the level
   * the slot is cut to (`tabLifts`): the tabs end `lift + thickness` above that level
   * (`tabHeight`). Absent = 0, the tabs stand on the slot's bottom.
   */
  readonly lift?: number
  /**
   * DF965: each tab's own lift (mm) when they differ, by tab in the order `resolveProfileTabs`
   * gives them (outline by outline, FR6): a tab ends `lifts[i] + thickness` above the slot's
   * bottom (`tabHeightAt`); `lift` is then their highest. Absent: every tab takes `lift`.
   */
  readonly lifts?: readonly number[]
  /**
   * v0.3: tab centres as distances along the loop from its start point (mm); present =
   * replaces `count`. Absent on v0.1/v0.2 inputs (byte-identical).
   */
  readonly positions?: readonly number[]
  /**
   * DF1285: where along the loop (`[from, to]`, mm, as `positions`; one over the start point ends
   * past the length) the stock beyond the slot stays joined to a whole stock side, so a tab holds
   * (`withTabHolds`). Absent: the stock rectangle's rule gives the same tabs.
   */
  readonly holds?: readonly (readonly [number, number])[]
}

/**
 * DF953: how far a profile's tabs end above the level its slot is cut to (mm): their thickness,
 * counted from the bottom as the other setups leave it (`tabs.lift`).
 * Doc: docs/modes/plan-v0.2.md#material-removed-by-earlier-setups
 */
export const tabHeight = (op: {
  readonly tabs: { readonly thickness: number; readonly lift?: number }
}): number => op.tabs.thickness + (op.tabs.lift ?? 0)

/**
 * DF965: how far tab `i` (the order of `ProfileTabs.lifts`) ends above the level its slot is cut
 * to (mm): its thickness, counted from the bottom as the other setups leave it at that tab. At most
 * `tabHeight`. Doc: docs/modes/plan-v0.2.md#material-removed-by-earlier-setups
 */
export const tabHeightAt = (
  op: {
    readonly tabs: {
      readonly thickness: number
      readonly lift?: number
      readonly lifts?: readonly number[]
    }
  },
  i: number,
): number => op.tabs.thickness + (op.tabs.lifts?.[i] ?? op.tabs.lift ?? 0)

/**
 * DF1213: how far the part's bottom lies above the level its slot is cut to (mm), as its tabs tell:
 * the least of their lifts, so a pocket under one of them does not count for the whole part.
 */
export const partLift = (tabs: Pick<ProfileTabs, 'lift' | 'lifts'>): number =>
  tabs.lifts === undefined || tabs.lifts.length === 0 ? (tabs.lift ?? 0) : Math.min(...tabs.lifts)

/** The onion skin of a through profile (mm). docs/modes/onion-skin.md#model */
export interface ProfileSkin {
  readonly thickness: number
  /** A skin pass cuts it: the finished part has none. */
  readonly pass: boolean
  /** The stock extent along the normal: the skin stands on it, or on `throughDepth` (DF50). */
  readonly extent: number
  /**
   * DF964: as `tabs.lift`: how far (mm) another setup cut the bottom up anywhere at the slot
   * above the level the slot is cut to (`tabLifts`). Absent = 0.
   */
  readonly lift?: number
}

/**
 * DF964: how far an onion skin's top lies above the level its slot is cut to (mm), as `tabHeight`.
 * Doc: docs/modes/onion-skin.md#geometry
 */
export const skinHeight = (skin: Pick<ProfileSkin, 'thickness' | 'lift'>): number =>
  skin.thickness + (skin.lift ?? 0)

/**
 * A Line's cutter (engraved-patterns.md § Line operation): the tool shape its groove takes, mm
 * and degrees. A V-bit (chamfer mill, tip Ø `tipDiameter`, 0 = pointed), a tapered ball end mill
 * (ball Ø `tipDiameter` under a cone of `taperAngle` per side up to Ø `diameter`,
 * docs/modes/tapered-ball-nose.md#line-operation), a ball or a flat end mill.
 */
export type LineCutter =
  | {
      readonly kind: 'vBit'
      readonly diameter: number
      readonly angle: number
      readonly tipDiameter: number
    }
  | {
      readonly kind: 'taperedBall'
      readonly diameter: number
      readonly tipDiameter: number
      readonly taperAngle: number
    }
  | { readonly kind: 'ball'; readonly diameter: number }
  | { readonly kind: 'flat'; readonly diameter: number }

/**
 * The levels (0..1) of one Line path (engraved-patterns.md E2, § Levels on shapes): an open
 * path's level profile by arc-length fraction `u` (0 = start, 1 = end, ascending, linear between),
 * or one level for every loop of a closed shape.
 */
export type LinePathLevels =
  | { readonly kind: 'path'; readonly u: readonly number[]; readonly level: readonly number[] }
  | { readonly kind: 'loops'; readonly level: number }

/**
 * A Line (engraved-patterns.md E1, E2): every loop and open path of `paths` (placed general
 * shapes in the face frame) is a line cut on its centreline from the `on` face at `onZ`. Its
 * depth is `depth.start` at its start and `depth.end` at its end, linear by arc length; or, with
 * `{ min, max }` (E2), from the paths' `levels` (level 0 → `min`, 1 → `max`, a path without levels
 * is level 1): open lines whose ends meet are chained and a level step is blended over ±`blend`.
 * `cutter` is the tool the groove takes (the operation's tool, else the default 60° V-bit).
 */
interface LineFields {
  readonly kind: 'line'
  readonly id: string
  readonly onZ: number
  readonly paths: readonly Shape[]
  readonly depth:
    | { readonly start: number; readonly end: number }
    | { readonly min: number; readonly max: number }
  /** E2, with `{ min, max }`: one entry per path (null: no levels, level 1). */
  readonly levels?: readonly (LinePathLevels | null)[]
  /** E2, with `{ min, max }`: a level step is blended over ±`blend` mm (default 1). */
  readonly blend?: number
  /**
   * On a split piece only: the piece's cell in the face frame (grown by the groove's half width);
   * the resolved lines are cut there, after chaining and blends, so their depths stay the source's.
   */
  readonly within?: { readonly min: Vec2; readonly max: Vec2 }
  readonly cutter: LineCutter
  /**
   * DF147 SL3: cut through the stock (a flat cutter; DF1198: along any path). `depth` is the material below
   * `on`; the removal solid runs on past the far face, the plan adds `breakthrough`, and an end on
   * or beyond the face's edge is entered from outside the stock.
   * Doc: docs/modes/engraved-patterns.md#cutting-the-part-out-along-a-line
   */
  readonly through?: true
  /**
   * DF147 SL4 follow-up: a one-sided chamfer bevels this Line's groove (a Line with a depth): its
   * walls must be straight, so it is cut by a flat end mill (as a through Line).
   * Doc: docs/modes/engraved-patterns.md#implementation-sl3sl4
   */
  readonly walled?: true
  /**
   * DF1198: a Line cut to a depth (not engraved): a slot with straight walls, so it takes a flat
   * end mill (as `through`, which implies it and is written without it).
   * Doc: docs/modes/engraved-patterns.md#line-for-cutting-df1198
   */
  readonly cut?: true
  /**
   * DF185: a layer joint's groove: only a V-bit (chamfer mill) of this included angle (degrees)
   * cuts it. Doc: docs/modes/layer-joints.md#decisions-proposed (LJ-F)
   */
  readonly vAngle?: number
}

export type LineGeometry = FacePlacement & LineFields

/**
 * DF234 LZ7: a mark, drawn by the laser on the `on` face at `onZ`; it removes nothing, so the
 * solid, the checks of cuts and the material bands leave it out. `shapes` are placed in the face
 * frame: closed contours (a region) or open paths (single-line text). `fill`: the area is hatched
 * (only when the shapes have one); `fillOpen`: fill was asked of open paths, which are traced.
 * Doc: docs/modes/design-mark.md#model
 */
interface MarkFields {
  readonly kind: 'mark'
  readonly id: string
  readonly onZ: number
  readonly shapes: readonly Shape[]
  readonly fill?: true
  readonly fillOpen?: true
}

export type MarkGeometry = FacePlacement & MarkFields

/**
 * DF1359: a surface finish on the face at `onZ`; it leaves the face where it is, so the solid, the
 * checks of cuts and the material bands leave it out, as a mark. Absent `shape`: the whole face;
 * `floor`: the pocket's or region facing's floor it stands on, whose walls the tool keeps clear of.
 * Doc: docs/modes/surface-finish.md#model
 */
interface SurfaceFinishFields {
  readonly kind: 'surfaceFinish'
  readonly id: string
  readonly onZ: number
  readonly shape?: Shape
  readonly floor?: { readonly shape: Shape; readonly radius: number }
  readonly finish:
    { readonly kind: 'perlage' } | { readonly kind: 'brushed'; readonly angle: number }
}

export type SurfaceFinishGeometry = FacePlacement & SurfaceFinishFields

/** Whether the operation changes the solid (every kind but a mark and a surface finish). */
export const removesMaterial = (
  op: OperationGeometry,
): op is Exclude<OperationGeometry, { kind: 'mark' | 'surfaceFinish' }> =>
  op.kind !== 'mark' && op.kind !== 'surfaceFinish'

/**
 * v0.4: a cone frustum at the mouth of `edgeOf` (an earlier drilling, circle pocket or inside
 * circle profile on the same face), coaxial with it: `center` is the edge's axis, `onZ` its face
 * (docs/modes/design-v0.4.md#chamfer-operation-v04-circular-edges).
 */
interface CircleChamferFields {
  readonly kind: 'chamfer'
  readonly id: string
  readonly onZ: number
  readonly center: Vec2
  readonly edgeOf: string
  readonly edgeDiameter: number
  /** In the face plane, > `edgeDiameter`. */
  readonly diameter: number
  /** Included angle, degrees. */
  readonly angle: number
  /**
   * Stepped (F7): terraces of at most this height by a flat end mill; absent = a chamfer
   * mill (docs/modes/design-v0.4.md#stepped-countersink-f7-d41). The solid is then the terraces.
   */
  readonly stepdown?: number
  /**
   * DF142: the edge leaves material inside it (an inside circle profile's core), so a chamfer
   * wider than the tool's cutting edge cannot be cut in levels (the shank would enter it); absent
   * for drillings and circle pockets, which clear their bore
   * (docs/modes/plan-v0.4.md#chamfers-wider-than-the-cutting-edge-hardening-df142).
   */
  readonly edgeCore?: true
  /** DF429: the chamfer stands on a recess's floor (chamfer-recess.ts); absent otherwise. */
  readonly recess?: ChamferRecess
  /** DF678: how deep the tip may go below `onZ` in a through hole (design/chamfer-tip-limit.ts). */
  readonly tipLimit?: number
  readonly edge?: never
  readonly wall?: never
}

/**
 * Edge chamfer (E1, E2): a bevel along every loop of a general edge, the top edge of an earlier
 * pocket of any other shape or `inside` profile (E1), or `outside` profile (E2), on the same face
 * (`edge.shape`). `onZ` is the material's top at the edge: the edge's face, or the deepest earlier
 * facing's floor of that face when the edge starts on a faced stock face (E2). A present `edge`
 * tells it from the circular chamfer, whose input stays byte-identical.
 * Doc: docs/modes/edge-chamfers.md#implementation-e1, docs/modes/edge-chamfers.md#implementation-e2
 */
interface LoopChamferFields {
  readonly kind: 'chamfer'
  readonly id: string
  readonly onZ: number
  readonly edgeOf: string
  readonly edge: LoopChamferEdge
  /** Stepped chamfers stay circular (rule `chamferStepped`). */
  readonly stepdown?: never
  /** The bevel's width at the face (mm, > 0), from the edge into the material. */
  readonly width: number
  /** Included angle, degrees. */
  readonly angle: number
  /**
   * E4a: lift the V-bit into the sharp line-line corners of the chosen loops (the V-carving
   * corner move), so the bevels meet in a mitre; absent = off (E1: the cone stays).
   * Doc: docs/modes/edge-chamfers.md#implementation-e4a
   */
  readonly cornerLift?: true
  /**
   * EB6: a fillet (round-over) of this radius instead of the bevel; `width` = radius and `angle`
   * = 90° are its bounding bevel (`edgeProfile`). Absent = a bevel.
   * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb6
   */
  readonly radius?: number
  /** DF429: a bevel on a recess's floor (chamfer-recess.ts); absent otherwise. */
  readonly recess?: ChamferRecess
  /** DF678: how deep the tip may go below `onZ` in a through hole (design/chamfer-tip-limit.ts). */
  readonly tipLimit?: number
  readonly wall?: never
}

/** The general edge a loop chamfer follows, in the edge operation's face frame. */
export interface LoopChamferEdge {
  /**
   * The edge operation's shape. `inside`: its region is the air side of every chamfered loop.
   * `outside`: its (first) loop's region is the part, the air is around it (E2).
   */
  readonly shape: Shape
  /** Which side of the loops is air: `inside` (a pocket or an inside profile; E1), `outside` (E2). */
  readonly side: 'inside' | 'outside'
  /** The edge operation's depth below `onZ` (a pocket, a step); absent = through. */
  readonly depth?: number
  /**
   * On a split piece only (E2): the piece's cell in the face frame. The bevel stays within it
   * (grown by the tool's reach at the face), so `shape` (then the source's edge, unclipped) is
   * chamfered only where it is the source's real edge, never along the split line.
   */
  readonly within?: { readonly min: Vec2; readonly max: Vec2 }
  /**
   * E4a: the chosen loops, indices into `regionLoops(loopChamferRegion(…))` (per piece its outer
   * loop, then its islands); absent = every loop.
   */
  readonly loops?: readonly number[]
  /**
   * E4b, a bottom chamfer only: the through profile's tabs, each as its centre on the edge (face
   * frame of the chamfer) and its width along the edge. The bevel stops short of every tab (the
   * tool lifts over it, `loopChamferTabGap`), so the tabs that hold the part stay whole.
   * Doc: docs/modes/edge-chamfers.md#implementation-e4b
   */
  readonly tabs?: readonly LoopChamferTab[]
  /**
   * Patterns P3: the edge is a pattern's cells (its owned pocket). The bevels meeting between two
   * cells are the pattern's finding (`patternWeb` at twice the width, exact for the lattice), not
   * the region-wide `chamferMeets`, which is slow on hundreds of cells.
   * Doc: docs/modes/patterns.md#implementation-p3
   */
  readonly pattern?: true
  /**
   * EB3b: the edge is a stock face's outline (the chamfer's `edgeOf` a stock face): `shape` is the
   * face's rectangle in its face frame, `side` outside. Its runs are open past unpicked corners
   * (stock-edge.ts); absent for every other edge.
   * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb3b
   */
  readonly stock?: StockOutlineEdge
  /**
   * EB3d: single sides of the one chosen loop (`loops[0]`, else loop 0): its elements by index
   * from the loop's start point in the shape's own order, and the loop's element count when they
   * were picked. A loop whose count differs now is stale: nothing of it is cut. Its runs end at
   * the unchosen neighbours (`loop-sides.ts`): run out at a convex corner, stop at a concave one,
   * ramp out at a tangent one. Absent: whole loops.
   * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb3d
   */
  readonly sides?: LoopSides
  /**
   * DF668: the material's top along an edge that is not level (a slope, a step, another
   * pocket's floor), in the chamfer's face frame; `onZ` is then its highest point and the bevel
   * follows it down (`edge-top.ts`). Absent: the edge is level at `onZ`.
   * Doc: docs/modes/edge-chamfers.md#edge-height-df668
   */
  readonly top?: EdgeTop
}

/** EB3d: a cut loop's chosen elements and its element count when they were picked. */
export interface LoopSides {
  readonly sides: readonly number[]
  readonly count: number
}

/** EB3b: a stock outline edge's chosen sides and where the finished part leaves it. */
export interface StockOutlineEdge {
  /** The chosen sides, 0–3 = front, right, back, left in the face frame; absent = all four. */
  readonly sides?: readonly number[]
  /**
   * The part's operations that take material off the outline (its survival in the finished
   * part): a stretch of the outline strictly inside a `gone: 'inside'` shape (a pocket, an
   * inside profile, a region facing) or strictly outside a `gone: 'outside'` one (an outline
   * profile) is not broken. In the face frame; `by` the operation's id.
   */
  readonly cuts?: readonly StockEdgeCut[]
  /**
   * EB3c: the vertical corners the part's corner pockets clip (any edge break's): the outline
   * runs across each (a cut or an arc) and the bevel follows it. Absent: none.
   */
  readonly clips?: readonly StockClip[]
}

/** EB3c: a corner pocket's corner (0–3) and the cuts that take the stock's outline off. */
export interface StockCornerPocket {
  readonly corner: number
  /** A point of the corner's material just inside the corner (face frame): the stale probe. */
  readonly probe: Vec2
  readonly cuts?: readonly StockEdgeCut[]
}

/**
 * EB3c: a vertical stock corner clipped by a corner pocket, which a stock outline's bevel follows:
 * `corner` 0–3 (front-left, front-right, back-right, back-left: corner k starts side k), `size` the
 * setback along both sides (mm), `round` a fillet's quarter arc (absent: a straight 45° cut).
 */
export interface StockClip {
  readonly corner: number
  readonly size: number
  readonly round?: true
}

export interface StockEdgeCut {
  readonly by: string
  readonly shape: Shape
  readonly gone: 'inside' | 'outside'
}

/** A tab a bottom chamfer stops short of (E4b): its centre on the edge and width along it. */
export interface LoopChamferTab {
  readonly at: Vec2
  readonly width: number
}

/** Clearance between a bottom chamfer's cone and a tab it stops short of (mm, E4b). */
export const LOOP_CHAMFER_TAB_CLEARANCE = 1

/**
 * How far from a tab's centre (along the edge, as the edge point nearest the tool) a bottom
 * chamfer leaves the edge sharp (E4b): half the tab, the bevel's width (the cone's reach at the
 * face of a pointed bit), the tip radius and the clearance.
 */
export const loopChamferTabGap = (tab: LoopChamferTab, width: number, tipDiameter = 0): number =>
  tab.width / 2 + width + tipDiameter / 2 + LOOP_CHAMFER_TAB_CLEARANCE

/**
 * DF147 SL4: a one-sided chamfer along a groove (`edgeSide`: a Line's or a profile `on`'s): the
 * bevel `width` × `angle` on the groove's wall on the side that stays only (`wall`, see
 * wall-chamfer.ts); `onZ` the groove's face.
 * Doc: docs/modes/engraved-patterns.md#one-sided-chamfer-along-a-line
 */
interface WallChamferFields {
  readonly kind: 'chamfer'
  readonly id: string
  readonly onZ: number
  readonly edgeOf: string
  readonly wall: ChamferWall
  readonly width: number
  readonly angle: number
  /** DF709: the walls around the groove, as any chamfer's. */
  readonly recess?: ChamferRecess
  readonly edge?: never
  readonly stepdown?: never
}

export type ChamferGeometry = Extract<OperationGeometry, { kind: 'chamfer' }>
export type CircleChamferGeometry = FacePlacement & CircleChamferFields
export type LoopChamferGeometry = FacePlacement & LoopChamferFields
export type WallChamferGeometry = FacePlacement & WallChamferFields

/** A one-sided chamfer along a through Line (DF147 SL4). */
export const isWallChamfer = (op: ChamferGeometry): op is WallChamferGeometry =>
  'wall' in op && op.wall !== undefined

/** A chamfer along a general edge (edge-chamfers.md E1), not a circular mouth (v0.4). */
export const isLoopChamfer = (op: ChamferGeometry): op is LoopChamferGeometry =>
  op.edge !== undefined

/** Depth of a loop chamfer's bevel below its face: width / tan(α / 2) (mm). */
export const loopChamferDepth = (c: { readonly width: number; readonly angle: number }): number =>
  c.width / Math.tan(((c.angle / 2) * Math.PI) / 180)

/**
 * EB6: an edge break's profile (proposal-edge-finishes.md § Fillet): a bevel of `width` × `angle`
 * or a round-over of `radius`. The solids, the toolpath rings and the DF601 terraces read it
 * through `profileReach`, so a chamfer and a fillet share one pipeline.
 */
export type EdgeProfile =
  | { readonly kind: 'bevel'; readonly width: number; readonly angle: number }
  | { readonly kind: 'round'; readonly radius: number }

/** The profile of a loop chamfer (a fillet's when it has a `radius`). */
export const edgeProfile = (c: {
  readonly width: number
  readonly angle: number
  readonly radius?: number | undefined
}): EdgeProfile =>
  c.radius !== undefined
    ? { kind: 'round', radius: c.radius }
    : { kind: 'bevel', width: c.width, angle: c.angle }

/** Depth of a profile below its face (mm): the bevel's width / tan(α/2), the round's radius. */
export const profileDepth = (p: EdgeProfile): number =>
  p.kind === 'round' ? p.radius : loopChamferDepth(p)

/**
 * How far into the material from the edge the finished surface lies at depth `z` below the face
 * (mm), the profile offset by `leave` normal to it into the air (0: the surface): a bevel's
 * w − z·tan(α/2) − leave / cos(α/2); a round's R − √((R + leave)² − (R − z)²) (the circle about
 * the round's centre, R in and R down). Negative where the offset surface lies in the air beside
 * the edge.
 */
export function profileReach(p: EdgeProfile, z: number, leave = 0): number {
  if (p.kind === 'bevel') {
    const half = ((p.angle / 2) * Math.PI) / 180
    return p.width - z * Math.tan(half) - leave / Math.cos(half)
  }
  const R = p.radius
  const r = R + leave
  const dz = R - z
  return R - Math.sqrt(Math.max(0, r * r - dz * dz))
}

/**
 * The depth where `profileReach(p, z, leave)` comes to 0 (mm): below it the offset profile lies
 * in the air beside the edge (a bevel's h − leave / sin(α/2), a round's R − √(2R·leave + leave²)).
 */
export function profileBottom(p: EdgeProfile, leave = 0): number {
  if (p.kind === 'bevel') {
    const half = ((p.angle / 2) * Math.PI) / 180
    return loopChamferDepth(p) - leave / Math.cos(half) / Math.tan(half)
  }
  return p.radius - Math.sqrt(2 * p.radius * leave + leave * leave)
}

/** Chamfer mill angles match within this (degrees), design-v0.4.md § Chamfer operation. */
export const CHAMFER_ANGLE_TOLERANCE = 0.5

/** Slant length of a cone between two diameters at included angle `angle` (degrees). */
export const coneSlant = (inner: number, outer: number, angle: number): number =>
  (outer - inner) / 2 / Math.sin(((angle / 2) * Math.PI) / 180)

/** Depth of a chamfer's cone below its face: (D − d) / 2 / tan(α / 2) (mm). */
export function chamferDepth(
  c: Pick<CircleChamferFields, 'edgeDiameter' | 'diameter' | 'angle'>,
): number {
  return (c.diameter - c.edgeDiameter) / 2 / Math.tan(((c.angle / 2) * Math.PI) / 180)
}

/**
 * The terraces of a stepped chamfer (F7): N = ⌈h / stepdown⌉ of equal height h / N, h the cone
 * depth; terrace k (0-based) has its wall at radius D / 2 − k · height · tan(α / 2), so each top
 * step corner lies on the cone (docs/modes/design-v0.4.md#stepped-countersink-f7-d41).
 * Undefined when the sizes give no cone or the stepdown is not positive.
 */
export function chamferTerraces(
  c: Pick<CircleChamferFields, 'edgeDiameter' | 'diameter' | 'angle'>,
  stepdown: number,
): { readonly count: number; readonly height: number; readonly radii: number[] } | undefined {
  const h = chamferDepth(c)
  if (!(h > 0 && stepdown > 0 && Number.isFinite(h))) return undefined
  const count = Math.max(1, Math.ceil(h / stepdown - 1e-9))
  const height = h / count
  const tan = Math.tan(((c.angle / 2) * Math.PI) / 180)
  const radii = Array.from({ length: count }, (_, k) => c.diameter / 2 - k * height * tan)
  return { count, height, radii }
}

/**
 * A surface an operation parameter refers to (`on`, or a reference in an expression), so
 * evaluation can tell construction surfaces and warn when an operation that does not depend on
 * the surface cuts it away (`dfm.surfaceCutAway`, docs/modes/construction-surfaces.md#check-dfmsurfacecutaway).
 */
export interface SurfaceReference {
  /** Id of the referencing operation. */
  readonly operation: string
  /** Its parameter, e.g. `on`, `depth`. */
  readonly parameter: string
  readonly surface: SurfaceId
}

/** The one run a target picked: on this face, between these two end surfaces (either way round). */
export interface EdgeRunAt {
  readonly face: SurfaceId
  readonly ends?: readonly [SurfaceId, SurfaceId]
}

/**
 * RE3: an edge break's chamfer or fillet and what narrows its edges besides its loops and sides.
 * Kept beside the operation, so its toolpath's input stays as it was.
 * Doc: docs/plans/proposal-real-edges.md#storing-an-edge
 */
export interface EdgeBreakEdge {
  /** The chamfer operation. */
  readonly operation: string
  /** On: only the runs that lie on this surface. */
  readonly level?: SurfaceId
  readonly at?: EdgeRunAt
}

/** The part at a step only (DF1401): what the step leaves of an operation's cut. */
export interface CutLimit {
  readonly operation: string
  /** Boxes of the part frame it cuts in (the tiles of the step); absent = everywhere. */
  readonly within?: readonly { readonly min: Vec3; readonly max: Vec3 }[]
  /** The pieces of a general pocket's or facing's region that stay, by index; absent = none. */
  readonly uncut?: readonly number[]
}

/** Stock size plus operations, all in canonical float64 mm. */
export interface PartGeometryInput {
  readonly stock: StockGeometry
  readonly operations: readonly OperationGeometry[]
  /** Surfaces referenced by operation parameters; absent = none. */
  readonly references?: readonly SurfaceReference[]
  /**
   * Per referenced surface, its dependants (`surfaceDependants`, design layer): the operations a
   * later cut of the surface is expected from, so it raises no `dfm.surfaceCutAway`. Only
   * surfaces with dependants are listed; absent = none
   * (docs/modes/construction-surfaces.md#check-dfmsurfacecutaway).
   */
  readonly dependants?: Readonly<Record<SurfaceId, readonly string[]>>
  /**
   * Clone groups (v0.4 Clones): per repeated source operation, its id and its instances' ids
   * (`toGeometryInput`). Evaluation subtracts them in clone layers before the other operations
   * and keeps the part after them (docs/architecture/geometry.md#clone-layers); absent = none.
   * Grouping changes only the work, never the solid.
   */
  readonly cloneGroups?: readonly (readonly string[])[]
  /**
   * Edge breaks (chamfers and fillets on the part's edges) that share one state of the part: every
   * other operation before the group's last one (`toGeometryInput`). `evaluatePart` stops there and
   * reads the part's edges (docs/architecture/geometry.md#edges-before-an-edge-break); absent =
   * none. Like `cloneGroups` it changes only the work, never the solid.
   */
  readonly edgeBreaks?: readonly (readonly EdgeBreakEdge[])[]
  /**
   * The part at a step only: where the whole part has its edge breaks that are not made from their
   * loops (`PartEvaluation.breaks`); absent = all from their loops.
   */
  readonly bevels?: readonly EdgeBreakResult[]
  /** The part at a step only: read its edges too, for a picker (`PartAtStep.solidEdges`). */
  readonly readEdges?: true
  /**
   * The part at a step only: operations that do not cut all of their shape. The faces where a cut
   * ends early are on the surface `<operation>.air` (docs/architecture/geometry.md#part-at-a-step).
   */
  readonly limits?: readonly CutLimit[]
}

/**
 * DFM warning codes (docs/modes/design.md#dfm-checks). Geometry checks run in the evaluation
 * (`checks.ts`); parameter and tool checks are synchronous (`dfm.ts`).
 */
export const DFM_WARNING_CODES = [
  // geometry checks (evaluation): docs/architecture/geometry.md#evaluation-checks
  'dfm.loosePiece',
  'dfm.retainedRemoved',
  // a referenced surface a non-dependant cuts away (DF118): docs/modes/construction-surfaces.md
  'dfm.surfaceCutAway',
  // parameter and tool checks: docs/modes/design.md#operations-v01
  'dfm.facingDeep',
  'dfm.pocketNoToolFits',
  'dfm.pocketDeepNarrow',
  'dfm.cornerSharp',
  'dfm.cornerTooSmall',
  'dfm.floorRadiusNoTool',
  'dfm.holeOutsideStock',
  'dfm.holeNoTool',
  'dfm.holeDeep',
  'dfm.slotLeavesStock',
  'dfm.slotOpensStock',
  'dfm.slotNoTool',
  'dfm.tabsNone',
  'dfm.tabsUnused',
  'dfm.tabsThin',
  // one tab alone holds the part (DF1213): docs/modes/design.md#profile-with-tabs
  'dfm.tabsOne',
  // material removed by earlier setups (DF50): docs/modes/plan-v0.2.md#material-removed-by-earlier-setups
  'dfm.tabsThick',
  // tabs over half the material (DF90): docs/modes/design.md#profile-with-tabs
  'dfm.tabsTall',
  // tabs that merge on the tool path (DF811): docs/modes/design.md#tabs-that-merge-df811
  'dfm.tabsMerge',
  // stock a step leaves outside its slot (DF814): docs/modes/design-v0.3.md#steps-blind-side-profiles-df53
  'dfm.profileBandLeft',
  // onion skin: docs/modes/onion-skin.md#checks-and-findings
  'dfm.skinThin',
  'dfm.skinThick',
  // corner reliefs: docs/modes/corner-reliefs.md#checks-dfm
  'dfm.reliefNoTool',
  'dfm.reliefBreaks',
  'dfm.reliefGone',
  'dfm.reliefUnneeded',
  // face access checks (v0.2): docs/modes/design-v0.2.md#dfm-access-checks
  'dfm.reach',
  'dfm.setups',
  // the operation's own tool (v0.2): docs/modes/design-v0.2.md#dfm-with-the-tool
  'dfm.toolUnfit',
  'dfm.toolNotInLibrary',
  // no tool fits at all (hardening DF52): docs/modes/design-v0.2.md#tool-choice-fixes-df51-df52-df54-df55
  'dfm.noFittingTool',
  // a limit the changed stock no longer allows (hardening DF95): docs/modes/design.md#changing-the-stock-df95
  'dfm.stockLimit',
  // shapes (v0.3): docs/modes/design-v0.3.md#dfm-checks-for-shapes
  'dfm.restMaterial',
  'dfm.shapeOutsideFace',
  // DF234 LZ7: a mark (docs/modes/design-mark.md#checks-dfm)
  'dfm.markCutAway',
  'dfm.markFillOpen',
  // DF1359: a surface finish (docs/modes/surface-finish.md#checks)
  'dfm.finishCutAway',
  'dfm.shapeHeavy',
  // roughing passes (DF122): docs/modes/roughing.md#tool-automatic-or-the-users-choice
  'dfm.roughingNoGain',
  // features (v0.4): docs/modes/design-v0.4.md#checks-and-dfm
  'dfm.holeCustomSize',
  // stepped countersink (F7): docs/modes/design-v0.4.md#stepped-countersink-f7-d41
  'dfm.countersinkStepped',
  // chamfer operation (v0.4): docs/modes/design-v0.4.md#chamfer-operation-v04-circular-edges
  'dfm.chamferTooDeep',
  'dfm.chamferNoTool',
  // edge chamfers (E3): docs/modes/edge-chamfers.md#dfm-findings
  'dfm.chamferMeets',
  'dfm.chamferIncomplete',
  // edge breaks (EB1, `operation` = the feature id): docs/plans/proposal-edge-finishes.md#dfm
  'dfm.edgeBreakEmpty',
  'dfm.edgeBreakTarget',
  'dfm.edgeBreakStale',
  // RE3: a later operation takes its edge: docs/plans/proposal-real-edges.md#storing-an-edge
  'dfm.edgeBreakCutAway',
  'dfm.edgeBreakNotCut',
  // DF1336: a stretch whose bevel cannot be made: docs/architecture/geometry.md#a-bevel-that-cannot-be-made
  'dfm.edgeBreakPartly',
  'dfm.edgeBreakBeside',
  // DF1670, DF1671: against its own outline: docs/architecture/geometry.md#the-check-of-an-edge-break
  'dfm.edgeBreakLeft',
  'dfm.edgeBreakInto',
  // DF185: a layer joint's inner glue flat (layer-joints.md § DFM)
  'dfm.jointWallThin',
  // E4b: docs/modes/edge-chamfers.md#implementation-e4b
  'dfm.chamferTabs',
  // fillets (EB6): docs/plans/proposal-edge-finishes.md#implementation-eb6
  'dfm.filletTooDeep',
  'dfm.filletNoTool',
  'dfm.filletMeets',
  'dfm.filletIncomplete',
  // Clones features (v0.4 F5; `operation` = the feature id): docs/modes/features.md#checks-and-dfm
  'dfm.cloneOutsideStock',
  'dfm.cloneDuplicate',
  'dfm.cloneMisplaced',
  'dfm.cloneOverlap',
  'dfm.clonesHeavy',
  // outlines side by side (FR5, DF871): docs/modes/features.md#outlines-side-by-side-fr5
  'dfm.slotIntoOutline',
  'dfm.slotCutsTabs',
  'dfm.slotWebThin',
  // tabs off free sides (v0.4 TB1): docs/modes/design-v0.4.md#tabs-relocate-off-free-sides-tb1
  'dfm.tabsRelocated',
  'dfm.tabsNoHold',
  // Line (E1): docs/modes/engraved-patterns.md#dfm
  'dfm.lineTooDeep',
  'dfm.lineShallow',
  // E4: docs/modes/engraved-patterns.md#implementation-e4
  'dfm.lineMerge',
  // engraved pattern (E3, `operation` = the feature id): docs/modes/engraved-patterns.md#dfm
  'dfm.engravingEmpty',
  'dfm.engravingHeavy',
  'dfm.textMissingGlyphs',
  // an item of a named shape taken away whole (DF1405): docs/modes/design-v0.3.md#an-item-that-is-gone-df1405
  'dfm.shapeItemGone',
  'dfm.textFont',
  'dfm.textNarrow',
  // DF350: grooves cut into another feature (docs/modes/engraved-patterns.md#dfm)
  'dfm.engravingCutsInto',
  // patterns P1 (`operation` = the feature id): docs/modes/patterns.md#dfm
  'dfm.patternEmpty',
  'dfm.patternHeavy',
  'dfm.patternThinWeb',
  // DF350: cells cut into another feature (docs/modes/patterns.md#dfm)
  'dfm.patternCutsInto',
  // heatsink presets H1: docs/modes/pattern-presets.md#dfm-heatsinks-in-aluminium
  'dfm.patternTallWeb',
  // split parts 4a (`operation` = the split id, `params.rule` the rule): docs/modes/split-parts.md#dfm-near-a-split
  'design.split',
  // part frame PF1 (`operation` = the part id, except outsidePart's and outlineMismatch's):
  // docs/plans/proposal-stock-and-part.md#implementation-pf1
  'dfm.partOutsideStock',
  'dfm.outsideBar',
  'dfm.outsidePart',
  'dfm.outlineMismatch',
  'dfm.notCutFree',
  // shared stock PF5 (`operation` = the part id for partsOverlap, the operation's for
  // cutsOtherPart): docs/plans/proposal-stock-and-part.md#implementation-pf5
  'dfm.partsOverlap',
  'dfm.cutsOtherPart',
  // `operation` = 'stock': docs/modes/reference-model.md#match-with-the-model
  'dfm.modelDiffers',
] as const
export type DfmWarningCode = (typeof DFM_WARNING_CODES)[number]

/** A suggested value for the warning's parameter (mm; formatted in the project unit system). */
export interface DfmSuggestion {
  readonly relation: 'atLeast' | 'atMost'
  readonly value: number
}

/** One DFM warning: never blocks, derived on every evaluation, never stored. */
/**
 * A construction surface (docs/modes/construction-surfaces.md#resolution): referenced, defined
 * by the surface table, and with no triangles in the evaluated part. Its level still holds.
 */
export interface ConstructionSurface {
  readonly surface: SurfaceId
  /** Later operations that cut it away (its slab), in operation order. */
  readonly consumedBy: readonly string[]
  /** The operation parameters that refer to it. */
  readonly referencedBy: readonly { readonly operationId: string; readonly param: string }[]
  /**
   * The face's region at its level in its owner's face frame: `z` (0 at the stock face, negative
   * below it) and boundary loops of `[u, v]` points.
   */
  readonly patch: {
    readonly direction: Direction
    readonly z: number
    readonly loops: readonly (readonly Vec2[])[]
  }
}

export interface DfmWarning {
  readonly code: DfmWarningCode
  /** `warning`: likely a problem; `info`: worth knowing (e.g. needs pecking). */
  readonly severity: 'warning' | 'info'
  /** English text with values in mm; the UI may re-render it from `code` + `params`. */
  readonly message: string
  /** Id of the operation the warning is about. */
  readonly operation: string
  /** Its parameter (`tabs`, `shape.cornerRadius`, …), when one is to blame. */
  readonly parameter?: string
  /** Values for the message; `at` = `[u, v]` of a marker in the face frame (v0.3 shapes). */
  readonly params: Readonly<
    Record<string, number | string | boolean | readonly string[] | readonly number[]>
  >
  readonly suggestion?: DfmSuggestion
}

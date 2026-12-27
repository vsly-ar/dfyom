/**
 * Operation constraints (design.md "Constraints" columns): pure parameter checks, run
 * synchronously in every design command. Violations are `model.invariant` issues with parameter
 * paths. DFM warnings (tool library, geometry) are task 2.8.
 * Doc: docs/modes/design.md#operations-v01, docs/modes/design.md#implementation-task-25,
 * docs/modes/design-v0.2.md#dfm-access-checks (limits along the face normal),
 * docs/modes/design-v0.3.md#operations-that-take-a-shape (named shapes, `on`, tab positions)
 */
import { type Issue, issueSummary } from '../../shared/errors/app-error'
import { fail, Ok, type AppResult, type Option } from '../../shared/result'
import { DIRECTION, oppositeDirection, stockFaceDirection, type Direction } from '../geometry/face'
import type { Stock } from '../library/stock'
import type { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import {
  bottomEdgeFace,
  farEdgeFace,
  chamferEdgeKind,
  chamferEdgeKindOf,
  filletEdge,
  isBottomChamfer,
  isInlinePath,
  isStockEdgeId,
  type LineTabs,
  type Point,
  type Operation,
  type Part,
  type ProfileSkin,
  type RoughingMargins,
  type Shape,
} from './operation'
import { anchorOffset } from './anchor'
import { planeRefusal } from './plane'
import type { Reliefs } from './reliefs'
import { roundRadiusHolds } from './round'
import { circleThrough, INLINE_MIN_LENGTH } from './line-inline'
import { slopeFall } from './slope-depth'
import { spotDiameter } from './spot'
import { CHAMFER_MILL_ANGLE } from '../library/tool.dto'
import type { Vec2 } from '../geometry/model'
import { slotCoversOpening, STOCK_TOP, SurfaceTable, type SurfaceEntry } from './surfaces'
import { floorStart } from './floor-start'
import { minOf } from '../../shared/long-arrays'

const ZERO = Rational.ZERO
const HALF = Rational.create(1n, 2n).unwrap()
const MIN_POINT_ANGLE = Rational.int(60n)
const MAX_POINT_ANGLE = Rational.int(180n)
/** Chamfer included angle (design-v0.4.md § Chamfer operation). */
const MIN_CHAMFER_ANGLE = Rational.int(60n)
const MAX_CHAMFER_ANGLE = Rational.int(120n)
/** Smallest terrace height of a stepped chamfer, mm (design-v0.4.md § Stepped countersink). */
const MIN_CHAMFER_STEPDOWN = Rational.create(1n, 10n).unwrap()

class Checker {
  readonly issues: Issue[] = []
  check(ok: boolean, path: string, rule: string, message: string, params?: object): void {
    if (!ok)
      this.issues.push({
        path: path.split('.').map((s) => (/^\d+$/.test(s) ? Number(s) : s)),
        rule,
        message,
        ...(params === undefined ? {} : { params: params as Record<string, unknown> }),
      })
  }
  positive(q: Quantity, path: string): boolean {
    const ok = q.exact.compare(ZERO) > 0
    this.check(ok, path, 'positive', 'must be greater than 0', { actual: q.canonical })
    return ok
  }
}

/**
 * What validation needs of an operation's named shape (placement.ts `shapeFacts`): whether it is
 * an open path (from the definition), and with the 2D port its loop count (pieces + holes) and the
 * length of its loop or path (mm). Without the port only `open` is known; the checks that need the
 * rest are skipped (a plan command re-checking a part has no port).
 */
export interface ShapeFacts {
  readonly open: boolean
  readonly loops?: number
  /**
   * The length of its loop or path (mm); FR6: of a region of several outlines, their lengths
   * added in region order (what tab positions are measured along).
   */
  readonly length?: number
  /** FR6: the outer loops' lengths in region order (one per outline); absent = one loop. */
  readonly outlines?: readonly number[]
  /** FR6: holes of the region (loops inside an outline). */
  readonly holes?: number
  /**
   * FR6: a blind profile on a floor: the area (mm²) of its slot band that lies off that floor
   * (`design/floor-start.ts`); absent when it stands on a face or the port is missing. Set for
   * every shape kind, so factsOf merges it into a v0.1 shape's facts.
   */
  readonly offFloor?: number
  /**
   * DF1196: the placed bounds (face frame) of a rotated or named shape whose sloped floor starts
   * above its surface; read by the `slopeCutsNothing` rule.
   */
  readonly bounds?: { readonly min: Vec2; readonly max: Vec2 }
}

/** Facts of the named shapes by operation id. */
export type ShapeFactsTable = ReadonlyMap<string, ShapeFacts>

/** Facts of any shape: v0.1 shapes (rotated too) are one closed loop of a known perimeter. */
function factsOf(op: { id: string; shape: Shape }, table?: ShapeFactsTable): ShapeFacts {
  const own = table?.get(op.id)
  if (op.shape.kind !== 'named')
    return {
      open: false,
      loops: 1,
      length: shapePerimeter(op.shape),
      ...(own?.offFloor === undefined ? {} : { offFloor: own.offFloor }),
    }
  return own ?? { open: false }
}

/** FR6: slot band area off its floor (mm²) that still counts as on it (offset round-off). */
const OFF_FLOOR_AREA = 0.01

/**
 * Shape size > 0 and 0 ≤ cornerRadius ≤ min(length, width)/2 (= with Round, `roundRadius`);
 * returns whether it is valid. A named
 * shape's own values are checked by the shape commands (shapes.md).
 */
/**
 * DF145: a band's width is > 0 and at most the face's extent across its edge (`bandWidth`); a
 * shape region is checked as a pocket's shape (paths `shape.*`).
 */
function checkFacingRegion(
  c: Checker,
  op: Extract<Operation, { kind: 'facing' }>,
  direction: Direction,
  stock: Stock,
  facts: ShapeFactsTable | undefined,
): void {
  const r = op.region
  if (r === undefined) return
  if (r.kind === 'shape') {
    checkShape(c, r.shape)
    c.check(
      !factsOf({ id: op.id, shape: r.shape }, facts).open,
      'shape',
      'openNeedsOn',
      'an open path needs a profile on',
    )
    return
  }
  const path = 'region.band.width'
  if (!c.positive(r.width, path)) return
  const d = DIRECTION[direction]
  const across = stock[r.edge === 'front' || r.edge === 'back' ? d.vSize : d.uSize]
  c.check(
    r.width.exact.compare(across.exact) <= 0,
    path,
    'bandWidth',
    `must be at most the face's extent across the ${r.edge} edge`,
    { max: across.canonical, actual: r.width.canonical },
  )
}

function checkShape(c: Checker, s: Shape): boolean {
  if (s.kind === 'named') return true
  if (s.kind === 'circle') return c.positive(s.diameter, 'shape.diameter')
  const l = c.positive(s.length, 'shape.length')
  const w = c.positive(s.width, 'shape.width')
  if (!l || !w) return false
  const max = (s.length.exact.compare(s.width.exact) < 0 ? s.length : s.width).exact.mul(HALF)
  const r = s.cornerRadius.exact
  const ok = r.compare(ZERO) >= 0 && r.compare(max) <= 0
  c.check(
    ok,
    'shape.cornerRadius',
    'cornerRadiusRange',
    'must be between 0 and half the narrowest size',
    { min: 0, max: max.toNumber(), actual: s.cornerRadius.canonical },
  )
  // DF120: the commands keep a Round radius derived; this guards hand-edited records
  if (ok && s.round === true) {
    const held = roundRadiusHolds(s.length, s.width, s.cornerRadius)
    c.check(held, 'shape.cornerRadius', 'roundRadius', 'must be half the narrowest size (Round)', {
      expected: max.toNumber(),
      actual: s.cornerRadius.canonical,
    })
    return held
  }
  return ok
}

/**
 * `on.level − depth` must stay above the opposite stock face along the normal (`stock.bottom` on
 * the top face): depth < on's face z + the stock extent along `n`.
 */
function checkAboveBottom(
  c: Checker,
  path: string,
  on: SurfaceEntry,
  depth: Quantity,
  extent: Rational,
) {
  const maxDepth = on.faceZ.add(extent)
  c.check(
    depth.exact.compare(maxDepth) < 0,
    path,
    'aboveStockBottom',
    on.direction === '+z'
      ? 'must end above the stock bottom'
      : 'must end before the opposite stock face',
    { max: maxDepth.toNumber(), actual: depth.canonical },
  )
}

/**
 * SM-10c: the stock below a pocket on a user plane under its own footprint (a disc about its
 * anchor point that holds the shape at any rotation, `SurfaceTable.extentUnder`); a named shape's
 * extent is not known here, so it keeps the deepest material below the plane (`extent`).
 */
function footprintExtent(
  table: SurfaceTable,
  on: SurfaceEntry,
  shape: Shape,
  extent: Rational,
): Rational {
  if (on.plane === undefined || shape.kind === 'named') return extent
  const [du, dv] = anchorOffset(shape)
  const half =
    shape.kind === 'circle'
      ? shape.diameter.canonical / 2
      : Math.hypot(shape.length.canonical, shape.width.canonical) / 2
  const radius = Math.hypot(du.toNumber(), dv.toNumber()) + half
  return table.extentUnder(
    on,
    [shape.center[0].exact.toNumber(), shape.center[1].exact.toNumber()],
    radius,
  )
}

/**
 * DF280: a sloped floor's plane is a user plane of the operation's face (the operation itself on
 * an axis face, `slopePlane`); a plain blind pocket (floor radius 0) or a facing (`slopeKind`).
 * DF572 (SF8, breakout): the floor may run out through the stock bottom; only its shallowest point
 * (the depth) must end above it, which the pocket's and the facing's own depth rules check.
 * Doc: docs/modes/sloped-floor.md#model
 */
function checkSlope(
  c: Checker,
  op: Extract<Operation, { kind: 'pocket' | 'facing' }>,
  on: SurfaceEntry | undefined,
  table: SurfaceTable,
): void {
  const plane = table.get(op.slope!).unwrapOr(undefined as unknown as SurfaceEntry)
  const tilt = table.planeTilt(op.slope!)
  const ok =
    plane !== undefined &&
    tilt !== undefined &&
    on !== undefined &&
    on.plane === undefined &&
    plane.direction === on.direction
  c.check(ok, 'slope', 'slopePlane', "must be a plane of the operation's face", {
    actual: op.slope!,
  })
  const kindOk =
    op.kind === 'facing' ||
    (op.through !== true &&
      // DF280 slice 3: a sloped pocket's own roughing (its `rough` pass, machining view) slopes too
      (op.roughing !== true || op.roughingOf !== undefined) &&
      // DF1194: a Clones instance slopes as its source; other features' own pockets do not
      op.owner.mapOr(true, (o) => /^clones[1-9]\d*$/.test(o.featureId)) &&
      op.floorRadius.exact.compare(ZERO) === 0)
  c.check(
    kindOk,
    'slope',
    'slopeKind',
    'a sloped floor is for a blind pocket with floor radius 0 or a facing',
  )
}

/** The least depth (mm) a sloped floor must reach below `on` to count as a cut. */
const SLOPE_LEAST_CUT = 1e-3

/**
 * DF1196: a sloped floor may start above `on` (a negative depth): it runs out in the surface. Its
 * deepest point over the region must lie below `on`, else nothing is cut (ND3). `bounds`: a rotated
 * or named shape's, with the 2D port only.
 * Doc: docs/modes/sloped-floor.md#negative-depth-a-slope-that-runs-out-df1196
 */
function checkRunOut(
  c: Checker,
  op: Extract<Operation, { kind: 'pocket' | 'facing' }>,
  table: SurfaceTable,
  stock: Stock,
  bounds: ShapeFacts['bounds'],
): void {
  if (op.depth.exact.compare(ZERO) >= 0) return
  const fall = slopeFall(op, table, stock, bounds)
  if (fall === undefined) return
  // rounded towards 0, so the stated depth is one that cuts
  const min = -Math.floor((fall - SLOPE_LEAST_CUT) * 100) / 100
  c.check(
    op.depth.canonical + fall >= SLOPE_LEAST_CUT,
    'depth',
    'slopeCutsNothing',
    `cuts nothing: the slope stays above the surface; it starts to cut below ${min} mm`,
    { min, actual: op.depth.canonical },
  )
}

function nonNegative(c: Checker, q: Quantity, path: string): boolean {
  const ok = q.exact.compare(ZERO) >= 0
  c.check(ok, path, 'nonNegative', 'must be 0 or more', { actual: q.canonical })
  return ok
}

/** "stock thickness" on ±z, else the stock size along the normal (messages). */
const extentName = (d: Direction): string =>
  d === '+z' || d === '-z' ? 'the stock thickness' : 'the stock size along the face normal'

/** Perimeter of a v0.1 shape, rotated or not (float64 mm). */
export function shapePerimeter(s: Exclude<Shape, { kind: 'named' }>): number {
  if (s.kind === 'circle') return Math.PI * s.diameter.canonical
  const r = s.cornerRadius.canonical
  return 2 * (s.length.canonical + s.width.canonical) - 8 * r + 2 * Math.PI * r
}

/**
 * `tabs.positions` (design-v0.3.md#tabs-on-shapes): none on an open path or a blind groove
 * (`tabsNotAllowed`); each within the loop (`tabOutside`, 0 ≤ s < length); no two closer than the
 * tab width around the loop (`tabsOverlap`). Positions need the loop length: skipped without it.
 */
function checkTabPositions(
  c: Checker,
  tabs: { readonly positions: Option<readonly Quantity[]> },
  facts: ShapeFacts,
  blind: boolean,
  width: number,
): void {
  if (tabs.positions.isNone()) return
  const positions = tabs.positions.unwrap()
  if (facts.open || blind) {
    c.check(
      false,
      'tabs.positions',
      'tabsNotAllowed',
      'tabs hold a through cut of a closed loop only',
    )
    return
  }
  const L = facts.length
  if (L === undefined) return
  let inside = true
  positions.forEach((p, i) => {
    const ok = p.canonical >= 0 && p.canonical < L
    inside &&= ok
    c.check(ok, `tabs.positions.${i}`, 'tabOutside', 'must be between 0 and the loop length', {
      min: 0,
      max: L,
      actual: p.canonical,
    })
  })
  if (!inside || positions.length < 2) return
  // FR6: positions run along the outlines one after the other; each outline is its own loop
  const lengths = facts.outlines ?? [L]
  const gaps: number[] = []
  let start = 0
  for (const len of lengths) {
    const sorted = positions
      .map((p) => p.canonical)
      .filter((p) => p >= start && p < start + len)
      .sort((a, b) => a - b)
    sorted.forEach((s, i) =>
      gaps.push((i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + len) - s),
    )
    start += len
  }
  if (gaps.length === 0) return
  const min = Math.min(...gaps)
  c.check(min >= width, 'tabs.positions', 'tabsOverlap', 'tabs must not overlap along the loop', {
    min: width,
    actual: min,
  })
}

/**
 * DF1198 LC4: a Line's tabs: only of a cut through along closed paths (`lineTabs`), a whole number
 * per loop, that fit on the shortest loop, thinner than the stock.
 * Doc: docs/modes/engraved-patterns.md#implementation-lc-3
 */
function checkLineTabs(
  c: Checker,
  through: boolean,
  tabs: LineTabs,
  facts: ShapeFacts | undefined,
  T: Pick<Quantity, 'exact' | 'canonical'>,
  direction: Direction,
): void {
  if (!through || facts?.open === true)
    return c.check(false, 'tabs', 'lineTabs', 'tabs hold a cut through along closed paths only')
  const n = tabs.count.canonical
  const whole = tabs.count.exact.den === 1n
  c.check(whole, 'tabs.count', 'integer', 'must be a whole number', { actual: n })
  c.check(n >= 0, 'tabs.count', 'nonNegative', 'must be 0 or more', { actual: n })
  const shortest = facts?.outlines === undefined ? undefined : minOf(facts.outlines)
  if (c.positive(tabs.width, 'tabs.width') && whole && n > 0 && shortest !== undefined)
    c.check(
      n * tabs.width.canonical < shortest,
      'tabs.width',
      'tabsFit',
      'all tabs must fit on the perimeter',
      { max: shortest / n, actual: tabs.width.canonical },
    )
  if (c.positive(tabs.thickness, 'tabs.thickness'))
    c.check(
      tabs.thickness.exact.compare(T.exact) < 0,
      'tabs.thickness',
      'lessThanStockThickness',
      `must be less than ${extentName(direction)}`,
      { max: T.canonical, actual: tabs.thickness.canonical },
    )
}

/**
 * DF122: a roughing pass's stock to leave: the wall ≥ 0, the floor ≥ 0 (> 0 for a through
 * profile's skin, `skin`) and under `depth` (none for a through pocket).
 * Doc: docs/modes/roughing.md#stock-to-leave-wall-and-floor
 */
function checkRoughingPass(
  c: Checker,
  pass: RoughingMargins | undefined,
  depth: { readonly exact: Quantity['exact']; readonly canonical: number } | undefined,
  skin = false,
): void {
  if (pass?.wall !== undefined)
    c.check(pass.wall.canonical >= 0, 'roughing.wall', 'nonNegative', 'must be 0 or more', {
      min: 0,
      actual: pass.wall.canonical,
    })
  if (pass?.floor !== undefined)
    c.check(
      (skin ? pass.floor.canonical > 0 : pass.floor.canonical >= 0) &&
        (depth === undefined || pass.floor.exact.compare(depth.exact) < 0),
      'roughing.floor',
      'floorRange',
      skin
        ? 'must be more than 0 (the skin holds the part) and less than the thickness'
        : 'must be 0 or more and less than the depth',
      {
        min: 0,
        ...(depth === undefined ? {} : { max: depth.canonical }),
        actual: pass.floor.canonical,
      },
    )
}

/**
 * Constraint issues of the operation at `index` (its `on` must be a valid target of the stock or
 * an earlier operation).
 */
export function operationIssues(
  ops: readonly Operation[],
  index: number,
  stock: Stock,
  table: SurfaceTable = SurfaceTable.build(ops, stock),
  shapeFacts?: ShapeFactsTable,
): Issue[] {
  const c = new Checker()
  const op = ops[index]!
  // a facing or profile starts from a stock face (design-v0.2.md decision 10); FR6: a blind
  // profile may start on a pocket's or a whole-face facing's floor (floorStarts)
  const floors = op.kind === 'profile' && op.depth.isSome() && op.skin === undefined
  const stockOnly = op.kind === 'facing' || op.kind === 'profile'
  const targets = table
    .before(index)
    .filter(
      (e) =>
        e.onTarget && (!stockOnly || e.owner < 0 || (floors && floorStart(ops, e) !== undefined)),
    )
  const on = targets.find((e) => e.id === op.on)
  // DF138 F4: a facing or profile on an earlier floor gets the next step (its stock face and the
  // floor's depth to add)
  const floor = on === undefined ? table.before(index).find((e) => e.id === op.on) : undefined
  const face = floor && targets.find((e) => e.owner < 0 && e.direction === floor.direction)
  const below = floor === undefined ? 0 : Math.round(-floor.faceZ.toNumber() * 1000) / 1000
  const faces = targets.filter((e) => e.owner < 0).map((e) => e.id)
  // FT8: a sloped floor is no target; the ways out
  const base = floor === undefined || floor.owner < 0 ? undefined : ops[floor.owner]
  const sloped =
    (base?.kind === 'facing' || base?.kind === 'pocket') && floor?.id === `${base.id}.floor`
      ? base.slope
      : undefined
  c.check(
    on !== undefined,
    'on',
    'onSurface',
    sloped !== undefined
      ? `${op.on} is sloped: put this operation before ${base!.id}, or on ${sloped}`
      : stockOnly
        ? op.kind === 'profile' && floor !== undefined && floorStart(ops, floor) !== undefined
          ? // FR6: a through cut, its tabs and an onion skin stand on a stock face
            `must be a stock face (${faces.join(', ')}): only a blind profile starts on a floor; give it a depth, or use on ${face?.id ?? faces[0]} and add ${op.on}'s depth below it (${below} mm) to depth`
          : face !== undefined
            ? `must be a stock face${floors ? " or a pocket's floor" : ''} (${targets.map((e) => e.id).join(', ')}): a ${op.kind} starts from the stock; use on ${face.id} and add ${op.on}'s depth below it (${below} mm) to depth`
            : `must be a stock face${floors ? " or a pocket's floor" : ''} (${targets.map((e) => e.id).join(', ')})`
        : 'must be a stock face or a floor or tab top of an earlier operation',
    { allowed: targets.map((e) => e.id), actual: op.on },
  )
  const direction = on?.direction ?? '+z'
  /** Stock extent along the normal of `on` (the thickness on the top face; below a plane). */
  const extent = on === undefined ? table.extent(direction) : table.extentOf(on)
  const T = { exact: extent, canonical: extent.toNumber() }
  // SM-10b: a whole-face facing, a blind pocket or a drilling may stand on a user plane
  const plane = on?.plane
  const refusal = plane === undefined ? undefined : planeRefusal(op)
  c.check(refusal === undefined, 'on', 'planeOperation', refusal ?? '', { plane })
  switch (op.kind) {
    case 'facing':
      // on a plane (through its hinge edge, STQ7) depth 0 faces the bevel exactly
      // DF280: a sloped facing's depth 0 is its plane (sloped-floor.md#model); DF1196: negative,
      // it runs out in the face
      if (
        op.slope !== undefined ||
        (plane !== undefined ? nonNegative(c, op.depth, 'depth') : c.positive(op.depth, 'depth'))
      )
        c.check(
          op.depth.exact.compare(T.exact) < 0,
          'depth',
          'lessThanStockThickness',
          `must be less than ${extentName(direction)}`,
          { max: T.canonical, actual: op.depth.canonical },
        )
      checkFacingRegion(c, op, direction, stock, shapeFacts)
      break
    case 'pocket': {
      checkShape(c, op.shape)
      checkReliefs(c, op.reliefs)
      c.check(
        !factsOf(op, shapeFacts).open,
        'shape',
        'openNeedsOn',
        'an open path needs a profile on',
      )
      // DF280: a sloped floor may start at the `on` surface (depth 0 at its shallowest point) or,
      // DF1196, above it
      const depthOk = op.slope !== undefined || c.positive(op.depth, 'depth')
      // a through pocket (patterns P4) goes through the opposite face by definition
      // SM-10c: on a plane, the material below the pocket's own footprint
      if (depthOk && on !== undefined && op.through !== true)
        checkAboveBottom(c, 'depth', on, op.depth, footprintExtent(table, on, op.shape, T.exact))
      // DF122: a roughing pass's stock to leave: ≥ 0, the floor's under the depth (roughing.md)
      checkRoughingPass(
        c,
        op.roughingPass,
        // DF1196: a floor that starts above its surface limits nothing at its shallowest point
        op.through === true || op.depth.canonical < 0 ? undefined : op.depth,
      )
      const f = op.floorRadius.exact
      if (op.shape.kind === 'named') {
        // a named shape's corners are its own: the floor fillet waits for G1 (design-v0.3.md)
        c.check(
          f.compare(ZERO) === 0,
          'floorRadius',
          'floorRadiusShape',
          'must be 0 for a named shape',
          {
            max: 0,
            actual: op.floorRadius.canonical,
          },
        )
        break
      }
      const limits = [op.depth.exact.compare(ZERO) < 0 ? ZERO : op.depth.exact]
      limits.push(
        op.shape.kind === 'circle'
          ? op.shape.diameter.exact.mul(HALF)
          : op.shape.cornerRadius.exact,
      )
      const max = limits.reduce((a, b) => (a.compare(b) < 0 ? a : b))
      c.check(
        f.compare(ZERO) >= 0 && f.compare(max) <= 0,
        'floorRadius',
        'floorRadiusRange',
        op.shape.kind === 'circle'
          ? 'must be between 0 and the smaller of depth and diameter/2'
          : 'must be between 0 and the smaller of depth and cornerRadius',
        { min: 0, max: max.toNumber(), actual: op.floorRadius.canonical },
      )
      break
    }
    case 'drilling': {
      c.positive(op.diameter, 'diameter')
      const spot = op.bottom === 'spot'
      const usesDepth = op.bottom !== 'through' && !spot
      c.check(
        usesDepth === op.depth.isSome(),
        'depth',
        usesDepth ? 'required' : 'notForBottom',
        usesDepth
          ? `is required for a ${op.bottom} bottom`
          : spot
            ? 'is not stored for a spot: its diameter at the surface is its size'
            : 'is not used for a through hole',
      )
      if (usesDepth && op.depth.isSome()) {
        const depth = op.depth.unwrap()
        if (c.positive(depth, 'depth') && on !== undefined)
          checkAboveBottom(
            c,
            'depth',
            on,
            depth,
            on.plane === undefined
              ? T.exact
              : table.extentUnder(
                  on,
                  [op.center[0].exact.toNumber(), op.center[1].exact.toNumber()],
                  op.diameter.canonical / 2,
                ),
          )
      }
      if (spot && op.pointAngle.isSome()) {
        const angle = op.pointAngle.unwrap().canonical
        const { min, max } = CHAMFER_MILL_ANGLE
        const inRange = angle >= min && angle <= max
        c.check(inRange, 'pointAngle', 'range', `must be between ${min}° and ${max}°`, {
          min,
          max,
          actual: angle,
        })
        if (inRange && on !== undefined && op.diameter.canonical > 0) {
          const below = on.faceZ
            .add(
              on.plane === undefined
                ? T.exact
                : table.extentUnder(
                    on,
                    [op.center[0].exact.toNumber(), op.center[1].exact.toNumber()],
                    op.diameter.canonical / 2,
                  ),
            )
            .toNumber()
          const deepest = spotDiameter(below, angle)
          c.check(
            op.diameter.canonical < deepest,
            'diameter',
            'aboveStockBottom',
            `the spot's tip must end above the stock bottom: at most Ø${round3(deepest)} mm`,
            { max: deepest, actual: op.diameter.canonical },
          )
        }
        if (plane !== undefined && op.on === plane)
          c.check(
            ops
              .slice(0, index)
              .some((o) => o.kind === 'facing' && o.on === plane && o.region === undefined),
            'on',
            'planeSpotFaced',
            `face ${plane} first: a spot is measured from the surface the V-bit meets`,
            { plane },
          )
        break
      }
      const point = op.bottom === 'drillPoint' || spot
      c.check(
        point === op.pointAngle.isSome(),
        'pointAngle',
        point ? 'required' : 'notForBottom',
        point ? `is required for a ${op.bottom} bottom` : 'is only used for a drillPoint bottom',
      )
      if (point && op.pointAngle.isSome()) {
        const a = op.pointAngle.unwrap()
        c.check(
          a.exact.compare(MIN_POINT_ANGLE) >= 0 && a.exact.compare(MAX_POINT_ANGLE) <= 0,
          'pointAngle',
          'range',
          'must be between 60° and 180°',
          { min: 60, max: 180, actual: a.canonical },
        )
      }
      break
    }
    case 'profile': {
      const shapeOk = checkShape(c, op.shape)
      const facts = factsOf(op, shapeFacts)
      c.positive(op.slotWidth, 'slotWidth')
      const groove = op.side === 'on'
      c.check(groove || !facts.open, 'side', 'openNeedsOn', 'an open path is cut on its line', {
        allowed: ['on'],
      })
      // FR6: an outside profile cuts every outline of its shape (each one part); holes would be
      // cut in the same go as the outline that frees the part, so they are refused
      const outlines = facts.outlines?.length ?? 1
      if (op.side === 'outside')
        c.check(
          (facts.holes ?? 0) === 0,
          'shape',
          'profileOneLoop',
          'an outside profile cuts outlines only: cut the holes with an inside profile',
          { actual: facts.loops },
        )
      else
        c.check(
          facts.loops === undefined || facts.loops === 1,
          'shape',
          'profileOneLoop',
          `${op.side === 'on' ? 'a groove' : 'an inside profile'} cuts one loop: use a pocket for a shape with holes or several pieces`,
          { actual: facts.loops },
        )
      checkReliefs(c, op.reliefs, !groove)
      c.check(
        op.reliefs === undefined || outlines === 1,
        'reliefs',
        'reliefsOneOutline',
        'corner reliefs need a shape of one outline',
        { actual: outlines },
      )
      // FR6: a blind profile on a floor: its slot band lies on that floor
      c.check(
        facts.offFloor === undefined || facts.offFloor <= OFF_FLOOR_AREA,
        'on',
        'slotOffFloor',
        `the slot reaches past ${op.on} (${Math.round((facts.offFloor ?? 0) * 100) / 100} mm²): the tool would enter full material from the side; move the outline onto the floor or start on a stock face`,
        { actual: facts.offFloor ?? 0, max: OFF_FLOOR_AREA },
      )
      const blind = op.depth.isSome()
      if (blind) {
        // any side may stop at a depth: a blind groove (`on`) or a step (DF53,
        // docs/modes/design-v0.3.md#steps-blind-side-profiles-df53)
        const depth = op.depth.unwrap()
        // DF407: on a plane, the material below the profile's own footprint (as a pocket's)
        if (c.positive(depth, 'depth') && on?.plane !== undefined)
          checkAboveBottom(c, 'depth', on, depth, footprintExtent(table, on, op.shape, T.exact))
        // FR6: on a floor, the material below it
        else if (depth.canonical > 0 && on !== undefined && on.owner >= 0)
          checkAboveBottom(c, 'depth', on, depth, T.exact)
        else if (depth.canonical > 0)
          c.check(
            depth.exact.compare(T.exact) < 0,
            'depth',
            'lessThanStockThickness',
            `must be less than ${extentName(direction)}`,
            { max: T.canonical, actual: depth.canonical },
          )
      }
      // the tabs of a skinned profile are kept, not built: their rules wait until they are back
      const skinned = op.skin !== undefined
      if (op.skin !== undefined) checkSkin(c, op, op.skin, facts, T)
      if (!skinned) checkTabPositions(c, op.tabs, facts, blind, op.tabs.width.canonical)
      // DF122 R4: roughing for inside/outside profiles (a groove is the tool's width); a through
      // profile's floor margin (its skin) under the stock extent
      if (op.roughingPass !== undefined) {
        c.check(
          !groove,
          'roughing',
          'notForGroove',
          'roughing is for inside and outside profiles',
          {
            allowed: ['inside', 'outside'],
          },
        )
        checkRoughingPass(
          c,
          op.roughingPass,
          op.depth.isSome() ? op.depth.unwrap() : T,
          op.depth.isNone(),
        )
      }
      const count = op.tabs.count
      const integer = count.exact.den === 1n
      c.check(integer, 'tabs.count', 'integer', 'must be a whole number', {
        actual: count.canonical,
      })
      c.check(count.exact.compare(ZERO) >= 0, 'tabs.count', 'nonNegative', 'must be 0 or more', {
        actual: count.canonical,
      })
      // no tabs are built when an inside slot covers the opening, so their width cannot conflict
      if (
        c.positive(op.tabs.width, 'tabs.width') &&
        shapeOk &&
        integer &&
        count.canonical > 0 &&
        op.tabs.positions.isNone() &&
        !skinned &&
        !blind &&
        !facts.open &&
        facts.length !== undefined &&
        !slotCoversOpening(op)
      ) {
        // FR6: each outline takes `count` tabs: the shortest must hold them
        const perimeter = facts.outlines === undefined ? facts.length : minOf(facts.outlines)
        c.check(
          count.canonical * op.tabs.width.canonical < perimeter,
          'tabs.width',
          'tabsFit',
          'all tabs must fit on the perimeter',
          { max: perimeter / count.canonical, actual: op.tabs.width.canonical },
        )
      }
      if (c.positive(op.tabs.thickness, 'tabs.thickness') && !skinned)
        c.check(
          op.tabs.thickness.exact.compare(T.exact) < 0,
          'tabs.thickness',
          'lessThanStockThickness',
          `must be less than ${extentName(direction)}`,
          { max: T.canonical, actual: op.tabs.thickness.canonical },
        )
      break
    }
    case 'surfaceFinish': {
      if (op.shape !== undefined) {
        checkShape(c, op.shape)
        c.check(
          !factsOf({ id: op.id, shape: op.shape }, shapeFacts).open,
          'shape',
          'openNeedsOn',
          'an open path has no area',
        )
      }
      if (on === undefined || on.owner < 0) break
      // (a sloped floor is no target at all, `onSurface`)
      const base = ops[on.owner]
      const floor = (base?.kind === 'facing' || base?.kind === 'pocket') && !on.id.includes('.tab')
      c.check(
        floor,
        'on',
        'finishFace',
        'must be a stock face or the floor of a facing or pocket',
        {
          actual: op.on,
        },
      )
      break
    }
    case 'line': {
      // every depth > 0 and above the stock's far face (engraved-patterns.md § Line operation)
      const depths: [string, Quantity][] =
        op.depth.kind === 'through'
          ? []
          : op.depth.kind === 'constant'
            ? [['depth', op.depth.depth]]
            : op.depth.kind === 'ramp'
              ? [
                  ['depth.start', op.depth.start],
                  ['depth.end', op.depth.end],
                ]
              : [
                  ['depth.min', op.depth.min],
                  ['depth.max', op.depth.max],
                ]
      for (const [path, q] of depths)
        if (c.positive(q, path) && on !== undefined) checkAboveBottom(c, path, on, q, T.exact)
      // E2: level 0 is `min`, level 1 `max`; a blend is a length ≥ 0
      if (op.depth.kind === 'levels')
        c.check(
          op.depth.min.exact.compare(op.depth.max.exact) <= 0,
          'depth.min',
          'minAboveMax',
          'must not be deeper than max',
          { min: op.depth.min.canonical, max: op.depth.max.canonical },
        )
      if (op.blend.isSome())
        c.check(
          op.blend.unwrap().exact.compare(ZERO) >= 0,
          'blend',
          'nonNegative',
          'must be 0 or more',
          {
            actual: op.blend.unwrap().canonical,
          },
        )
      // DF1198 LC2: levels are an engraving's; a Cut has one depth, or one at each end
      if (op.cut === true)
        c.check(
          op.depth.kind !== 'levels',
          'depth',
          'lineCutLevels',
          'depths by shape levels are for an engraved Line; a cut one is constant, start to end or through',
        )
      if (op.tabs !== undefined)
        checkLineTabs(c, op.depth.kind === 'through', op.tabs, shapeFacts?.get(op.id), T, direction)
      for (const [i, p] of op.paths.entries()) {
        if (isInlinePath(p)) {
          // DF147 SL2: an inline Straight / Arc is the Line's only path, not a point, not a line
          c.check(
            op.paths.length === 1,
            `paths.${i}`,
            'inlineAlone',
            'a straight line or arc is the only path of its Line',
          )
          const pt = (q: Point): Vec2 => [q[0].canonical, q[1].canonical]
          const s = pt(p.start)
          const e = pt(p.end)
          const long = Math.hypot(e[0] - s[0], e[1] - s[1]) >= INLINE_MIN_LENGTH
          c.check(
            long,
            `paths.${i}.${p.kind}.end`,
            'lineTooShort',
            `must be at least ${INLINE_MIN_LENGTH} mm from the start`,
          )
          if (long && p.kind === 'arc')
            c.check(
              circleThrough(s, pt(p.through), e) !== undefined,
              `paths.${i}.arc.through`,
              'arcCollinear',
              'must lie off the straight line from start to end',
            )
          continue
        }
        if (p.scale !== undefined)
          c.check(p.scale > 0, `paths.${i}.scale`, 'positive', 'must be greater than 0', {
            actual: p.scale,
          })
      }
      break
    }
    case 'chamfer': {
      // EB6: a fillet's bounding bevel is width = R at 90°, on a general edge, never stepped
      if (op.radius !== undefined) {
        const kind = chamferEdgeKindOf(op.edgeOf, ops.slice(0, index))
        c.positive(op.radius, 'radius')
        c.check(
          op.width.exact.compare(op.radius.exact) === 0 && op.angle.canonical === 90,
          'radius',
          'filletBevel',
          "a fillet's width is its radius and its angle 90°",
          { radius: op.radius.canonical, width: op.width.canonical, angle: op.angle.canonical },
        )
        c.check(
          kind === undefined || filletEdge(op.edgeOf, ops.slice(0, index)),
          'edgeOf',
          'filletEdge',
          "a fillet needs a pocket's, a profile's or a stock face's edge",
          { edgeOf: op.edgeOf },
        )
        c.check(op.stepdown.isNone(), 'stepdown', 'chamferStepped', 'a fillet is not stepped')
        c.check(!op.cornerLift, 'cornerLift', 'chamferLift', 'a fillet has no corner lift')
      }
      const held = skinUnderEdge(op, ops)
      c.check(
        held === undefined,
        'edgeOf',
        'skinBevel',
        `cuts through the onion skin of ${held ?? ''}: hold that profile by tabs, or break its other edge`,
        { profile: held ?? '' },
      )
      // EB3b: a stock face's outline (an edge break's owned chamfer): on that face, whole or
      // single sides, no loops, groove side, corner lift or terraces; never through the stock
      if (isStockEdgeId(op.edgeOf)) {
        c.check(op.on === op.edgeOf, 'on', 'chamferOn', `must be ${op.edgeOf}`, {
          allowed: [op.edgeOf],
          actual: op.on,
        })
        c.check(op.loops.isNone(), 'loops', 'chamferLoops', 'a stock outline has sides, no loops')
        c.check(
          op.sides.unwrapOr([]).every((k) => k <= 3) && op.sideCount.isNone(),
          'sides',
          'chamferSides',
          'a stock outline has the sides 0–3 (front, right, back, left)',
        )
        c.check(
          op.edgeSide.isNone(),
          'edgeSide',
          'chamferSide',
          'a stock outline has no side that stays',
        )
        c.check(
          !op.cornerLift,
          'cornerLift',
          'chamferLift',
          'every corner of a stock outline is convex',
        )
        c.check(
          op.stepdown.isNone(),
          'stepdown',
          'chamferStepped',
          'a stepped chamfer needs a circular edge',
        )
        c.positive(op.width, 'width')
        c.check(
          op.angle.exact.compare(MIN_CHAMFER_ANGLE) >= 0 &&
            op.angle.exact.compare(MAX_CHAMFER_ANGLE) <= 0,
          'angle',
          'range',
          'must be between 60° and 120°',
          { min: 60, max: 120, actual: op.angle.canonical },
        )
        const angle = op.angle.canonical
        const depth = op.width.canonical / Math.tan(((angle / 2) * Math.PI) / 180)
        if (angle > 0 && angle < 180)
          c.check(
            depth < T.canonical - 1e-6,
            'width',
            'chamferTooDeep',
            `the bevel (${round3(depth)} mm deep) must be shallower than the stock (${round3(T.canonical)} mm)`,
            { depth: round3(depth), thickness: round3(T.canonical) },
          )
        break
      }
      const edge = ops.slice(0, index).find((o) => o.id === op.edgeOf)
      const edgeKind = chamferEdgeKind(edge)
      // EB3d: single sides of one cut loop (a pocket's rim, a profile's outline) on its own
      // face, with the element count they were picked at
      if (op.sides.isSome() && edgeKind === 'loop') {
        const loops = op.loops.unwrapOr([])
        c.check(
          loops.length === 1,
          'loops',
          'chamferSidesLoop',
          'single sides belong to one loop: give that loop in loops',
        )
        c.check(
          !isBottomChamfer(op, edge, ops),
          'sides',
          'chamferSides',
          'single sides of a bottom edge are not supported yet: break the whole loop',
        )
        const count = op.sideCount.unwrapOr(0)
        c.check(
          op.sideCount.isSome() && op.sides.unwrap().every((k) => k < count),
          'sideCount',
          'chamferSideCount',
          "the loop's element count, above every side",
          { sides: [...op.sides.unwrap()], ...(op.sideCount.isSome() ? { sideCount: count } : {}) },
        )
        c.check(
          new Set(op.sides.unwrap()).size === op.sides.unwrap().length,
          'sides',
          'unique',
          'a side twice',
        )
      } else {
        c.check(
          op.sides.isNone(),
          'sides',
          'chamferSides',
          "only a stock outline or a pocket's or profile's loop has sides",
        )
        c.check(
          op.sideCount.isNone(),
          'sideCount',
          'chamferSides',
          "only a cut loop's sides have a count",
        )
      }
      // DF408: on a plane a round edge only, and its mouth open above: the plane itself faced
      // first by a whole-plane facing (a floor on the plane is open)
      // (stock-model.md#features-on-a-plane-df405df408)
      if (plane !== undefined) {
        c.check(
          edgeKind === undefined || edgeKind === 'circle',
          'edgeOf',
          'planeChamferEdge',
          'a chamfer on a plane bevels a round edge (a drilling, a circle pocket, an inside circle profile)',
        )
        if (op.on === plane)
          c.check(
            ops
              .slice(0, index)
              .some((o) => o.kind === 'facing' && o.on === plane && o.region === undefined),
            'on',
            'planeChamferFaced',
            `face ${plane} first: a chamfer's mouth on a plane must be open above`,
            { plane },
          )
      }
      c.check(
        edgeKind !== undefined,
        'edgeOf',
        'chamferEdge',
        `must be an earlier drilling, pocket, profile or Line${chamferEdgeWhyNot(edge)}`,
        { actual: op.edgeOf },
      )
      // DF147 SL4: a groove's chamfer (a Line's, a profile `on`'s) bevels the wall on the side
      // that stays only
      if (edgeKind === 'wall') {
        c.check(
          op.edgeSide.isSome(),
          'edgeSide',
          'chamferSide',
          'pick the side that stays (left or right of the path, from its start to its end)',
        )
        c.check(op.loops.isNone(), 'loops', 'chamferLoops', 'a groove has no loops')
        c.check(!op.cornerLift, 'cornerLift', 'chamferLift', 'a groove has no corner lift')
        // the bevel ends above the groove's floor (and above a through profile's tabs)
        // DF155: from a kept-side facing floor the bevel starts that much lower on the wall
        const lower = keptFacing(op, edge, ops.slice(0, index))
        const floor = grooveFloor(edge, T.canonical)
        const angle = op.angle.canonical
        const bevel =
          op.width.canonical / Math.tan(((angle / 2) * Math.PI) / 180) +
          (lower?.depth.canonical ?? 0)
        if (floor !== undefined && angle > 0 && angle < 180)
          c.check(
            bevel <= floor + 1e-6,
            'width',
            'chamferBelowGroove',
            `the bevel (${round3(bevel)} mm deep) must not reach below the groove's wall (${round3(floor)} mm)`,
            { depth: round3(bevel), floor: round3(floor) },
          )
      } else
        c.check(
          op.edgeSide.isNone(),
          'edgeSide',
          'chamferSide',
          'only a groove (a Line, a profile on) has a side that stays',
        )
      // F7 terraces stay circular (edge-chamfers.md § Model)
      if (edgeKind === 'loop' || edgeKind === 'wall')
        c.check(
          op.stepdown.isNone(),
          'stepdown',
          'chamferStepped',
          'a stepped chamfer needs a circular edge',
        )
      // E4a: chosen loops and the corner lift are for a general edge only
      if (edgeKind === 'circle') {
        c.check(op.loops.isNone(), 'loops', 'chamferLoops', 'a circular edge has one loop')
        c.check(!op.cornerLift, 'cornerLift', 'chamferLift', 'a circular edge has no corners')
      }
      // an owned chamfer's (an edge break's, proposal-edge-finishes.md § Targets and staying
      // valid) loop gone from its edge is its feature's `dfm.edgeBreakStale`, never a refusal
      if (
        edgeKind === 'loop' &&
        op.loops.isSome() &&
        op.owner.isNone() &&
        (edge?.kind === 'pocket' || edge?.kind === 'profile')
      ) {
        // a piece's chamfer counts the loops of the whole edge, not of its clipped part (E2)
        const whole = op.sourceEdge.isSome()
          ? { id: op.id, shape: op.sourceEdge.unwrap().shape }
          : edge
        const count =
          edge.kind === 'profile' && edge.side === 'outside' ? 1 : factsOf(whole, shapeFacts).loops
        const loops = op.loops.unwrap()
        if (count !== undefined)
          c.check(
            loops.every((i) => i < count),
            'loops',
            'chamferLoops',
            `must be loop indices 0 to ${count - 1} of ${edge.name}`,
            { max: count - 1, actual: Math.max(...loops) },
          )
      }
      if (edge !== undefined) {
        // E4b: a through profile's bottom edge from the opposite stock face (a flipped setup)
        const bottom = bottomEdgeFace(edge, ops)
        // DF155: a one-sided chamfer of a top-face Line may stand on a top facing's floor
        const allowed = (op.owner.isSome() ? edgeBreakFaces : chamferFaces)(
          edge,
          ops.slice(0, index),
        )
        const floors = allowed.filter((f) => f !== edge.on && f !== bottom)
        c.check(
          allowed.includes(op.on),
          'on',
          'chamferOn',
          bottom !== undefined
            ? `must be the face of ${edge.name} or, for its bottom edge, ${bottom}`
            : floors.length > 0
              ? `must be the face of ${edge.name} or a top facing's floor (${floors.join(', ')})`
              : `must be the face of ${edge.name}`,
          { allowed, actual: op.on, edgeOf: edge.id },
        )
      }
      c.positive(op.width, 'width')
      c.check(
        op.angle.exact.compare(MIN_CHAMFER_ANGLE) >= 0 &&
          op.angle.exact.compare(MAX_CHAMFER_ANGLE) <= 0,
        'angle',
        'range',
        'must be between 60° and 120°',
        { min: 60, max: 120, actual: op.angle.canonical },
      )
      if (op.stepdown.isSome())
        c.check(
          op.stepdown.unwrap().exact.compare(MIN_CHAMFER_STEPDOWN) >= 0,
          'stepdown',
          'range',
          'must be at least 0.1 mm',
          { min: 0.1, actual: op.stepdown.unwrap().canonical },
        )
      break
    }
  }
  // DF280: a sloped floor (docs/modes/sloped-floor.md#model)
  if ((op.kind === 'pocket' || op.kind === 'facing') && op.slope !== undefined) {
    checkSlope(c, op, on, table)
    checkRunOut(c, op, table, stock, shapeFacts?.get(op.id)?.bounds)
  }
  return c.issues
}

/**
 * Constraints of every operation. Issues of `edited` keep their parameter paths (the form being
 * edited); the others are prefixed `operations.<id>`, so a dependant broken by a recalculation is
 * named. Own issues come first.
 */
export function checkOperations(
  ops: readonly Operation[],
  stock: Stock,
  edited?: string,
  shapeFacts?: ShapeFactsTable,
  shapes?: Part['shapes'],
  planes?: Part['planes'],
): AppResult<void> {
  const table = SurfaceTable.build(ops, stock, shapes, planes)
  const own: Issue[] = []
  const others: Issue[] = []
  ops.forEach((op, i) => {
    const issues = operationIssues(ops, i, stock, table, shapeFacts)
    if (op.id === edited) own.push(...issues)
    else others.push(...issues.map((is) => ({ ...is, path: ['operations', op.id, ...is.path] })))
  })
  const issues = [...own, ...others]
  if (issues.length === 0) return Ok(undefined)
  return fail('model.invariant', issueSummary(issues), {
    issues,
    where: 'checkOperations',
  })
}

/**
 * The faces a chamfer of `edge` may stand on (rule `chamferOn`): the edge's own face; E4b: a
 * through profile's (or through pocket's) opposite stock face for its bottom edge; DF155: a
 * one-sided chamfer of a top-face Line also a top facing's floor among `before` (the kept side's
 * top at the wall). Edge breaks take the same faces (rule `edgeBreakFace`,
 * docs/plans/proposal-edge-finishes.md#the-edge-break-feature).
 */
export function chamferFaces(edge: Operation, before: readonly Operation[]): string[] {
  const bottom = bottomEdgeFace(edge, before)
  const floors =
    chamferEdgeKind(edge) === 'wall' && edge.kind === 'line' && edge.on === STOCK_TOP
      ? before.filter((o) => o.kind === 'facing' && o.on === STOCK_TOP).map((o) => `${o.id}.floor`)
      : []
  return [edge.on, ...(bottom === undefined ? [] : [bottom]), ...floors]
}

/** The faces an edge break's chamfer of `edge` may stand on: also its far edge's (DF1271). */
export function edgeBreakFaces(edge: Operation, before: readonly Operation[]): string[] {
  const far = farEdgeFace(edge, before)
  return [...new Set([...chamferFaces(edge, before), ...(far === undefined ? [] : [far])])]
}

/**
 * Why `edge` cannot take a chamfer, as a suffix of the `chamferEdge` message
 * (edge-chamfers.md § Agent API): empty when it is missing or not earlier.
 */
function chamferEdgeWhyNot(edge: Operation | undefined): string {
  if (edge?.kind === 'facing') return ' (a facing has no edge)'
  if (edge?.kind === 'chamfer') return ' (not another chamfer)'
  if (edge?.kind === 'drilling') return ' (a spot is a cone itself: make it larger instead)'
  if (edge?.kind === 'line')
    return ' (a Line along one straight line or arc without levels; Shape mode: not yet)'
  return ''
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000

/** Corner reliefs (docs/modes/corner-reliefs.md#model): a clearance ≥ 0, never on a groove. */
function checkReliefs(c: Checker, reliefs: Reliefs | undefined, sides = true): void {
  if (reliefs === undefined) return
  c.check(
    sides,
    'reliefs',
    'notForGroove',
    'corner reliefs are for pockets and inside and outside profiles',
    { allowed: ['inside', 'outside'] },
  )
  c.check(
    reliefs.clearance.exact.compare(ZERO) >= 0,
    'reliefs.clearance',
    'nonNegative',
    'must be 0 or more',
    { actual: reliefs.clearance.canonical },
  )
}

/**
 * Onion skin (docs/modes/onion-skin.md#model): only under a through profile with something left
 * inside its slot, thinner than the stock.
 */
function checkSkin(
  c: Checker,
  op: Extract<Operation, { kind: 'profile' }>,
  skin: ProfileSkin,
  facts: { readonly open: boolean },
  T: Pick<Quantity, 'exact' | 'canonical'>,
): void {
  c.check(
    op.depth.isNone() && op.side !== 'on' && !facts.open && !slotCoversOpening(op),
    'skin',
    'skinNotThrough',
    'an onion skin holds an inside or outside profile cut through, with an offcut inside its slot',
  )
  if (c.positive(skin.thickness, 'skin.thickness'))
    c.check(
      skin.thickness.exact.compare(T.exact) < 0,
      'skin.thickness',
      'lessThanStockThickness',
      'must be less than the stock',
      { max: T.canonical, actual: skin.thickness.canonical },
    )
}

/**
 * The skinned profile whose skin chamfer or fillet `op` would cut: a bevel of the profile's bottom
 * edge, or of the stock outline on the face the skin lies on, runs along the part's outline from
 * below and severs the skin, so the part would come loose in the middle of a setup.
 */
function skinUnderEdge(
  op: Extract<Operation, { kind: 'chamfer' }>,
  ops: readonly Operation[],
): string | undefined {
  const d = stockFaceDirection(op.on)
  if (d === undefined) return undefined
  return ops.find(
    (o) =>
      o.kind === 'profile' &&
      o.skin !== undefined &&
      (o.id === op.edgeOf ? op.on !== o.on : isStockEdgeId(op.edgeOf) && o.side === 'outside') &&
      stockFaceDirection(o.on) === oppositeDirection(d),
  )?.id
}

/**
 * DF147 SL4: the wall height of a groove a one-sided chamfer bevels (mm below its face): a Line's
 * shallowest depth, a blind profile's depth, a through profile's above its tabs; undefined for a
 * through groove without tabs (`T`: the stock below the face).
 */
function grooveFloor(edge: Operation | undefined, T: number): number | undefined {
  if (edge?.kind === 'line') {
    const d = edge.depth
    if (d.kind === 'constant') return d.depth.canonical
    if (d.kind === 'ramp') return Math.min(d.start.canonical, d.end.canonical)
    return undefined
  }
  if (edge?.kind !== 'profile') return undefined
  if (edge.depth.isSome()) return edge.depth.unwrap().canonical
  const tabs = edge.tabs.positions.isSome()
    ? edge.tabs.positions.unwrap().length > 0
    : edge.tabs.count.canonical > 0
  return tabs ? T - edge.tabs.thickness.canonical : undefined
}

/** DF155: the top facing whose floor a one-sided chamfer of a Line stands on, if it does. */
function keptFacing(
  op: Extract<Operation, { kind: 'chamfer' }>,
  edge: Operation | undefined,
  before: readonly Operation[],
): Extract<Operation, { kind: 'facing' }> | undefined {
  if (edge?.kind !== 'line' || op.on === edge.on) return undefined
  const f = before.find((o) => `${o.id}.floor` === op.on)
  return f?.kind === 'facing' && f.on === STOCK_TOP ? f : undefined
}

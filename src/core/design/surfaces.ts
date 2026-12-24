/**
 * Planar face surfaces of a part (the surface table, per direction), the design reference
 * resolver, operation references, the dependency graph and recalculation after an edit.
 * Doc: docs/modes/design.md#implementation-task-25,
 * docs/modes/design-v0.2.md#surface-table-per-direction,
 * docs/architecture/quantities.md#expressions-and-references
 *
 * Surface levels come from the analytic model (exact rationals with worst-case tolerance
 * intervals), never from a mesh.
 */
import type { AppError } from '../../shared/errors/app-error'
import { Err, fail, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import type { ReferenceResolver } from '../expression/evaluate'
import { DependencyGraph } from '../expression/graph'
import { reevaluate, referencesOf } from '../expression/quantity'
import {
  DIRECTION,
  DIRECTIONS,
  STOCK_FACE,
  type Axis,
  type Direction,
  type StockDimension,
} from '../geometry/face'
import { CHORD_TOLERANCE } from '../geometry/model'
import type { Stock } from '../library/stock'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import { Tolerance } from '../quantity/tolerance'
import type { Placement } from '../geometry/model'
import { depthUnder, stockWOver, type PlaneHinge } from '../geometry/plane'
import { depthBelow, userPlaneFrame } from './plane'
import { anchorOffset } from './anchor'
import { roundRadius, roundRadiusHolds } from './round'
import {
  bottomEdgeFace,
  farEdgeFace,
  isGeneralShape,
  isInlinePath,
  isStockEdgeId,
  quantityParams,
  withParam,
  type Operation,
  type Part,
  type PartFrame,
  type Shape,
} from './operation'

/** A level (or coordinate) as an interval: nominal plus exact deviations (0/0 when untoleranced). */
export interface SurfaceLevel {
  readonly value: Rational
  readonly upper: Rational
  readonly lower: Rational
  readonly toleranced: boolean
}

export interface SurfaceEntry {
  readonly id: string
  /** Index of the creating operation; −1 for stock surfaces. */
  readonly owner: number
  /** Outward normal: the approach direction of operations on this face. */
  readonly direction: Direction
  /** Signed coordinate along the normal (`n · p`): deeper is lower. */
  readonly level: SurfaceLevel
  /**
   * Nominal level relative to the stock face of its direction: 0 on the stock face, −depth below
   * it. The z of the face frame (on `+z` the part-frame z, as in v0.1).
   */
  readonly faceZ: Rational
  /** May be an operation's `on` (stock faces, floors, tab tops). */
  readonly onTarget: boolean
  /**
   * SM-10b: the user plane the surface lies on (the plane itself or a floor on it); `direction`
   * is then the plane's base face and `level` / `faceZ` the w of the plane frame (0 on the
   * plane). Such surfaces have no part-frame formula name. Absent = an axis face.
   */
  readonly plane?: string
}

export const STOCK_TOP = STOCK_FACE['+z']

/** The six stock face ids (the valid `on` of a facing or profile). */
export const STOCK_FACES: readonly string[] = DIRECTIONS.map((d) => STOCK_FACE[d])

const zero = Rational.ZERO
const exactLevel = (value: Rational): SurfaceLevel => ({
  value,
  upper: zero,
  lower: zero,
  toleranced: false,
})

function ofQuantity(q: Quantity): SurfaceLevel {
  if (q.tolerance.isNone()) return exactLevel(q.exact)
  const t = q.tolerance.unwrap()
  return { value: q.exact, upper: t.upper, lower: t.lower, toleranced: true }
}

/** a − b with worst-case deviations. */
function minus(a: SurfaceLevel, b: SurfaceLevel): SurfaceLevel {
  return {
    value: a.value.sub(b.value),
    upper: a.upper.sub(b.lower),
    lower: a.lower.sub(b.upper),
    toleranced: a.toleranced || b.toleranced,
  }
}

/** `x` mm as an exact rational, rounded to the micrometre. */
const micrometres = (x: number): Rational =>
  Rational.create(BigInt(Math.round(x * 1e6)), 1_000_000n).unwrap()

const neg = (a: SurfaceLevel): SurfaceLevel => minus(exactLevel(zero), a)
const plus = (a: SurfaceLevel, b: SurfaceLevel): SurfaceLevel => minus(a, neg(b))

/**
 * Half the narrowest size (float64 mm), as geometry's `inradius`; undefined for a general shape
 * (named or rotated), whose width needs the 2D layer (K4).
 */
export function inradius(s: Shape): number | undefined {
  if (isGeneralShape(s)) return undefined
  if (s.kind === 'circle') return s.diameter.canonical / 2
  if (s.kind === 'rectangle') return Math.min(s.length.canonical, s.width.canonical) / 2
  return undefined
}

/**
 * Whether an `inside` profile's slot covers the whole opening, so no tabs are built
 * (the geometry rule, docs/architecture/geometry.md#building-the-solids). General shapes: never
 * (their width is a 2D-layer check, K4; G1 builds their tabs).
 */
export function slotCoversOpening(op: Extract<Operation, { kind: 'profile' }>): boolean {
  const r = inradius(op.shape)
  return op.side === 'inside' && r !== undefined && r - op.slotWidth.canonical <= CHORD_TOLERANCE
}

/**
 * Whether a named shape is an open path (a single open `path` item): read from the definition,
 * so it needs no 2D port.
 */
export function isOpenShape(s: Shape, shapes: Part['shapes']): boolean {
  if (s.kind !== 'named') return false
  const items = shapes?.get(s.shapeId)?.items
  return items?.length === 1 && items[0]!.kind === 'path' && !items[0]!.closed
}

/** DF1365: whether a pocket's shape is a pattern's cells of a named shape (cut as far as it goes). */
export function ofShapeCells(s: Shape, shapes: Part['shapes']): boolean {
  const cell = s.kind === 'named' ? shapes?.get(s.shapeId)?.pattern?.cell : undefined
  return cell !== undefined && 'shapeId' in cell
}

/**
 * Whether every path of a Line is closed: placed shapes of closed loops only (no Straight or Arc,
 * no open path, single-line text or engraving). Read from the definitions, without the 2D port.
 * Doc: docs/modes/engraved-patterns.md#implementation-lc-3
 */
export function isClosedLine(
  op: Extract<Operation, { kind: 'line' }>,
  shapes: Part['shapes'],
): boolean {
  return op.paths.every((p) => {
    if (isInlinePath(p)) return false
    const s = shapes?.get(p.shapeId)
    if (s === undefined) return true
    if (s.engraving !== undefined || s.text?.font.singleLine === true) return false
    return s.items.every((i) => i.kind !== 'path' || i.closed)
  })
}

/**
 * Number of tabs a profile builds: the given positions, else `count`; none when the slot covers
 * an inside opening, and none on a blind `on` groove or an open path (tabs hold a through cut of
 * a closed loop only, design-v0.3.md#cut-side-and-open-shapes).
 */
export function builtTabs(
  op: Extract<Operation, { kind: 'profile' }>,
  shapes?: Part['shapes'],
): number {
  if (slotCoversOpening(op) || op.skin !== undefined) return 0
  if (op.depth.isSome() || isOpenShape(op.shape, shapes)) return 0
  if (op.tabs.positions.isSome()) return op.tabs.positions.unwrap().length
  const n = op.tabs.count.canonical
  return Number.isInteger(n) && n > 0 ? n : 0
}

/** Stock levels per direction, with the stock's tolerances. */
class StockLevels {
  constructor(private readonly stock: Stock) {}
  private size(d: StockDimension): SurfaceLevel {
    return ofQuantity(this.stock[d])
  }
  /** Level of the stock face of `direction`. */
  face(direction: Direction): SurfaceLevel {
    const f = DIRECTION[direction].faceLevel
    return f === undefined ? exactLevel(zero) : this.size(f)
  }
  /** Stock extent along the normal of `direction` (T, L or W). */
  extent(direction: Direction): SurfaceLevel {
    return this.size(DIRECTION[direction].extent)
  }
}

/** A user plane's frame and the stock size (float64 mm). */
/** DF280: a user plane's tilt, read by sloped floors. */
export interface PlaneTilt {
  readonly hinge: PlaneHinge
  readonly angle: number
}

interface PlaneFrameOf {
  readonly frame: Placement
  readonly stock: { readonly length: number; readonly width: number; readonly thickness: number }
}

/** `SurfaceTable.of`: tables by operations array, then stock (weakly held). */
const memo = new WeakMap<readonly Operation[], WeakMap<Stock, SurfaceTable>>()
/** DF406: `of` with the part's user planes, once per (planes, operations, stock). */
const planeMemo = new WeakMap<
  NonNullable<Part['planes']>,
  WeakMap<readonly Operation[], WeakMap<Stock, SurfaceTable>>
>()

/** Planar face surfaces in design order: the six stock faces, then each operation's. */
export class SurfaceTable {
  private constructor(
    private readonly entries: ReadonlyMap<string, SurfaceEntry>,
    private readonly levels: StockLevels,
    /** Per user plane, the deepest material below it (µm-rounded, SM-10b). */
    private readonly planeDepths: ReadonlyMap<string, Rational> = new Map(),
    /** Per user plane, its frame and the stock (float64), for the depth under a footprint (SM-10c). */
    private readonly planeFrames: ReadonlyMap<string, PlaneFrameOf> = new Map(),
    /** DF280: per user plane, its hinge and angle (degrees), for sloped floors. */
    private readonly planeTilts: ReadonlyMap<string, PlaneTilt> = new Map(),
  ) {}

  /** DF280: a user plane's hinge and angle (degrees); undefined for any other id. */
  planeTilt(id: string): PlaneTilt | undefined {
    return this.planeTilts.get(id)
  }

  /**
   * `shapes`: the part's loaded named shapes (an open path builds no tabs, `builtTabs`);
   * `planes`: its user planes (SM-10b), face targets after the six stock faces.
   */
  static build(
    ops: readonly Operation[],
    stock: Stock,
    shapes?: Part['shapes'],
    planes?: Part['planes'],
  ): SurfaceTable {
    const map = new Map<string, SurfaceEntry>()
    const levels = new StockLevels(stock)
    const put = (
      id: string,
      owner: number,
      direction: Direction,
      level: SurfaceLevel,
      onTarget: boolean,
      plane?: string,
    ) =>
      map.set(id, {
        id,
        owner,
        direction,
        level,
        // on a plane the level is already the plane frame's w
        faceZ: plane === undefined ? level.value.sub(levels.face(direction).value) : level.value,
        onTarget,
        ...(plane === undefined ? {} : { plane }),
      })
    for (const d of DIRECTIONS) put(STOCK_FACE[d], -1, d, levels.face(d), true)
    const below = new Map<string, Rational>()
    const frames = new Map<string, PlaneFrameOf>()
    const tilts = new Map<string, PlaneTilt>()
    for (const p of planes ?? []) {
      tilts.set(p.id, { hinge: p.hinge, angle: p.angle.canonical })
      put(p.id, -1, p.face, exactLevel(zero), true, p.id)
      below.set(p.id, micrometres(depthBelow(p, stock)))
      frames.set(p.id, {
        frame: userPlaneFrame(p, stock),
        stock: {
          length: stock.length.canonical,
          width: stock.width.canonical,
          thickness: stock.thickness.canonical,
        },
      })
    }
    ops.forEach((op, i) => {
      // `on` must be earlier; a dangling `on` leaves the surface out (reported by checkReferences
      // and the `onSurface` rule)
      const on = (id: string): Option<SurfaceEntry> => {
        const e = map.get(id)
        return e !== undefined && e.owner < i ? Some(e) : None
      }
      const floorBelow = (id: string, depth: Quantity, role: string, onTarget: boolean) =>
        on(id).map((e) =>
          put(
            `${op.id}.${role}`,
            i,
            e.direction,
            // DF1196: a sloped floor may start above its surface; read flat it is that surface
            depth.exact.compare(Rational.ZERO) < 0 ? e.level : minus(e.level, ofQuantity(depth)),
            onTarget,
            e.plane,
          ),
        )
      switch (op.kind) {
        case 'facing':
          // DF280: a sloped floor is no face target (docs/modes/sloped-floor.md#model)
          floorBelow(op.on, op.depth, 'floor', op.slope === undefined)
          break
        case 'pocket':
          // a through pocket (patterns P4): its "floor" is the opposite stock face, nothing
          // stands on it (docs/modes/patterns.md#implementation-p4)
          // DF108: a roughing pocket's floor is the pattern pocket's; nothing stands on it
          if (op.roughing === true && op.through !== true)
            floorBelow(op.on, op.depth, 'floor', false)
          else if (op.through === true)
            on(op.on).map((e) =>
              put(
                `${op.id}.floor`,
                i,
                e.direction,
                minus(levels.face(e.direction), levels.extent(e.direction)),
                false,
              ),
            )
          else floorBelow(op.on, op.depth, 'floor', op.slope === undefined)
          break
        case 'drilling':
          if (op.bottom === 'flat' && op.depth.isSome())
            floorBelow(op.on, op.depth.unwrap(), 'bottom', false)
          break
        case 'profile':
          // a blind `on` groove has a floor (G1, docs/architecture/shapes.md#implementation-g1);
          // DF122 R4: a roughing profile's floor and tabs are its owner's (no targets of its own)
          if (op.depth.isSome()) floorBelow(op.on, op.depth.unwrap(), 'floor', op.roughing !== true)
          if (op.roughing === true) break
          on(op.on).map((e) => {
            // measured up from the opposite stock face along the profile's normal
            const d = e.direction
            const opposite = minus(levels.face(d), levels.extent(d))
            const top = plus(opposite, ofQuantity(op.tabs.thickness))
            for (let t = 0; t < builtTabs(op, shapes); t++)
              put(`${op.id}.tab[${t}].top`, i, d, top, true)
          })
          break
        case 'line': {
          // DF1198 LC4: a through Cut's tabs, a profile's
          const tabs = op.tabs
          if (tabs === undefined || op.depth.kind !== 'through') break
          const n = Number.isInteger(tabs.count.canonical) ? tabs.count.canonical : 0
          on(op.on).map((e) => {
            const d = e.direction
            const top = plus(minus(levels.face(d), levels.extent(d)), ofQuantity(tabs.thickness))
            for (let t = 0; t < n; t++) put(`${op.id}.tab[${t}].top`, i, d, top, true)
          })
          break
        }
      }
    })
    return new SurfaceTable(map, levels, below, frames, tilts)
  }

  /**
   * `build(ops, stock)` once per (operations array, stock) – both immutable models – for code
   * that asks per operation of one part (the plan's tool checks and hole depths, hardening P4:
   * a table per plan operation made plan creation and export quadratic in operations).
   * Doc: docs/research/s6-clone-budgets.md#follow-up-p4
   */
  static of(ops: readonly Operation[], stock: Stock, planes?: Part['planes']): SurfaceTable {
    // DF406: with the part's user planes, their surfaces are known (a hole's depth on a plane)
    let byOps = memo
    if (planes !== undefined && planes.length > 0) {
      let m = planeMemo.get(planes)
      if (m === undefined) planeMemo.set(planes, (m = new WeakMap()))
      byOps = m
    }
    let byStock = byOps.get(ops)
    if (byStock === undefined) byOps.set(ops, (byStock = new WeakMap()))
    let table = byStock.get(stock)
    if (table === undefined)
      byStock.set(stock, (table = SurfaceTable.build(ops, stock, undefined, planes)))
    return table
  }

  get(id: string): Option<SurfaceEntry> {
    const e = this.entries.get(id)
    return e === undefined ? None : Some(e)
  }

  /** Surfaces an operation at `index` may reference: the stock's and earlier operations'. */
  before(index: number): readonly SurfaceEntry[] {
    return [...this.entries.values()].filter((e) => e.owner < index)
  }

  /** Nominal stock extent along the normal of `direction` (T, L or W). */
  extent(direction: Direction): Rational {
    return this.levels.extent(direction).value
  }

  /**
   * The stock below the face of `e` reaches this far below its face's level 0: the extent along
   * the normal, or on a user plane the deepest material below the plane (SM-10b, µm-rounded).
   */
  extentOf(e: SurfaceEntry): Rational {
    return e.plane === undefined ? this.extent(e.direction) : this.planeDepths.get(e.plane)!
  }

  /** SM-10e: a user plane's frame (part frame, float64), to draw on it; undefined: no such plane. */
  planeFrame(id: string): Placement | undefined {
    return this.planeFrames.get(id)?.frame
  }

  /**
   * The stock below `e` under a footprint (the disc of `radius` about `center`, `e`'s frame): on
   * a user plane the least material below the plane over it (SM-10c, µm-rounded, `depthUnder`),
   * so an operation elsewhere on the plane cannot break through unseen; else `extentOf`.
   */
  extentUnder(e: SurfaceEntry, center: readonly [number, number], radius: number): Rational {
    const p = e.plane === undefined ? undefined : this.planeFrames.get(e.plane)
    if (p === undefined) return this.extentOf(e)
    const d = depthUnder(p.frame, p.stock, center, radius)
    return d === undefined ? this.extentOf(e) : micrometres(d)
  }

  /**
   * DF406: the stock below `e` a through cut over the (u, v) box `[lo, hi]` (`e`'s frame) goes
   * through: on a user plane the most material below the plane over it (the opposite skin's
   * deepest point along −n, `stockWOver`, µm-rounded; stock-model.md § Features on a plane), else
   * `extentOf`.
   */
  extentThrough(
    e: SurfaceEntry,
    lo: readonly [number, number],
    hi: readonly [number, number],
  ): Rational {
    const p = e.plane === undefined ? undefined : this.planeFrames.get(e.plane)
    if (p === undefined) return this.extentOf(e)
    const w = stockWOver(p.frame, p.stock, lo, hi)
    return w === undefined ? this.extentOf(e) : micrometres(-w.bottom)
  }

  /**
   * DF409: the raw stock above a user plane over the (u, v) box `[lo, hi]` (mm along n, ≥ 0): the
   * stock's highest point over it, `stockWOver`; 0 off a plane.
   */
  stockAbove(
    e: SurfaceEntry,
    lo: readonly [number, number],
    hi: readonly [number, number],
  ): number {
    const p = e.plane === undefined ? undefined : this.planeFrames.get(e.plane)
    if (p === undefined) return 0
    const w = stockWOver(p.frame, p.stock, lo, hi)
    return w === undefined ? 0 : Math.max(0, w.top)
  }

  /**
   * Expression resolver for an operation at `index`: `<surface>.<axis>`, `.<axis>.min`,
   * `.<axis>.max`, the part-frame coordinate on the axis of the surface's normal
   * (design-v0.2.md#formula-names). A name on another axis is unknown. A bare name (no dot) is a
   * project variable of `variables` (FR7, docs/modes/variables.md): every design resolver passes
   * the part's (`LoadedPart.variables`), or `VariableTable.EMPTY` where formulas take none.
   */
  resolver(index: number, variables: ReferenceResolver): ReferenceResolver {
    // PF1: the part frame the formulas are read in (`VariableTable.frame`); none = the stock
    const frame = (variables as { readonly frame?: PartFrame }).frame
    const L = this.levels.extent('+x').value
    const W = this.levels.extent('+y').value
    const box = frameBoxOf(frame, L, W)
    return {
      resolve: (name) => {
        if (!name.includes('.')) return variables.resolve(name)
        if (name.startsWith(PART_PREFIX)) return partReference(name, box)
        const m = /^(.+)\.([xyz])(?:\.(min|max))?$/.exec(name)
        if (m === null) return None
        const e = this.entries.get(m[1]!)
        if (e === undefined || e.owner >= index) return None
        // SM-10b: a plane's surfaces lie on no part-frame axis
        if (e.plane !== undefined) return None
        if (DIRECTION[e.direction].axis !== (m[2] as Axis)) return None
        const q = surfaceQuantity(name, coordinate(e), m[3] as 'min' | 'max' | undefined)
        // PF1: an x or y coordinate from part zero (the frame's corner)
        const shift = m[2] === 'x' ? box.x : m[2] === 'y' ? box.y : Rational.ZERO
        return frame === undefined || shift.equals(Rational.ZERO)
          ? q
          : q.map((v) => shiftQuantity(v, shift.neg()))
      },
    }
  }
}

/** PF1: references to the part frame start so (`part.side[1].x`, `part.center.y`). */
export const PART_PREFIX = 'part.'

const HALF = Rational.create(1n, 2n).unwrap()

/**
 * PF1: the frame's box in stock coordinates (exact mm): absent `at` = centred in the `L` × `W`
 * stock; no frame = the whole stock.
 */
export function frameBoxOf(
  frame: PartFrame | undefined,
  L: Rational,
  W: Rational,
): { x: Rational; y: Rational; length: Rational; width: Rational } {
  if (frame === undefined) return { x: Rational.ZERO, y: Rational.ZERO, length: L, width: W }
  const length = frame.size[0].exact
  const width = frame.size[1].exact
  return {
    x: frame.at === undefined ? L.sub(length).mul(HALF) : frame.at[0].exact,
    y: frame.at === undefined ? W.sub(width).mul(HALF) : frame.at[1].exact,
    length,
    width,
  }
}

function shiftQuantity(q: Quantity, d: Rational): Quantity {
  return Quantity.create({
    kind: q.kind,
    source: q.source,
    defaultUnit: q.defaultUnit,
    exact: q.exact.add(d),
    tolerance: q.tolerance,
  }).unwrap()
}

/**
 * PF1 (docs/plans/proposal-stock-and-part.md#implementation-pf1): `part.side[0..3].x|y` (0 front
 * y = 0, 1 right x = length, 2 back y = width, 3 left x = 0) and `part.center.x|y`, in the part
 * frame; a side on another axis, or any other `part.` name, is unknown.
 */
function partReference(name: string, box: { length: Rational; width: Rational }): Option<Quantity> {
  const m = /^part\.(?:side\[([0-3])\]|(center))\.([xy])(?:\.(?:min|max))?$/.exec(name)
  if (m === null) return None
  const axis = m[3] as 'x' | 'y'
  let exact: Rational | undefined
  if (m[2] !== undefined) exact = (axis === 'x' ? box.length : box.width).mul(HALF)
  else {
    const side = Number(m[1])
    const sideAxis = side % 2 === 0 ? 'y' : 'x'
    if (sideAxis !== axis) return None
    exact = side === 0 || side === 3 ? Rational.ZERO : side === 1 ? box.length : box.width
  }
  return Quantity.create({
    kind: 'length',
    source: name.slice(0, 256),
    defaultUnit: 'mm',
    exact,
    tolerance: None,
  }).ok()
}

/** Is a formula reference one of the part frame's (`part.…`)? */
export const isPartReference = (ref: string): boolean => ref.startsWith(PART_PREFIX)

/** Part-frame coordinate of a surface on its normal's axis (`sign · level`). */
export function coordinate(e: SurfaceEntry): SurfaceLevel {
  return DIRECTION[e.direction].sign > 0 ? e.level : neg(e.level)
}

/** Formula name of a surface's coordinate, e.g. `pocket1.floor.z`, `stock.side[1].x`. */
export const coordinateName = (e: SurfaceEntry): string => `${e.id}.${DIRECTION[e.direction].axis}`

function surfaceQuantity(name: string, s: SurfaceLevel, limit: 'min' | 'max' | undefined) {
  const exact =
    limit === 'max' ? s.value.add(s.upper) : limit === 'min' ? s.value.add(s.lower) : s.value
  const tol =
    limit === undefined && s.toleranced
      ? Tolerance.create({
          notation: s.upper.equals(s.lower.neg()) ? 'symmetric' : 'deviations',
          upper: s.upper,
          lower: s.lower,
        }).ok()
      : None
  return Quantity.create({
    kind: 'length',
    source: name.slice(0, 256),
    defaultUnit: 'mm',
    exact,
    tolerance: tol,
  }).ok()
}

// ── references ────────────────────────────────────────────────────────────────────────────

/** One reference of an operation: the parameter it is in and the surface it names. */
export interface OperationReference {
  readonly param: string
  /** As written (`facing1.floor.z.max`, or the `on` surface id). */
  readonly reference: string
  readonly surface: string
}

/**
 * Surface id of an expression reference (`pocket1.floor.z.max` → `pocket1.floor`,
 * `stock.side[1].x` → `stock.side[1]`).
 */
export const surfaceOfReference = (ref: string): string => ref.replace(/\.[xyz](\.(min|max))?$/, '')

export function operationReferences(op: Operation): AppResult<OperationReference[]> {
  const out: OperationReference[] = []
  // a facing's or profile's `on` is a stock face: always there, and removed by a facing itself
  if (
    op.kind === 'pocket' ||
    op.kind === 'drilling' ||
    op.kind === 'chamfer' ||
    op.kind === 'line' ||
    op.kind === 'mark' ||
    op.kind === 'surfaceFinish'
  )
    out.push({ param: 'on', reference: op.on, surface: op.on })
  // FR6: a blind profile may start on an earlier floor
  else if (op.kind === 'profile' && !STOCK_FACES.includes(op.on) && op.on.endsWith('.floor'))
    out.push({ param: 'on', reference: op.on, surface: op.on })
  // DF668: the surface an edge break's bevel is measured from
  if (op.kind === 'chamfer' && op.levelFrom !== undefined)
    out.push({ param: 'levelFrom', reference: op.levelFrom, surface: op.levelFrom })
  for (const p of quantityParams(op)) {
    const refs = referencesOf(p.value)
    if (refs.isErr()) return Err(refs.unwrapErr().withContext('operationReferences', { op: op.id }))
    for (const r of refs.unwrap())
      // FR7: a bare name is a project variable, not a surface (checked when it is evaluated);
      // PF1: `part.…` names the part frame, always there (no surface)
      if (r.includes('.') && !isPartReference(r))
        out.push({ param: p.path, reference: r, surface: surfaceOfReference(r) })
  }
  return Ok(out)
}

/**
 * Dependants of each surface in `surfaces` (docs/modes/construction-surfaces.md#check-dfmsurfacecutaway):
 * the operations whose `on` or a formula references it, or that depend on such an operation
 * (reference one of its surfaces, or chamfer its edge via `edgeOf`), transitively. Owned
 * operations of features count like any other. Ids in design order; surfaces without
 * dependants are left out.
 */
export function surfaceDependants(
  ops: readonly Operation[],
  table: SurfaceTable,
  surfaces: Iterable<string>,
): AppResult<Record<string, string[]>> {
  // per operation: the surfaces it references and the earlier operations it depends on
  const refs: Set<string>[] = []
  const on: Set<number>[] = []
  const index = new Map(ops.map((o, i) => [o.id, i]))
  for (const op of ops) {
    const r = operationReferences(op)
    if (r.isErr()) return Err(r.unwrapErr().withContext('surfaceDependants', { op: op.id }))
    const names = new Set(r.unwrap().map((x) => x.surface))
    const deps = new Set<number>()
    for (const n of names) {
      const e = table.get(n)
      if (e.isSome() && e.unwrap().owner >= 0) deps.add(e.unwrap().owner)
    }
    if (op.kind === 'chamfer' && index.has(op.edgeOf)) deps.add(index.get(op.edgeOf)!)
    refs.push(names)
    on.push(deps)
  }
  const out: Record<string, string[]> = {}
  for (const surface of new Set(surfaces)) {
    const found = new Set<number>()
    // dependencies always point to earlier operations: one pass in design order
    ops.forEach((_, i) => {
      if (refs[i]!.has(surface) || [...on[i]!].some((d) => found.has(d))) found.add(i)
    })
    if (found.size > 0) out[surface] = [...found].map((i) => ops[i]!.id)
  }
  return Ok(out)
}

export interface Dependant {
  readonly operationId: string
  readonly param: string
  readonly reference: string
}

/**
 * Every reference must name a surface of the stock or of an earlier operation
 * (docs/modes/design.md#ordering-and-composition); otherwise `design.referenced` listing the
 * dependants.
 */
export function checkReferences(
  ops: readonly Operation[],
  stock: Stock,
  planes?: Part['planes'],
): AppResult<void> {
  const table = SurfaceTable.build(ops, stock, undefined, planes)
  const dependants: Dependant[] = []
  for (const [i, op] of ops.entries()) {
    // a chamfer's edge is an operation, not a surface (design-v0.4.md § Chamfer operation, Order)
    // EB3b: a stock face's outline is the stock's, always there
    if (
      op.kind === 'chamfer' &&
      !isStockEdgeId(op.edgeOf) &&
      !ops.slice(0, i).some((o) => o.id === op.edgeOf)
    )
      dependants.push({ operationId: op.id, param: 'edgeOf', reference: op.edgeOf })
    const refs = operationReferences(op)
    if (refs.isErr()) return Err(refs.unwrapErr())
    for (const r of refs.unwrap()) {
      const e = table.get(r.surface)
      if (e.isNone() || e.unwrap().owner >= i)
        dependants.push({ operationId: op.id, param: r.param, reference: r.reference })
    }
  }
  if (dependants.length === 0) return Ok(undefined)
  const names = [...new Set(dependants.map((d) => d.operationId))]
  return fail('design.referenced', `referenced by later operations: ${names.join(', ')}`, {
    issues: dependants.map((d) => ({
      path: ['operations', d.operationId, ...d.param.split('.')],
      rule: 'referenced',
      message: `${d.reference} is not a surface of the stock or an earlier operation`,
      params: { operationId: d.operationId, reference: d.reference },
    })),
    where: 'checkReferences',
    data: { dependants: names },
  })
}

// ── dependency graph and recalculation ────────────────────────────────────────────────────

/** Graph node of an operation's own parameters as a whole (an input of its surfaces). */
const paramsNode = (opId: string) => `${opId}#params`
/** Graph node of one expression parameter. */
const paramNode = (opId: string, path: string) => `${opId}#${path}`

/**
 * Nodes: each expression parameter (depends on what it references) and each surface's coordinate
 * (`.z`, or `.x` / `.y` on side faces)
 * (depends on its `on` surface, its operation's parameters as a whole and each of its
 * operation's expression parameters, so a chain through an operation's own formula is complete:
 * `facing1.floor.z` → `pocket1#depth` → `pocket1.floor.z` → `pocket2#depth`).
 */
export function designGraph(
  ops: readonly Operation[],
  stock: Stock,
  planes?: Part['planes'],
): AppResult<DependencyGraph> {
  const table = SurfaceTable.build(ops, stock, undefined, planes)
  const nodes = new Map<string, readonly string[]>()
  for (const [i, op] of ops.entries()) {
    const formulas: string[] = []
    for (const p of quantityParams(op)) {
      const refs = referencesOf(p.value)
      if (refs.isErr()) return Err(refs.unwrapErr())
      if (refs.unwrap().length === 0) continue
      const node = paramNode(op.id, p.path)
      nodes.set(node, refs.unwrap())
      formulas.push(node)
    }
    const onEntry = table.get(op.on)
    const on = onEntry.isSome() ? [coordinateName(onEntry.unwrap())] : []
    for (const e of table.before(i + 1))
      if (e.owner === i) nodes.set(coordinateName(e), [...on, paramsNode(op.id), ...formulas])
  }
  return DependencyGraph.create(nodes)
}

/**
 * After operation `changedId` was edited: re-evaluate the expression parameters that depend on
 * it (`DependencyGraph.affectedBy`), in evaluation order. Errors name the dependant
 * (issue path `operations.<id>.<param>`).
 */
export function recalculate(
  ops: readonly Operation[],
  stock: Stock,
  changedId: string,
  variables: ReferenceResolver,
  planes?: Part['planes'],
): AppResult<Operation[]> {
  return recalculateFrom(ops, stock, [paramsNode(changedId)], variables, planes)
}

/**
 * FR7: after project variables `names` got new values, the expression parameters that use them
 * re-evaluated, with everything that depends on those through surfaces (as `recalculate`).
 * Errors name the parameter (`operations.<id>.<param>`).
 */
export function recalculateVariables(
  ops: readonly Operation[],
  stock: Stock,
  names: readonly string[],
  variables: ReferenceResolver,
  planes?: Part['planes'],
): AppResult<Operation[]> {
  return recalculateFrom(ops, stock, names, variables, planes)
}

/**
 * PF1: after the part frame changed, every formula parameter that reads it re-evaluated (a
 * `part.…` reference, or an `.x`/`.y` coordinate, which is read from part zero), with what
 * depends on them (as `recalculate`); `variables` carries the new frame.
 */
export function recalculateFrame(
  ops: readonly Operation[],
  stock: Stock,
  variables: ReferenceResolver,
  planes?: Part['planes'],
): AppResult<Operation[]> {
  const names = new Set<string>()
  for (const op of ops)
    for (const p of quantityParams(op)) {
      const refs = referencesOf(p.value)
      if (refs.isErr()) return Err(refs.unwrapErr())
      for (const r of refs.unwrap())
        if (isPartReference(r) || /\.[xy](\.(min|max))?$/.test(r)) names.add(r)
    }
  if (names.size === 0) return Ok([...ops])
  return recalculateFrom(ops, stock, [...names], variables, planes)
}

function recalculateFrom(
  ops: readonly Operation[],
  stock: Stock,
  changed: readonly string[],
  variables: ReferenceResolver,
  planes?: Part['planes'],
): AppResult<Operation[]> {
  const graph = designGraph(ops, stock, planes)
  if (graph.isErr()) return Err(graph.unwrapErr())
  const next = [...ops]
  for (const node of graph.unwrap().affectedBy(changed)) {
    const hash = node.indexOf('#')
    if (hash < 0) continue // a surface: derived on demand from the table
    const opId = node.slice(0, hash)
    const path = node.slice(hash + 1)
    const index = next.findIndex((o) => o.id === opId)
    const op = next[index]!
    const current = quantityParams(op).find((p) => p.path === path)!.value
    const table = SurfaceTable.build(next, stock, undefined, planes)
    const r = reevaluate(current, table.resolver(index, variables))
    if (r.isErr()) return Err(dependantError(r.unwrapErr(), opId, path))
    next[index] = withParam(op, path, r.unwrap())
  }
  return Ok(followRound(followEdges(next)))
}

/**
 * DF120: every Round rectangle's `cornerRadius` set to half its narrowest side again, after a
 * recalculation changed its sizes (docs/modes/hole-slots-and-round-corners.md#model). Pure;
 * unchanged operations keep their identity.
 */
export function followRound(ops: readonly Operation[]): Operation[] {
  return ops.map((op) => {
    if (op.kind !== 'pocket' && op.kind !== 'profile') return op
    const s = op.shape
    if (s.kind !== 'rectangle' || s.round !== true) return op
    if (roundRadiusHolds(s.length, s.width, s.cornerRadius)) return op
    return { ...op, shape: { ...s, cornerRadius: roundRadius(s.length, s.width) } }
  })
}

/**
 * Chamfers keep their edge's face: each chamfer's `on` is set to its `edgeOf` operation's `on`
 * (an edited drilling moved to another face takes its chamfers along). A bottom chamfer (E4b)
 * stays on the face opposite its through profile's; one whose profile stopped being through (or
 * moved to a side) follows the profile's face. A one-sided chamfer of a top-face Line on a top
 * facing's floor stays there (DF155). Pure; unchanged operations keep their identity.
 */
export function followEdges(ops: readonly Operation[]): Operation[] {
  const byId = new Map(ops.map((o) => [o.id, o]))
  return ops.map((op) => {
    if (op.kind !== 'chamfer') return op
    const edge = byId.get(op.edgeOf)
    if (edge === undefined || edge.on === op.on || op.on === bottomEdgeFace(edge, ops)) return op
    // DF1271: an edge break's target says which side its edge is cut from
    if (op.owner.isSome() && op.on === farEdgeFace(edge, ops)) return op
    // DF155: a one-sided chamfer of a top-face Line may stand on a top facing's floor
    const floor = ops.find((o) => `${o.id}.floor` === op.on)
    if (
      edge.kind === 'line' &&
      edge.on === STOCK_TOP &&
      op.edgeSide.isSome() &&
      floor?.kind === 'facing' &&
      floor.on === STOCK_TOP
    )
      return op
    return { ...op, on: edge.on }
  })
}

function dependantError(e: AppError, opId: string, path: string): AppError {
  return e
    .prefixIssues('operations', opId, ...path.split('.'))
    .withContext('recalculate', { operationId: opId, param: path })
}

type Box = [[number, number], [number, number]]

/**
 * The (u, v) box an operation's cut stays inside, in its face's frame (DF409): a drilling's disc,
 * a pocket's or profile's shape about its centre (a profile's grown by its slot); undefined for a
 * named shape and the other kinds (the whole face).
 */
export function operationBox(op: Operation): Box | undefined {
  const disc = (c: readonly [number, number], r: number): Box => [
    [c[0] - r, c[1] - r],
    [c[0] + r, c[1] + r],
  ]
  if (op.kind === 'drilling')
    return disc([op.center[0].canonical, op.center[1].canonical], op.diameter.canonical / 2)
  if (op.kind !== 'pocket' && op.kind !== 'profile') return undefined
  const s = op.shape
  if (s.kind === 'named') return undefined
  const [du, dv] = anchorOffset(s)
  const half =
    s.kind === 'circle'
      ? s.diameter.canonical / 2
      : Math.hypot(s.length.canonical, s.width.canonical) / 2
  const slot = op.kind === 'profile' ? op.slotWidth.canonical : 0
  return disc(
    [s.center[0].canonical, s.center[1].canonical],
    Math.hypot(du.toNumber(), dv.toNumber()) + half + slot,
  )
}

/** Whether a whole-plane facing of `plane` comes before operation `index` (design order). */
export const planeFacedBefore = (
  plane: string,
  index: number,
  ops: readonly Operation[],
): boolean =>
  ops
    .slice(0, Math.max(0, index))
    .some((o) => o.kind === 'facing' && o.on === plane && o.region === undefined)

/** A (u, v) half-width past any stock (mm): the whole plane. */
const WHOLE = 1e5

/**
 * DF409: the stock a pocket, drilling or profile standing on a user plane itself cuts through
 * above the plane before it reaches it (mm along n, ≥ 0): the raw stock's highest point over its
 * region (`SurfaceTable.stockAbove`; the whole plane for a named shape), 0 when the plane was
 * faced first, on a floor (its bore is open above) and off a plane. Its tool's flutes and
 * stickout reach that much further (stock-model.md#features-on-a-plane-df405df408).
 */
export function planeAbove(
  op: Operation,
  index: number,
  ops: readonly Operation[],
  table: SurfaceTable,
): number {
  if (op.kind !== 'pocket' && op.kind !== 'drilling' && op.kind !== 'profile') return 0
  const e = table.get(op.on)
  if (e.isNone()) return 0
  const on = e.unwrap()
  if (on.plane === undefined || on.id !== on.plane) return 0
  if (planeFacedBefore(on.plane, index, ops)) return 0
  const box: Box = operationBox(op) ?? [
    [-WHOLE, -WHOLE],
    [WHOLE, WHOLE],
  ]
  return table.stockAbove(on, box[0], box[1])
}

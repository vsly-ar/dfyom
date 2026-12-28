/**
 * Flat patches of upward surfaces and touch-off spots (hardening DF69): the part of a stock face or
 * a cut floor still at its level after the cuts machined so far, using the 2D coverage model of the
 * material bands (DF61, no in-process stock model), and the touch-off spot on a patch: the centre
 * of its largest inscribed circle after eroding it by the clearance radius, on a grid.
 * Pure; needs the 2D port.
 * Doc: docs/modes/z-reference.md#eligible-surfaces, docs/modes/z-reference.md#touch-off-spot
 */
import { faceFrame, localStock, STOCK_FACE, type Direction } from './face'
import type { Region2dPort } from './2d/port'
import {
  arc,
  arcRadius,
  arcSweep,
  line,
  boundsOverlap,
  chainBounds,
  EMPTY_REGION,
  regionArea,
  regionLoops,
  type Bounds2,
  type Loop,
  type Region,
} from './2d/model'
import { distanceWithin } from './2d/measure'
import { sectionPolygon } from './plane'
import {
  EPSILON,
  unapplyPlacement,
  applyPlacement,
  type LineGeometry,
  type OperationGeometry,
  type OperationPlane,
  type Placement,
  type StockGeometry,
  type Vec2,
  type Vec3,
} from './model'
import {
  chosenLoopsBand,
  choosesEveryLoop,
  loopChamferRegion,
  pocketRegion,
  regionPocket,
} from './outline'
import {
  frameMap,
  holeRegion,
  isOpening,
  mapRegion,
  OPPOSITE,
  openingRegion,
  rectangle,
  slotRegion,
} from './through-depth'
import { chamferDepth, isLoopChamfer, isWallChamfer, loopChamferDepth } from './model'
import { wallBand, wallChamferDepth } from './wall-chamfer'
import { grooveBand, widestGroove } from './groove-band'
import { lineMaxDepth } from './line'
import { slopeZ, type SlopeFloor } from './slope'

/** A patch smaller than this (mm²) is gone (boolean slivers). */
const PATCH_AREA = 1e-2

/** A surface that may be a Z reference and its flat patch so far (face frame of its direction). */
export interface FlatSurface {
  /** Surface id: the stock face (`stock.top`) or `<operation id>.floor`. */
  readonly id: string
  /** The design operation that cut it; undefined for a stock face. */
  readonly owner: string | undefined
  readonly direction: Direction
  /**
   * DF1562: the user plane the surface is parallel to: `level` and `patch` are in that plane's
   * frame, and only its own tilted setup has it level. Absent: parallel to the stock face.
   */
  readonly plane?: OperationPlane
  /** z in the face frame of its direction (the stock face at 0), ≤ 0. */
  readonly level: number
  /** What is still at the level, clipped to the stock face rectangle. */
  readonly patch: Region
  /** DF1620: the patch with the cuts that only spoil it for a spot; absent: there are none. */
  readonly spoiled?: SpoiledPatch
}

/**
 * DF1620: a surface with grooves, alignment aids or a finish in it still stands: what asks whether
 * it is there reads `whole`, a touch-off spot reads the surface's `patch`.
 * Doc: docs/modes/z-reference.md#grooves-df1620
 */
export interface SpoiledPatch {
  /** The patch without those cuts. */
  readonly whole: Region
  /** The widest of them (mm): what a touch plate must lie across; Infinity: none may. */
  readonly widest: number
}

/** The surface as it stands, its grooves not counted. */
export const standing = (s: Pick<FlatSurface, 'patch' | 'spoiled'>): Region =>
  s.spoiled?.whole ?? s.patch

/** What one cut removes: below `lowest` (face z; −∞ through) over its region. */
interface Cut {
  readonly direction: Direction
  readonly lowest: number
  readonly region: 'face' | Region | undefined
  /** DF1620: a cut not equally deep all over: what of its region goes below face z `z`. */
  readonly below?: (z: number) => Region | undefined
  /** DF1620: a sloped floor (`lowest` is its deepest point). */
  readonly slope?: SlopeFloor
  /** DF1620: it only spoils the surface for a spot (`SpoiledPatch`): its width (mm). */
  readonly spoils?: number
}

/** DF1620: the bands of a Line's grooves; injected, so that they are kept between readings. */
export type GrooveBands = (op: LineGeometry, z: number, port: Region2dPort) => Region

/** A cut in the history: the operation it belongs to, and whether that stands on a user plane. */
interface MadeCut extends Cut {
  readonly by: string
  readonly plane: OperationPlane | undefined
}

/** A stock face as the cuts so far leave it (`FlatPatches.stockFace`, DF952). */
export interface StockFaceLeft {
  /** What still stands at the face's own level (its face frame). */
  readonly patch: Region
  /** The operations that took some of it, in the order they cut. */
  readonly takenBy: readonly string[]
}

/**
 * DF952: how deep into the material beside a surface a cut from another side must reach to take it
 * (mm): less is float noise of a wall flush with the surface.
 */
const SIDE_STRIP = 0.02

/** Past every stock (mm). */
const FAR = 1e4

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

const box = (x0: number, y0: number, x1: number, y1: number): Region => ({
  pieces: [
    {
      outer: {
        elements: [
          line([x0, y0], [x1, y0]),
          line([x1, y0], [x1, y1]),
          line([x1, y1], [x0, y1]),
          line([x0, y1], [x0, y0]),
        ],
      },
      holes: [],
    },
  ],
})

const boxCorners = (b: Bounds2): Vec2[] => [
  [b.min[0], b.min[1]],
  [b.max[0], b.min[1]],
  [b.max[0], b.max[1]],
  [b.min[0], b.max[1]],
]

const polygon = (p: readonly Vec2[]): Region => ({
  pieces: [{ outer: { elements: p.map((a, i) => line(a, p[(i + 1) % p.length]!)) }, holes: [] }],
})

/** The part of a sloped floor's region that lies below face z `z`. */
function slopeBelow(
  slope: SlopeFloor,
  region: Region | undefined,
  port: Region2dPort,
): (z: number) => Region | undefined {
  const [gx, gy] = slope.gradient
  return (z) => {
    if (region === undefined) return undefined
    const g = Math.hypot(gx, gy)
    const over = slopeZ(slope, [0, 0]) - z
    if (g < 1e-12) return over < 0 ? region : EMPTY_REGION
    // the half plane downhill of the line at height z
    const [dx, dy] = [-gx / g, -gy / g]
    const from: Vec2 = [(dx * over) / g, (dy * over) / g]
    const at = (along: number, down: number): Vec2 => [
      from[0] + dx * down - dy * along,
      from[1] + dy * down + dx * along,
    ]
    const half = polygon([at(-FAR, 0), at(-FAR, FAR), at(FAR, FAR), at(FAR, 0)].toReversed())
    return port.intersect(region, half).mapOr<Region | undefined>(undefined, (r) => r)
  }
}

/** The material a design operation cuts away, for the patches. */
function cutOf(
  op: OperationGeometry,
  stock: StockGeometry,
  port: Region2dPort,
  bands: GrooveBands,
): Cut[] {
  const direction = op.direction ?? '+z'
  const face = localStock(direction, stock)
  const clip = (r: Region | undefined) =>
    r === undefined || op.plane !== undefined
      ? // DF1562: a plane's section reaches past the face's rectangle
        r
      : port.intersect(r, rectangle(face.length, face.width)).mapOr(undefined, (x) => x)
  // DF1620: a sloped floor's depth is its shallowest: each surface loses what goes below it
  const sloped = (slope: SlopeFloor | undefined, cut: Cut): Cut => {
    if (slope === undefined) return cut
    const region = cut.region === 'face' ? rectangle(face.length, face.width) : cut.region
    const ends = region === undefined ? [] : regionLoops(region).flatMap((l) => l.elements)
    const b = chainBounds(ends)
    const corners: Vec2[] = b === undefined ? [] : boxCorners(b)
    return {
      ...cut,
      region,
      slope,
      lowest: Math.min(cut.lowest, ...corners.map((p) => slopeZ(slope, p))),
      below: slopeBelow(slope, region, port),
    }
  }
  switch (op.kind) {
    case 'line': {
      // DF1620: its grooves, as wide as the tool is at the surface's height
      const lowest = op.through === true ? -Infinity : op.onZ - lineMaxDepth(op)
      const below = (z: number) => bands(op, z, port)
      return [
        {
          ...{ direction, lowest, below, region: undefined },
          // a kerf right through frees what is beside it: no plate lies across that
          spoils: op.through === true ? Infinity : widestGroove(op, 0),
        },
      ]
    }
    case 'mark':
    case 'surfaceFinish':
      // DF234 LZ7: removes nothing (a laser's mark, a brushed or engine-turned face)
      return []
    case 'facing':
      // DF145: a region facing cuts its region (clipped to the face)
      return [
        sloped(op.slope, {
          direction,
          lowest: -op.depth,
          region:
            op.region === undefined
              ? 'face'
              : clip(pocketRegion(regionPocket(op, op.region)).region),
        }),
      ]
    case 'pocket':
      return [
        sloped(op.slope, {
          direction,
          lowest: op.onZ - op.depth,
          region: clip(pocketRegion(op).region),
        }),
      ]
    case 'drilling':
      return [
        {
          direction,
          // a drill point reaches below the depth: counted to its full depth (only deeper is safe)
          lowest: op.bottom.kind === 'through' ? -Infinity : op.onZ - op.bottom.depth - op.diameter,
          region: holeRegion(op, stock, port),
        },
      ]
    case 'chamfer': {
      // DF147 SL4: the bevel's band on the kept side only
      if (isWallChamfer(op)) {
        const band = wallBand(op.wall, op.width)
        if (band === undefined) return []
        const loop = (pts: readonly (readonly [number, number])[]) => ({
          elements: pts.map((p, i) => line(p, pts[(i + 1) % pts.length]!)),
        })
        return [
          {
            direction,
            lowest: op.onZ - wallChamferDepth(op),
            region: clip({
              pieces: [
                {
                  outer: loop(band.outer),
                  holes: band.hole === undefined ? [] : [loop(band.hole)],
                },
              ],
            }),
          },
        ]
      }
      if (isLoopChamfer(op)) {
        // a general edge: inside (E1) the air grown by the bevel's width; outside (E2) the band
        // the bevel's width on both sides of the part's loop
        const r = loopChamferRegion(op)
        const grown = port.offset(r, -op.width)
        // E4a: chosen loops only, the band within the width of each
        const band = !choosesEveryLoop(op)
          ? chosenLoopsBand(op, port, op.width)
          : op.edge.side === 'inside'
            ? grown
            : grown.andThen((g) => port.offset(r, op.width).andThen((s) => port.difference(g, s)))
        const region = band.mapOr(undefined, (x) => x)
        return [{ direction, lowest: op.onZ - loopChamferDepth(op), region: clip(region) }]
      }
      const r = op.diameter / 2
      const a: Vec2 = [op.center[0] + r, op.center[1]]
      const disc: Region = {
        pieces: [{ outer: { elements: [arc(a, a, op.center, true)] }, holes: [] }],
      }
      return [{ direction, lowest: op.onZ - chamferDepth(op), region: clip(disc) }]
    }
    case 'profile': {
      const out: Cut[] = [
        {
          direction,
          lowest: op.depth === undefined ? -Infinity : -op.depth,
          region: slotRegion(op, stock, port),
        },
      ]
      // an opening's slug is no surface to touch off on, loose or not
      if (isOpening(op))
        out.push({ direction, lowest: -Infinity, region: openingRegion(op, stock, port) })
      return out
    }
  }
}

/** The floor a facing, pocket or blind profile leaves (pocket: inset by its floor fillet). */
export function floorOf(
  op: OperationGeometry,
  stock: StockGeometry,
  port: Region2dPort,
): { level: number; region: Region | undefined } | undefined {
  const direction = op.direction ?? '+z'
  const face = localStock(direction, stock)
  // DF1562: on a plane, what the stock has at the floor's height
  const at = (level: number) =>
    op.plane === undefined
      ? rectangle(face.length, face.width)
      : polygon(sectionPolygon(op.plane.frame, stock, level))
  // DF280: a sloped floor is no flat patch (docs/modes/sloped-floor.md#model)
  if ((op.kind === 'facing' || op.kind === 'pocket') && op.slope !== undefined) return undefined
  if (op.kind === 'facing')
    return {
      level: -op.depth,
      region:
        op.region === undefined
          ? at(-op.depth)
          : port
              .intersect(pocketRegion(regionPocket(op, op.region)).region, at(-op.depth))
              .mapOr(undefined, (x) => x),
    }
  if (op.kind === 'pocket') {
    const own = pocketRegion(op).region
    const flat =
      op.floorRadius > 0 ? port.offset(own, op.floorRadius).mapOr(undefined, (x) => x) : own
    return {
      level: op.onZ - op.depth,
      region:
        flat === undefined
          ? undefined
          : port.intersect(flat, at(op.onZ - op.depth)).mapOr(undefined, (x) => x),
    }
  }
  // DF1562: a slot on a plane is known only within the face's rectangle: no floor to name
  if (op.kind === 'profile' && op.depth !== undefined && op.plane === undefined)
    return { level: -op.depth, region: slotRegion(op, stock, port) }
  return undefined
}

/**
 * The flat patches of every upward surface while the cuts are applied in machining order
 * (`apply`): the six stock faces from the start, a floor once its operation is applied (when the
 * caller says it is flat). A cut lowers a surface of its own direction where it goes below it, and
 * one of the opposite direction where it reaches up to it (through cuts always). A cut of a side
 * direction (DF952) takes the strip of the surface its walls cross, down to its floor: an outline
 * whose slot runs off the stock takes that stock face.
 * Doc: docs/modes/z-reference.md#cuts-from-the-sides-df952
 */
export class FlatPatches {
  private readonly surfaces: FlatSurface[] = []
  private readonly history: MadeCut[] = []
  private readonly taken = new Map<string, string[]>()
  private sure = true

  constructor(
    private readonly stock: StockGeometry,
    private readonly port: Region2dPort,
    directions: readonly Direction[],
    /** `port.difference`, or one that keeps its answers (z-reference.ts). */
    private readonly less: Region2dPort['difference'] = (a, b) => port.difference(a, b),
    private readonly bands: GrooveBands = grooveBand,
  ) {
    for (const d of new Set(directions)) {
      const face = localStock(d, stock)
      this.surfaces.push({
        id: STOCK_FACE[d],
        owner: undefined,
        direction: d,
        level: 0,
        patch: rectangle(face.length, face.width),
      })
    }
  }

  /**
   * The surfaces that still stand and lie level when `direction` is up; with `plane`, those level
   * in that plane's tilted setup, in the plane's frame (DF1562).
   */
  of(direction: Direction, plane?: string): readonly FlatSurface[] {
    return this.surfaces.filter(
      (s) =>
        s.direction === direction && s.plane?.id === plane && regionArea(standing(s)) > PATCH_AREA,
    )
  }

  /**
   * DF1562: the highest point (along `frame.n`, from its origin) of the flat surfaces that are
   * left; undefined when none is. Never above the real one: what is not known to stand is not
   * counted.
   */
  highest(frame: Placement): number | undefined {
    let top: number | undefined
    for (const s of this.surfaces) {
      if (regionArea(s.patch) <= PATCH_AREA) continue
      const own = this.frameOf(s)
      for (const e of regionLoops(s.patch).flatMap((l) => l.elements)) {
        const w = unapplyPlacement(frame, applyPlacement(own, [e.a[0], e.a[1], s.level]))[2]
        if (top === undefined || w > top) top = w
      }
    }
    return top
  }

  private frameOf(x: { direction: Direction; plane?: OperationPlane | undefined }): Placement {
    return x.plane?.frame ?? faceFrame(x.direction, this.stock)
  }

  /**
   * DF952: what is left of the stock face of `direction` (one given to the constructor) and what
   * took the rest. Undefined when it is not known: a region failed, or a cut on a user plane,
   * which the patches count as one of its base face.
   */
  stockFace(direction: Direction): StockFaceLeft | undefined {
    const s = this.surfaces.find((x) => x.id === STOCK_FACE[direction])
    if (!this.sure || s === undefined) return undefined
    return { patch: standing(s), takenBy: this.taken.get(s.id) ?? [] }
  }

  /**
   * Applies one cut; `flatFloor`: its floor (facing, pocket, blind profile) becomes a surface.
   * `within` (face frame of the operation's direction): only that part is cut, a tile's clipped
   * toolpath (hardening DF184, TG #559); a floor cut again (another tile) grows its surface.
   */
  apply(op: OperationGeometry, flatFloor: boolean, within?: Region): void {
    const direction = op.direction ?? '+z'
    const inside = (r: Region | undefined): Region | undefined =>
      within === undefined || r === undefined
        ? r
        : this.port.intersect(r, within).mapOr<Region | undefined>(undefined, (x) => x)
    const made = { by: op.id, plane: op.plane }
    const cuts = this.cutsOf(op).map((c): MadeCut =>
      within === undefined || c.direction !== direction
        ? { ...c, ...made }
        : {
            ...{ ...c, ...made, region: c.region === 'face' ? within : inside(c.region) },
            ...(c.below === undefined ? {} : { below: (z: number) => inside(c.below!(z)) }),
          },
    )
    if (
      cuts.some((c) => c.spoils === undefined && (c.plane !== undefined || c.region === undefined))
    )
      this.sure = false
    for (let i = 0; i < this.surfaces.length; i++) {
      const s = this.surfaces[i]!
      const left = this.after(s, cuts)
      if (left === s) continue
      this.surfaces[i] = left
      if (s.owner === undefined && standing(left) !== standing(s))
        this.taken.set(s.id, [...new Set([...(this.taken.get(s.id) ?? []), op.id])])
    }
    if (flatFloor) {
      const f = floorOf(op, this.stock, this.port)
      const region = inside(f?.region)
      if (f !== undefined && region !== undefined) {
        const base = {
          ...{ id: `${op.id}.floor`, owner: op.id, direction, level: f.level },
          ...(op.plane === undefined ? {} : { plane: op.plane }),
        }
        const made = this.after({ ...base, patch: region }, this.history)
        const i = this.surfaces.findIndex((s) => s.id === base.id)
        if (i < 0) this.surfaces.push(made)
        else {
          const had = this.surfaces[i]!
          const both = (a: Region, b: Region) => this.port.union(a, b).mapOr(a, (r) => r)
          const widest = Math.max(had.spoiled?.widest ?? 0, made.spoiled?.widest ?? 0)
          this.surfaces[i] = {
            ...{ ...had, patch: both(had.patch, made.patch) },
            ...(widest === 0
              ? {}
              : { spoiled: { whole: both(standing(had), standing(made)), widest } }),
          }
        }
      }
    }
    this.history.push(...cuts)
  }

  /**
   * DF1334: `op` was cut before everything applied so far, or it is not known when: the floors
   * there are lose what it took. The stock faces, and later floors, see it when it is applied.
   */
  lowerFloors(op: OperationGeometry): void {
    const cuts = this.cutsOf(op).map((c): MadeCut => ({ ...c, by: op.id, plane: op.plane }))
    for (let i = 0; i < this.surfaces.length; i++) {
      const s = this.surfaces[i]!
      if (s.owner !== undefined) this.surfaces[i] = this.after(s, cuts)
    }
  }

  /**
   * DF1620: a cut the design does not have, `region` of the face of `direction` down to face z
   * `lowest`: an alignment aid, a decorative finish, a slot widened into the offcut. `width` (mm):
   * what a touch plate must lie across. The surfaces stand, but have no spot there.
   */
  spoil(by: string, direction: Direction, lowest: number, region: Region, width: number): void {
    const cut: MadeCut = { by, plane: undefined, direction, lowest, region, spoils: width }
    for (const [i, s] of this.surfaces.entries()) this.surfaces[i] = this.after(s, [cut])
    this.history.push(cut)
  }

  /** DF1620: `spoil` with all that `op` cuts: it was cut before what the plan has before it. */
  spoilWith(op: OperationGeometry): void {
    const cuts = this.cutsOf(op).map((c): MadeCut => ({
      ...{ ...c, by: op.id, plane: op.plane },
      spoils: c.spoils ?? Infinity,
    }))
    for (const [i, s] of this.surfaces.entries()) this.surfaces[i] = this.after(s, cuts)
    this.history.push(...cuts)
  }

  private cutsOf(op: OperationGeometry): Cut[] {
    return cutOf(op, this.stock, this.port, this.bands)
  }

  /** `s` after `cuts`: the same object when none of them reaches it. */
  private after(s: FlatSurface, cuts: readonly MadeCut[]): FlatSurface {
    let { patch } = s
    let whole = standing(s)
    let widest = s.spoiled?.widest ?? 0
    for (const c of cuts) {
      const apart = patch !== whole
      const left = this.lower(s, patch, c)
      if (c.spoils === undefined) whole = apart ? this.lower(s, whole, c) : left
      else if (left !== patch) widest = Math.max(widest, c.spoils)
      patch = left
    }
    if (patch === s.patch && whole === standing(s)) return s
    const { spoiled: _, ...rest } = s
    return { ...rest, patch, ...(widest === 0 ? {} : { spoiled: { whole, widest } }) }
  }

  /**
   * Hardening DF151: `region` (face frame of `direction`) is no longer part of the workpiece, the
   * offcut of a cut-off: every surface of that direction loses it, so no touch-off spot lands there.
   */
  free(direction: Direction, region: Region): void {
    for (let i = 0; i < this.surfaces.length; i++) {
      const s = this.surfaces[i]!
      if (s.direction !== direction || standing(s).pieces.length === 0) continue
      // DF1562: which part of a plane's floor goes with the offcut is not worked out
      const left = (r: Region): Region =>
        s.plane === undefined ? this.less(r, region).mapOr(EMPTY_REGION, (x) => x) : EMPTY_REGION
      this.surfaces[i] = {
        ...{ ...s, patch: left(s.patch) },
        ...(s.spoiled === undefined
          ? {}
          : { spoiled: { ...s.spoiled, whole: left(s.spoiled.whole) } }),
      }
    }
  }

  /** `patch` of `s` less what `c` cuts below its level. */
  private lower(s: FlatSurface, patch: Region, c: MadeCut): Region {
    if (patch.pieces.length === 0) return patch
    let region: 'face' | Region | undefined
    if (c.plane?.id !== s.plane?.id) region = this.slanted(s, c)
    else if (c.direction === s.direction) {
      if (!(c.lowest < s.level - EPSILON)) return patch
      region = c.below === undefined ? c.region : c.below(s.level)
    } else if (c.direction === OPPOSITE[s.direction]) {
      const thickness = localStock(s.direction, this.stock).thickness
      // depth below its own face against our level seen from that face
      if (!(-c.lowest >= thickness + s.level - EPSILON)) return patch
      const own = c.below === undefined ? c.region : c.below(-thickness - s.level)
      if (own === 'face' || own === undefined) region = own
      else region = mapRegion(own, frameMap(c.direction, s.direction, this.stock))
    } else return this.crossed(s, patch, c)
    if (region === 'face') return { pieces: [] }
    // a cut whose region the port failed on: the patch is no longer known flat
    if (region === undefined) return { pieces: [] }
    // (a groove clear of the patch, or none at this height, leaves it as it is)
    if (c.spoils !== undefined && !touches(patch, region)) return patch
    const rest = this.less(patch, region)
    if (rest.isErr()) {
      if (c.spoils === undefined) this.sure = false
      return { pieces: [] }
    }
    return rest.unwrap()
  }

  /** The whole region a cut covers at its top, for what is not level with it. */
  private covers(c: MadeCut): 'face' | Region | undefined {
    return c.region ?? c.below?.(0)
  }

  /**
   * DF1562: what a cut that is not parallel to `s` (one of the two on a user plane) takes of it, in
   * the frame of `s`: the box round the cut, open upwards, where the surface runs through it. Never
   * less than the cut takes.
   */
  private slanted(s: FlatSurface, c: MadeCut): Region | undefined {
    const region = this.covers(c)
    if (region === undefined) return undefined
    const b =
      region === 'face'
        ? { min: [-FAR, -FAR] as const, max: [FAR, FAR] as const }
        : chainBounds(regionLoops(region).flatMap((l) => l.elements))
    if (b === undefined) return EMPTY_REGION
    const cut = this.frameOf(c)
    const own = this.frameOf(s)
    const low = Math.max(c.lowest, -FAR)
    const at = unapplyPlacement(cut, own.origin)
    const turned = (v: Vec3): Vec3 => [dot(v, cut.u), dot(v, cut.v), dot(v, cut.n)]
    const points = sectionPolygon(
      {
        origin: [at[0] - b.min[0], at[1] - b.min[1], at[2] - FAR],
        ...{ u: turned(own.u), v: turned(own.v), n: turned(own.n) },
      },
      { length: b.max[0] - b.min[0], width: b.max[1] - b.min[1], thickness: FAR - low },
      s.level,
    )
    return points.length < 3 ? EMPTY_REGION : polygon(points)
  }

  /**
   * DF952: `patch` of `s` less what a cut of a side direction takes of it. Seen from the cut's face
   * the surface is a line: where the cut's region covers the material just under that line, it
   * takes the surface from the cut's face down to its floor. Unchanged when the region is unknown.
   */
  private crossed(s: FlatSurface, patch: Region, c: MadeCut): Region {
    const region = this.covers(c)
    if (region === undefined) return patch
    const cut = faceFrame(c.direction, this.stock)
    const own = faceFrame(s.direction, this.stock)
    const face = localStock(c.direction, this.stock)
    // the surface's line on the cut's face: across its axis `a` at `at`, the material towards −k
    const a = dot(own.n, cut.u) !== 0 ? 0 : 1
    const k = Math.sign(dot(own.n, a === 0 ? cut.u : cut.v))
    const at = (dot(own.n, own.origin) + s.level - dot(own.n, cut.origin)) * k
    const lo = Math.min(at, at - k * SIDE_STRIP)
    const hi = Math.max(at, at - k * SIDE_STRIP)
    const along = a === 0 ? face.width : face.length
    const spans: (readonly [number, number])[] = []
    if (region === 'face') spans.push([0, along])
    else {
      const near = region.pieces.filter((p) => {
        const b = chainBounds(p.outer.elements)
        return b !== undefined && b.min[a] < hi && b.max[a] > lo
      })
      if (near.length === 0) return patch
      const strip = a === 0 ? box(lo, -1, hi, along + 1) : box(-1, lo, along + 1, hi)
      const hit = this.port.intersect({ pieces: near }, strip)
      if (hit.isErr()) {
        if (c.spoils === undefined) this.sure = false
        return patch
      }
      for (const p of hit.unwrap().pieces) {
        const b = chainBounds(p.outer.elements)
        if (b === undefined || b.max[a] - b.min[a] < SIDE_STRIP / 2) continue
        spans.push([b.min[1 - a]!, b.max[1 - a]!])
      }
    }
    let left = patch
    for (const [from, to] of spans) {
      const { slope } = c
      const ends: Vec2[] = [lo, hi].flatMap((x) =>
        [from, to].map((y): Vec2 => (a === 0 ? [x, y] : [y, x])),
      )
      const lowest = slope === undefined ? c.lowest : Math.min(...ends.map((p) => slopeZ(slope, p)))
      const deep = Math.min(0, Math.max(lowest, -face.thickness))
      // two opposite corners of the strip, from the cut's face frame into the surface's
      const corner = (t: number, w: number): Vec2 => {
        const [u, v] = a === 0 ? [at, t] : [t, at]
        const d = [0, 1, 2].map(
          (i) => cut.origin[i]! + cut.u[i]! * u + cut.v[i]! * v + cut.n[i]! * w - own.origin[i]!,
        ) as unknown as Vec3
        return [dot(d, own.u), dot(d, own.v)]
      }
      const p = corner(from, 0)
      const q = corner(to, deep)
      const strip = box(
        Math.min(p[0], q[0]),
        Math.min(p[1], q[1]),
        Math.max(p[0], q[0]),
        Math.max(p[1], q[1]),
      )
      const rest = this.less(left, strip)
      if (rest.isErr()) {
        if (c.spoils === undefined) this.sure = false
        return { pieces: [] }
      }
      left = rest.unwrap()
    }
    return left
  }
}

/** Whether the boxes of two regions overlap. */
function touches(a: Region, b: Region): boolean {
  const box = (r: Region) => chainBounds(r.pieces.flatMap((p) => p.outer.elements))
  const [p, q] = [box(a), box(b)]
  return p !== undefined && q !== undefined && boundsOverlap(p, q)
}

/** Maps between the face frame and the setup's WCS (identity for an unrotated setup). */
export interface SpotFrame {
  readonly toWcs: (p: Vec2) => Vec2
  readonly fromWcs: (p: Vec2) => Vec2
}

const IDENTITY: SpotFrame = { toWcs: (p) => p, fromWcs: (p) => p }

/** Distances closer than this (mm) tie: the offsets' arcs and lines are not exact. */
const TIE = 1e-3
/** Slack (mm) on a distance derived from a neighbour's: float noise never makes it the answer. */
const REACH_SLACK = 1e-6
/** Coarse lattice size per axis before refinement. */
const COARSE = 40
/** Coarse points refined at most. */
const MAX_SEEDS = 64
/** Lattice points the fallback scans at most (thin patches). */
const MAX_SCAN = 200_000

/** Loops from which the spot search buckets them (patterns: a face with many holes, S8 finding 7). */
const INDEX_MIN_LOOPS = 32

/**
 * `port.contains(region, p) ? distance to the region's loops : −1` with the loops bucketed on a
 * grid over `bounds` (by their boxes, grown by a margin): containment reads the loops of p's
 * bucket only, the distance the buckets ring by ring until the next ring lies farther than the
 * best distance. Same answers as the plain scan, linear in the loops near p instead of all of
 * them (patterns P1: ≈ 2 000 holes took 1.8 s per touch-off spot). `within`: the distance is known
 * to be no more than this, so no loop farther away is measured (DF1463).
 */
export function spotIndex(
  port: Region2dPort,
  region: Region,
  bounds: Bounds2,
): (p: Vec2, within?: number) => number {
  const loops = regionLoops(region)
  const w = Math.max(bounds.max[0] - bounds.min[0], EPSILON)
  const h = Math.max(bounds.max[1] - bounds.min[1], EPSILON)
  const n = Math.max(1, Math.min(INDEX_CELLS_MAX, Math.ceil(Math.sqrt(loops.length))))
  const cell = Math.max(w, h) / n
  const nx = Math.ceil(w / cell) + 1
  const ny = Math.ceil(h / cell) + 1
  const at = (x: number, lo: number, m: number) =>
    Math.min(m - 1, Math.max(0, Math.floor((x - lo) / cell)))
  const bucket = (i: number, j: number) => i * ny + j
  const loopIds: number[][] = Array.from({ length: nx * ny }, () => [])
  // a piece per bucket: its outer and the holes reaching the bucket (containment)
  const pieceSets: { outer: Loop; holes: Loop[] }[][] = Array.from({ length: nx * ny }, () => [])
  const spread = (l: Loop, visit: (k: number) => void) => {
    const lb = chainBounds(l.elements)
    if (lb === undefined) return
    const i0 = at(lb.min[0] - INDEX_MARGIN, bounds.min[0], nx)
    const i1 = at(lb.max[0] + INDEX_MARGIN, bounds.min[0], nx)
    const j0 = at(lb.min[1] - INDEX_MARGIN, bounds.min[1], ny)
    const j1 = at(lb.max[1] + INDEX_MARGIN, bounds.min[1], ny)
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) visit(bucket(i, j))
  }
  loops.forEach((l, k) => spread(l, (b) => loopIds[b]!.push(k)))
  for (const piece of region.pieces) {
    const local = new Map<number, { outer: Loop; holes: Loop[] }>()
    spread(piece.outer, (b) => {
      const one = { outer: piece.outer, holes: [] as Loop[] }
      local.set(b, one)
      pieceSets[b]!.push(one)
    })
    for (const hole of piece.holes) spread(hole, (b) => local.get(b)?.holes.push(hole))
  }
  // the query that saw a loop last: a loop of several buckets is measured once per query
  const seenBy = new Uint32Array(loops.length)
  let query = 0
  return (p, within = Infinity) => {
    const bi = Math.floor((p[0] - bounds.min[0]) / cell)
    const bj = Math.floor((p[1] - bounds.min[1]) / cell)
    if (bi < 0 || bj < 0 || bi >= nx || bj >= ny) return port.contains(region, p) ? 0 : -1
    if (!port.contains({ pieces: pieceSets[bucket(bi, bj)]! }, p)) return -1
    query++
    const [x, y] = [p[0] - bounds.min[0] - bi * cell, p[1] - bounds.min[1] - bj * cell]
    const toEdge = Math.max(0, Math.min(x, cell - x, y, cell - y) - INDEX_MARGIN)
    let best = within
    for (let r = 0; r <= Math.max(nx, ny); r++) {
      for (let i = Math.max(0, bi - r); i <= Math.min(nx - 1, bi + r); i++) {
        // the ring only: whole columns at its two sides, two cells of the others
        const stride = Math.abs(i - bi) === r ? 1 : 2 * r
        for (let j = bj - r; j <= bj + r; j += stride) {
          if (j < 0 || j >= ny) continue
          for (const k of loopIds[bucket(i, j)]!) {
            if (seenBy[k] === query) continue
            seenBy[k] = query
            best = distanceWithin(loops[k]!, p, best)
          }
        }
      }
      // a loop not seen yet lies outside these rings: r cells and the way to p's own cell's edge
      if (best <= r * cell + toEdge) break
    }
    return Number.isFinite(best) ? best : -1
  }
}

/** Grid cells per axis of the spot index at most. */
const INDEX_CELLS_MAX = 128
/** Loop boxes grow by this (mm) when bucketed: points on a loop find it in their bucket. */
const INDEX_MARGIN = 1e-6

export interface TouchSpot {
  /** WCS position (mm), on the grid. */
  readonly at: Vec2
  /** Distance from `at` to the patch boundary (mm). */
  readonly radius: number
}

/** The patch eroded by `clearance`; undefined when nothing is left. */
export function erodedPatch(
  port: Region2dPort,
  patch: Region,
  clearance: number,
): Region | undefined {
  const r = port.offset(patch, clearance)
  if (r.isErr()) return undefined
  const e = r.unwrap()
  return e.pieces.length === 0 || regionArea(e) <= 0 ? undefined : e
}

/**
 * The touch-off spot: the grid point (multiples of `grid` in the WCS) of the patch eroded by
 * `clearance` farthest from its boundary (≈ the centre of the largest inscribed circle), ties to
 * the one nearest the work zero. Undefined when no grid point lies in the eroded patch.
 */
export function touchOffSpot(
  port: Region2dPort,
  patch: Region,
  clearance: number,
  grid: number,
  frame: SpotFrame = IDENTITY,
): TouchSpot | undefined {
  const eroded = erodedPatch(port, patch, clearance)
  if (eroded === undefined) return undefined
  return spotInArea(port, eroded, clearance, grid, frame)
}

/**
 * The grid point of `eroded` (a spot area: a patch already eroded by `clearance`) farthest from
 * its boundary, as `touchOffSpot`. Undefined when no grid point lies in it.
 */
export function spotInArea(
  port: Region2dPort,
  eroded: Region,
  clearance: number,
  grid: number,
  frame: SpotFrame = IDENTITY,
): TouchSpot | undefined {
  const loops = regionLoops(eroded)
  const b = chainBounds(loops.flatMap((l) => l.elements))
  if (b === undefined) return undefined
  const corners = [b.min, [b.max[0], b.min[1]], b.max, [b.min[0], b.max[1]]] as Vec2[]
  const w = corners.map((c) => frame.toWcs(c))
  const lo = [Math.min(...w.map((p) => p[0])), Math.min(...w.map((p) => p[1]))]
  const hi = [Math.max(...w.map((p) => p[0])), Math.max(...w.map((p) => p[1]))]
  const k0 = [Math.ceil(lo[0]! / grid - 1e-9), Math.ceil(lo[1]! / grid - 1e-9)] as const
  const k1 = [Math.floor(hi[0]! / grid + 1e-9), Math.floor(hi[1]! / grid + 1e-9)] as const
  const nx = k1[0] - k0[0] + 1
  const ny = k1[1] - k0[1] + 1
  if (nx <= 0 || ny <= 0) return undefined
  const memo = new Map<number, number>()
  const index = loops.length > INDEX_MIN_LOOPS ? spotIndex(port, eroded, b) : undefined
  // `within`: a distance the point's own is known not to exceed (from a neighbour's)
  const score = (i: number, j: number, within = Infinity): number => {
    const key = (i - k0[0]) * ny + (j - k0[1])
    const known = memo.get(key)
    if (known !== undefined) return known
    const p = frame.fromWcs([i * grid, j * grid])
    let v = -1
    if (index !== undefined) v = index(p, within)
    else if (port.contains(eroded, p)) v = loops.reduce((d, l) => distanceWithin(l, p, d), within)
    memo.set(key, v)
    return v
  }
  type Best = { i: number; j: number; v: number }
  // ties (a rectangle's whole middle line): nearest the middle of the patch, then the work zero
  const mid = [(lo[0]! + hi[0]!) / 2 / grid, (lo[1]! + hi[1]!) / 2 / grid]
  const toMid = (a: Best) => Math.hypot(a.i - mid[0]!, a.j - mid[1]!)
  const better = (a: Best, c: Best | undefined): boolean => {
    if (c === undefined) return true
    if (a.v > c.v + TIE) return true
    if (a.v < c.v - TIE) return false
    const m = toMid(a) - toMid(c)
    if (Math.abs(m) > 1e-9) return m < 0
    return Math.hypot(a.i, a.j) < Math.hypot(c.i, c.j)
  }
  // how many grid points after one of distance `v` (< 0: outside) cannot come within a tie of the
  // best either: each step adds a grid width at most
  const tooLow = (v: number, best: Best | undefined): number =>
    best === undefined
      ? 0
      : Math.max(0, Math.ceil((best.v - TIE - REACH_SLACK - Math.max(v, 0)) / grid) - 1)
  const step = Math.max(1, Math.ceil(Math.max(nx, ny) / COARSE))
  const seeds: Best[] = []
  for (let i = k0[0]; i <= k1[0]; i += step) {
    let before = -1
    for (let j = k0[1]; j <= k1[1]; j += step) {
      const v = score(i, j, before < 0 ? Infinity : before + step * grid + REACH_SLACK)
      if (v >= 0) seeds.push({ i, j, v })
      before = v
    }
  }
  let best: Best | undefined
  if (seeds.length === 0) {
    if (step === 1 || nx * ny > MAX_SCAN) return undefined
    for (let i = k0[0]; i <= k1[0]; i++)
      for (let j = k0[1]; j <= k1[1]; j++) {
        const c = { i, j, v: score(i, j) }
        if (c.v >= 0 && better(c, best)) best = c
        j += tooLow(c.v, best)
      }
  } else {
    seeds.sort((a, c) => (better(a, c) ? -1 : better(c, a) ? 1 : 0))
    // the distance is 1-Lipschitz: the best grid point lies near a seed at most a coarse step
    // (diagonal) below the best seed
    const floor = seeds[0]!.v - step * grid * Math.SQRT2 - TIE
    for (const s of seeds.filter((x) => x.v >= floor).slice(0, MAX_SEEDS)) {
      if (better(s, best)) best = s
      if (step === 1) continue
      for (let i = s.i - step; i <= s.i + step; i++)
        for (let j = s.j - step; j <= s.j + step; j++) {
          if (i < k0[0] || i > k1[0] || j < k0[1] || j > k1[1]) continue
          // at most the seed's distance and the way from it: a point that cannot come within a tie
          // of the best is not measured (DF1463: most of the search on a sheet of parts)
          const most = s.v + Math.hypot(i - s.i, j - s.j) * grid + REACH_SLACK
          if (most < best!.v - TIE) continue
          const c = { i, j, v: score(i, j, most) }
          if (c.v >= 0 && better(c, best)) best = c
          j += tooLow(c.v, best)
        }
    }
  }

  if (best === undefined) return undefined
  return { at: [best.i * grid + 0, best.j * grid + 0], radius: best.v + clearance }
}

/** What an eroded area's edge may be off the distance measured (mm). */
const FITS_SLACK = 1e-3

/** Whether the WCS point `at` lies in the patch eroded by `clearance`. */
export function spotFits(
  port: Region2dPort,
  patch: Region,
  clearance: number,
  at: Vec2,
  frame: SpotFrame = IDENTITY,
): boolean {
  // measured, not eroded: a pattern's patch has thousands of elements (DF1620)
  const p = frame.fromWcs(at)
  return (
    port.contains(patch, p) &&
    regionLoops(patch).every((l) => distanceWithin(l, p, clearance) >= clearance - FITS_SLACK)
  )
}

/** A region piece as polygons: the outer ring and its holes, WCS points (mm). */
export interface PatchPolygon {
  readonly outer: readonly Vec2[]
  readonly holes: readonly (readonly Vec2[])[]
}

/** Chord error of arcs drawn as polygons (mm). */
const CHORD_ERROR = 0.05
/** Chords of a full circle at most. */
const MAX_CHORDS = 64

/** A loop's points (closing point left out), arcs as chords within `CHORD_ERROR`. */
function loopPoints(l: Loop, map: (p: Vec2) => Vec2): Vec2[] {
  const out: Vec2[] = []
  const round = (p: Vec2): Vec2 => {
    const q = map(p)
    return [Math.round(q[0] * 1e3) / 1e3 + 0, Math.round(q[1] * 1e3) / 1e3 + 0]
  }
  for (const e of l.elements) {
    out.push(round(e.a))
    if (e.kind !== 'arc') continue
    const r = arcRadius(e)
    const sweep = arcSweep(e)
    const step = r > CHORD_ERROR ? 2 * Math.acos(1 - CHORD_ERROR / r) : Math.PI
    const n = Math.min(
      Math.ceil((MAX_CHORDS * Math.abs(sweep)) / (2 * Math.PI)),
      Math.max(1, Math.ceil(Math.abs(sweep) / step)),
    )
    const a0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
    for (let i = 1; i < n; i++) {
      const t = a0 + (sweep * i) / n
      out.push(round([e.centre[0] + r * Math.cos(t), e.centre[1] + r * Math.sin(t)]))
    }
  }
  return out
}

/**
 * A region as polygons for drawing (the viewport's Z reference highlight, DF69): per piece its
 * outer ring and holes, mapped by `frame.toWcs`, rounded to 0.001 mm.
 */
export function patchPolygons(region: Region, frame: SpotFrame = IDENTITY): PatchPolygon[] {
  return region.pieces.map((p) => ({
    outer: loopPoints(p.outer, frame.toWcs),
    holes: p.holes.map((h) => loopPoints(h, frame.toWcs)),
  }))
}

/**
 * Hardening DF670: the patch with its small cuts bridged: every hole of a piece (a cut lower inside
 * it: a drilled hole, a counterbore, a small pocket) whose box is at most `limit` mm across is
 * filled, with the islands inside it. A touch plate at least twice that size lies across such a
 * hole on the material around it. Undefined when no hole is that small (nothing to bridge).
 * Doc: docs/modes/z-reference.md#bridged-touch-off-df670
 */
export function bridgedPatch(patch: Region, limit: number): Region | undefined {
  const small = (l: Loop): Bounds2 | undefined => {
    const b = chainBounds(l.elements)
    return b !== undefined &&
      b.max[0] - b.min[0] <= limit + EPSILON &&
      b.max[1] - b.min[1] <= limit + EPSILON
      ? b
      : undefined
  }
  const filled: Bounds2[] = []
  const pieces = patch.pieces.map((p) => {
    const holes = p.holes.filter((h) => {
      const b = small(h)
      if (b !== undefined) filled.push(b)
      return b === undefined
    })
    return holes.length === p.holes.length ? p : { ...p, holes }
  })
  if (filled.length === 0) return undefined
  const within = (b: Bounds2, f: Bounds2) =>
    b.min[0] >= f.min[0] - EPSILON &&
    b.min[1] >= f.min[1] - EPSILON &&
    b.max[0] <= f.max[0] + EPSILON &&
    b.max[1] <= f.max[1] + EPSILON
  return {
    pieces: pieces.filter((p) => {
      const b = chainBounds(p.outer.elements)
      return b === undefined || !filled.some((f) => within(b, f))
    }),
  }
}

/**
 * Hardening DF670: the share (0…1) of a disc of `radius` around the WCS point `at` that `patch`
 * covers: how much of a round touch plate there rests on material at the surface's level.
 */
export function solidShare(
  port: Region2dPort,
  patch: Region,
  at: Vec2,
  radius: number,
  frame: SpotFrame = IDENTITY,
): number {
  if (radius <= 0) return port.contains(patch, frame.fromWcs(at)) ? 1 : 0
  const c = frame.fromWcs(at)
  const a: Vec2 = [c[0] + radius, c[1]]
  const disc: Region = { pieces: [{ outer: { elements: [arc(a, a, c, true)] }, holes: [] }] }
  const under = port.intersect(patch, disc).mapOr(EMPTY_REGION, (r) => r)
  return regionArea(under) / (Math.PI * radius * radius)
}

/** The patch with every hole filled: the surface's outline, for a spot the user confirmed (DF670). */
export function filledPatch(patch: Region): Region {
  return { pieces: patch.pieces.map((p) => ({ ...p, holes: [] })) }
}

/**
 * What a reference body lacks, as 2D regions: the body cut into bands between its flat levels, the
 * silhouette those bands make together, and per side the voids a tool coming from that face can
 * reach, each a **node** with its floor and the void it lies in. Recognition
 * (`reference-operations.ts`) turns the nodes into operations; `design.shape.import { from: {
 * loops: 'void' | 'outline' } }` makes the shapes of those that are no single loop of a section
 * (a step or slot open at the outline, a pocket with islands), so both read the same regions.
 * Pure apart from the 2D port. Doc: docs/modes/import.md#voids-and-steps-open-at-the-outline
 *
 * All regions are in one face frame (mm); depths are below that face.
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import type { AppError } from '../../shared/errors/app-error'
import {
  chainBounds,
  EMPTY_REGION,
  regionArea,
  regionLoops,
  reverseLoop,
  signedArea,
  type Bounds2,
  type Loop,
  type Region,
  type RegionPiece,
} from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { chainLength, elementPointAt, regionContains } from '../geometry/2d/measure'
import type { Vec2 } from '../geometry/model'
import { insideCorners } from '../geometry/shape-measure'
import { minOf } from '../../shared/long-arrays'
import { loopInsideCorners, type FittedLoop } from './reference-section'

/** Levels closer than this are one (mm). */
export const LEVEL_MERGE = 0.01

/**
 * How far a shape open at the part's outline runs past it (mm). At least the diameter of the
 * largest common router tool (1/4"), so the tool leaves the part along the open side with its
 * full width and the corner where the void's wall meets the outline is cut clean; what it cuts
 * there is waste that the outline's own slot mostly takes anyway.
 */
export const OPEN_OVERRUN = 8

/** Half the width of a strip that is only the difference between two fits of one wall (mm). */
const sliverOf = (tolerance: number) => Math.max(0.025, 2.5 * tolerance)

/**
 * The 2D port with its first error kept: a failed call gives an empty region and `error` holds
 * why; callers check `error` before they use what they computed.
 */
export class Regions {
  error: AppError | undefined
  readonly sliver: number
  constructor(
    readonly port: Region2dPort,
    tolerance: number,
  ) {
    this.sliver = sliverOf(tolerance)
  }

  private take(r: AppResult<Region>): Region {
    if (r.isOk()) return r.unwrap()
    this.error ??= r.unwrapErr()
    return EMPTY_REGION
  }
  /** `value`, or the first error met on the way to it. */
  done<T>(value: T, where: string): AppResult<T> {
    return this.error === undefined ? Ok(value) : Err(this.error.withContext(where))
  }

  material(loops: readonly FittedLoop[]): Region {
    const closed = loops.filter((l) => !l.open).map((l) => l.loop)
    return closed.length === 0 ? EMPTY_REGION : this.take(this.port.normalise(closed))
  }
  /** What one loop encloses, a hole's too. */
  enclosed(l: FittedLoop): Region {
    const outer = signedArea(l.loop) > 0 ? l.loop : reverseLoop(l.loop)
    return { pieces: [{ outer, holes: [] }] }
  }
  union(a: Region, b: Region): Region {
    if (a.pieces.length === 0) return b
    return b.pieces.length === 0 ? a : this.take(this.port.union(a, b))
  }
  minus(a: Region, b: Region): Region {
    if (a.pieces.length === 0 || b.pieces.length === 0) return a
    return this.take(this.port.difference(a, b))
  }
  and(a: Region, b: Region): Region {
    if (a.pieces.length === 0 || b.pieces.length === 0) return EMPTY_REGION
    return this.take(this.port.intersect(a, b))
  }
  /**
   * Positive shrinks, negative grows. No caller needs the exact distance, and the library fails
   * at single distances (B2), so one that fails is tried beside it.
   */
  offset(a: Region, d: number): Region {
    return a.pieces.length === 0 ? a : this.take(this.offsetNear(a, d))
  }
  private offsetNear(a: Region, d: number): AppResult<Region> {
    const first = this.port.offset(a, d)
    if (first.isOk()) return first
    for (const f of Math.abs(d) < 1 ? [0.8, 1.25, 1.6] : [0.99, 1.01, 1.03]) {
      const r = this.port.offset(a, f * d)
      if (r.isOk()) return r
    }
    return first
  }
  /** The region less a sliver all round, so two fits of one wall never join separate voids. */
  shrunk(a: Region): Region {
    const known = this.shrunken.get(a)
    if (known !== undefined) return known
    const r = this.offset(a, this.sliver)
    this.shrunken.set(a, r)
    return r
  }
  private readonly shrunken = new WeakMap<Region, Region>()
  distance(loops: readonly Loop[], p: Vec2): number | undefined {
    return this.port.distance(loops, p)?.distance
  }
  /** The pieces wider than a sliver somewhere. */
  real(a: Region): Region {
    return { pieces: a.pieces.filter((p) => this.wide(one(p))) }
  }
  private wide(piece: Region): boolean {
    const area = regionArea(piece)
    const length = regionLoops(piece).reduce((t, l) => t + chainLength(l), 0)
    if (area < this.sliver * this.sliver) return false
    const inner = this.offsetNear(piece, this.sliver)
    // thin, jagged leftovers are where the library gives up: by their mean width then
    return inner.isOk() ? inner.unwrap().pieces.length > 0 : 2 * area > this.sliver * length
  }
  /** Whether `a` lies in `b`, slivers aside. */
  within(a: Region, b: Region): boolean {
    return this.real(this.minus(a, b)).pieces.length === 0
  }
  same(a: Region, b: Region): boolean {
    const x = boundsOfRegion(a)
    const y = boundsOfRegion(b)
    const tol = 2 * this.sliver
    if (
      Math.abs(x.min[0] - y.min[0]) > tol ||
      Math.abs(x.min[1] - y.min[1]) > tol ||
      Math.abs(x.max[0] - y.max[0]) > tol ||
      Math.abs(x.max[1] - y.max[1]) > tol
    )
      return false
    return this.within(a, b) && this.within(b, a)
  }
}

export function boundsOfRegion(r: Region): Bounds2 {
  return chainBounds(r.pieces.flatMap((p) => p.outer.elements)) ?? { min: [0, 0], max: [0, 0] }
}
/** The region with its holes filled, and with them the islands that stood in them. */
function filled(r: Region): Region {
  const solid = r.pieces
    .map((p): RegionPiece => ({ outer: p.outer, holes: [] }))
    .sort((a, b) => regionArea(one(b)) - regionArea(one(a)))
  const pieces: RegionPiece[] = []
  for (const p of solid) {
    const at = elementPointAt(p.outer.elements[0]!, 0.5).point
    if (!regionContains({ pieces }, at)) pieces.push(p)
  }
  return { pieces }
}
const one = (p: RegionPiece): Region => ({ pieces: [p] })

/** A slab of the body between two consecutive levels and its section half way down. */
export interface Band {
  readonly a: number
  readonly b: number
  /** Closed loops of the mid section, the smallest included. */
  readonly loops: readonly FittedLoop[]
  readonly material: Region
}

/** Depths where a band ends: the body's top and bottom and every level between. */
export function breakpoints(
  body: { readonly top: number; readonly bottom: number },
  levels: readonly { readonly depth: number }[],
): number[] {
  const { top, bottom } = body
  const all = [top, bottom, ...levels.map((l) => l.depth)]
    .filter((d) => d >= top - LEVEL_MERGE && d <= bottom + LEVEL_MERGE)
    .sort((x, y) => x - y)
  const out: number[] = []
  for (const d of all) if (out.length === 0 || d - out.at(-1)! > LEVEL_MERGE) out.push(d)
  out[0] = top
  out[out.length - 1] = bottom
  return out
}

/** Bands of the body between `cuts`, each with its mid section. */
export async function readBands(
  cuts: readonly number[],
  rg: Regions,
  section: (depth: number) => Promise<AppResult<readonly FittedLoop[]>>,
  where: string,
): Promise<AppResult<Band[]>> {
  const bands: Band[] = []
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!
    const b = cuts[i + 1]!
    const s = await section((a + b) / 2)
    if (s.isErr()) return Err(s.unwrapErr())
    const loops = s.unwrap().filter((l) => !l.open)
    bands.push({ a, b, loops, material: rg.material(loops) })
  }
  return rg.done(bands, where)
}

/**
 * The body seen along the axis with every through opening filled: what the outline profile cuts
 * free. The largest section as it is when it holds the others (the usual part), else their union.
 */
export function silhouetteOf(rg: Regions, bands: readonly Pick<Band, 'material'>[]): Region {
  const sections = bands
    .map((b) => filled(b.material))
    .sort((x, y) => regionArea(y) - regionArea(x))
  let s: Region = sections[0] ?? EMPTY_REGION
  for (const m of sections.slice(1)) if (!rg.within(m, s)) s = filled(rg.union(s, m))
  return s
}

/**
 * Per band the material in the way of a tool that comes from the first band's side: the band's own
 * section and everything above it. The section itself where nothing above overhangs it, so its
 * loops stay the fitted ones.
 */
export function shadowsOf(rg: Regions, bands: readonly Band[]): Region[] {
  const out: Region[] = []
  for (const b of bands) {
    const above = out.at(-1)
    out.push(
      above === undefined || rg.within(above, b.material)
        ? b.material
        : rg.union(above, b.material),
    )
  }
  return out
}

/** A void reached from one side: one connected region, from band `first` to its floor's `last`. */
export interface VoidNode {
  readonly region: Region
  readonly bounds: Bounds2
  /** Band indices in the order the tool meets them (0 = the band at the side it comes from). */
  readonly first: number
  last: number
  /** The void just above whose floor this one lies in. */
  readonly parent: VoidNode | undefined
  /** It meets the part's outline. */
  readonly open: boolean
}

/** The connected voids of a shadow inside the silhouette, slivers and specks left out. */
export function voidPieces(
  rg: Regions,
  silhouette: Region,
  shadow: Region,
  minArea: number,
): Region[] {
  const inside = rg.shrunk(silhouette)
  return rg
    .real(rg.minus(inside, shadow))
    .pieces.map(one)
    .filter((r) => regionArea(r) >= minArea)
}

/** Whether a void meets the outline: a side of it runs along the silhouette less a sliver. */
export function meetsOutline(rg: Regions, silhouette: Region, region: Region): boolean {
  const outline = regionLoops(silhouette)
  return region.pieces.some((p) =>
    p.outer.elements.some(
      (e) => (rg.distance(outline, elementPointAt(e, 0.5).point) ?? Infinity) <= 1.5 * rg.sliver,
    ),
  )
}

/** The bounds of a void, on the outline where it is within a sliver or two of it. */
function voidBounds(rg: Regions, silhouette: Region, region: Region): Bounds2 {
  const b = boundsOfRegion(region)
  const s = boundsOfRegion(silhouette)
  const snap = (x: number, to: number) => (Math.abs(x - to) <= 2 * rg.sliver ? to : x)
  return {
    min: [snap(b.min[0], s.min[0]), snap(b.min[1], s.min[1])],
    max: [snap(b.max[0], s.max[0]), snap(b.max[1], s.max[1])],
  }
}

/** The voids reached from the first band's side, outer before inner. */
export function voidNodes(
  rg: Regions,
  silhouette: Region,
  shadows: readonly Region[],
  minArea: number,
): VoidNode[] {
  const nodes: VoidNode[] = []
  shadows.forEach((shadow, i) => {
    const above = nodes.filter((n) => n.last === i - 1)
    for (const region of voidPieces(rg, silhouette, shadow, minArea)) {
      const same = above.find((n) => rg.same(n.region, region))
      if (same !== undefined) same.last = i
      else
        nodes.push({
          region,
          bounds: voidBounds(rg, silhouette, region),
          first: i,
          last: i,
          parent: above.find((n) => rg.within(region, n.region)),
          open: meetsOutline(rg, silhouette, region),
        })
    }
  })
  return nodes
}

/**
 * The shape that cuts a void: the void itself, and where it meets the outline `OPEN_OVERRUN` past
 * it. Its walls are the section's own loops; the void only says which part of the plane is meant,
 * so a second void beside it is not cut to this one's depth.
 */
export function voidShape(
  rg: Regions,
  silhouette: Region,
  shadow: Region,
  region: Region,
  open: boolean,
): Region {
  if (!open) return region
  // to the walls, and a sliver past the outline
  const inside = rg.minus(rg.offset(region, -2 * rg.sliver), shadow)
  const outside = rg.minus(rg.offset(filled(region), -OPEN_OVERRUN), silhouette)
  const all = rg.union(outside, inside)
  return {
    pieces: all.pieces.filter((p) => rg.real(rg.and(one(p), region)).pieces.length > 0),
  }
}

/** The inside corners of a void's shape that lie in the part: those of the overrun are in waste. */
export function voidCorners(
  shape: Region,
  region: Region,
  port: Pick<Region2dPort, 'contains' | 'distance'>,
): { readonly minInsideRadius?: number; readonly sharpCount: number } {
  const inPart = (p: Vec2) =>
    port.contains(region, p) || (port.distance(regionLoops(region), p)?.distance ?? Infinity) <= 0.1
  const corners = insideCorners(regionLoops(shape), 1).filter((c) => inPart(c.at))
  const radii = corners.filter((c) => c.radius > 0).map((c) => c.radius)
  return {
    ...(radii.length === 0 ? {} : { minInsideRadius: minOf(radii) }),
    sharpCount: corners.length - radii.length,
  }
}

/** The centre and diameter of a region that is one disc. */
export function discOf(
  r: Region,
): { readonly centre: readonly [number, number]; readonly diameter: number } | undefined {
  const [p, ...rest] = r.pieces
  if (p === undefined || rest.length > 0 || p.holes.length > 0) return undefined
  const { min, max } = boundsOfRegion(r)
  const w = max[0] - min[0]
  const h = max[1] - min[1]
  const d = (w + h) / 2
  const full = (Math.PI * d * d) / 4
  if (Math.abs(w - h) > 0.02 * d || Math.abs(Math.abs(signedArea(p.outer)) - full) > 0.02 * full)
    return undefined
  return { centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2], diameter: d }
}

/** A region as fitted loops (outer ones counter-clockwise, holes clockwise), largest first. */
export function regionAsLoops(r: Region): FittedLoop[] {
  const loop = (l: Loop, role: 'outer' | 'hole'): FittedLoop => ({
    role,
    open: false,
    loop: l,
    area: Math.abs(signedArea(l)),
    bounds: chainBounds(l.elements) ?? { min: [0, 0], max: [0, 0] },
    ...loopInsideCorners(l),
    maxDeviation: 0,
  })
  return r.pieces
    .flatMap((p) => [loop(p.outer, 'outer'), ...p.holes.map((h) => loop(h, 'hole'))])
    .sort((a, b) => b.area - a.area)
}

/**
 * The shapes of `design.shape.import { from: { loops: 'void' | 'outline' } }`: the voids at `depth`
 * a tool from the first band's side reaches (each with the bounds recognition names it by), or
 * the body's silhouette.
 */
export function referenceShapes(
  rg: Regions,
  bands: readonly Band[],
  which: 'void' | 'outline',
  depth: number,
  minArea: number,
): { readonly bounds: Bounds2; readonly region: Region }[] {
  const s = silhouetteOf(rg, bands)
  if (which === 'outline')
    return s.pieces.map((p) => ({ bounds: boundsOfRegion(one(p)), region: one(p) }))
  const i = bands.findIndex((b) => depth > b.a && depth <= b.b)
  if (i < 0) return []
  const shadow = shadowsOf(rg, bands.slice(0, i + 1)).at(-1)!
  return voidPieces(rg, s, shadow, minArea).map((r) => ({
    bounds: voidBounds(rg, s, r),
    region: voidShape(rg, s, shadow, r, meetsOutline(rg, s, r)),
  }))
}

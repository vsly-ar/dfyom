/**
 * The slopes of a reference body as sloped pockets (DIR8): which flat tilted faces
 * (`mesh-planes.ts`) recognition cuts, the shape and depth of each, and the body with those slopes
 * **filled** up to the surface they start on, so the 2.5D finders beside them read a body without
 * slopes. Recognition (`reference-operations.ts`) and `design.shape.import { from: { loops:
 * 'void' | 'outline' | 'slope' } }` fill the same slopes, so both name the same regions.
 * Pure apart from the 2D port. Doc: docs/modes/import.md#slopes
 *
 * A slope is read in the frame of the face it is cut from (its **own** frame); what fills the body
 * is in the frame of the face the body is read from.
 */
import { Err, Ok, type AsyncAppResult } from '../../shared/result'
import {
  line,
  regionArea,
  regionLoops,
  reverseLoop,
  type Bounds2,
  type Element,
  type Loop,
  type Region,
} from '../geometry/2d/model'
import type { Direction } from '../geometry/face'
import type { Vec2 } from '../geometry/model'
import type { PlaneHinge } from '../geometry/plane'
import { hingeAcross, hingeDistance, type FaceSize } from '../geometry/slope'
import { insideCorners } from '../geometry/shape-measure'
import { Quantity } from '../quantity/quantity'
import type { MeshLevel } from './mesh-levels'
import { PLANE_FIT, type MeshPlane } from './mesh-planes'
import type { MeshSlab } from './mesh-slabs'
import type { UserPlaneDTO } from './part.dto'
import { grooveSlab, type Groove } from './reference-grooves'
import type { FittedLoop } from './reference-section'
import {
  boundsOfRegion,
  LEVEL_MERGE,
  meetsOutline,
  OPEN_OVERRUN,
  regionAsLoops,
  type Band,
  type Regions,
} from './reference-voids'

/** A slope to cut from one face, in that face's frame (mm, depths below it). */
export interface BodySlope {
  readonly side: 'face' | 'opposite'
  readonly hinge: PlaneHinge
  readonly angle: number
  /** The face's projection as the model has it. */
  readonly region: Region
  /** The same without the holes where the model lies lower: those are cut on their own. */
  readonly whole: Region
  readonly bounds: Bounds2
  readonly rings: readonly (readonly Vec2[])[]
  /** The model's depth: `at` at the frame's origin, falling by `g` per mm along `dir`. */
  readonly at: number
  readonly g: number
  readonly dir: Vec2
  /** The face's middle and the depth there: where a rounded angle meets the model. */
  readonly middle: { readonly p: Vec2; readonly depth: number }
  readonly top: number
  readonly bottom: number
  /** The surface it is cut from: a level it starts on, else the body's own top on its side. */
  readonly start: number
}

/** One face as the slopes seen from it are read. */
export interface SlopeSide {
  readonly planes: readonly MeshPlane[]
  /** Depth of the body's own top below this face (mm). */
  readonly top: number
  /** The stock face's size, and what takes the part's face frame to the stock's (mm). */
  readonly face: FaceSize
  readonly shift: Vec2
}
export type SlopeSides = Readonly<Record<BodySlope['side'], SlopeSide>>

/** 45° within this is an edge chamfer's angle (degrees), as the wall check reads it. */
const CHAMFER_ANGLE = 5
/** From this tilt on (degrees) a face with a round foot is the flank of a tapered ball's groove. */
const FLANK_MIN = 45
/** A fill reaches this far under the slope, so that it joins the material there (mm). */
const JOIN = 0.05
/** Gaps up to twice this between a fill and the material beside it are the fits' (mm). */
const SEAM = 0.015
/** Two cuts side by side overlap by this (mm). */
const FIN = 0.003

/**
 * What else cuts a face that a user plane could say: `chamfer`, the run of an edge chamfer (45° at
 * the body's top, going on round a corner), which the wall check suggests whole; `groove`, the
 * flank of a groove swept with a tapered ball, which is a `notch`.
 */
export function cutOtherwise(p: MeshPlane, bodyTop: number): 'chamfer' | 'groove' | undefined {
  if (p.runsOn === true && Math.abs(p.tilt - 45) <= CHAMFER_ANGLE && p.top - bodyTop <= LEVEL_MERGE)
    return 'chamfer'
  return p.roundFoot === true && p.tilt >= FLANK_MIN ? 'groove' : undefined
}

/**
 * The slopes recognition cuts: every face a user plane can say that nothing else cuts
 * (`cutOtherwise`).
 */
export function bodySlopes(
  rg: Regions,
  sides: SlopeSides,
  levels: readonly MeshLevel[],
): BodySlope[] {
  return (['face', 'opposite'] as const).flatMap((side) =>
    sides[side].planes.flatMap((p): BodySlope[] => {
      const top = sides[side].top
      if (p.plane === undefined) return []
      const region = rg.material(p.loops)
      if (cutOtherwise(p, top) !== undefined || region.pieces.length === 0) return []
      const { dir } = hingeDistance(p.plane.hinge, sides[side].face)
      const along = dir[0] !== 0 ? 0 : 1
      const g = Math.abs(p.normal[along]) / p.normal[2]
      const depthOf = (l: MeshLevel) => (side === 'face' ? l.depth : (l.depthFromOpposite ?? NaN))
      const level = levels.find(
        (l) => l.facing === side && Math.abs(depthOf(l) - p.top) <= 2 * LEVEL_MERGE,
      )
      return [
        {
          side,
          ...p.plane,
          region,
          whole: rg.material(p.loops.filter((_, i) => p.lower[i] !== true)),
          bounds: boundsOfRegion(region),
          rings: p.rings,
          at: -p.at[2] - g * (dir[0] * p.at[0] + dir[1] * p.at[1]),
          g,
          dir,
          middle: { p: [p.at[0], p.at[1]], depth: -p.at[2] },
          top: p.top,
          bottom: p.bottom,
          start: level === undefined ? top : depthOf(level),
        },
      ]
    }),
  )
}

/** Of the strip round a slope this part must be open above a floor that the slope starts on. */
const ROUND_OPEN = 0.5
const ROUND = 0.5

/**
 * The surface a slope is cut from: the deepest floor above it that goes on round it (a slope in
 * the floor of a pocket), else what `bodySlopes` says.
 */
export async function slopeStart(
  rg: Regions,
  s: BodySlope,
  levels: readonly MeshLevel[],
  section: (depth: number) => AsyncAppResult<readonly FittedLoop[]>,
): AsyncAppResult<number> {
  const floors = levels
    .filter((l) => l.facing === s.side)
    .map((l) => (s.side === 'face' ? l.depth : (l.depthFromOpposite ?? NaN)))
    .filter((d) => d > s.start + 2 * LEVEL_MERGE && d < s.top - 2 * LEVEL_MERGE)
    .sort((a, b) => b - a)
  const strip = rg.minus(rg.offset(s.whole, -ROUND), s.whole)
  for (const d of floors) {
    const m = await section(d - 2 * LEVEL_MERGE)
    if (m.isErr()) return Err(m.unwrapErr())
    const open = rg.minus(strip, rg.material(m.unwrap()))
    if (regionArea(open) > ROUND_OPEN * regionArea(strip)) return Ok(d)
  }
  return Ok(s.start)
}

/** A region in another frame (a mirror: arcs turn the other way round). */
export function mirroredRegion(r: Region, to: (p: Vec2) => Vec2): Region {
  const loop = (l: Loop): Loop =>
    reverseLoop({
      elements: l.elements.map((e): Element =>
        e.kind === 'line'
          ? { ...e, a: to(e.a), b: to(e.b) }
          : { ...e, a: to(e.a), b: to(e.b), centre: to(e.centre), ccw: !e.ccw },
      ),
    })
  return { pieces: r.pieces.map((p) => ({ outer: loop(p.outer), holes: p.holes.map(loop) })) }
}

/** The part of a region where the slope lies at least `depth` deep. */
export function deeperThan(rg: Regions, r: Region, s: BodySlope, depth: number): Region {
  const { min, max } = boundsOfRegion(r)
  const from = (depth - s.at) / s.g
  const along = s.dir[0] !== 0 ? 0 : 1
  const falls = s.dir[along]! > 0
  const lo: [number, number] = [min[0] - 1, min[1] - 1]
  const hi: [number, number] = [max[0] + 1, max[1] + 1]
  if (falls) lo[along] = Math.max(lo[along], from)
  else hi[along] = Math.min(hi[along], -from)
  if (lo[along] >= hi[along]) return { pieces: [] }
  const c: Vec2[] = [lo, [hi[0], lo[1]], hi, [lo[0], hi[1]]]
  const box: Loop = { elements: c.map((p, i) => line(p, c[(i + 1) % 4]!)) }
  return rg.and(r, { pieces: [{ outer: box, holes: [] }] })
}

/** Whether a plane of this angle (degrees) at the slope's hinge is the slope, to `PLANE_FIT` / 2. */
export function cutsSlope(s: BodySlope, angle: number): boolean {
  const along = s.dir[0] !== 0 ? 0 : 1
  const reach = (s.bounds.max[along] - s.bounds.min[along]) / 2
  return Math.abs(Math.tan((angle * Math.PI) / 180) - s.g) * reach <= PLANE_FIT / 2
}

/** The inside corners of a slope's walls: none where it meets the outline. */
export function slopeCorners(
  rg: Regions,
  silhouette: Region,
  s: BodySlope,
): { readonly minInsideRadius?: number; readonly sharpCount: number } {
  const outline = regionLoops(silhouette)
  const corners = insideCorners(regionLoops(s.whole), 1).filter(
    (c) => (rg.distance(outline, c.at) ?? Infinity) > 0.1,
  )
  const radii = corners.filter((c) => c.radius > 0).map((c) => c.radius)
  return {
    ...(radii.length === 0 ? {} : { minInsideRadius: Math.min(...radii) }),
    sharpCount: corners.length - radii.length,
  }
}

/**
 * What a slope's pocket reaches into the deeper voids beside it: shapes are placed to a rounded
 * micrometre, and two that only touch would leave a fin between them.
 */
function seams(rg: Regions, shape: Region, solid: Region): Region {
  const moved = (d: Vec2): Region => {
    const to = (p: Vec2): Vec2 => [p[0] + d[0], p[1] + d[1]]
    const loop = (l: Loop): Loop => ({
      elements: l.elements.map((e) =>
        e.kind === 'line'
          ? { ...e, a: to(e.a), b: to(e.b) }
          : { ...e, a: to(e.a), b: to(e.b), centre: to(e.centre) },
      ),
    })
    return { pieces: shape.pieces.map((p) => ({ outer: loop(p.outer), holes: p.holes.map(loop) })) }
  }
  let out: Region = { pieces: [] }
  for (const d of [
    [FIN, 0],
    [-FIN, 0],
    [0, FIN],
    [0, -FIN],
  ] as const) {
    const past = rg.minus(rg.minus(moved(d), shape), solid)
    const pieces = past.pieces.filter((p) => {
      const { min, max } = boundsOfRegion({ pieces: [p] })
      return regionArea({ pieces: [p] }) > 0.3 * FIN * Math.max(max[0] - min[0], max[1] - min[1])
    })
    out = rg.union(out, { pieces })
  }
  return out
}

/** The shape that cuts a slope and its depth below its stock face, as the sloped pocket reads it. */
export interface SlopeCut {
  readonly shape: Region
  readonly depth: number
}

/**
 * The shape of a slope's pocket: its projection, and where it meets the outline `OPEN_OVERRUN` past
 * it as any step (`voidShape`), but uphill only as far as the slope lies below the surface it
 * starts on. `silhouette` and the `solid` body at the slope's foot in the slope's own frame.
 */
export function slopeCut(
  rg: Regions,
  silhouette: Region,
  s: BodySlope,
  solid: Region,
  { face, shift }: SlopeSide,
  angle = s.angle,
): SlopeCut {
  let shape = rg.union(s.whole, seams(rg, s.whole, solid))
  if (meetsOutline(rg, silhouette, s.region)) {
    // a hair over the outline, so the two parts join
    const rim = rg.minus(rg.offset(shape, -SEAM), rg.offset(silhouette, SEAM))
    const past = rg.minus(rg.offset(shape, -OPEN_OVERRUN), silhouette)
    const all = rg.union(rg.union(past, rim), shape)
    const near = {
      pieces: all.pieces.filter((p) => rg.real(rg.and({ pieces: [p] }, s.whole)).pieces.length > 0),
    }
    shape = deeperThan(rg, near, s, Math.min(s.start, s.top))
  }
  // the pocket's depth is read at its point nearest the hinge, never past the stock's edge
  // (`slopeFloor`, geometry/slope.ts)
  const { c } = hingeDistance(s.hinge, face)
  const { min, max } = boundsOfRegion(shape)
  const along = s.dir[0] !== 0 ? 0 : 1
  const least = s.dir[along]! > 0 ? min[along] : -max[along]
  const moved = s.dir[0] * shift[0] + s.dir[1] * shift[1]
  const d0 = Math.min(hingeAcross(s.hinge, face), Math.max(0, least + moved + c))
  const m = s.middle
  const g = Math.tan((angle * Math.PI) / 180)
  const run = d0 - c - moved - (s.dir[0] * m.p[0] + s.dir[1] * m.p[1])
  return { shape, depth: m.depth + g * run }
}

/** What a sloped pocket is made from: where it lies, and the planes the part has already. */
export interface SlopePlace {
  /** The body's outline and its section at the slope's foot, in the slope's own frame. */
  readonly silhouette: Region
  readonly solid: Region
  readonly side: SlopeSide
  readonly face: string
  readonly direction: Direction
  readonly planes: readonly UserPlaneDTO[]
  /** A length (mm) as a command reads it. */
  readonly len: (mm: number) => string
}

/**
 * The plane, the shape and the args of a slope's pocket, but for the floor it is cut from and its
 * depth from there: on a plane of the part that is parallel to it, else on a new one (`$plane`).
 */
export function slopeSuggestion(rg: Regions, s: BodySlope, at: SlopePlace) {
  const known = at.planes
    .filter((p) => p.face === at.direction && p.hinge === s.hinge)
    .map((p) => ({ id: p.id, angle: Quantity.fromDTO(p.angle).unwrap().canonical }))
    .find((p) => cutsSlope(s, p.angle))
  const degrees = known?.angle ?? s.angle
  const { min, max } = s.bounds
  return {
    cutter: slopeCut(rg, at.silhouette, s, at.solid, at.side, degrees),
    angle: Math.round(degrees * 1e4) / 1e4,
    args: {
      shape: { kind: 'named', shapeId: '$from', center: '$placeAt' },
      anchor: { u: 'min', v: 'min' },
      slope: known?.id ?? '$plane',
    },
    from: {
      face: at.face,
      depth: at.len((s.top + s.bottom) / 2),
      loops: 'slope',
      match: [min, max].map((p) => p.map((v) => Math.round(v * 1000) / 1000 + 0)),
    },
    ...(known === undefined
      ? { plane: { face: at.direction, hinge: s.hinge, angle: `${s.angle}°` } }
      : {}),
  }
}

// ── the body with its slopes filled ───────────────────────────────────────────────────────

/** The space over a slope, from the surface it starts on, in the frame the body is read in. */
interface Fill {
  readonly slope: BodySlope
  readonly rings: readonly (readonly Vec2[])[]
  /** The slope's depth in the reading frame: `at + g · p`. */
  readonly at: number
  readonly g: Vec2
  readonly from: number
  readonly to: number
}

/** Over the part of a closed ring where `inside` ≥ 0 (signed): its area and ∫ of the slope's depth. */
function polygonIntegral(
  ring: readonly Vec2[],
  inside: ((p: Vec2) => number) | undefined,
  f: Pick<Fill, 'at' | 'g'>,
): { readonly area: number; readonly slope: number } {
  const pts: Vec2[] = []
  if (inside === undefined) pts.push(...ring)
  else
    for (const [i, a] of ring.entries()) {
      const b = ring[(i + 1) % ring.length]!
      const [da, db] = [inside(a), inside(b)]
      if (da >= 0) pts.push(a)
      if (da >= 0 !== db >= 0) {
        const t = da / (da - db)
        pts.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
      }
    }
  if (pts.length < 3) return { area: 0, slope: 0 }
  // about the first point, so small regions far from the origin keep their digits
  const o = pts[0]!
  let [area, mu, mv] = [0, 0, 0]
  for (const [i, a] of pts.entries()) {
    const b = pts[(i + 1) % pts.length]!
    const [au, av, bu, bv] = [a[0] - o[0], a[1] - o[1], b[0] - o[0], b[1] - o[1]]
    const c = au * bv - bu * av
    area += c / 2
    mu += (c * (au + bu)) / 6
    mv += (c * (av + bv)) / 6
  }
  return { area, slope: (f.at + f.g[0] * o[0] + f.g[1] * o[1]) * area + f.g[0] * mu + f.g[1] * mv }
}

/** A body with the space over its slopes and in its grooves filled, as the finders beside them read it. */
export class FilledBody {
  readonly fills: readonly Fill[]
  /** mm³ of the space filled. */
  readonly volume: number

  /** `toFace`: the opposite face's frame to the face's; `thickness`: the stock's. */
  constructor(
    private readonly rg: Regions,
    slopes: readonly BodySlope[],
    private readonly toFace: (p: Vec2) => Vec2,
    private readonly thickness: number,
    readonly grooves: readonly Groove[] = [],
  ) {
    this.fills = slopes.map((slope): Fill => {
      const own = slope.side === 'face'
      const rings = own ? slope.rings : slope.rings.map((r) => r.map(toFace).reverse())
      if (own)
        return {
          slope,
          rings,
          at: slope.at,
          g: [slope.g * slope.dir[0], slope.g * slope.dir[1]],
          from: slope.start,
          to: slope.bottom,
        }
      const o = toFace([0, 0])
      const [u, v] = [toFace([1, 0]), toFace([0, 1])]
      // the frames differ by a mirror and a shift, so its transpose takes a point back
      const d = slope.dir
      const g: Vec2 = [
        -slope.g * (d[0] * (u[0] - o[0]) + d[1] * (v[0] - o[0])),
        -slope.g * (d[0] * (u[1] - o[1]) + d[1] * (v[1] - o[1])),
      ]
      return {
        slope,
        rings,
        at: thickness - slope.at - (g[0] * o[0] + g[1] * o[1]),
        g,
        from: thickness - slope.bottom,
        to: thickness - slope.start,
      }
    })
    this.volume =
      this.fills.reduce((t, f) => t + this.filled(f, Infinity).volume, 0) +
      grooves.reduce((t, g) => t + grooveSlab(g, Infinity).volume, 0)
  }

  /** Volume (mm³) of a fill above `depth` below the reading face, and its section area there. */
  private filled(f: Fill, depth: number): MeshSlab {
    if (depth <= f.from) return { volume: 0, area: 0 }
    const s = (p: Vec2) => f.at + f.g[0] * p[0] + f.g[1] * p[1]
    let volume = 0
    let area = 0
    for (const ring of f.rings) {
      const deep = polygonIntegral(ring, (p) => s(p) - depth, f)
      const all = polygonIntegral(ring, undefined, f)
      if (f.slope.side === 'face') {
        volume += all.slope - deep.slope - (all.area - deep.area) * f.from
        if (deep.area !== 0) volume += (depth - f.from) * deep.area
        area += deep.area
      } else {
        // from the slope down to `to`
        const z = Math.min(depth, f.to)
        const low = polygonIntegral(ring, (p) => z - s(p), f)
        volume += z * low.area - low.slope
        if (depth < f.to) area += low.area
      }
    }
    return { volume, area }
  }

  /** The body's slabs (`meshSlabs`) with the slopes filled. */
  slabs(slabs: readonly MeshSlab[], depths: readonly number[]): readonly MeshSlab[] {
    return slabs.map((x, i) =>
      [
        ...this.fills.map((f) => this.filled(f, depths[i]!)),
        ...this.grooves.map((g) => grooveSlab(g, depths[i]!)),
      ].reduce((t, m) => ({ volume: t.volume + m.volume, area: t.area + m.area }), x),
    )
  }

  /** The part of `r` (the slope's own frame) at `depth` below the reading face, in that frame. */
  at(slope: BodySlope, r: Region, depth: number, join = 0): Region {
    const own = slope.side === 'face' ? depth : this.thickness - depth
    const cut = deeperThan(this.rg, r, slope, own - join * slope.g)
    return slope.side === 'face' ? cut : mirroredRegion(cut, this.toFace)
  }

  /** The body's closed loops at `depth` with the slopes filled; untouched ones stay as fitted. */
  loops(loops: readonly FittedLoop[], depth: number): readonly FittedLoop[] {
    const { rg } = this
    let more: Region = { pieces: [] }
    for (const f of this.fills)
      if (depth > f.from && depth < f.to)
        more = rg.union(more, this.at(f.slope, f.slope.region, depth, JOIN))
    // a groove's fill overlaps the walls beside it, so it leaves no gap to close
    const cut = this.grooves.filter((g) => depth >= g.from && depth <= g.to)
    const plugged = (r: Region) => cut.reduce((t, g) => rg.union(t, g.filler), r)
    if (more.pieces.length === 0 && cut.length === 0) return loops
    const open = loops.filter((l) => l.open)
    const body = rg.material(loops)
    // two fits of one wall leave hairline gaps: closed where both are that near
    const joined = rg.union(body, more)
    const gaps = rg
      .minus(rg.and(rg.offset(more, -SEAM), rg.offset(body, -SEAM)), joined)
      // where both end at the outline the two offsets meet outside it: a speck, no gap
      .pieces.filter((p) => {
        const { min, max } = boundsOfRegion({ pieces: [p] })
        return Math.max(max[0] - min[0], max[1] - min[1]) > 4 * (JOIN + SEAM)
      })
    const all = plugged(rg.union(joined, { pieces: gaps }))
    return [
      ...regionAsLoops(all).map((l) => {
        const same = loops.find(
          (x) =>
            !x.open &&
            x.role === l.role &&
            Math.abs(x.area - l.area) <= 1e-6 * l.area &&
            [0, 1].every(
              (k) =>
                Math.abs(x.bounds.min[k]! - l.bounds.min[k]!) < 1e-6 &&
                Math.abs(x.bounds.max[k]! - l.bounds.max[k]!) < 1e-6,
            ),
        )
        if (same === undefined) this.made.add(l)
        return same ?? l
      }),
      ...open,
    ]
  }

  private readonly made = new WeakSet<FittedLoop>()
  /** Whether the model's own section has this loop (none that a fill changed). */
  has(loop: FittedLoop): boolean {
    return !this.made.has(loop)
  }
  /** The filled body beside a slope's foot, in the slope's own frame. */
  solidAt(slope: BodySlope, bands: readonly Band[], toOpposite: (p: Vec2) => Vec2): Region {
    const own = slope.side === 'face'
    const z = own ? slope.bottom - 2 * LEVEL_MERGE : this.thickness - slope.bottom + 2 * LEVEL_MERGE
    const m = bands.find((b) => z >= b.a && z <= b.b)?.material ?? { pieces: [] }
    return own ? m : mirroredRegion(m, toOpposite)
  }
  /** Whether a slope or a groove is filled at this depth. */
  fillsAt(depth: number): boolean {
    return [...this.fills, ...this.grooves].some((f) => depth > f.from && depth < f.to)
  }
}

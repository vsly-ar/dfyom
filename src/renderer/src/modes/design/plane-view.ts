// User planes in Design (stock model SM-10e): an edge named by the side of the part it lies on,
// the row's read-out ("Top · 15° · falls toward back", DF890), and what the viewport draws of a
// plane (part frame, mm): its section of the stock (translucent), its start line (the hinge edge,
// or DF890 a sloped floor's shallowest line when drawn through the slope), the base face's line
// beyond it, the angle's arc between them and the fall arrow, from the core's `planeFrame`,
// `planeSection` and `planeSectionAt`. Pure.
// Doc: docs/architecture/stock-model.md#sm-10e-implemented,
// docs/plans/proposal-plane-placement.md#draw-it-through-its-slope
import type { UserPlaneDTO } from '../../../../core/design/part.dto'
import {
  DIRECTION,
  DIRECTION_LABEL,
  faceFrame,
  localStock,
  type Direction,
} from '../../../../core/geometry/face'
import { applyPlacement, type Vec2, type Vec3 } from '../../../../core/geometry/model'
import {
  oppositeEdge,
  planeFrame,
  planeSection,
  planeSectionAt,
  type PlaneGeometry,
  type PlaneHinge,
} from '../../../../core/geometry/plane'
import { quantityOf } from './model'
import type { SlopeSheet } from './plane-sheets'
import { designMessages } from '../../messages/design'

const p = designMessages.planes

/** The part side a face-frame direction points to (`−u` of the top face: `-x`, the left). */
function sideOf(v: readonly number[], sign: 1 | -1): Direction {
  const i = v.findIndex((c) => c !== 0)
  const s = Math.sign(v[i]!) * sign
  return `${s > 0 ? '+' : '-'}${'xyz'[i]}` as Direction
}

/** The side of the part the hinge edge lies on ("the front edge" of the top face: `-y`). */
export function hingeSide(face: Direction, hinge: PlaneHinge): Direction {
  const d = DIRECTION[face]
  return hinge === 'uMin'
    ? sideOf(d.u, -1)
    : hinge === 'uMax'
      ? sideOf(d.u, 1)
      : hinge === 'vMin'
        ? sideOf(d.v, -1)
        : sideOf(d.v, 1)
}

/** "Front edge": any edge of the face named by its part side (a hinge, or the edge it falls toward). */
export const hingeLabel = (face: Direction, hinge: PlaneHinge): string =>
  p.edge(hingeSide(face, hinge))

/** DF890: the edge a plane falls toward (the hinge's opposite). */
export const towardOf = (dto: Pick<UserPlaneDTO, 'hinge'>): PlaneHinge => oppositeEdge(dto.hinge)

/** DF890: "falls toward back". */
export const fallText = (dto: Pick<UserPlaneDTO, 'face' | 'hinge'>): string =>
  p.fallsToward(hingeSide(dto.face, towardOf(dto)))

/** The plane's angle in degrees (NaN while it does not read). */
export const planeAngle = (dto: UserPlaneDTO): number => quantityOf(dto.angle)?.canonical ?? NaN

/** "15°", "12.5°". */
export const angleText = (deg: number): string => `${Math.round(deg * 100) / 100}°`

/** The row's read-out, the face first (DF306), then the fall (DF890): "Top · 15° · falls toward back". */
export const planeReadout = (dto: UserPlaneDTO): string =>
  p.readout(DIRECTION_LABEL[dto.face], angleText(planeAngle(dto)), fallText(dto))

export const planeGeometryOf = (dto: UserPlaneDTO): PlaneGeometry => ({
  id: dto.id,
  face: dto.face,
  hinge: dto.hinge,
  angle: planeAngle(dto),
})

/** What the viewport draws of a plane (part frame, mm). */
export interface PlaneOverlay {
  readonly id: string
  /** Unique per drawn sheet (a plane may be drawn through several slopes). */
  readonly key: string
  /** DF890: drawn from its hinge, or through a sloped floor. */
  readonly through: 'hinge' | 'slope'
  /** The section's corners (closed loop, the first not repeated). */
  readonly outline: readonly Vec3[]
  /** Fill triangles of the section, 9 floats each. */
  readonly fill: Float32Array
  /** The start line drawn heavier: the hinge edge, or a slope's shallowest line. */
  readonly hinge: readonly [Vec3, Vec3]
  /** The angle's arc at the start line's middle, from the base face to the plane. */
  readonly arc: readonly Vec3[]
  /** The base face's line beyond the start line (the arc's other leg). */
  readonly leg: readonly [Vec3, Vec3]
  /** DF890: the fall arrow down the plane (shaft, then the head's tip between its two wings). */
  readonly fall: { readonly shaft: readonly [Vec3, Vec3]; readonly head: readonly Vec3[] }
  /** Where the angle's chip sits, and its text ("15°"). */
  readonly labelAt: Vec3
  readonly label: string
  /** The plane's normal (out of the material). */
  readonly normal: Vec3
  readonly selected: boolean
}

type StockSize = { readonly length: number; readonly width: number; readonly thickness: number }

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]]

/**
 * The parameter range of the line `p + s · e` inside the convex counter-clockwise polygon (plane
 * frame u, v); undefined when the line misses it.
 */
function clipLine(poly: readonly Vec2[], p: Vec2, e: Vec2): [number, number] | undefined {
  let lo = -Infinity
  let hi = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!
    const b = poly[(i + 1) % poly.length]!
    const ex = b[0] - a[0]
    const ey = b[1] - a[1]
    // inside: cross(b − a, x − a) ≥ 0
    const c0 = ex * (p[1] - a[1]) - ey * (p[0] - a[0])
    const c1 = ex * e[1] - ey * e[0]
    if (Math.abs(c1) < 1e-12) {
      if (c0 < -1e-9) return undefined
      continue
    }
    const s = -c0 / c1
    if (c1 > 0) lo = Math.max(lo, s)
    else hi = Math.min(hi, s)
  }
  return lo < hi ? [lo, hi] : undefined
}

/**
 * The overlays of one plane over the stock: from its hinge without `sheets`, else one through
 * each sheet (DF890); none while its angle does not read.
 */
export function planeOverlays(
  dto: UserPlaneDTO,
  stock: StockSize,
  selected: boolean,
  sheets: readonly SlopeSheet[] = [],
): PlaneOverlay[] {
  // DF1194: a mirrored instance's floor falls the other way: its sheet with its own hinge
  if (sheets.some((s) => s.hinge !== undefined))
    return sheets.flatMap(({ hinge, ...sheet }, i) =>
      planeOverlays({ ...dto, hinge: hinge ?? dto.hinge }, stock, selected, [sheet]).map((o) => ({
        ...o,
        key: `${dto.id}:slope:${i}`,
      })),
    )
  const g = planeGeometryOf(dto)
  if (!(g.angle > 0 && g.angle < 90)) return []
  const f = planeFrame(g, stock)
  const face = localStock(dto.face, stock)
  const alongU = dto.hinge === 'vMin' || dto.hinge === 'vMax'
  const at = (u: number, v: number, w = 0): Vec3 => applyPlacement(f, [u, v, w])
  const out: PlaneOverlay[] = []
  if (sheets.length === 0) {
    const s = planeSection(g, stock)
    const outline: Vec3[] = [
      at(s.u[0], s.v[0]),
      at(s.u[1], s.v[0]),
      at(s.u[1], s.v[1]),
      at(s.u[0], s.v[1]),
    ]
    // the hinge edge in the plane frame (it lies in the plane, at the base face's edge)
    const hu = dto.hinge === 'uMax' ? face.length : 0
    const hv = dto.hinge === 'vMax' ? face.width : 0
    const hinge: [Vec3, Vec3] = alongU
      ? [at(0, hv), at(face.length, hv)]
      : [at(hu, 0), at(hu, face.width)]
    out.push(drawn(dto, g, f, stock, `${dto.id}:hinge`, 'hinge', outline, hinge, selected))
    return out
  }
  for (const [i, sheet] of sheets.entries()) {
    const poly = planeSectionAt(g, stock, sheet.offset)
    if (poly.length < 3) continue
    const outline = poly.map((c) => at(c[0], c[1], sheet.offset))
    // the floor's shallowest line, along the hinge, clipped to the sheet
    const e: Vec2 = alongU ? [1, 0] : [0, 1]
    const range = clipLine(poly, sheet.start, e)
    if (range === undefined) continue
    const end = (t: number) =>
      at(sheet.start[0] + t * e[0], sheet.start[1] + t * e[1], sheet.offset)
    const start: [Vec3, Vec3] = [end(range[0]), end(range[1])]
    out.push(drawn(dto, g, f, stock, `${dto.id}:slope:${i}`, 'slope', outline, start, selected))
  }
  return out
}

/** One drawn sheet: the fill, the arc, its chip and the fall arrow at the start line's middle. */
function drawn(
  dto: UserPlaneDTO,
  g: PlaneGeometry,
  f: ReturnType<typeof planeFrame>,
  stock: StockSize,
  key: string,
  through: PlaneOverlay['through'],
  outline: readonly Vec3[],
  hinge: readonly [Vec3, Vec3],
  selected: boolean,
): PlaneOverlay {
  const tri: Vec3[] = []
  for (let k = 1; k + 1 < outline.length; k++) tri.push(outline[0]!, outline[k]!, outline[k + 1]!)
  const fill = new Float32Array(tri.flat())
  // the arc at the start line's middle: the base face's direction away from the hinge (the way
  // the plane falls), turned to the plane's, of a radius that reads at the stock's size
  const face = localStock(dto.face, stock)
  const alongU = dto.hinge === 'vMin' || dto.hinge === 'vMax'
  const base = faceFrame(dto.face, stock)
  const mid: Vec3 = [
    (hinge[0][0] + hinge[1][0]) / 2,
    (hinge[0][1] + hinge[1][1]) / 2,
    (hinge[0][2] + hinge[1][2]) / 2,
  ]
  const sign = dto.hinge === 'uMin' || dto.hinge === 'vMin' ? 1 : -1
  const away = (fr: { u: Vec3; v: Vec3 }): Vec3 =>
    (alongU ? fr.v : fr.u).map((c) => c * sign) as unknown as Vec3
  const a0 = away(base)
  const a1 = away(f)
  const r = Math.max(4, Math.min(face.length, face.width) * 0.3)
  const arc: Vec3[] = []
  const steps = 16
  const th = (g.angle * Math.PI) / 180
  for (let i = 0; i <= steps; i++) {
    // slerp between the two unit directions
    const t = i / steps
    const k0 = Math.sin((1 - t) * th) / Math.sin(th)
    const k1 = Math.sin(t * th) / Math.sin(th)
    arc.push([0, 1, 2].map((j) => mid[j]! + r * (k0 * a0[j]! + k1 * a1[j]!)) as unknown as Vec3)
  }
  const leg: [Vec3, Vec3] = [mid, add(mid, a0, r * 1.25)]
  const half = arc[steps / 2]!
  const labelAt = [0, 1, 2].map((j) => mid[j]! + (half[j]! - mid[j]!) * 1.35) as unknown as Vec3
  // the fall arrow: down the plane from the start line's middle, past the arc
  const along = (alongU ? f.u : f.v) as Vec3
  const tip = add(mid, a1, r * 1.6)
  const back = add(tip, a1, -r * 0.3)
  const fall = {
    shaft: [mid, tip] as const,
    head: [add(back, along, r * 0.18), tip, add(back, along, -r * 0.18)],
  }
  return {
    id: dto.id,
    key,
    through,
    outline,
    fill,
    hinge,
    arc,
    leg,
    fall,
    labelAt,
    label: angleText(g.angle),
    normal: f.n,
    selected,
  }
}

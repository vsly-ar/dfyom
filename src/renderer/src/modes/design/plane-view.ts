// User planes in Design (stock model SM-10e): the hinge edge named by the side of the part it lies
// on, the row's read-out ("Top · 15° · Front edge"), and what the viewport draws of a plane (part frame,
// mm): its section of the stock (translucent), the hinge edge, the base face's edge beyond it and
// the angle's arc between them, from the core's `planeFrame` and `planeSection`. Pure.
// Doc: docs/architecture/stock-model.md#sm-10e-implemented
import type { UserPlaneDTO } from '../../../../core/design/part.dto'
import {
  DIRECTION,
  DIRECTION_LABEL,
  faceFrame,
  localStock,
  type Direction,
} from '../../../../core/geometry/face'
import { applyPlacement, type Vec3 } from '../../../../core/geometry/model'
import {
  oppositeEdge,
  planeFrame,
  planeSection,
  type PlaneGeometry,
  type PlaneHinge,
} from '../../../../core/geometry/plane'
import { quantityOf } from './model'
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
  /** The section's corners (closed loop, the first not repeated). */
  readonly outline: readonly Vec3[]
  /** Fill triangles of the section, 9 floats each. */
  readonly fill: Float32Array
  /** The hinge edge. */
  readonly hinge: readonly [Vec3, Vec3]
  /** The angle's arc at the hinge's middle, from the base face to the plane. */
  readonly arc: readonly Vec3[]
  /** The base face's line beyond the hinge (the arc's other leg). */
  readonly leg: readonly [Vec3, Vec3]
  /** Where the angle's chip sits, and its text ("15°"). */
  readonly labelAt: Vec3
  readonly label: string
  /** The plane's normal (out of the material). */
  readonly normal: Vec3
  readonly selected: boolean
}

type StockSize = { readonly length: number; readonly width: number; readonly thickness: number }

/** The overlay of one plane over the stock; undefined while its angle does not read. */
export function planeOverlay(
  dto: UserPlaneDTO,
  stock: StockSize,
  selected: boolean,
): PlaneOverlay | undefined {
  const g = planeGeometryOf(dto)
  if (!(g.angle > 0 && g.angle < 90)) return undefined
  const f = planeFrame(g, stock)
  const s = planeSection(g, stock)
  const at = (u: number, v: number, w = 0): Vec3 => applyPlacement(f, [u, v, w])
  const outline: Vec3[] = [
    at(s.u[0], s.v[0]),
    at(s.u[1], s.v[0]),
    at(s.u[1], s.v[1]),
    at(s.u[0], s.v[1]),
  ]
  const fill = new Float32Array(
    [outline[0]!, outline[1]!, outline[2]!, outline[0]!, outline[2]!, outline[3]!].flat(),
  )
  // the hinge edge in the plane frame (it lies in the plane, at the base face's edge)
  const face = localStock(dto.face, stock)
  const alongU = dto.hinge === 'vMin' || dto.hinge === 'vMax'
  const hu = dto.hinge === 'uMax' ? face.length : 0
  const hv = dto.hinge === 'vMax' ? face.width : 0
  const hinge: [Vec3, Vec3] = alongU
    ? [at(0, hv), at(face.length, hv)]
    : [at(hu, 0), at(hu, face.width)]
  // the arc at the hinge's middle: the base face's direction away from the hinge, turned to the
  // plane's, of a radius that reads at the stock's size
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
  for (let i = 0; i <= steps; i++) {
    // slerp between the two unit directions
    const t = i / steps
    const th = (g.angle * Math.PI) / 180
    const k0 = Math.sin((1 - t) * th) / Math.sin(th)
    const k1 = Math.sin(t * th) / Math.sin(th)
    arc.push([0, 1, 2].map((j) => mid[j]! + r * (k0 * a0[j]! + k1 * a1[j]!)) as unknown as Vec3)
  }
  const leg: [Vec3, Vec3] = [
    mid,
    [0, 1, 2].map((j) => mid[j]! + r * 1.25 * a0[j]!) as unknown as Vec3,
  ]
  const half = arc[steps / 2]!
  const labelAt = [0, 1, 2].map((j) => mid[j]! + (half[j]! - mid[j]!) * 1.35) as unknown as Vec3
  return {
    id: dto.id,
    outline,
    fill,
    hinge,
    arc,
    leg,
    labelAt,
    label: angleText(g.angle),
    normal: f.n,
    selected,
  }
}

// The coordinate tool's edges (DF1188): the part's real edges (`drawnEdges`) in the world, found once
// per mesh and pose at the first hover, and the one under the pointer with its points. Nearness is
// the edge picker's (`nearestLoop`); a bounding sphere per edge leaves out the rest unprojected.
// Doc: docs/conventions/ui.md#points-of-an-edge-df1188
import {
  Matrix4,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
  type Camera,
  type Ray,
} from 'three'
import { edgePoints, type EdgePoint } from '../../../core/geometry/edge-points'
import type { PartGeometryInput } from '../../../core/geometry/model'
import { drawnEdges, type SolidEdge } from '../../../core/geometry/part-edges'
import { nearestLoop, TIE_PX, type ScreenPoint } from './loop-snap'
import type { Vec3, ViewportMesh } from './mesh'
import { SNAP_PX } from './snap'
import { maxOf, minOf } from '../../../shared/long-arrays'

/** What a mesh's `userData.measureSolid` holds: its labelled mesh and, if known, its geometry. */
export interface MeasureSolid {
  readonly mesh: ViewportMesh
  readonly geometry?: (() => PartGeometryInput | undefined) | undefined
}

/** An edge in the world, with its points. */
export interface WorldEdge {
  readonly points: readonly Vec3[]
  readonly marks: readonly EdgePoint[]
  readonly arc: boolean
  readonly closed: boolean
  readonly middle: Vector3
  readonly reach: number
}

/** The hovered edge and the point of it within reach. */
export interface EdgeHover {
  readonly edge: WorldEdge
  readonly mark: EdgePoint | null
}

const solidEdges = new WeakMap<ViewportMesh, readonly SolidEdge[]>()

/** The mesh's edges in the part frame, found at the first call. */
function edgesOf({ mesh, geometry }: MeasureSolid): readonly SolidEdge[] {
  const known = solidEdges.get(mesh)
  if (known !== undefined) return known
  const found = drawnEdges(mesh, geometry?.())
  solidEdges.set(mesh, found)
  return found
}

/** The mesh's edges in the world. */
export function worldEdges(solid: MeasureSolid, world: Matrix4): WorldEdge[] {
  const v = new Vector3()
  const at = (p: Vec3): Vec3 => {
    v.set(p[0], p[1], p[2]).applyMatrix4(world)
    return [v.x, v.y, v.z]
  }
  return edgesOf(solid).map((e) => {
    const points = e.points.map(at)
    const middle = new Vector3()
    for (const p of points) middle.add(v.set(p[0], p[1], p[2]))
    middle.divideScalar(points.length)
    const reach = maxOf(points.map((p) => middle.distanceTo(v.set(p[0], p[1], p[2]))))
    return {
      points,
      marks: edgePoints(e).map((m) => ({ kind: m.kind, at: at(m.at) })),
      arc: e.round !== undefined,
      closed: e.closed,
      middle,
      reach,
    }
  })
}

/** A camera's scale: mm per px at a depth along its view. */
function mmPerPx(camera: Camera, height: number): (depth: number) => number {
  if (camera instanceof OrthographicCamera) {
    const k = (camera.top - camera.bottom) / camera.zoom / height
    return () => k
  }
  if (camera instanceof PerspectiveCamera) {
    const k = (2 * Math.tan((camera.fov * Math.PI) / 360)) / camera.zoom / height
    return (depth) => Math.max(0, depth) * k
  }
  return () => Infinity
}

export interface HoverView {
  readonly camera: Camera
  readonly size: { readonly width: number; readonly height: number }
  /** The pointer's ray and place (px). */
  readonly ray: Ray
  readonly px: readonly [number, number]
  /** Nothing deeper along the ray shows (the surface under the pointer). */
  readonly maxDepth: number
}

/**
 * The edge under the pointer. `held` is the one hovered before: it stays while the pointer is on
 * one of its points, and an arc's also inside the box of its points, so its centre can be reached.
 */
export function hoveredEdge(
  edges: readonly WorldEdge[],
  held: WorldEdge | null,
  { camera, size, ray, px, maxDepth }: HoverView,
): EdgeHover | null {
  const v = new Vector3()
  const depth = (p: Vector3): number => p.sub(ray.origin).dot(ray.direction)
  const screen = (p: Vec3): ScreenPoint => {
    const z = depth(v.set(p[0], p[1], p[2]))
    v.set(p[0], p[1], p[2]).project(camera)
    return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height, z]
  }
  const nearest = (edge: WorldEdge): EdgePoint | null => {
    const near = edge.marks
      .map((mark) => {
        const [x, y, z] = screen(mark.at)
        return { mark, d: Math.hypot(x - px[0], y - px[1]), z }
      })
      .filter((m) => m.d <= SNAP_PX && m.z > 0)
    if (near.length === 0) return null
    const best = Math.min(...near.map((m) => m.d))
    return near.filter((m) => m.d <= best + TIE_PX).reduce((a, m) => (m.z < a.z ? m : a)).mark
  }
  if (held !== null) {
    const mark = nearest(held)
    if (mark !== null) return { edge: held, mark }
  }
  const scale = mmPerPx(camera, size.height)
  const candidates = edges.filter((e) => {
    const far = depth(v.copy(e.middle)) + e.reach
    const reach = e.reach + 2 * SNAP_PX * scale(far)
    return far > 0 && ray.distanceSqToPoint(e.middle) <= reach * reach
  })
  const s = nearestLoop(
    px,
    candidates.map((e, i) => ({ key: String(i), open: true, points: e.points.map(screen) })),
    { maxDepth },
  )
  const edge = s === null ? undefined : candidates[Number(s.key)]
  if (edge !== undefined) return { edge, mark: nearest(edge) }
  if (held?.arc !== true) return null
  const box = [...held.points, ...held.marks.map((m) => m.at)].map(screen)
  const inside = [0, 1].every((k) => {
    const all = box.map((p) => p[k]!)
    return px[k]! >= minOf(all) - SNAP_PX && px[k]! <= maxOf(all) + SNAP_PX
  })
  return inside ? { edge: held, mark: null } : null
}

// The 3D view's snapped point under the pointer, shared by the measure tool (task U3) and the
// coordinate tool (hardening DF616): a ray through the meshes tagged `userData.measure` (the
// part, the stock, a shown reference; the ghost is not pickable for selection, so this raycasts
// them itself), snapped to the nearest vertex of the triangle hit or a stock corner within
// `SNAP_PX`, unless Alt is held or snapping is off. Hardening DF552: circle centres (a hole's rim)
// and the midpoints of straight edges are targets too, read off each mesh's feature edges
// (`userData.measureEdges`, `edgeSnapFeatures`, once per mesh and pose), and the stock box's edge
// midpoints; a circle centre within reach wins over vertices, among coaxial centres the nearest
// the camera; targets behind the surface under the pointer are left out. Hardening DF619: in a
// posed scene (DF306, DF560) the stock box's targets are posed too, so they sit where it is drawn.
// Points are scene points (the posed frame when posed). Hardening DF1188: with `edges` the part's
// own edges take the place of its triangles' vertices, and the hovered one comes with its points
// (`edge-hover.ts`).
// Doc: docs/conventions/ui.md#snap-and-measure
import { barRing } from './mesh'
import type { RootState } from '@react-three/fiber'
import {
  Mesh,
  Raycaster,
  Vector2,
  Vector3,
  type BufferAttribute,
  type Intersection,
  type Object3D,
} from 'three'
import type { Placement } from '../../../core/geometry/model'
import { edgeSnapFeatures, type EdgeSnapFeatures } from '../../../core/geometry/snap-features'
import { partToScene } from '../../../core/geometry/coordinates'
import { hoveredEdge, worldEdges, type MeasureSolid, type WorldEdge } from './edge-hover'
import type { Box, Vec3 } from './mesh'
import { SNAP_PX, snapPoint, type SnapKind, type SnapPoint } from './snap'

/** A target of the 3D view: a snap's, or an arc's quadrant. */
export type PickKind = SnapKind | 'quadrant'

/** A point under the pointer: where, and the snap target it took (null: none). */
export interface SnapHit {
  readonly at: Vec3
  readonly kind: PickKind | null
  /** DF1188: the hovered edge (`edges` only). */
  readonly edge?: WorldEdge | undefined
}

/** What the picker reads of a pointer or key event. */
export interface PointerState {
  readonly clientX: number
  readonly clientY: number
  readonly altKey: boolean
  readonly shiftKey: boolean
}

export interface SnapOptions {
  /** The stock box (part frame); its corners and edge midpoints are targets. */
  readonly stock: Box | null
  /** The window's Snap toggle. */
  readonly snap: boolean
  /** The scene's pose (DF560); the stock targets are posed with it. */
  readonly pose?: Placement | null | undefined
  /** DF1188: offer the points of the part's hovered edge, not its triangles' vertices. */
  readonly edges?: boolean
}

/** Pixels within which coaxial circle centres count as one place: the nearest the camera wins. */
const CENTRE_TIE_PX = 2

/** DF552: midpoints of a box's 12 edges. */
export function edgeMidpoints(b: Box): Vec3[] {
  const out: Vec3[] = []
  const mid = [0, 1, 2].map((i) => (b.min[i]! + b.max[i]!) / 2)
  for (let axis = 0; axis < 3; axis++)
    for (const p of [b.min[(axis + 1) % 3]!, b.max[(axis + 1) % 3]!])
      for (const q of [b.min[(axis + 2) % 3]!, b.max[(axis + 2) % 3]!]) {
        const v: number[] = [0, 0, 0]
        v[axis] = mid[axis]!
        v[(axis + 1) % 3] = p
        v[(axis + 2) % 3] = q
        out.push([v[0]!, v[1]!, v[2]!])
      }
  return out
}

/** Corners of a box. */
export function boxCorners(b: Box): Vec3[] {
  // DF1532: a round bar has none: where its end circles touch the box
  if (b.bar === true) return [b.min[0], b.max[0]].flatMap((x) => barRing(b, x, 4).slice(0, 4))
  const out: Vec3[] = []
  for (const x of [b.min[0], b.max[0]])
    for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) out.push([x, y, z])
  return out
}

/**
 * A picker for one canvas: `pick(e, options)` gives the snapped scene point under the pointer, or
 * null over nothing. `ray(e)` sets and returns the pointer's ray (for the measure's axis lock).
 */
export function createSnapPicker(
  el: HTMLElement,
  getState: () => RootState,
): {
  pick(e: PointerState, o: SnapOptions): SnapHit | null
  ray(e: PointerState): { origin: Vec3; dir: Vec3; px: [number, number] }
} {
  const raycaster = new Raycaster()
  // DF552: each mesh's edge features in the world, kept while its edges and pose stay
  const features = new WeakMap<object, { key: string; f: EdgeSnapFeatures }>()
  const featuresOf = (o: Mesh): EdgeSnapFeatures | undefined => {
    const edges = o.userData['measureEdges'] as ArrayLike<number> | undefined
    if (edges === undefined || typeof edges !== 'object') return undefined
    const key = o.matrixWorld.elements.join(',')
    const known = features.get(edges)
    if (known?.key === key) return known.f
    const world = new Float64Array(edges.length)
    const v = new Vector3()
    for (let i = 0; i + 2 < edges.length; i += 3) {
      v.set(edges[i]!, edges[i + 1]!, edges[i + 2]!).applyMatrix4(o.matrixWorld)
      world[i] = v.x
      world[i + 1] = v.y
      world[i + 2] = v.z
    }
    const f = edgeSnapFeatures(world)
    features.set(edges, { key, f })
    return f
  }
  // DF1188: each part's real edges in the world, and the one hovered last
  const solids = new WeakMap<object, { key: string; edges: WorldEdge[] }>()
  const solidOf = (o: Mesh): WorldEdge[] | undefined => {
    const solid = o.userData['measureSolid'] as MeasureSolid | undefined
    if (solid === undefined) return undefined
    const key = o.matrixWorld.elements.join(',')
    const known = solids.get(solid.mesh)
    if (known?.key === key) return known.edges
    const edges = worldEdges(solid, o.matrixWorld)
    solids.set(solid.mesh, { key, edges })
    return edges
  }
  let held: WorldEdge | null = null
  const ray = (e: PointerState) => {
    const { camera, size } = getState()
    const r = el.getBoundingClientRect()
    const px: [number, number] = [e.clientX - r.left, e.clientY - r.top]
    raycaster.setFromCamera(
      new Vector2((px[0] / size.width) * 2 - 1, -(px[1] / size.height) * 2 + 1),
      camera,
    )
    const o = raycaster.ray.origin
    const d = raycaster.ray.direction
    return { origin: [o.x, o.y, o.z] as Vec3, dir: [d.x, d.y, d.z] as Vec3, px }
  }
  const pick = (e: PointerState, opts: SnapOptions): SnapHit | null => {
    const { camera, scene, size } = getState()
    const { px } = ray(e)
    const hits: Intersection[] = []
    const measured: Mesh[] = []
    scene.traverse((o: Object3D) => {
      if (o instanceof Mesh && o.userData['measure'] !== undefined && o.visible) {
        measured.push(o)
        Mesh.prototype.raycast.call(o, raycaster, hits)
      }
    })
    hits.sort((p, q) => p.distance - q.distance)
    const hit = hits[0]
    const pose = opts.pose ?? null
    const box = opts.stock
    const posed = (p: Vec3): Vec3 => partToScene(p, pose)
    // candidates: the hit triangle's vertices and the stock corners, compared on screen
    const candidates: { at: Vec3; kind: SnapPoint['kind'] }[] = []
    const own = opts.edges === true ? measured.flatMap((m) => solidOf(m) ?? []) : []
    const labelled = (o: Object3D) =>
      opts.edges === true && o.userData['measureSolid'] !== undefined
    if (hit?.face && hit.object instanceof Mesh && !labelled(hit.object)) {
      const pos = hit.object.geometry.getAttribute('position') as BufferAttribute
      for (const i of [hit.face.a, hit.face.b, hit.face.c]) {
        const v = new Vector3().fromBufferAttribute(pos, i).applyMatrix4(hit.object.matrixWorld)
        candidates.push({ at: [v.x, v.y, v.z], kind: 'end' })
      }
    }
    if (box) for (const c of boxCorners(box)) candidates.push({ at: posed(c), kind: 'corner' })
    const toPx = (p: Vec3): [number, number] => {
      const v = new Vector3(...p).project(camera)
      return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height]
    }
    const snapOn = opts.snap && !e.altKey
    const maxDepth =
      hit === undefined ? Infinity : hit.distance + Math.max(0.5, 0.02 * hit.distance)
    const on = snapOn
      ? hoveredEdge(own, held !== null && own.includes(held) ? held : null, {
          camera,
          size,
          ray: raycaster.ray,
          px,
          maxDepth,
        })
      : null
    held = on?.edge ?? null
    if (on !== null && on.mark !== null)
      return { at: on.mark.at, kind: on.mark.kind, edge: on.edge }
    const edge = on?.edge
    if (snapOn) {
      // DF552: circle centres and edge midpoints, those not behind the surface under the pointer
      const origin = raycaster.ray.origin
      const dir = raycaster.ray.direction
      const depth = (p: Vec3): number =>
        (p[0] - origin.x) * dir.x + (p[1] - origin.y) * dir.y + (p[2] - origin.z) * dir.z
      const seen = (p: Vec3): boolean => depth(p) <= maxDepth
      const centres: Vec3[] = []
      // a hole's centre is offered with the pointer on its floor too, its rim not hovered
      for (const e of own)
        if (e.closed)
          for (const m of e.marks) if (m.kind === 'centre' && seen(m.at)) centres.push(m.at)
      for (const m of measured) {
        if (labelled(m)) continue
        const f = featuresOf(m)
        if (f === undefined) continue
        for (const c of f.circles) if (seen(c.centre)) centres.push(c.centre)
        for (const p of f.midpoints) if (seen(p)) candidates.push({ at: p, kind: 'midpoint' })
      }
      if (box)
        for (const m of edgeMidpoints(box)) {
          const p = posed(m)
          if (seen(p)) candidates.push({ at: p, kind: 'midpoint' })
        }
      // a circle centre within reach first, over the rim's vertices; coaxial ones: the nearest
      const near = centres
        .map((at) => {
          const s = toPx(at)
          return { at, d: Math.hypot(s[0] - px[0], s[1] - px[1]), z: depth(at) }
        })
        .filter((c) => c.d <= SNAP_PX)
      if (near.length > 0) {
        const best = Math.min(...near.map((c) => c.d))
        const centre = near
          .filter((c) => c.d <= best + CENTRE_TIE_PX)
          .reduce((a, c) => (c.z < a.z ? c : a))
        return { at: centre.at, kind: 'centre', edge }
      }
    }
    if (snapOn && candidates.length > 0) {
      const onScreen = candidates.map((c) => ({ kind: c.kind, at: toPx(c.at) }))
      const s = snapPoint(px, { points: onScreen, edges: [] }, { pxPerUnit: 1 })
      if (s !== null) {
        const k = onScreen.findIndex((c) => c.at === s.at)
        if (k >= 0) return { at: candidates[k]!.at, kind: s.kind, edge }
      }
    }
    return hit ? { at: [hit.point.x, hit.point.y, hit.point.z], kind: null, edge } : null
  }
  return { pick, ray }
}

/** The label of a 3D snap target (a vertex or a circle centre are named for the 3D view). */
export function snapLabel(
  kind: PickKind,
  labels: {
    vertex: string
    circleCentre: string
    quadrant: string
    target: Record<SnapKind, string>
  },
): string {
  return kind === 'end'
    ? labels.vertex
    : kind === 'centre'
      ? labels.circleCentre
      : kind === 'quadrant'
        ? labels.quadrant
        : labels.target[kind]
}

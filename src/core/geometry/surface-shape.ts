/**
 * The exact shape of a surface by its id: the plane or cylinder its operation gives it, in the part
 * frame (float64), read from the operation and never from a mesh.
 * Doc: docs/architecture/geometry.md#edges-of-the-part
 *
 * Pure, headless.
 */
import type { Element } from './2d/model'
import { regionLoops } from './2d/model'
import { DIRECTION, DIRECTIONS, faceFrame, STOCK_FACE, stockFaceLevel } from './face'
import {
  applyPlacement,
  isAnalyticOperation,
  type OperationGeometry,
  type AnalyticShape,
  type PartGeometryInput,
  type Placement,
  type StockGeometry,
  type SurfaceId,
  type Vec2,
  type Vec3,
} from './model'
import { contourElements } from './contour'
import { pocketRegion, profileOutlines, profileChain, regionPocket, shapeOutline } from './outline'

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** The points p with n · p = c (`n` a unit vector of either sign). */
export interface PlaneShape {
  readonly kind: 'plane'
  readonly n: Vec3
  readonly c: number
}
/** A round wall: a point on its axis, the axis (a unit vector) and the radius. */
export interface CylinderShape {
  readonly kind: 'cylinder'
  readonly at: Vec3
  readonly axis: Vec3
  readonly radius: number
}
export type SurfaceShape = PlaneShape | CylinderShape

/** How far a point is off a surface's shape (mm). */
export function offShape(p: Vec3, s: SurfaceShape): number {
  if (s.kind === 'plane') return Math.abs(dot(s.n, p) - s.c)
  const d: Vec3 = [p[0] - s.at[0], p[1] - s.at[1], p[2] - s.at[2]]
  const w = dot(d, s.axis)
  return Math.abs(Math.sqrt(Math.max(0, dot(d, d) - w * w)) - s.radius)
}

/** The operation (or `stock`) a surface belongs to and its role there. */
export function surfaceParts(id: SurfaceId): { readonly owner: string; readonly role: string } {
  const i = id.indexOf('.')
  return { owner: id.slice(0, i), role: id.slice(i + 1) }
}

/**
 * What a surface can be; several shapes when one id names both sides and the round ends of a groove.
 * Empty: not known exactly (a drill point, a floor fillet, a bevel).
 */
export function surfaceShapes(
  input: PartGeometryInput,
): (id: SurfaceId) => readonly SurfaceShape[] {
  const ops = new Map(input.operations.map((op) => [op.id, op]))
  const roles = new Map<string, ReadonlyMap<string, readonly SurfaceShape[]>>()
  return (id) => {
    const { owner, role } = surfaceParts(id)
    let known = roles.get(owner)
    if (known === undefined) {
      const op = ops.get(owner)
      known =
        owner === 'stock'
          ? stockShapes(input.stock)
          : op === undefined
            ? new Map<string, SurfaceShape[]>()
            : operationShapes(op, input.stock)
      roles.set(owner, known)
    }
    return known.get(role) ?? known.get('*') ?? []
  }
}

function stockShapes(stock: StockGeometry): Map<string, SurfaceShape[]> {
  return new Map(
    DIRECTIONS.map((d) => [
      surfaceParts(STOCK_FACE[d]).role,
      [{ kind: 'plane', n: DIRECTION[d].n, c: stockFaceLevel(d, stock) }],
    ]),
  )
}

/** The frame an operation's numbers are in: its user plane's, else its face's. */
export const operationFrame = (op: OperationGeometry, stock: StockGeometry): Placement =>
  op.plane?.frame ?? faceFrame(op.direction ?? '+z', stock)

/** The approach of an operation: its plane's normal, else its direction's. */
export const operationAxis = (op: OperationGeometry): Vec3 =>
  op.plane?.frame.n ?? DIRECTION[op.direction ?? '+z'].n

function operationShapes(op: OperationGeometry, stock: StockGeometry): Map<string, SurfaceShape[]> {
  const frame = operationFrame(op, stock)
  const { u, v, n } = frame
  const out = new Map<string, SurfaceShape[]>()
  const inPart = (a: number, b: number, c: number): Vec3 => [
    u[0] * a + v[0] * b + n[0] * c,
    u[1] * a + v[1] * b + n[1] * c,
    u[2] * a + v[2] * b + n[2] * c,
  ]
  const planeAt = (normal: Vec3, p: Vec3): PlaneShape => ({
    kind: 'plane',
    n: normal,
    c: dot(normal, p),
  })
  const level = (w: number) => planeAt(n, applyPlacement(frame, [0, 0, w]))
  const floor = (w: number, slope?: { readonly gradient: Vec2; readonly z0: number }) => {
    if (slope === undefined) return level(w)
    const [a, b] = slope.gradient
    const s = Math.hypot(a, b, 1)
    return planeAt(inPart(-a / s, -b / s, 1 / s), applyPlacement(frame, [0, 0, slope.z0]))
  }
  const round = (centre: Vec2, radius: number): CylinderShape => ({
    kind: 'cylinder',
    at: applyPlacement(frame, [centre[0], centre[1], 0]),
    axis: n,
    radius,
  })
  /** The wall over an element moved `by` to its right (0: the element itself). */
  const wall = (e: Element, by = 0): SurfaceShape[] => {
    if (e.kind === 'arc') {
      const r = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1]) + (e.ccw ? by : -by)
      return r > 0 ? [round(e.centre, r)] : []
    }
    const [dx, dy] = [e.b[0] - e.a[0], e.b[1] - e.a[1]]
    const l = Math.hypot(dx, dy)
    if (l === 0) return []
    const normal = inPart(dy / l, -dx / l, 0)
    const { c } = planeAt(normal, applyPlacement(frame, [e.a[0], e.a[1], 0]))
    return [{ kind: 'plane', n: normal, c: c + by }]
  }
  /** Both sides and the round ends of a groove along an element. */
  const groove = (e: Element, half: number): SurfaceShape[] => [
    ...wall(e, half),
    ...wall(e, -half),
    round(e.a, half),
    round(e.b, half),
  ]
  const walls = (elements: readonly Element[], first = 0, half?: number) =>
    elements.forEach((e, i) =>
      out.set(
        `${e.kind === 'line' ? 'wall' : 'corner'}[${first + i}]`,
        half === undefined ? wall(e) : groove(e, half),
      ),
    )
  const labelled = ({ center: [x, y], contour }: AnalyticShape) => {
    for (const e of contourElements(contour))
      out.set(
        `${e.label.role}[${e.label.index}]`,
        e.kind === 'arc'
          ? [round([x + e.center[0], y + e.center[1]], e.radius)]
          : wall({
              kind: 'line',
              a: [x + e.from[0], y + e.from[1]],
              b: [x + e.to[0], y + e.to[1]],
            }),
      )
  }
  const pocket = (p: Extract<OperationGeometry, { kind: 'pocket' }>) =>
    isAnalyticOperation(p)
      ? labelled(p.shape)
      : walls(regionLoops(pocketRegion(p).region).flatMap((l) => l.elements))
  switch (op.kind) {
    case 'facing':
      out.set('floor', [floor(-op.depth, op.slope)])
      if (op.region !== undefined) pocket(regionPocket(op, op.region))
      break
    case 'pocket':
      if (op.through !== true) out.set('floor', [floor(op.onZ - op.depth, op.slope)])
      pocket(op)
      break
    case 'drilling':
      out.set('wall', [round(op.center, op.diameter / 2)])
      if (op.bottom.kind === 'flat') out.set('bottom', [level(op.onZ - op.bottom.depth)])
      break
    case 'profile': {
      if (op.depth !== undefined) out.set('floor', [level(-op.depth)])
      // as `operationSolids` builds it: by the contour's labels, or by the outline's elements
      if (isAnalyticOperation(op)) labelled(op.shape)
      else {
        let first = 0
        for (const view of profileOutlines(op)) {
          const { elements } = profileChain(view).chain
          walls(elements, first, op.side === 'on' ? op.slotWidth / 2 : undefined)
          first += elements.length
        }
      }
      break
    }
    case 'line': {
      // one surface for the whole groove; only a flat end mill leaves walls
      if (op.cutter.kind !== 'flat') break
      const half = op.cutter.diameter / 2
      const elements = op.paths.flatMap((p) => {
        const o = shapeOutline(p)
        return o.kind === 'path'
          ? o.path.elements
          : regionLoops(o.region).flatMap((l) => l.elements)
      })
      out.set(
        '*',
        elements.flatMap((e) => groove(e, half)),
      )
      break
    }
    case 'chamfer':
    case 'mark':
    case 'surfaceFinish':
      break
  }
  return out
}

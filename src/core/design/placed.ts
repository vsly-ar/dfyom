/**
 * `placed` in operation add/update results (hardening A3, finding F9): where an operation landed,
 * as its outline's bounding box in the face frame of its `on` face and the box of the material
 * it removes in the part frame. Pure, from the operation's geometry input.
 * Doc: docs/architecture/llm-api.md#a3-frames-in-the-primer-placed-bounds
 */
import { z } from 'zod'
import type { Region2dPort } from '../geometry/2d/port'
import { chainBounds, type Bounds2 } from '../geometry/2d/model'
import { faceFrame, localStock, toPartFrame } from '../geometry/face'
import {
  chamferDepth,
  isLoopChamfer,
  isWallChamfer,
  loopChamferDepth,
  type OperationGeometry,
  type Shape,
  type StockGeometry,
  type Vec2,
  type Vec3,
} from '../geometry/model'
import { withoutReliefs } from '../geometry/relief'
import { toGeometryInput } from './geometry-input'
import { grooveWidth, lineMaxDepth } from '../geometry/line'
import type { SlopeFloor } from '../geometry/slope'
import { wallBounds, wallChamferDepth } from '../geometry/wall-chamfer'
import type { Operation, Part } from './operation'
import type { Stock } from '../library/stock'
import { faceShift, frameBox } from './workpiece'

export interface Placed {
  /** The `on` surface. */
  readonly face: string
  /** The placed outline's bounding box in that face frame (`[u, v]`, mm). */
  readonly min: Vec2
  readonly max: Vec2
  /** The box of the removed material in the part frame (`[x, y, z]`, mm). */
  readonly box: { readonly min: Vec3; readonly max: Vec3 }
}

const Vec2Out = z.tuple([z.number(), z.number()])
const Vec3Out = z.tuple([z.number(), z.number(), z.number()])

export const PlacedSchema = z
  .object({
    face: z.string(),
    min: Vec2Out,
    max: Vec2Out,
    box: z.object({ min: Vec3Out, max: Vec3Out }).describe('Removed material, part frame'),
  })
  .describe('Outline bounds [u, v] in the face frame of face, mm')

const r3 = (v: number): number => Math.round(v * 1000) / 1000 + 0

/** The outline's bounds relative to nothing (face frame), before any slot. */
export function outline(g: OperationGeometry, stock: StockGeometry): Bounds2 {
  const disc = (c: Vec2, d: number): Bounds2 => ({
    min: [c[0] - d / 2, c[1] - d / 2],
    max: [c[0] + d / 2, c[1] + d / 2],
  })
  switch (g.kind) {
    case 'facing': {
      const s = localStock(g.direction ?? '+z', stock)
      if (g.region === undefined) return { min: [0, 0], max: [s.length, s.width] }
      // DF145: the region's bounds within the face
      const b = shapeBounds(g.region)
      return {
        min: [Math.max(0, b.min[0]), Math.max(0, b.min[1])],
        max: [Math.min(s.length, b.max[0]), Math.min(s.width, b.max[1])],
      }
    }
    case 'drilling':
      return disc(g.center, g.diameter)
    case 'chamfer': {
      if (isWallChamfer(g)) return wallBounds(g.wall, g.width)
      if (!isLoopChamfer(g)) return disc(g.center, g.diameter)
      // a general edge: its shape grown by the bevel's width
      const b = shapeBounds(g.edge.shape)
      return {
        min: [b.min[0] - g.width, b.min[1] - g.width],
        max: [b.max[0] + g.width, b.max[1] + g.width],
      }
    }
    case 'pocket':
    case 'profile':
      // where the user put it: without corner reliefs
      return shapeBounds(withoutReliefs(g).shape)
    case 'line': {
      // every path's bounds, grown by half the groove's widest width
      const half = grooveWidth(g.cutter, lineMaxDepth(g)) / 2
      const bs = g.paths.map(shapeBounds)
      if (bs.length === 0) return { min: [0, 0], max: [0, 0] }
      return {
        min: [
          Math.min(...bs.map((b) => b.min[0])) - half,
          Math.min(...bs.map((b) => b.min[1])) - half,
        ],
        max: [
          Math.max(...bs.map((b) => b.max[0])) + half,
          Math.max(...bs.map((b) => b.max[1])) + half,
        ],
      }
    }
    case 'mark':
      // DF234 LZ7: what the laser draws
      return markBounds(g)
    case 'surfaceFinish':
      return finishBounds(g, stock)
  }
}

/** A placed shape's bounds in its face frame. */
export function shapeBounds(shape: Shape): Bounds2 {
  const disc = (c: Vec2, d: number): Bounds2 => ({
    min: [c[0] - d / 2, c[1] - d / 2],
    max: [c[0] + d / 2, c[1] + d / 2],
  })
  const { center, contour } = shape
  let b: Bounds2 | undefined
  if (contour.kind === 'circle') return disc(center, contour.radius * 2)
  if (contour.kind === 'rectangle')
    b = {
      min: [-contour.length / 2, -contour.width / 2],
      max: [contour.length / 2, contour.width / 2],
    }
  else if (contour.kind === 'path') b = chainBounds(contour.path.elements)
  else
    for (const piece of contour.region.pieces) {
      const p = chainBounds(piece.outer.elements)
      if (p === undefined) continue
      b =
        b === undefined
          ? p
          : {
              min: [Math.min(b.min[0], p.min[0]), Math.min(b.min[1], p.min[1])],
              max: [Math.max(b.max[0], p.max[0]), Math.max(b.max[1], p.max[1])],
            }
    }
  b ??= { min: [0, 0], max: [0, 0] }
  return {
    min: [center[0] + b.min[0], center[1] + b.min[1]],
    max: [center[0] + b.max[0], center[1] + b.max[1]],
  }
}

/** DF234 LZ7: the bounds of what a mark draws, face frame. */
export function markBounds(g: Extract<OperationGeometry, { kind: 'mark' }>): Bounds2 {
  const bs = g.shapes.map(shapeBounds)
  if (bs.length === 0) return { min: [0, 0], max: [0, 0] }
  return {
    min: [Math.min(...bs.map((b) => b.min[0])), Math.min(...bs.map((b) => b.min[1]))],
    max: [Math.max(...bs.map((b) => b.max[0])), Math.max(...bs.map((b) => b.max[1]))],
  }
}

/** DF1359: the bounds of what a surface finish covers, face frame: its shape, its floor, the face. */
export function finishBounds(
  g: Extract<OperationGeometry, { kind: 'surfaceFinish' }>,
  stock: StockGeometry,
): Bounds2 {
  const drawn = g.shape ?? g.floor?.shape
  if (drawn !== undefined) return shapeBounds(drawn)
  const s = localStock(g.direction ?? '+z', stock)
  return { min: [0, 0], max: [s.length, s.width] }
}

/** SL11: a sloped floor's lowest point under the outline's bounds, no lower than the far face. */
function slopeBottom(g: OperationGeometry, slope: SlopeFloor, stock: StockGeometry): number {
  const { min, max } = outline(g, stock)
  const [gu, gv] = slope.gradient
  const low = slope.z0 + Math.min(gu * min[0], gu * max[0]) + Math.min(gv * min[1], gv * max[1])
  return Math.max(low, -localStock(g.direction ?? '+z', stock).thickness)
}

/** The face-frame depth range `[bottom, top]` (w, ≤ 0) the cut removes. */
export function depthRange(g: OperationGeometry, stock: StockGeometry): readonly [number, number] {
  const through = -localStock(g.direction ?? '+z', stock).thickness
  switch (g.kind) {
    case 'facing':
      if (g.slope !== undefined) return [slopeBottom(g, g.slope, stock), 0]
      return [-g.depth, 0]
    case 'pocket':
      if (g.slope !== undefined) return [slopeBottom(g, g.slope, stock), g.onZ]
      // a through pocket (patterns P4) too ends on the material an earlier setup left (DF50)
      return [g.throughDepth === undefined ? g.onZ - g.depth : -g.throughDepth, g.onZ]
    case 'drilling':
      // a through hole ends on the material an earlier setup left (DF61), else the far face
      return [
        g.bottom.kind === 'through'
          ? g.throughDepth === undefined
            ? through
            : -g.throughDepth
          : g.onZ - g.bottom.depth,
        g.onZ,
      ]
    case 'profile':
      // a through cut ends on the material an earlier setup left (DF50), else the far face
      return [
        g.depth === undefined
          ? g.throughDepth === undefined
            ? through
            : -g.throughDepth
          : -g.depth,
        0,
      ]
    case 'chamfer':
      return [
        g.onZ -
          (isWallChamfer(g)
            ? wallChamferDepth(g)
            : isLoopChamfer(g)
              ? loopChamferDepth(g)
              : chamferDepth(g)),
        g.onZ,
      ]
    case 'line':
      return [g.onZ - lineMaxDepth(g), g.onZ]
    case 'mark':
    case 'surfaceFinish':
      // removes nothing: the surface it is on
      return [g.onZ, g.onZ]
  }
}

/** Where an operation is placed (llm-api.md § A3). */
export function placedOf(g: OperationGeometry, stock: StockGeometry, face: string): Placed {
  const b = outline(g, stock)
  const grow =
    g.kind === 'profile'
      ? g.side === 'outside'
        ? g.slotWidth
        : g.side === 'on'
          ? g.slotWidth / 2
          : 0
      : 0
  const [w0, w1] = depthRange(g, stock)
  const frame = faceFrame(g.direction ?? '+z', stock)
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const u of [b.min[0] - grow, b.max[0] + grow])
    for (const v of [b.min[1] - grow, b.max[1] + grow])
      for (const w of [w0, w1]) {
        const p = toPartFrame(frame, [u, v, w])
        for (let i = 0; i < 3; i++) {
          lo[i] = Math.min(lo[i]!, p[i]!)
          hi[i] = Math.max(hi[i]!, p[i]!)
        }
      }
  const v3 = (p: number[]): Vec3 => [r3(p[0]!), r3(p[1]!), r3(p[2]!)]
  return {
    face,
    min: [r3(b.min[0]), r3(b.min[1])],
    max: [r3(b.max[0]), r3(b.max[1])],
    box: { min: v3(lo), max: v3(hi) },
  }
}

/**
 * `placed` of operation `id` of a part after an edit (its operations and loaded shapes); undefined
 * when its geometry input cannot be built (the result then has no `placed`; the edit's own checks
 * already passed, so this does not happen in practice).
 */
export function placedOperation(
  part: Part,
  stock: Stock,
  id: string,
  port?: Region2dPort,
): Placed | undefined {
  const input = toGeometryInput(part, stock, port)
  if (input.isErr()) return undefined
  const g = input.unwrap().operations.find((o) => o.id === id)
  const op = part.operations.find((o: Operation) => o.id === id)
  if (g === undefined || op === undefined) return undefined
  const placed = placedOf(g, input.unwrap().stock, op.on)
  // PF1: geometry is the workpiece's; results stay in the part frame (a plane's are the stock's)
  if (part.frame === undefined || g.plane !== undefined) return placed
  const box = frameBox(part.frame, stock)
  const [du, dv] = faceShift(g.direction ?? '+z', box, stock).map((d) => d.toNumber())
  const [dx, dy] = [box.x.toNumber(), box.y.toNumber()]
  return {
    face: placed.face,
    min: [r3(placed.min[0] - du!), r3(placed.min[1] - dv!)],
    max: [r3(placed.max[0] - du!), r3(placed.max[1] - dv!)],
    box: {
      min: [r3(placed.box.min[0] - dx), r3(placed.box.min[1] - dy), placed.box.min[2]],
      max: [r3(placed.box.max[0] - dx), r3(placed.box.max[1] - dy), placed.box.max[2]],
    },
  }
}

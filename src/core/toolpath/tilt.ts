/**
 * Generation on a tilted setup (stock model SM-10c): the operations of a user plane read in the
 * setup's frame (`tiltGeometry`: the plane's frame at the corner of the stock's footprint), each
 * starting at the **stock top over its region** – the highest w of the stock box inside the
 * prism over the region's box (`stockWOver`, exact at a vertex), lower where a whole-plane facing
 * came before. The generators stay top-down: a request is generated with its highest start as Z0
 * (`lift` above the plane) and turned back into the WCS by `SetupWcs.lift`.
 * Doc: docs/architecture/stock-model.md#sm-10c-implemented
 *
 * Pure float64, headless.
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { chainBounds } from '../geometry/2d/model'
import type { StockSize } from '../geometry/face'
import type { OperationGeometry, Placement, StockGeometry, Vec2 } from '../geometry/model'
import { stockWOver, type TiltGeometry } from '../geometry/plane'
import type { StockHeights } from './stock-heights'
import { resolveSetupFrame } from './setup-frame'
import { simulateTilt } from './simulate'
import type { WcsRotation, WorkZero } from './wcs'

/** Where errors of the tilted generation come from. */
const WHERE = 'tiltedTargets'

/** The least material a tilted operation's start keeps above its floor (mm). */
const MIN_CUT = 0.01

/** Operations moved into the tilted setup's frame, generated with `lift` as their Z0. */
export interface TiltedTargets {
  readonly ops: OperationGeometry[]
  /** The highest start (w above the plane): the request's Z0. */
  readonly lift: number
  /** The stock as the generators see it: the footprint, from `lift` down to the deepest material. */
  readonly stock: StockGeometry
}

/** The (u, v) box an operation's cut stays inside (setup frame), or undefined for the whole face. */
function regionBox(op: OperationGeometry): readonly [Vec2, Vec2] | undefined {
  if (op.kind === 'drilling') {
    const r = op.diameter / 2
    return [
      [op.center[0] - r, op.center[1] - r],
      [op.center[0] + r, op.center[1] + r],
    ]
  }
  if (op.kind !== 'pocket') return undefined
  const { center: c, contour } = op.shape
  switch (contour.kind) {
    case 'rectangle':
      return [
        [c[0] - contour.length / 2, c[1] - contour.width / 2],
        [c[0] + contour.length / 2, c[1] + contour.width / 2],
      ]
    case 'circle':
      return [
        [c[0] - contour.radius, c[1] - contour.radius],
        [c[0] + contour.radius, c[1] + contour.radius],
      ]
    case 'region': {
      const b = chainBounds(contour.region.pieces.flatMap((p) => p.outer.elements))
      return b === undefined
        ? undefined
        : [
            [c[0] + b.min[0], c[1] + b.min[1]],
            [c[0] + b.max[0], c[1] + b.max[1]],
          ]
    }
    case 'path':
      return undefined
  }
}

/**
 * The plane's operations of one request in the setup's frame: positions moved by the frame's
 * shift, each starting at its stock top (below `-faced` after a whole-plane facing) and keeping its
 * floor, all relative to the highest start (`lift`). A facing, pocket and drilling only (what
 * stands on a plane, SM-10b); anything else is `internal.unexpected`.
 */
export function tiltedTargets(
  ops: readonly OperationGeometry[],
  tilt: TiltGeometry,
  part: StockSize,
  faced: number | undefined,
): AppResult<TiltedTargets> {
  const shift = tilt.shift
  const tops: number[] = []
  for (const op of ops) {
    if (op.plane === undefined || op.plane.id !== tilt.plane.id)
      return fail('internal.unexpected', `${op.id} is not on ${tilt.plane.id}`, {
        where: WHERE,
        data: { operation: op.id },
      })
    const moved = movedBox(op, shift)
    const over = moved === undefined ? undefined : stockWOver(tilt.frame, part, moved[0], moved[1])
    let top = over?.top ?? tilt.top
    if (faced !== undefined) top = Math.min(top, -faced)
    const floor = floorOf(op)
    if (floor !== undefined) top = Math.max(top, floor + MIN_CUT)
    tops.push(top)
  }
  const lift = Math.max(...tops)
  const out: OperationGeometry[] = []
  for (const [i, op] of ops.entries()) {
    const top = tops[i]!
    const { plane: _p, ...rest } = op
    switch (rest.kind) {
      case 'facing':
        out.push({ ...rest, depth: top + rest.depth })
        break
      case 'pocket': {
        const floor = rest.onZ - rest.depth
        out.push({
          ...rest,
          shape: {
            ...rest.shape,
            center: [rest.shape.center[0] - shift[0], rest.shape.center[1] - shift[1]],
          },
          onZ: top - lift,
          depth: top - floor,
        })
        break
      }
      case 'drilling': {
        const down = top - rest.onZ
        const bottom =
          rest.bottom.kind === 'through'
            ? rest.bottom
            : { ...rest.bottom, depth: rest.bottom.depth + down }
        out.push({
          ...rest,
          center: [rest.center[0] - shift[0], rest.center[1] - shift[1]],
          onZ: top - lift,
          bottom,
        })
        break
      }
      default:
        return fail('internal.unexpected', `a ${rest.kind} cannot stand on a plane`, {
          where: WHERE,
          data: { operation: op.id },
        })
    }
  }
  return Ok({
    ops: out,
    lift,
    stock: {
      length: tilt.stock.length,
      width: tilt.stock.width,
      thickness: lift + tilt.stock.thickness,
    },
  })
}

/** The region box of an operation (plane frame) moved into the setup frame. */
function movedBox(op: OperationGeometry, shift: Vec2): readonly [Vec2, Vec2] | undefined {
  const b = regionBox(op)
  if (b === undefined) return undefined
  return [
    [b[0][0] - shift[0], b[0][1] - shift[1]],
    [b[1][0] - shift[0], b[1][1] - shift[1]],
  ]
}

/** The floor's w (plane frame) of a pocket or a blind hole; undefined for others. */
function floorOf(op: OperationGeometry): number | undefined {
  if (op.kind === 'pocket') return op.onZ - op.depth
  if (op.kind === 'drilling' && op.bottom.kind !== 'through') return op.onZ - op.bottom.depth
  if (op.kind === 'facing') return -op.depth
  return undefined
}

/**
 * The stock as a tilted setup's material field starts (SM-10c): the stock box seen from the
 * setup's WCS (`frame`: the setup frame turned and zeroed as its WCS, part frame), per cell the
 * box's highest w over it. Plain data: it enters the links' cache key.
 */
export interface TiltGround {
  readonly frame: Placement
  readonly part: StockSize
}

/**
 * The ground of a tilted setup's WCS: its resolved frame (SM-10r: the plane's frame turned by
 * `rotation`, zeroed at `zero`) in the part frame.
 */
export function tiltGround(tilt: TiltGeometry, rotation: WcsRotation, zero?: WorkZero): TiltGround {
  const frame = resolveSetupFrame(
    { direction: tilt.plane.face, rotation, zero, tilt: simulateTilt(tilt) },
    tilt.part,
  )
  return { frame: frame.part, part: tilt.part }
}

/**
 * Raises nothing and lowers the field's stock top to the tilted stock box (`TiltGround`): a cell
 * of the footprint takes the box's highest w over its square (exact at a vertex: an upper bound of
 * the material), a cell over no material none. Run on a fresh field, before any cut.
 */
export function groundField(f: StockHeights, g: TiltGround): void {
  const c = f.cell
  for (let j = 0; j < f.ny; j++)
    for (let i = 0; i < f.nx; i++) {
      const k = j * f.nx + i
      if (f.top[k] === -Infinity) continue
      const x0 = (f.i0 + i) * c
      const y0 = (f.j0 + j) * c
      const over = stockWOver(g.frame, g.part, [x0, y0], [x0 + c, y0 + c])
      f.top[k] = over === undefined ? -Infinity : over.top
    }
}

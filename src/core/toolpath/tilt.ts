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
import type { HeightField } from '../stock/query'
import type { StockHeights } from './stock-heights'
import type { Stepped } from '../workers/steps'
import { resolveSetupFrame } from './setup-frame'
import { simulateTilt } from './simulate'
import { fromWcs, type SetupWcs, type WcsRotation, type WorkZero } from './wcs'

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
  // DF408: a round edge's chamfer, its rim's disc
  if (op.kind === 'chamfer' && 'center' in op) {
    const r = op.diameter / 2
    return [
      [op.center[0] - r, op.center[1] - r],
      [op.center[0] + r, op.center[1] + r],
    ]
  }
  if (op.kind === 'line') return lineBox(op)
  if (op.kind === 'surfaceFinish') return op.shape === undefined ? undefined : shapeBox(op.shape)
  // DF407: a profile's shape grown by its slot on every side (its cut stays inside)
  if (op.kind === 'profile') {
    const b = shapeBox(op.shape)
    const s = op.slotWidth
    return b === undefined
      ? undefined
      : [
          [b[0][0] - s, b[0][1] - s],
          [b[1][0] + s, b[1][1] + s],
        ]
  }
  if (op.kind !== 'pocket') return undefined
  return shapeBox(op.shape)
}

/** A pocket's or profile's shape box (plane frame); undefined for an open path's. */
function shapeBox(
  shape: Extract<OperationGeometry, { kind: 'pocket' }>['shape'],
): readonly [Vec2, Vec2] | undefined {
  const { center: c, contour } = shape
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
    case 'path': {
      // DF407: an open path (a profile `on`'s groove)
      const b = chainBounds(contour.path.elements)
      return b === undefined
        ? undefined
        : [
            [c[0] + b.min[0], c[1] + b.min[1]],
            [c[0] + b.max[0], c[1] + b.max[1]],
          ]
    }
  }
}

/** DF274: a Line's paths' box (plane frame). */
function lineBox(
  op: Extract<OperationGeometry, { kind: 'line' }>,
): readonly [Vec2, Vec2] | undefined {
  const lo: [number, number] = [Infinity, Infinity]
  const hi: [number, number] = [-Infinity, -Infinity]
  for (const p of op.paths) {
    const c = p.contour
    const els =
      c.kind === 'path'
        ? c.path.elements
        : c.kind === 'region'
          ? c.region.pieces.flatMap((x) => x.outer.elements)
          : []
    const b = chainBounds(els)
    if (b === undefined) continue
    for (const k of [0, 1] as const) {
      lo[k] = Math.min(lo[k], p.center[k] + b.min[k])
      hi[k] = Math.max(hi[k], p.center[k] + b.max[k])
    }
  }
  return lo[0] <= hi[0] ? [lo, hi] : undefined
}

/**
 * The plane's operations of one request in the setup's frame: positions moved by the frame's
 * shift, each starting at its stock top (below `-faced` after a whole-plane facing) and keeping its
 * floor, all relative to the highest start (`lift`). A facing, pocket, drilling and (DF274) Line
 * only (what stands on a plane, SM-10b); anything else is `internal.unexpected`.
 */
export function tiltedTargets(
  ops: readonly OperationGeometry[],
  tilt: TiltGeometry,
  part: StockSize,
  faced: number | undefined,
  /** SM-10h: the truth after the earlier setups (`TiltTruth`): no start above its material. */
  truth?: TiltTruth,
): AppResult<TiltedTargets> {
  const shift = tilt.shift
  const tops: number[] = []
  /** DF406: the opposite skin's deepest w under each region (a through cut ends there). */
  const exits: (number | undefined)[] = []
  for (const op of ops) {
    if (op.plane === undefined || op.plane.id !== tilt.plane.id)
      return fail('internal.unexpected', `${op.id} is not on ${tilt.plane.id}`, {
        where: WHERE,
        data: { operation: op.id },
      })
    const moved = movedBox(op, shift)
    const over = moved === undefined ? undefined : stockWOver(tilt.frame, part, moved[0], moved[1])
    let top = over?.top ?? tilt.top
    exits.push(over?.bottom)
    if (faced !== undefined) top = Math.min(top, -faced)
    // SM-10h: what the earlier setups left over the region (the whole field for a facing)
    if (truth !== undefined) {
      const cut = truthTopOver(truth, moved?.[0], moved?.[1])
      if (cut !== undefined) top = Math.min(top, cut)
    }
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
        const through = rest.bottom.kind === 'through'
        const bottom =
          rest.bottom.kind === 'through'
            ? rest.bottom
            : { ...rest.bottom, depth: rest.bottom.depth + down }
        out.push({
          ...rest,
          center: [rest.center[0] - shift[0], rest.center[1] - shift[1]],
          onZ: top - lift,
          bottom,
          // DF406: a through hole ends at the opposite skin's deepest point under its disc, along
          // the tool axis (stock-model.md#features-on-a-plane-df405df408)
          ...(through ? throughAt(exits[i], lift) : {}),
        })
        break
      }
      case 'profile':
        // DF407: cut from its stock top (Z0 of its own request: a profile is generated alone)
        // down its depth below the plane, or through to the far skin under its region
        out.push({
          ...rest,
          shape: {
            ...rest.shape,
            center: [rest.shape.center[0] - shift[0], rest.shape.center[1] - shift[1]],
          },
          ...(rest.depth === undefined ? throughAt(exits[i], lift) : { depth: lift + rest.depth }),
        })
        break
      case 'chamfer':
        // DF408: a round edge's cone at its mouth on the plane (faced first) or a floor on it
        if (!('center' in rest))
          return fail('internal.unexpected', 'a loop chamfer cannot stand on a plane', {
            where: WHERE,
            data: { operation: op.id },
          })
        out.push({
          ...rest,
          center: [rest.center[0] - shift[0], rest.center[1] - shift[1]],
          onZ: rest.onZ - lift,
        })
        break
      case 'line':
        // DF274: engraved on the plane (faced first), its depths below it unchanged
        out.push({
          ...rest,
          paths: rest.paths.map((p) => ({
            ...p,
            center: [p.center[0] - shift[0], p.center[1] - shift[1]],
          })),
          ...(rest.within === undefined
            ? {}
            : {
                within: {
                  min: [rest.within.min[0] - shift[0], rest.within.min[1] - shift[1]],
                  max: [rest.within.max[0] - shift[0], rest.within.max[1] - shift[1]],
                },
              }),
          onZ: rest.onZ - lift,
        })
        break
      case 'surfaceFinish': {
        // DF1359: spots on the plane (faced first) or on a floor in it
        const placed = <S extends { readonly center: Vec2 }>(shape: S): S => ({
          ...shape,
          center: [shape.center[0] - shift[0], shape.center[1] - shift[1]],
        })
        out.push({
          ...rest,
          ...(rest.shape === undefined ? {} : { shape: placed(rest.shape) }),
          ...(rest.floor === undefined
            ? {}
            : { floor: { ...rest.floor, shape: placed(rest.floor.shape) } }),
          onZ: rest.onZ - lift,
        })
        break
      }
      default:
        return fail('internal.unexpected', `a ${op.kind} cannot stand on a plane`, {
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

/**
 * DF406: a through cut's `throughDepth` below the request's Z0 (`lift`): down to the opposite
 * skin's deepest w under its region; none without a region (the deepest material of the setup).
 */
const throughAt = (exit: number | undefined, lift: number): { throughDepth?: number } =>
  exit === undefined ? {} : { throughDepth: lift - exit }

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
  if (op.kind === 'profile' && op.depth !== undefined) return -op.depth
  return undefined
}

/**
 * SM-10h: the truth before a tilted setup (its earlier setups, every approach, already-cut
 * operations included) or before one of its operations (generation: the setup's earlier
 * operations too), read in the setup's frame before its quarter turn and zero (`tilt.frame`, the
 * generators' frame): the `upper` height field (an upper bound of the material, T1's reader).
 * Built by `plan/tilt-truth.ts`; its identity (`key`: the earlier operations' input hashes, the
 * frame, the cell) stands for the field in the links' cache key (`toJSON`).
 * Doc: docs/architecture/stock-model.md#sm-10h-implemented
 */
export interface TiltTruth {
  readonly key: string
  /** In the stock frame; (u, v, w) are `tilt.frame`'s (w = 0 on the plane). */
  readonly field: HeightField
}

/** A `TiltTruth` whose key stands for it in a JSON text (on the prototype: it is still clonable). */
export class KeyedTiltTruth implements TiltTruth {
  constructor(
    readonly key: string,
    readonly field: HeightField,
  ) {}
  toJSON(): string {
    return `tiltTruth:${this.key}`
  }
}

/**
 * The truth's highest material over the (u, v) box `[lo, hi]` of `tilt.frame` (every cell the box
 * touches; the whole field without a box); undefined when the box misses the field.
 */
export function truthTopOver(t: TiltTruth, lo?: Vec2, hi?: Vec2): number | undefined {
  const f = t.field
  const c = f.cell
  const i0 = lo === undefined ? 0 : Math.max(0, Math.floor((lo[0] - f.origin[0]) / c))
  const j0 = lo === undefined ? 0 : Math.max(0, Math.floor((lo[1] - f.origin[1]) / c))
  const i1 = hi === undefined ? f.nu - 1 : Math.min(f.nu - 1, Math.floor((hi[0] - f.origin[0]) / c))
  const j1 = hi === undefined ? f.nv - 1 : Math.min(f.nv - 1, Math.floor((hi[1] - f.origin[1]) / c))
  if (i0 > i1 || j0 > j1) return undefined
  let top = -Infinity
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const h = f.h[j * f.nu + i]!
      if (h > top) top = h
    }
  return top
}

/**
 * The stock as a tilted setup's material field starts (SM-10c): the stock box seen from the
 * setup's WCS (`frame`: the setup frame turned and zeroed as its WCS, part frame), per cell the
 * box's highest w over it; SM-10h: no higher than the truth after the earlier setups (`truth`,
 * read through `turn` and the zero's Z). Plain data but the truth, which enters the links' cache
 * key by its identity.
 */
export interface TiltGround {
  readonly frame: Placement
  readonly part: StockSize
  /** The WCS from `tilt.frame` (the quarter turn and zero); undefined: the same. */
  readonly turn?: SetupWcs | undefined
  /** The work zero's Z (WCS Z = w − zeroZ). */
  readonly zeroZ: number
  readonly truth?: TiltTruth
}

/**
 * The ground of a tilted setup's WCS: its resolved frame (SM-10r: the plane's frame turned by
 * `rotation`, zeroed at `zero`) in the part frame; SM-10h: with the truth after the earlier
 * setups when known.
 */
export function tiltGround(
  tilt: TiltGeometry,
  rotation: WcsRotation,
  zero?: WorkZero,
  truth?: TiltTruth,
): TiltGround {
  const frame = resolveSetupFrame(
    { direction: tilt.plane.face, rotation, zero, tilt: simulateTilt(tilt) },
    tilt.part,
  )
  return {
    frame: frame.part,
    part: tilt.part,
    ...(frame.turn === undefined ? {} : { turn: frame.turn }),
    zeroZ: frame.zero[2],
    ...(truth === undefined ? {} : { truth }),
  }
}

/**
 * The material's highest Z (WCS) over the WCS box `[lo, hi]`: the stock box's (`stockWOver`,
 * exact at a vertex), no higher than the truth's over the box's corners in `tilt.frame` (SM-10h).
 * Undefined when the box misses the stock.
 */
export function groundTopOver(g: TiltGround, lo: Vec2, hi: Vec2): number | undefined {
  const box = stockWOver(g.frame, g.part, lo, hi)?.top
  if (box === undefined || g.truth === undefined) return box
  const corners = [lo, [hi[0], lo[1]] as Vec2, hi, [lo[0], hi[1]] as Vec2].map((p) =>
    g.turn === undefined ? p : fromWcs(p, g.turn),
  )
  const cut = truthTopOver(
    g.truth,
    [Math.min(...corners.map((p) => p[0])), Math.min(...corners.map((p) => p[1]))],
    [Math.max(...corners.map((p) => p[0])), Math.max(...corners.map((p) => p[1]))],
  )
  return cut === undefined ? box : Math.min(box, cut - g.zeroZ)
}

/**
 * Raises nothing and lowers the field's stock top to the tilted stock box (`TiltGround`): a cell
 * of the footprint takes the box's highest w over its square (exact at a vertex: an upper bound of
 * the material), no higher than the truth there (SM-10h), a cell over no material none. Run on a
 * fresh field, before any cut; in pieces (`Stepped`), as each cell meets every corner of the box.
 */
export function* groundingField(f: StockHeights, g: TiltGround): Stepped<void> {
  const c = f.cell
  for (let j = 0; j < f.ny; j++) {
    yield
    for (let i = 0; i < f.nx; i++) {
      const k = j * f.nx + i
      if (f.top[k] === -Infinity) continue
      const x0 = (f.i0 + i) * c
      const y0 = (f.j0 + j) * c
      f.top[k] = groundTopOver(g, [x0, y0], [x0 + c, y0 + c]) ?? -Infinity
    }
  }
}

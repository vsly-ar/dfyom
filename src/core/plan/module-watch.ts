/**
 * The laser module over the stock as cut, move by move (DF832): what `module-clearance.ts` asks of
 * a setup's program, free of the plan, so that the toolpath lane runs it inside the holder's sweep
 * (holder-sweep.ts). Doc: docs/modes/module-clearance.md
 *
 * Pure, headless; mm.
 */
import type { Vec2 } from '../geometry/model'
import { ARC_SAG, arcPath, capsuleTop, CLEARANCE_TOL } from '../stock/clearance'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import type { CutGrid } from '../toolpath/simulate'
import { faceVectorOf, type WcsRotation } from '../toolpath/wcs'
import { checkMoves, moveSegments } from './workholding/check'

/**
 * Distances of the way checks (mm). The library has no size of a laser module, so the module and
 * the spindle body are assumed: docs/modes/alignment.md#the-way-checks.
 */
export const LASER_CLEARANCE = {
  /** Kept above the stock and the workholding, and around the bodies below. */
  margin: 2,
  /** The spindle body at the nose: up to Ø 60. */
  noseRadius: 30,
  /** The laser module at its nozzle: up to 40 mm square. */
  moduleRadius: 20,
} as const

/** Kept clear of the module, and how far it reaches around its nozzle (mm). */
export const { margin: MODULE_MARGIN, moduleRadius: MODULE_RADIUS } = LASER_CLEARANCE

/** The operation the module hangs beside. */
export interface WatchedOperation {
  readonly planOperationId: string
  readonly setup: { readonly rotation: WcsRotation }
}

/** Where the module stands beside an operation's tool. */
export interface ModulePose {
  /** The beam from the spindle axis along machine X, Y. */
  readonly offset: Vec2
  /** The nozzle above the tool's tip; negative: below it. With `lowest` the lowest it can be. */
  readonly above: number
  /** `focusDistance` is not entered: the nozzle is taken at the focus. */
  readonly lowest: boolean
}

/** What the module meets during one operation. */
export interface ModuleHit {
  readonly planOperationId: string
  readonly pose: ModulePose
  /** It goes into the material or the item; false: it only comes within the margin. */
  readonly inside: boolean
  /** The worst move: the tool at its end (WCS), the nozzle and the top of what is under it. */
  readonly at: Vec2
  readonly nozzleZ: number
  readonly top: number
  /** How much higher the nozzle must be on every move to keep the margin. */
  readonly lift: number
  /** A tilted setup: the stock's box stands in for what the setup has cut. */
  readonly box?: true
}

/** The worst of an operation's moves, near (within the margin) and inside. */
export class Worst {
  /** How far the top rises over the nozzle: only what beats these matters. */
  near = -MODULE_MARGIN + CLEARANCE_TOL
  inside = CLEARANCE_TOL
  private nearAt: { at: Vec2; nozzleZ: number; top: number } | undefined
  private insideAt: typeof this.nearAt

  add(kind: 'near' | 'inside', top: number, nozzleZ: number, at: Vec2): void {
    if (top - nozzleZ <= this[kind]) return
    this[kind] = top - nozzleZ
    this[`${kind}At`] = { at: [at[0], at[1]], nozzleZ, top }
  }

  hit(planOperationId: string, pose: ModulePose): ModuleHit | undefined {
    const worst = this.insideAt ?? this.nearAt
    if (worst === undefined) return undefined
    return {
      planOperationId,
      pose,
      inside: this.insideAt !== undefined,
      ...worst,
      lift:
        Math.max(this.near, this.insideAt === undefined ? -Infinity : this.inside) + MODULE_MARGIN,
    }
  }
}

/** The truth's cell (mm) when nothing but the module is checked on it. */
export const MODULE_CELL = 0.5
/** Cells of the truth along a side of a coarse one. */
const COARSE = 8
/** Fine reads before the coarse map is read again from what is cut since. */
const REFRESH = 64

/**
 * The module over the truth while an operation is swept: `see` gets each move before it cuts. A
 * coarse map holds the highest material per block of cells. Cutting only lowers material, so a map
 * of before stays an upper bound, and only a move that could beat the worst one is read finely.
 */
export class ModuleWatch {
  private readonly worst = new Worst()
  private readonly d: Vec2
  private readonly half: number
  private coarse!: ReturnType<typeof coarseOf>
  private reads = 0

  constructor(
    private readonly grid: CutGrid,
    /** The stock's underside: the base lies there, under and beside it. */
    private readonly floor: number,
    private readonly input: WatchedOperation,
    private readonly pose: ModulePose,
  ) {
    this.d = faceVectorOf(pose.offset, input.setup.rotation)
    this.half = (grid.cell * Math.SQRT2) / 2
    this.coarse = coarseOf(grid)
  }

  /** The tip moves from `from` along `m` (the face's frame) to `end` (the same in the WCS). */
  see(from: Vec3 | undefined, m: Move, end: Vec3): void {
    const at: Vec2 = [end[0], end[1]]
    if (m.kind === 'drill') {
      // the way to the hole at the retract height, then the hole
      if (from !== undefined)
        this.read([from[0], from[1], m.at[0], m.at[1]], Math.min(from[2], m.retract), 0, at)
      this.read([m.at[0], m.at[1]], m.bottom, 0, at)
    } else if (from === undefined) this.read([m.to[0], m.to[1]], m.to[2], 0, at)
    else if (m.kind !== 'arc')
      this.read([from[0], from[1], m.to[0], m.to[1]], Math.min(from[2], m.to[2]), 0, at)
    else if (this.open(this.coarse.top, Math.min(from[2], m.to[2]) + this.pose.above))
      this.read(arcPath(from, m), Math.min(from[2], m.to[2]), ARC_SAG, at)
  }

  hit(): ModuleHit | undefined {
    return this.worst.hit(this.input.planOperationId, this.pose)
  }

  /** Whether material up to `top` would be worse than what is known. */
  private open(top: number, nozzleZ: number): boolean {
    const rise = Math.max(top, this.floor) - nozzleZ
    return rise > this.worst.near || rise > this.worst.inside
  }

  private read(path: readonly number[], tipZ: number, widen: number, at: Vec2): void {
    const nozzleZ = tipZ + this.pose.above
    if (!this.open(this.coarse.top, nozzleZ)) return
    for (const [kind, r] of [
      ['near', MODULE_RADIUS + MODULE_MARGIN],
      ['inside', MODULE_RADIUS],
    ] as const) {
      this.worst.add(kind, this.floor, nozzleZ, at)
      const reach = r + widen + this.half
      const c = this.coarse
      const bound = this.top(c.surface, path, reach + this.half * COARSE, c.top)
      if (bound - nozzleZ <= this.worst[kind]) continue
      if (++this.reads % REFRESH === 0) this.coarse = coarseOf(this.grid)
      this.worst.add(kind, this.top(this.grid, path, reach, bound), nozzleZ, at)
    }
  }

  private top(
    s: Parameters<typeof capsuleTop>[0],
    path: readonly number[],
    r: number,
    ceiling: number,
  ): number {
    const [dx, dy] = this.d
    let top = Number.NEGATIVE_INFINITY
    for (let k = path.length > 2 ? 2 : 0; k < path.length && top < ceiling; k += 2) {
      const j = Math.max(0, k - 2)
      const t = capsuleTop(
        s,
        path[j]! + dx,
        path[j + 1]! + dy,
        path[k]! + dx,
        path[k + 1]! + dy,
        r,
        this.floor,
        ceiling,
      )
      if (t > top) top = t
    }
    return top
  }
}

/** The highest material per `COARSE` × `COARSE` cells, and of all. */
function coarseOf(g: CutGrid) {
  const nu = Math.ceil(g.nu / COARSE)
  const nv = Math.ceil(g.nv / COARSE)
  const h = new Float64Array(nu * nv).fill(Number.NEGATIVE_INFINITY)
  let top = Number.NEGATIVE_INFINITY
  for (let j = 0; j < g.nv; j++) {
    const row = Math.floor(j / COARSE) * nu
    for (let i = 0; i < g.nu; i++) {
      const k = row + Math.floor(i / COARSE)
      const v = g.h[j * g.nu + i]!
      if (v > h[k]!) h[k] = v
    }
  }
  for (const v of h) if (v > top) top = v
  return { surface: { h, nu, nv, cell: g.cell * COARSE, ou: g.ou, ov: g.ov }, top }
}

/**
 * The module in a tilted setup (its frame: Z0 on the plane, the stock above it): each move's box
 * widened by the module against `topOver`, the stock's highest Z over a box.
 */
export function tiltedModuleHit(
  input: Pick<WatchedOperation, 'planOperationId'>,
  toolpath: Toolpath,
  pose: ModulePose,
  stockTop: number,
  topOver: (lo: Vec2, hi: Vec2) => number | undefined,
): ModuleHit | undefined {
  const worst = new Worst()
  let pos: Vec3 | undefined
  for (const m of movesOf(input, toolpath)) {
    const start = pos ?? m.to
    pos = m.to
    const nozzleZ = Math.min(start[2], m.to[2]) + pose.above
    if (stockTop - nozzleZ <= worst.near && stockTop - nozzleZ <= worst.inside) continue
    const ends = moveSegments(start, m).flatMap((s) => [s.a, s.b])
    const xs = ends.map((p) => p[0] + pose.offset[0])
    const ys = ends.map((p) => p[1] + pose.offset[1])
    for (const [kind, r] of [
      ['near', MODULE_RADIUS + MODULE_MARGIN],
      ['inside', MODULE_RADIUS],
    ] as const) {
      const top = topOver(
        [Math.min(...xs) - r, Math.min(...ys) - r],
        [Math.max(...xs) + r, Math.max(...ys) + r],
      )
      if (top !== undefined) worst.add(kind, top, nozzleZ, [m.to[0], m.to[1]])
    }
  }
  const hit = worst.hit(input.planOperationId, pose)
  return hit === undefined ? undefined : { ...hit, box: true }
}

/** An operation's moves, its drill cycles expanded (`checkMoves`). */
export const movesOf = (input: Pick<WatchedOperation, 'planOperationId'>, toolpath: Toolpath) =>
  checkMoves({
    planOperationId: input.planOperationId,
    tool: { diameter: 0 },
    moves: toolpath.passes.flatMap((p) => p.moves),
  })

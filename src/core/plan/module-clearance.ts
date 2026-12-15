/**
 * The laser module beside the spindle while the spindle cuts (DF832): its nozzle against the stock
 * as cut, the base under it and the workholding, over every move of a setup's program. Only on a
 * machine with a laser head, and not in a setup that says the module is taken off (`moduleOff`).
 * The stock part runs inside the holder's sweep of the truth (holder-stock.ts), so that is done
 * once. A known collision is an error, anything assumed at most a warning.
 * Doc: docs/modes/module-clearance.md
 *
 * Pure, headless; mm.
 */
import type { Vec2 } from '../geometry/model'
import type { Laser } from '../library/laser'
import { ARC_SAG, arcPath, capsuleTop, CLEARANCE_TOL } from '../stock/clearance'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import type { CutGrid } from '../toolpath/simulate'
import { moveEnd } from '../toolpath/stats'
import { faceVectorOf } from '../toolpath/wcs'
import { chuckAtLeastText, tooShortText, usableStickout, type PlanWarning } from './checks'
import type { PlanOperationInput } from './inputs'
import { knownStickout, LASER_CLEARANCE, millsNothing, planLaser } from './laser-marks'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { checkMoves, moveSegments } from './workholding/check'
import { segmentDistance, type Prism } from './workholding/obstacles'
import { setupWorkholding } from './workholding/setup'

const { margin: MARGIN, moduleRadius: RADIUS } = LASER_CLEARANCE

/** Where the module stands beside an operation's tool. */
export interface ModulePose {
  /** The beam from the spindle axis along machine X, Y. */
  readonly offset: Vec2
  /** The nozzle above the tool's tip; negative: below it. With `lowest` the lowest it can be. */
  readonly above: number
  /** `focusDistance` is not entered: the nozzle is taken at the focus. */
  readonly lowest: boolean
  /** The plan or the tool states the stickout (else its flute length stands in). */
  readonly stickoutKnown: boolean
}

/** The module during `input`'s moves; undefined: none on the machine, taken off, or not measured. */
export function modulePose(plan: LoadedPlan, input: PlanOperationInput): ModulePose | undefined {
  const setup = plan.setups.find((s) => s.id === input.setup.id)
  const laser = mountedLaser(plan, setup)
  if (laser === undefined || laser.offset.isNone() || laser.focusBelowNose.isNone())
    return undefined
  const { x, y } = laser.offset.unwrap()
  const op = setup?.operations.find((o) => o.id === input.planOperationId)
  return {
    offset: [x.canonical, y.canonical],
    above:
      input.stickout -
      laser.focusBelowNose.unwrap().canonical +
      laser.focusDistance.mapOr(0, (d) => d.canonical),
    lowest: laser.focusDistance.isNone(),
    stickoutKnown: knownStickout(op ?? {}, input.tool) !== undefined,
  }
}

/** The machine's laser unless the setup says its module is off. */
function mountedLaser(plan: LoadedPlan, setup: SetupDTO | undefined): Laser | undefined {
  if (setup?.moduleOff === true) return undefined
  return planLaser(plan).mapOr<Laser | undefined>(undefined, (l) => l)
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
class Worst {
  /** How far the top rises over the nozzle: only what beats these matters. */
  near = -MARGIN + CLEARANCE_TOL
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
      lift: Math.max(this.near, this.insideAt === undefined ? -Infinity : this.inside) + MARGIN,
    }
  }
}

// ── Stock ─────────────────────────────────────────────────────────────────────────────────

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
    private readonly input: PlanOperationInput,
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
      ['near', RADIUS + MARGIN],
      ['inside', RADIUS],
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
  input: PlanOperationInput,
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
      ['near', RADIUS + MARGIN],
      ['inside', RADIUS],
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

// ── Workholding ───────────────────────────────────────────────────────────────────────────

/** An operation of a setup's program with its final moves (WCS). */
export interface ModuleEntry {
  readonly input: PlanOperationInput
  readonly toolpath: Toolpath
}

const movesOf = (input: PlanOperationInput, toolpath: Toolpath) =>
  checkMoves({
    planOperationId: input.planOperationId,
    tool: { diameter: 0 },
    moves: toolpath.passes.flatMap((p) => p.moves),
  })

/** A footprint's bounds widened by `r`: x0, y0, x1, y1. */
function boxOf(f: Prism['footprint'], r: number): readonly [number, number, number, number] {
  const pts = f.kind === 'circle' ? [f.center] : f.points
  const by = r + (f.kind === 'circle' ? f.radius : 0)
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return [Math.min(...xs) - by, Math.min(...ys) - by, Math.max(...xs) + by, Math.max(...ys) + by]
}

/** What the module meets of the workholding: per operation the items, the worst one first. */
export interface ModuleClampHit extends ModuleHit {
  readonly itemIds: readonly string[]
}

/**
 * The module over the setup's prisms (setup frame: the WCS moved by its work zero) along the
 * program's moves, `entries` in program order.
 */
export function moduleClampHits(
  entries: readonly (ModuleEntry & { readonly pose: ModulePose | undefined })[],
  prisms: readonly Prism[],
): ModuleClampHit[] {
  const highest = Math.max(Number.NEGATIVE_INFINITY, ...prisms.map((p) => p.zMax))
  const boxes = prisms.map((p) => boxOf(p.footprint, RADIUS + MARGIN))
  const out: ModuleClampHit[] = []
  let pos: Vec3 | undefined
  for (const { input, toolpath, pose } of entries) {
    if (pose === undefined || prisms.length === 0) {
      const last = toolpath.passes.flatMap((p) => p.moves.slice(-1)).at(-1)
      if (last !== undefined) pos = moveEnd(last)
      continue
    }
    const zero = input.setup.zero ?? [0, 0]
    const dx = zero[0] + pose.offset[0]
    const dy = zero[1] + pose.offset[1]
    const worst = new Map(prisms.map((p) => [p.itemId, new Worst()]))
    for (const m of movesOf(input, toolpath)) {
      const start = pos ?? m.to
      pos = m.to
      const nozzleZ = Math.min(start[2], m.to[2]) + pose.above
      if (highest + MARGIN <= nozzleZ) continue
      // the module's way: a line's ends, an arc's whole circle
      const arc = m.kind === 'arc' ? m.center : undefined
      const r = arc === undefined ? 0 : Math.hypot(start[0] - arc[0], start[1] - arc[1])
      const loX = (arc === undefined ? Math.min(start[0], m.to[0]) : arc[0] - r) + dx
      const hiX = (arc === undefined ? Math.max(start[0], m.to[0]) : arc[0] + r) + dx
      const loY = (arc === undefined ? Math.min(start[1], m.to[1]) : arc[1] - r) + dy
      const hiY = (arc === undefined ? Math.max(start[1], m.to[1]) : arc[1] + r) + dy
      let segs: { a: Vec2; b: Vec2; slack: number }[] | undefined
      for (const [i, p] of prisms.entries()) {
        const w = worst.get(p.itemId)!
        const rise = p.zMax - nozzleZ
        if (rise <= w.near && rise <= w.inside) continue
        // the exact distance only where the bounds meet: most moves are far from every item
        const [x0, y0, x1, y1] = boxes[i]!
        if (hiX < x0 || loX > x1 || hiY < y0 || loY > y1) continue
        segs ??= moveSegments(start, m).map((s) => ({
          a: [s.a[0] + dx, s.a[1] + dy],
          b: [s.b[0] + dx, s.b[1] + dy],
          slack: s.slack,
        }))
        const gap = Math.min(
          ...segs.map((s) => segmentDistance(p.footprint, s.a, s.b).distance - s.slack),
        )
        if (gap < RADIUS + MARGIN) w.add('near', p.zMax, nozzleZ, [m.to[0], m.to[1]])
        if (gap < RADIUS) w.add('inside', p.zMax, nozzleZ, [m.to[0], m.to[1]])
      }
    }
    const hits = [...worst].flatMap(([itemId, w]) => {
      const hit = w.hit(input.planOperationId, pose)
      return hit === undefined ? [] : [{ itemId, hit }]
    })
    const first = hits.toSorted(
      (a, b) => Number(b.hit.inside) - Number(a.hit.inside) || b.hit.lift - a.hit.lift,
    )
    if (first.length === 0) continue
    out.push({
      ...first[0]!.hit,
      lift: Math.max(...first.map((h) => h.hit.lift)),
      itemIds: first.map((h) => h.itemId),
    })
  }
  return out
}

// ── Findings ──────────────────────────────────────────────────────────────────────────────

const mm = (v: number): string => String(Math.round(v * 100) / 100 || 0)
const round = (v: number) => Math.round(v * 1000) / 1000 || 0

/**
 * The module's findings of a setup (code `plan.laser`): what it meets of the stock (`stock`, from
 * `holderStockCheck`) and of the workholding along the program's final moves (`program`; none
 * while the toolpaths are not current, then only what is not measured is said).
 */
export function moduleFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  stock: readonly ModuleHit[],
  program: readonly ModuleEntry[],
): PlanWarning[] {
  const laser = mountedLaser(plan, setup)
  // DF831: a setup that mills nothing moves no milling tool with the module on
  if (laser === undefined || millsNothing(setup)) return []
  const missing = [
    ...(laser.offset.isNone() ? ['offset'] : []),
    ...(laser.focusBelowNose.isNone() ? ['focusBelowNose'] : []),
  ]
  const base = { code: 'plan.laser', params: { setupId: setup.id } } as const
  if (missing.length > 0)
    return [
      {
        ...base,
        severity: 'info',
        field: 'machine',
        rule: 'moduleUnchecked',
        message: `where the module of ${laser.name} hangs was never measured (${missing.map((f) => (f === 'offset' ? 'its offset' : 'its focus height')).join(' and ')}): it is not checked against the stock and the workholding while ${setup.name} is milled`,
        params: { ...base.params, missing: missing.join(',') },
      },
    ]
  const { prisms, items } = setupWorkholding(setup, plan)
  const clamps = moduleClampHits(
    program.map((e) => ({ ...e, pose: modulePose(plan, e.input) })),
    prisms,
  )
  if (laser.focusDistance.isNone()) {
    const first = [...stock, ...clamps][0]
    if (first === undefined) return []
    return [
      {
        ...base,
        severity: 'warning',
        field: 'machine',
        rule: 'moduleUnchecked',
        message: `the distance from the nozzle of ${laser.name} to its focus is not entered: whether its module clears the stock and the workholding while ${setup.name} is milled is not known; enter it in the machine, or take the module off for the milling and say so in the setup`,
        params: { ...base.params, missing: 'focusDistance' },
      },
    ]
  }
  const name = (id: string) => items.find((i) => i.id === id)?.name ?? 'the workholding'
  const finding = (h: ModuleHit, itemIds?: readonly string[]): PlanWarning[] => {
    const input = program.find((e) => e.input.planOperationId === h.planOperationId)?.input
    if (input === undefined) return []
    const usable = usableStickout(input.tool)
    const needed = input.stickout + h.lift
    const short = needed > usable.max + 1e-9
    const what = itemIds === undefined ? 'the stock or its base' : itemIds.map(name).join(', ')
    const where = `with the tool at X${mm(h.at[0])} Y${mm(h.at[1])}`
    const guess = h.pose.stickoutKnown
      ? ''
      : `; the stickout is not entered, ${mm(input.stickout)} mm (the flute length) is assumed`
    const fix = [
      short ? tooShortText(usable) : chuckAtLeastText(needed, usable),
      ...(itemIds === undefined ? [] : ['move the item']),
      'raise the module, or take it off for the milling and say so in the setup',
    ]
    return [
      {
        ...base,
        severity: h.inside && h.pose.stickoutKnown && h.box !== true ? 'error' : 'warning',
        planOperationId: h.planOperationId,
        field: 'stickout',
        rule: itemIds === undefined ? 'moduleStock' : 'moduleClamp',
        message: `the laser module beside the spindle ${h.inside ? 'meets' : `comes within ${MARGIN} mm of`} ${what} ${where}: its nozzle goes down to Z${mm(h.nozzleZ)}, the top there is at Z${mm(h.top)}; it must be ${mm(h.lift)} mm higher to keep ${MARGIN} mm${guess}. To clear: ${fix.join('; or ')}`,
        params: {
          ...base.params,
          x: round(h.at[0]),
          y: round(h.at[1]),
          nozzleZ: round(h.nozzleZ),
          top: round(h.top),
          missing: round(h.lift),
          neededStickout: round(needed),
          ...(short ? { maxStickout: round(usable.max) } : {}),
          inside: h.inside ? 1 : 0,
          ...(h.pose.stickoutKnown ? {} : { assumedStickout: round(input.stickout) }),
          ...(h.box === true ? { tilted: 1 } : {}),
          ...(itemIds === undefined ? {} : { items: itemIds.map(name).join(', ') }),
        },
      },
    ]
  }
  return [...stock.flatMap((h) => finding(h)), ...clamps.flatMap((h) => finding(h, h.itemIds))]
}

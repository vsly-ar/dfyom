/**
 * DF1399: a whole region of a pocket or facing that no operation of the plan cuts. Read from the
 * design's regions and the toolpaths' own moves, never from what a generator says it cut; an
 * operation without a current toolpath counts as cutting where its tool enters its region.
 * `regionUncut`: the tool is wider than the region; `regionNoCut`: it enters, and no move goes there.
 * Doc: docs/modes/safe-links.md#regions-without-a-cut-df1399
 */
import type { Region2dPort } from '../geometry/2d/port'
import { regionContains } from '../geometry/2d/measure'
import { chainBounds, regionArea, type Region, type RegionPiece } from '../geometry/2d/model'
import { toolRoom, type ToolRoom } from '../geometry/2d/tool-room'
import { localStock } from '../geometry/face'
import type { OperationGeometry, Vec2 } from '../geometry/model'
import { openReach, openRegion, opensStock, type FaceRect } from '../geometry/open-sides'
import { pocketRegion, regionPocket } from '../geometry/outline'
import { slotSplit } from '../geometry/slots'
import { Ok, type AppResult } from '../../shared/result'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { TOOL_FIT_TOLERANCE } from '../toolpath/pocket'
import { keptFromOthers } from '../toolpath/requests/waste'
import { feedPieces } from '../toolpath/stock-heights'
import { setupWcs, toWcs, type SetupWcs } from '../toolpath/wcs'
import { setupZero } from './alignment'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { evaluateOperation } from './evaluate'
import { findingScope, placeToken } from './finding-key'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO } from './plan.dto'
import { planPocketOpening } from './pocket-opening'
import { planGeometry } from './through'
import { pointDistance } from './workholding/obstacles'
import { setupWorkholding } from './workholding/setup'

/** Points a region is read at, about. */
const SAMPLES = 300
/** A region the tool enters has no cut below this share of its points. */
const NO_CUT = 0.02
/** One it does not enter is another operation's work from this share on. */
const TAKEN = 0.5
/** Places a finding names. */
const NAMED = 3
/** Side of the buckets the moves are found by (mm). */
const BUCKET = 8

type Floored = Extract<OperationGeometry, { kind: 'pocket' | 'facing' }>

/** One operation of the plan as it cuts in a face frame. */
interface Cutter {
  readonly op: PlanOperationDTO
  readonly setup: SetupDTO
  readonly radius: number
  readonly ids: readonly string[]
  readonly path: Toolpath | undefined
  readonly wcs: SetupWcs | undefined
}

/** The toolpath of a machining-view operation, when it is current. */
export type PathOf = (planOperationId: string) => Toolpath | undefined

/** `setupId`: only the findings of that setup's operations. */
export function regionFindings(
  plan: LoadedPlan,
  port: Region2dPort,
  pathOf: PathOf,
  setupId?: string,
): PlanWarning[] {
  const geometry = planGeometry(plan, port)
  const isCut = cutTest(plan.dto.design.part)
  const size = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const byFace = new Map<string, Cutter[]>()
  for (const setup of plan.setups) {
    if (setup.plane !== undefined) continue
    const direction = setup.direction ?? '+z'
    const wcs = setupWcs(direction, setup.rotation ?? 0, size, setupZero(plan, setup, port))
    for (const op of setup.operations) {
      const tool = op.tool === undefined ? undefined : plan.tools.get(op.tool)
      if (tool === undefined || op.aid !== undefined) continue
      const ids = op.designOperationIds.filter((id) => {
        const g = geometry.get(id)
        // a roughing pass leaves the region to the operation it roughs
        return g !== undefined && !(g.kind === 'pocket' && g.roughing === true)
      })
      if (ids.length === 0) continue
      const list = byFace.get(direction) ?? []
      byFace.set(direction, list)
      list.push({ op, setup, radius: tool.diameter.canonical / 2, ids, path: pathOf(op.id), wcs })
    }
  }
  const out: PlanWarning[] = []
  for (const [direction, cutters] of byFace) {
    const face = localStock(direction as Parameters<typeof localStock>[0], size)
    const told = new Set<string>()
    for (const c of cutters) {
      // a pass with a tool of its own cuts for the operation it belongs to
      if (c.setup.operations.some((o) => c.op.id.startsWith(`${o.id}_`))) continue
      if ((setupId !== undefined && c.setup.id !== setupId) || isCut(c.op)) continue
      for (const id of c.ids) {
        const g = geometry.get(id)!
        if ((g.kind !== 'pocket' && g.kind !== 'facing') || told.has(id)) continue
        told.add(id)
        out.push(...uncutRegions(plan, port, c, g, face, cutters, geometry))
      }
    }
  }
  return out
}

interface Opened {
  /** The regions as the tool finds them, open sides run past. */
  readonly region: Region
  readonly room: ToolRoom
  readonly sides: FaceRect
}

/** The regions of `g`, and which of them a tool of radius `R` enters. */
function opened(
  plan: LoadedPlan,
  port: Region2dPort,
  g: Floored,
  R: number,
  allowance: number,
  strategy: ReturnType<typeof evaluateOperation>['strategy'],
  face: FaceRect,
): AppResult<Opened | undefined> {
  const pocket = g.kind === 'pocket' ? g : g.region && regionPocket(g, g.region)
  if (pocket === undefined) return Ok(undefined)
  const own = pocketRegion(pocket).region
  const framed = g.kind === 'pocket' ? planPocketOpening(plan, g.id, strategy, port) : undefined
  const sides = framed?.sides ?? face
  const region = opensStock(port, own, sides)
    ? openRegion(port, own, sides, openReach(R, 0)).andThen((r) =>
        keptFromOthers(port, r, framed?.waste),
      )
    : Ok(own)
  return region.andThen((r) =>
    toolRoom(port, r, R, TOOL_FIT_TOLERANCE).map((room) => {
      // the slot rule cuts a slot a little narrower than the tool along its middle
      const isSlot = (p: RegionPiece) =>
        g.kind === 'pocket' &&
        slotSplit({ pieces: [p] }, 2 * R, allowance, face, port, framed?.slots).region.pieces
          .length === 0
      return { region: r, sides, room: { ...room, missed: room.missed.filter((p) => !isSlot(p)) } }
    }),
  )
}

function uncutRegions(
  plan: LoadedPlan,
  port: Region2dPort,
  c: Cutter,
  g: Floored,
  face: FaceRect,
  cutters: readonly Cutter[],
  geometry: ReadonlyMap<string, OperationGeometry>,
): PlanWarning[] {
  const { strategy } = evaluateOperation(plan, c.op, undefined, undefined, undefined, port)
  // a facing clipped to the work area leaves stock on purpose, and says so
  if (strategy.kind === 'facing' && strategy.workAreaClip !== undefined) return []
  const allowance = 'finishAllowance' in strategy ? strategy.finishAllowance : 0
  const at = opened(plan, port, g, c.radius, allowance, strategy, face)
  const o = at.unwrapOr(undefined)
  // none fits: the operation's own error (`pocketSize`, `noFit`)
  if (o === undefined || o.room.missed.length === o.region.pieces.length) return []
  const top = g.kind === 'pocket' ? g.onZ : 0
  // on a slope any cut counts: its depth differs from place to place
  const depth = g.slope === undefined ? top - g.depth / 2 : top - Math.min(0.05, g.depth / 2)
  const cells = g.kind === 'pocket' && g.cells === true
  const narrow: Place[] = []
  const noCut: Place[] = []
  const missed = new Set(o.room.missed)
  const kept = keptOut(plan, c)
  // the operation's own moves mostly answer
  const first = [c, ...cutters.filter((x) => x !== c)]
  for (const piece of o.region.pieces) {
    const tooNarrow = missed.has(piece)
    // `cellsUncut` says what a pattern's drawing keeps
    if (tooNarrow && cells) continue
    // most regions are settled by the operation's own moves, without all their points
    if (!tooNarrow && sweeps(c, piece, o.sides, depth, kept)) continue
    const points = samples(piece, o.sides).filter((p) => tooNarrow || !kept(p))
    if (points.length === 0) continue
    const need = Math.max(1, Math.ceil((tooNarrow ? TAKEN : NO_CUT) * points.length))
    let hit = 0
    const cut = points.some((p) => {
      if (first.some((x) => goesOver(x, p, depth))) hit++
      return hit >= need
    })
    if (cut || cutters.some((x) => counted(port, x, c, g, piece, tooNarrow, geometry))) continue
    ;(tooNarrow ? narrow : noCut).push({
      at: middle(piece, points),
      token: placeToken(boxOf(piece, g.kind === 'pocket' ? g.shape.center : [0, 0])),
    })
  }
  return [...finding(c, g.id, 'regionUncut', narrow), ...finding(c, g.id, 'regionNoCut', noCut)]
}

/** A region a finding names, and what tells it from the others (`findingScope`). */
interface Place {
  readonly at: Vec2
  readonly token: string
}

/** A region's box: its middle from its shape's `origin` (a moved shape keeps it), and its size. */
function boxOf(piece: RegionPiece, [u, v]: Vec2): number[] {
  const { min, max } = chainBounds(piece.outer.elements)!
  return [(min[0] + max[0]) / 2 - u, (min[1] + max[1]) / 2 - v, max[0] - min[0], max[1] - min[1]]
}

const mm = (v: number): string => String(Math.round(v * 100) / 100)

function finding(
  c: Cutter,
  operation: string,
  rule: 'regionUncut' | 'regionNoCut',
  places: readonly Place[],
): PlanWarning[] {
  const at = places.map((p) => p.at)
  const [first] = at
  if (first === undefined) return []
  const some = at.slice(0, NAMED).map((p) => `(${mm(p[0])}, ${mm(p[1])})`)
  const near = `${some.join(', ')}${at.length > NAMED ? ` and ${at.length - NAMED} more` : ''}`
  const what =
    at.length === 1
      ? `the region of ${operation} near ${near} is not cut`
      : `${at.length} regions of ${operation} are not cut, near ${near}`
  return [
    {
      code: 'plan.restMaterial',
      severity: 'warning',
      planOperationId: c.op.id,
      field: 'tool',
      rule,
      message: `${what}: ${rule === 'regionUncut' ? `narrower than the ${mm(2 * c.radius)} mm tool` : 'no toolpath goes there'}`,
      params: {
        operation,
        count: at.length,
        diameter: 2 * c.radius,
        u: first[0],
        v: first[1],
        places: at
          .slice(0, NAMED)
          .map((p) => `${p[0]},${p[1]}`)
          .join(';'),
        scope: findingScope(places.map((p) => p.token)),
      },
    },
  ]
}

/**
 * Whether `x`, whose moves are not known, is counted on to cut `piece` of `g`: a pocket, facing or
 * hole at least as deep, whose tool enters it there. `own`: the operation that `g` belongs to.
 */
function counted(
  port: Region2dPort,
  x: Cutter,
  own: Cutter,
  g: Floored,
  piece: RegionPiece,
  tooNarrow: boolean,
  geometry: ReadonlyMap<string, OperationGeometry>,
): boolean {
  if (x.path !== undefined) return false
  const area = regionArea({ pieces: [piece] })
  const floor = (o: Floored) => (o.kind === 'pocket' ? o.onZ : 0) - o.depth
  return x.ids.some((id) => {
    const other = geometry.get(id)!
    if (id === g.id && (!tooNarrow || x.radius >= own.radius)) return !tooNarrow
    if (other.kind === 'drilling')
      return (
        (other.diameter / 2) ** 2 * Math.PI >= TAKEN * area &&
        regionContains({ pieces: [piece] }, other.center)
      )
    if (other.kind !== 'pocket' && other.kind !== 'facing') return false
    if (floor(other) > floor(g) + 1e-6) return false
    const shape =
      other.kind === 'pocket' ? other : other.region && regionPocket(other, other.region)
    // a facing without a region covers the whole face
    if (shape === undefined) return true
    return port
      .intersect({ pieces: [piece] }, pocketRegion(shape).region)
      .andThen((both) => toolRoom(port, both, x.radius, TOOL_FIT_TOLERANCE))
      .andThen(({ centres }) =>
        centres.pieces.length === 0 ? Ok(centres) : port.offset(centres, -x.radius),
      )
      .mapOr(false, (r) => regionArea(r) >= TAKEN * area)
  })
}

/** Whether workholding keeps the tool of `c` away from a point (face frame). */
function keptOut(plan: LoadedPlan, c: Cutter): (p: Vec2) => boolean {
  const { prisms, margin } = setupWorkholding(c.setup, plan)
  if (prisms.length === 0) return () => false
  const { wcs } = c
  return (p) => {
    // footprints are in the setup frame: turned, not shifted by the work zero
    const q = wcs === undefined ? p : toWcs(p, { rotation: wcs.rotation, size: wcs.size })
    return prisms.some((x) => pointDistance(x.footprint, q) < margin + 2 * c.radius)
  }
}

/** Points spread over `piece` within `sides`. */
function samples(piece: RegionPiece, sides: FaceRect): Vec2[] {
  const one: Region = { pieces: [piece] }
  return grid(piece, sides).filter((p) => regionContains(one, p))
}

/** The grid `samples` keeps the points inside `piece` of. */
function grid(piece: RegionPiece, sides: FaceRect): Vec2[] {
  const one: Region = { pieces: [piece] }
  const { min, max } = chainBounds(piece.outer.elements)!
  const [x0, y0] = sides.at ?? [0, 0]
  const lo = [Math.max(min[0], x0), Math.max(min[1], y0)] as const
  const hi = [Math.min(max[0], x0 + sides.length), Math.min(max[1], y0 + sides.width)] as const
  if (!(hi[0] > lo[0] && hi[1] > lo[1])) return []
  const step = Math.sqrt(Math.max(regionArea(one), 1e-6) / SAMPLES)
  const count = (d: number) => Math.min(2000, Math.max(1, Math.round(d / step)))
  const [nx, ny] = [count(hi[0] - lo[0]), count(hi[1] - lo[1])]
  const out: Vec2[] = []
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      out.push([
        lo[0] + ((i + 0.5) / nx) * (hi[0] - lo[0]),
        lo[1] + ((j + 0.5) / ny) * (hi[1] - lo[1]),
      ])
  return out
}

/**
 * Whether the moves of `c` go over enough of `piece` whatever its points are: what `NO_CUT` asks of
 * the whole grid, so never less than of the points inside. Most regions need no more than this.
 */
function sweeps(
  c: Cutter,
  piece: RegionPiece,
  sides: FaceRect,
  depth: number,
  kept: (p: Vec2) => boolean,
): boolean {
  if (c.path === undefined) return false
  const one: Region = { pieces: [piece] }
  const all = grid(piece, sides)
  const need = Math.max(1, Math.ceil(NO_CUT * all.length))
  // from the middle row on: the first rows of a round region are mostly outside it
  const mid = all.length >> 1
  let hit = 0
  for (let k = 0; k < all.length; k++) {
    const p = all[(mid + k) % all.length]!
    if (goesOver(c, p, depth) && regionContains(one, p) && !kept(p) && ++hit >= need) return true
  }
  return false
}

/** The place a finding names: the middle of `piece`, or the point nearest to it inside. */
function middle(piece: RegionPiece, points: readonly Vec2[]): Vec2 {
  const { min, max } = chainBounds(piece.outer.elements)!
  const c: Vec2 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]
  if (regionContains({ pieces: [piece] }, c)) return c
  const far = (p: Vec2) => Math.hypot(p[0] - c[0], p[1] - c[1])
  return points.reduce((a, b) => (far(b) < far(a) ? b : a))
}

// ── Moves ─────────────────────────────────────────────────────────────────────────────────

type Segment = Parameters<typeof feedPieces>[2][number]

const indexes = new WeakMap<Toolpath, Map<string, Segment[]>>()

const bucket = (x: number, y: number): string =>
  `${Math.floor(x / BUCKET)},${Math.floor(y / BUCKET)}`

/** The fed moves of a toolpath by the buckets they cross (its own WCS). */
function segments(tp: Toolpath): Map<string, Segment[]> {
  const known = indexes.get(tp)
  if (known !== undefined) return known
  const list: Segment[] = []
  let at: Vec3 | undefined
  for (const pass of tp.passes) for (const m of pass.moves) at = feedPieces(at, m, list)
  const out = new Map<string, Segment[]>()
  for (const s of list) {
    const n = Math.max(1, Math.ceil(Math.hypot(s.bx - s.ax, s.by - s.ay) / (BUCKET / 2)))
    let last: string | undefined
    for (let i = 0; i <= n; i++) {
      const key = bucket(s.ax + ((s.bx - s.ax) * i) / n, s.ay + ((s.by - s.ay) * i) / n)
      if (key === last) continue
      last = key
      const had = out.get(key)
      if (had === undefined) out.set(key, [s])
      else had.push(s)
    }
  }
  indexes.set(tp, out)
  return out
}

/** Whether a fed move of `x` at or below `z` passes over `p` (face frame). */
function goesOver(x: Cutter, p: Vec2, z: number): boolean {
  if (x.path === undefined) return false
  const [px, py] = x.wcs === undefined ? p : toWcs(p, x.wcs)
  const all = segments(x.path)
  const reach = x.radius + BUCKET / 2
  for (let i = Math.floor((px - reach) / BUCKET); i <= Math.floor((px + reach) / BUCKET); i++)
    for (let j = Math.floor((py - reach) / BUCKET); j <= Math.floor((py + reach) / BUCKET); j++)
      for (const s of all.get(`${i},${j}`) ?? [])
        if (s.zMin <= z + 1e-6 && distance(s, px, py) <= x.radius + s.extra) return true
  return false
}

function distance(s: Segment, x: number, y: number): number {
  const [dx, dy] = [s.bx - s.ax, s.by - s.ay]
  const l = dx * dx + dy * dy
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / l))
  return Math.hypot(x - s.ax - t * dx, y - s.ay - t * dy)
}

/**
 * Machining order: the default order of plan operations and the order checks.
 * Doc: docs/modes/plan-v0.1.md#plan-operations-and-order, docs/modes/plan-v0.4.md#machining-order-v2
 */
import {
  isBottomChamfer,
  isGeneralShape,
  isInlinePath,
  isThroughLine,
  roughingIdOf,
  type Operation,
  type Part,
  type Shape,
} from '../design/operation'
import { shapeCentre } from '../design/anchor'
import type { OperationKind } from '../design/part.dto'
import { placeShape } from '../design/placement'
import { inlineGeometry } from '../design/line-inline'
import { isOpenShape } from '../design/surfaces'
import { DIRECTIONS, STOCK_FACE, type Direction } from '../geometry/face'
import type { Region2dPort } from '../geometry/2d/port'
import { PLANE_ID_PATTERN } from '../geometry/plane'
import { elementPointAt } from '../geometry/2d/measure'
import type { Vec2 } from '../geometry/model'
import type { PlanWarning } from './checks'
import type { PlanOperationDTO } from './plan.dto'

/** Kind group order within a tool run: facing, drilling, pockets, chamfers, profiles. */
const RANK: Record<OperationKind, number> = {
  facing: 0,
  drilling: 1,
  pocket: 2,
  chamfer: 3,
  // engraving after the pockets, before the profiles free the part (engraved-patterns.md § Toolpath)
  line: 3,
  profile: 4,
  // DF234 LZ7: a mark is drawn by the laser after the setup's cuts (laser-passes.md § Order)
  mark: 5,
  // DF1359: after the setup's cuts, before one that frees the part (surface-finish.md § Plan)
  surfaceFinish: 3.5,
}

/** The operation id owning a surface id (`facing1.floor` → `facing1`); stock surfaces: none. */
export function ownerOf(surfaceId: string): string | undefined {
  const id = surfaceId.split('.')[0]
  return id === undefined || id === 'stock' ? undefined : id
}

/** What an `on` chain is followed through: each operation's `on`. */
type OnById = ReadonlyMap<string, Pick<Operation, 'on'>>

const STOCK_DIRECTION = new Map(DIRECTIONS.map((d) => [STOCK_FACE[d], d]))

/**
 * Approach direction of a surface: the stock face its `on` chain starts from (`+z` if dangling);
 * on a user plane (SM-10c) the plane's base face, when `planes` holds it.
 */
export function surfaceDirection(
  surfaceId: string,
  byId: OnById,
  planes?: readonly { readonly id: string; readonly face: Direction }[],
): Direction {
  const root = surfaceRoot(surfaceId, byId)
  const stock = STOCK_DIRECTION.get(root)
  if (stock !== undefined) return stock
  return planes?.find((p) => p.id === root)?.face ?? '+z'
}

/** The face target an `on` chain starts from: a stock face or a user plane id (else the last id). */
function surfaceRoot(surfaceId: string, byId: OnById): string {
  let id = surfaceId
  for (let i = 0; i <= byId.size; i++) {
    if (STOCK_DIRECTION.has(id)) return id
    const owner = byId.get(ownerOf(id) ?? '')
    if (owner === undefined) break
    id = owner.on
  }
  return id
}

/**
 * The user plane a surface lies on (SM-10c): the plane its `on` chain starts from (one of
 * `planes`; without them any plane id); undefined on an axis face.
 * Doc: docs/architecture/stock-model.md#the-tilted-setup-plan
 */
export function surfacePlane(
  surfaceId: string,
  byId: OnById,
  planes?: readonly { readonly id: string }[],
): string | undefined {
  const root = surfaceRoot(surfaceId, byId)
  const known =
    planes === undefined ? PLANE_ID_PATTERN.test(root) : planes.some((p) => p.id === root)
  return known ? root : undefined
}

/** Approach direction of each plan operation: its first design operation's `on` face. */
export function operationDirections(
  planOps: readonly PlanOperationDTO[],
  part: Part,
): Map<string, Direction> {
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  return new Map(
    planOps.map((p) => {
      const op = byId.get(p.designOperationIds[0]!)
      return [p.id, op === undefined ? '+z' : surfaceDirection(op.on, byId, part.planes)]
    }),
  )
}

/**
 * The approach of each plan operation (SM-10c): its user plane's id, else its direction; setups
 * group by it (`setupApproach`), so a plane's operations get a tilted setup of their own.
 */
export function operationApproaches(
  planOps: readonly PlanOperationDTO[],
  part: Part,
): Map<string, string> {
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const dir = operationDirections(planOps, part)
  return new Map(
    planOps.map((p) => {
      const op = byId.get(p.designOperationIds[0]!)
      const plane = op === undefined ? undefined : surfacePlane(op.on, byId, part.planes)
      return [p.id, plane ?? dir.get(p.id)!]
    }),
  )
}

/** Design operations whose surface an operation starts from (`on`); a chamfer's is its edge's. */
export function onDependencies(op: Operation): string[] {
  if (
    op.kind !== 'pocket' &&
    op.kind !== 'drilling' &&
    op.kind !== 'chamfer' &&
    op.kind !== 'line' &&
    op.kind !== 'surfaceFinish'
  )
    return []
  const owner = ownerOf(op.on)
  return owner === undefined ? [] : [owner]
}

/** The design operation whose edge a chamfer bevels (plan-v0.4.md § Chamfer toolpath, T1). */
export function edgeDependencies(op: Operation): string[] {
  return op.kind === 'chamfer' ? [op.edgeOf] : []
}

/**
 * The roughing pocket a pocket follows (rest machining): a pattern's (DF108) or a pocket's own
 * `<id>_roughing` (DF122, docs/modes/roughing.md#order-and-tool-changes).
 */
export function restDependencies(op: Operation): string[] {
  const id = roughingIdOf(op)
  return id === undefined ? [] : [id]
}

type DrillingOperation = Extract<Operation, { kind: 'drilling' }>
const isSpotOperation = (o: Operation): o is DrillingOperation =>
  o.kind === 'drilling' && o.bottom === 'spot'

/** Centres nearer than this (mm) are one. */
const SAME_CENTRE = 0.01

/**
 * DF1294: the spots on a hole's centre, from the same face or plane: they guide its drill, so they
 * come first by default. Doc: docs/modes/plan-v0.1.md#a-spot-with-a-v-bit-df1294
 */
function spotDependencies(
  op: Operation,
  spots: readonly DrillingOperation[],
  part: Part,
): string[] {
  if (op.kind !== 'drilling' || op.bottom === 'spot' || spots.length === 0) return []
  const at = (o: DrillingOperation) => [o.center[0].canonical, o.center[1].canonical] as const
  const [x, y] = at(op)
  const near = spots.filter((s) => Math.hypot(at(s)[0] - x, at(s)[1] - y) <= SAME_CENTRE)
  if (near.length === 0) return []
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const approach = (o: DrillingOperation) =>
    surfacePlane(o.on, byId, part.planes) ?? surfaceDirection(o.on, byId, part.planes)
  return near.filter((s) => approach(s) === approach(op)).map((s) => s.id)
}

interface Info {
  readonly op: PlanOperationDTO
  readonly rank: number
  readonly designIndex: number
  /** Plan operations that must come first (`on` surfaces and chamfer edges). */
  readonly deps: ReadonlySet<string>
  /** Of them, the plan operations cutting a chamfer's edge. */
  readonly edgeDeps: ReadonlySet<string>
  /**
   * The roughing plan operation a pattern's pocket follows (DF108) and the spots under a hole
   * (DF1294): ordered first by the default and repaired order, never an order finding (the pocket
   * then clears every cell itself).
   */
  readonly rest: ReadonlySet<string>
  /**
   * The edge plan operation a chamfer shares its tool with (a stepped countersink's bore, F7):
   * the chamfer is kept right after it, so no other tool comes between them.
   */
  readonly follows: string | undefined
}

function infos(planOps: readonly PlanOperationDTO[], part: Part): Info[] {
  const index = new Map(part.operations.map((o, i) => [o.id, i]))
  const owner = new Map<string, string>()
  for (const p of planOps) for (const d of p.designOperationIds) owner.set(d, p.id)
  const toolOf = new Map(planOps.map((p) => [p.id, p.tool]))
  const spots = part.operations.filter(isSpotOperation)
  return planOps.map((p) => {
    const ops = p.designOperationIds.flatMap((d) => {
      const o = part.operations[index.get(d) ?? -1]
      return o === undefined ? [] : [o]
    })
    const deps = new Set<string>()
    const edgeDeps = new Set<string>()
    const rest = new Set<string>()
    for (const o of ops) {
      for (const d of onDependencies(o)) {
        const q = owner.get(d)
        if (q !== undefined && q !== p.id) deps.add(q)
      }
      // DF1294: a hole after the spot on its centre, not an order error
      for (const d of spotDependencies(o, spots, part)) {
        const q = owner.get(d)
        if (q !== undefined && q !== p.id) rest.add(q)
      }
      // DF108: a pattern's pocket after its roughing (rest machining), not an order error
      for (const d of restDependencies(o)) {
        const q = owner.get(d)
        if (q !== undefined && q !== p.id) rest.add(q)
      }
      for (const d of edgeDependencies(o)) {
        // DF152: a cut-off's one-sided chamfer needs no slot first: its bevel lies wholly on the
        // kept side, so it may (and by default does, `frees`) come before the freeing cut
        if (isThroughLine(part.operations[index.get(d) ?? -1])) continue
        const q = owner.get(d)
        if (q !== undefined && q !== p.id) edgeDeps.add(q)
      }
    }
    return {
      op: p,
      // alignment aids: holes with the drillings, marks after everything (alignment.md § Order)
      rank:
        p.aid !== undefined
          ? p.aid.kind === 'registrationHole'
            ? RANK.drilling
            : RANK.profile + 1
          : RANK[ops[0]?.kind ?? 'profile'],
      designIndex: Math.min(...p.designOperationIds.map((d) => index.get(d) ?? Infinity)),
      deps: new Set([...deps, ...edgeDeps, ...rest]),
      edgeDeps,
      rest,
      follows:
        p.tool === undefined ? undefined : [...edgeDeps].find((d) => toolOf.get(d) === p.tool),
    }
  })
}

/**
 * The plan operations each plan operation must come after (its `on` surface's and its chamfered
 * edge's operations; not a pattern's rest dependency, which is no order error): PW7's pass order
 * keeps every pass of these before any pass of the operation.
 */
export function operationDependencies(
  planOps: readonly PlanOperationDTO[],
  part: Part,
): Map<string, ReadonlySet<string>> {
  return new Map(
    infos(planOps, part).map((x) => [x.op.id, new Set([...x.deps].filter((d) => !x.rest.has(d)))]),
  )
}

/** The tool run of a plan operation: its tool copy; without a tool, a run of its own. */
const runKey = (p: PlanOperationDTO): string => p.tool ?? `none:${p.id}`

/** Order within a tool run: kind group, design order; an F7 follower right behind its edge. */
function runSortKey(byId: ReadonlyMap<string, Info>): (x: Info) => number[] {
  return (x) => {
    const l = x.follows === undefined ? x : (byId.get(x.follows) ?? x)
    return [l.rank, l.designIndex, l === x ? 0 : 1, x.designIndex]
  }
}

function lessKey(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!
  return false
}

/** Runs the search explores before it takes the first candidate (a deterministic bound). */
const SEARCH_BUDGET = 5000

/** One thing the machining order places: a plan operation, or (DF984) its passes of one tool. */
export interface OrderStep {
  /** Its tool run: steps with one key cut in one run. */
  readonly tool: string
  /** Indices of the steps that come first. */
  readonly deps: readonly number[]
  /** Order within a run, compared element by element. */
  readonly key: readonly number[]
}

/**
 * The order of `steps` (their indices) with the fewest tool runs their dependencies allow
 * (plan-v0.4.md § Machining order v2). A run takes every step of its tool as soon as it is ready,
 * by key; the tool of each next run is searched for the fewest runs, candidates tried in the order
 * of their first ready step, the first minimal order kept. `startTool` (DF65: the last tool of the
 * setup before): when a minimal order can start with a run of that tool, it does; never at the cost
 * of a run.
 */
export function fewestRuns(steps: readonly OrderStep[], startTool?: string): number[] {
  const n = steps.length
  const first = (ids: readonly number[]): number =>
    ids.reduce((b, i) => (b < 0 || lessKey(steps[i]!.key, steps[b]!.key) ? i : b), -1)
  // the steps that can come next (a dependency cycle cannot happen: references point to
  // earlier design operations; if one did, the first remaining step is taken anyway)
  const nextSteps = (done: readonly boolean[]): number[] => {
    const ready: number[] = []
    const rest: number[] = []
    for (let i = 0; i < n; i++) {
      if (done[i]) continue
      rest.push(i)
      if (steps[i]!.deps.every((d) => done[d])) ready.push(i)
    }
    return ready.length > 0 || rest.length === 0 ? ready : [first(rest)]
  }
  /** One run of `tool` from `done`: its steps in run order and the done set after it. */
  const run = (done: readonly boolean[], tool: string): { seq: number[]; done: boolean[] } => {
    const d = [...done]
    const seq: number[] = []
    for (;;) {
      const next = first(nextSteps(d).filter((i) => steps[i]!.tool === tool))
      if (next < 0) return { seq, done: d }
      d[next] = true
      seq.push(next)
    }
  }
  /** The candidate tools of the next run, by their first ready step. */
  const candidates = (done: readonly boolean[]): string[] => {
    const ready = nextSteps(done)
    const out: string[] = []
    for (const i of [...ready].sort((a, b) => (lessKey(steps[a]!.key, steps[b]!.key) ? -1 : 1)))
      if (!out.includes(steps[i]!.tool)) out.push(steps[i]!.tool)
    return out
  }
  const memo = new Map<string, { runs: number; tool: string | undefined }>()
  const keyOf = (done: readonly boolean[]) => done.map((b) => (b ? '1' : '0')).join('')
  let budget = SEARCH_BUDGET
  const fewest = (done: readonly boolean[]): number => {
    if (done.every(Boolean)) return 0
    const key = keyOf(done)
    const hit = memo.get(key)
    if (hit !== undefined) return hit.runs
    const cands = candidates(done)
    let runs = Infinity
    let tool: string | undefined
    for (const t of budget > 0 ? cands : cands.slice(0, 1)) {
      budget--
      const r = 1 + fewest(run(done, t).done)
      if (r < runs) {
        runs = r
        tool = t
      }
    }
    memo.set(key, { runs, tool })
    return runs
  }
  let done: boolean[] = steps.map(() => false)
  const least = fewest(done)
  // DF65: the setup before's last tool first, when that costs no run (a tie-break only)
  let start: string | undefined
  if (startTool !== undefined && candidates(done).includes(startTool)) {
    const r = run(done, startTool)
    if (r.seq.length > 0 && 1 + fewest(r.done) <= least) start = startTool
  }
  const out: number[] = []
  while (!done.every(Boolean)) {
    const tool = start ?? memo.get(keyOf(done))?.tool ?? candidates(done)[0]!
    start = undefined
    const r = run(done, tool)
    out.push(...r.seq)
    done = r.done
  }
  return out
}

/** What the default order knows of one plan operation, by its id. */
export interface OrderRule {
  /** The plan operations before it: `on`, chamfer edge, rest and freeing dependencies. */
  readonly deps: ReadonlySet<string>
  /** Its place within a tool run: kind group, design order, an F7 follower behind its edge. */
  readonly key: readonly number[]
}

/**
 * The default order's rules per plan operation (plan-v0.4.md § Machining order v2): its `on`
 * surfaces, chamfer edges, and for a through profile the operations it frees
 * (`freeingDependencies`). `port`: the 2D port for general shapes in the freeing test (without it
 * they free nothing).
 */
export function orderRules(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  port?: Region2dPort,
): Map<string, OrderRule> {
  const all = infos(planOps, part)
  const freeing = freeingDependencies(planOps, part, port)
  const finishes = finishDependencies(planOps, part, port, freeing)
  const openings = openingDependencies(planOps, part)
  const lowering = loweringDependencies(planOps, part, port)
  const key = runSortKey(new Map(all.map((x) => [x.op.id, x])))
  return new Map(
    all.map((x) => [
      x.op.id,
      {
        deps: new Set([
          ...x.deps,
          ...(freeing.get(x.op.id) ?? []),
          ...(finishes.get(x.op.id) ?? []),
          // never one that itself waits for what it frees
          ...[...(openings.get(x.op.id) ?? []), ...(lowering.get(x.op.id) ?? [])].filter(
            (q) => !freeing.has(q),
          ),
        ]),
        key: key(x),
      },
    ]),
  )
}

/**
 * DF1359: a surface finish comes after every cut of its approach, so no later chip scratches it,
 * but the ones that wait for it: a cut that frees it and whatever follows such a cut. Laser marks
 * do not count, nor the other finishes, but a brushed one follows the spots (DF1360: it takes their
 * burrs off).
 * Doc: docs/modes/surface-finish.md#plan
 */
export function finishDependencies(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  port?: Region2dPort,
  freeing: ReadonlyMap<string, ReadonlySet<string>> = freeingDependencies(planOps, part, port),
): Map<string, Set<string>> {
  const kind = new Map(part.operations.map((o) => [o.id, o.kind]))
  const is = (p: PlanOperationDTO, k: OperationKind) => kind.get(p.designOperationIds[0]!) === k
  const finishes = planOps.filter((p) => is(p, 'surfaceFinish'))
  const look = new Map(
    part.operations.map((o) => [o.id, o.kind === 'surfaceFinish' ? o.finish.kind : undefined]),
  )
  const looks = (p: PlanOperationDTO) => look.get(p.designOperationIds[0]!)
  const out = new Map<string, Set<string>>()
  if (finishes.length === 0) return out
  const approach = operationApproaches(planOps, part)
  const before = new Map(
    infos(planOps, part).map((x) => [x.op.id, [...x.deps, ...(freeing.get(x.op.id) ?? [])]]),
  )
  for (const f of finishes) {
    // what comes after the finish anyway, directly or not
    const after = new Set([f.id])
    for (let grew = true; grew;) {
      grew = false
      for (const [id, deps] of before)
        if (!after.has(id) && deps.some((d) => after.has(d))) {
          after.add(id)
          grew = true
        }
    }
    out.set(
      f.id,
      new Set(
        planOps
          .filter(
            (p) =>
              !after.has(p.id) &&
              approach.get(p.id) === approach.get(f.id) &&
              (!is(p, 'surfaceFinish') || (looks(f) === 'brushed' && looks(p) === 'perlage')) &&
              !is(p, 'mark'),
          )
          .map((p) => p.id),
      ),
    )
  }
  return out
}

/**
 * DF1273: a far edge (DF1271) is made by two cuts, its operation and the one from the other side it
 * opens into, so its chamfer also follows what is cut from the chamfer's own side: the facings,
 * pockets, drillings and blind profiles there. Which of them makes the edge only the solid knows.
 * Doc: docs/modes/edge-chamfers.md#fewest-setups-df1273
 */
function openingDependencies(
  planOps: readonly PlanOperationDTO[],
  part: Part,
): Map<string, string[]> {
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const operations = (p: PlanOperationDTO) =>
    p.designOperationIds.flatMap((id) => byId.get(id) ?? [])
  const far = planOps.filter((p) =>
    operations(p).some(
      (o) => o.kind === 'chamfer' && isBottomChamfer(o, byId.get(o.edgeOf), part.operations),
    ),
  )
  if (far.length === 0) return new Map()
  const direction = operationDirections(planOps, part)
  const opening = (o: Operation) =>
    o.kind === 'facing' ||
    o.kind === 'pocket' ||
    o.kind === 'drilling' ||
    (o.kind === 'profile' && o.depth.isSome())
  return new Map(
    far.map((p) => [
      p.id,
      planOps
        .filter((q) => direction.get(q.id) === direction.get(p.id) && operations(q).some(opening))
        .map((q) => q.id),
    ]),
  )
}

/** A cut this near a through Line's path (mm) can lower the edge of its groove: half a slot and the bevel. */
const GROOVE_MARGIN = 5
/** Places along a Line's path at which the cuts over it are looked for. */
const GROOVE_SAMPLES = 100

/**
 * DF1299: a through Line's one-sided chamfer is cut before its Line and names no other cut, but
 * the facings and pockets of its side that are designed before it and lie over its groove lower
 * its edge: it follows them, else the V-bit would go through their material.
 * Doc: docs/modes/edge-chamfers.md#grooves-along-their-edges
 */
function loweringDependencies(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  port: Region2dPort | undefined,
): Map<string, string[]> {
  const index = new Map(part.operations.map((o, i) => [o.id, i]))
  const operations = (p: PlanOperationDTO) =>
    p.designOperationIds.flatMap((id) => part.operations[index.get(id) ?? -1] ?? [])
  const direction = operationDirections(planOps, part)
  const out = new Map<string, string[]>()
  for (const p of planOps)
    for (const op of operations(p)) {
      if (op.kind !== 'chamfer' || op.edgeSide.isNone()) continue
      const line = part.operations[index.get(op.edgeOf) ?? -1]
      if (line?.kind !== 'line' || !isThroughLine(line)) continue
      const places = line.paths.flatMap(placesOn)
      const over = (o: Operation): boolean => {
        if (index.get(o.id)! > index.get(op.id)!) return false
        if (o.kind !== 'facing' && o.kind !== 'pocket') return false
        const box = o.kind === 'pocket' ? shapeBox(o.shape, part, port) : facedBox(o, part, port)
        return box !== undefined && places.some((q) => near(q, box, GROOVE_MARGIN))
      }
      const before = planOps
        .filter((q) => q !== p && direction.get(q.id) === direction.get(p.id))
        .filter((q) => operations(q).some(over))
      if (before.length > 0) out.set(p.id, [...(out.get(p.id) ?? []), ...before.map((q) => q.id)])
    }
  return out
}

/** Bounds of what a facing cuts, at least. */
function facedBox(
  op: Extract<Operation, { kind: 'facing' }>,
  part: Part,
  port: Region2dPort | undefined,
): Box | undefined {
  const { region } = op
  if (region?.kind === 'shape') return shapeBox(region.shape, part, port)
  // the face's size is not known here: a band from the right or back counts as the whole face
  const w = region?.width.canonical ?? 0
  return {
    min: [-Infinity, -Infinity],
    max: [region?.edge === 'left' ? w : Infinity, region?.edge === 'front' ? w : Infinity],
  }
}

/** Whether `p` lies in `b` or at most `by` mm beside it. */
const near = (p: Vec2, b: Box, by: number): boolean =>
  p[0] > b.min[0] - by && p[0] < b.max[0] + by && p[1] > b.min[1] - by && p[1] < b.max[1] + by

/** Places along an inline path of a Line (one a chamfer can bevel has no other). */
function placesOn(path: Line['paths'][number]): Vec2[] {
  const g = isInlinePath(path) ? inlineGeometry(path) : undefined
  if (g?.contour.kind !== 'path') return []
  return g.contour.path.elements.flatMap((e) =>
    Array.from({ length: GROOVE_SAMPLES + 1 }, (_, k): Vec2 => {
      const [x, y] = elementPointAt(e, k / GROOVE_SAMPLES).point
      return [x + g.center[0], y + g.center[1]]
    }),
  )
}

/**
 * Default machining order (plan-v0.4.md § Machining order v2) of whole plan operations, each with
 * its own tool: `fewestRuns` by `orderRules`. A plan whose passes are known orders those instead
 * (`defaultPassOrder`, pass-order.ts, DF984).
 */
export function defaultOrder(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  port?: Region2dPort,
  startTool?: string,
): PlanOperationDTO[] {
  const rules = orderRules(planOps, part, port)
  const at = new Map(planOps.map((p, i) => [p.id, i]))
  const steps = planOps.map((p): OrderStep => {
    const rule = rules.get(p.id)!
    return {
      tool: runKey(p),
      key: rule.key,
      deps: [...rule.deps].flatMap((d) => at.get(d) ?? []),
    }
  })
  return fewestRuns(steps, startTool).map((i) => planOps[i]!)
}

/**
 * The list with every `on` dependency satisfied, otherwise in its current order: a stable
 * topological order by list position (the dependency rule of `defaultOrder`), so a rebuild keeps
 * the user's order where it can and re-checks kept operations too.
 */
export function repairOrder(planOps: readonly PlanOperationDTO[], part: Part): PlanOperationDTO[] {
  const done = new Set<string>()
  const out: PlanOperationDTO[] = []
  let rest = infos(planOps, part)
  while (rest.length > 0) {
    const next = rest.find((x) => [...x.deps].every((d) => done.has(d))) ?? rest[0]!
    out.push(next.op)
    done.add(next.op.id)
    rest = rest.filter((x) => x !== next)
  }
  return out
}

/**
 * The list with each of `ids` that is a chamfer sharing its edge operation's tool moved up to
 * right after that operation (and after its other dependencies): rebuild placement for new or
 * re-resolved operations, once their tools are known (F7). Others keep their position; the list
 * must satisfy every dependency already (`repairOrder`), and moving up keeps that.
 */
export function keepWithEdge(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  ids: ReadonlySet<string>,
): PlanOperationDTO[] {
  const out = [...planOps]
  for (const x of infos(planOps, part)) {
    if (!ids.has(x.op.id) || x.follows === undefined) continue
    const from = out.indexOf(x.op)
    const at = Math.max(...[...x.deps].map((d) => out.findIndex((q) => q.id === d) + 1))
    if (at <= 0 || at >= from) continue
    out.splice(from, 1)
    out.splice(at, 0, x.op)
  }
  return out
}

/**
 * Rebuild placement of new plan operations once their tools are known (plan-v0.4.md § Machining
 * order v2): each of `ids`, in list order, moves to the position of its valid range that adds the
 * fewest tool changes (next to the operations already placed), the nearest to where it stood on
 * ties. The range: after its dependencies
 * (a freeing profile also after the operations it frees), before the operations depending on it
 * and before a freeing profile enclosing it; the freeing bounds only when they leave room (a
 * user's order that already cut the profile stays). The list must satisfy every dependency
 * already (`repairOrder`); the placement keeps that. `edges` (DF984): the tools an operation
 * already in the program starts and ends with, its own-tool passes counted (`operationEdgeTools`).
 */
export function placeByTool(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  ids: ReadonlySet<string>,
  port?: Region2dPort,
  edges?: ReadonlyMap<string, { readonly first: string; readonly last: string }>,
): PlanOperationDTO[] {
  const list = infos(planOps, part)
  const freeing = freeingDependencies(planOps, part, port)
  // DF1359: a surface finish keeps its place behind the cuts the same way
  for (const [id, cuts] of finishDependencies(planOps, part, port, freeing)) freeing.set(id, cuts)
  const out = [...planOps]
  const pending = new Set(planOps.filter((p) => ids.has(p.id)).map((p) => p.id))
  for (const x of list) {
    if (!ids.has(x.op.id)) continue
    const orig = out.indexOf(x.op)
    out.splice(orig, 1)
    const pos = (id: string) => out.findIndex((q) => q.id === id)
    const after = (ds: Iterable<string>) => Math.max(0, ...[...ds].map((d) => pos(d) + 1))
    let lo = after(x.deps)
    let hi = out.length
    for (const q of list)
      if (q.deps.has(x.op.id) && pos(q.op.id) >= 0) hi = Math.min(hi, pos(q.op.id))
    const softLo = Math.max(lo, after(freeing.get(x.op.id) ?? []))
    let softHi = hi
    for (const [profile, freed] of freeing) {
      const k = pos(profile)
      if (freed.has(x.op.id) && k >= softLo) softHi = Math.min(softHi, k)
    }
    if (softLo <= softHi) {
      lo = softLo
      hi = softHi
    }
    if (lo > hi) hi = lo
    pending.delete(x.op.id)
    const tool = runKey(x.op)
    // the neighbours it would cut between, not counting new operations still to be placed
    const neighbour = (k: number, step: 1 | -1): string | undefined => {
      for (let j = k; j >= 0 && j < out.length; j += step)
        if (!pending.has(out[j]!.id))
          return edges?.get(out[j]!.id)?.[step < 0 ? 'last' : 'first'] ?? runKey(out[j]!)
      return undefined
    }
    const cost = (k: number) => {
      const ta = neighbour(k - 1, -1)
      const tb = neighbour(k, 1)
      return (
        Number(ta !== undefined && ta !== tool) +
        Number(tb !== undefined && tb !== tool) -
        Number(ta !== undefined && tb !== undefined && ta !== tb)
      )
    }
    let best = Math.min(Math.max(orig, lo), hi)
    for (let k = lo; k <= hi; k++) {
      const c = cost(k)
      const b = cost(best)
      if (c < b || (c === b && Math.abs(k - orig) < Math.abs(best - orig))) best = k
    }
    out.splice(best, 0, x.op)
  }
  return out
}

/** Axis-aligned bounds of an operation's shape in its face frame (`[u, v]`, mm). */
interface Box {
  readonly min: Vec2
  readonly max: Vec2
}

/**
 * The bounds of a shape in its face frame: v0.1 rectangles and circles analytically; general
 * shapes (named, rotated) by their placed bounding box (v0.3 T3, with the 2D port; without it, or
 * when the shape does not place, none: the shape is skipped).
 */
function shapeBox(shape: Shape, part: Part, port: Region2dPort | undefined): Box | undefined {
  if (isGeneralShape(shape)) {
    if (port === undefined) return undefined
    const placed = placeShape(port, shape, part.shapes)
    if (placed.isErr()) return undefined
    const { centre, size } = placed.unwrap()
    return {
      min: [centre[0] - size[0] / 2, centre[1] - size[1] / 2],
      max: [centre[0] + size[0] / 2, centre[1] + size[1] / 2],
    }
  }
  const [cx, cy] = shapeCentre(shape)
  const [hu, hv] =
    shape.kind === 'circle'
      ? [shape.diameter.canonical / 2, shape.diameter.canonical / 2]
      : shape.kind === 'rectangle'
        ? [shape.length.canonical / 2, shape.width.canonical / 2]
        : [0, 0]
  return { min: [cx - hu, cy - hv], max: [cx + hu, cy + hv] }
}

/**
 * True if the point lies inside the shape: a circle by its radius, a rectangle (and since T3 a
 * general shape) by its bounding box; open bounds.
 */
function inside(shape: Shape, part: Part, port: Region2dPort | undefined, p: Vec2): boolean {
  if (shape.kind === 'circle') {
    const [cx, cy] = shapeCentre(shape)
    return Math.hypot(p[0] - cx, p[1] - cy) < shape.diameter.canonical / 2
  }
  const b = shapeBox(shape, part, port)
  return b !== undefined && p[0] > b.min[0] && p[0] < b.max[0] && p[1] > b.min[1] && p[1] < b.max[1]
}

/** Where an operation lies: a hole's centre, a shape's bounding-box centre (a chamfer: `frees`). */
function centerOf(op: Operation, part: Part, port: Region2dPort | undefined): Vec2 | undefined {
  if (op.kind === 'drilling') return [op.center[0].canonical, op.center[1].canonical]
  if (op.kind !== 'pocket' && op.kind !== 'profile' && op.kind !== 'surfaceFinish') return undefined
  // a whole face has no middle of its own: only the cut that releases the part frees it
  if (op.shape === undefined) return undefined
  const b = shapeBox(op.shape, part, port)
  return b === undefined ? undefined : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2]
}

type Profile = Extract<Operation, { kind: 'profile' }>
type Line = Extract<Operation, { kind: 'line' }>
/** A cut that frees material: a through profile, or (DF147 SL3) a through Line, a cut-off. */
type FreeingCut = Profile | Line

/**
 * A profile that cuts through the stock: any side without a depth (a step, DF53, is blind; a
 * roughing profile, DF122 R4, leaves a skin and frees nothing).
 */
export function isThroughProfile(op: Operation | undefined): op is Profile {
  return op?.kind === 'profile' && op.depth.isNone() && op.roughing !== true
}

/** DF1198: the bounds of a through Line all of whose paths are closed; none for any other Line. */
function loopBox(op: Line, part: Part, port: Region2dPort | undefined): Box | undefined {
  const boxes = op.paths.map((p) => {
    if (isInlinePath(p) || isOpenShape(p, part.shapes)) return undefined
    return shapeBox(p, part, port)
  })
  if (boxes.some((b) => b === undefined)) return undefined
  const all = boxes as Box[]
  return {
    min: [Math.min(...all.map((b) => b.min[0])), Math.min(...all.map((b) => b.min[1]))],
    max: [Math.max(...all.map((b) => b.max[0])), Math.max(...all.map((b) => b.max[1]))],
  }
}

/** Whether the middle of box `a` lies in box `b`, the larger. */
const within = (a: Box, b: Box): boolean => {
  const x = (a.min[0] + a.max[0]) / 2
  const y = (a.min[1] + a.max[1]) / 2
  return x > b.min[0] && x < b.max[0] && y > b.min[1] && y < b.max[1] && boxArea(a) < boxArea(b)
}

/** Whether `op`'s cut lies inside the closed paths of the through Line `line`. */
function inLoop(line: Line, op: Operation, part: Part, port: Region2dPort | undefined): boolean {
  const outer = loopBox(line, part, port)
  if (outer === undefined) return false
  if (isThroughLine(op)) {
    const own = loopBox(op, part, port)
    return own !== undefined && within(own, outer)
  }
  if (op.kind === 'pocket' || op.kind === 'profile') {
    const own = shapeBox(op.shape, part, port)
    return own !== undefined && within(own, outer)
  }
  const c = centerOf(op, part, port)
  return (
    c !== undefined &&
    c[0] > outer.min[0] &&
    c[0] < outer.max[0] &&
    c[1] > outer.min[1] &&
    c[1] < outer.max[1]
  )
}

const boxArea = (b: Box) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1])

/**
 * Whether a through profile frees `op` (plan-v0.4.md § Machining order v2): a facing always;
 * another profile when its centre lies inside and its bounding box is smaller; a chamfer when it
 * frees the chamfer's edge operation (DF200); any other operation when its centre lies inside
 * (the loose-piece test). A release profile (`release`, DF57) frees
 * every operation of its face direction except the other release profiles. The face direction is
 * the caller's.
 */
function frees(
  profile: FreeingCut,
  op: Operation,
  part: Part,
  port: Region2dPort | undefined,
  release: ReadonlySet<string> = new Set(),
): boolean {
  if (op.id === profile.id) return false
  // DF147 SL3: a cut-off frees both sides, so it comes after every other cut of its direction
  // but the other freeing cuts (engraved-patterns.md § Cutting the part out along a line); DF152:
  // its own one-sided chamfers too (the bevel lies on the kept side, cut before the slot).
  // DF1198: one along closed paths comes after the smaller freeing cuts inside it as well
  if (profile.kind === 'line')
    return (!isThroughProfile(op) && !isThroughLine(op)) || inLoop(profile, op, part, port)
  // a chamfer on the profile's own edge bevels the rim round it, not material inside it (X2)
  if (op.kind === 'chamfer' && op.edgeOf === profile.id) return false
  if (op.kind === 'facing') return true
  // DF57: the cut that releases the part comes after everything else of its setup
  if (release.has(profile.id) && !release.has(op.id)) return true
  // DF200: a chamfer lies on its edge, so it is inside a profile only where its edge is (a
  // chamfer on the outline round an opening is not inside the opening)
  if (op.kind === 'chamfer') {
    const edge = part.operations.find((o) => o.id === op.edgeOf)
    return edge !== undefined && edge.kind !== 'chamfer' && frees(profile, edge, part, port)
  }
  if (isThroughLine(op)) {
    const own = loopBox(op, part, port)
    const outer = shapeBox(profile.shape, part, port)
    return own !== undefined && outer !== undefined && within(own, outer)
  }
  const c = centerOf(op, part, port)
  if (c === undefined || !inside(profile.shape, part, port, c)) return false
  if (op.kind !== 'profile') return true
  const own = shapeBox(op.shape, part, port)
  const outer = shapeBox(profile.shape, part, port)
  return own !== undefined && outer !== undefined && boxArea(own) < boxArea(outer)
}

/**
 * The release profiles of the plan operations (plan-v0.4.md § Machining order v2, DF57): the
 * freeing cuts that no other freeing cut of their face direction frees, i.e. the outermost ones,
 * which separate the part from the stock (an outline, a cut-off; not a cutout inside it).
 */
export function releaseProfiles(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  port?: Region2dPort,
): Set<string> {
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const direction = operationDirections(planOps, part)
  const through = planOps.flatMap((p) =>
    freeingCuts(p, byId).map((profile) => ({ profile, direction: direction.get(p.id) })),
  )
  const out = new Set<string>()
  for (const t of through)
    if (
      !through.some((o) => o.direction === t.direction && frees(o.profile, t.profile, part, port))
    )
      out.add(t.profile.id)
  return out
}

/**
 * Onion skin: a profile cut only to its skin, whose skin the operation itself leaves (the machining
 * view's, or one freed by hand): it outlines the part but frees nothing.
 */
export const leavesSkin = (op: Operation | undefined): boolean =>
  op?.kind === 'profile' && op.skin !== undefined && !op.skin.pass

/** The freeing cuts of a plan operation: through profiles and (DF147 SL3) through Lines. */
function freeingCuts(p: PlanOperationDTO, byId: ReadonlyMap<string, Operation>): FreeingCut[] {
  return p.designOperationIds
    .map((d) => byId.get(d))
    .filter((o): o is FreeingCut => isThroughProfile(o) || isThroughLine(o))
}

/**
 * The freeing dependencies of the default order: for each plan operation holding a through
 * profile, the plan operations of its face direction it frees (`frees`), which come first. One
 * that would close a cycle with the `on`/edge dependencies (or an earlier freeing one) is dropped.
 */
export function freeingDependencies(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  port?: Region2dPort,
): Map<string, Set<string>> {
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const direction = operationDirections(planOps, part)
  const release = releaseProfiles(planOps, part, port)
  const graph = new Map(infos(planOps, part).map((x) => [x.op.id, new Set(x.deps)]))
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>()
    const stack = [from]
    while (stack.length > 0) {
      const id = stack.pop()!
      if (id === to) return true
      if (seen.has(id)) continue
      seen.add(id)
      stack.push(...(graph.get(id) ?? []))
    }
    return false
  }
  const out = new Map<string, Set<string>>()
  for (const p of planOps) {
    const profiles = freeingCuts(p, byId)
    if (profiles.length === 0) continue
    const freed = new Set<string>()
    for (const q of planOps) {
      if (q.id === p.id || direction.get(q.id) !== direction.get(p.id)) continue
      const inside = q.designOperationIds.some((d) => {
        const o = byId.get(d)
        return o !== undefined && profiles.some((f) => frees(f, o, part, port, release))
      })
      if (!inside || reaches(q.id, p.id)) continue
      freed.add(q.id)
      graph.get(p.id)?.add(q.id)
    }
    if (freed.size > 0) out.set(p.id, freed)
  }
  return out
}

/**
 * Order findings over the machining order of every setup: `plan.order` (error) when an operation
 * precedes one whose surface it starts from; `plan.loosePiece` (warning) when a through profile
 * comes before an operation of the same face direction it frees (`frees`: inside its shape, a
 * smaller profile too; positions are face-frame; general shapes by their placed bounding box,
 * with the 2D port only).
 */
export function orderFindings(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  port?: Region2dPort,
): PlanWarning[] {
  const out: PlanWarning[] = []
  const direction = operationDirections(planOps, part)
  const release = releaseProfiles(planOps, part, port)
  const position = new Map(planOps.map((p, i) => [p.id, i]))
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const list = infos(planOps, part)
  list.forEach((x, i) => {
    for (const d of x.deps)
      if (!x.rest.has(d) && (position.get(d) ?? -1) > i)
        out.push(
          x.edgeDeps.has(d)
            ? {
                code: 'plan.order',
                severity: 'error',
                message: `${x.op.id} chamfers the edge of ${d}, which comes later`,
                planOperationId: x.op.id,
                rule: 'edgeBefore',
                params: { dependsOn: d },
              }
            : {
                code: 'plan.order',
                severity: 'error',
                message: `${x.op.id} starts from a surface of ${d}, which comes later`,
                planOperationId: x.op.id,
                rule: 'onBefore',
                params: { dependsOn: d },
              },
        )
  })
  const none: ReadonlySet<string> = new Set()
  planOps.forEach((p, i) => {
    for (const profile of freeingCuts(p, byId).filter((x) => !leavesSkin(x))) {
      // only other skins come after a skin's cut: each frees a part of its own, so a later one
      // matters only inside it (docs/modes/onion-skin.md#plan)
      const releases = profile.kind === 'profile' && profile.skinOf !== undefined ? none : release
      for (const later of planOps.slice(i + 1)) {
        if (direction.get(later.id) !== direction.get(p.id)) continue
        for (const d of later.designOperationIds) {
          const o = byId.get(d)
          if (o !== undefined && frees(profile, o, part, port, releases)) {
            // DF147 SL3: after a cut-off both sides may move
            if (profile.kind === 'line' && loopBox(profile, part, port) === undefined) {
              out.push({
                code: 'plan.loosePiece',
                severity: 'warning',
                message: `${profile.id} cuts the stock in two before ${o.id}: both sides are held only by the workholding`,
                planOperationId: later.id,
                rule: 'cutOffFirst',
                params: { profile: profile.id, operation: o.id },
              })
              break
            }
            // inside it, or (DF57) anywhere after the cut that releases the part
            const inIt =
              profile.kind === 'line'
                ? inLoop(profile, o, part, port)
                : frees(profile, o, part, port)
            out.push({
              code: 'plan.loosePiece',
              severity: 'warning',
              message: inIt
                ? `${profile.id} is cut before ${o.id} inside it: the piece may be loose`
                : `${profile.id} releases the part before ${o.id}: the part is held only by its tabs`,
              planOperationId: later.id,
              rule: inIt ? 'profileFirst' : 'releaseFirst',
              params: { profile: profile.id, operation: o.id },
            })
            break
          }
        }
      }
    }
  })
  return out
}

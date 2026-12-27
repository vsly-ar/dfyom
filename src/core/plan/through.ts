/**
 * Through depths and material bands in the plan's own order (DF50, DF61): a through profile or
 * hole counts the material that facings and pockets of the opposite direction cleared under it in
 * an earlier setup of this plan (design reads the default setup order instead), and every facing,
 * pocket, profile and drilling the material earlier cuts left over its region (`materialBands`;
 * behind the region-stack flag read from the region stack, SM-7). The
 * toolpaths, the tool checks and `plan.operation.list`'s `throughDepth` take them from here.
 * The waste of each face (D4, `faceWaste`) for the plan's corner check comes from here too.
 * Doc: docs/modes/plan-v0.2.md#material-removed-by-earlier-setups,
 * docs/modes/plan-v0.2.md#material-left-for-later-cuts-df61,
 * docs/modes/design-llm-first.md#rule-as-built-d4-slice-lf3
 */
import { flooredPlanOperation } from './passes/floor-tool'
import { chamferRecess, toGeometryInput } from '../design/geometry-input'
import { alreadyCutOperations } from '../design/already-cut'
import { chamferEdgeKind, type Operation } from '../design/operation'
import { SurfaceTable } from '../design/surfaces'
import { spotWalls } from '../design/spot'
import type { ChamferRecess } from '../geometry/chamfer-recess'
import type { Region2dPort } from '../geometry/2d/port'
import { keepable, keepUnlessTrapped, trapCount } from '../geometry/2d/traps'
import type { Direction } from '../geometry/face'
import { isWallChamfer, type OperationGeometry, type PartGeometryInput } from '../geometry/model'
import type { RegionLayer } from '../geometry/region-stack'
import { truthStackSource, type TruthBefore } from '../stock/region-stack'
import { faceWaste, type FaceWaste } from '../geometry/waste'
import {
  beforeStaying,
  clearsOf,
  materialBands,
  skinsGone,
  tabLifts,
  tabsGone,
  throughDepths,
  withThroughDepths,
  type TabLift,
  type TabsGone,
  type MaterialCover,
} from '../geometry/through-depth'
import { asCutRemovals, asCutTops, asCutUnplaced } from './as-cut'
import { plannedCutter } from './line-tools'
import { regionStackFlag } from './flags'
import type { LoadedPlan } from './plan'
import { withoutHolding } from './unheld'
import type { ChamferRecesses } from './strategy'
import type { EarlierCuts } from '../toolpath/requests/waste'
import { tipRoomsOf, type TipRooms } from './tip-room'

/** Tabs another setup cuts away, and the setups (indices) in which that lets them go. */
export interface PlanTabsGone extends TabsGone {
  readonly setups: readonly number[]
}

interface Derived {
  /** The part's operations in their face frames, by id (`planGeometry`). */
  readonly geometry: ReadonlyMap<string, OperationGeometry>
  readonly through: ReadonlyMap<string, number>
  /** DF953: how far the bottom at a profile's tabs lies above its through depth (`planTabLifts`). */
  readonly lifts: ReadonlyMap<string, TabLift>
  /** DF964: what is left at the skins that have no room (`planSkinsGone`). */
  readonly skinsGone: ReadonlyMap<string, number>
  /** DF971: the tabs another setup cuts away (`planTabsGone`). */
  readonly tabsGone: ReadonlyMap<string, PlanTabsGone>
  readonly bands: ReadonlyMap<string, MaterialCover>
  readonly waste: (direction: Direction) => FaceWaste | undefined
  readonly recesses: ChamferRecesses
  /** DF886: the chamfers' tip rooms (`planTipRooms`). */
  readonly tipRooms: TipRooms
  /** DF970: what earlier runs cut in another version (`planEarlierCuts`). */
  readonly earlierCuts: EarlierCuts
  /** DF998: the profiles cut after an operation (`planProfilesAfter`). */
  readonly profilesAfter: (id: string) => readonly string[]
  /** FP1: what is cleared from its own side before an operation (`planClearings`). */
  readonly clearings: (id: string) => readonly RegionLayer[]
}

const memo = new WeakMap<LoadedPlan, Map<Region2dPort | undefined, Derived>>()

const earlier =
  (of: ReadonlyMap<string, number>) =>
  (a: { readonly id: string }, b: { readonly id: string }): boolean => {
    const ia = of.get(a.id)
    const ib = of.get(b.id)
    return ia !== undefined && ib !== undefined && ia < ib
  }

/**
 * `compute`'s value from its first read on, for one plan record; one made through a 2D-library trap
 * is not kept (DF631): the next read makes it again.
 */
function lazily<T extends object>(port: Region2dPort | undefined, compute: () => T): () => T {
  let made: T | undefined
  return () => made ?? keepUnlessTrapped(port, compute, (v) => (made = v))
}

/** The truth before a design operation (SM-7), split as `TruthBefore`; undefined: none. */
export type PlanTruth = (designOperationId: string) => TruthBefore | undefined

/**
 * DF691: `plan` with the cuts of `absent` (design operation ids) not made: the bands then count
 * only the others'. Its own entry in the memo.
 */
export const withoutCuts = (plan: LoadedPlan, absent: ReadonlySet<string>): LoadedPlan => {
  const out = { ...plan }
  notCut.set(out, absent)
  whole.set(out, wholePlan(plan))
  return out
}
const whole = new WeakMap<LoadedPlan, LoadedPlan>()

/** The plan a `withoutCuts` view was made of; any other plan is itself. */
export const wholePlan = (plan: LoadedPlan): LoadedPlan => whole.get(plan) ?? plan

const notCut = new WeakMap<LoadedPlan, ReadonlySet<string>>()

function derived(held: LoadedPlan, port: Region2dPort | undefined, truth?: TruthStack): Derived {
  // DF1260: nothing here depends on the workholding; a view without cuts is its own
  const plan = truth === undefined && !notCut.has(held) ? withoutHolding(held) : held
  let byPort = memo.get(plan)
  if (byPort === undefined) memo.set(plan, (byPort = new Map()))
  let out = truth === undefined ? byPort.get(port) : undefined
  if (out === undefined) {
    const before = trapCount(port)
    // the setup of every design operation, and its plan operation's place in the machining order
    // (the setups in order, each in its order)
    const setupOf = new Map<string, number>()
    const indexOf = new Map<string, number>()
    const floorAt = new Map<string, number>()
    let index = 0
    plan.setups.forEach((s, i) => {
      for (const op of s.operations) {
        for (const id of op.designOperationIds) {
          // FP1: a floor pass of its own tool takes only what its facing left
          if (flooredPlanOperation(op.id) !== undefined) {
            floorAt.set(id, index)
            continue
          }
          // without a place it is before nothing
          if (notCut.get(plan)?.has(id) === true) continue
          setupOf.set(id, i)
          indexOf.set(id, index)
        }
        index++
      }
    })
    const none: Derived = {
      geometry: new Map(),
      through: new Map(),
      lifts: new Map(),
      skinsGone: new Map(),
      tabsGone: new Map(),
      bands: new Map(),
      waste: () => undefined,
      recesses: new Map(),
      tipRooms: new Map(),
      earlierCuts: { cuts: [], unknown: true },
      profilesAfter: () => [],
      clearings: () => [],
    }
    out = toGeometryInput(plan.part, plan.stock, port).mapOr(none, (input): Derived => {
      const wastes = new Map<Direction, FaceWaste | undefined>()
      // DF135 C4: recut units' as-cut operations, hidden removals just before their first plan
      // operation (docs/modes/cut-state.md#cutting-only-the-difference-c4)
      const removals = asCutRemovals(plan, port)
      for (const r of removals) {
        indexOf.set(r.geometry.id, r.index - 0.5)
        setupOf.set(r.geometry.id, r.setup)
      }
      const ops = [...input.operations, ...removals.map((r) => r.geometry)]
      const asCut = new Set(removals.map((r) => r.geometry.id))
      const visible = <T>(m: Map<string, T>): Map<string, T> => {
        for (const id of asCut) m.delete(id)
        return m
      }
      // SM-7: behind the flag the bands read the region stack (with a truth: its contours too)
      const stack =
        !regionStackFlag.bands || port === undefined
          ? undefined
          : truth === undefined
            ? () => undefined
            : truthStackSource({
                port,
                stock: input.stock,
                truth: (op) => truth.before(op.id.replace(/#asCut\d*$/, '')),
                ...(truth.refuted === undefined ? {} : { refuted: truth.refuted }),
              })
      const before = earlier(setupOf)
      // each value when it is first read (PF7): choosing a tool for each of 200 operations, a new
      // record every time, reads the through depths only, and the bands take a hundred times longer
      const through = lazily(port, () =>
        visible(throughDepths(ops, input.stock, port, before, asCut)),
      )
      // DF964, DF971: tabs, and a skin no skin pass of the plan cuts, stay through every setup
      const cutSkins = new Set(
        plan.part.operations.flatMap((o) =>
          o.kind === 'profile' && o.skinOf !== undefined ? [o.skinOf] : [],
        ),
      )
      // DF971: what is already cut went before anything that is not, wherever its setup stands
      const cut = alreadyCutOperations(plan.dto.design.part)
      const cutFirst = (a: { id: string }, b: { id: string }) =>
        cut.has(a.id) &&
        !cut.has(b.id) &&
        setupOf.has(a.id) &&
        setupOf.get(a.id) !== setupOf.get(b.id)
      const stayingBefore = beforeStaying(
        (a, b) => before(a, b) || cutFirst(a, b),
        (op) => op.kind === 'profile' && (op.skin === undefined || !cutSkins.has(op.id)),
        (a, b) => setupOf.has(a.id) && setupOf.has(b.id),
      )
      const lifts = lazily(port, () =>
        visible(tabLifts(ops, input.stock, port, through(), stayingBefore, asCut)),
      )
      // DF964: a skin's top in this plan's setup order, as its toolpath leaves it
      const planned = lazily(port, () => withThroughDepths(input.operations, through(), lifts()))
      const cuts = lazily(port, () => [...planned(), ...removals.map((r) => r.geometry)])
      const bands = lazily(port, () => {
        const made = visible(
          materialBands(
            cuts(),
            input.stock,
            port,
            earlier(indexOf),
            earlier(setupOf),
            asCut,
            stack,
          ),
        )
        // C4 follow-up: a recut Line or chamfer starts on what its as-cut twin left (bands have no
        // Lines or chamfers otherwise)
        for (const [id, top] of asCutTops(input.operations, removals, (line) =>
          plannedCutter(plan.dto, line),
        ))
          made.set(id, top)
        return made
      })
      const gone = lazily(
        port,
        () =>
          new Map(
            [
              ...visible(
                tabsGone(ops, input.stock, port, through(), lifts(), stayingBefore, asCut),
              ),
            ].map(([id, g]) => {
              const own = setupOf.get(id) ?? 0
              // the setup each clearing lets the tab go in: the later of the two
              const at = (by: string) => (cut.has(by) ? own : Math.max(own, setupOf.get(by) ?? own))
              return [id, { ...g, setups: [...new Set(g.by.map(at))] }]
            }),
          ),
      )
      const skins = lazily(port, () =>
        visible(skinsGone(ops, input.stock, port, stayingBefore, asCut)),
      )
      // the slots as the plan cuts them: their tabs stand on what earlier setups left (DF1128)
      const recesses = lazily(port, () =>
        recessesOf(plan, { ...input, operations: planned() }, port, earlier(indexOf)),
      )
      const tipRooms = lazily(port, () =>
        tipRoomsOf(
          plan.part,
          plan.stock,
          { ...input, operations: planned() },
          earlier(indexOf),
          port,
          lifts(),
        ),
      )
      return {
        geometry: new Map(input.operations.map((o) => [o.id, o])),
        get through() {
          return through()
        },
        get lifts() {
          return lifts()
        },
        earlierCuts: {
          cuts: removals.map((r) => r.geometry),
          unknown: asCutUnplaced(plan, removals),
        },
        clearings: (id) => {
          const op = cuts().find((o) => o.id === id)
          if (op === undefined) return []
          const d = op.direction ?? '+z'
          // FP1: a floor pass of its own tool may come later than its facing
          const at = floorAt.get(id)
          return clearsOf(
            cuts(),
            d,
            d,
            op,
            input.stock,
            port,
            earlier(at === undefined ? indexOf : new Map([...indexOf, [id, at]])),
            earlier(setupOf),
            asCut,
          )
        },
        profilesAfter: (id) =>
          input.operations.flatMap((o) =>
            o.kind === 'profile' && setupOf.has(id) && before({ id }, o) && !cutFirst(o, { id })
              ? [o.id]
              : [],
          ),
        get tabsGone() {
          return gone()
        },
        get skinsGone() {
          return skins()
        },
        // openings count from the next setup on (the slug may still sit in its slot in its own)
        get bands() {
          return bands()
        },
        get recesses() {
          return recesses()
        },
        get tipRooms() {
          return tipRooms()
        },
        waste: (d) =>
          wastes.has(d)
            ? wastes.get(d)
            : keepUnlessTrapped(
                port,
                () => faceWaste(input.operations, d, input.stock, port),
                (w) => wastes.set(d, w),
              ),
      }
    })
    // DF631: never a value made through a 2D-library trap
    if (truth === undefined && keepable(port, before)) byPort.set(port, out)
  }
  return out
}

/**
 * The walls around every chamfer and spot: what the operations before it in the design left, of them
 * only those the plan machines `before` it; a groove as wide as the plan's tool on its Line.
 */
function recessesOf(
  plan: LoadedPlan,
  input: PartGeometryInput,
  port: Region2dPort | undefined,
  before: (a: { readonly id: string }, b: { readonly id: string }) => boolean,
): ChamferRecesses {
  const ops = plan.part.operations
  const out = new Map<string, ChamferRecess>()
  input.operations.forEach((g, i) => {
    const op = ops.find((o) => o.id === g.id)
    // DF1294: a spot's V-bit passes the same walls
    const beside = spotWalls(g, input.operations.slice(0, i), input.stock, (id) =>
      before({ id }, g),
    )
    if (beside !== undefined) out.set(g.id, beside)
    if (g.kind !== 'chamfer' || op === undefined) return
    const slot = isWallChamfer(g) ? wallSlot(plan, op) : undefined
    const placed =
      isWallChamfer(g) && slot !== undefined
        ? { ...g, wall: { ...g.wall, halfWidth: slot / 2 } }
        : g
    const recess = chamferRecess(
      placed,
      op,
      ops,
      input.operations.slice(0, i),
      input.stock,
      port,
      (id) => before({ id }, g),
    )
    if (recess !== undefined) out.set(g.id, recess)
  })
  return out
}

/** The width of the groove a one-sided chamfer bevels: its Line's tool Ø in this plan (mm). */
export function wallSlot(plan: LoadedPlan, op: Operation | undefined): number | undefined {
  if (op?.kind !== 'chamfer') return undefined
  const edge = plan.part.operations.find((o) => o.id === op.edgeOf)
  // a Line's groove is as wide as its tool (a profile `on`'s is its slot width)
  if (edge?.kind !== 'line' || chamferEdgeKind(edge) !== 'wall') return undefined
  const cut = plan.setups
    .flatMap((s) => s.operations)
    .find((p) => p.designOperationIds.includes(edge.id))
  return cut?.tool === undefined ? undefined : plan.tools.get(cut.tool)?.diameter.canonical
}

/** A truth for the region stack (SM-7) and who hears of the claims it refutes. */
export interface TruthStack {
  readonly before: PlanTruth
  readonly refuted?: (op: OperationGeometry, claim: string) => void
}

/**
 * The waste of the part's face of `direction` (D4, `faceWaste`): the offcut and frame of its
 * through profiles; undefined when nothing is waste there.
 */
export function planFaceWaste(
  plan: LoadedPlan,
  direction: Direction,
  port?: Region2dPort,
): FaceWaste | undefined {
  return derived(plan, port).waste(direction)
}

/**
 * Through depth (mm) by design operation id of every through profile, hole or pocket that an
 * earlier setup of the plan cleared material under; the others cut the stock extent. Without the
 * 2D port only facings count (pockets need region booleans).
 */
export function planThroughDepths(
  plan: LoadedPlan,
  port?: Region2dPort,
): ReadonlyMap<string, number> {
  return derived(plan, port).through
}

/**
 * DF953: how far (mm) the bottom at the tabs of a through profile lies above the level its slot is
 * cut to, by design operation id (`tabLifts`, in the plan's setup order): its tabs end that much
 * higher, so they are as thick as entered. A skinned profile's: its skin's lift (DF964). Not
 * listed = 0.
 */
export function planTabLifts(plan: LoadedPlan, port?: Region2dPort): ReadonlyMap<string, TabLift> {
  return derived(plan, port).lifts
}

/** DF970: what runs cut before of the plan's recut units, as their hidden as-cut removals. */
export function planEarlierCuts(plan: LoadedPlan, port?: Region2dPort): EarlierCuts {
  return derived(plan, port).earlierCuts
}

/**
 * DF998: the profiles the plan cuts in a later setup than operation `id` (an already cut one went
 * before whatever is not, DF971).
 */
export function planProfilesAfter(
  plan: LoadedPlan,
  id: string,
  port?: Region2dPort,
): readonly string[] {
  return derived(plan, port).profilesAfter(id)
}

/**
 * FP1: what the plan's earlier cuts clear on the face of operation `id`, in its face frame, as
 * layers of the region stack (`stackRegion`).
 */
export function planClearings(
  plan: LoadedPlan,
  id: string,
  port?: Region2dPort,
): readonly RegionLayer[] {
  return derived(plan, port).clearings(id)
}

/**
 * The part's operations in their face frames by design operation id; empty when the part has named
 * or general shapes and there is no 2D port.
 */
export function planGeometry(
  plan: LoadedPlan,
  port?: Region2dPort,
): ReadonlyMap<string, OperationGeometry> {
  return derived(plan, port).geometry
}

/**
 * DF964: the material left (mm) at every onion skin that has no room, by design operation id
 * (`skinsGone`, in the plan's setups): its profile cuts through there.
 */
export function planSkinsGone(plan: LoadedPlan, port?: Region2dPort): ReadonlyMap<string, number> {
  return derived(plan, port).skinsGone
}

/** DF971: the tabs another setup cuts away, by design operation id (`tabsGone`). */
export function planTabsGone(
  plan: LoadedPlan,
  port?: Region2dPort,
): ReadonlyMap<string, PlanTabsGone> {
  return derived(plan, port).tabsGone
}

/**
 * DF679: the walls around the part's chamfers (`chamferWalls`) in the plan's own order (DF709): a
 * cut has taken a wall only when it is machined before the chamfer. The plan's depths, its checks and
 * the generators (`PlanOperationInput.recesses`) read them from here. A part with named or general
 * shapes needs the 2D port.
 */
export function planRecesses(plan: LoadedPlan, port?: Region2dPort): ChamferRecesses {
  return derived(plan, port).recesses
}

/**
 * DF886: what the cuts before each chamfer in this plan's order leave its V-bit's point below the
 * bevel (`tipRoomsOf`); empty without the geometry (no tip offset then).
 */
export function planTipRooms(plan: LoadedPlan, port?: Region2dPort): TipRooms {
  return derived(plan, port).tipRooms
}

/**
 * The material band (DF61) by design operation id of every facing, pocket, profile and drilling
 * whose whole region earlier cuts of the plan (machining order) cleared above or below it, with a
 * pocket's partial coverage.
 */
export function planMaterialBands(
  plan: LoadedPlan,
  port?: Region2dPort,
  truth?: TruthStack,
): ReadonlyMap<string, MaterialCover> {
  return derived(plan, port, regionStackFlag.bands ? truth : undefined).bands
}

/**
 * The material a through profile or (patterns P4) a through pocket cuts below its stock face (mm;
 * DF23, DF50): its through depth in this plan, else the stock thickness (a through pocket: its
 * floor below the stock face, the material below its `on`). Null for a blind cut or another kind.
 */
export function planThroughDepth(
  plan: LoadedPlan,
  ops: readonly Operation[],
  port?: Region2dPort,
): number | null {
  const op = ops[0]
  if (op === undefined) return null
  const profiles = ops.every((o) => o.kind === 'profile' && o.depth.isNone())
  const pockets = ops.every((o) => o.kind === 'pocket' && o.through === true)
  if (!profiles && !pockets) return null
  // a plan operation machines one profile or pocket; the depth as the checks count it
  const known = planThroughDepths(plan, port).get(op.id)
  if (known !== undefined) return known
  if (op.kind !== 'pocket') return plan.stock.thickness.canonical
  const floor = SurfaceTable.of(plan.part.operations, plan.stock).get(`${op.id}.floor`)
  return floor.mapOr(plan.stock.thickness.canonical, (e) => -e.faceZ.toNumber() + 0)
}

/**
 * DF246: the depth below the stock face (mm) from which a recut pocket's clearing re-clears what
 * the run already cut: its band's top when a recut unit's as-cut removal cleared the whole region
 * (`airDown`), else its partial coverage's level when an as-cut removal is part of it (the
 * earlier run's floor less the rework margin, or the floor of the new pocket when that is
 * shallower). Null for every other operation. Plan's Clearing pass shows it ("Rework").
 * Doc: docs/modes/cut-state.md#rework-margin-df246
 */
export function planRework(
  plan: LoadedPlan,
  ops: readonly Operation[],
  port?: Region2dPort,
): number | null {
  const bands = planMaterialBands(plan, port)
  let out: number | null = null
  for (const op of ops) {
    if (op.kind !== 'pocket') continue
    const b = bands.get(op.id)
    const z =
      b?.airDown === true && b.top !== undefined
        ? b.top
        : b?.partial?.asCut === true
          ? b.partial.level
          : undefined
    if (z !== undefined) out = Math.max(out ?? -Infinity, -z + 0)
  }
  return out
}

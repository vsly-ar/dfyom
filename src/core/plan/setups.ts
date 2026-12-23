/**
 * Several setups (v0.2): one setup per approach direction, the default setup order, split /
 * merge / move, and the checks across setups. Pure functions over plan DTOs.
 * Doc: docs/modes/plan-v0.2.md#setups-from-face-directions
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import type { IdGenerator } from '../commands/context'
import type { Part } from '../design/operation'
import { DIRECTION, DIRECTION_LABEL, SETUP_ORDER, type Direction } from '../geometry/face'
import type { Region2dPort } from '../geometry/2d/port'
import type { Stock } from '../library/stock'
import type { PlanWarning } from './checks'
import { ALIGNMENT_POINTS_MAX } from './alignment.dto'
import {
  defaultOrder,
  edgeDependencies,
  onDependencies,
  operationApproaches,
  leavesSkin,
  orderFindings,
} from './order'
import type { UserPlane } from '../design/plane'
import type { LengthDTO, PlanDTO, PlanOperationDTO, SetupDTO, SetupRotation } from './plan.dto'
import { skinnedPlanOperation } from './passes/skin'
import { holdsOnSurface } from './workholding/items'

/** Default setup order (decision 3), defined with the face model (design reads it too, DF50). */
export { SETUP_ORDER }

export const setupDirection = (s: Pick<SetupDTO, 'direction'>): Direction => s.direction ?? '+z'
export const setupRotation = (s: Pick<SetupDTO, 'rotation'>): SetupRotation => s.rotation ?? 0
/**
 * A setup's approach (SM-10c): its user plane's id for a tilted setup, else its direction; plan
 * operations go to setups of their approach (`operationApproaches`).
 */
export const setupApproach = (s: Pick<SetupDTO, 'direction' | 'plane'>): string =>
  s.plane ?? setupDirection(s)

/** "Top", "Bottom", …; a further setup of one direction "Top 2", "Top 3". */
export function defaultSetupName(direction: Direction, setups: readonly SetupDTO[]): string {
  const label = DIRECTION_LABEL[direction]
  const base = label.charAt(0).toUpperCase() + label.slice(1)
  const names = new Set(setups.map((s) => s.name))
  if (!names.has(base)) return base
  let n = 2
  while (names.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

/** A new setup record; `direction` is left out for `+z` (as v0.1 records). */
export function newSetup(
  id: string,
  direction: Direction,
  heights: Pick<SetupDTO, 'clearanceHeight' | 'retractHeight'>,
  setups: readonly SetupDTO[],
  name?: string,
  plane?: Pick<UserPlane, 'id' | 'name'>,
): SetupDTO {
  return {
    id,
    name: name ?? (plane === undefined ? defaultSetupName(direction, setups) : plane.name),
    ...(direction === '+z' ? {} : { direction }),
    ...(plane === undefined ? {} : { plane: plane.id }),
    workOffset: 'G54',
    clearanceHeight: { ...heights.clearanceHeight },
    retractHeight: { ...heights.retractHeight },
    operations: [],
    passes: [],
  }
}

/** Index at which a new setup of `direction` goes: before the first setup ranked later. */
export function defaultSetupIndex(setups: readonly SetupDTO[], direction: Direction): number {
  const rank = SETUP_ORDER.indexOf(direction)
  const at = setups.findIndex((s) => SETUP_ORDER.indexOf(setupDirection(s)) > rank)
  return at < 0 ? setups.length : at
}

type Make = (direction: Direction, setups: readonly SetupDTO[], plane?: UserPlane) => SetupDTO

/**
 * Setups of `plan.create`: one per direction in use, in the default setup order, each in the
 * default machining order (`port`: general shapes in the freeing test), a setup after the first
 * preferring the last tool of the one before (DF65). No operations: one `+z` setup. `deepens`:
 * whether a through cut goes deeper with the directions in this order than in the default one
 * (DF1273, `fewestSetupsOrder`; absent = never).
 */
export function deriveSetups(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  make: Make,
  port?: Region2dPort,
  deepens?: (order: readonly Direction[]) => boolean,
): SetupDTO[] {
  const dir = operationApproaches(planOps, part)
  const cross = crossSetupDependencies(planOps, part, dir)
  const setups = axisSetups(
    fewestSetupsOrder(planOps, part, dir, cross, deepens),
    planOps,
    dir,
    cross,
    make,
    (ops, tool) => defaultOrder(ops, part, port, tool),
  )
  // SM-10c: a tilted setup per user plane in use, after the axis setups (a re-fixture on the
  // angle fixture), in plane order
  for (const plane of part.planes ?? []) {
    const ops = planOps.filter((p) => dir.get(p.id) === plane.id)
    if (ops.length === 0) continue
    const s = make(plane.face, setups, plane)
    s.operations = defaultOrder(ops, part, port, setups.at(-1)?.operations.at(-1)?.tool)
    setups.push(s)
  }
  if (setups.length === 0) setups.push(make('+z', setups))
  return setups
}

/** The setups of the axis directions, taken in `order`; `sort` orders the operations of one. */
function axisSetups(
  order: readonly Direction[],
  planOps: readonly PlanOperationDTO[],
  dir: ReadonlyMap<string, string>,
  cross: ReadonlyMap<string, readonly string[]>,
  make: Make,
  sort: (ops: readonly PlanOperationDTO[], startTool: string | undefined) => PlanOperationDTO[],
): SetupDTO[] {
  const setups: SetupDTO[] = []
  for (const d of order) {
    const ops = planOps.filter((p) => dir.get(p.id) === d && !cross.has(p.id))
    if (ops.length === 0) continue
    const s = make(d, setups)
    // DF65: start with the tool still in the spindle when that costs no tool run
    s.operations = sort(ops, setups.at(-1)?.operations.at(-1)?.tool)
    setups.push(s)
  }
  // E4b: an operation that needs one of another direction (a bottom chamfer's through profile)
  // goes to a setup of its direction after it: "Bottom 2" after the top when the bottom was
  // faced first, the flip back to the bottom. DF813: a setup of its direction that already comes
  // later takes it (ordered again with its own operations); a new one only when there is none
  for (const d of order) {
    const ops = planOps.filter((p) => dir.get(p.id) === d && cross.has(p.id))
    if (ops.length === 0) continue
    const deps = new Set(ops.flatMap((p) => cross.get(p.id) ?? []))
    const after = setups.findLastIndex((s) => s.operations.some((q) => deps.has(q.id)))
    const later = setups.findLastIndex(
      (s, i) => i > after && s.plane === undefined && setupDirection(s) === d,
    )
    if (later >= 0) {
      const s = setups[later]!
      const tool = setups[later - 1]?.operations.at(-1)?.tool
      s.operations = sort([...s.operations, ...ops], tool)
      continue
    }
    const s = make(d, setups)
    const tool = setups[after]?.operations.at(-1)?.tool
    s.operations = sort(ops, tool)
    setups.splice(after + 1, 0, s)
  }
  return setups
}

/**
 * DF1273: the order of the directions that needs the fewest setups. The default order, unless it
 * splits a direction in two (the bottom first, then again for a chamfer on an edge the top makes)
 * and taking that direction after the ones it waits for saves the second setup. Something can hold
 * the direction in its place: a facing there (the datum the others stand on), a through cut that
 * would go deeper without what it clears first (`deepens`; its tool was chosen for less), or a
 * cut-out that would come before more than its bevels: they would be milled on its tabs or skin.
 * Doc: docs/modes/edge-chamfers.md#fewest-setups-df1273
 */
function fewestSetupsOrder(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  dir: ReadonlyMap<string, string>,
  cross: ReadonlyMap<string, readonly string[]>,
  deepens: (order: readonly Direction[]) => boolean = () => false,
): readonly Direction[] {
  if (cross.size === 0) return SETUP_ORDER
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const has = (p: PlanOperationDTO, test: (o: Part['operations'][number]) => boolean) =>
    p.designOperationIds.some((id) => {
      const o = byId.get(id)
      return o !== undefined && test(o)
    })
  const count = (order: readonly Direction[]): number =>
    axisSetups(
      order,
      planOps,
      dir,
      cross,
      (d) => newSetup('-', d, NO_HEIGHTS, [], '-'),
      (ops) => [...ops],
    ).length
  let best = SETUP_ORDER
  let least = count(best)
  for (const d of SETUP_ORDER) {
    const own = planOps.filter((p) => dir.get(p.id) === d)
    const waits = own.flatMap((p) => cross.get(p.id) ?? [])
    if (waits.length === 0) continue
    if (own.some((p) => has(p, (o) => o.kind === 'facing'))) continue
    const others = best.filter((x) => x !== d)
    const last = Math.max(...waits.map((q) => others.findIndex((x) => x === dir.get(q))))
    const order = [...others.slice(0, last + 1), d, ...others.slice(last + 1)]
    // what would now come before this direction; a mark removes nothing a tab has to hold against
    const first = others.slice(best.indexOf(d), last + 1)
    const cutOut = planOps.some(
      (p) =>
        first.some((x) => x === dir.get(p.id)) &&
        has(p, (o) => isThroughProfile(o) || leavesSkin(o)),
    )
    if (cutOut && own.some((p) => !cross.has(p.id) && has(p, (o) => o.kind !== 'mark'))) continue
    const n = count(order)
    if (n >= least || deepens(order)) continue
    best = order
    least = n
  }
  return best
}

const ZERO: LengthDTO = {
  kind: 'length',
  source: '0 mm',
  defaultUnit: 'mm',
  exact: { num: '0', den: '1' },
}
/** Setups that are only counted have no heights. */
const NO_HEIGHTS = { clearanceHeight: ZERO, retractHeight: ZERO }

/**
 * Plan operations that depend on a plan operation of another face direction (E4b: a bottom
 * chamfer on a through profile cut from the top), with those plan operations' ids.
 */
export function crossSetupDependencies(
  planOps: readonly PlanOperationDTO[],
  part: Part,
  dir: ReadonlyMap<string, string> = operationApproaches(planOps, part),
): Map<string, string[]> {
  const owner = new Map<string, string>()
  for (const p of planOps) for (const d of p.designOperationIds) owner.set(d, p.id)
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const out = new Map<string, string[]>()
  for (const p of planOps) {
    const deps = p.designOperationIds.flatMap((id) => {
      const o = byId.get(id)
      return o === undefined ? [] : [...onDependencies(o), ...edgeDependencies(o)]
    })
    const other = [
      ...new Set(
        deps.flatMap((d) => owner.get(d) ?? []).filter((q) => dir.get(q) !== dir.get(p.id)),
      ),
    ]
    if (other.length > 0) out.set(p.id, other)
  }
  return out
}

/** Every plan operation in machining order: the setups in order, each in its order. */
export const allOperations = (setups: readonly SetupDTO[]): PlanOperationDTO[] =>
  setups.flatMap((s) => s.operations)

export function unknownSetup(setupId: string, path: string, where: string): AppResult<never> {
  return fail('input.malformed', `setup ${setupId} does not exist`, {
    issues: [{ path: [path], rule: 'unknownSetup', message: 'no such setup' }],
    where,
  })
}

/**
 * The setup a per-setup command works on (`plan.export`, `run.job.start`, task E2): `setupId`, or
 * the only setup when it is left out. A plan with several setups needs it (`plan.setup`, rule
 * `setupRequired`: one program per setup, never one across a re-fixture); an unknown id fails
 * with `input.malformed` (`unknownSetup`). `next` is the setup after it in machining order.
 * Doc: docs/modes/plan-v0.2.md#implementation-task-e2
 */
export function chooseSetup(
  setups: readonly SetupDTO[],
  setupId: string | undefined,
  where: string,
): AppResult<{ readonly setup: SetupDTO; readonly next: SetupDTO | undefined }> {
  if (setupId === undefined) {
    if (setups.length > 1)
      return fail('plan.setup', `the plan has ${setups.length} setups; name one with setupId`, {
        issues: [
          {
            path: ['setupId'],
            rule: 'setupRequired',
            message: 'one program per setup: name the setup',
            params: { setupIds: setups.map((s) => s.id) },
          },
        ],
        where,
      })
    const only = setups[0]
    // a plan always has a setup (v0.1 invariant; a rebuild keeps one)
    if (only === undefined) return fail('internal.unexpected', 'plan without a setup', { where })
    return Ok({ setup: only, next: undefined })
  }
  const index = setups.findIndex((s) => s.id === setupId)
  if (index < 0) return unknownSetup(setupId, 'setupId', where)
  return Ok({ setup: setups[index]!, next: setups[index + 1] })
}

/** `plan.setup`: setups of different directions (or user planes, SM-10c) cannot share one setup. */
export function directionMismatch(
  a: string,
  b: string,
  path: string,
  where: string,
): AppResult<never> {
  return fail(
    'plan.setup',
    `a ${a} and a ${b} setup cannot be joined: one approach direction per setup`,
    {
      issues: [
        {
          path: [path],
          rule: 'sameDirection',
          message: 'not the same direction',
          params: { a, b },
        },
      ],
      where,
    },
  )
}

/**
 * `plan.order` when the reordered setups add an order violation (an operation before the one whose
 * surface it starts from) that the plan did not have before; existing ones are left to the checks.
 */
export function checkNoNewOrderViolation(
  before: readonly SetupDTO[],
  after: readonly SetupDTO[],
  part: Part,
  path: string,
  where: string,
): AppResult<void> {
  const key = (w: PlanWarning) => `${w.planOperationId}>${String(w.params['dependsOn'])}`
  const violations = (setups: readonly SetupDTO[]) =>
    orderFindings(allOperations(setups), part).filter((w) => w.code === 'plan.order')
  const had = new Set(violations(before).map(key))
  const added = violations(after).filter((w) => !had.has(key(w)))
  if (added.length === 0) return Ok(undefined)
  return fail('plan.order', added.map((w) => w.message).join('; '), {
    issues: added.map((w) => ({
      path: [path],
      rule: w.rule,
      message: w.message,
      params: w.params,
    })),
    where,
  })
}

/** Split: the chosen operations (in their order) into a new setup of the same direction after it. */
export function splitSetup(
  plan: PlanDTO,
  args: { setupId: string; planOperationIds: readonly string[]; name?: string | undefined },
  ids: IdGenerator,
  where: string,
): AppResult<SetupDTO[]> {
  const at = plan.setups.findIndex((s) => s.id === args.setupId)
  const source = plan.setups[at]
  if (source === undefined) return unknownSetup(args.setupId, 'setupId', where)
  const chosen = new Set(args.planOperationIds)
  const foreign = [...chosen].filter((id) => !source.operations.some((o) => o.id === id))
  if (foreign.length > 0)
    return fail('input.malformed', `${foreign.join(', ')} not in setup ${source.id}`, {
      issues: foreign.map((id) => ({
        path: ['planOperationIds', id],
        rule: 'notInSetup',
        message: 'not an operation of this setup',
      })),
      where,
    })
  if (chosen.size === source.operations.length)
    return fail('input.malformed', 'a split must leave operations in the setup', {
      issues: [
        { path: ['planOperationIds'], rule: 'allOperations', message: 'leave at least one' },
      ],
      where,
    })
  const created = newSetup(
    ids.next('setup'),
    setupDirection(source),
    source,
    plan.setups,
    args.name,
  )
  if (source.rotation !== undefined) created.rotation = source.rotation
  if (source.plane !== undefined) created.plane = source.plane
  if (source.fixture !== undefined) created.fixture = source.fixture
  if (source.fixtureHeight !== undefined) created.fixtureHeight = source.fixtureHeight
  if (source.moduleOff !== undefined) created.moduleOff = source.moduleOff
  if (source.zeroTool !== undefined) created.zeroTool = source.zeroTool
  created.operations = source.operations.filter((o) => chosen.has(o.id))
  const setups = [...plan.setups]
  setups[at] = { ...source, operations: source.operations.filter((o) => !chosen.has(o.id)) }
  setups.splice(at + 1, 0, created)
  return Ok(setups)
}

/** Merge: setups of one direction into the first of them in machining order. */
export function mergeSetups(
  plan: PlanDTO,
  setupIds: readonly string[],
  where: string,
): AppResult<SetupDTO[]> {
  for (const id of setupIds)
    if (!plan.setups.some((s) => s.id === id)) return unknownSetup(id, 'setupIds', where)
  const merged = plan.setups.filter((s) => setupIds.includes(s.id))
  const into = merged[0]!
  for (const s of merged.slice(1))
    if (setupApproach(s) !== setupApproach(into))
      return directionMismatch(setupApproach(into), setupApproach(s), 'setupIds', where)
  // alignment phase 1: the points of all, the first setup's zero (docs/modes/plan-v0.2.md#alignment-phase-1)
  const alignment = merged.flatMap((s) => s.alignment ?? []).slice(0, ALIGNMENT_POINTS_MAX)
  // DF832: the laser module is off only where every one of them said so
  const { moduleOff, ...first } = into
  const off = moduleOff === true && merged.every((s) => s.moduleOff === true)
  return Ok(
    plan.setups.flatMap((s) =>
      s === into
        ? [
            {
              ...first,
              ...(off ? { moduleOff } : {}),
              operations: allOperations(merged),
              ...(alignment.length === 0 ? {} : { alignment }),
            },
          ]
        : setupIds.includes(s.id)
          ? []
          : [s],
    ),
  )
}

/**
 * The machine findings per setup (docs/modes/plan-v0.2.md#setups-from-face-directions): the
 * stock's extent along `u`, `v`, `n` of the setup's direction (`u`/`v` swapped by a 90°/270°
 * rotation) on machine X, Y, Z. For `+z` without rotation: length, width, thickness.
 */
export function setupStockSize(
  stock: Stock,
  setup: Pick<SetupDTO, 'direction' | 'rotation'>,
): { x: [string, number]; y: [string, number]; z: [string, number] } {
  const info = DIRECTION[setupDirection(setup)]
  const size = (d: 'length' | 'width' | 'thickness'): [string, number] => [d, stock[d].canonical]
  const u = size(info.uSize)
  const v = size(info.vSize)
  const turned = setupRotation(setup) % 180 !== 0
  return { x: turned ? v : u, y: turned ? u : v, z: size(info.extent) }
}

/**
 * A profile that cuts through (every v0.1/v0.2 profile; v0.3 `on` without `depth`); a roughing
 * profile (DF122 R4) leaves a skin, an onion-skinned one its own (its skin pass cuts through).
 */
const isThroughProfile = (op: Part['operations'][number] | undefined): boolean =>
  (op?.kind === 'profile' && op.depth.isNone() && op.roughing !== true && !leavesSkin(op)) ||
  // DF147 SL3: a through Line cuts the stock in two
  (op?.kind === 'line' && op.depth.kind === 'through')

/**
 * `plan.cutoutBeforeSetup` (warning): a through profile in a setup before another setup; the part
 * (or the slug) is held only by its tabs while it is re-fixtured. A blind `on` groove (v0.3)
 * frees nothing; a setup held on a surface (tape, vacuum, glue; W5,
 * docs/modes/workholding.md#held-pieces-and-screws-in-the-part-w5) keeps its pieces held.
 */
export function setupFindings(setups: readonly SetupDTO[], part: Part): PlanWarning[] {
  const out: PlanWarning[] = []
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  setups.forEach((s, i) => {
    const next = setups[i + 1]
    if (next === undefined || holdsOnSurface(s)) return
    for (const op of s.operations)
      for (const d of op.designOperationIds)
        if (isThroughProfile(byId.get(d))) {
          // a skin pass: the profile it frees, which nothing holds any more
          const skin = skinnedPlanOperation(d)
          out.push({
            code: 'plan.cutoutBeforeSetup',
            severity: 'warning',
            message:
              skin === undefined
                ? `${d} cuts through in setup ${s.name} before setup ${next.name}: held only by its tabs while re-fixtured`
                : `the skin pass of ${skin} frees the part in setup ${s.name} before setup ${next.name}: nothing holds it while re-fixtured`,
            planOperationId: op.id,
            rule: 'cutoutLast',
            params: {
              profile: skin ?? d,
              setupId: s.id,
              nextSetupId: next.id,
              ...(skin === undefined ? {} : { skin: 'true' }),
            },
          })
        }
  })
  return out
}

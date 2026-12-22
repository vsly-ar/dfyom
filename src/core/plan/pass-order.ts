/**
 * The machining order over passes (hardening DF984): a pass with its own tool (roughing, a slope
 * finish, a decorative pass) is a tool run of the program, so the default order counts it. Each
 * setup's passes are grouped into steps (an operation's passes of one tool) and ordered by the
 * rules of `defaultOrder`; the result is the setup's pass order (PW7), so an own-tool pass may
 * stand apart from its operation.
 * Doc: docs/modes/plan-v0.4.md#passes-with-their-own-tool-df984
 *
 * Pure and headless.
 */
import { partFromDTO, type Part } from '../design/operation'
import type { Region2dPort } from '../geometry/2d/port'
import type { PlanWarning } from './checks'
import { cutTest, type CutTest } from './cut'
import { fewestRuns, operationDependencies, orderRules, type OrderStep } from './order'
import { ownsTool } from './passes/fields'
import { isLaserType } from './passes/model'
import { orderedPasses, TYPE_RANK } from './passes/persisted'
import { machiningDTO } from './passes/roughing'
import { orderIssue } from './passes/share'
import type { PassDTO, PlanDTO, PlanOperationDTO, SetupDTO } from './plan.dto'
import { setupProgram } from './program-tools'
import { setupToolChanges } from './tool-runs'

/** A setup's order: its operations (by their first pass) and its passes. */
export interface SetupOrder {
  readonly operations: PlanOperationDTO[]
  readonly passes: PassDTO[]
}

/** Passes every setup ends with, whatever the order (`orderedPasses`): the skins, then the laser. */
const isLast = (p: PassDTO): boolean => p.type === 'skin' || isLaserType(p.type)

/** The tool `p` cuts operation `op` with; undefined when it cuts nothing (off, or no tool). */
const toolIn = (p: PassDTO, op: PlanOperationDTO | undefined): string | undefined =>
  !p.enabled ? undefined : ownsTool(p.type) ? p.tool : op?.tool

/** `operations` in the order of their first pass; one without passes keeps its place. */
export function operationsByPasses(
  operations: readonly PlanOperationDTO[],
  passes: readonly PassDTO[],
): PlanOperationDTO[] {
  const byId = new Map(operations.map((o) => [o.id, o]))
  const seq = [...new Set(passes.flatMap((p) => p.targets.map((t) => t.op)))].filter((id) =>
    byId.has(id),
  )
  const placed = new Set(seq)
  let k = 0
  return operations.map((o) => (placed.has(o.id) ? byId.get(seq[k++]!)! : o))
}

interface Step {
  readonly ops: readonly string[]
  readonly passes: PassDTO[]
  tool: string | undefined
}

/** The passes of `setup` as steps: consecutive passes of one operation with one tool together. */
function stepsOf(setup: SetupDTO): Step[] {
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  const steps: Step[] = []
  const lastOf = new Map<string, Step>()
  const passes = orderedPasses(setup)
    .filter((p) => !isLast(p))
    .map((p, i) => ({ p, i }))
    // an operation's passes in their own order, wherever the setup has them now
    .sort((a, b) =>
      a.p.targets[0]?.op === b.p.targets[0]?.op
        ? TYPE_RANK[a.p.type] - TYPE_RANK[b.p.type] || a.i - b.i
        : a.i - b.i,
    )
    .map((x) => x.p)
  for (const p of passes) {
    const ops = p.targets.map((t) => t.op)
    const tool = toolIn(p, byId.get(ops[0] ?? ''))
    const last = lastOf.get(ops[0] ?? '')
    if (
      last !== undefined &&
      last.ops.join(' ') === ops.join(' ') &&
      (tool === undefined || last.tool === undefined || last.tool === tool)
    ) {
      last.passes.push(p)
      last.tool ??= tool
      continue
    }
    const step: Step = { ops, passes: [p], tool }
    steps.push(step)
    for (const id of ops) lastOf.set(id, step)
  }
  for (const o of setup.operations)
    if (!lastOf.has(o.id)) steps.push({ ops: [o.id], passes: [], tool: o.tool })
  return steps
}

/**
 * The default order of a setup's passes: the fewest tool runs of its program. The rules are the
 * default order's (`orderRules`), each for every pass: all passes of an operation another starts
 * from, chamfers or frees come before any pass of that other one, and an operation's own passes
 * keep their order. Undefined when that order breaks a rule of `plan.setup.update { passOrder }`
 * (a shared pass that ties operations into a cycle).
 */
export function defaultPassOrder(
  setup: SetupDTO,
  part: Part,
  port?: Region2dPort,
  startTool?: string,
): SetupOrder | undefined {
  const rules = orderRules(setup.operations, part, port)
  const steps = stepsOf(setup)
  const of = new Map<string, number[]>()
  steps.forEach((s, i) => {
    for (const id of s.ops) of.set(id, [...(of.get(id) ?? []), i])
  })
  const order = fewestRuns(
    steps.map((s, i): OrderStep => {
      const deps = new Set<number>()
      for (const id of s.ops) {
        for (const j of of.get(id) ?? []) if (j < i) deps.add(j)
        for (const d of rules.get(id)?.deps ?? [])
          for (const j of of.get(d) ?? []) if (j !== i) deps.add(j)
      }
      const own = s.ops[0]!
      return {
        tool: s.tool ?? `none:${own}`,
        deps: [...deps],
        key: [...(rules.get(own)?.key ?? []), (of.get(own) ?? []).indexOf(i)],
      }
    }),
    startTool,
  )
  // an operation without passes is placed by its step, so the order is read from the steps
  const seq = [...new Set(order.flatMap((i) => steps[i]!.ops))]
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  const operations = seq.flatMap((id) => byId.get(id) ?? [])
  for (const o of setup.operations) if (!seq.includes(o.id)) operations.push(o)
  const passes = [...order.flatMap((i) => steps[i]!.passes), ...orderedPasses(setup).filter(isLast)]
  const kept = orderedPasses({ ...setup, operations, passes })
  if (kept.some((p, i) => p.id !== passes[i]!.id)) return undefined
  const work = passes.filter((p) => !isLaserType(p.type))
  return orderIssue(work, operationDependencies(setup.operations, part)) === undefined
    ? { operations, passes }
    : undefined
}

/**
 * DF1130: how many of `setup`'s passes a reorder leaves alone, from the first: up to the last pass
 * of an already-cut operation. What is still to cut after them may change places.
 * Doc: docs/modes/cut-state.md#what-a-cut-operation-means-in-its-plan
 */
export function heldPasses(setup: SetupDTO, isCut: CutTest): number {
  const cut = new Set(setup.operations.filter(isCut).map((o) => o.id))
  if (cut.size === 0) return 0
  return orderedPasses(setup).findLastIndex((p) => p.targets.some((t) => cut.has(t.op))) + 1
}

/**
 * `defaultPassOrder` of what is left to cut: the passes up to the last already-cut one
 * (`heldPasses`) keep their places, the ones after them are ordered. Undefined also where a held
 * pass is one every setup ends with (nothing may follow it).
 */
export function defaultOrderLeft(
  setup: SetupDTO,
  part: Part,
  isCut: CutTest,
  port?: Region2dPort,
  startTool?: string,
): SetupOrder | undefined {
  const held = heldPasses(setup, isCut)
  if (held === 0) return defaultPassOrder(setup, part, port, startTool)
  const all = orderedPasses(setup)
  const first = all.slice(0, held)
  const rest = all.slice(held)
  if (first.some(isLast)) return undefined
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  const inRest = new Set(rest.flatMap((p) => p.targets.map((t) => t.op)))
  // the program goes on with the last tool the held passes really cut with
  const before = first.findLast((p) => {
    const op = byId.get(p.targets[0]?.op ?? '')
    return op !== undefined && !isCut(op) && toolIn(p, op) !== undefined
  })
  const left = defaultPassOrder(
    { ...setup, operations: setup.operations.filter((o) => inRest.has(o.id)), passes: rest },
    part,
    port,
    before === undefined ? startTool : toolIn(before, byId.get(before.targets[0]!.op)),
  )
  if (left === undefined) return undefined
  const passes = [...first, ...left.passes]
  // the whole order against the rules: the rest's was checked without the held passes
  const work = passes.filter((p) => !isLaserType(p.type))
  return orderIssue(work, operationDependencies(setup.operations, part)) === undefined
    ? { operations: operationsByPasses(setup.operations, passes), passes }
    : undefined
}

/** The last tool of the setup before `index`'s program (DF65), as machined. */
export const toolBefore = (plan: PlanDTO, index: number): string | undefined =>
  index === 0 ? undefined : setupProgram(plan, plan.setups[index - 1]!.id)?.runs.at(-1)?.tool

/** The tool changes of every setup's program of `plan`, as machined. */
function programChanges(plan: PlanDTO): number {
  const view = machiningDTO(plan)
  const isCut = cutTest(view.design.part)
  return view.setups.reduce((n, _, i) => n + setupToolChanges(view.setups, i, isCut), 0)
}

/** Whether setup `index` could have fewer tool runs at all: some tool comes back, or is carried. */
function mayImprove(plan: PlanDTO, index: number): boolean {
  const runs = setupProgram(plan, plan.setups[index]!.id)?.runs ?? []
  if (runs.length < 2) return false
  const tools = new Set(runs.map((r) => r.tool))
  const before = toolBefore(plan, index)
  return (
    tools.size < runs.length ||
    (before !== undefined && tools.has(before) && runs[0]!.tool !== before)
  )
}

/**
 * Setup `index`'s default pass order, when the plan's programs then change tools less often than
 * in the order it has; `saved`: by how many changes. Undefined when the order it has is as good.
 */
export function fewerChanges(
  plan: PlanDTO,
  index: number,
  part: Part,
  port?: Region2dPort,
): (SetupOrder & { readonly saved: number }) | undefined {
  if (!mayImprove(plan, index)) return undefined
  const setup = plan.setups[index]!
  const isCut = cutTest(plan.design.part)
  const order = defaultOrderLeft(setup, part, isCut, port, toolBefore(plan, index))
  if (order === undefined) return undefined
  const setups = plan.setups.map((s, i) => (i === index ? { ...s, ...order } : s))
  const saved = programChanges(plan) - programChanges({ ...plan, setups })
  return saved > 0 ? { ...order, saved } : undefined
}

/**
 * A new plan's setups in the default pass order where that saves a tool change, one after the
 * other (each prefers the last tool of the one before, DF65). Mutates `plan`.
 */
export function orderPassesByTool(plan: PlanDTO, part: Part, port?: Region2dPort): void {
  plan.setups.forEach((s, i) => {
    // a fresh plan object each time: the machining view is memoized per plan
    const better = fewerChanges({ ...plan, setups: [...plan.setups] }, i, part, port)
    if (better !== undefined)
      plan.setups[i] = { ...s, operations: better.operations, passes: better.passes }
  })
}

/**
 * The tools each operation of `setup` starts and ends with in the program, the own-tool passes
 * after it counted (rebuild placement, `placeByTool`).
 */
export function operationEdgeTools(setup: SetupDTO): Map<string, { first: string; last: string }> {
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  const out = new Map<string, { first: string; last: string }>()
  const seen = new Set<string>()
  let block: string | undefined
  for (const p of orderedPasses(setup)) {
    if (isLast(p)) continue
    const op = p.targets.find((t) => byId.has(t.op))?.op
    if (op === undefined) continue
    if (!seen.has(op)) block = op
    for (const t of p.targets) seen.add(t.op)
    const tool = toolIn(p, byId.get(op))
    if (tool === undefined || block === undefined) continue
    out.set(block, { first: out.get(block)?.first ?? tool, last: tool })
  }
  return out
}

/**
 * Rebuild placement of new own-tool passes (`isNew`): each moves to the place of its valid range
 * that adds the fewest tool changes, the nearest to where it stood on ties; every other pass keeps
 * its order. The range: after its operation's earlier passes, every operation it depends on and
 * the cut operations; before its operation's later passes and every operation depending on it. A
 * pass the user's order leaves no such range stays. A tiled setup keeps its order. Mutates `setup`.
 */
export function placeNewPasses(
  plan: PlanDTO,
  setup: SetupDTO,
  isNew: (p: PassDTO) => boolean,
  part: Part,
  port?: Region2dPort,
): void {
  if (setup.tile !== undefined) return
  const fresh = setup.passes.filter(
    (p) => isNew(p) && !isLast(p) && ownsTool(p.type) && p.enabled && p.tool !== undefined,
  )
  if (fresh.length === 0) return
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  const rules = orderRules(setup.operations, part, port)
  const isCut = cutTest(plan.design.part)
  const all = orderedPasses(setup)
  const passes = all.filter((p) => !isLast(p))
  const pending = new Set(fresh)
  for (const p of fresh) {
    const from = passes.indexOf(p)
    passes.splice(from, 1)
    pending.delete(p)
    const ops = new Set(p.targets.map((t) => t.op))
    let lo = 0
    let hi = passes.length
    passes.forEach((q, i) => {
      for (const { op } of q.targets) {
        const rank = TYPE_RANK[q.type] - TYPE_RANK[p.type] || (i < from ? -1 : 1)
        const own = ops.has(op)
        const before =
          (own && rank < 0) ||
          [...ops].some((x) => rules.get(x)?.deps.has(op)) ||
          (byId.has(op) && isCut(byId.get(op)!))
        const after = (own && rank > 0) || [...ops].some((x) => rules.get(op)?.deps.has(x))
        if (before) lo = Math.max(lo, i + 1)
        if (after) hi = Math.min(hi, i)
      }
    })
    let best = from
    if (lo <= hi) {
      const toolAt = (k: number, step: 1 | -1): string | undefined => {
        for (let j = k; j >= 0 && j < passes.length; j += step) {
          const q = passes[j]!
          const op = byId.get(q.targets[0]?.op ?? '')
          if (pending.has(q) || (op !== undefined && isCut(op))) continue
          const tool = toolIn(q, op)
          if (tool !== undefined) return tool
        }
        return undefined
      }
      const cost = (k: number): number => {
        const a = toolAt(k - 1, -1)
        const b = toolAt(k, 1)
        return (
          Number(a !== undefined && a !== p.tool) +
          Number(b !== undefined && b !== p.tool) -
          Number(a !== undefined && b !== undefined && a !== b)
        )
      }
      best = Math.min(Math.max(from, lo), hi)
      for (let k = lo; k <= hi; k++) {
        const d = cost(k) - cost(best)
        if (d < 0 || (d === 0 && Math.abs(k - from) < Math.abs(best - from))) best = k
      }
    }
    passes.splice(best, 0, p)
  }
  setup.passes = [...passes, ...all.filter(isLast)]
  setup.operations = operationsByPasses(setup.operations, passes)
}

const found = new WeakMap<PlanDTO, PlanWarning[]>()

/**
 * `plan.toolOrder` (info): a setup whose default pass order changes tools less often than the
 * order it has. Offered, never applied: the order may be the user's. Its fix is
 * `plan.setup.update { passOrder: 'byTool' }`, so a tiled setup, which refuses it, has none; one
 * with already-cut operations counts what is left to cut (`defaultOrderLeft`, DF1130). Memoized per plan object.
 */
export function toolOrderFindings(plan: PlanDTO, port: Region2dPort): PlanWarning[] {
  const known = found.get(plan)
  if (known !== undefined) return known
  // the stored plan's own part: the machining view's has the roughing operations in it
  const read = partFromDTO(plan.design.part)
  if (read.isErr()) return []
  const part = read.unwrap()
  const out = plan.setups.flatMap((s, i): PlanWarning[] => {
    if (s.tile !== undefined) return []
    const better = fewerChanges(plan, i, part, port)
    if (better === undefined) return []
    return [
      {
        code: 'plan.toolOrder',
        severity: 'info',
        rule: 'fewerChanges',
        message:
          `${s.name}: another machining order saves ${better.saved} tool ` +
          `change${better.saved === 1 ? '' : 's'}: plan.setup.update passOrder 'byTool'`,
        params: { setupId: s.id, saved: better.saved },
      },
    ]
  })
  found.set(plan, out)
  return out
}

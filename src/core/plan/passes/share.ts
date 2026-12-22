/**
 * Shared passes (Plan workbench PW8): when an operation's pass may join another pass of its
 * setup, what joining it gives, and the "where safe" rule that shares passes by default and on
 * `plan.setup.update { passOrder: 'share' }`. One pass targets several operations; each target
 * keeps its own differences as overrides of the overridable keys (`OVERRIDABLE`).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
import { deepEqual } from '../../library/snapshot'
import type { PassDTO, PassTargetDTO, PlanDTO, PlanOperationDTO, SetupDTO } from '../plan.dto'
import { splitBySlope } from '../slope-neighbours'
import { OVERRIDABLE, ownsTool, SHAREABLE } from './fields'
import { passTypesInOrder, targetOf, uniquePassId } from './persisted'

export interface ShareContext {
  /** Whether operations `a` and `b` cut alike: the same kind and tool, neither an aid. */
  readonly sameCut: (a: string, b: string) => boolean
  /** Each operation's operations it starts from or chamfers (`operationDependencies`). */
  readonly deps?: ReadonlyMap<string, Iterable<string>>
  /** DF1207: the flat pockets each sloped operation is cut out of (`slopeNeighbours`). */
  readonly beside?: ReadonlyMap<string, Iterable<string>>
}

/** Why a pass can't join another (a `plan.pass` refusal's rule). */
export type ShareRefusal =
  | 'otherType'
  | 'notShareable'
  | 'otherCut'
  | 'otherParams'
  | 'wallsBeforeCut'
  | 'dependency'
  | 'skinLast'

/**
 * The target operation `op` gets in pass `into` when its pass `own` joins it: its own params where
 * they differ from `into`'s, as overrides; undefined when a difference is pass-wide (not
 * overridable) or the feeds differ.
 */
export function joinTarget(own: PassDTO, into: PassDTO, op: string): PassTargetDTO | undefined {
  const t = targetOf(own, op)
  if (t === undefined) return undefined
  const mine: Record<string, unknown> = { ...own.params, ...t.overrides }
  const theirs = into.params as Record<string, unknown>
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)])
  const overrides: Record<string, unknown> = {}
  for (const k of keys) {
    if (deepEqual(mine[k], theirs[k])) continue
    // a key `into` sets and `op` leaves at its default can't be overridden back to the default
    if (mine[k] === undefined || !(OVERRIDABLE[into.type] as readonly string[]).includes(k))
      return undefined
    overrides[k] = mine[k]
  }
  if (!deepEqual(own.feeds ?? null, into.feeds ?? null)) return undefined
  if (ownsTool(own.type) && own.tool !== into.tool) return undefined
  return {
    op,
    ...(Object.keys(overrides).length === 0
      ? {}
      : { overrides: overrides as NonNullable<PassTargetDTO['overrides']> }),
    ...(t.reach === undefined ? {} : { reach: t.reach }),
    // DF1131: the choice goes with the operation; off a run's start the plan says it is ignored
    ...(t.zRef === undefined ? {} : { zRef: t.zRef }),
  }
}

/** `passes` with operation `op`'s target moved from `own` into `into` (with `target`). */
export function withJoin(
  passes: readonly PassDTO[],
  own: PassDTO,
  into: PassDTO,
  op: string,
  target: PassTargetDTO,
): PassDTO[] {
  return passes.flatMap((p) => {
    if (p.id === own.id) {
      const rest = p.targets.filter((t) => t.op !== op)
      return rest.length === 0 ? [] : [{ ...p, targets: rest }]
    }
    return p.id === into.id ? [{ ...p, targets: [...p.targets, target] }] : [p]
  })
}

/**
 * Whether `passes` (a setup's, in machining order) keep the order rules of `plan.setup.update
 * { passOrder }`: the skin passes after every other pass (`skinLast`), each operation's own passes'
 * order (`wallsBeforeCut`), no pass before every pass of an operation it starts from or chamfers
 * (`dependency`; a skin pass aside: nothing starts from a skin).
 */
export function orderIssue(
  passes: readonly PassDTO[],
  deps: ReadonlyMap<string, Iterable<string>> | undefined,
): 'wallsBeforeCut' | 'dependency' | 'skinLast' | undefined {
  const cuts = passes.findLastIndex((p) => p.type !== 'skin')
  if (passes.slice(0, cuts).some((p) => p.type === 'skin')) return 'skinLast'
  if (!passTypesInOrder(passes)) return 'wallsBeforeCut'
  if (deps === undefined) return undefined
  for (const [i, p] of passes.entries())
    for (const t of p.targets)
      for (const d of deps.get(t.op) ?? [])
        if (passes.slice(i + 1).some((q) => q.type !== 'skin' && targetOf(q, d) !== undefined))
          return 'dependency'
  return undefined
}

/**
 * DF1207: whether `next` puts a sloped operation between the passes of a flat pocket beside it
 * where `passes` did not: its clearing needs that pocket whole.
 */
export function splitsMore(
  passes: readonly PassDTO[],
  next: readonly PassDTO[],
  beside: ReadonlyMap<string, Iterable<string>> | undefined,
): boolean {
  const was = splitBySlope(passes, beside)
  return [...splitBySlope(next, beside)].some((x) => !was.has(x))
}

/**
 * Operation `op`'s pass `own` joining `into` in `passes`: the passes after the join, or why it
 * can't. The join keeps `into`'s place in the order: `op` is cut there, after `into`'s targets.
 */
export function share(
  passes: readonly PassDTO[],
  own: PassDTO,
  into: PassDTO,
  op: string,
  ctx: ShareContext,
): { ok: PassDTO[] } | { refused: ShareRefusal } {
  if (own.type !== into.type) return { refused: 'otherType' }
  if (!SHAREABLE[into.type]) return { refused: 'notShareable' }
  if (!into.targets.every((t) => t.op === op || ctx.sameCut(t.op, op)))
    return { refused: 'otherCut' }
  const target = joinTarget(own, into, op)
  if (target === undefined) return { refused: 'otherParams' }
  const next = withJoin(passes, own, into, op, target)
  const issue = orderIssue(next, ctx.deps)
  if (issue !== undefined) return { refused: issue }
  return splitsMore(passes, next, ctx.beside) ? { refused: 'dependency' } : { ok: next }
}

/**
 * "Share where safe" (`plan.setup.update { passOrder: 'share' }`): each pass of one target joins
 * the first pass before it that it may share (`share`), in the setup's order; joins that would
 * break the order rules are left out. Returns the setup's passes (unchanged when nothing joins).
 */
export function shareWhereSafe(passes: readonly PassDTO[], ctx: ShareContext): PassDTO[] {
  let work = [...passes]
  for (let i = 0; i < work.length; i++) {
    const own = work[i]!
    if (own.targets.length !== 1 || !SHAREABLE[own.type]) continue
    const op = own.targets[0]!.op
    for (const into of work.slice(0, i)) {
      if (into.type !== own.type || targetOf(into, op) !== undefined) continue
      const r = share(work, own, into, op, ctx)
      if ('ok' in r) {
        work = r.ok
        i--
        break
      }
    }
  }
  return work
}

/**
 * DF1209: `passes` with the one at `from` moved to index `to`, and with it the passes it may not
 * pass: down, those that come after it in its operation (a clearing takes its walls along); up,
 * those that come before it. They keep their order, next to it. A skin pass is never taken along
 * (it stays last).
 */
export function movePass(passes: readonly PassDTO[], from: number, to: number): PassDTO[] {
  const down = to > from
  const block = [passes[from]!]
  const passed: PassDTO[] = []
  const between = down ? passes.slice(from + 1, to + 1) : passes.slice(to, from).reverse()
  for (const q of between) {
    const tied = q.type !== 'skin' && block.some((p) => !passTypesInOrder(down ? [q, p] : [p, q]))
    if (tied) block.push(q)
    else passed.push(q)
  }
  const moved = down ? [...passed, ...block] : [...block.reverse(), ...passed.reverse()]
  return [...passes.slice(0, Math.min(from, to)), ...moved, ...passes.slice(Math.max(from, to) + 1)]
}

/** Whether a pass may be split into one per target: shared, and not a skin pass (one per setup). */
export const separable = (p: PassDTO): boolean => p.type !== 'skin' && p.targets.length > 1

/**
 * DF1207: the shared passes of `passes` that keep an operation's own passes apart (a shared
 * clearing before a shared walls pass): "By operation" separates them. One that is all its
 * operations have (a shared drilling) stays.
 */
export function sharedApart(passes: readonly PassDTO[]): string[] {
  return passes
    .filter(
      (p) =>
        separable(p) &&
        p.targets.some((t) =>
          passes.some((q) => q !== p && q.type !== 'skin' && targetOf(q, t.op)),
        ),
    )
    .map((p) => p.id)
}

/**
 * DF1207: `passes` with the shared ones among `ids` split into one per target, each with its own
 * values. The passes of an operation that is then in no shared pass any more come together where
 * its first one is; a pass with its own tool keeps its place (its tool run).
 */
export function separatePasses(passes: readonly PassDTO[], ids: readonly string[]): PassDTO[] {
  const taken = new Set(passes.map((p) => p.id))
  const freed = new Set<string>()
  const split = passes.flatMap((p): PassDTO[] => {
    if (!ids.includes(p.id) || !separable(p)) return [p]
    return p.targets.map(({ overrides, ...t }, i) => {
      freed.add(t.op)
      const own = JSON.parse(JSON.stringify(p)) as PassDTO
      return {
        ...own,
        id: i === 0 ? p.id : uniquePassId(taken, `${t.op}.${p.type}`),
        targets: [t],
        params: { ...own.params, ...overrides } as PassDTO['params'],
      }
    })
  })
  const shared = new Set(split.filter(separable).flatMap((p) => p.targets.map((t) => t.op)))
  const groups = [...freed].filter((op) => !shared.has(op))
  const moves = (p: PassDTO, op: string) =>
    p.type !== 'skin' && p.tool === undefined && targetOf(p, op) !== undefined
  return groups.reduce((work, op) => {
    const own = work.filter((p) => moves(p, op))
    const at = work.indexOf(own[0]!)
    return own.length < 2
      ? work
      : [...work.slice(0, at), ...own, ...work.slice(at).filter((p) => !own.includes(p))]
  }, split)
}

/** Operations `a` and `b` of `plan` cut alike (a DTO-only `sameCut`: kind and tool, no aid). */
export function sameCutOf(plan: Pick<PlanDTO, 'design' | 'setups'>): ShareContext['sameCut'] {
  const ops = new Map<string, PlanOperationDTO>()
  for (const s of plan.setups) for (const o of s.operations) ops.set(o.id, o)
  const kind = (o: PlanOperationDTO) =>
    plan.design.part.operations.find((d) => d.id === o.designOperationIds[0])?.kind
  return (a, b) => {
    const x = ops.get(a)
    const y = ops.get(b)
    return (
      x !== undefined &&
      y !== undefined &&
      x.aid === undefined &&
      y.aid === undefined &&
      x.tileOf === undefined &&
      y.tileOf === undefined &&
      x.tool !== undefined &&
      x.tool === y.tool &&
      kind(x) !== undefined &&
      kind(x) === kind(y)
    )
  }
}

/**
 * A shared pass's targets that no longer cut alike (a tool changed) leave it, each with a pass of
 * its own (the shared params with its overrides) right after it: a shared pass is one tool run.
 * Mutates `setup`.
 */
export function separateUnlike(setup: SetupDTO, sameCut: ShareContext['sameCut']): void {
  const taken = new Set(setup.passes.map((p) => p.id))
  const out: PassDTO[] = []
  let changed = false
  for (const p of setup.passes) {
    // an own tool is the pass's, whatever its targets'
    if (p.targets.length < 2 || p.type === 'rough' || (p.type === 'skin' && p.tool !== undefined)) {
      out.push(p)
      continue
    }
    const first = p.targets[0]!.op
    const keep = p.targets.filter((t) => t.op === first || sameCut(first, t.op))
    const leave = p.targets.filter((t) => !keep.includes(t))
    if (leave.length === 0) {
      out.push(p)
      continue
    }
    changed = true
    out.push({ ...p, targets: keep })
    for (const t of leave)
      out.push({
        ...JSON.parse(JSON.stringify(p)),
        id: uniquePassId(taken, `${t.op}.${p.type}`),
        targets: [
          {
            op: t.op,
            ...(t.reach === undefined ? {} : { reach: t.reach }),
            ...(t.zRef === undefined ? {} : { zRef: t.zRef }),
          },
        ],
        params: { ...p.params, ...t.overrides },
      } as PassDTO)
  }
  if (changed) setup.passes = out
}

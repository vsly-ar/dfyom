/**
 * DF1143: `plan.check` `slowStepdown`, the note that a stepdown entered by hand makes its pass over
 * twice as slow as the automatic one. The time now is the generated toolpath's; the other is
 * scaled from it by the levels, rows and feed of the pass with the entry reset, so nothing is
 * generated and an edit costs one more feeds resolution, only where a stepdown is entered.
 * Doc: docs/modes/plan-v0.1.md#a-slow-stepdown-df1143
 *
 * Pure and headless; mm, s.
 */
import type { Machine } from '../library/machine'
import type { Toolpath } from '../toolpath/model'
import { machinePlanner } from '../toolpath/motion-time'
import { moveEnd } from '../toolpath/stats'
import type { PlanWarning } from './checks'
import { evaluateOperation } from './evaluate'
import type { OperationFeeds } from './feeds'
import type { PlanOperationInput } from './inputs'
import { isFinishType } from './passes/fields'
import type { PassType } from './passes/model'
import { sectionToolpath } from './passes/sections'
import type { LoadedPlan } from './plan'
import { hashJson } from './snapshot'

/** The automatic stepdown must be more than this many times as fast. */
export const SLOW_STEPDOWN_RATIO = 2
/** ... and save at least this long (s): a short pass is not worth a note. */
export const SLOW_STEPDOWN_MIN_SAVED = 30

/** One pass of a toolpath: its time, the cutting's share and the height its levels span. */
interface PassTime {
  readonly type: PassType
  readonly seconds: number
  readonly cutting: number
  readonly span: number
}

const measured = new WeakMap<
  Toolpath,
  { readonly rates: string; readonly times: readonly PassTime[] }
>()

/** Measured once per toolpath and machine: the cache keeps an unchanged one's object. */
function passTimes(tp: Toolpath, machine: Machine | undefined): readonly PassTime[] {
  // what `sectionToolpath` times it with
  const rates =
    machine === undefined
      ? ''
      : hashJson({
          x: machine.maxFeedRate.x.canonical,
          y: machine.maxFeedRate.y.canonical,
          z: machine.maxFeedRate.z.canonical,
          planner: machinePlanner(machine),
        })
  const found = measured.get(tp)
  if (found?.rates === rates) return found.times
  const types = [...new Set(tp.passes.flatMap((p) => p.passId ?? []))] as PassType[]
  const out = types.flatMap((type): PassTime[] => {
    const own = sectionToolpath(
      tp,
      { passes: [{ id: type, type }], whole: types.length === 1 },
      machine,
    )
    let top = -Infinity
    let bottom = Infinity
    for (const p of own.passes) {
      let z = NaN
      for (const m of p.moves) {
        const end = moveEnd(m)[2]
        if (m.kind !== 'drill' && m.role === 'cut' && Math.abs(end - z) < 1e-6) {
          top = Math.max(top, end)
          bottom = Math.min(bottom, end)
        }
        z = end
      }
    }
    const { estimatedSeconds: seconds, byClass } = own.stats
    return top < bottom
      ? []
      : [{ type, seconds, cutting: byClass.cutting.seconds, span: top - bottom }]
  })
  measured.set(tp, { rates, times: out })
  return out
}

interface Cut {
  readonly stepdown: number
  readonly stepover: number | undefined
  readonly feed: number
}

/**
 * What a pass cuts at. `rings`: an adaptive pass's slot values, which its pieces cut by offset
 * rings run at; `walls`: the walls' ring of a level, at its own feed.
 */
function cutOf(f: OperationFeeds, of: 'pass' | 'rings' | 'walls'): Cut | undefined {
  const value = (k: 'stepdown' | 'stepover' | 'feedRate') =>
    f.feeds.fields[k].mapOr<number | undefined>(undefined, (v) => v.value)
  const slot = of === 'rings' ? f.feeds.adaptive : undefined
  const walls = of === 'walls' ? f.passes.find((p) => p.pass === 'walls') : undefined
  if ((of === 'rings' && slot === undefined) || (of === 'walls' && walls === undefined))
    return undefined
  const stepdown = slot?.slotStepdown ?? value('stepdown')
  const feed =
    slot?.slotFeedRate ??
    walls?.fields.feedRate.mapOr<number | undefined>(undefined, (v) => v.value) ??
    value('feedRate')
  if (stepdown === undefined || feed === undefined || !(stepdown > 0) || !(feed > 0))
    return undefined
  const stepover = of === 'walls' ? undefined : (slot?.slotStepover ?? value('stepover'))
  // OP4: a slope cut upward counts as whole levels of its fine steps, rather too long than too short
  const step = slot === undefined ? Math.min(stepdown, f.feeds.stepUp ?? Infinity) : stepdown
  return { stepdown: step, stepover, feed }
}

/**
 * The pass's time at `auto`, from its generated time at `now`: every level takes as long as now,
 * its rows by the stepover, its cutting by the feed. The first level counts as a whole stepdown, so
 * the levels at `auto` are rather too many than too few.
 */
function scaled(t: PassTime, now: Cut, auto: Cut): number {
  const levels = Math.ceil(t.span / now.stepdown - 1e-6) + 1
  const fewer = Math.ceil((t.span + now.stepdown) / auto.stepdown - 1e-6)
  const rows =
    now.stepover === undefined || auto.stepover === undefined ? 1 : now.stepover / auto.stepover
  const level = t.seconds - t.cutting + t.cutting * (now.feed / auto.feed)
  return level * (fewer / levels) * rows
}

/** The notes of the plan's operations whose toolpaths are current. */
export function slowStepdownFindings(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  current: (input: PlanOperationInput) => Toolpath | undefined,
): PlanWarning[] {
  const out: PlanWarning[] = []
  const machine = plan.machine.mapOr<Machine | undefined>(undefined, (m) => m)
  for (const input of inputs) {
    if (input.cut === true) continue
    const op = plan.operations.find((o) => o.id === input.planOperationId)
    // a tile's copy is cut by the same pass: said once
    if (op === undefined || op.tileOf !== undefined) continue
    const e = evaluateOperation(plan, op)
    if (e.resetFeeds === undefined || e.feeds.isNone()) continue
    const values = [{ feeds: e.feeds.unwrap(), passes: e.passFeeds }, e.resetFeeds] as const
    /** `t` at the automatic values; undefined: they are not known. */
    const at = (t: PassTime, of: Parameters<typeof cutOf>[1]): number | undefined => {
      const [now, auto] = values.map((f) => cutOf(f, of))
      return now === undefined || auto === undefined ? undefined : scaled(t, now, auto)
    }
    // the cheap test first: twice the time takes a deeper automatic stepdown
    const [now, auto] = values.map((f) => cutOf(f, 'pass'))
    if (now === undefined || auto === undefined || auto.stepdown <= now.stepdown) continue
    const tp = current(input)
    if (tp === undefined) continue
    const times = passTimes(tp, machine)
    const pass = times.find((t) => !isFinishType(t.type))
    // a sloped pocket's walls are ringed level by level, at the clearing's levels
    const sloped = input.operations.some((o) => o.kind === 'pocket' && o.slope !== undefined)
    const walls = sloped ? times.find((t) => t.type === 'walls') : undefined
    const own = pass === undefined ? 0 : at(pass, 'pass')
    // an adaptive pass cut by offset rings, in part or throughout, takes its slot values there
    const rings =
      pass === undefined || tp.adaptiveFallbacks === undefined ? undefined : at(pass, 'rings')
    const ringed = walls === undefined ? 0 : at(walls, 'walls')
    if (own === undefined || ringed === undefined) continue
    const seconds =
      (tp.adaptiveUnused === true && rings !== undefined ? rings : Math.max(own, rings ?? 0)) +
      ringed
    const before = (pass?.seconds ?? 0) + (walls?.seconds ?? 0)
    if (before <= SLOW_STEPDOWN_RATIO * seconds || before - seconds < SLOW_STEPDOWN_MIN_SAVED)
      continue
    const params = {
      stepdown:
        Math.round(values[1].feeds.fields.stepdown.mapOr(auto.stepdown, (v) => v.value) * 1000) /
        1000,
      seconds: Math.round(seconds),
      before: Math.round(before),
    }
    out.push({
      code: 'plan.check',
      severity: 'info',
      planOperationId: op.id,
      field: 'stepdown',
      rule: 'slowStepdown',
      message: `the entered stepdown makes the pass slow: ${params.before} s, about ${params.seconds} s at the automatic ${params.stepdown} mm; set the pass's stepdown override to null to use it`,
      params,
    })
  }
  return out
}

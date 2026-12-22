/**
 * Shared input checks, levels and toolpath assembly for the generators.
 * Doc: docs/modes/plan-v0.1.md#toolpath-generators-task-210
 */
import type { Issue } from '../../shared/errors/app-error'
import { fail, Ok, type AppResult } from '../../shared/result'
import type { Steps } from '../workers/steps'
import type { MaterialBand } from '../geometry/through-depth'
import type { CuttingParams, GeneratorInput, Pass, Toolpath } from './model'
import { toolpathStats } from './stats'

/** Collects violated input rules; `model.invariant` (constraints) or `plan.check` (tool fit). */
export class InputIssues {
  readonly invariant: Issue[] = []
  readonly check: Issue[] = []

  positive(path: string, value: number): void {
    if (!(Number.isFinite(value) && value > 0))
      this.invariant.push({
        path: path.split('.'),
        rule: 'positive',
        message: `${path} must be > 0`,
        params: { value },
      })
  }

  nonNegative(path: string, value: number): void {
    if (!(Number.isFinite(value) && value >= 0))
      this.invariant.push({
        path: path.split('.'),
        rule: 'nonNegative',
        message: `${path} must be ≥ 0`,
        params: { value },
      })
  }

  rule(
    kind: 'invariant' | 'check',
    path: string,
    rule: string,
    message: string,
    params: Record<string, unknown> = {},
  ): void {
    this[kind].push({ path: path.split('.'), rule, message, params })
  }

  /** Invariant violations first: a check on invalid numbers means nothing. */
  result(where: string, planOperationId: string): AppResult<void> {
    const data = { planOperationId }
    if (this.invariant.length > 0)
      return fail('model.invariant', this.invariant.map((i) => i.message).join('; '), {
        issues: this.invariant,
        where,
        data,
      })
    if (this.check.length > 0)
      return fail('plan.check', this.check.map((i) => i.message).join('; '), {
        issues: this.check,
        where,
        data,
      })
    return Ok(undefined)
  }
}

/** Checks every generator shares: tool size, feeds and safe heights. */
export function commonIssues(input: GeneratorInput<unknown, unknown, object>): InputIssues {
  const issues = new InputIssues()
  issues.positive('tool.diameter', input.tool.diameter)
  issues.nonNegative('tool.cornerRadius', input.tool.cornerRadius)
  const c = input.cutting as Record<string, number>
  for (const key of [
    'spindleSpeed',
    'feedRate',
    'plungeRate',
    'stepdown',
    'stepover',
    'finishFeedRate',
  ])
    if (key in c) issues.positive(`cutting.${key}`, c[key]!)
  issues.positive('heights.retractHeight', input.heights.retractHeight)
  if (!(input.heights.clearanceHeight > input.heights.retractHeight))
    issues.rule(
      'invariant',
      'heights.clearanceHeight',
      'greaterThan',
      'clearanceHeight must be > retractHeight',
      {
        clearanceHeight: input.heights.clearanceHeight,
        retractHeight: input.heights.retractHeight,
      },
    )
  return issues
}

/**
 * Levels from `top` down to `bottom` in equal steps of at most `stepdown` (the last one is
 * `bottom` exactly); empty if there is nothing to cut.
 */
export function levels(top: number, bottom: number, stepdown: number): number[] {
  const depth = top - bottom
  if (depth <= 1e-9) return []
  const n = Math.max(1, Math.ceil(depth / stepdown - 1e-9))
  return Array.from({ length: n }, (_, k) => (k === n - 1 ? bottom : top - (depth * (k + 1)) / n))
}

/** Where `cutLevels` starts: `top`, or the material's top below it (not below `bottom`). */
export function cutTop(top: number, bottom: number, material?: MaterialBand): number {
  return material?.top === undefined ? top : Math.max(bottom, Math.min(top, material.top))
}

/**
 * Levels of a milled cut from `top` down to `bottom` (`levels`) over the material earlier cuts
 * left (DF61, `GeneratorInput.material`): they start at the material's top when it lies below
 * `top` (equal steps from there, so the passes above it, wholly in air, are gone), and a level
 * whose slab (from the level above down to it) lies wholly below the material's bottom is
 * skipped. The floor stays the operation's; at least one level is kept.
 * Doc: docs/modes/plan-v0.2.md#material-left-for-later-cuts-df61
 */
/**
 * PW6 spring pass: the finishing levels with the last one repeated (one more lap at full size,
 * no stock left, to take out the tool's spring); `levels` unchanged without one.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw6
 */
export function springLevels(levels: readonly number[], spring: true | undefined): number[] {
  return spring === true && levels.length > 0 ? [...levels, levels.at(-1)!] : [...levels]
}

export function cutLevels(
  top: number,
  bottom: number,
  stepdown: number,
  material?: MaterialBand,
): number[] {
  const start = cutTop(top, bottom, material)
  const zs = levels(start, bottom, stepdown)
  const below = material?.bottom
  if (below === undefined) return zs.length > 0 || start >= top ? zs : [bottom]
  const out: number[] = []
  let above = start
  for (const z of zs) {
    if (above > below + 1e-9) out.push(z)
    above = z
  }
  return out.length > 0 || zs.length === 0 ? out : [zs[0]!]
}

/**
 * DF1213: the floor (mm) that holds a part while its walls are finished: a roughing pass's skin
 * (`DEFAULT_SKIN`, the larger of its two units), so a floor that pass left is not cut twice.
 */
export const HOLD_FLOOR = 0.508
/** The thinnest floor (mm), where `HOLD_FLOOR` would take one level more: the default onion skin. */
export const HOLD_FLOOR_MIN = 0.3

/** DF1213: a through cut that finishes its walls before it cuts through (`holdLevels`). */
export interface HoldLevels {
  /** Where the roughing and the walls stop: the floor's top. */
  readonly floor: number
  readonly rough: readonly number[]
  /** The levels below it, cut at final size, the first of them through the floor. */
  readonly through: readonly number[]
}

/**
 * DF1213: the levels of a through cut from `top` down to `bottom` that leave a floor until the walls
 * are finished. As many levels as `cutLevels` gives, the roughing's as deep as `stepdown` allows, so
 * the last one is thin; the floor is at least `HOLD_FLOOR` (`HOLD_FLOOR_MIN` where that saves a level; half the
 * material, when thinner). A cut
 * of one level gets a second one, unless what lies above `top` was cleared before (`cleared`): the
 * whole level is then the floor. `partBottom`: the underside of what holds the part. Undefined when
 * nothing is left to hold it. Doc: docs/modes/plan-v0.1.md#walls-before-the-cut-through-df1213
 */
export function holdLevels(
  top: number,
  bottom: number,
  stepdown: number,
  partBottom: number,
  material: MaterialBand | undefined,
  cleared = false,
): HoldLevels | undefined {
  const start = cutTop(top, bottom, material)
  const under = Math.max(partBottom, material?.bottom ?? -Infinity)
  const thick = start - under
  if (!(thick > 1e-6)) return undefined
  const n = levels(start, bottom, stepdown).length
  const lowest = under + Math.min(HOLD_FLOOR, thick / 2)
  const thin = under + Math.min(HOLD_FLOOR_MIN, thick / 2)
  let floor = n === 1 && cleared ? start : Math.max(lowest, start - Math.max(1, n - 1) * stepdown)
  // a slightly thinner floor where one level then still goes through it
  if (n > 1 && floor - bottom > stepdown + 1e-9 && bottom + stepdown >= thin)
    floor = bottom + stepdown
  const below = material?.bottom === undefined ? undefined : { bottom: material.bottom }
  return {
    floor,
    rough: levels(start, floor, stepdown),
    through: cutLevels(floor, bottom, stepdown, below),
  }
}

/** DF1178: the cutting values where rows are not all bounded by the stepover: the slot's depth. */
export function unboundedCutting(c: CuttingParams): CuttingParams {
  const { firstRowStepdown, ...rest } = c
  return firstRowStepdown === undefined ? c : { ...rest, stepdown: firstRowStepdown }
}

/**
 * DF1178: the depths row `i` of a level from `top` down to `z` is cut at: the first row, a slot,
 * in steps of `firstRowStepdown`; every other (and all without it) at `z` alone.
 */
export function rowDepths(i: number, top: number, z: number, c: CuttingParams): number[] {
  return i > 0 || c.firstRowStepdown === undefined ? [z] : levels(top, z, c.firstRowStepdown)
}

/**
 * One step per pass (docs/architecture/workers.md#abort-and-pause): `pass(k)` reports pass k
 * (0-based) of `total` and returns `Err(op.aborted)` once aborted.
 */
export function passSteps(steps: Steps, total: number): (k: number) => AppResult<void> {
  return (k) => steps.step({ done: k, total, label: `pass ${k + 1}/${total}` })
}

export function toolpath(
  input: GeneratorInput<unknown, unknown, { spindleSpeed: number }>,
  passes: Pass[],
): Toolpath {
  return {
    planOperationId: input.planOperationId,
    tool: input.tool.id,
    spindleSpeed: input.cutting.spindleSpeed,
    passes,
    stats: toolpathStats(passes, input.maxFeedRate, input.planner),
  }
}

/**
 * AC3: the cutting values for offset rings: an adaptive pass's slot values (doc above), else
 * `c` itself.
 */
export function offsetCutting(c: CuttingParams): CuttingParams {
  if (c.adaptive === undefined) return c
  const { adaptive: a, ...rest } = c
  return {
    ...rest,
    feedRate: a.slotFeedRate,
    plungeRate: Math.min(c.plungeRate, a.slotPlungeRate),
    stepdown: a.slotStepdown,
    stepover: a.slotStepover,
  }
}

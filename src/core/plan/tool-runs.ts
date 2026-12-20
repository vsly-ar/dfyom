/**
 * A setup's tool runs (hardening DF66): its plan operations split where the tool copy changes, and
 * the tool changes the operator makes for it, the one at the setup start included unless the tool
 * stays in the spindle from the setup before (DF65).
 * Doc: docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66
 */
import type { ClassStats } from '../toolpath/model'
import { addClassStats, NO_CLASS_STATS } from '../toolpath/stats'
import { machiningSections } from './passes/sections'
import { isLaserMark } from './aids'
import type { PassDTO, PlanOperationDTO, SetupDTO } from './plan.dto'

/** What a run needs of an operation: its tool copy (plan DTOs, or the agent summary's rows). */
type WithTool = { readonly tool?: string | undefined } & Partial<
  Pick<PlanOperationDTO, 'source' | 'aid'>
>

/** Whether an operation is already cut (DF135: `cutTest` of the plan's part); default none. */
type IsCut<T> = (op: T) => boolean
const NONE_CUT = () => false

export interface ToolRun<T extends WithTool = PlanOperationDTO> {
  /** The tool copy's snapshot id; undefined: an operation without a tool (a run of its own). */
  readonly tool: string | undefined
  readonly operations: readonly T[]
  /** Index of the run's first operation in the setup. */
  readonly start: number
}

/**
 * Consecutive operations with the same tool; each operation without a tool is a run of its own.
 * Already-cut operations (DF135, `isCut`) are in no run: they are not in the program
 * (docs/modes/cut-state.md#what-a-cut-operation-means-in-its-plan). Laser marks (DF234 LZ4) have no
 * tool and need no tool change: the switch to the laser is the program's head change.
 */
export function toolRuns<T extends WithTool>(
  operations: readonly T[],
  isCut: IsCut<T> = NONE_CUT,
): ToolRun<T>[] {
  const runs: { tool: string | undefined; operations: T[]; start: number }[] = []
  operations.forEach((op, i) => {
    if (isCut(op) || isLaserMark(op)) return
    const last = runs.at(-1)
    if (last !== undefined && op.tool !== undefined && last.tool === op.tool)
      last.operations.push(op)
    else runs.push({ tool: op.tool, operations: [op], start: i })
  })
  return runs
}

type Setups<T extends WithTool = WithTool> = readonly {
  readonly operations: readonly T[]
  /** PW7: the setup's passes (a plan DTO's); their order is the machining order. */
  readonly passes?: readonly PassDTO[]
}[]

/**
 * A setup's operations in machining order, once per section (Plan workbench PW7,
 * `machiningSections`): an operation whose passes are apart in the pass order is machined more
 * than once. Without passes (the agent summary's rows), the operations' order.
 */
function machined<T extends WithTool>(setup: Setups<T>[number] | undefined): readonly T[] {
  if (setup === undefined) return []
  if (setup.passes === undefined || setup.passes.length === 0) return setup.operations
  const byId = new Map(setup.operations.map((o) => [(o as { id?: string }).id, o]))
  return machiningSections(setup as unknown as SetupDTO).flatMap((x) => {
    const op = byId.get(x.planOperationId)
    return op === undefined ? [] : [op]
  })
}

/**
 * The tool that stays in the spindle into setup `index` from the setup before, if its first
 * in machining order (already-cut operations are not in the program, DF135).
 */
export function carriedTool<T extends WithTool>(
  setups: Setups<T>,
  index: number,
  isCut: IsCut<T> = NONE_CUT,
): string | undefined {
  const uncut = (i: number) => machined(setups[i]).filter((o) => !isCut(o) && !isLaserMark(o))
  const first = uncut(index)[0]?.tool
  const before = index > 0 ? uncut(index - 1).at(-1)?.tool : undefined
  return first !== undefined && first === before ? first : undefined
}

/**
 * Tool changes of setup `index`: one per run, less the start when the tool is carried over.
 * `setups`: the plan's as machined (`machiningDTO`), so an own-tool pass counts its change (DF979).
 */
export function setupToolChanges<T extends WithTool>(
  setups: Setups<T>,
  index: number,
  isCut: IsCut<T> = NONE_CUT,
): number {
  const runs = toolRuns(machined(setups[index]), isCut).length
  return carriedTool(setups, index, isCut) === undefined ? runs : runs - 1
}

/**
 * The time a tool run's links save (s): the lowered links into its operations after the first
 * (`indices`: the run's positions in the setup). A run's time is its toolpaths' estimates minus
 * this, as the setup's is minus the summary's `savedSeconds` (one source: the links summary of
 * `plan.warning.list`, DF64 L3, docs/modes/safe-links.md#where-it-runs).
 */
export function runLinkSavings(
  lowered: readonly { readonly index: number; readonly savedSeconds: number }[],
  indices: readonly number[],
): number {
  const own = new Set(indices)
  // links into the run's operations after its first (a cut operation between them is no break, DF135)
  const first = Math.min(...indices)
  let saved = 0
  for (const l of lowered) if (own.has(l.index) && l.index !== first) saved += l.savedSeconds
  return saved
}

/**
 * The time a tool run's raised runs add (s, DF225 T2): the travel pass's raised runs inside its
 * operations (`indices`: the run's positions in the setup). Added to the run's time as its links'
 * savings are subtracted; the setup's adds the summary's `raisedSeconds`.
 */
export function runRaisedSeconds(
  raised: readonly { readonly index: number; readonly seconds: number }[],
  indices: readonly number[],
): number {
  const own = new Set(indices)
  let added = 0
  for (const r of raised) if (own.has(r.index)) added += r.seconds
  return added
}

/** The links summary's per-operation rows the class totals need (`plan.warning.list`). */
export interface RunLinkRows {
  readonly lowered: readonly {
    readonly index: number
    readonly savedSeconds: number
    readonly savedLength: number
  }[]
  readonly raisedRuns: readonly {
    readonly index: number
    readonly seconds: number
    readonly length: number
  }[]
}

/**
 * A tool run's time and length per role class (DF225 U2, docs/modes/plan-v0.1.md#time-and-length-by-class):
 * its toolpaths' `stats.byClass`, the non-cutting class less what its lowered links save and plus
 * what its raised runs add (the links and the raised runs are rapids: `approach`, `retract`,
 * `traverse`), as the run's time. `indices`: the run's positions in the setup; `links`: the setup's
 * rows, absent while its links are unknown (the toolpaths as generated). A setup's totals are the
 * sum of its runs' (links never cross a tool change).
 */
export function runClassStats(
  stats: readonly ClassStats[],
  links: RunLinkRows | undefined,
  indices: readonly number[],
): ClassStats {
  const sum = stats.reduce(addClassStats, NO_CLASS_STATS)
  if (links === undefined || indices.length === 0) return sum
  const own = new Set(indices)
  const first = Math.min(...indices)
  let seconds = sum.nonCutting.seconds
  let length = sum.nonCutting.length
  for (const l of links.lowered)
    if (own.has(l.index) && l.index !== first) {
      seconds -= l.savedSeconds
      length -= l.savedLength
    }
  for (const r of links.raisedRuns)
    if (own.has(r.index)) {
      seconds += r.seconds
      length += r.length
    }
  return { ...sum, nonCutting: { seconds: Math.max(0, seconds), length: Math.max(0, length) } }
}

/**
 * A tool run's minimum stickout (mm, hardening DF130): the largest of its operations' (the
 * operator chucks the tool once per tool change); undefined when none is known (no tool).
 * Doc: docs/modes/plan-v0.1.md#minimum-stickout-hardening-df130
 */
export function runStickoutNeeded(
  needed: readonly (number | null | undefined)[],
): number | undefined {
  let max: number | undefined
  for (const v of needed) if (typeof v === 'number' && (max === undefined || v > max)) max = v
  return max
}

/** The minimum stickout as shown (DF130): rounded up to 0.1 mm, or 0.01 in in inch units. */
export function shownStickout(mm: number, inch: boolean): number {
  return inch ? Math.ceil((mm / 25.4) * 100 - 1e-6) / 100 : Math.ceil(mm * 10 - 1e-6) / 10
}

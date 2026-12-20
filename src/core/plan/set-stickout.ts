/**
 * Setting a tool's stickout in a plan (hardening DF945 TS3, DF966): one value per tool copy, kept
 * on every operation, own-tool pass (roughing, decorative, skin) and Z0 tool that uses it, so whichever is
 * read first has it.
 * Doc: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
 *
 * Pure: edits the plan DTO it is given (a command's draft).
 */
import type { Issue } from '../../shared/errors/app-error'
import type { Option } from '../../shared/result'
import { resolveHolder } from '../library/holder'
import type { Machine } from '../library/machine'
import { stickoutStop, toolLengthsOf } from '../library/stickout'
import type { Tool } from '../library/tool'
import { Quantity } from '../quantity/quantity'
import type { PassDTO, PlanDTO, PlanOperationDTO } from './plan.dto'

type StickoutDTO = NonNullable<PlanOperationDTO['stickout']>

/** Float noise (mm) the limits ignore. */
const EPS = 1e-6

/** Where the tool's shank bottoms out in this machine's (or its own) collet; None: not known. */
export const toolStop = (tool: Tool, machine: Option<Machine>): Option<number> =>
  stickoutStop(
    toolLengthsOf(tool),
    resolveHolder(tool, machine).andThen((h) => h.colletDepth.map((q) => q.canonical)),
  )

/** "the shank ends at the bottom of the collet bore at 38.5 mm out (overall length − collet depth)". */
export const stopText = (stop: number): string =>
  `the tool goes no further in than ${Math.ceil(stop * 100 - EPS) / 100} mm out: its shank ends at the bottom of the collet bore there (overall length minus collet depth)`

/** Why `tool` can't be set to `stickout` mm, if so. */
export function stickoutIssue(
  stickout: number,
  tool: Tool | undefined,
  machine: Option<Machine>,
  path: (string | number)[],
): Issue | undefined {
  const oal = tool?.overallLength.canonical ?? Infinity
  if (stickout <= 0 || stickout >= oal)
    return {
      path,
      rule: 'stickoutRange',
      message: 'must be > 0 and < the overall length',
      ...(tool === undefined ? {} : { params: { max: oal } }),
    }
  const stop = tool === undefined ? 0 : toolStop(tool, machine).unwrapOr(0)
  return stickout < stop - EPS
    ? { path, rule: 'stickoutStop', message: stopText(stop), params: { stop } }
    : undefined
}

/** A plain copy (works on Immer drafts). */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

type ToolUser = { tool?: string | undefined; stickout?: StickoutDTO | undefined }

const put = (on: ToolUser, value: StickoutDTO | undefined) => {
  if (value === undefined) delete on.stickout
  else on.stickout = plain(value)
}

/** The operations, own-tool passes and Z0 tools (DF831) that use tool copy `toolId`. */
const usersOf = (plan: Pick<PlanDTO, 'setups'>, toolId: string): ToolUser[] =>
  plan.setups.flatMap((s) => [
    ...s.operations.filter((o) => o.tool === toolId),
    ...s.passes.filter((p) => p.tool === toolId),
    ...(s.zeroTool?.tool === toolId ? [s.zeroTool] : []),
  ])

/**
 * The stickout set for tool copy `toolId`. A plan saved with several keeps the longest, which
 * reaches every cut that was planned with it.
 */
export function setStickoutOf(
  plan: Pick<PlanDTO, 'setups'>,
  toolId: string,
): StickoutDTO | undefined {
  const mm = (s: StickoutDTO) => Quantity.fromDTO(s).mapOr(0, (q) => q.canonical)
  let best: StickoutDTO | undefined
  for (const { stickout } of usersOf(plan, toolId))
    if (stickout !== undefined && (best === undefined || mm(stickout) > mm(best))) best = stickout
  return best
}

/** Sets tool copy `toolId`'s stickout wherever the plan uses it; undefined: the recommended one. */
export function setToolStickout(
  plan: PlanDTO,
  toolId: string,
  value: StickoutDTO | undefined,
): void {
  for (const u of usersOf(plan, toolId)) put(u, value)
}

/**
 * `user` (an operation or an own-tool pass) changes to tool copy `toolId`: it takes the stickout
 * set for that tool. One set for another tool says nothing about this one, so it goes; the same
 * library tool copied again keeps it.
 */
export function changeTool(plan: PlanDTO, user: ToolUser, toolId: string | undefined): void {
  if (user.tool === toolId) return
  const item = (id: string | undefined) => plan.snapshots.find((s) => s.id === id)?.libraryItemId
  const known = toolId === undefined ? undefined : setStickoutOf(plan, toolId)
  const same =
    toolId !== undefined && item(toolId) !== undefined && item(toolId) === item(user.tool)
  if (known !== undefined || !same) put(user, known)
  if (toolId === undefined) delete user.tool
  else user.tool = toolId
}

/**
 * The stickout set for the operation a pass adds: its own tool's (DF966), else its target's when
 * it is cut with the same tool copy (DF945).
 */
export function passStickout(
  target: PlanOperationDTO,
  pass: PassDTO,
): Pick<PlanOperationDTO, 'stickout'> {
  const set =
    pass.stickout ?? (target.tool === (pass.tool ?? target.tool) ? target.stickout : undefined)
  return set === undefined ? {} : { stickout: set }
}

/**
 * Whether the tool a Z zero was set with (`followZeroTool`) is the one a program begins with
 * (hardening DF1628). Pure, headless.
 * Doc: docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
 */
import { z } from 'zod'
import { splitStickout } from '../post/grbl/stickout-text'
import { toolChangeOnLine, type SenderProgram } from './grbl/sender'
import { ZeroToolSchema, type ZeroTool } from './host/protocol'
import { toolStickout, type SpindleTool } from './spindle-tool'

/** The tool a program begins with, as far as it says. */
export const FirstToolSchema = z.object({
  ...ZeroToolSchema.shape,
  /** Its identities (`spindleToolKey`); none for a file. */
  keys: z.array(z.string()),
})
export type FirstTool = z.output<typeof FirstToolSchema>

/** The first tool of `program`, whose tool change is on 1-based `line`. */
export function firstToolOf(
  program: Pick<SenderProgram, 'lines' | 'toolChanges'>,
  line: number | undefined = program.toolChanges?.[0]?.line,
): FirstTool | undefined {
  const at = line ?? program.lines.findIndex((_l, i) => isChange(program.lines, i + 1)) + 1
  const tc = toolChangeOnLine(program.lines, at)
  if (tc === undefined) return undefined
  // a number's runs may differ in stickout: any of them may be the one
  const keys = (program.toolChanges ?? []).filter((t) => t.n === tc.n).flatMap((t) => t.key ?? [])
  const { name, stickout } = tc
  return { name, ...(stickout === undefined ? {} : { stickout }), keys }
}
const isChange = (lines: readonly string[], line: number) =>
  toolChangeOnLine(lines, line) !== undefined

/** A tool as the dialogs name it. */
export function namedTool(tool: SpindleTool): ZeroTool {
  const stickout = toolStickout(tool.key)
  // the program's marker may have it too
  return { name: splitStickout(tool.name).name, ...(stickout === undefined ? {} : { stickout }) }
}

/**
 * The tool the zero was set with, when that is certainly another than `first`: another name, or
 * another stickout. The same name and stickout with another identity (a tool edited in the library)
 * may well be the same bit: nothing is claimed.
 */
export function otherZeroTool(
  set: SpindleTool | undefined,
  first: FirstTool | undefined,
): ZeroTool | undefined {
  if (set === undefined || first === undefined || first.keys.includes(set.key)) return undefined
  const was = namedTool(set)
  const moved =
    was.stickout !== undefined &&
    first.stickout !== undefined &&
    Math.abs(was.stickout - first.stickout) > SAME_STICKOUT_MM
  return was.name !== first.name || moved ? was : undefined
}
/** Programs write stickouts with two decimals. */
const SAME_STICKOUT_MM = 0.011

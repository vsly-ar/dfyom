/**
 * The tools of one setup's program in the order it takes them (hardening DF972), numbered as the
 * exported program numbers them: read from the plan as it is machined, so a roughing, decorative
 * or skin pass's own tool counts and the pass order decides, without generating a toolpath.
 * Doc: docs/modes/run-layout.md#tools-of-the-setup-df972
 *
 * Pure and headless; mm.
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { Tool } from '../library/tool'
import { cutTest } from './cut'
import { focusCountsFrom, laserOnly, zeroToolOf } from './laser-marks'
import { machiningDTO } from './passes/roughing'
import { machiningSections, type MachiningSection } from './passes/sections'
import type { LoadedPlan } from './plan'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from './plan.dto'
import { toolStickout } from './stickout'
import { toolRuns, type ToolRun } from './tool-runs'

/** A plan operation where the program cuts it: whole, or one section of its passes (PW7). */
export type ProgramStep = PlanOperationDTO & { readonly section: MachiningSection }

/** A setup as it is machined, and its program's tool runs (DF979). */
export interface SetupProgram {
  /** The plan as machined (`machiningDTO`): its own-tool passes are operations. */
  readonly plan: PlanDTO
  readonly setup: SetupDTO
  readonly runs: readonly ToolRun<ProgramStep>[]
}

/**
 * The tool runs of setup `setupId`'s program: own-tool passes are steps of their own
 * (`ownerPlanOperation` names the operation they belong to), in the pass order. Already-cut
 * operations and the laser's are in none. Undefined for an unknown setup.
 * Doc: docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66
 */
export function setupProgram(plan: PlanDTO, setupId: string): SetupProgram | undefined {
  const view = machiningDTO(plan)
  const setup = view.setups.find((s) => s.id === setupId)
  if (setup === undefined) return undefined
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  const steps = machiningSections(setup).flatMap((section): ProgramStep[] => {
    const op = byId.get(section.planOperationId)
    return op === undefined ? [] : [{ ...op, section }]
  })
  return { plan: view, setup, runs: toolRuns(steps, cutTest(view.design.part)) }
}

/**
 * The tool copies setup `setupId` mills with, one entry per tool run: a tool that comes back after
 * another is named again (a setup that mills nothing: `setupTools`).
 */
export const programToolRuns = (plan: PlanDTO, setupId: string): string[] =>
  (setupProgram(plan, setupId)?.runs ?? []).flatMap((r) => (r.tool === undefined ? [] : [r.tool]))

/** The same, each tool copy once at its first use: its number in the program is its place + 1. */
export const programToolOrder = (plan: PlanDTO, setupId: string): string[] => [
  ...new Set(programToolRuns(plan, setupId)),
]

/** A tool of a setup's program. */
export interface SetupTool {
  /** Its number in the program (1, 2, … by first use). */
  readonly n: number
  /** The tool copy's snapshot id. */
  readonly toolId: string
  readonly tool: Tool
  /** Its stickout in the plan (mm); absent when it is not known. */
  readonly stickout?: number
  /** A laser's focus counts from its tip (DF945): no longer and no shorter. */
  readonly exact?: true
}

/**
 * The tools of `setup`'s program; of a setup that mills nothing (DF831) the tool put in to take Z0,
 * or `leg`: the laser's leg takes it and there is no tool.
 */
export function setupTools(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): readonly SetupTool[] | 'leg' {
  if (laserOnly(setup)) {
    const zero = zeroToolOf(plan, setup, port)?.tool
    if (zero === undefined) return []
    if (zero.zeroing === 'leg') return 'leg'
    const tool = plan.tools.get(zero.snapshotId)
    if (tool === undefined) return []
    const { stickout } = zero
    return [
      {
        n: 1,
        toolId: zero.snapshotId,
        tool,
        ...(stickout === undefined ? {} : { stickout, exact: true as const }),
      },
    ]
  }
  return programToolOrder(plan.dto, setup.id).flatMap((toolId, i): SetupTool[] => {
    const tool = plan.tools.get(toolId)
    // a copy that does not load keeps its number
    if (tool === undefined) return []
    const stickout = toolStickout(plan, toolId, port).mapOr<number | undefined>(
      undefined,
      (s) => s.stickout,
    )
    return [
      {
        n: i + 1,
        toolId,
        tool,
        ...(stickout === undefined ? {} : { stickout }),
        ...(stickout !== undefined && focusCountsFrom(plan, toolId, stickout, port)
          ? { exact: true as const }
          : {}),
      },
    ]
  })
}

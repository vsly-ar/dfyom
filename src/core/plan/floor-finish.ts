/**
 * FP1: what a facing leaves for its floor pass when that pass has a tool of its own
 * (`<op>_floor` in the machining view, passes/floor-tool.ts). Nothing when that pass is not cut: a
 * refused one, or one marked as cut already; the facing then goes to the face by itself.
 * Doc: docs/modes/covering-finish.md#a-tool-of-its-own
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { ToolpathTool } from '../toolpath/model'
import { toolpathTool } from '../toolpath/inputs'
import { cutTest } from './cut'
import { evaluateOperation, type EvaluatedOperation } from './evaluate'
import { coverReach, isCoverPattern } from './passes/cover'
import { floorPlanOperationId } from './passes/floor-tool'
import type { LoadedPlan } from './plan'

export interface FloorFinish {
  /** The stock the facing leaves above its face (mm). */
  readonly leave: number
  /** How far past the face's outline the floor pass cuts at least (mm); 0: as the facing. */
  readonly reach: number
  /** FP6: the floor pass covers with this tool at this stepover (mm). */
  readonly cover?: {
    readonly tool: Pick<ToolpathTool, 'diameter' | 'cornerRadius'>
    readonly stepover: number
  }
}

export function floorFinishOf(
  plan: LoadedPlan,
  op: Pick<EvaluatedOperation, 'id'>,
  port: Region2dPort | undefined,
): FloorFinish | undefined {
  const own = plan.operations.find((o) => o.id === floorPlanOperationId(op.id))
  if (own === undefined || cutTest(plan.dto.design.part)(own)) return undefined
  const e = evaluateOperation(plan, own, undefined, undefined, undefined, port)
  if (e.strategy.kind !== 'facing' || e.findings.some((f) => f.severity === 'error'))
    return undefined
  const leave = e.strategy.floorAllowance
  if (leave === undefined || e.tool.isNone()) return undefined
  const stepover = e.passFeeds.find((p) => p.pass === 'floor')?.fields.stepover
  if (!isCoverPattern(e.strategy.floorPattern) || stepover?.isSome() !== true)
    return { leave, reach: 0 }
  const { diameter, cornerRadius } = toolpathTool(e.tool.unwrap(), own.tool ?? '')
  const cover = { tool: { diameter, cornerRadius }, stepover: stepover.unwrap().value }
  return { leave, reach: coverReach(cover.stepover, diameter), cover }
}

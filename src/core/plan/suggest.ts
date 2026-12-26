/**
 * `plan.tool.suggest`: library tools that pass the tool checks of a plan operation, ranked by
 * the design's tool (its library item → matching type and diameter) → no shank rub, no flutes
 * that clog (`feeds.manyFlutes`) → preset for the stock's
 * material class → already used in this plan → largest size → shortest reach → largest diameter
 * (sizes and reach as the design's auto choice, hardening DF55).
 * Doc: docs/modes/plan-v0.1.md#tool-assignment-and-checks,
 * docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field
 */
import { None, type Option } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { MATERIAL_CLASS_WORDS } from '../library/item'
import type { LibraryItem } from '../library/library-item'
import { Tool } from '../library/tool'
import { sizeClasses, toolReach } from '../design/tool-choice'
import type { PlanWarning } from './checks'
import { isDesignTool, matchesDesign, planDesignTool, type PlanDesignTool } from './design-tool'
import { evaluateOperation } from './evaluate'
import { ownerPlanOperation } from './passes/roughing'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO } from './plan.dto'

export interface ToolSuggestion {
  readonly toolLibraryItemId: string
  readonly name: string
  readonly diameter: number
  /** The library item the design's specific tool was taken from. */
  readonly designTool: boolean
  /** Same type and diameter (and RE) as the design's tool within 0.01 mm. */
  readonly matchesDesign: boolean
  readonly hasPreset: boolean
  readonly usedInPlan: boolean
  /** Why it ranks where it does, e.g. "has a preset for aluminium". */
  readonly reasons: readonly string[]
}

/** Findings that disqualify a tool: the tool and reach checks, not missing feeds or strategy. */
const DISQUALIFYING = new Set(['tool', 'stickout', 'stepdown'])

/**
 * The first check `tool` fails for the plan operation (judged with its max stickout and its own
 * preset), or undefined when it passes. Without `tool`: the operation as assigned (its tool,
 * stickout and preset). With the 2D port the width checks of general shapes count (T3).
 */
export function failedCheck(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  tool?: Tool,
  port?: Region2dPort,
): PlanWarning | undefined {
  return disqualifying(judge(plan, op, tool, port))
}

function judge(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  tool: Tool | undefined,
  port: Region2dPort | undefined,
): readonly PlanWarning[] {
  // a candidate is judged without the chosen preset (evaluateOperation ignores it then)
  const { stickout: _s, ...base } = op
  return tool === undefined
    ? evaluateOperation(plan, op, undefined, undefined, port).findings
    : evaluateOperation(plan, base, tool, undefined, port).findings
}

const disqualifying = (findings: readonly PlanWarning[]): PlanWarning | undefined =>
  findings.find(
    (f) =>
      f.severity === 'error' &&
      f.field !== undefined &&
      DISQUALIFYING.has(f.field) &&
      f.rule !== 'unresolved',
  )

/** Ranked candidates among `items` (tool items of the library) for one plan operation. */
export function suggestTools(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  items: readonly LibraryItem[],
  port?: Region2dPort,
): ToolSuggestion[] {
  const materialClass = plan.stock.material.class
  // DF1133: the design's tool field is the operation's, not that of a pass with its own tool
  const design: Option<PlanDesignTool> =
    ownerPlanOperation(op.id) === undefined ? planDesignTool(plan, op) : None
  const used = new Set(
    plan.dto.snapshots.filter((s) => s.kind === 'tool').map((s) => s.libraryItemId),
  )
  const out: ToolSuggestion[] = []
  // DF977: tools that cut deeper than their flutes, the shank rubbing the wall
  const rubs = new Set<string>()
  // TP4, SF10: tools the plan would warn about in this very operation
  const clogs = new Set<string>()
  for (const item of items) {
    const tool = item.values
    if (!(tool instanceof Tool)) continue
    const findings = judge(plan, op, tool, port)
    if (disqualifying(findings) !== undefined) continue
    if (findings.some((f) => f.rule === 'shankRub')) rubs.add(item.id)
    if (findings.some((f) => f.code === 'feeds.manyFlutes')) clogs.add(item.id)
    const designTool = design.mapOr(false, (d) => isDesignTool(item, d))
    const matches = design.mapOr(false, (d) => matchesDesign(tool, d))
    const hasPreset = tool.presets.some((p) =>
      p.materialClass.mapOr(false, (c) => c === materialClass),
    )
    const usedInPlan = used.has(item.id)
    const label = design.mapOr('', (d) => d.label)
    const reasons = [
      ...(designTool ? ["the design's tool"] : matches ? [`matches the design's ${label}`] : []),
      ...(hasPreset ? [`has a preset for ${MATERIAL_CLASS_WORDS[materialClass]}`] : []),
      ...(usedInPlan ? ['already used in this plan (fewer tool changes)'] : []),
      `diameter ${tool.diameter.canonical} mm`,
      ...(clogs.has(item.id) ? ['its flutes clog with aluminium chips here'] : []),
    ]
    out.push({
      toolLibraryItemId: item.id,
      name: tool.name,
      diameter: tool.diameter.canonical,
      designTool,
      matchesDesign: matches,
      hasPreset,
      usedInPlan,
      reasons,
    })
  }
  // DF55: within a size (diameters within 6 %) the shortest reach, as the design's auto choice
  const size = sizeClasses(out.map((c) => c.diameter))
  const cls = (c: ToolSuggestion) => size.get(c.diameter) ?? 0
  const reachOf = new Map(
    items.flatMap((i) => (i.values instanceof Tool ? [[i.id, toolReach(i.values)] as const] : [])),
  )
  const reach = (c: ToolSuggestion) => reachOf.get(c.toolLibraryItemId) ?? 0
  return out.sort(
    (a, b) =>
      Number(b.designTool) - Number(a.designTool) ||
      Number(b.matchesDesign) - Number(a.matchesDesign) ||
      Number(rubs.has(a.toolLibraryItemId)) - Number(rubs.has(b.toolLibraryItemId)) ||
      Number(clogs.has(a.toolLibraryItemId)) - Number(clogs.has(b.toolLibraryItemId)) ||
      Number(b.hasPreset) - Number(a.hasPreset) ||
      Number(b.usedInPlan) - Number(a.usedInPlan) ||
      cls(a) - cls(b) ||
      reach(a) - reach(b) ||
      b.diameter - a.diameter ||
      a.toolLibraryItemId.localeCompare(b.toolLibraryItemId),
  )
}

/**
 * DF1404: a groove whose design operation has a V-bit of one angle and that the plan cuts with a
 * V-bit of another. A Line is cut at the design's depth whatever the tool, so its groove, and the
 * chamfer a line along an edge leaves, come out wider or narrower than the model shows. Chamfers
 * and a layer joint's grooves refuse such a tool (`angle`), so only Lines can have it.
 * Doc: docs/modes/plan-v0.2.md#a-v-bit-of-another-angle-df1404
 */
import { lineCutter } from '../design/tool-choice'
import type { Region2dPort } from '../geometry/2d/port'
import { grooveWidth, lineMaxDepth } from '../geometry/line'
import { CHAMFER_ANGLE_TOLERANCE } from '../geometry/tool-fit'
import { toolpathTool } from '../toolpath/inputs'
import { cutterOf } from '../toolpath/line'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { planDesignTool } from './design-tool'
import type { LoadedPlan } from './plan'
import { planGeometry } from './through'

/** Widths this close (mm) are the same groove: a hairline engraving shows no difference. */
const SAME_WIDTH = 0.05

const round = (v: number): number => Math.round(v * 100) / 100

/** One finding per plan operation, for its Line whose width differs most. */
export function vBitAngleFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  const isCut = cutTest(plan.dto.design.part)
  const lines = plan.operations.filter(
    (op) => op.tool !== undefined && plan.tools.get(op.tool)?.type === 'chamferMill' && !isCut(op),
  )
  if (lines.length === 0) return []
  const geometry = planGeometry(plan, port)
  const snapshots = Object.fromEntries(plan.dto.snapshots.map((s) => [s.id, s]))
  const parts = new Map(plan.part.operations.map((o) => [o.id, o]))
  return lines.flatMap((op): PlanWarning[] => {
    const tool = plan.tools.get(op.tool!)!
    const cutter = cutterOf(toolpathTool(tool, op.tool!))
    if (cutter?.kind !== 'vBit') return []
    let found: PlanWarning | undefined
    let most = SAME_WIDTH
    for (const id of op.designOperationIds) {
      const g = geometry.get(id)
      const designOp = parts.get(id)
      // a through Line, or one between walls, is a flat end mill's
      if (g?.kind !== 'line' || g.cutter.kind !== 'vBit' || designOp === undefined) continue
      // the geometry of a plan knows no design tools: `g.cutter` is the default V-bit
      const own = lineCutter(designOp, snapshots)
      // without a tool in the design the plan's choice is nobody's mistake
      const designed = planDesignTool(plan, { ...op, designOperationIds: [id] })
      if (own.kind !== 'vBit' || designed.isNone()) continue
      if (Math.abs(cutter.angle - own.angle) <= CHAMFER_ANGLE_TOLERANCE) continue
      const depth = lineMaxDepth(g)
      const [width, designWidth] = [grooveWidth(cutter, depth), grooveWidth(own, depth)]
      const off = Math.abs(width - designWidth)
      if (off <= most) continue
      most = off
      const designTool = designed.unwrap().label
      found = {
        code: 'plan.vBitAngle',
        severity: 'warning',
        planOperationId: op.id,
        field: 'tool',
        rule: width > designWidth ? 'wider' : 'narrower',
        message:
          `${id} is cut with ${tool.name} (${round(cutter.angle)}°), its design has ${designTool} ` +
          `(${round(own.angle)}°): at ${round(depth)} mm deep the groove is ${round(width)} mm wide ` +
          `instead of ${round(designWidth)} mm; assign a ${round(own.angle)}° V-bit, or choose this one in the design`,
        params: {
          operation: id,
          tool: tool.name,
          angle: cutter.angle,
          designTool,
          designAngle: own.angle,
          depth,
          width,
          designWidth,
        },
      }
    }
    return found === undefined ? [] : [found]
  })
}

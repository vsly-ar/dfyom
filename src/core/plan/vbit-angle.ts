/**
 * DF1404: a groove whose design operation has a V-bit of one angle and that the plan cuts with a
 * V-bit of another. A Line is cut at the design's depth whatever the tool, so its groove, and the
 * chamfer a line along an edge leaves, come out wider or narrower than the model shows. Chamfers
 * and a layer joint's grooves refuse such a tool (`angle`), so only Lines can have it.
 * Doc: docs/modes/plan-v0.2.md#a-v-bit-of-another-angle-df1404
 */
import { lineCutter } from '../design/tool-choice'
import type { Region2dPort } from '../geometry/2d/port'
import { flattenLine, grooveWidth, lineChains, lineMaxDepth } from '../geometry/line'
import type { LineGeometry, OperationGeometry } from '../geometry/model'
import { CHAMFER_ANGLE_TOLERANCE } from '../geometry/tool-fit'
import { toolpathTool } from '../toolpath/inputs'
import { cutterOf } from '../toolpath/line'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { planDesignTool } from './design-tool'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO } from './plan.dto'
import { planGeometry } from './through'

/** Widths this close (mm) are the same groove: a hairline engraving shows no difference. */
const SAME_WIDTH = 0.05

/** How far (mm) a groove may stand out of the hole that takes it away. */
const HOLE_SLACK = 0.01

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
  const goneInHole = inHole(plan, geometry)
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
      // DF1411: a spot drilled with a V-bit, before its hole
      if (goneInHole(op, g, Math.max(width, designWidth) / 2)) continue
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

/**
 * DF1411: whether a drilled hole of the plan, from the same face and at least as deep, holds all of
 * a Line's groove of this half width: nothing of the groove is on the part then, whatever its width.
 */
function inHole(plan: LoadedPlan, geometry: ReadonlyMap<string, OperationGeometry>) {
  const holes = plan.setups.flatMap((setup) =>
    setup.operations.flatMap((op) =>
      op.tool === undefined
        ? []
        : op.designOperationIds.flatMap((id) => {
            const g = geometry.get(id)
            return g?.kind === 'drilling' ? [{ setup, g }] : []
          }),
    ),
  )
  return (op: PlanOperationDTO, line: LineGeometry, half: number): boolean => {
    if (holes.length === 0) return false
    const own = plan.setups.find((s) => s.operations.some((o) => o.id === op.id))
    if (own === undefined) return false
    const deepest = lineMaxDepth(line) - line.onZ
    const points = lineChains(line).lines.flatMap((l) => flattenLine(l))
    return (
      points.length > 0 &&
      holes.some(
        ({ setup, g }) =>
          // a tilted setup has a frame of its own
          (setup.id === own.id ||
            (setup.direction === own.direction &&
              setup.plane === undefined &&
              own.plane === undefined)) &&
          (g.bottom.kind === 'through' || g.bottom.depth - g.onZ >= deepest) &&
          points.every(
            (p) =>
              Math.hypot(p[0] - g.center[0], p[1] - g.center[1]) + half <=
              g.diameter / 2 + HOLE_SLACK,
          ),
      )
    )
  }
}

const VBIT = 'plan.vBitAngle'

/**
 * DF1411: the pair of V-bits a finding is about (the plan's and the design's); undefined for any
 * other finding. Operations with the same pair are one cause: one card, one export warning.
 */
export function vBitPair(w: Pick<PlanWarning, 'code' | 'params'>): string | undefined {
  if (w.code !== VBIT) return undefined
  const { tool, angle, designTool, designAngle } = w.params
  return [tool, angle, designTool, designAngle].join('\u0000')
}

/** What differs between the operations of one pair, listed in a folded finding's params. */
const EACH = ['operation', 'depth', 'width', 'designWidth'] as const

/**
 * DF1411: the export's warnings with one finding per pair of V-bits, at the place of its first.
 * It is that first finding, with the others named in its message; `params.count`, and as
 * comma-separated lists in one order `planOperations` and (`operations`, …) the values of `EACH`.
 */
export function foldVBitPairs(warnings: readonly PlanWarning[]): PlanWarning[] {
  const pairs = new Map<string, PlanWarning[]>()
  for (const w of warnings) {
    const pair = vBitPair(w)
    if (pair !== undefined) pairs.set(pair, [...(pairs.get(pair) ?? []), w])
  }
  return warnings.flatMap((w) => {
    const all = pairs.get(vBitPair(w) ?? '')
    if (all === undefined || all.length === 1) return [w]
    if (all[0] !== w) return []
    const others = all.slice(1).map((x) => x.params['operation'])
    const lists = EACH.map((k) => [`${k}s`, all.map((x) => x.params[k]).join(',')] as const)
    return [
      {
        ...w,
        message: `${w.message} (and ${others.length} more operation${others.length === 1 ? '' : 's'} with these V-bits: ${others.join(', ')})`,
        params: {
          ...w.params,
          count: all.length,
          planOperations: all.map((x) => x.planOperationId).join(','),
          ...Object.fromEntries(lists),
        },
      },
    ]
  })
}

/** One finding for several of one pair of V-bits (`params.count`): where the width differs most. */
export function vBitPairFinding(all: readonly PlanWarning[]): PlanWarning | undefined {
  const [first] = all
  if (first === undefined || first.code !== VBIT) return undefined
  const off = (w: PlanWarning) =>
    Math.abs(Number(w.params['width']) - Number(w.params['designWidth']))
  const worst = all.reduce((a, b) => (off(b) > off(a) ? b : a), first)
  return { ...worst, params: { ...worst.params, count: all.length } }
}

/** The findings `foldVBitPairs` made one of, for a list that names each operation. */
export function unfoldVBitPairs(warnings: readonly PlanWarning[]): PlanWarning[] {
  return warnings.flatMap((w) => {
    const ids = w.params['planOperations']
    if (w.code !== VBIT || typeof ids !== 'string') return [w]
    const folded = new Set(['count', 'planOperations', ...EACH.map((k) => `${k}s`)])
    const own = Object.fromEntries(Object.entries(w.params).filter(([k]) => !folded.has(k)))
    const lists = EACH.map((k) => [k, String(w.params[`${k}s`]).split(',')] as const)
    return ids.split(',').map((planOperationId, i) => ({
      ...w,
      planOperationId,
      params: {
        ...own,
        ...Object.fromEntries(
          lists.map(([k, v]) => [k, k === 'operation' ? v[i]! : Number(v[i])] as const),
        ),
      },
    }))
  })
}

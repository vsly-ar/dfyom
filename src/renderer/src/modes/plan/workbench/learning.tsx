// v0.7 PW16, the learning layer in the Plan dock (proposal § Learning layer): what the explain
// views get from the plan. A field's sketch (`paramViews`: stepover and scallop, ramp, helix, peck
// schedule, leads) from its current value and the pass's real tool; the pass's (i) on its field
// group (`usePassInfo`): its motion (`anim`), its levels (`sketch`), both from the pass's generated
// toolpath (the drawing's moves, a shared pass's other targets faint), and its article
// (`reference`, the Help window). Views open on a click only; nothing shows by itself.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw16
import { hasOwnTool } from '../../../../../core/plan/passes/fields'
import { isDecorType, type PassType } from '../../../../../core/plan/passes/model'
import { operationPasses, type FlatOperation } from '../../../../../core/plan/passes/persisted'
import { passVariant } from '../../../../../core/plan/labels'
import type { PlanDTO } from '../../../../../core/plan/plan.dto'
import type { StrategyKey } from '../../../../../core/plan/strategy'
import type { UnitSystem } from '../../../../../core/project/document'
import { stepoverForScallop } from '../../../../../core/toolpath/decorative'
import { toolpathTool } from '../../../../../core/toolpath/inputs'
import type { ToolpathTool } from '../../../../../core/toolpath/model'
import {
  HelixSketch,
  LeadSketch,
  PassLevelsSketch,
  PassMotionAnim,
  PeckSketch,
  RampSketch,
  ScallopSketch,
  type LeadInput,
  type PassPath,
} from '../../../explain'
import { explainMessages } from '../../../messages/explain'
import { planMessages } from '../../../messages/plan'
import type { HelpTip } from '../../../ui/info/help-tip'
import { useHelpLinks } from '../../../ui/info/HelpTipView'
import type { ActiveView } from '../../../ui'
import { loadedPlanOf, type PlanOperationView } from '../model'
import { usePlanData } from '../plan-store'
import {
  cutLevels,
  movesOfPass,
  oncePer,
  sectionBox,
  type PassMoves,
} from './drawing/drawing-model'
import { useDrawingToolpaths } from './drawing/useDrawingToolpaths'
import type { PassRow } from './workbench-model'

const v = explainMessages.views
const w = planMessages.workbench

/** The plan's tool copy `id` as the generators see it, and its name. */
export function planTool(
  plan: PlanDTO,
  units: UnitSystem,
  id: string | undefined,
): { tool: ToolpathTool; name: string } | undefined {
  if (id === undefined) return undefined
  const t = loadedPlanOf({ unitSystem: units }, plan)?.tools.get(id)
  return t === undefined ? undefined : { tool: toolpathTool(t, id), name: t.name }
}

/** Tools a stepover sketch draws (the end mills; a drill or a V-bit has no stepover). */
const ROW_TOOLS = new Set(['flatEndMill', 'bullNoseEndMill', 'ballEndMill', 'taperedBallEndMill'])

/** The stepover field's sketch: four neighbouring cuts of the tool, their scallop. */
export function stepoverViews(
  tool: { tool: ToolpathTool; name: string } | undefined,
  stepover: number | undefined,
  units: UnitSystem,
): readonly ActiveView[] | undefined {
  if (tool === undefined || stepover === undefined || !(stepover > 0)) return undefined
  if (!ROW_TOOLS.has(tool.tool.type)) return undefined
  return [
    {
      kind: 'sketch',
      label: v.scallop,
      render: () => (
        <ScallopSketch input={{ tool: tool.tool, toolName: tool.name, stepover }} units={units} />
      ),
    },
  ]
}

type Strategy = Readonly<Record<string, number | string>>
const num = (s: Strategy, key: string): number | undefined => {
  const x = s[key]
  return typeof x === 'number' && Number.isFinite(x) ? x : undefined
}

export interface ParamContext {
  readonly tool: { tool: ToolpathTool; name: string } | undefined
  /** One stepdown of the pass (mm). */
  readonly stepdown: number | undefined
  /** The pass's moves (its drill cycles' depths), if generated. */
  readonly moves: PassMoves | undefined
  readonly units: UnitSystem
}

/** A pass field's sketch views, from its resolved value (`strategy`) and the pass's context. */
export function paramViews(
  key: StrategyKey,
  strategy: Strategy,
  ctx: ParamContext,
): readonly ActiveView[] | undefined {
  const { units } = ctx
  const D = ctx.tool?.tool.diameter
  switch (key) {
    case 'rampAngle': {
      const angle = num(strategy, 'rampAngle')
      if (angle === undefined || ctx.stepdown === undefined || !(angle > 0)) return undefined
      const drop = ctx.stepdown
      return [
        {
          kind: 'sketch',
          label: v.ramp,
          render: () => <RampSketch angle={angle} drop={drop} units={units} />,
        },
      ]
    }
    case 'helixAngle':
    case 'helixDiameter': {
      const angle = num(strategy, 'helixAngle') ?? num(strategy, 'rampAngle')
      const hd = num(strategy, 'helixDiameter')
      if (angle === undefined || hd === undefined || D === undefined || ctx.stepdown === undefined)
        return undefined
      if (!(angle > 0) || !(hd > 0)) return undefined
      // the generators' helix: at most D wide (pocket.ts, region-pocket.ts)
      const diameter = Math.min(hd, D)
      const drop = ctx.stepdown
      return [
        {
          kind: 'sketch',
          label: v.helix,
          render: () => (
            <HelixSketch
              diameter={diameter}
              toolDiameter={D}
              angle={angle}
              drop={drop}
              units={units}
            />
          ),
        },
      ]
    }
    case 'peckDepth':
    case 'peckDecrement':
    case 'minPeck': {
      const peck = num(strategy, 'peckDepth')
      const drill = ctx.moves?.drills[0]
      if (peck === undefined || !(peck > 0) || drill === undefined) return undefined
      const input = {
        top: drill.top,
        bottom: drill.bottom,
        peck,
        decrement: num(strategy, 'peckDecrement'),
        minPeck: num(strategy, 'minPeck'),
        toolDiameter: D ?? 3,
      }
      return [
        {
          kind: 'sketch',
          label: v.pecks,
          render: () => <PeckSketch input={input} units={units} />,
        },
      ]
    }
    case 'lead':
    case 'leadRadius': {
      if (D === undefined) return undefined
      const lead = strategy['lead']
      const input: LeadInput = {
        lead: lead === 'line' || lead === 'none' ? lead : 'arc',
        leadRadius: num(strategy, 'leadRadius'),
        allowance: num(strategy, 'finishAllowance') ?? 0,
        toolDiameter: D,
      }
      return [
        {
          kind: 'sketch',
          label: v.leads,
          render: () => <LeadSketch input={input} units={units} />,
        },
      ]
    }
    case 'pitch':
    case 'scallop': {
      const tool = ctx.tool
      const pitch =
        num(strategy, 'pitch') ??
        (tool !== undefined && num(strategy, 'scallop') !== undefined
          ? stepoverForScallop(tool.tool.cornerRadius, num(strategy, 'scallop')!)
          : undefined)
      return stepoverViews(tool, pitch, units)
    }
    default:
      return undefined
  }
}

/** The article a pass type's `reference` view opens (`id#anchor`). */
export function passArticle(type: PassType): string {
  if (type === 'rough') return 'roughing'
  if (type === 'skin') return 'onion-skin#skin-pass'
  if (type === 'slope') return 'pass-strategy'
  if (type === 'brush') return 'surface-finish#brushing'
  if (isDecorType(type)) {
    const anchor: Partial<Record<PassType, string>> = {
      texture: 'texture',
      raster: 'raster-and-crosshatch',
      crosshatch: 'raster-and-crosshatch',
      spiral: 'spiral',
      radial: 'radial',
      perlee: 'perlee',
      flute: 'fluting',
    }
    const a = anchor[type]
    return a === undefined ? 'decorative-finishes' : `decorative-finishes#${a}`
  }
  if (type === 'laserMark') return 'alignment-aids#laser-marks'
  if (type === 'laserLine') return 'laser-passes#laser-line'
  if (type === 'laserFill') return 'laser-passes#laser-fill'
  if (type === 'drill') return 'pass-strategy#drilling-cycle'
  if (type === 'walls') return 'pass-strategy#walls-direction-and-leads'
  return 'plan-passes#pass-types'
}

const PATH_KIND: Readonly<Record<string, PassPath['kind']>> = {
  cut: 'cut',
  drill: 'cut',
  plunge: 'entry',
  ramp: 'entry',
  leadIn: 'entry',
  leadOut: 'entry',
  link: 'link',
  approach: 'rapid',
  retract: 'rapid',
  traverse: 'rapid',
}

/** The moves as runs of one kind in machining order (plan view); drill cycles as their holes. */
export const motionPaths = oncePer((moves): readonly PassPath[] => {
  const out: { kind: PassPath['kind']; points: [number, number][] }[] = []
  for (const s of moves.segments) {
    const kind = s.rapid ? 'rapid' : (PATH_KIND[s.role] ?? 'cut')
    const last = out[out.length - 1]
    const a: [number, number] = [s.a[0], s.a[1]]
    const b: [number, number] = [s.b[0], s.b[1]]
    if (last !== undefined && last.kind === kind) {
      const end = last.points[last.points.length - 1]!
      if (Math.hypot(end[0] - a[0], end[1] - a[1]) > 1e-6) last.points.push(a)
      last.points.push(b)
    } else out.push({ kind, points: [a, b] })
  }
  for (const d of moves.drills)
    out.push({
      kind: 'cut',
      points: [
        [d.at[0], d.at[1]],
        [d.at[0], d.at[1]],
      ],
    })
  return out
})

/** The cuts of a shared pass's other target, as pairs of points. */
const cutPairs = oncePer((moves) =>
  moves.segments
    .filter((s) => s.group === 'cut')
    .flatMap((s) => [[s.a[0], s.a[1]] as const, [s.b[0], s.b[1]] as const]),
)

/**
 * PW16: the pass's (i) on its field group: its motion and levels from its toolpath (when
 * generated), its article; and the pass fields' sketch context.
 */
export function usePassLearning({
  plan,
  op,
  view,
  shown,
  units,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView | undefined
  shown: PassRow | undefined
  units: UnitSystem
}): {
  passInfo: { tip: HelpTip; label: string; views: readonly ActiveView[]; id: string } | undefined
  paramViews: (key: StrategyKey, strategy: Strategy) => readonly ActiveView[] | undefined
} {
  const data = usePlanData(plan.id)
  const links = useHelpLinks()
  const dto = operationPasses(plan, op).find((p) => p.id === shown?.id)
  const targets = dto?.targets.map((t) => t.op) ?? [op.id]
  const tps = useDrawingToolpaths(plan.id, data, op.id, dto ?? shown, targets)
  const type = shown?.type
  // a pass of its own machining operation: roughing, a decorative pass, a skin pass
  const roughing = shown !== undefined && hasOwnTool(dto ?? shown)
  const toolId = roughing ? (dto?.tool ?? (type === 'skin' ? op.tool : undefined)) : op.tool
  const tool = planTool(plan, units, toolId)
  const tp = roughing ? tps.rough?.toolpath : tps.own?.toolpath
  const moves =
    tp === undefined || type === undefined
      ? undefined
      : movesOfPass(tp, roughing ? undefined : type)
  const levels = moves === undefined ? [] : cutLevels(moves)
  const stepdown =
    view?.feeds.stepdown?.value ?? (levels.length >= 1 ? Math.max(1e-3, -levels[0]!) : undefined)
  const ctx: ParamContext = { tool, stepdown, moves, units }
  if (shown === undefined || type === undefined)
    return { passInfo: undefined, paramViews: () => undefined }
  // EB7: a fillet group's chamfer pass is "Fillet"; DF1198: a cut Line's engrave pass "Slot"
  const variant = passVariant(plan.design.part, op.designOperationIds)
  const fillet = type === 'chamfer' && variant === 'fillet'
  const slot = type === 'engrave' && variant === 'slot'
  const name = fillet
    ? w.filletPass
    : slot
      ? w.slotPass
      : type === 'clear' && view?.kind === 'facing'
        ? w.facing
        : w.passTypes[type]
  const views: ActiveView[] = []
  if (moves !== undefined && (moves.segments.length > 0 || moves.drills.length > 0)) {
    views.push({
      kind: 'anim',
      label: v.passMotion,
      render: () => (
        <PassMotionAnim
          input={{
            paths: motionPaths(moves),
            others: tps.others.map((o) =>
              cutPairs(movesOfPass(o.toolpath, roughing ? undefined : type)),
            ),
            toolDiameter: tool?.tool.diameter ?? 0,
            targets: targets.length,
            levels: levels.length,
          }}
          units={units}
        />
      ),
    })
    const sec = sectionBox(moves)
    if (tool !== undefined && levels.length > 0 && sec !== undefined) {
      const width = sec.max[0] - sec.min[0]
      views.push({
        kind: 'sketch',
        label: v.passLevels,
        render: () => <PassLevelsSketch input={{ levels, width, tool: tool.tool }} units={units} />,
      })
    }
  }
  if (links !== null) {
    const article = passArticle(type)
    views.push({ kind: 'reference', label: v.passArticle, open: () => links.open(article) })
  }
  const [article, anchor] = passArticle(type).split('#')
  return {
    passInfo:
      views.length === 0
        ? undefined
        : {
            tip: {
              what: fillet ? w.filletPassTip : slot ? w.slotPassTip : w.passTips[type],
              more: anchor === undefined ? { article: article! } : { article: article!, anchor },
            },
            label: w.aboutPass(name),
            views,
            id: `plan.pass.${type}`,
          },
    paramViews: (key, strategy) => paramViews(key, strategy, ctx),
  }
}

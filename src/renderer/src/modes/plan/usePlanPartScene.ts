// The plan scene's part (snapshot scene, task E3b): the plan's part (its design snapshot with
// plan-only edits, evaluated as the plan's own subject) on the plan's stock copy, its edited
// operations tinted; DF1124: the selected operation's surfaces and the hovered row's
// (plan-highlight.ts; DF146: one copy of a group); DF1125: at the selected step (usePlanStep.ts). DF919: a plan of several parts
// outlines each part it cuts, and every plan the parts on its shared stock it leaves out.
// Doc: docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene
import { useCallback, useMemo } from 'react'
import type { EvaluationStatus } from '../../../../core/design/evaluation'
import type { PartGeometryInput } from '../../../../core/geometry/model'
import type { Stock } from '../../../../core/library/stock'
import type { AppMode } from '../../../../core/modes'
import { planPartFrames, type PlanPartFrame } from '../../../../core/plan/plan-parts'
import { planGeometryInput } from '../../../../core/plan/plan'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import { usePlanEvaluation, useRegion2d, useReplica, useUi } from '../../shell/ShellContext'
import type { Box, PartFrameView, PartStepView, ViewportMesh } from '../../viewport'
import { designMessages } from '../../messages/design'
import { outlineOnlyOperations } from '../design/feature-view'
import { frameRect } from '../design/part-frame'
import { editedOperations, planPart } from './model'
import { planHighlight } from './plan-highlight'
import { shownInstance, usePlanState } from './plan-store'
import { useScenePlan } from './useScenePlan'
import { useShownStep, useStepPicture } from './usePlanStep'
import { usePlanSim } from './workbench/sim/plan-sim-store'

/** The plan's part as the plan scene draws it. */
export interface PlanPartScene {
  /**
   * The last good mesh of the plan's part, finished or at the selected step; null before its
   * first evaluation.
   */
  readonly mesh: ViewportMesh | null
  /** DF1188: what it was made from, for the coordinate tool's exact edges. */
  readonly geometry: () => PartGeometryInput | undefined
  /** DF1125: `mesh` is the part at this step; null: the finished part. */
  readonly partStep: PartStepView | null
  readonly stock: Box | null
  readonly status: EvaluationStatus
  /** Design operations edited in the plan (tinted); null when none. */
  readonly tinted: ReadonlySet<string> | null
  /**
   * DF1124: the design operation drawn selected, `selectedAlso` the others of its plan operation;
   * DF146: only the copy whose row is hovered, focused or chosen. Null when none.
   */
  readonly selectedOperation: string | null
  readonly selectedAlso: ReadonlySet<string> | null
  /** DF1124: the operations of the hovered row, in the hover colour. */
  readonly hoveredOperations: ReadonlySet<string> | null
  /** The cells of patterns and texts: selected by their outline, as in Design. */
  readonly outlineOnly: ReadonlySet<string>
  /**
   * PF3: the plan's part frame on its stock, outlined (no handles: the frame is Design's), the
   * waste tinted; null without a frame. Doc: docs/conventions/ui.md#part-frame-pf2
   */
  readonly partFrame: PartFrameView | null
}

type Rect = PartFrameView['rect']
interface NamedRect {
  readonly id: string
  readonly name: string
  readonly rect: Rect
}

const wholeStock = (s: Stock): Rect => ({
  x: 0,
  y: 0,
  length: s.length.canonical,
  width: s.width.canonical,
})

/**
 * Hardening DF919: the frames of the parts a plan of several parts cuts (`planned`, its order) and
 * of the parts on its shared stock it leaves out (`neighbours`, keep-outs, PF6), as Design draws
 * them; a part without a frame is the whole stock. Undefined when the plan has neither.
 */
function framesOf(
  plan: PlanDTO,
  stock: Stock | undefined,
): { planned?: readonly NamedRect[]; neighbours?: readonly NamedRect[] } | undefined {
  if (stock === undefined) return undefined
  const frames = planPartFrames(plan)
  if (frames.isErr()) return undefined
  const { parts, others } = frames.unwrap()
  const named = (p: PlanPartFrame): NamedRect => ({
    id: p.id,
    name: p.name,
    rect: frameRect(p.frame, stock) ?? wholeStock(stock),
  })
  if (parts === undefined && others === undefined) return undefined
  return {
    ...(parts === undefined ? {} : { planned: parts.map(named) }),
    ...(others === undefined ? {} : { neighbours: others.map(named) }),
  }
}

/**
 * The plan's part frame as the plan scene draws it (PF3, DF919): the plan's part frame on its
 * stock, outlined (no grips), with every part a plan of several parts cuts (`planned`) and the
 * parts on its shared stock it leaves out (`neighbours`, dashed); null without either. Run's 3D
 * view draws a plan of several parts with it too (DF938).
 */
export function planFrameView(doc: ProjectDoc, plan: PlanDTO): PartFrameView | null {
  const loaded = planPart(doc, plan).loaded
  const s = loaded?.stock
  const frames = framesOf(plan, s)
  const rect =
    frames?.planned?.[0]?.rect ??
    (loaded === undefined ? undefined : frameRect(loaded.part.frame, loaded.stock)) ??
    // a part on a shared stock without a frame: the whole stock, so the others show
    (frames?.neighbours === undefined || s === undefined ? undefined : wholeStock(s))
  if (rect === undefined || s === undefined) return null
  return {
    stock: {
      length: s.length.canonical,
      width: s.width.canonical,
      thickness: s.thickness.canonical,
    },
    rect,
    ...(frames?.planned === undefined ? {} : { planned: frames.planned }),
    ...(frames?.neighbours === undefined ? {} : { neighbours: frames.neighbours }),
    editable: false,
    grid: null,
    labels: { grips: designMessages.partFrame.grips, chip: () => '' },
  }
}

/** The snapshot scene's part, or null (not in plan mode, or no plan). */
export function usePlanPartScene(mode: AppMode): PlanPartScene | null {
  const replica = useReplica()
  const plan = useScenePlan(mode)
  const evaluation = usePlanEvaluation(plan?.id)
  const doc = replica.status === 'open' ? replica.doc : undefined
  const selected = useUi((s) => s.selection.plan)
  const instance = usePlanState((s) => shownInstance(s, selected))
  const hovered = usePlanState((s) => s.operationHover)
  // the Simulation view shows the stock being cut: its ghost of the part marks no operation
  const simView = usePlanSim((s) => s.active)
  const highlight = useMemo(
    () =>
      plan === undefined
        ? undefined
        : planHighlight(plan, simView ? null : selected, instance, simView ? undefined : hovered),
    [plan, selected, instance, hovered, simView],
  )
  const shape = useMemo(() => {
    if (plan === undefined || doc === undefined) return undefined
    const s = planPart(doc, plan).loaded?.stock
    const edited = editedOperations(plan)
    return {
      partFrame: planFrameView(doc, plan),
      stock:
        s === undefined
          ? null
          : {
              min: [0, 0, -s.thickness.canonical] as const,
              max: [s.length.canonical, s.width.canonical, 0] as const,
            },
      tinted: edited.size === 0 ? null : edited,
      outlineOnly: outlineOnlyOperations(plan.design.part),
    }
  }, [plan, doc])
  const region2d = useRegion2d()
  const planId = plan?.id
  const geometry = useCallback(
    () =>
      doc === undefined || planId === undefined
        ? undefined
        : planGeometryInput(doc, planId, region2d).mapOr<PartGeometryInput | undefined>(
            undefined,
            (g) => g,
          ),
    [doc, planId, region2d],
  )
  const step = useStepPicture(plan, useShownStep(plan))
  if (plan === undefined || shape === undefined || highlight === undefined) return null
  return {
    mesh: step?.drawn?.mesh ?? evaluation?.mesh ?? null,
    geometry,
    partStep: step?.drawn?.partStep ?? null,
    stock: shape.stock,
    status:
      evaluation?.status === 'done' ? (step?.state ?? 'done') : (evaluation?.status ?? 'pending'),
    tinted: shape.tinted,
    selectedOperation: highlight.selected,
    selectedAlso: highlight.also,
    hoveredOperations: highlight.hovered,
    outlineOnly: shape.outlineOnly,
    partFrame: shape.partFrame,
  }
}

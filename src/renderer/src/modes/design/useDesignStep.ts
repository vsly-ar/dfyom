// The step Design's 3D view draws the part at (hardening DF1126): the switch, the selection and the
// pick in progress, and its picture (`modes/part-step.ts`). Doc: docs/plans/proposal-part-at-step.md#design
import { useMemo } from 'react'
import type { StepEdges } from '../../../../core/geometry/step-edges'
import { useUi } from '../../shell/ShellContext'
import type { PartEvaluationEntry } from '../../state/evaluations'
import type { DesignMulti } from '../../state/ui-store'
import { usePartView, useStepPicture, type StepPicture } from '../part-step'
import { designStep, edgeStep, laterEdgeStep, pickedFor, type DesignStep } from './design-step'
import type { DesignPart } from './model'

export interface DesignStepScene {
  readonly step: DesignStep
  readonly picture: StepPicture
}

/** Undefined: the finished part. */
export function useDesignStep(
  part: DesignPart | undefined,
  evaluation: PartEvaluationEntry | undefined,
  selected: string | null,
  multi: DesignMulti | null,
  /** Design is the mode shown. */
  active: boolean,
): DesignStepScene | undefined {
  const inProcess = usePartView('design')[0] === 'inProcess'
  const pick = useUi((s) => s.pick)
  // the compare map is measured on the finished part
  const comparing = useUi((s) => s.referenceCompare?.partId)
  const step = useMemo(() => {
    if (part === undefined || comparing === part.dto.id) return undefined
    if (pick?.edgeBreak !== undefined) return edgeStep(part, pick.edgeBreak)
    const picked = pick === null ? undefined : pickedFor(pick)
    const picking = picked === undefined ? undefined : designStep(part, [picked.item], picked.at)
    if (picking !== undefined) return picking
    if (!inProcess) return undefined
    return designStep(part, multi?.ids ?? (selected === null ? [] : [selected]))
  }, [part, comparing, pick, inProcess, multi, selected])
  const picture = useStepPicture('part', part?.dto.id, evaluation, step, !active)
  return step === undefined || picture === undefined ? undefined : { step, picture }
}

/**
 * RE5: the edges the Edges filter offers a new chamfer, at the end of the design; undefined while it
 * is off, or until they are read. The view goes on drawing the finished part.
 */
export function useFilterEdges(
  part: DesignPart | undefined,
  evaluation: PartEvaluationEntry | undefined,
  /** Nobody looks (another mode). */
  paused = false,
): StepEdges | undefined {
  const on = useUi((s) => s.edgeSelection !== null && s.pick === null)
  const step = useMemo(() => (on && part !== undefined ? edgeStep(part) : undefined), [on, part])
  return useStepPicture('part', part?.dto.id, evaluation, step, paused)?.edges
}

/**
 * UXD-07: the edges of what comes after the edge break being picked for, at the end of the design;
 * undefined without any, or until they are read.
 */
export function useLaterEdges(
  part: DesignPart | undefined,
  evaluation: PartEvaluationEntry | undefined,
  item: string | undefined,
  paused = false,
  asker: 'later' | 'inspectorLater' = 'later',
): StepEdges | undefined {
  const step = useMemo(
    () => (part === undefined || item === undefined ? undefined : laterEdgeStep(part, item)),
    [part, item],
  )
  return useStepPicture('part', part?.dto.id, evaluation, step, paused, asker)?.edges
}

/**
 * DF1272: the same edges for the inspector's lists, before edge break `item` or (without one) at the
 * end of the design; a request of its own beside the view's. Undefined until they are read.
 */
export function useInspectorEdges(
  part: DesignPart,
  evaluation: PartEvaluationEntry | undefined,
  item?: string,
): { readonly edges: StepEdges; readonly outdated: boolean } | undefined {
  const step = useMemo(() => edgeStep(part, item), [part, item])
  const picture = useStepPicture('part', part.dto.id, evaluation, step, false, 'inspector')
  return picture?.edges === undefined
    ? undefined
    : { edges: picture.edges, outdated: picture.outdated }
}

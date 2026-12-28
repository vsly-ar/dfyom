/**
 * DF1169: the sloped floor a chamfer's edge lies on, while its clearing's steps still stand: the
 * V-bit's shank would rub them (`cutIntoMaterial`), and a slope finish is the way out. The finding
 * names the slope's operation and the library's tool for it; the renderer makes the fix of that.
 * Doc: docs/modes/edge-chamfers.md#a-sloped-face-left-in-steps
 */
import { surfaceParts } from '../geometry/surface-shape'
import type { LibraryItem } from '../library/library-item'
import type { PlanOperationInput } from './inputs'
import { cutTest } from './cut'
import { settingsOf } from './passes/persisted'
import { slopeOf, slopeTool, WIDEST_FALLBACK } from './passes/slope'
import type { LoadedPlan } from './plan'

export interface ChamferSteps {
  /** The plan operation that left the steps. */
  readonly planOperationId: string
  /** The library's tool a slope finish gets. */
  readonly tool?: string
  /** DF1641: the slope finish is there already, switched off or (`on`) without a tool. */
  readonly pass?: 'on' | 'off'
  /** Without one: the widest ball that fits the floor (mm); absent = any. */
  readonly widest?: number
}

/** The steps beside `input`'s edges, if it is a chamfer on a sloped floor without a slope finish. */
export function chamferSteps(
  plan: Pick<LoadedPlan, 'dto' | 'part' | 'operations'>,
  input: PlanOperationInput,
  library: readonly LibraryItem[] = [],
): ChamferSteps | undefined {
  if (input.edges === undefined) return undefined
  const faces = new Set(
    [...input.edges.values()].flatMap((runs) => runs.map((r) => surfaceParts(r.face).owner)),
  )
  for (const id of faces) {
    const tilt = slopeOf(
      plan.part,
      plan.part.operations.find((o) => o.id === id),
    )
    if (tilt === undefined) continue
    const op = plan.operations.find((o) => o.designOperationIds.includes(id))
    if (op === undefined || cutTest(plan.dto.design.part)(op)) continue
    if (settingsOf(plan.dto, op).slopeLeave !== undefined) continue
    const target = op.tileOf ?? op.id
    const pass = plan.dto.setups
      .flatMap((s) => s.passes)
      .find((p) => p.type === 'slope' && p.targets.some((t) => t.op === target))
    // a pass that is off may have its tool already
    const tool =
      plan.dto.snapshots.find((x) => x.id === pass?.tool)?.values.name ??
      slopeTool(tilt.angle, tilt.widest, library)?.values.name
    const widest = tilt.widest * WIDEST_FALLBACK
    return {
      planOperationId: op.id,
      ...(pass === undefined ? {} : { pass: pass.enabled ? 'on' : 'off' }),
      ...(tool !== undefined
        ? { tool }
        : Number.isFinite(widest)
          ? { widest: Math.floor(widest * 10 + 1e-6) / 10 }
          : {}),
    }
  }
  return undefined
}

/** Its finding params. */
export const stepsParams = (s: ChamferSteps): Record<string, string | number> => ({
  stepsOf: s.planOperationId,
  ...(s.tool === undefined ? {} : { stepsTool: s.tool }),
  ...(s.pass === undefined ? {} : { stepsPass: s.pass }),
  ...(s.widest === undefined ? {} : { stepsWidest: s.widest }),
})

/** What to do, after the hit's message. */
export const STEPS_MESSAGE =
  'the sloped face beside its edge still stands in steps: add a slope pass to it, with a ball end mill'

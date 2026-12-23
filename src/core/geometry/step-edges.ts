/**
 * The edges of a part at a step as the 3D view's picker needs them (DF1122, RE5): what a chamfer
 * there can break, the edges no V-bit fits, and what the part's chamfers break already.
 * Doc: docs/architecture/geometry.md#edges-of-a-step, docs/conventions/ui.md#pick-edges-eb3
 *
 * Pure, headless.
 */
import { bevelReaches, climbs } from './bevel-heights'
import type { EdgeBreakResult } from './edge-break-bevels'
import type { PartGeometryInput, Vec2 } from './model'
import {
  solidEdges,
  solidRidges,
  withoutWaste,
  type LabelledPart,
  type PartEdge,
} from './part-edges'
import { runShapes } from './run-bevels'

/** The edges of the solid at a step, those in waste included (`solidEdges`). */
export interface SolidStepEdges {
  readonly runs: readonly PartEdge[]
  /** Edges between two surfaces both turned to the tool (`solidRidges`). */
  readonly ridges: readonly PartEdge[]
}

export const solidStepEdges = (part: LabelledPart, input: PartGeometryInput): SolidStepEdges => ({
  runs: solidEdges(part, input),
  ridges: solidRidges(part, input),
})

/** A run with how the face beside it climbs in plan view; absent = level. */
export interface StepEdge extends PartEdge {
  readonly gradient?: Vec2
}

/** What one chamfer or fillet of the part breaks. */
export interface BrokenEdges {
  readonly operation: string
  readonly runs: readonly PartEdge[]
}

export interface StepEdges {
  readonly runs: readonly StepEdge[]
  readonly ridges: readonly PartEdge[]
  /** Of the chamfers and fillets on operations of the step, wherever they stand in the design. */
  readonly broken: readonly BrokenEdges[]
}

/**
 * `solid`'s edges without those in waste, which only the whole part's `input` tells: an outline cut
 * after the step makes waste of what lies outside it. `breaks` are the whole part's.
 */
export function stepEdges(
  solid: SolidStepEdges,
  input: PartGeometryInput,
  operationIds: readonly string[],
  breaks: readonly EdgeBreakResult[],
): StepEdges {
  const shapes = runShapes(input)
  const cut = new Set(operationIds)
  const edgeOf = new Map(
    input.operations.flatMap((o) => (o.kind === 'chamfer' ? [[o.id, o.edgeOf] as const] : [])),
  )
  const there = (id: string): boolean => {
    const edge = edgeOf.get(id)
    return edge !== undefined && (edge.startsWith('stock.') || cut.has(edge))
  }
  return {
    runs: withoutWaste(solid.runs, input).map((r): StepEdge => {
      const { gradient } = shapes.face(r)
      return climbs(gradient) ? { ...r, gradient } : r
    }),
    ridges: withoutWaste(solid.ridges, input),
    broken: breaks.flatMap(({ operation, runs }) =>
      runs === undefined || !there(operation) ? [] : [{ operation, runs }],
    ),
  }
}

/** Whether a V-bit with the included angle `angle` (degrees) bevels some place of a run. */
export function vBitReaches(run: StepEdge, angle: number): boolean {
  const { gradient, points } = run
  if (gradient === undefined) return true
  const cot = 1 / Math.tan((angle * Math.PI) / 360)
  return points.slice(1).some((q, i) => {
    const p = points[i]!
    const [du, dv] = [q[0] - p[0], q[1] - p[1]]
    const l = Math.hypot(du, dv)
    return l > 0 && bevelReaches(gradient, [du / l, dv / l], cot)
  })
}

/** The largest whole included angle of a V-bit that bevels some place of a run; undefined: none. */
export function widestVBit(run: StepEdge): number | undefined {
  for (let angle = 179; angle >= 10; angle--) if (vBitReaches(run, angle)) return angle
  return undefined
}

/** How steep the face beside a run is (degrees). */
export const faceSlope = ({ gradient }: StepEdge): number =>
  gradient === undefined ? 0 : (Math.atan(Math.hypot(...gradient)) * 180) / Math.PI

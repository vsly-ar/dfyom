/**
 * What the hole under a chamfer leaves a tool that keeps off the walls around it (hardening DF429):
 * how far its ring can move into the hole and how deep its tip can go. The walls themselves are
 * read from the geometry (`geometry/chamfer-walls.ts`, DF679).
 * Doc: docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429
 */
import type { ChamferRecess } from '../geometry/chamfer-recess'
import { circularEdgeDiameter, isBottomChamfer, type Operation } from './operation'

/** The room and bore of `op`'s edge among `ops` (all its part's operations). */
export function chamferHole(
  op: Extract<Operation, { kind: 'chamfer' }>,
  ops: readonly Operation[],
): Pick<ChamferRecess, 'room' | 'bore'> {
  const edge = ops.find((o) => o.id === op.edgeOf)
  // an inside profile leaves its core in the hole
  if (edge?.kind !== 'drilling' && edge?.kind !== 'pocket') return {}
  const diameter = circularEdgeDiameter(edge)?.canonical
  const radius =
    diameter !== undefined
      ? diameter / 2
      : edge.kind === 'pocket' && edge.shape.kind === 'rectangle'
        ? edge.shape.cornerRadius.canonical
        : undefined
  // single sides or loops, and lifted corners, keep the ring where they expect it
  const whole = op.loops.isNone() && op.sides.isNone() && !op.cornerLift
  // from the far side the hole is open above (DF1271)
  const bore = isBottomChamfer(op, edge, ops)
    ? undefined
    : edge.kind === 'drilling'
      ? edge.bottom === 'through'
        ? undefined
        : edge.depth.mapOr<number | undefined>(undefined, (d) => d.canonical)
      : edge.through !== true
        ? edge.depth.canonical
        : undefined
  return {
    ...(whole && radius !== undefined ? { room: radius } : {}),
    ...(bore === undefined ? {} : { bore }),
  }
}

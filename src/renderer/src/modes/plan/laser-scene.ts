// What the laser draws in a setup, for the 3D views (DF234 LZ4, LZ6): the strokes of its laser
// marks, lines and fills on the surface they lie on, in work coordinates (viewport LaserMarks.tsx).
// In Plan's simulation a drawing appears as the playhead runs over its moves. Pure.
// Doc: docs/modes/laser-passes.md#in-the-views
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import type { Vec2 } from '../../../../core/geometry/model'
import { laserMarks, laserMarksOf } from '../../../../core/plan/laser-marks'
import type { LoadedPlan } from '../../../../core/plan/plan'
import type { PlanOperationDTO } from '../../../../core/plan/plan.dto'
import type { PlanSimUnit } from '../../../../core/plan/sim/job'
import type { Toolpath } from '../../../../core/toolpath/model'
import type { LaserStrokes } from '../../viewport/LaserMarks'

/** Shares of a drawing the simulation shows: its lines are built again at each step only. */
const STEPS = 50
const FILL_WIDTH = 1.5

/**
 * The laser's drawings of setup `setupId` of `plan` (its machining view). `zero`: the work zero in
 * the setup frame. `shown`: the share of an operation's strokes drawn, 0 to 1 (default all).
 */
export function laserDrawings(
  plan: LoadedPlan,
  setupId: string | undefined,
  zero: Vec2,
  port: Region2dPort | undefined,
  shown: (op: PlanOperationDTO) => number = () => 1,
): LaserStrokes[] {
  const setup = plan.setups.find((s) => s.id === setupId)
  const ops = setup === undefined ? [] : laserMarksOf(setup)
  if (ops.length === 0) return []
  const all = laserMarks(plan, port)
  const at = (p: Vec2): [number, number] => [p[0] - zero[0], p[1] - zero[1]]
  return ops.flatMap((op) => {
    const m = all.get(op.id)
    const n = m === undefined ? 0 : Math.ceil(m.strokes.length * shown(op))
    if (m === undefined || n === 0) return []
    return [
      {
        z: m.surfaceZ,
        strokes: m.strokes.slice(0, n).map(([a, b]) => [at(a), at(b)] as const),
        ...(op.laser?.type === 'laserFill' ? { width: FILL_WIDTH } : {}),
      },
    ]
  })
}

/**
 * Plan's simulation: the share of laser operation `id` drawn at `time`. A job without it plays
 * something else (nothing drawn); several passes repeat the first one's lines.
 */
export function burntShare(units: readonly PlanSimUnit[], id: string, time: number): number {
  const first = units.find((u) => u.planOperationId === id)
  if (first === undefined || time <= first.start) return 0
  const length = first.end - first.start
  const share = length > 0 ? (time - first.start) / length : 1
  return Math.min(1, Math.ceil(share * STEPS) / STEPS)
}

/**
 * The laser's toolpaths of `plan` (its machining view) as the beam runs them on the surface, for
 * the operation drawing: the stored ones are the spindle's axis at the focus height, which lies
 * beside the part by the laser's offset. By plan operation.
 */
export function beamToolpaths(
  plan: LoadedPlan,
  port: Region2dPort | undefined,
): ReadonlyMap<string, Toolpath> {
  const out = new Map<string, Toolpath>()
  const offset = plan.machine.andThen((x) => x.laser).andThen((l) => l.offset)
  if (offset.isNone()) return out
  const [x, y] = [offset.unwrap().x.canonical, offset.unwrap().y.canonical]
  for (const [id, r] of laserMarks(plan, port)) {
    if (r.mark.isNone()) continue
    const { toolpath } = r.mark.unwrap()
    const focus = toolpath.passes[0]?.moves.find((m) => m.kind === 'line')?.to[2]
    if (focus === undefined) continue
    const down = r.surfaceZ - focus
    out.set(id, {
      ...toolpath,
      passes: toolpath.passes.map((p) => ({
        ...p,
        moves: p.moves.map((m) =>
          m.kind === 'line' || m.kind === 'rapid'
            ? { ...m, to: [m.to[0] + x, m.to[1] + y, m.to[2] + down] as const }
            : m,
        ),
      })),
    })
  }
  return out
}

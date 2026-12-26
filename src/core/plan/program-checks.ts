/**
 * What only a program's moves say against the machine, as Plan's findings once the toolpaths are
 * there (UXP2) and in the export: moves faster than an axis goes, and the depth against the Z travel.
 * Doc: docs/architecture/grbl.md#z-headroom-hardening-df68, docs/architecture/grbl.md#export-checks
 */
import type { Machine } from '../library/machine'
import { arcSweep, expandDrill } from '../toolpath/stats'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import type { PlanWarning } from './checks'
import type { CurrentSetup } from './material-check'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { setupPosedSize } from './posed-size'
import { setupWorkholding } from './workholding/setup'
import { zHeadroomFindings, type ZHeadroomTool } from './z-headroom'

const AXES = ['x', 'y', 'z'] as const
const EPS = 1e-6

/** The fastest a toolpath's fed moves run along each axis, with their feed (mm/min). */
type AxisSpeeds = readonly { readonly speed: number; readonly feed: number }[]

const speedsMemo = new WeakMap<Toolpath, AxisSpeeds>()

/**
 * Per axis the move's speed along it (feed × the axis' share of the direction), where GRBL starts
 * to slow the move down. An arc may run along X and along Y at its full XY speed.
 */
function axisSpeeds(toolpath: Toolpath): AxisSpeeds {
  const known = speedsMemo.get(toolpath)
  if (known !== undefined) return known
  const top = AXES.map(() => ({ speed: 0, feed: 0 }))
  let from: Vec3 | undefined
  const visit = (m: Exclude<Move, { kind: 'drill' }>) => {
    const start = from
    from = m.to
    if (m.kind === 'rapid' || m.kind === 'dwell' || start === undefined) return
    const dz = Math.abs(m.to[2] - start[2])
    let run: readonly number[]
    if (m.kind === 'arc') {
      const r = Math.hypot(start[0] - m.center[0], start[1] - m.center[1])
      const h = r * Math.abs(arcSweep(start, m))
      run = [h, h, dz, Math.hypot(h, dz)]
    } else {
      const d = [0, 1, 2].map((k) => Math.abs(m.to[k]! - start[k]!))
      run = [...d, Math.hypot(...d)]
    }
    const len = run[3]!
    if (!(len > 0)) return
    for (let k = 0; k < 3; k++) {
      const speed = (m.feed * run[k]!) / len
      if (speed > top[k]!.speed) top[k] = { speed, feed: m.feed }
    }
  }
  for (const pass of toolpath.passes)
    for (const m of pass.moves)
      if (m.kind === 'drill') expandDrill(m).forEach(visit)
      else visit(m)
  speedsMemo.set(toolpath, top)
  return top
}

/** `maxFeedRate` (warning) per operation with a move faster along an axis than the machine goes. */
export function moveFeedFindings(toolpaths: readonly Toolpath[], machine: Machine): PlanWarning[] {
  const worst = new Map<string, { feed: number; axis: string; speed: number; max: number }>()
  for (const toolpath of toolpaths)
    axisSpeeds(toolpath).forEach(({ speed, feed }, k) => {
      const max = machine.maxFeedRate[AXES[k]!].canonical
      const w = worst.get(toolpath.planOperationId)
      if (speed > max + EPS && (w === undefined || speed / max > w.speed / w.max))
        worst.set(toolpath.planOperationId, { feed, axis: AXES[k]!, speed, max })
    })
  return [...worst].map(([id, w]) => ({
    code: 'plan.machine',
    severity: 'warning',
    planOperationId: id,
    field: w.axis === 'z' ? 'plungeRate' : 'feedRate',
    rule: 'maxFeedRate',
    message: `a move runs faster along ${w.axis.toUpperCase()} than its max feed rate (GRBL slows it down)`,
    params: { feed: w.feed, axis: w.axis, speed: w.speed, max: w.max },
  }))
}

const lowestMemo = new WeakMap<Toolpath, number>()

/** A toolpath's lowest Z (mm); Infinity without moves. */
export function lowestZ(toolpath: Toolpath): number {
  const known = lowestMemo.get(toolpath)
  if (known !== undefined) return known
  let z = Infinity
  for (const pass of toolpath.passes)
    for (const m of pass.moves) z = Math.min(z, m.kind === 'drill' ? m.bottom : m.to[2])
  lowestMemo.set(toolpath, z)
  return z
}

/** One entry per tool name and stickout, with the lowest Z of all its operations. */
export function headroomTools(tools: readonly ZHeadroomTool[]): ZHeadroomTool[] {
  const out: ZHeadroomTool[] = []
  for (const t of tools) {
    const i = out.findIndex((x) => x.toolName === t.toolName && x.stickout === t.stickout)
    if (i < 0) out.push(t)
    else if (t.zMin !== undefined && t.zMin < (out[i]!.zMin ?? Infinity))
      out[i] = { ...out[i]!, zMin: t.zMin }
  }
  return out
}

/**
 * The findings of a setup's current program that its plan alone cannot say (UXP2): `zReach` and
 * `maxFeedRate`. `said`: the plan's own; an operation whose entered feed is refused already has
 * its `maxFeedRate`.
 */
export function programFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  { own, paths }: Pick<CurrentSetup, 'own' | 'paths'>,
  said: readonly PlanWarning[],
): PlanWarning[] {
  if (plan.machine.isNone()) return []
  const machine = plan.machine.unwrap()
  const fast = new Set(said.filter((w) => w.rule === 'maxFeedRate').map((w) => w.planOperationId))
  const tools = own.flatMap((input, i): ZHeadroomTool[] => {
    const path = paths[i]
    const zMin = path === undefined ? Infinity : lowestZ(path)
    return Number.isFinite(zMin)
      ? [
          {
            planOperationId: input.planOperationId,
            toolName: input.tool.name,
            stickout: input.stickout,
            ...(input.recommendedStickout === undefined
              ? {}
              : { recommendedStickout: input.recommendedStickout }),
            zMin,
          },
        ]
      : []
  })
  return [
    ...zHeadroomFindings(machine, {
      setupId: setup.id,
      clearance: setupWorkholding(setup, plan).clearance,
      stockThickness: setupPosedSize(plan, setup).z[1],
      tools: headroomTools(tools),
    }).filter((w) => w.rule === 'zReach'),
    ...moveFeedFindings(
      paths.flatMap((p) => (p === undefined ? [] : [p])),
      machine,
    ).filter((w) => !fast.has(w.planOperationId)),
  ]
}

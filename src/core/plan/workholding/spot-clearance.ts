/**
 * Where a tool may stand to touch off beside a setup's workholding (hardening DF1592): the tip on
 * the surface, the tool, collet nut and spindle body clear of every item by the margin. A spot is
 * judged by the collision check itself (`checkWorkholding`); `keepOut` is the same rule as regions,
 * for the search of another spot.
 * Doc: docs/modes/z-reference.md#clear-of-the-workholding-df1592
 *
 * Pure and headless; mm. Spots are in the WCS, the items in the setup frame (WCS + the work zero).
 */
import { arc, line, signedArea, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import type { SpotFrame } from '../../geometry/flat-patch'
import type { Vec2 } from '../../geometry/model'
import { resolveHolder } from '../../library/holder'
import type { LoadedPlan } from '../plan'
import type { SetupDTO } from '../plan.dto'
import { toolStickout } from '../stickout'
import { checkWorkholding, GAP_TOLERANCE, type CheckTool } from './check'
import { toolEnvelope } from './envelope'
import { holderSizes } from './findings'
import { pointDistance, type Footprint, type Prism } from './obstacles'
import { setupWorkholding } from './setup'

/** A level this little under an item's top still has the plate flat beside it (mm). */
const FLUSH = 1e-6

/** What a tool touching off in a setup must stay clear of. Plain data: a spot is kept by it. */
export interface SpotHolding {
  readonly prisms: readonly Prism[]
  readonly names: Readonly<Record<string, string>>
  readonly margin: number
  /** The work zero in the setup frame. */
  readonly zero: Vec2
  readonly tool: CheckTool
}

/** The workholding tool copy `toolId` touches off beside in `setup`; undefined without obstacles. */
export function spotHolding(
  plan: LoadedPlan,
  setup: SetupDTO,
  zero: Vec2,
  toolId: string | undefined,
  port: Region2dPort,
): SpotHolding | undefined {
  const { prisms, margin, items } = setupWorkholding(setup, plan)
  if (prisms.length === 0) return undefined
  const tool = toolId === undefined ? undefined : plan.tools.get(toolId)
  const holder = resolveHolder(tool, plan.machine)
  const stickout =
    toolId === undefined || holder.isNone()
      ? undefined
      : toolStickout(plan, toolId, port).mapOr<number | undefined>(undefined, (s) => s.stickout)
  return {
    prisms,
    names: Object.fromEntries(items.map((i) => [i.id, i.name])),
    margin,
    zero,
    tool: {
      diameter: tool?.diameter.canonical ?? 0,
      ...(tool?.shankDiameter.isSome() === true
        ? { shankDiameter: tool.shankDiameter.unwrap().canonical }
        : {}),
      ...(holder.isSome() && stickout !== undefined
        ? { stickout, holder: holderSizes(holder.unwrap()) }
        : {}),
    },
  }
}

/** The item the tool, nut or body is too close to with the tip at `at` on `level`, by name. */
export function spotHit(h: SpotHolding, at: Vec2, level: number): string | undefined {
  const { collisions } = checkWorkholding({
    operations: [
      {
        planOperationId: '',
        tool: h.tool,
        moves: [
          { kind: 'rapid', role: 'traverse', to: [at[0] + h.zero[0], at[1] + h.zero[1], level] },
        ],
      },
    ],
    prisms: h.prisms,
    margin: h.margin,
    clearanceZ: Infinity,
  })
  const id = collisions[0]?.itemId
  return id === undefined ? undefined : (h.names[id] ?? id)
}

/** Where an item is in the way of a touch-off: nearer than `reach` to its footprint (WCS, mm). */
export interface KeepOut {
  readonly item: string
  readonly footprint: Footprint
  readonly reach: number
}

/**
 * DF1598: `spotHit` for every spot on `level` at once, as plain data: what the viewport asks while a
 * spot is dragged.
 */
export function spotKeepOut(h: SpotHolding, level: number): KeepOut[] {
  // the check never finds a gap under a margin this small
  if (h.margin <= GAP_TOLERANCE) return []
  const envelope = toolEnvelope(h.tool, h.tool.stickout, h.tool.holder)
  return h.prisms.flatMap((p) => {
    const radii = envelope.filter((e) => level + e.zFrom < p.zMax + h.margin).map((e) => e.radius)
    if (radii.length === 0) return []
    return [
      {
        item: h.names[p.itemId] ?? p.itemId,
        footprint: inWcs(p.footprint, h.zero),
        reach: Math.max(...radii) + h.margin - GAP_TOLERANCE,
      },
    ]
  })
}

/** The item in the way of a touch-off at `at`, by name (`spotKeepOut`). */
export const keptOutBy = (keepOut: readonly KeepOut[], at: Vec2): string | undefined =>
  keepOut.find((k) => pointDistance(k.footprint, at) < k.reach)?.item

function inWcs(f: Footprint, zero: Vec2): Footprint {
  const at = (p: Vec2): Vec2 => [p[0] - zero[0], p[1] - zero[1]]
  return f.kind === 'circle'
    ? { ...f, center: at(f.center) }
    : { kind: 'polygon', points: f.points.map(at) }
}

/** Whether a round plate of radius `radius` lies flat at `at`: no item standing above `level` in it. */
export const plateLies = (h: SpotHolding, at: Vec2, level: number, radius: number): boolean =>
  h.prisms.every(
    (p) =>
      p.zMax <= level + FLUSH ||
      pointDistance(p.footprint, [at[0] + h.zero[0], at[1] + h.zero[1]]) >= radius,
  )

/**
 * `area` (face frame) less where the tool, or a plate of radius `plate` (0: none), on `level` would
 * be too close to an item; undefined when nothing is left.
 */
export function clearOfHolding(
  port: Region2dPort,
  area: Region,
  h: SpotHolding,
  level: number,
  plate: number,
  frame: SpotFrame,
): Region | undefined {
  const envelope = toolEnvelope(h.tool, h.tool.stickout, h.tool.holder)
  let left = area
  for (const p of h.prisms) {
    // the check's own rule: a part counts where its bottom is under the item's top + the margin
    const reach = envelope
      .filter((e) => level + e.zFrom < p.zMax + h.margin)
      .map((e) => e.radius + h.margin)
    if (plate > 0 && p.zMax > level + FLUSH) reach.push(plate)
    if (reach.length === 0) continue
    const grown = grownFootprint(port, p.footprint, Math.max(...reach), h.zero, frame)
    const rest =
      grown === undefined
        ? undefined
        : port.difference(left, grown).mapOr<Region | undefined>(undefined, (r) => r)
    if (rest === undefined || rest.pieces.length === 0) return undefined
    left = rest
  }
  return left
}

/** A footprint grown by `by`, in the face frame; undefined when the 2D library fails. */
function grownFootprint(
  port: Region2dPort,
  f: Footprint,
  by: number,
  zero: Vec2,
  frame: SpotFrame,
): Region | undefined {
  const at = (p: Vec2) => frame.fromWcs([p[0] - zero[0], p[1] - zero[1]])
  if (f.kind === 'circle') {
    const c = at(f.center)
    const a: Vec2 = [c[0] + f.radius + by, c[1]]
    return { pieces: [{ outer: { elements: [arc(a, a, c, true)] }, holes: [] }] }
  }
  const ring = f.points.map(at)
  const loop = (pts: readonly Vec2[]) => ({
    elements: pts.map((p, i) => line(p, pts[(i + 1) % pts.length]!)),
  })
  const outer = signedArea(loop(ring)) > 0 ? loop(ring) : loop(ring.toReversed())
  return port
    .offset({ pieces: [{ outer, holes: [] }] }, -by)
    .mapOr<Region | undefined>(undefined, (r) => r)
}

/**
 * DF812: registration holes kept clear of the cuts. A dowel stands in a registration hole while a
 * later setup is cut, so a hole in an outline's slot puts a steel pin in the cutter's way. This
 * module reads the area each plan operation cuts (exactly, from its chains, without the 2D port),
 * and gives the placement helper its test and the plan its findings. Derived, never stored. Pure.
 * Doc: docs/modes/alignment.md#holes-clear-of-the-cuts-df812
 */
import {
  chainBounds,
  regionLoops,
  type Bounds2,
  type Loop,
  type Region,
} from '../geometry/2d/model'
import { closestOnChains, regionContains } from '../geometry/2d/measure'
import type { Region2dPort } from '../geometry/2d/port'
import { faceFrame, localStock } from '../geometry/face'
import { grooveWidth, lineMaxDepth } from '../geometry/line'
import {
  applyPlacement,
  unapplyPlacement,
  type LineCutter,
  type OperationGeometry,
  type Placement,
  type Vec2,
  type Vec3,
} from '../geometry/model'
import {
  loopChamferEdgeLoops,
  loopChamferRegion,
  pocketRegion,
  profileChain,
  shapeOutline,
} from '../geometry/outline'
import { sectionIn, stockBoxIn } from '../geometry/plane'
import { slopeUphill, slopeZ } from '../geometry/slope'
import { OPPOSITE } from '../geometry/through-depth'
import { aidOf, cornerFrame, partGeometry, setupToPart, stockSizeOf } from './aids'
import { AID, type AidDTO } from './alignment.dto'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { planOpLabel } from './labels'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO } from './plan.dto'
import { setupDirection } from './setups'
import { tileBoundary } from './tiling'
import { TILING } from './tiling.dto'

type Hole = Extract<AidDTO, { kind: 'registrationHole' }>
type Distance = (p: Vec2) => number

/** Float slack of the comparisons (mm). */
const EPS = 1e-6

/** What an operation cuts, in its own face frame. */
interface FaceArea {
  /** Distance from a point to the cut (mm, 0 inside). */
  readonly distance: Distance
  /** The cut's bounds; undefined: the whole face. */
  readonly bounds: Bounds2 | undefined
  /** The depth below the stock face over a disc (mm); Infinity through. */
  readonly depth: (p: Vec2, r: number) => number
}

const grown = (b: Bounds2 | undefined, by: number): Bounds2 | undefined =>
  b === undefined
    ? undefined
    : { min: [b.min[0] - by, b.min[1] - by], max: [b.max[0] + by, b.max[1] + by] }

const boundsOf = (loops: readonly Loop[]) => chainBounds(loops.flatMap((l) => [...l.elements]))

const toChains =
  (loops: readonly Loop[], by: number): Distance =>
  (p) =>
    Math.max(0, (closestOnChains(loops, p)?.distance ?? Infinity) - by)

const toRegion =
  (region: Region): Distance =>
  (p) =>
    regionContains(region, p) ? 0 : (closestOnChains(regionLoops(region), p)?.distance ?? Infinity)

/** The band along closed `loops` reaching `inside` mm into `region` and `outside` mm out of it. */
const alongEdge =
  (region: Region, loops: readonly Loop[], inside: number, outside: number): Distance =>
  (p) => {
    const d = closestOnChains(loops, p)?.distance ?? Infinity
    return Math.max(0, d - (regionContains(region, p) ? inside : outside))
  }

const ring =
  (c: Vec2, inner: number, outer: number): Distance =>
  (p) => {
    const d = Math.hypot(p[0] - c[0], p[1] - c[1])
    return Math.max(0, d - outer, inner - d)
  }

const discBounds = (c: Vec2, r: number): Bounds2 => ({
  min: [c[0] - r, c[1] - r],
  max: [c[0] + r, c[1] + r],
})

/** What the area reads of the operation's tool (mm). */
interface CutTool {
  readonly diameter: number
  /** The tip's Ø: how far a V-bit reaches into the air beside a chamfer's edge, with its width. */
  readonly tip: number
  /** A form cutter (a corner-rounding or ball tool) reaches its whole Ø. */
  readonly form?: number
  /** The groove it cuts; absent without a tool (then the design's). */
  readonly cutter?: LineCutter
}

/** The area `g` cuts; undefined for a roughing pass (within its owner) and for nothing. */
function faceArea(g: OperationGeometry, tool: CutTool): FaceArea | undefined {
  const flat = (d: number) => () => d
  switch (g.kind) {
    case 'facing': {
      const slope = g.slope
      const depth =
        slope === undefined
          ? flat(g.depth)
          : (p: Vec2, r: number) => Math.max(g.depth, -slopeZ(slope, p) + slopeUphill(slope).g * r)
      if (g.region === undefined) return { distance: () => 0, bounds: undefined, depth }
      const o = shapeOutline(g.region)
      if (o.kind !== 'region') return undefined
      return { distance: toRegion(o.region), bounds: boundsOf(regionLoops(o.region)), depth }
    }
    case 'pocket': {
      if (g.roughing === true) return undefined
      const { region } = pocketRegion(g)
      const slope = g.slope
      const bottom = g.depth - g.onZ
      const depth =
        g.through === true
          ? flat(Infinity)
          : slope === undefined
            ? flat(bottom)
            : (p: Vec2, r: number) => Math.max(bottom, -slopeZ(slope, p) + slopeUphill(slope).g * r)
      return { distance: toRegion(region), bounds: boundsOf(regionLoops(region)), depth }
    }
    case 'drilling': {
      const r = g.diameter / 2
      return {
        distance: ring(g.center, 0, r),
        bounds: discBounds(g.center, r),
        depth: flat(g.bottom.kind === 'through' ? Infinity : g.bottom.depth - g.onZ),
      }
    }
    case 'profile': {
      if (g.roughing === true) return undefined
      const { chain, closed } = profileChain(g)
      if (chain.elements.length === 0) return undefined
      const s = g.slotWidth
      const region: Region = { pieces: [{ outer: chain, holes: [] }] }
      const distance =
        !closed || g.side === 'on'
          ? toChains([chain], s / 2)
          : g.side === 'outside'
            ? alongEdge(region, [chain], 0, s)
            : alongEdge(region, [chain], s, 0)
      return {
        distance,
        bounds: grown(boundsOf([chain]), closed && g.side === 'inside' ? 0 : s),
        depth: flat(g.depth ?? Infinity),
      }
    }
    case 'line': {
      const loops = g.paths.flatMap((path) => {
        const o = shapeOutline(path)
        return o.kind === 'path' ? [o.path] : regionLoops(o.region)
      })
      if (loops.length === 0) return undefined
      const depth = lineMaxDepth(g)
      const r = grooveWidth(tool.cutter ?? g.cutter, depth) / 2
      return {
        distance: toChains(loops, r),
        bounds: grown(boundsOf(loops), r),
        depth: flat(g.through === true ? Infinity : depth - g.onZ),
      }
    }
    case 'chamfer': {
      if ('center' in g && g.center !== undefined) {
        const r = Math.max(g.diameter, g.edgeDiameter) / 2
        const width = (g.diameter - g.edgeDiameter) / 2
        const depth = width / Math.tan((g.angle * Math.PI) / 360)
        // an inside profile leaves its core standing inside the ring
        const core = g.edgeCore === true ? g.edgeDiameter / 2 - (tool.form ?? tool.tip + width) : 0
        return {
          distance: ring(g.center, core, r),
          bounds: discBounds(g.center, r),
          depth: flat(depth - g.onZ),
        }
      }
      if (g.wall !== undefined) {
        const r = g.wall.halfWidth + g.width
        const path: Loop = { elements: [...g.wall.elements] }
        return {
          distance: toChains([path], r),
          bounds: grown(boundsOf([path]), r),
          depth: flat(g.width / Math.tan((g.angle * Math.PI) / 360) - g.onZ),
        }
      }
      if (g.edge === undefined) return undefined
      const loops = loopChamferEdgeLoops(g).flatMap(({ loop, chosen, elements }) =>
        !chosen
          ? []
          : elements === undefined
            ? [loop]
            : loop.elements.flatMap((e, i) => (elements[i] === true ? [{ elements: [e] }] : [])),
      )
      if (loops.length === 0) return undefined
      // the tip runs its own radius off the edge, in the air (strategy.ts `loopCut`)
      const air = tool.form ?? tool.tip + g.width
      const inside = g.edge.side === 'inside'
      return {
        distance: alongEdge(
          loopChamferRegion(g),
          loops,
          inside ? air : g.width,
          inside ? g.width : air,
        ),
        bounds: grown(boundsOf(loops), Math.max(air, g.width)),
        depth: flat(g.width / Math.tan((g.angle * Math.PI) / 360) - g.onZ),
      }
    }
  }
}

/** One operation's cut as seen by a hole: distances are from a point of the part (mm). */
interface PlanCut {
  readonly setup: SetupDTO
  readonly op: PlanOperationDTO
  /** A facing of the whole face. */
  readonly whole: boolean
  readonly distance: (part: Vec3) => number
  readonly depth: (part: Vec3, r: number) => number
}

/** The stretch a tile cuts along its axis (setup frame), past its boundaries by what may overrun. */
function tileStretch(setup: SetupDTO, pad: number): ((p: Vec2) => number) | undefined {
  const t = setup.tile
  if (t === undefined) return undefined
  const i = t.axis === 'x' ? 0 : 1
  const over = t.seam + TILING.leadShare * t.overlap + pad
  const from = t.index === 0 ? -Infinity : tileBoundary(t, t.index - 1) - over
  const to = t.index === t.count - 1 ? Infinity : tileBoundary(t, t.index) + over
  return (p) => Math.max(0, from - p[i], p[i] - to)
}

function toolOf(plan: LoadedPlan, op: PlanOperationDTO): CutTool {
  const tool = op.tool === undefined ? undefined : plan.tools.get(op.tool)
  if (tool === undefined) return { diameter: 0, tip: 0 }
  const diameter = tool.diameter.canonical
  const tip = tool.tipDiameterMm
  if (tool.type === 'chamferMill') {
    const angle = tool.angle.mapOr(undefined, (q) => q.canonical)
    const cutter: LineCutter =
      angle === undefined
        ? { kind: 'flat', diameter }
        : { kind: 'vBit', diameter, angle, tipDiameter: tip }
    return { diameter, tip, cutter }
  }
  // a tapered ball counts as a cylinder of its Ø: never less than it cuts
  const cutter: LineCutter =
    tool.type === 'ballEndMill' ? { kind: 'ball', diameter } : { kind: 'flat', diameter }
  return { diameter, tip, form: diameter, cutter }
}

/** Whether `setup` looks along the axis of the holes of `from` (the same face up, or flipped). */
const alongAxis = (from: SetupDTO, setup: SetupDTO): boolean =>
  setup.plane === undefined &&
  from.plane === undefined &&
  (setupDirection(setup) === setupDirection(from) ||
    setupDirection(setup) === OPPOSITE[setupDirection(from)])

/** The cuts of the setups along the holes of `from`. */
function cutsAlong(plan: LoadedPlan, from: SetupDTO, port?: Region2dPort): PlanCut[] {
  const geometry = new Map(partGeometry(plan, port)?.operations.map((g) => [g.id, g]))
  const stock = stockSizeOf(plan)
  const out: PlanCut[] = []
  for (const setup of plan.setups) {
    if (!alongAxis(from, setup)) continue
    const corner = cornerFrame(setup, stock)
    for (const op of setup.operations) {
      const tool = toolOf(plan, op)
      for (const id of op.designOperationIds) {
        const g = geometry.get(id)
        if (g === undefined || g.plane !== undefined) continue
        const area = faceArea(g, tool)
        if (area === undefined) continue
        const frame = faceFrame(g.direction ?? '+z', stock)
        const at = (part: Vec3): Vec2 => {
          const q = unapplyPlacement(frame, part)
          return [q[0], q[1]]
        }
        const stretch = tileStretch(setup, tool.diameter / 2)
        out.push({
          setup,
          op,
          whole: g.kind === 'facing' && g.region === undefined,
          distance: (part) => {
            const d = area.distance(at(part))
            if (stretch === undefined) return d
            const q = unapplyPlacement(corner, part)
            return Math.max(d, stretch([q[0], q[1]]))
          },
          depth: (part, r) => area.depth(at(part), r),
        })
      }
    }
  }
  return out
}

// ── side and tilted setups: the shadow of the cut's box ───────────────────────────────────────

/** The convex hull of points (counter-clockwise, Andrew). */
function hull(points: readonly Vec2[]): Vec2[] {
  const ps = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list: readonly Vec2[]) => {
    const h: Vec2[] = []
    for (const p of list) {
      while (h.length >= 2) {
        const [a, b] = [h.at(-2)!, h.at(-1)!]
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break
        h.pop()
      }
      h.push(p)
    }
    return h.slice(0, -1)
  }
  return [...half(ps), ...half([...ps].reverse())]
}

/** Distances to the shadows of the side and tilted cuts on the up face of `from` (setup frame). */
function shadows(plan: LoadedPlan, from: SetupDTO, port?: Region2dPort): Distance[] {
  const stock = stockSizeOf(plan)
  const geometry = new Map(partGeometry(plan, port)?.operations.map((g) => [g.id, g]))
  const up = cornerFrame(from, stock)
  const out: Distance[] = []
  for (const setup of plan.setups) {
    if (alongAxis(from, setup)) continue
    for (const op of setup.operations)
      for (const id of op.designOperationIds) {
        const g = geometry.get(id)
        const area = g === undefined ? undefined : faceArea(g, toolOf(plan, op))
        if (g === undefined || area === undefined) continue
        const direction = g.direction ?? '+z'
        const frame: Placement = g.plane?.frame ?? faceFrame(direction, stock)
        const face = localStock(direction, stock)
        const whole =
          g.plane === undefined
            ? { min: [0, 0] as Vec2, max: [face.length, face.width] as Vec2 }
            : { min: sectionIn(frame, stock).lo, max: sectionIn(frame, stock).hi }
        const b = area.bounds ?? whole
        const box = stockBoxIn(frame, stock)
        // a slope is deepest at a corner of the box
        const depths = [b.min, b.max, [b.min[0], b.max[1]], [b.max[0], b.min[1]]] as Vec2[]
        const deepest = Math.min(-box.lo[2], Math.max(...depths.map((c) => area.depth(c, 0))))
        const corners: Vec2[] = []
        for (const u of [b.min[0], b.max[0]])
          for (const v of [b.min[1], b.max[1]])
            for (const w of [-deepest, Math.max(0, box.hi[2])]) {
              const q = unapplyPlacement(up, applyPlacement(frame, [u, v, w]))
              corners.push([q[0], q[1]])
            }
        const ring = hull(corners)
        const region: Region = {
          pieces: [
            {
              outer: {
                elements: ring.map((a, i) => ({
                  kind: 'line' as const,
                  a,
                  b: ring[(i + 1) % ring.length]!,
                })),
              },
              holes: [],
            },
          ],
        }
        out.push(toRegion(region))
      }
  }
  return out
}

// ── placement ─────────────────────────────────────────────────────────────────────────────────

/**
 * Whether a registration hole of radius `r` at `p` (the frame of `setup`, which drills it) keeps
 * `AID.holeCutClearance` to every cut of the plan; a facing of the whole up or down face does not
 * count (no place avoids it).
 */
export function clearOfCuts(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): (p: Vec2, r: number) => boolean {
  const stock = stockSizeOf(plan)
  const along = cutsAlong(plan, setup, port).filter((c) => !c.whole)
  const side = shadows(plan, setup, port)
  return (p, r) => {
    const need = r + AID.holeCutClearance - EPS
    const part = setupToPart(setup, stock, [p[0], p[1], 0])
    return along.every((c) => c.distance(part) >= need) && side.every((d) => d(p) >= need)
  }
}

// ── findings ──────────────────────────────────────────────────────────────────────────────────

const mm = (v: number) => Math.round(v * 100) / 100
/** A height rounded down, so that the dowel stays below the cut (mm). */
const heightMm = (v: number) => Math.max(0, Math.floor(v * 10 + EPS) / 10)

/** The registration holes `setup` aligns on that an earlier setup along their axis drills. */
export function standingHoles(
  plan: Pick<LoadedPlan, 'setups'>,
  setup: SetupDTO,
): { readonly setup: SetupDTO; readonly op: PlanOperationDTO; readonly aid: Hole }[] {
  const used = new Set(
    (setup.alignment ?? []).flatMap((p) => ('aid' in p.source ? [p.source.aid] : [])),
  )
  if (used.size === 0) return []
  const at = plan.setups.findIndex((s) => s.id === setup.id)
  return plan.setups.slice(0, Math.max(0, at)).flatMap((s) =>
    !alongAxis(s, setup)
      ? []
      : s.operations.flatMap((op) => {
          const aid = aidOf(op)
          return aid?.kind === 'registrationHole' && used.has(op.id) ? [{ setup: s, op, aid }] : []
        }),
  )
}

/**
 * The findings of registration holes near the cuts: `pinInCut` (error on the cutting operation),
 * `holeInCut` (warning on the aid, the nearest cut per setup) and `pinHeight` (info on the aid).
 * Errors block the export and run of their setup (the export guard), never toolpaths.
 */
export function pinHoleFindings(
  plan: LoadedPlan,
  port?: Region2dPort,
  setupId?: string,
): PlanWarning[] {
  const stock = stockSizeOf(plan)
  const out: PlanWarning[] = []
  const isCut = cutTest(plan.dto.design.part)
  const order = new Map(plan.setups.map((s, i) => [s.id, i]))
  for (const from of plan.setups) {
    const holes = from.operations.flatMap((op) => {
      const aid = aidOf(op)
      return aid?.kind === 'registrationHole' ? [{ op, aid }] : []
    })
    if (holes.length === 0) continue
    const cuts = cutsAlong(plan, from, port)
    const thickness = localStock(setupDirection(from), stock).thickness
    for (const setup of plan.setups) {
      if (setupId !== undefined && setup.id !== setupId) continue
      const mine = cuts.filter((c) => c.setup.id === setup.id)
      if (mine.length === 0) continue
      const standing = new Set(standingHoles(plan, setup).map((h) => h.op.id))
      for (const { op: hole, aid } of holes) {
        const r = aid.diameter / 2
        const part = setupToPart(from, stock, [aid.center[0], aid.center[1], 0])
        const pin = standing.has(hole.id)
        // what earlier setups faced off the face that lies on the table now
        const under = cuts
          .filter(
            (c) =>
              c.whole &&
              order.get(c.setup.id)! < order.get(setup.id)! &&
              setupDirection(c.setup) !== setupDirection(setup),
          )
          .reduce((m, c) => Math.max(m, c.depth(part, r)), 0)
        const left = (c: PlanCut) => Math.max(0, thickness - under - c.depth(part, r))
        const params = { setupId: setup.id, aidId: hole.id, aid: aid.name }
        let near: { cut: PlanCut; gap: number } | undefined
        let faced: number | undefined
        for (const cut of mine) {
          if (cut.whole) {
            if (pin && !isCut(cut.op)) faced = Math.min(faced ?? Infinity, left(cut))
            continue
          }
          const gap = cut.distance(part) - r
          if (gap >= AID.holeCutClearance - EPS) continue
          const label = planOpLabel(plan.dto.design.part, cut.op)
          if (pin && gap < -EPS && left(cut) < aid.diameter - EPS && !isCut(cut.op)) {
            out.push({
              code: 'plan.aid',
              severity: 'error',
              field: 'aid',
              rule: 'pinInCut',
              message: `${label} cuts into the dowel in ${aid.name}: move the hole out of the cut`,
              planOperationId: cut.op.id,
              params: { ...params, operation: label },
            })
            continue
          }
          if (near === undefined || gap < near.gap) near = { cut, gap }
        }
        if (near !== undefined) {
          const label = planOpLabel(plan.dto.design.part, near.cut.op)
          const height =
            pin && near.gap < -EPS && !isCut(near.cut.op) ? heightMm(left(near.cut)) : undefined
          const gap = mm(Math.max(0, near.gap))
          out.push({
            code: 'plan.aid',
            severity: 'warning',
            field: 'aid',
            rule: 'holeInCut',
            message:
              near.gap < -EPS
                ? `${aid.name} lies in the cut of ${label} (${setup.name})${height === undefined ? '' : `: its dowel may stand ${height} mm above the table at most`}`
                : `${aid.name} is ${gap} mm from the cut of ${label} (${setup.name}): keep ${AID.holeCutClearance} mm`,
            planOperationId: hole.id,
            params: {
              ...params,
              setup: setup.name,
              operation: label,
              cutOperationId: near.cut.op.id,
              // absent: the hole lies in the cut
              ...(near.gap < -EPS ? {} : { gap }),
              clearance: AID.holeCutClearance,
              ...(height === undefined ? {} : { height }),
            },
          })
        }
        if (faced !== undefined)
          out.push({
            code: 'plan.aid',
            severity: faced < aid.diameter - EPS ? 'warning' : 'info',
            field: 'aid',
            rule: 'pinHeight',
            message: `${setup.name} faces over ${aid.name}: its dowel may stand ${heightMm(faced)} mm above the table at most`,
            planOperationId: hole.id,
            params: { ...params, setup: setup.name, height: heightMm(faced) },
          })
      }
    }
  }
  return out
}

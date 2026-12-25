/**
 * DF1410: whether the other operations of a plan clear a place that one of them leaves uncut, and
 * what of it stays. A point counts as cleared when an operation takes all the material the design
 * removes there: by its moves with the tool's real lower surface, or, without a current toolpath,
 * by its geometry (the tool fits and the floor is as deep). When in doubt the place stays.
 * Doc: docs/architecture/grbl.md#cut-by-another-operation-df1410
 */
import type { Bounds2, Region } from '../geometry/2d/model'
import { regionContains } from '../geometry/2d/measure'
import type { Place } from '../geometry/2d/rest-material'
import type { Region2dPort } from '../geometry/2d/port'
import { portMemo } from '../geometry/2d/traps'
import { localStock, oppositeDirection, type Direction } from '../geometry/face'
import { skinHeight, tabHeight, type OperationGeometry, type Vec2 } from '../geometry/model'
import { pocketRegion, profileLoops, regionPocket } from '../geometry/outline'
import { slopeZ } from '../geometry/slope'
import { frameMap, slotRegion } from '../geometry/through-depth'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { TOOL_FIT_TOLERANCE } from '../toolpath/pocket'
import { toolProfile, type ToolProfile } from '../toolpath/tool-profile'
import { setupWcs, toWcs, type SetupWcs } from '../toolpath/wcs'
import { setupZero } from './alignment'
import { cutTest } from './cut'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO } from './plan.dto'
import { movesNear, someMove } from './swept-moves'
import { planGeometry } from './through'
import { withoutHolding } from './unheld'
import { footprintBounds, pointDistance } from './workholding/obstacles'
import { setupWorkholding } from './workholding/setup'

/** The toolpath of a machining-view operation, when it is current. */
export type PathOf = (planOperationId: string) => Toolpath | undefined

type Floored = Extract<OperationGeometry, { kind: 'pocket' | 'facing' }>

/** What of a place no operation clears. */
export interface Left {
  /** Its share of the place (1: nothing is cleared). */
  readonly share: number
  /** A point in its largest piece, and its bounds; absent when nothing is cleared. */
  readonly at?: Vec2
  readonly box?: Bounds2
}

export interface Elsewhere {
  /**
   * `by`: the operation that leaves the place of `g`, and its tool's radius; undefined: the others
   * clear all of it.
   */
  left(place: Place, g: Floored, by: { op: string; radius: number }): Left | undefined
  /**
   * What `left` reads for a place of `g` in `box` that is not in the plan without its workholding
   * (unheld.ts): per operation its toolpath, or without one the workholding close enough to keep
   * its tool from the place. The same list: the same answer.
   */
  reads(box: Bounds2, g: Floored): readonly unknown[]
}

/** Slack in Z and at the tool's edge (mm): rounding, and an arc's chords. */
const Z_SLACK = 0.01
const EDGE_SLACK = 0.02
/** Points over a place at most, and at least for an answer. */
const POINTS_MAX = 6000
const POINTS_MIN = 8
const WHOLE: Left = { share: 1 }

interface Cutter {
  readonly op: PlanOperationDTO
  readonly setup: SetupDTO
  readonly direction: Direction
  readonly profile: ToolProfile
  readonly path: Toolpath | undefined
  readonly wcs: SetupWcs | undefined
}

/** Where an operation's tool clears its whole depth, from its geometry alone (face frame). */
interface Cover {
  readonly region: Region | undefined
  /** The hole a drilling makes. */
  readonly hole?: { readonly centre: Vec2; readonly radius: number }
  readonly floor: (p: Vec2) => number
}

const coversMemo = portMemo<LoadedPlan, readonly Cover[]>()

/** `inStep`: only these operations cut. */
export function clearedElsewhere(
  plan: LoadedPlan,
  port: Region2dPort,
  pathOf: PathOf,
  inStep: (op: PlanOperationDTO) => boolean = () => true,
): Elsewhere {
  const size = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const isCut = cutTest(plan.dto.design.part)
  let made: readonly Cutter[] | undefined
  const cutters = () =>
    (made ??= plan.setups.flatMap((setup): Cutter[] => {
      if (setup.plane !== undefined) return []
      const direction = setup.direction ?? '+z'
      const wcs = setupWcs(direction, setup.rotation ?? 0, size, setupZero(plan, setup, port))
      return setup.operations.flatMap((op) => {
        const tool = op.tool === undefined ? undefined : plan.tools.get(op.tool)
        if (tool === undefined || op.aid !== undefined || !inStep(op)) return []
        const profile = toolProfile(toolpathTool(tool, op.tool!))
        // the moves of a cut operation are not in the program: its geometry says what it took
        const path = isCut(op) ? undefined : pathOf(op.id)
        return [{ op, setup, direction, profile, path, wcs }]
      })
    }))

  return {
    reads: (box, g) => {
      const from = g.direction ?? '+z'
      const over = frameMap(from, oppositeDirection(from), size)
      return cutters().map((c) => {
        if (c.path !== undefined) return c.path
        const at = c.direction === from ? (p: Vec2) => p : over.at
        const [a, b] = [turnedTo(c, at(box.min)), turnedTo(c, at(box.max))]
        const { prisms, margin } = setupWorkholding(c.setup, plan)
        const reach = margin + 2 * c.profile.radius
        const close = prisms.filter(({ footprint }) => {
          const [lo, hi] = footprintBounds(footprint)
          return [0, 1].every(
            (i) =>
              Math.max(a[i]!, b[i]!) + reach >= lo[i]! && Math.min(a[i]!, b[i]!) - reach <= hi[i]!,
          )
        })
        return close.length === 0 ? '' : JSON.stringify([close.map((x) => x.footprint), margin])
      })
    },
    left(place, g, { op, radius }) {
      const from = g.direction ?? '+z'
      const back = oppositeDirection(from)
      const over = frameMap(from, back, size)
      const onZ = g.kind === 'pocket' ? g.onZ : 0
      const { thickness } = localStock(from, size)
      const near = cutters().flatMap((c) => {
        if (c.op.id === op) return []
        const same = c.direction === from
        if (!same && c.direction !== back) return []
        const at = same ? (p: Vec2) => p : over.at
        // from the other face the whole column goes only when the cut comes out at the top of it
        const need = same ? needOf(g, c.profile.radius) : () => -(thickness + onZ)
        const cut = clearing(plan, port, c, size, at, need, place.box)
        return cut === undefined ? [] : [{ cut, radius: c.profile.radius }]
      })
      if (near.length === 0) return WHOLE
      const smallest = Math.min(radius, ...near.map((c) => c.radius))
      return rest(place, smallest, radius, near)
    },
  }
}

/** The Z a cut must reach at a point of `g` (face frame). */
function needOf(g: Floored, R: number): (p: Vec2) => number {
  const { slope } = g
  if (slope !== undefined) {
    // a level tool on a slope stands this much over its lower side
    const terrace = 2 * R * Math.hypot(...slope.gradient)
    return (p) => slopeZ(slope, p) + terrace
  }
  const flat = floorOf(g)
  return () => flat
}

const floorOf = (g: Floored): number =>
  g.kind === 'pocket' ? -(g.throughDepth ?? g.depth - g.onZ) : -g.depth

/** A point in the frame of the footprints: the setup's, turned, not shifted by the work zero. */
const turnedTo = ({ wcs }: Cutter, p: Vec2): Vec2 =>
  wcs === undefined ? p : toWcs(p, { rotation: wcs.rotation, size: wcs.size })

/** Whether `c` clears a point; undefined when it is nowhere near the box. */
function clearing(
  plan: LoadedPlan,
  port: Region2dPort,
  c: Cutter,
  size: Parameters<typeof localStock>[1],
  at: (p: Vec2) => Vec2,
  need: (p: Vec2) => number,
  box: Bounds2,
): ((p: Vec2) => boolean) | undefined {
  const { path, profile, wcs } = c
  const [a, b] = [at(box.min), at(box.max)]
  if (path !== undefined) {
    const inWcs = (p: Vec2) => (wcs === undefined ? p : toWcs(p, wcs))
    if (!movesNear(path, inWcs(a), inWcs(b), profile.radius)) return undefined
    return (p) => {
      const z = need(p) + Z_SLACK
      return someMove(path, inWcs(at(p)), profile.radius, (s, d) => {
        const rho = d - s.extra
        return (
          rho <= profile.radius + EDGE_SLACK &&
          s.z + profile.surface(Math.max(0, Math.min(rho, profile.radius))) <= z
        )
      })
    }
  }
  const lo: Vec2 = [Math.min(a[0], b[0]), Math.min(a[1], b[1])]
  const hi: Vec2 = [Math.max(a[0], b[0]), Math.max(a[1], b[1])]
  const view = withoutHolding(plan)
  const covers = coversMemo(view, port, () => coversOf(view, port, c, size), c.op.id).filter(
    ({ hole }) =>
      hole === undefined ||
      (hole.centre[0] + hole.radius > lo[0] &&
        hole.centre[0] - hole.radius < hi[0] &&
        hole.centre[1] + hole.radius > lo[1] &&
        hole.centre[1] - hole.radius < hi[1]),
  )
  if (covers.length === 0) return undefined
  const { prisms, margin } = setupWorkholding(c.setup, plan)
  return (p) => {
    const q = at(p)
    const z = need(p) + Z_SLACK
    const cleared = covers.some(
      (x) =>
        x.floor(q) <= z &&
        (x.region === undefined || regionContains(x.region, q)) &&
        (x.hole === undefined ||
          Math.hypot(q[0] - x.hole.centre[0], q[1] - x.hole.centre[1]) <= x.hole.radius),
    )
    if (!cleared || prisms.length === 0) return cleared
    const t = turnedTo(c, q)
    return prisms.every((x) => pointDistance(x.footprint, t) >= margin + 2 * profile.radius)
  }
}

/** What `c` clears by its geometry. A roughing pass leaves stock, so it clears nothing here. */
function coversOf(
  plan: LoadedPlan,
  port: Region2dPort,
  c: Cutter,
  size: Parameters<typeof localStock>[1],
): readonly Cover[] {
  const R = c.profile.radius
  // a round or pointed tool leaves this much at its edge
  const edge = c.profile.surface(R)
  const geometry = planGeometry(plan, port)
  const opening = (region: Region): Region | undefined =>
    port
      .offset(region, R - TOOL_FIT_TOLERANCE)
      .andThen((r) => port.offset(r, TOOL_FIT_TOLERANCE - R))
      .mapOr<Region | undefined>(undefined, (r) => (r.pieces.length === 0 ? undefined : r))
  return c.op.designOperationIds.flatMap((id): Cover[] => {
    const g = geometry.get(id)
    if (g === undefined) return []
    if (g.kind === 'drilling') {
      const { bottom } = g
      if (2 * R > g.diameter + TOOL_FIT_TOLERANCE) return []
      const depth =
        bottom.kind === 'through'
          ? (g.throughDepth ?? localStock(c.direction, size).thickness)
          : bottom.depth - g.onZ
      const hole = { centre: g.center, radius: g.diameter / 2 }
      return [{ region: undefined, hole, floor: () => -depth }]
    }
    if (g.kind === 'pocket' || g.kind === 'facing') {
      if (g.kind === 'pocket' && g.roughing === true) return []
      const { slope } = g
      const flat = floorOf(g) + edge
      const floor = slope === undefined ? () => flat : (p: Vec2) => slopeZ(slope, p) + edge
      const pocket = g.kind === 'pocket' ? g : g.region && regionPocket(g, g.region)
      // a facing without a region covers the whole face
      if (pocket === undefined) return [{ region: undefined, floor }]
      const region = opening(pocketRegion(pocket).region)
      return region === undefined ? [] : [{ region, floor }]
    }
    if (g.kind === 'profile') {
      if (g.roughing === true || 2 * R > g.slotWidth + TOOL_FIT_TOLERANCE) return []
      const slot = slotRegion({ ...g, slotWidth: 2 * R }, size, port)
      if (slot === undefined) return []
      // inside corners keep the tool's radius
      const inside = g.side === 'inside' ? opening(profileLoops(g).region) : undefined
      if (g.side === 'inside' && inside === undefined) return []
      const region =
        inside === undefined ? slot : port.intersect(slot, inside).mapOr(undefined, (r) => r)
      if (region === undefined) return []
      const held =
        (g.tabs.count > 0 || (g.tabs.positions?.length ?? 0) > 0 ? tabHeight(g) : 0) +
        (g.skin === undefined ? 0 : skinHeight(g.skin))
      const depth = g.depth ?? g.throughDepth ?? localStock(c.direction, size).thickness
      return [{ region, floor: () => held + edge - depth }]
    }
    return []
  })
}

const insides = new WeakMap<Place, { nx: number; ny: number; points: Uint8Array }>()

/** The points of a grid over `place` that lie in it: the same ones however often it is asked. */
function pointsInside(place: Place, nx: number, ny: number, at: (k: number) => Vec2): Uint8Array {
  const known = insides.get(place)
  if (known?.nx === nx && known.ny === ny) return known.points
  const points = Uint8Array.from({ length: nx * ny }, (_, k) => (place.holds(at(k)) ? 1 : 0))
  insides.set(place, { nx, ny, points })
  return points
}

/**
 * The part of `place` that none of `cutters` clears, in pieces over a grid. A piece counts from the
 * area on that one tool's rest does (0.5 × R², rest-material.ts), of the smallest tool at work here,
 * and in any case from a tenth of the place on.
 */
function rest(
  place: Place,
  smallest: number,
  radius: number,
  cutters: readonly { cut: (p: Vec2) => boolean; radius: number }[],
): Left | undefined {
  const { box } = place
  const [w, h] = [box.max[0] - box.min[0], box.max[1] - box.min[1]]
  if (!(w > 0 && h > 0)) return WHOLE
  const wanted = Math.sqrt(0.5) * (smallest / 3)
  const step = Math.max(wanted, Math.sqrt((w * h) / POINTS_MAX))
  const [nx, ny] = [Math.max(1, Math.ceil(w / step)), Math.max(1, Math.ceil(h / step))]
  const cell = (w / nx) * (h / ny)
  const at = (k: number): Vec2 => [
    box.min[0] + (((k % nx) + 0.5) * w) / nx,
    box.min[1] + ((Math.floor(k / nx) + 0.5) * h) / ny,
  ]
  const open = new Uint8Array(nx * ny)
  const inside = pointsInside(place, nx, ny, at)
  let total = 0
  let cleared = 0
  let least = radius
  for (let k = 0; k < open.length; k++) {
    if (inside[k] !== 1) continue
    const p = at(k)
    total++
    const by = cutters.find((c) => c.cut(p))
    if (by === undefined) open[k] = 1
    else {
      cleared++
      least = Math.min(least, by.radius)
    }
  }
  if (cleared === 0 || total < POINTS_MIN) return WHOLE
  const counts = Math.min(0.5 * least * least, 0.1 * total * cell)
  let count = 0
  let largest: number[] = []
  const all: number[] = []
  for (let k = 0; k < open.length; k++) {
    if (open[k] !== 1) continue
    const piece = [k]
    open[k] = 2
    for (let i = 0; i < piece.length; i++) {
      const [x, y] = [piece[i]! % nx, Math.floor(piece[i]! / nx)]
      for (let v = Math.max(0, y - 1); v <= Math.min(ny - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(nx - 1, x + 1); u++)
          if (open[v * nx + u] === 1) {
            open[v * nx + u] = 2
            piece.push(v * nx + u)
          }
    }
    if (piece.length * cell <= counts) continue
    count += piece.length
    for (const q of piece) all.push(q)
    if (piece.length > largest.length) largest = piece
  }
  if (count === 0) return undefined
  const points = all.map(at)
  const us = points.map((p) => p[0])
  const vs = points.map((p) => p[1])
  const middle = largest.map(at)
  const mean = (k: 0 | 1) => middle.reduce((s, p) => s + p[k], 0) / middle.length
  const [mu, mv] = [mean(0), mean(1)]
  const far = (p: Vec2) => Math.hypot(p[0] - mu, p[1] - mv)
  return {
    share: count / total,
    at: middle.reduce((a, b) => (far(b) < far(a) ? b : a)),
    box: {
      min: [
        us.reduce((a, b) => Math.min(a, b)) - w / nx / 2,
        vs.reduce((a, b) => Math.min(a, b)) - h / ny / 2,
      ],
      max: [
        us.reduce((a, b) => Math.max(a, b)) + w / nx / 2,
        vs.reduce((a, b) => Math.max(a, b)) + h / ny / 2,
      ],
    },
  }
}

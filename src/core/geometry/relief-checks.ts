/**
 * Where a corner relief leaves a thin wall or none: the relief's side in the material against the
 * rest of its own outline, the stock's edge and the walls of the other cuts of the face.
 * Doc: docs/modes/corner-reliefs.md#checks-dfm. Pure and headless.
 */
import { closestOnChains, regionContains } from './2d/measure'
import { BoxGrid, growBox } from './2d/box-grid'
import { quarterPoints } from './2d/circle'
import { arc, chainBounds, regionLoops, type Element, type Region } from './2d/model'
import type { OperationGeometry, StockGeometry, Vec2 } from './model'
import { pocketRegion, profileChain, shapeOutline } from './outline'
import { outsideRelief, reliefSense, type CornerRelief } from './relief'

/** A relief too near to something: the wall left (mm, 0 = none) and what is behind it. */
export interface ThinRelief {
  readonly corner: CornerRelief
  readonly wall: number
  /** `outline` (its own), `stock`, or another operation's id. */
  readonly to: string
}

type Relieved = Extract<OperationGeometry, { kind: 'pocket' | 'profile' }>

interface Wall {
  readonly e: Element
  readonly to: string
  /** The outline's loop (its own walls only). */
  readonly loop?: number
  /** How far the cut reaches past the element (half the slot of a groove, a hole's radius). */
  readonly reach: number
}

/** Steps round a relief's circle. */
const STEPS = 36
const EPS = 1e-4

interface Cut {
  readonly elements: readonly Element[]
  readonly reach: number
  /** Whether a point lies where the cut, or the waste beyond it, leaves no wall to break. */
  readonly air?: (p: Vec2) => boolean
}

/** The walls of another cut that stand beside material of the same face. */
function cutOf(o: OperationGeometry): Cut | undefined {
  if (o.kind === 'pocket' && o.roughing !== true) {
    const { region } = pocketRegion(o)
    return {
      elements: regionLoops(region).flatMap((l) => l.elements),
      reach: 0,
      air: (p) => regionContains(region, p),
    }
  }
  if (o.kind === 'profile' && o.roughing !== true) {
    const { chain, closed } = profileChain(o)
    const elements = chain.elements
    if (o.side === 'on' || !closed) return { elements, reach: o.slotWidth / 2 }
    const region: Region = { pieces: [{ outer: chain, holes: [] }] }
    return { elements, reach: 0, air: (p) => regionContains(region, p) === (o.side === 'inside') }
  }
  if (o.kind !== 'drilling') return undefined
  const [u, v] = o.center
  const r = o.diameter / 2
  return {
    elements: quarterPoints(o.center, r).map((q, k, all) =>
      arc(q, all[(k + 1) % 4]!, o.center, true),
    ),
    reach: 0,
    air: (p) => Math.hypot(p[0] - u, p[1] - v) < r,
  }
}

/** The points of a relief's edge about 10° apart (and along its slot's sides). */
function edgePoints(c: CornerRelief, r: number): Vec2[] {
  const out: Vec2[] = []
  for (const at of c.from === undefined ? [c.centre] : [c.centre, c.from])
    for (let k = 0; k < STEPS; k++) {
      const a = (2 * Math.PI * k) / STEPS
      const p: Vec2 = [at[0] + r * Math.cos(a), at[1] + r * Math.sin(a)]
      if (outsideRelief(c, r, p) > -EPS) out.push(p)
    }
  return out
}

/**
 * The reliefs of `op` (in its face frame, `stock` the local stock) that leave less than the
 * cutter's radius of wall: each once, with its thinnest. `others`: the other operations of the face.
 */
export function thinReliefs(
  op: Relieved,
  others: readonly OperationGeometry[],
  stock: StockGeometry,
): ThinRelief[] {
  const { relief } = op
  const sense = reliefSense(op)
  if (relief?.radius === undefined || relief.toolRadius === undefined || sense === undefined)
    return []
  const limit = relief.toolRadius
  const r = relief.radius
  const [cu, cv] = relief.bare.center
  const toFace = (p: Vec2): Vec2 => [p[0] + cu, p[1] + cv]
  const out: ThinRelief[] = (relief.unjoined ?? []).map((corner) => ({
    corner,
    wall: 0,
    to: 'outline',
  }))
  if (relief.corners.length === 0) return out
  const bare = shapeOutline(relief.bare)
  if (bare.kind !== 'region') return out
  const own: Region =
    op.kind === 'profile'
      ? { pieces: [{ outer: regionLoops(bare.region)[0]!, holes: [] }] }
      : bare.region
  const loops = regionLoops(own)
  const cell = 4 * (r + limit)
  // the pieces round a point, the walls and the reliefs round a relief (a pattern has thousands)
  const pieces = new BoxGrid<Region['pieces'][number]>(cell)
  for (const p of own.pieces) pieces.add(growBox(chainBounds(p.outer.elements)!, 10 * EPS), p)
  const solid = (p: Vec2) =>
    regionContains({ pieces: pieces.near({ min: p, max: p }) }, p) !== (sense === 1)
  const walls = new BoxGrid<Wall>(cell)
  const put = (elements: readonly Element[], to: string, reach: number, loop?: number) => {
    for (const e of elements)
      walls.add(growBox(chainBounds([e])!, reach), {
        e,
        to,
        reach,
        ...(loop === undefined ? {} : { loop }),
      })
  }
  loops.forEach((l, k) => put(l.elements, 'outline', 0, k))
  const airs = new Map<string, (p: Vec2) => boolean>()
  for (const o of others) {
    const cut = o.id === op.id ? undefined : cutOf(o)
    if (cut === undefined) continue
    put(cut.elements, o.id, cut.reach)
    if (cut.air !== undefined) airs.set(o.id, cut.air)
  }
  const ends: number[] = []
  for (const l of loops) ends.push((ends.at(-1) ?? 0) + l.elements.length)
  const loopOf = new Map(relief.corners.map((c) => [c, ends.findIndex((n) => c.index < n)]))
  const centres = new BoxGrid<CornerRelief>(cell)
  for (const c of relief.corners) centres.add({ min: c.centre, max: c.centre }, c)
  const edges = (p: Vec2) => Math.min(p[0], stock.length - p[0], p[1], stock.width - p[1])
  for (const corner of relief.corners) {
    const at = toFace(corner.at)
    const c = toFace(corner.centre)
    const span = r + limit + (corner.from === undefined ? 0 : dist(corner.from, corner.centre))
    const near = walls.near(growBox({ min: c, max: c }, span)).filter(
      (w) =>
        // not the corner's own two walls
        !(w.to === 'outline' && (dist(w.e.a, at) < EPS || dist(w.e.b, at) < EPS)) &&
        // nor a cut the corner already opens into
        airs.get(w.to)?.(at) !== true,
    )
    // another loop's reliefs reach into the same web
    const reach = 2 * span + r
    const facing = centres
      .near(growBox({ min: corner.centre, max: corner.centre }, reach))
      .filter((o) => loopOf.get(o) !== loopOf.get(corner) && dist(o.centre, corner.centre) < reach)
    let worst: ThinRelief | undefined
    const take = (wall: number, to: string) => {
      const left = Math.max(0, wall)
      if (left < limit - EPS && (worst === undefined || left < worst.wall))
        worst = { corner, wall: left, to }
    }
    for (const q of edgePoints(corner, r)) {
      const p = toFace(q)
      // the side of the relief that lies in the cut's own air
      if (!solid(p)) continue
      if (sense === 1 && edges(at) > EPS) take(edges(p), 'stock')
      for (const o of facing) take(outsideRelief(o, r, q), 'outline')
      for (const w of near) {
        if (airs.get(w.to)?.(p) === true) {
          take(0, w.to)
          continue
        }
        const hit = closestOnChains([{ elements: [w.e] }], p)!
        const d = hit.distance - w.reach
        if (d >= limit) continue
        // only across material, not over the cut's own air
        if (w.to !== 'outline' || solid([(p[0] + hit.point[0]) / 2, (p[1] + hit.point[1]) / 2]))
          take(d, w.to)
      }
    }
    // a relief through to another part of the outline
    if (near.some((w) => w.to === 'outline' && through(corner, r, w.e, c, at, solid)))
      worst = { corner, wall: 0, to: 'outline' }
    if (worst !== undefined) out.push(worst)
  }
  return out
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1])

/** Whether wall `e` runs inside the relief with material between it and the corner. */
function through(
  c: CornerRelief,
  r: number,
  e: Element,
  centre: Vec2,
  at: Vec2,
  solid: (p: Vec2) => boolean,
): boolean {
  const { point } = closestOnChains([{ elements: [e] }], centre)!
  const local: Vec2 = [point[0] - centre[0] + c.centre[0], point[1] - centre[1] + c.centre[1]]
  return (
    outsideRelief(c, r, local) < -EPS && solid([(point[0] + at[0]) / 2, (point[1] + at[1]) / 2])
  )
}

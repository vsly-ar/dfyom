/**
 * What a tab bridges to (DF1285): whether the stock beyond an outline's slot stays joined to a
 * whole stock side once every through cut of the part is made. `tab-hold.ts` alone reads the stock
 * rectangle: it follows one ray across the slot, so it misses scrap joined sideways (inside an L)
 * and knows no other cut. Here the plate that is left standing is taken apart:
 *
 * - **pieces**: the stock face less every through cut on the axis (slots, lines, holes, through
 *   pockets), shrunk by half the thinnest web, so stock joined by less than that web is two pieces;
 * - **held pieces**: those along a stock side that no slot or line runs off, over half its length
 *   or more, and those that the tabs of *other* outlines join to a held one.
 *
 * `withTabHolds` writes the stretches of each outline where a tab holds into `tabs.holds`, which
 * `resolveProfileTabs` reads for everybody (evaluation, toolpaths, DFM, markers); it leaves them
 * out where the rectangle's rule gives the same tabs, so those inputs stay as they were.
 * The 2D port is called only for outlines with a tab the strips along the sides do not settle.
 * A failed port call leaves the stock it was about loose (the check errs towards a warning).
 *
 * Not seen: cuts from the side faces and on user planes, blind cuts that meet in the middle, other
 * parts on a shared stock (`partOf`), clamps. Every through cut counts, whatever the machining order.
 * Doc: docs/modes/design-v0.4.md#what-a-tab-bridges-to-df1285
 */
import { BoxGrid, growBox } from './2d/box-grid'
import { intersect } from './2d/crossings'
import {
  chainLength,
  chainSampler,
  closestOnChains,
  elementClosest,
  regionContains,
} from './2d/measure'
import {
  arc,
  boundsOverlap,
  chainBounds,
  line,
  regionLoops,
  signedArea,
  type Bounds2,
  type Element,
  type Loop,
  type Region,
} from './2d/model'
import type { Region2dPort } from './2d/port'
import { keepUnlessTrapped } from './2d/traps'
import { localStock, type Direction } from './face'
import { lineChains } from './line'
import { EPSILON, onAxisFace, type OperationGeometry, type StockGeometry, type Vec2 } from './model'
import { pocketRegion, profileChain, profileLoops, profileOutlines } from './outline'
import { webMin } from './outline-neighbours'
import { withoutReliefs } from './relief'
import {
  freeSides,
  profileHoldInput,
  resolveProfileTabs,
  slotReach,
  spanHolds,
  TAB_HOLD_STEP,
  type ResolvedTabs,
} from './tab-hold'
import {
  frameMap,
  isThroughGeometry,
  mapRegion,
  OPPOSITE,
  rectangle,
  slotRegion,
} from './through-depth'
import { pushAll } from '../../shared/long-arrays'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>
type Stretch = readonly [number, number]

/** A held piece lies along more than this share of a stock side. */
const SIDE_SHARE = 0.5
/** The ends of a stretch are found to this (mm). */
const STRETCH_EPS = 1e-8
/** Tolerance of the 2D port's offsets (mm). */
const OFFSET_SLACK = 0.01

const regionOf = (loops: readonly Loop[]): Region => ({
  pieces: loops.map((outer) => ({ outer, holes: [] })),
})
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const mod = (x: number, m: number): number => (m > 0 ? ((x % m) + m) % m : 0)

/** A through cut, in the face frame of its plate. */
interface Cut {
  readonly op: OperationGeometry
  /** It takes nothing away outside this. */
  readonly box: Bounds2
  /** A slot or a line, which parts stock: a side it runs off is no side to hold on to. */
  readonly parts: boolean
  /** What it takes away; undefined when the port failed. */
  readonly region: () => Region | undefined
}

/** One outline of a through profile, its points in the face frame of the plate. */
interface Outline {
  /** The operation, one per outline (FR6), without corner reliefs, in its own face frame. */
  readonly op: Profile
  readonly length: number
  /** Tab centres by the rectangle's rule. */
  readonly centres: readonly number[]
  /** Both ends of the slot's cross-section at distance `s`: at the part and beyond the slot. */
  readonly ends: (s: number) => { readonly part: Vec2; readonly beyond: Vec2 } | undefined
  /** The distance along the outline of a tab over `p` (a point in this slot); none: undefined. */
  readonly tabOver: (p: Vec2) => number | undefined
}

/** The cuts through the stock along the axis of `direction`, in that face's frame. */
function throughCuts(
  ops: readonly OperationGeometry[],
  direction: Direction,
  stock: StockGeometry,
  port: Region2dPort,
): Cut[] {
  const face = localStock(direction, stock)
  const rect: Bounds2 = { min: [0, 0], max: [face.length, face.width] }
  const out: Cut[] = []
  const add = (
    op: OperationGeometry,
    loops: readonly Loop[],
    reach: number,
    region: () => Region | undefined,
  ) => {
    const from = op.direction ?? '+z'
    const map = from === direction ? undefined : frameMap(from, direction, stock)
    const place = (r: Region) => (map === undefined ? r : mapRegion(r, map))
    const b = chainBounds(regionLoops(place(regionOf(loops))).flatMap((l) => l.elements))
    if (b === undefined) return
    const box = growBox(b, reach)
    if (!boundsOverlap(box, rect, 0)) return
    let made: { readonly region: Region | undefined } | undefined
    out.push({
      op,
      box,
      parts: op.kind === 'profile' || op.kind === 'line',
      region: () => {
        if (made === undefined) {
          const r = region()
          made = { region: r === undefined ? undefined : place(r) }
        }
        return made.region
      },
    })
  }
  for (const op of ops) {
    const from = op.direction ?? '+z'
    if (!onAxisFace(op) || (from !== direction && from !== OPPOSITE[direction])) continue
    if (isThroughGeometry(op))
      add(op, profileLoops(op).chains, slotReach(op)[1], () => slotRegion(op, stock, port))
    else if (op.kind === 'line' && op.through === true) {
      const r = op.cutter.diameter / 2
      const lines = lineChains(op).lines.map((l): Loop => ({ elements: l.elements }))
      add(op, lines, r, () =>
        lines
          .slice(1)
          .reduce(
            (acc, l) => acc.andThen((a) => port.offsetPath(l, r).andThen((b) => port.union(a, b))),
            port.offsetPath(lines[0]!, r),
          )
          .mapOr(undefined, (x) => x),
      )
    } else if (op.kind === 'drilling' && op.bottom.kind === 'through') {
      const a: Vec2 = [op.center[0] + op.diameter / 2, op.center[1]]
      const disc: Loop = { elements: [arc(a, a, op.center, true)] }
      add(op, [disc], 0, () => regionOf([disc]))
    } else if (op.kind === 'pocket' && op.through === true && op.roughing !== true) {
      const { region } = pocketRegion(op)
      add(op, regionLoops(region), 0, () => region)
    }
  }
  return out
}

/** The outlines of a through profile `op` (none held by an onion skin), on the plate of `direction`. */
function outlinesOf(op: Profile, direction: Direction, stock: StockGeometry): Outline[] {
  if (!isThroughGeometry(op) || op.skin !== undefined) return []
  const from = op.direction ?? '+z'
  const face = localStock(from, stock)
  const there = from === direction ? undefined : frameMap(from, direction, stock)
  const back = from === direction ? undefined : frameMap(direction, from, stock)
  return profileOutlines(op).flatMap((v): Outline[] => {
    const view = withoutReliefs(v)
    const { chain, closed } = profileChain(view)
    if (!closed) return []
    const { centres } = resolveProfileTabs(view, face)
    const at = chainSampler(chain, true)
    const length = chainLength(chain)
    const sign = signedArea(chain) >= 0 ? 1 : -1
    const [lo, hi] = slotReach(view)
    // an opening's part lies outside its loop
    const [part, beyond] = view.side === 'inside' ? [hi, lo] : [lo, hi]
    const starts: number[] = []
    let s0 = 0
    for (const e of chain.elements) {
      starts.push(s0)
      s0 += chainLength({ elements: [e] })
    }
    return [
      {
        op: view,
        length,
        centres,
        ends: (s) =>
          at(s).mapOr(undefined, ({ point: p, tangent: t }) => {
            const end = (d: number): Vec2 => {
              const q: Vec2 = [p[0] + sign * t[1] * d, p[1] - sign * t[0] * d]
              return there === undefined ? q : there.at(q)
            }
            return { part: end(part), beyond: end(beyond) }
          }),
        tabOver: (p) => {
          const q = back === undefined ? p : back.at(p)
          const c = closestOnChains([chain], q)
          if (c === undefined || c.distance > Math.max(-lo, hi) + EPSILON) return undefined
          const e = chain.elements[c.element]!
          const s = starts[c.element]! + distanceOn(e, c.point)
          const on = centres.some((x) => {
            const d = Math.abs(mod(x, length) - s)
            return Math.min(d, length - d) <= view.tabs.width / 2 + EPSILON
          })
          return on ? s : undefined
        },
      },
    ]
  })
}

/** How far along an element its point `p` lies (mm). */
function distanceOn(e: Element, p: Vec2): number {
  if (e.kind === 'line') return dist(e.a, p)
  const angle = (q: Vec2) => Math.atan2(q[1] - e.centre[1], q[0] - e.centre[0])
  const turn = e.ccw ? angle(p) - angle(e.a) : angle(e.a) - angle(p)
  const s = mod(turn, 2 * Math.PI) * dist(e.a, e.centre)
  return s > chainLength({ elements: [e] }) + EPSILON ? 0 : s
}

/** What stands of the stock on one face axis once every through cut is made. */
class Plate {
  private readonly cuts: readonly Cut[]
  private readonly outlines: readonly Outline[]
  private readonly face: { readonly length: number; readonly width: number }
  private pieces: Pieces | undefined

  constructor(
    ops: readonly OperationGeometry[],
    private readonly direction: Direction,
    private readonly stock: StockGeometry,
    private readonly port: Region2dPort,
  ) {
    this.face = localStock(direction, stock)
    this.cuts = throughCuts(ops, direction, stock, port)
    this.outlines = this.cuts.flatMap((c) =>
      c.op.kind === 'profile' ? outlinesOf(c.op, direction, stock) : [],
    )
  }

  /** Whether a tab of `view` (an outline of this face) holds at a distance along it. */
  holdTest(view: Profile): (s: number) => boolean {
    const own = outlinesOf(view, this.direction, this.stock)[0]
    if (own === undefined) return () => false
    const { length: L, width: W } = this.face
    const tol = EPSILON
    const inStock = (p: Vec2) => p[0] >= -tol && p[0] <= L + tol && p[1] >= -tol && p[1] <= W + tol
    const strip = this.stripTest(own)
    let joined: ((p: Vec2) => boolean) | undefined
    return (s) => {
      const e = own.ends(s)
      if (e === undefined || !inStock(e.part) || !inStock(e.beyond)) return false
      if (strip(e.part, e.beyond)) return true
      joined ??= this.joinedTest(own)
      return joined(e.beyond)
    }
  }

  /**
   * The strip along a stock side that this slot stays clear of and no other cut touches, however
   * narrow (D40), reached straight across the slot past nothing but stock: no port call for an
   * outline without hollows.
   */
  private stripTest(own: Outline): (part: Vec2, beyond: Vec2) => boolean {
    const { length: L, width: W } = this.face
    const chain = profileChain(own.op).chain
    const reach = slotReach(own.op)[1]
    const b = chainBounds(chain.elements)
    if (b === undefined) return () => false
    const box = growBox(b, reach)
    const others = this.cuts.filter((c) => c.op.id !== own.op.id).map((c) => c.box)
    // FR6: the profile's other outlines
    for (const o of this.outlines) {
      if (o.op.id !== own.op.id || sameOutline(o.op, own.op)) continue
      const x = chainBounds(profileChain(o.op).chain.elements)
      if (x !== undefined) others.push(growBox(x, reach))
    }
    const strips: Bounds2[] = [
      { min: [0, 0], max: [L, box.min[1]] },
      { min: [box.max[0], 0], max: [L, W] },
      { min: [0, box.max[1]], max: [L, W] },
      { min: [0, 0], max: [box.min[0], W] },
    ]
    const free = freeSides(profileHoldInput(own.op, this.face))
    const whole = strips.map((x, k) => !free[k] && !others.some((o) => boundsOverlap(o, x, 0)))
    let grown: readonly Element[] | null | undefined
    /** The loop grown by the slot, only for a loop with hollows (a straight line can re-enter). */
    const hollow = !isConvex(chain)
    const clear = (p: Vec2, q: Vec2): boolean => {
      if (!hollow) return true
      grown ??= this.port
        .offset(regionOf([chain]), -reach)
        .mapOr<readonly Element[] | null>(null, (r) => regionLoops(r).flatMap((l) => l.elements))
      if (grown === null) return false
      const d = dist(p, q)
      if (d <= OFFSET_SLACK) return true
      const ray = line(p, q)
      const box = growBox(chainBounds([ray])!, EPSILON)
      return grown.every((e) => {
        if (!boundsOverlap(chainBounds([e])!, box)) return true
        const hits = intersect(ray, e)
        return hits !== 'overlap' && hits.every((h) => h.s * d <= OFFSET_SLACK)
      })
    }
    return (part, q) => {
      const d = dist(part, q)
      if (!(d > 0)) return false
      const n: Vec2 = [(q[0] - part[0]) / d, (q[1] - part[1]) / d]
      const t = [
        n[1] < -EPSILON ? q[1] / -n[1] : Infinity,
        n[0] > EPSILON ? (L - q[0]) / n[0] : Infinity,
        n[1] > EPSILON ? (W - q[1]) / n[1] : Infinity,
        n[0] < -EPSILON ? q[0] / -n[0] : Infinity,
      ]
      const m = Math.min(...t)
      if (!t.some((x, k) => x <= m + EPSILON && whole[k])) return false
      const exit: Vec2 = [q[0] + n[0] * Math.max(0, m), q[1] + n[1] * Math.max(0, m)]
      const way = chainBounds([line(q, exit)])!
      return !others.some((o) => boundsOverlap(o, way, 0)) && clear(q, exit)
    }
  }

  /** Whether the stock at a point is joined to a held piece without the tabs of `own`. */
  private joinedTest(own: Outline): (p: Vec2) => boolean {
    const pieces = (this.pieces ??= new Pieces(this.cuts, this.outlines, this.face, this.port))
    const held = pieces.held(own.op)
    return (p) => {
      const at = pieces.at(p, own.op)
      return at !== undefined && held.has(at)
    }
  }
}

/** The same outline of one operation: two never start at one point. */
const sameOutline = (a: Profile, b: Profile): boolean => {
  if (a === b) return true
  if (a.id !== b.id) return false
  const p = profileChain(a).chain.elements[0]?.a
  const q = profileChain(b).chain.elements[0]?.a
  return p !== undefined && q !== undefined && p[0] === q[0] && p[1] === q[1]
}

/** A counter-clockwise or clockwise loop that turns one way only (a straight line leaves it once). */
function isConvex(l: Loop): boolean {
  const sign = signedArea(l) >= 0 ? 1 : -1
  const dir = (e: Element, end: boolean): Vec2 => {
    if (e.kind === 'line') return [e.b[0] - e.a[0], e.b[1] - e.a[1]]
    const p = end ? e.b : e.a
    const r: Vec2 = [p[0] - e.centre[0], p[1] - e.centre[1]]
    return e.ccw ? [-r[1], r[0]] : [r[1], -r[0]]
  }
  return l.elements.every((e, i) => {
    if (e.kind === 'arc' && e.ccw !== sign > 0) return false
    const a = dir(e, true)
    const b = dir(l.elements[(i + 1) % l.elements.length]!, false)
    return sign * (a[0] * b[1] - a[1] * b[0]) >= -1e-6 * Math.hypot(...a) * Math.hypot(...b)
  })
}

/** The pieces the through cuts leave, and which of them other outlines' tabs join. */
class Pieces {
  private readonly grid: BoxGrid<{ readonly e: Element; readonly piece: number }>
  /** Pieces along a stock side. */
  private readonly sides = new Set<number>()
  private readonly joins: { readonly by: Profile; readonly a: number; readonly b: number }[] = []
  /** A point on the edge of a piece lies within this of the piece shrunk by half the web. */
  private readonly near: number

  constructor(
    cuts: readonly Cut[],
    private readonly outlines: readonly Outline[],
    face: { readonly length: number; readonly width: number },
    port: Region2dPort,
  ) {
    const slots = cuts.flatMap((c) => (c.op.kind === 'profile' ? [c.op.slotWidth] : []))
    const narrowest = Math.min(...slots)
    const web = webMin(narrowest, narrowest)
    // √2: a square corner; never as far as the piece across the narrowest slot
    this.near = Math.min((web / 2) * Math.SQRT2, web / 2 + 0.9 * narrowest) + OFFSET_SLACK
    this.grid = new BoxGrid(Math.max(4 * this.near, 2))
    const parts = cuts.flatMap((c) =>
      c.op.kind === 'profile' && c.op.side === 'outside' ? profileLoops(c.op).chains : [],
    )
    /** A hole or pocket wholly inside a part parts no scrap. */
    const buried = (c: Cut): boolean => {
      if (c.parts) return false
      const { min, max } = c.box
      const mid: Vec2 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]
      return parts.some(
        (l) =>
          (closestOnChains([l], mid)?.distance ?? 0) > dist(min, max) / 2 &&
          regionContains(regionOf([l]), mid),
      )
    }
    let left: Region | undefined = rectangle(face.length, face.width)
    for (const c of cuts) {
      if (left === undefined || buried(c)) continue
      const r = c.region()
      left = r === undefined ? undefined : port.difference(left, r).mapOr(undefined, (x) => x)
    }
    const shrunk =
      left === undefined ? undefined : port.offset(left, web / 2).mapOr(undefined, (x) => x)
    const sides = [
      { axis: 1, at: 0, length: face.length },
      { axis: 0, at: face.length, length: face.width },
      { axis: 1, at: face.width, length: face.length },
      { axis: 0, at: 0, length: face.width },
    ] as const
    const open = sides.map(({ axis, at }) =>
      cuts.some(
        (c) => c.parts && (at === 0 ? c.box.min[axis] < -EPSILON : c.box.max[axis] > at + EPSILON),
      ),
    )
    shrunk?.pieces.forEach((p, i) => {
      const elements = [p.outer, ...p.holes].flatMap((l) => l.elements)
      for (const e of elements) this.grid.add(chainBounds([e])!, { e, piece: i })
      sides.forEach(({ axis, at, length }, k) => {
        const on = at === 0 ? web / 2 : at - web / 2
        const along = elements.reduce(
          (sum, e) =>
            e.kind === 'line' &&
            Math.abs(e.a[axis] - on) <= OFFSET_SLACK &&
            Math.abs(e.b[axis] - on) <= OFFSET_SLACK
              ? sum + dist(e.a, e.b)
              : sum,
          0,
        )
        if (!open[k] && along > SIDE_SHARE * length) this.sides.add(i)
      })
    })
    for (const o of outlines)
      for (const c of o.centres) {
        // the tab joins what lies at both ends of it over its whole width
        const w = o.op.tabs.width * 0.45
        const found = [c - w, c, c + w].map((s) => {
          const e = o.ends(s)
          return e === undefined ? undefined : [this.at(e.part, o.op), this.at(e.beyond, o.op)]
        })
        const [a, b] = found[0] ?? []
        if (a === undefined || b === undefined) continue
        if (found.every((f) => f?.[0] === a && f[1] === b)) this.joins.push({ by: o.op, a, b })
      }
  }

  /** The piece at `p`, a point at the end of a tab of `of`; through another outline's tab there. */
  at(p: Vec2, of: Profile): number | undefined {
    const own = this.touching(p)
    if (own !== undefined) return own
    for (const o of this.outlines) {
      if (sameOutline(o.op, of)) continue
      const s = o.tabOver(p)
      const far = s === undefined ? undefined : o.ends(s)?.part
      const piece = far === undefined ? undefined : this.touching(far)
      if (piece !== undefined) return piece
    }
    return undefined
  }

  private touching(p: Vec2): number | undefined {
    let best: { readonly d: number; readonly piece: number } | undefined
    for (const { e, piece } of this.grid.near(growBox({ min: p, max: p }, this.near))) {
      const d = dist(p, elementClosest(e, p))
      if (d <= this.near && (best === undefined || d < best.d)) best = { d, piece }
    }
    return best?.piece
  }

  /** The held pieces when the tabs of `without` are not counted. */
  held(without: Profile): ReadonlySet<number> {
    const held = new Set(this.sides)
    const joins = this.joins.filter((j) => !sameOutline(j.by, without))
    for (let more = held.size > 0; more;) {
      more = false
      for (const { a, b } of joins)
        if (held.has(a) !== held.has(b)) {
          held.add(a).add(b)
          more = true
        }
    }
    return held
  }
}

/** The stretches of `[0, length]` where `held` is true, sampled as the tabs' spans. */
function stretches(held: (s: number) => boolean, length: number): Stretch[] {
  const n = Math.max(1, Math.ceil(length / TAB_HOLD_STEP))
  const h = length / n
  const on = Array.from({ length: n }, (_, j) => held(j * h))
  if (on.every((x) => x)) return [[0, length]]
  /** Where `held` changes between two samples, on its held side. */
  const edge = (yes: number, no: number): number => {
    while (Math.abs(yes - no) > STRETCH_EPS) {
      const m = (yes + no) / 2
      if (held(m)) yes = m
      else no = m
    }
    return yes
  }
  const out: Stretch[] = []
  for (let j = 0; j < n; j++) {
    if (!on[j] || on[(j - 1 + n) % n]) continue
    let k = j
    while (on[(k + 1) % n]) k++
    // a stretch over the start point ends past the length
    out.push([edge(j * h, (j - 1) * h), edge(k * h, (k + 1) * h)])
  }
  return out
}

const sameTabs = (a: ResolvedTabs, b: ResolvedTabs): boolean =>
  a.anyHeld === b.anyHeld &&
  a.unheld.length === b.unheld.length &&
  a.unheld.every((x, i) => x === b.unheld[i]) &&
  a.centres.every((x, i) => x === b.centres[i])

/**
 * The operations with `tabs.holds` on the through profiles whose tabs the stock rectangle alone
 * judges wrongly. `always`: on this operation in any case, for a preview of other tabs on it
 * (the stretches do not depend on its own tabs). `partOf`: the part of an operation, when `ops`
 * are several parts' planned together: each part is judged by its own cuts, as Design does, so
 * its tabs stay where Design shows them.
 */
export function withTabHolds(
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
  options: { readonly always?: string; readonly partOf?: (id: string) => number } = {},
): OperationGeometry[] {
  if (port === undefined) return [...ops]
  const { always, partOf } = options
  const parts = new Map<number, OperationGeometry[]>()
  for (const o of ops) {
    if (!onAxisFace(o) || !isThroughCut(o)) continue
    const k = partOf?.(o.id) ?? 0
    const cuts = parts.get(k)
    if (cuts === undefined) parts.set(k, [o])
    else cuts.push(o)
  }
  const found = new Map<string, readonly Stretch[]>()
  for (const cuts of parts.values()) {
    if (!cuts.some((o) => o.id === always || asked(o))) continue
    const holds = remembered(port, JSON.stringify([stock, always ?? null, cuts]), () =>
      findHolds(cuts, stock, port, always),
    )
    for (const [id, h] of holds) found.set(id, h)
  }
  if (found.size === 0) return [...ops]
  return ops.map((op) => {
    if (op.kind !== 'profile') return op
    // DF122 R4: a roughing profile lifts over its owner's tabs
    const holds = found.get(op.roughing === true ? (op.roughingOf ?? '') : op.id)
    return holds === undefined ? op : { ...op, tabs: { ...op.tabs, holds } }
  })
}

/** A cut through the whole stock, whatever is left standing in its slot. */
const isThroughCut = (op: OperationGeometry): boolean =>
  isThroughGeometry(op) ||
  (op.kind === 'line' && op.through === true) ||
  (op.kind === 'drilling' && op.bottom.kind === 'through') ||
  (op.kind === 'pocket' && op.through === true && op.roughing !== true)

/** A profile whose tabs need stock beyond the slot (an opening's hold its waste to the part). */
const asked = (op: OperationGeometry): op is Profile =>
  isThroughGeometry(op) &&
  op.side !== 'inside' &&
  op.skin === undefined &&
  (op.tabs.positions?.length ?? op.tabs.count) > 0

type Found = ReadonlyMap<string, readonly Stretch[]>

/**
 * The last answers per port, by what they were computed from: one design edit maps the part
 * several times (command, findings, markers), each with new objects.
 */
const answers = new WeakMap<Region2dPort, Map<string, Found>>()
const REMEMBERED = 8

function remembered(port: Region2dPort, key: string, compute: () => Found): Found {
  let known = answers.get(port)
  if (known === undefined) answers.set(port, (known = new Map()))
  const cache = known
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  return keepUnlessTrapped(port, compute, (v) => {
    cache.set(key, v)
    if (cache.size > REMEMBERED) cache.delete(cache.keys().next().value!)
  })
}

function findHolds(
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort,
  always: string | undefined,
): Found {
  const plates = new Map<Direction, Plate>()
  const found = new Map<string, readonly Stretch[]>()
  for (const op of ops) {
    if (!isThroughGeometry(op) || op.side === 'inside' || op.skin !== undefined) continue
    if (op.id !== always && !asked(op)) continue
    const direction = op.direction ?? '+z'
    let plate = plates.get(direction)
    if (plate === undefined) plates.set(direction, (plate = new Plate(ops, direction, stock, port)))
    const holds = profileHolds(op, plate, localStock(direction, stock), op.id === always)
    if (holds !== undefined) found.set(op.id, holds)
  }
  return found
}

/** Every outline's stretches, one after the other as `tabs.positions`; undefined: not needed. */
function profileHolds(
  op: Profile,
  plate: Plate,
  face: { readonly length: number; readonly width: number },
  always: boolean,
): Stretch[] | undefined {
  const out: Stretch[] = []
  let start = 0
  let needed = always
  for (const v of profileOutlines(op)) {
    const view = withoutReliefs(v)
    const { chain, closed } = profileChain(view)
    if (!closed) return undefined
    const length = chainLength(chain)
    const held = plate.holdTest(view)
    const plain = resolveProfileTabs(view, face)
    const settled =
      !always &&
      plain.moved.length === 0 &&
      plain.unheld.length === 0 &&
      plain.centres.every((c) => spanHolds(held, c, view.tabs.width))
    const own: Stretch[] = settled ? [[0, length]] : stretches(held, length)
    if (!needed && !settled) {
      const tabs = { ...view.tabs, holds: own }
      needed = !sameTabs(plain, resolveProfileTabs({ ...view, tabs }, face))
    }
    pushAll(
      out,
      own.map(([a, b]): Stretch => [start + a, start + b]),
    )
    start += length
  }
  return needed ? out : undefined
}

/**
 * `cut`, the profile `nominal` at another size (FR1, `cutOperationGeometry`), with the nominal's
 * stretches: tabs go where the design shows them.
 */
export function withHoldsOf(cut: Profile, nominal: Profile): Profile {
  const holds = nominal.tabs.holds
  if (holds === undefined) return cut
  const total = (op: Profile) =>
    chainLength({
      elements: profileOutlines(withoutReliefs(op)).flatMap((v) => profileChain(v).chain.elements),
    })
  const k = total(cut) / total(nominal)
  return { ...cut, tabs: { ...cut.tabs, holds: holds.map(([a, b]): Stretch => [a * k, b * k]) } }
}

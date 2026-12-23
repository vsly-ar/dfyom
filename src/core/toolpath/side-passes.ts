/**
 * Side passes (proposal-side-entry SE-b): an open strip too narrow for adaptive clearing, cut
 * from its open side inward at a bounded load. Sloped floors' levels open at the stock's edge use
 * it through `side-clearing.ts`.
 *
 * The passes of a level are curves at a constant distance from what must stand (closed walls, a
 * slope's step, islands), from the farthest that still touches material to the wall less its
 * allowance. After the pass at distance d only material nearer than d − R to what stands is left,
 * so every pass cuts a shell as thick as the spacing, with air on its other side: no slot, no
 * helix. Each pass starts and ends in the air just past the stock's edge, as near as the
 * other entries from there (`openPad`).
 *
 * The room past the edge is never taken as free at depth: no setup says what stands there unless
 * its workholding is modelled, and even then not all of it. A return runs low (DF1030) only where
 * the tool's whole disc along it lies where fed moves of this operation have had it: up its own
 * leg, across what they cut, down the next start's leg, `TRAVEL_MARGIN` over the deepest of them
 * it needs. Where that is not proven it lifts to the retract height (the clearance height where the
 * way comes within `HOLDER_REACH` of a blocked zone, DF1142). The tool goes down at rapid only in a column a fed move of this operation has
 * cleared, to 0.5 mm above where it was; from there it is fed down and on to the next start, at
 * most a load away. Anywhere else it is fed straight down from where it travelled.
 * In a trusted setup (`trustSetup`, DF1157: safe-links.md#nothing-but-the-setup-df1157) the room
 * past the edge is free but near workholding: returns cross it and descents 1 mm clear of the
 * stock go at rapid.
 *
 * The engagement is measured along every pass against the exact cut of the passes before it.
 * Over the load it is allowed in inside corners alone, up to `SIDE_CORNER_DEG`, with the feed
 * lowered to the load's mean force (DF1090). A stretch that would pass that (a channel behind an
 * island, a mouth narrower than what lies behind it) is not cut: it counts as standing and is
 * reported as `held`.
 * Doc: docs/plans/proposal-side-entry.md#se-b-implementation-notes
 *
 * Pure, headless; the 2D port is passed in.
 */
import { EPSILON, type Vec2 } from '../geometry/model'
import { arc, line, regionArea, regionLoops, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { faceRectangle } from '../geometry/open-sides'
import type { AppError } from '../../shared/errors/app-error'
import { Err, Ok, type AppResult } from '../../shared/result'
import { isRegion2dTrap } from '../geometry/2d/traps'
import { noSteps, type Steps } from '../workers/steps'
import { commonIssues, toolpath } from './common'
import { mergeShort } from './engagement-feed'
import type { GeneratorInput, Toolpath, Vec3 } from './model'
import { concaveArcFeed, MoveBuilder, segLength, segPoint, segSlice, type Seg } from './path'
import {
  engagementFeedFactor,
  FEED_RAISE_MAX,
  flattenLoop,
  LINK_LIFT,
  LOOP_MAX_DEG,
  MIN_CUTTING_RADIUS,
  probeLimit,
  sliceSegs,
} from './region-adaptive'
import { PAD_SHARE } from './region-open-entry'
import { BESIDE_MARGIN, OVER_BOTTOM } from './beside-stock'
import { loopRing } from './region-rings'
import { TRAVEL_MARGIN } from './material-check'
import { maxOf } from '../../shared/long-arrays'

/** The first pass of a level takes this share of the load: the stock's real edge is not known. */
export const FIRST_LOAD = 0.6
/** The engagement allowed in inside corners (degrees): adaptive's corner allowance. */
export const SIDE_CORNER_DEG = LOOP_MAX_DEG
/**
 * The widest sliver (mm) a fed way at a level from where the tool has been to a pass's start may
 * sweep past the two columns at its ends; a twentieth of a millimetre, far inside the 1 mm the
 * stock's sides are trusted to (`BESIDE_MARGIN`).
 */
export const RETURN_SLIVER = 0.05
/** The longest such way (mm) for a tool of radius `R`: its sliver is way² / 8R. */
export const linkMost = (R: number): number => Math.sqrt(8 * R * RETURN_SLIVER)
/** The most turns of a pass's path a low return retraces at either end (DF1030). */
const LEG_POINTS = 12
/** The spacing (mm) a low return's ground is sampled at before its exact proof. */
const GROUND_STEP = 0.25
/**
 * What of the tool's way a low return's proof leaves to the boundaries it shares with the ground
 * (mm²): a way along a straight the tool cut runs on that cut's edge. A chord of an arc, a twentieth
 * of a millimetre off it, leaves a hundred times more.
 */
const PROOF_AREA = 1e-4
/**
 * DF1142: a return farther than this (mm) from every blocked zone, its margin included, crosses at
 * the retract height, not over the workholding. Where no holder is stated (else its own reach,
 * DF1163): this is past the widest spindle body of the library's holders (Ø80 mm), with room.
 */
export const HOLDER_REACH = 50

/** The link feed: the tool goes through air at it from beside the stock to a pass's start. */
export const entryFeed = (cutting: {
  readonly feedRate: number
  readonly adaptive?: { readonly maxFeed?: number | undefined } | undefined
}): number =>
  Math.min(cutting.feedRate * FEED_RAISE_MAX, cutting.adaptive?.maxFeed ?? cutting.feedRate)
/** The last of a way down where the tool has been is fed (mm): the machine does not stop there. */
export const LAST_FED = 0.5
/** Sampling along a pass's arcs (mm), and along its straights. */
const STEP = 0.1
const LINE_STEP = 0.3
/** The probe circle's inset (mm): material thinner than this at the rim does not count. */
const INSET = 0.0015
const PROBES = 360
/** The probes that only ask whether there is material at all. */
const TOUCH_PROBES = 120
/** Engagement up to this (degrees) is air. */
const AIR_DEG = 2
/** No feed piece is shorter than this (mm). */
const MIN_PIECE = 0.5
/** How far the way to and from the air may turn off the pass (radians). */
const WAYS = [0, Math.PI / 6, Math.PI / 3, Math.PI / 2]
/** Two cuts of a pass this many radii apart are two runs, else one. */
const GAP = 4
/** The steps of the search for the way to the air (mm). */
const WAY_STEP = 0.5
/** Most corner radii tried for one distance. */
const MAX_CORNERS = 200
/**
 * DF1065: a steady pass may read this much (degrees) over the load's angle: with it the engagement
 * oracle, which samples between the readings, stays within adaptive's own limit + 4°.
 */
const STEADY_OVER = 2
/** DF1065: the widest corner tried for a steady pass, in tool radii. */
const STEADY_ROUND = 100
/** Two corner radii this close (mm) are the same. */
const CORNER_END = 0.02
/** Most stretches set aside as held per level before the rest is given up. */
const MAX_HELD = 60

/** One level, in machining order. */
export interface SideLevel {
  readonly z: number
  /** The highest material over the region (the level above, or the stock's top there). */
  readonly top: number
  /** What the level may clear (face frame); past the stock's edge it does not matter. */
  readonly region: Region
  /** Where material stands above `z`; absent: the whole stock face. */
  readonly present?: Region
}

export interface SidePassOperation {
  readonly levels: readonly SideLevel[]
  /** Never entered or crossed, at any height: workholding with its margin, other parts. */
  readonly blocked?: Region
  /** DF1163: how far from its axis the holder can meet it (mm); absent: `HOLDER_REACH`. */
  readonly reach?: number
}

export interface SidePassStrategy {
  /** Left on what stands (mm). */
  readonly allowance: number
  readonly direction: 'climb' | 'conventional'
  /** The first pass's share of the load; absent: `FIRST_LOAD`. */
  readonly firstLoad?: number
  /**
   * DF1065: no pass exceeds the load, in inside corners neither (as adaptive's passes): each
   * distance is cut once, its corners as wide as that takes. What stays in them is the caller's
   * to clear (`SideLevelReport.swept`). Absent: corners up to `SIDE_CORNER_DEG`, cut whole.
   */
  readonly steady?: true
}

/** `cutting.stepover` is the load (mm), `feedRate` and `stepdown` rated for it. */
export type SidePassInput = GeneratorInput<SidePassOperation, SidePassStrategy>

export interface SideLevelReport {
  readonly z: number
  readonly passes: number
  /** The largest engagement measured (degrees), and the load's. */
  readonly maxDeg: number
  readonly limitDeg: number
  /**
   * Not cut from the side: the stretches set aside, what lies behind them, and what stands under
   * those of the levels above. What the tool cannot enter at all (a gap narrower than
   * it, the tips of sharp corners) is not in it.
   */
  readonly held: Region
  /** What the passes cleared at this level (exact); absent: not known. */
  readonly swept?: Region
}

export interface SidePasses {
  readonly toolpath: Toolpath
  readonly levels: readonly SideLevelReport[]
  /** What the next call may go on from (DF1151). */
  readonly track?: SideTrack
  /**
   * DF1151: the toolpath starts where the track it was given ends: the retract that ended the one
   * before it is the caller's to leave out.
   */
  readonly joined?: true
}

/**
 * DF1151: where a call left the tool and the ground it has cut, for one that goes on right after
 * it (an operation's levels are inputs of their own). Nothing may move in between, and the
 * setup, the heights and the tool are the same. Workholding that differs (a deeper level's may
 * stand lower) starts anew.
 * Doc: docs/plans/proposal-side-entry.md#staying-down-df1151
 */
export interface SideTrack {
  readonly blocked: string
  readonly at: Vec3
  readonly cleared: Cleared
  readonly been: readonly Vec3[]
  readonly legs: readonly Vec2[][][]
  readonly lastLeg: readonly Vec2[][]
  readonly lanes: readonly Lane[]
}

/** DF1151: a pass cut at the level the tool is on: its way back, from its end to its start. */
interface Lane {
  readonly back: readonly Vec2[]
}

const NONE: Region = { pieces: [] }

/** What the passes have cut: their paths, found by the squares of a grid they pass near. */
class Swept {
  private readonly cells = new Map<string, Seg[]>()
  constructor(private readonly R: number) {}
  add(segs: readonly Seg[]): void {
    for (const s of segs) {
      const n = Math.max(1, Math.ceil(segLength(s) / this.R))
      const keys = new Set<string>()
      for (let k = 0; k <= n; k++) {
        const [x, y] = segPoint(s, k / n)
        for (let i = -2; i <= 2; i++)
          for (let j = -2; j <= 2; j++)
            keys.add(`${Math.floor(x / this.R) + i} ${Math.floor(y / this.R) + j}`)
      }
      for (const k of keys) {
        const at = this.cells.get(k)
        if (at === undefined) this.cells.set(k, [s])
        else at.push(s)
      }
    }
  }
  near(p: Vec2): readonly Seg[] {
    return this.cells.get(`${Math.floor(p[0] / this.R)} ${Math.floor(p[1] / this.R)}`) ?? []
  }
}

type Swath = { readonly seg: Seg; readonly z: number }

/**
 * Where fed moves of this operation have had the tool, at what depth (DF1030), for a low return.
 * Material: nothing stands above that depth within the tool's radius of them, nor outside the
 * stock. Workholding: none stands in a column the tool and its holder went down (a disc covered
 * by their discs keeps its holder in theirs too), to `RETURN_SLIVER`; in a trusted setup
 * (DF1157) all outside the stock but near workholding is known free. The proof is exact, on the
 * regions the tool swept (`proves`); a sampled test (`may`) rules out most ways first.
 */
export class Cleared {
  private readonly cells = new Map<string, Swath[]>()
  /** What fed moves swept at each depth. */
  private readonly at = new Map<number, Region>()
  /** Outside the stock where the tool went, grown by the sliver (and what is known free there). */
  private air: Region
  /** Of it, what the tool went over at each depth. */
  private readonly airAt = new Map<number, Region>()
  private broken = false
  /** The ground a return at a depth may cross, while nothing new is swept. */
  private readonly ground = new Map<number, Region>()
  /** Of it, only what was swept at the depth or deeper (`cutOnly`). */
  private readonly cut = new Map<number, Region>()
  private readonly hits: (Swath | undefined)[] = [undefined, undefined]
  /** `may` per piece of a way, while nothing new is swept. */
  private readonly pieces = new Map<string, boolean>()
  /** A 2D-library trap (DF630): the generation fails with it at the end. */
  trap: AppError | undefined
  constructor(
    private readonly port: Region2dPort,
    private readonly R: number,
    /** Outside the stock: no material. */
    private readonly outside: Region,
    private readonly inStock: (p: Vec2) => boolean,
    /** DF1157: what of outside the stock is known free from the start, and a test for it. */
    known: Region = NONE,
    private readonly free: (p: Vec2) => boolean = () => false,
  ) {
    this.air = known
  }

  /** The same ground, to go on from: what is cut from here on is not in this one. */
  copy(): Cleared {
    const c = new Cleared(this.port, this.R, this.outside, this.inStock, this.air, this.free)
    for (const [k, v] of this.cells) c.cells.set(k, [...v])
    for (const [z, r] of this.at) c.at.set(z, r)
    for (const [z, r] of this.airAt) c.airAt.set(z, r)
    c.broken = this.broken
    c.trap = this.trap
    return c
  }

  private fault<T>(r: AppResult<T>): T | undefined {
    if (r.isOk()) return r.unwrap()
    if (isRegion2dTrap(r.unwrapErr())) this.trap ??= r.unwrapErr()
    return undefined
  }

  /** A fed path at `z`, its pieces in order, each from where the one before ends. */
  add(path: readonly Seg[], z: number): void {
    for (const seg of path) {
      const n = Math.max(1, Math.ceil(segLength(seg) / this.R))
      const keys = new Set<string>()
      for (let k = 0; k <= n; k++) {
        const [x, y] = segPoint(seg, k / n)
        for (let i = -2; i <= 2; i++)
          for (let j = -2; j <= 2; j++)
            keys.add(`${Math.floor(x / this.R) + i} ${Math.floor(y / this.R) + j}`)
      }
      const e = { seg, z }
      for (const k of keys) {
        const at = this.cells.get(k)
        if (at === undefined) this.cells.set(k, [e])
        else at.push(e)
      }
    }
    const elements = path.map((seg) =>
      seg.kind === 'line'
        ? line(seg.from, seg.to)
        : arc(segPoint(seg, 0), segPoint(seg, 1), seg.center, seg.sweep > 0),
    )
    // each piece starts where the one before ends
    const chained = elements.map((e, i) => (i === 0 ? e : { ...e, a: elements[i - 1]!.b }))
    const swath = this.fault(this.port.offsetPath({ elements: chained }, this.R))
    const level = swath && this.fault(this.port.union(this.at.get(z) ?? NONE, swath))
    // outside the stock, where the tool went, to the sliver
    const beyond =
      swath &&
      this.fault(
        this.port.offset(swath, RETURN_SLIVER).andThen((g) => this.port.intersect(g, this.outside)),
      )
    const air = beyond && this.fault(this.port.union(this.air, beyond))
    const airAt = beyond && this.fault(this.port.union(this.airAt.get(z) ?? NONE, beyond))
    this.ground.clear()
    this.cut.clear()
    this.pieces.clear()
    if (level === undefined || air === undefined || airAt === undefined) {
      // unknown: nothing low from now on (the safe side)
      this.at.clear()
      this.broken = true
      return
    }
    this.at.set(z, level)
    this.airAt.set(z, airAt)
    this.air = air
  }

  /** What fed moves swept at `z`; undefined: not known. */
  sweptAt(z: number): Region | undefined {
    return this.broken ? undefined : this.at.get(z)
  }

  /** The depths cut so far, deepest first. */
  floors(): number[] {
    return this.broken ? [] : [...this.at.keys()].sort((a, b) => a - b)
  }

  /** Whether a fed move at `zc` or deeper (any: `Infinity`) had the tool's centre within `reach`. */
  private over(q: Vec2, zc: number, reach: number, cache: 0 | 1): boolean {
    const near = (e: Swath) => e.z <= zc + 1e-9 && distanceTo(e.seg, q) <= reach + 1e-9
    const last = this.hits[cache]
    if (last !== undefined && near(last)) return true
    const at = this.cells.get(`${Math.floor(q[0] / this.R)} ${Math.floor(q[1] / this.R)}`) ?? []
    const hit = at.find(near)
    if (hit !== undefined) this.hits[cache] = hit
    return hit !== undefined
  }

  /**
   * A sampled test that `proves` can pass: every point under the tool along `route`, on a coarse
   * grid and then on one `GROUND_STEP` fine, lies where the tool went, to the sliver, and outside
   * the stock or where it went at `zc` or deeper.
   */
  may(route: readonly Vec2[], zc: number): boolean {
    const r = this.R
    const went = (q: Vec2) => this.over(q, Infinity, r + RETURN_SLIVER, 0)
    for (const step of [4 * GROUND_STEP, GROUND_STEP])
      for (let k = 1; k < route.length; k++) {
        const a = route[k - 1]!
        const b = route[k]!
        // routes share their pieces: each tested once while nothing new is swept
        const key = `${step} ${zc} ${a[0]} ${a[1]} ${b[0]} ${b[1]}`
        const known = this.pieces.get(key)
        if (known === false) return false
        if (known === true) continue
        this.pieces.set(key, false)
        const L = Math.hypot(b[0] - a[0], b[1] - a[1])
        const u: Vec2 = L > 0 ? [(b[0] - a[0]) / L, (b[1] - a[1]) / L] : [1, 0]
        const nt = Math.ceil((L + 2 * r) / step)
        const nw = Math.ceil((2 * r) / step)
        for (let i = 0; i <= nt; i++)
          for (let j = 0; j <= nw; j++) {
            const t = -r + ((L + 2 * r) * i) / nt
            const w = -r + (2 * r * j) / nw
            const off = t - Math.max(0, Math.min(L, t))
            if (off * off + w * w > r * r) continue
            const q: Vec2 = [a[0] + u[0] * t - u[1] * w, a[1] + u[1] * t + u[0] * w]
            if (this.inStock(q) ? !this.over(q, zc, r, 1) : !this.free(q) && !went(q)) return false
          }
        this.pieces.set(key, true)
      }
    return true
  }

  /**
   * Whether the tool along `route` stays where it went at `zc` or deeper, or outside the stock
   * where it went at all, to the sliver: exact, on the swept regions (`PROOF_AREA` for the
   * boundaries the route shares with them). `cutOnly`: outside the stock too only where it went at
   * `zc` or deeper, so its holder was as low there (DF1162).
   */
  proves(route: readonly Vec2[], zc: number, cutOnly = false): boolean {
    if (this.broken) return false
    const grounds = cutOnly ? this.cut : this.ground
    let ground = grounds.get(zc)
    if (ground === undefined) {
      let g: AppResult<Region> = Ok(cutOnly ? NONE : this.air)
      for (const at of cutOnly ? [this.at, this.airAt] : [this.at])
        for (const [z, r] of at) if (z <= zc + 1e-9) g = g.andThen((d) => this.port.union(d, r))
      ground = this.fault(g)
      if (ground === undefined) return false
      grounds.set(zc, ground)
    }
    const pts = route.filter(
      (p, i) => i === 0 || Math.hypot(p[0] - route[i - 1]![0], p[1] - route[i - 1]![1]) > 1e-9,
    )
    if (pts.length < 2) return false
    const elements = pts.slice(1).map((p, i) => line(pts[i]!, p))
    const left = this.fault(
      this.port
        .offsetPath({ elements }, this.R)
        .andThen((band) => this.port.difference(band, ground)),
    )
    return left !== undefined && regionArea(left) <= PROOF_AREA
  }
}

/** Outside the stock, as far as any way may reach. */
export function outsideOf(
  port: Region2dPort,
  stock: { readonly length: number; readonly width: number },
): AppResult<Region> {
  const far = 100 + stock.length + stock.width
  const box: Vec2[] = [
    [-far, -far],
    [far, -far],
    [far, far],
    [-far, far],
  ]
  return port.difference(
    { pieces: [{ outer: { elements: box.map((c, i) => line(c, box[(i + 1) % 4]!)) }, holes: [] }] },
    faceRectangle(stock),
  )
}

const TAU = 2 * Math.PI

/** `Math.hypot` without its care for overflow (several times faster). */
const norm = (x: number, y: number): number => Math.sqrt(x * x + y * y)

/** The distance from `p` to a piece, without the points `segClosest` makes (the hot loop). */
function distanceTo(s: Seg, p: Vec2): number {
  if (s.kind === 'line') {
    const dx = s.to[0] - s.from[0]
    const dy = s.to[1] - s.from[1]
    const wx = p[0] - s.from[0]
    const wy = p[1] - s.from[1]
    const l2 = dx * dx + dy * dy
    const u = l2 === 0 ? 0 : Math.max(0, Math.min(1, (wx * dx + wy * dy) / l2))
    return norm(wx - u * dx, wy - u * dy)
  }
  const x = p[0] - s.center[0]
  const y = p[1] - s.center[1]
  const w = s.sweep >= 0 ? 1 : -1
  const rel = ((((Math.atan2(y, x) - s.start) * w) % TAU) + TAU) % TAU
  if (rel <= Math.abs(s.sweep)) return Math.abs(norm(x, y) - s.radius)
  const end = s.start + s.sweep
  return Math.min(
    norm(x - s.radius * Math.cos(s.start), y - s.radius * Math.sin(s.start)),
    norm(x - s.radius * Math.cos(end), y - s.radius * Math.sin(end)),
  )
}

/** A region's even-odd test over its loops' chords. */
function insideTest(r: Region): (x: number, y: number) => boolean {
  const edges: number[][] = []
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const l of regionLoops(r)) {
    const pts = flattenLoop(l, 0.001)
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length]!
      edges.push([a[0], a[1], b[0], b[1]])
      x0 = Math.min(x0, a[0])
      y0 = Math.min(y0, a[1])
      x1 = Math.max(x1, a[0])
      y1 = Math.max(y1, a[1])
    })
  }
  return (x, y) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false
    let inside = false
    for (const e of edges) {
      const [ax, ay, bx, by] = e as [number, number, number, number]
      if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) inside = !inside
    }
    return inside
  }
}

/** A point of a path: its distance along it, its direction, its piece and the fraction of that. */
interface Sample {
  readonly p: Vec2
  readonly s: number
  readonly t: Vec2
  readonly i: number
  readonly u: number
}

/** Points of `segs` every `STEP` (`LINE_STEP` on straights), each piece's ends among them. */
function samples(segs: readonly Seg[]): Sample[] {
  const out: Sample[] = []
  let s0 = 0
  segs.forEach((sg, i) => {
    const L = segLength(sg)
    const n = Math.max(1, Math.ceil(L / (sg.kind === 'line' ? LINE_STEP : STEP)))
    for (let k = out.length === 0 ? 0 : 1; k <= n; k++) {
      const u = k / n
      let t: Vec2
      if (sg.kind === 'line') t = [(sg.to[0] - sg.from[0]) / L, (sg.to[1] - sg.from[1]) / L]
      else {
        const a = sg.start + sg.sweep * u
        const w = Math.sign(sg.sweep)
        t = [-Math.sin(a) * w, Math.cos(a) * w]
      }
      out.push({ p: segPoint(sg, u), s: s0 + L * u, t, i, u })
    }
    s0 += L
  })
  return out
}

/** The directions of `n` probes round the tool. */
const rimOf = (n: number): readonly Vec2[] =>
  Array.from({ length: n }, (_, k) => {
    const a = ((k + 0.5) * TAU) / n
    return [Math.cos(a), Math.sin(a)]
  })
const RIM = rimOf(PROBES)
const TOUCH_RIM = rimOf(TOUCH_PROBES)

/** A run of one pass: its path from air to air, with the engagement at its samples. */
interface Run {
  readonly segs: readonly Seg[]
  readonly at: readonly { readonly p: Vec2; readonly s: number }[]
  readonly deg: readonly number[]
}

/** One level's geometry and what is left of its material. */
class Level {
  private readonly swept: Swept
  private readonly inM: (x: number, y: number) => boolean
  private standSegs: Seg[] = []
  private readonly matSegs: Seg[]
  private readonly bounds: [number, number, number, number]
  readonly held: Region[] = []
  constructor(
    private readonly port: Region2dPort,
    private readonly R: number,
    private readonly allowance: number,
    private readonly climb: boolean,
    readonly material: Region,
    private stand: Region,
    /** Clear of the stock and of what is blocked: where the tool comes down and travels. */
    readonly inAir: (p: Vec2) => boolean,
    /** The most engagement a pass may read (degrees). */
    private readonly mostDeg: number,
  ) {
    this.swept = new Swept(R)
    this.inM = insideTest(material)
    this.matSegs = regionLoops(material).flatMap((l) => loopRing(l))
    const pts = samples(this.matSegs).map((x) => x.p)
    this.bounds = [
      pts.reduce((a, q) => Math.min(a, q[0]), Infinity),
      pts.reduce((a, q) => Math.min(a, q[1]), Infinity),
      pts.reduce((a, q) => Math.max(a, q[0]), -Infinity),
      pts.reduce((a, q) => Math.max(a, q[1]), -Infinity),
    ]
    this.setStand(stand)
  }

  private setStand(r: Region): void {
    this.stand = r
    this.standSegs = regionLoops(r).flatMap((l) => loopRing(l))
  }

  standing(p: Vec2): number {
    return this.standSegs.reduce((d, s) => Math.min(d, distanceTo(s, p)), Infinity)
  }

  /** The farthest the material reaches from what stands. */
  farthest(): number {
    let far = 0
    const add = (p: Vec2) => (far = Math.max(far, this.standing(p)))
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const l of regionLoops(this.material))
      for (const { p } of samples(loopRing(l))) {
        add(p)
        x0 = Math.min(x0, p[0])
        y0 = Math.min(y0, p[1])
        x1 = Math.max(x1, p[0])
        y1 = Math.max(y1, p[1])
      }
    const cell = Math.max(0.25, Math.sqrt(((x1 - x0) * (y1 - y0)) / 10_000))
    for (let x = x0; x <= x1; x += cell)
      for (let y = y0; y <= y1; y += cell) if (this.inM(x, y)) add([x, y])
    return far
  }

  /** The engagement (degrees) at `x` of the path `own`, what the path cut before it gone. */
  engaged(x: Sample, own: readonly Seg[], lengths: readonly number[]): number {
    const { p } = x
    if (!this.reaches(p)) return 0
    const { R } = this
    // the path's own cut: its pieces up to a step before here, as far back as they can matter
    const cut: Seg[] = []
    let behind = 0
    for (let i = x.i; i >= 0 && behind < 4 * R; i--) {
      const piece = own[i]!
      const L = lengths[i]!
      const here = i === x.i ? L * x.u : L
      const end = Math.min(here, here + behind - STEP)
      behind += here
      if (end <= 1e-9) continue
      if (distanceTo(piece, p) < 2 * R) cut.push(end >= L ? piece : segSlice(piece, 0, end / L))
    }
    for (const s of this.swept.near(p)) if (distanceTo(s, p) < 2 * R) cut.push(s)
    return (this.probe(p, cut, RIM, PROBES) * 360) / PROBES
  }

  /** Whether the tool at `p` meets material the passes before have left. */
  touches(p: Vec2): boolean {
    if (!this.reaches(p)) return false
    const cut = this.swept.near(p).filter((s) => distanceTo(s, p) < 2 * this.R)
    return this.probe(p, cut, TOUCH_RIM, 0) > 0
  }

  /** The rim probes at `p` that stand in material outside `cut`; stops past `most`. */
  private probe(p: Vec2, cut: readonly Seg[], rim: readonly Vec2[], most: number): number {
    const r = this.R - INSET
    const R = this.R - 1e-4
    let n = 0
    // neighbouring probes lie in the same cut: the one that had the last probe is asked first
    let hit: Seg | undefined
    for (const [c, w] of rim) {
      const q: Vec2 = [p[0] + r * c, p[1] + r * w]
      if (hit !== undefined && distanceTo(hit, q) < R) continue
      if (!this.inM(q[0], q[1])) continue
      hit = cut.find((s) => distanceTo(s, q) < R)
      if (hit === undefined && ++n > most) return n
    }
    return n
  }

  /** Material within the tool's disc, by its bounds and edges. */
  private reaches(p: Vec2): boolean {
    const [x0, y0, x1, y1] = this.bounds
    const { R } = this
    if (p[0] < x0 - R || p[0] > x1 + R || p[1] < y0 - R || p[1] > y1 + R) return false
    return this.inM(p[0], p[1]) || this.matSegs.some((s) => distanceTo(s, p) < R)
  }

  cut(runs: readonly Run[]): void {
    for (const r of runs) this.swept.add(r.segs)
  }

  /** Sets the stretch of `at` aside: it stands from now on. */
  hold(at: readonly { readonly p: Vec2 }[]): AppResult<void> {
    // discs half a radius apart, as much larger as covers the swath between them
    const pts: Vec2[] = []
    at.forEach(({ p }, i) => {
      const a = pts.at(-1)
      if (
        a === undefined ||
        i === at.length - 1 ||
        Math.hypot(p[0] - a[0], p[1] - a[1]) > this.R / 2 - LINE_STEP
      )
        pts.push(p)
    })
    let swath: AppResult<Region> = Ok(NONE)
    for (const p of pts) swath = swath.andThen((s) => this.port.union(s, disc(p, 1.04 * this.R)))
    return swath
      .andThen((s) => this.port.intersect(s, this.material))
      .andThen((h) => {
        this.held.push(h)
        return this.port.union(this.stand, h)
      })
      .map((s) => this.setStand(s))
  }

  /** What of the material the tool can cut with its centre `d` or more from what stands. */
  reach(d: number, round: number): AppResult<Region> {
    const [x0, y0, x1, y1] = this.bounds
    const m = 4 * this.R
    const corners: Vec2[] = [
      [x0 - m, y0 - m],
      [x1 + m, y0 - m],
      [x1 + m, y1 + m],
      [x0 - m, y1 + m],
    ]
    const around: Region = {
      pieces: [
        { outer: { elements: corners.map((c, i) => line(c, corners[(i + 1) % 4]!)) }, holes: [] },
      ],
    }
    return this.port
      .offset(this.stand, -(d + round))
      .andThen((g) => this.port.offset(g, round))
      .andThen((g) => this.port.difference(around, g))
      .andThen((free) => this.port.offset(free, -this.R))
      .andThen((c) => this.port.intersect(this.material, c))
  }

  /** The curves at distance `d` from what stands, their inside corners rounded to `round`. */
  private curves(d: number, round: number): AppResult<Seg[][]> {
    return this.port
      .offset(this.stand, -(d + round))
      .andThen((g) => this.port.offset(g, round))
      .map((g) =>
        // climb: what stands lies right of the travel, so clockwise round it
        regionLoops(g)
          .map((l) => loopRing(l, this.climb))
          .filter((r) => r.length > 0),
      )
  }

  /**
   * The shortest way from the air to sample `i` of a pass: along its curve, then straight on from
   * where the straight way out is clear. `sign` −1: backwards (the way in), 1: the way out.
   */
  private way(
    at: readonly Sample[],
    i: number,
    sign: 1 | -1,
  ): { readonly index: number; readonly end: Vec2 } | undefined {
    let best: { index: number; end: Vec2; length: number } | undefined
    let asked = -Infinity
    for (let j = i; j >= 0 && j < at.length; j += sign) {
      const { p, t, s } = at[j]!
      const along = Math.abs(s - at[i]!.s)
      if (along < asked + WAY_STEP - 1e-9) continue
      asked = along
      if (best !== undefined && along >= best.length) break
      const most = best === undefined ? 6 * this.R : best.length - along
      // straight on, or turned away from what stands (over cleared area alone)
      for (const turn of j === i ? WAYS.slice(0, 1) : WAYS) {
        const a = turn * (this.climb ? 1 : -1) * sign
        const [c, w] = [Math.cos(a) * sign, Math.sin(a) * sign]
        const u: Vec2 = [c * t[0] - w * t[1], w * t[0] + c * t[1]]
        for (let L = 0; L <= most; L += WAY_STEP) {
          if (best !== undefined && along + L >= best.length) break
          const q: Vec2 = [p[0] + u[0] * L, p[1] + u[1] * L]
          if (this.standing(q) < this.R + this.allowance - 1e-4) break
          if (L > 0 && this.touches(q)) break
          if (!this.inAir(q)) continue
          // no farther past the edge than it must
          let [lo, hi] = [Math.max(0, L - WAY_STEP), L]
          while (hi - lo > 1e-3) {
            const mid = (lo + hi) / 2
            if (this.inAir([p[0] + u[0] * mid, p[1] + u[1] * mid])) hi = mid
            else lo = mid
          }
          const end: Vec2 = L === 0 ? p : [p[0] + u[0] * hi, p[1] + u[1] * hi]
          best = { index: j, end, length: along + hi }
          break
        }
      }
    }
    return best
  }

  /**
   * The runs of the pass at distance `d`, each from air to air; undefined when a stretch had to
   * be set aside (what stands has changed: ask again).
   */
  pass(d: number, round: number, last: boolean): AppResult<Run[] | 'corner' | 'held'> {
    const rings = this.curves(d, round)
    if (rings.isErr()) return Err(rings.unwrapErr())
    const runs: Run[] = []
    for (const ring of rings.unwrap()) {
      const at0 = samples(ring)
      const touch0 = at0.map((x) => this.touches(x.p))
      if (!touch0.includes(true)) continue
      // from a place in the air (else the middle of the longest cleared stretch, so the ways in and
      // out have curve to follow) round to it again
      let from0 = at0.findIndex((x, i) => !touch0[i]! && this.inAir(x.p))
      if (from0 < 0) from0 = longestClear(touch0)
      if (from0 < 0) return this.hold(at0).map(() => 'held' as const)
      const total = segsTotal(ring)
      const s0 = at0[from0]!.s
      const turned = [...sliceSegs(ring, s0, total), ...sliceSegs(ring, 0, s0)]
      const round2 = [...at0.slice(from0), ...at0.slice(1, from0 + 1)].map((x) => ({
        ...x,
        s: x.s >= s0 - 1e-9 ? x.s - s0 : x.s + total - s0,
      }))
      round2[round2.length - 1] = { ...round2.at(-1)!, s: total }
      const touch = [...touch0.slice(from0), ...touch0.slice(1, from0 + 1)]
      // a cleared stretch longer than `GAP` radii is left through the air
      const spans: [number, number][] = []
      touch.forEach((t, k) => {
        if (!t) return
        const prev = spans.at(-1)
        if (prev !== undefined && round2[k]!.s - round2[prev[1]]!.s <= GAP * this.R) prev[1] = k
        else spans.push([k, k])
      })
      for (const [a, b] of spans) {
        const into = this.way(round2, Math.max(0, a - 1), -1)
        const out = this.way(round2, Math.min(round2.length - 1, b + 1), 1)
        if (into === undefined || out === undefined)
          return this.hold(round2.slice(a, b + 1)).map(() => 'held' as const)
        const from = round2[into.index]!
        const to = round2[out.index]!
        const segs: Seg[] = [
          { kind: 'line' as const, from: into.end, to: from.p },
          ...sliceSegs(turned, from.s, to.s),
          { kind: 'line' as const, from: to.p, to: out.end },
        ].filter((s) => segLength(s) > 1e-6)
        const path = samples(segs)
        // `cut` after each run: two runs of one pass do not count each other's metal
        const deg = new Array<number>(path.length).fill(0)
        const lengths = segs.map(segLength)
        // the arcs first: a corner too tight shows there
        for (const arcs of [true, false])
          for (const [i, x] of path.entries()) {
            if ((segs[x.i]!.kind === 'arc') !== arcs) continue
            deg[i] = this.engaged(x, segs, lengths)
            if (!last && deg[i]! > this.mostDeg) return Ok('corner')
          }
        const over = deg.findIndex((x) => x > this.mostDeg)
        if (over >= 0) {
          let end = over
          while (end + 1 < deg.length && deg[end + 1]! > this.mostDeg) end++
          return this.hold(path.slice(over, end + 1)).map(() => 'held' as const)
        }
        runs.push({ segs, at: path, deg })
      }
    }
    return Ok(runs)
  }
}

/**
 * DF1065: the pass at distance `d` whose corners are as tight as the load allows, to one load,
 * from `from` (the pass before's) out; undefined: a stretch of it cannot be cut (set aside).
 */
function steadyPass(
  level: Level,
  d: number,
  from: number,
  load: number,
  most: number,
): AppResult<{ readonly round: number; readonly runs: readonly Run[] } | undefined> {
  let over: number | undefined
  let fits: { readonly round: number; readonly runs: readonly Run[] } | undefined
  for (let round = from; ;) {
    const got = level.pass(d, round, round >= most)
    if (got.isErr()) return Err(got.unwrapErr())
    const runs = got.unwrap()
    if (runs === 'held') return Ok(undefined)
    if (runs === 'corner') over = round
    else fits = { round, runs }
    if (fits !== undefined && (over === undefined || fits.round - over <= load + 1e-9))
      return Ok(fits)
    round =
      fits === undefined
        ? Math.min(most, round + Math.max(load, round - from))
        : (over! + fits.round) / 2
  }
}

/** The greatest distance (mm) a low return's chord of an arc of a pass may run from it. */
const CHORD_SAG = RETURN_SLIVER / 2

/**
 * The points of a pass's piece a low return goes through, from its start (`back`: its end)
 * exclusive to the other end: an arc in straights within `CHORD_SAG` of it, on the side away from
 * what stands (`standsLeft`: on the left of the pass). There the passes before cut; on the other
 * side a chord would graze the shell the next pass takes (DF1142: chords round a convex corner
 * did, so the proof refused every return along such a pass).
 */
function chords(s: Seg, back: boolean, standsLeft: boolean): Vec2[] {
  const end = segPoint(s, back ? 0 : 1)
  if (s.kind === 'line' || s.radius <= CHORD_SAG) return [end]
  const round = Math.abs(s.sweep)
  // the centre on the side that stands: the tangents' corners, outside the arc
  if (s.sweep > 0 === standsLeft) {
    const half = Math.acos(s.radius / (s.radius + CHORD_SAG))
    const n = Math.max(1, Math.ceil(round / (2 * half)))
    const out = s.radius / Math.cos(round / (2 * n))
    const corners = Array.from({ length: n }, (_, k): Vec2 => {
      const u = (k + 0.5) / n
      const a = s.start + s.sweep * (back ? 1 - u : u)
      return [s.center[0] + out * Math.cos(a), s.center[1] + out * Math.sin(a)]
    })
    return [...corners, end]
  }
  const n = Math.max(1, Math.ceil(round / (2 * Math.acos(1 - CHORD_SAG / s.radius))))
  return Array.from({ length: n }, (_, k) => segPoint(s, back ? 1 - (k + 1) / n : (k + 1) / n))
}

/** A full circle of two arcs. */
const disc = (c: Vec2, r: number): Region => {
  const a: Vec2 = [c[0] + r, c[1]]
  const b: Vec2 = [c[0] - r, c[1]]
  return { pieces: [{ outer: { elements: [arc(a, b, c, true), arc(b, a, c, true)] }, holes: [] }] }
}

/** The middle of the longest run of a ring's samples in no material; −1: none. */
function longestClear(touch: readonly boolean[]): number {
  const n = touch.length
  let best = 0
  let at = -1
  let run = 0
  for (let i = 0; i < 2 * n; i++) {
    run = !touch[i % n]! ? Math.min(n, run + 1) : 0
    if (run > best) {
      best = run
      at = (i - Math.floor(run / 2) + n) % n
    }
  }
  return at
}

const segsTotal = (segs: readonly Seg[]): number => segs.reduce((a, s) => a + segLength(s), 0)

/**
 * The side passes of every level, levels down. `steps.step()` before every pass.
 */
export function generateSidePasses(
  input: SidePassInput,
  port: Region2dPort,
  steps: Steps = noSteps,
  from?: SideTrack,
): AppResult<SidePasses> {
  const { tool, cutting, heights, operation: op, strategy: st } = input
  const R = tool.diameter / 2
  const where = 'generateSidePasses'
  const issues = commonIssues(input)
  issues.nonNegative('strategy.allowance', st.allowance)
  if (tool.type !== 'flatEndMill')
    issues.rule('check', 'tool', 'flatEndMill', 'side passes are cut with a flat end mill', {
      type: tool.type,
    })
  if (cutting.stepover > R + EPSILON)
    issues.rule('invariant', 'cutting.stepover', 'atMost', 'the load must be ≤ the tool radius', {
      stepover: cutting.stepover,
      max: R,
    })
  for (const l of op.levels) {
    // each cut within the depth its feed is rated for, and within the flutes
    const most = Math.min(cutting.stepdown, tool.fluteLength)
    if (l.top - l.z > most + 1e-6)
      issues.rule('check', 'operation.levels', 'atMost', 'a level is deeper than its feed allows', {
        z: l.z,
        depth: l.top - l.z,
        max: most,
      })
  }
  const ok = issues.result(where, input.planOperationId)
  if (ok.isErr()) return Err(ok.unwrapErr())

  const face = faceRectangle(input.stock)
  const { length, width } = input.stock
  const blocked = op.blocked ?? NONE
  const reach = op.reach ?? HOLDER_REACH
  const blockedSegs = regionLoops(blocked).flatMap((l) => loopRing(l))
  const free = R + PAD_SHARE * tool.diameter + st.allowance
  const inAir = (p: Vec2): boolean => {
    const dx = Math.max(-p[0], p[0] - length, 0)
    const dy = Math.max(-p[1], p[1] - width, 0)
    if (Math.hypot(dx, dy) < free) return false
    if (blockedSegs.length === 0) return true
    return !port.contains(blocked, p) && blockedSegs.every((s) => distanceTo(s, p) >= R)
  }
  const clear = (a: Vec2, b: Vec2): boolean => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP))
    for (let k = 0; k <= n; k++)
      if (!inAir([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])) return false
    return true
  }

  const limit = probeLimit(cutting.stepover, R)
  const climb = st.direction === 'climb'
  const linkFeed = entryFeed(cutting)
  /** Whether the holder may be over workholding anywhere straight from `a` to `c`. */
  const nearHeld = (a: Vec2, c: Vec2): boolean => {
    const n = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1])))
    // sampled every millimetre at most: no point between lies more than half of one nearer
    for (let k = 0; k <= n; k++) {
      const p: Vec2 = [a[0] + ((c[0] - a[0]) * k) / n, a[1] + ((c[1] - a[1]) * k) / n]
      if (blockedSegs.some((s) => distanceTo(s, p) < reach + 0.5)) return true
    }
    return false
  }
  /**
   * The height a return from `a` straight to `c` lifts to: workholding near it may stand above the
   * retract plane, and the holder is wider than the tool. Far from all of it (DF1142) the retract
   * height, as without workholding.
   */
  const liftOver = (a: Vec2, c: Vec2): number =>
    nearHeld(a, c) ? heights.clearanceHeight : heights.retractHeight
  // DF1140: a way down where the tool has not been is fed from the retract height, as without
  // workholding, not from the height over the workholding (it comes down clear of it)
  const airTo = Math.min(heights.clearanceHeight, heights.retractHeight)
  const arcs = { diameter: tool.diameter, floor: cutting.plungeRate }
  const b = new MoveBuilder()
  // DF1151: on from where the call before stopped
  const blockedKey = JSON.stringify([blocked, reach])
  const on = from?.blocked === blockedKey ? from : undefined
  let at: Vec3 | undefined = on?.at
  const reports: SideLevelReport[] = []
  const most = linkMost(R)
  /** Where fed moves have had the tool, past the edge: there it may go down at rapid. */
  const been: Vec3[] = [...(on?.been ?? [])]
  /**
   * Each `been` point's pass from it inward, piece by piece, the way a low return retraces it:
   * every piece's points after the one before, its end last (arcs in chords).
   */
  const legs: Vec2[][][] = [...(on?.legs ?? [])]
  /** The pass just cut, from its end back. */
  let lastLeg: readonly Vec2[][] = on?.lastLeg ?? []
  /** DF1151: the passes of the level the tool is on, in the order they were cut. */
  let lanes: Lane[] = [...(on?.lanes ?? [])]
  let lanesAt = on?.at[2]
  const outside = outsideOf(port, input.stock)
  if (outside.isErr()) return Err(outside.unwrapErr())
  // DF1157: in a trusted setup all of it is free, but near workholding, where the holder might be
  // over an item, only what the tool has been on (as without)
  const trusted = input.trustSetup === true
  const keep = Math.max(0, reach - R)
  const known = !trusted
    ? Ok(NONE)
    : blocked.pieces.length === 0
      ? outside
      : port.offset(blocked, -keep).andThen((g) => port.difference(outside.unwrap(), g))
  if (known.isErr()) return Err(known.unwrapErr())
  const cleared =
    on?.cleared.copy() ??
    new Cleared(
      port,
      R,
      outside.unwrap(),
      (p) => p[0] > 0 && p[1] > 0 && p[0] < length && p[1] < width,
      known.unwrap(),
      (p) => trusted && blockedSegs.every((s) => distanceTo(s, p) >= keep),
    )
  /** The lowest a rapid goes in a trusted setup: over the bed, 0.5 mm over the stock's bottom. */
  const lowest = trusted ? OVER_BOTTOM - input.stock.thickness : -Infinity
  /**
   * DF1157: straight out from the start `p`, as far as a rapid may go down beside the stock; not
   * where the holder would come over workholding (DF1163).
   */
  const besideOf = (p: Vec2): Vec2 | undefined => {
    if (!trusted) return undefined
    const dx = p[0] - Math.max(0, Math.min(length, p[0]))
    const dy = p[1] - Math.max(0, Math.min(width, p[1]))
    const d = Math.hypot(dx, dy)
    if (d < 1e-9) return undefined
    const more = Math.max(0, R + BESIDE_MARGIN + 0.05 - d)
    const q: Vec2 = [p[0] + (dx / d) * more, p[1] + (dy / d) * more]
    return clear(q, p) && !nearHeld(q, p) ? q : undefined
  }
  const dist = (a: Vec2, c: Vec2) => Math.hypot(c[0] - a[0], c[1] - a[1])
  const routeLength = (route: readonly Vec2[]) =>
    route.reduce((sum, p, i) => (i === 0 ? 0 : sum + dist(route[i - 1]!, p)), 0)
  /**
   * DF1030: the lowest return from `from` to `to` over ground fed moves cleared: up its own leg,
   * across, down the leg of `to`'s pass, each a straight rapid, `TRAVEL_MARGIN` over the deepest
   * cut it needs. None that saves more Z than it adds in XY: `lift` (`liftOver`).
   */
  const lowReturn = (
    from: Vec3,
    to: Vec2,
    toLeg: readonly Vec2[][],
    lift: number,
  ): { readonly h: number; readonly via: readonly Vec2[] } | undefined => {
    const at: Vec2 = [from[0], from[1]]
    const straight = dist(at, to)
    for (const zc of cleared.floors()) {
      const h = Math.max(zc + TRAVEL_MARGIN, lowest)
      if (h >= lift - 1e-9) break
      if (h < from[2] - 1e-9) continue
      const routes: { readonly via: Vec2[]; readonly len: number }[] = []
      for (let i = 0; i <= lastLeg.length; i++)
        for (let j = 0; j <= toLeg.length; j++) {
          const via = [...lastLeg.slice(0, i).flat(), ...toLeg.slice(0, j).flat().reverse()]
          const len = routeLength([at, ...via, to])
          if (len - straight <= 2 * (lift - h)) routes.push({ via, len })
        }
      routes.sort((a, c) => a.len - c.len)
      for (const { via } of routes) {
        const route = [at, ...via, to]
        if (cleared.may(route, zc) && cleared.proves(route, zc)) return { h, via }
      }
    }
    return undefined
  }

  /**
   * DF1151: the way from the end of the pass just cut to where the tool goes down for the next,
   * `LINK_LIFT` over the level it is on: back along a lane of that level, the pass before first
   * (one load clear of the fresh wall), and across in front of the stock. The same proof as a low
   * return's, at the level itself; no farther than lifting is worth.
   */
  const stayDown = (pos: Vec3, to: Vec2): readonly Vec2[] | undefined => {
    if (lanesAt !== pos[2] || lanes.length === 0) return undefined
    const here: Vec2 = [pos[0], pos[1]]
    const most = dist(here, to) + 2 * (liftOver(here, to) - pos[2])
    // the pass before, the one that starts nearest to the next, the one just cut
    const near = lanes.reduce((a, l) =>
      dist(l.back.at(-1)!, to) < dist(a.back.at(-1)!, to) ? l : a,
    )
    for (const lane of new Set([lanes.at(-2) ?? near, near, lanes.at(-1)!])) {
      const route = [here, ...lane.back, to].filter(
        (p, i, all) => i === 0 || dist(p, all[i - 1]!) > 1e-6,
      )
      if (route.length < 2 || routeLength(route) > most) continue
      if (cleared.may(route, pos[2]) && cleared.proves(route, pos[2])) return route.slice(1)
    }
    return undefined
  }
  // back over cut ground: as fast as the axes go
  const backFeed = Math.max(linkFeed, cutting.adaptive?.maxFeed ?? 0)
  /**
   * Goes to the start of the next pass without a lift where that is proven: where the fed way at
   * its level begins, else undefined.
   */
  const stayed = (start: Vec2, z: number, beside: Vec2 | undefined): Vec2 | undefined => {
    if (at === undefined) return undefined
    const level = at[2]
    const same = Math.abs(z - level) <= 1e-9
    // DF1153: a step up the slope, risen to in front of the stock
    const up = z > level + 1e-9
    // in front of the stock only where the tool has been: the nearest such place to the start.
    // In a trusted setup the start itself, or for the next level where a rapid may go down
    const spot =
      beside !== undefined
        ? same
          ? start
          : beside
        : been
            .filter((p) => p[2] === level && dist([p[0], p[1]], start) <= most + 1e-9)
            .map((p): Vec2 => [p[0], p[1]])
            .filter((p) => clear(p, start))
            .reduce<Vec2 | undefined>(
              (a, p) => (a === undefined || dist(p, start) < dist(a, start) - 1e-9 ? p : a),
              undefined,
            )
    if (spot === undefined) return undefined
    const route = stayDown(at, spot)
    if (route === undefined) return undefined
    const h = level + LINK_LIFT
    const last = route.length - 1
    route.forEach((p, i) => {
      // (the start of a trusted setup's next pass: down on the way there, in front of the stock)
      const down = i === last && i > 0 && same && beside !== undefined
      b.line([p[0], p[1], down ? z : h], i === 0 ? linkFeed : backFeed, 'link')
    })
    if (!same && !up && beside !== undefined)
      b.rapid([spot[0], spot[1], Math.min(h, Math.max(z, lowest))], 'approach')
    if (up) b.line([spot[0], spot[1], z], linkFeed, 'link')
    else b.line([spot[0], spot[1], z], cutting.plungeRate, 'plunge')
    b.line([start[0], start[1], z], linkFeed, 'link')
    return spot
  }

  /** Goes to the start of the next pass by a return; where the fed way at its level begins. */
  const lifted = (start: Vec2, z: number, beside: Vec2 | undefined): Vec2 => {
    // down where the quickest fed way to the start begins: at it, or where the tool has been,
    // at most `linkMost` away: the way over sweeps no more than the plunge at the start would,
    // but a sliver. A longer way in front of the part would cross room nobody said was free (no
    // clamp modelled is not no clamp), so the tool comes down at the start instead
    let down: { readonly p: Vec2; readonly from: number } = { p: start, from: airTo }
    let least = (airTo - z) / cutting.plungeRate
    if (beside !== undefined) down = { p: beside, from: airTo }
    else
      for (const [x, y, from] of been) {
        const way = Math.hypot(x - start[0], y - start[1])
        const time = (from - z) / cutting.plungeRate + way / linkFeed
        if (way > most + 1e-9 || time >= least || !clear([x, y], start)) continue
        least = time
        down = { p: [x, y], from }
      }
    const [x, y] = down.p
    const pos = at
    let top = heights.clearanceHeight
    if (pos === undefined) b.rapid([x, y, heights.clearanceHeight], 'traverse')
    else {
      // (from beside the stock over a start of the levels above, along its leg)
      const k =
        beside === undefined
          ? been.findIndex((p) => p[0] === x && p[1] === y && p[2] === down.from)
          : been.findIndex((p) => dist([p[0], p[1]], start) < 1e-6)
      const lift = liftOver([pos[0], pos[1]], down.p)
      const leg = k < 0 ? [] : legs[k]!
      const low = lowReturn(pos, down.p, beside === undefined ? leg : [[start], ...leg], lift)
      top = low?.h ?? lift
      b.rapid([pos[0], pos[1], top], 'retract')
      for (const v of low?.via ?? []) b.rapid([v[0], v[1], top], 'traverse')
      b.rapid([x, y, top], 'traverse')
    }
    if (beside !== undefined) b.rapid([x, y, Math.min(top, Math.max(z, lowest))], 'approach')
    else {
      const fresh = down.p === start
      b.rapid([x, y, Math.min(top, fresh ? airTo : down.from + LAST_FED)], 'approach')
      // to where the tool has been it goes through air
      if (!fresh && down.from < top) b.line([x, y, down.from], linkFeed, 'leadIn')
    }
    b.line([x, y, z], cutting.plungeRate, 'plunge')
    b.line([start[0], start[1], z], linkFeed, 'link')
    return down.p
  }

  const emit = (run: Run, z: number): void => {
    const start = run.at[0]!.p
    const end = run.at.at(-1)!.p
    const beside = besideOf(start)
    const from = stayed(start, z, beside) ?? lifted(start, z, beside)
    cleared.add(
      [
        ...(dist(from, start) > 1e-9 ? [{ kind: 'line' as const, from, to: start }] : []),
        ...run.segs,
      ],
      z,
    )
    at = [end[0], end[1], z]
    if (lanesAt !== z) lanes = []
    lanesAt = z
    lanes.push({ back: [...run.segs].reverse().flatMap((sg) => chords(sg, true, !climb)) })
    been.push([start[0], start[1], z], [end[0], end[1], z])
    legs.push(
      run.segs.slice(0, LEG_POINTS).map((sg) => chords(sg, false, !climb)),
      run.segs
        .slice(-LEG_POINTS)
        .reverse()
        .map((sg) => chords(sg, true, !climb)),
    )
    lastLeg = legs.at(-1)!
    // pieces of one feed factor (2: air), each sample's the largest engagement next to it
    const k = run.deg.map((_, i) => {
      const deg = Math.max(...run.deg.slice(Math.max(0, i - 1), i + 2))
      return deg <= AIR_DEG ? 2 : Math.min(1, engagementFeedFactor(deg, limit))
    })
    const pieces = k.slice(1).map((f, i) => ({
      u0: run.at[i]!.s,
      u1: run.at[i + 1]!.s,
      k: Math.min(f, k[i]!),
    }))
    mergeShort(pieces, MIN_PIECE)
    const firstCut = pieces.findIndex((p) => p.k !== 2)
    const lastCut = pieces.findLastIndex((p) => p.k !== 2)
    pieces.forEach((p, i) => {
      // recorded on the moves: the feed by engagement (DF165) leaves them as they are
      const deg = run.at.reduce(
        (most, x, j) =>
          x.s >= p.u0 - 1e-9 && x.s <= p.u1 + 1e-9 ? Math.max(most, run.deg[j]!) : most,
        0,
      )
      for (const seg of sliceSegs(run.segs, p.u0, p.u1)) {
        const s3 = { seg, z0: z, z1: z }
        if (p.k === 2)
          b.seg(s3, linkFeed, i < firstCut ? 'leadIn' : i > lastCut ? 'leadOut' : 'link')
        else
          b.seg(
            s3,
            Math.min(
              // DF1090: no floor, the force would pass the load's again
              cutting.feedRate * p.k,
              concaveArcFeed(seg, !climb, cutting.feedRate, arcs),
            ),
            'cut',
            undefined,
            deg,
          )
      }
    })
  }

  const reportOf = (z: number, passes: number, maxDeg: number, held: Region): SideLevelReport => {
    const swept = cleared.sweptAt(z)
    return { z, passes, maxDeg, limitDeg: limit, held, ...(swept === undefined ? {} : { swept }) }
  }
  const mostDeg = st.steady === true ? limit + STEADY_OVER : SIDE_CORNER_DEG
  // what a level leaves stands for the levels below: cut there, it would be deeper than rated
  let left: Region = NONE
  // a level like the one before, that one cut whole: the same passes
  let before: { readonly level: SideLevel; readonly runs: Run[]; maxDeg: number } | undefined
  for (const l of op.levels) {
    if (
      before !== undefined &&
      before.level.region === l.region &&
      before.level.present === l.present &&
      left.pieces.length === 0
    ) {
      b.pass('rough')
      b.engagementLimit(limit)
      const total = before.runs.length
      for (const [i, run] of before.runs.entries()) {
        const step = steps.step({ done: i, total, label: `pass ${i + 1}/${total}` })
        if (step.isErr()) return Err(step.unwrapErr())
        emit(run, l.z)
      }
      const { runs, maxDeg } = before
      reports.push(reportOf(l.z, runs.length, maxDeg, NONE))
      continue
    }
    before = undefined
    const geometry = port
      .intersect(l.region, face)
      .andThen((own) => port.intersect(own, l.present ?? face))
      .andThen((own) =>
        left.pieces.length === 0
          ? Ok({ material: own, inherited: NONE })
          : port
              .difference(own, left)
              .andThen((material) =>
                port.intersect(own, left).map((inherited) => ({ material, inherited })),
              ),
      )
      .andThen(({ material, inherited }) =>
        port
          .difference(face, l.region)
          .andThen((s) => (blocked.pieces.length === 0 ? Ok(s) : port.union(s, blocked)))
          .andThen((s) => (left.pieces.length === 0 ? Ok(s) : port.union(s, left)))
          .map((stand) => ({ material, inherited, stand })),
      )
    if (geometry.isErr()) return Err(geometry.unwrapErr())
    const { material, inherited, stand } = geometry.unwrap()
    if (material.pieces.length === 0 || regionArea(material) < 1e-6) {
      if (inherited.pieces.length > 0)
        reports.push({ z: l.z, passes: 0, maxDeg: 0, limitDeg: limit, held: inherited })
      continue
    }
    if (stand.pieces.length === 0) {
      // nothing stands: no side to follow (a whole open face is a facing's)
      left = material
      reports.push({ z: l.z, passes: 0, maxDeg: 0, limitDeg: limit, held: material })
      continue
    }
    const level = new Level(port, R, st.allowance, climb, material, stand, inAir, mostDeg)
    const wall = R + st.allowance
    const load = cutting.stepover
    const outer = level.farthest() + R - (st.firstLoad ?? FIRST_LOAD) * load
    const n = Math.max(0, Math.ceil((outer - wall) / load - 1e-9))
    const ds = Array.from({ length: n + 1 }, (_, i) =>
      i === n ? wall : outer - ((outer - wall) * i) / n,
    )
    const least = MIN_CUTTING_RADIUS * tool.diameter
    const whole = level.reach(wall, least)
    const cutRuns: Run[] = []
    let maxDeg = 0
    // DF1065: the corners' radius of the last steady pass: the next one's is hardly tighter
    let steadyRound = least
    b.pass('rough')
    b.engagementLimit(limit)
    for (const [i, d] of ds.entries()) {
      const step = steps.step({ done: i, total: ds.length, label: `pass ${i + 1}/${ds.length}` })
      if (step.isErr()) return Err(step.unwrapErr())
      const cutAll = (runs: readonly Run[]): void => {
        for (const r of runs) {
          emit(r, l.z)
          cutRuns.push(r)
          maxDeg = maxOf(r.deg, maxDeg)
        }
        level.cut(runs)
      }
      if (st.steady === true) {
        const got = steadyPass(level, d, steadyRound, load, STEADY_ROUND * R)
        if (got.isErr()) return Err(got.unwrapErr())
        const pass = got.unwrap()
        // set aside: the caller clears the whole another way
        if (pass === undefined) break
        steadyRound = pass.round
        cutAll(pass.runs)
        continue
      }
      // the tightest corner the engagement allows, then tighter ones, down to the least radius:
      // `fits` was cut, `over` was too tight; doubled until one fits, then halved between them
      let tries = 0
      let fits: number | undefined
      let over = least
      for (let round = least; level.held.length <= MAX_HELD;) {
        tries++
        const last =
          round >= 4 * R || tries > MAX_CORNERS || (fits !== undefined && fits - over < CORNER_END)
        const got = level.pass(d, round, last)
        if (got.isErr()) return Err(got.unwrapErr())
        const runs = got.unwrap()
        if (runs === 'held') continue
        if (runs === 'corner') {
          over = round
          round = fits === undefined ? round + Math.max(load / 2, round - least) : (over + fits) / 2
          continue
        }
        cutAll(runs)
        if (round === least) break
        fits = round
        over = least
        round = least
      }
    }
    let held: AppResult<Region> = Ok(NONE)
    // given up: nothing of the level counts as cut
    if (level.held.length > MAX_HELD) held = Ok(material)
    else if (level.held.length > 0) {
      // what stands behind the stretches set aside is not cut either
      const cut = level.reach(wall, least)
      held = whole.andThen((w) => cut.andThen((c) => port.difference(w, c)))
      for (const h of level.held) held = held.andThen((r) => port.union(r, h))
    }
    if (inherited.pieces.length > 0) held = held.andThen((x) => port.union(x, inherited))
    if (held.isErr()) return Err(held.unwrapErr())
    const rest = port.union(left, held.unwrap())
    if (rest.isErr()) return Err(rest.unwrapErr())
    left = rest.unwrap()
    if (regionArea(held.unwrap()) === 0) before = { level: l, runs: cutRuns, maxDeg }
    reports.push(reportOf(l.z, cutRuns.length, maxDeg, held.unwrap()))
    // DF1065: a steady clearing is whole or not used
    if (st.steady === true && regionArea(held.unwrap()) > 0) break
  }
  if (cleared.trap !== undefined) return Err(cleared.trap)
  const end = b.position
  if (end !== undefined) b.rapid([end[0], end[1], heights.clearanceHeight], 'retract')
  const passes = b.build()
  return Ok({
    toolpath: toolpath(input, passes),
    levels: reports,
    ...(at === undefined
      ? {}
      : { track: { blocked: blockedKey, at, cleared, been, legs, lastLeg, lanes } }),
    ...(on !== undefined && passes.length > 0 ? { joined: true as const } : {}),
  })
}

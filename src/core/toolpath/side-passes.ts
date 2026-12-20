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
 * its workholding is modelled, and even then not all of it. Every return lifts to the retract
 * height (the clearance height where a zone is blocked), and the tool goes down at rapid only in
 * a column a fed move of this operation has cleared, to 0.5 mm above where it was; from there it
 * is fed down and on to the next start, at most a load away. Anywhere else it is fed straight
 * down from the retract height.
 *
 * The engagement is measured along every pass against the exact cut of the passes before it.
 * Over the load it is allowed in inside corners alone, up to `SIDE_CORNER_DEG`, with the feed
 * lowered. A stretch that would pass that (a channel behind an island, a mouth narrower than what
 * lies behind it) is not cut: it counts as standing and is reported as `held`.
 * Doc: docs/plans/proposal-side-entry.md#se-b-implementation-notes
 *
 * Pure, headless; the 2D port is passed in.
 */
import { EPSILON, type Vec2 } from '../geometry/model'
import { arc, line, regionArea, regionLoops, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { faceRectangle } from '../geometry/open-sides'
import { Err, Ok, type AppResult } from '../../shared/result'
import { noSteps, type Steps } from '../workers/steps'
import { commonIssues, toolpath } from './common'
import { mergeShort } from './engagement-feed'
import type { GeneratorInput, Toolpath, Vec3 } from './model'
import { concaveArcFeed, MoveBuilder, segLength, segPoint, segSlice, type Seg } from './path'
import {
  engagementFeedFactor,
  FEED_RAISE_MAX,
  flattenLoop,
  LOOP_MAX_DEG,
  MIN_CUTTING_RADIUS,
  probeLimit,
  sliceSegs,
} from './region-adaptive'
import { PAD_SHARE } from './region-open-entry'
import { loopRing } from './region-rings'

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
/** The last of a way down where the tool has been is fed (mm): the machine does not stop there. */
const LAST_FED = 0.5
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
}

export interface SidePassStrategy {
  /** Left on what stands (mm). */
  readonly allowance: number
  readonly direction: 'climb' | 'conventional'
  /** The first pass's share of the load; absent: `FIRST_LOAD`. */
  readonly firstLoad?: number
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
}

export interface SidePasses {
  readonly toolpath: Toolpath
  readonly levels: readonly SideLevelReport[]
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
            if (!last && deg[i]! > SIDE_CORNER_DEG) return Ok('corner')
          }
        const over = deg.findIndex((x) => x > SIDE_CORNER_DEG)
        if (over >= 0) {
          let end = over
          while (end + 1 < deg.length && deg[end + 1]! > SIDE_CORNER_DEG) end++
          return this.hold(path.slice(over, end + 1)).map(() => 'held' as const)
        }
        runs.push({ segs, at: path, deg })
      }
    }
    return Ok(runs)
  }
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
  const linkFeed = Math.min(
    cutting.feedRate * FEED_RAISE_MAX,
    cutting.adaptive?.maxFeed ?? cutting.feedRate,
  )
  // workholding in the way may stand above the retract plane
  const lift = blockedSegs.length > 0 ? heights.clearanceHeight : heights.retractHeight
  const arcs = { diameter: tool.diameter, floor: cutting.plungeRate }
  const b = new MoveBuilder()
  const reports: SideLevelReport[] = []
  const most = linkMost(R)
  /** Where fed moves have had the tool, past the edge: there it may go down at rapid. */
  const been: Vec3[] = []

  const emit = (run: Run, z: number): void => {
    const start = run.at[0]!.p
    const end = run.at.at(-1)!.p
    // down where the quickest fed way to the start begins: at it, or where the tool has been,
    // at most `linkMost` away: the way over sweeps no more than the plunge at the start would,
    // but a sliver. A longer way in front of the part would cross room nobody said was free (no
    // clamp modelled is not no clamp), so the tool comes down at the start instead
    let down: { readonly p: Vec2; readonly from: number } = { p: start, from: lift }
    let least = (lift - z) / cutting.plungeRate
    for (const [x, y, from] of been) {
      const way = Math.hypot(x - start[0], y - start[1])
      const time = (from - z) / cutting.plungeRate + way / linkFeed
      if (way > most + 1e-9 || time >= least || !clear([x, y], start)) continue
      least = time
      down = { p: [x, y], from }
    }
    const [x, y] = down.p
    const pos = b.position
    if (pos === undefined) b.rapid([x, y, heights.clearanceHeight], 'traverse')
    else {
      b.rapid([pos[0], pos[1], lift], 'retract')
      b.rapid([x, y, lift], 'traverse')
    }
    b.rapid([x, y, Math.min(lift, down.from + LAST_FED)], 'approach')
    // to where the tool has been it goes through air
    if (down.from < lift) b.line([x, y, down.from], linkFeed, 'leadIn')
    b.line([x, y, z], cutting.plungeRate, 'plunge')
    b.line([start[0], start[1], z], linkFeed, 'link')
    been.push([start[0], start[1], z], [end[0], end[1], z])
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
              Math.max(cutting.plungeRate, cutting.feedRate * p.k),
              concaveArcFeed(seg, !climb, cutting.feedRate, arcs),
            ),
            'cut',
            undefined,
            deg,
          )
      }
    })
  }

  // what a level leaves stands for the levels below: cut there, it would be deeper than rated
  let left: Region = NONE
  for (const l of op.levels) {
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
    const level = new Level(port, R, st.allowance, climb, material, stand, inAir)
    const wall = R + st.allowance
    const load = cutting.stepover
    const outer = level.farthest() + R - (st.firstLoad ?? FIRST_LOAD) * load
    const n = Math.max(0, Math.ceil((outer - wall) / load - 1e-9))
    const ds = Array.from({ length: n + 1 }, (_, i) =>
      i === n ? wall : outer - ((outer - wall) * i) / n,
    )
    const least = MIN_CUTTING_RADIUS * tool.diameter
    const whole = level.reach(wall, least)
    let passes = 0
    let maxDeg = 0
    b.pass('rough')
    b.engagementLimit(limit)
    for (const [i, d] of ds.entries()) {
      const step = steps.step({ done: i, total: ds.length, label: `pass ${i + 1}/${ds.length}` })
      if (step.isErr()) return Err(step.unwrapErr())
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
        for (const r of runs) {
          emit(r, l.z)
          passes++
          maxDeg = Math.max(maxDeg, ...r.deg)
        }
        level.cut(runs)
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
    reports.push({ z: l.z, passes, maxDeg, limitDeg: limit, held: held.unwrap() })
  }
  const end = b.position
  if (end !== undefined) b.rapid([end[0], end[1], heights.clearanceHeight], 'retract')
  return Ok({ toolpath: toolpath(input, b.build()), levels: reports })
}

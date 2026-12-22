/**
 * How much of a chamfer's real edges a tool reaches (DF1122, RE7), and the stretches of its rings
 * that cut it. The edge's runs give the height at every place; where the tip floor of the finished
 * part lies above the tip the bevel needs, that stretch stays sharp and the rest is cut. One answer
 * per place on the edge for all rings of a chamfer, so no ring meets what another left out.
 * Doc: docs/modes/edge-chamfers.md#stretches
 */
import { closestOnChains } from '../geometry/2d/measure'
import type { Loop } from '../geometry/2d/model'
import { EdgeTopIndex } from '../geometry/edge-top'
import type { Vec2, Vec3 } from '../geometry/model'
import { TipFloor, type TipProfile, type Triangles } from '../geometry/tip-floor'
import { segClosest } from './region-rings'
import { segLength, segPoint, segReverse, segSlice, type Seg, type Seg3 } from './path'

/** The edges a chamfer breaks and what is around them, in its face frame (`chamferEdges`). */
export interface ChamferEdges {
  /** Its runs (`PartEdge.points`): the air on their left. */
  readonly runs: readonly (readonly Vec3[])[]
  /** The finished part around them: nothing of the tool may enter it. */
  readonly part: Triangles
  /** Offcuts and slugs around them: the cutting edge may enter them, the shank may not. */
  readonly waste: Triangles
}

/** How far the tip may stand below its floor (mm): the mesh has up to 0.01 mm of its own. */
export const REACH_TOLERANCE = 0.02
/** On a slope the level bevel moved with the edge is itself up to this far off (mm), until RE8. */
const SLOPED = 0.02
/** Places on the edge are this near each other (mm). */
const STEP = 0.25
/** A stretch between two sharp ones shorter than this is left sharp too (mm, RE-H). */
export const LEAST_STRETCH = 1
/** An edge that is this far off a loop is not that loop's (mm). */
const ON_EDGE = 0.05
/** A gap in the edge that is no longer than this is passed at depth in the air (mm). */
const AIR_PASS = 30
/** A place out of reach that is shorter than this is the mesh's (mm). */
const NOISE = 0.02
/** Heights this near are one (mm). */
const LEVEL = 0.02

/** Where a ring's tip runs from the edge: into the air by `offset`, `depth` below the edge. */
export interface TipStand {
  readonly offset: number
  readonly depth: number
  /** The ring's loops, and how far from its axis the tool cuts the edge itself (mm). */
  readonly rings: readonly (readonly Seg[])[]
  readonly reach: number
}

/** A tool of an edge chamfer: its flat tip, its radius, the cone's rise, and how high it cuts. */
export interface ReachTool extends TipProfile {
  readonly fluteLength: number
}

/** A stretch of a ring that is cut, with a ramp along the ring in before it and out after it. */
export interface Stretch {
  readonly segs: Seg[]
  readonly closed: boolean
  /** The connected edges it follows (`heightAt`). */
  readonly line: number
  /** Whether it starts and ends where the given run does. */
  readonly whole: readonly [boolean, boolean]
  readonly pre?: readonly Seg3[]
  readonly post?: readonly Seg3[]
}

/** Places the rings are told about beside the edges and the part. */
export interface ReachSpots {
  /** Where the edge is left on purpose (tabs, clamps): not said to be out of reach. */
  readonly left?: (p: Vec2) => boolean
  /** How much higher than the tool leaves it the design draws the part there (mm). */
  readonly slack?: (p: Vec2) => number
}

type Reached = readonly [from: number, to: number]

export class EdgeReach {
  private readonly index: EdgeTopIndex
  /** The connected line of edges each run is of, and each line's heights. */
  private readonly lines: readonly number[]
  private readonly heights: ReadonlyMap<number, EdgeTopIndex>
  private readonly floors: readonly { readonly floor: TipFloor; readonly lift: number }[]
  private readonly reached: (readonly Reached[])[]
  private readonly tolerance: number
  /** The edge's highest point. */
  readonly top: number
  /** The length of the edges, and how much of it stays sharp (mm). */
  readonly length: number
  readonly sharp: number

  constructor(
    private readonly edges: ChamferEdges,
    private readonly loops: readonly Loop[],
    tool: ReachTool,
    stands: readonly TipStand[],
    private readonly spots: ReachSpots = {},
  ) {
    const { left } = spots
    this.index = new EdgeTopIndex({ chains: edges.runs })
    this.lines = linesOf(edges.runs)
    this.heights = new Map(
      this.lines.map((n) => [
        n,
        new EdgeTopIndex({ chains: edges.runs.filter((_, i) => this.lines[i] === n) }),
      ]),
    )
    const disc = { tip: tool.radius, radius: tool.radius, rise: tool.rise }
    this.floors = [
      { floor: new TipFloor(edges.part, tool), lift: 0 },
      { floor: new TipFloor(edges.waste, disc), lift: tool.fluteLength },
    ]
    const zs = edges.runs.flatMap((r) => r.map((p) => p[2]))
    this.top = Math.max(...zs)
    const sloped = edges.runs.some((r) => r.some((p) => Math.abs(p[2] - r[0]![2]) > 1e-3))
    this.tolerance = REACH_TOLERANCE + (sloped ? SLOPED : 0)
    const own = edges.runs.map((r) => this.stretchesOf(r, stands))
    this.reached = withoutIslands(edges.runs, own)
    let [length, sharp] = [0, 0]
    edges.runs.forEach((r, i) => {
      const { flat, real } = lengthOf(r)
      length += real
      if (flat <= 0) return
      const cut = this.reached[i]!.reduce((n, [a, b]) => n + b - a, 0)
      const spared = left === undefined || flat - cut < 1e-6 ? 0 : this.spared(r, i, left)
      sharp += (real * Math.max(0, flat - cut - spared)) / flat
    })
    this.length = length
    this.sharp = sharp < 1e-6 ? 0 : sharp
  }

  /** The height beside `p` of the edges of line `line`. */
  heightAt(p: Vec2, line: number): number {
    return this.heights.get(line)?.at(p) ?? this.top
  }

  /** Whether the tip may stand over `p` at `z`. */
  private allowed(p: Vec2, z: number): boolean {
    return this.floorAt(p) <= z + this.tolerance + (this.spots.slack?.(p) ?? 0)
  }

  /** The lowest the tip may stand over `p`. */
  floorAt(p: Vec2): number {
    return Math.max(...this.floors.map(({ floor, lift }) => floor.at(p) - lift))
  }

  /** How much of run `i` is out of reach where it is left on purpose (plan view, mm). */
  private spared(run: readonly Vec3[], i: number, left: (p: Vec2) => boolean): number {
    let [from, out] = [0, 0]
    for (let k = 0; k + 1 < run.length; k++) {
      const [a, b] = [run[k]!, run[k + 1]!]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      const n = Math.max(1, Math.ceil(l / FADE_STEP))
      for (let j = 0; j < n; j++) {
        const u = (j + 0.5) / n
        const s = from + l * u
        if (this.reached[i]!.some(([x, y]) => s >= x && s <= y)) continue
        if (left([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u])) out += l / n
      }
      from += l
    }
    return out
  }

  /** The reached stretches of a run, by the length along it. */
  private stretchesOf(run: readonly Vec3[], stands: readonly TipStand[]): Reached[] {
    const out: [number, number][] = []
    let from = 0
    let open: number | undefined
    for (let i = 0; i + 1 < run.length; i++) {
      const [a, b] = [run[i]!, run[i + 1]!]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (l < 1e-9) continue
      const air: Vec2 = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]
      const ok = (u: number): boolean => {
        const c: Vec2 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
        // an arc's points are on it, its chords are not
        const on = closestOnChains(this.loops, c)
        const q = on !== undefined && on.distance < ON_EDGE ? on.point : c
        const z = a[2] + (b[2] - a[2]) * u
        return stands.every((s) => {
          const free = (p: Vec2) => this.allowed(p, z - s.depth)
          if (free([q[0] + air[0] * s.offset, q[1] + air[1] * s.offset])) return true
          // in an inside corner the ring turns before it is beside the edge, and still cuts it
          const near = nearestOf(s.rings, q)
          return near !== undefined && near.d <= s.reach && free(near.p)
        })
      }
      const n = Math.max(1, Math.ceil(l / STEP))
      let before = ok(0)
      if (before) open ??= from
      else if (open !== undefined) {
        out.push([open, from])
        open = undefined
      }
      for (let k = 1; k <= n; k++) {
        const now = ok(k / n)
        if (now === before) continue
        const at = from + l * changeOf(ok, (k - 1) / n, k / n, before)
        if (now) open = at
        else {
          out.push([open!, at])
          open = undefined
        }
        before = now
      }
      from += l
    }
    if (open !== undefined) out.push([open, from])
    return out.reduce<[number, number][]>((all, [a, b]) => {
      const last = all.at(-1)
      const end = from - b < NOISE ? from : b
      if (last !== undefined && a - last[1] < NOISE) last[1] = end
      else all.push([a < NOISE ? 0 : a, end])
      return all
    }, [])
  }

  /** What a ring's tip does over `p`, `depth` below the edge: cut it, pass in the air, or keep off. */
  private stateAt(p: Vec2, depth: number): State {
    const place = this.index.place(p)
    if (place === undefined) return 'off'
    const line = this.lines[place.chain]!
    if (!this.allowed(p, place.z - depth)) return 'off'
    const on = closestOnChains(this.loops, p)
    const there = on === undefined ? undefined : this.index.place(on.point)
    if (there !== undefined && there.d > ON_EDGE) return `air ${line}`
    return this.reached[place.chain]!.some(([a, b]) => place.s >= a - 1e-6 && place.s <= b + 1e-6)
      ? `cut ${line}`
      : 'off'
  }

  /** Whether the tip may go straight from `a` to `b` at `z`. */
  clear(a: Vec2, b: Vec2, z: number): boolean {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP))
    for (let i = 0; i <= n; i++) {
      const p: Vec2 = [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]
      if (!this.allowed(p, z)) return false
    }
    return true
  }

  /** Whether the lift in a corner from `crease`, `depth` below the edge, up to `top` keeps off. */
  liftClear(crease: Vec2, top: Vec2, depth: number): boolean {
    const z = this.index.at(crease) ?? this.top
    const n = Math.max(1, Math.ceil(Math.hypot(top[0] - crease[0], top[1] - crease[1]) / FADE_STEP))
    return Array.from({ length: n + 1 }, (_, i) => i / n).every((u) =>
      this.allowed(
        [crease[0] + (top[0] - crease[0]) * u, crease[1] + (top[1] - crease[1]) * u],
        z - depth * (1 - u),
      ),
    )
  }

  /**
   * Whether a ramp beside line `line` (its heights from an edge at `onZ`) keeps off the part. The
   * design draws the ramps of single sides in steps, `slack` mm off the smooth one.
   */
  rampClear(ramp: readonly Seg3[], onZ: number, line: number, slack: number): boolean {
    return ramp.every((x) => {
      const n = Math.max(1, Math.ceil(segLength(x.seg) / STEP))
      return Array.from({ length: n + 1 }, (_, i) => i / n).every((u) => {
        const p = segPoint(x.seg, u)
        const z = x.z0 + (x.z1 - x.z0) * u + this.heightAt(p, line) - onZ
        return this.allowed(p, z + slack)
      })
    })
  }

  /**
   * The stretches of the run `segs` that are cut, `depth` below the edge. `fade`: where one ends at
   * something it may not enter, the tool goes on along the ring as high as the tip floor asks, up to
   * the face, so the bevel fades out.
   */
  split(
    segs: readonly Seg[],
    closed: boolean,
    depth: number,
    fade: boolean,
    onZ: number,
  ): Stretch[] {
    type Piece = { readonly seg: Seg; readonly state: State }
    const pieces: Piece[] = segs.flatMap((s) => {
      const state = (u: number) => this.stateAt(segPoint(s, u), depth)
      const n = Math.max(2, Math.ceil(segLength(s) / STEP))
      const us = [0]
      const states: Piece['state'][] = [state(0)]
      for (let k = 1; k <= n; k++) {
        const before = states.at(-1)!
        const now = state(k / n)
        if (now === before) continue
        us.push(changeOf((u) => state(u) === before, (k - 1) / n, k / n, true))
        states.push(now)
      }
      us.push(1)
      return states.flatMap((x, i): Piece[] =>
        us[i + 1]! - us[i]! < 1e-9
          ? []
          : [{ seg: states.length === 1 ? s : segSlice(s, us[i]!, us[i + 1]!), state: x }],
      )
    })
    const only = pieces[0]?.state
    if (only === undefined) return []
    if (isCut(only) && pieces.every((p) => p.state === only))
      return [{ segs: [...segs], closed, line: lineOf(only), whole: [true, true] }]
    // one group per state; a closed ring from a change, so none goes round its start
    const first = pieces.findIndex((p, i) => p.state !== pieces.at(i - 1)!.state)
    const order = closed && first > 0 ? [...pieces.slice(first), ...pieces.slice(0, first)] : pieces
    const groups: { state: Piece['state']; segs: Seg[] }[] = []
    for (const p of order) {
      const last = groups.at(-1)
      if (last?.state === p.state) last.segs.push(p.seg)
      else groups.push({ state: p.state, segs: [p.seg] })
    }
    const n = groups.length
    const beside = (i: number, k: 1 | -1) => (closed ? groups[(i + k + n) % n] : groups[i + k])
    groups.forEach((g, i) => {
      const x = beside(i, -1)?.state
      if (g.state !== 'off' || x === undefined || !isCut(x)) return
      if (!isCut(beside(i, 1)?.state ?? 'off')) return
      if (g.segs.reduce((l, q) => l + segLength(q), 0) < NOISE) g.state = x
    })
    // a short gap in the edge at one height is passed at depth: no lift
    const kept = groups.map((g, i): number | undefined => {
      if (isCut(g.state)) return lineOf(g.state)
      if (g.state === 'off' || n === 1) return undefined
      const [x, y] = [beside(i, -1)?.state, beside(i, 1)?.state]
      if (x === undefined || y === undefined || !isCut(x) || !isCut(y)) return undefined
      if (g.segs.reduce((l, q) => l + segLength(q), 0) > AIR_PASS) return undefined
      const [from, to] = [segPoint(g.segs[0]!, 0), segPoint(g.segs.at(-1)!, 1)]
      const [z0, z1] = [this.heightAt(from, lineOf(x)), this.heightAt(to, lineOf(y))]
      return Math.abs(z0 - z1) <= LEVEL ? lineOf(x) : undefined
    })
    // whether the tool goes on at depth from group `i` to the next
    const goesOn = (i: number): boolean => {
      const [x, y] = [kept[i], kept[(i + 1) % n]]
      if (x === undefined || y === undefined) return false
      if (x === y) return true
      const p = segPoint(groups[i]!.segs.at(-1)!, 1)
      return Math.abs(this.heightAt(p, x) - this.heightAt(p, y)) <= LEVEL
    }
    const breaks = closed ? groups.findIndex((_, i) => !goesOn(i)) : n - 1
    if (breaks < 0) return [{ segs: [...segs], closed, line: kept[0]!, whole: [true, true] }]
    const out: { first: number; last: number; line: number; segs: Seg[] }[] = []
    for (let k = 0; k < n; k++) {
      const i = (breaks + 1 + k) % n
      const line = kept[i]
      if (line === undefined) continue
      const last = out.at(-1)
      if (last !== undefined && k > 0 && last.last === (i - 1 + n) % n && goesOn(last.last)) {
        last.segs.push(...groups[i]!.segs)
        last.last = i
      } else out.push({ first: i, last: i, line, segs: [...groups[i]!.segs] })
    }
    return out.map((r) => {
      const before = beside(r.first, -1)
      const after = beside(r.last, 1)
      const post = fade && after?.state === 'off' ? this.fade(after.segs, depth, onZ, r.line) : []
      const back = [...(before?.segs ?? [])].reverse().map(segReverse)
      const pre = fade && before?.state === 'off' ? this.fade(back, depth, onZ, r.line) : []
      return {
        segs: r.segs,
        closed: false,
        line: r.line,
        whole: [!closed && r.first === 0, !closed && r.last === n - 1],
        ...(pre.length === 0
          ? {}
          : { pre: pre.reverse().map((x) => ({ seg: segReverse(x.seg), z0: x.z1, z1: x.z0 })) }),
        ...(post.length === 0 ? {} : { post }),
      }
    })
  }

  /** The way out along `segs` at the tip floor, until the tip is at the edge. */
  private fade(segs: readonly Seg[], depth: number, onZ: number, line: number): Seg3[] {
    const out: Seg3[] = []
    let z = onZ - depth
    let went = 0
    // the last piece: where on its segment it starts
    let from = 0
    for (const s of segs) {
      const l = segLength(s)
      const n = Math.max(1, Math.ceil(l / FADE_STEP))
      for (let k = 1; k <= n; k++) {
        const p = segPoint(s, k / n)
        const up = Math.max(z, this.floorAt(p) - this.heightAt(p, line) + onZ)
        // past the end of the edge there is nothing to fade beside
        if (out.length === 0 && up <= z) return out
        went += l / n
        // a wall over the cone: nothing more to cut beside it
        if (up > onZ || (up - z) * n > 2 * l || went > FADE_MOST * depth) return out
        const last = out.at(-1)
        const steady =
          k > 1 && last !== undefined && Math.abs(last.z1 - last.z0) < 1e-6 && up - z < 1e-6
        if (steady) out.pop()
        else from = (k - 1) / n
        out.push({ seg: segSlice(s, from, k / n), z0: steady ? last.z0 : z, z1: up })
        z = up
      }
    }
    return out
  }
}

/** `off`, or `cut` or `air` with the line of edges beside it. */
type State = 'off' | `${'cut' | 'air'} ${number}`
const isCut = (s: State): boolean => s.startsWith('cut')
const lineOf = (s: State): number => Number(s.slice(4))

/** The point of `rings` nearest `p`. */
function nearestOf(
  rings: readonly (readonly Seg[])[],
  p: Vec2,
): { readonly p: Vec2; readonly d: number } | undefined {
  let best: { p: Vec2; d: number } | undefined
  for (const s of rings.flat()) {
    const q = segPoint(s, segClosest(s, p))
    const d = Math.hypot(q[0] - p[0], q[1] - p[1])
    if (best === undefined || d < best.d) best = { p: q, d }
  }
  return best
}

/** Per run a number, the same for runs that go on into each other. */
function linesOf(runs: readonly (readonly Vec3[])[]): number[] {
  const line = runs.map((_, i) => i)
  runs.forEach((a, i) =>
    runs.forEach((b, j) => {
      if (!meet(a.at(-1)!, b[0]!)) return
      const [to, from] = [line[i]!, line[j]!]
      line.forEach((x, k) => {
        if (x === from) line[k] = to
      })
    }),
  )
  return line
}

/** Whether two ends of runs are one point. */
const meet = (a: Vec3, b: Vec3): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= LEVEL

/** The steps of a fade, and its longest way (× the bevel's depth). */
const FADE_STEP = 0.1
const FADE_MOST = 4

/** Where in `lo`…`hi` `ok` stops being `now`. */
function changeOf(ok: (u: number) => boolean, lo: number, hi: number, now: boolean): number {
  let [a, b] = [lo, hi]
  for (let i = 0; i < 24 && b - a > 1e-6; i++) {
    const m = (a + b) / 2
    if (ok(m) === now) a = m
    else b = m
  }
  return now ? a : b
}

/** A run's length in plan view and along its slope. */
function lengthOf(run: readonly Vec3[]): { flat: number; real: number } {
  let [flat, real] = [0, 0]
  for (let i = 0; i + 1 < run.length; i++) {
    const [a, b] = [run[i]!, run[i + 1]!]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1])
    flat += l
    real += Math.hypot(l, b[2] - a[2])
  }
  return { flat, real }
}

/**
 * `own` without the reached stretches under `LEAST_STRETCH` that lie between sharp ones, across the
 * ends of runs that go on into each other.
 */
function withoutIslands(
  runs: readonly (readonly Vec3[])[],
  own: readonly (readonly Reached[])[],
): (readonly Reached[])[] {
  const flats = runs.map((r) => lengthOf(r).flat)
  if (own.every((x, i) => x.length === 1 && x[0]![1] - x[0]![0] >= flats[i]! - 1e-6))
    return [...own]
  const next = runs.map((r) => runs.findIndex((x) => meet(r.at(-1)!, x[0]!)))
  const at = (i: number, end: 0 | 1): number => {
    const x = own[i]!
    const edge = end === 0 ? x[0] : x.at(-1)
    return edge !== undefined && Math.abs(edge[end] - (end === 0 ? 0 : flats[i]!)) < 1e-6
      ? edge[1] - edge[0]
      : 0
  }
  /** How far the reach goes on from the end of run `i` through whole runs (at most the least). */
  const on = (i: number, way: 1 | -1): number => {
    let total = 0
    let k = i
    for (let n = 0; n < runs.length && total < LEAST_STRETCH; n++) {
      const j = way === 1 ? next[k]! : next.indexOf(k)
      if (j < 0) return total
      const l = at(j, way === 1 ? 0 : 1)
      total += l
      if (l < flats[j]! - 1e-6) return total
      k = j
    }
    return total
  }
  return own.map((x, i) =>
    x.filter(([a, b]) => {
      const before = a < 1e-6 ? on(i, -1) : 0
      const after = b > flats[i]! - 1e-6 ? on(i, 1) : 0
      return b - a + before + after >= LEAST_STRETCH
    }),
  )
}

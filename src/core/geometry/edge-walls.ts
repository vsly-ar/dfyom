/**
 * Walls that stand beside an edge nearer than its bevel is wide (DF1342): the bevel ends at them.
 * `wallsBeside` finds them and what is said about them, `wallCut` is what the bevel's solid leaves
 * standing. A wall the run ends on is none of them: the run's own end stops there.
 * Doc: docs/modes/edge-chamfers.md#a-wall-beside-the-edge
 *
 * Pure, headless.
 */
import type { LabelledMesh } from './loft'
import type { Vec2, Vec3 } from './model'
import type { PartEdge } from './part-edges'

/** One run among a part's: the same in every try at composing it. */
export const runKey = (r: PartEdge): string =>
  JSON.stringify([r.direction, r.wall, r.face, r.points])

/** A bevel goes this far past the face's line and past walls it ends on (mm). */
export const PAST = 0.001
/** The foot of a wall on the face, in plan view (face frame): the wall on its right. */
export type FootSegment = readonly [Vec2, Vec2]

/** A wall this much farther from the edge than the bevel's width (mm) is not touched by it. */
const CLEAR = 3 * PAST
/** A width told in thousandths of an inch may be rounded up by this (mm). */
const ROUNDS = 0.015
/** Widths are named in these steps (mm). */
const WIDTHS = 0.05
/** What lies nearer to the edge than this (mm) is the edge's own wall. */
const OWN = 0.005
/** Runs meet when their ends are this near (mm). */
const SAME = 0.021
/** Beside an arc a wall is looked at this often (mm). */
const STEP = 0.1
/** Two runs that turn by less than this go on into each other (radians). */
const STRAIGHT = (2 * Math.PI) / 180

/** A part of a wall's foot over a run: from `s0` to `s1` along it. */
interface Beside {
  readonly s0: number
  readonly s1: number
}

/** A run in plan view by the way along it. */
interface Course {
  readonly length: number
  readonly at: (s: number) => Vec2
  /** The parts of a wall's foot `lo` to `hi` mm into the material. */
  readonly over: (w: FootSegment, lo: number, hi: number) => Beside[]
  /** Where the run's own points lie along it. */
  readonly stops: readonly number[]
}

const minus = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]
const dot2 = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1]
const lerp = (a: Vec2, b: Vec2, k: number): Vec2 => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
]

/** The part of a straight foot over the straight piece from `a` to `b`; undefined for none. */
function overLine(a: Vec2, b: Vec2, w: FootSegment, lo: number, hi: number): Beside | undefined {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1])
  const t: Vec2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
  // the air is on the left, the material on the right
  const m: Vec2 = [t[1], -t[0]]
  const [p, q] = w.map((x) => [dot2(minus(x, a), t), dot2(minus(x, a), m)] as const) as [Vec2, Vec2]
  let [k0, k1] = [0, 1]
  for (const [i, from, to] of [
    [0, 0, l],
    [1, lo, hi],
  ] as const) {
    const step = q[i] - p[i]
    if (Math.abs(step) < 1e-9) {
      if (p[i] < from || p[i] > to) return undefined
      continue
    }
    const [x, y] = [(from - p[i]) / step, (to - p[i]) / step]
    k0 = Math.max(k0, Math.min(x, y))
    k1 = Math.min(k1, Math.max(x, y))
  }
  if (k0 > k1) return undefined
  const [x, y] = [lerp(p, q, k0), lerp(p, q, k1)]
  return { s0: Math.min(x[0], y[0]), s1: Math.max(x[0], y[0]) }
}

function courseOf(run: PartEdge): Course {
  const e = run.element
  const flat = run.points.map((p): Vec2 => [p[0], p[1]])
  if (e?.kind === 'arc') {
    const radius = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
    const sign = e.ccw ? 1 : -1
    const from = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
    /** The way along the arc's circle from its start, a little before it as less than 0. */
    const along = (p: Vec2): number => {
      const turn = sign * (Math.atan2(p[1] - e.centre[1], p[0] - e.centre[0]) - from)
      const full = 2 * Math.PI
      const on = ((turn % full) + full) % full
      return (on > full - 1e-3 ? on - full : on) * radius
    }
    const closed = run.ends === null
    const stops = flat.map((p, i) =>
      i === 0 ? 0 : closed && i === flat.length - 1 ? 2 * Math.PI * radius : along(p),
    )
    const length = stops.at(-1)!
    return {
      length,
      stops,
      at: (s) => {
        const a = from + (sign * s) / radius
        return [e.centre[0] + radius * Math.cos(a), e.centre[1] + radius * Math.sin(a)]
      },
      over: (w, lo, hi) => {
        const n = Math.max(1, Math.ceil(Math.hypot(...minus(w[1], w[0])) / STEP))
        const places = Array.from({ length: n + 1 }, (_, i) => {
          const p = lerp(w[0], w[1], i / n)
          return { s: along(p), d: sign * (Math.hypot(...minus(p, e.centre)) - radius) }
        })
        const full = 2 * Math.PI * radius
        return places.slice(1).flatMap((q, i): Beside[] => {
          const p = places[i]!
          const near = [p.d, q.d].some((d) => d >= lo && d <= hi)
          // over the start of the circle the way along it begins again
          const [x, y] = [p.s, q.s].sort((a, b) => a - b) as [number, number]
          const [s0, s1] = y - x > full / 2 ? [y - full, x] : [x, y]
          return !near || s0 > length ? [] : [{ s0: Math.max(0, s0), s1: Math.min(length, s1) }]
        })
      },
    }
  }
  const stops = [0]
  for (let i = 1; i < flat.length; i++)
    stops.push(stops[i - 1]! + Math.hypot(...minus(flat[i]!, flat[i - 1]!)))
  const pieces = flat.slice(1).flatMap((b, i) => {
    const a = flat[i]!
    return stops[i + 1]! - stops[i]! > 1e-9
      ? [{ a, b, s: stops[i]!, l: stops[i + 1]! - stops[i]! }]
      : []
  })
  return {
    length: stops.at(-1)!,
    stops,
    at: (s) => {
      const p = pieces.findLast((x) => x.s <= s) ?? pieces[0]!
      return lerp(p.a, p.b, (s - p.s) / p.l)
    },
    over: (w, lo, hi) =>
      pieces.flatMap(({ a, b, s }) => {
        const o = overLine(a, b, w, lo, hi)
        return o === undefined ? [] : [{ s0: o.s0 + s, s1: o.s1 + s }]
      }),
  }
}

/** The feet among `all` that lie beside a run within `reach` mm, or near its ends. */
export function feetBeside(
  run: Pick<PartEdge, 'points'>,
  all: readonly FootSegment[],
  reach: number,
): FootSegment[] {
  const near = ([a, b]: FootSegment, p: Vec3, q: Vec3): boolean =>
    [0, 1].every(
      (k) =>
        Math.min(a[k]!, b[k]!) <= Math.max(p[k]!, q[k]!) + reach &&
        Math.max(a[k]!, b[k]!) >= Math.min(p[k]!, q[k]!) - reach,
    )
  return all.filter((w) => run.points.slice(1).some((q, i) => near(w, run.points[i]!, q)))
}

const same = (a: Vec2, b: Vec2): boolean => a[0] === b[0] && a[1] === b[1]

/**
 * The feet of the walls a run ends on, as far as its bevel ends along them: `foot` while it goes on
 * into the material, up to `width`. None where the wall turns along the run before that: it stands
 * beside it.
 */
function endFeet(
  run: PartEdge,
  k: 0 | 1,
  course: Course,
  walls: readonly FootSegment[],
  width: number,
  slanted: boolean,
): FootSegment[] {
  const p = course.at(k === 0 ? 0 : course.length)
  const q = course.at(k === 0 ? 1e-4 : course.length - 1e-4)
  const l = Math.hypot(...minus(p, q))
  const t: Vec2 =
    k === 0 ? [(q[0] - p[0]) / l, (q[1] - p[1]) / l] : [(p[0] - q[0]) / l, (p[1] - q[1]) / l]
  const m: Vec2 = [t[1], -t[0]]
  const into = (x: Vec2) => dot2(minus(x, p), m)
  const out: FootSegment[] = []
  const foot = run.foot?.[k] ?? []
  if (foot.length > 2) {
    let last = into(foot[0]!)
    for (let i = 1; i < foot.length; i++) {
      const d = into(foot[i]!)
      const [a, b] = [foot[i - 1]!, foot[i]!]
      if (d < last + 1e-4 && Math.hypot(...minus(b, a)) > 1e-3) return []
      out.push(
        ...walls.filter(([x, y]) => (same(x, a) && same(y, b)) || (same(x, b) && same(y, a))),
      )
      if (d >= width + PAST) break
      last = d
    }
  } else out.push(...walls.filter((w) => w.some((x) => Math.hypot(...minus(x, p)) < SAME)))
  // round an arc the end's section passes no other
  if (slanted || run.element?.kind !== 'arc') return out
  const { stops, length } = course
  const last = k === 0 ? stops[1]! : length - stops.at(-2)!
  const reach = Math.max(
    0,
    ...out.flatMap((w) =>
      course.over(w, OWN, width + CLEAR).map((b) => (k === 0 ? b.s1 : length - b.s0)),
    ),
  )
  return reach < 0.9 * last ? out : []
}

export interface BesideWalls {
  /** The length of the edge beside them (mm): its bevel ends at a wall. */
  readonly length: number
  /**
   * The widest bevel that fits (mm), in steps of 0.05, but for walls an arc runs into; absent where a
   * wall leaves room for none.
   */
  readonly width?: number
  /** The middle of the longest stretch, in plan view (face frame). */
  readonly at: Vec2
  readonly feet: readonly FootSegment[]
}

/** The walls beside `runs` that a bevel `width` wide does not fit before; undefined for none. */
export function wallsBeside(runs: readonly PartEdge[], width: number): BesideWalls | undefined {
  const walls = besideAt(runs, width)
  if (walls === undefined) return undefined
  let [fits, not] = [0, Math.ceil(width / WIDTHS)]
  while (not - fits > 1) {
    const k = Math.floor((fits + not) / 2)
    if (besideAt(runs, k * WIDTHS + ROUNDS, true) === undefined) fits = k
    else not = k
  }
  return fits === 0 ? walls : { ...walls, width: Math.round(fits * WIDTHS * 100) / 100 }
}

function besideAt(
  runs: readonly PartEdge[],
  width: number,
  /** Without the walls an arc runs into: the bevel ends at them at every width. */
  slanted = false,
): Omit<BesideWalls, 'width'> | undefined {
  if (!runs.some((r) => r.beside !== undefined)) return undefined
  const limit = width + CLEAR
  const courses = runs.map(courseOf)
  const feet = new Set<FootSegment>()
  const taken = runs.map((run, i) => {
    const walls = run.beside ?? []
    const course = courses[i]!
    if (walls.length === 0) return []
    const ends =
      run.ends === null
        ? []
        : ([0, 1] as const).flatMap((k) =>
            run.open[k] ? [] : endFeet(run, k, course, walls, width, slanted),
          )
    return walls.flatMap((w) => {
      const over = ends.includes(w) ? [] : course.over(w, OWN, limit)
      if (over.length > 0) feet.add(w)
      return over
    })
  })
  // where the material goes round a corner the V-bit turns there, and its cone reaches as far
  runs.forEach((a, i) =>
    runs.forEach((b, j) => {
      if (a.ends === null || b.ends === null || a.beside === undefined) return
      const [x, y] = [courses[i]!, courses[j]!]
      const p = x.at(x.length)
      if (Math.hypot(...minus(p, y.at(0))) > SAME) return
      const [t, u] = [minus(p, x.at(x.length - 1e-3)), minus(y.at(1e-3), y.at(0))]
      if (Math.atan2(t[0] * u[1] - t[1] * u[0], dot2(t, u)) <= STRAIGHT) return
      // how far before the corner the cone no longer meets the wall
      let [before, after] = [0, 0]
      let near = false
      const [tl, ul] = [Math.hypot(...t), Math.hypot(...u)]
      for (const w of a.beside) {
        const n = Math.max(1, Math.ceil(Math.hypot(...minus(w[1], w[0])) / STEP))
        for (let k = 0; k <= n; k++) {
          const f = minus(lerp(w[0], w[1], k / n), p)
          const l = Math.hypot(...f)
          if (l < OWN || l > limit || dot2(f, t) <= 0 || dot2(f, u) >= 0) continue
          near = true
          feet.add(w)
          const [ahead, behind] = [dot2(f, t) / tl, -dot2(f, u) / ul]
          before = Math.max(before, Math.sqrt(limit * limit - l * l + ahead * ahead) - ahead)
          after = Math.max(after, Math.sqrt(limit * limit - l * l + behind * behind) - behind)
        }
      }
      if (!near) return
      const least = 2 * SAME
      taken[i]!.push({ s0: Math.max(0, x.length - Math.max(before, least)), s1: x.length })
      taken[j]!.push({ s0: 0, s1: Math.min(y.length, Math.max(after, least)) })
    }),
  )
  let length = 0
  let longest = 0
  let at: Vec2 = [0, 0]
  runs.forEach((run, i) => {
    const course = courses[i]!
    const spans: [number, number][] = []
    for (const { s0, s1 } of taken[i]!.toSorted((a, b) => a.s0 - b.s0)) {
      const last = spans.at(-1)
      if (last !== undefined && s0 <= last[1] + SAME) last[1] = Math.max(last[1], s1)
      else spans.push([s0, s1])
    }
    for (const [a, b] of spans) {
      length += (run.length * (b - a)) / course.length
      if (b - a <= longest) continue
      longest = b - a
      at = course.at((a + b) / 2)
    }
  })
  if (feet.size === 0) return undefined
  return { length, at, feet: [...feet] }
}

/** What lies behind the feet, `deep` mm into the walls, between two heights; one mesh per foot. */
export function wallCut(
  feet: readonly FootSegment[],
  deep: number,
  [low, high]: readonly [number, number],
  label: number,
): LabelledMesh[] {
  const along = ([a, b]: FootSegment): Vec2 => {
    const l = Math.hypot(...minus(b, a))
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
  }
  const meets = (a: Vec2, b: Vec2) => Math.hypot(...minus(a, b)) < 1e-6
  return feet
    .filter(([a, b]) => !meets(a, b))
    .map((w) => {
      const t = along(w)
      const behind: Vec2 = [t[1], -t[0]]
      // where the wall turns away from the edge its two feet overlap behind the corner
      const wider = (next: FootSegment | undefined, turn: number): number => {
        if (next === undefined) return 0
        const u = along(next)
        const angle = turn * Math.atan2(t[0] * u[1] - t[1] * u[0], dot2(t, u))
        return angle < -STRAIGHT / 20 ? 0 : Math.tan(Math.min(angle, 2.8) / 2) + 0.02
      }
      const before =
        deep *
        wider(
          feet.find((x) => x !== w && meets(x[1], w[0])),
          -1,
        )
      const after =
        deep *
        wider(
          feet.find((x) => x !== w && meets(x[0], w[1])),
          1,
        )
      const [a, b] = w
      const back = (p: Vec2, k: number): Vec2 => [
        p[0] + behind[0] * deep + t[0] * k,
        p[1] + behind[1] * deep + t[1] * k,
      ]
      // counter-clockwise: the foot, then back behind it
      const ring = [b, a, back(a, -before), back(b, after)]
      return {
        positions: Float64Array.from(
          [low, high].flatMap((z) => ring.flatMap((p) => [p[0], p[1], z])),
        ),
        triangles: Uint32Array.from([
          ...[0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7],
          ...[0, 1, 2, 3].flatMap((i) => {
            const j = (i + 1) % 4
            return [i, j, j + 4, i, j + 4, i + 4]
          }),
        ]),
        faces: new Uint32Array(12).fill(label),
      }
    })
}

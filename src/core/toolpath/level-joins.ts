/**
 * DF1162: the lifts of a slope's levels cleared by offset rings, between and within them: the tool
 * goes from where it stopped to where it goes down next at the level it is on, `LINK_LIFT` up, in
 * place of the clearance height and the whole way down again at the plunge rate.
 * Only over ground this operation's own fed moves have cut at that level or deeper (`Cleared`), as
 * DF1151's levels of side passes: the tool and its holder were there.  Where it lifts
 * still it comes down at rapid as deep as it has been in that column. The cuts are unchanged.
 * Doc: docs/plans/proposal-side-entry.md#offset-rings-df1162
 */
import type { Vec2, Vec3 } from '../geometry/model'
import type { Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { Err, Ok, type AppResult } from '../../shared/result'
import type { ArcMove, DrillMove, LineMove, Move, RapidMove, Toolpath } from './model'
import { segPoint, type Seg } from './path'
import { LINK_LIFT } from './region-adaptive'
import type { RegionPocketInput } from './region-pocket'
import { Cleared, LAST_FED, outsideOf } from './side-passes'
import { pushAll } from '../../shared/long-arrays'

const TAU = 2 * Math.PI
/** The most ways with a bend tried per join. */
const MOST_BENDS = 40
/** The most first bends tried of a way with two. */
const MOST_FIRST = 8
/** How much longer than the one before a way tried is at least (mm): paths have many points. */
const WAY_STEP = 0.1
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1])

/** The point of a straight piece nearest to `p` (an arc's ends are near enough). */
function closest(s: Seg, p: Vec2): Vec2[] {
  if (s.kind === 'arc') return []
  const [x, y] = [s.to[0] - s.from[0], s.to[1] - s.from[1]]
  const u = ((p[0] - s.from[0]) * x + (p[1] - s.from[1]) * y) / (x * x + y * y)
  return u > 0 && u < 1 ? [[s.from[0] + u * x, s.from[1] + u * y]] : []
}

/** The points by their `length`, up to `most`, `WAY_STEP` apart in it, at most `count`. */
function spaced(
  points: readonly Vec2[],
  length: (p: Vec2) => number,
  most: number,
  count: number,
): Vec2[] {
  const out: Vec2[] = []
  let last = -Infinity
  for (const { p, d } of points.map((p) => ({ p, d: length(p) })).sort((c, d) => c.d - d.d)) {
    if (d > most || out.length === count) break
    if (d < last + WAY_STEP || d < 1e-6) continue
    last = d
    out.push(p)
  }
  return out
}

type Travel = Exclude<Move, DrillMove>

interface Flat {
  readonly z: number
  readonly path: Seg[]
}

/** A flat fed move as a piece of a path; undefined: it goes nowhere. */
function pieceOf(from: Vec3, m: LineMove | ArcMove): Seg | undefined {
  const a: Vec2 = [from[0], from[1]]
  const b: Vec2 = [m.to[0], m.to[1]]
  if (m.kind === 'line') return dist(a, b) < 1e-9 ? undefined : { kind: 'line', from: a, to: b }
  const start = Math.atan2(a[1] - m.center[1], a[0] - m.center[0])
  const end = Math.atan2(b[1] - m.center[1], b[0] - m.center[0])
  const turn = (((m.cw ? start - end : end - start) % TAU) + TAU) % TAU
  const sweep = m.cw ? -turn : turn
  return { kind: 'arc', center: m.center, radius: dist(a, m.center), start, sweep }
}

export class LevelJoins {
  private readonly cleared: Cleared
  /** Where the tool is after the last fed move. */
  private at: Vec3 | undefined
  /** The flat stretch being cut, not in `cleared` yet. */
  private run: Flat | undefined
  /** The stretches cut at the level the tool is on. */
  private level: Flat[] = []

  private readonly inStock: (p: readonly number[]) => boolean

  private constructor(
    private readonly port: Region2dPort,
    input: RegionPocketInput,
    outside: Region,
  ) {
    const { length, width } = input.stock
    this.inStock = (p) => p[0]! > 0 && p[1]! > 0 && p[0]! < length && p[1]! < width
    this.cleared = new Cleared(port, input.tool.diameter / 2, outside, this.inStock)
  }

  static of(port: Region2dPort, input: RegionPocketInput): AppResult<LevelJoins> {
    return outsideOf(port, input.stock).map((outside) => new LevelJoins(port, input, outside))
  }

  /**
   * `tp`, the operation's next toolpath, its lifts over cut ground left out. `on`: it starts from
   * where the last one's cuts end, whose retract is the caller's to leave out.
   */
  next(
    tp: Toolpath,
    input: RegionPocketInput,
  ): AppResult<{ readonly tp: Toolpath; readonly on: boolean }> {
    const moves: { readonly m: Travel; readonly pass: number }[] = []
    for (const [pass, { moves: of }] of tp.passes.entries())
      for (const m of of) {
        if (m.kind === 'drill') {
          this.at = undefined
          return Ok({ tp, on: false })
        }
        moves.push({ m, pass })
      }
    if (moves.length === 0) return Ok({ tp, on: false })
    if (moves[0]!.m.kind !== 'rapid') this.at = undefined
    const out: { m: Travel; pass: number }[] = []
    const planned = input.operation.side !== undefined
    let on = false
    for (let i = 0; i < moves.length;) {
      const { m, pass } = moves[i]!
      if (m.kind === 'line' || m.kind === 'arc') {
        this.fed(m)
        out.push(moves[i]!)
        i++
        continue
      }
      let j = i
      while (j < moves.length && moves[j]!.m.kind === 'rapid') j++
      const next = moves[j]
      this.flush()
      const down = moves[j - 1]!.m as RapidMove
      if (next === undefined) {
        // the retract that ends it: the next toolpath may go on from before it
        const up = moves.slice(i, j)
        pushAll(out, up)
        const { at } = this
        if (at === undefined || up.some((r) => dist([r.m.to[0], r.m.to[1]], [at[0], at[1]]) > 1e-6))
          this.at = undefined
        i = j
        continue
      }
      if (next.m.kind !== 'line') pushAll(out, moves.slice(i, j))
      else {
        // (side passes' own returns are planned already, DF1151)
        const link = planned ? undefined : this.link(down, next.m, input)
        if (link !== undefined) {
          on ||= i === 0
          out.push(...link.map((k) => ({ m: k, pass: i === 0 ? pass : next.pass })))
        } else {
          pushAll(out, moves.slice(i, j))
          // (beside the stock of a trusted setup it goes down at rapid anyway, DF1157)
          const beside = input.trustSetup === true && !this.inStock(down.to)
          const lower = planned || beside ? undefined : this.lower(down, next.m)
          if (lower !== undefined) out.push({ m: lower, pass: next.pass })
        }
      }
      // (what is fed from here on starts where the rapids or the link ended, not where they began)
      this.at = out.at(-1)!.m.to
      i = j
    }
    this.flush()
    if (this.cleared.trap !== undefined) return Err(this.cleared.trap)
    const passes = tp.passes.map((p, k) => ({
      ...p,
      moves: out.filter((o) => o.pass === k).map((o) => o.m),
    }))
    return Ok({ tp: { ...tp, passes }, on })
  }

  private fed(m: LineMove | ArcMove): void {
    const from = this.at
    this.at = m.to
    if (from === undefined || Math.abs(from[2] - m.to[2]) > 1e-9) return this.flush()
    const seg = pieceOf(from, m)
    if (seg === undefined) return
    this.run ??= { z: m.to[2], path: [] }
    this.run.path.push(seg)
  }

  private flush(): void {
    const { run } = this
    if (run === undefined) return
    this.run = undefined
    // (the 2D library does not take every small closed path whole)
    const closed = dist(segPoint(run.path[0]!, 0), segPoint(run.path.at(-1)!, 1)) < 1e-3
    const half = closed ? Math.ceil(run.path.length / 2) : run.path.length
    this.cleared.add(run.path.slice(0, half), run.z)
    if (half < run.path.length) this.cleared.add(run.path.slice(half), run.z)
    if (this.level[0]?.z !== run.z) this.level = []
    this.level.push(run)
  }

  /** The way to where the rapids end over cut ground, `next` its fed move straight down. */
  private link(down: RapidMove, next: LineMove, input: RegionPocketInput): Travel[] | undefined {
    const { at } = this
    if (at === undefined) return undefined
    const h = at[2] + LINK_LIFT
    const start: Vec2 = [down.to[0], down.to[1]]
    // down from the link: at rapid as far as the rapids went, else the entry as it was, shorter
    const low = down.to[2] < h
    if (!low && (next.to[2] > h || dist([next.to[0], next.to[1]], start) > 1e-6)) return undefined
    const here: Vec2 = [at[0], at[1]]
    // no farther than lifting is worth (as DF1151's ways)
    const most = dist(here, start) + 2 * (input.heights.clearanceHeight - at[2])
    const way = this.way(here, start, at[2], most)
    if (way === undefined) return undefined
    const max = input.maxFeedRate
    const feed = Math.max(input.cutting.feedRate, max === undefined ? 0 : Math.min(max[0], max[1]))
    return [
      { kind: 'line', to: [at[0], at[1], h], feed, role: 'link' },
      ...way.map((p) => ({ kind: 'line', to: [p[0], p[1], h], feed, role: 'link' }) as const),
      ...(low ? [down] : []),
    ]
  }

  /**
   * After a lift: on down at rapid where the tool has been in that very column, to `LAST_FED` over
   * how deep; the rest of `next`, its fed move straight down, stays fed.
   */
  private lower(down: RapidMove, next: LineMove): RapidMove | undefined {
    const [x, y, from] = down.to
    if (dist([next.to[0], next.to[1]], [x, y]) > 1e-6) return undefined
    const floor = this.cleared.floors().find(
      (z) =>
        z < from - 1 - LAST_FED &&
        this.proven(
          [
            [x, y],
            [x + 1e-4, y],
          ],
          z,
        ),
    )
    if (floor === undefined) return undefined
    const to = Math.max(floor, next.to[2]) + LAST_FED
    return to < from - 1 ? { kind: 'rapid', to: [x, y, to], role: 'approach' } : undefined
  }

  /**
   * A short proven way from `a` to `b` at `z`, `a` left out: straight, else with one or two bends
   * where the tool ran at that level (round a lead's arc, or over ground cut inside the stock
   * where the straight way would leave it).
   */
  private way(a: Vec2, b: Vec2, z: number, most: number): readonly Vec2[] | undefined {
    if (dist(a, b) < 1e-6) return []
    if (dist(a, b) > most) return undefined
    if (this.proven([a, b], z)) return [b]
    const paths = this.level.filter((l) => Math.abs(l.z - z) < 1e-9).flatMap((l) => l.path)
    const ends = paths.flatMap((s) => [segPoint(s, 0), segPoint(s, 1)])
    const bent = (from: Vec2, left: number): readonly Vec2[] | undefined => {
      const all = [...ends, ...paths.flatMap((s) => [...closest(s, from), ...closest(s, b)])]
      const over = (p: Vec2) => dist(from, p) + dist(p, b)
      for (const p of spaced(all, over, left, MOST_BENDS))
        if (this.proven([from, p, b], z)) return [p, b]
      return undefined
    }
    const one = bent(a, most)
    if (one !== undefined) return one
    for (const p of spaced(ends, (e) => dist(a, e), most, MOST_FIRST)) {
      if (!this.proven([a, p], z)) continue
      const rest = bent(p, most - dist(a, p))
      if (rest !== undefined) return [p, ...rest]
    }
    return undefined
  }

  /** Whether the tool, and with it its holder, was all along `route` at `z` or deeper. */
  private proven(route: readonly Vec2[], z: number): boolean {
    return this.cleared.may(route, z) && this.cleared.proves(route, z, true)
  }
}

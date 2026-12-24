/**
 * The stretches of a chamfer beside a wall that stands nearer to the edge than the bevel is wide
 * (DF1344): the V-bit moves into the hole and deeper on the same cone, until its widest part passes the
 * wall, and cuts the bevel up to the wall's foot. Straight, level stretches that the usual rings leave
 * sharp; everything around is asked with the tip floor.
 * Doc: docs/modes/edge-chamfers.md#up-to-the-wall
 *
 * Pure float64, headless: runs with the toolpath in the compute worker.
 */
import { flankLayer, fluteAboveCone, type Cone } from '../geometry/chamfer-recess'
import { overlap, type Along } from '../geometry/cut-stretches'
import type { FootSegment } from '../geometry/edge-walls'
import type { Vec2 } from '../geometry/model'
import { TipFloor } from '../geometry/tip-floor'
import { LEAST_STRETCH, REACH_TOLERANCE, type ChamferEdges, type EdgeReach } from './edge-reach'
import { clearOfItems, type Held, type HolderPart } from './keep-out'
import type { Seg } from './path'

/** What bounds the V-bit at a wall besides the part. */
export interface AtWall {
  /** The deepest its tip may go below the chamfer's face (mm): the air there and the stickout. */
  readonly depth: number
  /** The shank's radius (mm), where it is wider than the cone. */
  readonly shank?: number
  /** The workholding (face frame), its margin, and the tool with its holder as the check sees it. */
  readonly held?: {
    readonly items: readonly Held[]
    readonly margin: number
    readonly parts: readonly HolderPart[]
  }
}

/** A stretch of the edge cut up to a wall. */
export interface WallStretch {
  /** The run it lies on, and what of it is bevelled up to the wall (the usual ring leaves it sharp). */
  readonly run: number
  readonly cut: Along
  readonly line: number
  /** The way of the tip, the air on its left; from and to beside its ends, clear of the wall. */
  readonly way: Seg
  readonly from: Vec2
  readonly to: Vec2
  /** Tip depths below the edge, the shallowest first; the last cuts the bevel. */
  readonly depths: readonly number[]
}

/** The widest part passes the wall this far off (mm): the mesh stands up to 0.01 mm proud. */
const KEEP = 0.02
/** It comes down and goes up this far off the wall (mm). */
const ASIDE = 1
/** Each level takes at most this much more across the flank (mm), so little stands over the cone. */
const LAYER = 0.5
/** Places are asked this often (mm). */
const STEP = 0.1
/** An end without room beside it is moved in by up to this (mm). */
const TRIM = 3
/** A foot is parallel to the edge, and an edge level, within this (mm). */
const EVEN = 0.01

/** The stretches of `edges` that `reach` leaves sharp and the V-bit cuts from further in the hole. */
export function bevelsAtWalls(
  edges: ChamferEdges,
  reach: EdgeReach,
  op: { readonly width: number; readonly angle: number; readonly onZ: number },
  tool: Cone,
  room: AtWall,
  left: (p: Vec2) => boolean,
): WallStretch[] {
  const { beside } = edges
  const { held } = room
  const t = Math.tan((op.angle * Math.PI) / 360)
  const tip = (tool.tipDiameter ?? 0) / 2
  const R = tool.diameter / 2
  const cone = (R - tip) / t
  const flutes = fluteAboveCone(tool, op.angle)
  const layer = flankLayer(op, tool)
  if (beside === undefined) return []
  const shank =
    room.shank === undefined
      ? undefined
      : new TipFloor(edges.part, { tip: room.shank, radius: room.shank, rise: 1 })
  const done = reach.stretches()
  return edges.runs.flatMap((run, i): WallStretch[] => {
    const line = reach.lineOf(i)
    const feet = beside[i] ?? []
    if (feet.length === 0 || reach.sloped(line)) return []
    let from = 0
    return run.slice(1).flatMap((b, k): WallStretch[] => {
      const a = run[k]!
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      const start = from
      from += l
      if (l < LEAST_STRETCH || Math.abs(b[2] - a[2]) > EVEN) return []
      const along: Vec2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
      const air: Vec2 = [-along[1], along[0]]
      const at = (s: number, offset: number): Vec2 => [
        a[0] + along[0] * s + air[0] * offset,
        a[1] + along[1] * s + air[1] * offset,
      ]
      const sharp = without(
        [0, l],
        done[i]!.map(([x, y]) => [x - start, y - start]),
      )
      return wallsAlong(feet, at(0, 0), along, l, op.width).flatMap(({ d, spans }) => {
        // the widest part passes the wall's foot; above it the flutes pass what the bevel is cut from
        const offset = R - d + KEEP
        const depth = (op.width + offset - tip) / t
        const over = depth - cone
        // from one place the flank reaches the edge itself: the wall is no further off than the cone
        if (offset <= tip || over > flutes + 1e-9) return []
        if (depth + Math.max(0, op.onZ - a[2]) > room.depth + 1e-9) return []
        const free = (p: Vec2): boolean => {
          const z = reach.heightAt(p, line) - depth
          if (Math.abs(z + depth - a[2]) > EVEN) return false
          return (
            reach.floorAt(p) <= z + REACH_TOLERANCE &&
            reach.intoWaste(p, z) <= REACH_TOLERANCE &&
            (held === undefined || clearOfItems(held.items, held.margin, held.parts, p, z)) &&
            (shank === undefined || shank.at(p) <= z + cone + flutes + REACH_TOLERANCE)
          )
        }
        const ok = (s: number): boolean => !left(at(s, 0)) && free(at(s, offset))
        const depths = levelsAt(offset - tip, R - offset, over, t, layer)
        return clearSpans(ok, l).flatMap((span): WallStretch[] => {
          const full = overlap(overlap([span], spans), sharp).filter(
            ([x, y]) => y - x >= LEAST_STRETCH,
          )
          if (full.length === 0) return []
          // on to where the usual ring cuts, before and after the wall
          const more = op.width + LEAST_STRETCH
          let s0 = Math.max(span[0], full[0]![0] - more)
          let s1 = Math.min(span[1], full.at(-1)![1] + more)
          const aside = (s: number, way: 1 | -1): Vec2 | undefined =>
            [at(s, offset + ASIDE), at(s + way * ASIDE, offset + ASIDE)].find((p) =>
              clearWay(free, at(s, offset), p),
            )
          let [p, q] = [aside(s0, 1), aside(s1, -1)]
          const [e0, e1] = [s0 + TRIM, s1 - TRIM]
          while (p === undefined && s0 < e0) p = aside((s0 += STEP), 1)
          while (q === undefined && s1 > e1) q = aside((s1 -= STEP), -1)
          if (p === undefined || q === undefined) return []
          return overlap(full, [[s0, s1]])
            .filter(([x, y]) => y - x >= LEAST_STRETCH)
            .map(([x, y], j, all) => ({
              run: i,
              cut: [start + x, start + y] as const,
              line,
              // one way for all that the usual ring leaves within it
              way: { kind: 'line' as const, from: at(s0, offset), to: at(s1, offset) },
              from: p,
              to: q,
              depths: j === all.length - 1 ? depths : [],
            }))
        })
      })
    })
  })
}

/**
 * The tip depths from one place whose point stands `out` in the air off the edge and whose cone
 * reaches `reach` into the material: first down to the cone's widest part at the face, which takes
 * the triangle under its flank, then `over` deeper. No pass takes more than `layer` (mm² across the
 * edge, what the feeds are made for), nor more than `LAYER` across the flank with the cone full.
 */
function levelsAt(out: number, reach: number, over: number, t: number, layer: number): number[] {
  const passes = (area: number) => Math.max(1, Math.ceil(area / layer - 1e-9))
  const [first, high] = [out / t, reach / t]
  const down = passes((reach * high) / 2)
  const deeper = Math.max(passes(reach * over), Math.ceil((over * t) / LAYER - 1e-9))
  return [
    ...Array.from({ length: down }, (_, i) => first + high * Math.sqrt((i + 1) / down)),
    ...Array.from({ length: deeper }, (_, i) => first + high + (over * (i + 1)) / deeper),
  ]
}

/** The length the stretches add to what is cut (mm). */
export const lengthAtWalls = (all: readonly WallStretch[]): number =>
  all.reduce((n, { cut: [a, b] }) => n + b - a, 0)

/** Per run the stretches `own` with those at walls. */
export const withWalls = (own: readonly (readonly Along[])[], all: readonly WallStretch[]) =>
  own.map((x, i) =>
    [...x, ...all.filter((w) => w.run === i).map((w) => w.cut)]
      .toSorted((a, b) => a[0] - b[0])
      .reduce<Along[]>((out, [a, b]) => {
        const last = out.at(-1)
        if (last !== undefined && a <= last[1] + 1e-6)
          out[out.length - 1] = [last[0], Math.max(last[1], b)]
        else out.push([a, b])
        return out
      }, []),
  )

/** The feet parallel to a straight edge from `p`, by their distance in the material. */
function wallsAlong(
  feet: readonly FootSegment[],
  p: Vec2,
  along: Vec2,
  length: number,
  width: number,
): { readonly d: number; readonly spans: Along[] }[] {
  const out: { d: number; spans: Along[] }[] = []
  for (const w of feet) {
    const [x, y] = w.map(([u, v]) => {
      const q = [u - p[0], v - p[1]] as const
      return [q[0] * along[0] + q[1] * along[1], q[0] * along[1] - q[1] * along[0]] as const
    }) as [Vec2, Vec2]
    if (Math.abs(x[1] - y[1]) > EVEN) continue
    // the nearer end: the other stands off by no more than `EVEN`
    const d = Math.min(x[1], y[1])
    const span = overlap([[Math.min(x[0], y[0]), Math.max(x[0], y[0])]], [[0, length]])[0]
    if (d <= EVEN || d >= width - EVEN || span === undefined) continue
    const same = out.find((o) => Math.abs(o.d - d) <= EVEN / 2)
    if (same === undefined) out.push({ d, spans: [span] })
    else {
      same.d = Math.min(same.d, d)
      same.spans.push(span)
    }
  }
  return out.map(({ d, spans }) => ({ d, spans: joined(spans) }))
}

/** Stretches in order, those that touch as one. */
const joined = (all: readonly Along[]): Along[] =>
  all
    .toSorted((a, b) => a[0] - b[0])
    .reduce<Along[]>((out, [a, b]) => {
      const last = out.at(-1)
      if (last !== undefined && a <= last[1] + EVEN)
        out[out.length - 1] = [last[0], Math.max(last[1], b)]
      else out.push([a, b])
      return out
    }, [])

/** `whole` less the stretches `cut`, which are in order. */
function without([from, to]: Along, cut: readonly Along[]): Along[] {
  const out: Along[] = []
  let s = from
  for (const [a, b] of cut) {
    if (a > s) out.push([s, Math.min(a, to)])
    s = Math.max(s, b)
  }
  if (s < to) out.push([s, to])
  return out.filter(([a, b]) => b - a > 1e-6)
}

/** Where along `length` it is `ok`: between places that all are. */
function clearSpans(ok: (s: number) => boolean, length: number): Along[] {
  const n = Math.max(1, Math.ceil(length / STEP))
  const out: [number, number][] = []
  let before = ok(0)
  for (let k = 1; k <= n; k++) {
    const now = ok((length * k) / n)
    if (before && now) {
      const [x, y] = [(length * (k - 1)) / n, (length * k) / n]
      const last = out.at(-1)
      if (last !== undefined && last[1] === x) last[1] = y
      else out.push([x, y])
    }
    before = now
  }
  return out
}

/** Whether the tip may go straight from `a` to `b`. */
function clearWay(free: (p: Vec2) => boolean, a: Vec2, b: Vec2): boolean {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP))
  return Array.from({ length: n + 1 }, (_, i) => i / n).every((u) =>
    free([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]),
  )
}

/**
 * Grooves whose walls lean inwards and meet (DF1614): a cove, a V. A body is read in bands between
 * flat floors, and a groove has none, so its walls were told as slants, dents and insets of the
 * walls around it, and one deeper than the middle of its band parted the outline. Here the opening
 * of such a groove is followed down until it closes, and its section says what it is: round (of
 * what radius) or a V (of what angle). The finders then read the body with it filled, as they do
 * a slope (`FilledBody`). Pure apart from the 2D port.
 * Doc: docs/modes/import.md#what-is-left-over-df1614
 */
import { Err, Ok, type AsyncAppResult } from '../../shared/result'
import { chainLength } from '../geometry/2d/measure'
import { regionArea, regionLoops, type Region } from '../geometry/2d/model'
import type { FittedLoop } from './reference-section'
import { silhouetteOf, type Regions } from './reference-voids'

/** Depths below the reading face, in mm. */
export interface Groove {
  /** The face it opens to. */
  readonly side: 'face' | 'opposite'
  /** Its opening, as the reading face sees it. */
  readonly mouth: Region
  /** The opening a little larger, inside the silhouette: fills it without a seam. */
  readonly filler: Region
  readonly from: number
  readonly to: number
  readonly width: number
  readonly length: number
  /** Of a round one. */
  readonly radius?: number
  /** Between the walls of a V, degrees. */
  readonly angle?: number
  /** Its half width at a depth inside it. */
  readonly half: (depth: number) => number
}

/** Below a band's top and above its end, clear of the floors there. */
const EDGE = 0.02
/** How far a wall leans in over a band to count as one that does. */
const LEAN = 0.1
/** Of the way round an opening: material beside it, walls that lean. The open ends are the rest. */
const MOST = 0.75
/** A groove is at least this many times as long as it is wide; a hole's cone is not one. */
const LONG = 1.5
const SEAM = 0.05

/** Width and length of a strip of the region's area and way round; undefined for a round one. */
function stripOf(r: Region): { width: number; length: number } | undefined {
  const half = regionLoops(r).reduce((t, l) => t + chainLength(l), 0) / 2
  const root = half * half - 4 * regionArea(r)
  if (root <= 0) return undefined
  const width = (half - Math.sqrt(root)) / 2
  const length = half - width
  return width > 0 && length >= LONG * width ? { width, length } : undefined
}

type Widths = readonly [
  readonly [number, number],
  readonly [number, number],
  readonly [number, number],
]

/**
 * The radius of a round section, or the angle of a V, and where it closes, from half widths at
 * three distances down; `bottom`: where it is too narrow to see.
 */
export function sectionOf(
  [[z1, w1], [z2, w2], [z3, w3]]: Widths,
  bottom: number,
): { radius?: number; angle?: number; closes?: number } {
  const lean = (w1 - w3) / (z3 - z1)
  const straight = w1 - lean * (z2 - z1)
  if (
    Math.abs(straight - w2) <= 0.02 * w1 + 0.02 &&
    Math.abs(w1 - lean * (bottom - z1)) <= 0.1 * w1
  )
    return { angle: (2 * Math.atan(lean) * 180) / Math.PI, closes: z1 + w1 / lean }
  // a circle whose centre is on the axis, through the first and the last
  const centre = (w1 * w1 + z1 * z1 - w3 * w3 - z3 * z3) / (2 * (z1 - z3))
  const radius = Math.hypot(w1, z1 - centre)
  const round = Math.abs(Math.hypot(w2, z2 - centre) - radius) <= 0.05 * radius
  const closes = centre + radius
  return round && Math.abs(closes - bottom) <= 0.1 * radius ? { radius, closes } : {}
}

/** The half width between: its square is a parabola in the depth for a circle and for a V. */
function halfWidth([[z1, w1], [z2, w2], [z3, w3]]: Widths): (z: number) => number {
  const [a, b, c] = [w1 * w1, w2 * w2, w3 * w3]
  return (z) =>
    Math.sqrt(
      Math.max(
        0,
        (a * (z - z2) * (z - z3)) / ((z1 - z2) * (z1 - z3)) +
          (b * (z - z1) * (z - z3)) / ((z2 - z1) * (z2 - z3)) +
          (c * (z - z1) * (z - z2)) / ((z3 - z1) * (z3 - z2)),
      ),
    )
}

/**
 * The grooves that open to either face. `cuts`: the depths where the body's bands end, `section`:
 * its loops at a depth, both below the reading face; `thickness`: the opposite face's depth.
 */
export async function groovesOf(
  rg: Regions,
  cuts: readonly number[],
  thickness: number,
  section: (depth: number) => AsyncAppResult<readonly FittedLoop[]>,
): AsyncAppResult<Groove[]> {
  const read = new Map<number, Region>()
  const material = async (z: number): AsyncAppResult<Region> => {
    const known = read.get(z)
    if (known !== undefined) return Ok(known)
    const s = await section(z)
    if (s.isErr()) return Err(s.unwrapErr())
    const m = rg.material(s.unwrap())
    read.set(z, m)
    return Ok(m)
  }
  // the body as wide as it is anywhere: a deep groove parts the middle of its band
  for (const [i, a] of cuts.slice(0, -1).entries()) {
    const b = cuts[i + 1]!
    for (const z of b - a <= 4 * EDGE ? [(a + b) / 2] : [a + EDGE, b - EDGE]) {
      const m = await material(z)
      if (m.isErr()) return Err(m.unwrapErr())
    }
  }
  const silhouette = silhouetteOf(
    rg,
    [...read.values()].map((m) => ({ material: m })),
  )
  const voids = new Map<number, Region>()
  const voidAt = async (z: number): AsyncAppResult<Region> => {
    const known = voids.get(z)
    if (known !== undefined) return Ok(known)
    const m = await material(z)
    if (m.isErr()) return m
    const v = rg.real(rg.minus(silhouette, m.unwrap()))
    voids.set(z, v)
    return Ok(v)
  }

  // shares of a rim are read from areas, without taking one region from another it runs along
  /** How much of the way round `mouth` the silhouette goes on. */
  const inBody = (mouth: Region) => {
    const grown = rg.offset(mouth, -LEAN)
    const own = regionArea(mouth)
    return (regionArea(rg.and(grown, silhouette)) - own) / (regionArea(grown) - own)
  }
  /** How much of the way round `open` has material by the depth where `left` is open. */
  const leaning = (open: Region, left: Region) => {
    const inner = rg.offset(open, LEAN)
    const rim = regionArea(open) - regionArea(inner)
    return 1 - (regionArea(left) - regionArea(rg.and(inner, left))) / rim
  }

  const out: Groove[] = []
  for (const side of ['face', 'opposite'] as const) {
    /** A distance down from the side's face, and a depth below the reading face: its own inverse. */
    const depth = (d: number) => (side === 'face' ? d : thickness - d)
    const below = (d: number) => voidAt(depth(d))
    const ends = side === 'face' ? cuts : cuts.map(depth).reverse()
    for (const [i, a] of ends.slice(0, -1).entries()) {
      if (ends[i + 1]! - a <= 4 * EDGE) continue
      const top = await below(a + EDGE)
      if (top.isErr()) return Err(top.unwrapErr())
      for (const piece of top.unwrap().pieces) {
        const mouth: Region = { pieces: [piece] }
        if (piece.holes.length > 0) continue
        const known = (g: Groove) =>
          depth(a + EDGE) > g.from && depth(a + EDGE) < g.to && rg.within(mouth, g.filler)
        if (out.some(known)) continue
        const strip = stripOf(mouth)
        if (strip === undefined || inBody(mouth) < MOST) continue

        // down, as long as the walls lean in, until it closes
        let open = mouth
        let end: number | undefined
        for (let k = i; k + 1 < ends.length; k++) {
          const low = await below(ends[k + 1]! - EDGE)
          if (low.isErr()) return Err(low.unwrapErr())
          const left = rg.real(rg.and(open, low.unwrap()))
          if (leaning(open, left) < MOST) break
          if (left.pieces.length > 0) {
            open = left
            continue
          }
          let [lo, hi] = [ends[k]! + EDGE, ends[k + 1]! - EDGE]
          for (let n = 0; n < 9; n++) {
            const z = (lo + hi) / 2
            const v = await below(z)
            if (v.isErr()) return Err(v.unwrapErr())
            if (rg.real(rg.and(mouth, v.unwrap())).pieces.length > 0) lo = z
            else hi = z
          }
          end = (lo + hi) / 2
          break
        }
        if (end === undefined || end - a <= 4 * EDGE) continue

        const widths: [number, number][] = []
        for (const f of [0, 0.35, 0.7]) {
          const z = a + EDGE + f * (end - a - EDGE)
          const v = await below(z)
          if (v.isErr()) return Err(v.unwrapErr())
          widths.push([z, regionArea(rg.and(mouth, v.unwrap())) / strip.length / 2])
        }
        const three = widths as unknown as Widths
        const half = halfWidth(three)
        const { closes, ...shape } = sectionOf(three, end)
        // the last of a narrow tip belongs to it too
        const foot = Math.min(Math.max(end, closes ?? 0) + EDGE, ends.at(-1)!)
        out.push({
          side,
          mouth,
          filler: rg.and(rg.offset(mouth, -SEAM), silhouette),
          from: Math.min(depth(a), depth(foot)),
          to: Math.max(depth(a), depth(foot)),
          ...strip,
          ...shape,
          half: (z) => half(depth(z)),
        })
      }
    }
  }
  return rg.done(out, 'groovesOf')
}

/** The volume (mm³) of a groove above `depth`, and its area there. */
export function grooveSlab(g: Groove, depth: number): { volume: number; area: number } {
  const area = (z: number) => 2 * g.half(z) * g.length
  const to = Math.min(depth, g.to)
  if (to <= g.from) return { volume: 0, area: 0 }
  const steps = 200
  const h = (to - g.from) / steps
  let volume = 0
  for (let k = 0; k < steps; k++) volume += area(g.from + (k + 0.5) * h) * h
  return { volume, area: depth < g.to ? area(depth) : 0 }
}

/**
 * The tools of a fillet (EB6): where they stand on the round, the walls they would cut (DF679) and
 * how far they are lifted on a sloped face (DF714). A fillet's tool stands upright: on a face that
 * slopes, its shoulder or the ball's side meets the face and the round beside the place it cuts.
 * Lifted so far that it cuts none of the finished part, a ball end mill still follows the round; a
 * corner rounding end mill leaves the lift on it, so it is refused beyond `FILLET_LIFT`.
 * Doc: docs/plans/proposal-edge-finishes.md#toolpaths-and-tools,
 * docs/modes/edge-chamfers.md#a-fillet-on-a-slope-df714
 *
 * Pure, headless; the fit rule (`recess`, tool-fit.ts) and the generator (edge-chamfer.ts) read it.
 */
import {
  runOutOf,
  wallHit,
  wallsOf,
  type ChamferRecess,
  type Cone,
  type FilletRay,
  type ToolStand,
  type WallHit,
} from './chamfer-recess'
import { RAY_STEP } from './fillet-rays'
import type { Vec2 } from './model'
import type { TipProfile } from './tip-floor'

/**
 * EB6: where a ball end mill of radius `rb` stands on a fillet of radius `R`, from the face down:
 * the ball's centre on the round's offset arc (radius ρ = R + rb about the round's centre, R in
 * and R down from the edge), at angles θ_k = k·(π/2)/n from the face to the wall: axis offset
 * ρ·sin θ − R, tip depth ρ·(1 − cos θ). The step is the largest whose scallop on the round is at
 * most `scallop` (two balls ρ apart on the arc meet R + h from the centre:
 * cos(Δθ/2) = (ρ² + (R + h)² − rb²) / (2ρ(R + h))).
 */
export function filletBallStands(R: number, rb: number, scallop: number): ToolStand[] {
  if (!(R > 0) || !(rb > 0)) return []
  const rho = R + rb
  const h = Math.max(1e-6, scallop)
  const cos = (rho * rho + (R + h) ** 2 - rb * rb) / (2 * rho * (R + h))
  const step = 2 * Math.acos(Math.min(1, Math.max(-1, cos)))
  const n = Math.max(1, Math.ceil(Math.PI / 2 / Math.max(step, 1e-6) - 1e-9))
  return Array.from({ length: n }, (_, i) => {
    const theta = (Math.PI / 2) * ((i + 1) / n)
    return { offset: rho * Math.sin(theta) - R, depth: rho * (1 - Math.cos(theta)) }
  })
}

/** EB6: a ball end mill's default scallop on a fillet (mm), the slope finish's. */
export const FILLET_SCALLOP = 0.02

/**
 * DF714: a corner rounding end mill may stand this much higher than on a level face (mm), and so
 * leave as much on the fillet: about what the stock's flatness and the tool's length setting are
 * good for on a small router, so a fillet on such a slope comes out as any other.
 */
export const FILLET_LIFT = 0.1

/** A fillet's tool: its DC, its pilot's Ø (0: none) and what it is. */
export interface FilletTool extends Cone {
  readonly shape: 'ball' | 'rounding' | 'flat'
}

/** How high the tool's surface is above its tip, `d` from its axis (mm). */
function surfaceOf(tool: FilletTool, radius: number): (d: number) => number {
  const R = tool.diameter / 2
  if (tool.shape === 'ball') return (d) => R - Math.sqrt(Math.max(0, R * R - d * d))
  if (tool.shape === 'flat') return () => 0
  const tip = (tool.tipDiameter ?? 0) / 2
  return (d) =>
    d <= tip ? 0 : d >= tip + radius ? radius : Math.sqrt(radius ** 2 - (tip + radius - d) ** 2)
}

/**
 * The wall the tool of a fillet of radius `radius` would go into (DF679): a ball end mill on its
 * rings, else a corner rounding end mill, its pilot on the edge and its round `radius` under its
 * shoulder of DC. On a sloped face (DF714) also the face that a corner rounding end mill would have
 * to be lifted off by more than `FILLET_LIFT`. Undefined: none.
 */
export function filletHit(
  recess: ChamferRecess | undefined,
  radius: number,
  tool: FilletTool,
  scallop: number = FILLET_SCALLOP,
): WallHit | undefined {
  const R = tool.diameter / 2
  const tip = (tool.tipDiameter ?? 0) / 2
  const runOut = runOutOf(tool.diameter, radius)
  if (tool.shape === 'ball')
    return wallHit(
      wallsOf(recess),
      filletBallStands(radius, R, scallop),
      (h) => (h >= R ? R : Math.sqrt(Math.max(0, R * R - (R - h) ** 2))),
      runOut,
    )
  const stand = { offset: tip, depth: radius }
  return (
    // under the shoulder the concave round, from the pilot out
    wallHit(
      wallsOf(recess),
      [stand],
      (h) => (h >= radius ? R : tip + radius - Math.sqrt(Math.max(0, radius ** 2 - h * h))),
      runOut,
    ) ?? (recess?.slope === undefined ? undefined : slopeHit(recess.slope, radius, tool, stand))
  )
}

/** Where the face stands in the way of a tool that has to be lifted too far off it. */
function slopeHit(
  rays: readonly FilletRay[],
  radius: number,
  tool: FilletTool,
  { offset, depth }: ToolStand,
): WallHit | undefined {
  const lift = filletLift(rays, radius, tool)
  let worst = FILLET_LIFT
  let hit: WallHit | undefined
  // every other place does: they are 0.25 mm apart
  for (let i = 0; i < rays.length; i += 2) {
    const r = rays[i]!
    // the axis stands beside another place of the edge, or the ramp has left the material
    if (r.room < offset || r.up >= depth) continue
    const at: Vec2 = [r.at[0] - r.into[0] * offset, r.at[1] - r.into[1] * offset]
    const met = lift(at)
    if (met === undefined || met.z - (r.edge - depth) <= worst) continue
    worst = met.z - (r.edge - depth)
    hit = { reach: tool.diameter / 2 - offset, clearance: met.beyond }
  }
  return hit
}

/** The lowest the tip may stand somewhere, and how far beyond the edge it then touches the part. */
export interface Rest {
  readonly z: number
  readonly beyond: number
}

/** A point of the finished part: its place, height, distance beyond the edge and steepness there. */
export type PartPoint = readonly [x: number, y: number, z: number, beyond: number, steep: number]

/** The points of a ray's face lie this far apart (mm), the round's at this many places. */
const FACE_STEP = 0.25
const ROUND_STEPS = 12
/** Half the way between two rays (mm). */
const HALF_STEP = RAY_STEP / 2
/** The size of the buckets the points are kept in (mm). */
export const KEY_BUCKET = 1

const buckets = new WeakMap<readonly FilletRay[], Map<string, Map<number, PartPoint[]>>>()
export const pointKey = (i: number, j: number): number => i * 0x10000 + j

/** What is cut off an edge, seen across it: how far in it goes, and its height `x` in from an edge at `edge`. */
export interface EdgeCut {
  readonly width: number
  readonly height: (edge: number, x: number) => number
  /** Tells it from others of the same width. */
  readonly name: string
}
const roundCut = (radius: number): EdgeCut => ({
  width: radius,
  height: (edge, x) => edge - radius + Math.sqrt(radius ** 2 - (radius - x) ** 2),
  name: 'round',
})

/**
 * The finished part's points up to `far` beyond the edge, in buckets; made once for an edge, what
 * is cut off it and a distance.
 */
export function partPoints(
  rays: readonly FilletRay[],
  { width, height, name }: EdgeCut,
  far: number,
): ReadonlyMap<number, readonly PartPoint[]> {
  const kind = `${name},${width},${far}`
  let made = buckets.get(rays)
  if (made === undefined) buckets.set(rays, (made = new Map()))
  const known = made.get(kind)
  if (known !== undefined) return known
  const out = new Map<number, PartPoint[]>()
  for (const r of rays) {
    const put = (x: number) => {
      const face = r.face + r.rise * x
      const round = x >= width ? Infinity : height(r.edge, x)
      const p: PartPoint = [
        r.at[0] + r.into[0] * x,
        r.at[1] + r.into[1] * x,
        Math.min(face, round),
        x,
        round < face ? Infinity : r.steep,
      ]
      const key = pointKey(Math.floor(p[0] / KEY_BUCKET), Math.floor(p[1] / KEY_BUCKET))
      const list = out.get(key)
      if (list === undefined) out.set(key, [p])
      else list.push(p)
    }
    const end = Math.min(r.to, far)
    if (end <= r.from) continue
    // a ramp leaves what its climb makes of the round: only the face beyond the round stands there
    const ramp = r.up > 0
    for (let i = 0; !ramp && i <= ROUND_STEPS; i++) {
      const x = width * (1 - Math.cos((Math.PI / 2) * (i / ROUND_STEPS)))
      if (x >= r.from && x <= end) put(x)
    }
    const from = Math.max(width, r.from)
    if (end <= from) continue
    const n = Math.ceil((end - from) / FACE_STEP)
    for (let i = 0; i <= n; i++) put(from + ((end - from) * i) / n)
  }
  made.set(kind, out)
  return out
}

/**
 * The lowest a fillet's tool may stand at a place so that it cuts nothing of the finished part
 * beside the edge (`leave` more than that); undefined where it meets none of it. The rim of a corner
 * rounding end mill's shoulder is what meets a slope first: a point of the face just outside it
 * counts as the place on the rim next to it, as low as the face can be there.
 */
export function filletLift(
  rays: readonly FilletRay[],
  radius: number,
  tool: FilletTool,
  leave = 0,
): (at: Vec2) => Rest | undefined {
  const surface = surfaceOf(tool, radius)
  const R = tool.diameter / 2
  const beyond = tool.shape === 'rounding' ? FACE_STEP : 0
  const reach = R + beyond
  // the axis stands on the edge or in the air beside it, at most as deep in as the round is wide
  const points = partPoints(rays, roundCut(radius), Math.ceil(radius + reach))
  const rim = surface(R)
  return ([x, y]) => {
    let best: Rest | undefined
    for (
      let i = Math.floor((x - reach) / KEY_BUCKET);
      i <= Math.floor((x + reach) / KEY_BUCKET);
      i++
    )
      for (
        let j = Math.floor((y - reach) / KEY_BUCKET);
        j <= Math.floor((y + reach) / KEY_BUCKET);
        j++
      )
        for (const p of points.get(pointKey(i, j)) ?? []) {
          const d = Math.hypot(p[0] - x, p[1] - y)
          if (d >= reach || (d > R && p[4] === Infinity)) continue
          // the part goes on between two rays: as near as it comes there (not at the round, which
          // the ball's side passes)
          const near = p[4] === Infinity ? d : Math.sqrt(Math.max(0, d * d - HALF_STEP ** 2))
          const z = leave + (d <= R ? p[2] - surface(near) : p[2] - p[4] * (d - R) - rim)
          if (best === undefined || z > best.z) best = { z, beyond: p[3] }
        }
    return best
  }
}

/**
 * DF1168: this much of a fillet's tool may stand in the part's mesh, square to its surface (mm): the
 * round and the wall below it end tangent to the tool, where the mesh's own 0.01 mm would lift it by
 * tenths.
 */
const SKIN = 0.012
/** The cones a corner rounding end mill's round is made of: within 0.2 % of its radius. */
const CONES = 12

/** A part of a tool, `lift` above its tip. */
export interface ToolPart {
  readonly profile: TipProfile
  readonly lift: number
}

/**
 * DF1168: a fillet's tool for the tip floor, `SKIN` smaller all round. A ball is one profile. The
 * round of a corner rounding end mill is hollow: the tool is all cones that touch it from outside, its
 * pilot and its shoulder together, and stands as high as the highest of them asks.
 * Doc: docs/modes/edge-chamfers.md#a-fillets-tools
 */
export function filletToolParts(tool: FilletTool, radius: number): ToolPart[] {
  const R = tool.diameter / 2 - SKIN
  const disc = (r: number, lift: number): ToolPart => ({
    profile: { tip: r, radius: r, rise: 1 },
    lift,
  })
  if (tool.shape === 'ball')
    return [{ profile: { tip: 0, radius: R, rise: 1, ball: true }, lift: SKIN }]
  if (tool.shape === 'flat') return [disc(R, SKIN)]
  const rho = radius + SKIN
  // the round's centre, at the height of the tip
  const c = (tool.tipDiameter ?? 0) / 2 + radius
  const cones = Array.from({ length: CONES }, (_, i): ToolPart => {
    const a = ((i + 0.5) / CONES) * (Math.PI / 2)
    const rise = 1 / Math.tan(a)
    const tip = c + (SKIN - rho / Math.sin(a)) / rise
    return tip >= 0
      ? { profile: { tip: Math.min(tip, R), radius: R, rise }, lift: SKIN }
      : { profile: { tip: 0, radius: R, rise }, lift: rho / Math.sin(a) - c * rise }
  })
  return [disc(R, rho), ...(c > rho ? [disc(c - rho, SKIN)] : []), ...cones]
}

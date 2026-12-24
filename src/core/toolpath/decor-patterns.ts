/**
 * PW15 decorative patterns (decorative finishes 2): `spiral` (an Archimedean spiral from a centre,
 * a constant pitch from the scallop, an optional depth wave), `radial` (a sunburst: rays from a
 * centre spaced by angle, the shorter ones dropping out inward), `perlee` (perlage or engine
 * turning: overlapping swirled spots laid in staggered rows) and `flute` (parallel flutes ramped
 * in and out at their ends). Each returns its strokes for `generateDecor` (decorative.ts), which
 * links and enters them; every stroke lies inside the area and no deeper than the max depth.
 * Deterministic from the strategy (the seed only where randomness applies).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw15
 */
import {
  clipPolyline,
  contactRadius,
  dir,
  EPS,
  fadeEnds,
  insideLoops,
  loopsBounds,
  noise,
  rows,
  type Stroke,
} from './decor-geometry'
import type { DecorStrategy } from './decorative'
import type { ToolpathTool, Vec2, Vec3 } from './model'
import { toolProfile } from './tool-profile'
import { pushAll } from '../../shared/long-arrays'

/** A clipped piece shorter than this is left out (mm). */
const MIN_PIECE = 0.3
/** The longest move along a curve or a ramp (mm). */
const SAMPLE = 0.5
/** The largest turn between two points of a spiral (radians). */
const MAX_TURN = Math.PI / 18
/**
 * PW15b spiral: a turn clipped by the area's boundary fades out over this many contact radii (at
 * the max depth), and a clipped piece shorter than `SPIRAL_KEEP` ramps is left out (the corners'
 * short bumpy fragments).
 */
const SPIRAL_FADE = 2
const SPIRAL_KEEP = 3
/** PW15 radial: the fewest rays reaching the hub (the longest ones: 6 to 11). */
const MAIN_RAYS = 6
/** PW15 radial: a ray ramps in over this many contact radii at its inner end. */
const RAY_RAMP = 3

/** The strokes of a PW15 pattern (`spiral`, `radial`, `perlee`, `flute`); none for another. */
export function decorPatternStrokes(
  loops: readonly Vec2[][],
  s: DecorStrategy,
  tool: ToolpathTool,
  surface: number,
  rnd: () => number,
): Stroke[] {
  switch (s.pattern) {
    case 'spiral':
      return spiralStrokes(loops, s, tool, surface, rnd)
    case 'radial':
      return radialStrokes(loops, s, tool, surface, rnd)
    case 'perlee':
      return perleeStrokes(loops, s, tool, surface)
    case 'flute':
      return fluteStrokes(loops, s, surface)
    default:
      return []
  }
}

/** The pattern's centre (the area's bounds' middle and the offset) and its farthest reach. */
export function patternCentre(
  loops: readonly Vec2[][],
  s: Pick<DecorStrategy, 'centreX' | 'centreY'>,
): { c: Vec2; reach: number } {
  const [x0, y0, x1, y1] = loopsBounds(loops)
  const c: Vec2 = [(x0 + x1) / 2 + (s.centreX ?? 0), (y0 + y1) / 2 + (s.centreY ?? 0)]
  let reach = 0
  for (const l of loops)
    for (const q of l) reach = Math.max(reach, Math.hypot(q[0] - c[0], q[1] - c[1]))
  return { c, reach }
}

/**
 * The spiral (a record's groove, a "spun" finish): r = pitch · θ / 2π from the centre out past
 * the area's farthest point, one continuous cut clipped to the area. Its depth: with `waves`, a
 * cosine of `waves` lobes per turn between the min and max depth (the lobes line up turn after
 * turn: a rosette); without, the raster's seeded jitter along its length (none at a 100 % min).
 * PW15b: where the boundary cuts a turn, its depth fades to the surface over `SPIRAL_FADE`
 * contact radii (a tapered end, as a ray's start), and pieces shorter than `SPIRAL_KEEP` fades
 * (the corners' scraps) are left out: a clean edge.
 */
function spiralStrokes(
  loops: readonly Vec2[][],
  s: DecorStrategy,
  tool: ToolpathTool,
  surface: number,
  rnd: () => number,
): Stroke[] {
  const { c, reach } = patternCentre(loops, s)
  const a = s.pitch / (2 * Math.PI)
  const end = reach + s.pitch
  const min = s.depthMax * s.depthMin
  const waves = Math.max(0, Math.round(s.waves ?? 0))
  const jitter = noise(rnd, min, s.depthMax, 4 * s.pitch)
  const turnStep = waves > 0 ? Math.min(MAX_TURN, (2 * Math.PI) / (waves * 16)) : MAX_TURN
  const pts: Vec3[] = []
  let theta = 0
  let arc = 0
  let last: Vec2 | undefined
  const phase = ((s.angle ?? 0) * Math.PI) / 180
  for (;;) {
    const r = a * theta
    const q: Vec2 = [c[0] + r * Math.cos(theta + phase), c[1] + r * Math.sin(theta + phase)]
    if (last !== undefined) arc += Math.hypot(q[0] - last[0], q[1] - last[1])
    last = q
    const depth =
      waves > 0 ? min + (s.depthMax - min) * (0.5 + 0.5 * Math.cos(waves * theta)) : jitter(arc)
    pts.push([q[0], q[1], surface - depth])
    if (r >= end) break
    theta += Math.min(turnStep, SAMPLE / Math.max(r, SAMPLE))
  }
  const ramp = SPIRAL_FADE * contactRadius(tool, s.depthMax)
  const start = pts[0]!
  const same = (q: Vec3) => Math.hypot(q[0] - start[0], q[1] - start[1]) < 1e-9
  // every end but the spiral's own start (its centre) is where the boundary cut it
  return clipPolyline(loops, pts, Math.max(MIN_PIECE, SPIRAL_KEEP * ramp)).map((piece) =>
    fadeEnds(piece, ramp, surface, { start: !same(piece[0]!), end: true }),
  )
}

/** The number of trailing zero bits of `i` (> 0). */
const trailingZeros = (i: number): number => {
  let n = 0
  while ((i & 1) === 0 && n < 30) {
    i >>= 1
    n++
  }
  return n
}

/**
 * The radial (sunburst) layout: `count` rays by angle so they are `pitch` apart at the area's
 * farthest point (the rim), the first at `angle`; inward the rays drop out by halves (the odd
 * ones start at half the reach, every other of the rest at a quarter, …) so neighbouring rays are
 * never closer than half the pitch, and the longest (6 to 11 of them) start at the hub. Per ray
 * its angle (degrees) and start radius.
 */
export function radialRays(
  reach: number,
  s: Pick<DecorStrategy, 'pitch' | 'angle' | 'hub'>,
): { angle: number; start: number }[] {
  const n0 = Math.max(MAIN_RAYS, Math.ceil((2 * Math.PI * reach) / s.pitch - EPS))
  const levels = Math.max(0, Math.floor(Math.log2(n0 / MAIN_RAYS)))
  const count = Math.ceil(n0 / 2 ** levels) * 2 ** levels
  const hub = Math.max(0, s.hub ?? 0)
  const out: { angle: number; start: number }[] = []
  for (let i = 0; i < count; i++) {
    const level = i === 0 ? levels : Math.min(levels, trailingZeros(i))
    const start = level >= levels ? hub : Math.max(hub, reach / 2 ** (level + 1))
    out.push({ angle: s.angle + (360 * i) / count, start })
  }
  return out
}

/**
 * Radial strokes: each ray from its start radius out past the rim, ramped in from the surface
 * over `RAY_RAMP` contact radii (a tapered start, no crater), its depth from the seeded sequence
 * between the min and max depth (one per ray); the rays visited by angle, in and out in turn
 * (short links at the rim and near the centre).
 */
function radialStrokes(
  loops: readonly Vec2[][],
  s: DecorStrategy,
  tool: ToolpathTool,
  surface: number,
  rnd: () => number,
): Stroke[] {
  const { c, reach } = patternCentre(loops, s)
  const min = s.depthMax * s.depthMin
  const out: Stroke[] = []
  radialRays(reach, s).forEach(({ angle, start }, k) => {
    const depth = min + (s.depthMax - min) * rnd()
    const u = dir(angle)
    const end = reach + s.pitch
    const ramp = Math.min(RAY_RAMP * contactRadius(tool, depth), (end - start) / 2)
    const pts: Vec3[] = []
    const at = (r: number, d: number): Vec3 => [c[0] + u[0] * r, c[1] + u[1] * r, surface - d]
    const n = Math.max(2, Math.ceil(ramp / (SAMPLE / 2)))
    for (let i = 0; i <= n; i++) {
      const f = i / n
      pts.push(at(start + ramp * f, (depth * (1 - Math.cos(f * Math.PI))) / 2))
    }
    pts.push(at(end, depth))
    const pieces = clipPolyline(loops, pts, MIN_PIECE)
    if (k % 2 === 0) pushAll(out, pieces)
    else for (const p of [...pieces].reverse()) out.push([...p].reverse())
  })
  return out
}

/**
 * Perlée (perlage, engine turning): spots `spot` Ø, `pitch` apart along rows at `angle`, the rows
 * `pitch` apart and every other shifted half a pitch (a staggered grid, each spot overlapping its
 * neighbours). Each spot is one swirl at the max depth: down at its centre, an Archimedean spiral
 * out (a flat end half its Ø a turn, another tool its contact radius), closed by a full circle
 * at the rim, so its last
 * marks run round its centre. The spots are cut row after row, each row the same way (as perlage
 * is laid): every spot's marks lie over the one before it alike, the fish-scale look (the
 * relief's sheen shows it; the depth is the same everywhere). Spots crossing the boundary are cut
 * up to it.
 */
function perleeStrokes(
  loops: readonly Vec2[][],
  s: DecorStrategy,
  tool: ToolpathTool,
  surface: number,
): Stroke[] {
  const spot = s.spot ?? 2 * tool.diameter
  const rho = contactRadius(tool, s.depthMax)
  // the tool's centre orbits so its edge (where it cuts at the spot's depth) draws the spot's rim
  const orbit = s.spotMotion === 'touch' ? 0 : Math.max(0, spot / 2 - rho)
  // the swirl clears the spot inside the last circle: a flat end at half its Ø a turn (the circle
  // alone clears an orbit within its radius); PW15b: another tool at its contact radius a turn, a
  // light swirl (a scallop of about a quarter of the depth, not a tenth's close grooves), and an
  // orbit within that radius (the default spot) is a plunge at the centre and the circle: one
  // dimple with its ring of marks
  const flat = toolProfile(tool).flat
  const cut = rho
  const swirl = Math.max(0.05, flat ? tool.diameter / 2 : rho)
  const u = dir(s.angle)
  const n: Vec2 = [-u[1], u[0]]
  let ulo = Infinity
  let uhi = -Infinity
  let nlo = Infinity
  let nhi = -Infinity
  for (const l of loops)
    for (const q of l) {
      const a = q[0] * u[0] + q[1] * u[1]
      const b = q[0] * n[0] + q[1] * n[1]
      ulo = Math.min(ulo, a)
      uhi = Math.max(uhi, a)
      nlo = Math.min(nlo, b)
      nhi = Math.max(nhi, b)
    }
  if (!(uhi > ulo) || !(nhi > nlo)) return []
  const pitch = s.pitch
  // spot centres on a grid anchored to the area's middle, out to where a spot still reaches in
  const reach = orbit + pitch / 2
  const nMid = (nlo + nhi) / 2
  const uMid = (ulo + uhi) / 2
  const k0 = Math.floor((nlo - reach - nMid) / pitch)
  const k1 = Math.ceil((nhi + reach - nMid) / pitch)
  const out: Stroke[] = []
  for (let k = k0; k <= k1; k++) {
    const off = nMid + k * pitch
    const shift = Math.abs(k) % 2 === 1 ? pitch / 2 : 0
    const j0 = Math.floor((ulo - reach - uMid - shift) / pitch)
    const j1 = Math.ceil((uhi + reach - uMid - shift) / pitch)
    for (let j = j0; j <= j1; j++) {
      const along = uMid + shift + j * pitch
      const c: Vec2 = [u[0] * along + n[0] * off, u[1] * along + n[1] * off]
      // DF1359: a spot no wider than the tool's cut is one plunge: a print, no swirl to clip
      if (orbit < EPS) {
        if (insideLoops(loops, c)) out.push([[c[0], c[1], surface - s.depthMax]])
        continue
      }
      out.push(
        ...clipPolyline(loops, swirlSpot(c, orbit, swirl, cut, s.depthMax, surface), MIN_PIECE),
      )
    }
  }
  return out
}

/**
 * One perlée spot's swirl around `c` at `depth`: from the centre out along r = swirl · θ / 2π to
 * `orbit`, then one full turn at `orbit` (its marks concentric about the spot's centre). When the
 * turn at `orbit` alone clears the spot (`orbit` within `cut`, the tool's cutting radius at the
 * depth), straight out to it instead of the spiral.
 */
export function swirlSpot(
  c: Vec2,
  orbit: number,
  swirl: number,
  cut: number,
  depth: number,
  surface: number,
): Vec3[] {
  const z = surface - depth
  const pts: Vec3[] = [[c[0], c[1], z]]
  if (orbit < EPS) return [pts[0]!, [c[0], c[1], z]]
  const a = swirl / (2 * Math.PI)
  const total = orbit <= cut + EPS ? 0 : orbit / a
  let theta = 0
  if (total === 0) pts.push([c[0] + orbit, c[1], z])
  while (theta < total) {
    theta = Math.min(total, theta + Math.min(MAX_TURN, SAMPLE / Math.max(a * theta, SAMPLE)))
    const r = a * theta
    pts.push([c[0] + r * Math.cos(theta), c[1] + r * Math.sin(theta), z])
  }
  const turns = Math.max(12, Math.ceil((2 * Math.PI * orbit) / SAMPLE))
  for (let i = 1; i <= turns; i++) {
    const t = theta + (2 * Math.PI * i) / turns
    pts.push([c[0] + orbit * Math.cos(t), c[1] + orbit * Math.sin(t), z])
  }
  return pts
}

/**
 * Fluting: parallel flutes `pitch` apart at `angle` across the area (centred, as a raster's rows),
 * each at the max depth, ramped in from the surface over `ramp` at both ends (a cosine: the
 * flute's ends taper like a column's), the rows cut in a zigzag. A flute shorter than two ramps
 * reaches only the depth its length allows.
 */
function fluteStrokes(loops: readonly Vec2[][], s: DecorStrategy, surface: number): Stroke[] {
  const out: Stroke[] = []
  const ramp = Math.max(0, s.ramp ?? 0)
  rows(loops, s.angle, s.pitch).forEach((spans, k) => {
    const ordered = k % 2 === 0 ? spans : [...spans].reverse().map(([a, b]): [Vec2, Vec2] => [b, a])
    for (const [a, b] of ordered) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (len < MIN_PIECE) continue
      const at = (t: number, d: number): Vec3 => [
        a[0] + ((b[0] - a[0]) * t) / len,
        a[1] + ((b[1] - a[1]) * t) / len,
        surface - d,
      ]
      const r = Math.min(ramp, len / 2)
      const depthAt = (t: number) => {
        const e = Math.min(t, len - t)
        return r < EPS || e >= r ? s.depthMax : (s.depthMax * (1 - Math.cos((e / r) * Math.PI))) / 2
      }
      // along the flute: the ramp in, the flat middle (one move), the ramp out
      const n = r < EPS ? 1 : Math.max(2, Math.ceil(r / (SAMPLE / 2)))
      const ts: number[] = [0]
      if (r >= EPS) for (let i = 1; i <= n; i++) ts.push((r * i) / n)
      for (let i = n; i >= 0; i--) {
        const t = len - (r * i) / n
        if (t > ts.at(-1)! + EPS) ts.push(t)
      }
      if (ts.at(-1)! < len - EPS) ts.push(len)
      out.push(ts.map((t) => at(t, depthAt(t))))
    }
  })
  return out
}

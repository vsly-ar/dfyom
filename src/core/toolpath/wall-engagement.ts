/**
 * Engagement-based feed of a pocket's walls pass (hardening DF241): the finishing ring's radial
 * engagement angle along the path, from the gap between the tool centre and the region the
 * roughing's tool centre swept and the path's concave curvature, and the feed that keeps the
 * chip at the straight wall's planned chip where the engagement rises (inside corners, the extra
 * material a rounded last roughing ring leaves there, sharp turns).
 * Doc: docs/architecture/feeds-speeds.md#wall-corner-engagement-hardening-df241
 */
import type { Vec2 } from '../geometry/model'
import { tangentAt, tangentEnd } from './leads'
import { concaveArcFeed, segLength, segPoint, segSlice, type Seg } from './path'

/** Sample spacing along the ring (mm), at most a quarter of the tool radius. */
export const ENGAGEMENT_SAMPLE = 0.25
/** Engagements within this of the wall's (rad, 0.5°) count as the wall's: the feed stays. */
export const ENGAGEMENT_TOLERANCE = (0.5 * Math.PI) / 180
/** Feed factors are rounded down to multiples of this, so runs of equal feed merge. */
export const ENGAGEMENT_FACTOR_STEP = 0.05
const MIN_TURN = 1e-4

/**
 * Radial engagement angle (rad, 0..π) of a tool of radius `R` whose centre is `gap` from the
 * swept region's boundary (the material's previous surface lies `R − gap` from the centre), on
 * a straight path (`concaveRadius` Infinity) or on an arc of tool-centre radius r with the
 * material outside it: the previous surface then lies on the circle of radius ρ = r + R − gap
 * about the arc's centre, and the leading edge meets it at θ from the wall normal with
 * cos θ = (ρ² − r² − R²) / (2 r R). Straight: cos θ = 1 − gap / R.
 */
export function engagementAngle(gap: number, R: number, concaveRadius = Infinity): number {
  if (!(gap > 0) || !(R > 0)) return 0
  const r = concaveRadius
  const c =
    Number.isFinite(r) && r > 1e-9
      ? ((r + R - gap) ** 2 - r * r - R * R) / (2 * r * R)
      : 1 - gap / R
  return Math.acos(Math.max(-1, Math.min(1, c)))
}

/**
 * Feed factor (0..1] at engagement φ for a wall planned at φw: the chip at the edge is
 * `fz · sin φ` up to 90°, so `sin φw / sin min(φ, 90°)` keeps the wall's chip; 1 at or below φw.
 */
export function engagementFactor(phi: number, wallPhi: number): number {
  if (!(phi > wallPhi + ENGAGEMENT_TOLERANCE)) return 1
  const k = Math.sin(Math.min(wallPhi, Math.PI / 2)) / Math.sin(Math.min(phi, Math.PI / 2))
  // a chip at most one step thicker than the wall's is the wall's
  if (k > 1 - ENGAGEMENT_FACTOR_STEP) return 1
  const q = Math.floor(k / ENGAGEMENT_FACTOR_STEP + 1e-9) * ENGAGEMENT_FACTOR_STEP
  return Math.min(1, Math.max(ENGAGEMENT_FACTOR_STEP, q))
}

export interface WallEngagement {
  /** Tool radius (mm). */
  readonly radius: number
  /** The finishing allowance: the straight wall's gap (mm). */
  readonly allowance: number
  /** Distance from a tool-centre point of the ring to the roughing's swept tool-centre region. */
  readonly gap: (p: Vec2) => number
  /** The material lies left of the travel (conventional) or right (climb). */
  readonly materialLeft: boolean
}

/** A piece of the ring with its feed factor. */
export interface EngagedPiece {
  readonly seg: Seg
  readonly factor: number
  /** Largest engagement angle on the piece (rad), for reports and tests. */
  readonly angle: number
}

/** Whether an arc turns away from the material (its centre on the side opposite the material). */
const concave = (s: Seg, materialLeft: boolean): boolean =>
  s.kind === 'arc' && s.sweep > 0 !== materialLeft

/**
 * The closed ring split where its feed factor changes. Each sample's engagement comes from the
 * gap there and the curvature (concave arcs; a sharp concave turn adds its angle); a sample's
 * engagement reaches back `R · sin φ` along the path (the leading edge meets the corner's
 * material that far ahead of the centre), wrapping round the ring. A ring whose every factor is 1
 * comes back as its own segments.
 */
export function engagedPieces(ring: readonly Seg[], e: WallEngagement): EngagedPiece[] {
  const R = e.radius
  const wallPhi = engagementAngle(e.allowance, R)
  interface Sample {
    readonly seg: number
    readonly u: number
    readonly s: number
    phi: number
  }
  const samples: Sample[] = []
  const lengths = ring.map(segLength)
  const total = lengths.reduce((a, b) => a + b, 0)
  if (!(total > 0) || !(R > 0)) return ring.map((seg) => ({ seg, factor: 1, angle: wallPhi }))
  const h = Math.min(ENGAGEMENT_SAMPLE, R / 4)
  let s0 = 0
  for (const [i, seg] of ring.entries()) {
    const n = Math.max(1, Math.ceil(lengths[i]! / h))
    const r = concave(seg, e.materialLeft) && seg.kind === 'arc' ? seg.radius : Infinity
    for (let j = 0; j <= n; j++) {
      const u = j / n
      const phi = engagementAngle(e.gap(segPoint(seg, u)), R, r)
      samples.push({ seg: i, u, s: s0 + u * lengths[i]!, phi })
    }
    // a sharp turn into the next piece: the tool swings by the turn angle on the material
    const next = ring[(i + 1) % ring.length]!
    const a = tangentEnd(seg)
    const b = tangentAt(next)
    const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])
    if (Math.abs(turn) > MIN_TURN && turn > 0 !== e.materialLeft) {
      const last = samples.at(-1)!
      last.phi = Math.min(Math.PI, last.phi + Math.abs(turn))
    }
    s0 += lengths[i]!
  }
  // the engagement each sample sees: the largest of the samples up to R · sin φ ahead of it
  const seen = samples.map((x) => x.phi)
  for (const x of samples) {
    if (!(x.phi > wallPhi + ENGAGEMENT_TOLERANCE)) continue
    const reach = R * Math.sin(Math.min(x.phi, Math.PI / 2))
    for (const [k, y] of samples.entries()) {
      let d = x.s - y.s
      if (d < 0) d += total
      if (d <= reach + 1e-9 && seen[k]! < x.phi) seen[k] = x.phi
    }
  }
  const out: EngagedPiece[] = []
  for (const [i, seg] of ring.entries()) {
    const own = samples.flatMap((x, k) => (x.seg === i ? [{ u: x.u, phi: seen[k]! }] : []))
    // a piece between two samples takes the larger engagement of its ends
    let u0 = 0
    let k0 = engagementFactor(Math.max(own[0]!.phi, own[1]?.phi ?? 0), wallPhi)
    let a0 = Math.max(own[0]!.phi, own[1]?.phi ?? 0)
    for (let j = 1; j < own.length - 1; j++) {
      const phi = Math.max(own[j]!.phi, own[j + 1]!.phi)
      const k = engagementFactor(phi, wallPhi)
      if (k !== k0) {
        out.push({ seg: segSlice(seg, u0, own[j]!.u), factor: k0, angle: a0 })
        u0 = own[j]!.u
        k0 = k
        a0 = phi
      } else a0 = Math.max(a0, phi)
    }
    out.push({ seg: u0 === 0 ? seg : segSlice(seg, u0, 1), factor: k0, angle: a0 })
  }
  return out
}

/**
 * The tool-centre feed of a walls-pass piece: the wall feed × its factor, then the concave-arc
 * rule (DF220 A3) with its plunge-rate floor scaled by the same factor (the floor stands for the
 * end face's cut at the wall's engagement). Factor 1 gives exactly the A3 feed.
 */
export function pieceFeed(
  p: EngagedPiece,
  feed: number,
  plungeRate: number,
  diameter: number,
  materialLeft: boolean,
): number {
  return concaveArcFeed(p.seg, materialLeft, feed * p.factor, {
    diameter,
    floor: plungeRate * p.factor,
  })
}

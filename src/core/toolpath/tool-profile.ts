/**
 * The tool's lower surface: the one definition every stock model, check and test oracle reads
 * (stock model SM-3, docs/architecture/stock-model.md#primitives). Flat, bull nose, ball, a
 * drill's point, a chamfer mill's cone over its tip diameter, a tapered ball's ball under its cone,
 * a corner rounding end mill's concave round over its pilot (EB6), a brush's ferrule over its free
 * bristles, which bend and take nothing off (docs/modes/surface-finish.md#brushed).
 * Pure, headless.
 */
import type { ToolpathTool } from './model'

/** The lower surface of a tool above its tip at radial distance ρ ≤ `radius`. */
export interface ToolProfile {
  /** Cutting radius (mm): DC/2, or a tapered ball's radius at its flute length. */
  readonly radius: number
  /** A flat end: the surface is 0 everywhere under the tool. */
  readonly flat: boolean
  /** Height above the tip at ρ (mm); meaningful for ρ ≤ `radius` only (`reachSurface` bounds it). */
  readonly surface: (rho: number) => number
}

/** Slack of the radius test of `reachSurface` (mm): float noise only. */
const RADIUS_SLACK = 1e-12

/** The tool's profile, its constants taken once (no `Math.tan` per cell). */
export function toolProfile(tool: ToolpathTool): ToolProfile {
  if (tool.type === 'taperedBallEndMill') return { ...taperedBallProfile(tool), flat: false }
  const R = tool.diameter / 2
  if (tool.type === 'chamferMill') {
    // a cone of the included angle above a flat tip of `tipDiameter` (v0.4 T1)
    const tip = (tool.tipDiameter ?? 0) / 2
    const tan = Math.tan(((tool.angle ?? 90) * Math.PI) / 360)
    return { radius: R, flat: false, surface: (rho) => (rho <= tip ? 0 : (rho - tip) / tan) }
  }
  if (tool.type === 'cornerRoundingMill') {
    // EB6: a flat pilot of `tipDiameter`, the concave quarter round of `roundRadius` from its
    // edge up and out (vertical at the pilot, horizontal at the top), then the flat shoulder
    const tip = (tool.tipDiameter ?? 0) / 2
    const r = tool.roundRadius ?? 0
    return {
      radius: R,
      flat: false,
      surface: (rho) => {
        if (rho <= tip) return 0
        const d = rho - tip - r
        return d >= 0 ? r : Math.sqrt(Math.max(0, r * r - d * d))
      },
    }
  }
  // bristles bend: what is solid begins at the ferrule
  if (tool.type === 'brush') return { radius: R, flat: false, surface: () => tool.fluteLength }
  if (tool.type === 'drill') {
    const half = ((tool.pointAngle ?? 180) * Math.PI) / 360
    if (half >= Math.PI / 2 - 1e-12) return { radius: R, flat: true, surface: () => 0 }
    const tan = Math.tan(half)
    return { radius: R, flat: false, surface: (rho) => rho / tan }
  }
  const re = Math.min(tool.cornerRadius, R)
  if (re <= 0) return { radius: R, flat: true, surface: () => 0 }
  const flat = R - re
  return {
    radius: R,
    flat: false,
    surface: (rho) => {
      if (rho <= flat) return 0
      const d = Math.min(re, rho - flat)
      return re - Math.sqrt(re * re - d * d)
    },
  }
}

/**
 * The profile's surface with +∞ beyond its radius (+ float slack): for callers that ask at any
 * distance from the tool's axis (the conservative field, the material check's probe, the oracles).
 */
export function reachSurface(p: ToolProfile): (rho: number) => number {
  const reach = p.radius + RADIUS_SLACK
  const surface = p.surface
  return (rho) => (rho > reach ? Infinity : surface(rho))
}

/**
 * A tapered ball end mill's lower surface (docs/modes/tapered-ball-nose.md#the-tool): a ball of
 * radius r under a cone of θ per side, tangent to it, up to min(h_D, LCF); `radius` is the cutting
 * radius there (DC/2, or the cone's radius at the flute length when the flutes end first).
 */
function taperedBallProfile(tool: ToolpathTool): {
  readonly radius: number
  readonly surface: (rho: number) => number
} {
  const R = tool.diameter / 2
  const r = Math.min((tool.tipDiameter ?? 0) / 2, R)
  const theta = ((tool.taperAngle ?? 0) * Math.PI) / 180
  const tan = Math.tan(theta)
  const rc = r * Math.cos(theta)
  const ht = r * (1 - Math.sin(theta))
  const lcf = tool.fluteLength
  // the cutting radius at the flute length, capped at DC/2
  const atFlutes =
    lcf >= ht ? rc + (lcf - ht) * tan : Math.sqrt(Math.max(0, r * r - (r - Math.max(0, lcf)) ** 2))
  return {
    radius: Math.min(R, atFlutes),
    surface: (rho) =>
      rho <= rc || tan <= 0
        ? r - Math.sqrt(Math.max(0, r * r - Math.min(rho, r) ** 2))
        : ht + (rho - rc) / tan,
  }
}

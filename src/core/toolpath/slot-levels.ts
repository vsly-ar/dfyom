/**
 * A V-bit's rings in a groove that is still solid, in levels (DF1338): no pass removes more in
 * cross-section than a limit, or goes deeper at once than a stepdown.
 * Doc: docs/architecture/feeds-speeds.md#a-chamfer-in-a-solid-slot-hardening-df1338
 */
import type { EdgeChamferRing } from './edge-chamfer'

/** What bounds a pass: the most it removes (mm²), or an entered stepdown (mm). */
export type SlotLimit = { readonly area: number } | { readonly stepdown: number }

/** The tool as its cross-section reads it. */
export interface SlotCone {
  readonly diameter: number
  readonly tipDiameter?: number
  readonly angle: number
}

/** Places across the tool at which a pass's cross-section is read. */
const PLACES = 2000
/** A pass over the limit by less than this share is one pass (reading errors). */
const SLACK = 1e-3

/** What the rings before have removed: the depth below the face, by place across the edge (mm). */
class Section {
  private readonly rings: EdgeChamferRing[] = []
  private readonly tip: number
  private readonly slope: number

  constructor(private readonly tool: SlotCone) {
    this.tip = (tool.tipDiameter ?? 0) / 2
    this.slope = Math.tan((tool.angle * Math.PI) / 360)
  }

  private under(ring: EdgeChamferRing, x: number): number {
    const d = Math.abs(x - ring.offset)
    if (d > this.tool.diameter / 2) return 0
    return Math.max(0, ring.depth - Math.max(0, d - this.tip) / this.slope)
  }

  /** What `ring` removes of what stands (mm²). */
  area(ring: EdgeChamferRing): number {
    const reach = Math.min(this.tool.diameter / 2, this.tip + ring.depth * this.slope)
    const step = (2 * reach) / PLACES
    let sum = 0
    for (let i = 0; i < PLACES; i++) {
      const x = ring.offset - reach + (i + 0.5) * step
      const gone = this.rings.reduce((m, r) => Math.max(m, this.under(r, x)), 0)
      sum += Math.max(0, this.under(ring, x) - gone) * step
    }
    return sum
  }

  cut(ring: EdgeChamferRing): void {
    this.rings.push(ring)
  }
}

/** The most one of `levels`' rings removes in solid material (mm²). */
export function slotLoad(levels: readonly (readonly EdgeChamferRing[])[], tool: SlotCone): number {
  const section = new Section(tool)
  let most = 0
  for (const ring of levels.flat()) {
    most = Math.max(most, section.area(ring))
    section.cut(ring)
  }
  return most
}

/**
 * `levels` with the rings over the limit led down in levels at their own place across the edge, of
 * equal area (a limit by area) or equal depth (a stepdown). Rings within it stay as they are.
 */
export function slotLevels(
  levels: readonly (readonly EdgeChamferRing[])[],
  tool: SlotCone,
  limit: SlotLimit,
): EdgeChamferRing[][] {
  const section = new Section(tool)
  const out: EdgeChamferRing[][] = []
  let floor = 0
  for (const level of levels) {
    const kept: EdgeChamferRing[] = []
    for (const ring of level) {
      const at = (depth: number): EdgeChamferRing => ({ offset: ring.offset, depth, bevel: false })
      const all = section.area(ring)
      // where the ring's place is first cut from: the level before
      const from = section.area(at(floor)) < 1e-9 ? floor : 0
      const n =
        'area' in limit
          ? Math.ceil(all / (limit.area * (1 + SLACK)))
          : Math.ceil((ring.depth - from) / limit.stepdown - 1e-9)
      for (let i = 1; i < n; i++)
        out.push([
          at(
            'area' in limit
              ? depthOf(section, at, (all * i) / n, ring.depth)
              : from + ((ring.depth - from) * i) / n,
          ),
        ])
      section.cut(ring)
      kept.push(ring)
    }
    out.push(kept)
    floor = Math.max(floor, ...level.map((r) => r.depth))
  }
  return out
}

/** The depth at which a ring has removed `area`. */
function depthOf(
  section: Section,
  at: (depth: number) => EdgeChamferRing,
  area: number,
  deepest: number,
): number {
  let [lo, hi] = [0, deepest]
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (section.area(at(mid)) < area) lo = mid
    else hi = mid
  }
  return hi
}

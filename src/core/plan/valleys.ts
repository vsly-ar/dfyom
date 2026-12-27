/**
 * Where two floors of a setup meet in a valley (SL10): a line both regions end at, at one height,
 * from which neither floor falls. Each floor is cleared by itself, so a fin stands along that line for
 * the slope finish; the check reads how deep it cuts there. Pure, headless.
 * Doc: docs/modes/sloped-floor.md#the-valley-of-two-slopes-sl10
 */
import type { Vec2 } from '../toolpath/model'
import { STANDING_SLACK } from '../toolpath/standing-material'
import { VALLEY_STEP, type Valley } from '../toolpath/valley'
import type { FloorData } from './floor-target'

/** A floor as an operation of the setup cuts it. */
export interface CutFloor {
  /** Index of the operation in the setup. */
  readonly index: number
  /** The design operation. */
  readonly owner: string
  readonly floor: FloorData
  /** Whether the operation is the slope finish (else a clearing). */
  readonly finish: boolean
  /** The tool's Ø (mm). */
  readonly tool: number
}

/** Beside a line: this far off it (mm) the one floor's region and the other's are looked for. */
const BESIDE = 0.3
/** The two floors are one height on the line within this (mm); else one is a step over the other. */
const LEVEL = 0.5
/** The least length of a valley (mm). */
const SHORTEST = 3

function inside(rings: FloorData['rings'], [x, y]: Vec2): boolean {
  let odd = false
  for (const r of rings)
    for (let k = 0; k < r.length; k++) {
      const a = r[k]!
      const b = r[(k + 1) % r.length]!
      if (a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]))
        odd = !odd
    }
  return odd
}

/** The points of the line `a` and `b` meet in a valley at (WCS); empty: they do not. */
export function valleyLine(
  a: Pick<FloorData, 'rings' | 'plane'>,
  b: Pick<FloorData, 'rings' | 'plane'>,
): Vec2[] {
  const z = ({ plane: [z0, gx, gy] }: Pick<FloorData, 'plane'>, p: Vec2) =>
    z0 + gx * p[0] + gy * p[1]
  const out: Vec2[] = []
  // most floors of a part lie apart: only what is in the other's box can be on its edge
  const lo: [number, number] = [Infinity, Infinity]
  const hi: [number, number] = [-Infinity, -Infinity]
  for (const [x, y] of b.rings.flat()) {
    lo[0] = Math.min(lo[0], x - BESIDE)
    lo[1] = Math.min(lo[1], y - BESIDE)
    hi[0] = Math.max(hi[0], x + BESIDE)
    hi[1] = Math.max(hi[1], y + BESIDE)
  }
  for (const ring of a.rings)
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k]!
      const q = ring[(k + 1) % ring.length]!
      const length = Math.hypot(q[0] - p[0], q[1] - p[1])
      const n = Math.ceil(length / VALLEY_STEP - 1e-9)
      for (let s = 0; s < n; s++) {
        const u = (s + 0.5) / n
        const m: Vec2 = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u]
        if (m[0] < lo[0] || m[1] < lo[1] || m[0] > hi[0] || m[1] > hi[1]) continue
        const off = (d: number): Vec2 => [
          m[0] - ((q[1] - p[1]) / length) * d,
          m[1] + ((q[0] - p[0]) / length) * d,
        ]
        const side = inside(a.rings, off(BESIDE)) ? 1 : -1
        const [mine, theirs] = [off(side), off(-side)]
        if (inside(a.rings, off(-side * BESIDE)) || !inside(b.rings, off(-side * BESIDE))) continue
        if (Math.abs(z(a, m) - z(b, m)) > LEVEL) continue
        const [up, over] = [z(a, mine) - z(a, m), z(b, theirs) - z(b, m)]
        if (up > -1e-6 && over > -1e-6 && up + over > 0.01) out.push(m)
      }
    }
  return out
}

/** The two ends of a straight line's points, in any order: two planes meet in no other. */
function endsOf(at: readonly Vec2[]): Vec2[] {
  const farthest = ([x, y]: Vec2): Vec2 =>
    at.reduce((a, b) => (Math.hypot(b[0] - x, b[1] - y) > Math.hypot(a[0] - x, a[1] - y) ? b : a))
  const one = farthest(at[0]!)
  return [one, farthest(one)]
}

/** The valleys of a slope finish's floor. */
export interface FinishValley {
  readonly floor: FloorData
  readonly valley: Valley
}

/** Per slope finish (its index and floor), the valleys its floor lies in. */
export function valleysOf(cut: readonly CutFloor[]): (readonly [number, FinishValley])[] {
  const byOwner = new Map<string, CutFloor[]>()
  for (const c of cut) byOwner.set(c.owner, [...(byOwner.get(c.owner) ?? []), c])
  return cut
    .filter((c) => c.finish)
    .flatMap((c) => {
      const clearing = byOwner.get(c.owner)!.filter((x) => !x.finish)
      // without a clearing the finish takes all of it, valley or not (SL7)
      if (clearing.length === 0) return []
      const others = [...byOwner].filter(([owner]) => owner !== c.owner).map(([, floors]) => floors)
      const met = others.flatMap((o) => {
        const at = valleyLine(c.floor, o[0]!.floor)
        return at.length * VALLEY_STEP < SHORTEST ? [] : [{ at, tools: o.map((x) => x.tool) }]
      })
      if (met.length === 0) return []
      const valley: Valley = {
        at: met.flatMap((m) => m.at),
        ends: met.flatMap((m) => endsOf(m.at)),
        reach: Math.max(c.tool, ...clearing.map((x) => x.tool), ...met.flatMap((m) => m.tools)),
        bite:
          Math.max(...clearing.map((x) => x.floor.step + x.floor.leave)) +
          STANDING_SLACK +
          c.floor.smear,
      }
      return [[c.index, { floor: c.floor, valley }] as const]
    })
}

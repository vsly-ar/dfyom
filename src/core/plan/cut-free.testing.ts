// Test-only oracle (FR5): what the real toolpaths do to parts cut out side by side. For each
// outline (`cutFree`): how many of its tabs hold (a line across the slot keeps the tab's full
// thickness from the wall to the slot's far edge), how many stretches the tool never cuts
// through (uncut runs: tabs, merged or not); and (`gouged`) the parts a tool centre in the material
// comes closer to than the tool's radius. Not app code.
// Doc: docs/modes/features.md#outlines-side-by-side-fr5
import { chainLength, chainSampler, closestOnChains, regionContains } from '../geometry/2d/measure'
import { chainBounds, signedArea, type Loop } from '../geometry/2d/model'
import type { Vec2, Vec3 } from '../geometry/model'
import type { Toolpath } from '../toolpath/model'

export interface CutOutline {
  readonly id: string
  readonly chain: Loop
  readonly slotWidth: number
  /** Tab centres along the chain (mm) and their width. */
  readonly tabs: readonly number[]
  readonly tabWidth: number
}

export interface CutFree {
  readonly id: string
  /**
   * Tabs that hold: one line across the slot, from the wall to the slot's far edge, keeps its
   * full thickness (no tool centre below the tab tops within the tool's radius of it).
   */
  readonly tabs: number
  /** Runs of the slot's middle never cut through (tabs, merged ones counted once). */
  readonly uncut: number
}

const STEP = 0.1
const CELL = 2

type Moved = { kind: string; to: Vec3; center?: Vec2; cw?: boolean }

function pointOn(a: Vec3, m: Moved, u: number): Vec3 {
  const z = a[2] + (m.to[2] - a[2]) * u
  if (m.kind !== 'arc') return [a[0] + (m.to[0] - a[0]) * u, a[1] + (m.to[1] - a[1]) * u, z]
  const c = m.center!
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0])
  const a1 = Math.atan2(m.to[1] - c[1], m.to[0] - c[0])
  const tau = 2 * Math.PI
  const sweep =
    m.cw === true
      ? -((((a0 - a1) % tau) + tau) % tau || tau)
      : (((a1 - a0) % tau) + tau) % tau || tau
  const r = Math.hypot(a[0] - c[0], a[1] - c[1])
  return [c[0] + r * Math.cos(a0 + sweep * u), c[1] + r * Math.sin(a0 + sweep * u), z]
}

/** Tool centres in the material (z < 0), every `STEP` mm along the moves. */
function centres(paths: readonly Toolpath[]): Vec3[] {
  const out: Vec3[] = []
  for (const tp of paths) {
    let from: Vec3 | undefined
    for (const m of tp.passes.flatMap((p) => p.moves)) {
      if (m.kind === 'drill') continue
      if (from !== undefined && Math.min(from[2], m.to[2]) < -1e-6) {
        const n = Math.max(1, Math.ceil(Math.hypot(m.to[0] - from[0], m.to[1] - from[1]) / STEP))
        // arcs: sample by angle as well (a full circle has equal ends)
        const k = m.kind === 'arc' ? Math.max(n, 64) : n
        for (let i = 0; i <= k; i++) {
          const p = pointOn(from, m, i / k)
          if (p[2] < -1e-6) out.push(p)
        }
      }
      from = m.to
    }
  }
  return out
}

/** Read the parts off `paths`: stock `thickness`, tab thickness `tab`, tool radius `radius`. */
export function cutFree(
  paths: readonly Toolpath[],
  outlines: readonly CutOutline[],
  o: { readonly thickness: number; readonly tab: number; readonly radius: number },
): CutFree[] {
  const pts = centres(paths)
  const grid = new Map<string, Vec3[]>()
  const key = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`
  for (const p of pts) {
    const k = key(p[0], p[1])
    const list = grid.get(k)
    if (list === undefined) grid.set(k, [p])
    else list.push(p)
  }
  const near = (q: Vec2, r: number): Vec3[] => {
    const out: Vec3[] = []
    const n = Math.ceil(r / CELL)
    const cx = Math.floor(q[0] / CELL)
    const cy = Math.floor(q[1] / CELL)
    for (let i = -n; i <= n; i++)
      for (let j = -n; j <= n; j++)
        for (const p of grid.get(`${cx + i},${cy + j}`) ?? [])
          if (Math.hypot(p[0] - q[0], p[1] - q[1]) <= r) out.push(p)
    return out
  }
  const R = o.radius
  const bottom = -o.thickness + 1e-3
  const tabTop = -o.thickness + o.tab - 1e-2
  return outlines.map((ol): CutFree => {
    const length = chainLength(ol.chain)
    const at = chainSampler(ol.chain, true)
    const ccw = signedArea(ol.chain) > 0
    const n = Math.ceil(length / STEP)
    const outward = (s: number, d: number): Vec2 => {
      const p = at(s).unwrap()
      const t = p.tangent
      // outward normal: right of a counter-clockwise loop
      const nx = ccw ? t[1] : -t[1]
      const ny = ccw ? -t[0] : t[0]
      return [p.point[0] + nx * d, p.point[1] + ny * d]
    }
    const through: boolean[] = []
    for (let k = 0; k < n; k++) {
      const hits = near(outward((k * length) / n, ol.slotWidth / 2), R - 1e-3)
      through.push(hits.some((c) => c[2] <= bottom))
    }
    const standing = (q: Vec2) => !near(q, R - 1e-3).some((c) => c[2] < tabTop)
    const held = ol.tabs.filter((c) => {
      const w = ol.tabWidth - 0.2
      for (let i = 0; i <= Math.ceil(w / STEP); i++) {
        const s = c - w / 2 + (w * i) / Math.ceil(w / STEP)
        let ok = true
        for (let d = 0.05; d <= ol.slotWidth - 0.05 + 1e-9 && ok; d += STEP)
          ok = standing(outward(s, d))
        if (ok) return true
      }
      return false
    }).length
    const runs = (xs: readonly boolean[]) => {
      if (xs.every((x) => x)) return 1
      let count = 0
      for (let k = 0; k < xs.length; k++) if (xs[k] && !xs[(k - 1 + xs.length) % xs.length]) count++
      return count
    }
    return {
      id: ol.id,
      tabs: held,
      uncut: runs(through.map((x) => !x)),
    }
  })
}

/** The ids of outlines whose part a tool centre in the material comes within its radius of. */
export function gouged(
  paths: readonly Toolpath[],
  outlines: readonly CutOutline[],
  radius: number,
): string[] {
  const pts = centres(paths)
  const out: string[] = []
  for (const ol of outlines) {
    const b = chainBounds(ol.chain.elements)!
    const r = { pieces: [{ outer: ol.chain, holes: [] }] }
    const hit = pts.some((p) => {
      if (p[0] < b.min[0] - radius || p[0] > b.max[0] + radius) return false
      if (p[1] < b.min[1] - radius || p[1] > b.max[1] + radius) return false
      const q: Vec2 = [p[0], p[1]]
      if (regionContains(r, q)) return true
      return (closestOnChains([ol.chain], q)?.distance ?? Infinity) < radius - 0.01
    })
    if (hit) out.push(ol.id)
  }
  return out
}

// Tabs of a selected profile along its loop (task U2), pure: the loop in the face frame as the
// geometry input builds it (its start point, counter-clockwise), the tab centres the cut uses
// (`tabs.positions`, else the count rule: evenly from half a spacing after the start point, v0.1
// rectangles and circles from the middle of their front wall; tabs over free sides moved, TB1),
// the distance along the loop of a point, a dragged marker kept off its neighbours, a new tab in
// the largest gap, and a dragged marker's snap (U3: loop points, the grid along the loop).
// Doc: docs/conventions/ui.md#tab-markers, docs/modes/design-v0.3.md#tabs-on-shapes
import { toGeometryInput } from '../../../../core/design/geometry-input'
import { localStock, type StockSize } from '../../../../core/geometry/face'
import { profileChain, profileOutlines } from '../../../../core/geometry/outline'
import { withoutReliefs } from '../../../../core/geometry/relief'
import { resolveProfileTabs } from '../../../../core/geometry/tab-hold'
import { withTabHolds } from '../../../../core/geometry/tab-scrap'
import { chainLength, chainPointAt, closestOnChains } from '../../../../core/geometry/2d/measure'
import { arcRadius, elementLength, type Loop } from '../../../../core/geometry/2d/model'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import type { OperationGeometry, Vec2 } from '../../../../core/geometry/model'
import { shapePoints, SNAP_PX, snapPoint, type SnapKind } from '../../viewport/snap'
import type { DesignPart } from './model'

type ProfileGeometry = Extract<OperationGeometry, { kind: 'profile' }>

export interface ProfileTabs {
  /** The loop (or open path) in the face frame, from its start point. */
  readonly chain: Loop
  readonly closed: boolean
  readonly length: number
  readonly side: ProfileGeometry['side']
  readonly slotWidth: number
  /** Tab width (mm). */
  readonly width: number
  /** Tab centres as distances from the start point, in the order stored (mm). */
  readonly centres: readonly number[]
  /** The centres are `tabs.positions` (entered), not the count rule. */
  readonly entered: boolean
  /** Tabs hold this cut: a closed loop cut through. */
  readonly allowed: boolean
  /**
   * The centres the cut would use and which hold nothing for other tab settings on the same
   * loop and stock (DF676, the Place tabs dialog's preview): the count rule with TB1, or entered.
   */
  readonly resolve?: (tabs: TabSettings) => { centres: number[]; unheld: number[] }
}

/** Tab settings to preview: a count (the count rule) or entered positions, and the width. */
export type TabSettings =
  | { readonly count: number; readonly width: number }
  | { readonly positions: readonly number[]; readonly width: number }

const cache = new WeakMap<DesignPart, Map<string, ProfileTabs | null>>()

/** The tabs of profile `operationId`; undefined when it does not resolve (or is no profile). */
export function profileTabs(
  part: DesignPart,
  operationId: string,
  port: Region2dPort | undefined,
): ProfileTabs | undefined {
  const loaded = part.loaded
  if (loaded === undefined) return undefined
  let byOp = cache.get(part)
  if (byOp === undefined) cache.set(part, (byOp = new Map()))
  const key = `${operationId}:${port === undefined ? 0 : 1}`
  const hit = byOp.get(key)
  if (hit !== undefined) return hit ?? undefined
  const input = toGeometryInput(loaded.part, loaded.stock, port)
  // DF1285: with where tabs hold in any case, for the previews of other tabs (`resolve`)
  const g = input.isOk()
    ? withTabHolds(input.unwrap().operations, input.unwrap().stock, port, {
        always: operationId,
      }).find((o) => o.id === operationId)
    : undefined
  const out =
    // an onion skin holds the part instead: no tabs to show or place
    g?.kind === 'profile' && g.skin === undefined
      ? tabsOf(withoutReliefs(g), localStock(g.direction ?? '+z', input.unwrap().stock))
      : undefined
  byOp.set(key, out ?? null)
  return out
}

/**
 * FR6: the tab centres the cut uses on every outline of `g` as distances along the outlines one
 * after the other (as `tabs.positions` are entered): the count rule per outline with tabs off
 * free sides moved (TB1), else as entered.
 */
function centresOf(g: ProfileGeometry, stock: StockSize): { centres: number[]; unheld: number[] } {
  const entered = g.tabs.positions !== undefined
  const centres: number[] = []
  const unheld: number[] = []
  let start = 0
  for (const view of profileOutlines(g)) {
    const length = chainLength(profileChain(view).chain)
    const r = resolveProfileTabs(view, stock)
    unheld.push(...r.unheld.map((i) => i + centres.length))
    centres.push(...r.centres.map((c) => start + (entered ? c : mod(c, length))))
    start += length
  }
  return { centres, unheld }
}

function tabsOf(g: ProfileGeometry, stock: StockSize): ProfileTabs {
  // FR6: several outlines are one chain, one after the other (tab positions run along it)
  const { closed } = profileChain(g)
  const chain: Loop = {
    elements: profileOutlines(g).flatMap((view) => profileChain(view).chain.elements),
  }
  const length = chainLength(chain)
  const entered = g.tabs.positions !== undefined
  const centres = centresOf(g, stock).centres
  return {
    chain,
    closed,
    length,
    side: g.side,
    slotWidth: g.slotWidth,
    width: g.tabs.width,
    centres,
    entered,
    allowed: closed && g.depth === undefined,
    resolve: (tabs) => {
      const op: ProfileGeometry =
        'positions' in tabs
          ? { ...g, tabs: { ...g.tabs, width: tabs.width, positions: [...tabs.positions] } }
          : { ...g, tabs: { ...omitPositions(g.tabs), width: tabs.width, count: tabs.count } }
      return centresOf(op, stock)
    },
  }
}

function omitPositions(t: ProfileGeometry['tabs']): ProfileGeometry['tabs'] {
  const { positions: _, ...rest } = t
  return rest
}

const mod = (x: number, m: number): number => (m > 0 ? ((x % m) + m) % m : 0)

/** The distance along `chain` of its point closest to `q` (face frame, mm). */
export function distanceAlong(chain: Loop, q: Vec2): number {
  const near = closestOnChains([chain], q)
  if (near === undefined) return 0
  let s = 0
  for (let i = 0; i < near.element; i++) s += elementLength(chain.elements[i]!)
  const e = chain.elements[near.element]!
  if (e.kind === 'line') return s + Math.hypot(near.point[0] - e.a[0], near.point[1] - e.a[1])
  const r = arcRadius(e)
  const a0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
  const a1 = Math.atan2(near.point[1] - e.centre[1], near.point[0] - e.centre[0])
  let d = e.ccw ? a1 - a0 : a0 - a1
  d = mod(d, 2 * Math.PI)
  return s + Math.min(d * r, elementLength(e))
}

/** The point and unit tangent at distance `s` along the chain. */
export function pointAlong(t: ProfileTabs, s: number): { point: Vec2; tangent: Vec2 } | undefined {
  const r = chainPointAt(t.chain, s, t.closed)
  return r.isOk() ? { point: r.unwrap().point, tangent: r.unwrap().tangent } : undefined
}

/**
 * Tab `index` moved to `s`, kept on the loop (0 ≤ s < length) and at least a tab width (plus
 * `margin` for rounding) from its neighbours around the loop, so a drag never makes `tabsOverlap`.
 * Past a neighbour it stops at that neighbour's edge (the interval's end nearer around the loop).
 */
export function clampTab(
  centres: readonly number[],
  index: number,
  s: number,
  width: number,
  length: number,
  margin = 0.02,
): number {
  const from = centres[index] ?? s
  const others = centres.filter((_, i) => i !== index)
  const target = mod(s, length)
  if (others.length === 0 || length <= 0) return target
  const gap = width + margin
  // the neighbours before and after the tab's place at the drag's start
  let prev = -Infinity
  let next = Infinity
  for (const o of others) {
    const back = mod(from - o, length)
    const ahead = mod(o - from, length)
    if (from - back > prev) prev = from - back
    if (from + ahead < next) next = from + ahead
  }
  const lo = prev + gap
  const hi = next - gap
  if (lo > hi) return mod(from, length)
  // the target unwrapped nearest the middle of the tab's interval, clamped into it
  const mid = (lo + hi) / 2
  const t = mid + mod(target - mid + length / 2, length) - length / 2
  return mod(Math.min(hi, Math.max(lo, t)), length)
}

/** A new tab's place: the middle of the largest gap between tabs (half the loop when none). */
export function newTabPosition(centres: readonly number[], length: number): number {
  if (centres.length === 0) return length / 2
  const sorted = [...centres].map((c) => mod(c, length)).sort((a, b) => a - b)
  let best = { at: 0, gap: -1 }
  sorted.forEach((c, i) => {
    const next = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + length
    if (next - c > best.gap) best = { at: c + (next - c) / 2, gap: next - c }
  })
  return mod(best.at, length)
}

/** A dragged tab's place after snapping (task U3), and what it snapped to. */
export interface TabSnap {
  /** Distance along the loop (mm). */
  readonly s: number
  /** The snapped point (face frame) and its kind, or null when the drag is free. */
  readonly snap: { readonly at: Vec2; readonly kind: SnapKind } | null
}

/**
 * The distance along the loop for pointer point `q` (face frame) with snapping: the loop's own
 * points (element ends and midpoints) within `SNAP_PX`, else the nearest multiple of `grid`
 * along the loop when that is within `SNAP_PX` too (a tab is a distance from the start point, so
 * its grid is along the loop, not in the plane).
 */
export function snapAlong(
  t: ProfileTabs,
  q: Vec2,
  opts: { readonly pxPerMm: number; readonly grid: number | null; readonly tolerancePx?: number },
): TabSnap {
  const tol = opts.tolerancePx ?? SNAP_PX
  const points = shapePoints([t.chain.elements]).filter(
    (p) => p.kind === 'end' || p.kind === 'midpoint',
  )
  const hit = snapPoint(q, { points, edges: [] }, { pxPerUnit: opts.pxPerMm, tolerancePx: tol })
  if (hit !== null) return { s: distanceAlong(t.chain, hit.at), snap: hit }
  const s = distanceAlong(t.chain, q)
  const g = opts.grid
  if (g !== null && g > 0) {
    const along = Math.round(s / g) * g
    const at = pointAlong(t, mod(along, t.length))
    if (at !== undefined && Math.abs(along - s) * opts.pxPerMm <= tol)
      return { s: mod(along, t.length), snap: { at: at.point, kind: 'grid' } }
  }
  return { s, snap: null }
}

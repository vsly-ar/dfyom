/**
 * Tabs that merge on the tool path (DF811): whether the tool, running along the part's edge,
 * reaches full depth between two neighbouring tabs. It lifts over a tab as soon as its edge
 * touches the tab's band, so the gap between two bands must be wider than the tool; where it is
 * not, the tabs are one long tab and the part is not cut free there. The bands are the ones the
 * toolpath generators lift over (`tabOutline`, `generalTabBands`), the tool the caller's.
 * Doc: docs/modes/design.md#tabs-that-merge-df811
 */
import { chainLength, chainSampler, closestOnChains, elementPointAt } from './2d/measure'
import { elementLength, signedArea } from './2d/model'
import type { Region2dPort } from './2d/port'
import { isAnalyticOperation, type OperationGeometry, type Vec2 } from './model'
import { slotCoversOpening } from './operations'
import { profileChain, profileOutlines, shapeOutline } from './outline'
import { diskHitsGeneralBands, generalTabBands } from './tab-bands'
import { resolveProfileTabs, tabOutline } from './tab-hold'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>
type Face = { readonly length: number; readonly width: number }

/** Sampling step along the gap (mm) and round a corner (rad). */
const STEP = 0.1
const TURN = 0.05
/** Off the wall by more than this, a tool centre is one the path trims at an inside corner (mm). */
const ON_WALL = 1e-3

/**
 * The generators find where the tool clears a tab by sampling this far apart (`liftOverTabs`): a
 * shorter clear stretch may be passed over, so it does not count as reaching full depth.
 */
export const liftStep = (radius: number): number => Math.min(radius / 4, 0.5)

/** The tabs of a profile on the path of a tool. */
export interface TabGaps {
  readonly count: number
  /** Gaps between neighbouring tabs the tool does not reach full depth in. */
  readonly merged: number
}

/**
 * The gaps between the tabs of a through `op` on its local `stock` for a tool of `radius`. None
 * without tabs (blind, open, skinned and roughing profiles). A slot that covers the opening builds
 * no tabs either: where it matters the caller asks `slotCovers`.
 */
export function tabGaps(op: Profile, stock: Face, radius: number): TabGaps {
  // FR6: the tabs of every outline, each outline on its own
  const views = profileOutlines(op)
  if (views.length === 1) return outlineTabGaps(op, stock, radius)
  return views
    .map((v) => outlineTabGaps(v, stock, radius))
    .reduce((a, b) => ({ count: a.count + b.count, merged: a.merged + b.merged }))
}

function outlineTabGaps(op: Profile, stock: Face, radius: number): TabGaps {
  const none = { count: 0, merged: 0 }
  if (op.roughing === true || op.skin !== undefined) return none
  const { chain } = profileChain(op)
  const length = chainLength(chain)
  const mod = (s: number) => ((s % length) + length) % length
  const centres = resolveProfileTabs(op, stock)
    .centres.map(mod)
    .sort((a, b) => a - b)
  const w = op.tabs.width
  if (centres.length === 0 || !(length > 0) || !(w > 0) || !(radius > 0)) return none

  const ccw = signedArea(chain) > 0
  const right = (op.side === 'outside') === ccw
  const out = tabOutline(op, stock)
  const sw = op.slotWidth
  const bands = generalTabBands(
    out.chain,
    out.positions,
    w,
    op.side === 'on' ? -sw / 2 : right ? -sw : -out.into,
    op.side === 'on' ? sw / 2 : right ? out.into : sw,
  )
  // the wall pass: the tool's centre `radius` off the edge (a groove: on the line)
  const off = op.side === 'on' ? 0 : right ? radius : -radius
  const need = radius + liftStep(radius) / 2
  const pointAt = chainSampler(chain, true)
  const clear = (p: Vec2, t: Vec2): boolean => {
    const c: Vec2 = [p[0] + t[1] * off, p[1] - t[0] * off]
    const near = off === 0 ? undefined : closestOnChains([chain], c)
    if (near !== undefined && near.distance < radius - ON_WALL) return false
    return !diskHitsGeneralBands(c, need, bands)
  }
  // at an outer corner the tool turns round the vertex: the directions between its two sides
  let s = 0
  const corners = chain.elements.map((e, i, all) => {
    const next = all[(i + 1) % all.length]!
    s += elementLength(e)
    const [t0, t1] = [elementPointAt(e, 1).tangent, elementPointAt(next, 0).tangent]
    const turn = Math.atan2(t0[0] * t1[1] - t0[1] * t1[0], t0[0] * t1[0] + t0[1] * t1[1])
    return { s, at: elementPointAt(e, 1).point, from: Math.atan2(t0[1], t0[0]), turn }
  })
  const clearRound = (c: (typeof corners)[number]): boolean => {
    const m = Math.ceil(Math.abs(c.turn) / TURN)
    for (let k = 0; k <= m && m > 1; k++) {
      const a = c.from + (c.turn * k) / m
      if (clear(c.at, [Math.cos(a), Math.sin(a)])) return true
    }
    return false
  }
  /** Is there a clear place between `from` and `to`? From the middle outwards: mostly at once. */
  const reaches = (from: number, to: number): boolean => {
    const n = Math.max(2, 2 * Math.ceil((to - from) / STEP / 2))
    const clearAt = (k: number): boolean =>
      pointAt(mod(from + ((to - from) * k) / n)).mapOr(false, (r) => clear(r.point, r.tangent))
    for (let j = 0; j <= n / 2; j++) if (clearAt(n / 2 + j) || clearAt(n / 2 - j)) return true
    return corners.some((c) => mod(c.s - from) <= to - from && clearRound(c))
  }
  let merged = 0
  centres.forEach((c, i) => {
    const next = i + 1 < centres.length ? centres[i + 1]! : centres[0]! + length
    const [from, to] = [c + w / 2, next - w / 2]
    if (to <= from || !reaches(from, to)) merged++
  })
  return { count: centres.length, merged }
}

/** Does the slot of an inside profile cover the whole opening (no slug, so no tabs)? */
export function slotCovers(op: Profile, port?: Region2dPort): boolean {
  if (op.side !== 'inside') return false
  if (isAnalyticOperation(op)) return slotCoversOpening(op)
  const o = shapeOutline(op.shape)
  if (port === undefined || o.kind !== 'region') return false
  return port.offset(o.region, op.slotWidth).mapOr(false, (slug) => slug.pieces.length === 0)
}

/** Fewest tabs a suggestion or a default goes down to: one holds a part like a hinge. */
export const FEWEST_TABS = 2

/**
 * Tabs by count that leave a gap wider than the tool: the count and width asked for where they
 * do, else fewer (never under `FEWEST_TABS`), else the widest of `widths` (descending) at the
 * fewest. `fixed`: what must stay. Undefined: none fits.
 */
export function fittingTabs(
  op: Profile,
  stock: Face,
  radius: number,
  widths: readonly number[],
  fixed: { readonly count?: boolean; readonly width?: boolean } = {},
): { readonly count: number; readonly width: number } | undefined {
  const fits = (count: number, width: number) => {
    const { positions: _, ...tabs } = op.tabs
    return tabGaps({ ...op, tabs: { ...tabs, count, width } }, stock, radius).merged === 0
  }
  const { count, width } = op.tabs
  const least = fixed.count === true ? count : Math.min(count, FEWEST_TABS)
  for (let n = count; n >= least; n--) if (fits(n, width)) return { count: n, width }
  if (fixed.width === true) return undefined
  const narrower = widths.find((w) => w < width && fits(least, w))
  return narrower === undefined ? undefined : { count: least, width: narrower }
}

/**
 * Through depths after earlier setups (hardening DF50, drillings DF61): how deep a through
 * profile or through drilling has to cut when facings and pockets of the opposite direction,
 * machined in an earlier setup, already removed material under its whole slot or hole. The
 * geometry evaluation (tabs, `dfm.reach`, tool fit), the toolpaths and the plan's tool checks all
 * read it from `throughDepth` of the operation. `materialBands` (DF61) uses the same model for
 * the material a cut meets, so its toolpath skips passes that lie wholly in air; since the DF61
 * follow-ups also over a pocket's partly cleared region, for drillings, and with openings (inside
 * through profiles without tabs) of earlier setups as removals.
 * Pure; pockets need the 2D port (without it only facings count).
 * Doc: docs/modes/plan-v0.2.md#material-removed-by-earlier-setups,
 * docs/modes/plan-v0.2.md#material-left-for-later-cuts-df61
 */
import { faceFrame, localStock, SETUP_ORDER, type Direction } from './face'
import type { Region2dPort } from './2d/port'
import {
  arc,
  isFullCircle,
  line,
  reverseLoop,
  signedArea,
  type Element,
  type Loop,
  type Region,
} from './2d/model'
import {
  EPSILON,
  isLoopChamfer,
  onAxisFace,
  skinHeight,
  type OperationGeometry,
  type ProfileSkin,
  type StockGeometry,
  type Vec2,
  type Vec3,
  removesMaterial,
} from './model'
import { pocketRegion, profileChain, profileLoops, profileOutlines, regionPocket } from './outline'
import { generalTabBands } from './tab-bands'
import { tabOutline } from './tab-hold'
import {
  isAsCutLayer,
  stackClearedDepth,
  stackLayers,
  stackPartialCover,
  stackTouchedDepth,
  type RegionLayer,
  type RegionStackSource,
} from './region-stack'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>
type Drilling = Extract<OperationGeometry, { kind: 'drilling' }>
type Pocket = Extract<OperationGeometry, { kind: 'pocket' }>
/** Whether `earlier` is machined in a setup before the one of `later` (its own setup: false). */
export type RunsBefore = (earlier: OperationGeometry, later: OperationGeometry) => boolean

/**
 * The design's reading (no plan yet): the default setup order, the bottom first, the sides, the
 * top last (plan-v0.2.md decision 3), so a top profile counts what the bottom setup removed.
 */
export const defaultRunsBefore: RunsBefore = (a, b) =>
  SETUP_ORDER.indexOf(a.direction ?? '+z') < SETUP_ORDER.indexOf(b.direction ?? '+z')

/**
 * Rework margin (mm, DF246): an as-cut removal (a recut unit's, DF135 C4) counts as cleared only
 * down to this much above the floor the run cut, so the recut re-clears its bottom levels in case
 * the Z zero differs from the run's (the user's "only for a few bottom steps in case the Z zero
 * slightly differs"). Doc: docs/modes/cut-state.md#rework-margin-df246
 */
export const REWORK_MARGIN = 0.5

/** `clears` with the as-cut ones (`asCut` ids) raised by the rework margin, never above their top. */
function withReworkMargin(
  clears: readonly RegionLayer[],
  asCut?: ReadonlySet<string>,
): RegionLayer[] {
  if (asCut === undefined || asCut.size === 0) return [...clears]
  return clears.map((c) =>
    asCut.has(c.id) ? { ...c, bottom: Math.max(c.top, c.bottom - REWORK_MARGIN) } : c,
  )
}

/** Material left below a through cut that is not worth a profile (mm): the cut keeps the stock. */
const MIN_THROUGH = 0.01

export const OPPOSITE: Readonly<Record<Direction, Direction>> = {
  '+z': '-z',
  '-z': '+z',
  '+x': '-x',
  '-x': '+x',
  '+y': '-y',
  '-y': '+y',
}

/** A profile that cuts through: no blind `on` depth (a roughing profile never does). */
export const isThroughGeometry = (op: OperationGeometry): op is Profile =>
  // DF122 R4: a roughing profile stops above its skin (docs/modes/roughing.md#implementation-r4)
  op.kind === 'profile' && op.depth === undefined && op.roughing !== true

/** A profile its onion skin holds: blind to the skin's top (docs/modes/onion-skin.md#geometry). */
const isHeld = (op: OperationGeometry): op is Profile & { readonly skin: ProfileSkin } =>
  op.kind === 'profile' && op.skin !== undefined && !op.skin.pass && op.roughing !== true

/** How deep a profile cuts to leave its skin on `through` mm of material (nothing left: 0). */
export const skinTopDepth = (skin: ProfileSkin, through = skin.extent): number =>
  Math.max(0, through - skinHeight(skin))

/** A pattern's through pocket (patterns P4). */
const isThroughPocket = (op: OperationGeometry): op is Pocket =>
  op.kind === 'pocket' && op.through === true

/**
 * A through profile, a through drilling or a through pocket: what `throughDepths` measures
 * (DF50, DF61, patterns P4 follow-up).
 */
const isThroughCut = (op: OperationGeometry): op is Profile | Drilling | Pocket =>
  isThroughGeometry(op) ||
  // an onion skin stands on what is left under its slot, as tabs do
  isHeld(op) ||
  (op.kind === 'drilling' && op.bottom.kind === 'through') ||
  isThroughPocket(op)

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/**
 * `[u, v]` of the face frame of `from` → `[u, v]` of the face frame of `to` (opposite
 * directions share their normal axis, so this is a signed swap plus a shift) and whether it keeps
 * the turning sense.
 */
export function frameMap(
  from: Direction,
  to: Direction,
  stock: StockGeometry,
): { at: (p: Vec2) => Vec2; keepsSense: boolean } {
  const a = faceFrame(from, stock)
  const b = faceFrame(to, stock)
  const d: Vec3 = [a.origin[0] - b.origin[0], a.origin[1] - b.origin[1], a.origin[2] - b.origin[2]]
  const uu = dot(a.u, b.u)
  const vu = dot(a.v, b.u)
  const uv = dot(a.u, b.v)
  const vv = dot(a.v, b.v)
  const du = dot(d, b.u)
  const dv = dot(d, b.v)
  return {
    at: (p) => [du + uu * p[0] + vu * p[1] + 0, dv + uv * p[0] + vv * p[1] + 0],
    keepsSense: uu * vv - vu * uv > 0,
  }
}

export function mapRegion(r: Region, m: ReturnType<typeof frameMap>): Region {
  const el = (e: Element): Element => {
    if (e.kind === 'line') return line(m.at(e.a), m.at(e.b))
    const a = m.at(e.a)
    return arc(a, isFullCircle(e) ? a : m.at(e.b), m.at(e.centre), m.keepsSense ? e.ccw : !e.ccw)
  }
  const loop = (l: Loop): Loop => {
    const out = { elements: l.elements.map(el) }
    return m.keepsSense ? out : reverseLoop(out)
  }
  return { pieces: r.pieces.map((p) => ({ outer: loop(p.outer), holes: p.holes.map(loop) })) }
}

export const rectangle = (length: number, width: number): Region => ({
  pieces: [
    {
      outer: {
        elements: [
          line([0, 0], [length, 0]),
          line([length, 0], [length, width]),
          line([length, width], [0, width]),
          line([0, width], [0, 0]),
        ],
      },
      holes: [],
    },
  ],
})

/**
 * The slot a profile sweeps, in its face frame, within the stock face rectangle: outside the loop
 * by the slot width, inside it, or the slot width centred on it (`on`, a closed loop or a path).
 * Undefined when the port fails (the caller then counts no pocket).
 */
export function slotRegion(
  op: Profile,
  stock: StockGeometry,
  port: Region2dPort,
): Region | undefined {
  // FR6: every outline
  const { chains, closed, region: loop } = profileLoops(op)
  const chain = chains[0]!
  if (chain.elements.length === 0) return undefined
  const s = op.slotWidth
  const local = localStock(op.direction ?? '+z', stock)
  const swept = !closed
    ? port.offsetPath(chain, s / 2)
    : op.side === 'outside'
      ? port.offset(loop, -s).andThen((g) => port.difference(g, loop))
      : op.side === 'inside'
        ? port.offset(loop, s).andThen((inner) => port.difference(loop, inner))
        : port
            .offset(loop, -s / 2)
            .andThen((g) => port.offset(loop, s / 2).andThen((i) => port.difference(g, i)))
  return swept
    .andThen((r) => port.intersect(r, rectangle(local.length, local.width)))
    .mapOr(undefined, (r) => r)
}

/** The hole a drilling makes, in its face frame, within the stock face rectangle. */
export function holeRegion(
  op: Drilling,
  stock: StockGeometry,
  port: Region2dPort,
): Region | undefined {
  const r = op.diameter / 2
  const a: Vec2 = [op.center[0] + r, op.center[1]]
  const disc: Region = {
    pieces: [{ outer: { elements: [arc(a, a, op.center, true)] }, holes: [] }],
  }
  const local = localStock(op.direction ?? '+z', stock)
  return port.intersect(disc, rectangle(local.length, local.width)).mapOr(undefined, (x) => x)
}

/**
 * An inside through profile without tabs (an opening, DF61 follow-up): once cut, its loop's
 * interior (slot and slug) is gone through the whole stock. With tabs the slug and the tabs stay.
 */
export const isOpening = (op: OperationGeometry): op is Profile =>
  isThroughGeometry(op) &&
  op.side === 'inside' &&
  op.tabs.count === 0 &&
  (op.tabs.positions === undefined || op.tabs.positions.length === 0)

/** The region inside an opening's loop, in its face frame, within the stock face rectangle. */
export function openingRegion(
  op: Profile,
  stock: StockGeometry,
  port: Region2dPort,
): Region | undefined {
  const { chain, closed } = profileChain(op)
  if (!closed || chain.elements.length === 0) return undefined
  const local = localStock(op.direction ?? '+z', stock)
  return port
    .intersect({ pieces: [{ outer: chain, holes: [] }] }, rectangle(local.length, local.width))
    .mapOr(undefined, (r) => r)
}

/**
 * The clearings of facings (and with the port pockets and blind profiles) of `direction` other
 * than `op` machined before it, in the face frame of `frame` (the measured cut's direction). A
 * pocket clears its region (a floor fillet leaves material along the walls: only the region
 * inset by its radius is flat), a blind profile its slot (DF61). With `openings` (a port and the
 * setup order) also the openings of an earlier setup on the same axis: through the whole extent.
 * Blind drillings listed in `asCut` (DF135 C4: as-cut removals) clear their disc to their full
 * diameter depth; other drillings clear nothing here.
 */
export function clearsOf(
  ops: readonly OperationGeometry[],
  direction: Direction,
  frame: Direction,
  op: OperationGeometry,
  stock: StockGeometry,
  port: Region2dPort | undefined,
  before: RunsBefore,
  openings?: RunsBefore,
  asCut?: ReadonlySet<string>,
): RegionLayer[] {
  const mapper = (from: Direction) =>
    from === frame ? undefined : lazy(() => frameMap(from, frame, stock))
  const placed = (from: Direction, own: () => Region | undefined) => {
    const m = mapper(from)
    return lazy(() => {
      const r = own()
      return r === undefined || m === undefined ? r : mapRegion(r, m())
    })
  }
  const out: RegionLayer[] = []
  for (const o of ops) {
    if (o === op || !before(o, op) || (o.direction ?? '+z') !== direction) continue
    if (o.kind === 'facing' && o.region === undefined)
      out.push({ id: o.id, top: 0, bottom: o.depth, region: 'face' })
    else if (port === undefined) continue
    // DF145: a region facing clears its region (a pocket of it from the face)
    else if (o.kind === 'facing') {
      const p = regionPocket(o, o.region!)
      out.push({
        id: o.id,
        top: 0,
        bottom: o.depth,
        region: placed(direction, () => pocketRegion(p).region),
      })
    }
    // DF108: a roughing pocket clears only part of its region (the pattern's pocket counts)
    else if (o.kind === 'pocket' && o.roughing !== true) {
      const p = o
      const own = () => {
        const r = pocketRegion(p).region
        return p.floorRadius > 0 ? port.offset(r, p.floorRadius).mapOr(undefined, (x) => x) : r
      }
      out.push({ id: o.id, top: -o.onZ, bottom: o.depth - o.onZ, region: placed(direction, own) })
    } else if (o.kind === 'profile' && o.depth !== undefined && o.roughing !== true) {
      const p = o
      const own = () => slotRegion(p, stock, port)
      out.push({ id: o.id, top: 0, bottom: o.depth, region: placed(direction, own) })
    } else if (o.kind === 'drilling' && o.bottom.kind !== 'through' && asCut?.has(o.id)) {
      // DF135 C4: an as-cut blind hole clears its disc down to where it has its full diameter
      const p = o
      const own = () => holeRegion(p, stock, port)
      const bottom = o.bottom.depth - o.onZ
      out.push({ id: o.id, top: -o.onZ, bottom, region: placed(direction, own) })
    }
  }
  if (openings !== undefined && port !== undefined) {
    const extent = localStock(frame, stock).thickness
    for (const o of ops) {
      const from = o.direction ?? '+z'
      if (o === op || !isOpening(o) || (from !== frame && from !== OPPOSITE[frame])) continue
      if (!openings(o, op)) continue
      const p = o
      const own = () => openingRegion(p, stock, port)
      out.push({ id: o.id, top: 0, bottom: extent, region: placed(from, own) })
    }
  }
  return out
}

/**
 * The through depth of every through profile, through drilling or through pocket (patterns P4)
 * whose slot, hole or region an earlier setup partly cleared from the opposite face: the stock
 * extent along its normal less that cleared depth. Cuts without such material removal are left out (they cut the full extent), as
 * are cuts that would keep less than `MIN_THROUGH` (the opposite cuts go through already: the
 * cut keeps the full extent).
 */
export function throughDepths(
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
  before: RunsBefore = defaultRunsBefore,
  asCut?: ReadonlySet<string>,
): Map<string, number> {
  const out = new Map<string, number>()
  // SM-10b: cuts on a user plane are not cuts of an axis direction (their own setup, SM-10c)
  ops = ops.filter(onAxisFace)
  for (const op of ops) {
    if (!isThroughCut(op)) continue
    const direction = op.direction ?? '+z'
    const opposite = OPPOSITE[direction]
    const clears = clearsOf(ops, opposite, direction, op, stock, port, before, undefined, asCut)
    if (clears.length === 0) continue
    const slot = lazy(() =>
      port === undefined
        ? undefined
        : op.kind === 'profile'
          ? slotRegion(op, stock, port)
          : op.kind === 'pocket'
            ? pocketFaceRegion(op, stock, port)
            : holeRegion(op, stock, port),
    )
    const cleared = stackClearedDepth(clears, slot, port)
    if (cleared <= EPSILON) continue
    const extent = localStock(direction, stock).thickness
    const depth = extent - cleared
    // a through pocket cuts from its `on` level (a stacked one below the face)
    if (depth - (op.kind === 'pocket' ? -op.onZ : 0) < MIN_THROUGH) continue
    out.set(op.id, depth)
  }
  return out
}

/** How far a tab's root reaches into what it joins beside the slot (mm), for `tabLifts`. */
const TAB_ROOT = 0.1

/**
 * Every tab of a through profile as a region in its face frame: its band across the slot and
 * `TAB_ROOT` into the part, where it joins it; in the order of `ProfileTabs.lifts` (outline by
 * outline), undefined where the port fails. Empty without tabs.
 */
function tabRoots(op: Profile, stock: StockGeometry, port: Region2dPort): (Region | undefined)[] {
  const local = localStock(op.direction ?? '+z', stock)
  return profileOutlines(op).flatMap((o) => {
    const { chain, positions, into } = tabOutline(o, local)
    if (positions.length === 0) return []
    const s = o.slotWidth
    const root = into + TAB_ROOT
    // offsets along the loop's left normal; the part lies past 0 (both sides `on` the loop)
    const [lo, hi] =
      o.side === 'on'
        ? [-s / 2 - root, s / 2 + root]
        : (o.side === 'outside') === signedArea(chain) > 0
          ? [-s, root]
          : [-root, s]
    return generalTabBands(chain, positions, o.tabs.width, lo, hi).map((band) =>
      port.normalise(band.map((p) => p.loop)).mapOr<Region | undefined>(undefined, (r) => r),
    )
  })
}

/**
 * DF964: what an onion skin must hold: the whole slot of a profile and `TAB_ROOT` into the part, in
 * its face frame. Empty when the port fails.
 */
function skinRoot(op: Profile, stock: StockGeometry, port: Region2dPort): Region[] {
  const { region: loop } = profileLoops(op)
  const local = localStock(op.direction ?? '+z', stock)
  // `offset` > 0 = into the loop; the part lies inside an outside profile's, outside an opening's
  const [outer, inner] =
    op.side === 'outside' ? [-op.slotWidth, TAB_ROOT] : [-TAB_ROOT, op.slotWidth]
  return port
    .offset(loop, outer)
    .andThen((o) => port.offset(loop, inner).andThen((i) => port.difference(o, i)))
    .andThen((r) => port.intersect(r, rectangle(local.length, local.width)))
    .mapOr<Region[]>([], (r) => [r])
}

/**
 * DF953, DF965: a profile's tab or skin lift (`tabLifts`). `lift` is the highest; `tabs`, each
 * tab's (the order of `ProfileTabs.lifts`), only when they differ.
 */
export interface TabLift {
  readonly lift: number
  readonly tabs?: readonly number[]
}

/** Lifts that differ by no more than this (mm) are one (`TabLift.tabs` absent). */
const SAME_LIFT = EPSILON

/**
 * DF953: how far (mm) the bottom at the tabs of every tabbed through profile lies above the level
 * its slot is cut to (`through`: its `throughDepths`, else the stock extent), where another setup
 * cleared it from the opposite face: a facing inside the part frame leaves the waste beside it
 * standing on the raw bottom, so the slot still cuts the whole stock, but the tabs join a part
 * whose bottom is higher. DF965: each tab its own, from the bottom at that tab, so every tab is as
 * thick as set; where they differ `TabLift.tabs` lists them (a tab whose region fails takes the
 * highest). A clearing that leaves no room for the tab below the stock face does not count (it
 * cuts the tab away: `tabsGone`). Profiles without a lift are left out.
 * DF964: an onion skin's lift too, from the bottom anywhere under its slot or at its part's wall, so
 * the skin is nowhere thinner than set (thicker where the bottom is lower). `before` for
 * both: `beforeStaying`.
 */
export function tabLifts(
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
  through: ReadonlyMap<string, number>,
  before: RunsBefore = defaultRunsBefore,
  asCut?: ReadonlySet<string>,
): Map<string, TabLift> {
  const out = new Map<string, TabLift>()
  ops = ops.filter(onAxisFace)
  for (const op of ops) {
    // a held skin's profile is blind, one with a skin pass is through
    if (!isThroughGeometry(op) && !isHeld(op)) continue
    const thickness = op.skin?.thickness ?? op.tabs.thickness
    const direction = op.direction ?? '+z'
    const extent = localStock(direction, stock).thickness
    const clears = clearsOf(
      ops,
      OPPOSITE[direction],
      direction,
      op,
      stock,
      port,
      before,
      undefined,
      asCut,
    )
      // less is `tabsGone`'s or `skinsGone`'s: any cut that leaves the hold whole is right
      .filter((c) => extent - c.bottom > thickness + EPSILON)
    if (clears.length === 0) continue
    const base = extent - (through.get(op.id) ?? extent)
    if (port !== undefined && op.skin === undefined) {
      // DF965: each tab from the bottom at it
      const each = tabRoots(op, stock, port).map((r) =>
        r === undefined ? undefined : Math.max(0, stackTouchedDepth(clears, r, port) - base),
      )
      const lift = Math.max(0, ...each.filter((l) => l !== undefined))
      if (!(lift > EPSILON)) continue
      const tabs = each.map((l) => (l === undefined ? lift : l > EPSILON ? l : 0))
      const same = tabs.every((l) => lift - l <= SAME_LIFT)
      out.set(op.id, same ? { lift } : { lift, tabs })
      continue
    }
    const bottom =
      port === undefined
        ? // only whole facings count
          op.skin === undefined && !hasTabs(op)
          ? 0
          : stackClearedDepth(clears, () => undefined, port)
        : Math.max(0, ...skinRoot(op, stock, port).map((r) => stackTouchedDepth(clears, r, port)))
    const lift = bottom - base
    if (lift > EPSILON) out.set(op.id, { lift })
  }
  return out
}

const hasTabs = (op: Profile): boolean => op.tabs.count > 0 || (op.tabs.positions?.length ?? 0) > 0

const sameLifts = (a?: readonly number[], b?: readonly number[]): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]))

/** What `tabsGone` finds at a profile's tabs. */
export interface TabsGone {
  /** The least material (mm) left at a tab. */
  readonly left: number
  /** Of it, what the profile leaves as the tab (mm); 0: it is cut off. */
  readonly holds: number
  /** The tabs it happens to, of the profile's `count`. */
  readonly tabs: number
  readonly count: number
  /** The clearings that leave so little (operation ids). */
  readonly by: readonly string[]
  /** DF1640: they cut down into the tabs from the profile's own side. */
  readonly sameSide?: true
}

/**
 * DF971: the tabbed through profiles with a tab where the opposite clearings leave no more than its
 * thickness, so it ends thinner than set or cut off. Not where the slot's own bottom (`through`) is
 * that high: the tab then keeps all that is left (`dfm.tabsThick`). `lifts`: `tabLifts`.
 */
export function tabsGone(
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
  through: ReadonlyMap<string, number>,
  lifts: ReadonlyMap<string, TabLift>,
  before: RunsBefore,
  asCut?: ReadonlySet<string>,
): Map<string, TabsGone> {
  const out = new Map<string, TabsGone>()
  ops = ops.filter(onAxisFace)
  for (const op of ops) {
    if (!isThroughGeometry(op) || op.skin !== undefined || !hasTabs(op)) continue
    const { thickness } = op.tabs
    const direction = op.direction ?? '+z'
    const extent = localStock(direction, stock).thickness
    const from = OPPOSITE[direction]
    const clears = clearsOf(ops, from, direction, op, stock, port, before, undefined, asCut)
    const deep = clears.filter((c) => extent - c.bottom <= thickness + EPSILON)
    if (deep.length === 0) {
      const own = tabsCutFromAbove(ops, op, stock, port, through, lifts, before, asCut)
      if (own !== undefined) out.set(op.id, own)
      continue
    }
    const rest = clears.filter((c) => !deep.includes(c))
    // the deepest level each tab is cleared to, by tab (`ProfileTabs.lifts`' order)
    const roots = port === undefined ? [] : tabRoots(op, stock, port)
    const reach = (layers: RegionLayer[]): { b: number; i: number }[] =>
      port === undefined
        ? [{ b: stackClearedDepth(layers, () => undefined, port), i: -1 }]
        : roots.flatMap((r, i) =>
            r === undefined ? [] : [{ b: stackTouchedDepth(layers, r, port), i }],
          )
    const all = reach(clears)
    // DF965: each tab's top, from its own lift
    const lift = lifts.get(op.id)
    const tabTop = (i: number) =>
      thickness + (lift?.tabs?.[i] ?? lift?.lift ?? 0) - (through.get(op.id) ?? extent)
    const gone = all.filter(
      ({ b, i }) =>
        extent - b <= thickness + EPSILON && tabTop(i) + extent - b < thickness - EPSILON,
    )
    if (gone.length === 0) continue
    const least = gone.reduce((a, g) => (g.b > a.b ? g : a))
    const left = extent - least.b
    out.set(op.id, {
      left: left < MIN_THROUGH ? 0 : left,
      holds: Math.max(0, Math.min(...gone.map(({ b, i }) => tabTop(i) + extent - b))),
      tabs: gone.length,
      count: all.length,
      by: deep
        .filter((d) => reach([...rest, d]).some(({ b }) => b >= d.bottom - EPSILON))
        .map((d) => d.id),
    })
  }
  return out
}

/**
 * DF1640: the tabs that cuts of the profile's own side reach down into: a pocket, a slot, a hole or
 * an opening that crosses the outline deeper than a tab's top.
 */
function tabsCutFromAbove(
  ops: readonly OperationGeometry[],
  op: Profile,
  stock: StockGeometry,
  port: Region2dPort | undefined,
  through: ReadonlyMap<string, number>,
  lifts: ReadonlyMap<string, TabLift>,
  before: RunsBefore,
  asCut?: ReadonlySet<string>,
): TabsGone | undefined {
  if (port === undefined) return undefined
  const { thickness } = op.tabs
  const direction = op.direction ?? '+z'
  const bottom = through.get(op.id) ?? localStock(direction, stock).thickness
  const holes = new Set([
    ...(asCut ?? []),
    ...ops.flatMap((o) => (o.kind === 'drilling' && o.bottom.kind !== 'through' ? [o.id] : [])),
  ])
  const clears = [
    ...clearsOf(ops, direction, direction, op, stock, port, before, before, holes),
    ...ops.flatMap((o): RegionLayer[] =>
      o.kind === 'drilling' &&
      o.bottom.kind === 'through' &&
      (o.direction ?? '+z') === direction &&
      before(o, op)
        ? [{ id: o.id, top: 0, bottom, region: lazy(() => holeRegion(o, stock, port)) }]
        : [],
    ),
  ]
  const lift = lifts.get(op.id)
  // each tab stands from the through depth (less its lift) up by its thickness
  const base = (i: number) => bottom - (lift?.tabs?.[i] ?? lift?.lift ?? 0)
  const lowest = Math.max(0, ...clears.map((c) => c.bottom))
  if (lowest <= bottom - thickness - (lift?.lift ?? 0) + EPSILON) return undefined
  const roots = tabRoots(op, stock, port)
  const depth = (layers: readonly RegionLayer[], r: Region) => stackTouchedDepth(layers, r, port)
  const all = roots.flatMap((r, i) =>
    r === undefined ? [] : [{ r, i, left: Math.max(0, base(i) - depth(clears, r)) }],
  )
  const gone = all.filter(({ left }) => left < thickness - EPSILON)
  if (gone.length === 0) return undefined
  const left = Math.min(...gone.map((g) => g.left))
  return {
    left: left < MIN_THROUGH ? 0 : left,
    holds: left < MIN_THROUGH ? 0 : left,
    tabs: gone.length,
    count: all.length,
    by: clears
      .filter((c) => gone.some(({ r, i }) => depth([{ ...c, top: 0 }], r) > base(i) - thickness))
      .map((c) => c.id),
    sameSide: true,
  }
}

/**
 * DF964, DF971: the clearings tabs and skins are measured from. What stays after the run (`stays`:
 * tabs, a skin no pass cuts) keeps its thickness only when the later setups' count as well
 * (`placed`: in the plan at all); a skin its skin pass cuts is gone by then.
 */
export const beforeStaying =
  (
    before: RunsBefore,
    stays: (op: OperationGeometry) => boolean,
    placed: RunsBefore = () => true,
  ): RunsBefore =>
  (a, b) =>
    stays(b) ? placed(a, b) : before(a, b)

/** The design's reading: its default setup order; tabs and a skin without a skin pass stay. */
export const defaultBeforeStaying: RunsBefore = beforeStaying(
  defaultRunsBefore,
  (op) => op.kind === 'profile' && (op.skin === undefined || isHeld(op)),
)

/**
 * DF964: the least material (mm) the opposite clearings leave at the slot or the part's wall of every
 * skinned profile where that is no more than its skin: cutting to the skin's top goes through there
 * (0: nothing was left to hold). `before` as in `tabLifts`. Without the port whole facings count.
 */
export function skinsGone(
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
  before: RunsBefore,
  asCut?: ReadonlySet<string>,
): Map<string, number> {
  const out = new Map<string, number>()
  ops = ops.filter(onAxisFace)
  for (const op of ops) {
    if (op.kind !== 'profile' || op.skin === undefined || op.roughing === true) continue
    const direction = op.direction ?? '+z'
    const extent = localStock(direction, stock).thickness
    const clears = clearsOf(
      ops,
      OPPOSITE[direction],
      direction,
      op,
      stock,
      port,
      before,
      undefined,
      asCut,
    )
    if (clears.length === 0) continue
    const bottom =
      port === undefined
        ? stackClearedDepth(clears, () => undefined, port)
        : Math.max(0, ...skinRoot(op, stock, port).map((r) => stackTouchedDepth(clears, r, port)))
    const left = extent - bottom
    if (left <= op.skin.thickness + EPSILON) out.set(op.id, left < MIN_THROUGH ? 0 : left)
  }
  return out
}

/** A pocket's region in its face frame, within the stock face rectangle. */
function pocketFaceRegion(
  op: Pocket,
  stock: StockGeometry,
  port: Region2dPort,
): Region | undefined {
  const local = localStock(op.direction ?? '+z', stock)
  return port
    .intersect(pocketRegion(op).region, rectangle(local.length, local.width))
    .mapOr(undefined, (r) => r)
}

/** A value computed on first use. */
function lazy<T>(f: () => T): () => T {
  let done = false
  let v: T | undefined
  return () => {
    if (!done) {
      v = f()
      done = true
    }
    return v as T
  }
}

/**
 * The material a cut meets (DF61), as z levels in its face frame (the stock face at 0): `top`
 * where the material over its whole region begins, when earlier cuts of its own direction cleared
 * deeper than its start level; `bottom` where the material over its whole region ends, when
 * earlier cuts from the opposite face cleared up into its depth. Absent: the cut's own start level
 * (top) or floor (bottom).
 */
export interface MaterialBand {
  readonly top?: number
  readonly bottom?: number
  /**
   * DF246: the column above `top` is air because a recut unit's as-cut removal cleared it (the
   * run's own cut, as deep less the rework margin): pocket entries rapid down to just above `top`
   * instead of feeding down from the retract plane. Only with `top`; other bands keep their
   * approach (byte-equal programs).
   */
  readonly airDown?: true
}

/**
 * Partial coverage of a pocket (DF61 follow-up): earlier cuts of its own direction cleared
 * `region` (a part of the pocket region, face frame) down to z `level`, below the band's top.
 * The toolpath wiring cuts the rest of the region down to `level` first and the whole region
 * from `level` down (`uncoveredRegion`, docs/modes/plan-v0.2.md#material-left-for-later-cuts-df61).
 */
export interface PartialCover {
  readonly level: number
  readonly region: Region
  /**
   * DF135 C4: an as-cut removal (a recut unit's) is among the clearings of `region`; when `level`
   * is the pocket's floor, the toolpath then cuts no whole-region pass at the floor.
   */
  readonly asCut?: true
}

/** A material band with the partial coverage of a pocket (plan side only; not a generator input). */
export interface MaterialCover extends MaterialBand {
  readonly partial?: PartialCover
}

/**
 * The material band of every facing, pocket, profile and drilling for which earlier cuts
 * (`before`, the machining order) cleared material over its **whole** region: facings, pockets
 * and blind profiles of its own direction above it (`top`) and, for a blind milled cut, of the
 * opposite direction below it (`bottom`; a through profile has its `throughDepth` for that, a
 * drilling gets no bottom). The region is the face rectangle (facing), the pocket region, the
 * profile's slot or the hole, clipped to the stock face rectangle. Openings (inside through
 * profiles without tabs) of an earlier setup (`setupBefore`) on the same axis clear their loop's
 * interior through the whole extent. A pocket also gets its best `partial` coverage below the
 * top. Coverage as `throughDepths`; without the port only facings count. Cuts without a band are
 * left out.
 * With `stack` (stock model SM-7) the top and the partial coverage read the region stack: the
 * claims of the cut's own direction, the truth's contours at the band depths, refuted claims out
 * (`RegionStackSource`); the bottom stays the claims'. Without it: the claims alone.
 */
export function materialBands(
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
  before: RunsBefore,
  setupBefore: RunsBefore = before,
  asCut?: ReadonlySet<string>,
  stack?: RegionStackSource,
): Map<string, MaterialCover> {
  const out = new Map<string, MaterialCover>()
  // SM-10b: cuts on a user plane are left out, as in `throughDepths`
  ops = ops.filter(onAxisFace)
  for (const op of ops) {
    // a chamfer or a Line (engraved-patterns.md E1) starts on material it does not clear first
    if (op.kind === 'chamfer' || op.kind === 'line') continue
    // DF234 LZ7, DF1359: a mark and a surface finish leave the solid as it is
    if (!removesMaterial(op)) continue
    const direction = op.direction ?? '+z'
    const local = localStock(direction, stock)
    const face = rectangle(local.length, local.width)
    const target = lazy((): Region | undefined => {
      if (op.kind === 'facing' && op.region === undefined) return face
      if (port === undefined) return undefined
      if (op.kind === 'facing') return pocketFaceRegion(regionPocket(op, op.region!), stock, port)
      if (op.kind === 'profile') return slotRegion(op, stock, port)
      if (op.kind === 'drilling') return holeRegion(op, stock, port)
      return pocketFaceRegion(op, stock, port)
    })
    // depths below the face where the cut starts and where its floor is (none: through, a hole)
    const start = op.kind === 'pocket' || op.kind === 'drilling' ? -op.onZ : 0
    const floor =
      op.kind === 'pocket' ? op.depth - op.onZ : op.kind === 'drilling' ? undefined : op.depth
    let top: number | undefined
    let airDown = false
    let partial: PartialCover | undefined
    const claims = withReworkMargin(
      clearsOf(ops, direction, direction, op, stock, port, before, setupBefore, asCut),
      asCut,
    )
    // SM-7: the region stack – the claims, with a truth its contours in and refuted claims out
    const same =
      stack === undefined
        ? claims
        : stackLayers(claims, stack(op, claims, stackDepths(claims, start, floor)))
    if (same.length > 0) {
      const cleared = stackClearedDepth(same, target, port)
      if (cleared > start + EPSILON) top = -cleared
      // DF246: an as-cut removal cleared the column (the band is deeper without it)
      if (top !== undefined && same.some((c) => isAsCutLayer(c, asCut))) {
        const without = same.filter((c) => !isAsCutLayer(c, asCut))
        airDown =
          without.length === 0 || stackClearedDepth(without, target, port) < cleared - EPSILON
      }
      const t = target()
      if (op.kind === 'pocket' && port !== undefined && t !== undefined && floor !== undefined)
        partial = stackPartialCover(port, same, t, Math.max(start, cleared), cleared, floor, asCut)
    }
    let bottom: number | undefined
    // a through pocket has its `throughDepth` for that, as a through profile
    if (floor !== undefined && !isThroughPocket(op)) {
      const opposite = OPPOSITE[direction]
      const below = withReworkMargin(
        clearsOf(ops, opposite, direction, op, stock, port, before, undefined, asCut),
        asCut,
      )
      if (below.length > 0) {
        const cleared = stackClearedDepth(below, target, port)
        const z = cleared - local.thickness
        if (cleared > EPSILON && z > -floor + EPSILON) bottom = z
      }
    }
    if (top !== undefined || bottom !== undefined || partial !== undefined)
      out.set(op.id, {
        ...(top === undefined ? {} : { top }),
        ...(airDown ? { airDown: true as const } : {}),
        ...(bottom === undefined ? {} : { bottom }),
        ...(partial === undefined ? {} : { partial }),
      })
  }
  return out
}

/**
 * The depths a cut's bands are read at (SM-7): its start, its floor and every claim's bottom,
 * ascending, one per `EPSILON`. A truth adds layers only at these depths, so the band edges stay
 * the claims' and the cut's own (never a level of the truth's float noise: the sliver rule,
 * docs/architecture/stock-model.md#slivers-at-band-edges).
 */
function stackDepths(
  claims: readonly RegionLayer[],
  start: number,
  floor: number | undefined,
): number[] {
  const all = [start, ...(floor === undefined ? [] : [floor]), ...claims.map((c) => c.bottom)]
    .filter((d) => d > EPSILON)
    .sort((a, b) => a - b)
  const out: number[] = []
  for (const d of all) if (out.length === 0 || d > out.at(-1)! + EPSILON) out.push(d)
  return out
}

/**
 * Profiles, drillings and pockets with their `throughDepth` set from `depths` (others: without
 * one), tabbed and skinned profiles with their `lift` from `lifts` (`tabLifts`). A bevel on a
 * skinned profile's edge ends above the skin's new top (DF964).
 */
export function withThroughDepths(
  ops: readonly OperationGeometry[],
  depths: ReadonlyMap<string, number>,
  lifts: ReadonlyMap<string, TabLift> = new Map(),
): OperationGeometry[] {
  // how far each skin's top moved up
  const raised = new Map<string, number>()
  const out = ops.map((op) => {
    if (op.kind !== 'profile' && op.kind !== 'drilling' && op.kind !== 'pocket') return op
    const { throughDepth, ...rest } = op
    const d = depths.get(op.id)
    const cut = throughDepth === d ? op : d === undefined ? rest : { ...rest, throughDepth: d }
    if (cut.kind !== 'profile') return cut
    const o = withTabLift(cut, lifts.get(op.id))
    if (op.kind === 'profile' && op.skin !== undefined && o.skin !== undefined) {
      const by = skinTopDepth(op.skin, throughDepth) - skinTopDepth(o.skin, d)
      if (by !== 0) raised.set(op.id, by)
    }
    return o
  })
  if (raised.size === 0) return out
  return out.map((op) => {
    if (op.kind !== 'chamfer' || !isLoopChamfer(op) || op.edge.depth === undefined) return op
    const by = raised.get(op.edgeOf)
    if (by === undefined) return op
    return { ...op, edge: { ...op.edge, depth: Math.max(op.edge.depth - by, MIN_THROUGH) } }
  })
}

/**
 * The profile with the `lift` of its tabs (DF953; each tab's `lifts`, DF965) or of its onion skin
 * (DF964; undefined: none); a profile its skin holds is cut to the skin's top over its
 * `throughDepth`.
 */
export function withTabLift(op: Profile, by: TabLift | undefined): Profile {
  const lift = by?.lift
  if (op.skin === undefined) {
    const lifts = by?.tabs
    if (op.tabs.lift === lift && sameLifts(op.tabs.lifts, lifts)) return op
    const { lift: _, lifts: __, ...tabs } = op.tabs
    return {
      ...op,
      tabs:
        lift === undefined
          ? tabs
          : { ...tabs, lift, ...(lifts === undefined ? {} : { lifts: [...lifts] }) },
    }
  }
  const { lift: was, ...bare } = op.skin
  const skin = was === lift ? op.skin : lift === undefined ? bare : { ...bare, lift }
  const depth = isHeld(op) ? skinTopDepth(skin, op.throughDepth) : op.depth
  if (skin === op.skin && depth === op.depth) return op
  return { ...op, skin, ...(depth === undefined ? {} : { depth }) }
}

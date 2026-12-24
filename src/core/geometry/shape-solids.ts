/**
 * Solids of shape operations (v0.3 G1): pockets of general regions (holes = islands) and profiles
 * on general loops and open paths – slots `outside` / `inside` / `on` (through or blind), tabs on
 * general loops – as labelled prisms in the operation's face frame.
 * Doc: docs/architecture/shapes.md#geometry-for-shape-operations, #implementation-g1
 *
 * Slot outlines come from the 2D port (offsets, `offsetPath`, booleans); prisms from `prism.ts`.
 */
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { LabelledMesh } from './loft'
import {
  AIR,
  localSolids,
  Table,
  type LocalMesh,
  type LocalNominal,
  type LocalSolids,
} from './local-solids'
import {
  OVERSHOOT,
  skinHeight,
  tabHeightAt,
  type OperationGeometry,
  type StockGeometry,
  type Vec2,
  type Vec3,
} from './model'
import { pocketRegion, profileChain, profileOutlines, shapeOutline, type Outline } from './outline'
import { tabOutline, tabStretches, type TabOutline } from './tab-hold'
import {
  chordCount,
  flattenLoop,
  flattenRegion,
  prismMesh,
  type FlattenSense,
  type PrismLabels,
  type Triangulate,
} from './prism'
import { generalTabBands } from './tab-bands'
import { ClipBoundary, clipLine } from './2d/clip-lines'
import { chainPointAt, closestOnChains, elementClosest, elementPointAt } from './2d/measure'
import {
  chainBounds,
  line,
  regionLoops,
  regionArea,
  reverseLoop,
  type Bounds2,
  type Element,
  type Loop,
  type Region,
} from './2d/model'
import type { Region2dPort } from './2d/port'
import { pushAll } from '../../shared/long-arrays'

/** What the general builders need besides the operation: the caps' triangulator and the 2D port. */
export interface ShapeSolidsContext {
  readonly triangulate: Triangulate
  readonly region2d: Region2dPort
}

type Pocket = Extract<OperationGeometry, { kind: 'pocket' }>
type Profile = Extract<OperationGeometry, { kind: 'profile' }>

const ORIGIN: Vec3 = [0, 0, 0]

const roleOf = (e: Element, i: number): string => `${e.kind === 'line' ? 'wall' : 'corner'}[${i}]`

/** `wall[i]` / `corner[i]` per element of `loops` (index across all loops), in element order. */
function elementRoles(table: Table, loops: readonly Loop[], first = 0): number[] {
  const out: number[] = []
  for (const l of loops)
    for (const e of l.elements) out.push(table.add(roleOf(e, first + out.length)))
  return out
}

function emptyShape(op: { id: string }): AppResult<never> {
  return fail('geometry.evaluation', `${op.id}: the shape has no area`, {
    issues: [{ path: ['shape'], rule: 'shapeEmpty', message: 'the shape has no area', params: {} }],
    where: 'shapeSolids',
  })
}

const regionOf = (loop: Loop): Region => ({ pieces: [{ outer: loop, holes: [] }] })

/** A prism of `region` flattened as `sense` says. */
function prism(
  region: Region,
  sense: FlattenSense,
  top: number,
  bottom: number,
  labels: PrismLabels,
  ctx: ShapeSolidsContext,
): AppResult<LabelledMesh> {
  return prismMesh(flattenRegion(region, sense), top, bottom, labels, ctx.triangulate)
}

/**
 * A pocket of a general region: the prism of the region (holes are islands at full height) from
 * `ov` above the stock face down to the floor; no floor fillet (`floorRadiusShape`, Q16).
 */
export function shapePocket(
  op: Pocket,
  ctx: ShapeSolidsContext,
  /** Pieces of the region that are not cut (`CutLimit`); the others keep their surface numbers. */
  uncut: readonly number[] = [],
): AppResult<LocalSolids> {
  const table = new Table()
  // a through pocket (patterns P4) has no floor: down past the opposite face, like a profile
  const floor = op.through === true ? AIR : table.add('floor')
  const { region } = pocketRegion(op)
  if (region.pieces.length === 0) return emptyShape(op)
  const all = elementRoles(table, regionLoops(region))
  const left = new Set(uncut)
  const cut: Region = { pieces: region.pieces.filter((_, i) => !left.has(i)) }
  if (cut.pieces.length === 0) return emptyShape(op)
  const kept = region.pieces.flatMap((p, i) =>
    regionLoops({ pieces: [p] }).flatMap((l) => l.elements.map(() => !left.has(i))),
  )
  const roles = all.filter((_, i) => kept[i])
  const zf = op.onZ - op.depth - (op.through === true ? OVERSHOOT : 0)
  return prism(
    cut,
    'shrink',
    OVERSHOOT,
    zf,
    { wall: (i) => roles[i]!, top: AIR, bottom: floor },
    ctx,
  ).map((mesh) => localSolids(op.id, table, { removal: [{ mesh, at: ORIGIN }] }))
}

/**
 * A profile on a general loop or open path (or a v0.1 contour that only the general builders
 * take: `on`, blind, tab positions):
 * - `outside`: removal = the loop grown by `slotWidth` (walls `offcut`), cut = the loop
 *   (circumscribed, walls by element);
 * - `inside`: removal = the loop (walls by element), cut = the loop shrunk by `slotWidth`
 *   (`offcut`); none when that is empty (the slot covers the opening: no tabs);
 * - `on`: removal = the band `slotWidth / 2` both sides of the loop (`offset` both ways) or path
 *   (`offsetPath`, round ends), walls labelled by the nearest element of the loop or path; a
 *   blind groove ends at `depth` below the stock face with a `floor`; so does a blind
 *   `outside` / `inside` slot (a step, DF53: docs/modes/design-v0.3.md#steps-blind-side-profiles-df53).
 * Tabs (closed loops cut through only) are retained offset bands across the slot.
 */
export function shapeProfile(
  op: Profile,
  stock: StockGeometry,
  ctx: ShapeSolidsContext,
): AppResult<LocalSolids> {
  const table = new Table()
  // a blind `on` groove, or a blind `outside`/`inside` slot: a step (DF53)
  const blind = op.depth !== undefined
  const offcut = op.side === 'on' ? AIR : table.add('offcut')
  // an onion skin's top is no floor: nothing stands on it
  const floor = blind ? table.add(op.skin === undefined ? 'floor' : 'skin') : AIR
  // FR6: each outline's slot and tabs, walls and tabs numbered on across the outlines
  const parts = {
    removal: [] as LocalMesh[],
    retained: [] as LocalMesh[],
    nominal: [] as LocalNominal<never>[],
  }
  const at = { element: 0, tab: 0 }
  for (const view of profileOutlines(op)) {
    const one = outlineSolids(view, stock, ctx, { table, offcut, floor, at })
    if (one.isErr()) return Err(one.unwrapErr())
    const p = one.unwrap()
    pushAll(parts.removal, p.removal)
    pushAll(parts.retained, p.retained)
    pushAll(parts.nominal, p.nominal)
  }
  return Ok(localSolids<never>(op.id, table, parts))
}

/** One outline's solids (`shapeProfile`), its labels from `labels` (`at` moves on past them). */
function outlineSolids(
  op: Profile,
  stock: StockGeometry,
  ctx: ShapeSolidsContext,
  labels: {
    readonly table: Table
    readonly offcut: number
    readonly floor: number
    readonly at: { element: number; tab: number }
  },
): AppResult<{ removal: LocalMesh[]; retained: LocalMesh[]; nominal: LocalNominal<never>[] }> {
  const port = ctx.region2d
  const { chain, closed } = profileChain(op)
  if (chain.elements.length === 0) return emptyShape(op)
  const { table, offcut, floor, at } = labels
  const s = op.slotWidth
  const T = stock.thickness
  const blind = op.depth !== undefined
  const roles = elementRoles(table, [chain], at.element)
  at.element += roles.length
  const shape = regionOf(chain)
  // removal: ov above the face down through (−T − ov) or to the blind floor
  const top = OVERSHOOT
  const bottom = blind ? -op.depth! : -T - OVERSHOOT
  const n = chain.elements.length
  // the slot as one ring region: its loops from the shape take the elements' roles, the others
  // are `offcut`. Flattened `shrink`, the shape side (a reversed hole for `outside`) comes out
  // circumscribed and the offcut side inscribed, as removal − kept side would; one prism instead
  // of a 3D boolean of two full-area prisms
  const rings: Region[] = []
  const ring = (region: Region, shapeAt: number, reversed: boolean): AppResult<LabelledMesh> => {
    rings.push(region)
    const wall = (i: number): number => {
      const j = i - shapeAt
      if (j < 0 || j >= n) return offcut
      return roles[reversed ? n - 1 - j : j]!
    }
    return prism(region, 'shrink', top, bottom, { wall, top: AIR, bottom: floor }, ctx)
  }

  let removal: AppResult<LabelledMesh>
  let covers = false
  switch (op.side) {
    case 'outside': {
      // the grown loop, its holes (voids the growth closed in), then the shape reversed
      const grown = port.offset(shape, -s)
      if (grown.isErr()) return Err(grown.unwrapErr())
      const pieces = grown.unwrap().pieces
      const p = pieces[0]
      if (pieces.length !== 1 || p === undefined) {
        const message = `profile ${op.id}: the grown loop is ${pieces.length} pieces`
        return fail('internal.unexpected', message, { where: 'shapeProfile' })
      }
      const shapeAt = [p.outer, ...p.holes].reduce((k, l) => k + l.elements.length, 0)
      const region = { pieces: [{ outer: p.outer, holes: [...p.holes, reverseLoop(chain)] }] }
      removal = ring(region, shapeAt, true)
      break
    }
    case 'inside': {
      const inset = port.offset(shape, s)
      if (inset.isErr()) return Err(inset.unwrapErr())
      const pieces = inset.unwrap().pieces
      covers = pieces.length === 0
      // the shape, the inset's loops reversed as holes (the slug)
      const holes = pieces.flatMap((q) => [reverseLoop(q.outer), ...q.holes.map(reverseLoop)])
      removal = ring({ pieces: [{ outer: chain, holes }] }, 0, false)
      break
    }
    case 'on': {
      const band = closed
        ? port
            .offset(shape, -s / 2)
            .andThen((g) => port.offset(shape, s / 2).andThen((i) => port.difference(g, i)))
        : port.offsetPath(chain, s / 2)
      removal = band.andThen((b) => {
        const labelOf = nearestElementLabels(b, chain, roles, s)
        return prism(b, 'shrink', top, bottom, { wall: labelOf, top: AIR, bottom: floor }, ctx)
      })
      break
    }
  }
  if (removal.isErr()) return Err(removal.unwrapErr())

  const retained: LocalMesh[] = []
  const nominal: LocalNominal<never>[] = []
  if (closed && !blind && !covers) {
    // along the loop; DF965: each with the height of its tab (`tabHeightAt`, resolved order)
    const stretches = tabStretches(op, stock)
      .map((stretch, n) => ({ stretch, height: tabHeightAt(op, n) }))
      .sort((a, b) => a.stretch.from - b.stretch.from)
    const slots = stretches.length > 0 ? tabSlots(op, chain, port) : undefined
    if (slots?.isErr()) return Err(slots.unwrapErr())
    const slotWall = slots && slotWallLabels(op.side, slots.unwrap().exact, chain, roles, offcut)
    const outline = tabOutline(op, stock)
    for (const [k, { stretch, height }] of stretches.entries()) {
      const i = at.tab + k
      const tab = shapeTab(
        op,
        outline,
        stretch,
        height,
        i,
        T,
        table,
        slots!.unwrap(),
        slotWall!,
        ctx,
      )
      if (tab.isErr()) return Err(tab.unwrapErr().withContext('tab', { index: i }))
      retained.push({ mesh: tab.unwrap().band, at: ORIGIN })
      nominal.push({
        region: `tab[${i}]`,
        parameter: 'tabs',
        mesh: { mesh: tab.unwrap().nominal, at: ORIGIN },
        minusRemoval: false,
      })
    }
  }
  // onion skin: what holds the part while the program runs, whether it stays (`pass` false) or a
  // skin pass cuts it at the end; another operation that cuts it frees the part early
  if (op.skin !== undefined && rings[0] !== undefined) {
    // on the bottom as the earlier setups leave it (DF50; `skin.lift`, DF964)
    const skinTop = -(op.throughDepth ?? T) + skinHeight(op.skin)
    const under = skinTop - op.skin.thickness
    const all = { wall: () => AIR, top: AIR, bottom: AIR }
    const skin = prism(rings[0], 'shrink', skinTop, under, all, ctx)
    if (skin.isErr()) return Err(skin.unwrapErr())
    nominal.push({
      region: 'skin',
      parameter: 'skin',
      mesh: { mesh: skin.unwrap(), at: ORIGIN },
      minusRemoval: false,
    })
  }
  at.tab += retained.length
  return Ok({ removal: [{ mesh: removal.unwrap(), at: ORIGIN }], retained, nominal })
}

/**
 * Wall labels of an `on` groove's band: each band element takes the role of the element of the
 * centre loop or path nearest to its midpoint (a grid over the centre elements' boxes keeps it
 * near-linear). Returns the label of band element `i` (index across the band's loops).
 */
function nearestElementLabels(
  band: Region,
  centre: Loop,
  roles: readonly number[],
  slotWidth: number,
): (i: number) => number {
  const els = centre.elements
  const reach = slotWidth / 2 + 0.1
  const boxes = els.map((e) => chainBounds([e])!)
  const all = chainBounds(els)!
  const cell = Math.max(slotWidth, 1)
  const cols = Math.max(1, Math.ceil((all.max[0] - all.min[0] + 2 * reach) / cell))
  const rows = Math.max(1, Math.ceil((all.max[1] - all.min[1] + 2 * reach) / cell))
  const cellOf = (x: number, y: number): [number, number] => [
    Math.min(cols - 1, Math.max(0, Math.floor((x - all.min[0] + reach) / cell))),
    Math.min(rows - 1, Math.max(0, Math.floor((y - all.min[1] + reach) / cell))),
  ]
  const grid = new Map<number, number[]>()
  boxes.forEach((b: Bounds2, k) => {
    const [c0, r0] = cellOf(b.min[0] - reach, b.min[1] - reach)
    const [c1, r1] = cellOf(b.max[0] + reach, b.max[1] + reach)
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        const key = r * cols + c
        const list = grid.get(key)
        if (list === undefined) grid.set(key, [k])
        else list.push(k)
      }
  })
  const nearest = (p: Vec2): number => {
    const [c, r] = cellOf(p[0], p[1])
    const candidates = grid.get(r * cols + c) ?? els.map((_, k) => k)
    let best = 0
    let bestD = Infinity
    for (const k of candidates) {
      const q = elementClosest(els[k]!, p)
      const d = Math.hypot(p[0] - q[0], p[1] - q[1])
      if (d < bestD) {
        bestD = d
        best = k
      }
    }
    return best
  }
  const labels = regionLoops(band).flatMap((l) =>
    l.elements.map((e) => roles[nearest(elementPointAt(e, 0.5).point)]!),
  )
  return (i) => labels[i] ?? AIR
}

/**
 * How far (mm) a tab's band reaches into the part, past the slot: enough over the chord tolerance
 * to join it, and little, since past a sharp corner of the part it comes out into the next slot.
 */
const PART_OVERSHOOT = 0.2

/** How near (mm) a point counts as on a line of the tab's or the slot's outline. */
const ON_LINE = 1e-4

/**
 * Which wall of the slot a chord lies on or touches (`exact`: the slot; a wall of the shape by its
 * element, else `offcut`); undefined for one clear of it. The slot ends there, so whatever such a
 * chord of a tab leaves in the part's mesh lies on that wall.
 */
function slotWallLabels(
  side: Profile['side'],
  exact: Region,
  chain: Loop,
  roles: readonly number[],
  offcut: number,
): (a: Vec2, b: Vec2) => number | undefined {
  const boundary = new ClipBoundary(exact)
  const onSlot = (p: Vec2): boolean =>
    boundary.near({ min: p, max: p }).some((e) => {
      const q = elementClosest(e, p)
      return Math.hypot(p[0] - q[0], p[1] - q[1]) <= ON_LINE
    })
  return (a, b) => {
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    const at = [mid, a, b].find(onSlot)
    if (at === undefined) return undefined
    const c = closestOnChains([chain], at)
    // a groove's walls are both the shape's, half its width off it
    return c !== undefined && (side === 'on' || c.distance <= ON_LINE) ? roles[c.element] : offcut
  }
}

/** Offsets (inward > 0) the slot spans: exactly, and with the tab's overshoot on both sides. */
function slotOffsets(op: Profile): { exact: [number, number]; grown: [number, number] } {
  const s = op.slotWidth
  const ov = OVERSHOOT
  switch (op.side) {
    case 'outside':
      return { exact: [-s, 0], grown: [-s - ov, PART_OVERSHOOT] }
    case 'inside':
      return { exact: [0, s], grown: [-PART_OVERSHOOT, s + ov] }
    case 'on':
      return { exact: [-s / 2, s / 2], grown: [-s / 2 - ov, s / 2 + ov] }
  }
}

/**
 * One tab on a general loop (docs/architecture/shapes.md#implementation-g1): the band T2's
 * toolpaths leave (`generalTabBands` of tab-bands.ts: per element of the stretch a quad or an
 * annular sector across the given offsets, end faces on the loop normals, sectors at the outer
 * side of corners; not bent on the medial axis), its pieces united by the 2D port and clipped to
 * the slot between true offsets of the loop. `band`: across
 * the slot plus `ov` on both sides, from below the stock bottom to the tab top (labels
 * `tab[i].top`, `tab[i].end[0|1]`, a wall of the slot it lies on or touches (`slotWallLabels`), else
 * `air`); `nominal`: exactly across the slot from the stock bottom (all `air`).
 */
/** The slot between true offsets of the loop, exact and grown by `ov` across (one per profile). */
interface TabSlots {
  readonly exact: Region
  readonly grown: Region
}

function tabSlots(op: Profile, loop: Loop, port: Region2dPort): AppResult<TabSlots> {
  const shape = regionOf(loop)
  const { exact, grown } = slotOffsets(op)
  const offset = (d: number): AppResult<Region> => (d === 0 ? Ok(shape) : port.offset(shape, d))
  const slotOf = ([lo, hi]: [number, number]): AppResult<Region> =>
    offset(lo).andThen((o) => offset(hi).andThen((i) => port.difference(o, i)))
  return slotOf(exact).andThen((e) => slotOf(grown).map((g) => ({ exact: e, grown: g })))
}

/**
 * How much wider (mm, each side) a tab band is built than the slot that clips it: well above the
 * port's epsilons and below the chord tolerance.
 */
const TAB_CLIP_MARGIN = 1e-3
/** Where the clip comes out wrong, the tab is tried this much wider (mm, each end), in order. */
const TAB_CLIP_NUDGES = [5e-4, 1e-3, 2e-3]

/**
 * A tab's band clipped to the slot between true offsets: near a corner the band's side reaches past
 * the slot, into material the slot never cut. It is built `TAB_CLIP_MARGIN` wider on both sides, so
 * its sides never coincide with the slot's loops (the port's intersection of coincident boundaries
 * can come out empty: v0.3 known issue, tabs on the enclosure outline). `exact`, the nominal tab, is
 * the grown band clipped again, for the same reason.
 *
 * An end of the band within ≈ 1e-5 mm of a vertex of the slot can still turn the intersection into
 * the whole slot (DF1292): a clip that is empty or larger than what was clipped is made again with
 * the ends moved off that vertex, and never used.
 */
function clipTab(
  loop: Loop,
  stretch: { readonly from: number; readonly to: number },
  lo: number,
  hi: number,
  slots: TabSlots,
  port: Region2dPort,
): AppResult<TabSlots & { readonly from: number; readonly to: number }> {
  const m = TAB_CLIP_MARGIN
  const clip = (region: Region, slot: Region): AppResult<Region> =>
    port.intersect(region, slot).andThen((r) => {
      const [area, most] = [regionArea(r), regionArea(region)]
      if (r.pieces.length > 0 && area <= most + m) return Ok(r)
      const message = `a tab's band of ${most} mm² came out of the 2D library as ${area} mm²`
      return fail('geometry.evaluation', message, {
        issues: [{ path: [], rule: 'tabClip', message, params: { area, most } }],
        where: 'clipTab',
      })
    })
  const attempt = (nudge: number) => {
    const [from, to] = [stretch.from - nudge, stretch.to + nudge]
    const band = generalTabBands(loop, [(from + to) / 2], to - from, lo - m, hi + m)[0]!
    return port
      .normalise(band.map((p) => p.loop))
      .andThen((b) => clip(b, slots.grown))
      .andThen((grown) => clip(grown, slots.exact).map((exact) => ({ from, to, grown, exact })))
  }
  const first = attempt(0)
  // other failures of the port (a trap) are no matter of where the ends are
  const wrong = (r: typeof first) =>
    r.isErr() && r.unwrapErr().issues?.some((i) => i.rule === 'tabClip') === true
  if (!wrong(first)) return first
  for (const nudge of TAB_CLIP_NUDGES) {
    const r = attempt(nudge)
    if (!wrong(r)) return r
  }
  return first
}

function shapeTab(
  op: Profile,
  { chain: loop, into }: Pick<TabOutline, 'chain' | 'into'>,
  stretch: { readonly from: number; readonly to: number },
  height: number,
  index: number,
  T: number,
  table: Table,
  slots: TabSlots,
  slotWall: (a: Vec2, b: Vec2) => number | undefined,
  ctx: ShapeSolidsContext,
): AppResult<{ band: LabelledMesh; nominal: LabelledMesh }> {
  const port = ctx.region2d
  const across = slotOffsets(op).grown
  // the part is on the loop's left: past `hi` for an outside profile, past `lo` for an inside one
  const lo = across[0] - (op.side === 'inside' ? into : 0)
  const hi = across[1] + (op.side === 'outside' ? into : 0)
  const clipped = clipTab(loop, stretch, lo, hi, slots, port)
  if (clipped.isErr()) return Err(clipped.unwrapErr())
  // `slot`, the exact slot where the band is: on the band's boundary, inside it ⇔ inside the slot,
  // and tested against a few elements instead of the whole slot's (once per band chord)
  const { from, to, grown: bandRegion, exact: slot } = clipped.unwrap()
  const p0 = chainPointAt(loop, from, true)
  const p1 = chainPointAt(loop, to, true)
  if (p0.isErr()) return Err(p0.unwrapErr())
  if (p1.isErr()) return Err(p1.unwrapErr())
  const start = p0.unwrap()
  const end = p1.unwrap()
  const slotBoundary = new ClipBoundary(slot)

  const topFace = table.add(`tab[${index}].top`)
  const ends = [table.add(`tab[${index}].end[0]`), table.add(`tab[${index}].end[1]`)] as const
  // a wall chord on the normal line through a stretch end is that end face (the nearer end when
  // both lines hold it); bends count as end faces (docs/architecture/geometry.md)
  const offLine = (f: { point: Vec2; tangent: Vec2 }, q: Vec2): number =>
    Math.abs((q[0] - f.point[0]) * f.tangent[0] + (q[1] - f.point[1]) * f.tangent[1])
  const wall = (_: number, a: Vec2, b: Vec2): number => {
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    const dist = (f: { point: Vec2 }) => Math.hypot(mid[0] - f.point[0], mid[1] - f.point[1])
    const hits = [0, 1].filter((k) => {
      const f = k === 0 ? start : end
      return offLine(f, a) <= ON_LINE && offLine(f, b) <= ON_LINE
    })
    // off both normal lines: a face inside the slot (a bend where the band's pieces meet at a
    // corner, or the band's side where the slot is wider than it, by a corner) belongs to the
    // nearer end face. Any part inside counts: such a side leaves the slot partway (DF1292).
    // Outside the slot it is air, or the wall of the slot it lies on
    if (hits.length === 0)
      return clipLine([line(a, b)], false, slotBoundary) === 'outside'
        ? (slotWall(a, b) ?? AIR)
        : ends[dist(start) <= dist(end) ? 0 : 1]
    const k = hits.length === 1 || dist(start) <= dist(end) ? hits[0]! : hits[1]!
    return ends[k]!
  }
  // tabs stand on the material left under the slot (`throughDepth`, DF50; `tabs.lift`, DF953;
  // this tab's own, DF965)
  const tabTop = -(op.throughDepth ?? T) + height
  const floor = tabTop - op.tabs.thickness
  const band = prism(
    bandRegion,
    'shrink',
    tabTop,
    -T - 2 * OVERSHOOT,
    { wall, top: topFace, bottom: AIR },
    ctx,
  )
  const nominal = prism(
    slot,
    'shrink',
    tabTop,
    floor,
    { wall: () => AIR, top: AIR, bottom: AIR },
    ctx,
  )
  return band.andThen((m) => nominal.map((n) => ({ band: m, nominal: n })))
}

/** Chords one evaluation builds within its 50 ms budget (spike S3, D29); `dfm.shapeHeavy` above. */
export const SHAPE_CHORD_BUDGET = 3000

/**
 * Chords of a shape's own loops or path at the chord tolerance: the evaluation cost measure of
 * `dfm.shapeHeavy` (docs/modes/design-v0.3.md#dfm-checks-for-shapes; ≈ 3 000 chords per 50 ms).
 */
export function outlineChords(outline: Outline): number {
  if (outline.kind === 'path') return flattenLoop(outline.path, 'shrink').points.length
  return chordCount(flattenRegion(outline.region, 'shrink'))
}

/** Chords of a pocket's or profile's shape (`outlineChords` of its placed outline). */
export const shapeChords = (op: Pocket | Profile): number => outlineChords(shapeOutline(op.shape))

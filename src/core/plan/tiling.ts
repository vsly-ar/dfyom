/**
 * Tiling (alignment phase 3, hardening DF184): a setup whose stock is longer than the machine
 * travel along X or Y becomes N consecutive tile setups pushed along that axis. Layout, the
 * tiles' clips, tiling and removing it, the follow rule of tile copies and the findings.
 * Doc: docs/modes/tiling.md
 *
 * Pure: plain DTOs and numbers (mm), setup frame unless said otherwise. Headless.
 */
import { chainLength, chainPointAt, chainSampler } from '../geometry/2d/measure'
import type { Region2dPort } from '../geometry/2d/port'
import { localStock } from '../geometry/face'
import { profileChain, profileOutlines } from '../geometry/outline'
import { resolveProfileTabs } from '../geometry/tab-hold'
import { unapplyPlacement, type Vec2 } from '../geometry/model'
import { bedPatternMm, bedPitch, type BedHole } from '../library/bed'
import type { Machine } from '../library/machine'
import type { TileClip } from '../toolpath/tile-clip'
import {
  aidFootprint,
  clearedAt,
  faceToSetup,
  isAid,
  markDepth,
  partGeometry,
  partOutline,
  setupToPart,
  setupXY,
  stockSizeOf,
  touchesPart,
} from './aids'
import { setupZero } from './alignment'
import { AID, type AidDTO, type AlignmentPointDTO } from './alignment.dto'
import type { PlanWarning } from './checks'
import { planOpLabel } from './labels'
import { setupFrameOf } from './setup-frame'
import { setupDirection } from './setups'
import { stockInFrame } from '../stock/frames'
import type { LoadedPlan } from './plan'
import {
  zRefHolders,
  type PlacementDTO,
  type PlanDTO,
  type PlanOperationDTO,
  type SetupDTO,
} from './plan.dto'
import { TILING, type TileAxis, type TileDTO } from './tiling.dto'
import { shiftedBedHole } from './workholding/bed-bolts'

const EPS = 1e-9
const axisIndex = (axis: TileAxis): 0 | 1 => (axis === 'x' ? 0 : 1)
const fmt = (mm: number): string => String(Math.round(mm * 100) / 100 || 0)
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/**
 * The depth a tile mark may need cleared to vanish (mm): the Ø 1 mm mark of a 60° V-bit, the
 * deepest common one (docs/modes/tiling.md#islands-for-marks-tg-246).
 */
export const TILE_MARK_DEPTH = markDepth(AID.markDiameter, 60)

// ── layout ──────────────────────────────────────────────────────────────────────────────────

export interface TileLayout {
  readonly window: number
  readonly step: number
  readonly count: number
}

/** Why a layout is refused (`plan.tiling` rules, docs/modes/tiling.md#layout). */
export type LayoutRefusal = 'fits' | 'tooMany' | 'range' | 'margin'

/**
 * The tiles over `length` mm of cut extent on `travel` mm: `window = travel − 2 × margin`,
 * `step = window − overlap`, the fewest tiles with `(n − 1) × step + window ≥ length`.
 */
export function tileLayout(
  length: number,
  travel: number,
  overlap: number,
  margin: number,
): TileLayout | LayoutRefusal {
  const window = travel - 2 * margin
  if (window <= 0) return 'margin'
  if (overlap < TILING.overlapMin - EPS || overlap > window / 2 + EPS) return 'range'
  if (length <= window + EPS) return 'fits'
  const step = window - overlap
  const count = Math.max(2, Math.ceil((length - window) / step - EPS) + 1)
  if (count > TILING.countMax) return 'tooMany'
  return { window, step, count }
}

/**
 * Hardening DF198 BH6 (docs/modes/bed-hole-pattern.md#5-tile-pushes-in-whole-pitches): on a bed
 * with a hole `pitch` along the axis the step is rounded down to whole pitches, so the stock's
 * holes land on the bed's holes again: `step = floor((window − overlap) / pitch) × pitch`, the
 * overlap grows by the remainder (`asked` keeps the entered one) and the count follows. Unchanged
 * without a pitch, for a whole-pitch step, and for a step under one pitch (`stepUnderPitch`).
 */
export function pitchLayout(
  length: number,
  layout: TileLayout,
  pitch: number | undefined,
): (TileLayout & { readonly overlap: number; readonly asked?: number }) | 'tooMany' {
  const overlap = layout.window - layout.step
  if (pitch === undefined || layout.step < pitch - EPS) return { ...layout, overlap }
  const holes = Math.floor(layout.step / pitch + 1e-6)
  const step = r3(holes * pitch)
  if (step >= layout.step - 1e-6) return { ...layout, overlap }
  const count = Math.max(2, Math.ceil((length - layout.window) / step - EPS) + 1)
  if (count > TILING.countMax) return 'tooMany'
  return { window: layout.window, step, count, overlap: r3(layout.window - step), asked: overlap }
}

export const tileStep = (t: TileDTO): number => t.window - t.overlap

/** Tile `k`'s window on the axis (setup frame). */
export function tileWindow(t: TileDTO, k = t.index): [number, number] {
  const a = t.start + k * tileStep(t)
  return [a, a + t.window]
}

/** The ownership boundary between tiles `k` and `k + 1` (the middle of their overlap). */
export const tileBoundary = (t: TileDTO, k: number): number =>
  t.start + (k + 1) * tileStep(t) + t.overlap / 2

/** The tile's clip in its WCS (the setup frame less the work zero `zero`). */
export function tileClipOf(t: TileDTO, zero: Vec2, deferred = false): TileClip {
  const z = zero[axisIndex(t.axis)]
  const [w0, w1] = tileWindow(t)
  return {
    axis: axisIndex(t.axis),
    ...(t.index === 0 ? {} : { from: tileBoundary(t, t.index - 1) - z }),
    ...(t.index === t.count - 1 ? {} : { to: tileBoundary(t, t.index) - z }),
    reachFrom: w0 - t.margin - z,
    reachTo: w1 + t.margin - z,
    seam: t.seam,
    lead: TILING.leadShare * t.overlap,
    ...(deferred ? { deferred } : {}),
  }
}

/**
 * DF224: whether a tiled setup's operation comes after another one of the setup (an aid does not
 * count): past its tile's later boundary the material is then not what it was planned over, so
 * its lead stops at the seam there (`TileClip.deferred`). Copies follow tile 1's order.
 * Doc: docs/modes/tiling.md#material-past-the-boundary-df224
 */
export function tileDeferred(setup: SetupDTO, planOperationId: string): boolean {
  const i = setup.operations.findIndex((o) => o.id === planOperationId)
  return setup.operations.slice(0, Math.max(0, i)).some((o) => o.source !== 'aid')
}

/**
 * The cut extent on the axis (docs/modes/tiling.md#layout): the part's outline seen in the setup
 * grown by 5 mm and clamped to the stock; the stock without an outline. A tilted setup's reads its
 * resolved frame (`tiltedCutExtent`).
 */
export function cutExtent(
  plan: LoadedPlan,
  setup: SetupDTO,
  axis: TileAxis,
  port?: Region2dPort,
): [number, number] {
  const i = axisIndex(axis)
  if (setup.plane !== undefined) return tiltedCutExtent(plan, setup, i, port)
  const size = setupXY(setup, stockSizeOf(plan))[i]
  const outline = partOutline(plan, setup, port)
  if (outline === undefined) return [0, size]
  let lo = Infinity
  let hi = -Infinity
  for (const ring of outline)
    for (const p of ring) {
      lo = Math.min(lo, p[i])
      hi = Math.max(hi, p[i])
    }
  if (!Number.isFinite(lo)) return [0, size]
  return [Math.max(0, lo - 5), Math.min(size, hi + 5)]
}

/**
 * Stock model SM-10 (docs/architecture/stock-model.md#sm-10h-implemented, "cutExtent"): a tilted
 * setup's cut extent along the machine's X (`i` 0) or Y (1), measured from the posed stock's low
 * side (the placement's `[0, stock]`, `setupPosedSize`). The outline outlines the part along its
 * base face's axis (a through profile), so the part is the outline's prism through the stock: its
 * corners turned into the setup's resolved frame (WCS), grown by 5 mm and clamped to the posed
 * stock; the whole posed stock without an outline.
 */
export function tiltedCutExtent(
  plan: LoadedPlan,
  setup: SetupDTO,
  i: 0 | 1,
  port?: Region2dPort,
): [number, number] {
  const stock = stockSizeOf(plan)
  // the frame at the corner zero: the extent is measured from the posed box, not the zero
  const frame = setupFrameOf(setup, plan, [0, 0])
  const box = stockInFrame(frame.wcs, stock)
  const size = box.hi[i] - box.lo[i]
  const outline = partOutline(plan, setup, port)
  if (outline === undefined) return [0, size]
  const depth = localStock(setupDirection(setup), stock).thickness
  let lo = Infinity
  let hi = -Infinity
  for (const ring of outline)
    for (const p of ring)
      for (const z of [0, -depth]) {
        const w = unapplyPlacement(frame.part, setupToPart(setup, stock, [p[0], p[1], z]))[i]!
        lo = Math.min(lo, w - box.lo[i])
        hi = Math.max(hi, w - box.lo[i])
      }
  if (!Number.isFinite(lo)) return [0, size]
  return [Math.max(0, lo - 5), Math.min(size, hi + 5)]
}

/**
 * The setup's work zero `zero` (`setupZero`, from the corner the setup frame starts at) in the
 * placement's frame: an axis setup's as it is; a tilted setup's from the posed stock's low side
 * (the WCS's corner lies inside its posed box when the stock reaches before the plane's corner).
 */
export function placementZero(
  plan: LoadedPlan,
  setup: SetupDTO,
  zero: readonly [number, number],
): Vec2 {
  if (setup.plane === undefined) return [zero[0], zero[1]]
  const box = stockInFrame(setupFrameOf(setup, plan, [0, 0]).wcs, stockSizeOf(plan))
  return [zero[0] - box.lo[0], zero[1] - box.lo[1]]
}

// ── tiling a setup ──────────────────────────────────────────────────────────────────────────

export interface TilingOptions {
  readonly axis: TileAxis
  readonly overlap: number
  readonly margin: number
  readonly seam: number
  readonly aids?: TileDTO['aids']
  readonly islands?: false
  /** The overlap entered when `pitchLayout` grew `overlap` (BH6). */
  readonly asked?: number
  /** Overlap holes: whether one of radius `r` at `p` keeps clear of every cut (DF812). */
  readonly clearOfCuts?: (p: Vec2, r: number) => boolean
}

/** The plan machine's bed holes and their pitch along the tiled axis (BH6: the copies' bolts). */
export interface TilingBed {
  readonly holes: readonly BedHole[]
  readonly pitch?: number | undefined
}

/**
 * Whether a setup is placed on the machine on either axis (BH6: only a placed setup's push is
 * rounded to the bed's pitch; an unplaced one tiles as before).
 */
export const isPlaced = (s: Pick<SetupDTO, 'placement'>): boolean =>
  s.placement?.x !== undefined || s.placement?.y !== undefined

/** The machine's bed for tiling along `axis` (BH6); undefined without a pattern. */
export function tilingBed(machine: Machine, axis: TileAxis): TilingBed | undefined {
  if (machine.bed.isNone()) return undefined
  return {
    holes: machine.bedHoles(),
    pitch: bedPitch(bedPatternMm(machine.bed.unwrap()), axisIndex(axis)),
  }
}

/** Ids for the new records. */
export interface TileIds {
  setup(): string
  op(): string
}

/** A tiling aid is recognized by its name (docs/modes/tiling.md#overlap-aids-t4). */
const TILE_AID = /^Tile (mark|hole) \d+$/
export const isTileAid = (op: PlanOperationDTO): boolean =>
  isAid(op) && TILE_AID.test(op.aid?.name ?? '')

/** The plan with the group of `groupId` untiled: copies, their tile aids and points gone. */
export function untile(plan: PlanDTO, groupId: string): PlanDTO {
  const next = copy(plan)
  const removed = new Set(
    next.setups.filter((s) => s.tile?.group === groupId && s.tile.index > 0).map((s) => s.id),
  )
  next.setups = next.setups.filter((s) => !removed.has(s.id))
  const leader = next.setups.find((s) => s.id === groupId)
  if (leader !== undefined) {
    delete leader.tile
    leader.operations = leader.operations.filter((o) => !isTileAid(o))
    for (const o of leader.operations) delete o.tileOf
  }
  return next
}

/**
 * The plan with setup `setupId` tiled (re-tiled when it leads a group): tile 1 keeps its
 * operations, tiles 2..N copy them (`tileOf`), every tile copies tile 1's workholding, tile k
 * cuts the overlap aids that tile k + 1 aligns and zeroes on (docs/modes/tiling.md#model).
 * Returns the plan and the new aid operation ids (for tool resolution).
 */
export function tileSetup(
  plan: LoadedPlan,
  setupId: string,
  layout: TileLayout & { start: number },
  o: TilingOptions,
  ids: TileIds,
  port?: Region2dPort,
  bed?: TilingBed,
): { plan: PlanDTO; aidIds: string[] } {
  const base = untile(plan.dto, setupId)
  const at = base.setups.findIndex((s) => s.id === setupId)
  const leader = base.setups[at]!
  const tile: TileDTO = {
    group: leader.id,
    index: 0,
    count: layout.count,
    axis: o.axis,
    window: layout.window,
    start: layout.start,
    overlap: o.overlap,
    ...(o.asked === undefined ? {} : { asked: o.asked }),
    margin: o.margin,
    seam: o.seam,
    ...(o.aids === undefined ? {} : { aids: o.aids }),
    ...(o.islands === undefined ? {} : { islands: o.islands }),
  }
  leader.tile = tile
  // TG #559: tile 1's zero must lie in its reach (the operator touches it off there): a zero
  // outside it (the stock corner when the cut starts further along) moves onto the window start,
  // keeping the other axis; stored touch-off spots move with it (alignment.md, S3)
  const before = plan.setups.find((s) => s.id === setupId)
  const moved =
    before === undefined ? undefined : zeroIntoReach(setupZero(plan, before, port), tile)
  if (moved !== undefined) {
    leader.zero = { at: moved.at }
    for (const { zRef } of zRefHolders(leader))
      if (zRef?.at !== undefined)
        zRef.at = [r3(zRef.at[0] - moved.by[0]), r3(zRef.at[1] - moved.by[1])]
  }
  const work = leader.operations.filter((p) => !isAid(p))
  const tiles: SetupDTO[] = [leader]
  for (let k = 1; k < layout.count; k++) {
    const { operations: _ops, alignment: _al, zero: _z, tile: _t, passes: _p, ...rest } = leader
    tiles.push({
      ...copy(rest),
      id: ids.setup(),
      name: `${leader.name}, tile ${k + 1}`,
      tile: { ...tile, index: k },
      ...withPlacement(tilePlacement(leader.placement, tile, k)),
      ...tileWorkholding(rest.workholding, tile, k, bed),
      // the spot is each tile's own (TG #559): copies keep the surface, not tile 1's spot
      // a tile copy's passes are tile 1's (passes/persisted.ts); the tile's own aids get theirs
      passes: [],
      operations: work.map((p) => ({
        ...withZRef(
          copy(p),
          p.zRef?.surface === undefined ? undefined : { surface: p.zRef.surface },
        ),
        id: ids.op(),
        tileOf: p.id,
      })),
    })
  }
  // the overlap aids: tile k cuts them at the end of its list, tile k + 1 zeroes on the first
  const aidIds: string[] = []
  const used = new Set(base.setups.flatMap((s) => (s.alignment ?? []).map((p) => p.id)))
  const pointId = () => {
    let n = 1
    while (used.has(`al${n}`)) n++
    used.add(`al${n}`)
    return `al${n}`
  }
  const sized = { ...plan, dto: base } as LoadedPlan
  let counter = 0
  // DF197: tile k's zero, which its reach across the axis is laid from (tile 1: its zero after
  // the move above; tile k + 1: Witness mark 1 of the overlap before)
  let zero: Vec2 = moved?.at ?? (before === undefined ? [0, 0] : setupZero(plan, before, port))
  for (let k = 0; k + 1 < layout.count; k++) {
    const reach = acrossReach(sized, leader, tile, zero[1 - axisIndex(tile.axis)]!, port)
    const { spots } = overlapSpots(sized, leader, tile, k, reach, port, o.clearOfCuts)
    zero = spots[0]
    const ops = spots.map((spot) => {
      counter++
      const aid: AidDTO =
        tile.aids === 'holes'
          ? {
              kind: 'registrationHole',
              name: `Tile hole ${counter}`,
              center: spot,
              diameter: AID.holeDiameter,
            }
          : { kind: 'witnessMark', name: `Tile mark ${counter}`, at: spot }
      const op: PlanOperationDTO = {
        id: ids.op(),
        designOperationIds: [],
        source: 'aid',
        aid,
        // DF192: the calculator's feeds at the mark's own depth, not the tool's preset (one for
        // its usual chamfers, whose chip runs thick on a 1 mm spot); a preset when it has no data:
        // an aid's default pass is in auto mode (passes/persisted.ts)
      }
      aidIds.push(op.id)
      return op
    })
    tiles[k]!.operations.push(...ops)
    const points: AlignmentPointDTO[] = ops.map((op) => ({
      id: pointId(),
      source: { aid: op.id },
    }))
    const next = tiles[k + 1]!
    next.alignment = points
    next.zero = { point: points[0]!.id }
  }
  base.setups.splice(at, 1, ...tiles)
  return { plan: base, aidIds }
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000

/**
 * DF198 SP2: tile k's placement on the machine from tile 1's (docs/modes/stock-placement.md#tiling):
 * across the axis the same (the push keeps the stock against the same fence), along it tile 1's
 * less k × step (the push moves the stock back by a step per tile); undefined when tile 1 is not
 * placed.
 */
export function tilePlacement(
  first: PlacementDTO | undefined,
  t: TileDTO,
  k: number,
): PlacementDTO | undefined {
  if (first === undefined) return undefined
  const along = first[t.axis]
  if (along === undefined) return { ...first }
  return { ...first, [t.axis]: r3(along - k * tileStep(t)) || 0 }
}

const withPlacement = (p: PlacementDTO | undefined): { placement?: PlacementDTO } =>
  p === undefined ? {} : { placement: p }

/**
 * Hardening DF198 BH6: tile k's copy of tile 1's workholding (TL-K): every item as entered, a bed
 * bolt on the same stock spot, so in the hole k × step further towards −axis (`shiftedBedHole`;
 * kept in its hole when the spot falls between holes). Docs/modes/bed-hole-pattern.md#5-tile-pushes-in-whole-pitches
 */
function tileWorkholding(
  items: SetupDTO['workholding'],
  t: TileDTO,
  k: number,
  bed: TilingBed | undefined,
): { workholding?: SetupDTO['workholding'] } {
  if (items === undefined) return {}
  const by = k * tileStep(t)
  return {
    workholding: items.map((item) => {
      const next = copy(item)
      if (next.kind !== 'screw' || next.hole === undefined || bed === undefined) return next
      const hole = shiftedBedHole(bed.holes, next.hole, t.axis, by, bed.pitch)
      if (hole !== undefined) next.hole = hole
      return next
    }),
  }
}

/**
 * Where a tile's zero goes when `zero` (setup frame) lies outside the tile's reach on its axis:
 * the window start rounded up to 1 mm (its end for a zero past it), the other axis kept; `by` is
 * the move. Undefined when the zero is in reach. Doc: docs/modes/tiling.md#run-t5
 */
export function zeroIntoReach(
  zero: Vec2,
  t: TileDTO,
): { at: [number, number]; by: Vec2 } | undefined {
  const i = axisIndex(t.axis)
  const [w0, w1] = tileWindow(t)
  const v = zero[i]
  if (v >= w0 - t.margin - EPS && v <= w1 + t.margin + EPS) return undefined
  const to = v < w0 ? Math.min(Math.ceil(w0 - EPS), w1) : Math.max(Math.floor(w1 + EPS), w0)
  const at: [number, number] = i === 0 ? [to, zero[1]] : [zero[0], to]
  return { at, by: [at[0] - zero[0], at[1] - zero[1]] }
}

/**
 * The two spots of the overlap aids between tiles k and k + 1 (setup frame): along the axis
 * `b_k + markShare × overlap`, across one near each edge, from 8 mm in, stepping inward until
 * clear of the part, and within `reach` across (DF197; docs/modes/tiling.md#overlap-aids-t4).
 * `waste`: each side's spot when it lies in the waste, undefined where the overlap has none.
 */
function overlapSpots(
  plan: LoadedPlan,
  setup: SetupDTO,
  t: TileDTO,
  k: number,
  reach: readonly [number, number] | undefined,
  port?: Region2dPort,
  clearOfCuts?: (p: Vec2, r: number) => boolean,
): {
  readonly spots: [[number, number], [number, number]]
  readonly waste: readonly [[number, number] | undefined, [number, number] | undefined]
} {
  const i = axisIndex(t.axis)
  const j = 1 - i
  const size = setupXY(setup, stockSizeOf(plan))
  const along = tileBoundary(t, k) + TILING.markShare * t.overlap
  const across = size[j]!
  const outline = partOutline(plan, setup, port)
  const r = (t.aids === 'holes' ? AID.holeDiameter : AID.markDiameter) / 2 + REACH_RING
  const spotAt = (c: number): [number, number] => (i === 0 ? [along, c] : [c, along])
  const inWaste = (c: number, ring = r) => {
    const p = spotAt(c)
    if (touchesPart({ a: p, b: p, r: ring }, outline, size)) return false
    // DF812: a slot is wider than the ring kept around a hole
    return t.aids !== 'holes' || clearOfCuts?.(p, AID.holeDiameter / 2) !== false
  }
  // islands (TG #246): on the part where the next tile clears at least the mark's depth
  const islands = t.aids !== 'holes' && t.islands !== false
  const island = (c: number) =>
    islands && clearedAt(plan, setup, spotAt(c), AID.markDiameter / 2, TILE_MARK_DEPTH, port)
  // 8 mm in, else nearer the edge (down to 4 mm), else further in up to the middle
  const tries = [8, 7, 6, 5, 4]
  for (let d = 9; d <= across / 2; d += 1) tries.push(d)
  // DF1440: a border too narrow for the ring still takes a mark, 1 mm from the part. The slot cut
  // beside the part must end before it: only where the profiles' lead stops well short of it
  const narrow =
    t.aids !== 'holes' && (TILING.markShare - TILING.leadShare) * t.overlap >= NARROW_LEAD
      ? NARROW_TRIES
      : []
  const narrowRing = AID.markDiameter / 2 + NARROW_RING
  // DF197: the aid with its ring inside the tile's reach across (none without a machine)
  const reachable = (c: number) => reach === undefined || inReach(c, r, reach)
  const wasteAt = (edge: number, dir: 1 | -1): number | undefined => {
    const at = (list: readonly number[], ring: number) =>
      list.map((d) => edge + dir * d).find((c) => reachable(c) && inWaste(c, ring))
    return at(tries, r) ?? at(narrow, narrowRing)
  }
  const onPart = (edge: number, dir: 1 | -1): number => {
    for (const d of tries)
      if (reachable(edge + dir * d) && island(edge + dir * d)) return edge + dir * d
    // neither: 8 mm in (moved into the reach when it has room), `markOnPart` or
    // `markOutsideReach` says so
    const c = edge + dir * 8
    if (reach === undefined || reach[1] - reach[0] < 2 * r) return c
    return Math.min(Math.max(c, Math.ceil(reach[0] + r)), Math.floor(reach[1] - r))
  }
  const sides = [wasteAt(0, 1), wasteAt(across, -1)] as const
  const [a, b] = sides.map((c) => (c === undefined ? undefined : spotAt(c)))
  return {
    spots: [a ?? spotAt(onPart(0, 1)), b ?? spotAt(onPart(across, -1))],
    waste: [a, b],
  }
}

/** DF1440: distances from the stock's edge (mm) a mark is tried at in a narrow border. */
const NARROW_TRIES = [8, 7, 6, 5, 4, 3, 2.5, 2]
/** The mark's distance from the part there (mm). */
const NARROW_RING = 1
/** The mark's distance past the profiles' lead there (mm): a 1/4" slot's end and the mark. */
const NARROW_LEAD = 4

/** The ring kept around a tile aid inside the reach (mm): as against the part (`touchesPart`). */
const REACH_RING = 3

const inReach = (c: number, r: number, reach: readonly [number, number]): boolean =>
  c - r >= reach[0] - EPS && c + r <= reach[1] + EPS

/**
 * DF197: the range across the tiled axis (setup frame) a tile reaches standing on a zero at
 * `zeroAcross`: the program spans the cut extent across and the zero, so it may reach the usable
 * travel across from either end of them, `[max(hi, zero) − travel, min(lo, zero) + travel]`.
 * DF198 SP2: on a setup placed across the axis, intersected with the placement's reach
 * (docs/modes/stock-placement.md#tiling). Undefined without a machine.
 * Doc: docs/modes/tiling.md#travel-check-per-tile
 */
export function acrossReach(
  plan: LoadedPlan,
  setup: SetupDTO,
  t: TileDTO,
  zeroAcross: number,
  port?: Region2dPort,
): [number, number] | undefined {
  if (plan.machine.isNone()) return undefined
  const other: TileAxis = t.axis === 'x' ? 'y' : 'x'
  const m = plan.machine.unwrap()
  const travel = m.usableTravel(other)
  const [lo, hi] = cutExtent(plan, setup, other, port)
  const reach: [number, number] = [
    Math.max(hi, zeroAcross) - travel,
    Math.min(lo, zeroAcross) + travel,
  ]
  const p = setup.placement?.[other]
  if (p === undefined) return reach
  // the placement's reach (placement.ts `placementReach`; inlined: placement.ts imports tiling)
  const [r0, r1] = m.usableRange(other)
  return [Math.max(reach[0], r0 - p), Math.min(reach[1], r1 - p)]
}

// ── tile copies follow ──────────────────────────────────────────────────────────────────────

interface Group {
  readonly id: string
  /** Setup indexes in the plan, tile order. */
  readonly at: number[]
}

/** The plan's valid tile groups and the setups whose group is broken. */
function groupsOf(plan: PlanDTO): { groups: Group[]; broken: Set<string> } {
  const byGroup = new Map<string, number[]>()
  plan.setups.forEach((s, i) => {
    if (s.tile === undefined) return
    const list = byGroup.get(s.tile.group) ?? []
    list.push(i)
    byGroup.set(s.tile.group, list)
  })
  const groups: Group[] = []
  const broken = new Set<string>()
  for (const [id, at] of byGroup) {
    const ok =
      at.length >= 2 &&
      plan.setups[at[0]!]!.id === id &&
      at.every((x, k) => x === at[0]! + k && plan.setups[x]!.tile!.index === k) &&
      at.every((x) => plan.setups[x]!.tile!.count === at.length)
    if (ok) groups.push({ id, at })
    else for (const x of at) broken.add(plan.setups[x]!.id)
  }
  return { groups, broken }
}

const work = (s: SetupDTO) => s.operations.filter((p) => !isAid(p))

/** A tile's work in tile 1's ids (the canonical form of its copies). */
const canonical = (s: SetupDTO): PlanOperationDTO[] =>
  work(s).map((p) => {
    if (p.tileOf === undefined) return p
    const { tileOf, ...rest } = p
    return { ...rest, id: tileOf }
  })

/** The setup's operations with `list` in place of its work, aids at their indexes. */
function withAids(s: SetupDTO, list: PlanOperationDTO[]): PlanOperationDTO[] {
  const out = [...list]
  s.operations.forEach((p, i) => {
    if (isAid(p)) out.splice(Math.min(i, out.length), 0, p)
  })
  return out
}

/**
 * Tile copies follow (docs/modes/tiling.md#tile-copies-follow-tile-1): per group, the one tile
 * whose operations changed since `before` (else tile 1) gives the list; every tile then holds the
 * same operations, copies keeping their ids by `tileOf`. A broken group is dissolved; `tileOf`
 * outside a tile is dropped. Returns `plan` itself when nothing changes.
 */
export function syncTiles(
  plan: PlanDTO,
  before: PlanDTO | undefined,
  nextOpId: () => string,
): PlanDTO {
  const { groups, broken } = groupsOf(plan)
  const stray = plan.setups.some(
    (s) =>
      (s.tile === undefined || broken.has(s.id)) &&
      s.operations.some((p) => p.tileOf !== undefined),
  )
  if (groups.length === 0 && broken.size === 0 && !stray) return plan
  const next = copy(plan)
  for (const s of next.setups)
    if (s.tile === undefined || broken.has(s.id)) {
      delete s.tile
      for (const p of s.operations) delete p.tileOf
    }
  const old = new Map((before?.setups ?? []).map((s) => [s.id, s]))
  const same = (a: SetupDTO, b: SetupDTO | undefined) =>
    b !== undefined && JSON.stringify(work(a)) === JSON.stringify(work(b))
  for (const g of groups) {
    const tiles = g.at.map((i) => next.setups[i]!)
    const changed = tiles.filter((s) => !same(s, old.get(s.id)))
    const source = changed.length === 1 ? changed[0]! : tiles[0]!
    const list = canonical(source)
    // operations put into another tile without `tileOf` join the group's list
    for (const s of tiles) {
      // tile 1's operations are the group's own: one missing from the source was deleted there
      if (s === source || s === tiles[0]) continue
      let after = -1
      for (const p of work(s)) {
        if (p.tileOf !== undefined) {
          const i = list.findIndex((q) => q.id === p.tileOf)
          if (i >= 0) after = i
          continue
        }
        list.splice(++after, 0, p)
      }
    }
    // a foreign operation in a copy tile becomes a tile-1 operation (its id stays on tile 1)
    tiles.forEach((s, k) => {
      // TG #559: the touch-off spot is each tile's own (its WCS has its own zero)
      const own = new Map(work(s).map((p) => [p.tileOf ?? p.id, p.zRef]))
      const spot = (p: PlanOperationDTO): PlanOperationDTO =>
        withZRef(p, tileZRef(p.zRef, own.get(p.id)))
      // DF198 SP2: the placement follows tile 1 (across the same, along less k × step)
      if (k > 0) {
        const placement = tilePlacement(tiles[0]!.placement, s.tile!, k)
        if (placement === undefined) delete s.placement
        else s.placement = placement
      }
      if (k === 0) {
        s.operations = withAids(
          s,
          list.map((p) => spot(copy(p))),
        )
        return
      }
      const mine = new Map(
        work(s).flatMap((p) => (p.tileOf === undefined ? [] : [[p.tileOf, p.id]])),
      )
      const taken = new Set(next.setups.flatMap((x) => x.operations.map((p) => p.id)))
      s.operations = withAids(
        s,
        list.map((p) => {
          let id = mine.get(p.id)
          if (id === undefined || id === p.id) {
            do id = nextOpId()
            while (taken.has(id))
            taken.add(id)
          }
          return { ...spot(copy(p)), id, tileOf: p.id }
        }),
      )
    })
  }
  return JSON.stringify(next) === JSON.stringify(plan) ? plan : next
}

/**
 * A tile's Z reference after a follow (TG #559): the surface follows the group; the spot (`at`,
 * WCS) is each tile's own, kept while the surface stays, dropped when it changes.
 * Doc: docs/modes/tiling.md#tile-copies-follow-tile-1
 */
function tileZRef(
  followed: PlanOperationDTO['zRef'],
  own: PlanOperationDTO['zRef'],
): PlanOperationDTO['zRef'] {
  if (followed?.surface === own?.surface) return own
  return followed?.surface === undefined ? undefined : { surface: followed.surface }
}

/** `p` with `zRef` set (absent when undefined). */
function withZRef(p: PlanOperationDTO, zRef: PlanOperationDTO['zRef']): PlanOperationDTO {
  const { zRef: _old, ...rest } = p
  return zRef === undefined ? rest : { ...rest, zRef: copy(zRef) }
}

// ── findings ────────────────────────────────────────────────────────────────────────────────

/** Where an aid lies (setup frame): a mark's spot or start, a hole's centre. */
function aidAt(aid: AidDTO): Vec2 {
  const f = aidFootprint(aid)
  return [(f.a[0] + f.b[0]) / 2, (f.a[1] + f.b[1]) / 2]
}

/** What the findings need beside the plan: the 2D port and each operation's tool radius. */
export interface TilingFindingsContext {
  readonly port?: Region2dPort | undefined
  /** Tool radius of a plan operation (mm); absent = 0. */
  readonly toolRadius?: (planOperationId: string) => number | undefined
}

const warn = (
  rule: string,
  message: string,
  params: PlanWarning['params'],
  severity: PlanWarning['severity'] = 'warning',
  planOperationId?: string,
): PlanWarning => ({
  code: 'plan.tiling',
  severity,
  message,
  rule,
  params,
  ...(planOperationId === undefined ? {} : { planOperationId }),
})

/**
 * The `plan.tiling` findings (docs/modes/tiling.md#findings): per tile `pointOutsideWindow` (an
 * aid point outside the reach of the tile aligning on it) and `markOnPart` (a tile aid on the part
 * that the next tile does not clear); per group, on tile 1, `unreached` (stock beyond the tiles'
 * reach: info; the part: warning), `travelChanged` (the travel is now shorter than the tiles'
 * reach) and, with the port, `tabOnBoundary` (a tab within lead plus tool radius of a boundary).
 */
export function tilingFindings(plan: LoadedPlan, c: TilingFindingsContext = {}): PlanWarning[] {
  const out: PlanWarning[] = []
  const aids = new Map<string, AidDTO>()
  for (const s of plan.setups)
    for (const p of s.operations) if (p.aid !== undefined) aids.set(p.id, p.aid)
  for (const s of plan.setups) {
    const t = s.tile
    if (t === undefined) continue
    const i = axisIndex(t.axis)
    const [w0, w1] = tileWindow(t)
    for (const point of s.alignment ?? []) {
      if (!('aid' in point.source)) continue
      const aid = aids.get(point.source.aid)
      if (aid === undefined) continue
      const at = aidAt(aid)[i]
      if (at >= w0 - t.margin - EPS && at <= w1 + t.margin + EPS) continue
      out.push(
        warn(
          'pointOutsideWindow',
          `${aid.name} lies outside the window of ${s.name} (${t.axis.toUpperCase()} ${fmt(w0)}–${fmt(w1)} mm): reference it from the tile that reaches it, or move it`,
          { setupId: s.id, alignmentPointId: point.id },
        ),
      )
    }
    // TG #559: a zero the tile does not reach cannot be touched off (export's travel check
    // caught it only at the end)
    const zero = setupZero(plan, s, c.port)
    const fix = zeroIntoReach(zero, t)
    if (fix !== undefined)
      out.push(
        warn(
          'zeroOutsideReach',
          `the work zero of ${s.name} (X ${fmt(zero[0])} Y ${fmt(zero[1])}) lies outside its reach (${t.axis.toUpperCase()} ${fmt(w0 - t.margin)}–${fmt(w1 + t.margin)} mm): move it to X ${fmt(fix.at[0])} Y ${fmt(fix.at[1])}`,
          { setupId: s.id, fixAt: `${fix.at[0]},${fix.at[1]}` },
        ),
      )
    out.push(...markFindings(plan, s, t, c.port))
    if (t.index === 0) out.push(...groupFindings(plan, s, t, c))
    const deferred = deferredFinding(plan, s, t)
    if (deferred !== undefined) out.push(deferred)
  }
  return out
}

/**
 * DF191 (TL-A, docs/modes/tiling.md#findings): an untiled setup whose stock is longer than the
 * travel on both X and Y cannot be tiled along one axis. The hint: turn it 90° when the turned
 * stock then fits along X and tiles along Y (`fix: 'turnAndTile'`; it never fits whole: the
 * longer side exceeds both travels), else split the part (`'split'`). `rotation` is the setup
 * rotation to set (`plan.setup.update { rotation }`).
 */
export function bothAxesFinding(
  s: Pick<SetupDTO, 'id' | 'name' | 'rotation' | 'tile'>,
  size: { readonly x: number; readonly y: number },
  travel: { readonly x: number; readonly y: number },
): PlanWarning | undefined {
  if (s.tile !== undefined || size.x <= travel.x + EPS || size.y <= travel.y + EPS) return undefined
  const over = `the stock (${fmt(size.x)} × ${fmt(size.y)} mm) is longer than the travel on both X (${fmt(travel.x)}) and Y (${fmt(travel.y)})`
  if (size.y > travel.x + EPS)
    return warn(
      'bothAxes',
      `${s.name}: ${over}; tiling pushes along one axis only: split the part into pieces that fit, or use a larger machine`,
      { setupId: s.id, fix: 'split' },
    )
  const rotation = ((s.rotation ?? 0) + 90) % 360
  return warn(
    'bothAxes',
    `${s.name}: ${over}; turn the setup 90° (rotation ${rotation}°) so ${fmt(size.y)} mm lies along X, then tile it along Y`,
    { setupId: s.id, fix: 'turnAndTile', rotation },
  )
}

/** Whether a tile aid sits on an island: on the part where the next tile clears it (TG #246). */
export function onIsland(plan: LoadedPlan, s: SetupDTO, aid: AidDTO, port?: Region2dPort): boolean {
  return (
    aid.kind === 'witnessMark' &&
    s.tile?.islands !== false &&
    clearedAt(plan, s, aidAt(aid), aidFootprint(aid).r, TILE_MARK_DEPTH, port)
  )
}

/**
 * The waste spot of a tile's aid (DF1440): in its overlap, on its side of the stock (the other side
 * is the other aid's); undefined where there is none.
 */
function wasteFor(
  plan: LoadedPlan,
  s: SetupDTO,
  op: PlanOperationDTO,
  port?: Region2dPort,
): [number, number] | undefined {
  const t = s.tile
  if (t === undefined || op.aid === undefined || t.index >= t.count - 1) return undefined
  const across = 1 - axisIndex(t.axis)
  const reach = acrossReach(plan, s, t, setupZero(plan, s, port)[across]!, port)
  const { waste } = overlapSpots(plan, s, t, t.index, reach, port)
  return waste[aidAt(op.aid)[across]! * 2 < setupXY(s, stockSizeOf(plan))[across]! ? 0 : 1]
}

/** The tile aids of setup `s` that stay on the part and have no waste to go to (DF1440). */
export function aidsWithoutWaste(
  plan: LoadedPlan,
  s: SetupDTO,
  port?: Region2dPort,
): ReadonlySet<string> {
  const ops = s.tile === undefined ? [] : s.operations.filter(isTileAid)
  return new Set(ops.filter((op) => wasteFor(plan, s, op, port) === undefined).map((op) => op.id))
}

/**
 * `markOnPart` (docs/modes/tiling.md#islands-for-marks-tg-246) and `markOutsideReach` (DF197,
 * docs/modes/tiling.md#travel-check-per-tile): a tile aid across the axis outside the reach of
 * the tile that cuts it or of the next tile, which jogs to it.
 */
function markFindings(
  plan: LoadedPlan,
  s: SetupDTO,
  t: TileDTO,
  port?: Region2dPort,
): PlanWarning[] {
  const out: PlanWarning[] = []
  const size = setupXY(s, stockSizeOf(plan))
  const outline = partOutline(plan, s, port)
  const next = plan.setups.find((x) => x.tile?.group === t.group && x.tile.index === t.index + 1)
  const j = 1 - axisIndex(t.axis)
  const A = (j === 0 ? 'x' : 'y').toUpperCase()
  const reaches = [s, ...(next === undefined ? [] : [next])].flatMap((x) => {
    // DF198 SP2: each tile's own placement across (copies follow tile 1's)
    const reach = acrossReach(plan, x, t, setupZero(plan, x, port)[j]!, port)
    return reach === undefined ? [] : [{ setup: x, reach }]
  })
  const travel = plan.machine.mapOr(0, (m) => m.usableTravel(j === 0 ? 'x' : 'y'))
  for (const op of s.operations) {
    const aid = op.aid
    if (!isTileAid(op) || aid === undefined) continue
    const c = aidAt(aid)[j]!
    const r = aidFootprint(aid).r + REACH_RING
    const out1 = reaches.find((x) => !inReach(c, r, x.reach))
    if (out1 !== undefined) {
      const [lo, hi] = out1.reach
      const p = out1.setup.placement?.[j === 0 ? 'x' : 'y']
      const placed = p === undefined ? '' : `, the stock placed at ${A} ${fmt(p)}`
      out.push(
        warn(
          'markOutsideReach',
          `${aid.name} at ${A} ${fmt(c)} lies outside the ${A} reach of ${out1.setup.name} (${A} ${fmt(lo)}–${fmt(hi)} mm on ${fmt(travel)} mm of travel${placed}, with ${fmt(r)} mm around it): move it nearer the part`,
          { setupId: s.id, from: lo, to: hi },
          'warning',
          op.id,
        ),
      )
    }
    if (!touchesPart(aidFootprint(aid), outline, size) || onIsland(plan, s, aid, port)) continue
    const waste = wasteFor(plan, s, op, port)
    // a hole keeps clear of the cuts too (DF812), which only tiling's own search knows
    const at =
      waste === undefined || t.aids === 'holes' ? '' : ` at X ${fmt(waste[0])} Y ${fmt(waste[1])}`
    const how =
      waste === undefined
        ? 'there is no waste beside it in the overlap: leave a border round the part, or face it off here'
        : `move it into the waste${at}`
    out.push(
      warn(
        'markOnPart',
        `${aid.name} sits on the part where ${next?.name ?? 'the next tile'} does not cut it away: it stays visible; ${how}${t.islands === false ? ' or turn on islands' : ''}`,
        { setupId: s.id, ...(waste === undefined ? { noWaste: 1 } : {}) },
        'warning',
        op.id,
      ),
    )
  }
  return out
}

/**
 * DF224 `leadDeferred` (info, on the tile): the operations of a tile with a next one that stop a
 * seam past its boundary, since the material there is still the setup's start (tile.md
 * § Material past the boundary); the next tile cuts the rest after the push.
 */
function deferredFinding(plan: LoadedPlan, s: SetupDTO, t: TileDTO): PlanWarning | undefined {
  if (t.index >= t.count - 1) return undefined
  const ops = s.operations.filter((o) => o.source !== 'aid' && tileDeferred(s, o.id))
  if (ops.length === 0) return undefined
  const part = plan.dto.design.part
  const names = ops.map((o) => planOpLabel(part, o))
  const next = plan.setups.find((x) => x.tile?.group === t.group && x.tile.index === t.index + 1)
  const at = `${t.axis.toUpperCase()} ${fmt(tileBoundary(t, t.index))} mm`
  return warn(
    'leadDeferred',
    `${s.name} stops ${names.join(', ')} at its boundary (${at}): past it the material is not cut yet, so ${next?.name ?? 'the next tile'} cuts the rest after the push`,
    { setupId: s.id, boundary: tileBoundary(t, t.index), operations: ops.length },
    'info',
  )
}

/** The group's findings, on tile 1: `unreached`, `travelChanged`, `tabOnBoundary`. */
function groupFindings(
  plan: LoadedPlan,
  leader: SetupDTO,
  t: TileDTO,
  c: TilingFindingsContext,
): PlanWarning[] {
  const out: PlanWarning[] = []
  const A = t.axis.toUpperCase()
  const [r0, r1] = tileReachRange(t)
  const size = setupXY(leader, stockSizeOf(plan))[axisIndex(t.axis)]
  const extent = cutExtent(plan, leader, t.axis, c.port)
  const params = { setupId: leader.id, from: r0, to: r1 }
  if (extent[0] < r0 - 1e-6 || extent[1] > r1 + 1e-6)
    out.push(
      warn(
        'unreached',
        `the part of ${leader.name} reaches past its tiles (${A} ${fmt(r0)} to ${fmt(r1)} mm): update the tiling`,
        params,
      ),
    )
  else if (r0 > EPS || r1 < size - EPS) {
    const sides = [r0 > EPS ? `below ${fmt(r0)}` : '', r1 < size - EPS ? `beyond ${fmt(r1)}` : '']
    out.push(
      warn(
        'unreached',
        `${leader.name}: nothing is cut along ${A} ${sides.filter((x) => x !== '').join(' or ')} mm: waste beyond the tiles' reach`,
        params,
        'info',
      ),
    )
  }
  plan.machine.map((m) => {
    const travel = m.travel[t.axis].canonical
    if (travel < tileReach(t) - 1e-6)
      out.push(
        warn(
          'travelChanged',
          `${leader.name} was tiled for ${fmt(tileReach(t))} mm of ${A} travel; the machine has ${fmt(travel)} mm: update the tiling`,
          { setupId: leader.id, travel, reach: tileReach(t) },
        ),
      )
    const pitch = isPlaced(leader) ? tilingBed(m, t.axis)?.pitch : undefined
    if (pitch !== undefined) out.push(...pitchFindings(leader, t, pitch, extent))
  })
  if (c.port !== undefined) out.push(...tabFindings(plan, leader, t, c))
  return out
}

/**
 * Hardening DF198 BH6 (docs/modes/bed-hole-pattern.md#5-tile-pushes-in-whole-pitches), on tile 1
 * of a plan whose machine has a hole `pitch` along the axis: `stepToPitch` (info: the push was
 * rounded down to whole pitches, the overlap grew; says so when that added a tile) and
 * `stepUnderPitch` (warning: a push under one pitch cannot land the stock's holes on the bed's).
 */
function pitchFindings(
  leader: SetupDTO,
  t: TileDTO,
  pitch: number,
  extent: readonly [number, number],
): PlanWarning[] {
  const step = tileStep(t)
  if (step < pitch - 1e-6)
    return [
      warn(
        'stepUnderPitch',
        `${leader.name}: the push (${fmt(step)} mm) is shorter than one bed hole pitch (${fmt(pitch)} mm), so the stock's holes cannot land on the bed's holes again: the tile copies' bed bolts stay in their holes; use a shorter overlap or bolt the copies in new stock holes`,
        { setupId: leader.id, step, pitch },
      ),
    ]
  const holes = Math.round(step / pitch)
  if (t.asked === undefined || Math.abs(holes * pitch - step) > 1e-6) return []
  const asked = tileLayout(extent[1] - extent[0], t.window + 2 * t.margin, t.asked, t.margin)
  const before = typeof asked === 'string' ? undefined : asked.count
  const more =
    before !== undefined && before < t.count
      ? `; that takes ${t.count} tiles instead of ${before}`
      : ''
  return [
    warn(
      'stepToPitch',
      `${leader.name}: push ${fmt(step)} mm (${holes} holes of ${fmt(pitch)} mm) instead of ${fmt(t.window - t.asked)} mm, so the stock's holes land on the bed's holes again; overlap ${fmt(t.overlap)} mm${more}`,
      {
        setupId: leader.id,
        step,
        holes,
        pitch,
        asked: t.window - t.asked,
        overlap: t.overlap,
        ...(before === undefined ? {} : { countBefore: before }),
      },
      'info',
    ),
  ]
}

/** `tabOnBoundary` (TL-O, docs/modes/tiling.md#profiles-holes-and-tabs). */
function tabFindings(
  plan: LoadedPlan,
  leader: SetupDTO,
  t: TileDTO,
  c: TilingFindingsContext,
): PlanWarning[] {
  const input = partGeometry(plan, c.port)
  if (input === undefined) return []
  const i = axisIndex(t.axis)
  const lead = TILING.leadShare * t.overlap
  const byId = new Map(input.operations.map((g) => [g.id, g]))
  const names = new Map(plan.dto.design.part.operations.map((o) => [o.id, o.name]))
  const out: PlanWarning[] = []
  for (const op of leader.operations) {
    if (isAid(op)) continue
    const R = c.toolRadius?.(op.id) ?? 0
    for (const id of op.designOperationIds) {
      const g = byId.get(id)
      // an onion skin holds it: no tabs are built
      if (g?.kind !== 'profile' || g.roughing === true || g.skin !== undefined) continue
      const map = faceToSetup(plan, leader, g.direction)
      const face = localStock(g.direction ?? '+z', input.stock)
      // FR6: the tabs of every outline
      const tabs = profileOutlines(g).flatMap((view) => {
        const { chain, closed } = profileChain(view)
        return closed ? resolveProfileTabs(view, face).centres.map((c) => ({ chain, c })) : []
      })
      if (map === undefined) continue
      for (const { chain, c: centre } of tabs) {
        const p = chainPointAt(chain, centre, true)
        if (p.isErr()) continue
        const along = map(p.unwrap().point)[i]
        for (let k = 0; k + 1 < t.count; k++) {
          const gap = Math.abs(along - tileBoundary(t, k)) - g.tabs.width / 2
          if (gap >= lead + R - 1e-9) continue
          out.push(
            warn(
              'tabOnBoundary',
              `${names.get(id) ?? id} has a tab ${fmt(Math.max(0, gap))} mm from the boundary of tile ${k + 1} and tile ${k + 2}: move the tab or change the overlap`,
              { setupId: leader.id, planOperationId: op.id, boundary: k },
              'warning',
              op.id,
            ),
          )
        }
      }
    }
  }
  return out
}

/**
 * Whether a through profile is freed in this tile (TG #546): a tile cuts only the part of the
 * outline it owns, so the loop closes in the last tile that owns part of it. False for a tile
 * that owns none of it (its copy is clipped empty) or one a later tile still cuts; true for the
 * tile that completes it, and for any setup that is not a tile or whose geometry is unknown.
 * Doc: docs/modes/tiling.md#findings
 */
export function freesProfileInTile(
  plan: LoadedPlan,
  setup: SetupDTO,
  designOperationId: string,
  port?: Region2dPort,
): boolean {
  const t = setup.tile
  if (t === undefined) return true
  const g = partGeometry(plan, port)?.operations.find((o) => o.id === designOperationId)
  if (g?.kind !== 'profile') return true
  const map = faceToSetup(plan, setup, g.direction)
  if (map === undefined) return true
  const i = axisIndex(t.axis)
  let lo = Infinity
  let hi = -Infinity
  // FR6: every outline of the profile
  for (const view of profileOutlines(g)) {
    const { chain, closed } = profileChain(view)
    const at = chainSampler(chain, closed)
    const length = chainLength(chain)
    const n = Math.max(8, Math.ceil(length))
    for (let k = 0; k <= n; k++) {
      const p = at((k * length) / n)
      if (p.isErr()) continue
      const v = map(p.unwrap().point)[i]
      lo = Math.min(lo, v)
      hi = Math.max(hi, v)
    }
  }
  if (lo > hi) return true
  const from = t.index === 0 ? -Infinity : tileBoundary(t, t.index - 1)
  const to = t.index === t.count - 1 ? Infinity : tileBoundary(t, t.index)
  return hi > from && hi <= to
}

/** The tiles' reach on the axis (setup frame): tile 1's window start to the last's end, ± margin. */
export function tileReachRange(t: TileDTO): [number, number] {
  return [t.start - t.margin, t.start + (t.count - 1) * tileStep(t) + t.window + t.margin]
}

/** The stock size a tiled setup needs on its axis: the window and its margins. */
export const tileReach = (t: TileDTO): number => t.window + 2 * t.margin

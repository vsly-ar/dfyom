/**
 * DF814 (FR9) `dfm.profileBandLeft`: the stock a step (a blind outside profile, DF53) leaves
 * outside its slot that no other cut removes – a rebate whose slot ends short of the stock edge
 * leaves a thin wall, one round a rounded loop leaves horns at the stock corners. Read in 2D in
 * the step's face frame: the face rectangle less the loop grown by the slot width, less what the
 * other cuts clear down to the step's depth (the region stack's view: facings, pockets, slots
 * and holes of the same face; through cuts from the opposite one), less the face's waste (stock a
 * through outline cuts off). Pieces narrower than two slot widths count (a wider frame is a moat
 * on purpose); each with its area, its height (the step's depth less what shallower cuts cleared
 * over it) and a marker. Cuts from the side faces, chamfers and Lines are not counted: they can
 * only make a piece smaller, so the finding may name stock another face removes, never hide any.
 * Doc: docs/modes/design-v0.3.md#steps-blind-side-profiles-df53
 *
 * Pure; needs the 2D port. A failing port call gives no pieces (the check is advice only).
 */
import { Ok } from '../../shared/result'
import type { Region2dPort } from './2d/port'
import { chainBounds, regionArea, regionLoops, type Region } from './2d/model'
import { closestOnChains } from './2d/measure'
import { localStock, type Direction } from './face'
import { EPSILON, type OperationGeometry, type StockGeometry, type Vec2 } from './model'
import { pocketRegion, profileLoops, regionPocket } from './outline'
import { stackClearedDepth, stackRegion, type RegionLayer } from './region-stack'
import {
  frameMap,
  holeRegion,
  isOpening,
  isThroughGeometry,
  mapRegion,
  OPPOSITE,
  openingRegion,
  rectangle,
  slotRegion,
} from './through-depth'
import type { FaceWaste } from './waste'
import { maxOf } from '../../shared/long-arrays'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>

/** Pieces smaller than this (mm²) are boolean slivers along a slot ending on the stock edge. */
export const BAND_LEFT_AREA = 0.01

/** One piece of stock left outside a step's slot. */
export interface BandLeftPiece {
  /** mm² on the face. */
  readonly area: number
  /** mm along the face normal: the step's depth less what shallower cuts cleared over it. */
  readonly height: number
  /** A marker inside its bounds (face frame). */
  readonly at: Vec2
  /** Its farthest corner from the loop (mm): the slot width that would clear it. */
  readonly reach: number
}

/** A step: a blind `outside` profile on an axis face (no roughing, no onion skin). */
export const isStep = (op: OperationGeometry): op is Profile & { readonly depth: number } =>
  op.kind === 'profile' &&
  op.side === 'outside' &&
  op.depth !== undefined &&
  op.roughing !== true &&
  op.skin === undefined &&
  op.plane === undefined

/** The stock left outside the step `op`'s slot (none when `op` is no step or the port fails). */
export function bandLeft(
  op: OperationGeometry,
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort,
  waste: FaceWaste | undefined,
): BandLeftPiece[] {
  if (!isStep(op)) return []
  // FR6: every outline
  const { chains, closed, region: loop } = profileLoops(op)
  if (!closed || chains[0]!.elements.length === 0) return []
  const direction = op.direction ?? '+z'
  const local = localStock(direction, stock)
  const face = rectangle(local.length, local.width)
  const layers = faceClears(ops, op, direction, stock, port)
  const cleared = stackRegion(port, layers, op.depth, face)
  if (cleared === undefined) return []
  const left = port
    .offset(loop, -op.slotWidth)
    .andThen((grown) => port.difference(face, grown))
    .andThen((r) => (cleared.pieces.length === 0 ? Ok(r) : port.difference(r, cleared)))
  if (left.isErr()) return []
  const out: BandLeftPiece[] = []
  for (const piece of left.unwrap().pieces) {
    const region: Region = { pieces: [piece] }
    const area = regionArea(region)
    if (area <= BAND_LEFT_AREA) continue
    if (waste?.holds(region) === true) continue
    // wider than two slots: a frame left on purpose (a moat round an island), not a skin
    const thin = port
      .offset(region, op.slotWidth)
      .mapOr(false, (r) => regionArea(r) <= BAND_LEFT_AREA)
    if (!thin) continue
    const height =
      op.depth -
      Math.min(
        op.depth,
        stackClearedDepth(layers, () => region, port),
      )
    if (height <= EPSILON) continue
    const b = chainBounds(regionLoops(region).flatMap((l) => l.elements))
    if (b === undefined) continue
    const at: Vec2 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2]
    const reach = maxOf(
      regionLoops(region).flatMap((l) =>
        l.elements.map((e) => closestOnChains(chains, e.a)?.distance ?? 0),
      ),
    )
    out.push({ area, height, at, reach })
  }
  return out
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
 * What the other cuts clear in the face frame of `direction` (depths below its face), in any
 * order (the finished part counts): facings, pockets, profile slots, openings and holes of the
 * same face; through profiles, openings, holes and through pockets of the opposite face, through
 * the whole extent.
 */
function faceClears(
  ops: readonly OperationGeometry[],
  op: OperationGeometry,
  direction: Direction,
  stock: StockGeometry,
  port: Region2dPort,
): RegionLayer[] {
  const extent = localStock(direction, stock).thickness
  const out: RegionLayer[] = []
  const add = (
    o: OperationGeometry,
    top: number,
    bottom: number,
    own: () => Region | undefined,
  ) => {
    const from = o.direction ?? '+z'
    const m = from === direction ? undefined : frameMap(from, direction, stock)
    const region = lazy(() => {
      const r = own()
      return r === undefined || m === undefined ? r : mapRegion(r, m)
    })
    out.push({ id: o.id, top, bottom, region })
  }
  for (const o of ops) {
    if (o === op || o.plane !== undefined) continue
    const from = o.direction ?? '+z'
    if (from === direction) {
      if (o.kind === 'facing')
        if (o.region === undefined) out.push({ id: o.id, top: 0, bottom: o.depth, region: 'face' })
        else add(o, 0, o.depth, () => pocketRegion(regionPocket(o, o.region!)).region)
      else if (o.kind === 'pocket' && o.roughing !== true) {
        const p = o
        const bottom = p.through === true ? extent : p.depth - p.onZ
        add(o, -p.onZ, bottom, () => {
          const r = pocketRegion(p).region
          return p.floorRadius > 0 ? port.offset(r, p.floorRadius).mapOr(undefined, (x) => x) : r
        })
      } else if (o.kind === 'profile' && o.roughing !== true) {
        const p = o
        // a through slot (or an opening's whole loop) through the extent, a blind one to its depth
        const opening: boolean = isOpening(p)
        if (opening) add(o, 0, extent, () => openingRegion(p, stock, port))
        else add(o, 0, p.depth ?? extent, () => slotRegion(p, stock, port))
      } else if (o.kind === 'drilling') {
        const d = o
        const bottom = d.bottom.kind === 'through' ? extent : d.bottom.depth - d.onZ
        add(o, -d.onZ, bottom, () => holeRegion(d, stock, port))
      }
    } else if (from === OPPOSITE[direction]) {
      if (o.kind === 'profile' && isThroughGeometry(o)) {
        const p = o
        add(o, 0, extent, () =>
          isOpening(p) ? openingRegion(p, stock, port) : slotRegion(p, stock, port),
        )
      } else if (o.kind === 'drilling' && o.bottom.kind === 'through') {
        const d = o
        add(o, 0, extent, () => holeRegion(d, stock, port))
      } else if (o.kind === 'pocket' && o.through === true) {
        const p = o
        add(o, 0, extent, () => pocketRegion(p).region)
      }
    }
  }
  return out
}

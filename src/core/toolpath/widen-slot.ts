/**
 * AC7b (ACQ13): an adaptive through `outside` roughing profile's slot widened into the offcut, so
 * adaptive clearing can turn in it. The roughing slot (its tool's Ø + the wall, R4) is narrower
 * than the ≈ 2 D adaptive needs, so AC7 always fell back to the offset passes; here its clearing
 * band reaches `WIDEN_SHARE` × D + the wall from the part, but only into material that is offcut:
 *
 * - clipped to the stock's reach (the face grown by R + the wall: past the edge the slot opens to
 *   air, which is cheaper, and the tool still reaches the edge);
 * - kept out of the setup's workholding (`keepOutRegion`: every item's footprint grown by the
 *   margin, the zones a pocket keeps out of, WH-D);
 * - kept out of the part's other operations on the same face (another part's loop and slot, a
 *   pocket, a hole, a Line, a hole's chamfer) and the setup's alignment aids (registration holes,
 *   witness marks);
 * - always holding the slot's own band (the owner's rest assumes it is cleared).
 *
 * The clearing leaves the wall allowance at every edge of the band, so it stays that far (and the
 * workholding margin) from what it keeps out of. Where a keep-out narrows the band below what the
 * tool can turn in, the adaptive clearing falls back (`narrow`) and the whole profile takes its
 * offset passes in the unwidened slot; `kept` names what narrowed it for the finding.
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
 *
 * Pure and headless; mm in the face frame.
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import { arc, line, regionArea, regionLoops, reverseLoop, signedArea } from '../geometry/2d/model'
import type { Loop, Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { OperationGeometry, Vec2 } from '../geometry/model'
import { pocketRegion, profileLoops, shapeOutline } from '../geometry/outline'
import { keepOutRegion, type KeepOut } from './keep-out'
import { slotBand, type RegionProfileOperation } from './region-profile'
import type { SetupWcs } from './wcs'

/** The widened slot's width from the part: × the tool Ø, plus the wall (ACQ13's 2.2 D + wall). */
export const WIDEN_SHARE = 2.2

/** Kept-out area (mm²) below which a footprint does not count as narrowing the band. */
const KEPT_AREA = 1e-3

/** An alignment aid's footprint (face frame): the capsule round a→b of radius `r`. */
export interface AidCapsule {
  readonly id: string
  readonly a: Vec2
  readonly b: Vec2
  readonly r: number
}

/** What narrowed a widened slot: a workholding item, another operation or an alignment aid. */
export interface WidenKept {
  readonly kind: 'item' | 'operation' | 'aid'
  readonly id: string
}

export interface WidenArgs {
  /** The roughing profile as its request cuts it (slot = `roughingSlot`). */
  readonly operation: RegionProfileOperation
  /** The roughing tool's Ø. */
  readonly diameter: number
  /** The wall margin (the profile's finishing allowance). */
  readonly wall: number
  /** The stock face (face frame). */
  readonly stock: { readonly length: number; readonly width: number }
  /** The part's other operations on this face (face frame). */
  readonly others: readonly OperationGeometry[]
  readonly keepOut?: KeepOut | undefined
  readonly aids?: readonly AidCapsule[] | undefined
  readonly wcs?: SetupWcs | undefined
}

const rect = (x0: number, y0: number, x1: number, y1: number): Region => ({
  pieces: [
    {
      outer: {
        elements: [
          line([x0, y0], [x1, y0]),
          line([x1, y0], [x1, y1]),
          line([x1, y1], [x0, y1]),
          line([x0, y1], [x0, y0]),
        ],
      },
      holes: [],
    },
  ],
})

const disc = (c: Vec2, r: number): Loop => {
  const s: Vec2 = [c[0] + r, c[1]]
  return { elements: [arc(s, s, c, true)] }
}

const ccw = (l: Loop): Loop => (signedArea(l) > 0 ? l : reverseLoop(l))

/** A capsule a→b of radius r as a region. */
function capsule(port: Region2dPort, a: Vec2, b: Vec2, r: number): AppResult<Region> {
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-6) return port.normalise([disc(a, r)])
  return port.offsetPath({ elements: [line(a, b)] }, r)
}

/** A closed shape's loops as rings `w` wide on each side (a Line's groove round a loop). */
function rings(port: Region2dPort, region: Region, w: number): AppResult<Region> {
  return port
    .offset(region, -w)
    .andThen((o) =>
      port
        .offset(region, w)
        .andThen((i) => (i.pieces.length === 0 ? Ok(o) : port.difference(o, i))),
    )
}

/**
 * Where another operation stands, as a region in the face frame (undefined: nothing to keep):
 * a profile's loop with its slot (outside), its loop (inside), its groove (`on`, an open path); a
 * pocket's region; a hole's disc; a Line's grooves (half its cutter round each path); a hole's
 * chamfer's disc. Facings, roughing operations and edge chamfers keep nothing of their own (the
 * edge's feature does).
 */
export function operationFootprint(
  port: Region2dPort,
  o: OperationGeometry,
): AppResult<Region | undefined> {
  switch (o.kind) {
    case 'facing':
      return Ok(undefined)
    case 'pocket':
      return o.roughing === true ? Ok(undefined) : Ok(pocketRegion(o).region)
    case 'drilling':
      return port.normalise([disc(o.center, o.diameter / 2)])
    case 'profile': {
      if (o.roughing === true) return Ok(undefined)
      // FR6: every outline
      const { chains, closed } = profileLoops(o)
      const chain = chains[0]!
      if (chain.elements.length === 0) return Ok(undefined)
      if (!closed) return port.offsetPath(chain, o.slotWidth / 2)
      return port
        .normalise(chains.map(ccw))
        .andThen((L) =>
          o.side === 'outside'
            ? port.offset(L, -o.slotWidth)
            : o.side === 'inside'
              ? Ok(L)
              : port.offset(L, -o.slotWidth / 2),
        )
    }
    case 'line': {
      const w = o.cutter.diameter / 2
      let out: Region = { pieces: [] }
      for (const shape of o.paths) {
        const outline = shapeOutline(shape)
        const one =
          outline.kind === 'path'
            ? port.offsetPath(outline.path, w)
            : outline.kind === 'region'
              ? rings(port, outline.region, w)
              : Ok<Region>({ pieces: [] })
        const u = one.andThen((r) => port.union(out, r))
        if (u.isErr()) return Err(u.unwrapErr())
        out = u.unwrap()
      }
      return Ok(out)
    }
    case 'chamfer':
      return !('center' in o) || o.center === undefined
        ? Ok(undefined)
        : port.normalise([disc(o.center, Math.max(o.diameter, o.edgeDiameter) / 2)])
    case 'mark':
    case 'surfaceFinish':
      // DF234 LZ7: a mark removes nothing and keeps nothing of its own
      return Ok(undefined)
  }
}

/**
 * The widened clearing band of an adaptive through outside roughing profile, or undefined when
 * widening does not apply (not an outside roughing loop, or a slot already that wide). `kept`
 * lists what narrowed it, in the order checked (workholding, operations, aids).
 */
export function widenedSlot(
  port: Region2dPort,
  args: WidenArgs,
): AppResult<{ readonly region: Region; readonly kept: readonly WidenKept[] } | undefined> {
  const { operation: op, diameter, wall } = args
  // the caller checks it is cut through (a roughing stops above its skin: `through` false)
  if (op.roughing !== true || op.side !== 'outside' || !op.closed) return Ok(undefined)
  const width = WIDEN_SHARE * diameter + wall
  if (width <= op.slotWidth + 1e-9) return Ok(undefined)
  const R = diameter / 2
  const loop = port.normalise([ccw(op.chain)])
  if (loop.isErr()) return Err(loop.unwrapErr())
  const L = loop.unwrap()
  const own = slotBand(port, op, L, wall)
  if (own.isErr()) return Err(own.unwrapErr())
  // the stock's reach: the clearing leaves the wall at the band's edge, so the face grown by
  // R + wall lets the tool's edge reach the stock's edge (and no further)
  const g = R + wall
  const reach = rect(-g, -g, args.stock.length + g, args.stock.width + g)
  let wide = slotBand(port, { ...op, slotWidth: width }, L, wall).andThen((b) =>
    port.intersect(b, reach),
  )
  if (wide.isErr()) return Err(wide.unwrapErr())
  const kept: WidenKept[] = []
  // the workholding (WH-D's keep-out: footprints grown by the margin, zones above the floor)
  if (args.keepOut !== undefined) {
    const k = keepOutRegion(port, wide.unwrap(), args.keepOut, op.onZ - op.depth, args.wcs)
    if (k.isErr()) return Err(k.unwrapErr())
    const around = k.unwrap()
    if (around !== undefined) {
      wide = Ok(around.region)
      for (const u of around.unmachined) kept.push({ kind: 'item', id: u.itemId })
    }
  }
  const subtract = (kind: WidenKept['kind'], id: string, zone: Region): AppResult<void> => {
    const hit = port.intersect(wide.unwrap(), zone)
    if (hit.isErr()) return Err(hit.unwrapErr())
    if (regionArea(hit.unwrap()) <= KEPT_AREA) return Ok(undefined)
    const rest = port.difference(wide.unwrap(), zone)
    if (rest.isErr()) return Err(rest.unwrapErr())
    wide = Ok(rest.unwrap())
    kept.push({ kind, id })
    return Ok(undefined)
  }
  for (const o of args.others) {
    const f = operationFootprint(port, o)
    if (f.isErr()) return Err(f.unwrapErr())
    const zone = f.unwrap()
    if (zone === undefined || regionLoops(zone).length === 0) continue
    const s = subtract('operation', o.id, zone)
    if (s.isErr()) return Err(s.unwrapErr())
  }
  for (const aid of args.aids ?? []) {
    const zone = capsule(port, aid.a, aid.b, aid.r)
    if (zone.isErr()) return Err(zone.unwrapErr())
    const s = subtract('aid', aid.id, zone.unwrap())
    if (s.isErr()) return Err(s.unwrapErr())
  }
  // the slot's own band always (the owner's rest machining assumes it cleared)
  const region = port.union(wide.unwrap(), own.unwrap())
  if (region.isErr()) return Err(region.unwrapErr())
  return Ok({ region: region.unwrap(), kept })
}

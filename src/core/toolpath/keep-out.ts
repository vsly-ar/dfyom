/**
 * Keep-out of workholding in region toolpaths (WH-D): a pocket's or facing's region minus the
 * footprints of the items its cut passes under (each grown by the margin), so the clearing goes
 * around them, and the material left uncut there per item (`plan.workholding.unmachined`).
 * Doc: docs/modes/workholding.md#keep-out-in-toolpaths
 *
 * Footprints come in the setup's WCS (the workholding frame); generators work in the face frame,
 * so a rotated setup's footprints are turned back (`fromWcs`) first.
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import {
  arc,
  chainBounds,
  line,
  regionArea,
  regionLoops,
  signedArea,
  type Loop,
  type Region,
} from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { Shape, Vec2 } from '../geometry/model'
import { shapeOutline } from '../geometry/outline'
import { pointDistance, type Footprint } from '../plan/workholding/obstacles'
import { HOLDER_REACH } from './side-passes'
import { fromWcs, type SetupWcs } from './wcs'

/** One item's prism as region generators see it. */
export interface KeepOutZone {
  readonly itemId: string
  /** In the setup's WCS. */
  readonly footprint: Footprint
  readonly zMax: number
}

/** The keep-out of a region operation's setup (`PlanOperationInput.keepOut`). */
export interface KeepOut {
  readonly zones: readonly KeepOutZone[]
  readonly margin: number
  /**
   * DF1163: the stated holder as the collision check sees it (`toolEnvelope`: shank, nut, body), in
   * a trusted setup; absent: not stated, or not trusted.
   * Doc: docs/plans/proposal-side-entry.md#the-stated-holder-df1163
   */
  readonly holder?: readonly HolderPart[]
}

/** A part of the tool and its holder: its radius from `zFrom` over the tip on (mm). */
export interface HolderPart {
  readonly radius: number
  readonly zFrom: number
}

/** Room (mm) over the parts' own radius: the 2D offsets' precision, never less than the check's. */
const HOLDER_ROOM = 0.1

/**
 * How far from its axis the tool with its holder can meet a zone, the tip never below `deepest`
 * (mm): the widest part that then hangs below a zone's top and margin; `HOLDER_REACH` where no
 * holder is stated. The zones' margin is not in it.
 */
export function holderReach(keepOut: KeepOut, deepest: number): number {
  if (keepOut.holder === undefined) return HOLDER_REACH
  const top = Math.max(...keepOut.zones.map((z) => z.zMax)) + keepOut.margin
  const low = keepOut.holder.filter((p) => deepest + p.zFrom < top)
  return Math.max(0, ...low.map((p) => p.radius)) + HOLDER_ROOM
}

/** Material a region operation leaves under one item (face frame, mm², bounds). */
export interface Unmachined {
  readonly itemId: string
  readonly area: number
  readonly bounds: readonly [Vec2, Vec2]
}

/**
 * A footprint as a counter-clockwise loop in the face frame, grown by `grow` (circles exactly).
 * Footprints are in the setup frame: turned by the rotation, never shifted by a moved work zero
 * (DF78, docs/modes/alignment.md#frames), so only the turn is undone.
 */
function footprintLoop(f: Footprint, wcs: SetupWcs | undefined, grow: number): Loop {
  const turned: SetupWcs | undefined =
    wcs === undefined ? undefined : { rotation: wcs.rotation, size: wcs.size }
  const p = (q: Vec2): Vec2 => (turned === undefined ? [q[0], q[1]] : fromWcs(q, turned))
  if (f.kind === 'circle') {
    const c = p(f.center)
    const r = f.radius + grow
    const start: Vec2 = [c[0] + r, c[1]]
    return { elements: [arc(start, start, c, true)] }
  }
  const pts = f.points.map(p)
  const loop: Loop = {
    elements: pts.map((a, i) => line(a, pts[(i + 1) % pts.length]!)),
  }
  if (signedArea(loop) >= 0) return loop
  const rev = [...pts].reverse()
  return { elements: rev.map((a, i) => line(a, rev[(i + 1) % rev.length]!)) }
}

/** An item the tool keeps off, in the face frame. */
export interface Held {
  readonly footprint: Footprint
  readonly zMax: number
}

/** The zones of `keepOut` in the face frame. */
export const heldItems = (keepOut: KeepOut, wcs: SetupWcs | undefined): Held[] =>
  keepOut.zones.map(({ footprint: f, zMax }) => {
    if (wcs === undefined) return { footprint: f, zMax }
    const p = (q: Vec2): Vec2 => fromWcs(q, { rotation: wcs.rotation, size: wcs.size })
    return {
      footprint:
        f.kind === 'circle' ? { ...f, center: p(f.center) } : { ...f, points: f.points.map(p) },
      zMax,
    }
  })

/**
 * Whether a tool of `parts` (each a cylinder from `zFrom` over the tip up) with its tip at `p`, `z`
 * keeps `margin` from every item, by the collision check's own rule (`checkWorkholding`).
 */
export const clearOfItems = (
  items: readonly Held[],
  margin: number,
  parts: readonly HolderPart[],
  p: Vec2,
  z: number,
): boolean =>
  items.every((i) =>
    parts.every(
      (part) =>
        z + part.zFrom >= i.zMax + margin ||
        pointDistance(i.footprint, p) - part.radius >= margin - 1e-6,
    ),
  )

/** The zone of one item grown by the margin, as a region in the face frame. */
function zoneRegion(
  port: Region2dPort,
  zones: readonly KeepOutZone[],
  wcs: SetupWcs | undefined,
  margin: number,
): AppResult<Region> {
  let out: Region = { pieces: [] }
  for (const z of zones) {
    const polygon = z.footprint.kind === 'polygon'
    const base = port.normalise([footprintLoop(z.footprint, wcs, polygon ? 0 : margin)])
    if (base.isErr()) return base
    // a negative offset grows a region
    const grown = polygon && margin > 0 ? port.offset(base.unwrap(), -margin) : base
    if (grown.isErr()) return grown
    const u = port.union(out, grown.unwrap())
    if (u.isErr()) return u
    out = u.unwrap()
  }
  return Ok(out)
}

/**
 * EB3b: the zones of `zones` whose top + margin lies above `deepest` (Z in the face frame), each
 * grown by the margin, as one region in the face frame (empty when none reaches that low).
 */
export function keepOutZones(
  port: Region2dPort,
  zones: readonly KeepOutZone[],
  margin: number,
  deepest: number,
  wcs?: SetupWcs,
): AppResult<Region> {
  const low = zones.filter((z) => deepest < z.zMax + margin)
  return low.length === 0 ? Ok({ pieces: [] }) : zoneRegion(port, low, wcs, margin)
}

/** The 2D offsets' precision (mm): a tool that runs along a zone is not over it. */
const OVER_TOLERANCE = 0.01

/**
 * DF1370: where the axis of a tool of `radius` (its stated holder too) at Z `height` is within the
 * margin of an item (face frame): a rapid there goes over it higher. Undefined: none reaches it.
 */
export function overKeepOut(
  port: Region2dPort,
  keepOut: KeepOut,
  height: number,
  radius: number,
  wcs?: SetupWcs,
): AppResult<Region | undefined> {
  const low = keepOut.zones.filter((z) => height < z.zMax + keepOut.margin)
  if (low.length === 0) return Ok(undefined)
  const reach =
    keepOut.holder === undefined
      ? radius
      : Math.max(radius, holderReach({ ...keepOut, zones: low }, height))
  return zoneRegion(port, low, wcs, keepOut.margin + reach - OVER_TOLERANCE)
}

/**
 * The region to cut and the material left per item, for a cut whose deepest level is `deepest`
 * (Z in the face frame): only zones whose top + margin lies above it keep out. Undefined when no
 * zone touches the region (the operation generates as without workholding).
 */
export function keepOutRegion(
  port: Region2dPort,
  region: Region,
  keepOut: KeepOut,
  deepest: number,
  wcs?: SetupWcs,
): AppResult<{ readonly region: Region; readonly unmachined: readonly Unmachined[] } | undefined> {
  const zones = keepOut.zones.filter((z) => deepest < z.zMax + keepOut.margin)
  if (zones.length === 0) return Ok(undefined)
  const byItem = new Map<string, KeepOutZone[]>()
  for (const z of zones) byItem.set(z.itemId, [...(byItem.get(z.itemId) ?? []), z])
  const unmachined: Unmachined[] = []
  for (const [itemId, list] of byItem) {
    const zone = zoneRegion(port, list, wcs, keepOut.margin)
    if (zone.isErr()) return Err(zone.unwrapErr())
    const inside = port.intersect(region, zone.unwrap())
    if (inside.isErr()) return Err(inside.unwrapErr())
    const area = regionArea(inside.unwrap())
    if (area <= 1e-6) continue
    const b = chainBounds(regionLoops(inside.unwrap()).flatMap((l) => l.elements))
    if (b === undefined) continue
    unmachined.push({ itemId, area, bounds: [b.min, b.max] })
  }
  if (unmachined.length === 0) return Ok(undefined)
  const all = zoneRegion(
    port,
    zones.filter((z) => unmachined.some((u) => u.itemId === z.itemId)),
    wcs,
    keepOut.margin,
  )
  if (all.isErr()) return Err(all.unwrapErr())
  const cut = port.difference(region, all.unwrap())
  if (cut.isErr()) return Err(cut.unwrapErr())
  return Ok({ region: cut.unwrap(), unmachined })
}

/** The facing's region: the stock face grown by the overshoot on every side (face frame). */
export function facingRegion(length: number, width: number, overshoot: number): Region {
  const [a, b, c, d]: Vec2[] = [
    [-overshoot, -overshoot],
    [length + overshoot, -overshoot],
    [length + overshoot, width + overshoot],
    [-overshoot, width + overshoot],
  ]
  return {
    pieces: [
      { outer: { elements: [line(a!, b!), line(b!, c!), line(c!, d!), line(d!, a!)] }, holes: [] },
    ],
  }
}

/**
 * DF998: the pieces of `region` that reach `own`. A facing whose part frame stays closed keeps off
 * the waste beside it; with an overshoot past a strip of waste at the stock edge, a piece was left
 * on the far side of it, off the stock, and the rows ran there on that side only.
 */
export function reaching(port: Region2dPort, region: Region, own: Region, reach = 0): Region {
  return {
    pieces: region.pieces.filter((p) =>
      port
        .offset({ pieces: [p] }, -reach)
        .andThen((r) => port.intersect(r, own))
        .mapOr(true, (r) => regionArea(r) > 1e-6),
    ),
  }
}

/**
 * DF145: a region facing's region for the keep-out: its region within the stock face grown by
 * the overshoot, less the rest of the face (open sides run off the stock, inner sides stay).
 */
export function regionFacingArea(
  port: Region2dPort,
  region: Shape,
  stock: { readonly length: number; readonly width: number },
  overshoot: number,
  /** PF3: the part frame on the face (its sides open into the waste); absent = the stock. */
  part?: { readonly at: Vec2; readonly length: number; readonly width: number },
  /** DF998: a facing closed at its part frame: without the pieces off the stock (`reaching`). */
  framedClosed = false,
): AppResult<Region> {
  const o = shapeOutline(region)
  if (o.kind !== 'region') return Ok({ pieces: [] })
  if (part !== undefined) {
    const [x, y] = part.at
    const box = (g: number): Region => {
      const p: Vec2[] = [
        [x - g, y - g],
        [x + part.length + g, y - g],
        [x + part.length + g, y + part.width + g],
        [x - g, y + part.width + g],
      ]
      return {
        pieces: [{ outer: { elements: p.map((a, i) => line(a, p[(i + 1) % 4]!)) }, holes: [] }],
      }
    }
    const own = port.intersect(o.region, box(0))
    if (own.isErr()) return own
    const grown = port.offset(own.unwrap(), -overshoot)
    if (grown.isErr()) return grown
    const rest = port.difference(box(0), own.unwrap())
    if (rest.isErr()) return rest
    const open = port.difference(grown.unwrap(), rest.unwrap())
    if (open.isErr()) return open
    return port.intersect(open.unwrap(), box(overshoot))
  }
  const face = facingRegion(stock.length, stock.width, 0)
  const own = port.intersect(o.region, face)
  if (own.isErr()) return own
  const grown = port.offset(own.unwrap(), -overshoot)
  if (grown.isErr()) return grown
  const rest = port.difference(face, own.unwrap())
  if (rest.isErr()) return rest
  const open = port.difference(grown.unwrap(), rest.unwrap())
  if (open.isErr()) return open
  const area = port.intersect(open.unwrap(), facingRegion(stock.length, stock.width, overshoot))
  return framedClosed ? area.map((r) => reaching(port, r, own.unwrap())) : area
}

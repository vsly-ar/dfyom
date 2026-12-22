/**
 * DF280 slice 2: the truth before an operation on an axis setup that has a sloped floor on its
 * face (the operation's own, or an earlier one's), read in the setup's face frame (u, v; w = 0 the
 * stock face, the generators' frame): the earlier operations' toolpaths swept into the tri-dexel
 * (`plan/tilt-truth.ts` `slopeTruth`), as SM-10h's `TiltTruth` does for a tilted setup. Its
 * readers here drop what earlier operations already cut: a region's material top (the `upper`
 * field: an upper bound, so no entry starts in material), and the part of a region that still
 * holds material above a surface (the `sample` field, grown by a margin: everything that holds
 * material is cut).
 * Doc: docs/modes/sloped-floor.md#implementation-notes-df280-slice-2
 *
 * Pure, headless.
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import { chainBounds, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { HeightField } from '../stock/query'
import { maskLoops } from '../stock/region-stack'
import type { ToolProfile } from './tool-profile'

/** The truth before an operation in its face frame (both readers of one sweep). */
export interface SlopeTruth {
  /** The earlier operations' input hashes, the frame and the cell: stands for the fields. */
  readonly key: string
  /** T1's conservative reader: no material above it. */
  readonly upper: HeightField
  /** The surface at cell centres (T2). */
  readonly sample: HeightField
  toJSON(): string
}

/** Material less than this (mm) above a surface counts as none. */
export const AIR_EPS = 0.01

interface Box {
  readonly i0: number
  readonly i1: number
  readonly j0: number
  readonly j1: number
}

/** The cells of `f` the region's box touches (grown by `grow` mm), or undefined off the field. */
function boxOf(f: HeightField, region: Region, grow = 0): Box | undefined {
  const b = chainBounds(region.pieces.flatMap((p) => p.outer.elements))
  if (b === undefined) return undefined
  const c = f.cell
  const i0 = Math.max(0, Math.floor((b.min[0] - grow - f.origin[0]) / c))
  const j0 = Math.max(0, Math.floor((b.min[1] - grow - f.origin[1]) / c))
  const i1 = Math.min(f.nu - 1, Math.floor((b.max[0] + grow - f.origin[0]) / c))
  const j1 = Math.min(f.nv - 1, Math.floor((b.max[1] + grow - f.origin[1]) / c))
  return i0 > i1 || j0 > j1 ? undefined : { i0, i1, j0, j1 }
}

/**
 * The highest material (the `upper` field) over the cells the region's box touches, grown by
 * `grow` (a tool's reach); undefined when the box misses the stock (no material there).
 */
export function truthTop(t: SlopeTruth, region: Region, grow = 0): number | undefined {
  const f = t.upper
  const box = boxOf(f, region, grow)
  if (box === undefined) return undefined
  let top = -Infinity
  for (let j = box.j0; j <= box.j1; j++)
    for (let i = box.i0; i <= box.i1; i++) top = Math.max(top, f.h[j * f.nu + i]!)
  return top
}

/**
 * DF982: the lowest tip height at which a tool over (u, v) touches none of the material before the
 * pass (−∞ over none): the `upper` field, the tool's surface read where a cell comes nearest to its
 * axis.
 */
export function clearTip(t: SlopeTruth, p: ToolProfile): (u: number, v: number) => number {
  const f = t.upper
  const c = f.cell
  return (u, v) => {
    const i0 = Math.max(0, Math.floor((u - p.radius - f.origin[0]) / c))
    const i1 = Math.min(f.nu - 1, Math.floor((u + p.radius - f.origin[0]) / c))
    const j0 = Math.max(0, Math.floor((v - p.radius - f.origin[1]) / c))
    const j1 = Math.min(f.nv - 1, Math.floor((v + p.radius - f.origin[1]) / c))
    let tip = -Infinity
    for (let j = j0; j <= j1; j++) {
      const b = f.origin[1] + j * c
      const dv = Math.max(0, b - v, v - b - c)
      for (let i = i0; i <= i1; i++) {
        const h = f.h[j * f.nu + i]!
        // the surface is never below the tip: a lower cell cannot raise it
        if (h <= tip) continue
        const a = f.origin[0] + i * c
        const r = Math.hypot(Math.max(0, a - u, u - a - c), dv)
        if (r <= p.radius) tip = Math.max(tip, h - p.surface(r))
      }
    }
    return tip
  }
}

/**
 * DF983: the lowest tip height at which a tool over (u, v) cuts none of the material before the
 * pass (−∞ over none), as `clearTip`, but read from the `sample` field: the cells whose centre the
 * tool covers, each with the tool's surface where the cell comes nearest to its axis. So it is never
 * less than what the tool meets at the cell centres, at most a cell's half diagonal up the cone
 * more, and a wall the tool only touches does not count.
 */
export function cutTip(t: SlopeTruth, p: ToolProfile): (u: number, v: number) => number {
  const f = t.sample
  const c = f.cell
  const half = c * Math.SQRT1_2
  return (u, v) => {
    const i0 = Math.max(0, Math.floor((u - p.radius - f.origin[0]) / c))
    const i1 = Math.min(f.nu - 1, Math.floor((u + p.radius - f.origin[0]) / c))
    const j0 = Math.max(0, Math.floor((v - p.radius - f.origin[1]) / c))
    const j1 = Math.min(f.nv - 1, Math.floor((v + p.radius - f.origin[1]) / c))
    let tip = -Infinity
    for (let j = j0; j <= j1; j++) {
      const dv = f.origin[1] + (j + 0.5) * c - v
      for (let i = i0; i <= i1; i++) {
        const h = f.h[j * f.nu + i]!
        if (h <= tip) continue
        const r = Math.hypot(f.origin[0] + (i + 0.5) * c - u, dv)
        if (r < p.radius) tip = Math.max(tip, h - p.surface(Math.max(0, r - half)))
      }
    }
    return tip
  }
}

/**
 * The part of `region` that holds material more than `eps` (default `AIR_EPS`) above `surface(u, v)` (the
 * `sample` field's cell centres; cells not in the region left out), grown by `margin` and
 * clipped to the region again (DF1110: to `room`, where the tool may stand); empty when there is none. Everything of the region the margin
 * does not reach is air above the surface.
 */
export function materialIn(
  port: Region2dPort,
  t: SlopeTruth,
  region: Region,
  surface: (u: number, v: number) => number,
  margin: number,
  eps = AIR_EPS,
  room = region,
): AppResult<Region> {
  const f = t.sample
  const box = boxOf(f, region, f.cell)
  if (box === undefined) return Ok({ pieces: [] })
  const nu = box.i1 - box.i0 + 1
  const nv = box.j1 - box.j0 + 1
  const mask = new Uint8Array(nu * nv)
  let any = false
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const gi = i + box.i0
      const gj = j + box.j0
      const u = f.origin[0] + (gi + 0.5) * f.cell
      const v = f.origin[1] + (gj + 0.5) * f.cell
      if (f.h[gj * f.nu + gi]! > surface(u, v) + eps) {
        mask[j * nu + i] = 1
        any = true
      }
    }
  if (!any) return Ok({ pieces: [] })
  const origin: [number, number] = [f.origin[0] + box.i0 * f.cell, f.origin[1] + box.j0 * f.cell]
  const loops = maskLoops(mask, nu, nv, f.cell, origin)
  if (loops.length === 0) return Ok({ pieces: [] })
  const cells = port.normalise(loops).andThen((m) => port.intersect(m, region))
  if (cells.isErr()) return Err(cells.unwrapErr())
  if (cells.unwrap().pieces.length === 0) return Ok({ pieces: [] })
  // a negative offset grows
  return port.offset(cells.unwrap(), -margin).andThen((g) => port.intersect(g, room))
}

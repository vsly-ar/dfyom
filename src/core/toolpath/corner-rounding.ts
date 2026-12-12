/**
 * Rounded roughing rings (DF220 A1): the sharp convex corners of a roughing ring replaced by
 * exact tangent arcs, by an opening of the ring's tool-centre region through the 2D port
 * (offset by r, then by −r). One radius per ring: the strategy's `cornerRadius`, capped per
 * corner so the floor stays covered (between two rings) or the finishing pass meets no more than
 * its allowance in a corner (the last ring before it). Rounding only ever moves a ring into its
 * own region, so the tool never leaves today's path envelope.
 * Doc: docs/plans/proposal-arcs.md#corner-rounding-of-roughing-rings,
 * docs/modes/plan-v0.3.md#rounded-roughing-rings-df220-a1
 */
import type { Vec2 } from '../geometry/model'
import {
  arcRadius,
  arcSweep,
  regionLoops,
  type Element,
  type Loop,
  type Region,
} from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { isRegion2dTrap } from '../geometry/2d/traps'
import { Err, Ok, type AppResult } from '../../shared/result'

/**
 * Smallest corner radius made (mm): a ring whose radius would be smaller keeps its corners, so
 * no corner arc ever reaches the post's short-arc fallbacks (proposal-arcs.md § GRBL constraints).
 */
export const MIN_CORNER_RADIUS = 0.05

/** The default `cornerRadius` (mm, strategy field absent): half the tool radius (AQ2). */
export const defaultCornerRadius = (toolDiameter: number): number => toolDiameter / 4

/** The strategy's `cornerRadius` (absent: the default; 0 = off). */
export const ringCornerRadius = (cornerRadius: number | undefined, toolDiameter: number): number =>
  cornerRadius ?? defaultCornerRadius(toolDiameter)

/**
 * What limits a ring's rounding:
 * - `coverage`: an inner ring `step` inside its parent; every floor point between them must stay
 *   within `reach` (the flat radius) of one of them. Its apex moves in by d = r·(1/sin(θ/2) − 1);
 *   the gap along the bisector, step / sin(θ/2) + d, must stay ≤ 2·reach.
 * - `leftover`: the last ring before a finishing pass (AQ3): the extra corner material d ≤ the
 *   finishing allowance.
 * - `free`: no cap but the radius. Never for a ring that is cut (a roughing-only operation's
 *   last ring keeps its corners: its rest operation's `roughCleared` assumes them,
 *   plan-v0.3.md); only for the path a ramp entry walks before the leaf's own ring (DF220 A5).
 */
export type RoundLimit =
  | { readonly kind: 'coverage'; readonly step: number; readonly reach: number }
  | { readonly kind: 'leftover'; readonly allowance: number }
  | { readonly kind: 'free' }

/** Turns smaller than this (rad) are smooth joints, not corners. */
const MIN_TURN = 1e-4
/** Slack of the deviation check (mm): the 2D library's offset epsilons. */
const DEVIATION_TOLERANCE = 1e-3

/**
 * Largest radius for a corner of interior angle `theta` (rad, < π) under `limit`; Infinity when
 * it sets none.
 */
export function cornerCap(theta: number, limit: RoundLimit): number {
  const s = Math.sin(theta / 2)
  if (1 - s < 1e-12) return Infinity
  switch (limit.kind) {
    case 'coverage':
      return (2 * limit.reach * s - limit.step) / (1 - s)
    case 'leftover':
      return (limit.allowance * s) / (1 - s)
    case 'free':
      return Infinity
  }
}

/** How far a corner of interior angle `theta` may move in under `limit` (mm). */
function allowedDeviation(theta: number, limit: RoundLimit): number {
  const s = Math.sin(theta / 2)
  switch (limit.kind) {
    case 'coverage':
      return 2 * limit.reach - limit.step / Math.max(s, 1e-12)
    case 'leftover':
      return limit.allowance
    case 'free':
      return Infinity
  }
}

const unit = (x: number, y: number): Vec2 => {
  const n = Math.hypot(x, y)
  return n === 0 ? [0, 0] : [x / n, y / n]
}

/** Unit tangent of an element at its start (`atEnd` false) or end, in its direction. */
function tangent(e: Element, atEnd: boolean): Vec2 {
  if (e.kind === 'line') return unit(e.b[0] - e.a[0], e.b[1] - e.a[1])
  const p = atEnd ? e.b : e.a
  const rx = p[0] - e.centre[0]
  const ry = p[1] - e.centre[1]
  return e.ccw ? unit(-ry, rx) : unit(ry, -rx)
}

/** A point where rounding may move the ring, with the corner angle that bounds the move. */
interface Probe {
  readonly point: Vec2
  /** Interior angle (rad); π for a smooth joint, which may not move at all. */
  readonly theta: number
}

/**
 * The corners of `loops` (the region on their left): interior angles of the convex joints (the
 * concave ones when `grow`), and probes at every joint and the middle of each convex arc smaller
 * than `upTo`.
 */
function corners(
  loops: readonly Loop[],
  grow: boolean,
  upTo: number,
): { thetas: number[]; probes: Probe[] } {
  const thetas: number[] = []
  const probes: Probe[] = []
  const sign = grow ? -1 : 1
  for (const l of loops) {
    const els = l.elements
    for (let i = 0; i < els.length; i++) {
      const prev = els[(i + els.length - 1) % els.length]!
      const next = els[i]!
      const t0 = tangent(prev, true)
      const t1 = tangent(next, false)
      const turn = Math.atan2(t0[0] * t1[1] - t0[1] * t1[0], t0[0] * t1[0] + t0[1] * t1[1]) * sign
      if (turn > MIN_TURN) {
        thetas.push(Math.PI - turn)
        probes.push({ point: next.a, theta: Math.PI - turn })
      } else probes.push({ point: next.a, theta: Math.PI })
      if (next.kind === 'arc' && (next.ccw ? 1 : -1) * sign > 0 && arcRadius(next) < upTo) {
        const sweep = Math.abs(arcSweep(next))
        const a0 = Math.atan2(next.a[1] - next.centre[1], next.a[0] - next.centre[0])
        const mid = a0 + (next.ccw ? sweep / 2 : -sweep / 2)
        const r = arcRadius(next)
        probes.push({
          point: [next.centre[0] + r * Math.cos(mid), next.centre[1] + r * Math.sin(mid)],
          theta: Math.max(Math.PI - sweep, 1e-6),
        })
      }
    }
  }
  return { thetas, probes }
}

const pieceCounts = (r: Region): string =>
  r.pieces
    .map((p) => p.holes.length)
    .sort((a, b) => a - b)
    .join(',')

/**
 * `region` with its convex corners rounded (an opening; `grow`: its concave corners, a closing,
 * for passes whose offcut lies outside their region), at one radius ≤ `target` and the caps of
 * `limit` over its corners. The result keeps every piece and hole, and no corner moves farther
 * than its limit and its radius allow; else the radius is halved (twice), else the region is kept
 * as it is (`radius` 0). A radius under `MIN_CORNER_RADIUS` keeps it too. A trap of the 2D
 * library fails it (never a smaller radius: geometry/2d/traps.ts).
 */
export function roundCorners(
  port: Region2dPort,
  region: Region,
  target: number,
  limit: RoundLimit,
  grow = false,
): AppResult<{ region: Region; radius: number }> {
  const keep = Ok({ region, radius: 0 })
  if (!(target >= MIN_CORNER_RADIUS) || region.pieces.length === 0) return keep
  const loops = regionLoops(region)
  const { thetas, probes } = corners(loops, grow, target)
  if (thetas.length === 0) return keep
  let r0 = target
  for (const th of thetas) r0 = Math.min(r0, cornerCap(th, limit))
  const counts = pieceCounts(region)
  for (const r of [r0, r0 / 2, r0 / 4]) {
    if (!(r >= MIN_CORNER_RADIUS)) break
    const first = port.offset(region, grow ? -r : r)
    if (first.isErr()) {
      if (isRegion2dTrap(first.unwrapErr())) return Err(first.unwrapErr())
      continue
    }
    const got = port.offset(first.unwrap(), grow ? r : -r)
    if (got.isErr()) {
      if (isRegion2dTrap(got.unwrapErr())) return Err(got.unwrapErr())
      continue
    }
    const out = got.unwrap()
    if (out.pieces.length !== region.pieces.length || pieceCounts(out) !== counts) continue
    const outLoops = regionLoops(out)
    const ok = probes.every((p) => {
      const d = port.distance(outLoops, p.point)?.distance ?? Infinity
      const s = Math.sin(p.theta / 2)
      const byRadius = r * (1 / Math.max(s, 1e-12) - 1)
      return d <= Math.min(allowedDeviation(p.theta, limit), byRadius) + DEVIATION_TOLERANCE
    })
    if (ok) return Ok({ region: out, radius: r })
  }
  return keep
}

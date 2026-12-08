/**
 * Connect (hardening DF274): open lines whose ends lie within a tolerance joined into one, so
 * the tool enters and lifts once per joined line. A gap over the coincident tolerance is bridged
 * by a straight segment whose level (or depth) runs linearly between the two ends; loops are
 * never joined. Greedy in the given order: each unused line grows at its end, then at its start,
 * by the nearest free end within the tolerance (ties: the earlier line).
 * Doc: docs/modes/engraved-patterns.md#connect
 *
 * Pure float64, headless.
 */
import { arc, elementLength, line, type Element } from './2d/model'
import type { Vec2 } from './model'
import { COINCIDENT_TOLERANCE, type LineProfile, type RawLine } from './line'

/** The largest tolerance Connect takes (mm): beyond it a bridge is a groove of its own. */
export const CONNECT_TOLERANCE_MAX = 5

/** What `connectLines` gives: the lines, and how many joins it made (lifts saved). */
export interface Connected {
  readonly lines: RawLine[]
  readonly joined: number
}

const reverseElement = (e: Element): Element =>
  e.kind === 'line' ? line(e.b, e.a) : arc(e.b, e.a, e.centre, !e.ccw)

const lengthOf = (elements: readonly Element[]): number =>
  elements.reduce((s, e) => s + elementLength(e), 0)

/** A line run the other way (its profile from the other end). */
function reversed(l: RawLine): RawLine {
  const L = l.profile.s.at(-1) ?? lengthOf(l.elements)
  const p: LineProfile = {
    s: [...l.profile.s].reverse().map((x) => L - x),
    d: [...l.profile.d].reverse(),
  }
  return { elements: [...l.elements].reverse().map(reverseElement), closed: false, profile: p }
}

/** `a` then `b` (a's end near b's start), bridged by a segment when they do not meet. */
function joined(a: RawLine, b: RawLine): RawLine {
  const end = a.elements.at(-1)!.b
  const start = b.elements[0]!.a
  const gap = Math.hypot(start[0] - end[0], start[1] - end[1])
  const bridge = gap > COINCIDENT_TOLERANCE ? [line(end, start)] : []
  const La = a.profile.s.at(-1) ?? lengthOf(a.elements)
  const shift = La + (bridge.length > 0 ? gap : 0)
  return {
    elements: [...a.elements, ...bridge, ...b.elements],
    closed: false,
    profile: {
      // the bridge's depth is linear between a's last and b's first point
      s: [...a.profile.s, ...b.profile.s.map((x) => x + shift)],
      d: [...a.profile.d, ...b.profile.d],
    },
  }
}

/**
 * Open lines whose ends lie within `tolerance` (mm) joined greedily (module doc); closed lines
 * are kept after the open ones, as `chainOpen` does.
 */
export function connectLines(lines: readonly RawLine[], tolerance: number): Connected {
  const open = lines.filter((l) => !l.closed && l.elements.length > 0)
  const closed = lines.filter((l) => l.closed || l.elements.length === 0)
  if (!(tolerance > 0) || open.length < 2) return { lines: [...open, ...closed], joined: 0 }
  // ends bucketed on a grid of the tolerance: a point's neighbours lie in the 3 × 3 cells
  const G = tolerance
  const grid = new Map<string, number[]>()
  const keyOf = (p: Vec2, dx = 0, dy = 0) =>
    `${Math.floor(p[0] / G) + dx},${Math.floor(p[1] / G) + dy}`
  open.forEach((l, k) => {
    for (const p of [l.elements[0]!.a, l.elements.at(-1)!.b]) {
      const key = keyOf(p)
      const list = grid.get(key)
      if (list === undefined) grid.set(key, [k])
      else if (list.at(-1) !== k) list.push(k)
    }
  })
  const used = open.map(() => false)
  /** The nearest free end to `p` within the tolerance: the line and whether it is its start. */
  const nearest = (p: Vec2): { k: number; atStart: boolean } | undefined => {
    let best: { k: number; atStart: boolean; d: number } | undefined
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const k of grid.get(keyOf(p, dx, dy)) ?? []) {
          if (used[k]) continue
          const c = open[k]!
          for (const atStart of [true, false]) {
            const q = atStart ? c.elements[0]!.a : c.elements.at(-1)!.b
            const d = Math.hypot(q[0] - p[0], q[1] - p[1])
            if (d > tolerance) continue
            if (
              best === undefined ||
              d < best.d - 1e-12 ||
              (Math.abs(d - best.d) <= 1e-12 && k < best.k)
            )
              best = { k, atStart, d }
          }
        }
    return best === undefined ? undefined : { k: best.k, atStart: best.atStart }
  }
  const out: RawLine[] = []
  let joins = 0
  for (let first = 0; first < open.length; first++) {
    if (used[first]) continue
    used[first] = true
    let chain = open[first]!
    for (;;) {
      const atEnd = nearest(chain.elements.at(-1)!.b)
      if (atEnd !== undefined) {
        const c = open[atEnd.k]!
        chain = joined(chain, atEnd.atStart ? c : reversed(c))
        used[atEnd.k] = true
        joins++
        continue
      }
      const atStart = nearest(chain.elements[0]!.a)
      if (atStart !== undefined) {
        const c = open[atStart.k]!
        chain = joined(atStart.atStart ? reversed(c) : c, chain)
        used[atStart.k] = true
        joins++
        continue
      }
      break
    }
    out.push(chain)
  }
  return { lines: [...out, ...closed], joined: joins }
}

/**
 * How far out of the collet a tool may go and how far in it can go (hardening DF945 TS1): the max
 * and min stickout, entered or computed from the tool's lengths and the holder's collet depth.
 * Doc: docs/architecture/library.md#max-and-min-stickout-df945
 *
 * Pure and headless; mm. Plans do not read the computed values yet (proposal-tool-stickout.md, TS2).
 */
import { None, Some, type Option } from '../../shared/result'
import type { Quantity } from '../quantity/quantity'

/**
 * The least shank length the collet must hold, in shank diameters (hardening DF138 F2): 3 × the
 * shank Ø (the cutting Ø without one), the common router-bit and end mill rule.
 */
export const MIN_GRIP_SHANKS = 3

/**
 * Shank kept between the flutes and the collet nut face (mm, hardening DF707): a collet on the
 * flutes grips badly and is damaged by them.
 */
export const FLUTE_COLLET_CLEARANCE = 1

/** A tool's lengths (mm), as entered; the optional ones absent when empty. */
export interface ToolLengths {
  /** DC; the grip counts from it when no shank Ø is given. */
  readonly diameter: number
  readonly shankDiameter?: number | undefined
  readonly fluteLength: number
  readonly overallLength: number
  readonly maxStickout?: number | undefined
  readonly minStickout?: number | undefined
}

/** The stickouts a tool can be set to in one holder (mm); `min` ≤ `max`. */
export interface StickoutRange {
  readonly min: number
  readonly max: number
  /** Where the shank bottoms out in the bore; None: unknown, or the whole tool fits in. */
  readonly stop: Option<number>
}

/** A library tool's lengths for the formulas below. */
export function toolLengthsOf(tool: {
  readonly diameter: Quantity
  readonly shankDiameter: Option<Quantity>
  readonly fluteLength: Quantity
  readonly overallLength: Quantity
  readonly stickout: Option<Quantity>
  readonly minStickout: Option<Quantity>
}): ToolLengths {
  const mm = (o: Option<Quantity>) => o.mapOr<number | undefined>(undefined, (q) => q.canonical)
  return {
    diameter: tool.diameter.canonical,
    shankDiameter: mm(tool.shankDiameter),
    fluteLength: tool.fluteLength.canonical,
    overallLength: tool.overallLength.canonical,
    maxStickout: mm(tool.stickout),
    minStickout: mm(tool.minStickout),
  }
}

/** The max stickout: entered, else what leaves the grip in the collet, at least the flutes. */
export const maxStickout = (t: ToolLengths): number =>
  t.maxStickout ??
  Math.max(t.fluteLength, t.overallLength - MIN_GRIP_SHANKS * (t.shankDiameter ?? t.diameter))

/** Where the shank bottoms out: OAL − collet depth; None when unknown or the whole tool fits in. */
export function stickoutStop(t: ToolLengths, colletDepth: Option<number>): Option<number> {
  return colletDepth.andThen((depth) => {
    const stop = t.overallLength - depth
    return stop > 0 ? Some(stop) : None
  })
}

/**
 * The tool's stickout range in a holder of this collet depth. When the limits conflict: the flutes
 * + 1 mm give way to the max (the grip decides); a computed max gives way to an entered min; any
 * max gives way to the stop, which is physical and then the only stickout.
 */
export function stickoutRange(t: ToolLengths, colletDepth: Option<number>): StickoutRange {
  const stop = stickoutStop(t, colletDepth)
  const bottom = stop.unwrapOr(0)
  const limit = maxStickout(t)
  const max = t.maxStickout === undefined ? Math.max(limit, t.minStickout ?? 0) : limit
  if (bottom > max) return { min: bottom, max: bottom, stop }
  const min = t.minStickout ?? Math.max(t.fluteLength + FLUTE_COLLET_CLEARANCE, bottom)
  return { min: Math.min(min, max), max, stop }
}

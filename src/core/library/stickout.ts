/**
 * How far out of the collet a tool may go and how far in it can go (hardening DF945 TS1): the max
 * and min stickout, entered or computed from the tool's lengths and the holder's collet depth.
 * Doc: docs/architecture/library.md#max-and-min-stickout-df945
 *
 * Plans set every tool to its recommended stickout (`recommendedStickout`, TS2) unless one is set:
 * docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
 *
 * Pure and headless; mm.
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

/** The steps a recommended stickout is given in (mm): 1 mm, or 1/16″ in inch projects. */
const STEP = { mm: 1, inch: 25.4 / 16 } as const
/** The steps the max is rounded down to when it limits the recommendation (mm): 0.1 mm or 0.01″. */
const MAX_STEP = { mm: 0.1, inch: 0.254 } as const

/** Float noise (mm) a rounding ignores. */
const NOISE = 1e-6

const up = (v: number, step: number) => Math.ceil(v / step - NOISE) * step
const down = (v: number, step: number) => Math.floor(v / step + NOISE) * step
/** Multiples of a step without their float tail, so equal numbers hash equally. */
const clean = (v: number) => Math.round(v * 1e6) / 1e6

/** What decides a recommended stickout. */
export type StickoutLimit = 'need' | 'min' | 'max' | 'stop'

/**
 * The stickout to set a tool to for `need` (mm): the larger of the need and the tool's min, rounded
 * up to a whole step, at most its max (rounded down). The stop wins over everything: a shank that
 * has bottomed out goes no further in, whatever min was entered (then rounded up to `MAX_STEP`).
 */
export function recommendedStickout(
  need: number,
  range: StickoutRange,
  units: 'mm' | 'inch',
): { readonly stickout: number; readonly limit: StickoutLimit } {
  const stop = up(range.stop.unwrapOr(0), MAX_STEP[units])
  const min = Math.max(range.min, range.stop.unwrapOr(0))
  const wanted = up(Math.max(need, min), STEP[units])
  const max = down(range.max, MAX_STEP[units])
  if (wanted > max + NOISE)
    return stop >= max - NOISE && stop > 0
      ? { stickout: clean(stop), limit: 'stop' }
      : { stickout: clean(max), limit: 'max' }
  if (need >= min - NOISE) return { stickout: clean(wanted), limit: 'need' }
  return {
    stickout: clean(wanted),
    limit: range.stop.mapOr(false, (s) => s >= range.min - NOISE) ? 'stop' : 'min',
  }
}

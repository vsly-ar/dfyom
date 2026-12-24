/**
 * The tool's collision envelope (hardening DF132 H2): the tool from its tip up to the stickout,
 * the collet nut above it, the spindle body above that to infinity. Without a holder it is the
 * WH-F cylinder (one segment, tip to infinity).
 * Doc: docs/modes/tool-holder.md#collision-envelope
 *
 * Pure and headless; mm, heights from the tool tip.
 */
import type { ClearanceSegment } from '../../stock/clearance'

/**
 * Room above the stock top the stickout needs beyond the deepest cut (mm): the collet nut
 * (research 2026-11-24 § 3: 31 mm cut + ~5 mm). Doc:
 * docs/modes/plan-v0.1.md#minimum-stickout-hardening-df130
 */
export const STICKOUT_CLEARANCE = 5

/** How far out a tool may be set (mm, `usableStickout`). */
export interface UsableStickout {
  /** Clear of its flutes (DF707), at most `max`. */
  readonly min: number
  /** Its max stickout: the entered one, else with `MIN_GRIP_SHANKS` left in the collet. */
  readonly max: number
}

/** A holder's sizes (mm) and the name messages give it ("ER11", or none when measured). */
export interface HolderSizes {
  readonly nutDiameter: number
  readonly nutLength: number
  readonly bodyDiameter: number
  /** Short name for messages: the preset ("ER11 mini"), absent for measured sizes. */
  readonly name?: string
}

export type EnvelopePart = 'tool' | 'nut' | 'body'

/** One cylinder of the envelope: its radius and its Z band above the tip (mm). */
export interface EnvelopeSegment {
  readonly part: EnvelopePart
  readonly radius: number
  readonly zFrom: number
  readonly zTo: number
}

/**
 * `toolEnvelope(tool, stickout, holder)`: tool, nut and body as the doc's table gives them; one
 * segment (the tool from 0 to ∞) without a holder or without a stickout.
 */
export function toolEnvelope(
  tool: { readonly diameter: number; readonly shankDiameter?: number },
  stickout: number | undefined,
  holder: HolderSizes | undefined,
): EnvelopeSegment[] {
  const radius = Math.max(tool.diameter, tool.shankDiameter ?? 0) / 2
  if (holder === undefined || stickout === undefined)
    return [{ part: 'tool', radius, zFrom: 0, zTo: Infinity }]
  const nutTop = stickout + holder.nutLength
  return [
    { part: 'tool', radius, zFrom: 0, zTo: stickout },
    { part: 'nut', radius: holder.nutDiameter / 2, zFrom: stickout, zTo: nutTop },
    { part: 'body', radius: holder.bodyDiameter / 2, zFrom: nutTop, zTo: Infinity },
  ]
}

/**
 * Stock model SM-9: the parts of the envelope checked against the stock as cut – what lies above
 * the flutes and must never touch material: the shank where it is wider than the cut (from the
 * flute length up to the stickout, or up without a holder), the collet nut and the spindle body
 * (`toolEnvelope`'s). The flutes cut, so they are never checked. Empty without a holder and
 * without a wider shank (nothing to check: the plane rule stays).
 * Doc: docs/modes/tool-holder.md#holder-against-the-stock
 */
export function stockEnvelope(
  tool: {
    readonly diameter: number
    readonly shankDiameter?: number
    readonly fluteLength: number
  },
  stickout: number | undefined,
  holder: HolderSizes | undefined,
): ClearanceSegment[] {
  const out: ClearanceSegment[] = []
  const shank = tool.shankDiameter ?? tool.diameter
  if (
    shank > tool.diameter + SHANK_WIDER &&
    (stickout === undefined || tool.fluteLength < stickout)
  )
    out.push({
      part: 'shank',
      radius: shank / 2,
      zFrom: tool.fluteLength,
      ...(holder === undefined || stickout === undefined ? {} : { zTo: stickout }),
    })
  if (holder === undefined || stickout === undefined) return out
  for (const s of toolEnvelope(tool, stickout, holder))
    if (s.part !== 'tool')
      out.push({
        part: s.part,
        radius: s.radius,
        zFrom: s.zFrom,
        ...(s.zTo === Infinity ? {} : { zTo: s.zTo }),
      })
  return out
}

/** A shank this much (mm) wider than the cutting Ø counts as wider (library values to 0.01 mm). */
export const SHANK_WIDER = 0.01

/**
 * FR4: the slot width of a new through outside profile chosen by time. The library's flat end
 * mills up to 1/4″ are timed by arithmetic (no toolpath) at the feed the plan would use: their
 * preset for the stock's material, else auto mode's calculator, at the plan machine's limits and
 * feeds level. When the fastest is wider than the default slot, the slot takes its Ø rounded up,
 * unless the wider slot leaves the stock, touches another operation of the face, or no fitting
 * tool is faster in it than in the default slot (the fit rules, inside corners included, are the
 * auto choice's).
 * Doc: docs/modes/design-v0.2.md#tool-choice-fixes (FR4), docs/plans/proposal-fits-and-repeats.md#slot-of-a-new-outline
 * Pure and headless; mm in the face frame.
 */
import { None, Some, type Option } from '../../shared/result'
import { regionArea, reverseLoop, signedArea } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { parameterChecks } from '../geometry/dfm'
import type { OperationGeometry, PartGeometryInput } from '../geometry/model'
import { profileLoops } from '../geometry/outline'
import { machineLimits } from '../feeds-speeds/suggest'
import type { Machine } from '../library/machine'
import { resolveHolder } from '../library/holder'
import { recommendedStickout, stickoutRange, toolLengthsOf } from '../library/stickout'
import { Tool } from '../library/tool'
import { STICKOUT_CLEARANCE } from '../plan/checks'
import { pickPreset, resolveFeeds } from '../plan/feeds'
import { operationFootprint } from '../toolpath/widen-slot'
import { OUTLINE_SLOT_MAX_MM } from './outline-margin'
import {
  dfmTool,
  fitOf,
  fittingLibraryTools,
  lengthSourceUp,
  roundUpLength,
  type ChoiceInput,
} from './tool-choice'

/** The widest tool the slot follows: 1/4″ (FRQ4 (a)), with the tool match tolerance. */
export const SLOT_BY_TIME_MAX = OUTLINE_SLOT_MAX_MM + 0.01

/** Overlap (mm²) below which a wider slot does not count as touching another operation. */
const TOUCH_AREA = 1e-3

/** The slot codes that say the slot runs out of the stock. */
const LEAVES = new Set(['dfm.slotLeavesStock', 'dfm.slotOpensStock'])

export interface SlotTimeInput extends ChoiceInput {
  /** The part's geometry input (the stock and the face's other operations). */
  readonly part: PartGeometryInput
  /** The machine the plan would cut on (its limits and feeds level); None: no limits. */
  readonly machine: Option<Machine>
}

/**
 * Seconds per mm of outline for `tool` cutting a through slot `width` wide and `depth` deep: the
 * levels (depth ÷ stepdown) × the offset rings across the slot (one, plus one per half Ø of
 * extra width, as `profileStep` spaces them) ÷ the feed. Undefined when the feed or the stepdown
 * does not resolve (no preset, no calculator data).
 */
export function slotSecondsPerMm(
  tool: Tool,
  width: number,
  depth: number,
  input: Pick<SlotTimeInput, 'materialClass' | 'machine' | 'units'>,
): number | undefined {
  const preset = pickPreset(tool, input.materialClass, undefined)
  const level = input.machine.andThen((m) => m.feedsLevel)
  const feeds = resolveFeeds({
    kind: 'profile',
    tool,
    preset,
    overrides: {},
    materialClass: input.materialClass,
    machine: input.machine.map(machineLimits),
    // as the plan: auto mode when the tool has no preset for the material
    auto: preset.isNone(),
    units: input.units,
    // DF877, DF945: the stickout the plan recommends for this cut alone, without its clamps
    stickout: recommendedStickout(
      depth + STICKOUT_CLEARANCE,
      stickoutRange(
        toolLengthsOf(tool),
        resolveHolder(tool, input.machine).andThen((h) => h.colletDepth.map((q) => q.canonical)),
      ),
      input.units,
    ).stickout,
    ...(level.isSome() ? { level: level.unwrap(), levelSource: 'machine' as const } : {}),
  })
  const feed = feeds.fields.feedRate.map((f) => f.value).unwrapOr(0)
  const ap = feeds.fields.stepdown.map((f) => f.value).unwrapOr(0)
  if (!(feed > 0) || !(ap > 0)) return undefined
  const D = tool.diameter.canonical
  const levels = Math.max(1, Math.ceil(depth / ap - 1e-9))
  const rings = 1 + Math.max(0, Math.ceil((width - D) / (D / 2) - 1e-9))
  return (levels * rings * 60) / feed
}

interface Timed {
  readonly tool: Tool
  readonly width: number
  readonly seconds: number
}

/**
 * The slot width (a source in the project units) a new through outside profile takes by time,
 * or None to keep its default (`input.geometry.slotWidth`). See the module comment.
 */
export function slotWidthByTime(input: SlotTimeInput): Option<string> {
  const g = input.geometry
  if (g.kind !== 'profile' || g.side !== 'outside' || g.depth !== undefined) return None
  if (g.roughing === true || g.skin !== undefined) return None
  const base = g.slotWidth
  const depth = g.throughDepth ?? input.part.stock.thickness
  const at = (width: number): ChoiceInput => ({ ...input, geometry: { ...g, slotWidth: width } })
  const timed = (tool: Tool, width: number): Timed | undefined => {
    const seconds = slotSecondsPerMm(tool, width, depth, input)
    return seconds === undefined ? undefined : { tool, width, seconds }
  }
  const flats = input.library.flatMap((i) =>
    i.values instanceof Tool && i.values.type === 'flatEndMill' ? [i.values] : [],
  )
  // the default slot's fastest fitting tool: nothing timed there, nothing to compare
  const now = fastest(
    flats.flatMap((t) => (fitOf(dfmTool(t), input) === undefined ? [timed(t, base)] : [])),
  )
  if (now === undefined) return None
  const wider = fastest(
    flats.flatMap((t) => {
      const d = t.diameter.canonical
      if (d <= base + 1e-9 || d > SLOT_BY_TIME_MAX) return []
      const width = roundUpLength(d, input.units)
      return fitOf(dfmTool(t), at(width)) === undefined ? [timed(t, width)] : []
    }),
  )
  if (wider === undefined || !(wider.seconds < now.seconds)) return None
  // the auto choice in the wider slot must be faster too (a preset can rank a narrower tool first)
  const chosen = fittingLibraryTools(at(wider.width))[0]
  const chosenTime = chosen === undefined ? undefined : timed(chosen.tool, wider.width)
  if (chosenTime === undefined || !(chosenTime.seconds < now.seconds)) return None
  if (leavesStock(input, base, wider.width)) return None
  if (input.region2d === undefined || touches(input.region2d, input, base, wider.width)) return None
  return Some(lengthSourceUp(wider.tool.diameter.canonical, input.units))
}

/** The quickest of `all` (undefined entries skipped); ties keep the earlier (narrower) one. */
function fastest(all: readonly (Timed | undefined)[]): Timed | undefined {
  let best: Timed | undefined
  for (const t of all)
    if (
      t !== undefined &&
      (best === undefined ||
        t.seconds < best.seconds - 1e-12 ||
        (Math.abs(t.seconds - best.seconds) <= 1e-12 && t.width < best.width))
    )
      best = t
  return best
}

/** The slot codes (`dfm.slotLeavesStock`, `slotOpensStock`) the profile gets at `width`. */
function stockCodes(input: SlotTimeInput, width: number): Set<string> {
  const g = input.geometry
  const op = { ...g, slotWidth: width } as OperationGeometry
  return new Set(
    parameterChecks(
      { ...input.part, operations: [op] },
      {
        tools: [],
        unitSystem: input.units === 'inch' ? 'inch' : 'metric',
        ...(input.region2d !== undefined && { region2d: input.region2d }),
      },
    )
      .map((w) => w.code)
      .filter((c) => LEAVES.has(c)),
  )
}

/** Whether the wider slot runs out of the stock where the default one does not. */
function leavesStock(input: SlotTimeInput, base: number, width: number): boolean {
  const before = stockCodes(input, base)
  return [...stockCodes(input, width)].some((c) => !before.has(c))
}

/**
 * Whether the wider slot overlaps another operation of the face (`operationFootprint`: a pocket,
 * a hole, a Line, another profile's loop and slot) more than the default slot does. A footprint
 * that does not build counts as touching (the default stays).
 */
function touches(port: Region2dPort, input: SlotTimeInput, base: number, width: number): boolean {
  const g = input.geometry
  if (g.kind !== 'profile') return true
  // FR6: every outline
  const { chains } = profileLoops(g)
  if (chains[0]!.elements.length === 0) return true
  const loop = port.normalise(chains.map((c) => (signedArea(c) > 0 ? c : reverseLoop(c))))
  if (loop.isErr()) return true
  const band = (w: number) => port.offset(loop.unwrap(), -w)
  const narrow = band(base)
  const wide = band(width)
  if (narrow.isErr() || wide.isErr()) return true
  for (const o of input.part.operations) {
    if (o.id === g.id || (o.direction ?? '+z') !== (g.direction ?? '+z')) continue
    if (o.plane !== undefined || g.plane !== undefined) continue
    const f = operationFootprint(port, o)
    if (f.isErr()) return true
    const zone = f.unwrap()
    if (zone === undefined) continue
    const a = port.intersect(narrow.unwrap(), zone)
    const b = port.intersect(wide.unwrap(), zone)
    if (a.isErr() || b.isErr()) return true
    if (regionArea(b.unwrap()) > regionArea(a.unwrap()) + TOUCH_AREA) return true
  }
  return false
}

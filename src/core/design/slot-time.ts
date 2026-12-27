/**
 * FR4: the slot width of a new through outside profile chosen by time. The library's flat end
 * mills up to 1/4″ are timed by arithmetic (no toolpath) at the feed the plan would use: their
 * preset for the stock's material, else auto mode's calculator, at the plan machine's limits and
 * feeds level. Each wider one gives a slot as wide as itself (its Ø rounded up), timed with the
 * tool the auto choice takes there; the fastest slot wins when it beats the default one, does not
 * leave the stock and does not touch another operation of the face (the fit rules, inside corners
 * included, are the auto choice's). A tool the plan would warn about as overloaded or clogged
 * makes no slot wider (alpha TP3).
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
import { pickPreset, resolveFeeds, type FeedWarningCode } from '../plan/feeds'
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

/**
 * The plan's warnings that a cut is too much for its tool. Not those of a slow feed (`rubbing`,
 * `feedClamped`): a bit held at its own max feed is timed at it and may still be the faster one.
 */
const OVERLOADS: ReadonlySet<FeedWarningCode> = new Set([
  'feeds.manyFlutes',
  'feeds.chipLoadHigh',
  'feeds.powerExceeded',
  'feeds.farAbove',
])

export interface SlotTimeInput extends ChoiceInput {
  /** The part's geometry input (the stock and the face's other operations). */
  readonly part: PartGeometryInput
  /** The machine the plan would cut on (its limits and feeds level); None: no limits. */
  readonly machine: Option<Machine>
}

interface SlotTime {
  /** Per mm of outline. */
  readonly seconds: number
  /** The plan would warn that the cut is too much for the tool (`OVERLOADS`). */
  readonly warned: boolean
}

/**
 * The time per mm of outline for `tool` cutting a through slot `width` wide and `depth` deep: the
 * levels (depth ÷ stepdown) × the offset rings across the slot (one, plus one per half Ø of
 * extra width, as `profileStep` spaces them) ÷ the feed. Undefined when the feed or the stepdown
 * does not resolve (no preset, no calculator data).
 */
function slotTime(
  tool: Tool,
  width: number,
  depth: number,
  input: Pick<SlotTimeInput, 'materialClass' | 'machine' | 'units'>,
): SlotTime | undefined {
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
  return {
    seconds: (levels * rings * 60) / feed,
    warned: feeds.warnings.some((w) => w.severity === 'warning' && OVERLOADS.has(w.code)),
  }
}

interface Timed extends SlotTime {
  readonly width: number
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
    const time = slotTime(tool, width, depth, input)
    return time === undefined ? undefined : { width, ...time }
  }
  const flats = input.library.flatMap((i) =>
    i.values instanceof Tool && i.values.type === 'flatEndMill' ? [i.values] : [],
  )
  // the default slot's fastest fitting tool: nothing timed there, nothing to compare
  const inBase = flats.flatMap((t) => {
    const time = fitOf(dfmTool(t), input) === undefined ? timed(t, base) : undefined
    return time === undefined ? [] : [time]
  })
  if (inBase.length === 0) return None
  const clean = inBase.filter((t) => !t.warned)
  const now = Math.min(...(clean.length > 0 ? clean : inBase).map((t) => t.seconds))
  // each wider tool's own slot, with the tool the auto choice takes in it: that is what is cut
  const widths = new Set(
    flats.flatMap((t) => {
      const d = t.diameter.canonical
      return d <= base + 1e-9 || d > SLOT_BY_TIME_MAX ? [] : [roundUpLength(d, input.units)]
    }),
  )
  const wider = [...widths]
    .flatMap((width) => {
      const chosen = fittingLibraryTools(at(width))[0]
      const time = chosen === undefined ? undefined : timed(chosen.tool, width)
      return time === undefined || time.warned || !(time.seconds < now) ? [] : [time]
    })
    .sort((a, b) =>
      Math.abs(a.seconds - b.seconds) <= 1e-12 ? a.width - b.width : a.seconds - b.seconds,
    )
  const { region2d } = input
  const best = wider.find(
    ({ width }) =>
      !leavesStock(input, base, width) &&
      region2d !== undefined &&
      !touches(region2d, input, base, width),
  )
  return best === undefined ? None : Some(lengthSourceUp(best.width, input.units))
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

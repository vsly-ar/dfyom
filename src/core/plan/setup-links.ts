/**
 * A setup's safe links (hardening DF64) from its plan operation inputs and current toolpaths:
 * the settings from the setup record, the pauses from the machine, a small cache by the chain of
 * toolpath hashes and the link settings, the links summary of `plan.warning.list` / `plan_get` and
 * the findings `plan.links.clampHeightUnknown` and DF59's `clampsAboveClearance`.
 * Doc: docs/modes/safe-links.md#agent-api-and-settings
 */
import { finish, type Stepped } from '../workers/steps'
import type { Holder } from '../library/holder'
import type { TiltGeometry } from '../geometry/plane'
import { tiltGround, type TiltTruth } from '../toolpath/tilt'
import type { Machine } from '../library/machine'
import { Quantity } from '../quantity/quantity'
import type { Option } from '../../shared/result'
import type { ToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import {
  planningLinks,
  type LinkEdit,
  type LinkHolder,
  type LinkOperation,
  type LinkSettings,
  type LinksSummary,
  type Retraction,
  type SetupLinks,
} from '../toolpath/links'
import type { LineMove, RapidMove, Toolpath, Vec3 } from '../toolpath/model'
import { machinePlanner, type PlannerSettings } from '../toolpath/motion-time'
import { STICKOUT_CLEARANCE, type PlanWarning } from './checks'
import { findingScope, nameToken } from './finding-key'
import type { PlanOperationInput } from './inputs'
import { keptAnswers } from './kept-by-content'
import { skinnedPlanOperation } from './passes/skin'
import type { SetupTravel } from './material-check'
import type { SetupDTO } from './plan.dto'
import { setupWorkholding, type WorkholdingPlan } from './workholding/setup'
import { setupStockSize } from './setups'
import { unevenFace } from './z-reference'
import type { Stock } from '../library/stock'

/** The setup's retraction policy (absent = `minimum`). */
export const setupRetraction = (s: Pick<SetupDTO, 'retraction'>): Retraction =>
  s.retraction ?? 'minimum'

/** The setup's clamp height above the stock top (mm); undefined = unknown. */
export function setupClampHeight(s: Pick<SetupDTO, 'clampHeight'>): number | undefined {
  if (s.clampHeight === undefined) return undefined
  return Quantity.fromDTO(s.clampHeight).mapOr(undefined, (q) => q.canonical)
}

/**
 * The link settings of a setup (mm). With workholding items their obstacles bound the links and
 * the clamp height is ignored (it stays the fallback for a setup without items); with a holder on
 * the machine too, the nut and body stay above them (DF132 H4, `holderFloor`); a tool's own holder
 * rides on its link operation (H6, `linkOperations`). `trustSetup`: the toolpath cache's mode
 * (DF1157); a clamp height above 0 says something stands there that is not modelled.
 */
export function linkSettings(
  setup: SetupDTO,
  stock: Stock,
  machine: Option<Machine>,
  trustSetup: boolean,
): LinkSettings {
  const size = setupStockSize(stock, setup)
  const len = (q: SetupDTO['clearanceHeight']) => Quantity.fromDTO(q).mapOr(0, (v) => v.canonical)
  // workholding.md#links-and-safe-heights: modelled items are the floor in place of the clamp
  // height, and the clearance the program uses follows them
  const holding = setupWorkholding(setup, { stock, machine })
  const items = holding.prisms.length > 0
  const clampHeight = items ? undefined : setupClampHeight(setup)
  const raw = unevenFace({ stock }, setup)
  return {
    retraction: setupRetraction(setup),
    clearance: holding.clearance,
    margin: len(setup.retractHeight),
    ...(clampHeight === undefined ? {} : { clampHeight }),
    ...(trustSetup && setup.plane === undefined && !((clampHeight ?? 0) > 0)
      ? { trustSetup: true as const }
      : {}),
    ...(items ? { obstacles: holding.obstacles } : {}),
    ...(items ? linkHolder(machine, holding.obstacles.margin) : {}),
    stock: [size.x[1], size.y[1], size.z[1]],
    ...(raw === undefined ? {} : { raw }),
    ...machine.mapOr<{ rates?: Vec3; planner?: PlannerSettings }>({}, (m) => {
      const planner = machinePlanner(m)
      return {
        rates: [
          m.maxFeedRate.x.canonical,
          m.maxFeedRate.y.canonical,
          m.maxFeedRate.z.canonical,
        ] as Vec3,
        ...(planner === undefined ? {} : { planner }),
      }
    }),
  }
}

/**
 * The machine's holder for the links (tool-holder.md § Implementation (H4)): its sizes in mm, and
 * the nut and body kept the workholding margin, at least `STICKOUT_CLEARANCE`, above the items.
 */
function linkHolder(machine: Option<Machine>, margin: number): { holder?: LinkHolder } {
  const h = machine.andThen((m) => m.holder)
  return h.isNone() ? {} : { holder: linkHolderOf(h.unwrap(), margin) }
}

function linkHolderOf(h: Holder, margin: number): LinkHolder {
  return {
    nutDiameter: h.nutDiameter.canonical,
    nutLength: h.nutLength.canonical,
    bodyDiameter: h.bodyDiameter.canonical,
    above: Math.max(margin, STICKOUT_CLEARANCE),
  }
}

/**
 * The link operations of a setup: one per plan operation in machining order; a tool change, or a
 * spindle speed change on a manual spindle (its `M0`), pauses before it. With the workholding
 * `margin` (items with prisms), a tool with its own holder (DF132 H6) carries it for the floor.
 * `unchecked`: per input, an operation the travel pass leaves as generated (DF225 T2).
 */
export function linkOperations(
  inputs: readonly PlanOperationInput[],
  toolpaths: readonly Toolpath[],
  machine: Option<Machine>,
  margin?: number,
  unchecked?: readonly boolean[],
): LinkOperation[] {
  const manual = machine.mapOr(false, (m) => m.spindle.control === 'manual')
  // the program's toolpath before: already-cut operations are not in it (DF135)
  let before: Toolpath | undefined
  return inputs.map((input, i) => {
    const tp = toolpaths[i]!
    const after = before
    if (input.cut !== true) before = tp
    return {
      ...(input.cut === true ? { cut: true } : {}),
      ...(unchecked?.[i] === true ? { unchecked: true } : {}),
      toolpath: tp,
      tool: toolpathTool(input.tool, input.toolSnapshotId),
      stickout: input.stickout,
      ...(margin === undefined || input.tool.holder.isNone()
        ? {}
        : { holder: linkHolderOf(input.tool.holder.unwrap(), margin) }),
      // a skin pass frees parts: the tool travels over them at the clearance height, never lower
      pauseBefore:
        after === undefined ||
        skinnedPlanOperation(input.planOperationId) !== undefined ||
        after.tool !== tp.tool ||
        (manual && after.spindleSpeed !== tp.spindleSpeed),
    }
  })
}

// ── Cache ─────────────────────────────────────────────────────────────────────────────────

const CACHE_SIZE = 16
const cache = new Map<string, { toolpaths: readonly Toolpath[]; links: SetupLinks }>()

/** A setup's links ready to plan: their key and objects in the cache, and `planLinks`' arguments. */
export interface PreparedLinks {
  readonly key: string
  readonly objects: readonly Toolpath[]
  readonly ops: readonly LinkOperation[]
  readonly settings: LinkSettings
  readonly travel?: SetupTravel
}

function prepareLinks(
  inputs: readonly PlanOperationInput[],
  toolpaths: readonly Toolpath[],
  settings: LinkSettings,
  travel?: SetupTravel,
): PreparedLinks {
  const machine = inputs[0]?.machine
  // the toolpaths are in the WCS: a moved work zero (alignment DF78) moves the stock and items
  const zero = inputs[0]?.setup.zero
  if (zero !== undefined) settings = { ...settings, zero: [zero[0], zero[1]] }
  // SM-10c: a tilted setup links at its clearance (above the stock's highest point) over the
  // tilted stock box, in its footprint; SM-10h: under the truth after the earlier setups
  const tilt = inputs[0]?.setup.tilt
  if (tilt !== undefined)
    settings = tiltedLinkSettings(settings, inputs[0]!.setup, tilt, travel?.truth, machine)
  if (travel?.rims === true) settings = { ...settings, rims: true }
  // an already-cut operation (DF135) changes the links but not its hash
  const key = JSON.stringify([
    inputs.map((i) => (i.cut === true ? `${i.inputHash}:cut` : i.inputHash)),
    settings,
    travel?.key ?? [],
    travel?.claims?.key ?? null,
    travel?.unchecked ?? [],
  ])
  // a tilted setup's envelope rule reads each tool's own holder too (no items: margin 0)
  const margin = settings.obstacles?.margin ?? (settings.envelope === true ? 0 : undefined)
  return {
    key,
    // the same toolpath objects too (the toolpath cache hands out one object per hash)
    objects: [...toolpaths, ...(travel?.sources ?? [])],
    ops:
      machine === undefined
        ? []
        : linkOperations(inputs, toolpaths, machine, margin, travel?.unchecked),
    settings,
    ...(travel === undefined ? {} : { travel }),
  }
}

/** The kept links of exactly `p` (its key and its toolpath objects), if there are any. */
export function keptLinks(p: PreparedLinks): SetupLinks | undefined {
  const hit = keptAnswers.on ? cache.get(p.key) : undefined
  if (hit === undefined || !hit.toolpaths.every((t, i) => t === p.objects[i])) return undefined
  cache.delete(p.key)
  cache.set(p.key, hit)
  return hit.links
}

/** Keeps `links` for exactly `p`. */
export function keepLinks(p: PreparedLinks, links: SetupLinks): void {
  if (!keptAnswers.on) return
  cache.delete(p.key)
  cache.set(p.key, { toolpaths: p.objects, links })
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
}

/** The kept links of `p`, else planned now. */
const linksOf = (p: PreparedLinks): SetupLinks => keptLinks(p) ?? finish(linking(p))

function* linking(p: PreparedLinks): Stepped<SetupLinks> {
  const kept = keptLinks(p)
  if (kept !== undefined) return kept
  const { travel } = p
  const links = yield* planningLinks(
    p.ops,
    p.settings,
    travel?.seed,
    travel?.claims?.claims,
    travel?.below,
  )
  keepLinks(p, links)
  return links
}

/**
 * `planLinks` for a setup, cached by the chain of input hashes (they cover the toolpaths), the
 * link settings and the travel pass's seed (`travel`, DF225 T2: the earlier setups of the face
 * and the opposite face's air below; absent = none, the field starts at the stock top): an edit elsewhere recomputes only its own
 * setup's links and those of the later setups of its face.
 */
export const cachedSetupLinks = (
  inputs: readonly PlanOperationInput[],
  toolpaths: readonly Toolpath[],
  settings: LinkSettings,
  travel?: SetupTravel,
): SetupLinks => finish(cachingSetupLinks(inputs, toolpaths, settings, travel))

/** `cachedSetupLinks` in pieces (`Stepped`), for the export. */
export const cachingSetupLinks = (
  inputs: readonly PlanOperationInput[],
  toolpaths: readonly Toolpath[],
  settings: LinkSettings,
  travel?: SetupTravel,
): Stepped<SetupLinks> => linking(prepareLinks(inputs, toolpaths, settings, travel))

/**
 * SM-10c: a tilted setup's link settings: the program's clearance, the footprint turned as the
 * WCS, the deepest material as the through depth and the stock box as the links' and the travel
 * pass's field top. SM-10h: the field under the truth after the earlier setups (`truth`) and the
 * setup's own retraction, so links are lowered over the cleared footprint, and outside it over
 * the clamps when the clamp height is known, counted (as the clearance) from the stock's highest
 * point. The envelope rule (`envelope`, docs/architecture/stock-model.md#tilted-links-the-envelope-rule)
 * in place of the stickout rule: the machine's holder (a tool's own rides on its operation) kept
 * above the truth and the clamps along each lowered link.
 */
function tiltedLinkSettings(
  settings: LinkSettings,
  setup: PlanOperationInput['setup'],
  tilt: TiltGeometry,
  truth: TiltTruth | undefined,
  machine: Option<Machine> | undefined,
): LinkSettings {
  const { length: L, width: W, thickness } = tilt.stock
  const turned = setup.rotation % 180 !== 0
  const { clampHeight, ...rest } = settings
  return {
    ...rest,
    ...(clampHeight === undefined ? {} : { clampHeight: clampHeight + tilt.top }),
    clearance: setup.clearanceHeight,
    stock: [turned ? W : L, turned ? L : W, thickness],
    ground: tiltGround(tilt, setup.rotation, setup.zero, truth),
    envelope: true,
    ...(machine === undefined ? {} : linkHolder(machine, 0)),
  }
}

/**
 * A setup's links from the toolpath cache, ready to plan; undefined until every toolpath of the
 * setup is current (like `overreach`). `travel`: the travel pass's seed (`currentSetupTravel`).
 */
export function preparedLinks(
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  stock: Stock,
  machine: Option<Machine>,
  travel?: SetupTravel,
): PreparedLinks | undefined {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  if (own.length === 0 || own.length !== setup.operations.length) return undefined
  const current: Toolpath[] = []
  for (const i of own) {
    const tp = toolpaths.get(i.inputHash)
    if (tp === undefined) return undefined
    current.push(tp)
  }
  return prepareLinks(
    own,
    current,
    linkSettings(setup, stock, machine, toolpaths.trustSetup),
    travel,
  )
}

/** The links of `preparedLinks`. */
export function currentSetupLinks(
  ...args: Parameters<typeof preparedLinks>
): SetupLinks | undefined {
  const p = preparedLinks(...args)
  return p === undefined ? undefined : linksOf(p)
}

/**
 * A lowered link as `plan.warning.list` returns it for the scenes (DF64 L3): its edit of the
 * generated toolpaths (`linkedToolpaths`) and the time it saves (s; 0 without a machine).
 * `from` and `into`: the operations it joins, by id: whoever applies it may hold another list than
 * the links were planned over (DF1397).
 */
export interface LoweredLinkDTO {
  from: string
  into: string
  trim: LinkEdit['trim']
  tail: [number, number, number][]
  head: [number, number, number][]
  savedSeconds: number
  /** Rapid length it saves (mm; DF225 U2). */
  savedLength: number
}

/**
 * A run of rapids the travel pass raised (DF225 T2) as `plan.warning.list` returns it for the
 * class totals (DF225 U2): its operation, the time (s; 0 without a
 * machine) and the length (mm) it adds; and for the scenes its edit of the linked toolpath
 * (`programToolpaths`, DF225: they draw the raised moves the post gets).
 */
export interface RaisedRunDTO {
  planOperationId: string
  seconds: number
  length: number
  edit: { start: number; count: number; moves: (RapidMove | LineMove)[] }
}

/**
 * The summary as `plan.warning.list` returns it; times null without a machine. `ids`: the plan
 * operations the links were planned over, in that order.
 */
export function linksSummaryDTO(
  links: SetupLinks,
  timed: boolean,
  ids: readonly string[],
): {
  count: number
  low: number
  atClearance: number
  seconds: number | null
  savedSeconds: number | null
  raised: number
  raisedSeconds: number | null
  lowered: LoweredLinkDTO[]
  raisedRuns: RaisedRunDTO[]
} {
  const s: LinksSummary = links.summary
  const r = (v: number) => Math.round(v * 10) / 10
  const p = (v: Vec3): [number, number, number] => [v[0], v[1], v[2]]
  return {
    count: s.count,
    low: s.low,
    atClearance: s.atClearance,
    seconds: timed ? r(s.seconds) : null,
    savedSeconds: timed ? r(s.savedSeconds) : null,
    raised: s.raised,
    raisedSeconds: timed ? r(s.raisedSeconds) : null,
    lowered: links.links.flatMap((l) =>
      l.edit === undefined
        ? []
        : [
            {
              from: ids[l.from]!,
              into: ids[l.index]!,
              trim: l.edit.trim,
              tail: l.edit.tail.map(p),
              head: l.edit.head.map(p),
              savedSeconds: timed ? l.fullSeconds - l.seconds : 0,
              savedLength: l.fullLength - l.length,
            },
          ],
    ),
    raisedRuns: links.raised.map((t) => ({
      planOperationId: ids[t.index]!,
      seconds: timed ? t.seconds : 0,
      length: t.length,
      edit: {
        start: t.edit.start,
        count: t.edit.count,
        moves: t.edit.moves.map((m) => ({ ...m, to: p(m.to) })),
      },
    })),
  }
}

/**
 * Info `plan.links.clampHeightUnknown`: links stayed at the clearance height only because they
 * cross outside the cleared footprint and the clamp height is unknown. `ids` as in
 * `linksSummaryDTO`: its places are the pairs of operations (DF1407).
 */
export function linksFindings(
  setupId: string,
  links: SetupLinks,
  timed: boolean,
  ids: readonly string[],
): PlanWarning[] {
  const u = links.clampHeightUnknown
  if (u === undefined) return []
  const seconds = Math.round(u.savedSeconds)
  const about = timed && seconds > 0 ? `, about ${seconds} s` : ''
  return [
    {
      code: 'plan.links.clampHeightUnknown',
      severity: 'info',
      message: `Enter the clamp height to lower ${u.links} link${u.links === 1 ? '' : 's'} between operations${about}`,
      field: 'setup.clampHeight',
      rule: 'clampHeightUnknown',
      params: {
        setupId,
        links: u.links,
        ...(timed ? { seconds } : {}),
        scope: findingScope(
          links.links.flatMap((l) =>
            l.withClampSeconds === undefined ? [] : [nameToken(ids[l.from]!, ids[l.index]!)],
          ),
        ),
      },
    },
  ]
}

/**
 * DF59's remaining warning (safe-links.md#clamps, Q96): with a clamp height, the clearance height
 * must clear the clamps by the retract height (tool changes, start and end pass over them). Only
 * for a setup without workholding items.
 */
export function clampFindings(setup: SetupDTO, plan: WorkholdingPlan): PlanWarning[] {
  const clamp = setupClampHeight(setup)
  // with modelled items, workholding.md's own clearance finding replaces this one
  if (clamp === undefined || setupWorkholding(setup, plan).prisms.length > 0) return []
  const len = (q: SetupDTO['clearanceHeight']) => Quantity.fromDTO(q).mapOr(0, (v) => v.canonical)
  const clearance = len(setup.clearanceHeight)
  const margin = len(setup.retractHeight)
  if (clearance >= clamp + margin - 1e-9) return []
  return [
    {
      code: 'plan.check',
      severity: 'warning',
      message: `the clearance height is less than the retract height above the clamps: raise it to at least ${Math.round((clamp + margin) * 1000) / 1000} mm or lower the clamps`,
      field: 'setup.clearanceHeight',
      rule: 'clampsAboveClearance',
      params: {
        setupId: setup.id,
        clearanceHeight: clearance,
        clampHeight: clamp,
        needed: clamp + margin,
      },
    },
  ]
}

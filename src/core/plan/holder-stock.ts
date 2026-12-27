/**
 * Holder and shank against the stock as cut (stock model SM-9): a setup's operations whose
 * collet nut, spindle body or wider shank goes below the stock face
 * are walked move by move over the truth of their face – the earlier operations of the face
 * swept in machining order, what runs cut, the recut units' as-cut stamps – so the nut may dip
 * into a cavity wide enough for it, and a wall it meets is a hit. Plan shows the hits once the
 * toolpaths are current (`currentSetupHolder`, `holderStockFindings`); the export refuses them
 * (`holderStockCheck` over the final moves). Without a holder or a toolpath the plane rule stays.
 * The laser module beside the spindle (module-clearance.ts) is checked in the same sweep.
 * Doc: docs/modes/tool-holder.md#holder-against-the-stock,
 * docs/architecture/stock-model.md#holder-and-shank-vs-stock-sm-9
 *
 * Pure, headless.
 */
import type { Region2dPort } from '../geometry/2d/port'
import { resolveHolder } from '../library/holder'
import { HOLDER_STOCK_MARGIN, type ClearancePart, type ClearanceSegment } from '../stock/clearance'
import type { ToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { SetupLinks } from '../toolpath/links'
import type { Toolpath } from '../toolpath/model'
import { finish, type Stepped } from '../workers/steps'
import { milledOperations, stockSizeOf } from './aids'
import { stickoutRemedy, usableStickout, type PlanWarning } from './checks'
import {
  sweepingHolder,
  type HolderOperation,
  type HolderRequest,
  type HolderStockHit,
  type HolderStockResult,
} from './holder-sweep'
import { asCutStamps, type AsCutStamp } from './in-process-stock'
import type { PlanOperationInput } from './inputs'
import { keptAnswers } from './kept-by-content'
import { modulePose, type ModuleEntry } from './module-clearance'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { tiltTruth } from './tilt-truth'
import { stockEnvelope } from './workholding/envelope'
import { holderSizes } from './workholding/findings'

/** An operation of the face in machining order, its toolpath (its setup's WCS) and whether to check it. */
export interface HolderEntry {
  readonly input: PlanOperationInput
  readonly toolpath: Toolpath
  /** Checked: an operation of the setup's program; else it only cuts the truth. */
  readonly check: boolean
}

/** The envelope parts of an operation checked against the stock (`stockEnvelope`). */
export function operationEnvelope(input: PlanOperationInput): ClearanceSegment[] {
  const t = input.tool
  return stockEnvelope(
    {
      diameter: t.diameter.canonical,
      ...(t.shankDiameter.isSome() ? { shankDiameter: t.shankDiameter.unwrap().canonical } : {}),
      fluteLength: t.fluteLength.canonical,
    },
    input.stickout,
    resolveHolder(t, input.machine).mapOr(undefined, holderSizes),
  )
}

/** What the sweep (holder-sweep.ts) needs of one face's operations, as plain data. */
export function holderRequest(
  plan: LoadedPlan,
  entries: readonly HolderEntry[],
  stamps: readonly AsCutStamp[] = [],
): HolderRequest {
  const stock = stockSizeOf(plan)
  const own = entries.at(-1)?.input.setup
  const tilt = own?.tilt
  const truth =
    own === undefined || tilt === undefined
      ? undefined
      : tiltTruth(
          own,
          stock,
          entries.filter((e) => e.input.setup.id !== own.id),
        )
  return {
    stock,
    entries: entries.map((e): HolderOperation => {
      const { input } = e
      const pose = e.check ? modulePose(plan, input) : undefined
      return {
        planOperationId: input.planOperationId,
        setup: {
          direction: input.setup.direction,
          rotation: input.setup.rotation,
          ...(input.setup.zero === undefined ? {} : { zero: input.setup.zero }),
        },
        cut: input.cut === true,
        check: e.check,
        tool: toolpathTool(input.tool, input.toolSnapshotId),
        toolpath: e.toolpath,
        stickout: input.stickout,
        envelope: e.check ? operationEnvelope(input) : [],
        ...(pose === undefined ? {} : { pose }),
      }
    }),
    stamps,
    ...(tilt === undefined ? {} : { tilt }),
    ...(truth === undefined ? {} : { truth }),
  }
}

/** The check over one face's operations (`sweepingHolder`), at once. */
export const holderStockCheck = (
  plan: LoadedPlan,
  entries: readonly HolderEntry[],
  stamps: readonly AsCutStamp[] = [],
): HolderStockResult => finish(checkingHolderStock(plan, entries, stamps))

/** `holderStockCheck` in pieces (`Stepped`), for the export. */
export const checkingHolderStock = (
  plan: LoadedPlan,
  entries: readonly HolderEntry[],
  stamps: readonly AsCutStamp[] = [],
): Stepped<HolderStockResult> => sweepingHolder(holderRequest(plan, entries, stamps))

// ── Plan findings ─────────────────────────────────────────────────────────────────────────

/** The check's result with the operations of the program it walked. */
export interface CurrentSetupHolder extends HolderStockResult {
  readonly program: readonly ModuleEntry[]
}

const CACHE_SIZE = 16
const cache = new Map<string, { paths: readonly Toolpath[]; result: HolderStockResult }>()

/**
 * What a setup's check walks for Plan, from the toolpath cache and the setup's current links
 * (undefined with full retraction): the earlier setups of its face, then its own operations as the
 * program runs them. Undefined while one of their toolpaths is not current.
 */
function setupEntries(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
): HolderEntry[] | undefined {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  if (own.length === 0 || own.length !== milledOperations(setup).length) return undefined
  const direction = own[0]!.setup.direction
  const plane = own[0]!.setup.tilt?.plane.id
  const index = plan.setups.findIndex((s) => s.id === setup.id)
  const earlierIds = new Set(plan.setups.slice(0, Math.max(0, index)).map((s) => s.id))
  const entries: HolderEntry[] = []
  for (const input of inputs) {
    // SM-10h: a tilted setup reads every earlier setup (its truth)
    if (
      !earlierIds.has(input.setup.id) ||
      (plane === undefined &&
        (input.setup.direction !== direction || input.setup.tilt !== undefined))
    )
      continue
    const tp = toolpaths.get(input.inputHash)
    if (tp === undefined) return undefined
    entries.push({ input, toolpath: tp, check: false })
  }
  for (const [i, input] of own.entries()) {
    const tp = toolpaths.get(input.inputHash)
    if (tp === undefined) return undefined
    // as the export: cut operations and those empty in a tile are not in the program
    const program = input.cut !== true && (input.tileClip === undefined || tp.passes.length > 0)
    entries.push({
      input,
      toolpath: program ? (links?.toolpaths[i] ?? tp) : tp,
      check: program,
    })
  }
  return entries
}

/** The check of a setup ready to run: its key and objects in the cache, and what it sweeps. */
export interface PreparedHolder {
  readonly key: string
  readonly objects: readonly Toolpath[]
  readonly entries: readonly HolderEntry[]
  readonly stamps: readonly AsCutStamp[]
}

/** `currentSetupHolder` up to the sweep; undefined when it does not run. */
export function preparedHolder(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
  port?: Region2dPort,
): PreparedHolder | undefined {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  const poses = own.map((i) => modulePose(plan, i))
  // nothing to check: no operation has a nut, a wider shank or a laser module beside it
  if (own.every((i, k) => poses[k] === undefined && operationEnvelope(i).length === 0))
    return undefined
  const entries = setupEntries(plan, inputs, toolpaths, setup, links)
  if (entries === undefined) return undefined
  const stamps = asCutStamps(plan, port)
  const key = JSON.stringify([
    setup.id,
    entries.map((e) => [e.input.inputHash, e.check]),
    stamps.length === 0 ? null : JSON.stringify(stamps),
    poses,
  ])
  return { key, objects: entries.map((e) => e.toolpath), entries, stamps }
}

/** `p` with the program's toolpaths of `links`, as `preparedHolder` gives it once they are kept. */
export function linkedHolder(p: PreparedHolder, links: SetupLinks): PreparedHolder {
  // the setup's own operations are the last entries, in the links' order
  const first = p.entries.length - links.toolpaths.length
  const entries = p.entries.map((e, i) =>
    e.check ? { ...e, toolpath: links.toolpaths[i - first] ?? e.toolpath } : e,
  )
  return { ...p, entries, objects: entries.map((e) => e.toolpath) }
}

/** The kept result of exactly `p` (its key and its toolpath objects), if there is one. */
export function keptHolder(
  p: Pick<PreparedHolder, 'key' | 'objects'>,
): HolderStockResult | undefined {
  const hit = keptAnswers.on ? cache.get(p.key) : undefined
  if (hit === undefined || !hit.paths.every((t, i) => t === p.objects[i])) return undefined
  cache.delete(p.key)
  cache.set(p.key, hit)
  return hit.result
}

/** Keeps `result` for exactly `p`. */
export function keepHolder(
  p: Pick<PreparedHolder, 'key' | 'objects'>,
  result: HolderStockResult,
): void {
  if (!keptAnswers.on) return
  cache.delete(p.key)
  cache.set(p.key, { paths: p.objects, result })
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
}

/**
 * The check of a setup for Plan's findings (`setupEntries`); undefined when it did not run (the
 * plane rule's warning stays). Cached by the toolpath objects, like the material check.
 */
export function currentSetupHolder(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
  port?: Region2dPort,
): CurrentSetupHolder | undefined {
  const p = preparedHolder(plan, inputs, toolpaths, setup, links, port)
  if (p === undefined) return undefined
  const program = p.entries.filter((e) => e.check)
  const kept = keptHolder(p)
  if (kept !== undefined) return { ...kept, program }
  const result = holderStockCheck(plan, p.entries, p.stamps)
  keepHolder(p, result)
  return { ...result, program }
}

const mm = (v: number): string => String(Math.round(v * 100) / 100 || 0)
const PART_WORD: Readonly<Record<ClearancePart, string>> = {
  shank: 'shank',
  nut: 'collet nut',
  body: 'spindle body',
}

/** A hit's message, without the operation's name (WCS, mm). */
export function holderStockMessage(h: HolderStockHit, input: PlanOperationInput): string {
  const more = h.moves > 1 ? ` (and ${h.moves - 1} more move${h.moves === 2 ? '' : 's'})` : ''
  const where = `near X${mm(h.at[0])} Y${mm(h.at[1])}`
  const met = `material up to Z${mm(h.material)} lies within ${HOLDER_STOCK_MARGIN} mm of it (tip Z${mm(h.tipZ)})${more}`
  if (h.part === 'shank') {
    const shank = input.tool.shankDiameter.mapOr(0, (q) => q.canonical)
    return `the Ø${mm(shank)} shank above the ${mm(input.tool.fluteLength.canonical)} mm flutes reaches Z${mm(h.partZ)} and meets the stock as cut ${where}: ${met}; use a tool with longer flutes or a slimmer shank, or widen the cut`
  }
  const holder = resolveHolder(input.tool, input.machine).mapOr(undefined, holderSizes)
  const size = h.part === 'nut' ? holder?.nutDiameter : holder?.bodyDiameter
  const what = [holder?.name, size === undefined ? undefined : `Ø${mm(size)}`]
    .filter((x) => x !== undefined)
    .join(', ')
  const fix = stickoutRemedy(
    h.neededStickout ?? 0,
    usableStickout(input.tool),
    input.recommendedStickout,
  )
  return `the ${PART_WORD[h.part]}${what === '' ? '' : ` (${what})`} dips to Z${mm(h.partZ)} and meets the stock as cut ${where}: ${met}; ${fix.text}${fix.tooLong ? ': use a longer tool' : ''}, or cut it in a wider cavity`
}

/** Plan's error per hit operation: `plan.check`, rule `holderStock` (the export refuses it). */
export function holderStockFindings(
  setupId: string,
  own: readonly PlanOperationInput[],
  result: HolderStockResult,
): PlanWarning[] {
  return result.hits.flatMap((h): PlanWarning[] => {
    const input = own.find((i) => i.planOperationId === h.planOperationId)
    if (input === undefined) return []
    return [
      {
        code: 'plan.check',
        severity: 'error',
        message: holderStockMessage(h, input),
        planOperationId: h.planOperationId,
        field: h.part === 'shank' ? 'tool' : 'stickout',
        rule: 'holderStock',
        params: {
          setupId,
          part: h.part,
          x: round(h.at[0]),
          y: round(h.at[1]),
          z: round(h.tipZ),
          partZ: round(h.partZ),
          material: round(h.material),
          depth: round(h.depth),
          moveIndex: h.moveIndex,
          moves: h.moves,
          ...(h.neededStickout === undefined ? {} : { neededStickout: h.neededStickout }),
        },
      },
    ]
  })
}

const round = (v: number) => Math.round(v * 1000) / 1000 || 0

/**
 * DF1279: `plan.check` `adaptiveSlower`, the note that an adaptive pass takes over twice as long
 * as the plain (offset) passes would. The plain passes are generated once, in a trial plan at the
 * end of `plan.toolpath.generate` (as `slope-suggestion.ts`), and what they gave is kept with the
 * adaptive toolpath: an edit only looks it up, and a toolpath that is no longer current says nothing.
 * Doc: docs/plans/proposal-adaptive-clearing.md#slower-than-the-plain-passes-df1279
 */
import type { AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import type { ItemLookup } from '../library/snapshot'
import type { ProjectDoc } from '../project/document'
import type { ToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import type { ResolvedFeeds } from './feeds'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { ownsTool } from './passes/fields'
import { targetOf } from './passes/persisted'
import { dropAdaptivePresets } from './passes/preset'
import { decorPlanOperationId, roughedPlanOperation } from './passes/roughing'
import type { PassDTO, PlanDTO } from './plan.dto'

/** Adaptive must take more than this many times as long as the plain passes. */
export const SLOW_ADAPTIVE_RATIO = 2
/** ... and at least this much longer (s). */
export const SLOW_ADAPTIVE_MIN_SAVED = 30

/** The values an adaptive pass's bounded engagement allows; a slot would be overloaded by them. */
export const ADAPTIVE_ENTRIES = ['stepdown', 'stepover', 'feedRate'] as const

/** One adaptive operation (machining view) and the trial plan that cuts it by plain passes. */
export interface PlainTrial {
  readonly planOperationId: string
  readonly adaptive: Toolpath
  /** The machining-view operations whose time is compared. */
  readonly parts: readonly string[]
  readonly before: number
  readonly input: PlanOperationInput
  readonly doc: ProjectDoc
  readonly trialPlanId: string
}

/** What the plain passes gave beside one adaptive toolpath. */
interface Plain {
  readonly seconds: number
  readonly before: number
  readonly now: ResolvedFeeds
  readonly plain: ResolvedFeeds
}

/** By toolpath, for the `inputHash` it was compared under: the plain passes read more than it. */
const compared = new WeakMap<Toolpath, { readonly inputHash: string; readonly plain: Plain }>()

const comparedOf = (tp: Toolpath, input: PlanOperationInput): Plain | undefined => {
  const c = compared.get(tp)
  return c?.inputHash === input.inputHash ? c.plain : undefined
}

const cached = (cache: ToolpathCache, i: PlanOperationInput): Toolpath | undefined =>
  cache.has(i.inputHash) ? cache.get(i.inputHash) : undefined

/** The generated seconds of `inputs`; undefined unless each is cached. */
function sum(cache: ToolpathCache, inputs: readonly PlanOperationInput[]): number | undefined {
  let total = 0
  for (const i of inputs) {
    const tp = cached(cache, i)
    if (tp === undefined) return undefined
    total += tp.stats.estimatedSeconds
  }
  return total
}

/**
 * A copy of the plan with the adaptive pass of operation `op` cut by plain passes at the pass's
 * automatic values, as the note's fix sets it. In a shared pass the others keep theirs: it is split
 * round the operation, so the cuts before it stay the same.
 */
function plainPlan(
  stored: PlanDTO,
  op: string,
  rough: boolean,
  id: string,
  kind: PlanOperationInput['kind'],
  lookup: ItemLookup | undefined,
): PlanDTO | undefined {
  const plan = JSON.parse(JSON.stringify(stored)) as PlanDTO
  plan.id = id
  for (const setup of plan.setups) {
    const at = setup.passes.findIndex(
      (p) =>
        p.enabled &&
        (rough ? p.type === 'rough' : !ownsTool(p.type)) &&
        targetOf(p, op) !== undefined &&
        p.params.clearing === 'adaptive',
    )
    if (at < 0) continue
    const shared = setup.passes[at]!
    const k = shared.targets.findIndex((t) => t.op === op)
    const part = (name: string, targets: PassDTO['targets']): PassDTO[] =>
      targets.length === 0
        ? []
        : [{ ...(JSON.parse(JSON.stringify(shared)) as PassDTO), id: name, targets }]
    const [pass] = part(shared.id, [shared.targets[k]!]) as [PassDTO]
    const { clearing: _clearing, ...params } = pass.params
    pass.params = params
    if (pass.feeds !== undefined) {
      const overrides = { ...pass.feeds.overrides }
      for (const f of ADAPTIVE_ENTRIES) delete overrides[f]
      const entered: readonly string[] = ADAPTIVE_ENTRIES
      pass.feeds = {
        ...pass.feeds,
        overrides,
        ...(pass.feeds.locked === undefined
          ? {}
          : { locked: pass.feeds.locked.filter((f) => !entered.includes(f)) }),
      }
    }
    dropAdaptivePresets([pass], op, kind, lookup)
    setup.passes.splice(
      at,
      1,
      ...part(`${shared.id}~before`, shared.targets.slice(0, k)),
      pass,
      ...part(`${shared.id}~after`, shared.targets.slice(k + 1)),
    )
    return plan
  }
  return undefined
}

/**
 * The adaptive operations among `inputs` whose toolpaths are cached and long enough for the note,
 * not compared yet. One cut by offset rings throughout has its own note (`plan.adaptiveUnused`).
 */
export function plainTrials(
  doc: ProjectDoc,
  planId: string,
  cache: ToolpathCache,
  inputs: readonly PlanOperationInput[],
  lookup: ItemLookup | undefined,
): PlainTrial[] {
  const stored = doc.plans[planId]
  if (stored === undefined) return []
  const tiles = new Set(
    stored.setups.flatMap((s) => s.operations.flatMap((o) => (o.tileOf === undefined ? [] : o.id))),
  )
  return inputs.flatMap((input): PlainTrial[] => {
    const s = input.strategy
    if ((s.kind !== 'pocket' && s.kind !== 'profile') || s.clearing !== 'adaptive') return []
    const id = input.planOperationId
    if (input.cut === true || tiles.has(id)) return []
    const adaptive = cached(cache, input)
    if (
      adaptive === undefined ||
      adaptive.adaptiveUnused === true ||
      comparedOf(adaptive, input) !== undefined
    )
      return []
    const owner = roughedPlanOperation(id)
    // a slope's finish takes what its clearing leaves: timed together
    const parts = inputs.filter(
      (i) => i.planOperationId === id || i.planOperationId === decorPlanOperationId(id, 'slope'),
    )
    const before = sum(cache, parts)
    if (before === undefined || before < SLOW_ADAPTIVE_MIN_SAVED) return []
    // never a stored plan's id: they have no `~`
    const trialPlanId = `${planId}~plain~${id}`
    const trial = plainPlan(
      stored,
      owner ?? id,
      owner !== undefined,
      trialPlanId,
      input.kind,
      lookup,
    )
    return trial === undefined
      ? []
      : [
          {
            planOperationId: id,
            adaptive,
            parts: parts.map((i) => i.planOperationId),
            before,
            input,
            doc: { ...doc, plans: { ...doc.plans, [trialPlanId]: trial } },
            trialPlanId,
          },
        ]
  })
}

/** The trial's inputs of the operations compared. */
export const plainTrialInputs = (
  t: PlainTrial,
  region2d: Region2dPort | undefined,
): AppResult<PlanOperationInput[]> => planOperationInputs(t.doc, t.trialPlanId, t.parts, region2d)

/** Keeps what a generated trial gave with its adaptive toolpath. */
export function keepPlain(
  t: PlainTrial,
  cache: ToolpathCache,
  inputs: readonly PlanOperationInput[],
): void {
  const seconds = sum(cache, inputs)
  const own = inputs.find((i) => i.planOperationId === t.planOperationId)
  if (seconds === undefined || own === undefined) return
  compared.set(t.adaptive, {
    inputHash: t.input.inputHash,
    plain: { seconds, before: t.before, now: t.input.feeds, plain: own.feeds },
  })
}

/** The notes of the plan's operations whose toolpaths are current. */
export function slowAdaptiveFindings(
  inputs: readonly PlanOperationInput[],
  current: (input: PlanOperationInput) => Toolpath | undefined,
): PlanWarning[] {
  return inputs.flatMap((input): PlanWarning[] => {
    if (input.cut === true) return []
    const s = input.strategy
    if ((s.kind !== 'pocket' && s.kind !== 'profile') || s.clearing !== 'adaptive') return []
    const tp = current(input)
    const c = tp === undefined ? undefined : comparedOf(tp, input)
    if (
      c === undefined ||
      c.before <= SLOW_ADAPTIVE_RATIO * c.seconds ||
      c.before - c.seconds < SLOW_ADAPTIVE_MIN_SAVED
    )
      return []
    const round = (v: number) => Math.round(v * 1000) / 1000
    const field = (f: ResolvedFeeds, k: 'stepdown' | 'stepover') =>
      f.fields[k].mapOr<number | undefined>(undefined, (v) => round(v.value))
    const load = (f: ResolvedFeeds) =>
      f.used
        .andThen((u) => u.spindleLoad)
        .mapOr<number | undefined>(undefined, (v) => Math.round(v))
    const known = Object.entries({
      width: field(c.now, 'stepover'),
      depth: field(c.now, 'stepdown'),
      load: load(c.now),
      diameter: round(input.tool.diameter.canonical),
      stepdown: field(c.plain, 'stepdown'),
      plainLoad: load(c.plain),
    }).flatMap(([k, v]) => (v === undefined ? [] : [[k, v] as const]))
    const p = Object.fromEntries(known) as Partial<Record<string, number>>
    const params = {
      ...Object.fromEntries(known),
      seconds: Math.round(c.seconds),
      before: Math.round(c.before),
      // the pass the clearing is set on (the roughing's names itself in the field)
      pass: s.kind === 'profile' ? 'profile' : 'clear',
    }
    const cut = (what: string, width?: number, depth?: number, spindle?: number) =>
      width === undefined || depth === undefined
        ? ''
        : `; ${what} ${width} mm wide and ${depth} mm deep${spindle === undefined ? '' : ` at ${spindle} % spindle load`}`
    return [
      {
        code: 'plan.check',
        severity: 'info',
        planOperationId: input.planOperationId,
        field: 'clearing',
        rule: 'adaptiveSlower',
        message:
          `adaptive clearing takes ${params.before} s here, offset passes ${params.seconds} s` +
          cut('adaptive cuts at most', p['width'], p['depth'], p['load']) +
          cut('offset passes cut slots', p['diameter'], p['stepdown'], p['plainLoad']) +
          "; to use them set the pass's clearing and its stepdown, stepover and feedRate overrides to null",
        params,
      },
    ]
  })
}

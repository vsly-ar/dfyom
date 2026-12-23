/**
 * DF1159: a slope's two pairs of stepdown and stepover held against each other by generated time,
 * the clearing and the slope finish together: the faster one a proven preset is offered, and the
 * calculator's own beside the one auto mode chose by its estimate. The other pair is generated in
 * a trial plan at the end of `plan.toolpath.generate`, as FR3's (`rough-suggestion.ts`); the
 * findings read both times from the cache, so in the mode of the cache (**Advanced user**).
 * DF1177: likewise a flat pocket's pair, chosen by `flat-time.ts`.
 * DF1162: likewise a slope cleared by offset rings against adaptive clearing.
 * Doc: docs/plans/proposal-optimal-paths.md#checked-by-generated-time-df1159
 */
import type { AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import type { ProjectDoc } from '../project/document'
import { Quantity } from '../quantity/quantity'
import type { ToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { cutIds } from './cut'
import { machiningDTO } from './passes/roughing'
import { evaluateOperation, type OperationEvaluation } from './evaluate'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { targetOf } from './passes/persisted'
import { decorPlanOperationId } from './passes/roughing'
import type { SlopeRival } from './passes/slope-pair'
import { loadPlan } from './plan'
import type { OverridesDTO, PlanDTO } from './plan.dto'

/** The other pair is named only when it saves at least this share of the generated time. */
export const SLOPE_MIN_SHARE = 0.1
/** At most this many pockets get a trial per generation job, the slopes first. */
export const SLOPE_MAX_TRIALS = 6
/** A flat pocket gets one only when its own toolpath takes this long (s): a trial takes time too. */
export const FLAT_MIN_SECONDS = 60

/** The other pair of one pocket, with the trial plan that cuts it. */
export interface SlopeTrial {
  readonly planOperationId: string
  /** DF1177: a flat pocket's. */
  readonly flat?: true
  readonly rival: SlopeRival
  readonly doc: ProjectDoc
  readonly trialPlanId: string
}

/** The document with a copy of `planId`, the values entered on its operation's clearing pass. */
function trialDoc(
  doc: ProjectDoc,
  planId: string,
  op: string,
  rival: SlopeRival,
): Pick<SlopeTrial, 'doc' | 'trialPlanId'> | undefined {
  // never a stored plan's id: they have no `~`
  const trialPlanId = `${planId}~slope~${op}`
  const trial = JSON.parse(JSON.stringify(doc.plans[planId])) as PlanDTO
  trial.id = trialPlanId
  const pass = trial.setups
    .flatMap((s) => s.passes)
    .find((p) => p.type === 'clear' && targetOf(p, op) !== undefined)
  if (pass === undefined) return undefined
  if (rival.kind === 'adaptive') pass.params = { ...pass.params, clearing: 'adaptive' }
  const overrides: OverridesDTO = { ...pass.feeds?.overrides }
  for (const field of ['stepdown', 'stepover', 'feedRate'] as const) {
    const value = rival.values[field]
    if (value === undefined) continue
    const feed = field === 'feedRate'
    const q = Quantity.parse(`${value} ${feed ? 'mm/min' : 'mm'}`, {
      kind: feed ? 'feedRate' : 'length',
      defaultUnit: feed ? 'mm/min' : 'mm',
    })
    if (q.isErr()) return undefined
    overrides[field] = q.unwrap().toDTO() as never // kind fixed above
  }
  if (Object.keys(rival.values).length > 0) pass.feeds = { ...pass.feeds, overrides }
  return { doc: { ...doc, plans: { ...doc.plans, [trialPlanId]: trial } }, trialPlanId }
}

/** What a slope's cut is held against: its other pair, or adaptive clearing beside offset rings. */
function rivalOf(e: OperationEvaluation, flat: boolean): SlopeRival | undefined {
  if (e.slopeRival !== undefined || flat) return e.slopeRival
  const s = e.strategy
  return s.kind === 'pocket' && s.clearing === undefined
    ? { kind: 'adaptive', values: {} }
    : undefined
}

/** The pockets of plan `planId` with another pair to compare; nothing is generated. */
export function slopeTrials(doc: ProjectDoc, planId: string): SlopeTrial[] {
  const stored = doc.plans[planId]
  if (stored === undefined) return []
  const cut = cutIds(machiningDTO(stored))
  // the cheap test first: a pocket of its own, still to cut
  const ops = stored.setups
    .flatMap((s) => s.operations)
    .flatMap((o) => {
      if (o.tileOf !== undefined || o.tool === undefined || cut.has(o.id)) return []
      const d = stored.design.part.operations.find((x) => x.id === o.designOperationIds[0])
      return d?.kind === 'pocket' ? [{ id: o.id, flat: d.slope === undefined }] : []
    })
    .sort((a, b) => Number(a.flat) - Number(b.flat))
  if (ops.length === 0) return []
  const plan = loadPlan(doc, planId, 'slopeTrials')
  if (plan.isErr()) return []
  const out: SlopeTrial[] = []
  for (const { id, flat } of ops) {
    if (out.length === SLOPE_MAX_TRIALS) break
    const op = plan.unwrap().operations.find((o) => o.id === id)
    const rival = op === undefined ? undefined : rivalOf(evaluateOperation(plan.unwrap(), op), flat)
    const trial = rival === undefined ? undefined : trialDoc(doc, planId, id, rival)
    if (rival !== undefined && trial !== undefined)
      out.push({ planOperationId: id, ...(flat ? { flat: true as const } : {}), rival, ...trial })
  }
  return out
}

/** A sloped pocket's plan operations: its clearing and, when it has one, its slope finish. */
const partsOf = (id: string): readonly string[] => [id, decorPlanOperationId(id, 'slope')]

/** The trial's inputs of the clearing and the slope finish. */
export function slopeTrialInputs(
  t: SlopeTrial,
  region2d: Region2dPort | undefined,
): AppResult<PlanOperationInput[]> {
  // all, then those: a finish that is off is no operation of the plan, naming it an error
  return planOperationInputs(t.doc, t.trialPlanId, undefined, region2d).map((all) =>
    all.filter((i) => partsOf(t.planOperationId).includes(i.planOperationId)),
  )
}

/** The generated seconds of a pocket's operations; undefined unless each is cached. */
export function secondsOf(
  cache: ToolpathCache,
  id: string,
  inputs: readonly PlanOperationInput[],
): number | undefined {
  const own = inputs.filter((i) => partsOf(id).includes(i.planOperationId))
  if (own.length === 0) return undefined
  let sum = 0
  for (const i of own) {
    const tp = cache.has(i.inputHash) ? cache.get(i.inputHash) : undefined
    if (tp === undefined) return undefined
    sum += tp.stats.estimatedSeconds
  }
  return sum
}

/**
 * The info findings of plan `planId`: `pairFaster` (a pair a proven preset could try),
 * `pairSlower` (auto mode's choice, slower than the calculator's own pair) and `slopeAdaptive`
 * (DF1162: offset rings, slower than adaptive clearing), each only when both are generated and the
 * other saves `SLOPE_MIN_SHARE`.
 */
export function slopePairFindings(
  doc: ProjectDoc,
  planId: string,
  c: {
    readonly cache: ToolpathCache
    readonly inputs: readonly PlanOperationInput[]
    readonly region2d?: Region2dPort | undefined
  },
): PlanWarning[] {
  return slopeTrials(doc, planId).flatMap((t): PlanWarning[] => {
    const before = secondsOf(c.cache, t.planOperationId, c.inputs)
    if (before === undefined) return []
    const inputs = slopeTrialInputs(t, c.region2d)
    const seconds = inputs.isErr()
      ? undefined
      : secondsOf(c.cache, t.planOperationId, inputs.unwrap())
    if (seconds === undefined || before - seconds < SLOPE_MIN_SHARE * before) return []
    const { values, kind } = t.rival
    const params = { ...values, seconds: Math.round(seconds), before: Math.round(before) }
    const named = [
      ...(values.stepdown === undefined ? [] : [`stepdown ${values.stepdown} mm`]),
      ...(values.stepover === undefined ? [] : [`stepover ${values.stepover} mm`]),
      ...(values.feedRate === undefined ? [] : [`feed ${values.feedRate} mm/min`]),
    ].join(', ')
    const op = { code: 'plan.check', severity: 'info', planOperationId: t.planOperationId } as const
    const times = `${params.seconds} s instead of ${params.before} s${t.flat === true ? '' : ' with the slope finish'}`
    if (kind === 'adaptive')
      return [
        {
          ...op,
          field: 'clearing',
          rule: 'slopeAdaptive',
          message: `${times}: adaptive clearing is faster here than the offset rings; set the pass's clearing to adaptive to use it`,
          params,
        },
      ]
    return [
      {
        ...op,
        field: values.stepdown === undefined ? 'stepover' : 'stepdown',
        rule: kind === 'offer' ? 'pairFaster' : 'pairSlower',
        message:
          kind === 'offer'
            ? `${times}: ${named} has the proven cut's mean force, but is not tested on this machine; enter it on the pass to try it`
            : `${times}: ${named}, cut in whole levels, is faster here than the cut chosen by estimate; enter it on the pass to use it`,
        params,
      },
    ]
  })
}

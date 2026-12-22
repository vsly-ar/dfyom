/**
 * RE4: the chamfers and fillets a plan does not cut. The evaluation of the plan's part says what
 * became of each one (`PartEvaluation.breaks`): one without a bevel (its edge is gone), and one the
 * design shows where the toolpath cannot follow yet, are taken out of what is machined, as if
 * switched off in the plan. They stay in the plan with their finding (`plan.edgeBreak`, a warning),
 * and everything else generates and exports as before.
 *
 * Whatever machines or measures a plan reads `machinedDoc` (queries) or `awaitMachinedDoc` (jobs:
 * they wait for the evaluation) in place of the document; commands edit the document itself.
 * Doc: docs/modes/edge-chamfers.md#chamfers-a-plan-does-not-cut
 */
import type { Services } from '../commands/context'
import { leftOutOfPlan, type EdgeBreakResult } from '../geometry/edge-break-bevels'
import type { ProjectDoc } from '../project/document'
import { Err, fail, Ok, type AsyncAppResult } from '../../shared/result'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from './plan.dto'

type Evaluations = Pick<Services, 'evaluations'>

const planOf = (doc: ProjectDoc, planId: string): PlanDTO | undefined =>
  Object.hasOwn(doc.plans, planId) ? doc.plans[planId] : undefined

const hasChamfers = (plan: PlanDTO): boolean =>
  plan.design.part.operations.some((o) => o.kind === 'chamfer')

/** What became of the plan's chamfers; undefined while its part is not evaluated. */
function breaksOf(
  doc: ProjectDoc,
  planId: string,
  { evaluations }: Evaluations,
): readonly EdgeBreakResult[] | undefined {
  const plan = planOf(doc, planId)
  if (plan === undefined || evaluations?.planState === undefined || !hasChamfers(plan))
    return undefined
  const state = evaluations.planState(doc, planId)
  return state.status === 'done' ? state.evaluation?.breaks : undefined
}

/** The plan's chamfers that are not cut. One already cut stays: its cut is in the stock. */
function leftOut(plan: PlanDTO, breaks: readonly EdgeBreakResult[]): EdgeBreakResult[] {
  const out = breaks.filter(leftOutOfPlan)
  if (out.length === 0) return out
  const isCut = cutTest(plan.design.part)
  return out.filter(
    (r) =>
      !plan.setups.some((s) =>
        s.operations.some((o) => o.designOperationIds.includes(r.operation) && isCut(o)),
      ),
  )
}

/** `setup` without the design operations `ids`, and without the plan operations left empty. */
function setupWithout(setup: SetupDTO, ids: ReadonlySet<string>): SetupDTO {
  if (!setup.operations.some((o) => o.designOperationIds.some((id) => ids.has(id)))) return setup
  const gone = new Set<string>()
  const operations: PlanOperationDTO[] = []
  // the Z reference of a tool run is stored on its first operation: it goes on to the next one
  let run: { tool: string | undefined; zRef: PlanOperationDTO['zRef'] } | undefined
  for (const o of setup.operations) {
    const left = o.designOperationIds.filter((id) => !ids.has(id))
    if (left.length === 0 && o.designOperationIds.length > 0) {
      gone.add(o.id)
      if (o.zRef !== undefined && run?.tool !== o.tool) run = { tool: o.tool, zRef: o.zRef }
      continue
    }
    const kept =
      left.length === o.designOperationIds.length ? o : { ...o, designOperationIds: left }
    const zRef = run !== undefined && run.tool === o.tool ? run.zRef : undefined
    operations.push(zRef === undefined || kept.zRef !== undefined ? kept : { ...kept, zRef })
    run = { tool: o.tool, zRef: undefined }
  }
  const passes = setup.passes.flatMap((p) => {
    const targets = p.targets.filter((t) => !gone.has(t.op))
    if (targets.length === p.targets.length) return [p]
    return targets.length === 0 ? [] : [{ ...p, targets }]
  })
  return { ...setup, operations, passes }
}

/** The same document for the same plan and chamfers: what is read from it is kept by identity. */
const memo = new WeakMap<ProjectDoc, Map<string, ProjectDoc>>()
const plans = new WeakMap<PlanDTO, { key: string; plan: PlanDTO }>()

function without(doc: ProjectDoc, plan: PlanDTO, out: readonly EdgeBreakResult[]): ProjectDoc {
  if (out.length === 0) return doc
  const ids = new Set(out.map((r) => r.operation))
  const key = JSON.stringify([plan.id, ...[...ids].sort()])
  let docs = memo.get(doc)
  if (docs === undefined) memo.set(doc, (docs = new Map()))
  const known = docs.get(key)
  if (known !== undefined) return known
  let made = plans.get(plan)
  if (made?.key !== key) {
    const { part } = plan.design
    const operations = part.operations.filter((o) => !ids.has(o.id))
    made = {
      key,
      plan: {
        ...plan,
        design: { ...plan.design, part: { ...part, operations } },
        setups: plan.setups.map((s) => setupWithout(s, ids)),
      },
    }
    plans.set(plan, made)
  }
  const view = { ...doc, plans: { ...doc.plans, [plan.id]: made.plan } }
  docs.set(key, view)
  return view
}

/**
 * `doc` with plan `planId` as it is machined: without the chamfers that are not cut. The same
 * document when there are none, and while the plan's part is not evaluated.
 */
export function machinedDoc(doc: ProjectDoc, planId: string, services: Evaluations): ProjectDoc {
  const breaks = breaksOf(doc, planId, services)
  return breaks === undefined
    ? doc
    : without(doc, planOf(doc, planId)!, leftOut(planOf(doc, planId)!, breaks))
}

/** Whether the plan's part has chamfers and is still being evaluated. */
export function awaitsEvaluation(
  doc: ProjectDoc,
  planId: string,
  { evaluations }: Evaluations,
): boolean {
  const plan = planOf(doc, planId)
  return (
    plan !== undefined &&
    evaluations?.planState !== undefined &&
    hasChamfers(plan) &&
    evaluations.planState(doc, planId).status === 'pending'
  )
}

/**
 * As `machinedDoc`, once the plan's part is evaluated: for whatever makes toolpaths or a program.
 * Fails when it cannot be evaluated: where its chamfers lie is then not known.
 */
export async function awaitMachinedDoc(
  doc: ProjectDoc,
  planId: string,
  services: Evaluations,
  signal: AbortSignal,
): AsyncAppResult<ProjectDoc> {
  const where = 'awaitMachinedDoc'
  const { evaluations } = services
  const plan = planOf(doc, planId)
  if (plan === undefined || evaluations?.planState === undefined || !hasChamfers(plan))
    return Ok(doc)
  if (evaluations.planState(doc, planId).status === 'pending') {
    const done = await evaluations.evaluatePlan?.(planId, signal)
    if (done?.isErr() === true) return Err(done.unwrapErr().withContext(where, { planId }))
  }
  const state = evaluations.planState(doc, planId)
  if (state.status === 'done') return Ok(machinedDoc(doc, planId, services))
  return state.error !== undefined
    ? Err(state.error.withContext(where, { planId }))
    : fail('op.aborted', 'the part changed while it was evaluated', { where, data: { planId } })
}

/** Whether plan operation `id` machines nothing: all its chamfers are left out. */
export function isLeftOut(
  doc: ProjectDoc,
  planId: string,
  id: string,
  services: Evaluations,
): boolean {
  const view = machinedDoc(doc, planId, services)
  if (view === doc) return false
  const has = (d: ProjectDoc) =>
    d.plans[planId]!.setups.some((s) => s.operations.some((o) => o.id === id))
  return has(doc) && !has(view)
}

/** The findings on the plan's chamfers: those not cut, and those cut only in part. */
export function leftOutFindings(
  doc: ProjectDoc,
  planId: string,
  services: Evaluations,
): PlanWarning[] {
  const plan = planOf(doc, planId)
  const breaks = breaksOf(doc, planId, services)
  if (plan === undefined || breaks === undefined) return []
  const said = services.evaluations!.planState!(doc, planId).evaluation!.warnings
  const finding = (r: EdgeBreakResult, rule: string, message: string, more: object = {}) => {
    const edgeOf = plan.design.part.operations.flatMap((o) =>
      o.id === r.operation && o.kind === 'chamfer' ? [o.edgeOf] : [],
    )[0]
    return plan.setups.flatMap((s) =>
      s.operations.flatMap((o): PlanWarning[] =>
        o.tileOf === undefined && o.designOperationIds.includes(r.operation)
          ? [
              {
                code: 'plan.edgeBreak',
                severity: 'warning',
                message,
                planOperationId: o.id,
                rule,
                params: { operation: r.operation, ...(edgeOf && { edgeOf }), ...more },
              },
            ]
          : [],
      ),
    )
  }
  const out = leftOut(plan, breaks)
  return breaks.flatMap((r) => {
    const own = said.find(
      (w) =>
        w.operation === r.operation &&
        (w.code === 'dfm.edgeBreakStale' || w.code === 'dfm.edgeBreakNotCut'),
    )
    if (out.includes(r))
      return finding(
        r,
        r.none ?? r.uncut ?? 'sides',
        own?.message ?? `${r.operation}: its picked edge is gone, so nothing is cut`,
      )
    // partly: the rest of it is cut
    const { sharp, of } = own?.params ?? {}
    return own?.params['reason'] === 'partly'
      ? finding(r, 'partly', own.message, { sharp: Number(sharp), of: Number(of) })
      : []
  })
}

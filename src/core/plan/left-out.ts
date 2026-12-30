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
import { failedAt } from '../design/failed-at'
import type { PartEvaluation } from '../geometry/evaluate'
import { surfaceParts } from '../geometry/surface-shape'
import type { ProjectDoc } from '../project/document'
import { AppError } from '../../shared/errors/app-error'
import { Err, fail, Ok, type AsyncAppResult } from '../../shared/result'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { keepEdgeRuns, keepLoopBevels, keepPartMesh, partMeshOf } from './edge-runs'
import { settleView } from './kept-plan'
import { planOpLabel } from './labels'
import { roughedPlanOperation } from './passes/roughing'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from './plan.dto'

type Evaluations = Pick<Services, 'evaluations'>

const planOf = (doc: ProjectDoc, planId: string): PlanDTO | undefined =>
  Object.hasOwn(doc.plans, planId) ? doc.plans[planId] : undefined

const hasChamfers = (plan: PlanDTO): boolean =>
  plan.design.part.operations.some((o) => o.kind === 'chamfer')

/** The evaluation that says what became of the plan's chamfers; undefined while its part is not evaluated. */
export function evaluationOf(
  doc: ProjectDoc,
  planId: string,
  { evaluations }: Evaluations,
): PartEvaluation | undefined {
  const plan = planOf(doc, planId)
  if (plan === undefined || evaluations?.planState === undefined || !hasChamfers(plan))
    return undefined
  const state = evaluations.planState(doc, planId)
  return state.status === 'done' ? state.evaluation : undefined
}

/** The chamfers of an evaluated part that a plan does not cut, by their design operations. */
export const notCutIn = (breaks: readonly EdgeBreakResult[]): string[] =>
  breaks.filter(leftOutOfPlan).map((r) => r.operation)

/** Those of `ids` that are not marked as cut: a cut one stays, its cut is in the stock. */
function notMarked(plan: PlanDTO, ids: readonly string[]): string[] {
  if (ids.length === 0) return []
  const isCut = cutTest(plan.design.part)
  return ids.filter(
    (id) =>
      !plan.setups.some((s) =>
        s.operations.some((o) => o.designOperationIds.includes(id) && isCut(o)),
      ),
  )
}

/** The plan's chamfers that are not cut. */
function leftOut(plan: PlanDTO, breaks: readonly EdgeBreakResult[]): EdgeBreakResult[] {
  const ids = new Set(notMarked(plan, notCutIn(breaks)))
  return breaks.filter((r) => ids.has(r.operation))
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
const memo = new WeakMap<ProjectDoc, WeakMap<PlanDTO, ProjectDoc>>()
const plans = new WeakMap<PlanDTO, { key: string; plan: PlanDTO }>()

/**
 * `plan` without the chamfers `notCut` (`notCutIn` of its part's evaluation), except those marked
 * as cut: what its programs cut. The plan itself when there are none.
 */
export function machinedPlan(plan: PlanDTO, notCut: readonly string[]): PlanDTO {
  const ids = new Set(notMarked(plan, notCut))
  if (ids.size === 0) return plan
  const key = JSON.stringify([...ids].sort())
  const known = plans.get(plan)
  if (known?.key === key) return known.plan
  const { part } = plan.design
  const operations = part.operations.filter((o) => !ids.has(o.id))
  const made: PlanDTO = {
    ...plan,
    design: { ...plan.design, part: { ...part, operations } },
    setups: plan.setups.map((s) => setupWithout(s, ids)),
  }
  settleView(made, plan)
  plans.set(plan, { key, plan: made })
  return made
}

function machined(doc: ProjectDoc, plan: PlanDTO, evaluation: PartEvaluation): ProjectDoc {
  const { breaks } = evaluation
  const made = machinedPlan(plan, notCutIn(breaks))
  // the runs go with the plan, whichever of the two is read; set once per evaluation, so what is
  // derived with them is kept too (DF1212)
  const runs = new Map(breaks.flatMap((r) => (r.runs === undefined ? [] : [[r.operation, r.runs]])))
  const loops = new Set(breaks.flatMap((r) => (r.bevel === 'loops' ? [r.operation] : [])))
  for (const p of [plan, made]) {
    if (partMeshOf(p) === evaluation) continue
    keepEdgeRuns(p, runs)
    keepLoopBevels(p, loops)
    keepPartMesh(p, evaluation)
  }
  if (made === plan) return doc
  let docs = memo.get(doc)
  if (docs === undefined) memo.set(doc, (docs = new WeakMap()))
  let view = docs.get(made)
  if (view === undefined)
    docs.set(made, (view = { ...doc, plans: { ...doc.plans, [plan.id]: made } }))
  return view
}

/**
 * `doc` with plan `planId` as it is machined: without the chamfers that are not cut. The same
 * document when there are none, and while the plan's part is not evaluated.
 */
export function machinedDoc(doc: ProjectDoc, planId: string, services: Evaluations): ProjectDoc {
  const evaluation = evaluationOf(doc, planId, services)
  return evaluation === undefined ? doc : machined(doc, planOf(doc, planId)!, evaluation)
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

/** The failure of the plan's part, naming the operation it fails at. */
function partFailed(plan: PlanDTO, error: AppError, where: string): AppError {
  const { id, at } = failedAt(plan.design.part.operations, error)
  return new AppError(
    error.code,
    `the part cannot be made${at}, so where its edge breaks are cut is not known: ${error.message}`,
    {
      issues: error.issues,
      cause: error,
      where,
      data: { planId: plan.id, ...(id === undefined ? {} : { operation: id }) },
    },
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
    ? Err(partFailed(plan, state.error, where))
    : fail('op.aborted', 'the part changed while it was evaluated', { where, data: { planId } })
}

/**
 * DF1293: the plan's part cannot be evaluated. Its toolpaths are made from the design's values, not
 * from that geometry, so they generate, export and run as before; but nothing that needs the part's
 * shape was checked, and that is said wherever the plan's findings are: its list, the answers of
 * generate and export, and the checks before a run. None while the evaluation is pending.
 * Doc: docs/architecture/workers.md#a-failed-evaluation-is-said-df1293
 */
export function partFailedFindings(
  doc: ProjectDoc,
  planId: string,
  { evaluations }: Evaluations,
): PlanWarning[] {
  const plan = planOf(doc, planId)
  if (plan === undefined || plan.status === 'archived') return []
  const state = evaluations?.planState?.(doc, planId)
  if (state?.status !== 'failed' || state.error === undefined) return []
  const { id, at } = failedAt(plan.design.part.operations, state.error)
  const operation = plan.design.part.operations.find((o) => o.id === id)?.name
  return [
    {
      code: 'plan.partFailed',
      severity: 'warning',
      message: `the part's geometry cannot be evaluated${at}: ${state.error.message}. Toolpaths come from the design's values, unchecked against the part's shape`,
      rule: 'evaluation',
      params: {
        error: state.error.message,
        ...(id === undefined ? {} : { operation: id }),
        ...(operation === undefined ? {} : { name: operation }),
      },
    },
  ]
}

/** As `partFailedFindings`, once a pending evaluation of the plan's part is over. */
export async function awaitPartFailed(
  doc: ProjectDoc,
  planId: string,
  services: Evaluations,
  signal: AbortSignal,
): Promise<PlanWarning[]> {
  const { evaluations } = services
  if (evaluations?.planState?.(doc, planId).status === 'pending')
    // a newer edit or an abort: nothing is known of this part, so nothing is said
    await evaluations.evaluatePlan?.(planId, signal)
  return partFailedFindings(doc, planId, services)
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

/**
 * RE6: why a run cannot resume at `from` (a plan operation, its roughing or a pass): all its
 * chamfers are left out. Undefined for any other id.
 */
export function leftOutAt(
  doc: ProjectDoc,
  planId: string,
  from: string,
  services: Evaluations,
): string | undefined {
  const plan = planOf(doc, planId)
  const ofPass = plan?.setups.flatMap((s) => s.passes).find((p) => p.id === from)?.targets[0]?.op
  const at = ofPass ?? roughedPlanOperation(from) ?? from
  const op = plan?.setups.flatMap((s) => s.operations).find((o) => o.id === at)
  if (plan === undefined || op === undefined || !isLeftOut(doc, planId, at, services))
    return undefined
  const why = leftOutFindings(doc, planId, services).find((w) => w.planOperationId === at)
  return `${planOpLabel(plan.design.part, op)} is not cut any more${why === undefined ? '' : ` (${why.message})`}: resume at another operation`
}

/** The findings on the plan's chamfers: those not cut, and those cut only in part. */
export function leftOutFindings(
  doc: ProjectDoc,
  planId: string,
  services: Evaluations,
): PlanWarning[] {
  const plan = planOf(doc, planId)
  const evaluation = evaluationOf(doc, planId, services)
  if (plan === undefined || evaluation === undefined) return []
  const { breaks, warnings: said } = evaluation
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
  const order = plan.setups.flatMap((s) => s.operations)
  const isCut = cutTest(plan.design.part)
  /** RE6: operations cut after the chamfer that make the face its edge lies on. */
  const beforeWall = (r: EdgeBreakResult): PlanWarning[] => {
    const at = order.findIndex((o) => o.designOperationIds.includes(r.operation))
    if (at < 0 || isCut(order[at]!)) return []
    const faces = new Set((r.runs ?? []).map((e) => surfaceParts(e.face).owner))
    return order
      .slice(at + 1)
      .filter((o) => !isCut(o) && o.designOperationIds.some((id) => faces.has(id)))
      .slice(0, 1)
      .flatMap((later) => {
        const name = planOpLabel(plan.design.part, later)
        return finding(r, 'beforeWall', `${name} is cut later and lowers this edge`, {
          later: name,
        })
      })
  }
  return breaks.flatMap((r) => {
    const unmade = said.find((w) => w.operation === r.operation && w.code === 'dfm.edgeBreakPartly')
    const beside = said.find((w) => w.operation === r.operation && w.code === 'dfm.edgeBreakBeside')
    const left = said.find((w) => w.operation === r.operation && w.code === 'dfm.edgeBreakLeft')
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
    return [
      ...beforeWall(r),
      ...(own?.params['reason'] === 'partly'
        ? finding(r, 'partly', own.message, { sharp: Number(sharp), of: Number(of) })
        : []),
      ...(unmade === undefined
        ? []
        : finding(r, 'unmade', unmade.message, {
            sharp: Number(unmade.params['sharp']),
            of: Number(unmade.params['of']),
          })),
      // DF1671: an edge on its outline that its toolpath does not follow
      ...(left === undefined
        ? []
        : finding(r, 'left', left.message, {
            sharp: Number(left.params['sharp']),
            of: Number(left.params['of']),
          })),
      // DF1342: the bevel ends at a wall, in the design too; a finding of a plan has no lists
      ...(beside === undefined
        ? []
        : finding(r, 'beside', beside.message, besideParams(beside.params)).map((w) => ({
            ...w,
            severity: 'info' as const,
          }))),
    ]
  })
}

/**
 * DF1670: the chamfers of setup `setup` whose bevel goes into the part beside or below its edge. The
 * overcut comparison cannot see it, the design has the same bevel: so they stop the program as an
 * overcut does.
 */
export function bevelOvercutFindings(
  doc: ProjectDoc,
  planId: string,
  setup: Pick<SetupDTO, 'id' | 'name'>,
  services: Evaluations,
): PlanWarning[] {
  const plan = planOf(doc, planId)
  const evaluation = evaluationOf(doc, planId, services)
  const operations = plan?.setups.find((s) => s.id === setup.id)?.operations
  if (plan === undefined || operations === undefined || evaluation === undefined) return []
  const isCut = cutTest(plan.design.part)
  return evaluation.warnings.flatMap((w) => {
    if (w.code !== 'dfm.edgeBreakInto') return []
    const [x, y, z] = w.params['at'] as readonly number[]
    return operations
      .filter((o) => o.designOperationIds.includes(w.operation) && !isCut(o))
      .map((o): PlanWarning => ({
        code: 'plan.overcut',
        severity: 'error',
        message: `${setup.name}: ${w.message}`,
        planOperationId: o.id,
        rule: 'bevel',
        params: { setupId: setup.id, by: Number(w.params['by']), x: x!, y: y!, z: z! },
      }))
  })
}

function besideParams(p: Readonly<Record<string, unknown>>): Record<string, number> {
  const [x, y] = p['at'] as readonly number[]
  const { length, of, width } = p
  return {
    length: Number(length),
    of: Number(of),
    x: x!,
    y: y!,
    ...(width === undefined ? {} : { width: Number(width) }),
  }
}

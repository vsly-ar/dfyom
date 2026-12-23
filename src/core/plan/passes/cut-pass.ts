/**
 * One pass marked as cut in a plan (hardening DF1187): the material it would remove is gone from
 * the clamped piece, whoever cut it. The mark is stored on the pass's target with a key of what
 * decides that material; a mark whose key differs is stale and counts for nothing. The unit is
 * what the program cuts with one toolpath: a pass with its own tool, or an operation's other
 * passes together (`cutUnits`). `machiningDTO` turns a valid mark into `cutPass` of the operation
 * it is machined as, which `cutTest` reads like an already-cut design operation.
 * Doc: docs/modes/cut-state.md#marking-a-single-pass-hardening-df1187
 */
import { fail, Ok, type AppResult } from '../../../shared/result'
import { placementContext, unitFingerprint } from '../../design/already-cut'
import { isLaserMark } from '../aids'
import type { PlanWarning } from '../checks'
import { passVariant, planOpLabel } from '../labels'
import type { PassDTO, PlanDTO, PlanOperationDTO, SetupDTO } from '../plan.dto'
import { hashJson } from '../snapshot'
import type { PassArg } from './edit'
import { isCutType, ownsTool } from './fields'
import { isLaserType } from './model'
import { passName } from './sections'

type PlanPart = Pick<PlanDTO, 'design' | 'setups' | 'snapshots'>

/** The owner's values a roughing's stock to leave and size follow when it has none of its own. */
const SIZE_KEYS = ['finishAllowance', 'sizeAdjustment', 'stockRadial', 'stockAxial', 'breakthrough']

/** The parameters of `pass` as it cuts operation `op`. */
const valuesOf = (pass: PassDTO, op: string): Record<string, unknown> => ({
  ...pass.params,
  ...pass.targets.find((t) => t.op === op)?.overrides,
})

/** The hash of what decides the material `pass` removes from operation `op`. */
export function cutPassKey(
  plan: PlanPart,
  setup: SetupDTO,
  op: PlanOperationDTO,
  pass: PassDTO,
): string {
  const part = plan.design.part
  const ids = new Set(op.designOperationIds)
  const design = part.operations.filter((o) => ids.has(o.id))
  const copy = (id: string | undefined): unknown => {
    const values = plan.snapshots.find((s) => s.id === id)?.values as
      { name?: unknown; flatness?: unknown } | undefined
    if (values === undefined) return null
    // DF1132: a stock's flatness changes no toolpath
    const { name: _name, flatness: _flatness, ...rest } = values
    return rest
  }
  const owner = setup.passes
    .filter((p) => p !== pass && p.enabled && !ownsTool(p.type) && !isLaserType(p.type))
    .filter((p) => p.targets.some((t) => t.op === op.id))
    .map((p) => [
      p.type,
      Object.fromEntries(Object.entries(valuesOf(p, op.id)).filter(([k]) => SIZE_KEYS.includes(k))),
    ])
  return hashJson({
    design: op.designOperationIds.map((id) => unitFingerprint(part, id)),
    context: placementContext(part, design) ?? null,
    stock: copy(part.stock),
    direction: setup.direction,
    plane: (part.planes ?? []).find((x) => x.id === setup.plane) ?? setup.plane ?? null,
    type: pass.type,
    params: valuesOf(pass, op.id),
    feeds: pass.feeds ?? null,
    tool: copy(pass.tool ?? op.tool),
    owner,
  })
}

/**
 * The enabled passes that cut `op` with one toolpath together with `pass`: `pass` alone when it
 * has its own tool, else every other pass of the operation without one.
 */
export function cutUnit(setup: Pick<SetupDTO, 'passes'>, op: string, pass: PassDTO): PassDTO[] {
  if (ownsTool(pass.type)) return [pass]
  return setup.passes.filter(
    (p) =>
      p.enabled && !ownsTool(p.type) && !isLaserType(p.type) && p.targets.some((t) => t.op === op),
  )
}

/** Whether `pass` may be marked as cut on `op` (docs § What can be marked). */
export const canMarkCut = (
  setup: Pick<SetupDTO, 'tile'>,
  op: PlanOperationDTO,
  pass: PassDTO,
): boolean =>
  pass.enabled &&
  pass.type !== 'skin' &&
  !isLaserType(pass.type) &&
  (!ownsTool(pass.type) || pass.tool !== undefined) &&
  setup.tile === undefined &&
  op.tileOf === undefined &&
  op.aid === undefined &&
  !isLaserMark(op)

/** A marked pass of one operation. */
export interface CutPass {
  readonly setup: SetupDTO
  readonly op: PlanOperationDTO
  readonly pass: PassDTO
}

/** The marked passes of the stored plan: `valid`, and `stale` ones that no longer fit their pass. */
export function cutPasses(plan: PlanPart): { valid: CutPass[]; stale: CutPass[] } {
  const valid: CutPass[] = []
  const stale: CutPass[] = []
  for (const setup of plan.setups)
    for (const pass of setup.passes)
      for (const t of pass.targets) {
        if (t.cut === undefined) continue
        const op = setup.operations.find((o) => o.id === t.op)
        if (op === undefined || !pass.enabled) continue
        const whole = cutUnit(setup, op.id, pass).every((p) => {
          const mark = p.targets.find((x) => x.op === op.id)?.cut
          return mark !== undefined && mark.key === cutPassKey(plan, setup, op, p)
        })
        ;(whole && canMarkCut(setup, op, pass) ? valid : stale).push({ setup, op, pass })
      }
  return { valid, stale }
}

/** The label of a pass of `op`: "Pocket 1 · Roughing". */
export function cutPassLabel(plan: Pick<PlanDTO, 'design'>, { op, pass }: CutPass): string {
  const part = plan.design.part
  const kind = part.operations.find((o) => o.id === op.designOperationIds[0])?.kind
  const variant = passVariant(part, op.designOperationIds)
  const name = kind === undefined ? pass.type : passName(pass.type, kind, variant)
  return `${planOpLabel(part, op)} · ${name}`
}

/** The refusal of an edit to a pass marked as cut: `plan.status`, rule `cut`, as `cutLocked`. */
export function cutPassLocked(plan: PlanDTO, c: CutPass, where: string): AppResult<never> {
  const message = `${cutPassLabel(plan, c)} is marked as cut; mark it not cut to change it`
  return fail('plan.status', message, {
    issues: [
      {
        path: ['passes'],
        rule: 'cut',
        message,
        params: { planOperationId: c.op.id, passId: c.pass.id },
      },
    ],
    where,
    data: { planId: plan.id, planOperationId: c.op.id },
  })
}

/** `plan.cutChanged`, rule `cutPassChanged`: a marked pass that would cut something else now. */
export function cutPassFindings(plan: PlanDTO): PlanWarning[] {
  const { stale } = cutPasses(plan)
  const by = new Map<string, CutPass[]>()
  for (const c of stale) by.set(c.op.id, [...(by.get(c.op.id) ?? []), c])
  return [...by].map(([planOperationId, list]) => {
    const passes = list.map((c) => cutPassLabel(plan, c)).join(', ')
    return {
      code: 'plan.cutChanged',
      severity: 'warning',
      message: `${passes} changed since marked as cut: the plan cuts it again; mark it again if it is still cut`,
      planOperationId,
      rule: 'cutPassChanged',
      params: { passes },
    }
  })
}

/**
 * `plan.check`, rule `cutPassMarked`: the program of `setupId` and what it stands on leaves out
 * passes on the user's word. At every export and start, never dismissed: only the operator can
 * see that the clamped piece is another one.
 */
export function cutPassMarkedFinding(plan: PlanDTO, setupIds: readonly string[]): PlanWarning[] {
  const marked = cutPasses(plan).valid.filter((c) => setupIds.includes(c.setup.id))
  const first = marked[0]
  if (first === undefined) return []
  const passes = labelsOf(plan, marked)
  return [
    {
      code: 'plan.check',
      severity: 'warning',
      message: `${passes} is marked as cut and not in the program: in a piece where it is not cut, the next cut meets the full stock`,
      planOperationId: first.op.id,
      rule: 'cutPassMarked',
      params: { passes },
    },
  ]
}

const labelsOf = (plan: PlanDTO, marked: readonly CutPass[]): string =>
  marked.map((c) => cutPassLabel(plan, c)).join(', ')

/**
 * DF1238: refuses a start of `setupId` on a new piece while passes of it, or of the setups before
 * it, count as cut (`plan.check`, rule `cutPassNewPiece`): nothing is cut there, so the program
 * would leave out a pass the next cut counts on.
 * Doc: docs/modes/cut-state.md#pass-marks-on-a-new-piece-hardening-df1238
 */
export function cutPassNewPiece(plan: PlanDTO, setupId: string, where: string): AppResult<void> {
  const until = plan.setups.findIndex((s) => s.id === setupId)
  const before = new Set(plan.setups.slice(0, until + 1).map((s) => s.id))
  const marked = cutPasses(plan).valid.filter((c) => before.has(c.setup.id))
  if (marked.length === 0) return Ok(undefined)
  const passes = labelsOf(plan, marked)
  const message = `${passes} is marked as cut, but nothing is cut on a new piece: clear the plan's marks (plan.cutMarks.clear) to cut it`
  return fail('plan.check', message, {
    where,
    data: { planId: plan.id, setupId },
    issues: [{ path: ['piece'], rule: 'cutPassNewPiece', message, params: { passes } }],
  })
}

/** Drops every pass mark of `plan` (a draft, changed in place), stale ones too; how many. */
export function clearCutPasses(plan: Pick<PlanDTO, 'setups'>): number {
  let cleared = 0
  for (const target of plan.setups.flatMap((s) => s.passes).flatMap((p) => p.targets)) {
    if (target.cut === undefined) continue
    delete target.cut
    cleared += 1
  }
  return cleared
}

/** The pass of `op` an edit names (by id, by type, or its cutting pass). */
const namedPass = (setup: SetupDTO, op: string, a: PassArg): PassDTO | undefined =>
  setup.passes.find(
    (p) =>
      p.targets.some((t) => t.op === op) &&
      (a.id !== undefined
        ? p.id === a.id
        : a.type !== undefined
          ? p.type === a.type
          : isCutType(p.type)),
  )

/**
 * The marked pass that one of the edits `args` of `op` would change; undefined: none. An entry
 * with `cut` alone changes only the mark; one with `cut: false` and more frees the pass first.
 */
export function lockedCutPass(
  plan: PlanDTO,
  op: PlanOperationDTO,
  args: readonly PassArg[],
): CutPass | undefined {
  const own = cutPasses(plan).valid.filter((c) => c.pass.targets.some((t) => t.op === op.id))
  if (own.length === 0) return undefined
  for (const a of args) {
    const { id: _id, type: _type, cut, ...edits } = a
    if (cut === false || Object.values(edits).every((v) => v === undefined)) continue
    const setup = plan.setups.find((s) => s.operations.some((o) => o.id === op.id))
    const pass = setup === undefined ? undefined : namedPass(setup, op.id, a)
    const found = own.find((c) => c.pass.id === pass?.id)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * Sets and drops the marks the edits `args` ask for on `opId` in `plan` (a draft, changed in
 * place), at ISO time `at`. Refused (`plan.pass`): a pass that cannot be marked (`cutMark`), and
 * a part of the passes that are one toolpath (`cutTogether`).
 */
export function markCutPasses(
  plan: PlanDTO,
  opId: string,
  args: readonly PassArg[],
  at: string,
  where: string,
): AppResult<void> {
  const setup = plan.setups.find((s) => s.operations.some((o) => o.id === opId))!
  const op = setup.operations.find((o) => o.id === opId)!
  const refused = (i: number, rule: string, message: string) =>
    fail('plan.pass', message, { where, issues: [{ path: ['passes', i, 'cut'], rule, message }] })
  const marks: { i: number; pass: PassDTO; cut: boolean }[] = []
  for (const [i, a] of args.entries()) {
    if (a.cut === undefined) continue
    const pass = namedPass(setup, opId, a)
    // separated, joined or removed by the same edit
    if (pass === undefined)
      return refused(i, 'cutMark', 'the pass is no longer of this operation: mark it by itself')
    marks.push({ i, pass, cut: a.cut })
  }
  const label = (pass: PassDTO) => cutPassLabel(plan, { setup, op, pass })
  for (const { i, pass, cut } of marks) {
    if (cut && !canMarkCut(setup, op, pass))
      return refused(i, 'cutMark', `${label(pass)} cuts nothing of its own that could be marked`)
    const unit = cutUnit(setup, opId, pass)
    if (!unit.every((p) => marks.some((x) => x.pass === p && x.cut === cut)))
      return refused(
        i,
        'cutTogether',
        `${unit.map(label).join(', ')} are one toolpath: mark them together`,
      )
  }
  for (const { pass, cut } of marks) {
    const target = pass.targets.find((t) => t.op === opId)!
    if (cut) target.cut = { at, key: cutPassKey(plan, setup, op, pass) }
    else delete target.cut
  }
  return Ok(undefined)
}

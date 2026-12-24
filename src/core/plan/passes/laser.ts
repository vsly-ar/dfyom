/**
 * The laser passes of design operations (DF234 LZ6): `laserLine` draws a Line's paths or a
 * profile's outline, `laserFill` hatches a pocket's or a facing's area. They have no tool and
 * remove nothing the model shows, so a plan's machining view (`machiningDTO`) gives each enabled
 * one an operation that only the laser's lane reads (`isLaserMark`, plan/aids.ts):
 *
 * - beside the cut (a fill on the floor the cut leaves): `<op>_laserFill`;
 * - instead of the cut (its cutting pass is off): the operation itself, and its design unit leaves
 *   the view's part, so nothing counts on material the spindle no longer removes.
 *
 * Never stored. Pure. Doc: docs/modes/laser-passes.md#model
 */
import { cutTest } from '../cut'
import { disabledState, enabledPart, unitOfOperation } from '../../design/disabled'
import type { OperationDTO, PartDTO } from '../../design/part.dto'
import { isLaserMark } from '../aids'
import { planOpLabel } from '../labels'
import type { LaserWork, PassDTO, PlanDTO, PlanOperationDTO } from '../plan.dto'
import { isCutType } from './fields'
import { isLaserWorkType, LASER_WORK_TYPES, type LaserWorkType } from './model'
import { orderedPasses } from './persisted'

/** The machining-view operation of a laser pass that is drawn beside its operation's cut. */
export const laserPlanOperationId = (op: string, type: LaserWorkType): string => `${op}_${type}`

/** The plan operation whose laser pass a machining-view operation draws; undefined for others. */
export function laseredPlanOperation(id: string): string | undefined {
  for (const t of LASER_WORK_TYPES) if (id.endsWith(`_${t}`)) return id.slice(0, -t.length - 1)
  return undefined
}

/** The laser pass a design operation may have: lines are drawn, areas are hatched. */
export function laserTypeOf(d: OperationDTO | undefined): LaserWorkType | undefined {
  switch (d?.kind) {
    case 'line':
      return 'laserLine'
    case 'profile':
      return d.roughing === true ? undefined : 'laserLine'
    case 'pocket':
      return d.roughing === true || d.slope !== undefined ? undefined : 'laserFill'
    case 'facing':
      return d.slope === undefined ? 'laserFill' : undefined
    case 'mark':
      // DF234 LZ7: its one pass (docs/modes/design-mark.md#plan)
      return d.fill === true ? 'laserFill' : 'laserLine'
    default:
      return undefined
  }
}

/**
 * Whether a laser pass of `type` can only replace the cut of `d`: a line or an outline that is
 * milled is gone, and a through pocket leaves no floor to draw on.
 */
export const laserReplacesCut = (type: LaserWorkType, d: OperationDTO | undefined): boolean =>
  type === 'laserLine' || (d?.kind === 'pocket' && d.through === true)

/**
 * The operations of `setups` (a stored plan's) that the laser draws instead of cutting them: an
 * enabled laser pass and no cutting pass. Their tool, if they have one, is not in the program.
 */
export function drawnOperations(
  setups: readonly { readonly passes?: readonly PassDTO[] | undefined }[],
): ReadonlySet<string> {
  const ids = (s: (typeof setups)[number], of: (p: PassDTO) => boolean) =>
    (s.passes ?? []).filter((p) => p.enabled && of(p)).flatMap((p) => p.targets.map((t) => t.op))
  return new Set(
    setups.flatMap((s) => {
      const cut = new Set(ids(s, (p) => isCutType(p.type)))
      return ids(s, (p) => isLaserWorkType(p.type)).filter((id) => !cut.has(id))
    }),
  )
}

/** Whether the spindle leaves an operation of a stored plan out: already cut, or drawn instead. */
export function unmilledTest(
  plan: Pick<PlanDTO, 'setups' | 'design'>,
): (op: PlanOperationDTO) => boolean {
  const isCut = cutTest(plan.design.part)
  const drawn = drawnOperations(plan.setups)
  return (op) => isCut(op) || drawn.has(op.tileOf ?? op.id)
}

interface LaserView {
  readonly plan: PlanDTO
  /** The part before the units the laser draws left it; undefined when none did. */
  readonly uncut?: PartDTO
}

/** `plan` with its laser passes as operations of the laser's lane. */
export function expandLasers(plan: PlanDTO): LaserView {
  const on = (p: PassDTO) => isLaserWorkType(p.type) && p.enabled
  if (!plan.setups.some((s) => s.passes.some((p) => isLaserWorkType(p.type)))) return { plan }
  // (already the view)
  const ops = plan.setups.flatMap((s): readonly PlanOperationDTO[] => s.operations)
  if (ops.some((o) => o.laser !== undefined)) return { plan }
  const part = plan.design.part
  const byId = new Map(part.operations.map((d) => [d.id, d]))
  const isCut = cutTest(part)
  const works = new Map<string, LaserWork>()
  for (const s of plan.setups)
    for (const p of s.passes) {
      if (!on(p)) continue
      const op = s.operations.find((o) => o.id === p.targets[0]?.op)
      // an operation already cut is done: nothing is drawn on it again
      if (op === undefined || op.tileOf !== undefined || op.aid !== undefined || isCut(op)) continue
      const d = byId.get(op.designOperationIds[0] ?? '')
      const type = p.type as LaserWorkType
      if (d === undefined || laserTypeOf(d) !== type) continue
      const cuts = s.passes.some(
        (q) => isCutType(q.type) && q.enabled && q.targets.some((t) => t.op === op.id),
      )
      works.set(op.id, {
        type,
        of: op.id,
        label: planOpLabel(part, op),
        designOperationIds: op.designOperationIds,
        kind: d.kind,
        instead: !cuts,
        ...(cuts && laserReplacesCut(type, d)
          ? { refused: type === 'laserLine' ? ('cutToo' as const) : ('throughFill' as const) }
          : {}),
      })
    }
  const { units, kept } = undrawnUnits(plan, works)
  for (const id of kept) works.set(id, { ...works.get(id)!, refused: 'keepsCut' })
  const setups = plan.setups.map((s) => {
    const workOf = (o: PlanOperationDTO) => works.get(o.tileOf ?? o.id)
    // (a later tile stores no passes: its copy of a drawn operation is refused there too, DF1373)
    const drawnCopy = (o: PlanOperationDTO) => o.tileOf !== undefined && workOf(o)?.instead === true
    if (!s.passes.some((p) => isLaserWorkType(p.type)) && !s.operations.some(drawnCopy)) return s
    const instead = new Set(s.operations.filter((o) => workOf(o)?.instead).map((o) => o.id))
    const milled = s.operations.filter((o) => !instead.has(o.id) && !isLaserMark(o))
    const passes: PassDTO[] = []
    const lasers: { op: PlanOperationDTO; pass?: PassDTO }[] = []
    for (const p of orderedPasses(s)) {
      if (p.type === 'laserMark') {
        const op = s.operations.find((o) => o.id === p.targets[0]?.op)
        if (op !== undefined) lasers.push({ op, pass: p })
        continue
      }
      if (isLaserWorkType(p.type)) {
        const op = s.operations.find((o) => o.id === p.targets[0]?.op)
        const work = op === undefined ? undefined : works.get(op.id)
        if (!on(p) || op === undefined || work === undefined) continue
        const id = work.instead ? op.id : laserPlanOperationId(op.id, work.type)
        lasers.push({
          op: { id, designOperationIds: [], laser: work },
          pass: { ...p, targets: [{ op: id }] },
        })
        continue
      }
      const targets = p.targets.filter((t) => !instead.has(t.op))
      if (targets.length > 0)
        passes.push(targets.length === p.targets.length ? p : { ...p, targets })
    }
    // a mark without a pass keeps its finding; a tile copy of a drawn operation is refused as it is
    const seen = new Set(lasers.map((l) => l.op.id))
    for (const o of s.operations) {
      if (seen.has(o.id) || milled.includes(o)) continue
      const work = workOf(o)
      lasers.push({
        op:
          work === undefined
            ? o
            : {
                id: o.id,
                designOperationIds: [],
                laser: work,
                ...(o.tileOf === undefined ? {} : { tileOf: o.tileOf }),
              },
      })
    }
    return {
      ...s,
      operations: [...milled, ...lasers.map((l) => l.op)],
      passes: [...passes, ...lasers.flatMap((l) => (l.pass === undefined ? [] : [l.pass]))],
    }
  })
  if (units.length === 0) return { plan: { ...plan, setups } }
  return {
    plan: { ...plan, setups, design: { ...plan.design, part: enabledPart(part, units) } },
    uncut: part,
  }
}

/**
 * The design units whose every operation the laser draws instead of the cut. One that another
 * operation starts from, or that is cut in part, stays in the part: its laser passes are refused
 * (`kept`), because what is milled after them counts on the cut.
 */
function undrawnUnits(
  plan: PlanDTO,
  works: ReadonlyMap<string, LaserWork>,
): { units: string[]; kept: string[] } {
  const part = plan.design.part
  const drawn = new Map<string, string>()
  for (const w of works.values())
    if (w.instead) for (const d of w.designOperationIds) drawn.set(d, w.of)
  if (drawn.size === 0) return { units: [], kept: [] }
  const members = new Map<string, string[]>()
  for (const d of part.operations) {
    const u = unitOfOperation(part, d.id)
    members.set(u, [...(members.get(u) ?? []), d.id])
  }
  const units: string[] = []
  const kept = new Set<string>()
  for (const [unit, ids] of members) {
    const by = ids.flatMap((d) => drawn.get(d) ?? [])
    if (by.length === 0) continue
    if (by.length === ids.length) units.push(unit)
    else for (const op of by) kept.add(op)
  }
  // an operation of several units goes whole or not at all
  const alone = units.filter((u) => {
    // what else starts from it: not the other units the laser draws too
    const needed = [...disabledState(part, [u]).dependants].some((x) => !units.includes(x))
    if (needed) for (const d of members.get(u)!) kept.add(drawn.get(d)!)
    return !needed
  })
  return {
    units: alone.filter((u) => members.get(u)!.every((d) => !kept.has(drawn.get(d)!))),
    kept: [...kept],
  }
}

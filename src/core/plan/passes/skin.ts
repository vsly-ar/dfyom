/**
 * The skin pass of onion skin: the through cut of the skins the setup's profiles leave. Never an
 * operation of the stored plan: `expandSkins` gives the plan's machining view, where every skinned
 * profile is cut to its skin's top (a blind cut to every reader) and each target of an enabled
 * `skin` pass is an operation of its own (`<op>_skin`), after everything else of the setup. A tiled
 * setup makes none (no tile knows the part is whole before the last one).
 * Doc: docs/modes/onion-skin.md#plan
 */
import { NO_TABS, type OperationDTO } from '../../design/part.dto'
import { Quantity } from '../../quantity/quantity'
import type { PlanWarning } from '../checks'
import type { PassDTO, PassTargetDTO, PlanDTO, PlanOperationDTO, SetupDTO } from '../plan.dto'
import { passStickout } from '../set-stickout'
import { fieldsOf, isCutType } from './fields'

type ProfileDTO = Extract<OperationDTO, { kind: 'profile' }>

/** The plan operation that cuts the skin of plan operation `op` (in the machining view). */
export const skinPlanOperationId = (op: string): string => `${op}_skin`

/** The plan operation whose skin a machining-view operation cuts; undefined for others. */
export const skinnedPlanOperation = (id: string): string | undefined =>
  id.endsWith('_skin') ? id.slice(0, -'_skin'.length) : undefined

/** DF1131: the Z reference chosen for the tool run an own-tool pass starts on its target. */
export const runZRef = (t: PassTargetDTO): Pick<PlanOperationDTO, 'zRef'> =>
  t.zRef === undefined ? {} : { zRef: t.zRef }

/** Whether design operation `d` is a profile whose skin a skin pass is to cut. */
export const takesSkinPass = (d: OperationDTO | undefined): d is ProfileDTO =>
  d?.kind === 'profile' && d.roughing !== true && d.skin?.pass === true

/** Whether plan operation `op` has a skin pass: one of its design operations takes one. */
export const hasSkinPass = (
  plan: Pick<PlanDTO, 'design'>,
  op: Pick<PlanOperationDTO, 'designOperationIds' | 'aid'>,
): boolean =>
  op.aid === undefined &&
  op.designOperationIds.some((id) =>
    takesSkinPass(plan.design.part.operations.find((d) => d.id === id)),
  )

/** The skin's own cut: the profile through, one tool wide on the part side of its slot. */
function skinCut(d: ProfileDTO, diameter: ProfileDTO['slotWidth'] | undefined): ProfileDTO {
  const {
    skin: _skin,
    roughingPass: _rough,
    featureId: _feature,
    featureRole: _role,
    tool: _tool,
    toolLocked: _locked,
    ...geometry
  } = d
  const mm = (q: ProfileDTO['slotWidth']) => Quantity.fromDTO(q).mapOr(Infinity, (v) => v.canonical)
  return {
    ...geometry,
    id: skinPlanOperationId(d.id),
    name: `${d.name} · skin`,
    skinOf: d.id,
    // wider, the first ring on the offcut side would free the part with the second still to cut
    slotWidth: diameter !== undefined && mm(diameter) < mm(d.slotWidth) ? diameter : d.slotWidth,
    tabs: { count: NO_TABS, width: d.tabs.width, thickness: d.tabs.thickness },
  }
}

/** `plan` with its skinned profiles cut to the skin and its skin passes as operations. */
export function expandSkins(plan: PlanDTO): PlanDTO {
  const design = plan.design.part.operations
  if (!design.some(takesSkinPass)) return plan
  const byId = new Map(design.map((d) => [d.id, d]))
  const cuts: OperationDTO[] = []
  const setups = plan.setups.map((setup): SetupDTO => {
    const passes = setup.passes.filter((p) => p.type !== 'skin')
    const operations = [...setup.operations]
    if (setup.tile === undefined)
      for (const pass of setup.passes) {
        if (pass.type !== 'skin' || !pass.enabled) continue
        for (const t of pass.targets) {
          const of = setup.operations.find((o) => o.id === t.op && o.tileOf === undefined)
          const tool = pass.tool ?? of?.tool
          if (of === undefined || tool === undefined) continue
          const copy = plan.snapshots.find((s) => s.id === tool)
          const diameter = copy?.kind === 'tool' ? copy.values.diameter : undefined
          const own = of.designOperationIds
            .map((id) => byId.get(id))
            .filter(takesSkinPass)
            .map((d) => skinCut(d, diameter))
          if (own.length === 0) continue
          cuts.push(...own)
          const op: PlanOperationDTO = {
            id: skinPlanOperationId(of.id),
            designOperationIds: own.map((d) => d.id),
            tool,
            toolSource: 'plan',
            ...passStickout(of, pass),
            ...runZRef(t),
          }
          operations.push(op)
          passes.push(machinedPass(setup, pass, of, op, tool === of.tool))
        }
      }
    return { ...setup, operations, passes }
  })
  const operations = [
    ...design.map((d) => (takesSkinPass(d) ? { ...d, skin: { ...d.skin!, pass: false } } : d)),
    ...cuts,
  ]
  return { ...plan, design: { ...plan.design, part: { ...plan.design.part, operations } }, setups }
}

/**
 * The profile pass that cuts the skin of `of`: the profile's own direction, entry and breakthrough
 * under the skin pass's params and this target's overrides; with the profile's tool its feeds too,
 * unless the skin pass has feeds of its own.
 */
function machinedPass(
  setup: SetupDTO,
  pass: PassDTO,
  of: PlanOperationDTO,
  op: PlanOperationDTO,
  sameTool: boolean,
): PassDTO {
  const target = (p: PassDTO) => p.targets.find((t) => t.op === of.id)
  const profile = setup.passes.find((p) => isCutType(p.type) && target(p) !== undefined)
  const keys = fieldsOf('skin', 'profile') as readonly string[]
  const inherited = Object.fromEntries(
    Object.entries({
      ...profile?.params,
      ...(profile === undefined ? {} : target(profile)?.overrides),
    }).filter(([k]) => keys.includes(k)),
  )
  const feeds = pass.feeds ?? (sameTool ? profile?.feeds : undefined)
  return {
    id: `${op.id}.profile`,
    type: 'profile',
    targets: [{ op: op.id }],
    enabled: true,
    params: { ...inherited, ...pass.params, ...target(pass)?.overrides },
    ...(feeds === undefined ? {} : { feeds }),
  }
}

/** What the program's stop before the skin pass says (the machine's own message, 80 bytes a line). */
export const SKIN_PAUSE = 'Skin pass next: check the hold-down'

/**
 * Which of a program's operations (`ids`, machining view, in order) the program stops before: the
 * first that cuts a skin at or after `from`, when one of the profiles it and the rest free asks
 * for the pause. A start in the middle of the skin pass stops there too: parts are already loose.
 */
export function skinPauseAt(
  plan: Pick<PlanDTO, 'design' | 'setups'>,
  ids: readonly string[],
  from = 0,
): number | undefined {
  const first = ids.findIndex((id, i) => i >= from && skinnedPlanOperation(id) !== undefined)
  if (first < 0) return undefined
  const design = new Map(plan.design.part.operations.map((d) => [d.id, d]))
  const operations = new Map(plan.setups.flatMap((s) => s.operations.map((o) => [o.id, o])))
  const asks = ids.slice(first).some((id) =>
    (operations.get(id)?.designOperationIds ?? []).some((d) => {
      const cut = design.get(d)
      const of = cut?.kind === 'profile' ? design.get(cut.skinOf ?? '') : undefined
      return of?.kind === 'profile' && of.skin?.pause === true
    }),
  )
  return asks ? first : undefined
}

/**
 * The findings of a plan's skins (the machining view's): per setup `plan.skinLoose` (info: the
 * skin pass frees the parts; not where a surface holds them, `held`) and `plan.skinByHand` (info:
 * profiles whose skin nothing cuts; `tiled` when a tiled setup is why).
 */
export function skinFindings(
  plan: Pick<PlanDTO, 'design' | 'setups'>,
  held: (setup: SetupDTO) => boolean,
): PlanWarning[] {
  const byId = new Map(plan.design.part.operations.map((d) => [d.id, d]))
  const out: PlanWarning[] = []
  for (const s of plan.setups) {
    const skins = s.operations.filter((o) => skinnedPlanOperation(o.id) !== undefined)
    const first = skins[0]
    const parts = skins.reduce((n, o) => n + o.designOperationIds.length, 0)
    if (first !== undefined && !held(s))
      out.push({
        code: 'plan.skinLoose',
        severity: 'info',
        message: `parts come loose in the skin pass of ${s.name}: hold them down`,
        planOperationId: first.id,
        rule: 'skinLoose',
        params: { setupId: s.id, parts },
      })
    for (const o of s.operations) {
      if (o.tileOf !== undefined || skins.some((x) => x.id === skinPlanOperationId(o.id))) continue
      const d = o.designOperationIds.map((id) => byId.get(id)).find((x) => x?.kind === 'profile')
      if (d?.kind !== 'profile' || d.skin === undefined || d.roughing === true) continue
      const thickness = Quantity.fromDTO(d.skin.thickness).mapOr(0, (q) => q.canonical)
      const tiled = s.tile !== undefined
      out.push({
        code: 'plan.skinByHand',
        severity: 'info',
        message: `${d.name} keeps a ${+thickness.toFixed(4)} mm skin: free it by hand after the run${tiled ? ' (a tiled setup makes no skin pass)' : ''}`,
        planOperationId: o.id,
        rule: 'skinByHand',
        params: { setupId: s.id, thickness, ...(tiled ? { tiled: 'true' } : {}) },
      })
    }
  }
  return out
}

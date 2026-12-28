/**
 * PW8: a `rough` pass is machined through internal roughing operations, never stored
 * (proposal § Implementation (PW8)): `machiningDTO` expands each enabled `rough` pass with a
 * tool, per target, into the R1–R5 roughing operation in the plan's part (`<design op>_roughing`,
 * as Design's roughing pass made it before PW8) and a plan operation `<plan op>_rough` with the
 * pass's tool, feeds and params at the pass's place. Everything that machines or measures reads
 * the expanded plan (`loadPlan`); commands edit the stored one (`loadPlanDTO`), which never holds
 * them. Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8,
 * docs/modes/roughing.md#model
 */
import { finishOf, finishParams } from './finish'
import type { OperationDTO, PartDTO } from '../../design/part.dto'
import type {
  LengthDTO,
  PassDTO,
  PassTargetDTO,
  PlanDTO,
  PlanOperationDTO,
  SetupDTO,
} from '../plan.dto'
import type { PlanWarning } from '../checks'
import { seedOf } from '../../toolpath/decorative'
import { passStickout } from '../set-stickout'
import { fieldsOf, lacksTool, typeKeys } from './fields'
import { DECOR_TOOLS } from './decor'
import { DECOR_TYPES, isDecorType, LASER_WORK_TYPES, type DecorType } from './model'
import { BEVEL_LEAVE, bevelRoughables, defaultPassTypes, roughable, targetOf } from './persisted'
import { mmLength } from '../aids'
import { cutPasses } from './cut-pass'
import { expandLasers, laseredPlanOperation, laserPlanOperationId } from './laser'
import { floorOperations, floorPlanOperationId, flooredPlanOperation } from './floor-tool'
import { expandSkins, runZRef, skinnedPlanOperation, skinPlanOperationId } from './skin'

/** The plan operation a `rough` pass's target `op` is roughed by (in the machining view). */
export const roughPlanOperationId = (op: string): string => `${op}_rough`

/** The plan operation a machining-view roughing operation roughs; undefined for others. */
export const roughedPlanOperation = (id: string): string | undefined =>
  id.endsWith('_rough') ? id.slice(0, -'_rough'.length) : undefined

/** PW14: the plan operation a decorative pass of `type` on `op` is machined as (`<op>_<type>`). */
export const decorPlanOperationId = (op: string, type: DecorType): string => `${op}_${type}`

/**
 * The machining-view operation that makes stored plan operation `op`: a surface finish's one pass
 * (`<op>_perlee`, `<op>_brush`), whose tool and toolpath are the operation's; `op` itself for every other one,
 * and for a finish whose pass has no tool or is off.
 */
export function machinedOperation(
  setup: Pick<SetupDTO, 'passes'> | undefined,
  op: PlanOperationDTO,
): PlanOperationDTO {
  if (op.tool !== undefined) return op
  const id = op.tileOf ?? op.id
  const own = setup?.passes.filter((p) => p.targets.some((t) => t.op === id)) ?? []
  const [pass] = own
  if (own.length !== 1 || (pass?.type !== 'perlee' && pass?.type !== 'brush')) return op
  return pass.tool === undefined || !pass.enabled
    ? op
    : { ...op, id: decorPlanOperationId(op.id, pass.type), tool: pass.tool }
}

/** PW14: the plan operation a machining-view decorative operation decorates; else undefined. */
export function decoratedPlanOperation(id: string): string | undefined {
  for (const t of DECOR_TYPES) if (id.endsWith(`_${t}`)) return id.slice(0, -t.length - 1)
  return undefined
}

/**
 * The stored plan operation a machining-view operation of its own tool belongs to: a roughing
 * pass's (`<op>_rough`, PW8), a decorative pass's (`<op>_texture`, …, PW14), a skin pass's
 * (`<op>_skin`), a floor pass's (`<op>_floor`, FP1) or a laser fill's on its floor
 * (`<op>_laserFill`, LZ6); undefined for the others.
 */
export const ownerPlanOperation = (id: string): string | undefined =>
  roughedPlanOperation(id) ??
  decoratedPlanOperation(id) ??
  skinnedPlanOperation(id) ??
  flooredPlanOperation(id) ??
  laseredPlanOperation(id)

/** The machining-view operation ids of `op`'s own-tool passes (roughing, decorations, skin, floor, laser). */
export const ownToolOperationIds = (op: string): string[] => [
  roughPlanOperationId(op),
  ...DECOR_TYPES.map((t) => decorPlanOperationId(op, t)),
  skinPlanOperationId(op),
  floorPlanOperationId(op),
  ...LASER_WORK_TYPES.map((t) => laserPlanOperationId(op, t)),
]

/**
 * The machining-view operation a pass with its own tool on plan operation `op` is machined as
 * (`<op>_rough`, `<op>_<type>`, `<op>_skin`, a floor pass's with a tool `<op>_floor`); undefined
 * for a pass cut by `op` itself.
 * Its feeds and their locks are that operation's (hardening DF863).
 */
export function passPlanOperationId(
  op: string,
  { type, tool }: { readonly type: string; readonly tool?: string | undefined },
): string | undefined {
  if (type === 'rough') return roughPlanOperationId(op)
  if (type === 'skin') return skinPlanOperationId(op)
  if (type === 'floor') return tool === undefined ? undefined : floorPlanOperationId(op)
  return isDecorType(type) ? decorPlanOperationId(op, type) : undefined
}

/**
 * DF1131: the stored pass and target that the machining-view operation `id` is made from
 * (`<op>_slope`, `<op>_rough`, …), and the index of its setup: where the Z reference of the tool
 * run it starts is stored. Undefined for a stored operation, and for the laser's (no Z reference).
 * Doc: docs/modes/z-reference.md#a-run-that-starts-with-a-passs-own-tool-df1131
 */
export function ownPassTarget(
  plan: Pick<PlanDTO, 'setups'>,
  id: string,
): { setup: number; pass: PassDTO; target: PassTargetDTO } | undefined {
  for (const [setup, s] of plan.setups.entries())
    for (const pass of s.passes) {
      if (!pass.enabled) continue
      const target = pass.targets.find((t) => passPlanOperationId(t.op, pass) === id)
      if (target !== undefined) return { setup, pass, target }
    }
  return undefined
}

/** The stock a roughing pass leaves (absent = the defaults: R1's finishing allowance, 0 / skin). */
export interface RoughingStock {
  readonly wall?: LengthDTO | undefined
  readonly floor?: LengthDTO | undefined
}

type Roughable = Extract<OperationDTO, { kind: 'pocket' | 'profile' }>

/**
 * The roughing operation of `owner` (as R1–R5 and DF108/DF180 built them in Design): its
 * geometry, `roughing: true` and the stock to leave (`leave`, only when set: R1's defaults
 * otherwise); and the owner with its `roughingPass` (rest machining, HX-D's wall at 0). A
 * pattern's cells are roughed by the pattern's `roughing` role, a hex recess by `hex_roughing`.
 */
export function roughingFor(
  owner: Roughable,
  stock: RoughingStock,
): { owner: Roughable; roughing: Roughable } {
  const leave = {
    ...(stock.wall === undefined ? {} : { wall: stock.wall }),
    ...(stock.floor === undefined ? {} : { floor: stock.floor }),
  }
  const set = Object.keys(leave).length > 0
  const {
    tool: _tool,
    toolLocked: _locked,
    generalTolerance: _tol,
    roughingPass: _pass,
    ...geometry
  } = owner
  if (owner.kind === 'pocket' && owner.featureRole === 'pocket') {
    // DF108: a pattern's cells, roughed by its `<pattern>_roughing`
    return {
      owner,
      roughing: {
        ...geometry,
        id: `${owner.featureId}_roughing`,
        name: owner.name.replace(/ · pocket$/, '') + ' · roughing',
        featureRole: 'roughing',
        roughing: true,
        ...(set ? { leave } : {}),
      } as Roughable,
    }
  }
  const hex = owner.featureRole === 'hex'
  return {
    owner: { ...owner, roughingPass: leave },
    roughing: {
      ...geometry,
      id: `${owner.id}_roughing`,
      name: `${owner.name}${hex ? ' roughing' : ' · roughing'}`,
      ...(hex ? { featureRole: 'hex_roughing' } : { featureId: undefined, featureRole: undefined }),
      roughing: true,
      roughingOf: owner.id,
      ...(set ? { leave } : {}),
    } as Roughable,
  }
}

/** A `rough` pass's (and its target's) stock to leave. */
function stockOf(pass: PassDTO, op: string): RoughingStock {
  const own = targetOf(pass, op)?.overrides ?? {}
  return {
    wall: (own.stockRadial ?? pass.params.stockRadial) as LengthDTO | undefined,
    floor: (own.stockAxial ?? pass.params.stockAxial) as LengthDTO | undefined,
  }
}

const memo = new WeakMap<PlanDTO, PlanDTO>()
const uncut = new WeakMap<PlanDTO, PartDTO>()

/**
 * The part of a machining view before the units the laser draws instead of a cut left it (LZ6,
 * passes/laser.ts): where the laser's lines and areas are. Undefined when none did.
 */
export const uncutPartOf = (view: PlanDTO): PartDTO | undefined => uncut.get(view)

/**
 * The plan as it is machined: each enabled `rough` pass with a tool replaced, target by target,
 * by its roughing operation's passes (clearing with the pass's clearing values and feeds, a
 * roughing profile's walls) at the pass's place; the roughing operations in the part and in the
 * setup's order (by their passes' places). The plan itself when it has no such pass. Memoized
 * per plan object. Onion skin: its skinned profiles cut to the skin and its skin passes operations
 * of their own, last in their setup (`expandSkins`). LZ6: the laser's passes operations of its
 * lane, after all of them (`expandLasers`).
 */
export function machiningDTO(plan: PlanDTO): PlanDTO {
  const known = memo.get(plan)
  if (known !== undefined) return known
  const lasers = expandLasers(plan)
  const out = withCutPasses(plan, withTileCopies(plan, expandSkins(expandOwnTools(lasers.plan))))
  if (lasers.uncut !== undefined) uncut.set(out, lasers.uncut)
  memo.set(plan, out)
  return out
}

/** DF1187: `view` with the operations whose passes `plan` marks as cut flagged (`cutPass`). */
function withCutPasses(plan: PlanDTO, view: PlanDTO): PlanDTO {
  if (!plan.setups.some((s) => s.passes.some((p) => p.targets.some((t) => t.cut !== undefined))))
    return view
  const cut = new Set(
    cutPasses(plan).valid.map(({ op, pass }) => passPlanOperationId(op.id, pass) ?? op.id),
  )
  if (cut.size === 0) return view
  return {
    ...view,
    setups: view.setups.map((s) => ({
      ...s,
      operations: s.operations.map((o) => (cut.has(o.id) ? { ...o, cutPass: true as const } : o)),
    })),
  }
}

/** `plan` with its `rough`, decorative and own-tool floor passes as operations of their own. */
function expandOwnTools(plan: PlanDTO): PlanDTO {
  const rough = (p: PassDTO) => p.type === 'rough' && p.enabled && p.tool !== undefined
  // PW14: a decorative pass with a tool is its own operation too (`<op>_<type>`)
  const decor = (p: PassDTO) => isDecorType(p.type) && p.enabled && p.tool !== undefined
  // FP1: a facing's floor pass with a tool cuts the floor level alone (`<op>_floor`)
  const floor = (p: PassDTO) => p.type === 'floor' && p.enabled && p.tool !== undefined
  if (!plan.setups.some((s) => s.passes.some((p) => rough(p) || decor(p) || floor(p)))) {
    return plan
  }
  const part: PartDTO = { ...plan.design.part, operations: [...plan.design.part.operations] }
  const out: PlanDTO = { ...plan, design: { ...plan.design, part }, setups: [] }
  const ops = part.operations
  const index = (id: string) => ops.findIndex((o) => o.id === id)
  const machined = new Set(
    plan.setups.flatMap((x) => x.operations.flatMap((o) => o.designOperationIds)),
  )
  for (const setup of plan.setups) {
    const added: PlanOperationDTO[] = []
    const passes: PassDTO[] = []
    const replaced = new Set<string>()
    for (const pass of setup.passes) {
      if (isDecorType(pass.type)) {
        if (decor(pass)) {
          added.push(...decorOperations(plan, setup, pass, passes))
          // DF1359: a surface finish is that operation and nothing else
          for (const t of pass.targets)
            if (finishOf(plan, operationIn(setup, t.op)) !== undefined) replaced.add(t.op)
        }
        // without a tool the finish itself stays, to say so
        else if (finishOf(plan, operationIn(setup, pass.targets[0]?.op)) !== undefined)
          passes.push(pass)
        continue
      }
      if (floor(pass)) {
        const own = floorOperations(plan, setup, pass)
        added.push(...own.operations)
        passes.push(...own.passes)
        continue
      }
      if (pass.type !== 'rough') {
        passes.push(pass)
        continue
      }
      if (!rough(pass)) continue
      for (const t of pass.targets) {
        const target = setup.operations.find((o) => o.id === t.op)
        if (target === undefined || target.tileOf !== undefined) continue
        // DF601: a loop chamfer is roughed by `<op>_rough` cutting the chamfer itself in
        // terraces (edge-chamfers.md § Roughing a wide bevel): no roughing operation of its own;
        // EB2: an edge break's group, its loop chamfers together
        const bevels = bevelRoughables(out, target)
        if (bevels.length > 0) {
          const op: PlanOperationDTO = {
            id: roughPlanOperationId(target.id),
            designOperationIds: bevels.map((b) => b.id),
            tool: pass.tool!,
            toolSource: 'plan',
            ...passStickout(target, pass),
            ...runZRef(t),
          }
          added.push(op)
          passes.push({
            id: `${op.id}.chamfer`,
            type: 'chamfer',
            targets: [{ op: op.id }],
            enabled: true,
            params: { stockAxial: stockOf(pass, t.op).floor ?? mmLength(BEVEL_LEAVE) },
            ...(pass.feeds === undefined ? {} : { feeds: pass.feeds }),
          })
          continue
        }
        const ids: string[] = []
        for (const id of target.designOperationIds) {
          const at = index(id)
          const d = ops[at]
          if (!roughable(d)) continue
          const r = roughingFor(d, stockOf(pass, t.op))
          // never two roughings of one operation: a stored plan operation that machines the
          // roughing operation already (data saved before PW8 that skipped the load-time
          // conversion, project/roughing-drop.ts) keeps it, the pass adds none
          if (machined.has(r.roughing.id)) continue
          ops[at] = r.owner
          const old = index(r.roughing.id)
          if (old >= 0) ops[old] = r.roughing
          else ops.splice(at, 0, r.roughing)
          ids.push(r.roughing.id)
        }
        if (ids.length === 0) continue
        const op: PlanOperationDTO = {
          id: roughPlanOperationId(target.id),
          designOperationIds: ids,
          tool: pass.tool!,
          toolSource: 'plan',
          ...passStickout(target, pass),
          ...runZRef(t),
        }
        added.push(op)
        const values = { ...pass.params, ...t.overrides }
        const kind = ops[index(ids[0]!)]!.kind
        for (const type of defaultPassTypes({ design: out.design }, op)) {
          const keys = fieldsOf(type, kind) as readonly string[]
          passes.push({
            id: `${op.id}.${type}`,
            type,
            targets: [{ op: op.id }],
            enabled: true,
            params: Object.fromEntries(
              Object.entries(values).filter(([k]) => keys.includes(k)),
            ) as PassDTO['params'],
            ...(type === 'clear' && pass.feeds !== undefined ? { feeds: pass.feeds } : {}),
          })
        }
      }
    }
    const left =
      replaced.size === 0
        ? setup
        : { ...setup, operations: setup.operations.filter((o) => !replaced.has(o.id)) }
    out.setups.push(added.length === 0 ? setup : withOperations(left, added, passes))
  }
  return out
}

/**
 * DF1373: `view` with the operations its passes added to tile 1 in the later tiles too: whatever
 * `plan` does not store in tile 1 (a roughing, a decoration, one of a pass still to come) is copied
 * to each tile that holds a copy of its operation (`tileOf`: its passes are tile 1's), in tile 1's
 * order. An operation that is only what its pass made of it (a surface finish) is left out as there.
 * Doc: docs/modes/tiling.md#model
 */
function withTileCopies(plan: PlanDTO, view: PlanDTO): PlanDTO {
  if (!plan.setups.some((s) => s.operations.some((o) => o.tileOf !== undefined))) return view
  // the added operations of each stored one: `<op>_<what>`
  const added = new Map<string, PlanOperationDTO[]>()
  const place = new Map<string, number>()
  view.setups.forEach((s) => {
    const stored = plan.setups.find((x) => x.id === s.id)!.operations
    s.operations.forEach((o, i) => {
      place.set(o.id, i)
      if (o.tileOf !== undefined || stored.some((x) => x.id === o.id)) return
      const of = stored.find((x) => o.id.startsWith(`${x.id}_`))
      if (of !== undefined) added.set(of.id, [...(added.get(of.id) ?? []), o])
    })
  })
  if (added.size === 0) return view
  return { ...view, setups: view.setups.map((s) => withCopiesOf(s, added, place)) }
}

function withCopiesOf(
  setup: SetupDTO,
  added: ReadonlyMap<string, readonly PlanOperationDTO[]>,
  place: ReadonlyMap<string, number>,
): SetupDTO {
  if (!setup.operations.some((o) => o.tileOf !== undefined && added.has(o.tileOf))) return setup
  let last = -1
  const keyed = setup.operations.flatMap((o) => {
    if (o.tileOf === undefined) return [{ o, k: last }]
    const replaced = !place.has(o.tileOf)
    const own = (added.get(o.tileOf) ?? []).map((of): PlanOperationDTO => {
      // a touch-off spot is of the tile it is in; the surface chosen in tile 1 follows (DF1374)
      const { zRef: chosen, ...rest } = of
      const surface = chosen?.surface
      return {
        ...rest,
        id: `${o.id}${of.id.slice(o.tileOf!.length)}`,
        tileOf: of.id,
        ...(replaced && o.zRef !== undefined
          ? { zRef: o.zRef }
          : surface === undefined
            ? {}
            : { zRef: { surface } }),
      }
    })
    const all = replaced && own.length > 0 ? own : [o, ...own]
    const out = all.map((x) => ({ o: x, k: place.get(x.tileOf!) ?? last }))
    last = Math.max(last, ...out.map((x) => x.k))
    return out
  })
  const operations = keyed
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.o)
  return { ...setup, operations }
}

const operationIn = (setup: SetupDTO, id: string | undefined): PlanOperationDTO | undefined =>
  setup.operations.find((o) => o.id === id)

/**
 * PW14: a decorative pass's operations, one per target (`<op>_<type>`): the target's design
 * operations with the pass's tool, cut by one pass of the type with the pass's params (its
 * target's overrides on top; the seed fixed from the stored pass's id unless set) and feeds.
 * Pushes their passes onto `passes`.
 */
function decorOperations(
  plan: PlanDTO,
  setup: SetupDTO,
  pass: PassDTO,
  passes: PassDTO[],
): PlanOperationDTO[] {
  const type = pass.type as DecorType
  const out: PlanOperationDTO[] = []
  for (const t of pass.targets) {
    const target = setup.operations.find((o) => o.id === t.op)
    if (target === undefined || target.tileOf !== undefined || target.aid !== undefined) continue
    const finish = finishOf(plan, target)
    const op: PlanOperationDTO = {
      id: decorPlanOperationId(target.id, type),
      designOperationIds: [...target.designOperationIds],
      tool: pass.tool!,
      toolSource: 'plan',
      ...passStickout(target, pass),
      ...runZRef(t),
    }
    out.push(op)
    passes.push({
      id: `${op.id}.${type}`,
      type,
      targets: [{ op: op.id }],
      enabled: true,
      // PW15: only the types with randomness take a seed (perlée and fluting have none)
      params: {
        // DF1359: what a surface finish itself sets (docs/modes/surface-finish.md#plan)
        ...(finish === undefined ? {} : finishParams(finish, pass.params)),
        ...pass.params,
        ...t.overrides,
        ...(typeKeys(type).includes('seed') ? { seed: pass.params.seed ?? seedOf(pass.id) } : {}),
      },
      ...(pass.feeds === undefined ? {} : { feeds: pass.feeds }),
    })
  }
  return out
}

/** The setup with the roughing operations `added`, each before its first cut's operation. */
function withOperations(
  setup: SetupDTO,
  added: readonly PlanOperationDTO[],
  passes: PassDTO[],
): SetupDTO {
  const first = new Map<string, number>()
  passes.forEach((p, i) => {
    for (const t of p.targets) if (!first.has(t.op)) first.set(t.op, i)
  })
  const all = [...setup.operations, ...added]
  // stable: an operation without passes (a tile copy) keeps the place after its predecessor
  let last = -1
  const keyed = all.map((o, i) => {
    const k = first.get(o.id) ?? last
    if (i < setup.operations.length) last = k
    return { o, k, i }
  })
  const operations = keyed.sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.o)
  return { ...setup, operations, passes }
}

/**
 * The findings of `rough` passes (PW8): `plan.roughingNoTool` (no library tool fits: the pass
 * cuts nothing) and `plan.roughingNoGain` (its tool is not larger than a target's: it only adds
 * a tool change), on each target.
 */
export function roughPassFindings(
  plan: PlanDTO,
  tools: ReadonlyMap<string, { readonly diameter: { readonly canonical: number } }>,
): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const s of plan.setups)
    for (const p of s.passes) {
      if (p.type !== 'rough' || !p.enabled) continue
      const own = p.tool === undefined ? undefined : tools.get(p.tool)?.diameter.canonical
      for (const t of p.targets) {
        const target = s.operations.find((o) => o.id === t.op)
        const design = plan.design.part.operations.find(
          (o) => o.id === target?.designOperationIds[0],
        )
        if (own === undefined) {
          out.push({
            code: 'plan.roughingNoTool',
            severity: 'warning',
            message: 'no library tool fits the roughing: it cuts nothing until one is chosen',
            planOperationId: t.op,
            field: 'passes.rough.tool',
            rule: 'roughingNoTool',
            // UXP5: `larger`: it must also be larger than the operation's own tool
            params: {
              passId: p.id,
              ...(design?.kind !== 'chamfer' && target?.tool !== undefined ? { larger: 1 } : {}),
            },
          })
          continue
        }
        // DF601: a bevel's roughing relieves the V-bit, whatever their sizes
        if (design?.kind === 'chamfer') continue
        const theirs = target?.tool === undefined ? undefined : tools.get(target.tool)
        if (theirs === undefined || own > theirs.diameter.canonical + 1e-9) continue
        out.push({
          code: 'plan.roughingNoGain',
          severity: 'warning',
          message: `the roughing tool (Ø ${+own.toFixed(4)} mm) is not larger than the operation's (Ø ${+theirs.diameter.canonical.toFixed(4)} mm): it only adds a tool change`,
          planOperationId: t.op,
          field: 'passes.rough.tool',
          rule: 'roughingNoGain',
          params: { passId: p.id, diameter: own, operationDiameter: theirs.diameter.canonical },
        })
      }
    }
  return out
}

/**
 * DF1635: a decorative pass that is on and has no tool cuts nothing: `passNoTool` on each target,
 * with the tool types it takes (`needs`). A roughing pass has `plan.roughingNoTool`, a slope finish
 * `slopeSteps`, a surface finish of its own `noTool`.
 * Doc: docs/modes/plan-v0.4.md#a-pass-without-a-tool-df1635
 */
export function toollessPassFindings(plan: PlanDTO): PlanWarning[] {
  return toollessPasses(plan).flatMap((p) =>
    p.type === 'rough' || p.type === 'slope'
      ? []
      : p.targets.map((t): PlanWarning => {
          const needs = DECOR_TOOLS[p.type as DecorType]
          return {
            code: 'plan.check',
            severity: 'warning',
            message: `the ${p.type} pass has no tool and cuts nothing: it takes ${needs.join(', ')}`,
            planOperationId: t.op,
            field: `passes.${p.type}.tool`,
            rule: 'passNoTool',
            params: { passId: p.id, pass: p.type, needs: needs.join(',') },
          }
        }),
  )
}

/** DF1635: the passes that are on and wait for a tool of their own: they have no toolpath. */
export const toollessPasses = (plan: PlanDTO): PassDTO[] =>
  plan.setups.flatMap((s) =>
    s.passes.filter(
      (p) =>
        p.enabled && lacksTool(p) && finishOf(plan, operationIn(s, p.targets[0]?.op)) === undefined,
    ),
  )

/** `f` with the skin cuts its params name as the profiles they cut. */
function skinlessParams(f: PlanWarning): PlanWarning {
  const of = (v: unknown) => (typeof v === 'string' ? skinnedPlanOperation(v) : undefined)
  if (!Object.values(f.params).some((v) => of(v) !== undefined)) return f
  const params = Object.fromEntries(Object.entries(f.params).map(([k, v]) => [k, of(v) ?? v]))
  return { ...f, params }
}

/**
 * Findings of the machining view on the operation they belong to (PW8): a roughing operation's
 * (`<op>_rough`) go to the operation it roughs, its fields as the rough pass's (DF862:
 * `passes.rough.spindleSpeed`; its stock fields as the pass's stock to leave). What a
 * skin or floor pass finds as the operation's own cut does is said once.
 */
export function ownerFindings(findings: PlanWarning[]): PlanWarning[] {
  const text = (f: PlanWarning, id: string | undefined) =>
    JSON.stringify([id, f.code, f.message, f.field, skinlessParams(f).params])
  const said = new Set(findings.map((f) => text(f, f.planOperationId)))
  const own = findings.filter((f) => {
    const id = f.planOperationId
    const of = id === undefined ? undefined : (skinnedPlanOperation(id) ?? flooredPlanOperation(id))
    return of === undefined || !said.has(text(f, of))
  })
  return own.map((found) => {
    const f = skinlessParams(found)
    const id = f.planOperationId
    const owner = id === undefined ? undefined : roughedPlanOperation(id)
    // PW14: a decorative operation's go to the operation it decorates, as its pass's fields
    const decorated = id === undefined ? undefined : decoratedPlanOperation(id)
    if (decorated !== undefined) {
      const type = id!.slice(decorated.length + 1)
      return {
        ...f,
        planOperationId: decorated,
        ...(f.field === undefined ? {} : { field: `passes.${type}.${f.field}` }),
      }
    }
    const skinned = id === undefined ? undefined : skinnedPlanOperation(id)
    if (skinned !== undefined)
      return {
        ...f,
        planOperationId: skinned,
        ...(f.field === undefined ? {} : { field: `passes.skin.${f.field}` }),
      }
    const floored = id === undefined ? undefined : flooredPlanOperation(id)
    if (floored !== undefined)
      return {
        ...f,
        planOperationId: floored,
        ...(f.field === undefined
          ? {}
          : {
              field: f.field.startsWith('passes.')
                ? f.field
                : `passes.floor.${f.field.replace(/^strategy\./, '')}`,
            }),
      }
    const drawn = id === undefined ? undefined : laseredPlanOperation(id)
    if (drawn !== undefined)
      return {
        ...f,
        planOperationId: drawn,
        ...(f.field === undefined
          ? {}
          : { field: `passes.${id!.slice(drawn.length + 1)}.${f.field}` }),
      }
    if (owner === undefined) return f
    // DF862: as the decorative and skin passes', its fields as the rough pass's (a feed finding's
    // one-click fix edits the rough pass, never the owner's cutting pass); its stock field as the
    // pass's stock to leave
    return {
      ...f,
      planOperationId: owner,
      ...(f.field === undefined
        ? {}
        : {
            field:
              f.field === 'roughing.wall'
                ? 'passes.rough.stockRadial'
                : f.field === 'roughing.floor'
                  ? 'passes.rough.stockAxial'
                  : f.field.startsWith('passes.')
                    ? f.field
                    : `passes.rough.${f.field}`,
          }),
    }
  })
}

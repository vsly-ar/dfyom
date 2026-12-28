/**
 * Persisted passes (Plan workbench PW4): `setup.passes` is the only place a pass value lives.
 * This module reads an operation's view of its passes (`settingsOf`: the values its evaluation
 * and the inspector read), builds the default passes of an operation (one-for-one, never shared
 * until PW8: the shapes `derivePasses` gives) and keeps every setup's passes in step with its
 * operations after a change (`syncPasses`: a moved operation takes its passes along, a new one
 * gets its defaults, a parked one keeps them for its return).
 * Doc: docs/plans/proposal-plan-workbench.md#passes-belong-to-the-setup
 */
import { FINISHES } from './finish'
import type { OperationDTO, OperationKind } from '../../design/part.dto'
import type { FeedsLevel } from '../../library/machine.dto'
import type {
  AppliedPresetDTO,
  FeedField,
  OverridesDTO,
  PassDTO,
  PassFeedsDTO,
  PassTargetDTO,
  PlanDTO,
  PlanOperationDTO,
  SetupDTO,
  StrategyDTO,
} from '../plan.dto'
import { isLaserMark, lasersLast, mmLength } from '../aids'
import { Quantity } from '../../quantity/quantity'
import { writtenTolerance } from '../../design/cut-size'
import { SLOPE_LEAVE } from './slope'
import { toolFinishStepover } from './facing-finish'
import { isCoverPattern } from './cover'
import { fieldsOf, isCutType, lacksTool, SHAREABLE } from './fields'
import { joinTarget, sameCutOf, separateUnlike } from './share'
import { hasSkinPass } from './skin'
import { laserTypeOf } from './laser'
import {
  DECOR_TYPES,
  isDecorType,
  isLaserType,
  isLaserWorkType,
  type DecorType,
  type PassType,
} from './model'

/**
 * An operation's view of its passes: the params of every pass that cuts it (its target
 * overrides applied) as one strategy, and its cutting pass's feeds inputs. Read-only: edits go
 * to the passes (`plan.operation.update { passes }`).
 */
export interface OperationSettings {
  readonly strategy: StrategyDTO
  readonly overrides: OverridesDTO
  readonly locked?: readonly FeedField[]
  readonly presetName?: string
  /** PW12: its cutting pass's applied cutting preset (the copy). */
  readonly preset?: AppliedPresetDTO
  readonly auto?: true
  /** PW11: its cutting pass's feeds level (absent: the machine's default). */
  readonly level?: FeedsLevel
  /** AC3: its cutting pass's load (25–120 %; absent: the level's stop). */
  readonly load?: number
  /** A pocket or profile without an enabled `walls` pass: no finishing (allowance 0). */
  readonly wallsOff?: true
  /** FR2: a drilling with an enabled `walls` pass: a helical bore's lap (fits.md#bores-fr2). */
  readonly boreWalls?: true
  /** PW6: an enabled `floor` pass finishes its floor (a pocket's or facing's). */
  readonly floor?: true
  /**
   * DF280: a sloped floor's enabled `slope` pass asks the clearing to leave this on the slope
   * (normal, mm); absent without one (the clearing goes down to the slope).
   */
  readonly slopeLeave?: number
  /** PW6: the values entered for its finishing passes' own feeds (absent: none entered). */
  readonly finishFeeds?: Readonly<Partial<Record<'walls' | 'floor', OverridesDTO>>>
  /** PW12: the values of a cutting preset applied to its walls or floor pass (absent: none). */
  readonly finishPresets?: Readonly<Partial<Record<'walls' | 'floor', OverridesDTO>>>
  /**
   * PW14: a machining-view decorative operation's (`<op>_<type>`, passes/roughing.ts) pass type
   * and params; absent on every other operation (its decorative passes are their own operations).
   */
  readonly decor?: { readonly type: DecorType; readonly params: StrategyDTO }
  /**
   * DF601: a loop chamfer's bevel roughing (edge-chamfers.md § Roughing a wide bevel): `rough` on
   * the machining-view operation that roughs it with a flat end mill (`<op>_rough`), `finish` on
   * the chamfer roughed before it; `leave` the stock left normal to the bevel (mm).
   */
  readonly bevelRough?: { readonly role: 'rough' | 'finish'; readonly leave: number }
}

/** DF601: a bevel roughing's default stock to leave, normal to the bevel (BR-C, mm). */
export const BEVEL_LEAVE = 0.2

/**
 * DF950: a bevel roughing's stepdown without an entered one, × its tool's Ø: steps this high
 * leave the V-bit small triangles on the bevel, whatever the bevel's depth.
 */
export const BEVEL_STEPDOWN = 0.1

/**
 * The stepdown and stepover (mm) a bevel roughing's terraces take without entered ones, with an
 * end mill of Ø `diameter`: `BEVEL_STEPDOWN` (a `fillet`'s: half) and 0.4 × its Ø. The feeds
 * resolve to them (DF959), so the panel, the load and the toolpath have the same values.
 * Doc: docs/modes/edge-chamfers.md#the-roughings-feeds-df959
 */
export const bevelTerraces = (
  diameter: number,
  fillet: boolean,
): { readonly stepdown: number; readonly stepover: number } => ({
  stepdown: (fillet ? 0.5 : BEVEL_STEPDOWN) * diameter,
  stepover: 0.4 * diameter,
})

/**
 * DF601, DF954: whether `d` is a chamfer a `rough` pass may rough (BR-A): on the edge of a pocket, a
 * hole or an inside or outside profile. Not on a circle cut out along its line (its core stands
 * beside the V-bit), stepped, on one side of a Line, or of a stock face. Single sides of a loop are
 * roughed as far as the end mill keeps to them (DF1123).
 */
export function bevelRoughable(
  d: OperationDTO | undefined,
  ops: readonly OperationDTO[],
): d is Extract<OperationDTO, { kind: 'chamfer' }> {
  if (d?.kind !== 'chamfer') return false
  const edge = ops.find((o) => o.id === d.edgeOf)
  if (d.stepdown !== undefined) return false
  if (edge?.kind === 'pocket' || edge?.kind === 'drilling') return true
  if (edge?.kind !== 'profile' || edge.side === 'on') return false
  return !(edge.side === 'inside' && edge.shape.kind === 'circle')
}

/**
 * DF601, EB2: the design operations of `op` its `rough` pass roughs (`bevelRoughable`), when all its
 * operations are chamfers (an edge break's group may hold others too: those are cut by the V-bit
 * alone); none otherwise.
 */
export function bevelRoughables(
  plan: Pick<PlanDTO, 'design'>,
  op: Pick<PlanOperationDTO, 'designOperationIds'>,
): Extract<OperationDTO, { kind: 'chamfer' }>[] {
  const design = plan.design.part.operations
  const ds = op.designOperationIds.map((id) => design.find((o) => o.id === id))
  if (ds.length === 0 || ds.some((d) => d?.kind !== 'chamfer')) return []
  return ds.filter((d) => bevelRoughable(d, design)) as Extract<OperationDTO, { kind: 'chamfer' }>[]
}

/** The operation kind a plan operation is evaluated as, from its DTO (an aid's: its cut). */
export function operationKindOf(
  plan: Pick<PlanDTO, 'design'>,
  op: PlanOperationDTO,
): OperationKind | undefined {
  if (op.aid !== undefined) return op.aid.kind === 'witnessMark' ? 'chamfer' : 'drilling'
  if (op.laser !== undefined) return op.laser.kind
  return plan.design.part.operations.find((o) => o.id === op.designOperationIds[0])?.kind
}

/**
 * The pass types an operation gets by default, in cutting order (proposal § Passes belong to
 * the setup, PW2's derivation): a pocket `clear` + `walls`, a profile `profile` + `walls` (an
 * owned roughing profile `clear` + `walls`), a facing `clear`, a drilling and a registration hole
 * `drill`, a chamfer `chamfer`, a Line `engrave`, a witness mark `mark` (`laserMark` with the laser
 * head). None when its design operation is missing.
 */
export function defaultPassTypes(
  plan: Pick<PlanDTO, 'design'>,
  op: PlanOperationDTO,
): readonly PassType[] {
  if (op.aid !== undefined)
    return isLaserMark(op) ? ['laserMark'] : op.aid.kind === 'witnessMark' ? ['mark'] : ['drill']
  if (op.laser !== undefined) return [op.laser.type]
  const d = plan.design.part.operations.find((o) => o.id === op.designOperationIds[0])
  switch (d?.kind) {
    case undefined:
      return []
    case 'facing':
      return ['clear']
    case 'pocket':
      // PW8 (HX-C): a hex recess is roughed by its main tool first, to size (stock 0 / 0)
      return d.featureRole === 'hex' ? ['rough', 'clear', 'walls'] : ['clear', 'walls']
    case 'profile':
      return d.roughing === true ? ['clear', 'walls'] : ['profile', 'walls']
    case 'drilling':
      return ['drill']
    case 'chamfer':
      return ['chamfer']
    case 'line':
      return ['engrave']
    case 'mark':
      // DF234 LZ7: the laser draws it, a line or a fill as its `fill` asks
      return [laserTypeOf(d)!]
    case 'surfaceFinish':
      return [FINISHES[d.finish.kind].pass]
  }
}

/**
 * The pass types an operation may get beside its defaults (PW6): a floor pass for a pocket and
 * a facing, added by the user (`plan.operation.update { passes: [{ type: 'floor' }] }`).
 */
export function optionalPassTypes(
  plan: Pick<PlanDTO, 'design' | 'snapshots'>,
  op: PlanOperationDTO,
): readonly PassType[] {
  if (op.aid !== undefined || op.laser !== undefined) return []
  const d = plan.design.part.operations.find((o) => o.id === op.designOperationIds[0])
  // FR2: a helical bore may take a walls pass, its lap (docs/modes/fits.md#bores-fr2)
  if (d?.kind === 'drilling') return boredByEndMill(plan, op) ? ['walls'] : []
  // DF234 LZ7: a mark has its one laser pass and nothing beside it
  if (d?.kind === 'mark') return []
  // DF1359: a surface finish its one pass
  if (d?.kind === 'surfaceFinish') return []
  // DF601: a chamfer may be roughed (BR-A); EB2: a plan operation of
  // several chamfers (an edge break's, a clone group) when one of them is
  if (d?.kind === 'chamfer') return bevelRoughables(plan, op).length > 0 ? ['rough'] : []
  const floors = d?.kind === 'facing' || (d?.kind === 'pocket' && d.roughing !== true)
  // DF280: a sloped floor takes the slope finish, not a floor pass or a decoration; slice 3: a
  // sloped pocket a roughing pass of its own tool too (stepping down the slope as the clearing)
  if (floors && d.slope !== undefined)
    return roughable(d) && d.featureRole !== 'hex' ? ['rough', 'slope'] : ['slope']
  const laser = laserTypeOf(d)
  return [
    // PW8: a roughing pass with its own tool (pockets, inside/outside profiles)
    ...(roughable(d) && d.featureRole !== 'hex' ? (['rough'] as const) : []),
    ...(hasSkinPass(plan, op) ? (['skin'] as const) : []),
    ...(floors ? (['floor'] as const) : []),
    // PW14: decorative finishes on a blind pocket's floor or a faced area
    ...(floors && !(d.kind === 'pocket' && d.through === true)
      ? DECOR_TYPES.filter((t) => t !== 'slope' && t !== 'brush')
      : []),
    // LZ6: the laser head's, on the surface or on the floor (docs/modes/laser-passes.md)
    ...(laser === undefined ? [] : [laser]),
  ]
}

/**
 * FR2: whether drilling `op` is bored by an end mill (its tool copy is not a drill): a helical
 * bore, which may take a walls pass (docs/modes/fits.md#bores-fr2). False without a tool.
 */
export function boredByEndMill(
  plan: Pick<PlanDTO, 'design' | 'snapshots'>,
  op: PlanOperationDTO,
): boolean {
  if (op.aid !== undefined || op.tool === undefined) return false
  const d = plan.design.part.operations.find((o) => o.id === op.designOperationIds[0])
  if (d?.kind !== 'drilling') return false
  const tool = plan.snapshots.find((x) => x.id === op.tool)
  // DF1294: nor is a V-bit's spot
  return tool?.kind === 'tool' && tool.values.type !== 'drill' && tool.values.type !== 'chamferMill'
}

/**
 * FR2: whether helical bore `op` takes its walls pass by itself: one of its holes has a written
 * tolerance on its diameter (symmetric too: the lap brings the wall to size).
 */
export function boreTakesWalls(
  plan: Pick<PlanDTO, 'design' | 'snapshots'>,
  op: PlanOperationDTO,
): boolean {
  if (!boredByEndMill(plan, op)) return false
  return op.designOperationIds.some((id) => {
    const d = plan.design.part.operations.find((o) => o.id === id)
    if (d?.kind !== 'drilling') return false
    const q = Quantity.fromDTO(d.diameter)
    return q.isOk() && writtenTolerance(q.unwrap()) !== undefined
  })
}

/** Every pass type an operation may have: its defaults, then its optional ones (PW6). */
export const passTypesOf = (
  plan: Pick<PlanDTO, 'design' | 'snapshots'>,
  op: PlanOperationDTO,
): readonly PassType[] => [...defaultPassTypes(plan, op), ...optionalPassTypes(plan, op)]

/** The id `base`, or `base-2`, `base-3`, … when taken; adds it to `taken`. */
export function uniquePassId(taken: Set<string>, base: string): string {
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
  taken.add(id)
  return id
}

/** A default pass of `type` for `op` (an aid's cutting pass in auto mode, DF192/DF222). */
export function defaultPass(op: PlanOperationDTO, type: PassType, taken: Set<string>): PassDTO {
  return {
    id: uniquePassId(taken, `${op.id}.${type}`),
    type,
    targets: [{ op: op.id }],
    enabled: true,
    params: {},
    ...(op.aid !== undefined && isCutType(type) && type !== 'laserMark'
      ? { feeds: { auto: true } }
      : {}),
  }
}

/** The default passes of `op` (ids unique among `taken`, which they join). */
export function defaultPasses(
  plan: Pick<PlanDTO, 'design'>,
  op: PlanOperationDTO,
  taken: Set<string>,
): PassDTO[] {
  return defaultPassTypes(plan, op).map((t) => {
    const pass = defaultPass(op, t, taken)
    return t === 'rough' ? { ...pass, params: roughDefaults(plan, op) } : pass
  })
}

/**
 * Whether design operation `d` takes a `rough` pass (PW8): a pocket (plain, a pattern's cells, a
 * hex recess) or an `inside`/`outside` profile of its own (R4), not itself a roughing operation.
 */
export function roughable(
  d: OperationDTO | undefined,
): d is Extract<OperationDTO, { kind: 'pocket' | 'profile' }> {
  if (d === undefined || (d.kind !== 'pocket' && d.kind !== 'profile') || d.roughing === true)
    return false
  // a Clones instance (role `<n>_<source id>`, DF122 R5) roughs as its source
  const instance = /^\d+_/.test(d.featureRole ?? '')
  if (d.kind === 'pocket')
    return (
      d.featureId === undefined || instance || d.featureRole === 'pocket' || d.featureRole === 'hex'
    )
  return d.kind === 'profile' && d.side !== 'on' && (d.featureId === undefined || instance)
}

/** A new `rough` pass's params: a hex recess's leaves nothing (HX-C, HX-D); else the defaults. */
export function roughDefaults(
  plan: Pick<PlanDTO, 'design'>,
  op: PlanOperationDTO,
): PassDTO['params'] {
  const d = plan.design.part.operations.find((o) => o.id === op.designOperationIds[0])
  if (d?.kind === 'chamfer') return { stockAxial: mmLength(BEVEL_LEAVE) }
  return d?.kind === 'pocket' && d.featureRole === 'hex'
    ? { stockRadial: mmLength(0), stockAxial: mmLength(0) }
    : {}
}

/**
 * The setup holding plan operation `id` (not as a tile copy); undefined when it is in none.
 * A tile copy's passes are its tile 1 operation's (docs/modes/tiling.md#model).
 */
export function passSetupOf(
  plan: Pick<PlanDTO, 'setups'>,
  op: Pick<PlanOperationDTO, 'id' | 'tileOf'>,
): SetupDTO | undefined {
  const id = op.tileOf ?? op.id
  return plan.setups.find((s) => s.operations.some((o) => o.id === id && o.tileOf === undefined))
}

/** The passes that target `op` (a tile copy: its tile 1 operation's), in machining order. */
export function operationPasses(
  plan: Pick<PlanDTO, 'setups'>,
  op: Pick<PlanOperationDTO, 'id' | 'tileOf'>,
): PassDTO[] {
  const id = op.tileOf ?? op.id
  return (passSetupOf(plan, op)?.passes ?? []).filter((p) => p.targets.some((t) => t.op === id))
}

/**
 * The passes `setup` cuts, each on this setup's own operations: its stored ones and, for its tile
 * copies, tile 1's with the copies as targets (a later tile stores none; docs/modes/tiling.md#ui).
 */
export function passesHere(plan: Pick<PlanDTO, 'setups'>, setup: SetupDTO): readonly PassDTO[] {
  const copyOf = new Map(
    setup.operations.flatMap((o) => (o.tileOf === undefined ? [] : [[o.tileOf, o.id] as const])),
  )
  if (copyOf.size === 0) return setup.passes
  const followed = plan.setups.flatMap((s) =>
    s.id === setup.id
      ? []
      : s.passes.flatMap((p) => {
          const targets = p.targets.flatMap((t) => {
            const op = copyOf.get(t.op)
            return op === undefined ? [] : [{ ...t, op }]
          })
          return targets.length === 0 ? [] : [{ ...p, targets }]
        }),
  )
  return [...followed, ...setup.passes]
}

/** `op`'s target entry in `pass`. */
export const targetOf = (pass: PassDTO, opId: string): PassTargetDTO | undefined =>
  pass.targets.find((t) => t.op === opId)

/**
 * The pass that cuts `op` (its first non-`walls` pass), if any; PW14: a machining-view decorative
 * operation's own pass.
 */
export function cutPassOf(
  plan: Pick<PlanDTO, 'setups'>,
  op: Pick<PlanOperationDTO, 'id' | 'tileOf' | 'laser'>,
): PassDTO | undefined {
  const passes = operationPasses(plan, op)
  return (
    passes.find((p) => isCutType(p.type)) ??
    (passes.length === 1 && (isDecorType(passes[0]!.type) || op.laser !== undefined)
      ? passes[0]
      : undefined)
  )
}

/** The operation's view of its passes (`OperationSettings`). */
export function settingsOf(
  plan: Pick<PlanDTO, 'setups' | 'design'>,
  op: PlanOperationDTO,
): OperationSettings {
  const id = op.tileOf ?? op.id
  const strategy: Record<string, unknown> = {}
  let cut: PassDTO | undefined
  let walls = false
  let floor = false
  const finishFeeds: Partial<Record<'walls' | 'floor', OverridesDTO>> = {}
  const finishPresets: Partial<Record<'walls' | 'floor', OverridesDTO>> = {}
  let decor: OperationSettings['decor']
  let slopeLeave: number | undefined
  let bevelRough: OperationSettings['bevelRough']
  const passes = operationPasses(plan, op)
  for (const p of passes) {
    // PW8: a roughing pass's values are its roughing operation's (passes/roughing.ts)
    // the skin pass's are `<op>_skin`'s (passes/skin.ts)
    if (p.type === 'rough' || p.type === 'skin') continue
    // LZ6: a laser pass's are resolved in the laser's lane (laser-marks.ts): no cut reads them
    if (isLaserWorkType(p.type)) continue
    // PW14: a decorative pass's are its own operation's; on that operation (its only pass) they
    // are its `decor` and the pass gives its feeds
    if (isDecorType(p.type)) {
      if (passes.length === 1) {
        decor = { type: p.type, params: { ...p.params, ...targetOf(p, id)?.overrides } }
        cut = p
      }
      continue
    }
    Object.assign(strategy, p.params, targetOf(p, id)?.overrides)
    if (isCutType(p.type)) cut ??= p
    else if (p.enabled && (p.type === 'walls' || p.type === 'floor')) {
      if (p.type === 'walls') walls = true
      else floor = true
      const entered = p.feeds?.overrides
      if (entered !== undefined && Object.keys(entered).length > 0) finishFeeds[p.type] = entered
      // PW12: a preset applied to it
      if (p.feeds?.preset !== undefined) finishPresets[p.type] = p.feeds.preset.values
    }
  }
  // DF280: the slope pass's stock to leave enters its sloped operation's clearing (in the
  // machining view the pass targets its own operation `<op>_slope`); slice 3: and its roughing
  // operation's (`<op>_rough`, which leaves its own floor stock on top)
  const owner = id.endsWith('_rough') ? id.slice(0, -'_rough'.length) : id
  const slope = (passSetupOf(plan, op)?.passes ?? []).find(
    (p) =>
      p.type === 'slope' &&
      p.enabled &&
      // DF1635: without a tool it cuts nothing, so the clearing leaves nothing for it (the machining
      // view's own operation has the tool)
      p.targets.some((t) => (t.op === owner && !lacksTool(p)) || t.op === `${owner}_slope`) &&
      !(passes.length === 1 && passes[0] === p),
  )
  if (slope !== undefined) {
    const dto = { ...slope.params, ...slope.targets[0]?.overrides }.stockAxial
    slopeLeave =
      dto === undefined
        ? SLOPE_LEAVE
        : Quantity.fromDTO(dto)
            .ok()
            .mapOr(SLOPE_LEAVE, (q) => q.canonical)
  }
  // DF601: in the machining view a roughed loop chamfer is cut twice: by `<op>_rough` (the
  // terraces, its chamfer pass carrying the stock to leave) and by itself after it
  const design = plan.design.part.operations.find((o) => o.id === op.designOperationIds[0])
  if (design?.kind === 'chamfer') {
    const roughId = id.endsWith('_rough') ? id : `${id}_rough`
    const pass = (passSetupOf(plan, op)?.passes ?? []).find(
      (p) => p.type === 'chamfer' && p.targets.some((t) => t.op === roughId),
    )
    if (
      pass !== undefined &&
      (id === roughId || passSetupOf(plan, op)?.operations.some((o) => o.id === roughId))
    )
      bevelRough = {
        role: id === roughId ? 'rough' : 'finish',
        leave:
          pass.params.stockAxial === undefined
            ? BEVEL_LEAVE
            : Quantity.fromDTO(pass.params.stockAxial)
                .ok()
                .mapOr(BEVEL_LEAVE, (q) => q.canonical),
      }
  }
  const f: PassFeedsDTO | undefined = cut?.feeds
  const finishes = defaultPassTypes(plan, op).includes('walls')
  return {
    strategy: strategy as StrategyDTO,
    overrides: f?.overrides ?? {},
    ...(f?.locked === undefined ? {} : { locked: f.locked }),
    ...(f?.presetName === undefined ? {} : { presetName: f.presetName }),
    // PW12: absent unless applied, so today's input hashes do not move
    ...(f?.preset === undefined ? {} : { preset: f.preset }),
    ...(f?.auto === undefined ? {} : { auto: f.auto }),
    // PW11: absent unless set, so today's input hashes do not move
    ...(f?.level === undefined ? {} : { level: f.level }),
    // AC3: absent unless set (input hashes unchanged)
    ...(f?.load === undefined ? {} : { load: f.load }),
    ...(finishes && !walls ? { wallsOff: true as const } : {}),
    // FR2: absent on every operation without one, so their input hashes do not move
    ...(walls && design?.kind === 'drilling' ? { boreWalls: true as const } : {}),
    // PW6: absent unless set, so the operations without them keep their input hashes
    ...(floor ? { floor: true as const } : {}),
    ...(Object.keys(finishFeeds).length > 0 ? { finishFeeds } : {}),
    ...(Object.keys(finishPresets).length > 0 ? { finishPresets } : {}),
    ...(decor === undefined ? {} : { decor }),
    ...(slopeLeave === undefined ? {} : { slopeLeave }),
    ...(bevelRough === undefined ? {} : { bevelRough }),
  }
}

/**
 * Clears the chosen preset of `op`'s cutting pass (a tool change, plan-v0.1.md § Commands) and,
 * PW12, the cutting presets applied to its passes (their values were scaled to the old tool; a
 * roughing pass keeps its own, it has its own tool).
 */
export function clearPreset(plan: Pick<PlanDTO, 'setups'>, op: PlanOperationDTO): void {
  const cut = cutPassOf(plan, op)
  if (cut?.feeds?.presetName !== undefined) {
    delete cut.feeds.presetName
    tidyFeeds(cut)
  }
  for (const p of operationPasses(plan, op)) {
    if (p.type === 'rough' || p.feeds?.preset === undefined) continue
    if ((p.type === 'skin' || p.type === 'floor') && p.tool !== undefined) continue
    delete p.feeds.preset
    tidyFeeds(p)
  }
}

/** Removes empty parts of a pass's feeds (an empty object is not stored). */
export function tidyFeeds(pass: PassDTO): void {
  const f = pass.feeds
  if (f === undefined) return
  if (f.overrides !== undefined && Object.keys(f.overrides).length === 0) delete f.overrides
  if (f.locked !== undefined && f.locked.length === 0) delete f.locked
  if (Object.keys(f).length === 0) delete pass.feeds
}

export const TYPE_RANK: Readonly<Record<PassType, number>> = {
  rough: -1,
  clear: 0,
  profile: 0,
  drill: 0,
  chamfer: 0,
  engrave: 0,
  mark: 0,
  walls: 1,
  floor: 2,
  // PW14: decorative finishes after the floor is finished
  texture: 3,
  raster: 3,
  crosshatch: 3,
  spiral: 3,
  radial: 3,
  perlee: 3,
  flute: 3,
  brush: 3,
  // DF280: the slope finish after the clearing and its walls
  slope: 3,
  // after every other pass of the setup (`orderedPasses`)
  skin: 4,
  laserMark: 5,
  laserLine: 5,
  laserFill: 5,
}

/**
 * Whether `passes` keep each operation's own order: its cutting pass before its `walls`, then its
 * `floor` (PW6), by their first target.
 */
export function passTypesInOrder(passes: readonly PassDTO[]): boolean {
  const rank = new Map<string, number>()
  for (const p of passes)
    for (const t of p.targets) {
      const r = TYPE_RANK[p.type]
      if ((rank.get(t.op) ?? -1) > r) return false
      rank.set(t.op, r)
    }
  return true
}

/** The passes by their operations' order, each operation's passes together (PW4's order). */
function byOperation(setup: SetupDTO): PassDTO[] {
  const at = new Map(setup.operations.map((o, i) => [o.id, i]))
  const first = (p: PassDTO) =>
    Math.min(...p.targets.map((t) => at.get(t.op) ?? Number.MAX_SAFE_INTEGER))
  return setup.passes
    .map((p, i) => ({ p, i, k: first(p), r: TYPE_RANK[p.type] }))
    .sort((a, b) => a.k - b.k || a.r - b.r || a.i - b.i)
    .map((x) => x.p)
}

/**
 * The passes in machining order (PW7: the order of `setup.passes` is the machining order, an
 * operation's passes may be apart). Each operation's first pass sits at the operation's place in
 * the operations' order; every later pass keeps its place after the pass it follows, so a pass
 * placed apart (`plan.setup.update { passOrder }`) stays apart while operations are added, moved
 * or removed, and a new pass added after its operation's last (`plan.operation.update`) stays
 * with it. When that would put a pass before its own operation's cutting pass (an operation moved
 * past one of its passes), the passes are regrouped by operation, as before PW7. The skin passes
 * come after all of them, whatever their place: no part may be loose while another pass cuts. The
 * laser's passes come last of all: one change to the laser and back per setup (DF234 LZ4).
 */
export function orderedPasses(setup: SetupDTO): PassDTO[] {
  const lasers = setup.passes.filter((p) => isLaserType(p.type))
  if (lasers.length > 0) {
    const others = setup.passes.filter((p) => !isLaserType(p.type))
    const at = new Map(setup.operations.map((o, i) => [o.id, i]))
    const place = (p: PassDTO) => at.get(p.targets[0]?.op ?? '') ?? Number.MAX_SAFE_INTEGER
    return [
      ...orderedPasses({ ...setup, passes: others }),
      ...lasers.sort((a, b) => place(a) - place(b)),
    ]
  }
  const skins = setup.passes.filter((p) => p.type === 'skin')
  if (skins.length > 0) {
    const others = setup.passes.filter((p) => p.type !== 'skin')
    return [...orderedPasses({ ...setup, passes: others }), ...skins]
  }
  const at = new Map(setup.operations.map((o, i) => [o.id, i]))
  const seen = new Set<string>()
  const keys: number[] = []
  setup.passes.forEach((p, i) => {
    const op = p.targets[0]?.op
    const first = op !== undefined && !seen.has(op)
    if (op !== undefined) seen.add(op)
    keys.push(
      first || i === 0
        ? (at.get(op ?? '') ?? Number.MAX_SAFE_INTEGER)
        : (keys[i - 1] ?? Number.MAX_SAFE_INTEGER),
    )
  })
  const sorted = setup.passes
    .map((p, i) => ({ p, i, k: keys[i]! }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.p)
  return passTypesInOrder(sorted) ? sorted : byOperation(setup)
}

/**
 * Where a pass added to operation `op` goes in `passes` (PW7): right after the operation's last
 * pass (its skin and laser passes, the setup's last, aside), else at the end.
 */
export function insertPass(passes: PassDTO[], pass: PassDTO, op: string): void {
  let last = -1
  passes.forEach((p, i) => {
    if (p.type !== 'skin' && !isLaserWorkType(p.type) && targetOf(p, op) !== undefined) last = i
  })
  if (last < 0) passes.push(pass)
  else passes.splice(last + 1, 0, pass)
}

/** A plain copy (works on Immer drafts, which `structuredClone` refuses). */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

const single = (p: PassDTO, t: PassTargetDTO): PassDTO => ({
  ...plain(p),
  targets: [plain(t)],
})

/** The passes `before` had for operation `id` (one target each); undefined when none. */
function earlierPasses(before: PlanDTO | undefined, id: string): PassDTO[] | undefined {
  if (before === undefined) return undefined
  const parked = (before.parked ?? []).find((p) => p.operation.id === id)
  if (parked?.passes !== undefined && parked.passes.length > 0) return plain(parked.passes)
  const out: PassDTO[] = []
  for (const s of before.setups)
    for (const p of s.passes) {
      const t = targetOf(p, id)
      if (t !== undefined) out.push(single(p, t))
    }
  return out.length > 0 ? out : undefined
}

/** Whether `before` had operation `id` in a setup (its passes, none included, are its choice). */
const knownIn = (before: PlanDTO | undefined, id: string): boolean =>
  before?.setups.some((s) => s.operations.some((o) => o.id === id && o.tileOf === undefined)) ===
  true

/** Adds `passes` to `setup`: one of the same id and type takes the target (a shared pass back). */
function addPasses(setup: SetupDTO, passes: readonly PassDTO[]): void {
  const taken = new Set(setup.passes.map((p) => p.id))
  for (const p of passes) {
    const same = setup.passes.find((q) => q.id === p.id && q.type === p.type)
    if (same !== undefined && p.targets.every((t) => targetOf(same, t.op) === undefined)) {
      same.targets.push(...p.targets)
      continue
    }
    setup.passes.push({ ...p, id: uniquePassId(taken, p.id) })
  }
}

/** A mark's laser pass as the type its `fill` now asks for; undefined when it is not one to switch. */
function markPassSwitch(
  plan: PlanDTO,
  p: PassDTO,
  byId: ReadonlyMap<string, PlanOperationDTO>,
): PassDTO | undefined {
  if (!isLaserWorkType(p.type) || p.targets.length !== 1) return undefined
  const o = byId.get(p.targets[0]!.op)
  const d = plan.design.part.operations.find((x) => x.id === o?.designOperationIds[0])
  if (d?.kind !== 'mark') return undefined
  const type = laserTypeOf(d)!
  if (type === p.type) return undefined
  const keys = new Set<string>(fieldsOf(type, 'mark'))
  const params = Object.fromEntries(Object.entries(p.params).filter(([k]) => keys.has(k)))
  const id = p.id.endsWith(`.${p.type}`) ? `${p.id.slice(0, -p.type.length)}${type}` : p.id
  return { ...p, id, type, params }
}

/**
 * DF1360: a surface finish whose kind changed in Design takes the new kind's pass afresh: nothing of
 * a brush's (tool, values, feeds) fits spots. Undefined when the pass is of its kind.
 * Doc: docs/modes/surface-finish.md#plan
 */
function finishPassSwitch(
  plan: PlanDTO,
  p: PassDTO,
  byId: ReadonlyMap<string, PlanOperationDTO>,
  taken: Set<string>,
): PassDTO | undefined {
  const o = p.targets.length === 1 ? byId.get(p.targets[0]!.op) : undefined
  const d = plan.design.part.operations.find((x) => x.id === o?.designOperationIds[0])
  if (o === undefined || d?.kind !== 'surfaceFinish') return undefined
  const type = FINISHES[d.finish.kind].pass
  return type === p.type ? undefined : defaultPass(o, type, taken)
}

/**
 * Keeps every setup's passes in step with its operations (after any change of a plan; `before`
 * is the plan before it): targets of operations no longer in the setup leave the pass (a pass
 * without targets is deleted) and follow their operation into its new setup or into its parked
 * entry; an operation without passes takes those it had before (back from parking, or its setup
 * rebuilt), else, when it is new, its default passes; tile copies take none (they follow tile 1).
 * Passes then follow the operations' order (`orderedPasses`). Mutates `plan`.
 */
export function syncPasses(plan: PlanDTO, before?: PlanDTO): void {
  const setupOf = new Map<string, number>()
  plan.setups.forEach((s, si) => {
    for (const o of s.operations) if (o.tileOf === undefined) setupOf.set(o.id, si)
  })
  const parked = new Map((plan.parked ?? []).map((p) => [p.operation.id, p]))
  const moved = new Map<string, PassDTO[]>()
  const toPark = new Map<string, PassDTO[]>()
  const push = (m: Map<string, PassDTO[]>, id: string, p: PassDTO) =>
    m.set(id, [...(m.get(id) ?? []), p])
  plan.setups.forEach((s, si) => {
    const keep: PassDTO[] = []
    for (const p of s.passes) {
      const own = p.targets.filter((t) => setupOf.get(t.op) === si)
      for (const t of p.targets) {
        if (setupOf.get(t.op) === si) continue
        if (setupOf.has(t.op)) push(moved, t.op, single(p, t))
        else if (parked.has(t.op)) push(toPark, t.op, single(p, t))
      }
      if (own.length === p.targets.length) keep.push(p)
      else if (own.length > 0) keep.push({ ...p, targets: own })
    }
    if (keep.length !== s.passes.length || keep.some((p, i) => p !== s.passes[i])) s.passes = keep
  })
  for (const [id, passes] of toPark) {
    const entry = parked.get(id)!
    entry.passes ??= passes
  }
  // PW8: an operation that no longer takes roughing (a profile turned `on`) leaves its rough pass,
  // one without a skin pass in the design its skin pass
  // DF234 LZ4: a mark whose head changed leaves the other head's pass and gets its own below;
  // LZ6: an operation that can't be drawn any more (a floor made sloped) its laser pass
  for (const s of plan.setups) {
    const byId = new Map(s.operations.map((o) => [o.id, o]))
    const keep = s.passes.flatMap((p) => {
      // DF234 LZ7: a mark whose `fill` changed keeps its pass as the other type, with the
      // values the new type has (docs/modes/design-mark.md#plan)
      const switched =
        markPassSwitch(plan, p, byId) ??
        finishPassSwitch(plan, p, byId, new Set(s.passes.map((x) => x.id)))
      if (switched !== undefined) return [switched]
      // FR2: a bore whose tool became a drill leaves its walls pass (a drill decides the size)
      if (
        p.type !== 'rough' &&
        p.type !== 'skin' &&
        p.type !== 'mark' &&
        p.type !== 'walls' &&
        !isLaserType(p.type)
      )
        return [p]
      const targets = p.targets.filter((t) => {
        const o = byId.get(t.op)
        return o !== undefined && passTypesOf(plan, o).includes(p.type)
      })
      return targets.length === 0
        ? []
        : [targets.length === p.targets.length ? p : { ...p, targets }]
    })
    if (keep.length !== s.passes.length || keep.some((p, i) => p !== s.passes[i])) s.passes = keep
  }
  const sameCut = sameCutOf(plan)
  for (const s of plan.setups) {
    // the laser marks end their setup (docs/modes/alignment.md#laser-witness-marks)
    const last = lasersLast(s.operations)
    if (last !== s.operations) s.operations = last
    // PW8: a shared pass is one tool run (a target whose tool changed leaves it)
    separateUnlike(s, sameCut)
    for (const [i, o] of s.operations.entries()) {
      if (o.tileOf !== undefined) continue
      if (s.passes.some((p) => targetOf(p, o.id) !== undefined)) continue
      const found = (moved.get(o.id) ?? earlierPasses(before, o.id))?.filter(
        (p) =>
          (p.type !== 'mark' && p.type !== 'laserMark') || passTypesOf(plan, o).includes(p.type),
      )
      if (found !== undefined && found.length === 0) {
        s.passes.push(...defaultPasses(plan, o, new Set(s.passes.map((p) => p.id))))
        continue
      }
      if (found !== undefined) addPasses(s, found)
      else if (!knownIn(before, o.id)) {
        let own = defaultPasses(plan, o, new Set(s.passes.map((p) => p.id)))
        // PW8 (HX-C): a hex recess's roughing joins the setup's roughing of hex recesses, so
        // the main tool roughs them all in one tool run before the corner tool
        const rough = own.find((p) => p.type === 'rough')
        const into = s.passes.find(
          (p) =>
            p.type === 'rough' &&
            p.enabled &&
            p.targets.every((t) => sameCut(t.op, o.id)) &&
            rough !== undefined &&
            joinTarget(rough, p, o.id) !== undefined,
        )
        if (rough !== undefined && into !== undefined) {
          into.targets.push(joinTarget(rough, into, o.id)!)
          own = own.filter((p) => p !== rough)
        }
        if (!shareDefault(s, own, s.operations[i - 1], o, sameCut)) s.passes.push(...own)
      }
    }
    addSkinPasses(plan, s, sameCut)
    addBoreWalls(plan, s, before)
    followFinishStepover(plan, s, before)
    cutUndrawn(s)
    const ordered = orderedPasses(s)
    if (ordered.some((p, i) => p !== s.passes[i])) s.passes = ordered
  }
}

/**
 * Every profile whose design asks for a skin pass has one: in the setup's first skin pass it may
 * share (one tool run for all the parts), else in one of its own. Mutates `setup`.
 */
function addSkinPasses(
  plan: PlanDTO,
  setup: SetupDTO,
  sameCut: (a: string, b: string) => boolean,
): void {
  for (const o of setup.operations) {
    if (o.tileOf !== undefined || !hasSkinPass(plan, o)) continue
    const skins = setup.passes.filter((p) => p.type === 'skin')
    if (skins.some((p) => targetOf(p, o.id) !== undefined)) continue
    const into = skins.find(
      (p) => p.enabled && (p.tool !== undefined || p.targets.every((t) => sameCut(t.op, o.id))),
    )
    if (into !== undefined) into.targets.push({ op: o.id })
    else setup.passes.push(defaultPass(o, 'skin', new Set(setup.passes.map((p) => p.id))))
  }
}

/**
 * FR2: a helical bore with a written tolerance on its diameter gets its walls pass when that is
 * new: the bore is new to the plan, or `before` it had no written tolerance or no end mill. A
 * walls pass removed by the user so stays removed. Mutates `setup`.
 * Doc: docs/modes/fits.md#bores-fr2
 */
function addBoreWalls(plan: PlanDTO, setup: SetupDTO, before: PlanDTO | undefined): void {
  for (const o of setup.operations) {
    if (o.tileOf !== undefined || !boreTakesWalls(plan, o)) continue
    if (setup.passes.some((p) => p.type === 'walls' && targetOf(p, o.id) !== undefined)) continue
    const was = before?.setups.flatMap((x) => x.operations).find((x) => x.id === o.id)
    if (before !== undefined && was !== undefined && boreTakesWalls(before, was)) continue
    setup.passes.push(defaultPass(o, 'walls', new Set(setup.passes.map((p) => p.id))))
  }
}

/**
 * DF988: the stepover a new metal facing's floor pass got with its tool (`addFacingFinishes`) is
 * the new tool's after a tool change; one the user entered stays. Mutates `setup`.
 * Doc: docs/modes/plan-v0.1.md#a-face-that-stays-df988
 */
function followFinishStepover(plan: PlanDTO, setup: SetupDTO, before: PlanDTO | undefined): void {
  if (before === undefined) return
  for (const o of setup.operations) {
    const was = before.setups.flatMap((x) => x.operations).find((x) => x.id === o.id)
    const had = before.setups
      .flatMap((x) => x.passes)
      .find((p) => p.type === 'floor' && targetOf(p, o.id) !== undefined)
    const pass = setup.passes.find((p) => p.type === 'floor' && targetOf(p, o.id) !== undefined)
    if (was === undefined || pass === undefined) continue
    // FP1: the floor pass's own tool, and a covering pattern: that has its own stepover
    const cover = isCoverPattern(pass.params.floorPattern)
    const covered = isCoverPattern(had?.params.floorPattern)
    const [from, to] = [had?.tool ?? was.tool, pass.tool ?? o.tool]
    if (from === to && cover === covered) continue
    const design = plan.design.part.operations.find((d) => d.id === o.designOperationIds[0])
    if (design?.kind !== 'facing') continue
    const { stepover: own, ...others } = pass.feeds?.overrides ?? {}
    const cut = setup.passes.find((p) => p.type === 'clear' && targetOf(p, o.id) !== undefined)
    // DF1002: a floor level One way by its own pattern, or (DF988's plans) by the clearing's
    const oneWay = pass.params.floorPattern === 'oneWay' || cut?.params.pattern === 'oneWay'
    if (own === undefined && !oneWay) continue
    const units = (own ?? setup.retractHeight).defaultUnit === 'in' ? 'inch' : 'mm'
    if (own?.source !== (covered ? undefined : toolFinishStepover(before, from, units)?.source))
      continue
    const stepover = cover ? undefined : toolFinishStepover(plan, to, units)
    pass.feeds = {
      ...pass.feeds,
      overrides: { ...others, ...(stepover === undefined ? {} : { stepover }) },
    }
    tidyFeeds(pass)
  }
}

/** LZ6: a cutting pass that is off without a laser pass in its place cuts again. Mutates `setup`. */
export function cutUndrawn(setup: Pick<SetupDTO, 'passes'>): void {
  const drawn = new Set(
    setup.passes
      .filter((p) => isLaserWorkType(p.type) && p.enabled)
      .flatMap((p) => p.targets.map((t) => t.op)),
  )
  for (const p of setup.passes)
    if (isCutType(p.type) && !p.enabled && p.targets.some((t) => !drawn.has(t.op))) p.enabled = true
}

/**
 * PW8's default sharing (proposal § Implementation (PW8)): a new operation whose only pass is
 * shareable joins the last pass of the operation right before it when they cut alike and the
 * pass is that operation's last (sharing then moves no cut: the program stays the same). Returns
 * whether it joined. Mutates `setup`.
 */
function shareDefault(
  setup: SetupDTO,
  own: readonly PassDTO[],
  prev: PlanOperationDTO | undefined,
  op: PlanOperationDTO,
  sameCut: (a: string, b: string) => boolean,
): boolean {
  const pass = own.length === 1 ? own[0]! : undefined
  if (pass === undefined || prev === undefined || op.aid !== undefined) return false
  if (!SHAREABLE[pass.type] || pass.type === 'rough' || !sameCut(prev.id, op.id)) return false
  const last = setup.passes.findLast((p) => targetOf(p, prev.id) !== undefined)
  if (last === undefined || last.type !== pass.type || !last.enabled) return false
  if (!last.targets.every((t) => sameCut(t.op, op.id))) return false
  const target = joinTarget(pass, last, op.id)
  if (target === undefined) return false
  last.targets.push(target)
  return true
}

/** A plan operation with its passes' values read flat (the inspector's view, PW0–PW4). */
export type FlatOperation = PlanOperationDTO & OperationSettings

/**
 * `op` with its settings (`settingsOf`) as the flat fields the inspector reads; a pocket or
 * profile without a walls pass shows a finishing allowance of 0 (none), as it is cut.
 */
export function flatOperation(
  plan: Pick<PlanDTO, 'setups' | 'design'>,
  op: PlanOperationDTO,
): FlatOperation {
  const s = settingsOf(plan, op)
  return {
    ...op,
    ...s,
    strategy: s.wallsOff ? { ...s.strategy, finishAllowance: mmLength(0) } : s.strategy,
  }
}

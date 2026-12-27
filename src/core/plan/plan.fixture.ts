// Test-only setup for plan commands: the design test part, a tool library and a machine.
// Not app code. Doc: docs/modes/plan-v0.1.md (Implementation (task 2.13))
import { expect } from 'vitest'
import type { AppError } from '../../shared/errors/app-error'
import type { ErrorCode } from '../../shared/errors/codes'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { Services } from '../commands/context'
import type { DocumentCommand } from '../commands/define'
import { applyDocPatches } from '../commands/history'
import { inProcessWorkers } from '../commands/jobs'
import { runCommand, uiSource } from '../commands/testing'
import { buildTestPart, designSetup, type DesignSetup } from '../design/design.fixture'
import {
  deg,
  feed,
  flatEndMillValues,
  len,
  libraryInput,
  machineValues,
  num,
  rpm,
} from '../library/library.fixture'
import { PLAN_COMMANDS } from './commands'
import type { PlanDTO } from './plan.dto'
import type { UnitSystem } from '../project/document'

const ui = uiSource()

/** 6 mm 2F carbide flat with an aluminum preset; long enough for the 20 mm profile. */
export const flat6 = () => {
  const { kind: _, ...v } = flatEndMillValues()
  return {
    ...v,
    name: 'Flat 6',
    fluteLength: len('25'),
    overallLength: len('60'),
    toolMaterial: 'carbide' as const,
  }
}
/** 4 mm flat without presets (helical boring of 6 mm holes). */
export const flat4 = () => ({
  ...flat6(),
  name: 'Flat 4',
  diameter: len('4'),
  presets: [],
})
/** 6 mm bull nose, RE 2 (the pocket's floor fillet). */
export const bull6 = () => ({
  ...flat6(),
  name: 'Bull 6',
  type: 'bullNoseEndMill' as const,
  cornerRadius: len('2'),
})
/** 6 mm 118° drill, no tool material (the calculator takes it as HSS). */
export const drill6 = () => ({
  name: 'Drill 6',
  type: 'drill' as const,
  diameter: len('6'),
  fluteLength: len('30'),
  overallLength: len('66'),
  fluteCount: num('2'),
  pointAngle: deg('118'),
  presets: [],
})
export const drillPreset = () => ({
  name: 'Alu drill',
  materialClass: 'aluminum' as const,
  spindleSpeed: rpm('3000'),
  feedRate: feed('150'),
  plungeRate: feed('150'),
})

export interface PlanSetup extends DesignSetup {
  /** Library item ids. */
  readonly tools: { flat6: string; flat4: string; bull6: string; drill6: string }
  readonly machineId: string
  plan(planId: string): PlanDTO
  /** Dispatch a plan query that must succeed; returns its value. */
  query(name: string, args: object): unknown
  create(args?: object): Promise<string>
  /** Move a plan through allowed transitions to `status`. */
  toStatus(planId: string, status: PlanDTO['status']): Promise<void>
  failWith(name: string, args: object, code: ErrorCode): Promise<AppError>
}

export async function planSetup(
  opts: { part?: boolean; services?: Partial<Services>; stock?: object; units?: UnitSystem } = {},
): Promise<PlanSetup> {
  const s = await designSetup({
    ...(opts.units === undefined ? {} : { units: opts.units }),
    ...(opts.services === undefined ? {} : { services: opts.services }),
    ...(opts.stock === undefined ? {} : { stock: opts.stock }),
  })
  if (opts.part !== false) await buildTestPart(s)
  const add = async (kind: string, values: object) =>
    ((await s.run(`library.${kind}.add`, { values: libraryInput(values) })) as { id: string }).id
  const tools = {
    flat6: await add('tool', flat6()),
    flat4: await add('tool', flat4()),
    bull6: await add('tool', bull6()),
    drill6: await add('tool', drill6()),
  }
  const { kind: _, ...m } = machineValues()
  const machineId = await add('machine', m)
  // nothing pending to start with: the auto tool choice ran (docs/architecture/apply.md)
  await s.run('project.apply', {})
  const query = (name: string, args: object) => expectOk(s.d.query(name, args, ui)).value
  const PATH: Record<PlanDTO['status'], PlanDTO['status'][]> = {
    draft: [],
    settledDesign: ['settledDesign'],
    finalized: ['settledDesign', 'finalized'],
    inUse: ['settledDesign', 'finalized', 'inUse'],
    archived: ['archived'],
  }
  return {
    ...s,
    tools,
    machineId,
    plan: (id) => {
      const p = s.d.doc.plans[id]
      expect(p, id).toBeDefined()
      return p!
    },
    query,
    create: async (args = {}) =>
      ((await s.run('plan.create', { partId: s.partId, ...args })) as { planId: string }).planId,
    toStatus: async (planId, status) => {
      for (const st of PATH[status]) await s.run('plan.status.set', { planId, status: st })
    },
    failWith: async (name, args, code) => expectErrCode(await s.d.dispatch(name, args, ui), code),
  }
}

/**
 * Gives the operations of the 6 mm drill a 4 mm end mill whose material is not set: the calculator has no
 * data for it, so their feeds stay unresolved until entered (a drill has data since UXP1).
 * Returns their plan operation ids.
 */
export async function drillingsWithoutFeeds(s: PlanSetup, planId: string): Promise<string[]> {
  const { toolMaterial: _, ...values } = flat4()
  const { id } = (await s.run('library.tool.add', {
    values: libraryInput({ ...values, name: 'Flat 4 unknown' }),
  })) as { id: string }
  const drill = s.plan(planId).snapshots.find((x) => x.libraryItemId === s.tools.drill6)?.id
  const ops = s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .filter((o) => drill !== undefined && o.tool === drill)
  for (const op of ops)
    await s.run('plan.tool.assign', { planId, planOperationId: op.id, toolLibraryItemId: id })
  return ops.map((o) => o.id)
}

/**
 * The test part's outline made small enough for Ø6 registration holes beside its slot (DF812): its
 * own leaves 2 mm of waste there. 9 mm on the flip axis; the corner spot [8, 8] is clear too.
 */
export const roomForHoles = (s: DesignSetup) =>
  s.run('design.profile.update', {
    partId: s.partId,
    operationId: s.part().operations.find((o) => o.kind === 'profile')!.id,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '70',
      width: '34',
      cornerRadius: '5',
    },
  })

export const opsOf = (p: PlanDTO) => p.setups[0]!.operations

/**
 * `plan.operation.update` args in the former flat form (`strategy`, `presetName`, `auto`,
 * `overrides`, `locks`) as PW4's `passes` entry for the cutting pass (one entry: the strategy keys
 * of the walls pass must go in their own entry; docs/plans/proposal-plan-workbench.md#implementation-pw4).
 */
/**
 * The reverse of `cutPassArgs` for asserting what a client sent: `passes` entries folded back to
 * `strategy` (params and overrides of every entry) and the feeds keys.
 */
export function flatPassArgs(args: unknown): Record<string, unknown> {
  const { passes, ...rest } = args as { passes?: Record<string, Record<string, unknown>>[] }
  if (passes === undefined) return rest
  const strategy: Record<string, unknown> = {}
  const out: Record<string, unknown> = { ...rest }
  for (const p of passes) {
    Object.assign(strategy, p['params'], p['override'])
    Object.assign(out, p['feeds'])
  }
  return Object.keys(strategy).length === 0 ? out : { ...out, strategy }
}

export function cutPassArgs(args: object): object {
  const { strategy, auto, presetName, overrides, locks, ...rest } = args as Record<string, unknown>
  const feeds = Object.fromEntries(
    Object.entries({ auto, presetName, overrides, locks }).filter(([, v]) => v !== undefined),
  )
  const entry = {
    ...(strategy === undefined ? {} : { params: strategy }),
    ...(Object.keys(feeds).length === 0 ? {} : { feeds }),
  }
  return Object.keys(entry).length === 0 ? rest : { ...rest, passes: [entry] }
}
export const designIds = (p: PlanDTO) => opsOf(p).map((o) => o.designOperationIds.join('+'))
export const src = (q: unknown) => (q as { source: string }).source

export interface Stale {
  partRemoved: boolean
  partChanged: string[]
  rebuildBlocked: string | null
  rebuildBlockedFields: string[]
  operations: {
    operationId: string
    changedInDesign: boolean
    removedFromDesign: boolean
    disabledInDesign: boolean
    editedInPlan: boolean
    designToolChanged: boolean
  }[]
  libraryCopies: {
    snapshotId: string
    kind: string
    status: string
    blocked: string | null
    blockedFields: string[]
  }[]
}
export const stale = (s: PlanSetup, planId: string) =>
  s.query('plan.stale.list', { planId }) as Stale

/**
 * Patch laws of a document command run without a dispatcher, with the setup's library and the
 * app's document hooks (none since P2): apply(next, inverse) ≡ before and apply(before, patches) ≡ next.
 */
export function expectPatchLaw(s: PlanSetup, def: DocumentCommand, args: object): void {
  const before = s.d.doc
  const r = runCommand(
    before,
    def,
    args,
    { services: { workers: inProcessWorkers, library: s.library } },
    [],
  )
  expect(r.result.isOk(), `${def.name} failed`).toBe(true)
  expect(expectOk(applyDocPatches(r.next, r.inversePatches)), `inverse of ${def.name}`).toEqual(
    before,
  )
  expect(expectOk(applyDocPatches(before, r.patches)), `patches of ${def.name}`).toEqual(r.next)
}

/** Runs a plan command; patch laws hold, undo restores the document before and redo the one after. */
export async function expectUndoRedo(s: PlanSetup, name: string, args: object): Promise<unknown> {
  const def = PLAN_COMMANDS.find((c) => c.name === name) as DocumentCommand
  // an applyFirst command applies pending changes in its own entry first: do that beforehand
  const f = def.applyFirst as boolean | ((a: object) => boolean) | undefined
  if (typeof f === 'function' ? f(args) : f === true) await s.run('project.apply', {})
  const before = s.d.doc
  expectPatchLaw(s, def, args)
  const value = await s.run(name, args)
  const after = s.d.doc
  await s.undo()
  expect(s.d.doc, `undo of ${name}`).toEqual(before)
  await s.redo()
  expect(s.d.doc, `redo of ${name}`).toEqual(after)
  return value
}

/**
 * PW8: roughing as a `rough` pass on plan operations `ops` (the first's pass, the others
 * joining it), its tool the auto choice, or, where no larger one fits (UXP5), the operation's own
 * end mill as a user may choose it; `margins` as Design's former `roughing` arg (true, or
 * `{ wall, floor }`: the pass's stock to leave). Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
export async function addRoughPass(
  s: Pick<PlanSetup, 'run' | 'plan'>,
  planId: string,
  ops: readonly string[],
  margins: true | { wall?: string; floor?: string } = true,
): Promise<string> {
  const params =
    margins === true
      ? {}
      : {
          ...(margins.wall === undefined ? {} : { stockRadial: margins.wall }),
          ...(margins.floor === undefined ? {} : { stockAxial: margins.floor }),
        }
  const entry = { type: 'rough', ...(Object.keys(params).length > 0 ? { params } : {}) }
  const passOf = (op: string) =>
    s
      .plan(planId)
      .setups.flatMap((x) => x.passes)
      .find((p) => p.type === 'rough' && p.targets.some((t) => t.op === op))
  for (const op of ops)
    if (passOf(op) === undefined)
      await s.run('plan.operation.update', { planId, planOperationId: op, passes: [entry] })
  const id = passOf(ops[0]!)!.id
  // UXP9: no larger tool fits: the first operation's own end mill, on every pass alike so they join
  const own = s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.id === ops[0])?.tool
  const copy = s.plan(planId).snapshots.find((x) => x.id === own)
  if (copy?.kind === 'tool' && copy.values.type.endsWith('EndMill'))
    for (const op of ops) {
      const pass = passOf(op)!
      if (pass.tool === undefined)
        await s.run('plan.operation.update', {
          planId,
          planOperationId: op,
          passes: [{ id: pass.id, tool: copy.libraryItemId }],
        })
    }
  for (const op of ops.slice(1))
    if (passOf(op)!.id !== id)
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op,
        passes: [{ id: passOf(op)!.id, join: id }],
      })
  return id
}

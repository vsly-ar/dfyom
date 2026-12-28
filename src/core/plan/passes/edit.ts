/**
 * Pass edits of `plan.operation.update { passes }` (Plan workbench PW4): each entry addresses a
 * pass of the operation (by id, or by type) and changes it: `params` (pass-wide), `override`
 * (this operation's target only), `enabled`, `separate` (its own pass again), `join` (share
 * another pass of the setup) or `remove`. The feeds of an entry are applied by the command, which
 * needs the evaluation for locks. Pure: works on a copy of the setup's passes.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw4
 */
import { z } from 'zod'
import type { Issue } from '../../../shared/errors/app-error'
import { collect, Err, fail, Ok, type AppResult } from '../../../shared/result'
import type { OperationKind } from '../../design/part.dto'
import type { UnitSystem } from '../../project/document'
import { FEEDS_LEVELS } from '../../library/machine.dto'
import { FEED_FIELDS, type FeedField, type PassDTO, type PlanOperationDTO } from '../plan.dto'
import { applyStrategyArgs, StrategyArgSchema, type StrategyArgs } from '../strategy'
import {
  fieldsOf,
  FINISH_FEED_FIELDS,
  isCutType,
  ownsTool,
  OVERRIDABLE,
  SHAREABLE,
  type StrategyKey,
} from './fields'
import { laserReplacesCut } from './laser'
import { isLaserWorkType, PASS_TYPES, type PassType } from './model'
import {
  cutUndrawn,
  defaultPass,
  insertPass,
  operationPasses,
  passTypesOf,
  targetOf,
  uniquePassId,
} from './persisted'
import type { PlanDTO } from '../plan.dto'
import { joinTarget, orderIssue, splitsMore } from './share'
import { QuantityArg } from '../../quantity/reply'

const Src = QuantityArg
const Values = z
  // `marginSides` comes back from a read as a list
  .record(z.string(), z.union([Src, z.array(z.string()).transform((l) => l.join(','))]).nullable())
  .describe('Per pass type keys (plan_pass_types); null resets to default')

/** The feeds inputs of a cutting pass, as `plan.operation.update` took them before PW4. */
export const PassFeedsArgSchema = z
  .object({
    level: z.enum(FEEDS_LEVELS).nullable().optional().describe("null = machine's"),
    load: z.number().min(25).max(120).nullable().optional().describe('% (levels at 60/80/100/120)'),
    presetName: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe('Tool preset (leaves auto mode, clears locks); null = default'),
    auto: z
      .boolean()
      .optional()
      .describe('true: calculator feeds (clears presetName); false: default (clears locks)'),
    // PW12: a cutting preset (library_cuttingPreset_list or a built-in, ranked in plan_operation_feeds_get)
    preset: z
      .string()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .describe('Cutting preset id; null removes'),
    overrides: z
      .object(
        Object.fromEntries(FEED_FIELDS.map((f) => [f, Src.nullable().optional()])) as Record<
          FeedField,
          z.ZodOptional<z.ZodNullable<typeof Src>>
        >,
      )
      .optional()
      .describe('Values as entered; null removes one (and its lock)'),
    locks: z
      .object(
        Object.fromEntries(FEED_FIELDS.map((f) => [f, z.boolean().optional()])) as Record<
          FeedField,
          z.ZodOptional<z.ZodBoolean>
        >,
      )
      .optional()
      .describe(
        'Auto mode only: true locks (others recommended around it; pins shown value if none entered), false unlocks',
      ),
  })
  .describe('Pass feeds (walls/floor: overrides only)')
export type PassFeedsArgs = z.output<typeof PassFeedsArgSchema>

export const PassArgSchema = z.object({
  id: z.string().min(1).max(200).optional().describe('Pass id (plan_get setups[].passes)'),
  type: z.enum(PASS_TYPES).optional().describe('Names it without id; neither: its cutting pass'),
  enabled: z.boolean().optional(),
  params: Values.optional(),
  override: Values.nullable()
    .optional()
    .describe('This operation only, on a shared pass; null clears'),
  feeds: PassFeedsArgSchema.optional(),
  separate: z.literal(true).optional().describe('Own pass for this operation'),
  join: z.string().min(1).max(200).optional().describe('Share this pass id instead'),
  remove: z.literal(true).optional().describe('Not the cutting or skin pass'),
  tool: z
    .string()
    .min(1)
    .max(200)
    .nullable()
    .optional()
    .describe('Rough/decorative/skin: library tool id; null = auto (skin: the profile’s)'),
  stickout: Src.nullable().optional().describe('That tool’s; null = auto'),
  cut: z.boolean().optional().describe('Already cut: gone from program and stock'),
})
export type PassArg = z.output<typeof PassArgSchema>

/** A feeds edit to apply: the pass it addresses (in the edited passes) and the arg's index. */
export interface FeedsEdit {
  readonly index: number
  readonly passId: string
  readonly feeds: PassFeedsArgs
}

export interface PassEdits {
  readonly passes: PassDTO[]
  readonly feeds: readonly FeedsEdit[]
  /** Arg index per strategy key edited (for issue paths of the later strategy checks). */
  readonly keys: ReadonlyMap<string, number>
}

const refused = (where: string, message: string, issues: Issue[]): AppResult<never> =>
  fail('plan.pass', message, { issues, where })

const prefixed = (i: number, part: string, strategyPath: readonly (string | number)[]) => [
  'passes',
  i,
  part,
  ...strategyPath.slice(1),
]

/**
 * Applies `args` to a copy of `passes` (the passes of the operation's setup) for operation `op`
 * of `kind`. Refusals: `plan.pass` (an unknown pass, a pass type the operation doesn't have, a
 * cutting pass removed or switched off, a join across setups or of different operations, a walls
 * pass's own feeds); `input.malformed` for values (the strategy rules).
 *
 * LZ6: a laser pass that can only replace the cut (`laserReplacesCut`) switches the cutting pass
 * off, and the cutting pass switched on again switches it off; a cutting pass may be off only
 * while a laser pass is on (docs/modes/laser-passes.md#instead-of-the-cut).
 */
export function editPasses(
  plan: Pick<PlanDTO, 'design' | 'setups' | 'snapshots'>,
  op: PlanOperationDTO,
  kind: OperationKind,
  passes: readonly PassDTO[],
  args: readonly PassArg[],
  units: UnitSystem,
  sameCut: (other: string) => boolean,
  where: string,
  deps?: ReadonlyMap<string, Iterable<string>>,
  beside?: ReadonlyMap<string, Iterable<string>>,
): AppResult<PassEdits> {
  const work: PassDTO[] = JSON.parse(JSON.stringify(passes)) as PassDTO[]
  const id = op.tileOf ?? op.id
  const taken = new Set(work.map((p) => p.id))
  const feeds: FeedsEdit[] = []
  const keys = new Map<string, number>()
  let joinedAt: number | undefined
  // PW6: the defaults and the optional types (a pocket's or facing's floor pass)
  const defaults = passTypesOf(plan, op)
  const own = (p: PassDTO) => targetOf(p, id) !== undefined
  const design = plan.design.part.operations.find((o) => o.id === op.designOperationIds[0])
  // DF234 LZ7, DF1359: a mark and a surface finish are made by their one pass, which stays
  const onePass = design?.kind === 'mark' || design?.kind === 'surfaceFinish'
  const replaces = (p: PassDTO) => isLaserWorkType(p.type) && laserReplacesCut(p.type, design)
  const drawing = () => work.find((p) => isLaserWorkType(p.type) && p.enabled && own(p))
  /** Its cutting pass as its own one: a shared one is off for this operation only. */
  const ownCut = (): PassDTO | undefined => {
    const cut = work.find((p) => isCutType(p.type) && own(p))
    if (cut === undefined || cut.targets.length === 1) return cut
    const t = targetOf(cut, id)!
    dropTarget(cut)
    const alone: PassDTO = {
      ...(JSON.parse(JSON.stringify(cut)) as PassDTO),
      id: uniquePassId(taken, `${id}.${cut.type}`),
      targets: [{ op: id }],
      params: { ...cut.params, ...t.overrides },
    }
    insertPass(work, alone, id)
    return alone
  }
  let cutOff: number | undefined
  const dropTarget = (p: PassDTO) => {
    p.targets = p.targets.filter((t) => t.op !== id)
    if (p.targets.length === 0) work.splice(work.indexOf(p), 1)
  }
  for (const [i, a] of args.entries()) {
    let pass: PassDTO | undefined
    let added = false
    if (a.id !== undefined) {
      pass = work.find((p) => p.id === a.id && own(p))
      if (pass === undefined || (a.type !== undefined && pass.type !== a.type))
        return refused(where, `the operation has no pass "${a.id}"`, [
          { path: ['passes', i, 'id'], rule: 'unknownPass', message: 'not a pass of it' },
        ])
    } else if (a.type !== undefined) {
      const type: PassType = a.type
      pass = work.find((p) => p.type === type && own(p))
      if (pass === undefined) {
        // DF1359: spots are an operation of their own now; a pass a plan has stays
        // (docs/modes/surface-finish.md#perlée-on-a-facing-or-pocket)
        if ((type === 'perlee' || type === 'brush') && a.remove !== true)
          return refused(where, 'a finish is added in the design (design.surfaceFinish.add)', [
            {
              path: ['passes', i, 'type'],
              rule: 'notForOperation',
              message: 'add a surface finish on this face in the design instead',
            },
          ])
        if (!defaults.includes(type) || a.remove === true)
          return refused(where, `the operation has no ${type} pass`, [
            {
              path: ['passes', i, 'type'],
              rule: 'notForOperation',
              message: `a ${type} pass doesn't cut this operation`,
            },
          ])
        pass = defaultPass({ ...op, id }, type, taken)
        added = true
        insertPass(work, pass, id)
      }
    } else {
      // neither: the operation's cutting pass (DF234 LZ7: a mark's laser pass)
      pass = work.find((p) => (onePass || isCutType(p.type)) && own(p))
      if (pass === undefined)
        return refused(where, 'no pass cuts the operation', [
          { path: ['passes', i], rule: 'noCutPass', message: 'name the pass by id or type' },
        ])
    }
    const p = pass
    const cut = isCutType(p.type)
    if (a.remove === true) {
      if (cut) return lastCut(where, i, 'remove')
      if (onePass) return lastCut(where, i, 'remove')
      if (p.type === 'skin')
        return refused(where, 'a skin pass comes with the profile: switch it off instead', [
          {
            path: ['passes', i, 'remove'],
            rule: 'skinPass',
            message: 'enabled: false leaves the skin; the profile’s skin sets whether there is one',
          },
        ])
      dropTarget(p)
      continue
    }
    // it stays on: the operation switches off
    if (a.enabled === false && onePass) return lastCut(where, i, 'enabled')
    if (a.enabled === false && cut) cutOff = i
    let at = a.enabled === false && cut ? ownCut()! : p
    if (a.separate === true && at.targets.length > 1) {
      const t = targetOf(p, id)!
      dropTarget(p)
      at = {
        ...JSON.parse(JSON.stringify(p)),
        id: uniquePassId(taken, `${id}.${p.type}`),
        targets: [{ op: id, ...(t.zRef === undefined ? {} : { zRef: t.zRef }) }],
        params: { ...p.params, ...t.overrides },
      }
      insertPass(work, at, id)
    }
    if (a.join !== undefined) {
      const other = work.find((q) => q.id === a.join)
      const why =
        other === undefined
          ? plan.setups.some((s) => s.passes.some((q) => q.id === a.join))
            ? 'targetOtherSetup'
            : 'unknownPass'
          : other.type !== at.type
            ? 'otherType'
            : !SHAREABLE[at.type]
              ? 'notShareable'
              : op.aid !== undefined
                ? 'aid'
                : !other.targets.every((t) => t.op === id || sameCut(t.op))
                  ? 'otherCut'
                  : other !== at && joinTarget(at, other, id) === undefined
                    ? 'otherParams'
                    : undefined
      if (why !== undefined)
        return refused(where, `can't join pass "${a.join}"`, [
          {
            path: ['passes', i, 'join'],
            rule: why,
            message:
              why === 'targetOtherSetup'
                ? 'a pass cuts operations of one setup'
                : why === 'unknownPass'
                  ? 'no such pass'
                  : why === 'otherCut'
                    ? 'only operations of the same kind with the same tool share a pass'
                    : why === 'otherParams'
                      ? 'a pass-wide value or the feeds differ: set them alike first'
                      : why === 'notShareable'
                        ? `a ${at.type} pass is an operation's own`
                        : why === 'aid'
                          ? "an aid's pass is its own"
                          : `not a ${at.type} pass`,
          },
        ])
      if (other !== at) {
        // PW8: the operation's own values where they differ, as its overrides
        const target = joinTarget(at, other!, id)!
        dropTarget(at)
        other!.targets.push(target)
        at = other!
        joinedAt = i
      }
    }
    if (a.enabled !== undefined) at.enabled = a.enabled
    if (replaces(at) && at.enabled && (added || a.enabled === true)) {
      const milled = ownCut()
      if (milled !== undefined) milled.enabled = false
    }
    if (cut && a.enabled === true)
      for (const q of work) if (own(q) && replaces(q)) q.enabled = false
    const fields = fieldsOf(at.type, kind)
    const values = (
      part: 'params' | 'override',
      raw: Readonly<Record<string, string | null>>,
      allowed: readonly string[],
      current: PassDTO['params'],
    ): AppResult<PassDTO['params']> => {
      const parsed = StrategyArgSchema.strict().safeParse(raw)
      if (!parsed.success)
        return fail('input.malformed', `invalid ${part} of a ${at.type} pass`, {
          issues: parsed.error.issues.map((x) => ({
            path: ['passes', i, part, ...x.path.map((k) => (typeof k === 'symbol' ? '' : k))],
            rule: x.code === 'unrecognized_keys' ? 'unknownKey' : 'invalid',
            message: x.message,
          })),
          where,
        })
      const off = Object.keys(raw).filter((k) => !allowed.includes(k))
      if (off.length > 0)
        return fail('input.malformed', `not ${part} of a ${at.type} pass of a ${kind}`, {
          issues: off.map((k) => ({
            path: ['passes', i, part, k],
            // a key no pass type of the kind takes is the kind's refusal, as before PW4
            rule:
              part === 'override'
                ? 'notOverridable'
                : PASS_TYPES.some((t) => fieldsOf(t, kind).includes(k as StrategyKey))
                  ? 'notForPass'
                  : 'notForKind',
            message:
              part === 'override'
                ? `${k} is pass-wide on a ${at.type} pass: separate the pass for its own value`
                : // FR1: the drill decides a drilled hole's size (docs/modes/fits.md)
                  k === 'sizeAdjustment' && kind === 'drilling'
                  ? 'the drill decides a drilled hole’s size: bore it with an end mill (a circle pocket) to adjust it'
                  : PASS_TYPES.some((t) => fieldsOf(t, kind).includes(k as StrategyKey))
                    ? `not a ${at.type} pass parameter of a ${kind} (plan_pass_types)`
                    : `not a parameter of a ${kind}`,
          })),
          where,
        })
      for (const k of Object.keys(raw)) if (!keys.has(k)) keys.set(k, i)
      return applyStrategyArgs(kind, current, parsed.data as StrategyArgs, units).mapErr((e) =>
        e.mapIssues((x) => ({ ...x, path: prefixed(i, part, x.path) })).withContext(where),
      )
    }
    const results: AppResult<unknown>[] = []
    if (a.params !== undefined) {
      const r = values('params', a.params, fields, at.params)
      results.push(r)
      const was = at.params.spotMotion ?? 'swirl'
      r.map((v) => (at.params = v))
      // DF1359: a swirl's depth and pitch are none for a touch spot, nor the other way round
      if ((at.params.spotMotion ?? 'swirl') !== was) {
        const { params } = at
        for (const k of ['depthMax', 'spot', 'pitch'] as const)
          if (a.params[k] === undefined) delete params[k]
      }
    }
    if (a.override === null) {
      const t = targetOf(at, id)!
      delete t.overrides
    } else if (a.override !== undefined) {
      const t = targetOf(at, id)!
      const allowed = OVERRIDABLE[at.type].filter((k) => fields.includes(k))
      const r = values('override', a.override, allowed, t.overrides ?? {})
      results.push(r)
      r.map((v) => {
        if (Object.keys(v).length === 0) delete t.overrides
        else t.overrides = v
      })
    }
    const all = collect(results)
    if (all.isErr()) return Err(all.unwrapErr())
    if (a.feeds !== undefined && isLaserWorkType(at.type))
      return refused(where, 'a laser pass has no feeds of a tool', [
        {
          path: ['passes', i, 'feeds'],
          rule: 'noFeeds',
          message: 'set its power, speed and passes (params)',
        },
      ])
    if (a.feeds !== undefined) {
      // PW6: a finishing pass takes entered values for its own fields; its preset, auto mode
      // and locks are its cutting pass's
      // PW14: a decorative pass's feeds are its own tool's, as a cutting pass's; DF280 slice 3:
      // a roughing pass's too (it threw: no finishing feed fields of its own)
      if (!cut && !ownsTool(at.type)) {
        // PW12: a cutting preset applies to it too (its own values)
        const { overrides, preset: _preset, ...rest } = a.feeds
        const own = FINISH_FEED_FIELDS[at.type as 'walls' | 'floor']
        const off = [
          ...Object.keys(rest).filter((k) => rest[k as keyof typeof rest] !== undefined),
          ...Object.keys(overrides ?? {}).filter((k) => !own.includes(k as FeedField)),
        ]
        if (off.length > 0)
          return refused(where, `a ${at.type} pass takes its cutting pass's other feeds`, [
            ...off.map((k) => ({
              path: ['passes', i, 'feeds', ...(k in rest ? [k] : ['overrides', k])],
              rule: 'noFeeds',
              message: `set on the cutting pass; a ${at.type} pass enters ${own.join(', ')}`,
            })),
          ])
      }
      feeds.push({ index: i, passId: at.id, feeds: a.feeds })
    }
  }
  // LZ6: off only while the laser draws instead; with its laser pass gone it cuts again
  if (cutOff !== undefined && drawing() === undefined) return lastCut(where, cutOff, 'enabled')
  cutUndrawn({ passes: work })
  // PW8: the join keeps the order rules (each operation's passes' order, its dependencies)
  if (joinedAt !== undefined) {
    const splits = splitsMore(passes, work, beside)
    const issue = orderIssue(work, deps) ?? (splits ? 'dependency' : undefined)
    if (issue !== undefined)
      return refused(where, `can't join pass "${args[joinedAt]!.join}" there`, [
        {
          path: ['passes', joinedAt, 'join'],
          rule: issue,
          message:
            issue === 'wallsBeforeCut'
              ? "the shared pass comes after the operation's walls or floor"
              : splits
                ? 'the shared pass comes before the pocket its slope falls into is whole'
                : 'the shared pass comes before an operation it starts from is cut',
        },
      ])
  }
  return Ok({ passes: work, feeds, keys })
}

function lastCut(where: string, i: number, field: 'remove' | 'enabled'): AppResult<never> {
  return refused(where, 'an operation keeps its cutting pass: switch the operation off instead', [
    {
      path: ['passes', i, field],
      rule: 'lastCut',
      message: 'switch the operation off in this plan instead (plan_update disabled)',
    },
  ])
}

/** The inspector's flat edit of an operation (its view before PW4: one strategy, one feeds). */
export interface FlatEdit {
  readonly strategy?: Readonly<Record<string, string | null | undefined>>
  readonly presetName?: string | null
  readonly auto?: boolean
  readonly overrides?: PassFeedsArgs['overrides']
  readonly locks?: PassFeedsArgs['locks']
  /** PW11: the cutting pass's feeds level; null = the machine's. */
  readonly level?: PassFeedsArgs['level']
  /** AC3: the cutting pass's load (%); null = the level's stop. */
  readonly load?: PassFeedsArgs['load']
  /** PW12: a cutting preset for the cutting pass; null removes it. */
  readonly preset?: PassFeedsArgs['preset']
}

type Entry = { id?: string; type?: PassType } & {
  params?: Record<string, string | null>
  override?: Record<string, string | null>
  feeds?: PassFeedsArgs
}

/**
 * The `passes` edits of a flat edit (the inspector, PW0–PW4 invisible): feeds go to the cutting
 * pass, each strategy key to the pass that owns it in the operation (its target override on a
 * shared pass where the key may be overridden, else the pass's params; PW8: never a Roughing
 * pass, edited by id); a finishing key of an operation without a walls pass brings it back.
 */
export function passArgsFor(
  plan: Pick<PlanDTO, 'design' | 'setups' | 'snapshots'>,
  op: PlanOperationDTO,
  kind: OperationKind,
  edit: FlatEdit,
): PassArg[] {
  const id = op.tileOf ?? op.id
  const passes = operationPasses(plan, op)
  const types = passTypesOf(plan, op)
  const out = new Map<string, Entry>()
  const entry = (p: PassDTO | PassType): Entry => {
    const key = typeof p === 'string' ? `type:${p}` : p.id
    let e = out.get(key)
    if (e === undefined) {
      e = typeof p === 'string' ? { type: p } : { id: p.id }
      out.set(key, e)
    }
    return e
  }
  for (const [k, v] of Object.entries(edit.strategy ?? {})) {
    if (v === undefined) continue
    const key = k as StrategyKey
    // PW8: never a Roughing pass (it shares the clearing keys; its own fields edit it by id)
    const type = types.find(
      (t) => t !== 'rough' && !isLaserWorkType(t) && fieldsOf(t, kind).includes(key),
    )
    if (type === undefined) continue
    const p = passes.find((x) => x.type === type)
    if (p !== undefined && p.targets.length > 1 && OVERRIDABLE[type].includes(key)) {
      if (v === null && targetOf(p, id)?.overrides?.[key] === undefined) continue
      const e = entry(p)
      e.override = { ...e.override, [k]: v }
    } else {
      const e = entry(p ?? type)
      e.params = { ...e.params, [k]: v }
    }
  }
  const feeds: PassFeedsArgs = {
    ...(edit.presetName === undefined ? {} : { presetName: edit.presetName }),
    ...(edit.auto === undefined ? {} : { auto: edit.auto }),
    ...(edit.overrides === undefined ? {} : { overrides: edit.overrides }),
    ...(edit.locks === undefined ? {} : { locks: edit.locks }),
    ...(edit.level === undefined ? {} : { level: edit.level }),
    ...(edit.load === undefined ? {} : { load: edit.load }),
    ...(edit.preset === undefined ? {} : { preset: edit.preset }),
  }
  if (Object.keys(feeds).length > 0) {
    const at = passes.find((p) => isCutType(p.type)) ?? types.find(isCutType)
    if (at !== undefined) entry(at).feeds = feeds
  }
  return [...out.values()] as PassArg[]
}

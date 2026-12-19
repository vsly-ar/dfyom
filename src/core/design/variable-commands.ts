/**
 * Project variables (FR7): `project.variable.set` adds, changes, renames and deletes one in one
 * undo step, recalculating every field that uses it; `project.variable.list` lists them with their
 * uses. Doc: docs/modes/variables.md
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Issue } from '../../shared/errors/app-error'
import { defineCommand, defineQuery, type AnyCommand, type QueryDef } from '../commands/define'
import type { CommandContext } from '../commands/context'
import { reevaluate } from '../expression/quantity'
import type { ProjectDoc } from '../project/document'
import { Quantity } from '../quantity/quantity'
import { MAX_SOURCE_LENGTH } from '../quantity/parse'
import { shapeEnv, settle, writeFeatures, writeOperations } from './commands'
import { settleFeatures } from './feature-sync'
import { loadPart } from './load'
import { planesFromDTO } from './plane'
import { carryReferences } from './reference-follow'
import { AdjustedSchema, type Adjusted } from './round'
import { shapesAfterVariables } from './shape-commands'
import { recalculateVariables, SurfaceTable } from './surfaces'
import { frameBox } from './workpiece'
import {
  bareNamesOf,
  evaluateVariables,
  nameRefusal,
  readVariableValue,
  renameInSource,
  renameIssue,
  sameValue,
  useText,
  VARIABLE_NAME_MAX,
  VARIABLES_MAX,
  VariableTable,
  variableUses,
  walkQuantities,
  type Variable,
} from './variables'

const WHERE = 'project.variable.set'

const VariableName = z.string().min(1).max(VARIABLE_NAME_MAX)

const plainCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

function refused(path: string, rule: string, message: string): AppResult<never> {
  return fail('input.malformed', `${path}: ${message}`, {
    issues: [{ path: [path], rule, message }],
    where: WHERE,
  })
}

/** The next free `var<n>` id. */
function nextId(list: readonly Variable[]): string {
  let n = 1
  for (const v of list) {
    const m = /^var(\d+)$/.exec(v.id)
    if (m !== null) n = Math.max(n, Number(m[1]) + 1)
  }
  return `var${n}`
}

/** Every stored formula of the parts and reference models with `from` renamed `to`. */
function renameEverywhere(draft: Draft<ProjectDoc>, from: string, to: string): AppResult<void> {
  const issues: Issue[] = []
  const rename = (root: unknown, path: (string | number)[]) =>
    walkQuantities(root, path, (dto, p) => {
      if (!bareNamesOf(dto).includes(from)) return undefined
      const next = renameInSource(dto.source, dto, from, to)
      if (next === undefined) return undefined
      if (next.length > MAX_SOURCE_LENGTH) {
        issues.push(renameIssue(p, next.length))
        return undefined
      }
      return { ...dto, source: next }
    })
  for (const [id, part] of Object.entries(draft.parts)) {
    // pieces are regenerated from their source (design.splitFollow)
    if (part.derivedFrom !== undefined) continue
    rename(part, ['parts', id])
  }
  for (const [id, ref] of Object.entries(draft.references)) rename(ref, ['references', id])
  if (issues.length === 0) return Ok(undefined)
  return fail('model.invariant', `the new name makes ${issues.length} formula(s) too long`, {
    issues,
    where: WHERE,
  })
}

/**
 * One part after variables `names` got new values: shape items, other part fields (planes,
 * split), operation parameters with what depends on them through surfaces, features (expanded
 * again), then every operation's constraints. Errors at `parts.<id>.…`; nothing is written then.
 */
function followPart(
  draft: Draft<ProjectDoc>,
  partId: string,
  names: ReadonlySet<string>,
  ctx: CommandContext,
): AppResult<Adjusted[]> {
  const err = <T>(r: AppResult<T>): AppResult<never> =>
    Err(r.unwrapErr().prefixIssues('parts', partId).withContext(WHERE, { partId }))
  const first = loadPart(draft as ProjectDoc, partId, WHERE)
  if (first.isErr()) return err(first)
  const l = first.unwrap()
  const port = ctx.services.region2d
  const adjusted: Adjusted[] = []
  const shapes = shapesAfterVariables(l, port, names, WHERE)
  if (shapes.isErr()) return err(shapes)
  const record = draft.parts[partId]!
  const s = shapes.unwrap()
  if (s !== undefined) {
    record.shapes = s.shapes
    adjusted.push(...s.adjusted)
  }
  // the part's other fields read the stock's faces, as when they were typed
  // (PF1: the frame itself is in stock coordinates)
  const stockResolver = SurfaceTable.build(l.part.operations, l.stock).resolver(
    0,
    l.variables.withFrame(undefined),
  )
  for (const key of Object.keys(l.dto)) {
    if (key === 'operations' || key === 'features' || key === 'shapes') continue
    const copy = plainCopy({ [key]: (l.dto as Record<string, unknown>)[key] })
    let changed = false
    let failed: AppResult<never> | undefined
    walkQuantities(copy, [], (dto, p) => {
      if (failed !== undefined || !bareNamesOf(dto).some((n) => names.has(n))) return undefined
      const r = Quantity.fromDTO(dto).andThen((q) => reevaluate(q, stockResolver))
      if (r.isErr()) {
        failed = Err(r.unwrapErr().prefixIssues(...p))
        return undefined
      }
      changed = true
      return r.unwrap().toDTO()
    })
    if (failed !== undefined) return err(failed)
    if (changed) (record as Record<string, unknown>)[key] = copy[key]
  }
  const planes = planesFromDTO(record.planes)
  if (planes.isErr()) return err(planes)
  const loaded = loadPart(draft as ProjectDoc, partId, WHERE)
  if (loaded.isErr()) return err(loaded)
  const p = loaded.unwrap()
  // DF914: a frame the variable moved carries the part's references (reference-follow.ts)
  const [was, now] = [frameBox(l.part.frame, l.stock), frameBox(p.part.frame, p.stock)]
  const carried = carryReferences(draft, partId, was, now, p.units, WHERE)
  if (carried.isErr()) return err(carried)
  const ops = recalculateVariables(
    p.part.operations,
    p.stock,
    [...names],
    p.variables,
    p.part.planes,
  )
  if (ops.isErr()) return err(ops)
  const env = shapeEnv(p, port)
  const synced = settleFeatures(ops.unwrap(), p.features, p.stock, p.units, WHERE, env)
  if (synced.isErr()) return err(synced)
  const { features, changed } = synced.unwrap()
  const settled = settle(
    synced.unwrap().ops,
    p.stock,
    undefined,
    false,
    WHERE,
    { ...env, features },
    p.part.operations,
  )
  if (settled.isErr()) return err(settled)
  writeOperations(draft, partId, settled.unwrap())
  writeFeatures(draft, partId, features, changed)
  return Ok(adjusted)
}

const variableSet = defineCommand({
  kind: 'document',
  name: WHERE,
  summary: 'Add, change, rename or delete a project variable; every formula using it follows.',
  title: (a) =>
    a.value === null
      ? `Delete ${a.name}`
      : a.rename !== undefined
        ? `Rename ${a.name}`
        : `Set ${a.name}`,
  machine: false,
  args: z.object({
    name: VariableName.describe('A new name adds one'),
    value: z
      .string()
      .min(1)
      .max(MAX_SOURCE_LENGTH)
      .nullable()
      .optional()
      .describe('Length, angle or plain number, may use other variables; null deletes'),
    rename: VariableName.optional().describe('New name; formulas using it are rewritten'),
  }),
  result: z.object({
    name: z.string(),
    value: z.string().optional(),
    uses: z.number().int().describe('Fields that use it'),
    adjusted: AdjustedSchema.optional(),
  }),
  run(draft, args, ctx) {
    const units = draft.unitSystem
    const table = VariableTable.fromDTO(draft.variables)
    if (table.isErr()) return Err(table.unwrapErr().withContext(WHERE))
    const before = table.unwrap()
    const existing = before.find(args.name)
    if (args.value === null) {
      if (existing === undefined) return refused('name', 'unknownVariable', 'no such variable')
      if (args.rename !== undefined)
        return refused('rename', 'renameWithDelete', 'give either rename or value null')
      const users = variableUses(draft, before.list, true).get(existing.name) ?? []
      if (users.length > 0) {
        const list = users.map((u) => useText(draft, u.path))
        return fail('design.referenced', `${existing.name} is used by ${list.join(', ')}`, {
          issues: [
            {
              path: ['name'],
              rule: 'variableUsed',
              message: `used by ${list.join(', ')}`,
              params: { users: list },
            },
          ],
          where: WHERE,
        })
      }
      const rest = before.toDTO().filter((v) => v.id !== existing.id)
      if (rest.length === 0) delete draft.variables
      else draft.variables = rest
      return Ok({ name: existing.name, uses: 0 })
    }
    if (existing === undefined && args.rename !== undefined)
      return refused('name', 'unknownVariable', 'no such variable to rename')
    if (existing === undefined && args.value === undefined)
      return refused('value', 'required', 'a new variable needs a value')
    const name = args.rename ?? existing?.name ?? args.name
    const bad = nameRefusal(name)
    if (bad !== undefined)
      return refused(args.rename === undefined ? 'name' : 'rename', bad.rule, bad.message)
    const clash = before.find(name)
    if (clash !== undefined && clash.id !== existing?.id)
      return refused(
        args.rename === undefined ? 'name' : 'rename',
        'duplicateName',
        `${clash.name} exists`,
      )
    if (existing === undefined && before.list.length >= VARIABLES_MAX)
      return refused('name', 'tooMany', `at most ${VARIABLES_MAX} variables`)
    // the list under the new name, other values' formulas renamed with it
    const tooLong: Issue[] = []
    let list: Variable[] = before.list.map((v) => {
      if (existing !== undefined && v.id === existing.id) return { ...v, name }
      if (existing === undefined || name === existing.name) return v
      const src = renameInSource(v.value.source, v.value, existing.name, name)
      if (src === undefined) return v
      if (src.length > MAX_SOURCE_LENGTH) {
        tooLong.push(renameIssue(['variables', v.name, 'value'], src.length))
        return v
      }
      return { ...v, value: Quantity.create({ ...v.value, source: src }).unwrapOr(v.value) }
    })
    if (tooLong.length > 0)
      return fail('model.invariant', `the new name makes ${tooLong.length} formula(s) too long`, {
        issues: tooLong,
        where: WHERE,
      })
    if (args.value !== undefined) {
      const others = VariableTable.of(list)
      const value = readVariableValue(args.value, units, others)
      if (value.isErr()) return Err(value.unwrapErr().prefixIssues('value').withContext(WHERE))
      const v: Variable = { id: existing?.id ?? nextId(list), name, value: value.unwrap() }
      list = existing === undefined ? [...list, v] : list.map((x) => (x.id === v.id ? v : x))
    }
    const evaluated = evaluateVariables(list, args.value === undefined ? [] : [name], units)
    if (evaluated.isErr()) return Err(evaluated.unwrapErr().withContext(WHERE))
    const after = evaluated.unwrap().table
    // the names whose value is not what it was (a new variable has no uses yet)
    const changed = new Set(
      after.list
        .filter((v) => {
          const old = before.list.find((o) => o.id === v.id)
          return old !== undefined && !sameValue(old.value, v.value)
        })
        .map((v) => v.name),
    )
    if (existing !== undefined && name !== existing.name) {
      const renamed = renameEverywhere(draft, existing.name, name)
      if (renamed.isErr()) return renamed
    }
    draft.variables = after.toDTO()
    const adjusted: Adjusted[] = []
    if (changed.size > 0) {
      const uses = variableUses(draft, after.list, true)
      const parts = new Set<string>()
      for (const n of changed)
        for (const u of uses.get(n) ?? []) if (u.path[0] === 'parts') parts.add(String(u.path[1]))
      for (const partId of Object.keys(draft.parts)) {
        if (!parts.has(partId)) continue
        const r = followPart(draft, partId, changed, ctx)
        if (r.isErr()) return r
        adjusted.push(...r.unwrap())
      }
    }
    const v = after.find(name)!
    const count = variableUses(draft, after.list).get(v.name)?.length ?? 0
    return Ok({
      name: v.name,
      value: v.value.source,
      uses: count,
      ...(adjusted.length > 0 ? { adjusted } : {}),
    })
  },
})

const VariableOut = z.object({
  name: z.string(),
  value: z.string().describe('As entered'),
  kind: z.enum(['length', 'angle', 'scalar']),
  /** Canonical: mm, degrees, or the number. */
  exact: z.number(),
  uses: z.array(z.string()).describe('Fields and variables that use it'),
})

const variableList = defineQuery({
  name: 'project.variable.list',
  summary: 'List the project variables with their values and the fields that use them.',
  args: z.object({}),
  result: z.object({ variables: z.array(VariableOut) }),
  run(doc) {
    const table = VariableTable.fromDTO(doc.variables)
    if (table.isErr()) return Err(table.unwrapErr().withContext('project.variable.list'))
    const uses = variableUses(doc, table.unwrap().list)
    return Ok({
      variables: table.unwrap().list.map((v) => ({
        name: v.name,
        value: v.value.source,
        kind: v.value.kind as 'length' | 'angle' | 'scalar',
        exact: v.value.canonical,
        uses: (uses.get(v.name) ?? []).map((u) => useText(doc, u.path)),
      })),
    })
  },
})

export const VARIABLE_COMMANDS: readonly AnyCommand[] = [variableSet]
export const VARIABLE_QUERIES: readonly QueryDef[] = [variableList]

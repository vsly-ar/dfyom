/**
 * Project variables (FR7): named values formulas in Design, features and shape items use (`wall`,
 * `lid_gap`). The record shape, the name rules, reading a value (its kind from what was typed),
 * the resolver, where each variable is used and the rename of every formula.
 * Doc: docs/modes/variables.md, docs/architecture/quantities.md#project-variables-fr7
 *
 * A variable never sees a surface, so it never depends on one part's operation order; a surface
 * reference always has a dot, a variable never does, so the two cannot be confused.
 */
import { z } from 'zod'
import { Err, fail, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import type { Issue } from '../../shared/errors/app-error'
import { referencesIn, type ExprNode } from '../expression/ast'
import type { ReferenceResolver } from '../expression/evaluate'
import { DependencyGraph } from '../expression/graph'
import { parseExpression } from '../expression/parse'
import { quantityFromSource, referencesOf } from '../expression/quantity'
import { parseLiteral, type ParseContext } from '../quantity/parse'
import { Quantity } from '../quantity/quantity'
import { QuantityDtoSchema, type QuantityDTO } from '../quantity/quantity.dto'
import { unitFromSpelling, type QuantityKind } from '../quantity/units'
import type { PartFrame } from './operation'

/** Longest name (characters). */
export const VARIABLE_NAME_MAX = 32
/** Most variables in a project. */
export const VARIABLES_MAX = 200
/** Words a formula already uses for other things. */
export const RESERVED_NAMES: readonly string[] = ['stock', 'tool', 'machine']
/** The kinds a variable may have (a plain number is `scalar`). */
export const VARIABLE_KINDS: readonly QuantityKind[] = ['scalar', 'length', 'angle']

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/

export const VariableDtoSchema = z.object({
  id: z.string().regex(/^var[0-9]{1,6}$/),
  name: z.string().min(1).max(VARIABLE_NAME_MAX),
  value: QuantityDtoSchema,
})
export type VariableDTO = z.output<typeof VariableDtoSchema>

/** `variables` of the project and of a plan's design copy; absent = none. */
export const VariablesDtoSchema = z
  .array(VariableDtoSchema)
  .max(VARIABLES_MAX)
  .describe('Project variables formulas use by name')

export interface Variable {
  readonly id: string
  readonly name: string
  readonly value: Quantity
}

/** Why `name` cannot name a variable (rule, message); undefined when it can. */
export function nameRefusal(name: string): { rule: string; message: string } | undefined {
  if (name.length === 0 || name.length > VARIABLE_NAME_MAX)
    return { rule: 'length', message: `1 to ${VARIABLE_NAME_MAX} characters` }
  if (!NAME.test(name))
    return { rule: 'variableName', message: 'a letter, then letters, digits or _' }
  if (RESERVED_NAMES.includes(name.toLowerCase()))
    return { rule: 'reservedName', message: `${name} is a reserved word` }
  if (unitFromSpelling(name).isSome()) return { rule: 'unitName', message: `${name} is a unit` }
  return undefined
}

/** The variables of a document or plan copy, by exact name; a resolver of bare names. */
export class VariableTable implements ReferenceResolver {
  static readonly EMPTY = new VariableTable([])
  private readonly byName: ReadonlyMap<string, Variable>

  private constructor(
    readonly list: readonly Variable[],
    /**
     * PF1: the part frame the part's formulas are read in (`part.*`, every `.x`/`.y` coordinate
     * from part zero; SurfaceTable.resolver). Absent: the part is its stock.
     */
    readonly frame?: PartFrame,
  ) {
    this.byName = new Map(list.map((v) => [v.name, v]))
    Object.freeze(this)
  }

  /** The same variables, read for a part with `frame` (PF1); itself when there is none. */
  withFrame(frame: PartFrame | undefined): VariableTable {
    return frame === this.frame ? this : new VariableTable(this.list, frame)
  }

  /**
   * Records → table. A broken record (bad name, a name twice ignoring case, an id twice, a kind
   * no variable has) is `input.malformed` at `variables.<n>`.
   */
  static fromDTO(list: readonly VariableDTO[] | undefined): AppResult<VariableTable> {
    if (list === undefined || list.length === 0) return Ok(VariableTable.EMPTY)
    const cached = tableCache.get(list)
    if (cached !== undefined) return Ok(cached)
    const out: Variable[] = []
    const names = new Set<string>()
    const ids = new Set<string>()
    for (const [n, dto] of list.entries()) {
      const bad = (rule: string, message: string) =>
        fail('input.malformed', `variable ${dto.name}: ${message}`, {
          issues: [{ path: ['variables', n], rule, message }],
          where: 'VariableTable.fromDTO',
        })
      const refused = nameRefusal(dto.name)
      if (refused !== undefined) return bad(refused.rule, refused.message)
      if (names.has(dto.name.toLowerCase())) return bad('duplicateName', 'name used twice')
      if (ids.has(dto.id)) return bad('duplicateId', 'id used twice')
      if (!VARIABLE_KINDS.includes(dto.value.kind))
        return bad('variableKind', 'a variable is a length, an angle or a plain number')
      const q = Quantity.fromDTO(dto.value)
      if (q.isErr()) return Err(q.unwrapErr().prefixIssues('variables', n, 'value'))
      names.add(dto.name.toLowerCase())
      ids.add(dto.id)
      out.push({ id: dto.id, name: dto.name, value: q.unwrap() })
    }
    const table = new VariableTable(out)
    if (Object.isFrozen(list)) tableCache.set(list, table)
    return Ok(table)
  }

  /** A table of variables already read (names checked by the caller). */
  static of(list: readonly Variable[]): VariableTable {
    return list.length === 0 ? VariableTable.EMPTY : new VariableTable(list)
  }

  /** A bare name's value; dotted names (surfaces, `tool.*`) are never variables. */
  resolve(name: string): Option<Quantity> {
    if (name.includes('.')) return None
    const v = this.byName.get(name)
    return v === undefined ? None : Some(v.value)
  }

  /** The variable named `name` ignoring case (names are unique that way). */
  find(name: string): Variable | undefined {
    const lower = name.toLowerCase()
    return this.list.find((v) => v.name.toLowerCase() === lower)
  }

  get names(): readonly string[] {
    return this.list.map((v) => v.name)
  }

  toDTO(): VariableDTO[] {
    return this.list.map((v) => ({ id: v.id, name: v.name, value: v.value.toDTO() }))
  }
}

const tableCache = new WeakMap<object, VariableTable>()

/** The resolver of formulas in Design: surfaces first (dotted), then the variables. */
export function withVariables(
  surfaces: ReferenceResolver,
  variables: ReferenceResolver,
): ReferenceResolver {
  return {
    resolve: (name) => (name.includes('.') ? surfaces.resolve(name) : variables.resolve(name)),
  }
}

/**
 * A variable's value from what was typed, against the other variables: its kind is the first of
 * plain number, length (bare numbers in the project unit) and angle that reads it. A dotted
 * reference is refused (`variableSurface`): variables see no surfaces. Errors of the length
 * reading are reported when none reads it (the most common intent).
 */
export function readVariableValue(
  source: string,
  units: 'mm' | 'inch',
  others: ReferenceResolver,
): AppResult<Quantity> {
  const contexts: ParseContext[] = [
    { kind: 'scalar', defaultUnit: '1' },
    { kind: 'length', defaultUnit: units === 'mm' ? 'mm' : 'in' },
    { kind: 'angle', defaultUnit: 'deg' },
  ]
  const dotted = dottedReference(source, contexts[1]!)
  if (dotted !== undefined)
    return fail('expression.reference', `a variable cannot use ${dotted}`, {
      issues: [
        {
          path: [],
          rule: 'variableSurface',
          message: `a variable cannot use a surface or tool value (${dotted})`,
          params: { name: dotted },
        },
      ],
      where: 'readVariableValue',
    })
  let lengthError: AppResult<Quantity> | undefined
  for (const c of contexts) {
    const r = quantityFromSource(source, c, others)
    if (r.isOk()) return r
    if (c.kind === 'length') lengthError = r
  }
  return lengthError!
}

/** The first dotted reference of a formula, or undefined (literals and syntax errors: none). */
function dottedReference(source: string, ctx: ParseContext): string | undefined {
  if (parseLiteral(source, ctx).isOk()) return undefined
  const e = parseExpression(source, ctx)
  if (e.isErr()) return undefined
  return referencesIn(e.unwrap()).find((r) => r.includes('.'))
}

/** The bare names a variable's value uses (its graph edges). */
export function variableReferences(q: Quantity): readonly string[] {
  const r = referencesOf(q)
  return r.isOk() ? r.unwrap().filter((n) => !n.includes('.')) : []
}

/**
 * Every variable's value read again in dependency order, from its source: after `changed`
 * (names) got new values or a value was typed. A cycle is `expression.cycle` with the chain
 * (`a → b → a`) at `variables.<name>.value`; a value that no longer reads names its variable.
 * Returns the new table and the names whose value changed (exact value, tolerance or kind).
 */
export function evaluateVariables(
  list: readonly Variable[],
  changed: readonly string[],
  units: 'mm' | 'inch',
): AppResult<{ table: VariableTable; changed: string[] }> {
  const nodes = new Map<string, readonly string[]>()
  for (const v of list) nodes.set(v.name, variableReferences(v.value))
  const graph = DependencyGraph.create(nodes)
  if (graph.isErr()) {
    const e = graph.unwrapErr()
    const cycle = (e.issues[0]?.params?.['cycle'] ?? []) as string[]
    return fail('expression.cycle', `variables refer to each other: ${cycle.join(' → ')}`, {
      issues: [
        {
          path: ['variables', cycle[0] ?? '', 'value'],
          rule: 'cycle',
          message: `refers to itself through ${cycle.join(' → ')}`,
          params: { cycle },
        },
      ],
      where: 'evaluateVariables',
    })
  }
  const byName = new Map(list.map((v) => [v.name, v]))
  const resolver: ReferenceResolver = {
    resolve: (n) => {
      const v = byName.get(n)
      return v === undefined ? None : Some(v.value)
    },
  }
  const out = new Set(changed)
  for (const name of graph.unwrap().affectedBy(changed)) {
    const v = byName.get(name)
    if (v === undefined) continue
    const r = readVariableValue(v.value.source, units, resolver)
    if (r.isErr())
      return Err(
        r.unwrapErr().prefixIssues('variables', name, 'value').withContext('evaluateVariables'),
      )
    if (!sameValue(r.unwrap(), v.value)) out.add(name)
    byName.set(name, { ...v, value: r.unwrap() })
  }
  return Ok({ table: VariableTable.of([...byName.values()]), changed: [...out] })
}

/** Equal for every formula that reads it: kind, exact value and tolerance limits. */
export function sameValue(a: Quantity, b: Quantity): boolean {
  return a.kind === b.kind && a.equals(b)
}

// ── uses and rename ──────────────────────────────────────────────────────────────────────

/** One place a variable is used: a part's field, or another variable's value. */
export interface VariableUse {
  /** `parts.<partId>.<path>` or `variables.<name>`. */
  readonly path: readonly (string | number)[]
}

type Json = Record<string, unknown> | unknown[]
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null
const isQuantityDto = (v: unknown): v is QuantityDTO =>
  isObj(v) &&
  !Array.isArray(v) &&
  typeof v['kind'] === 'string' &&
  typeof v['source'] === 'string' &&
  typeof v['defaultUnit'] === 'string' &&
  isObj(v['exact'])

/** Bare names a stored quantity's source uses (literals and unreadable sources: none). */
export function bareNamesOf(dto: QuantityDTO): readonly string[] {
  const ctx: ParseContext = { kind: dto.kind, defaultUnit: dto.defaultUnit }
  if (!/[A-Za-z_]/.test(dto.source)) return []
  if (parseLiteral(dto.source, ctx).isOk()) return []
  const e = parseExpression(dto.source, ctx)
  return e.isOk() ? referencesIn(e.unwrap()).filter((n) => !n.includes('.')) : []
}

/**
 * Calls `visit` for every stored quantity under `root` (depth first, document order) with its
 * path; `visit` may return a replacement DTO, which is written in place (`root` must then be a
 * plain, writable copy or a draft).
 */
export function walkQuantities(
  root: unknown,
  path: readonly (string | number)[],
  visit: (dto: QuantityDTO, path: readonly (string | number)[]) => QuantityDTO | undefined,
): void {
  if (!isObj(root)) return
  const entries: [string | number, unknown][] = Array.isArray(root)
    ? root.map((v, i) => [i, v])
    : Object.entries(root)
  for (const [k, v] of entries) {
    if (isQuantityDto(v)) {
      const next = visit(v, [...path, k])
      if (next !== undefined) (root as Record<string | number, unknown>)[k] = next
    } else walkQuantities(v, [...path, k], visit)
  }
}

/**
 * The places that use each name: fields of every part (pieces are copies of their source and
 * left out) and of the reference models, and other variables' values. `owned`: also the owned
 * operations of features, which repeat their feature's fields (the count the user sees leaves
 * them out; a delete looks at them too).
 */
export function variableUses(
  doc: {
    readonly parts: Readonly<Record<string, unknown>>
    readonly references?: Readonly<Record<string, unknown>>
  },
  variables: readonly Variable[],
  owned = false,
): Map<string, VariableUse[]> {
  const out = new Map<string, VariableUse[]>(variables.map((v) => [v.name, []]))
  const add = (names: readonly string[], path: readonly (string | number)[]) => {
    for (const n of new Set(names)) out.get(n)?.push({ path })
  }
  for (const [id, part] of Object.entries(doc.parts)) {
    if (!isObj(part) || Array.isArray(part) || part['derivedFrom'] !== undefined) continue
    for (const [key, value] of Object.entries(part)) {
      if (key !== 'operations' || !Array.isArray(value)) {
        walkQuantities({ [key]: value }, ['parts', id], (dto, p) => {
          add(bareNamesOf(dto), p)
          return undefined
        })
        continue
      }
      for (const [i, op] of value.entries()) {
        if (!owned && isObj(op) && !Array.isArray(op) && op['featureId'] !== undefined) continue
        walkQuantities(op, ['parts', id, 'operations', i], (dto, p) => {
          add(bareNamesOf(dto), p)
          return undefined
        })
      }
    }
  }
  for (const [id, ref] of Object.entries(doc.references ?? {}))
    walkQuantities(ref, ['references', id], (dto, p) => {
      add(bareNamesOf(dto), p)
      return undefined
    })
  for (const v of variables) add(variableReferences(v.value), ['variables', v.name])
  return out
}

/**
 * `source` with every reference named `from` renamed `to`, or undefined when it has none
 * (literals and unreadable sources are left as they are).
 */
export function renameInSource(
  source: string,
  ctx: ParseContext,
  from: string,
  to: string,
): string | undefined {
  if (!source.includes(from)) return undefined
  if (parseLiteral(source, ctx).isOk()) return undefined
  const e = parseExpression(source, ctx)
  if (e.isErr()) return undefined
  const at: number[] = []
  const walk = (n: ExprNode): void => {
    if (n.type === 'ref' && n.name === from) at.push(n.offset)
    else if (n.type === 'neg') walk(n.operand)
    else if (n.type === 'binary') {
      walk(n.left)
      walk(n.right)
    }
  }
  walk(e.unwrap().root)
  if (at.length === 0) return undefined
  let out = source
  for (const o of at.sort((a, b) => b - a)) out = out.slice(0, o) + to + out.slice(o + from.length)
  return out
}

/** A rename's refusal when a rewritten source would be too long. */
export function renameIssue(path: readonly (string | number)[], length: number): Issue {
  return {
    path: [...path],
    rule: 'maxLength',
    message: `the formula would be ${length} characters long`,
    params: { length },
  }
}

/**
 * A use's path as text, records named by their id: `parts.part1.operations.pocket1.depth`,
 * `parts.part1.shapes.shape2.items.0.width`, `variables.lid_gap`.
 */
export function useText(
  doc: { readonly parts: Readonly<Record<string, unknown>> },
  path: readonly (string | number)[],
): string {
  const out = path.map(String)
  if (path[0] === 'parts' && typeof path[1] === 'string' && typeof path[3] === 'number') {
    const part = doc.parts[path[1]]
    const list = isObj(part) && !Array.isArray(part) ? part[String(path[2])] : undefined
    const rec = Array.isArray(list) ? list[path[3]] : undefined
    const id = isObj(rec) && !Array.isArray(rec) ? rec['id'] : undefined
    if (typeof id === 'string') out[3] = id
  }
  return out.join('.')
}

// Reading files so that nothing in them is dropped unseen: content this app does not know (a
// field, a value of a closed list, a kind) was written by a newer app and is refused as
// `persist.newer`, told apart from malformed data. Doc: docs/architecture/file-versions.md
import { z } from 'zod'
import { AppError, issueSummary, type Issue, type IssuePath } from './errors/app-error'
import { Err, Ok, type AppResult } from './result'
import { parseWith } from './parse'

type Schema = z.core.$ZodType
type ZodIssue = z.core.$ZodIssue
type Path = readonly PropertyKey[]

/** Schemas that are open on purpose; who marks one checks what it holds on its own. */
const open = new WeakSet<Schema>()

/** Marks `schema` as open: unlisted content stays in it, unseen by `readKnown`. */
export function openRecord<S extends z.ZodType>(schema: S): S {
  open.add(schema)
  return schema
}

const strict = new WeakMap<Schema, Schema>()

/**
 * `schema` with every object refusing the fields it does not list, at any depth (`openRecord`
 * places stay as they are). Made once per schema. Throws for a kind of schema that cannot be
 * followed, so a file schema that uses one fails its first test.
 */
export function strictly<S extends z.ZodType>(schema: S): S {
  return strictOf(schema) as S
}

function strictOf(schema: Schema): Schema {
  const known = strict.get(schema)
  if (known !== undefined) return known
  const made = derive(schema as z.core.$ZodTypes)
  strict.set(schema, made)
  strict.set(made, made)
  return made
}

function derive(schema: z.core.$ZodTypes): Schema {
  if (open.has(schema)) return schema
  const def = schema._zod.def
  const like = (changes: object): Schema =>
    z.core.clone(schema as Schema, { ...def, ...changes } as typeof def)
  switch (def.type) {
    case 'object':
      return like({
        shape: Object.fromEntries(Object.entries(def.shape).map(([k, s]) => [k, strictOf(s)])),
        catchall: z.never(),
      })
    case 'union':
      return like({ options: def.options.map((o) => aborting(strictOf(o))) })
    case 'array':
      return like({ element: strictOf(def.element) })
    case 'tuple':
      return like({
        items: def.items.map(strictOf),
        rest: def.rest === null ? null : strictOf(def.rest),
      })
    case 'record':
      return like({ valueType: strictOf(def.valueType) })
    case 'optional':
    case 'nullable':
    case 'default':
    case 'readonly':
      return like({ innerType: strictOf(def.innerType) })
    case 'string':
    case 'number':
    case 'boolean':
    case 'null':
    case 'literal':
    case 'enum':
    case 'never':
      return schema
    default:
      throw new Error(`a file schema cannot hold z.${def.type}: mark it with openRecord`)
  }
}

/**
 * A text with a pattern as a choice of a union: zod reports only its pattern when the other choices
 * fail harder, and so hides that a closed list beside it does not have the value either.
 */
function aborting(schema: Schema): Schema {
  const def = (schema as z.core.$ZodTypes)._zod.def
  if (def.type !== 'string' || def.checks === undefined) return schema
  const checks = def.checks.map((c) =>
    z.core.clone(c as never, { ...c._zod.def, abort: true } as never),
  )
  return z.core.clone(schema, { ...def, checks } as never)
}

const at = (raw: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (v, k) =>
      typeof v === 'object' && v !== null ? (v as Record<PropertyKey, unknown>)[k] : undefined,
    raw,
  )

const toPath = (path: Path): IssuePath =>
  path.filter((p): p is string | number => typeof p !== 'symbol')

const unknownField = (path: Path): Issue => ({
  path: toPath(path),
  rule: 'unknownField',
  message: 'this version does not know this field',
})

const unknownValue = (path: Path, value: unknown): Issue => ({
  path: toPath(path),
  rule: 'unknownValue',
  message: `this version does not know ${JSON.stringify(value)}`,
})

/** The unknown content an issue of a strict schema stands for; empty: malformed data. */
function unknownOf(issue: ZodIssue, raw: unknown): Issue[] {
  const value = at(raw, issue.path)
  switch (issue.code) {
    case 'unrecognized_keys':
      return issue.keys.map((k) => unknownField([...issue.path, k]))
    case 'invalid_value':
      return issue.values.some((v) => v !== null && typeof v === typeof value) &&
        value !== undefined
        ? [unknownValue(issue.path, value)]
        : []
    case 'custom':
      return issue.params?.['oneOf'] !== undefined && typeof value === 'string'
        ? [unknownValue(issue.path, value)]
        : []
    case 'invalid_key': {
      const key = issue.path.at(-1)
      return issue.issues.some((i) => unknownOf(i, key).length > 0)
        ? [unknownField(issue.path)]
        : []
    }
    case 'invalid_union':
      return issue.errors.length === 0
        ? typeof value === 'string' || typeof value === 'number'
          ? [unknownValue(issue.path, value)] // no option has this kind
          : []
        : unknownInUnion(issue.errors, value).map((i) => ({
            ...i,
            path: [...toPath(issue.path), ...i.path],
          }))
    default:
      return []
  }
}

/** An issue in a field's value, not of the fields themselves (missing, unknown, of another type). */
const inside = (i: ZodIssue): boolean => i.path.length === 1 && i.code !== 'invalid_type'

/**
 * A union without a kind: one option fits but for unknown content (the one with the least of it);
 * or only one has the right fields, and there is unknown content in them; or a field belongs to
 * none of the options that are objects.
 */
function unknownInUnion(options: readonly (readonly ZodIssue[])[], raw: unknown): Issue[] {
  let best: Issue[] | undefined
  for (const issues of options) {
    const each = issues.map((i) => unknownOf(i, raw))
    if (each.some((u) => u.length === 0)) continue
    const all = each.flat()
    if (best === undefined || all.length < best.length) best = all
  }
  if (best !== undefined) return best
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return []
  const meant = options.filter((issues) => !issues.some((i) => i.path.length < 2 && !inside(i)))
  if (meant.length === 1) {
    const unknown = meant[0]!.flatMap((i) => unknownOf(i, raw))
    if (unknown.length > 0) return unknown
  }
  // an option that is no object, or an object of another kind, says nothing about a field
  const other = new Set(['invalid_type', 'invalid_value', 'invalid_union'])
  const objects = options.filter(
    (issues) => !issues.some((i) => i.path.length === 0 && other.has(i.code)),
  )
  if (objects.length === 0) return []
  return Object.keys(raw)
    .filter((k) =>
      objects.every((issues) =>
        issues.some(
          (i) => i.path.length === 0 && i.code === 'unrecognized_keys' && i.keys.includes(k),
        ),
      ),
    )
    .map((k) => unknownField([k]))
}

/** What `raw` holds that `schema` does not know; empty also for data that is only malformed. */
export function unknownIn(schema: z.ZodType, raw: unknown): Issue[] {
  const r = strictly(schema).safeParse(raw)
  return r.success ? [] : r.error.issues.flatMap((i) => unknownOf(i, raw))
}

/** Issues an error lists; more say nothing new. */
const LISTED = 20

/** `persist.newer` for content this app does not know (`unknown` is not empty). */
export function newerContent(unknown: readonly Issue[], where: string): AppError {
  const issues = unknown.slice(0, LISTED)
  return new AppError('persist.newer', `${where}: ${issueSummary(issues)}`, {
    issues,
    where,
  })
}

/**
 * `parseWith` for a file: content the schema does not know is `persist.newer`, also when other
 * content is malformed. Never drops anything.
 */
export function readKnown<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  where: string,
): AppResult<z.output<S>> {
  const r = strictly(schema).safeParse(raw)
  if (r.success) return Ok(r.data)
  const unknown = r.error.issues.flatMap((i) => unknownOf(i, raw))
  if (unknown.length > 0) return Err(newerContent(unknown, where))
  const plain = parseWith(schema, raw, where)
  // fits once stripped, so something in it is unknown although no issue could name it
  return plain.isErr()
    ? plain
    : Err(newerContent([{ path: [], rule: 'unknownField', message: 'unknown content' }], where))
}

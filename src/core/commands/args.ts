/**
 * Command and query args: shape check that also rejects unknown keys at any depth.
 * Doc: docs/architecture/commands.md#dispatcher-pipeline
 *
 * Zod objects strip unknown keys; a mistyped optional key (`dept` for `depth`) would then be
 * silently ignored and its default used. Every key of the raw args must therefore survive in
 * the parsed value (defaults may add keys; only stripped ones are unknown). An unknown key's
 * issue names the closest valid key of its object (docs/architecture/llm-api.md#a5-unknown-arguments-and-projectclose).
 *
 * A refused value says what is there, what is allowed and what to write instead, and a misnamed
 * key is named also when it leaves a required one missing (AI6,
 * docs/architecture/llm-api.md#refusals-with-the-next-step).
 */
import type { z } from 'zod'
import type { Issue } from '../../shared/errors/app-error'
import { issueSummary } from '../../shared/errors/app-error'
import { fail, Ok, type AppResult } from '../../shared/result'
import { MAX_SOURCE_LENGTH } from '../quantity/parse'
import { isQuantityArg, startsWithMark } from '../quantity/reply'

export function parseArgs<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  where: string,
): AppResult<z.output<S>> {
  // the mark of a returned quantity is made by the schema only (quantity/reply.ts): no text from
  // outside may pass for one, in a quantity or in a name
  const marked: Issue[] = []
  markedTexts(raw, [], marked)
  if (marked.length > 0)
    return fail('input.malformed', `${where}: ${issueSummary(marked)}`, { issues: marked, where })
  const checked = schema.safeParse(raw)
  if (!checked.success) {
    const issues = explainIssues(schema, raw, checked.error.issues)
    return fail('input.malformed', `${where}: ${issueSummary(issues)}`, { issues, where })
  }
  const parsed = Ok(checked.data)
  const unknown: (string | number)[][] = []
  unknownKeys(raw, parsed.unwrap(), [], unknown)
  if (unknown.length === 0) return parsed
  const issues = unknownKeyIssues(schema, raw, unknown)
  const first = issues[0]!
  const more = issues.length > 1 ? ` (+ ${issues.length - 1} more)` : ''
  return fail('input.malformed', `${where}: ${first.message}${more}`, { issues, where })
}

const SET_ELSEWHERE = new WeakMap<z.ZodType, Readonly<Record<string, string>>>()

/**
 * Args `keys` that a read of the same thing gives but this command does not take, each with the
 * command that sets it: the refusal of the unknown argument names it (DF1591).
 */
export function setElsewhere<S extends z.ZodType>(
  schema: S,
  keys: Readonly<Record<string, string>>,
): S {
  SET_ELSEWHERE.set(schema, keys)
  return schema
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function markedTexts(raw: unknown, path: (string | number)[], out: Issue[]): void {
  if (typeof raw === 'string') {
    if (startsWithMark(raw))
      out.push({
        path,
        rule: 'controlCharacter',
        message: 'must not start with the control character U+0002',
      })
  } else if (Array.isArray(raw)) raw.forEach((r, i) => markedTexts(r, [...path, i], out))
  else if (isRecord(raw))
    for (const [k, v] of Object.entries(raw)) markedTexts(v, [...path, k], out)
}

function unknownKeys(
  raw: unknown,
  parsed: unknown,
  path: (string | number)[],
  out: (string | number)[][],
): void {
  if (Array.isArray(raw) && Array.isArray(parsed)) {
    raw.forEach((r, i) => unknownKeys(r, parsed[i], [...path, i], out))
    return
  }
  if (!isRecord(raw) || !isRecord(parsed)) return
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(parsed, key)) out.push([...path, key])
    else unknownKeys(raw[key], parsed[key], [...path, key], out)
  }
}

/** Valid keys listed in an issue at most. */
const MAX_VALID = 20

const listed = (names: readonly string[]) =>
  names.slice(0, MAX_VALID).join(', ') + (names.length > MAX_VALID ? ', …' : '')

/** `unknown argument "timeout"; did you mean "timeoutSeconds"?` with the object's valid keys. */
export function unknownKeyIssue(
  schema: z.ZodType,
  raw: unknown,
  path: readonly (string | number)[],
): Issue {
  const key = String(path[path.length - 1])
  const elsewhere = path.length === 1 ? SET_ELSEWHERE.get(schema) : undefined
  if (elsewhere !== undefined && Object.hasOwn(elsewhere, key))
    return {
      path: [...path],
      rule: 'unrecognized_keys',
      message: `unknown argument "${key}"; ${elsewhere[key]!} sets it`,
      params: { key, setBy: elsewhere[key]! },
    }
  const valid = validKeys(schema, raw, path.slice(0, -1))
  const suggestion = closest(key, valid)
  return {
    path: [...path],
    rule: 'unrecognized_keys',
    message:
      `unknown argument "${key}"` +
      (suggestion !== undefined
        ? `; did you mean "${suggestion}"?`
        : valid.length > 0
          ? `; valid: ${listed(valid)}`
          : ''),
    params: {
      key,
      ...(suggestion === undefined ? {} : { suggestion }),
      ...(valid.length > 0 ? { valid: valid.slice(0, MAX_VALID) } : {}),
    },
  }
}

/** One issue per unknown key; the valid keys of an object are said once. */
function unknownKeyIssues(
  schema: z.ZodType,
  raw: unknown,
  paths: readonly (readonly (string | number)[])[],
): Issue[] {
  const said = new Set<string>()
  return paths.map((path) => {
    const issue = unknownKeyIssue(schema, raw, path)
    const at = issue.message.indexOf('; valid: ')
    const object = path.slice(0, -1).join('.')
    if (at < 0 || !said.has(object)) {
      if (at >= 0) said.add(object)
      return issue
    }
    return { ...issue, message: issue.message.slice(0, at) }
  })
}

/**
 * The closest of `candidates` to `key`, if close enough to be a likely mistake: an edit
 * distance (transpositions count once) of at most a third of the longer name, one name inside
 * the other, or a long common prefix (`timeoutMs` → `timeoutSeconds`). Case is ignored.
 */
export function closest(key: string, candidates: readonly string[]): string | undefined {
  const k = key.toLowerCase()
  let best: { name: string; score: number } | undefined
  for (const name of candidates) {
    const n = name.toLowerCase()
    const d = distance(k, n)
    const close = d <= Math.floor(Math.max(k.length, n.length) / 3)
    const contains = k.length >= 3 && n.length >= 3 && (n.includes(k) || k.includes(n))
    const shorter = Math.min(k.length, n.length)
    const prefix = commonPrefix(k, n) >= Math.max(4, Math.ceil(0.6 * shorter))
    if (!close && !contains && !prefix) continue
    // a close spelling ranks before containment or a shared prefix
    const score = close ? d : 100 + d
    if (best === undefined || score < best.score) best = { name, score }
  }
  return best?.name
}

function commonPrefix(a: string, b: string): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

/** Edit distance with adjacent transpositions (optimal string alignment). */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  )
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, d[i - 2]![j - 2]! + 1)
      d[i]![j] = v
    }
  return d[a.length]![b.length]!
}

// ── refused values ─────────────────────────────────────────────────────────────────────────

/** Where the ids of a field come from (`machineLibraryItemId` → `library.machine.list`). */
const ID_SOURCES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    partId: 'design.part.list',
    onStockOf: 'design.part.list',
    operationId: 'design.operation.list',
    edgeOf: 'design.edge.list',
    featureId: 'design.feature.list',
    shapeId: 'design.shape.list',
    referenceId: 'design.reference.list',
    planId: 'plan.list',
    setupId: 'plan.get',
    planOperationId: 'plan.operation.list',
    toolLibraryItemId: 'library.tool.list',
    stockLibraryItemId: 'library.stock.list',
    machineLibraryItemId: 'library.machine.list',
    machineId: 'library.machine.list',
    jobId: 'job.list',
    key: 'project.list',
  }),
)

/** The function that lists the ids of `field`, if one does. */
export const idSource = (field: string): string | undefined => ID_SOURCES.get(field)

/** Fields whose text is a text and no quantity. */
const PLAIN_TEXT = new Set(['name', 'text', 'notes', 'font', 'label'])
const MAX_SHOWN = 60

const shown = (v: unknown): string => {
  const json = JSON.stringify(v) ?? String(v)
  return json.length > MAX_SHOWN ? `${json.slice(0, MAX_SHOWN)}…` : json
}
const valueAt = (raw: unknown, path: readonly (string | number)[]): unknown =>
  path.reduce<unknown>(
    (v, seg) => (isRecord(v) || Array.isArray(v) ? (v as never)[seg] : undefined),
    raw,
  )
const schemasAt = (
  schema: z.ZodType,
  raw: unknown,
  path: readonly (string | number)[],
): z.ZodType[] => {
  let schemas = [schema]
  let value = raw
  for (const seg of path) {
    schemas = schemas.flatMap((s) => childSchemas(s, value, seg))
    value = valueAt(value, [seg])
  }
  return schemas
}

/** What a schema takes, in a few words: `text`, `[text, text]`, `{ kind: "a" | "b", … }`. */
function takes(schemas: readonly z.ZodType[], depth = 0): string {
  const one = (d: Def): string => {
    switch (d.type) {
      case 'string':
        return 'text'
      case 'int':
        return 'number'
      case 'enum':
        return Object.values(d.entries ?? {})
          .map((v) => JSON.stringify(v))
          .join(' | ')
      case 'literal':
        return (d.values ?? []).map((v) => JSON.stringify(v)).join(' | ')
      case 'tuple':
        return `[${(d.items ?? []).map((i) => takes([i], depth + 1)).join(', ')}]`
      case 'array':
        return depth > 1
          ? 'a list'
          : `[${takes(d.element === undefined ? [] : [d.element], depth + 1)}, …]`
      case 'object': {
        const fields = Object.entries(d.shape ?? {})
        if (depth > 1) return '{ … }'
        const required = fields.filter(([, f]) => !isOptional(f))
        const head = required.map(([k, f]) => {
          const t = takes([f], depth + 1)
          return t === 'text' ? k : `${k}: ${t}`
        })
        const rest = fields.length > required.length
        return `{ ${[...head, ...(rest ? ['…'] : [])].join(', ')} }`
      }
      default:
        return d.type
    }
  }
  const all = [...new Set(schemas.flatMap((s) => basesOf(s, undefined)).map(one))]
  return all.length > 4 ? `${all.slice(0, 4).join(' or ')} or …` : all.join(' or ')
}

const isOptional = (s: z.ZodType): boolean => {
  const t = defOf(s).type
  return t === 'optional' || t === 'default' || t === 'prefault'
}

type ZodIssue = z.core.$ZodIssue

/** The issues of a union without a discriminator: those of the branch the value is nearest to. */
function nearestBranch(i: Extract<ZodIssue, { code: 'invalid_union' }>): ZodIssue[] | undefined {
  const inside = i.errors.filter(
    (branch) => branch.length > 0 && branch.every((e) => e.path.length > 0),
  )
  const best = inside.sort((a, b) => a.length - b.length)[0]
  return best?.map((e) => ({ ...e, path: [...i.path, ...e.path] }) as ZodIssue)
}

function explain(schema: z.ZodType, raw: unknown, i: ZodIssue): Issue[] {
  const path = i.path.filter((p): p is string | number => typeof p !== 'symbol')
  const got = valueAt(raw, path)
  const as = (message: string, params?: Record<string, unknown>): Issue[] => [
    { path, rule: i.code, message, ...(params === undefined ? {} : { params }) },
  ]
  const schemas = schemasAt(schema, raw, path)
  const field = String(path.findLast((p) => typeof p === 'string') ?? '')
  const wanted = takes(schemas)
  const source = ID_SOURCES.get(field)
  const options = (valid: readonly unknown[]): Issue[] => {
    const names = valid.map(String)
    const near = typeof got === 'string' ? closest(got, names) : undefined
    return as(
      (got === undefined ? 'is missing' : `${shown(got)} is not valid`) +
        (near === undefined ? '' : `; did you mean "${near}"?`) +
        `; valid: ${valid.map((v) => JSON.stringify(v)).join(', ')}`,
      { valid: names },
    )
  }
  // a quantity's forms are one thing to the caller, not a union to choose from
  if (got !== undefined && schemas.some(takesQuantity))
    return as(
      typeof got === 'string'
        ? `must be 1 to ${MAX_SOURCE_LENGTH} characters`
        : `must be text with its unit, e.g. "5 mm", or a value as a read returned it (a number, or { source, value }), not ${shown(got)}`,
    )
  switch (i.code) {
    case 'invalid_value':
      return options(i.values)
    case 'invalid_union': {
      const disc = 'discriminator' in i ? i.discriminator : undefined
      if (typeof disc === 'string') {
        const values = schemasAt(schema, raw, path.slice(0, -1))
          .flatMap((s) => basesOf(s, undefined))
          .flatMap((d) => {
            const lit = d.shape?.[disc]
            return lit === undefined ? [] : (defOf(lit).values ?? [])
          })
        if (values.length > 0) return options([...new Set(values)])
      }
      const nested = got === undefined ? undefined : nearestBranch(i)
      if (nested !== undefined) return nested.flatMap((e) => explain(schema, raw, e))
      break
    }
    case 'invalid_type':
      if (typeof got === 'number' && schemas.some((s) => basesOf(s, got)[0]?.type === 'string'))
        return as(
          `must be text, not the number ${got}: write "${got}"` +
            (PLAIN_TEXT.has(field) || source !== undefined
              ? ''
              : ` (a length also with its unit, "${got} mm")`),
        )
      break
    case 'invalid_format':
      if (source !== undefined) return as(`${shown(got)} is not an id; ids come from ${source}`)
      return as(`${shown(got)} is not valid here`)
    case 'too_big':
    case 'too_small':
      // a tuple of another length: its form says more than a count
      if (Array.isArray(got) && schemas.some((s) => basesOf(s, got)[0]?.type === 'tuple')) break
      return as(i.message)
    default:
      return as(i.message)
  }
  if (got === undefined)
    return as(
      `is missing: ${wanted === '' ? 'required' : wanted}` +
        (source === undefined ? '' : `, from ${source}`),
    )
  return as(`must be ${wanted === '' ? 'another type' : wanted}, not ${shown(got)}`)
}

/** Keys of `raw` that no schema at their place has (looser than the check of parsed args). */
function strangeKeys(
  schemas: readonly z.ZodType[],
  raw: unknown,
  path: (string | number)[],
  out: (string | number)[][],
): void {
  const down = (value: unknown, seg: string | number) =>
    strangeKeys(
      schemas.flatMap((s) => childSchemas(s, raw, seg)),
      value,
      [...path, seg],
      out,
    )
  if (Array.isArray(raw)) return raw.forEach((v, i) => down(v, i))
  if (!isRecord(raw)) return
  const bases = schemas.flatMap((s) => basesOf(s, raw))
  const closed =
    bases.length > 0 &&
    bases.every(
      (d) => d.type !== 'record' && d.type !== 'any' && d.type !== 'unknown' && !isLoose(d),
    )
  const known = new Set(bases.flatMap((d) => Object.keys(d.shape ?? {})))
  for (const key of Object.keys(raw)) {
    if (known.has(key)) down(raw[key], key)
    else if (closed && known.size > 0) out.push([...path, key])
  }
}

/** `z.looseObject`: takes any key. */
const isLoose = (d: Def): boolean => d.catchall !== undefined && defOf(d.catchall).type !== 'never'

function explainIssues(schema: z.ZodType, raw: unknown, issues: readonly ZodIssue[]): Issue[] {
  const strange: (string | number)[][] = []
  strangeKeys([schema], raw, [], strange)
  const renamed = unknownKeyIssues(schema, raw, strange)
  // `partID` for `partId` is one mistake: the missing key is the renamed one
  const meant = new Set(
    renamed.flatMap((r) =>
      typeof r.params?.['suggestion'] === 'string'
        ? [[...r.path.slice(0, -1), r.params['suggestion']].join('.')]
        : [],
    ),
  )
  const refused = issues
    .filter((i) => i.code !== 'unrecognized_keys')
    .flatMap((i) => explain(schema, raw, i))
    .filter((i) => !(meant.has(i.path.join('.')) && valueAt(raw, i.path) === undefined))
  if (renamed.length + refused.length > 0) return [...renamed, ...refused]
  // refused by the schema alone (a strict object the walk does not see): its own words
  return issues.map((i) => ({
    path: i.path.filter((p): p is string | number => typeof p !== 'symbol'),
    rule: i.code,
    message: i.message,
  }))
}

// ── schema walk ────────────────────────────────────────────────────────────────────────────

interface Def {
  readonly type: string
  readonly shape?: Record<string, z.ZodType>
  readonly innerType?: z.ZodType
  readonly in?: z.ZodType
  readonly getter?: () => z.ZodType
  readonly options?: readonly z.ZodType[]
  readonly discriminator?: string
  readonly element?: z.ZodType
  readonly items?: readonly z.ZodType[]
  readonly rest?: z.ZodType | null
  readonly left?: z.ZodType
  readonly right?: z.ZodType
  readonly entries?: Readonly<Record<string, string | number>>
  readonly values?: readonly unknown[]
  readonly catchall?: z.ZodType
}

/** Is `s` a quantity arg, optional or nullable too? */
function takesQuantity(s: z.ZodType): boolean {
  if (isQuantityArg(s)) return true
  const { innerType } = defOf(s)
  return innerType !== undefined && takesQuantity(innerType)
}

const defOf = (s: z.ZodType): Def => (s as unknown as { _zod: { def: Def } })._zod.def

/**
 * The base schemas `s` may be for the value `raw`: wrappers removed, unions expanded (a
 * discriminated union to the options matching `raw`'s discriminator, if any).
 */
function basesOf(s: z.ZodType, raw: unknown, depth = 0): Def[] {
  if (depth > 20) return []
  // a quantity is said as text; its other forms are what reads return
  if (isQuantityArg(s)) return [{ type: 'string' }]
  const d = defOf(s)
  const inner = (x: z.ZodType | undefined) => (x === undefined ? [] : basesOf(x, raw, depth + 1))
  switch (d.type) {
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'readonly':
    case 'catch':
    case 'nonoptional':
      return inner(d.innerType)
    case 'pipe':
      return inner(d.in)
    case 'lazy':
      return inner(d.getter?.())
    case 'intersection':
      return [...inner(d.left), ...inner(d.right)]
    case 'union': {
      const all = (d.options ?? []).flatMap(inner)
      const disc = d.discriminator
      if (disc === undefined || !isRecord(raw)) return all
      const matching = all.filter((o) => {
        const lit = o.shape?.[disc]
        const values = lit === undefined ? undefined : defOf(lit).values
        return values?.includes(raw[disc]) ?? false
      })
      return matching.length > 0 ? matching : all
    }
    default:
      return [d]
  }
}

/** The schemas of a child (key or index) of the value `raw` of schema `s`. */
function childSchemas(s: z.ZodType, raw: unknown, seg: string | number): z.ZodType[] {
  return basesOf(s, raw).flatMap((d) => {
    const child =
      d.type === 'object' && typeof seg === 'string'
        ? d.shape?.[seg]
        : d.type === 'array'
          ? d.element
          : d.type === 'tuple' && typeof seg === 'number'
            ? (d.items?.[seg] ?? d.rest ?? undefined)
            : undefined
    return child === undefined ? [] : [child]
  })
}

/** The keys of the object at `path` of the args, per the schema (empty when unknown). */
function validKeys(schema: z.ZodType, raw: unknown, path: readonly (string | number)[]): string[] {
  let schemas = [schema]
  let value = raw
  for (const seg of path) {
    schemas = schemas.flatMap((s) => childSchemas(s, value, seg))
    value = isRecord(value) || Array.isArray(value) ? (value as never)[seg] : undefined
  }
  const keys = new Set<string>()
  for (const s of schemas)
    for (const d of basesOf(s, value))
      if (d.type === 'object') for (const k of Object.keys(d.shape ?? {})) keys.add(k)
  return [...keys]
}

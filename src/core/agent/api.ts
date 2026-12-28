/**
 * The generated `dfyom` API of code mode: one `.d.ts` per tool name (args with every field
 * description, the reserved args the tool takes, the result with compact quantities), the whole
 * `index.d.ts`, and `api_search`.
 * Doc: docs/architecture/llm-api.md#the-generated-api
 *
 * Generated from the agent tools (themselves derived from the registries), never hand-written:
 * every tool name is a function, so parity with the tool list is structural.
 */
import { DETAIL_DEFAULT } from './shape'
import { functionSearch, SEARCH_TYPES_BUDGET_CHARS, type SearchHits } from './api-search'
import { nearestFunctions, unknownName } from './nearest'
import { guideTopicsFor } from './primer'
import type { AgentTool, JsonObject } from './tools'
import { jsonSchemaOf, QUANTITY_FORMAT } from '../commands/json-schema'
import { SUMMARY_SCHEMAS } from './summary-types'

export type ApiDetail = 'names' | 'summaries' | 'types'

/** One function of the API. */
export interface ApiFunction {
  /** Registry or session tool name (dotted). */
  readonly name: string
  /** The JS call form: `dfyom.design.pocket.add`. */
  readonly call: string
  readonly summary: string
  /** `<Pascal>` prefix of its types (`DesignPocketAdd`). */
  readonly typeName: string
  /** The function's `.d.ts`: its types and its member of `DfyomFunctions`. */
  readonly types: string
}

export interface ApiSearchArgs {
  readonly query?: string | undefined
  readonly names?: readonly string[] | undefined
  readonly detail?: ApiDetail | undefined
}

export interface ApiSearchResult {
  /** Guide topics about the query (`api_search { guide }`). */
  readonly guides?: readonly string[]
  readonly functions: readonly {
    readonly name: string
    readonly call: string
    readonly summary?: string
    readonly types?: string
  }[]
  /** Matches before the cap. */
  readonly total: number
  /** More matches than returned (refine the query). */
  readonly more: boolean
  /** Names asked for that are no API function. */
  readonly unknown?: readonly string[]
  /** Words of the query that no function has. */
  readonly unmatched?: readonly string[]
  /**
   * What to do next: nothing or not everything matched, or (`detail: "types"` over the cap) how
   * many matches came without types.
   */
  readonly note?: string
}

/** Most functions one `api_search` query returns. */
export const MAX_SEARCH_RESULTS = 40
export { SEARCH_TYPES_BUDGET_CHARS }

/** The API of one instance (built once from its tools). */
export interface AgentApi {
  readonly functions: readonly ApiFunction[]
  byName(name: string): ApiFunction | undefined
  /** `dfyom://api/index.d.ts`: the preamble, every function file and the `dfyom` tree. */
  readonly index: string
  search(args: ApiSearchArgs): ApiSearchResult
}

/** `design.pocket.add` → `DesignPocketAdd`. */
export function pascalName(name: string): string {
  return name
    .split('.')
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('')
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function key(k: string): string {
  return IDENT.test(k) ? k : JSON.stringify(k)
}

/** A JSDoc block (or nothing) at `indent`; `*\/` in text is broken up. */
function doc(lines: readonly string[], indent: string): string {
  const text = lines.filter((l) => l.length > 0).map((l) => l.replaceAll('*/', '*\\/'))
  if (text.length === 0) return ''
  if (text.length === 1 && !text[0]!.includes('\n')) return `${indent}/** ${text[0]} */\n`
  const body = text.flatMap((l) => l.split('\n')).map((l) => `${indent} * ${l}`.trimEnd())
  return `${indent}/**\n${body.join('\n')}\n${indent} */\n`
}

/** A quantity DTO (`{ kind, source, defaultUnit, exact, tolerance? }`): typed `Quantity` in results. */
function isQuantitySchema(node: JsonObject): boolean {
  const p = node['properties']
  return (
    isObject(p) &&
    ['kind', 'source', 'defaultUnit', 'exact'].every((k) => k in p) &&
    Object.keys(p).every((k) => ['kind', 'source', 'defaultUnit', 'exact', 'tolerance'].includes(k))
  )
}

interface Emit {
  /** Prefix of the `$defs` type names (`DesignPocketAddArgs_`). */
  readonly defPrefix: string
  readonly defs: JsonObject
  /** Results: quantity DTOs as `Quantity`. */
  readonly compactQuantities: boolean
}

function literal(v: unknown): string {
  return v === null ? 'null' : JSON.stringify(v)
}

const PRIMITIVE: Readonly<Record<string, string>> = {
  string: 'string',
  number: 'number',
  integer: 'number',
  boolean: 'boolean',
  null: 'null',
}

/** The description of a node, or of the def it refers to. */
function describe(node: JsonObject, e: Emit): string | undefined {
  if (typeof node['description'] === 'string') return node['description']
  const ref = node['$ref']
  if (typeof ref === 'string') {
    const def = e.defs[ref.replace('#/$defs/', '')]
    if (isObject(def) && typeof def['description'] === 'string') return def['description']
  }
  return undefined
}

/** JSON Schema (draft 2020-12, as `compactSchema` writes it) → a TypeScript type. */
export function schemaToTs(node: unknown, e: Emit, indent = ''): string {
  if (node === true || node === undefined) return 'unknown'
  if (node === false) return 'never'
  if (!isObject(node)) return 'unknown'
  const ref = node['$ref']
  if (typeof ref === 'string') {
    const name = ref.replace('#/$defs/', '')
    return ref.startsWith('#/$defs/') ? `${e.defPrefix}${name}` : 'unknown'
  }
  if (e.compactQuantities && isQuantitySchema(node)) return 'Quantity'
  if (node['format'] === QUANTITY_FORMAT) return 'QuantityInput'
  if ('const' in node) return literal(node['const'])
  if (Array.isArray(node['enum'])) return (node['enum'] as unknown[]).map(literal).join(' | ')
  for (const k of ['oneOf', 'anyOf'] as const) {
    const branches = node[k]
    if (Array.isArray(branches) && branches.length > 0) {
      const ts = branches.map((b) => schemaToTs(b, e, indent))
      return [...new Set(ts)].join(' | ')
    }
  }
  if (Array.isArray(node['allOf']))
    return (node['allOf'] as unknown[]).map((b) => `(${schemaToTs(b, e, indent)})`).join(' & ')
  const type = node['type']
  const types = Array.isArray(type) ? (type as string[]) : typeof type === 'string' ? [type] : []
  if (types.length === 0) {
    if (isObject(node['properties'])) return objectTs(node, e, indent)
    if ('items' in node || 'prefixItems' in node) return arrayTs(node, e, indent)
    return 'unknown'
  }
  const parts = types.map((t) =>
    t === 'object'
      ? objectTs(node, e, indent)
      : t === 'array'
        ? arrayTs(node, e, indent)
        : (PRIMITIVE[t] ?? 'unknown'),
  )
  return parts.join(' | ')
}

function arrayTs(node: JsonObject, e: Emit, indent: string): string {
  const prefix = node['prefixItems']
  if (Array.isArray(prefix)) {
    const items = prefix.map((p) => schemaToTs(p, e, indent))
    const rest = node['items']
    return `[${[...items, ...(rest === false || rest === undefined ? [] : [`...${wrap(schemaToTs(rest, e, indent))}[]`])].join(', ')}]`
  }
  const item = schemaToTs(node['items'], e, indent)
  const min = node['minItems']
  const max = node['maxItems']
  if (typeof min === 'number' && min === max && min > 0 && min <= 4)
    return `[${Array.from({ length: min }, () => item).join(', ')}]`
  return `${wrap(item)}[]`
}

function wrap(t: string): string {
  return /^[A-Za-z0-9_$.<>'"]+$/.test(t) || (t.startsWith('{') && t.endsWith('}')) ? t : `(${t})`
}

function objectTs(node: JsonObject, e: Emit, indent: string): string {
  const props = node['properties']
  const extra = node['additionalProperties']
  if (!isObject(props) || Object.keys(props).length === 0) {
    if (isObject(extra)) return `Record<string, ${schemaToTs(extra, e, indent)}>`
    return extra === false ? '{}' : 'Record<string, unknown>'
  }
  const required = new Set(Array.isArray(node['required']) ? (node['required'] as string[]) : [])
  const inner = `${indent}  `
  const lines = Object.entries(props).map(([k, v]) => {
    const sub = isObject(v) ? v : {}
    const d = describe(sub, e)
    const dflt = 'default' in sub ? `Default: ${JSON.stringify(sub['default'])}` : ''
    return `${doc([d ?? '', dflt], inner)}${inner}${key(k)}${required.has(k) ? '' : '?'}: ${schemaToTs(v, e, inner)}`
  })
  if (isObject(extra)) lines.push(`${inner}[key: string]: ${schemaToTs(extra, e, inner)}`)
  return `{\n${lines.join('\n')}\n${indent}}`
}

/** The type aliases of a schema's `$defs`, then its own. */
function aliases(name: string, schema: JsonObject, compactQuantities: boolean): string {
  const defs = isObject(schema['$defs']) ? schema['$defs'] : {}
  const e: Emit = { defPrefix: `${name}_`, defs, compactQuantities }
  const out = [`type ${name} = ${schemaToTs(schema, e)}`]
  for (const [d, s] of Object.entries(defs)) out.push(`type ${name}_${d} = ${schemaToTs(s, e)}`)
  return out.join('\n')
}

/** The reserved args a tool takes (llm-api.md#schemas), as schema properties. */
function reservedArgs(t: AgentTool): JsonObject {
  const out: JsonObject = {}
  const command = t.kind !== 'query' && t.kind !== 'session'
  if (t.scope === 'project' && command)
    out['expectedRevision'] = {
      type: 'integer',
      description:
        'The revision of your last read: a change by someone else since fails with command.conflict',
    }
  if (t.scope === 'project' && t.kind === 'document')
    out['apply'] = {
      type: 'boolean',
      description: 'false leaves the edit pending for dfyom.project.apply() (default true)',
    }
  const detail = DETAIL_DEFAULT.get(t.name)
  if (detail !== undefined)
    out['detail'] = {
      enum: ['summary', 'full'],
      description: `Default "${detail}"`,
    }
  if (t.name === 'plan.toolpath.get') {
    out['from'] = {
      type: 'integer',
      description: 'With detail: "full": the first move (default 0)',
    }
    out['count'] = {
      type: 'integer',
      description: 'With detail: "full": how many moves (default 500, max 5000)',
    }
  }
  return out
}

function withReserved(schema: JsonObject, reserved: JsonObject): JsonObject {
  if (Object.keys(reserved).length === 0) return schema
  const props = isObject(schema['properties']) ? schema['properties'] : {}
  return { ...schema, type: 'object', properties: { ...props, ...reserved } }
}

const SUMMARIZED = new Set([...DETAIL_DEFAULT].filter(([, d]) => d === 'summary').map(([n]) => n))

function kindLine(t: AgentTool): string {
  return t.description
}

/** One function's `.d.ts`. */
export function functionTypes(t: AgentTool): ApiFunction {
  const typeName = pascalName(t.name)
  const args = withReserved(t.fullInputSchema, reservedArgs(t))
  const props = isObject(args['properties']) ? args['properties'] : {}
  const union = ['oneOf', 'anyOf', 'allOf'].some((k) => Array.isArray(args[k]))
  const hasArgs = union || Object.keys(props).length > 0
  const required = union || (Array.isArray(args['required']) && args['required'].length > 0)
  const argsParam = hasArgs ? `args${required ? '' : '?'}: ${typeName}Args` : 'args?: {}'
  // a summary with a type of its own has an overload; others are typed loosely
  const summary = SUMMARY_SCHEMAS.get(t.name)
  const result =
    summary !== undefined
      ? `${typeName}Summary`
      : SUMMARIZED.has(t.name)
        ? `Summarized<${typeName}Result>`
        : `${typeName}Result`
  const fn = JSON.stringify(t.name)
  // first: TypeScript takes the first overload that fits
  const full =
    summary === undefined
      ? ''
      : `${fn}(args: ${typeName}Args & { detail: "full" }): Promise<${typeName}Result>\n  `
  const call = `dfyom.${t.name}`
  const lines = [
    `// ${call}`,
    ...(hasArgs ? [aliases(`${typeName}Args`, args, false)] : []),
    ...(summary === undefined
      ? []
      : [aliases(`${typeName}Summary`, jsonSchemaOf(summary, 'output'), true)]),
    aliases(`${typeName}Result`, t.outputSchema, true),
    `interface DfyomFunctions {`,
    `${doc([kindLine(t), `Call: await ${call}(${hasArgs ? '{ … }' : ''})`], '  ')}  ${full}${fn}(${argsParam}): Promise<${result}>`,
    `}`,
  ]
  return { name: t.name, call, summary: t.description, typeName, types: `${lines.join('\n')}\n` }
}

const PREAMBLE = `// The dfyom API of code mode (generated; docs/architecture/llm-api.md#the-generated-api).
// A script is the body of an async function: await dfyom calls, return the result.

/** A quantity in a result: the number (mm, deg, mm/min, rpm, W) when entered as one, else its source and value. */
type Quantity = number | { source: string; value: number; tolerance?: { upper: number; lower: number } }

/** A quantity in an arg: text with its unit ("6 mm", "1/4\\"", "30°") or a formula; also a Quantity as a result gave it. A length or feed of an inch project is never a bare number. */
type QuantityInput = string | Quantity

/** A summarized read: a summary unless called with detail: "full" (then the full record). */
type Summarized<Full> = Full | Record<string, unknown>

/** A failed call: thrown into the script; catch it like any error. */
declare class DfyomError extends Error {
  /** The error code (input.malformed, command.conflict, permission.denied, …). */
  readonly code: string
  readonly issues: { path: (string | number)[]; rule: string; message: string; params?: Record<string, unknown> }[]
  readonly retryable: boolean
  /** The API function that failed. */
  readonly call: string
}

/** Each call is one log line of the script's result (200 lines kept). */
declare const console: {
  log(...data: unknown[]): void
  info(...data: unknown[]): void
  warn(...data: unknown[]): void
  error(...data: unknown[]): void
}
`

interface Tree {
  [segment: string]: Tree | string
}

function treeTs(tree: Tree, indent: string): string {
  const inner = `${indent}  `
  const lines = Object.entries(tree).map(([k, v]) =>
    typeof v === 'string'
      ? `${inner}${key(k)}: DfyomFunctions[${JSON.stringify(v)}]`
      : `${inner}${key(k)}: ${treeTs(v, inner)}`,
  )
  return `{\n${lines.join('\n')}\n${indent}}`
}

/** The `dfyom` tree; throws if a name is a prefix path of another (a generator bug). */
function tree(names: readonly string[]): Tree {
  const root: Tree = {}
  for (const name of names) {
    const segs = name.split('.')
    let node = root
    for (const s of segs.slice(0, -1)) {
      const next = node[s]
      if (typeof next === 'string') throw new Error(`api: ${name} is under the function ${next}`)
      node = node[s] = next ?? {}
    }
    const last = segs.at(-1)!
    if (last in node) throw new Error(`api: ${name} is also a namespace`)
    node[last] = name
  }
  if ('progress' in root) throw new Error('api: a tool area named progress')
  return root
}

/** What a query without a full match says, so that nobody takes a near match for the answer. */
function matchNote(hits: SearchHits): string[] {
  if (hits.found.length === 0)
    return [
      'no function has these words: try a plainer one or the thing it is about (pocket, hole, edge, tool, clamp, plan); a search without query lists every name',
    ]
  if (hits.complete) return []
  return ['no function has every word of the query: these are the nearest, not a sure answer']
}

/** The API of `tools` (every agent tool; the code tools are not among them). */
export function buildApi(tools: readonly AgentTool[]): AgentApi {
  const functions = tools.map(functionTypes)
  const byName = new Map(functions.map((f) => [f.name, f]))
  const types = new Set(functions.map((f) => f.typeName))
  if (types.size !== functions.length) throw new Error('api: two names give one type name')
  const t = tree(functions.map((f) => f.name))
  let index: string | undefined
  const lookup = functionSearch(tools)
  const names = functions.map((f) => f.name)
  return {
    functions,
    byName: (name) => byName.get(name),
    get index() {
      return (index ??= [
        PREAMBLE,
        ...functions.map((f) => f.types),
        `/** The DFYOM API: every tool as an async function (registry name = path). */\ndeclare const dfyom: ${treeTs(t, '').slice(0, -1)}  /** Reports progress to the client (with a progressToken). */\n  progress(done: number, total?: number, label?: string): void\n}\n`,
      ].join('\n'))
    },
    search(args) {
      const asked = args.names
      const query = args.query?.trim() ?? ''
      const detail = args.detail ?? (asked !== undefined ? 'types' : 'names')
      let found: ApiFunction[]
      let unknown: string[] = []
      let hits: SearchHits | undefined
      if (asked !== undefined) {
        found = asked.map((n) => byName.get(n)).filter((f): f is ApiFunction => f !== undefined)
        unknown = asked.filter((n) => !byName.has(n))
      } else if (query.length > 0) {
        hits = lookup(query)
        found = hits.found.map((i) => functions[i]!)
      } else found = functions
      const capped =
        asked !== undefined || query.length === 0 ? found : found.slice(0, MAX_SEARCH_RESULTS)
      let typed = 0
      let chars = 0
      if (detail === 'types')
        for (const f of capped) {
          if (typed > 0 && chars + f.types.length > SEARCH_TYPES_BUDGET_CHARS) break
          chars += f.types.length
          typed += 1
        }
      const untyped = detail === 'types' ? capped.length - typed : 0
      const guides = hits === undefined ? [] : guideTopicsFor(query)
      const notes = [
        ...(hits === undefined ? [] : matchNote(hits)),
        ...unknown.map((name) => unknownName(name, nearestFunctions(name, names))),
        ...(untyped > 0
          ? [
              `types of the first ${typed} only (${SEARCH_TYPES_BUDGET_CHARS} chars per search); ${untyped} more without: narrow your query, or ask for the few you need by names`,
            ]
          : []),
      ]
      return {
        functions: capped.map((f, i) => ({
          name: f.name,
          call: f.call,
          ...(detail === 'names' ? {} : { summary: f.summary }),
          ...(detail === 'types' && i < typed ? { types: f.types } : {}),
        })),
        total: found.length,
        more: capped.length < found.length,
        ...(guides.length > 0 ? { guides } : {}),
        ...(unknown.length > 0 ? { unknown } : {}),
        ...(hits !== undefined && hits.unmatched.length > 0 ? { unmatched: hits.unmatched } : {}),
        ...(notes.length > 0 ? { note: notes.join('. ') } : {}),
      }
    },
  }
}

const built = new WeakMap<readonly AgentTool[], AgentApi>()

/** The API of an instance's tools, built once per tool list. */
export function apiOf(tools: readonly AgentTool[]): AgentApi {
  let api = built.get(tools)
  if (api === undefined) built.set(tools, (api = buildApi(tools)))
  return api
}

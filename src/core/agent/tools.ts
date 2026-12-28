/**
 * Agent tools derived from the registries: name mapping, descriptors with `expectedRevision`,
 * annotations, the `--areas` filter and compact schemas (shared `$defs`).
 * Doc: docs/architecture/llm-api.md#exposure-commands-and-queries-as-mcp-tools
 *
 * Never hand-written: every command and query of both registries is a tool, plus the session
 * tools (`SESSION_TOOLS`), so parity with the UI is structural.
 */
import { z } from 'zod'
import { None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import type { AnyCommand, AnyQueryDef } from '../commands/define'
import { QUANTITY_FORMAT, toolDescriptor, type ToolDescriptor } from '../commands/json-schema'
import type { Registry } from '../commands/registry'
import { OPERATION_ID_PATTERN, RECORD_ID_PATTERN } from '../design/part.dto'
import { OPERATION_OR_PASS_PATTERN } from '../plan/plan.dto'
import { FEATURE_ID_PATTERN } from '../design/feature.dto'
import { SHAPE_ID_PATTERN } from '../design/shape.dto'
import { ITEM_ID_PATTERN } from '../library/item'
import { PROJECT_KEY } from '../project/storage'
import { isListed } from './listing'

export type JsonObject = Record<string, unknown>

/** Where a tool runs: the app-scope dispatcher, the bound project's, or the session itself. */
export type ToolScope = 'app' | 'project' | 'session'

/** MCP tool annotations (hints for clients), derived from the definition, never hand-set. */
export interface ToolAnnotations {
  readonly readOnlyHint?: boolean
  readonly destructiveHint?: boolean
  readonly idempotentHint?: boolean
  readonly openWorldHint?: boolean
}

export interface AgentTool {
  /** Registry name (dotted); the CLI uses it. */
  readonly name: string
  /** MCP name: `.` → `_`. */
  readonly mcpName: string
  readonly scope: ToolScope
  /** First name segment (`design`, `plan`, …), for `--areas`. */
  readonly area: string
  readonly kind: AnyCommand['kind'] | 'query' | 'session'
  readonly description: string
  /** As listed in `tools/list`: args in `listedArgs` are sketches (llm-api.md#schemas). */
  readonly inputSchema: JsonObject
  /** Every arg in full; served by `dfyom://schema/{name}` and `dfyom tools`. */
  readonly fullInputSchema: JsonObject
  /** Served by `dfyom://schema/{name}` and `dfyom tools`, never listed in `tools/list`. */
  readonly outputSchema: JsonObject
  readonly annotations: ToolAnnotations
  /** false: callable, but not in `tools/list` (`isListed`). */
  readonly listed?: false
}

/** A tool that is not a registry entry: it acts on the session (docs: #session-tools). */
export interface SessionToolDef {
  readonly name: string
  readonly summary: string
  readonly args: z.ZodType
  readonly result: z.ZodType
  /** Default: read-only and idempotent (waits and reads); `project.bind` changes the session. */
  readonly annotations?: ToolAnnotations
}

/** Areas always listed, whatever `--areas` says (with the session tools). */
export const ALWAYS_LISTED_AREAS = ['history', 'job'] as const

/**
 * Budget of the serialized `tools/list` result (all tools), in characters: measured 76.6 K for
 * 85 tools in 3.10 (the doc's 60 K target is not reachable without dropping field
 * descriptions; docs/architecture/llm-api.md#implementation-task-310). v0.2: 77.3 K for 89 tools
 * after the reserved keys left the schemas; 79.6 K after D20, E1, A4 and R2, raised to 100 K
 * for the rest of v0.2's commands (decision D21 in docs/plans/archive/v0.2.md). v0.4: 98.8 K for 111
 * tools at the end of v0.3; raised to 120 K for v0.4's feature tools (Q32 option A, task M1 in
 * docs/plans/archive/v0.4.md), new tools designed folded (`get` as a `list` filter). Hardening A8: 106.8 K
 * for 124 tools after `withoutValidationOnlyKeywords` and shared descriptions moved to the primer.
 * Hardening headroom work: 119.9 → 100.7 K for 133 tools (listed sketches, no id/name
 * descriptions, sharing only where it pays, equivalent short forms, no hints beside readOnlyHint).
 * Headroom 2: 119.3 → 110.3 K for 150 tools ("Args as <add tool>" on update tools, `enum`
 * without `type`, descriptions the primer says).
 * Headroom 6: 119,989 → 114,708 for 162 tools (the listing form without implied types, no hints at
 * the MCP default, descriptions the primer says; DF602's hole texts restored).
 * PF0 (proposal-stock-and-part.md#room-pf0): 119,961 → 119,273 (workholding items in the full
 * schema, the heatsink recipe in the primer). PF1 (the part frame): → 119,643.
 * DF1511: 119,992 for 168 tools; 14 left the listing for good, `api_search`, `execute` and `confirm`
 * joined it: 105,910 for 157
 * (listing.ts says what to leave out next: that is the way to make room, not this number).
 * Raise it deliberately.
 */
export const TOOLS_LIST_BUDGET_CHARS = 120_000

/**
 * Reserved arg of every project-scope command (decision 12); the adapter strips it. Not in the
 * tool schemas: the primer explains it once (size budget, llm-api.md#schemas).
 */
export const EXPECTED_REVISION = 'expectedRevision'

/**
 * Reserved arg of every project-scope document command: `false` leaves the change pending for a
 * later `project_apply` (docs/architecture/apply.md#agents-mcp-and-cli); the adapter strips it.
 * Not in the tool schemas: the primer explains it once; misuse names the accepting tools.
 */
export const APPLY_KEY = 'apply'

/** `design.pocket.add` → `design_pocket_add`. Registry names contain no `_`, so it is bijective. */
export function toMcpName(name: string): string {
  return name.replaceAll('.', '_')
}

export function fromMcpName(mcpName: string): string {
  return mcpName.replaceAll('_', '.')
}

const KIND_LINES = {
  document: 'Undoable.',
  effect: 'Not undoable (app data).',
  job: 'Starts a job.',
} as const

function describe(def: AnyCommand | AnyQueryDef, kind: AgentTool['kind']): string {
  const lines = [def.summary]
  if (kind === 'effect' && 'readOnly' in def && def.readOnly === true) lines.push('Read-only.')
  else if (kind === 'effect' && 'machine' in def && def.machine) lines.push('Not undoable.')
  else if (kind === 'document' || kind === 'effect' || kind === 'job') lines.push(KIND_LINES[kind])
  if ('machine' in def && def.machine) lines.push('Affects a machine.')
  if ('urgent' in def && def.urgent === true) lines.push('Runs immediately, past the queue.')
  return lines.join(' ')
}

function hasConfirm(schema: JsonObject): boolean {
  const props = schema['properties']
  return typeof props === 'object' && props !== null && 'confirm' in props
}

/** Docs: #annotations-and-server-instructions. */
export function annotationsOf(
  def: AnyCommand | AnyQueryDef,
  inputSchema: JsonObject,
): ToolAnnotations {
  if (!('kind' in def)) return { readOnlyHint: true, idempotentHint: true }
  const out: { -readonly [K in keyof ToolAnnotations]: ToolAnnotations[K] } = {}
  if (def.kind === 'effect' && def.readOnly === true) {
    out.readOnlyHint = true
    out.idempotentHint = true
  } else if (def.kind === 'document' || def.kind === 'builtin') out.destructiveHint = false
  else out.destructiveHint = hasConfirm(inputSchema) || def.machine
  if (def.machine) out.openWorldHint = true
  return out
}

function registryTool(
  def: AnyCommand | AnyQueryDef,
  scope: ToolScope,
  d: ToolDescriptor,
  sources: readonly JsonObject[],
  argsAs: string,
): AgentTool {
  const kind: AgentTool['kind'] = 'kind' in def ? def.kind : 'query'
  const listed = withoutRepeatedDescriptions(d.listedInputSchema, sources)
  const repeats = JSON.stringify(listed) !== JSON.stringify(d.listedInputSchema)
  return {
    name: def.name,
    mcpName: toMcpName(def.name),
    scope,
    area: def.name.split('.')[0] ?? def.name,
    kind,
    description: describe(def, kind) + (repeats ? ` Args as ${argsAs}.` : ''),
    // The reserved keys (expectedRevision, apply) are not listed: the primer explains them
    // once, the session strips them (docs/architecture/llm-api.md#schemas).
    inputSchema: compactSchema(listed),
    fullInputSchema: compactSchema(d.inputSchema),
    outputSchema: compactSchema(d.outputSchema),
    annotations: annotationsOf(def, d.inputSchema),
    ...(isListed(def) ? {} : { listed: false as const }),
  }
}

/** A tool (or one arg of it) whose listed field descriptions another tool repeats. */
export interface DescriptionSource {
  readonly tool: string
  /** The arg whose schema (an array arg's item) has the fields; absent: the tool's args. */
  readonly arg?: string
}

/** The design operation adds whose args `plan.design.operation.update` repeats. */
const DESIGN_OPERATION_ADDS = [
  'design.facing.add',
  'design.pocket.add',
  'design.drilling.add',
  'design.profile.add',
] as const

/**
 * EB1: the chamfer's fields are listed once, on `design.edgeBreak.add` (its args and a target's),
 * since `design.chamfer.add` left the listing (proposal-edge-finishes.md § Agent API).
 */
const EDGE_BREAK_SOURCES: readonly DescriptionSource[] = [
  { tool: 'design.edgeBreak.add' },
  { tool: 'design.edgeBreak.add', arg: 'targets' },
]

/**
 * Where a tool's repeated field descriptions are listed (docs: #schemas, "Args as"): `X.update`
 * repeats `X.add`, `plan.design.operation.update` the design operation adds,
 * `design.shape.item.update` an item of `design.shape.add`. Returns the sources and the text
 * after "Args as".
 */
export function describedOn(
  name: string,
  names: ReadonlySet<string>,
): { readonly sources: DescriptionSource[]; readonly argsAs: string } {
  const edgeBreak = names.has('design.edgeBreak.add') ? EDGE_BREAK_SOURCES : []
  if (name === 'plan.design.operation.update')
    return {
      sources: [
        ...DESIGN_OPERATION_ADDS.filter((n) => names.has(n)).map((tool) => ({ tool })),
        ...edgeBreak,
      ],
      argsAs: 'design.<kind>.add',
    }
  if (name === 'design.chamfer.update' && edgeBreak.length > 0)
    return { sources: [...edgeBreak], argsAs: 'design.edgeBreak.add' }
  if (name === 'library.machine.settings.import' && names.has('library.machine.settings.preview'))
    return {
      sources: [{ tool: 'library.machine.settings.preview' }],
      argsAs: 'library.machine.settings.preview',
    }
  if (name === 'design.reference.update' && names.has('design.reference.import'))
    return { sources: [{ tool: 'design.reference.import' }], argsAs: 'design.reference.import' }
  if (name === 'design.shape.item.update' && names.has('design.shape.add'))
    return {
      sources: [{ tool: 'design.shape.add', arg: 'items' }],
      argsAs: 'design.shape.add items',
    }
  const add = name.endsWith('.update') ? `${name.slice(0, -'.update'.length)}.add` : undefined
  if (add === undefined || !names.has(add)) return { sources: [], argsAs: '' }
  return { sources: [{ tool: add }], argsAs: add }
}

/** The listed schema a source names: the tool's args, or one arg's (an array's item). */
function sourceSchema(listed: ReadonlyMap<string, JsonObject>, s: DescriptionSource): JsonObject {
  const root = listed.get(s.tool) ?? {}
  if (s.arg === undefined) return root
  const props = root['properties']
  const arg = isObject(props) ? props[s.arg] : undefined
  if (!isObject(arg)) return {}
  const items = arg['items']
  return isObject(items) ? items : arg
}

/** A schema's properties, also those of its `oneOf`/`anyOf` branches (an item union). */
function propertiesOf(node: JsonObject): JsonObject[] {
  const out: JsonObject[] = []
  const own = node['properties']
  if (isObject(own)) out.push(own)
  for (const k of ['oneOf', 'anyOf']) {
    const branches = node[k]
    if (Array.isArray(branches))
      for (const b of branches as unknown[])
        if (isObject(b) && isObject(b['properties'])) out.push(b['properties'])
  }
  return out
}

/**
 * The schema without the field descriptions that a source schema gives the same field (same
 * property path, same text; a union source's branches count): an update tool lists them once,
 * on its add tool, and says "Args as <add tool>." (docs/architecture/llm-api.md#schemas). Types,
 * enums and required keys stay; only descriptions go.
 */
export function withoutRepeatedDescriptions(
  schema: JsonObject,
  sources: readonly JsonObject[],
): JsonObject {
  if (sources.length === 0) return schema
  const strip = (node: JsonObject, srcs: readonly JsonObject[], root: boolean): JsonObject => {
    const out: JsonObject = { ...node }
    const desc = out['description']
    // a sketch's "As <tool> <arg>" is its contract: it stays
    if (
      !root &&
      typeof desc === 'string' &&
      !desc.startsWith('As ') &&
      srcs.some((s) => s['description'] === desc)
    )
      delete out['description']
    const props = out['properties']
    if (isObject(props)) {
      out['properties'] = Object.fromEntries(
        Object.entries(props).map(([k, v]) => {
          if (!isObject(v)) return [k, v]
          const sub = srcs
            .flatMap(propertiesOf)
            .map((p) => p[k])
            .filter(isObject)
          return [k, sub.length === 0 ? v : strip(v, sub, false)]
        }),
      )
    }
    const items = out['items']
    if (isObject(items)) {
      const sub = srcs.map((s) => s['items']).filter(isObject)
      if (sub.length > 0) out['items'] = strip(items, sub, false)
    }
    return out
  }
  return strip(schema, sources, true)
}

function sessionTool(def: SessionToolDef): AgentTool {
  const input = compactSchema(z.toJSONSchema(def.args, { io: 'input' }) as JsonObject)
  return {
    name: def.name,
    mcpName: toMcpName(def.name),
    scope: 'session',
    area: def.name.split('.')[0] ?? def.name,
    kind: 'session',
    description: def.summary,
    inputSchema: input,
    fullInputSchema: input,
    outputSchema: compactSchema(z.toJSONSchema(def.result, { io: 'output' }) as JsonObject),
    annotations: def.annotations ?? { readOnlyHint: true, idempotentHint: true },
  }
}

interface Registries {
  readonly app: Registry
  readonly project: Registry
}

interface ToolEntry {
  readonly def: AnyCommand | AnyQueryDef
  readonly scope: ToolScope
}

/** The registry entries that are tools, in the order of the tools. */
function toolEntries(registries: Registries): ToolEntry[] {
  return (['app', 'project'] as const).flatMap((scope) =>
    [...registries[scope].commands, ...registries[scope].queries]
      // UI-first commands are no tools (v0.5 Q229, CommandMeta.agentTool)
      .filter((def) => !('agentTool' in def && def.agentTool === false))
      .map((def) => ({ def, scope })),
  )
}

/** Makes the tools of `entries` one by one; a schema is only made for a tool that needs it. */
function toolMaker(entries: readonly ToolEntry[]): (e: ToolEntry) => AppResult<AgentTool> {
  // only listed tools say a field once for the others (an unlisted one's text is not seen)
  const names = new Set(entries.filter((e) => isListed(e.def)).map((e) => e.def.name))
  const byName = new Map(entries.map((e) => [e.def.name, e.def]))
  const made = new Map<string, AppResult<ToolDescriptor>>()
  const descriptor = (def: AnyCommand | AnyQueryDef): AppResult<ToolDescriptor> => {
    let d = made.get(def.name)
    if (d === undefined) made.set(def.name, (d = toolDescriptor(def)))
    return d
  }
  return ({ def, scope }) => {
    const own = descriptor(def)
    if (own.isErr()) return own
    const { sources, argsAs } = describedOn(def.name, names)
    const listed = new Map<string, JsonObject>()
    for (const { tool } of sources) {
      const source = byName.get(tool)
      if (source === undefined) continue
      const d = descriptor(source)
      if (d.isErr()) return d
      listed.set(tool, d.unwrap().listedInputSchema)
    }
    const schemas = sources.map((src) => sourceSchema(listed, src))
    return Ok(registryTool(def, scope, own.unwrap(), schemas, argsAs))
  }
}

/**
 * Every tool: app-scope commands and queries, project-scope commands and queries, then the
 * session tools. A schema that is not JSON-representable → `internal.unexpected` (a bug).
 * Takes about a second: a caller that needs one tool or the names asks for those below.
 */
export function buildAgentTools(
  registries: Registries,
  sessionTools: readonly SessionToolDef[],
): AppResult<AgentTool[]> {
  const entries = toolEntries(registries)
  const make = toolMaker(entries)
  const out: AgentTool[] = []
  for (const e of entries) {
    const tool = make(e)
    if (tool.isErr()) return tool
    out.push(tool.unwrap())
  }
  for (const def of sessionTools) out.push(sessionTool(def))
  return Ok(out)
}

/**
 * The tool `name` as `buildAgentTools` makes it, without making the others (PF10: a CLI command
 * calls one). `None`: no such tool.
 */
export function buildAgentTool(
  registries: Registries,
  sessionTools: readonly SessionToolDef[],
  name: string,
): AppResult<Option<AgentTool>> {
  const entries = toolEntries(registries)
  const entry = entries.find((e) => e.def.name === name)
  if (entry !== undefined) return toolMaker(entries)(entry).map(Some)
  const session = sessionTools.find((t) => t.name === name)
  return Ok(session === undefined ? None : Some(sessionTool(session)))
}

/** The names of `buildAgentTools`, in its order. */
export function agentToolNames(
  registries: Registries,
  sessionTools: readonly SessionToolDef[],
): string[] {
  return [...toolEntries(registries).map((e) => e.def.name), ...sessionTools.map((t) => t.name)]
}

/** `--areas design,plan`: those areas plus the session tools and `history`/`job` (always). */
export function filterAreas(
  tools: readonly AgentTool[],
  areas: readonly string[] | undefined,
): AgentTool[] {
  if (areas === undefined || areas.length === 0) return [...tools]
  const keep = new Set<string>([...areas, ...ALWAYS_LISTED_AREAS])
  return tools.filter((t) => t.scope === 'session' || keep.has(t.area))
}

/**
 * The annotations as listed: beside `readOnlyHint: true` the MCP spec gives `destructiveHint` and
 * `idempotentHint` no meaning, so they are left out; a hint at the spec's default
 * (`destructiveHint: true`, `openWorldHint: true`) is left out too, an absent hint means it
 * (headroom 6; docs: #annotations-and-server-instructions).
 */
export function listedAnnotations(a: ToolAnnotations): ToolAnnotations {
  const { destructiveHint: d, idempotentHint: i, openWorldHint: o, ...rest } = a
  const out: { -readonly [K in keyof ToolAnnotations]: ToolAnnotations[K] } = { ...rest }
  if (a.readOnlyHint !== true) {
    if (d === false) out.destructiveHint = false
    if (i === true) out.idempotentHint = true
  }
  if (o === false) out.openWorldHint = false
  return out
}

/** A `tools/list` entry: no `title`, no `outputSchema` (decision 2), no empty `annotations`. */
export interface McpToolEntry {
  readonly name: string
  readonly description: string
  readonly inputSchema: { type: 'object'; [k: string]: unknown }
  readonly annotations?: ToolAnnotations
}

/** One `tools/list` entry: the listed schema in its listing form (`withoutImpliedTypes`). */
export function mcpToolEntry(
  name: string,
  description: string,
  inputSchema: JsonObject,
  annotations: ToolAnnotations,
): McpToolEntry {
  const hints = listedAnnotations(annotations)
  return {
    name,
    description,
    inputSchema: withoutImpliedTypes(inputSchema) as McpToolEntry['inputSchema'],
    ...(Object.keys(hints).length > 0 ? { annotations: hints } : {}),
  }
}

/** The `tools/list` entries (docs/architecture/llm-api.md#schemas). */
export function mcpToolList(tools: readonly AgentTool[]): McpToolEntry[] {
  return tools
    .filter((t) => t.listed !== false)
    .map((t) => mcpToolEntry(t.mcpName, t.description, t.inputSchema, t.annotations))
}

/**
 * The listing form of a schema (headroom 6, docs/architecture/llm-api.md#schemas): below the root
 * (MCP wants `type: 'object'` there), `type: 'object'` beside `properties` or
 * `additionalProperties` and `type: 'array'` beside `items` or `prefixItems` are left out, since
 * those keywords say the type to a reader; `propertyNames: { type: 'string' }` (every property
 * name is a string) too. Only the listing: the full schemas (`dfyom://schema/{name}`, the typed
 * API, output schemas) keep every `type`, and the commands validate the args in full.
 */
export function withoutImpliedTypes(node: JsonObject, root = true): JsonObject {
  const rec = (c: JsonObject) => withoutImpliedTypes(c, false)
  const out = mapChildren(node, rec)
  const defs = out['$defs']
  if (isObject(defs))
    out['$defs'] = Object.fromEntries(
      Object.entries(defs).map(([k, v]) => [k, isObject(v) ? rec(v) : v]),
    )
  const pn = out['propertyNames']
  if (isObject(pn) && Object.keys(pn).length === 1 && pn['type'] === 'string')
    delete out['propertyNames']
  if (root) return out
  const t = out['type']
  if (
    (t === 'object' && ('properties' in out || 'additionalProperties' in out)) ||
    (t === 'array' && ('items' in out || 'prefixItems' in out))
  )
    delete out['type']
  return out
}

// ---------------------------------------------------------------------------
// Compact schemas: repeated sub-schemas become `$defs` (`$ref`), `$schema` is dropped (MCP's
// default dialect is 2020-12, which allows siblings of `$ref`, so per-use descriptions stay).

/** Sub-schemas at least this long (serialized, without description) are shared if repeated. */
const SHARE_MIN_CHARS = 30

const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function withoutDescription(node: JsonObject): JsonObject {
  const { description: _d, ...rest } = node
  return rest
}

/** Child schema positions of a node (values that are schemas). */
function children(node: JsonObject): JsonObject[] {
  const out: JsonObject[] = []
  for (const [k, v] of Object.entries(node)) {
    if (k === 'properties' || k === '$defs' || k === 'patternProperties') {
      if (isObject(v)) for (const c of Object.values(v)) if (isObject(c)) out.push(c)
    } else if (k === 'items' || k === 'additionalProperties' || k === 'not') {
      if (isObject(v)) out.push(v)
    } else if (k === 'anyOf' || k === 'oneOf' || k === 'allOf' || k === 'prefixItems') {
      if (Array.isArray(v)) for (const c of v) if (isObject(c)) out.push(c)
    }
  }
  return out
}

function mapChildren(node: JsonObject, fn: (c: JsonObject) => JsonObject): JsonObject {
  const out: JsonObject = {}
  for (const [k, v] of Object.entries(node)) {
    if ((k === 'properties' || k === 'patternProperties') && isObject(v))
      out[k] = Object.fromEntries(Object.entries(v).map(([p, c]) => [p, isObject(c) ? fn(c) : c]))
    else if ((k === 'items' || k === 'additionalProperties' || k === 'not') && isObject(v))
      out[k] = fn(v)
    else if (
      (k === 'anyOf' || k === 'oneOf' || k === 'allOf' || k === 'prefixItems') &&
      Array.isArray(v)
    )
      out[k] = v.map((c: unknown) => (isObject(c) ? fn(c) : c))
    else out[k] = v
  }
  return out
}

/**
 * Drops Zod's `.int()` bounds `±Number.MAX_SAFE_INTEGER`: they say nothing an agent needs (the
 * command validates anyway) and repeat on every integer field.
 */
export function withoutSafeIntBounds(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutSafeIntBounds)
  if (!isObject(node)) return node
  const out: JsonObject = {}
  for (const [k, v] of Object.entries(node)) {
    if (k === 'maximum' && v === Number.MAX_SAFE_INTEGER) continue
    if (k === 'minimum' && v === Number.MIN_SAFE_INTEGER) continue
    out[k] = withoutSafeIntBounds(v)
  }
  return out
}

/**
 * Id patterns of records an agent only ever passes back (ids come from results; the server
 * generates them): the listing drops them, the command still validates and names the field.
 */
const RECORD_ID_PATTERNS = new Set(
  [
    RECORD_ID_PATTERN,
    ITEM_ID_PATTERN,
    PROJECT_KEY,
    OPERATION_ID_PATTERN,
    FEATURE_ID_PATTERN,
    SHAPE_ID_PATTERN,
    OPERATION_OR_PASS_PATTERN,
  ].map((r) => r.source),
)

/** Strings at least this long are never hit by a sensible value; the bound is not listed. */
const LISTED_MAX_LENGTH_BELOW = 120
/** Lists at least this long are never hit by a sensible call; the bound is not listed. */
const LISTED_MAX_ITEMS_BELOW = 500

/**
 * Drops keywords that only guard the server, never guide a call (the command validates anyway
 * and names the field, docs/architecture/llm-api.md#implementation-task-310): record-id
 * patterns, `minLength: 1`, `maxLength` from 120 up (names, quantity strings, notes, pasted
 * text), `additionalProperties: false` beside listed properties (strict objects: the listed
 * keys are the ones to send) and, like the string bounds (headroom 6), `minItems: 1` and
 * `maxItems` from 500 up unless they fix a tuple's length. Enums, consts, required keys, item
 * counts and short length limits stay.
 */
export function withoutValidationOnlyKeywords(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutValidationOnlyKeywords)
  if (!isObject(node)) return node
  const out: JsonObject = {}
  const props = node['properties']
  const listsProps = isObject(props) && Object.keys(props).length > 0
  for (const [k, v] of Object.entries(node)) {
    if (k === 'additionalProperties' && v === false && listsProps) continue
    if (k === 'pattern' && typeof v === 'string' && RECORD_ID_PATTERNS.has(v)) continue
    if (k === 'minLength' && v === 1) continue
    if (k === 'maxLength' && typeof v === 'number' && v >= LISTED_MAX_LENGTH_BELOW) continue
    const tuple = node['minItems'] === node['maxItems']
    if (k === 'minItems' && v === 1 && !tuple) continue
    if (k === 'maxItems' && typeof v === 'number' && v >= LISTED_MAX_ITEMS_BELOW && !tuple) continue
    out[k] = withoutValidationOnlyKeywords(v)
  }
  return out
}

/**
 * A tuple of equal items (`[x, y]` points: `prefixItems: [A, A], items: false`, `minItems` =
 * `maxItems` = 2) as the equivalent array of A with that length (JSON Schema 2020-12), shorter on
 * every point of every tool (docs/architecture/llm-api.md#implementation-task-310).
 */
export function withHomogeneousTuples(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withHomogeneousTuples)
  if (!isObject(node)) return node
  const out: JsonObject = {}
  for (const [k, v] of Object.entries(node)) out[k] = withHomogeneousTuples(v)
  const p = out['prefixItems']
  if (
    Array.isArray(p) &&
    p.length > 0 &&
    out['items'] === false &&
    out['minItems'] === p.length &&
    out['maxItems'] === p.length &&
    p.every((x) => JSON.stringify(x) === JSON.stringify(p[0]))
  ) {
    const { prefixItems: _p, ...rest } = out
    return { ...rest, items: p[0] as JsonObject }
  }
  return out
}

/**
 * `{ type: 'string', const: 'x' }` → `{ const: 'x' }`: a `const` already fixes the type, so the
 * schema accepts exactly the same values (docs/architecture/llm-api.md#schemas, compact emission).
 */
export function withoutConstTypes(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutConstTypes)
  if (!isObject(node)) return node
  const out: JsonObject = {}
  for (const [k, v] of Object.entries(node)) out[k] = withoutConstTypes(v)
  const c = out['const']
  const t = out['type']
  const jsonType = c === null ? 'null' : typeof c === 'number' ? 'number' : typeof c
  if (
    'const' in out &&
    typeof t === 'string' &&
    (t === jsonType || (t === 'integer' && Number.isInteger(c)))
  ) {
    const { type: _t, ...rest } = out
    return rest
  }
  return out
}

/**
 * `{ type: 'string', enum: ['a', 'b'] }` → `{ enum: ['a', 'b'] }` when every enum value has one of
 * the listed types (a nullable type array with `null` in the enum too): the enum alone accepts
 * exactly the same values, as `const` does (docs/architecture/llm-api.md#schemas).
 */
export function withoutEnumTypes(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutEnumTypes)
  if (!isObject(node)) return node
  const out: JsonObject = {}
  for (const [k, v] of Object.entries(node)) out[k] = withoutEnumTypes(v)
  const e = out['enum']
  const t = out['type']
  const types = typeof t === 'string' ? [t] : Array.isArray(t) ? t : undefined
  if (!Array.isArray(e) || e.length === 0 || types === undefined) return out
  const hasType = (v: unknown) =>
    types.some((ty) =>
      ty === 'null'
        ? v === null
        : ty === 'integer'
          ? Number.isInteger(v)
          : ty === 'array'
            ? Array.isArray(v)
            : ty === 'object'
              ? isObject(v)
              : v !== null && typeof v === ty,
    )
  if (!e.every(hasType)) return out
  const { type: _t, ...rest } = out
  return rest
}

/**
 * Drops keywords that allow everything: `additionalProperties: {}` and, below the root (MCP
 * wants `properties` on the input schema itself), `properties: {}` (an "As <tool>" sketch is
 * then just `{ type: 'object' }`).
 */
export function withoutNoOpKeywords(node: unknown, root = true): unknown {
  if (Array.isArray(node)) return node.map((n) => withoutNoOpKeywords(n, false))
  if (!isObject(node)) return node
  const out: JsonObject = {}
  const empty = (v: unknown) => isObject(v) && Object.keys(v).length === 0
  for (const [k, v] of Object.entries(node)) {
    if (k === 'additionalProperties' && empty(v)) continue
    if (k === 'properties' && !root && empty(v)) continue
    // property names are not schemas: their values are, one level down
    out[k] =
      (k === 'properties' || k === '$defs' || k === 'patternProperties') && isObject(v)
        ? Object.fromEntries(Object.entries(v).map(([p, c]) => [p, withoutNoOpKeywords(c, false)]))
        : withoutNoOpKeywords(v, false)
  }
  return out
}

/**
 * Keywords that constrain every instance whatever its type: a branch with one of them cannot
 * take `null` into its `type` (the others, like `items` or `maxLength`, ignore a null).
 */
const NOT_TYPE_SPECIFIC = new Set([
  'const',
  'anyOf',
  'oneOf',
  'allOf',
  'not',
  '$ref',
  'if',
  'then',
  'else',
  'description',
  'default',
  '$defs',
])

/**
 * A nullable type, `anyOf: [{ type: T, …T's keywords }, { type: 'null' }]`, as the equivalent
 * `{ type: [T, 'null'], …T's keywords }` (JSON Schema 2020-12: `items`, `maxLength` and the like
 * ignore a null; with an enum, `null` joins it): the same values, about 20 chars shorter on every
 * nullable field (docs/architecture/llm-api.md#schemas).
 */
export function withNullableTypes(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withNullableTypes)
  if (!isObject(node)) return node
  const out: JsonObject = {}
  for (const [k, v] of Object.entries(node)) out[k] = withNullableTypes(v)
  const any = out['anyOf']
  if (!Array.isArray(any) || any.length !== 2 || 'type' in out || 'enum' in out) return out
  const isNull = (x: unknown) => isObject(x) && Object.keys(x).length === 1 && x['type'] === 'null'
  const nullAt = any.findIndex(isNull)
  const other: unknown = any[1 - nullAt]
  if (
    nullAt < 0 ||
    !isObject(other) ||
    typeof other['type'] !== 'string' ||
    other['type'] === 'null' ||
    Object.keys(other).some((k) => NOT_TYPE_SPECIFIC.has(k)) ||
    (other['enum'] !== undefined && !Array.isArray(other['enum']))
  )
    return out
  const { anyOf: _a, ...rest } = out
  if (Object.keys(other).some((k) => k in rest)) return out
  const merged: JsonObject = { ...rest, ...other, type: [other['type'], 'null'] }
  if (Array.isArray(other['enum'])) merged['enum'] = [...(other['enum'] as unknown[]), null]
  return merged
}

/** Serialized length of a `{"$ref":"#/$defs/dNN"}` use. */
const REF_CHARS = 22
/** Serialized length of a `$defs` entry's key and separators (`"dNN":` and a comma). */
const DEF_ENTRY_CHARS = 7

/**
 * Sharing a node of `chars` that occurs `uses` times pays only when its uses save more than the
 * definition costs: `{"type":"string"}` (17 chars) is never shared, it is shorter than its `$ref`.
 */
function sharingPays(chars: number, uses: number): boolean {
  return uses >= 2 && uses * (chars - REF_CHARS) > chars + DEF_ENTRY_CHARS
}

/**
 * Extracts repeated sub-schemas into `$defs` where that is shorter (`sharingPays`), drops
 * `$schema`, the safe-integer bounds and the validation-only keywords
 * (`withoutValidationOnlyKeywords`), and writes the equivalent shorter forms: tuples of equal items
 * as arrays (`withHomogeneousTuples`), `const` without its `type` (`withoutConstTypes`),
 * nullable simple types as type arrays (`withNullableTypes`), `enum` without its `type`
 * (`withoutEnumTypes`), no allow-all keywords
 * (`withoutNoOpKeywords`).
 * Schemas that already use `$ref`/`$defs` (recursive Zod schemas) are returned without sharing.
 */
export function compactSchema(schema: JsonObject): JsonObject {
  const { $schema: _s, ...root } = equivalentShortForms(schema)
  if (JSON.stringify(root).includes('"$ref"')) return root
  // A repeated node is shared whole (description included) if it repeats as is, else without
  // its description, which then stays beside the `$ref`.
  const counts = new Map<string, number>()
  const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
  const count = (node: JsonObject) => {
    const full = JSON.stringify(node)
    if (full.length >= SHARE_MIN_CHARS) {
      bump(`=${full}`)
      if ('description' in node) bump(`~${JSON.stringify(withoutDescription(node))}`)
      else bump(`~${full}`)
    }
    for (const c of children(node)) count(c)
  }
  for (const c of children(root)) count(c)
  const defs = new Map<string, { name: string; body: JsonObject }>()
  const share = (key: string, body: JsonObject) => {
    let def = defs.get(key)
    if (def === undefined) {
      def = { name: `d${defs.size + 1}`, body: {} }
      defs.set(key, def)
      def.body = mapChildren(body, rewrite)
    }
    return `#/$defs/${def.name}`
  }
  const rewrite = (node: JsonObject): JsonObject => {
    // named by itself in the typed API (`QuantityInput`)
    if (node['format'] === QUANTITY_FORMAT) return node
    const full = JSON.stringify(node)
    if (sharingPays(full.length, counts.get(`=${full}`) ?? 0))
      return { $ref: share(`~${full}`, node) }
    const bare = withoutDescription(node)
    const bareText = JSON.stringify(bare)
    const bareKey = `~${bareText}`
    if (!sharingPays(bareText.length, counts.get(bareKey) ?? 0)) return mapChildren(node, rewrite)
    const ref = share(bareKey, bare)
    const desc = node['description']
    return desc === undefined ? { $ref: ref } : { $ref: ref, description: desc }
  }
  const body = mapChildren(root, rewrite)
  if (defs.size === 0) return body
  return { ...body, $defs: Object.fromEntries([...defs.values()].map((d) => [d.name, d.body])) }
}

/**
 * The schema with only the keywords an agent needs, in the shortest equivalent forms (everything
 * `compactSchema` does except sharing); the tests compare a compact schema with it.
 */
export function equivalentShortForms(schema: JsonObject): JsonObject {
  return withoutNoOpKeywords(
    withoutEnumTypes(
      withNullableTypes(
        withoutConstTypes(
          withHomogeneousTuples(withoutValidationOnlyKeywords(withoutSafeIntBounds(schema))),
        ),
      ),
    ),
  ) as JsonObject
}

/**
 * The code-mode tools beside the classic ones: `api_search` (C2), `execute_read` and `execute`
 * (C3), `confirm` (C7: the calls with `confirm: true` that scripts refuse), and the two listings
 * (C4): code mode (the default) lists them with the classic core, `--tools all` lists every
 * classic tool. Not registry entries and not in the API; callable on every MCP session whatever
 * the listing.
 * Doc: docs/architecture/llm-api.md#code-tools, #listings-tools-code-all
 */
import { z } from 'zod'
import { AppError } from '../../shared/errors/app-error'
import { parseArgs } from '../commands/args'
import type { AgentApi } from './api'
import { agentError, errorText, resultText, type ToolCallResult } from './results'
import { nearestFunctions, unknownName } from './nearest'
import { GUIDE_TOPICS, guideText } from './primer'
import { DEFAULT_SCRIPT_SECONDS, MAX_SCRIPT_SECONDS, type ScriptResult } from './script'
import {
  compactSchema,
  filterAreas,
  mcpToolEntry,
  mcpToolList,
  type AgentTool,
  type JsonObject,
  type McpToolEntry,
  type ToolAnnotations,
} from './tools'

/** MCP names of the code tools (they keep the `_` form; `fromMcpName` never applies). */
export const API_SEARCH = 'api_search'
export const EXECUTE_READ = 'execute_read'
export const EXECUTE = 'execute'
export const CONFIRM = 'confirm'
export const CODE_TOOL_NAMES: ReadonlySet<string> = new Set([
  API_SEARCH,
  EXECUTE_READ,
  EXECUTE,
  CONFIRM,
])

export const ApiSearchArgs = z.object({
  query: z
    .string()
    .optional()
    .describe('Ordinary words: what you want to do, or the thing (best match first)'),
  names: z.array(z.string()).optional().describe('Exact names, e.g. design.pocket.add'),
  detail: z
    .enum(['names', 'summaries', 'types'])
    .optional()
    .describe(
      'names (default for a query), summaries, or types: the .d.ts (default for names; capped, so ask by names)',
    ),
  guide: z
    .string()
    .optional()
    .describe(`Instead: the rules of a topic: ${GUIDE_TOPICS.map((t) => t.id).join(', ')}`),
})

export interface CodeToolDef {
  readonly name: string
  readonly description: string
  readonly args: z.ZodType
  readonly annotations: ToolAnnotations
}

export const API_SEARCH_TOOL: CodeToolDef = {
  name: API_SEARCH,
  description:
    'Find functions of the dfyom API by ordinary words: names, summaries or their TypeScript types (args with descriptions, result); or read a topic of the guide. Read-only.',
  args: ApiSearchArgs,
  annotations: { readOnlyHint: true, idempotentHint: true },
}

/** `api_search`: never throws; a bad arg is a tool error like any other. */
export function apiSearchResult(
  api: AgentApi,
  rawArgs: unknown,
  mode: ToolsMode = DEFAULT_TOOLS_MODE,
): ToolCallResult {
  const parsed = parseArgs(ApiSearchArgs, rawArgs ?? {}, API_SEARCH)
  if (parsed.isErr()) {
    const e = parsed.unwrapErr()
    return {
      isError: true,
      structuredContent: agentError(e),
      content: [{ type: 'text', text: errorText(e) }],
    }
  }
  const args = parsed.unwrap() as z.infer<typeof ApiSearchArgs>
  if (args.guide !== undefined) {
    const text = guideText(args.guide, mode)
    if (text === undefined) {
      const topics = GUIDE_TOPICS.map((t) => t.id)
      const message = `no topic "${args.guide}"; the topics are ${topics.join(', ')}`
      return toolError(
        new AppError('input.malformed', `${API_SEARCH}: ${message}`, {
          where: API_SEARCH,
          issues: [{ path: ['guide'], rule: 'unknownTopic', message, params: { valid: topics } }],
        }),
      ).result
    }
    return {
      isError: false,
      structuredContent: { value: { guide: args.guide, text } },
      content: [{ type: 'text', text }],
    }
  }
  const value = api.search(args)
  const structured = { value }
  return {
    isError: false,
    structuredContent: structured,
    content: [{ type: 'text', text: resultText(structured) }],
  }
}

export const ExecuteArgs = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      'JavaScript or TypeScript: the body of an async function; await dfyom.<name>(args) calls, return the result',
    ),
  timeoutSeconds: z
    .number()
    .int()
    .min(1)
    .max(MAX_SCRIPT_SECONDS)
    .optional()
    .describe(`Default ${DEFAULT_SCRIPT_SECONDS}`),
})

export const EXECUTE_TOOL: CodeToolDef = {
  name: EXECUTE,
  description:
    'Run a script against the dfyom API (api_search finds functions): many calls in one turn; its edits are one undo step. Machine and run commands stay classic tools.',
  args: ExecuteArgs,
  annotations: { destructiveHint: false },
}

export const EXECUTE_READ_TOOL: CodeToolDef = {
  name: EXECUTE_READ,
  description:
    'Run a read-only script against the dfyom API: queries and job waits only; anything that changes the project is refused.',
  args: ExecuteArgs,
  annotations: { readOnlyHint: true },
}

export const ConfirmArgs = z.object({
  name: z.string().min(1).describe('API name of a function with a confirm arg, e.g. plan.export'),
  args: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Its args (reserved args too); confirm: true is added'),
})

export const CONFIRM_TOOL: CodeToolDef = {
  name: CONFIRM,
  description:
    'Make one call with confirm: true, which scripts refuse (replace a file, discard changes, remove an item). Only after the user agreed to that step.',
  args: ConfirmArgs,
  annotations: { destructiveHint: true },
}

/** Whether a classic tool takes `confirm` (the `confirm` tool can call it). */
export function takesConfirm(t: Pick<AgentTool, 'fullInputSchema'>): boolean {
  const props = t.fullInputSchema['properties']
  return typeof props === 'object' && props !== null && 'confirm' in props
}

function toolError(e: AppError): { result: ToolCallResult } {
  return {
    result: {
      isError: true,
      structuredContent: agentError(e),
      content: [{ type: 'text', text: errorText(e) }],
    },
  }
}

/**
 * Parses `confirm` args: the classic tool (by API or MCP name) and its args with `confirm: true`;
 * an error (bad args, unknown name, a tool without `confirm`) is the tool's result.
 */
export function confirmCall(
  tools: readonly AgentTool[],
  rawArgs: unknown,
): { ok: { tool: AgentTool; args: JsonObject } } | { result: ToolCallResult } {
  const parsed = parseArgs(ConfirmArgs, rawArgs ?? {}, CONFIRM)
  if (parsed.isErr()) return toolError(parsed.unwrapErr())
  const { name, args } = parsed.unwrap() as z.infer<typeof ConfirmArgs>
  const tool = tools.find((t) => t.name === name || t.mcpName === name)
  if (tool === undefined)
    return toolError(
      new AppError(
        'command.unknown',
        unknownName(
          name,
          nearestFunctions(
            name,
            tools.map((t) => t.name),
          ),
        ),
        { where: CONFIRM },
      ),
    )
  if (!takesConfirm(tool)) {
    const message = `${tool.name} takes no confirm; call it without the confirm tool`
    return toolError(
      new AppError('input.malformed', `${CONFIRM}: ${message}`, {
        where: CONFIRM,
        issues: [{ path: ['name'], rule: 'noConfirm', message }],
      }),
    )
  }
  return { ok: { tool, args: { ...(args ?? {}), confirm: true } as JsonObject } }
}

/** Parses `execute` / `execute_read` args; an error is the tool's result. */
export function executeArgs(
  rawArgs: unknown,
  name: string,
): { ok: z.infer<typeof ExecuteArgs> } | { result: ToolCallResult } {
  const parsed = parseArgs(ExecuteArgs, rawArgs ?? {}, name)
  if (parsed.isOk()) return { ok: parsed.unwrap() as z.infer<typeof ExecuteArgs> }
  return toolError(parsed.unwrapErr())
}

/** The MCP result of a script (llm-api.md#script-results-and-errors). */
export function scriptToolResult(r: ScriptResult): ToolCallResult {
  const s = r.summary
  const tail = r.digests.length > 0 ? [r.digests.join(' ')] : []
  if (r.result.isErr()) {
    const e = r.result.unwrapErr()
    const structured = {
      ...agentError(e),
      logs: s.logs,
      calls: s.calls,
      committed: s.committed,
      jobIds: s.jobIds,
      ...(r.failed === undefined ? {} : { failed: r.failed }),
    }
    const notes = [
      ...(s.logs.length > 0 ? [`logs: ${JSON.stringify(s.logs)}`] : []),
      `${s.calls} calls; committed: ${s.committed.length > 0 ? s.committed.join(', ') : 'none'}` +
        (s.jobIds.length > 0 ? `; jobs (still running): ${s.jobIds.join(', ')}` : ''),
    ]
    return {
      isError: true,
      structuredContent: structured,
      content: [{ type: 'text', text: [errorText(e), ...notes, ...tail].join('\n') }],
    }
  }
  const { value, revision } = r.result.unwrap()
  const structured = {
    value,
    logs: s.logs,
    calls: s.calls,
    committed: s.committed,
    jobIds: s.jobIds,
    ...(revision === undefined ? {} : { revision }),
  }
  return {
    isError: false,
    structuredContent: structured,
    content: [{ type: 'text', text: [resultText(structured), ...tail].join('\n') }],
  }
}

// ---------------------------------------------------------------------------
// Listings (C4): `dfyom mcp --tools code|all`

/** What `tools/list` shows: `code` (default) the code tools and the classic core, `all` every tool. */
export type ToolsMode = 'code' | 'all'
export const TOOLS_MODES: readonly ToolsMode[] = ['code', 'all']
export const DEFAULT_TOOLS_MODE: ToolsMode = 'code'

export function isToolsMode(v: unknown): v is ToolsMode {
  return v === 'code' || v === 'all'
}

/**
 * The classic core listed in code mode: what must be one visible call (session setup, undo, job
 * wait and stop), plus every `run` tool (machine and run commands are refused in scripts, CQ4).
 * Doc: docs/plans/proposal-code-execution-mcp.md#listed-tools-code-mode
 */
export const CODE_CORE_TOOLS: ReadonlySet<string> = new Set([
  'project.open',
  'project.create',
  'project.bind',
  'project.list',
  'project.close',
  'project.save',
  'history.undo',
  'history.list',
  'job.wait',
  'job.abort',
  'job.pause',
  'job.resume',
])
/** Areas listed whole in code mode. */
export const CODE_CORE_AREAS: ReadonlySet<string> = new Set(['run'])

/**
 * Budget of the serialized code-mode `tools/list` result, in characters (plan C4 exit: ≤ 20 K;
 * `TOOLS_LIST_BUDGET_CHARS` stays for `--tools all`). Raise it deliberately.
 */
export const CODE_TOOLS_LIST_BUDGET_CHARS = 20_000

export function isCodeCoreTool(t: Pick<AgentTool, 'name' | 'area'>): boolean {
  return CODE_CORE_TOOLS.has(t.name) || CODE_CORE_AREAS.has(t.area)
}

export type { McpToolEntry } from './tools'

function codeToolEntry(def: CodeToolDef): McpToolEntry {
  const input = compactSchema(z.toJSONSchema(def.args, { io: 'input' }) as JsonObject)
  return mcpToolEntry(def.name, def.description, input, def.annotations)
}

/**
 * The `tools/list` entries of a mode: `code` = `api_search`, `execute_read`, `execute`, `confirm`,
 * then the classic core in registry order; `all` = `api_search`, `execute` and `confirm`, then the classic
 * tools that are listed, filtered by `areas` (`--areas` filters the classic listing only).
 */
export function toolsListing(
  mode: ToolsMode,
  tools: readonly AgentTool[],
  areas?: readonly string[],
): McpToolEntry[] {
  // the classic listing has the way to what it leaves out: a client calls only listed tools
  if (mode === 'all')
    return [
      ...[API_SEARCH_TOOL, EXECUTE_TOOL, CONFIRM_TOOL].map(codeToolEntry),
      ...mcpToolList(filterAreas(tools, areas)),
    ]
  return [
    ...[API_SEARCH_TOOL, EXECUTE_READ_TOOL, EXECUTE_TOOL, CONFIRM_TOOL].map(codeToolEntry),
    ...mcpToolList(tools.filter(isCodeCoreTool)),
  ]
}

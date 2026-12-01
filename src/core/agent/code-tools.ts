/**
 * The code-mode tools beside the classic ones: `api_search` (C2), `execute_read` and `execute`
 * (C3). Not registry entries and not in the API; callable on every MCP session, listed from C4.
 * Doc: docs/architecture/llm-api.md#code-tools
 */
import { z } from 'zod'
import { parseArgs } from '../commands/args'
import type { AgentApi } from './api'
import { agentError, errorText, resultText, type ToolCallResult } from './results'
import { DEFAULT_SCRIPT_SECONDS, MAX_SCRIPT_SECONDS, type ScriptResult } from './script'
import type { ToolAnnotations } from './tools'

/** MCP names of the code tools (they keep the `_` form; `fromMcpName` never applies). */
export const API_SEARCH = 'api_search'
export const EXECUTE_READ = 'execute_read'
export const EXECUTE = 'execute'
export const CODE_TOOL_NAMES: ReadonlySet<string> = new Set([API_SEARCH, EXECUTE_READ, EXECUTE])

export const ApiSearchArgs = z.object({
  query: z
    .string()
    .optional()
    .describe('Words to find in function names and summaries (all must match)'),
  names: z.array(z.string()).optional().describe('Exact names, e.g. design.pocket.add'),
  detail: z
    .enum(['names', 'summaries', 'types'])
    .optional()
    .describe('names (default for a query), summaries, or types: the .d.ts (default for names)'),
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
    'Find functions of the dfyom API for execute scripts: names, summaries or their TypeScript types (args with descriptions, result). Read-only.',
  args: ApiSearchArgs,
  annotations: { readOnlyHint: true, idempotentHint: true },
}

/** `api_search`: never throws; a bad arg is a tool error like any other. */
export function apiSearchResult(api: AgentApi, rawArgs: unknown): ToolCallResult {
  const parsed = parseArgs(ApiSearchArgs, rawArgs ?? {}, API_SEARCH)
  if (parsed.isErr()) {
    const e = parsed.unwrapErr()
    return {
      isError: true,
      structuredContent: agentError(e),
      content: [{ type: 'text', text: errorText(e) }],
    }
  }
  const value = api.search(parsed.unwrap() as z.infer<typeof ApiSearchArgs>)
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

/** Parses `execute` / `execute_read` args; an error is the tool's result. */
export function executeArgs(
  rawArgs: unknown,
  name: string,
): { ok: z.infer<typeof ExecuteArgs> } | { result: ToolCallResult } {
  const parsed = parseArgs(ExecuteArgs, rawArgs ?? {}, name)
  if (parsed.isOk()) return { ok: parsed.unwrap() as z.infer<typeof ExecuteArgs> }
  const e = parsed.unwrapErr()
  return {
    result: {
      isError: true,
      structuredContent: agentError(e),
      content: [{ type: 'text', text: errorText(e) }],
    },
  }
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

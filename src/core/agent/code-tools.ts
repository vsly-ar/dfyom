/**
 * The code-mode tools beside the classic ones: `api_search` (C2), `execute_read` and `execute`
 * (C3). Not registry entries and not in the API; callable on every MCP session, listed from C4.
 * Doc: docs/architecture/llm-api.md#code-tools
 */
import { z } from 'zod'
import { parseArgs } from '../commands/args'
import type { AgentApi } from './api'
import { agentError, errorText, resultText, type ToolCallResult } from './results'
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

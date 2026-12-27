/**
 * MCP `CallToolResult` of a session call: outcome (text: compact JSON or an outline), `AppError`
 * and the action digest.
 * Doc: docs/architecture/llm-api.md#results
 */
import type { AppError, AppErrorData } from '../../shared/errors/app-error'
import { ERROR_CODES } from '../../shared/errors/codes'
import { APP_ID } from '../../shared/identity'
import type { SessionCallResult } from './session'

export interface ToolCallResult {
  readonly content: { readonly type: 'text'; readonly text: string }[]
  readonly structuredContent: Record<string, unknown>
  readonly isError: boolean
  readonly _meta?: Record<string, unknown>
}

/** The error as agents see it: no stack (noise for a model), `retryable` from `ERROR_CODES`. */
export function agentError(e: AppError): { error: AppErrorData; retryable: boolean } {
  return { error: e.toWireData(), retryable: ERROR_CODES[e.code].retryable }
}

/** `code: message`, then one line per issue (path, message, rule). */
export function errorText(e: AppError): string {
  const line = scriptLine(e)
  const lines = [`${e.code}: ${e.message}${line === undefined ? '' : ` (line ${line})`}`]
  for (const i of e.issues) {
    const path = i.path.length > 0 ? i.path.join('.') : '(args)'
    lines.push(`- ${path}: ${i.message} (${i.rule})`)
  }
  const next = NEXT_STEP[e.code]
  if (next !== undefined) lines.push(next)
  return lines.join('\n')
}

/** The line of the script that failed (`ScriptRunner` puts it in the context). */
function scriptLine(e: AppError): number | undefined {
  const line = e.frames.findLast((f) => f.where === 'execute')?.data?.['line']
  return typeof line === 'number' ? line : undefined
}

/** The next step of codes whose refusal is the same everywhere (llm-api.md#a7-refusals-that-say-what-to-do). */
const NEXT_STEP: Partial<Record<AppError['code'], string>> = {
  'command.conflict': 'Re-query the project and retry.',
  'run.notConnected':
    'Next: run_connection_open { target: "virtual", planId } opens the virtual machine.',
  'persist.locked': `Next: another instance holds the project; attach to it (${APP_ID} mcp --connect, see the error data) or close it there.`,
  'persist.changed':
    'Next: ask the user; then project_save { replaceChanged: true } replaces the file, or { target } saves to another one.',
  'op.timeout': 'Next: job_get { jobId } shows the job; it may still be running.',
}

/** Results up to this size are repeated in full as text; larger ones as an outline. */
export const TEXT_FULL_CHARS = 32_000

/**
 * The text content of a result: the JSON when it is small, else an outline of it (nested
 * objects and long lists elided) noting that the full result is in `structuredContent`
 * (docs/architecture/llm-api.md#result-size).
 */
export function resultText(structured: object): string {
  const json = JSON.stringify(structured)
  if (json.length <= TEXT_FULL_CHARS) return json
  for (let depth = 6; depth >= 1; depth--) {
    const text = JSON.stringify(outline(structured, depth))
    if (text.length <= TEXT_FULL_CHARS || depth === 1)
      return `${text}\n(outline of ${json.length} chars; the full result is in structuredContent)`
  }
  return json
}

const LIST_ITEMS = 3

function outline(v: unknown, depth: number): unknown {
  if (Array.isArray(v)) {
    if (depth === 0) return `[${v.length} items]`
    const head = v.slice(0, LIST_ITEMS).map((x) => outline(x, depth - 1))
    return v.length > LIST_ITEMS ? [...head, `… ${v.length - LIST_ITEMS} more`] : head
  }
  if (typeof v !== 'object' || v === null) return v
  if (depth === 0) return `{${Object.keys(v).length} keys}`
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, outline(x, depth - 1)]))
}

export function toToolResult(call: SessionCallResult): ToolCallResult {
  const digest = call.digest
  const meta = digest === undefined ? undefined : { 'dfyom/actions': digest.meta }
  const tail = digest === undefined ? [] : [digest.line]
  if (call.result.isErr()) {
    const e = call.result.unwrapErr()
    return {
      isError: true,
      structuredContent: agentError(e),
      content: [{ type: 'text', text: [errorText(e), ...tail].join('\n') }],
      ...(meta === undefined ? {} : { _meta: meta }),
    }
  }
  const outcome = call.result.unwrap()
  const structured = {
    value: outcome.value,
    revision: outcome.revision,
    ...(outcome.applied === undefined ? {} : { applied: outcome.applied }),
  }
  const lines = [resultText(structured)]
  if (call.kind === 'job') lines.push('Job started; wait with job_wait { jobId }.')
  return {
    isError: false,
    structuredContent: structured,
    content: [{ type: 'text', text: [...lines, ...tail].join('\n') }],
    ...(meta === undefined ? {} : { _meta: meta }),
  }
}

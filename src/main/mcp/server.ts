/**
 * MCP `Server` of one agent session: tools (one per command/query plus the session tools, and
 * the code tools), resources (action log, run status, schemas, API types), progress and
 * cancellation. The listing and primer follow the session's mode (`--tools code|all`); every tool
 * stays callable whatever is listed.
 * Doc: docs/architecture/llm-api.md#exposure-commands-and-queries-as-mcp-tools,
 * docs/architecture/llm-api.md#listings-tools-code-all
 *
 * The SDK's low-level `Server` with our own JSON Schemas and `parseArgs` (not `McpServer` with
 * Zod shapes), so our Zod 4 schemas are not coupled to the SDK's Zod and unknown keys are refused.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  type CallToolRequest,
  type ServerNotification,
  type ServerRequest,
} from '@modelcontextprotocol/sdk/types.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { apiOf } from '../../core/agent/api'
import {
  API_SEARCH,
  apiSearchResult,
  CONFIRM,
  confirmCall,
  DEFAULT_TOOLS_MODE,
  EXECUTE,
  EXECUTE_READ,
  executeArgs,
  scriptToolResult,
  toolsListing,
  type ToolsMode,
} from '../../core/agent/code-tools'
import { ScriptRunner } from '../../core/agent/script'
import { helpLibrary } from '../../core/help/bundled'
import { GUIDE_TOPICS, guideText, primerFor } from '../../core/agent/primer'
import { toToolResult } from '../../core/agent/results'
import { ResultShaper, splitDetail } from '../../core/agent/shape'
import type { AgentSession } from '../../core/agent/session'
import { nearestFunctions, unknownName } from '../../core/agent/nearest'
import { fromMcpName, toMcpName, type AgentTool } from '../../core/agent/tools'
import { systemTimers, type JobProgress, type Timers } from '../../core/commands/context'
import type { MachineService } from '../../core/run/service'
import { APP_ID } from '../../shared/identity'
import type { Logger } from '../../shared/logging'
import { AppError } from '../../shared/errors/app-error'
import { Err } from '../../shared/result'
import type { AppHost } from '../host/app-host'

export const SERVER_NAME = APP_ID
/** Resource updates of a project log are debounced; run status throttled to 1 Hz. */
export const LOG_DEBOUNCE_MS = 250
export const RUN_STATUS_INTERVAL_MS = 1000

const RUN_STATUS_URI = 'dfyom://run/status'
const LOG_URI = /^dfyom:\/\/project\/([^/?#]+)\/log(?:\?after=(\d+))?$/
const SCHEMA_URI = /^dfyom:\/\/schema\/([A-Za-z0-9._-]+)$/
/** The generated API of code mode (docs/architecture/llm-api.md#the-generated-api). */
const API_URI = /^dfyom:\/\/api\/([A-Za-z0-9.]+)\.d\.ts$/
/** Help articles (DF229): the index, or one article's Markdown by id or alias (`$27`). */
const HELP_INDEX_URI = 'dfyom://help/index'
/** A topic of the guide (docs/architecture/llm-api.md#primer-and-guide). */
const GUIDE_URI = /^dfyom:\/\/guide\/([a-z]+)$/
const HELP_URI = /^dfyom:\/\/help\/([^?#]+)$/

export interface McpServerOptions {
  readonly host: Pick<AppHost, 'project' | 'tools' | 'registries' | 'scripts'>
  readonly session: AgentSession
  /**
   * What `tools/list` shows and which primer is sent (`--tools`, default `code`); every tool of
   * `host.tools` and every code tool stays callable whatever is listed.
   */
  readonly tools?: ToolsMode
  /** `--areas`: filters the classic listing (`tools: 'all'` only). */
  readonly areas?: readonly string[]
  readonly version: string
  readonly log: Logger
  readonly machine?: MachineService
  readonly timers?: Timers
}

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>

const inFlight = new WeakMap<Server, { count: number; idle: (() => void)[] }>()

/** Resolves once no tool call of `server` is running (stdin ended: finish them, then shut down). */
export function whenIdle(server: Server): Promise<void> {
  const f = inFlight.get(server)
  if (f === undefined || f.count === 0) return Promise.resolve()
  return new Promise((resolve) => f.idle.push(resolve))
}

/** Builds the server; the caller connects a transport and calls `session.end()` on close. */
export function createMcpServer(o: McpServerOptions): Server {
  const timers = o.timers ?? systemTimers
  const mode = o.tools ?? DEFAULT_TOOLS_MODE
  const log = o.log.child({ scope: 'mcp', source: o.session.source })
  const server = new Server(
    { name: SERVER_NAME, version: o.version },
    {
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: true, listChanged: false },
      },
      instructions: primerFor(mode),
    },
  )
  const names = o.host.tools.map((t) => t.name)
  const byMcpName = new Map(o.host.tools.map((t) => [t.mcpName, t]))
  const list = toolsListing(mode, o.host.tools, o.areas)
  // summaries, warning changes and compact numbers (docs/architecture/llm-api.md#result-size)
  const shaper = new ResultShaper(o.session)

  server.oninitialized = () => {
    const client = server.getClientVersion()?.name
    if (client !== undefined) o.session.setClient(client)
    log.info({ client, tools: mode }, 'agent session started')
  }

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: list }))

  const flight = { count: 0, idle: [] as (() => void)[] }
  inFlight.set(server, flight)
  server.setRequestHandler(CallToolRequestSchema, async (req, extra: Extra) => {
    flight.count += 1
    try {
      return await callTool(req, extra)
    } finally {
      flight.count -= 1
      if (flight.count === 0) for (const r of flight.idle.splice(0)) r()
    }
  })

  // code mode (docs/architecture/llm-api.md#code-tools): listed by default, always callable
  const api = () => apiOf(o.host.tools)
  let runner: ScriptRunner | undefined
  const execute = async (req: CallToolRequest, extra: Extra) => {
    const name = req.params.name
    const parsed = executeArgs(req.params.arguments, name)
    if ('result' in parsed) return parsed.result
    const scripts = o.host.scripts
    if (scripts === undefined)
      return scriptToolResult({
        result: Err(
          new AppError('external.failure', 'code mode is not available in this instance', {
            where: 'execute',
          }),
        ),
        summary: { logs: [], calls: 0, committed: [], jobIds: [] },
        digests: [],
      })
    runner ??= new ScriptRunner({
      session: o.session,
      registries: o.host.registries,
      names: o.host.tools.map((t) => t.name),
      host: scripts,
      timers,
      log,
    })
    const token = req.params._meta?.progressToken
    const { code, timeoutSeconds } = parsed.ok
    return scriptToolResult(
      await runner.run({
        code,
        readOnly: name === EXECUTE_READ,
        ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
        signal: extra.signal,
        ...(token === undefined ? {} : { onProgress: progressSender(extra, token) }),
      }),
    )
  }

  const callTool = async (req: CallToolRequest, extra: Extra) => {
    if (req.params.name === API_SEARCH) return apiSearchResult(api(), req.params.arguments, mode)
    if (req.params.name === EXECUTE || req.params.name === EXECUTE_READ) return execute(req, extra)
    if (req.params.name === CONFIRM) {
      // a call with confirm: true as one classic call (llm-api.md#code-tools)
      const c = confirmCall(o.host.tools, req.params.arguments)
      return 'result' in c ? c.result : classic(c.ok.tool, c.ok.args, req, extra)
    }
    const tool = byMcpName.get(req.params.name)
    if (tool === undefined)
      throw new McpError(
        ErrorCode.InvalidParams,
        `unknown tool ${unknownName(req.params.name, nearestFunctions(req.params.name, names).map(toMcpName))}`,
      )
    return classic(tool, req.params.arguments ?? {}, req, extra)
  }

  const classic = async (tool: AgentTool, rawArgs: object, req: CallToolRequest, extra: Extra) => {
    const token = req.params._meta?.progressToken
    const name = fromMcpName(tool.mcpName)
    const split = splitDetail(name, rawArgs)
    if (split.isErr()) return toToolResult({ name, kind: 'query', result: Err(split.unwrapErr()) })
    const { args, view } = split.unwrap()
    const call = await o.session.call(name, args, {
      signal: extra.signal,
      ...(token === undefined ? {} : { onProgress: progressSender(extra, token) }),
    })
    return toToolResult(shaper.shape(call, args, view))
  }

  // --- resources ---------------------------------------------------------------------------

  server.setRequestHandler(ListResourcesRequestSchema, () => {
    const key = o.session.boundKey
    return {
      resources: [
        { uri: RUN_STATUS_URI, name: 'run status', mimeType: 'application/json' },
        { uri: HELP_INDEX_URI, name: 'help index', mimeType: 'application/json' },
        ...(key === undefined
          ? []
          : [
              {
                uri: `dfyom://project/${key}/log`,
                name: 'action log',
                mimeType: 'application/json',
              },
            ]),
      ],
    }
  })

  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    resourceTemplates: [
      {
        uriTemplate: 'dfyom://project/{key}/log{?after}',
        name: 'action log',
        description: 'Action-log events of an open project after a seq (subscribable)',
        mimeType: 'application/json',
      },
      {
        uriTemplate: 'dfyom://api/{name}.d.ts',
        name: 'API types',
        description:
          'TypeScript types of a dfyom API function for execute scripts (index: every function)',
        mimeType: 'text/plain',
      },
      {
        uriTemplate: 'dfyom://guide/{topic}',
        name: 'guide',
        description: `The rules of a topic: ${GUIDE_TOPICS.map((t) => t.id).join(', ')}`,
        mimeType: 'text/markdown',
      },
      {
        uriTemplate: 'dfyom://help/{id}',
        name: 'help article',
        description:
          'A help article as Markdown ([[id]] crosslinks); dfyom://help/index lists them all',
        mimeType: 'text/markdown',
      },
      {
        uriTemplate: 'dfyom://schema/{name}',
        name: 'tool schema',
        description: 'Full descriptor of a tool, with its output schema',
        mimeType: 'application/json',
      },
    ],
  }))

  const json = (uri: string, value: unknown) => ({
    contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(value) }],
  })

  server.setRequestHandler(ReadResourceRequestSchema, (req) => {
    const uri = req.params.uri
    if (uri === RUN_STATUS_URI) return json(uri, o.machine?.status() ?? null)
    const logMatch = LOG_URI.exec(uri)
    if (logMatch !== null) {
      const d = o.host.project(decodeURIComponent(logMatch[1] ?? ''))
      if (d.isNone()) throw new McpError(ErrorCode.InvalidParams, `no open project in ${uri}`)
      const log = d.unwrap().log
      const after = Number(logMatch[2] ?? 0)
      return json(uri, { events: log.since(after, { withPatches: false }), lastSeq: log.lastSeq })
    }
    const apiMatch = API_URI.exec(uri)
    if (apiMatch !== null) {
      const name = apiMatch[1] ?? ''
      const text = name === 'index' ? api().index : api().byName(name)?.types
      if (text === undefined) throw new McpError(ErrorCode.InvalidParams, `no API function ${name}`)
      return { contents: [{ uri, mimeType: 'text/plain', text }] }
    }
    const guideMatch = GUIDE_URI.exec(uri)
    if (guideMatch !== null) {
      const text = guideText(guideMatch[1] ?? '', mode)
      if (text === undefined) throw new McpError(ErrorCode.InvalidParams, `no guide in ${uri}`)
      return { contents: [{ uri, mimeType: 'text/markdown', text }] }
    }
    if (uri === HELP_INDEX_URI) return json(uri, helpLibrary().entries())
    const helpMatch = HELP_URI.exec(uri)
    if (helpMatch !== null) {
      const ref = helpLibrary().resolve(decodeURIComponent(helpMatch[1] ?? ''))
      const article = ref === undefined ? undefined : helpLibrary().get(ref.id)
      if (article === undefined)
        throw new McpError(ErrorCode.InvalidParams, `no help article in ${uri}`)
      return { contents: [{ uri, mimeType: 'text/markdown', text: article.markdown }] }
    }
    const schemaMatch = SCHEMA_URI.exec(uri)
    if (schemaMatch !== null) {
      const name = schemaMatch[1] ?? ''
      const tool = byMcpName.get(name) ?? o.host.tools.find((t) => t.name === name)
      if (tool === undefined) throw new McpError(ErrorCode.InvalidParams, `no tool ${name}`)
      return json(uri, describeTool(tool))
    }
    throw new McpError(ErrorCode.InvalidParams, `unknown resource ${uri}`)
  })

  const subscriptions = new Map<string, () => void>()
  const updated = (uri: string) => void server.sendResourceUpdated({ uri }).catch(() => undefined)

  server.setRequestHandler(SubscribeRequestSchema, (req) => {
    const uri = req.params.uri
    if (subscriptions.has(uri)) return {}
    if (uri === RUN_STATUS_URI) {
      if (o.machine === undefined) return {}
      subscriptions.set(
        uri,
        throttled(timers, RUN_STATUS_INTERVAL_MS, o.machine, () => updated(uri)),
      )
      return {}
    }
    const m = LOG_URI.exec(uri)
    const d = m === null ? undefined : o.host.project(decodeURIComponent(m[1] ?? ''))
    if (d === undefined || d.isNone())
      throw new McpError(ErrorCode.InvalidParams, `not subscribable: ${uri}`)
    let timer: unknown
    const off = d.unwrap().log.subscribe({}, () => {
      timers.clear(timer)
      timer = timers.set(() => updated(uri), LOG_DEBOUNCE_MS)
    })
    subscriptions.set(uri, () => {
      timers.clear(timer)
      off()
    })
    return {}
  })

  server.setRequestHandler(UnsubscribeRequestSchema, (req) => {
    subscriptions.get(req.params.uri)?.()
    subscriptions.delete(req.params.uri)
    return {}
  })

  server.onclose = () => {
    for (const off of subscriptions.values()) off()
    subscriptions.clear()
    o.session.end()
    log.info('agent session ended')
  }
  return server
}

/** MCP progress notifications for a request's `progressToken`. */
function progressSender(extra: Extra, token: string | number) {
  return (p: JobProgress) =>
    void extra
      .sendNotification({
        method: 'notifications/progress',
        params: {
          progressToken: token,
          progress: p.done,
          ...(p.total === undefined ? {} : { total: p.total }),
          ...(p.label === undefined ? {} : { message: p.label }),
        },
      })
      .catch(() => undefined)
}

/** Status changes trigger `fn` at most once per interval (the last change always reported). */
function throttled(
  timers: Timers,
  intervalMs: number,
  machine: MachineService,
  fn: () => void,
): () => void {
  let timer: unknown
  let pending = false
  const off = machine.onStatus(() => {
    if (timer !== undefined) {
      pending = true
      return
    }
    fn()
    const tick = () => {
      if (pending) {
        pending = false
        fn()
        timer = timers.set(tick, intervalMs)
      } else timer = undefined
    }
    timer = timers.set(tick, intervalMs)
  })
  return () => {
    timers.clear(timer)
    off()
  }
}

/** The full descriptor (`dfyom://schema/{name}`, `dfyom tools --json <name>`). */
export function describeTool(t: AgentTool) {
  return {
    name: t.name,
    mcpName: t.mcpName,
    scope: t.scope,
    description: t.description,
    inputSchema: t.fullInputSchema,
    outputSchema: t.outputSchema,
    annotations: t.annotations,
  }
}

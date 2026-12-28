/**
 * The `dfyom` CLI: one-shot calls, `batch` (JSON lines), `exec` (a code-mode script), `mcp`
 * (stdio server or `--connect` bridge; `--tools code|all`), `tools` and `api`. Same names,
 * descriptors, results and session tools as MCP; only the framing differs. Stdout carries only
 * results; logs go to the log file and `warn`+ to stderr.
 * Doc: docs/architecture/llm-api.md#cli
 */
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { EXIT, exitCodeOf } from '../../core/agent/exit-codes'
import { buildApi } from '../../core/agent/api'
import { nearestFunctions, unknownName } from '../../core/agent/nearest'
import { CODE_PRIMER, GUIDE_TOPICS, guideAll, guideText } from '../../core/agent/primer'
import { helpLibrary } from '../../core/help/bundled'
import { isToolsMode, scriptToolResult, type ToolsMode } from '../../core/agent/code-tools'
import { agentError, errorText } from '../../core/agent/results'
import { SESSION_TOOLS, type AgentSession } from '../../core/agent/session'
import { DETAIL_DEFAULT, ResultShaper, splitDetail } from '../../core/agent/shape'
import { MAX_SCRIPT_SECONDS, ScriptRunner } from '../../core/agent/script'
import {
  agentToolNames,
  buildAgentTool,
  buildAgentTools,
  toMcpName,
  type AgentTool,
} from '../../core/agent/tools'
import type { CommandOutcome } from '../../core/commands/dispatcher'
import { UnitSystemSchema } from '../../core/project/document'
import type { OpenProjectInfo } from '../../core/project/lifecycle'
import {
  createAppScopeRegistry,
  createProjectRegistry,
  type Registry,
} from '../../core/commands/registry'
import { APP_ID, APP_NAME } from '../../shared/identity'
import { AppError, type AppErrorData } from '../../shared/errors/app-error'
import { Err, fail, fromWire, Ok, type AppResult, type ResultWire } from '../../shared/result'
import { findInstance } from '../host/discovery'
import { connectTransport, runBridge } from '../mcp/bridge'
import { startMcpHttp, type McpHttpServer } from '../mcp/http'
import { createMcpServer, describeTool, whenIdle } from '../mcp/server'
import { defaultAppData, resolveAppData } from '../persistence/paths'
import {
  APP_VERSION,
  startCliLogging,
  startHeadless,
  type Headless,
  type WorkerEntries,
} from './runtime'

export interface CliIo {
  readonly stdin: Readable
  readonly stdout: Writable
  readonly stderr: Writable
  readonly env: NodeJS.ProcessEnv
  /** Hard exit after an uncaught error (logged at `fatal` first). */
  readonly exit: (code: number) => void
}

const VALUE_OPTIONS = new Set([
  '--data-dir',
  '--log-level',
  '--project',
  '--new',
  '--save-as',
  '--units',
  '--expected-revision',
  '--areas',
  '--tools',
  '--timeout',
])
const FLAGS = new Set([
  '--json',
  '--no-save',
  '--save-failed',
  '--replace-changed',
  '--confirm',
  '--no-wait',
  '--help',
  '--version',
  '--read',
])
/** Options whose value is optional: only `--x=v`, or `--x v` when `v` looks like one. */
const OPTIONAL_VALUE: Record<string, RegExp> = {
  '--connect': /^[0-9A-Za-z][0-9A-Za-z-]{7,63}$/,
  '--mcp-http': /^(off|\d{1,5})$/,
}

interface Parsed {
  readonly positionals: string[]
  readonly opts: Map<string, string | true>
}

export const USAGE = `Usage:
  ${APP_ID} <name> [<json> | @file.json | -]
        [--project <file> | --new <name> [--units mm|inch] [--save-as <file>]] [--no-save]
        [--json] [--expected-revision <n>] [--confirm] [--connect [<instance>] [--no-wait]]
  ${APP_ID} batch [--project <file> | --new <name> [--units mm|inch] [--save-as <file>]] [--no-save]
  ${APP_ID} exec <file.js | ->
        [--project <file> | --new <name> [--units mm|inch] [--save-as <file>]] [--no-save]
        [--read] [--timeout <seconds>] [--save-failed] [--json]
  ${APP_ID} mcp [--tools code|all] [--areas a,b] [--connect [<instance>]] [--mcp-http[=<port>]]
  ${APP_ID} tools [--json] [<name>]
  ${APP_ID} api [<name> | all]
  ${APP_ID} primer [<topic> | all]
  ${APP_ID} help [<id>]
  ${APP_ID} --version
Common: --data-dir <dir>, --log-level <level>. Names: ${APP_ID} tools.
With --project, a changed project is saved to its file at the end (no project.save needed);
--no-save discards the changes and leaves the file as it was. A file that changed on disk
meanwhile is not replaced, unless with --replace-changed; the changes then stay recoverable.
After a script that failed, exec saves nothing, unless with --save-failed.`

function parse(argv: readonly string[]): AppResult<Parsed> {
  const positionals: string[] = []
  const opts = new Map<string, string | true>()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (!a.startsWith('--') || a === '-') {
      positionals.push(a)
      continue
    }
    const eq = a.indexOf('=')
    const name = eq < 0 ? a : a.slice(0, eq)
    const inline = eq < 0 ? undefined : a.slice(eq + 1)
    if (VALUE_OPTIONS.has(name)) {
      const v = inline ?? argv[++i]
      if (v === undefined) return usage(`${name} needs a value`)
      opts.set(name, v)
    } else if (FLAGS.has(name)) {
      if (inline !== undefined) return usage(`${name} takes no value`)
      opts.set(name, true)
    } else if (name in OPTIONAL_VALUE) {
      const next = argv[i + 1]
      if (inline !== undefined) opts.set(name, inline)
      else if (next !== undefined && OPTIONAL_VALUE[name]?.test(next) === true)
        opts.set(name, argv[++i] ?? '')
      else opts.set(name, true)
    } else return usage(`unknown option ${name}`)
  }
  return Ok({ positionals, opts })
}

function usage(message: string): AppResult<never> {
  return fail('input.malformed', message, { where: 'cli.usage' })
}

const str = (p: Parsed, name: string): string | undefined => {
  const v = p.opts.get(name)
  return typeof v === 'string' ? v : undefined
}

/** Runs one CLI invocation; returns the exit code. */
export async function runCli(
  argv: readonly string[],
  io: CliIo,
  entries: WorkerEntries,
): Promise<number> {
  // `dfyom tools | head`: the reader closed the pipe. No failure of ours, and what the command
  // still has to do (save the project, close it) goes on (DU19)
  io.stdout.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EPIPE') throw e
  })
  const out = (value: unknown) => io.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
  const printError = (e: AppError) => io.stderr.write(`${errorText(e)}\n`)
  const parsed = parse(argv)
  if (parsed.isErr()) {
    printError(parsed.unwrapErr())
    io.stderr.write(`${USAGE}\n`)
    return EXIT.input
  }
  const p = parsed.unwrap()
  const [command, ...rest] = p.positionals
  if (p.opts.has('--version')) {
    io.stdout.write(`${APP_VERSION}\n`)
    return EXIT.ok
  }
  if (command === undefined || p.opts.has('--help')) {
    io.stderr.write(`${USAGE}\n`)
    return command === undefined && !p.opts.has('--help') ? EXIT.input : EXIT.ok
  }
  const dataDir = resolveAppData(argv) ?? defaultAppData()
  const ctx: Ctx = { p, io, entries, dataDir, out, printError }
  if (command === 'tools') return toolsCommand(ctx, rest)
  if (command === 'api') return apiCommand(ctx, rest)
  if (command === 'primer') return primerCommand(ctx, rest)
  if (command === 'help') return helpCommand(ctx, rest)
  if (command === 'mcp') return mcpCommand(ctx)
  if (command === 'batch') return batchCommand(ctx)
  if (command === 'exec') return execCommand(ctx, rest)
  if (!command.includes('.')) {
    printError(usage(`unknown command ${command}`).unwrapErr())
    io.stderr.write(`${USAGE}\n`)
    return EXIT.input
  }
  return oneShot(ctx, command, rest)
}

interface Ctx {
  readonly p: Parsed
  readonly io: CliIo
  readonly entries: WorkerEntries
  readonly dataDir: string
  readonly out: (value: unknown) => void
  readonly printError: (e: AppError) => void
}

function registries(): AppResult<{ app: Registry; project: Registry }> {
  const app = createAppScopeRegistry()
  if (app.isErr()) return app
  return createProjectRegistry().map((project) => ({ app: app.unwrap(), project }))
}

function allTools(): AppResult<AgentTool[]> {
  return registries().andThen((r) => buildAgentTools(r, SESSION_TOOLS))
}

function unknownFunction(tools: readonly { readonly name: string }[], name: string): AppError {
  const names = tools.map((t) => t.name)
  const nearest = nearestFunctions(name, names)
  return new AppError(
    'command.unknown',
    nearest.length > 0 ? unknownName(name, nearest) : `${name} is no function; see ${APP_ID} tools`,
  )
}

// --- tools --------------------------------------------------------------------------------

function toolsCommand(c: Ctx, rest: readonly string[]): number {
  const tools = allTools()
  if (tools.isErr()) {
    c.printError(tools.unwrapErr())
    return EXIT.internal
  }
  const name = rest[0]
  if (name !== undefined) {
    const t = tools.unwrap().find((x) => x.name === name || x.mcpName === name)
    if (t === undefined) {
      c.printError(unknownFunction(tools.unwrap(), name))
      return EXIT.input
    }
    c.out(describeTool(t))
    return EXIT.ok
  }
  if (c.p.opts.has('--json')) c.out(tools.unwrap().map(describeTool))
  else for (const t of tools.unwrap()) c.io.stdout.write(`${t.name.padEnd(30)} ${t.description}\n`)
  return EXIT.ok
}

// --- api ----------------------------------------------------------------------------------

/**
 * `dfyom api`: the functions with their summaries; `api <name>`: one function's types;
 * `api all`: the code-mode API's whole `index.d.ts` (DF1591: 700,000 characters).
 */
function apiCommand(c: Ctx, rest: readonly string[]): number {
  const tools = allTools()
  if (tools.isErr()) {
    c.printError(tools.unwrapErr())
    return EXIT.internal
  }
  const name = rest[0]
  if (name === undefined) {
    c.io.stdout.write(
      `One function with its types: ${APP_ID} api <name>. All of them: ${APP_ID} api all.\n\n`,
    )
    for (const t of tools.unwrap()) c.io.stdout.write(`${t.name.padEnd(30)} ${t.description}\n`)
    return EXIT.ok
  }
  const api = buildApi(tools.unwrap())
  const text = name === 'all' ? api.index : api.byName(name)?.types
  if (text === undefined) {
    c.printError(unknownFunction(tools.unwrap(), name))
    return EXIT.input
  }
  c.io.stdout.write(text)
  return EXIT.ok
}

// --- primer -------------------------------------------------------------------------------

/** `dfyom primer [<topic> | all]`: what agents are told, or a topic of the guide. */
function primerCommand(c: Ctx, rest: readonly string[]): number {
  const topic = rest[0]
  const text =
    topic === undefined
      ? CODE_PRIMER
      : topic === 'all'
        ? guideAll('code')
        : guideText(topic, 'code')
  if (text === undefined) {
    const topics = GUIDE_TOPICS.map((t) => t.id).join(', ')
    c.printError(
      usage(`no topic ${topic}; the topics are ${topics}, or all of them: all`).unwrapErr(),
    )
    return EXIT.input
  }
  c.io.stdout.write(`${text}\n`)
  return EXIT.ok
}

// --- help ---------------------------------------------------------------------------------

/**
 * `dfyom help [<id>]` (DF229, HLQ12): the help articles' index, or one article's Markdown by id
 * or alias (`dfyom help '$27'`), as `dfyom://help/…` gives agents (docs/architecture/llm-api.md).
 */
function helpCommand(c: Ctx, rest: readonly string[]): number {
  const lib = helpLibrary()
  const name = rest[0]
  if (name === undefined) {
    if (c.p.opts.has('--json')) c.out(lib.entries())
    else
      for (const e of lib.entries())
        c.io.stdout.write(`${e.id.padEnd(24)} ${e.title}  (${e.section})\n`)
    return EXIT.ok
  }
  const ref = lib.resolve(name)
  const article = ref === undefined ? undefined : lib.get(ref.id)
  if (article === undefined) {
    c.printError(fail('command.unknown', `no help article ${name}`).unwrapErr())
    return EXIT.input
  }
  c.io.stdout.write(article.markdown)
  return EXIT.ok
}

// --- mcp ----------------------------------------------------------------------------------

/**
 * `--tools code|all` (default `code`); `--areas` filters the classic listing, so alone it means
 * `all` (docs/architecture/llm-api.md#listings-tools-code-all).
 */
function listingOptions(p: Parsed): AppResult<{ tools: ToolsMode; areas: string[] | undefined }> {
  const areas = str(p, '--areas')
    ?.split(',')
    .map((a) => a.trim())
    .filter((a) => a !== '')
  const tools = str(p, '--tools')
  if (tools !== undefined && !isToolsMode(tools)) return usage('--tools must be code or all')
  if (tools === 'code' && areas !== undefined)
    return usage('--areas filters the classic listing: use it with --tools all')
  return Ok({ tools: tools ?? (areas === undefined ? 'code' : 'all'), areas })
}

async function mcpCommand(c: Ctx): Promise<number> {
  const listing = listingOptions(c.p)
  if (listing.isErr()) {
    c.printError(listing.unwrapErr())
    c.io.stderr.write(`${USAGE}\n`)
    return EXIT.input
  }
  const { tools, areas } = listing.unwrap()
  const connect = c.p.opts.get('--connect')
  if (connect !== undefined) {
    const { logging } = await startCliLogging(c.dataDir, { argv: [], env: c.io.env })
    const found = await findInstance(c.dataDir, connect === true ? undefined : connect)
    if (found.isErr()) {
      c.printError(found.unwrapErr())
      logging.flushSync()
      return exitCodeOf(found.unwrapErr().code)
    }
    const clean = await runBridge({
      instance: found.unwrap(),
      stdin: c.io.stdin,
      stdout: c.io.stdout,
      log: logging.log,
      listing: { tools, ...(areas === undefined ? {} : { areas }) },
    })
    logging.flushSync()
    if (!clean)
      c.io.stderr.write(`external.failure: the ${APP_NAME} instance failed or went away\n`)
    return clean ? EXIT.ok : EXIT.other
  }
  const h = await headless(c)
  if (h === undefined) return EXIT.internal
  const session = h.host.openSession({ kind: 'agent', id: h.host.nextSourceId('stdio') })
  const server = createMcpServer({
    host: h.host,
    session,
    tools,
    ...(areas === undefined ? {} : { areas }),
    version: APP_VERSION,
    log: h.log,
    machine: h.machine,
  })
  let http: McpHttpServer | undefined
  const httpOpt = c.p.opts.get('--mcp-http')
  if (httpOpt !== undefined && httpOpt !== 'off') {
    const started = await startMcpHttp({
      host: h.host,
      appVersion: APP_VERSION,
      log: h.log,
      machine: h.machine,
      ...(httpOpt === true ? {} : { port: Number(httpOpt) }),
    })
    if (started.isErr()) h.report(started.unwrapErr(), { kind: 'system', name: 'mcp.http' })
    else http = started.unwrap()
  }
  const ended = new Promise<void>((resolve) => {
    c.io.stdin.once('end', resolve)
    c.io.stdin.once('close', resolve)
  })
  await server.connect(new StdioServerTransport(c.io.stdin, c.io.stdout))
  await ended
  // End of stdin: answer the calls in flight (pending job.wait calls end at once, their jobs
  // are aborted below), then abort running jobs, close every project (unsaved changes stay
  // recoverable, reported on stderr with a non-zero exit) and exit.
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  await tick() // the requests read last start their handlers
  session.abortWaits()
  await whenIdle(server)
  await tick() // their responses are written
  await server.close().catch(() => undefined)
  await http?.stop()
  return unsavedExit(c, await h.shutdown(), EXIT.ok)
}

/**
 * Projects closed with unsaved changes (kept for recovery) are named on stderr; the run then
 * exits with `EXIT.other` unless it already failed (docs/architecture/llm-api.md#cli).
 */
function unsavedExit(c: Ctx, unsaved: readonly OpenProjectInfo[], code: number): number {
  for (const p of unsaved)
    c.io.stderr.write(
      `unsaved changes kept for recovery: ${p.name} (${p.key}${p.file === null ? '' : `, ${p.file}`}); see project.recovery.list\n`,
    )
  return unsaved.length > 0 && code === EXIT.ok ? EXIT.other : code
}

async function headless(c: Ctx): Promise<Headless | undefined> {
  const h = await startHeadless({
    dataDir: c.dataDir,
    entries: c.entries,
    argv: logArgs(c.p),
    env: c.io.env,
    exit: c.io.exit,
    onUnsaved: (unsaved) => void unsavedExit(c, unsaved, EXIT.ok),
  })
  if (h.isErr()) {
    c.printError(h.unwrapErr())
    return undefined
  }
  return h.unwrap()
}

const logArgs = (p: Parsed): string[] => {
  const level = str(p, '--log-level')
  return level === undefined ? [] : ['--log-level', level]
}

// --- one-shot and batch --------------------------------------------------------------------

const cliSource = () => ({ kind: 'cli' as const, id: `cli-${process.pid}` })

/**
 * The project of the run: `--project <file>` opens, `--new <name>` creates (both bind), in the
 * units of `--units` (default mm).
 */
async function openProject(c: Ctx, s: AgentSession): Promise<AppResult<string | undefined>> {
  const file = str(c.p, '--project')
  const name = str(c.p, '--new')
  const units = str(c.p, '--units')
  if (file !== undefined && name !== undefined) return usage('use --project or --new, not both')
  if (units !== undefined && name === undefined)
    return usage('--units goes with --new: a project keeps its units')
  if (units !== undefined && !UnitSystemSchema.safeParse(units).success)
    return usage(`--units is mm or inch, not ${units}`)
  if (file === undefined && name === undefined) return Ok(undefined)
  const r =
    file !== undefined
      ? await s.call('project.open', { file })
      : await s.call('project.create', { name, unitSystem: units ?? 'mm' })
  return r.result.map((o) => (o.value as { key: string }).key)
}

/**
 * Ends the run's project: saves if the document changed (`--no-save` discards: the changes are
 * dropped and the file is unchanged), then closes it. An untitled project is saved only with
 * `--save-as`; otherwise its changes are discarded. So are those of a script that failed, unless
 * with `--save-failed`: a new process could not undo them (docs/architecture/llm-api.md#cli-exec).
 */
async function finishProject(
  c: Ctx,
  s: AgentSession,
  key: string,
  scriptFailed = false,
): Promise<AppResult<void>> {
  const listed = await s.call('project.list', {})
  if (listed.result.isErr()) return listed.result.map(() => undefined)
  const info = (
    listed.result.unwrap().value as {
      projects: { key: string; dirty: boolean; file: string | null }[]
    }
  ).projects.find((x) => x.key === key)
  if (info === undefined) return Ok(undefined) // closed by the call itself
  const saveAs = str(c.p, '--save-as')
  const unasked = c.p.opts.has('--no-save') || (info.file === null && saveAs === undefined)
  const halfDone = scriptFailed && !c.p.opts.has('--save-failed')
  const discard = unasked || halfDone
  if (info.dirty && halfDone && !unasked)
    c.io.stderr.write(
      `not saved: the script failed, its changes to ${info.file ?? saveAs ?? ''} are discarded (--save-failed saves them)\n`,
    )
  if (info.dirty && !discard) {
    const saved = await s.call('project.save', {
      ...(info.file === null ? { target: saveAs } : {}),
      // EX4: a file that changed on disk meanwhile is replaced only when asked for
      ...(c.p.opts.has('--replace-changed') ? { replaceChanged: true } : {}),
    })
    if (saved.result.isErr()) {
      if (saved.result.unwrapErr().code === 'persist.changed')
        c.io.stderr.write(
          'the changes are kept (project.recovery.list); --replace-changed saves over the file\n',
        )
      return saved.result.map(() => undefined)
    }
    // DF196: the save at exit is the default; say so on stderr (stdout holds only results)
    c.io.stderr.write(`saved ${info.file ?? saveAs ?? ''} (use --no-save to discard)\n`)
  }
  const closed = await s.call('project.close', { key, confirm: true })
  if (closed.result.isErr()) return closed.result.map(() => undefined)
  if (!info.dirty || !discard) return Ok(undefined)
  // Discard: drop the working folder; a saved project is reopened from its file, so close it.
  const resolved = await s.call('project.recovery.resolve', {
    key,
    action: 'discard',
    confirm: true,
  })
  if (resolved.result.isErr()) return resolved.result.map(() => undefined)
  const reopened = (resolved.result.unwrap().value as { key: string | null }).key
  if (reopened === null) return Ok(undefined)
  return (await s.call('project.close', { key: reopened, confirm: true })).result.map(
    () => undefined,
  )
}

async function readArgs(
  c: Ctx,
  spec: string | undefined,
): Promise<AppResult<Record<string, unknown>>> {
  let text: string
  try {
    if (spec === undefined) return Ok({})
    if (spec === '-') text = await streamText(c.io.stdin)
    else if (spec.startsWith('@')) text = await readFile(spec.slice(1), 'utf8')
    else text = spec
  } catch (cause) {
    return fail('input.malformed', `cannot read the args: ${String(cause)}`, { where: 'cli.args' })
  }
  try {
    const v = JSON.parse(text) as unknown
    if (typeof v === 'object' && v !== null && !Array.isArray(v))
      return Ok(v as Record<string, unknown>)
  } catch {
    // reported below
  }
  return usage('the args must be a JSON object')
}

async function streamText(s: Readable): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of s) chunks.push(Buffer.from(chunk as Buffer))
  return Buffer.concat(chunks).toString('utf8')
}

/** `--confirm` sets `confirm: true` only if the args schema has it; `--expected-revision`. */
function withOptions(
  c: Ctx,
  tool: AgentTool,
  args: Record<string, unknown>,
): AppResult<Record<string, unknown>> {
  const out = { ...args }
  const props = tool.inputSchema['properties'] as Record<string, unknown> | undefined
  if (c.p.opts.has('--confirm') && props !== undefined && 'confirm' in props) out['confirm'] = true
  const rev = str(c.p, '--expected-revision')
  if (rev !== undefined) {
    if (!/^\d+$/.test(rev)) return usage('--expected-revision needs a revision number')
    out['expectedRevision'] = Number(rev)
  }
  return Ok(out)
}

/** Prints a result (value, or the `ResultWire` with `--json`) and returns its exit code. */
function report(c: Ctx, r: AppResult<unknown>): number {
  const json = c.p.opts.has('--json')
  if (r.isOk()) {
    c.out(json ? { ok: true, value: r.unwrap() } : r.unwrap())
    return EXIT.ok
  }
  const e = r.unwrapErr()
  if (json) c.out({ ok: false, ...agentError(e) })
  else c.printError(e)
  return exitCodeOf(e.code)
}

/** A job's final value: waits with `job.wait` until it finished (the process owns the job). */
async function waitJob(s: AgentSession, jobId: string): Promise<AppResult<unknown>> {
  for (;;) {
    const w = await s.call('job.wait', { jobId, timeoutSeconds: 300 })
    if (w.result.isErr()) return w.result
    const info = w.result.unwrap().value as { state: string; outcome?: ResultWire<unknown> }
    if (info.state === 'finished' && info.outcome !== undefined) return fromWire(info.outcome)
  }
}

async function oneShot(c: Ctx, name: string, rest: readonly string[]): Promise<number> {
  // this tool only: making all of them takes longer than most commands (PF10)
  const found = registries().andThen((r) => buildAgentTool(r, SESSION_TOOLS, name))
  if (found.isErr()) return report(c, found)
  const named = found.unwrap()
  if (named.isNone())
    return report(
      c,
      registries().andThen((r) =>
        Err(
          unknownFunction(
            agentToolNames(r, SESSION_TOOLS).map((n) => ({ name: n })),
            name,
          ),
        ),
      ),
    )
  const tool = named.unwrap()
  if (rest.length > 1) return report(c, usage('expected one args value'))
  const raw = await readArgs(c, rest[0])
  if (raw.isErr()) return report(c, raw)
  const args = withOptions(c, tool, raw.unwrap())
  if (args.isErr()) return report(c, args)
  if (c.p.opts.has('--connect')) return connectedOneShot(c, tool, args.unwrap())
  if (c.p.opts.has('--no-wait'))
    return report(c, usage('--no-wait needs --connect (this process owns its jobs)'))
  const h = await headless(c)
  if (h === undefined) return EXIT.internal
  const s = h.host.openSession(cliSource())
  let result: AppResult<unknown>
  const key = await openProject(c, s)
  if (key.isErr()) result = key
  else {
    // a read that takes `detail` answers as over MCP and in scripts (AI14, G7); other results
    // stay full (llm-api.md#result-size)
    const split = splitDetail(name, args.unwrap())
    const call = split.isErr()
      ? undefined
      : DETAIL_DEFAULT.has(name)
        ? new ResultShaper(s, { fullWarnings: true }).shape(
            await s.call(name, split.unwrap().args),
            split.unwrap().args,
            split.unwrap().view,
          )
        : await s.call(name, args.unwrap())
    result =
      call === undefined ? Err(split.unwrapErr()) : call.result.map((o: CommandOutcome) => o.value)
    if (call !== undefined && call.result.isOk() && call.kind === 'job')
      result = await waitJob(s, (call.result.unwrap().value as { jobId: string }).jobId)
    const projectKey = key.unwrap()
    if (projectKey !== undefined) {
      const finished = await finishProject(c, s, projectKey)
      if (finished.isErr() && result.isOk()) result = finished
      else if (finished.isErr()) c.printError(finished.unwrapErr())
    }
  }
  s.end()
  const code = report(c, result)
  return unsavedExit(c, await h.shutdown(), code)
}

async function connectedOneShot(
  c: Ctx,
  tool: AgentTool,
  args: Record<string, unknown>,
): Promise<number> {
  const connect = c.p.opts.get('--connect')
  const found = await findInstance(c.dataDir, connect === true ? undefined : (connect as string))
  if (found.isErr()) return report(c, found)
  const transport = connectTransport(found.unwrap())
  const client = new Client({ name: 'dfyom-cli', version: APP_VERSION })
  try {
    await client.connect(transport)
  } catch (cause) {
    return report(
      c,
      fail('external.failure', `cannot connect to instance ${found.unwrap().instanceId}`, {
        data: { cause: String(cause) },
      }),
    )
  }
  const call = async (name: string, a: Record<string, unknown>): Promise<AppResult<unknown>> => {
    let r: Awaited<ReturnType<typeof client.callTool>>
    try {
      r = await client.callTool({ name: toMcpName(name), arguments: a }, undefined, {
        timeout: 3_600_000,
      })
    } catch (cause) {
      return fail('external.failure', `the instance did not answer ${name}`, {
        where: 'cli.connect',
        data: { cause: String(cause) },
      })
    }
    const sc = r.structuredContent as { value?: unknown; error?: AppErrorData } | undefined
    if (r.isError === true)
      return Err(
        sc?.error === undefined
          ? new AppError('internal.unexpected', 'tool error without details')
          : AppError.fromJSON(sc.error),
      )
    return Ok(sc?.value)
  }
  let result: AppResult<unknown>
  try {
    result = await connectedCalls(c, tool, args, call)
  } finally {
    await transport.terminateSession().catch(() => undefined)
    await client.close().catch(() => undefined)
  }
  return report(c, result)
}

async function connectedCalls(
  c: Ctx,
  tool: AgentTool,
  args: Record<string, unknown>,
  call: (name: string, a: Record<string, unknown>) => Promise<AppResult<unknown>>,
): Promise<AppResult<unknown>> {
  let result: AppResult<unknown> = Ok(undefined)
  const file = str(c.p, '--project')
  if (file !== undefined) result = await call('project.open', { file })
  if (result.isOk()) result = await call(tool.name, args)
  if (result.isOk() && tool.kind === 'job' && !c.p.opts.has('--no-wait')) {
    const { jobId } = result.unwrap() as { jobId: string }
    for (;;) {
      const w = await call('job.wait', { jobId, timeoutSeconds: 300 })
      if (w.isErr()) {
        result = w
        break
      }
      const info = w.unwrap() as { state: string; outcome?: ResultWire<unknown> }
      if (info.state === 'finished' && info.outcome !== undefined) {
        result = fromWire(info.outcome)
        break
      }
    }
  }
  return result
}

// --- exec ----------------------------------------------------------------------------------

/**
 * `dfyom exec <file.js | ->`: one code-mode script in the same sandbox and with the same rules as
 * `execute` (`--read`: as `execute_read`), on this process's session and project
 * (docs/architecture/llm-api.md#cli-exec). Prints the script's result; jobs it did not wait for
 * are aborted at exit, as at the end of `dfyom mcp`.
 */
async function execCommand(c: Ctx, rest: readonly string[]): Promise<number> {
  const printFail = (e: AppError) => {
    c.printError(e)
    return exitCodeOf(e.code)
  }
  const [file, ...extra] = rest
  if (file === undefined || extra.length > 0)
    return printFail(usage(`${APP_ID} exec needs one script file (or - for stdin)`).unwrapErr())
  if (c.p.opts.has('--connect'))
    return printFail(
      usage(`${APP_ID} exec runs headless; over --connect call the execute tool`).unwrapErr(),
    )
  const timeout = str(c.p, '--timeout')
  if (
    timeout !== undefined &&
    !(/^\d+$/.test(timeout) && +timeout >= 1 && +timeout <= MAX_SCRIPT_SECONDS)
  )
    return printFail(usage(`--timeout needs 1 to ${MAX_SCRIPT_SECONDS} seconds`).unwrapErr())
  if (c.p.opts.has('--save-failed') && c.p.opts.has('--no-save'))
    return printFail(usage('use --save-failed or --no-save, not both').unwrapErr())
  let code: string
  try {
    code = file === '-' ? await streamText(c.io.stdin) : await readFile(file, 'utf8')
  } catch (cause) {
    return printFail(
      fail('input.malformed', `cannot read the script: ${String(cause)}`, {
        where: 'cli.exec',
      }).unwrapErr(),
    )
  }
  const h = await headless(c)
  if (h === undefined) return EXIT.internal
  const s = h.host.openSession(cliSource())
  let exit: number = EXIT.ok
  const key = await openProject(c, s)
  if (key.isErr()) exit = printFail(key.unwrapErr())
  else if (h.host.scripts === undefined)
    exit = printFail(
      new AppError('external.failure', 'code mode is not available', { where: 'cli.exec' }),
    )
  else {
    const runner = new ScriptRunner({
      session: s,
      registries: h.host.registries,
      names: agentToolNames(h.host.registries, SESSION_TOOLS),
      host: h.host.scripts,
      log: h.log,
    })
    const r = scriptToolResult(
      await runner.run({
        code,
        readOnly: c.p.opts.has('--read'),
        ...(timeout === undefined ? {} : { timeoutSeconds: Number(timeout) }),
      }),
    )
    const sc = r.structuredContent as { error?: AppErrorData }
    if (r.isError) {
      const e = AppError.fromJSON(sc.error!)
      exit = exitCodeOf(e.code)
      if (c.p.opts.has('--json')) c.out({ ok: false, ...sc })
      else c.io.stderr.write(`${r.content.map((x) => x.text).join('\n')}\n`)
    } else c.out(c.p.opts.has('--json') ? { ok: true, ...sc } : sc)
    const projectKey = key.unwrap()
    if (projectKey !== undefined) {
      const finished = await finishProject(c, s, projectKey, r.isError)
      if (finished.isErr()) {
        const e = finished.unwrapErr()
        c.printError(e)
        if (exit === EXIT.ok) exit = exitCodeOf(e.code)
      }
    }
  }
  s.end()
  return unsavedExit(c, await h.shutdown(), exit)
}

async function batchCommand(c: Ctx): Promise<number> {
  const h = await headless(c)
  if (h === undefined) return EXIT.internal
  const s = h.host.openSession(cliSource())
  const shaper = new ResultShaper(s)
  let code: number = EXIT.ok
  const fail1 = (e: AppError) => {
    if (code === EXIT.ok) code = exitCodeOf(e.code)
  }
  const line = (r: AppResult<CommandOutcome>) => {
    if (r.isOk()) c.io.stdout.write(`${JSON.stringify({ ok: true, ...r.unwrap() })}\n`)
    else {
      fail1(r.unwrapErr())
      c.io.stdout.write(`${JSON.stringify({ ok: false, ...agentError(r.unwrapErr()) })}\n`)
    }
  }
  const key = await openProject(c, s)
  if (key.isErr()) {
    c.printError(key.unwrapErr())
    fail1(key.unwrapErr())
  } else {
    const rl = createInterface({ input: c.io.stdin, crlfDelay: Infinity })
    for await (const text of rl) {
      if (text.trim() === '') continue
      const req = parseLine(text)
      if (req.isErr()) {
        line(req.map(() => ({ value: null, revision: 0 })))
        continue
      }
      const { name, args: rawArgs, expectedRevision, apply } = req.unwrap()
      // summaries, warning changes and compact numbers, as over MCP (llm-api.md#result-size)
      const split = splitDetail(name, rawArgs)
      if (split.isErr()) {
        line(Err(split.unwrapErr()))
        continue
      }
      const { args, view } = split.unwrap()
      const call = await s.call(
        name,
        expectedRevision === undefined && apply === undefined
          ? args
          : {
              ...(args as object),
              ...(expectedRevision === undefined ? {} : { expectedRevision }),
              ...(apply === undefined ? {} : { apply }),
            },
      )
      line(shaper.shape(call, args, view).result)
    }
    const projectKey = key.unwrap()
    if (projectKey !== undefined) {
      const finished = await finishProject(c, s, projectKey)
      if (finished.isErr()) {
        c.printError(finished.unwrapErr())
        fail1(finished.unwrapErr())
      }
    }
  }
  s.end()
  return unsavedExit(c, await h.shutdown(), code)
}

function parseLine(
  text: string,
): AppResult<{ name: string; args: unknown; expectedRevision?: unknown; apply?: unknown }> {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return usage(
      'each line must be a JSON object { "name", "args", "expectedRevision"?, "apply"? }',
    )
  }
  if (typeof v !== 'object' || v === null || typeof (v as { name?: unknown }).name !== 'string')
    return usage(
      'each line must be a JSON object { "name", "args", "expectedRevision"?, "apply"? }',
    )
  const o = v as { name: string; args?: unknown; expectedRevision?: unknown; apply?: unknown }
  return Ok({
    name: o.name,
    args: o.args ?? {},
    ...(o.expectedRevision === undefined ? {} : { expectedRevision: o.expectedRevision }),
    ...(o.apply === undefined ? {} : { apply: o.apply }),
  })
}

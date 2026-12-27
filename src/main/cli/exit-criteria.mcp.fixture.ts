// Test-only: an MCP SDK client of a spawned `dfyom mcp` (the bundled CLI, temp data dir) for the
// exit-criteria flows, in either listing (`--tools all`: every call a classic tool; `--tools
// code`: every call a code-mode script, `execute_read` for reads, `execute` otherwise, except what
// scripts may not do – machine and run commands and `job.resume` (listed classic tools),
// `confirm: true` (the `confirm` tool unless the tool is listed) – and `job.wait` (its progress
// notifications), as the code primer says; like a client, code mode calls listed tools only).
// The flows see the same `Call` either way. Not app code.
// Docs: docs/plans/proposal-code-execution-mcp.md#migration-of-tests-and-exit-criteria,
// docs/architecture/llm-api.md#listings-tools-code-all, docs/conventions/testing.md#end-to-end
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Progress } from '@modelcontextprotocol/sdk/types.js'
import { afterAll, describe, expect, inject, it } from 'vitest'
import {
  CODE_TOOLS_LIST_BUDGET_CHARS,
  CONFIRM,
  EXECUTE,
  EXECUTE_READ,
  type ToolsMode,
} from '../../core/agent/code-tools'
import { FOUND_BY_SEARCH } from '../../core/agent/listing'
import { scriptRefusal } from '../../core/agent/script'
import { fromMcpName, toMcpName, TOOLS_LIST_BUDGET_CHARS } from '../../core/agent/tools'
import { createAppScopeRegistry, createProjectRegistry } from '../../core/commands/registry'
import { type CallResult, exitCriteriaFlow } from './exit-criteria.fixture'
import { exitCriteriaV02Flow } from './exit-criteria.v02.fixture'
import { exitCriteriaV03Flow, expectEvaluated } from './exit-criteria.v03.fixture'
import { CALL_BUDGET, exitCriteriaV04Flow } from './exit-criteria.v04.fixture'
import { exitCriteriaAlignmentFlow } from './exit-criteria.alignment.fixture'
import { exitCriteriaSplitFlow, type SplitGroup } from './exit-criteria.split.fixture'
import { EXIT_NUMBERS, exitCriteriaLlmFirstFlow } from './exit-criteria.llm-first.fixture'

interface ToolResult {
  isError?: boolean
  structuredContent?: { value?: unknown; revision?: number; error?: { code: string } }
  content: { type: string; text: string }[]
}

const registries = () => {
  const app = createAppScopeRegistry()
  const project = createProjectRegistry()
  if (app.isErr() || project.isErr()) throw new Error('registries')
  return { app: app.unwrap(), project: project.unwrap() }
}

/**
 * How code mode makes a call: a listed classic tool, `confirm` (a refused `confirm: true` call of
 * a tool that is not listed), or a one-call script. A refused call of an unlisted tool throws: a
 * client like Claude Code could not make it (C5 M1).
 */
export function codeModeRoute(
  regs: ReturnType<typeof registries>,
  name: string,
  args: object,
  listed: ReadonlySet<string>,
): 'classic' | typeof CONFIRM | typeof EXECUTE | typeof EXECUTE_READ {
  if (name === 'job.wait') return 'classic'
  if (scriptRefusal(regs, name, args, false) !== undefined) {
    if (listed.has(toMcpName(name))) return 'classic'
    if ((args as { confirm?: unknown }).confirm === true) return CONFIRM
    throw new Error(`code mode cannot call ${name}: refused in scripts and not listed`)
  }
  return scriptRefusal(regs, name, args, true) === undefined ? EXECUTE_READ : EXECUTE
}

export interface McpConnection {
  readonly client: Client
  readonly call: (name: string, args?: object) => Promise<CallResult>
  readonly stderr: string[]
  readonly notifications: { name: string; p: Progress }[]
  /** Calls made as scripts (code mode). */
  readonly scripts: { count: number }
}

/** An MCP SDK client of a spawned `dfyom mcp --tools <mode>` (temp data dir). */
export async function connectMcp(dataDir: string, mode: ToolsMode): Promise<McpConnection> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [inject('cliEntry'), 'mcp', '--tools', mode, '--data-dir', dataDir],
    env: {
      ...(process.env as Record<string, string>),
      DFYOM_TEST_WORKER_ENTRY: inject('productionWorkerEntry'),
      DFYOM_TEST_MACHINE_ENTRY: inject('machineEntry'),
      DFYOM_TEST_SCRIPT_ENTRY: inject('scriptEntry'),
    },
    stderr: 'pipe',
  })
  const stderr: string[] = []
  transport.stderr?.on('data', (d: Buffer) => stderr.push(d.toString()))
  const client = new Client({ name: `exit-criteria-test-${mode}`, version: '1.0.0' })
  await client.connect(transport)
  // Read off the wire, not from `onprogress`: the SDK client handles a notification a microtask
  // after a response read in the same chunk, so it drops the ticks sent just before a response.
  const notifications: { name: string; p: Progress }[] = []
  const names = new Map<string | number, string>()
  const { onmessage } = transport
  transport.onmessage = (m) => {
    if ('method' in m && m.method === 'notifications/progress') {
      const p = m.params as unknown as Progress & { progressToken: string | number }
      notifications.push({ name: names.get(p.progressToken) ?? '', p })
    }
    onmessage?.(m)
  }
  const send = transport.send.bind(transport)
  transport.send = (m) => {
    if ('method' in m && m.method === 'tools/call' && 'id' in m)
      names.set(
        (m.params as { _meta?: { progressToken?: string | number } })._meta?.progressToken ?? m.id,
        (m.params as { name: string }).name,
      )
    return send(m)
  }
  const scripts = { count: 0 }
  const regs = registries()
  const tool = async (mcpName: string, args: object) =>
    (await client.callTool(
      { name: mcpName, arguments: args as Record<string, unknown> },
      undefined,
      { timeout: 120_000, onprogress: () => undefined },
    )) as ToolResult
  const listed = new Set((await client.listTools()).tools.map((t) => t.name))
  const call = async (name: string, args: object = {}): Promise<CallResult> => {
    const route = mode === 'all' ? 'classic' : codeModeRoute(regs, name, args, listed)
    if (route === EXECUTE || route === EXECUTE_READ) scripts.count++
    const r =
      route === 'classic'
        ? await tool(toMcpName(name), args)
        : route === CONFIRM
          ? await tool(CONFIRM, { name, args })
          : await tool(route, {
              code: `return await dfyom.${name}(${JSON.stringify(args)})`,
              timeoutSeconds: 120,
            })
    const sc = r.structuredContent
    if (r.isError === true)
      return { ok: false, error: sc?.error ?? { code: 'unknown', message: r.content[0]?.text } }
    return { ok: true, value: sc?.value, revision: sc?.revision }
  }
  return { client, call, stderr, notifications, scripts }
}

/**
 * The tools a flow needs are reachable: listed (`--tools all`), or found by `api_search` in code
 * mode, whose listing holds the code tools within its budget.
 */
async function expectReachable(client: Client, mode: ToolsMode, mcpNames: readonly string[]) {
  const { tools } = await client.listTools()
  const listed = tools.map((t) => t.name)
  if (mode === 'all') {
    // what the classic listing leaves out is named in listing.ts and called through `execute`
    const leftOut = mcpNames.filter((n) => !listed.includes(n)).map(fromMcpName)
    expect([...FOUND_BY_SEARCH]).toEqual(expect.arrayContaining(leftOut))
    expect(listed).toEqual(expect.arrayContaining([EXECUTE, 'api_search']))
  } else {
    expect(listed).toEqual(expect.arrayContaining([EXECUTE_READ, EXECUTE, 'api_search']))
    expect(JSON.stringify({ tools }).length).toBeLessThanOrEqual(CODE_TOOLS_LIST_BUDGET_CHARS)
  }
  const found = (await client.callTool({
    name: 'api_search',
    arguments: { names: mcpNames.map(fromMcpName), detail: 'names' },
  })) as { structuredContent?: { value?: { functions: { name: string }[]; unknown?: string[] } } }
  const value = found.structuredContent?.value
  expect(value?.unknown ?? []).toEqual([])
  expect(value?.functions.map((f) => f.name)).toEqual(mcpNames.map(fromMcpName))
}

/** What each flow calls that its listing must reach (classic names). */
const REACHED = {
  v01: ['project_create', 'design_pocket_add', 'job_wait', 'run_job_continue'],
  v02: [
    'design_reference_import',
    'design_reference_list',
    'design_tool_candidates',
    'plan_design_operation_update',
  ],
  v03: ['design_shape_import', 'design_shape_add', 'design_shape_item_update', 'design_shape_get'],
  v04: [
    'design_fastener_list',
    'design_hole_add',
    'design_hole_update',
    'design_clones_preview',
    'design_clones_add',
    'design_clones_update',
    'design_feature_list',
  ],
  align: ['plan_aid_set', 'plan_alignment_set', 'run_align_goto'],
  split: ['design_split_set'],
  llm: ['design_reference_find', 'design_reference_compare', 'plan_workholding_set'],
} as const

/** A temp data dir per flow, all removed after the file's tests. */
function tempDirs(mode: ToolsMode): (name: string) => string {
  const made: string[] = []
  afterAll(() => {
    for (const d of made) rmSync(d, { recursive: true, force: true })
  })
  return (name) => {
    const d = mkdtempSync(join(tmpdir(), `dfyom-e2e-mcp-${mode}-${name}-`))
    made.push(d)
    return d
  }
}

/**
 * The v0.1 exit-criteria flow through `dfyom mcp --tools <mode>` (temp data dir). The classic
 * listing (`all`) also checks that every tool the other flows call is listed or found by search:
 * the flows reach the same session either way, so running each again in the classic listing only repeated the work
 * (hardening DF434, ≈ 190 s of the suite's time). The later flows run once, in code mode (the
 * default listing), one test file each (`codeModeFlowSuite`, proposal-test-tiers TT3).
 * Specs: the plans' exit criteria named in exit-criteria.mcp.test.ts.
 */
export function exitCriteriaSuites(mode: ToolsMode): void {
  const mk = tempDirs(mode)

  describe(`exit criteria headless: dfyom mcp --tools ${mode} (stdio)`, () => {
    it('runs the v0.1 flow through MCP tools, with progress notifications', async () => {
      const dir = mk('v01')
      const { client, call, stderr, notifications, scripts } = await connectMcp(dir, mode)

      const { tools } = await client.listTools()
      await expectReachable(client, mode, REACHED.v01)
      expect(tools.every((t) => t.outputSchema === undefined)).toBe(true)

      const { runProgress } = await exitCriteriaFlow(call, dir)

      // the run's progress also reaches the client as MCP progress notifications of job_wait,
      // incl. the tool-change label (read off the wire, see `connectMcp`)
      const lines = runProgress.at(-1)!.total!
      const runNotes = notifications.filter((n) => n.name === 'job_wait' && n.p.total === lines)
      expect(runNotes.length).toBeGreaterThan(0)
      const notified = runNotes.map((n) => n.p.progress)
      expect(notified).toEqual([...notified].sort((a, b) => a - b))
      expect(runNotes.some((n) => n.p.message?.startsWith('Tool change ') === true)).toBe(true)
      // code mode made its calls as scripts; the classic listing none
      expect(scripts.count > 0).toBe(mode === 'code')
      await client.close()
      // no CLI errors and no "unsaved changes kept for recovery" notice (logs go to the log file)
      expect(stderr.join('')).toBe('')
    }, 180_000)

    if (mode === 'all')
      it('lists every tool the other exit flows call', async () => {
        const { client, stderr } = await connectMcp(mk('listing'), mode)
        await expectReachable(
          client,
          mode,
          Object.values(REACHED).flatMap((x) => x),
        )
        // tools/list within its budget (llm-api.md § Size budget, § Listings)
        const { tools } = await client.listTools()
        expect(JSON.stringify({ tools }).length).toBeLessThanOrEqual(TOOLS_LIST_BUDGET_CHARS - 1)
        await client.close()
        expect(stderr.join('')).toBe('')
      }, 180_000)
  })
}

/** The later exit flows, run once in code mode, one test file each. */
export type CodeModeFlow =
  | 'v02'
  | 'v03'
  | 'v04'
  | 'align'
  | 'split-enclosure'
  | 'split-fit'
  | 'split-panel'
  | 'split-shelf-table'
  | 'llm'

/** Split parts 4a–4e by part (hardening DF626): what each file splits and how many pieces run. */
const SPLIT_FLOWS: Record<SplitGroup, { readonly title: string; readonly pieces: number }> = {
  enclosure: {
    title:
      'splits the enclosure by a level, the level and two lines, the level with dowels; every piece runs',
    pieces: 12,
  },
  fit: {
    title: 'splits the enclosure to fit a library board by the suggestion; every piece runs',
    pieces: 8,
  },
  panel: {
    title: 'splits the 600 × 400 panel with a puzzle key and its Test fit coupon; every piece runs',
    pieces: 4,
  },
  'shelf-table': {
    title:
      'splits a shelf longer than the travel with a finger joint and a round table top by a curved line with keys; every piece runs, the pieces reassemble them',
    pieces: 6,
  },
}

/**
 * One later exit flow (v0.2, v0.3, v0.4, alignment, split parts, v0.4-llm-first) through `dfyom
 * mcp --tools code`, the default listing, in its own data dir. Each runs in a test file of its own
 * (`exit-criteria.code-mode.<flow>.test.ts`) so that the flows spread over the workers
 * (proposal-test-tiers TT3); describe and test names are those of the one file they shared before.
 */
export function codeModeFlowSuite(flow: CodeModeFlow): void {
  const mode: ToolsMode = 'code'
  const dir = tempDirs(mode)(flow === 'llm' ? 'llm-first' : flow)
  const splitSuite = (group: SplitGroup) =>
    describe(`exit criteria headless: dfyom mcp --tools ${mode}, split parts 4a`, () => {
      it(
        SPLIT_FLOWS[group].title,
        async () => {
          const { client, call, stderr, scripts } = await connectMcp(dir, mode)
          await expectReachable(client, mode, REACHED.split)
          const r = await exitCriteriaSplitFlow(call, dir, group)
          // code mode made its calls as scripts
          expect(scripts.count).toBeGreaterThan(0)
          await client.close()
          expect(stderr.join('')).toBe('')
          expect(r.pieces).toBe(SPLIT_FLOWS[group].pieces)
        },
        300_000,
      )
    })
  const suites: Record<CodeModeFlow, () => void> = {
    v02: () =>
      describe(`exit criteria headless: dfyom mcp --tools ${mode}, v0.2 and v0.3`, () => {
        it('runs the v0.2 flow (reference, three faces, a program per setup) through MCP tools', async () => {
          const { client, call, stderr, scripts } = await connectMcp(dir, mode)
          await expectReachable(client, mode, REACHED.v02)
          await exitCriteriaV02Flow(call, dir)
          // code mode made its calls as scripts
          expect(scripts.count).toBeGreaterThan(0)
          await client.close()
          expect(stderr.join('')).toBe('')
        }, 180_000)
      }),

    v03: () =>
      describe(`exit criteria headless: dfyom mcp --tools ${mode}, v0.2 and v0.3`, () => {
        it('runs the v0.3 flow (SVG shapes, Shape Editor, shape operations, two setups) through MCP tools', async () => {
          const { client, call, stderr, scripts } = await connectMcp(dir, mode)
          await expectReachable(client, mode, REACHED.v03)
          const { evaluation } = await exitCriteriaV03Flow(call, dir)
          // the solid tabs of the imported enclosure outline (tab bands on its fitted arcs,
          // geometry/tab-bands.ts)
          expectEvaluated(evaluation)
          // code mode made its calls as scripts
          expect(scripts.count).toBeGreaterThan(0)
          await client.close()
          expect(stderr.join('')).toBe('')
        }, 180_000)
      }),

    v04: () =>
      describe(`exit criteria headless: dfyom mcp --tools ${mode}, v0.4`, () => {
        it('runs the v0.4 flow (holes, Clones, chamfers, the lid) through MCP tools', async () => {
          const { client, call, stderr, scripts } = await connectMcp(dir, mode)
          await expectReachable(client, mode, REACHED.v04)
          // the same golden program as the batch run (exit-criteria.v04.fixture.ts): byte-equal
          const { stats } = await exitCriteriaV04Flow(call, dir)
          // code mode made its calls as scripts
          expect(scripts.count).toBeGreaterThan(0)
          await client.close()
          expect(stderr.join('')).toBe('')
          expect(stats.calls - stats.polls).toBeLessThanOrEqual(CALL_BUDGET.calls)
          expect(stats.largest.bytes, stats.largest.name).toBeLessThanOrEqual(
            CALL_BUDGET.resultBytes,
          )
        }, 180_000)
      }),

    // hardening DF78: docs/modes/alignment.md#implementation-slice-2
    align: () =>
      describe(`exit criteria headless: dfyom mcp --tools ${mode}, alignment phase 1`, () => {
        it('cuts aids in the Top, aligns the flipped Bottom on them and runs both setups', async () => {
          const { client, call, stderr, scripts } = await connectMcp(dir, mode)
          await expectReachable(client, mode, REACHED.align)
          await exitCriteriaAlignmentFlow(call, dir)
          // code mode made its calls as scripts
          expect(scripts.count).toBeGreaterThan(0)
          await client.close()
          expect(stderr.join('')).toBe('')
        }, 180_000)
      }),

    // hardening DF91: docs/modes/split-parts.md#implementation-4a, #implementation-4b (dowels, keys), #implementation-4c (split to fit), #implementation-4d (fingers), #implementation-4e (shape lines)
    'split-enclosure': () => splitSuite('enclosure'),
    'split-fit': () => splitSuite('fit'),
    'split-panel': () => splitSuite('panel'),
    'split-shelf-table': () => splitSuite('shelf-table'),

    // v0.4-llm-first X1: docs/plans/v0.4-llm-first.md#exit-criteria
    llm: () =>
      describe(`exit criteria headless: dfyom mcp --tools ${mode}, v0.4-llm-first`, () => {
        it('rebuilds the enclosure base from its STL, held by toe clamps, within the exit numbers', async () => {
          const { client, call, stderr, scripts } = await connectMcp(dir, mode)
          // tools/list within the mode's budget (llm-api.md § Size budget, § Listings)
          const { tools } = await client.listTools()
          expect(JSON.stringify({ tools }).length).toBeLessThanOrEqual(CODE_TOOLS_LIST_BUDGET_CHARS)
          await expectReachable(client, mode, REACHED.llm)
          // the same golden programs as the batch run: byte-equal
          const { stats } = await exitCriteriaLlmFirstFlow(call, dir)
          // code mode made its calls as scripts
          expect(scripts.count).toBeGreaterThan(0)
          await client.close()
          expect(stderr.join('')).toBe('')
          expect(stats.calls).toBeLessThanOrEqual(EXIT_NUMBERS.calls)
          expect(stats.largest.bytes, stats.largest.name).toBeLessThanOrEqual(
            EXIT_NUMBERS.resultBytes,
          )
        }, 180_000)
      }),
  }
  suites[flow]()
}

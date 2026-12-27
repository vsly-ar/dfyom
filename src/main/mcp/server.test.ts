// @module-tag heavy
// MCP server over the SDK's in-memory transport: list, call, errors, progress, resources.
// Spec: docs/architecture/llm-api.md#testing (MCP server)
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it } from 'vitest'
import { CODE_TOOLS_LIST_BUDGET_CHARS, type ToolsMode } from '../../core/agent/code-tools'
import { toMcpName } from '../../core/agent/tools'
import { CODE_PRIMER, guideText, PRIMER } from '../../core/agent/primer'
import { uiSource } from '../../core/commands/testing'
import { noopLogger } from '../../shared/logging'
import type { AppHost } from '../host/app-host'
import { buildSmallPlan, tempDir, testHost } from '../host/host.fixture'
import { createMcpServer } from './server'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

interface Result {
  isError?: boolean
  structuredContent?: { value?: unknown; error?: { code: string; issues: { rule: string }[] } }
  content: { text: string }[]
  _meta?: Record<string, unknown>
}

async function connect(o: { areas?: string[]; host?: AppHost; tools?: ToolsMode | null } = {}) {
  const t = tempDir()
  cleanups.push(t.cleanup)
  const host = o.host ?? (await testHost(t.dir))
  cleanups.push(() => host.shutdown())
  const session = host.openSession({ kind: 'agent', id: host.nextSourceId('stdio') })
  const server = createMcpServer({
    host,
    session,
    // the classic listing unless a test asks for a mode (null: the server's default, code mode)
    ...(o.tools === null ? {} : { tools: o.tools ?? 'all' }),
    ...(o.areas === undefined ? {} : { areas: o.areas }),
    version: '0.0.0',
    log: noopLogger,
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  await client.connect(clientSide)
  cleanups.push(() => client.close())
  const raw = async (name: string, args: object = {}) =>
    (await client.callTool({
      name: toMcpName(name),
      arguments: args as Record<string, unknown>,
    })) as Result
  const call = async (name: string, args: object = {}) => {
    const r = await raw(name, args)
    expect(r.isError, `${name}: ${r.content[0]?.text}`).toBe(false)
    return r.structuredContent?.value
  }
  return { host, session, client, raw, call }
}

describe('MCP server', () => {
  it('lists every tool (no output schemas), names the session in the GUI and sends the primer', async () => {
    const { host, client } = await connect()
    const { tools } = await client.listTools()
    // unlisted tools (listing.ts) are reached through the three before them
    expect(tools.map((t) => t.name)).toEqual([
      'api_search',
      'execute',
      'confirm',
      ...host.tools.filter((t) => t.listed !== false).map((t) => t.mcpName),
    ])
    expect(
      tools.every((t) => t.outputSchema === undefined && t.inputSchema.type === 'object'),
    ).toBe(true)
    expect(client.getInstructions()).toBe(PRIMER)
    expect(host.sessions()).toEqual([
      { source: { kind: 'agent', id: 'stdio-1' }, client: 'test-client' },
    ])
  })

  it('lists code mode by default: the code tools, the classic core, the code primer (llm-api.md#listings-tools-code-all)', async () => {
    const { client, call } = await connect({ tools: null })
    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name)
    expect(names.slice(0, 3)).toEqual(['api_search', 'execute_read', 'execute'])
    expect(names).toEqual(
      expect.arrayContaining(['project_open', 'job_wait', 'history_undo', 'run_connection_open']),
    )
    expect(names).not.toContain('design_pocket_add')
    expect(JSON.stringify({ tools }).length).toBeLessThanOrEqual(CODE_TOOLS_LIST_BUDGET_CHARS)
    expect(client.getInstructions()).toBe(CODE_PRIMER)
    // unlisted classic tools stay callable (confirm: true and machine calls are made this way)
    expect(await call('library.tool.list')).toMatchObject({ items: [] })
  })

  it('api_search and dfyom://api/… serve the code-mode API, with --tools all too', async () => {
    const { client } = await connect()
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toContain('api_search')
    const found = (await client.callTool({
      name: 'api_search',
      arguments: { query: 'pocket add', detail: 'summaries' },
    })) as Result
    expect(found.isError).toBe(false)
    expect((found.structuredContent?.value as { functions: unknown[] }).functions[0]).toMatchObject(
      {
        name: 'design.pocket.add',
        call: 'dfyom.design.pocket.add',
        summary: expect.stringMatching(/^Add a pocket/) as unknown,
      },
    )
    const bad = (await client.callTool({
      name: 'api_search',
      arguments: { detail: 'all' },
    })) as Result
    expect(bad.isError).toBe(true)
    expect(bad.structuredContent?.error?.code).toBe('input.malformed')
    const templates = (await client.listResourceTemplates()).resourceTemplates.map(
      (t) => t.uriTemplate,
    )
    expect(templates).toContain('dfyom://api/{name}.d.ts')
    const one = await client.readResource({ uri: 'dfyom://api/job.wait.d.ts' })
    expect(one.contents[0]).toMatchObject({ mimeType: 'text/plain' })
    expect((one.contents[0] as { text: string }).text).toContain('"job.wait"(args: JobWaitArgs)')
    const index = await client.readResource({ uri: 'dfyom://api/index.d.ts' })
    expect((index.contents[0] as { text: string }).text).toContain('declare const dfyom')
    // the guide: a topic by search and as a resource (AI4)
    const topic = (await client.callTool({
      name: 'api_search',
      arguments: { guide: 'frames' },
    })) as Result
    expect(topic.content[0]!.text).toBe(guideText('frames', 'all'))
    expect(templates).toContain('dfyom://guide/{topic}')
    const guide = await client.readResource({ uri: 'dfyom://guide/frames' })
    expect((guide.contents[0] as { text: string }).text).toBe(topic.content[0]!.text)
    const none = (await client.callTool({
      name: 'api_search',
      arguments: { guide: 'nope' },
    })) as Result
    expect(none.content[0]!.text).toContain('frames, operations')
    await expect(client.readResource({ uri: 'dfyom://api/nope.d.ts' })).rejects.toThrow(
      /no API function/,
    )
    // help articles (DF229): the index, an article by id or alias, as Markdown
    expect(templates).toContain('dfyom://help/{id}')
    const help = await client.readResource({ uri: 'dfyom://help/index' })
    const entries = JSON.parse((help.contents[0] as { text: string }).text) as { id: string }[]
    expect(entries.map((e) => e.id)).toContain('pull-off')
    const article = await client.readResource({ uri: `dfyom://help/${encodeURIComponent('$27')}` })
    expect(article.contents[0]).toMatchObject({ mimeType: 'text/markdown' })
    expect((article.contents[0] as { text: string }).text).toContain('title: $27 ')
    await expect(client.readResource({ uri: 'dfyom://help/nope' })).rejects.toThrow(
      /no help article/,
    )
  })

  it('--tools all --areas restricts the list; every tool stays callable', async () => {
    const { client, call } = await connect({ areas: ['plan'] })
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toContain('plan_create')
    expect(names).toContain('job_wait')
    expect(names).not.toContain('library_tool_add')
    expect(await call('library.tool.list')).toMatchObject({ items: [] })
  })

  it('adds, lists and removes a workholding device (workholding-library.md WL1)', async () => {
    const { client, call, raw } = await connect()
    const names = (await client.listTools()).tools.map((t) => t.name)
    // add and update are found by search (listing.ts)
    for (const verb of ['remove', 'get', 'list'])
      expect(names).toContain(`library_workholding_${verb}`)
    const added = (await call('library.workholding.add', {
      values: { name: 'Strap clamp M8', type: 'toeClamp', width: '25', length: '70', top: '30' },
    })) as { id: string; revision: number }
    const ids = async () =>
      (
        (await call('library.workholding.list', { type: 'toeClamp' })) as {
          items: { id: string }[]
        }
      ).items.map((i) => i.id)
    expect(await ids()).toEqual([added.id, 'builtin-toe-clamp'])
    const refused = await raw('library.workholding.remove', {
      id: 'builtin-toe-clamp',
      confirm: true,
    })
    expect(refused.structuredContent?.error?.issues[0]?.rule).toBe('builtIn')
    await call('library.workholding.remove', { id: added.id, revision: 1, confirm: true })
    expect(await ids()).toEqual(['builtin-toe-clamp'])
  })

  it('returns AppErrors as tool results and unknown tools as protocol errors', async () => {
    const { raw, client } = await connect()
    const r = await raw('design.part.list')
    expect(r.isError).toBe(true)
    expect(r.structuredContent?.error?.issues[0]?.rule).toBe('noProject')
    expect(r.content[0]?.text).toMatch(/^input\.malformed: /)
    await expect(client.callTool({ name: 'nope_x_y', arguments: {} })).rejects.toThrow(
      /unknown tool/,
    )
    await expect(client.callTool({ name: 'design_pocket_create', arguments: {} })).rejects.toThrow(
      /did you mean design_pocket_add/,
    )
  })

  it('sends progress notifications for job_wait and reports the finished job in the digest', async () => {
    const { call, client } = await connect()
    const { planId } = await buildSmallPlan(call)
    const { jobId } = (await call('plan.toolpath.generate', { planId })) as { jobId: string }
    const ticks: { progress: number; total?: number | undefined }[] = []
    const r = (await client.callTool({ name: 'job_wait', arguments: { jobId } }, undefined, {
      onprogress: (p) => ticks.push(p),
    })) as Result
    expect(r.structuredContent?.value).toMatchObject({ state: 'finished', outcome: { ok: true } })
    expect(ticks.length).toBeGreaterThan(0)
    expect(ticks.at(-1)).toMatchObject({ progress: 2, total: 2 })
    expect(r.content.at(-1)?.text).toContain('plan.toolpath.generate finished')
    expect(r._meta?.['dfyom/actions']).toMatchObject({ count: 1 })
  })

  it('shapes results for agents: plan summary, detail "full", warning changes, compact quantities', async () => {
    const { call, raw } = await connect()
    const { partId, planId } = await buildSmallPlan(call)
    const summary = (await call('plan.get', { planId })) as {
      plan: { setups: { operations: { tool: string | null; toolpath: string }[] }[] }
      detail: string
    }
    expect(summary.detail).toMatch(/detail: "full"/)
    expect(summary.plan.setups[0]!.operations.map((o) => o.toolpath)).toEqual(['none', 'none'])
    const full = (await call('plan.get', { planId, detail: 'full' })) as {
      plan: { snapshots: unknown[]; setups: { clearanceHeight: unknown }[] }
    }
    expect(full.plan.snapshots.length).toBeGreaterThan(0)
    expect(typeof full.plan.setups[0]!.clearanceHeight).toBe('number')
    // detail on a tool that does not take it is an unknown argument
    const refused = await raw('design.part.get', { partId, detail: 'full' })
    expect(refused.isError).toBe(true)
    // an edit lists only the warnings that changed (none: just the count)
    await call('design.warning.list', { partId })
    const edited = (await call('design.facing.update', {
      partId,
      operationId: 'facing1',
      depth: '0.6',
    })) as { warnings: { count: number; added?: unknown[] } }
    expect(edited.warnings.added).toBeUndefined()
    expect(typeof edited.warnings.count).toBe('number')
    const r = await raw('design.part.get', { partId })
    expect(
      (r.structuredContent?.value as { part: { operations: { depth: unknown }[] } }).part
        .operations[0]!.depth,
    ).toBe(0.6)
  })

  it('serves the action log as a subscribable resource and the schemas', async () => {
    const { host, client, call } = await connect()
    const { key } = (await call('project.create', { name: 'P', unitSystem: 'mm' })) as {
      key: string
    }
    const uri = `dfyom://project/${key}/log`
    expect((await client.listResources()).resources.map((r) => r.uri)).toEqual([
      'dfyom://run/status',
      'dfyom://help/index',
      uri,
    ])
    const updated: string[] = []
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => {
      updated.push(n.params.uri)
    })
    await client.subscribeResource({ uri })
    const d = host.project(key).unwrap()
    await d.dispatch('library.stock.list', {}, uiSource()) // unknown here: still logged
    await d.dispatch('history.undo', {}, uiSource())
    await expect.poll(() => updated, { timeout: 5000 }).toEqual([uri])
    const read = await client.readResource({ uri: `${uri}?after=1` })
    const log = JSON.parse((read.contents[0] as { text: string }).text) as {
      events: { seq: number }[]
    }
    expect(log.events.map((e) => e.seq)).toEqual([2])
    const schema = await client.readResource({ uri: 'dfyom://schema/design_pocket_add' })
    const descriptor = JSON.parse((schema.contents[0] as { text: string }).text) as Record<
      string,
      unknown
    >
    expect(descriptor).toMatchObject({
      name: 'design.pocket.add',
      outputSchema: { type: 'object' },
    })
  })
})

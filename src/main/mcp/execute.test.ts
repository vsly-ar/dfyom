// Code mode over MCP on a real host and sandbox: execute / execute_read results, the undo group
// over automatic applies, refusals end to end, progress, the listings, the primer's example.
// Spec: docs/architecture/llm-api.md#amendment-code-mode-df186, commands.md#script-undo-groups-code-mode
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolsMode } from '../../core/agent/code-tools'
import { CODE_PRIMER, PRIMER_SCRIPT_EXAMPLE } from '../../core/agent/primer'
import { toMcpName } from '../../core/agent/tools'
import { noopLogger } from '../../shared/logging'
import { buildSmallPlan, tempDir, testHost } from '../host/host.fixture'
import { createMcpServer } from './server'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

interface Result {
  isError?: boolean
  structuredContent?: Record<string, unknown> & {
    value?: unknown
    error?: { code: string; message: string; issues: { rule: string }[]; frames: unknown[] }
  }
  content: { text: string }[]
}

async function connect(tools?: ToolsMode) {
  const t = tempDir()
  cleanups.push(t.cleanup)
  const host = await testHost(t.dir)
  cleanups.push(() => host.shutdown())
  const session = host.openSession({ kind: 'agent', id: host.nextSourceId('stdio') })
  const server = createMcpServer({
    host,
    session,
    ...(tools === undefined ? {} : { tools }),
    version: '0.0.0',
    log: noopLogger,
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  await client.connect(clientSide)
  cleanups.push(() => client.close())
  const call = async (name: string, args: object = {}) => {
    const r = (await client.callTool({
      name: toMcpName(name),
      arguments: args as Record<string, unknown>,
    })) as Result
    expect(r.isError, `${name}: ${r.content[0]?.text}`).toBe(false)
    return r.structuredContent?.value
  }
  const exec = async (code: string, o: { read?: boolean; timeoutSeconds?: number } = {}) =>
    (await client.callTool({
      name: o.read === true ? 'execute_read' : 'execute',
      arguments: {
        code,
        ...(o.timeoutSeconds === undefined ? {} : { timeoutSeconds: o.timeoutSeconds }),
      },
    })) as Result
  return { host, session, client, call, exec }
}

describe('execute over MCP', { timeout: 60_000 }, () => {
  it('is listed in code mode (the default); with --tools all callable but not listed', async () => {
    const listed = (await (await connect()).client.listTools()).tools
    expect(listed.find((t) => t.name === 'execute')?.annotations).toEqual({
      destructiveHint: false,
    })
    expect(listed.find((t) => t.name === 'execute_read')?.annotations).toEqual({
      readOnlyHint: true,
    })
    const { client, exec } = await connect('all')
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).not.toContain('execute')
    expect(names).not.toContain('execute_read')
    expect((await exec('return 1 + 1')).structuredContent?.value).toBe(2)
  })

  it("the code primer's example script runs as written", async () => {
    const { call, exec } = await connect()
    await buildSmallPlan(call)
    const r = await exec(PRIMER_SCRIPT_EXAMPLE)
    expect(r.isError, r.content[0]?.text).toBe(false)
    expect(r.structuredContent?.value).toEqual([
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ])
    expect(CODE_PRIMER).toContain(PRIMER_SCRIPT_EXAMPLE)
  })

  it('a script edits the project in one undo step over automatic applies; result as documented', async () => {
    const { call, exec } = await connect()
    const { partId } = await buildSmallPlan(call)
    const before = (await call('history.list')) as { undo: unknown[] }
    const r = await exec(`
      const ids = []
      for (const [x, y] of [['20', '20'], ['40', '20'], ['60', '20']]) {
        const { operationId } = await dfyom.design.pocket.add({
          partId: ${JSON.stringify(partId)},
          shape: { kind: 'circle', center: [x, y], diameter: '6' },
          depth: '2',
        })
        ids.push(operationId)
      }
      console.log('added', ids.length)
      const ops = await dfyom.design.operation.list({ partId: ${JSON.stringify(partId)}, detail: 'full' })
      return { ids, count: ops.operations.length }
    `)
    expect(r.isError, r.content[0]?.text).toBe(false)
    const sc = r.structuredContent!
    expect((sc.value as { ids: string[] }).ids).toHaveLength(3)
    expect(sc['logs']).toEqual(['added 3'])
    expect(sc['calls']).toBe(4)
    expect(sc['committed']).toEqual(['design.pocket.add', 'design.pocket.add', 'design.pocket.add'])
    expect(sc['jobIds']).toEqual([])
    expect(typeof sc['revision']).toBe('number')
    const after = (await call('history.list')) as { undo: { title: string }[] }
    expect(after.undo.length).toBe(before.undo.length + 1)
    // one history_undo takes the script back
    await call('history.undo')
    const ops = (await call('design.operation.list', { partId, detail: 'full' })) as {
      operations: unknown[]
    }
    expect(ops.operations.length).toBe(2) // facing + the fixture's pocket
  })

  it('an uncaught failed call: the error with the execute frame, failed and what was committed', async () => {
    const { call, exec } = await connect()
    const { partId } = await buildSmallPlan(call)
    const r = await exec(`
      await dfyom.design.pocket.add({ partId: ${JSON.stringify(partId)}, shape: { kind: 'circle', center: ['20', '20'], diameter: '6' }, depth: '2' })
      await dfyom.design.pocket.add({ partId: ${JSON.stringify(partId)}, depth: '2' })
    `)
    expect(r.isError).toBe(true)
    const sc = r.structuredContent!
    expect(sc.error!.code).toBe('input.malformed')
    expect(sc.error!.frames.at(-1)).toEqual({
      where: 'execute',
      data: { call: 'design.pocket.add', index: 1 },
    })
    expect(sc['failed']).toEqual({ name: 'design.pocket.add', index: 1 })
    expect(sc['committed']).toEqual(['design.pocket.add'])
    expect(r.content[0]!.text).toMatch(/^input\.malformed: /)
  })

  it('refusals end to end: run.*, job.resume, confirm, execute_read writes; the classic tools still work', async () => {
    const { call, exec } = await connect()
    const { planId } = await buildSmallPlan(call)
    const r = await exec(`
      const out = {}
      for (const [name, args] of [
        ['run.connection.open', { target: 'virtual', planId: ${JSON.stringify(planId)} }],
        ['run.job.start', { planId: ${JSON.stringify(planId)} }],
        ['run.machine.jog', {}],
        ['job.resume', { jobId: 'x' }],
        ['project.close', { confirm: true }],
      ]) {
        const fn = name.split('.').reduce((o, k) => o[k], dfyom)
        try { await fn(args); out[name] = 'ran' } catch (e) { out[name] = e.code + ':' + e.issues[0]?.rule }
      }
      return out
    `)
    expect(r.structuredContent?.value).toEqual({
      'run.connection.open': 'permission.denied:fromScript',
      'run.job.start': 'permission.denied:fromScript',
      'run.machine.jog': 'permission.denied:fromScript',
      'job.resume': 'permission.denied:fromScript',
      'project.close': 'permission.denied:confirmInScript',
    })
    const ro = await exec(`return await dfyom.plan.get({ planId: ${JSON.stringify(planId)} })`, {
      read: true,
    })
    expect(ro.isError, ro.content[0]?.text).toBe(false)
    const write = await exec(
      `await dfyom.plan.toolpath.generate({ planId: ${JSON.stringify(planId)} })`,
      {
        read: true,
      },
    )
    expect(write.structuredContent?.error?.issues[0]?.rule).toBe('readOnlyScript')
    expect(await call('run.status.get')).toBeDefined()
  })

  it('jobs: started from a script, waited in it, progress sent; the session shows the script', async () => {
    const { host, call, client, exec } = await connect()
    const { planId } = await buildSmallPlan(call)
    const seen: unknown[] = []
    const r = (await client.callTool(
      {
        name: 'execute',
        arguments: {
          code: `
            const { jobId } = await dfyom.plan.toolpath.generate({ planId: ${JSON.stringify(planId)} })
            dfyom.progress(1, 3, 'started')
            const done = await dfyom.job.wait({ jobId, timeoutSeconds: 60 })
            return done.state
          `,
        },
        _meta: { progressToken: 'p1' },
      },
      undefined,
      { onprogress: (p) => void seen.push(p) },
    )) as Result
    expect(r.isError, r.content[0]?.text).toBe(false)
    expect(r.structuredContent?.value).toBe('finished')
    expect((r.structuredContent?.['jobIds'] as string[]).length).toBe(1)
    expect(seen.length).toBeGreaterThan(0)
    expect(host.sessions()[0]?.script).toBeUndefined()
    // errors of the script itself
    expect((await exec('return {')).structuredContent?.error?.code).toBe('script.syntax')
    expect((await exec('null.x')).structuredContent?.error?.code).toBe('script.runtime')
    expect(
      (await exec('while (true) {}', { timeoutSeconds: 1 })).structuredContent?.error?.code,
    ).toBe('op.timeout')
  })

  it('Stop in DFYOM ends a running script (op.aborted); the session info shows it while running', async () => {
    const { host, session, exec } = await connect()
    const running = exec(`
      for (let i = 0; ; i++) await dfyom.project.list({})
    `)
    for (let i = 0; i < 100 && host.sessions()[0]?.script === undefined; i++)
      await new Promise((r) => setTimeout(r, 20))
    expect(host.sessions()[0]?.script).toBeDefined()
    expect(host.stopScript(session.source)).toBe(true)
    const r = await running
    expect(r.structuredContent?.error?.code).toBe('op.aborted')
    expect(host.sessions()[0]?.script).toBeUndefined()
    expect(host.stopScript(session.source)).toBe(false)
  })
})

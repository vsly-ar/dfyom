// The two listings (C4): code mode (code tools + the classic core, ≤ 20 K chars) and `--tools all`
// (the code tools that reach the rest, then the classic tools, ≤ 120 K chars); parity: every
// registry name has an API function; the `confirm` tool (C7 M1) reaches every tool that takes
// confirm.
// Spec: docs/architecture/llm-api.md#listings-tools-code-all,
// docs/plans/proposal-code-execution-mcp.md#migration-of-tests-and-exit-criteria
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createAppScopeRegistry, createProjectRegistry } from '../commands/registry'
import { buildApi } from './api'
import { FOUND_BY_SEARCH } from './listing'
import {
  API_SEARCH,
  CODE_CORE_TOOLS,
  CODE_TOOLS_LIST_BUDGET_CHARS,
  CONFIRM,
  confirmCall,
  EXECUTE,
  EXECUTE_READ,
  takesConfirm,
  toolsListing,
} from './code-tools'
import { scriptRefusal } from './script'
import { SESSION_TOOLS } from './session'
import { buildAgentTools, mcpToolList, toMcpName, TOOLS_LIST_BUDGET_CHARS } from './tools'

const registries = {
  app: expectOk(createAppScopeRegistry()),
  project: expectOk(createProjectRegistry()),
}
const tools = expectOk(buildAgentTools(registries, SESSION_TOOLS))
const size = (entries: unknown[]) => JSON.stringify({ tools: entries }).length

describe('tools listings (--tools code|all)', () => {
  it(`code mode lists the code tools and the classic core within ${CODE_TOOLS_LIST_BUDGET_CHARS} chars`, () => {
    const listed = toolsListing('code', tools)
    const names = listed.map((t) => t.name)
    expect(names.slice(0, 4)).toEqual([API_SEARCH, EXECUTE_READ, EXECUTE, CONFIRM])
    for (const n of CODE_CORE_TOOLS) expect(names).toContain(toMcpName(n))
    expect(names).toContain('run_connection_open')
    expect(names).toContain('run_machine_jogCancel')
    expect(names).not.toContain('design_pocket_add')
    expect(names).not.toContain('plan_get')
    expect(new Set(names).size).toBe(names.length)
    expect(size(listed)).toBeLessThanOrEqual(CODE_TOOLS_LIST_BUDGET_CHARS)
    expect(listed.every((t) => t.inputSchema.type === 'object')).toBe(true)
    expect(listed.find((t) => t.name === EXECUTE_READ)?.annotations).toEqual({
      readOnlyHint: true,
    })
    // destructive is the MCP default: an absent hint says it (headroom 6)
    expect(listed.find((t) => t.name === CONFIRM)).not.toHaveProperty('annotations')
  })

  it('code mode reaches every call a script refuses: listed (machine, run, job.resume) or through confirm (C7 M1)', () => {
    const names = new Set(toolsListing('code', tools).map((t) => t.name))
    const viaConfirm: string[] = []
    for (const t of tools) {
      if (scriptRefusal(registries, t.name, {}, false)?.issues[0]?.rule === 'fromScript')
        expect(names, t.name).toContain(t.mcpName)
      if (scriptRefusal(registries, t.name, { confirm: true }, false) !== undefined) {
        if (!takesConfirm(t)) continue
        const c = confirmCall(tools, { name: t.name, args: { x: 1 } })
        expect('ok' in c && c.ok.tool === t, t.name).toBe(true)
        if ('ok' in c) expect(c.ok.args).toEqual({ x: 1, confirm: true })
        if (!names.has(t.mcpName)) viaConfirm.push(t.name)
      }
    }
    // the ones C5 found unreachable from Claude Code
    expect(viaConfirm).toEqual(
      expect.arrayContaining(['plan.export', 'design.split.set', 'library.tool.remove']),
    )
  })

  it('confirm: MCP names too; refuses unknown names and tools without confirm', () => {
    const c = confirmCall(tools, { name: 'plan_export', args: { confirm: false } })
    expect('ok' in c && c.ok.tool.name).toBe('plan.export')
    if ('ok' in c) expect(c.ok.args['confirm']).toBe(true)
    const unknown = confirmCall(tools, { name: 'nope.x' })
    expect('result' in unknown && unknown.result.structuredContent).toMatchObject({
      error: { code: 'command.unknown' },
    })
    const none = confirmCall(tools, { name: 'design.pocket.add', args: {} })
    expect('result' in none && none.result.structuredContent).toMatchObject({
      error: { code: 'input.malformed', issues: [{ rule: 'noConfirm' }] },
    })
    const bad = confirmCall(tools, { name: 'plan.export', extra: 1 })
    expect('result' in bad && bad.result.isError).toBe(true)
  })

  it(`--tools all lists the search, scripts and confirm, then the classic tools, within ${TOOLS_LIST_BUDGET_CHARS} chars; --areas filters it`, () => {
    const all = toolsListing('all', tools)
    expect(all.map((t) => t.name).slice(0, 3)).toEqual([API_SEARCH, EXECUTE, CONFIRM])
    expect(all.slice(3)).toEqual(mcpToolList(tools))
    expect(size(all)).toBeLessThan(TOOLS_LIST_BUDGET_CHARS)
    const plan = toolsListing('all', tools, ['plan']).map((t) => t.name)
    expect(plan).toContain('plan_create')
    expect(plan).not.toContain('design_pocket_add')
  })

  it('a tool that is not listed is reached: a script or confirm calls it, search finds it (DF1511)', () => {
    const api = buildApi(tools)
    const unlisted = tools.filter((t) => t.listed === false)
    expect(unlisted.length).toBeGreaterThan(20)
    for (const t of unlisted) {
      expect(scriptRefusal(registries, t.name, {}, false), t.name).toBeUndefined()
      // by the words of its own summary, as someone who does not know its name has them
      const words = t.description.split('.')[0]!
      const found = api.search({ query: words }).functions.map((f) => f.name)
      expect(found, `${t.name}: ${words}`).toContain(t.name)
    }
    for (const name of FOUND_BY_SEARCH) expect(api.byName(name), name).toBeDefined()
  })

  it('every registry name has an API function (parity of code mode)', () => {
    const api = buildApi(tools)
    const names = [registries.app, registries.project].flatMap((r) =>
      [...r.commands, ...r.queries]
        .filter((d) => !('agentTool' in d) || d.agentTool !== false)
        .map((d) => d.name),
    )
    expect(names.length).toBeGreaterThan(100)
    for (const n of [...names, ...SESSION_TOOLS.map((t) => t.name)])
      expect(api.byName(n)?.call, n).toBe(`dfyom.${n}`)
  })
})

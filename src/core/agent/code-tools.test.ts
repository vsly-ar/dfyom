// The two listings (C4): code mode (code tools + the classic core, ≤ 20 K chars) and `--tools all`
// (every classic tool, ≤ 120 K chars); parity: every registry name has an API function.
// Spec: docs/architecture/llm-api.md#listings-tools-code-all,
// docs/plans/proposal-code-execution-mcp.md#migration-of-tests-and-exit-criteria
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createAppScopeRegistry, createProjectRegistry } from '../commands/registry'
import { buildApi } from './api'
import {
  API_SEARCH,
  CODE_CORE_TOOLS,
  CODE_TOOLS_LIST_BUDGET_CHARS,
  EXECUTE,
  EXECUTE_READ,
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
    expect(names.slice(0, 3)).toEqual([API_SEARCH, EXECUTE_READ, EXECUTE])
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
  })

  it('code mode lists every tool a script may not call (machine and run commands, job.resume)', () => {
    const names = new Set(toolsListing('code', tools).map((t) => t.name))
    for (const t of tools) {
      const refused = scriptRefusal(registries, t.name, {}, false)
      if (refused?.issues[0]?.rule === 'fromScript') expect(names, t.name).toContain(t.mcpName)
    }
  })

  it(`--tools all lists every classic tool (no code tools) within ${TOOLS_LIST_BUDGET_CHARS} chars; --areas filters it`, () => {
    const all = toolsListing('all', tools)
    expect(all).toEqual(mcpToolList(tools))
    expect(all.map((t) => t.name)).not.toContain(EXECUTE)
    expect(size(all)).toBeLessThan(TOOLS_LIST_BUDGET_CHARS)
    const plan = toolsListing('all', tools, ['plan']).map((t) => t.name)
    expect(plan).toContain('plan_create')
    expect(plan).not.toContain('design_pocket_add')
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

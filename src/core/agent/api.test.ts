// The generated dfyom API of code mode: a function per tool, its types, api_search (the tsc
// compile of index.d.ts: src/main/mcp/api-dts.test.ts).
// Spec: docs/architecture/llm-api.md#the-generated-api
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createAppScopeRegistry, createProjectRegistry } from '../commands/registry'
import { buildApi, MAX_SEARCH_RESULTS, pascalName, schemaToTs } from './api'
import { SESSION_TOOLS } from './session'
import { buildAgentTools } from './tools'

const tools = expectOk(
  buildAgentTools(
    { app: expectOk(createAppScopeRegistry()), project: expectOk(createProjectRegistry()) },
    SESSION_TOOLS,
  ),
)
const api = buildApi(tools)

describe('generated API', () => {
  it('has one function per agent tool, in the dfyom tree by its registry name', () => {
    expect(api.functions.map((f) => f.name)).toEqual(tools.map((t) => t.name))
    for (const f of api.functions) {
      expect(f.call).toBe(`dfyom.${f.name}`)
      expect(api.index).toContain(`DfyomFunctions[${JSON.stringify(f.name)}]`)
    }
    expect(api.byName('job.wait')?.typeName).toBe('JobWait')
    expect(api.byName('execute')).toBeUndefined()
  })

  it('types args with their descriptions and the reserved args each tool takes', () => {
    const pocket = api.byName('design.pocket.add')!.types
    expect(pocket).toContain('type DesignPocketAddArgs = {')
    expect(pocket).toContain('/** Or an earlier floor / tab top */')
    expect(pocket).toContain('expectedRevision?: number')
    expect(pocket).toContain('apply?: boolean')
    expect(pocket).toContain(
      '"design.pocket.add"(args: DesignPocketAddArgs): Promise<DesignPocketAddResult>',
    )
    // effects take expectedRevision but not apply; queries neither
    const exp = api.byName('plan.export')!.types
    expect(exp).toContain('expectedRevision?: number')
    expect(exp).not.toContain('apply?: boolean')
    expect(api.byName('design.part.get')!.types).not.toContain('expectedRevision')
    // summarized reads: detail, and the toolpath's move range
    expect(api.byName('plan.get')!.types).toContain('detail?: "summary" | "full"')
    expect(api.byName('plan.get')!.types).toContain('Promise<Summarized<PlanGetResult>>')
    expect(api.byName('plan.toolpath.get')!.types).toMatch(/from\?: number[\s\S]*count\?: number/)
  })

  it('types quantities in results as Quantity (compact results), never in args', () => {
    const plan = api.byName('design.part.get')!.types
    expect(plan).toContain('Quantity')
    expect(
      api.byName('design.pocket.add')!.types.split('type DesignPocketAddResult')[0],
    ).not.toContain('Quantity')
  })

  it('pascal names are unique and schemas convert by keyword', () => {
    expect(pascalName('run.machine.resetUnlock')).toBe('RunMachineResetUnlock')
    const e = { defPrefix: 'X_', defs: {}, compactQuantities: false }
    expect(schemaToTs({ type: ['string', 'null'] }, e)).toBe('string | null')
    expect(schemaToTs({ enum: ['a', 'b'] }, e)).toBe('"a" | "b"')
    expect(
      schemaToTs({ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, e),
    ).toBe('[number, number]')
    expect(schemaToTs({ $ref: '#/$defs/d1' }, e)).toBe('X_d1')
    expect(schemaToTs({ type: 'object', additionalProperties: { type: 'string' } }, e)).toBe(
      'Record<string, string>',
    )
    expect(
      schemaToTs({ type: 'object', properties: { 'a-b': { const: 1 } }, required: ['a-b'] }, e),
    ).toBe('{\n  "a-b": 1\n}')
  })
})

describe('api_search', () => {
  it('a query matches every word in names first, names only by default', () => {
    const r = api.search({ query: 'pocket add' })
    expect(r.functions[0]).toEqual({ name: 'design.pocket.add', call: 'dfyom.design.pocket.add' })
    expect(r.more).toBe(false)
    const wide = api.search({ query: 'a' })
    expect(wide.functions).toHaveLength(MAX_SEARCH_RESULTS)
    expect(wide.more).toBe(true)
    expect(api.search({ query: 'nothingmatchesthis' })).toEqual({
      functions: [],
      total: 0,
      more: false,
    })
  })

  it('summaries and types on request; names default to types; unknown names listed', () => {
    const s = api.search({ query: 'job wait', detail: 'summaries' }).functions[0]!
    expect(s.name).toBe('job.wait')
    expect(s.summary).toMatch(/^Wait until a job finishes/)
    expect(s.types).toBeUndefined()
    const t = api.search({ names: ['plan.export', 'nope.x'] })
    expect(t.functions).toHaveLength(1)
    expect(t.functions[0]!.types).toContain('type PlanExportArgs')
    expect(t.unknown).toEqual(['nope.x'])
  })

  it('without query or names lists every function', () => {
    const all = api.search({})
    expect(all.total).toBe(tools.length)
    expect(all.functions).toHaveLength(tools.length)
  })
})

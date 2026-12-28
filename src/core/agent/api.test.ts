// The generated dfyom API of code mode: a function per tool, its types, api_search (the tsc
// compile of index.d.ts: src/main/mcp/api-dts.test.ts).
// Spec: docs/architecture/llm-api.md#the-generated-api
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createAppScopeRegistry, createProjectRegistry } from '../commands/registry'
import {
  buildApi,
  MAX_SEARCH_RESULTS,
  pascalName,
  schemaToTs,
  SEARCH_TYPES_BUDGET_CHARS,
} from './api'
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
    expect(pocket).toContain('/** Size along u */')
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
    expect(api.byName('plan.get')!.types).toContain(
      '"plan.get"(args: PlanGetArgs & { detail: "full" }): Promise<PlanGetResult>\n  "plan.get"(args: PlanGetArgs): Promise<PlanGetSummary>',
    )
    expect(api.byName('plan.warning.list')!.types).toContain('Promise<Summarized<')
    expect(api.byName('plan.toolpath.get')!.types).toMatch(/from\?: number[\s\S]*count\?: number/)
  })

  it('types quantities in results as Quantity (compact results), in args as QuantityInput', () => {
    const plan = api.byName('design.part.get')!.types
    expect(plan).toContain('Quantity')
    const args = api.byName('design.pocket.add')!.types.split('type DesignPocketAddResult')[0]!
    expect(args).toContain('depth: QuantityInput')
    expect(args).not.toMatch(/\bQuantity\b/)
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
    const wide = api.search({ query: 'plan' })
    expect(wide.functions).toHaveLength(MAX_SEARCH_RESULTS)
    expect(wide.more).toBe(true)
    // nothing found says so, and that it is no proof
    const none = api.search({ query: 'nothingmatchesthis' })
    expect(none).toMatchObject({ functions: [], total: 0, more: false })
    expect(none.note).toBeDefined()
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
    expect(api.search({ names: ['design.pocket.create'] }).note).toContain('design.pocket.add')
  })

  it(`types are capped at ${SEARCH_TYPES_BUDGET_CHARS} chars per search (the first always), the rest as summaries with a note (C7 M2)`, () => {
    const broad = api.search({ query: 'design operation', detail: 'types' })
    const typed = broad.functions.filter((f) => f.types !== undefined)
    expect(typed.length).toBeGreaterThan(0)
    expect(typed.length).toBeLessThan(broad.functions.length)
    // types come first, in match order; the rest keep their summaries
    expect(broad.functions.slice(0, typed.length)).toEqual(typed)
    expect(broad.functions.every((f) => f.summary !== undefined)).toBe(true)
    expect(typed.reduce((n, f) => n + f.types!.length, 0)).toBeLessThanOrEqual(
      SEARCH_TYPES_BUDGET_CHARS,
    )
    expect(broad.note).toMatch(
      new RegExp(
        `types of the first ${typed.length} only .*narrow your query, or ask for the few you need by names`,
      ),
    )
    // one function over the budget still comes with its types
    const biggest = [...api.functions].sort((a, b) => b.types.length - a.types.length)[0]!
    expect(biggest.types.length).toBeGreaterThan(SEARCH_TYPES_BUDGET_CHARS)
    const one = api.search({ names: [biggest.name] })
    expect(one.functions[0]!.types).toBe(biggest.types)
    expect(one.note).toBeUndefined()
    expect(api.search({ names: ['plan.export', 'job.wait'] }).note).toBeUndefined()
  })

  it('without query or names lists every function', () => {
    const all = api.search({})
    expect(all.total).toBe(tools.length)
    expect(all.functions).toHaveLength(tools.length)
  })
})
